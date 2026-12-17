/**
 * Sistem Raporları > Finansal Mutabakat Raporu - v4
 *
 * Kurallar:
 * 1) Arka planda 01.09.2026 (dahil) ve sonrasında düzenlenmiş aktif faturalar baz alınır.
 * 2) Bakiye hesabı seçilen "Mutabakat Tarihi" ve tahakkukun "Müşteri Ödeme Tarihi" (payment_date) üzerinden yapılır:
 *    - status === 'unpaid' => Tam tutar bakiye kabul edilir.
 *    - status === 'paid':
 *        * payment_date > mutabakatTarihi => Mutabakat tarihinde henüz ödenmediği için TAM TUTAR bakiye sayılır.
 *        * payment_date <= mutabakatTarihi => Kapandığı için bakiye 0 sayılır.
 *    - status === 'partially_paid':
 *        * payment_date > mutabakatTarihi => Ödeme mutabakat tarihinden sonra yapıldığı için TAM TUTAR bakiye sayılır.
 *        * payment_date <= mutabakatTarihi (veya boş) => Kalan tutar (remaining_amount) bakiye sayılır.
 * 3) Her müvekkil için DebitNoteManager tasarım dilinde İKİ AYRI ANTETLİ PDF üretilir:
 *    - 1. PDF: Finansal Mutabakat Formu (Özet Tutar + Onay Beyanı; banka bilgisi, fatura başlangıç tarihi ve "açık fatura" notasyonu içermez)
 *    - 2. PDF: Ek-1 Fatura ve Tahakkuk Detay Dökümü
 * 4) Tarayıcıların çoklu dosya indirme engelini aşmak ve FileSaver kilitlenmesini önlemek için:
 *    - Satırdaki "Form" veya "Detay" butonları tekil PDF'i doğrudan yerel Blob URL ile indirir.
 *    - İki PDF birden istendiğinde ("İkisi" veya üstteki "Mutabakat & Detay PDF İndir" butonu) her iki ayrı PDF tek bir ZIP paketinde eksiksiz indirilir.
 */

import { supabase } from '../../supabase-config.js';
import { showNotification } from '../../utils.js';

const MIN_INVOICE_DATE = '2026-09-01';
const CURRENCY_ORDER = ['TRY', 'EUR', 'USD', 'GBP', 'CHF'];

const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
}[ch]));

const sanitizeFileName = (name) => String(name || 'Muvekkil')
    .replace(/[\\/:*?"<>|]+/g, '_')
    .replace(/\s+/g, '_')
    .slice(0, 80);

const toISODateOnly = (raw) => {
    if (!raw) return null;
    const str = String(raw).trim();
    if (/^\d{4}-\d{2}-\d{2}/.test(str)) return str.slice(0, 10);
    if (/^\d{2}\.\d{2}\.\d{4}$/.test(str)) {
        const [d, m, y] = str.split('.');
        return `${y}-${m}-${d}`;
    }
    const parsed = new Date(str);
    if (Number.isNaN(parsed.getTime())) return null;
    const y = parsed.getFullYear();
    const m = String(parsed.getMonth() + 1).padStart(2, '0');
    const d = String(parsed.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
};

const formatDateTR = (raw) => {
    const iso = toISODateOnly(raw);
    if (!iso) return '-';
    const [y, m, d] = iso.split('-');
    return `${d}.${m}.${y}`;
};

const normalizeCurrency = (cur) => {
    const c = String(cur || 'TRY').toUpperCase().trim();
    return c === 'TL' ? 'TRY' : (c || 'TRY');
};

const formatAmount = (num, currency = 'TRY') => {
    const val = Number(num) || 0;
    const formatted = new Intl.NumberFormat('tr-TR', {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2
    }).format(val);
    return `${formatted} ${normalizeCurrency(currency)}`;
};

const formatCurrencyMap = (mapObj) => {
    const entries = Object.entries(mapObj || {})
        .filter(([, amt]) => Number(amt) > 0.009)
        .sort(([a], [b]) => {
            const ia = CURRENCY_ORDER.indexOf(a);
            const ib = CURRENCY_ORDER.indexOf(b);
            return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib) || a.localeCompare(b);
        });
    if (!entries.length) return '0,00 TRY';
    return entries.map(([cur, amt]) => formatAmount(amt, cur)).join(' + ');
};

// Harici kütüphaneye (FileSaver) ihtiyaç duymayan güvenilir yerel indirme yardımcısı
const downloadBlob = (blob, fileName) => {
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = fileName;
    link.style.display = 'none';
    document.body.appendChild(link);
    link.click();
    setTimeout(() => {
        link.remove();
        URL.revokeObjectURL(url);
    }, 2500);
};

// Kilitlenme (deadlock) yapmayan güvenli script yükleyici
const scriptPromises = new Map();
const loadExternalScript = (src, isPresent) => {
    if (isPresent()) return Promise.resolve();
    if (scriptPromises.has(src)) return scriptPromises.get(src);

    const promise = new Promise((resolve, reject) => {
        const existing = document.querySelector(`script[src="${src}"]`);
        if (existing) {
            if (isPresent()) {
                resolve();
                return;
            }
            existing.remove();
        }
        const script = document.createElement('script');
        script.src = src;
        script.async = true;
        script.onload = () => {
            if (isPresent()) resolve();
            else {
                scriptPromises.delete(src);
                reject(new Error(`Kütüphane yüklendi ancak başlatılamadı: ${src}`));
            }
        };
        script.onerror = () => {
            script.remove();
            scriptPromises.delete(src);
            reject(new Error(`Kütüphane indirilemedi: ${src}`));
        };
        document.head.appendChild(script);
    });

    scriptPromises.set(src, promise);
    return promise;
};

export class FinancialReconciliationReport {
    constructor() {
        this.selectedClients = new Map(); // id -> name
        this.selectAllClients = false;
        this.reconciliationDate = new Date().toISOString().slice(0, 10);
        this.departmentFilter = 'ALL'; // ALL | EVREKA | HUKUK
        this.clientSummaries = [];
        this.expandedClients = new Set();
        this.searchTimer = null;
        this.searchSequence = 0;
        this._cachedLogos = {};
        this._tbodyListenerBound = false;
    }

    renderFilters(containerId) {
        const root = document.getElementById(containerId);
        if (!root) return;

        if (this.reconciliationDate < MIN_INVOICE_DATE) {
            this.reconciliationDate = new Date().toISOString().slice(0, 10);
            if (this.reconciliationDate < MIN_INVOICE_DATE) this.reconciliationDate = MIN_INVOICE_DATE;
        }

        root.innerHTML = `
            <div class="col-lg-5 mb-3">
                <div class="d-flex justify-content-between align-items-center mb-1">
                    <label for="frClientSearch" class="font-weight-bold text-dark mb-0">Müvekkil Ara ve Ekle</label>
                    <div class="custom-control custom-switch">
                        <input type="checkbox" class="custom-control-input" id="frSelectAllClients" ${this.selectAllClients ? 'checked' : ''}>
                        <label class="custom-control-label font-weight-bold text-primary small" for="frSelectAllClients">Tüm Müvekkiller</label>
                    </div>
                </div>
                <div class="position-relative">
                    <input id="frClientSearch" type="search" class="form-control" autocomplete="off"
                        placeholder="Müvekkil adı yazın (en az 2 karakter)..." ${this.selectAllClients ? 'disabled' : ''} />
                    <div id="frClientResults" class="list-group position-absolute w-100 shadow-sm"
                        style="display:none;z-index:1050;max-height:240px;overflow-y:auto;background:white;"></div>
                </div>
            </div>

            <div class="col-sm-6 col-lg-3 mb-3">
                <label for="frReconciliationDate" class="font-weight-bold text-dark mb-1">Mutabakat Tarihi (İtibarıyla)</label>
                <input id="frReconciliationDate" type="date" class="form-control"
                    min="${MIN_INVOICE_DATE}" value="${escapeHtml(this.reconciliationDate)}" />
            </div>

            <div class="col-sm-6 col-lg-2 mb-3">
                <label for="frDepartment" class="font-weight-bold text-dark mb-1">Departman</label>
                <select id="frDepartment" class="form-control">
                    <option value="ALL" ${this.departmentFilter === 'ALL' ? 'selected' : ''}>Tümü</option>
                    <option value="EVREKA" ${this.departmentFilter === 'EVREKA' ? 'selected' : ''}>EVREKA Danışmanlık</option>
                    <option value="HUKUK" ${this.departmentFilter === 'HUKUK' ? 'selected' : ''}>EVREKA Hukuk</option>
                </select>
            </div>

            <div class="col-lg-2 mb-3">
                <button type="button" id="btnGenerateReport" class="btn btn-success btn-block font-weight-bold"
                    style="white-space:nowrap;" ${(this.selectAllClients || this.selectedClients.size > 0) ? '' : 'disabled'}>
                    <i class="fas fa-play mr-1"></i> Üret
                </button>
            </div>

            <div class="col-12 mb-1">
                <label class="font-weight-bold text-dark mb-2">Kapsamdaki Müvekkiller</label>
                <div id="frSelectedClients" class="p-2 border rounded d-flex flex-wrap align-items-center"
                    style="gap:8px;min-height:48px;background:#f8faff;"></div>
                <small class="text-muted mt-2 d-block">
                    <i class="fas fa-info-circle mr-1 text-primary"></i>
                    Seçilen <strong>Mutabakat Tarihi</strong> itibarıyla bakiyesi bulunan kayıtlar <em>Müşteri Ödeme Tarihi</em> baz alınarak hesaplanır. Her müvekkil için <strong>Mutabakat Formu</strong> ve <strong>Ek-1 Detay Dökümü</strong> ayrı antetli PDF olarak hazırlanır.
                </small>
            </div>
        `;

        this._renderSelectedTags();

        const searchInput = document.getElementById('frClientSearch');
        const resultsBox = document.getElementById('frClientResults');
        const allSwitch = document.getElementById('frSelectAllClients');

        allSwitch.addEventListener('change', (e) => {
            this.selectAllClients = e.target.checked;
            searchInput.disabled = this.selectAllClients;
            if (this.selectAllClients) {
                searchInput.value = '';
                resultsBox.style.display = 'none';
            }
            this._renderSelectedTags();
        });

        searchInput.addEventListener('input', () => {
            clearTimeout(this.searchTimer);
            const token = ++this.searchSequence;
            const term = searchInput.value.trim();
            if (term.length < 2) {
                resultsBox.style.display = 'none';
                resultsBox.textContent = '';
                return;
            }
            this.searchTimer = setTimeout(() => this._searchClients(term, token, resultsBox), 300);
        });

        resultsBox.addEventListener('click', (event) => {
            const btn = event.target.closest('button[data-person-id]');
            if (!btn) return;
            this.selectedClients.set(btn.dataset.personId, btn.dataset.personName);
            this._renderSelectedTags();
            searchInput.value = '';
            resultsBox.style.display = 'none';
            ++this.searchSequence;
        });

        document.addEventListener('click', (event) => {
            if (!resultsBox.contains(event.target) && event.target !== searchInput) {
                resultsBox.style.display = 'none';
            }
        });

        document.getElementById('frSelectedClients').addEventListener('click', (event) => {
            const removeBtn = event.target.closest('button[data-remove-person]');
            if (!removeBtn) return;
            this.selectedClients.delete(removeBtn.dataset.removePerson);
            this._renderSelectedTags();
        });

        document.getElementById('frReconciliationDate').addEventListener('change', (e) => {
            this.reconciliationDate = e.target.value;
        });

        document.getElementById('frDepartment').addEventListener('change', (e) => {
            this.departmentFilter = e.target.value;
        });

        document.getElementById('btnGenerateReport').addEventListener('click', () => {
            window.MainReportController?.executeReport(this);
        });
    }

    async _searchClients(term, token, resultsBox) {
        try {
            const escapedTerm = term.replace(/[%_\\]/g, '\\$&');
            const { data, error } = await supabase
                .from('persons')
                .select('id, name, tax_no, tckn')
                .ilike('name', `%${escapedTerm}%`)
                .order('name')
                .limit(25);

            if (token !== this.searchSequence || !resultsBox.isConnected) return;
            if (error) throw error;

            if (!data?.length) {
                resultsBox.innerHTML = '<div class="p-3 text-muted small">Eşleşen müvekkil bulunamadı.</div>';
            } else {
                resultsBox.innerHTML = data.map((p) => {
                    const taxInfo = p.tax_no || p.tckn ? ` · VKN/TCKN: ${escapeHtml(p.tax_no || p.tckn)}` : '';
                    return `
                        <button type="button" class="list-group-item list-group-item-action"
                            data-person-id="${escapeHtml(p.id)}" data-person-name="${escapeHtml(p.name)}">
                            <span class="font-weight-bold">${escapeHtml(p.name)}</span>
                            <small class="text-muted ml-1">${taxInfo}</small>
                        </button>`;
                }).join('');
            }
            resultsBox.style.display = 'block';
        } catch (err) {
            if (token !== this.searchSequence || !resultsBox.isConnected) return;
            console.error('[FinancialReconciliationReport] Müvekkil arama hatası:', err);
            resultsBox.innerHTML = '<div class="p-3 text-danger small">Arama sırasında hata oluştu.</div>';
            resultsBox.style.display = 'block';
        }
    }

    _renderSelectedTags() {
        const box = document.getElementById('frSelectedClients');
        if (!box) return;

        if (this.selectAllClients) {
            box.innerHTML = `<span class="badge badge-primary px-3 py-2" style="font-size:0.9em;">
                <i class="fas fa-users mr-1"></i> Tüm Müvekkiller Seçili (Bakiyesi Bulunan Tüm Cari Hesaplar Listelenir)
            </span>`;
        } else if (this.selectedClients.size > 0) {
            box.innerHTML = Array.from(this.selectedClients, ([id, name]) => `
                <span class="d-inline-flex align-items-center border rounded bg-white px-2 py-1" style="gap:8px;">
                    <span class="font-weight-bold text-dark small">${escapeHtml(name)}</span>
                    <button type="button" class="btn btn-link btn-sm text-danger p-0" data-remove-person="${escapeHtml(id)}">&times;</button>
                </span>
            `).join('');
        } else {
            box.innerHTML = '<span class="text-muted small px-2">Henüz müvekkil seçilmedi. Yukarıdan arayıp ekleyin veya "Tüm Müvekkiller" seçeneğini açın.</span>';
        }

        const btn = document.getElementById('btnGenerateReport');
        if (btn) btn.disabled = !(this.selectAllClients || this.selectedClients.size > 0);
    }

    _isInvoiceActive(inv) {
        const sys = String(inv.status || '').toLowerCase().trim();
        const kol = String(inv.kolaybi_status || '').toLowerCase().trim();
        const invalidTokens = ['cancel', 'iptal', 'reject', 'decline', 'red', 'fail', 'error', 'not_found'];
        if (invalidTokens.some((t) => sys.includes(t) || kol.includes(t))) return false;
        if ((sys === 'draft' || sys === 'ready_to_send') && (!kol || ['draft', 'taslak', 'ready', 'preparing'].some((t) => kol.includes(t)))) {
            return false;
        }
        return true;
    }

    _computeAccrualTotalByCurrency(acc, person) {
        if (acc.single_item_invoice === true && Number(acc.single_item_invoice_amount) > 0) {
            const cur = normalizeCurrency(acc.single_item_invoice_currency || 'TRY');
            return { [cur]: Number(acc.single_item_invoice_amount) };
        }

        if (Array.isArray(acc.total_amount) && acc.total_amount.length > 0) {
            const map = {};
            acc.total_amount.forEach((entry) => {
                const amt = Number(entry?.amount) || 0;
                const cur = normalizeCurrency(entry?.currency || 'TRY');
                if (amt > 0) map[cur] = (map[cur] || 0) + amt;
            });
            if (Object.keys(map).length > 0) return map;
        }

        const items = Array.isArray(acc.accrual_items) ? acc.accrual_items : [];
        if (items.length > 0) {
            const isTevkifatli = person?.has_tevkifat === true;
            const map = {};
            items.forEach((i) => {
                const qty = Number(i.quantity) || 1;
                const price = Number(i.unit_price) || 0;
                const vat = Number(i.vat_rate) || 0;
                const cur = normalizeCurrency(i.currency || 'TRY');
                const isSrv = i.fee_type === 'Hizmet' || i.fee_type === 'Hukuk Danışmanlık';
                const effectiveVat = (isTevkifatli && isSrv) ? vat * 0.1 : vat;
                const gross = (qty * price) * (1 + effectiveVat / 100);
                if (gross > 0) map[cur] = (map[cur] || 0) + gross;
            });
            if (Object.keys(map).length > 0) return map;
        }

        return {};
    }

    _computeOpenBalanceAsOf(acc, totalMap, asOfDateISO) {
        const status = String(acc.status || 'unpaid').toLowerCase().trim();
        if (status === 'cancelled') return null;

        const paymentDateISO = toISODateOnly(acc.payment_date || acc.details?.paymentDate);

        if (status === 'unpaid') {
            return { openMap: { ...totalMap }, statusLabel: 'Ödenmedi', paidAfterCutoff: false };
        }

        if (status === 'paid') {
            if (paymentDateISO && paymentDateISO > asOfDateISO) {
                return {
                    openMap: { ...totalMap },
                    statusLabel: `Mutabakat Sonrası Ödendi (${formatDateTR(paymentDateISO)})`,
                    paidAfterCutoff: true
                };
            }
            return null;
        }

        if (status === 'partially_paid') {
            if (paymentDateISO && paymentDateISO > asOfDateISO) {
                return {
                    openMap: { ...totalMap },
                    statusLabel: `Mutabakat Sonrası Kısmi Ödeme (${formatDateTR(paymentDateISO)})`,
                    paidAfterCutoff: true
                };
            }
            const remArr = Array.isArray(acc.remaining_amount) ? acc.remaining_amount : [];
            const remMap = {};
            remArr.forEach((r) => {
                const amt = Number(r?.amount) || 0;
                const cur = normalizeCurrency(r?.currency || 'TRY');
                if (amt > 0.009) remMap[cur] = (remMap[cur] || 0) + amt;
            });
            if (Object.keys(remMap).length === 0) return null;
            return { openMap: remMap, statusLabel: 'Kısmen Ödendi', paidAfterCutoff: false };
        }

        return { openMap: { ...totalMap }, statusLabel: 'Ödenmedi', paidAfterCutoff: false };
    }

    async fetchData() {
        if (!this.reconciliationDate) throw new Error('Lütfen Mutabakat Tarihi seçiniz.');
        if (this.reconciliationDate < MIN_INVOICE_DATE) {
            throw new Error('Mutabakat tarihi 01.09.2026 tarihinden önce olamaz.');
        }
        if (!this.selectAllClients && this.selectedClients.size === 0) {
            throw new Error('Lütfen en az bir müvekkil seçin veya "Tüm Müvekkiller" seçeneğini işaretleyin.');
        }

        const asOfISO = this.reconciliationDate;
        const selectedIds = this.selectAllClients ? null : Array.from(this.selectedClients.keys());

        let invQuery = supabase
            .from('invoices')
            .select('*')
            .or(`invoice_date.gte.${MIN_INVOICE_DATE},and(invoice_date.is.null,created_at.gte.${MIN_INVOICE_DATE}T00:00:00Z)`)
            .order('invoice_date', { ascending: true });

        if (selectedIds) {
            invQuery = invQuery.in('client_id', selectedIds);
        }

        const { data: rawInvoices, error: invErr } = await invQuery.limit(10000);
        if (invErr) throw new Error('Faturalar okunamadı: ' + invErr.message);

        const validInvoices = (rawInvoices || []).filter((inv) => {
            if (!this._isInvoiceActive(inv)) return false;
            const effDate = toISODateOnly(inv.invoice_date) || toISODateOnly(inv.created_at);
            if (!effDate) return false;
            return effDate >= MIN_INVOICE_DATE && effDate <= asOfISO;
        });

        if (validInvoices.length === 0) {
            this.clientSummaries = [];
            return;
        }

        const invoiceById = new Map(validInvoices.map((inv) => [String(inv.id), inv]));
        const invoiceIds = Array.from(invoiceById.keys());

        const links = [];
        for (let i = 0; i < invoiceIds.length; i += 200) {
            const chunk = invoiceIds.slice(i, i + 200);
            const { data: lData, error: lErr } = await supabase
                .from('accrual_invoices')
                .select('accrual_id, invoice_id')
                .in('invoice_id', chunk);
            if (lErr) throw new Error('Fatura-tahakkuk bağlantıları okunamadı: ' + lErr.message);
            if (lData) links.push(...lData);
        }

        const accrualIds = [...new Set(links.map((l) => String(l.accrual_id)).filter(Boolean))];
        if (accrualIds.length === 0) {
            this.clientSummaries = [];
            return;
        }

        const accruals = [];
        for (let i = 0; i < accrualIds.length; i += 150) {
            const chunk = accrualIds.slice(i, i + 150);
            const { data: aData, error: aErr } = await supabase
                .from('accruals')
                .select('*, accrual_items(*)')
                .in('id', chunk);
            if (aErr) throw new Error('Tahakkuk detayları okunamadı: ' + aErr.message);
            if (aData) accruals.push(...aData);
        }

        const filteredAccruals = accruals.filter((acc) => {
            if (this.departmentFilter === 'ALL') return true;
            const dept = String(acc.department || 'EVREKA').toUpperCase();
            return dept === this.departmentFilter;
        });

        const taskIds = [...new Set(filteredAccruals.map((a) => String(a.task_id || '')).filter((id) => id && id !== 'null'))];
        const taskMap = new Map();
        for (let i = 0; i < taskIds.length; i += 150) {
            const chunk = taskIds.slice(i, i + 150);
            const { data: tData } = await supabase
                .from('v_tasks_dashboard')
                .select('id, title, ip_record_id, iprecordApplicationNo, iprecordTitle, details')
                .in('id', chunk);
            for (const t of (tData || [])) {
                taskMap.set(String(t.id), t);
            }
        }

        const clientIdsSet = new Set();
        validInvoices.forEach((inv) => { if (inv.client_id) clientIdsSet.add(String(inv.client_id)); });
        filteredAccruals.forEach((acc) => {
            if (acc.service_invoice_party_id) clientIdsSet.add(String(acc.service_invoice_party_id));
            if (acc.tp_invoice_party_id) clientIdsSet.add(String(acc.tp_invoice_party_id));
        });

        const personMap = new Map();
        const allClientIds = Array.from(clientIdsSet);
        for (let i = 0; i < allClientIds.length; i += 150) {
            const chunk = allClientIds.slice(i, i + 150);
            const { data: pData } = await supabase
                .from('persons')
                .select('id, name, address, province, district, country_code, tax_office, tax_no, tckn, email, has_tevkifat')
                .in('id', chunk);
            for (const p of (pData || [])) {
                personMap.set(String(p.id), p);
            }
        }

        const invoicesByAccrual = new Map();
        links.forEach((l) => {
            const aId = String(l.accrual_id);
            const inv = invoiceById.get(String(l.invoice_id));
            if (!inv) return;
            if (!invoicesByAccrual.has(aId)) invoicesByAccrual.set(aId, []);
            invoicesByAccrual.get(aId).push(inv);
        });

        const summaryByClient = new Map();

        for (const acc of filteredAccruals) {
            const accId = String(acc.id);
            const linkedInvs = invoicesByAccrual.get(accId) || [];
            if (linkedInvs.length === 0) continue;

            const primaryInv = linkedInvs[0];
            const clientId = String(primaryInv.client_id || acc.service_invoice_party_id || acc.tp_invoice_party_id || '');
            if (!clientId) continue;
            if (selectedIds && !selectedIds.includes(clientId)) continue;

            const person = personMap.get(clientId) || { id: clientId, name: this.selectedClients.get(clientId) || 'Bilinmeyen Müvekkil' };
            const totalMap = this._computeAccrualTotalByCurrency(acc, person);
            const balanceEval = this._computeOpenBalanceAsOf(acc, totalMap, asOfISO);

            if (!balanceEval || Object.keys(balanceEval.openMap).length === 0) continue;

            const invNos = [...new Set(linkedInvs.map((inv) => inv.invoice_no || inv.kolaybi_invoice_id).filter(Boolean))];
            const invoiceNoDisplay = invNos.length > 0 ? invNos.join(', ') : (acc.evreka_invoice_no || '-');
            const earliestInvDate = linkedInvs
                .map((inv) => toISODateOnly(inv.invoice_date) || toISODateOnly(inv.created_at))
                .filter(Boolean)
                .sort()[0] || '';

            const task = acc.task_id ? taskMap.get(String(acc.task_id)) : null;
            const appNo = task?.iprecordApplicationNo || '-';
            const markName = task?.iprecordTitle || '';
            const rawSubject = acc.invoice_description || acc.description || acc.subject || task?.title || 'Fikri Mülkiyet / Danışmanlık Hizmeti';
            const fileRef = [appNo !== '-' ? appNo : null, markName || null].filter(Boolean).join(' - ') || '-';

            const paidMap = {};
            Object.entries(totalMap).forEach(([cur, totAmt]) => {
                const openAmt = balanceEval.openMap[cur] || 0;
                const paidAmt = Math.max(0, totAmt - openAmt);
                if (paidAmt > 0.009) paidMap[cur] = paidAmt;
            });

            if (!summaryByClient.has(clientId)) {
                summaryByClient.set(clientId, {
                    clientId,
                    person,
                    clientName: person.name || 'Bilinmeyen Müvekkil',
                    taxOffice: person.tax_office || '',
                    taxNo: person.tax_no || person.tckn || '',
                    invoicesSet: new Set(),
                    departmentsSet: new Set(),
                    totalInvoicedMap: {},
                    totalPaidMap: {},
                    totalOpenMap: {},
                    items: []
                });
            }

            const group = summaryByClient.get(clientId);
            linkedInvs.forEach((inv) => group.invoicesSet.add(String(inv.invoice_no || inv.id)));
            group.departmentsSet.add(String(acc.department || 'EVREKA').toUpperCase());

            Object.entries(totalMap).forEach(([c, a]) => { group.totalInvoicedMap[c] = (group.totalInvoicedMap[c] || 0) + a; });
            Object.entries(paidMap).forEach(([c, a]) => { group.totalPaidMap[c] = (group.totalPaidMap[c] || 0) + a; });
            Object.entries(balanceEval.openMap).forEach(([c, a]) => { group.totalOpenMap[c] = (group.totalOpenMap[c] || 0) + a; });

            group.items.push({
                accrualId: accId,
                invoiceNo: invoiceNoDisplay,
                invoiceDateISO: earliestInvDate,
                invoiceDateTR: formatDateTR(earliestInvDate),
                orderCode: acc.order_code || '',
                department: String(acc.department || 'EVREKA').toUpperCase(),
                fileRef,
                subject: rawSubject,
                paymentDateTR: acc.payment_date ? formatDateTR(acc.payment_date) : '-',
                statusLabel: balanceEval.statusLabel,
                paidAfterCutoff: balanceEval.paidAfterCutoff,
                totalMap,
                paidMap,
                openMap: balanceEval.openMap
            });
        }

        this.clientSummaries = Array.from(summaryByClient.values())
            .map((g) => {
                g.items.sort((a, b) => String(a.invoiceDateISO).localeCompare(String(b.invoiceDateISO)) || String(a.invoiceNo).localeCompare(String(b.invoiceNo)));
                return g;
            })
            .sort((a, b) => a.clientName.localeCompare(b.clientName, 'tr'));
    }

    renderTable(containerId, theadId, tbodyId) {
        const thead = document.getElementById(theadId);
        const tbody = document.getElementById(tbodyId);
        const titleEl = document.getElementById('reportResultTitle');

        const grandOpenMap = {};
        let totalInvoiceCount = 0;
        let totalAccrualCount = 0;
        this.clientSummaries.forEach((c) => {
            totalInvoiceCount += c.invoicesSet.size;
            totalAccrualCount += c.items.length;
            Object.entries(c.totalOpenMap).forEach(([cur, amt]) => {
                grandOpenMap[cur] = (grandOpenMap[cur] || 0) + amt;
            });
        });

        if (titleEl) {
            titleEl.innerHTML = `Finansal Mutabakat Özeti <small class="text-muted ml-2">(${formatDateTR(this.reconciliationDate)} İtibarıyla · ${this.clientSummaries.length} Müvekkil)</small>`;
        }

        const pdfBtn = document.getElementById('btnExportPDF');
        if (pdfBtn) {
            pdfBtn.innerHTML = this.clientSummaries.length > 1
                ? `<i class="fas fa-file-archive mr-1"></i> Mutabakat & Detay PDF (ZIP İndir - ${this.clientSummaries.length} Firma)`
                : `<i class="fas fa-file-archive mr-1"></i> Mutabakat & Detay (2 Ayrı PDF · ZIP İndir)`;
        }

        document.getElementById('finRecSummaryBanner')?.remove();
        const tableResponsive = document.getElementById('dynamicReportTable')?.closest('.table-responsive');
        if (tableResponsive && this.clientSummaries.length > 0) {
            const banner = document.createElement('div');
            banner.id = 'finRecSummaryBanner';
            banner.className = 'mx-3 mt-3 p-3 rounded d-flex flex-wrap justify-content-between align-items-center';
            banner.style.cssText = 'background:#f8fafd;border:1px solid #dce4f2;border-left:4px solid #1e3c72;';
            banner.innerHTML = `
                <div>
                    <span class="text-muted small font-weight-bold text-uppercase d-block">Mutabakat Tarihi</span>
                    <strong class="text-dark">${escapeHtml(formatDateTR(this.reconciliationDate))} İtibarıyla</strong>
                    <span class="text-muted small ml-2">(${totalInvoiceCount} Fatura / ${totalAccrualCount} Kalem)</span>
                </div>
                <div class="text-right mt-2 mt-sm-0">
                    <span class="text-muted small font-weight-bold text-uppercase d-block">Toplam Mutabakat Bakiyesi</span>
                    <span class="font-weight-bold" style="font-size:1.15em;color:#1e3c72;">${escapeHtml(formatCurrencyMap(grandOpenMap))}</span>
                </div>
            `;
            tableResponsive.insertAdjacentElement('beforebegin', banner);
        }

        thead.innerHTML = `
            <tr>
                <th style="width:45px;"></th>
                <th>Müvekkil Unvanı</th>
                <th>VKN / TCKN</th>
                <th class="text-center">Fatura Sayısı</th>
                <th class="text-right">Faturalanan Toplam</th>
                <th class="text-right">Ödenen (${escapeHtml(formatDateTR(this.reconciliationDate))} Öncesi)</th>
                <th class="text-right">Mutabakat Bakiyesi</th>
                <th class="text-center">Tekil PDF İndir</th>
            </tr>
        `;

        if (this.clientSummaries.length === 0) {
            tbody.innerHTML = `<tr><td colspan="8" class="text-center py-5 text-muted">
                <strong>${escapeHtml(formatDateTR(this.reconciliationDate))}</strong> tarihi itibarıyla bakiyesi bulunan herhangi bir kayıt bulunamadı.
            </td></tr>`;
            return;
        }

        if (!this._tbodyListenerBound) {
            this._tbodyListenerBound = true;
            tbody.addEventListener('click', async (e) => {
                if (window.MainReportController?.currentStrategy !== this) return;

                const singlePdfBtn = e.target.closest('.btn-single-rec-pdf');
                if (singlePdfBtn) {
                    e.stopPropagation();
                    const cid = singlePdfBtn.dataset.clientId;
                    const mode = singlePdfBtn.dataset.pdfMode || 'both'; // 'summary' | 'detail' | 'both'
                    const clientGroup = this.clientSummaries.find((c) => c.clientId === cid);
                    if (clientGroup) {
                        singlePdfBtn.disabled = true;
                        const prevHtml = singlePdfBtn.innerHTML;
                        singlePdfBtn.innerHTML = '<i class="fas fa-spinner fa-spin"></i>';
                        try {
                            await this._downloadSingleClientPDFs(clientGroup, mode);
                        } catch (err) {
                            console.error('[FinancialReconciliationReport] Tekil PDF hatası:', err);
                            alert('PDF indirilirken hata oluştu: ' + err.message);
                        } finally {
                            singlePdfBtn.disabled = false;
                            singlePdfBtn.innerHTML = prevHtml;
                        }
                    }
                    return;
                }

                const toggleRow = e.target.closest('tr[data-toggle-client]');
                if (toggleRow) {
                    const cid = toggleRow.dataset.toggleClient;
                    if (this.expandedClients.has(cid)) this.expandedClients.delete(cid);
                    else this.expandedClients.add(cid);
                    this._renderBodyRows(tbody);
                }
            });
        }

        this._renderBodyRows(tbody);
    }

    _renderBodyRows(tbody) {
        tbody.innerHTML = this.clientSummaries.map((group) => {
            const isOpen = this.expandedClients.has(group.clientId);
            const icon = isOpen ? 'fa-chevron-down text-primary' : 'fa-chevron-right text-muted';

            const detailRowsHtml = isOpen ? `
                <tr class="bg-light">
                    <td colspan="8" class="p-3">
                        <div class="bg-white border rounded p-3 shadow-sm">
                            <h6 class="font-weight-bold mb-2" style="color:#1e3c72;font-size:0.9em;">
                                <i class="fas fa-list-ul mr-1"></i> Ek-1 Döküm Önizlemesi — ${escapeHtml(group.clientName)}
                            </h6>
                            <table class="table table-sm table-bordered mb-0" style="font-size:0.85em;">
                                <thead class="thead-light">
                                    <tr>
                                        <th>#</th>
                                        <th>Fatura Tarihi</th>
                                        <th>Fatura No</th>
                                        <th>Tahakkuk</th>
                                        <th>Dosya / Marka</th>
                                        <th>Açıklama</th>
                                        <th>Durum</th>
                                        <th class="text-right">Tutar</th>
                                        <th class="text-right">Kalan Bakiye</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    ${group.items.map((it, idx) => `
                                        <tr>
                                            <td>${idx + 1}</td>
                                            <td style="white-space:nowrap;">${escapeHtml(it.invoiceDateTR)}</td>
                                            <td class="font-weight-bold text-primary" style="white-space:nowrap;">${escapeHtml(it.invoiceNo)}</td>
                                            <td>#${escapeHtml(it.accrualId)}</td>
                                            <td>${escapeHtml(it.fileRef)}</td>
                                            <td>${escapeHtml(it.subject)}</td>
                                            <td><span class="badge ${it.paidAfterCutoff ? 'badge-info' : 'badge-warning text-dark'}">${escapeHtml(it.statusLabel)}</span></td>
                                            <td class="text-right" style="white-space:nowrap;">${escapeHtml(formatCurrencyMap(it.totalMap))}</td>
                                            <td class="text-right font-weight-bold text-danger" style="white-space:nowrap;">${escapeHtml(formatCurrencyMap(it.openMap))}</td>
                                        </tr>
                                    `).join('')}
                                </tbody>
                            </table>
                        </div>
                    </td>
                </tr>
            ` : '';

            return `
                <tr data-toggle-client="${escapeHtml(group.clientId)}" style="cursor:pointer;" title="Fatura dökümünü görmek için tıklayın">
                    <td class="text-center align-middle"><i class="fas ${icon}"></i></td>
                    <td class="align-middle font-weight-bold text-dark">${escapeHtml(group.clientName)}</td>
                    <td class="align-middle text-muted small">${escapeHtml(group.taxNo || '-')}</td>
                    <td class="align-middle text-center">
                        <span class="badge badge-pill badge-light border font-weight-bold">${group.invoicesSet.size} Fatura (${group.items.length} Kalem)</span>
                    </td>
                    <td class="align-middle text-right">${escapeHtml(formatCurrencyMap(group.totalInvoicedMap))}</td>
                    <td class="align-middle text-right text-success">${Object.keys(group.totalPaidMap).length ? escapeHtml(formatCurrencyMap(group.totalPaidMap)) : '-'}</td>
                    <td class="align-middle text-right font-weight-bold" style="color:#1e3c72;font-size:1.03em;">${escapeHtml(formatCurrencyMap(group.totalOpenMap))}</td>
                    <td class="align-middle text-center" style="white-space:nowrap;">
                        <div class="btn-group btn-group-sm" role="group">
                            <button type="button" class="btn btn-outline-primary btn-single-rec-pdf" data-client-id="${escapeHtml(group.clientId)}" data-pdf-mode="summary" title="Yalnızca Mutabakat Formu PDF İndir">
                                <i class="fas fa-file-signature mr-1"></i>Form
                            </button>
                            <button type="button" class="btn btn-outline-secondary btn-single-rec-pdf" data-client-id="${escapeHtml(group.clientId)}" data-pdf-mode="detail" title="Yalnızca Ek-1 Detay Dökümü PDF İndir">
                                <i class="fas fa-list-alt mr-1"></i>Detay
                            </button>
                            <button type="button" class="btn btn-outline-danger btn-single-rec-pdf" data-client-id="${escapeHtml(group.clientId)}" data-pdf-mode="both" title="Form ve Ek-1 Detay Dökümünü Beraber İndir (ZIP)">
                                <i class="fas fa-file-archive mr-1"></i>İkisi
                            </button>
                        </div>
                    </td>
                </tr>
                ${detailRowsHtml}
            `;
        }).join('');
    }

    async _getLogoBase64(isLawOnly = false) {
        const file = isLawOnly ? '/evreka-hukuk.png' : '/evreka-logo.png';
        if (this._cachedLogos[file] !== undefined) return this._cachedLogos[file];
        try {
            const res = await fetch(window.location.origin + file);
            if (!res.ok) throw new Error('Logo bulunamadı');
            const blob = await res.blob();
            const b64 = await new Promise((resolve, reject) => {
                const reader = new FileReader();
                reader.onloadend = () => resolve(reader.result);
                reader.onerror = reject;
                reader.readAsDataURL(blob);
            });
            this._cachedLogos[file] = b64;
            return b64;
        } catch (_) {
            this._cachedLogos[file] = '';
            return '';
        }
    }

    _getCompanyHeaderParts(clientGroup, base64Logo, logoMaxHeight = 55) {
        const isLawOnly = clientGroup.departmentsSet.size === 1 && clientGroup.departmentsSet.has('HUKUK');
        const logoHtml = base64Logo
            ? `<img src="${base64Logo}" alt="EVREKA" style="max-height: ${logoMaxHeight}px; object-fit: contain; margin-bottom: 14px;">`
            : `<h1 style="margin: 0 0 12px 0; font-size: 26px; color: #1e3c72; letter-spacing: 2px;">EVREKA</h1>`;

        const companyHeaderHtml = isLawOnly ? `
            <p style="margin: 0 0 8px 0; color: #333; font-size: 13px; font-weight: bold;">Av. ALİ KÜÇÜKŞAHİN — EVREKA Hukuk</p>
            <p style="margin: 2px 0; color: #666; font-size: 12px;">TCKN: 65536071542 | Çankaya V.D.</p>
            <p style="margin: 2px 0; color: #666; font-size: 12px;">YDA CENTER, Kızılırmak Mah. 1443. Cadde, 9/A3 Lobi</p>
            <p style="margin: 2px 0; color: #666; font-size: 12px;">8. Kat No:281 Çankaya / ANKARA</p>
            <p style="margin: 2px 0; color: #666; font-size: 12px;">alikucuksahin@evrekapatent.com</p>
        ` : `
            <p style="margin: 0 0 8px 0; color: #333; font-size: 13px; font-weight: bold;">EVREKA GROUP DANIŞMANLIK TİCARET LİMİTED ŞİRKETİ</p>
            <p style="margin: 2px 0; color: #666; font-size: 12px;">Vergi No: 3830788579</p>
            <p style="margin: 2px 0; color: #666; font-size: 12px;">YDA CENTER, Kızılırmak Mahallesi Dumlupınar Bulvarı</p>
            <p style="margin: 2px 0; color: #666; font-size: 12px;">1443. Cadde 9/A3 Lobi 8.Kat No:281 Çankaya / ANKARA</p>
            <p style="margin: 2px 0; color: #666; font-size: 12px;">info@evrekagroup.com</p>
        `;

        return { logoHtml, companyHeaderHtml };
    }

    // 1. AYRI PDF: ANA MUTABAKAT FORMU (Fatura tarihi ve "açık fatura" notasyonu kaldırıldı)
    _buildSummaryPdfHtml(clientGroup, base64Logo, docRefNo, includeAppendixRef = false) {
        const person = clientGroup.person || {};
        const asOfTR = formatDateTR(this.reconciliationDate);
        const todayTR = formatDateTR(new Date().toISOString().slice(0, 10));
        const { logoHtml, companyHeaderHtml } = this._getCompanyHeaderParts(clientGroup, base64Logo, 50);

        const currencies = Object.keys(clientGroup.totalOpenMap)
            .filter((c) => Number(clientGroup.totalOpenMap[c]) > 0.009)
            .sort((a, b) => {
                const ia = CURRENCY_ORDER.indexOf(a);
                const ib = CURRENCY_ORDER.indexOf(b);
                return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib) || a.localeCompare(b);
            });

        const summaryRowsHtml = currencies.map((cur) => {
            const invTot = clientGroup.totalInvoicedMap[cur] || 0;
            const paidTot = clientGroup.totalPaidMap[cur] || 0;
            const openTot = clientGroup.totalOpenMap[cur] || 0;
            return `
                <tr>
                    <td style="padding: 8px 10px; border-bottom: 1px solid #ddd; color: #333; font-size: 12px; font-weight: bold;">${escapeHtml(cur)} Hesabı</td>
                    <td style="padding: 8px 10px; border-bottom: 1px solid #ddd; text-align: right; color: #666; font-size: 12px;">${escapeHtml(formatAmount(invTot, cur))}</td>
                    <td style="padding: 8px 10px; border-bottom: 1px solid #ddd; text-align: right; color: #666; font-size: 12px;">${escapeHtml(formatAmount(paidTot, cur))}</td>
                    <td style="padding: 8px 10px; border-bottom: 1px solid #ddd; text-align: right; color: #1e3c72; font-size: 12.5px; font-weight: bold;">${escapeHtml(formatAmount(openTot, cur))}</td>
                    <td style="padding: 8px 10px; border-bottom: 1px solid #ddd; text-align: center; color: #333; font-size: 12px; font-weight: bold;">BORÇ</td>
                </tr>
            `;
        }).join('');

        // Toplam Mutabakat Bakiyesi için dövizleri alt alta sırala
        const stackedTotalCurrenciesHtml = (currencies.length > 0 ? currencies : ['TRY'])
            .map((cur) => {
                const amt = clientGroup.totalOpenMap[cur] || 0;
                return `<div style="line-height: 1.5; white-space: nowrap;">${escapeHtml(formatAmount(amt, cur))}</div>`;
            })
            .join('');

        const taxLine = [
            person.tax_office ? `${escapeHtml(person.tax_office)} V.D.` : null,
            clientGroup.taxNo ? `VKN/TCKN: ${escapeHtml(clientGroup.taxNo)}` : null
        ].filter(Boolean).join(' · ');

        const locationLine = [person.district, person.province, person.country_code].filter(Boolean).join(' / ');

        const appendixSentenceHtml = includeAppendixRef
            ? ' Bakiyeyi oluşturan ayrıntılı döküm ekte sunulan <strong>Ek-1 Fatura ve Tahakkuk Detay Dökümü</strong> belgesinde yer almaktadır.'
            : '';

        return `
            <div class="fin-rec-pdf-root" style="font-family: 'Helvetica Neue', Helvetica, Arial, sans-serif; background: white; width: 794px; margin: 0 auto; padding: 22px 42px 18px 42px; box-sizing: border-box; color: #333;">
                <div style="display: flex; justify-content: space-between; align-items: flex-start; margin-bottom: 18px;">
                    <div style="width: 56%;">
                        ${logoHtml}
                        ${companyHeaderHtml}
                    </div>
                    <div style="width: 40%; text-align: left;">
                        <h2 style="font-size: 18px; color: #1e3c72; margin: 0 0 12px 0; font-weight: bold; letter-spacing: 1.2px;">FİNANSAL MUTABAKAT FORMU</h2>
                        <table style="width: 100%; border-collapse: collapse;">
                            <tr>
                                <td style="padding: 3px 10px 3px 0; color: #333; font-size: 12px; font-weight: bold;">Referans No:</td>
                                <td style="padding: 3px 0; color: #666; font-size: 12px;">${escapeHtml(docRefNo)}</td>
                            </tr>
                            <tr>
                                <td style="padding: 3px 10px 3px 0; color: #333; font-size: 12px; font-weight: bold;">Düzenleme Tarihi:</td>
                                <td style="padding: 3px 0; color: #666; font-size: 12px;">${escapeHtml(todayTR)}</td>
                            </tr>
                            <tr>
                                <td style="padding: 3px 10px 3px 0; color: #333; font-size: 12px; font-weight: bold;">Mutabakat Tarihi:</td>
                                <td style="padding: 3px 0; color: #1e3c72; font-size: 12px; font-weight: bold;">${escapeHtml(asOfTR)}</td>
                            </tr>
                        </table>
                    </div>
                </div>

                <div style="margin-bottom: 14px; width: 75%;">
                    <p style="margin: 0 0 3px 0; color: #666; font-size: 12px;">Sayın,</p>
                    <p style="margin: 0 0 3px 0; color: #333; font-size: 14px; font-weight: bold;">${escapeHtml(clientGroup.clientName)}</p>
                    ${person.address ? `<p style="margin: 0 0 2px 0; line-height: 1.4; color: #666; font-size: 12px;">${escapeHtml(person.address)}</p>` : ''}
                    ${locationLine ? `<p style="margin: 0 0 2px 0; color: #666; font-size: 12px;">${escapeHtml(locationLine)}</p>` : ''}
                    ${taxLine ? `<p style="margin: 2px 0 0 0; color: #666; font-size: 12px;">${taxLine}</p>` : ''}
                </div>

                <div style="background-color: #f9f9f9; padding: 10px 14px; margin-bottom: 14px; border-left: 4px solid #1e3c72; line-height: 1.5; color: #555; font-size: 12px;">
                    Şirketimiz nezdinde tutulan cari hesap kayıtlarına göre, <strong>${escapeHtml(asOfTR)}</strong> tarihi itibarıyla firmanıza ait cari hesap bakiyesi aşağıda bilgilerinize sunulmuştur.${appendixSentenceHtml}<br>
                    Belirtilen bakiye ile mutabık olup olmadığınızı aşağıdaki mutabakat onay bölümünü doldurarak, kaşeli ve imzalı şekilde tarafımıza iletmenizi rica ederiz.
                </div>

                <table style="width: 100%; border-collapse: collapse; margin-bottom: 10px;">
                    <thead>
                        <tr>
                            <th style="background-color: #f4f4f4; padding: 8px 10px; border-bottom: 2px solid #ddd; border-top: 2px solid #ddd; text-align: left; color: #333; font-size: 12px; font-weight: bold;">Döviz Cinsi</th>
                            <th style="background-color: #f4f4f4; padding: 8px 10px; border-bottom: 2px solid #ddd; border-top: 2px solid #ddd; text-align: right; color: #333; font-size: 12px; font-weight: bold;">Borç Toplamı</th>
                            <th style="background-color: #f4f4f4; padding: 8px 10px; border-bottom: 2px solid #ddd; border-top: 2px solid #ddd; text-align: right; color: #333; font-size: 12px; font-weight: bold;">Alacak Toplamı</th>
                            <th style="background-color: #f4f4f4; padding: 8px 10px; border-bottom: 2px solid #ddd; border-top: 2px solid #ddd; text-align: right; color: #333; font-size: 12px; font-weight: bold;">Mutabakat Bakiyesi (${escapeHtml(asOfTR)})</th>
                            <th style="background-color: #f4f4f4; padding: 8px 10px; border-bottom: 2px solid #ddd; border-top: 2px solid #ddd; text-align: center; color: #333; font-size: 12px; font-weight: bold;">Bakiye Yönü</th>
                        </tr>
                    </thead>
                    <tbody>
                        ${summaryRowsHtml}
                    </tbody>
                </table>

                <!-- Tam Satıra Yayılmış ve Dövizleri Alt Alta Sıralayan Toplam Mutabakat Bakiyesi -->
                <table style="width: 100%; border-collapse: collapse; margin-bottom: 14px; page-break-inside: avoid;">
                    <tr>
                        <td style="padding: 9px 12px; color: #333; font-size: 12.5px; font-weight: bold; border-top: 2px solid #1e3c72; border-bottom: 1px solid #dce4f2; background: #f8fafd; vertical-align: middle;">
                            TOPLAM MUTABAKAT BAKİYESİ
                        </td>
                        <td style="padding: 9px 12px; color: #1e3c72; font-size: 13.5px; font-weight: bold; border-top: 2px solid #1e3c72; border-bottom: 1px solid #dce4f2; text-align: right; background: #f8fafd; vertical-align: middle;">
                            ${stackedTotalCurrenciesHtml}
                        </td>
                    </tr>
                </table>

                <!-- Mutabakat Yanıt / İmza Kutusu -->
                <div style="border: 1px solid #d6dce5; border-radius: 4px; padding: 12px 16px; margin-bottom: 10px; background: #fcfdff; page-break-inside: avoid;">
                    <p style="margin: 0 0 7px 0; color: #1e3c72; font-size: 12px; font-weight: bold; letter-spacing: 0.5px;">MUTABAKAT ONAY BEYANI</p>
                    <p style="margin: 0 0 10px 0; color: #555; font-size: 11.5px;">
                        Yukarıda belirtilen <strong>${escapeHtml(asOfTR)}</strong> tarihi itibarıyla toplam <strong>${escapeHtml(formatCurrencyMap(clientGroup.totalOpenMap))}</strong> borç bakiyesi konusunda;
                    </p>
                    <div style="display: flex; gap: 36px; margin-bottom: 8px; font-size: 12px; color: #333; font-weight: bold;">
                        <div><span style="display:inline-block;width:13px;height:13px;border:1.5px solid #333;vertical-align:middle;margin-right:7px;"></span> MUTABIKIZ</div>
                        <div><span style="display:inline-block;width:13px;height:13px;border:1.5px solid #333;vertical-align:middle;margin-right:7px;"></span> MUTABIK DEĞİLİZ (Fark / Hesap Ekstresi Ektedir)</div>
                    </div>
                    <p style="margin: 0 0 9px 0; color: #555; font-size: 11px; line-height: 1.45;">
                        Mutabık olunmaması halinde, mutabakat farkının tespit edilebilmesi için ilgili cari hesap ekstrenizi tarafımıza iletmenizi rica ederiz.
                    </p>
                    <div style="display: flex; justify-content: space-between; gap: 24px; padding-top: 8px; border-top: 1px dashed #ddd;">
                        <div style="width: 48%; font-size: 11px; color: #666; line-height: 1.6;">
                            <div><strong style="color:#333;">Not / Açıklama:</strong> .................................................................</div>
                            <div>.............................................................................................</div>
                        </div>
                        <div style="width: 48%; font-size: 11px; color: #666; line-height: 1.6;">
                            <div><strong style="color:#333;">Yetkili Adı Soyadı:</strong> .....................................................</div>
                            <div><strong style="color:#333;">Tarih / Kaşe / İmza:</strong></div>
                            <div style="height: 22px;"></div>
                        </div>
                    </div>
                </div>

                <p style="margin: 0; color: #777; font-size: 10px; line-height: 1.45; page-break-inside: avoid;">
                    * Vergi Usul Kanunu ve Türk Ticaret Kanunu uyarınca işbu mutabakat mektubuna tebliğ tarihinden itibaren 15 gün içerisinde yazılı itirazda bulunulmaması halinde kayıtlarımızla mutabık kalındığı kabul edilecektir. Mutabakat tarihi sonrasında yapılmış ödemeleriniz mevcutsa dikkate almamanızı rica ederiz.
                </p>
            </div>
        `;
    }

    // 2. AYRI PDF: EK-1 FATURA VE TAHAKKUK DETAY DÖKÜMÜ
    _buildDetailPdfHtml(clientGroup, base64Logo, docRefNo) {
        const asOfTR = formatDateTR(this.reconciliationDate);
        const todayTR = formatDateTR(new Date().toISOString().slice(0, 10));
        const { logoHtml, companyHeaderHtml } = this._getCompanyHeaderParts(clientGroup, base64Logo, 48);

        const detailRowsHtml = clientGroup.items.map((it, idx) => `
            <tr style="page-break-inside: avoid;">
                <td style="padding: 8px 6px; border-bottom: 1px solid #ddd; text-align: center; color: #666; font-size: 11px;">${idx + 1}</td>
                <td style="padding: 8px 6px; border-bottom: 1px solid #ddd; color: #666; font-size: 11px; white-space: nowrap;">${escapeHtml(it.invoiceDateTR)}</td>
                <td style="padding: 8px 6px; border-bottom: 1px solid #ddd; color: #333; font-size: 11px; font-weight: bold; white-space: nowrap;">${escapeHtml(it.invoiceNo)}</td>
                <td style="padding: 8px 6px; border-bottom: 1px solid #ddd; color: #666; font-size: 11px;">
                    <strong style="color:#333;">${escapeHtml(it.fileRef !== '-' ? it.fileRef : `#${it.accrualId}`)}</strong><br>
                    <span>${escapeHtml(it.subject)}</span>
                    ${it.orderCode ? `<br><span style="color:#1e3c72;">SAS/Sipariş: ${escapeHtml(it.orderCode)}</span>` : ''}
                </td>
                <td style="padding: 8px 6px; border-bottom: 1px solid #ddd; text-align: right; color: #666; font-size: 11px; white-space: nowrap;">${escapeHtml(formatCurrencyMap(it.totalMap))}</td>
                <td style="padding: 8px 6px; border-bottom: 1px solid #ddd; text-align: right; color: #666; font-size: 11px; white-space: nowrap;">${Object.keys(it.paidMap).length ? escapeHtml(formatCurrencyMap(it.paidMap)) : '-'}</td>
                <td style="padding: 8px 6px; border-bottom: 1px solid #ddd; text-align: right; color: #333; font-size: 11.5px; font-weight: bold; white-space: nowrap;">${escapeHtml(formatCurrencyMap(it.openMap))}</td>
            </tr>
        `).join('');

        return `
            <div class="fin-rec-pdf-root" style="font-family: 'Helvetica Neue', Helvetica, Arial, sans-serif; background: white; width: 794px; margin: 0 auto; padding: 38px 42px 35px 42px; box-sizing: border-box; color: #333;">
                <div style="display: flex; justify-content: space-between; align-items: flex-start; padding-bottom: 18px; margin-bottom: 22px; border-bottom: 2px solid #1e3c72;">
                    <div style="width: 54%;">
                        ${logoHtml}
                        ${companyHeaderHtml}
                    </div>
                    <div style="width: 43%; text-align: left;">
                        <h3 style="margin: 0 0 12px 0; font-size: 15.5px; color: #1e3c72; font-weight: bold; letter-spacing: 0.8px;">EK-1: FATURA VE TAHAKKUK DETAY DÖKÜMÜ</h3>
                        <table style="width: 100%; border-collapse: collapse;">
                            <tr>
                                <td style="padding: 3px 8px 3px 0; color: #333; font-size: 11.5px; font-weight: bold;">Müvekkil:</td>
                                <td style="padding: 3px 0; color: #333; font-size: 11.5px; font-weight: bold;">${escapeHtml(clientGroup.clientName)}</td>
                            </tr>
                            ${clientGroup.taxNo ? `
                            <tr>
                                <td style="padding: 3px 8px 3px 0; color: #333; font-size: 11.5px; font-weight: bold;">VKN / TCKN:</td>
                                <td style="padding: 3px 0; color: #666; font-size: 11.5px;">${escapeHtml(clientGroup.taxNo)}</td>
                            </tr>` : ''}
                            <tr>
                                <td style="padding: 3px 8px 3px 0; color: #333; font-size: 11.5px; font-weight: bold;">Referans No:</td>
                                <td style="padding: 3px 0; color: #666; font-size: 11.5px;">${escapeHtml(docRefNo)}</td>
                            </tr>
                            <tr>
                                <td style="padding: 3px 8px 3px 0; color: #333; font-size: 11.5px; font-weight: bold;">Mutabakat Tarihi:</td>
                                <td style="padding: 3px 0; color: #1e3c72; font-size: 11.5px; font-weight: bold;">${escapeHtml(asOfTR)}</td>
                            </tr>
                            <tr>
                                <td style="padding: 3px 8px 3px 0; color: #333; font-size: 11.5px; font-weight: bold;">Düzenleme Tarihi:</td>
                                <td style="padding: 3px 0; color: #666; font-size: 11.5px;">${escapeHtml(todayTR)}</td>
                            </tr>
                        </table>
                    </div>
                </div>

                <table style="width: 100%; border-collapse: collapse; margin-bottom: 24px;">
                    <thead>
                        <tr>
                            <th style="background-color: #f4f4f4; padding: 9px 6px; border-bottom: 2px solid #ddd; border-top: 2px solid #ddd; text-align: center; width: 4%; color: #333; font-size: 11.5px; font-weight: bold;">#</th>
                            <th style="background-color: #f4f4f4; padding: 9px 6px; border-bottom: 2px solid #ddd; border-top: 2px solid #ddd; text-align: left; width: 11%; color: #333; font-size: 11.5px; font-weight: bold;">Fatura Tarihi</th>
                            <th style="background-color: #f4f4f4; padding: 9px 6px; border-bottom: 2px solid #ddd; border-top: 2px solid #ddd; text-align: left; width: 16%; color: #333; font-size: 11.5px; font-weight: bold;">Fatura No</th>
                            <th style="background-color: #f4f4f4; padding: 9px 6px; border-bottom: 2px solid #ddd; border-top: 2px solid #ddd; text-align: left; width: 36%; color: #333; font-size: 11.5px; font-weight: bold;">Dosya / Marka & İşlem Açıklaması</th>
                            <th style="background-color: #f4f4f4; padding: 9px 6px; border-bottom: 2px solid #ddd; border-top: 2px solid #ddd; text-align: right; width: 11%; color: #333; font-size: 11.5px; font-weight: bold;">Tutar</th>
                            <th style="background-color: #f4f4f4; padding: 9px 6px; border-bottom: 2px solid #ddd; border-top: 2px solid #ddd; text-align: right; width: 10%; color: #333; font-size: 11.5px; font-weight: bold;">Ödenen</th>
                            <th style="background-color: #f4f4f4; padding: 9px 6px; border-bottom: 2px solid #ddd; border-top: 2px solid #ddd; text-align: right; width: 12%; color: #333; font-size: 11.5px; font-weight: bold;">Kalan Bakiye</th>
                        </tr>
                    </thead>
                    <tbody>
                        ${detailRowsHtml}
                    </tbody>
                </table>

                <div style="display: flex; justify-content: flex-end; page-break-inside: avoid;">
                    <table style="width: 48%; border-collapse: collapse;">
                        <tr>
                            <td style="padding: 9px 10px; border-bottom: 1px solid #ddd; color: #666; font-size: 12px;">Faturalanan Toplam</td>
                            <td style="padding: 9px 10px; border-bottom: 1px solid #ddd; text-align: right; color: #666; font-size: 12px;">${escapeHtml(formatCurrencyMap(clientGroup.totalInvoicedMap))}</td>
                        </tr>
                        <tr>
                            <td style="padding: 9px 10px; border-bottom: 1px solid #ddd; color: #666; font-size: 12px;">Ödenen Toplam (${escapeHtml(asOfTR)} İtibarıyla)</td>
                            <td style="padding: 9px 10px; border-bottom: 1px solid #ddd; text-align: right; color: #666; font-size: 12px;">${Object.keys(clientGroup.totalPaidMap).length ? escapeHtml(formatCurrencyMap(clientGroup.totalPaidMap)) : '0,00 TRY'}</td>
                        </tr>
                        <tr>
                            <td style="padding: 10px; color: #333; font-size: 12.5px; font-weight: bold; border-top: 2px solid #333;">TOPLAM MUTABAKAT BAKİYESİ</td>
                            <td style="padding: 10px; color: #1e3c72; font-size: 13.5px; font-weight: bold; border-top: 2px solid #333; text-align: right;">${escapeHtml(formatCurrencyMap(clientGroup.totalOpenMap))}</td>
                        </tr>
                    </table>
                </div>
            </div>
        `;
    }

    async _renderHtmlToPdfBlob(htmlString, filename) {
        await loadExternalScript('https://cdnjs.cloudflare.com/ajax/libs/html2pdf.js/0.10.1/html2pdf.bundle.min.js', () => !!window.html2pdf);

        const wrapper = document.createElement('div');
        wrapper.style.position = 'absolute';
        wrapper.style.left = '-9999px';
        wrapper.style.top = '0';
        wrapper.style.background = '#fff';
        wrapper.innerHTML = htmlString;
        document.body.appendChild(wrapper);

        try {
            const opt = {
                margin: [4, 0, 5, 0],
                filename,
                image: { type: 'jpeg', quality: 0.98 },
                html2canvas: { scale: 2, useCORS: true, logging: false },
                pagebreak: { mode: ['css', 'legacy'] },
                jsPDF: { unit: 'mm', format: 'a4', orientation: 'portrait' }
            };
            const targetEl = wrapper.querySelector('.fin-rec-pdf-root');
            return await window.html2pdf().set(opt).from(targetEl).output('blob');
        } finally {
            wrapper.remove();
        }
    }

    async _generateClientPdfPair(clientGroup, seqIndex = 1, mode = 'both') {
        const isLawOnly = clientGroup.departmentsSet.size === 1 && clientGroup.departmentsSet.has('HUKUK');
        const base64Logo = await this._getLogoBase64(isLawOnly);
        const dateCompact = this.reconciliationDate.replace(/-/g, '');
        const docRefNo = `MTB-${dateCompact}-${String(seqIndex).padStart(3, '0')}`;
        const safeName = sanitizeFileName(clientGroup.clientName);

        const summaryFileName = `${safeName}_1_Mutabakat_Formu_${this.reconciliationDate}.pdf`;
        const detailFileName = `${safeName}_2_Ek1_Detay_Dokumu_${this.reconciliationDate}.pdf`;

        let summaryBlob = null;
        let detailBlob = null;

        if (mode === 'both' || mode === 'summary') {
            const includeAppendixRef = (mode === 'both');
            const summaryHtml = this._buildSummaryPdfHtml(clientGroup, base64Logo, docRefNo, includeAppendixRef);
            summaryBlob = await this._renderHtmlToPdfBlob(summaryHtml, summaryFileName);
        }

        if (mode === 'both' || mode === 'detail') {
            const detailHtml = this._buildDetailPdfHtml(clientGroup, base64Logo, docRefNo);
            detailBlob = await this._renderHtmlToPdfBlob(detailHtml, detailFileName);
        }

        return { summaryBlob, summaryFileName, detailBlob, detailFileName };
    }

    async _downloadSingleClientPDFs(clientGroup, mode = 'both') {
        const { summaryBlob, summaryFileName, detailBlob, detailFileName } = await this._generateClientPdfPair(clientGroup, 1, mode);

        // Tekil PDF istendiyse ('summary' veya 'detail') doğrudan PDF indir
        if (mode === 'summary' && summaryBlob) {
            downloadBlob(summaryBlob, summaryFileName);
            return;
        }
        if (mode === 'detail' && detailBlob) {
            downloadBlob(detailBlob, detailFileName);
            return;
        }

        // 'both' ("İkisi") seçildiyse tarayıcının 2. dosyayı engellememesi için tek ZIP içinde 2 ayrı PDF olarak indir
        await loadExternalScript('https://cdnjs.cloudflare.com/ajax/libs/jszip/3.10.1/jszip.min.js', () => !!window.JSZip);
        const zip = new window.JSZip();
        if (summaryBlob) zip.file(summaryFileName, summaryBlob);
        if (detailBlob) zip.file(detailFileName, detailBlob);
        const zipBlob = await zip.generateAsync({ type: 'blob', compression: 'DEFLATE' });
        const safeName = sanitizeFileName(clientGroup.clientName);
        downloadBlob(zipBlob, `Mutabakat_${safeName}_${this.reconciliationDate}.zip`);
    }

    async exportPDF() {
        if (!this.clientSummaries.length) {
            alert('Dışa aktarılacak mutabakat kaydı bulunmuyor.');
            return;
        }

        const pdfBtn = document.getElementById('btnExportPDF');
        const originalHtml = pdfBtn ? pdfBtn.innerHTML : '';
        if (pdfBtn) pdfBtn.disabled = true;

        try {
            await loadExternalScript('https://cdnjs.cloudflare.com/ajax/libs/jszip/3.10.1/jszip.min.js', () => !!window.JSZip);
            const zip = new window.JSZip();
            const usedPrefixes = new Set();

            for (let i = 0; i < this.clientSummaries.length; i++) {
                const group = this.clientSummaries[i];
                if (pdfBtn) {
                    pdfBtn.innerHTML = `<i class="fas fa-spinner fa-spin mr-1"></i> PDF Üretiliyor (${i + 1} / ${this.clientSummaries.length})...`;
                }

                const { summaryBlob, detailBlob } = await this._generateClientPdfPair(group, i + 1, 'both');
                let safePrefix = sanitizeFileName(group.clientName);
                let finalPrefix = safePrefix;
                let dup = 2;
                while (usedPrefixes.has(finalPrefix)) {
                    finalPrefix = `${safePrefix}_${dup++}`;
                }
                usedPrefixes.add(finalPrefix);

                if (summaryBlob) {
                    zip.file(`${finalPrefix}_1_Mutabakat_Formu_${this.reconciliationDate}.pdf`, summaryBlob);
                }
                if (detailBlob) {
                    zip.file(`${finalPrefix}_2_Ek1_Detay_Dokumu_${this.reconciliationDate}.pdf`, detailBlob);
                }
            }

            if (pdfBtn) pdfBtn.innerHTML = '<i class="fas fa-cog fa-spin mr-1"></i> ZIP Paketi İndiriliyor...';
            const zipBlob = await zip.generateAsync({ type: 'blob', compression: 'DEFLATE' });
            const zipFileName = this.clientSummaries.length === 1
                ? `Mutabakat_${sanitizeFileName(this.clientSummaries[0].clientName)}_${this.reconciliationDate}.zip`
                : `Finansal_Mutabakat_Mektuplari_${this.reconciliationDate}.zip`;

            downloadBlob(zipBlob, zipFileName);

            if (typeof showNotification === 'function') {
                showNotification(`${this.clientSummaries.length} müvekkil için toplam ${this.clientSummaries.length * 2} adet ayrı PDF ZIP olarak indirildi.`, 'success');
            }
        } catch (err) {
            console.error('[FinancialReconciliationReport] PDF/ZIP üretim hatası:', err);
            alert('PDF oluşturulurken hata oluştu: ' + err.message);
        } finally {
            if (pdfBtn) {
                pdfBtn.disabled = false;
                pdfBtn.innerHTML = originalHtml;
            }
        }
    }

    async exportExcel() {
        if (!this.clientSummaries.length) {
            alert('Dışa aktarılacak mutabakat kaydı bulunmuyor.');
            return;
        }

        await loadExternalScript('https://cdnjs.cloudflare.com/ajax/libs/exceljs/4.3.0/exceljs.min.js', () => !!window.ExcelJS);

        const workbook = new window.ExcelJS.Workbook();

        const summarySheet = workbook.addWorksheet('Mutabakat Özeti', { views: [{ state: 'frozen', ySplit: 1 }] });
        summarySheet.columns = [
            { header: 'Müvekkil Unvanı', key: 'client', width: 42 },
            { header: 'VKN / TCKN', key: 'taxNo', width: 18 },
            { header: 'Mutabakat Tarihi', key: 'asOf', width: 18 },
            { header: 'Fatura Sayısı', key: 'invCount', width: 16 },
            { header: 'Kalem Sayısı', key: 'itemCount', width: 14 },
            { header: 'Faturalanan Toplam', key: 'invoiced', width: 28 },
            { header: 'Ödenen Tutar', key: 'paid', width: 26 },
            { header: 'Mutabakat Bakiyesi', key: 'open', width: 30 }
        ];

        summarySheet.getRow(1).eachCell((cell) => {
            cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
            cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E3C72' } };
            cell.alignment = { vertical: 'middle', wrapText: true };
        });
        summarySheet.getRow(1).height = 28;

        for (const g of this.clientSummaries) {
            summarySheet.addRow({
                client: g.clientName,
                taxNo: g.taxNo || '-',
                asOf: formatDateTR(this.reconciliationDate),
                invCount: g.invoicesSet.size,
                itemCount: g.items.length,
                invoiced: formatCurrencyMap(g.totalInvoicedMap),
                paid: Object.keys(g.totalPaidMap).length ? formatCurrencyMap(g.totalPaidMap) : '0,00 TRY',
                open: formatCurrencyMap(g.totalOpenMap)
            });
        }

        const detailSheet = workbook.addWorksheet('Ek-1 Fatura Dökümü', { views: [{ state: 'frozen', ySplit: 1 }] });
        detailSheet.columns = [
            { header: 'Müvekkil Unvanı', key: 'client', width: 38 },
            { header: 'Fatura Tarihi', key: 'invDate', width: 15 },
            { header: 'Fatura No', key: 'invNo', width: 22 },
            { header: 'Tahakkuk No', key: 'accId', width: 14 },
            { header: 'Departman', key: 'dept', width: 14 },
            { header: 'Dosya / Marka', key: 'fileRef', width: 30 },
            { header: 'İşlem / Fatura Açıklaması', key: 'subject', width: 42 },
            { header: 'SAS / Sipariş No', key: 'orderCode', width: 18 },
            { header: 'Durum (Mutabakat Tarihi İtibarıyla)', key: 'status', width: 30 },
            { header: 'Müşteri Ödeme Tarihi', key: 'payDate', width: 20 },
            { header: 'Fatura / Tahakkuk Tutarı', key: 'total', width: 24 },
            { header: 'Kalan Bakiye', key: 'open', width: 24 }
        ];

        detailSheet.getRow(1).eachCell((cell) => {
            cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
            cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E3C72' } };
            cell.alignment = { vertical: 'middle', wrapText: true };
        });
        detailSheet.getRow(1).height = 28;

        for (const g of this.clientSummaries) {
            for (const it of g.items) {
                detailSheet.addRow({
                    client: g.clientName,
                    invDate: it.invoiceDateTR,
                    invNo: it.invoiceNo,
                    accId: `#${it.accrualId}`,
                    dept: it.department,
                    fileRef: it.fileRef,
                    subject: it.subject,
                    orderCode: it.orderCode || '-',
                    status: it.statusLabel,
                    payDate: it.paymentDateTR,
                    total: formatCurrencyMap(it.totalMap),
                    open: formatCurrencyMap(it.openMap)
                });
            }
        }

        summarySheet.autoFilter = { from: 'A1', to: 'H1' };
        detailSheet.autoFilter = { from: 'A1', to: 'L1' };

        const buffer = await workbook.xlsx.writeBuffer();
        downloadBlob(
            new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }),
            `Finansal_Mutabakat_Raporu_${this.reconciliationDate}.xlsx`
        );
    }
}
