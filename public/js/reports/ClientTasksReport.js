/**
 * Sistem Raporları > Müvekkile Ait İşler (Fatura & Tahakkuk Entegreli Sürüm)
 * Kaynak: tasks.task_owner_id => persons.id; işlem türü: transaction_types.id.
 * Bağlı Faturalar: tasks -> (varsa alt T-görevi dahil) -> accruals -> accrual_invoices -> invoices.
 * Tahakkuk işleri: tasks.id T ile başlayan kayıtlar (T-1127 vb.) ana iş satırı olarak listelenmez,
 * ancak ana işe bağlı tahakkuk/fatura köprüsü olarak çözümlenir.
 * Bu modül hiçbir veriyi değiştirmez; yalnızca okuma ve KolayBi e-Belge görüntüleme yapar.
 */
import { supabase } from '../../supabase-config.js';

const PAGE_SIZE = 500;
const DISPLAY_PAGE_SIZE = 75;

const STATUS_LABELS = {
    pending: 'İşlem Bekliyor',
    awaiting_client_approval: 'Onay Bekliyor',
    client_approval_opened: 'Müvekkil Onayı - Açıldı',
    open: 'Açık / Talimat Bekliyor',
    'in-progress': 'Devam Ediyor',
    in_progress: 'Devam Ediyor',
    completed: 'Tamamlandı',
    client_approval_closed: 'Müvekkil Onayıyla Kapatıldı',
    client_no_response_closed: 'Müvekkil Cevaplamadı - Kapatıldı',
    cancelled: 'İptal Edildi',
    'on-hold': 'Askıda'
};

const ACCRUAL_STATUS_LABELS = {
    paid: 'Ödendi',
    partially_paid: 'Kısmi Ödendi',
    unpaid: 'Ödenmedi'
};

const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
}[ch]));

const normalizeCurrency = (cur) => {
    const c = String(cur || 'TRY').toUpperCase().trim();
    return c === 'TL' ? 'TRY' : (c || 'TRY');
};

const formatMoney = (amount, currency = 'TRY') => {
    const num = Number(amount);
    if (!Number.isFinite(num)) return '-';
    const cur = normalizeCurrency(currency);
    return `${new Intl.NumberFormat('tr-TR', {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2
    }).format(num)} ${cur}`;
};

const formatCurrencyMap = (mapObj) => {
    if (!mapObj || typeof mapObj !== 'object') return '-';
    const entries = Object.entries(mapObj).filter(([, v]) => Number(v) > 0.004);
    if (!entries.length) return '-';
    return entries.map(([cur, val]) => formatMoney(val, cur)).join(' + ');
};

const dateLabel = (value) => {
    if (!value) return '-';
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? '-' : new Intl.DateTimeFormat('tr-TR').format(date);
};

const dateTimeLabel = (value) => {
    if (!value) return '-';
    const date = new Date(value);
    return Number.isNaN(date.getTime())
        ? '-'
        : new Intl.DateTimeFormat('tr-TR', { dateStyle: 'short', timeStyle: 'short' }).format(date);
};

const isoLocalMidnight = (dateValue, nextDay = false) => {
    const date = new Date(`${dateValue}T00:00:00`);
    if (Number.isNaN(date.getTime())) throw new Error('Geçersiz tarih seçimi.');
    if (nextDay) date.setDate(date.getDate() + 1);
    return date.toISOString();
};

const parseJsonSafe = (val, fallback = {}) => {
    if (val && typeof val === 'object') return val;
    if (typeof val === 'string') {
        try { return JSON.parse(val); } catch (_) { return fallback; }
    }
    return fallback;
};

const loadExternalScript = async (src, present) => {
    if (present()) return;
    const existing = document.querySelector(`script[src="${src}"]`);
    if (existing) {
        await new Promise((resolve, reject) => {
            existing.addEventListener('load', resolve, { once: true });
            existing.addEventListener('error', reject, { once: true });
            if (present()) resolve();
        });
        return;
    }
    await new Promise((resolve, reject) => {
        const script = document.createElement('script');
        script.src = src;
        script.onload = resolve;
        script.onerror = () => reject(new Error('Rapor dışa aktarma kütüphanesi yüklenemedi.'));
        document.head.appendChild(script);
    });
};

export class ClientTasksReport {
    constructor() {
        this.selectedClients = new Map();
        this.allRows = [];
        this.rows = [];
        this.uniqueInvoicesSummary = [];
        this.dateFrom = '';
        this.dateTo = '';
        this.invoiceFilter = 'all'; // all | invoiced | uninvoiced
        this.sortKey = 'created_at';
        this.sortAscending = false;
        this.page = 0;
        this.searchTimer = null;
        this.searchSequence = 0;
        this._thead = null;
        this._tbodyBound = null;
    }

    _isInvoiceActive(inv) {
        if (!inv) return false;
        const sys = String(inv.status || '').toLowerCase().trim();
        const kol = String(inv.kolaybi_status || '').toLowerCase().trim();
        const invalidTokens = ['cancel', 'iptal', 'reject', 'decline', 'red', 'fail', 'error', 'not_found'];
        if (invalidTokens.some((t) => sys.includes(t) || kol.includes(t))) return false;
        if ((sys === 'draft' || sys === 'ready_to_send') && (!kol || ['draft', 'taslak', 'ready', 'preparing'].some((t) => kol.includes(t)))) {
            return false;
        }
        return true;
    }

    _hasManualValidInvoiceNo(efnStr) {
        if (!efnStr || efnStr === '-') return false;
        const lower = String(efnStr).toLowerCase().trim();
        if (!/\d/.test(lower)) return false;
        const notInvWords = ['kesil', 'yok', 'iptal', 'bekliyor', 'muaf', 'taslak'];
        return !notInvWords.some((w) => lower.includes(w));
    }

    _extractAccrualAmountMap(acc) {
        const map = {};
        if (acc.single_item_invoice === true && Number(acc.single_item_invoice_amount) > 0) {
            const cur = normalizeCurrency(acc.single_item_invoice_currency || 'TRY');
            map[cur] = (map[cur] || 0) + Number(acc.single_item_invoice_amount);
            return map;
        }
        const totalArr = parseJsonSafe(acc.total_amount, []);
        if (Array.isArray(totalArr) && totalArr.length > 0) {
            totalArr.forEach((entry) => {
                const amt = Number(entry?.amount) || 0;
                const cur = normalizeCurrency(entry?.currency || 'TRY');
                if (amt > 0) map[cur] = (map[cur] || 0) + amt;
            });
            if (Object.keys(map).length > 0) return map;
        }
        const items = Array.isArray(acc.accrual_items) ? acc.accrual_items : [];
        if (items.length > 0) {
            items.forEach((it) => {
                const qty = Number(it.quantity) || 1;
                const unit = Number(it.unit_price) || 0;
                const vat = Number(it.vat_rate) || 0;
                const amt = Number(it.total_amount) || (qty * unit * (1 + vat / 100));
                const cur = normalizeCurrency(it.currency || 'TRY');
                if (amt > 0) map[cur] = (map[cur] || 0) + amt;
            });
            if (Object.keys(map).length > 0) return map;
        }
        const vatMult = 1 + ((Number(acc.vat_rate) || 0) / 100);
        const offAmt = acc.apply_vat_to_official_fee
            ? (Number(acc.official_fee_amount) || 0) * vatMult
            : (Number(acc.official_fee_amount) || 0);
        const srvAmt = (Number(acc.service_fee_amount) || 0) * vatMult;
        if (offAmt > 0) {
            const c = normalizeCurrency(acc.official_fee_currency || 'TRY');
            map[c] = (map[c] || 0) + offAmt;
        }
        if (srvAmt > 0) {
            const c = normalizeCurrency(acc.service_fee_currency || 'TRY');
            map[c] = (map[c] || 0) + srvAmt;
        }
        return map;
    }

    renderFilters(containerId) {
        const root = document.getElementById(containerId);
        root.innerHTML = `
            <div class="col-lg-5 mb-3">
                <label for="ctClientSearch" class="font-weight-bold text-dark">Müvekkil Ara ve Ekle</label>
                <div class="position-relative">
                    <input id="ctClientSearch" type="search" class="form-control" autocomplete="off"
                        placeholder="Müvekkil adı yazın (en az 2 karakter)..." aria-label="Müvekkil ara" />
                    <div id="ctClientResults" class="list-group position-absolute w-100 shadow-sm" role="listbox"
                        style="display:none;z-index:1050;max-height:240px;overflow-y:auto;background:white;"></div>
                </div>
            </div>
            <div class="col-sm-6 col-lg-2 mb-3">
                <label for="ctDateFrom" class="font-weight-bold text-dark">Oluşturulma - Başlangıç</label>
                <input id="ctDateFrom" type="date" class="form-control" value="${escapeHtml(this.dateFrom)}" />
            </div>
            <div class="col-sm-6 col-lg-2 mb-3">
                <label for="ctDateTo" class="font-weight-bold text-dark">Oluşturulma - Bitiş</label>
                <input id="ctDateTo" type="date" class="form-control" value="${escapeHtml(this.dateTo)}" />
            </div>
            <div class="col-sm-8 col-lg-2 mb-3">
                <label for="ctInvoiceFilter" class="font-weight-bold text-dark">Fatura Durumu</label>
                <select id="ctInvoiceFilter" class="form-control">
                    <option value="all" ${this.invoiceFilter === 'all' ? 'selected' : ''}>Tüm İşler</option>
                    <option value="invoiced" ${this.invoiceFilter === 'invoiced' ? 'selected' : ''}>Faturası Kesilenler</option>
                    <option value="uninvoiced" ${this.invoiceFilter === 'uninvoiced' ? 'selected' : ''}>Faturası Kesilmeyenler</option>
                </select>
            </div>
            <div class="col-sm-4 col-lg-1 mb-3">
                <button type="button" id="btnGenerateReport" class="btn btn-success btn-block"
                    style="white-space:nowrap;" ${this.selectedClients.size ? '' : 'disabled'}>Üret</button>
            </div>
            <div class="col-12 mb-2">
                <label class="font-weight-bold text-dark mb-2">Seçilen Müvekkiller <small class="text-muted">(birden çok seçim yapabilirsiniz)</small></label>
                <div id="ctSelectedClients" class="p-2 border rounded d-flex flex-wrap align-items-center" style="gap:8px;min-height:51px;background:#f8faff;"></div>
                <small class="text-muted mt-2 d-block">İki tarih de isteğe bağlıdır; bitiş günü dahildir. İşlere bağlı tahakkuklar ve kesilen e-Faturalar / e-SMM / Debit Note belgeleri otomatik eşleştirilir.</small>
            </div>`;

        this._renderSelected();
        const searchInput = document.getElementById('ctClientSearch');
        const results = document.getElementById('ctClientResults');

        searchInput.addEventListener('input', () => {
            clearTimeout(this.searchTimer);
            const token = ++this.searchSequence;
            const term = searchInput.value.trim();
            if (term.length < 2) {
                results.style.display = 'none';
                results.textContent = '';
                return;
            }
            this.searchTimer = setTimeout(() => this._searchClients(term, token, results), 320);
        });

        results.addEventListener('click', (event) => {
            const item = event.target.closest('button[data-person-id]');
            if (!item) return;
            const id = item.dataset.personId;
            const name = item.dataset.personName;
            if (id && name) this.selectedClients.set(id, name);
            this._renderSelected();
            searchInput.value = '';
            results.style.display = 'none';
            ++this.searchSequence;
        });

        document.getElementById('ctSelectedClients').addEventListener('click', (event) => {
            const item = event.target.closest('button[data-remove-person]');
            if (!item) return;
            this.selectedClients.delete(item.dataset.removePerson);
            this._renderSelected();
        });

        document.getElementById('ctDateFrom').addEventListener('change', (e) => { this.dateFrom = e.target.value; });
        document.getElementById('ctDateTo').addEventListener('change', (e) => { this.dateTo = e.target.value; });
        document.getElementById('ctInvoiceFilter').addEventListener('change', (e) => {
            this.invoiceFilter = e.target.value || 'all';
            if (this.allRows.length > 0 && window.MainReportController?.currentStrategy === this) {
                this._applyInvoiceFilterAndSort();
                this.page = 0;
                const tbody = document.getElementById('dynamicReportTbody');
                if (tbody) {
                    this._updateHeaderSummary();
                    this._renderBody(tbody);
                }
            }
        });

        document.getElementById('btnGenerateReport').addEventListener('click', () => {
            window.MainReportController?.executeReport(this);
        });
    }

    async _searchClients(term, token, results) {
        try {
            const escapedTerm = term.replace(/[%_\\]/g, '\\$&');
            const { data, error } = await supabase
                .from('persons')
                .select('id,name')
                .ilike('name', `%${escapedTerm}%`)
                .order('name')
                .limit(20);
            if (token !== this.searchSequence || !results.isConnected) return;
            if (error) throw error;
            if (!data?.length) {
                results.innerHTML = '<div class="p-3 text-muted small">Müvekkil bulunamadı.</div>';
            } else {
                results.innerHTML = data.map((p) => `<button type="button" role="option" class="list-group-item list-group-item-action"
                    data-person-id="${escapeHtml(p.id)}" data-person-name="${escapeHtml(p.name)}">
                    <span class="font-weight-bold">${escapeHtml(p.name)}</span>
                    <small class="text-muted ml-2">${escapeHtml(String(p.id).slice(0, 8))}</small>
                </button>`).join('');
            }
            results.style.display = 'block';
        } catch (error) {
            if (token !== this.searchSequence || !results.isConnected) return;
            console.error('[ClientTasksReport] Müvekkil arama hatası:', error);
            results.innerHTML = '<div class="p-3 text-danger small">Müvekkil araması başarısız. Lütfen tekrar deneyin.</div>';
            results.style.display = 'block';
        }
    }

    _renderSelected() {
        const root = document.getElementById('ctSelectedClients');
        if (!root) return;
        root.innerHTML = this.selectedClients.size
            ? Array.from(this.selectedClients, ([id, name]) => `<span class="d-inline-flex align-items-center border rounded bg-white px-2 py-1" style="gap:8px;">
                <span title="${escapeHtml(id)}">${escapeHtml(name)} <small class="text-muted">(${escapeHtml(String(id).slice(0, 8))})</small></span>
                <button type="button" class="btn btn-link btn-sm text-danger p-0" aria-label="Müvekkili kaldır" data-remove-person="${escapeHtml(id)}">&times;</button>
            </span>`).join('')
            : '<span class="text-muted small px-2">Henüz müvekkil seçilmedi.</span>';
        const button = document.getElementById('btnGenerateReport');
        if (button) button.disabled = this.selectedClients.size === 0;
    }

    async fetchData() {
        const clientIds = Array.from(this.selectedClients.keys());
        if (!clientIds.length) throw new Error('En az bir müvekkil seçmelisiniz.');
        if (this.dateFrom && this.dateTo && this.dateFrom > this.dateTo) {
            throw new Error('Başlangıç tarihi bitiş tarihinden sonra olamaz.');
        }

        const fromIso = this.dateFrom ? isoLocalMidnight(this.dateFrom) : null;
        const untilExclusive = this.dateTo ? isoLocalMidnight(this.dateTo, true) : null;
        const taskById = new Map();
        const columns = 'id,title,description,task_type_id,status,priority,task_owner_id,ip_record_id,created_at,delivery_date,official_due_date,operational_due_date,assigned_to';

        // 1. Ana görevleri çek (T ile başlayan tahakkuk görevleri hariç)
        for (let i = 0; i < clientIds.length; i += 20) {
            const ids = clientIds.slice(i, i + 20);
            let offset = 0;
            while (true) {
                let request = supabase
                    .from('tasks')
                    .select(columns)
                    .in('task_owner_id', ids)
                    .not('id', 'ilike', 'T%')
                    .order('created_at', { ascending: false })
                    .order('id', { ascending: false })
                    .range(offset, offset + PAGE_SIZE - 1);
                if (fromIso) request = request.gte('created_at', fromIso);
                if (untilExclusive) request = request.lt('created_at', untilExclusive);
                const { data, error } = await request;
                if (error) throw new Error('Görevler yüklenemedi: ' + error.message);
                for (const task of (data || [])) {
                    if (task?.id && !/^T/i.test(String(task.id)) && ids.includes(String(task.task_owner_id))) {
                        taskById.set(String(task.id), task);
                    }
                }
                if (window.MainReportController?.currentStrategy === this) {
                    const button = document.getElementById('btnGenerateReport');
                    if (button) button.textContent = `Yükleniyor (${taskById.size})...`;
                }
                if (!data || data.length < PAGE_SIZE) break;
                offset += PAGE_SIZE;
            }
        }

        const tasks = Array.from(taskById.values());
        const mainTaskIds = tasks.map((t) => String(t.id));

        // 2. İşlem türlerini çek
        const typeMap = new Map();
        const types = [...new Set(tasks.map((t) => String(t.task_type_id || '')).filter(Boolean))];
        for (let i = 0; i < types.length; i += 80) {
            const { data, error } = await supabase
                .from('transaction_types')
                .select('id,name,alias')
                .in('id', types.slice(i, i + 80));
            if (error) throw new Error('İşlem türleri yüklenemedi: ' + error.message);
            for (const item of (data || [])) typeMap.set(String(item.id), item);
        }

        // 3. Portföy bilgilerini çek (WIPO/ARIPO IR fallback dahil)
        const portfolioMap = new Map();
        const recordIds = [...new Set(tasks.map((t) => String(t.ip_record_id || '')).filter(Boolean))];
        for (let i = 0; i < recordIds.length; i += 60) {
            const { data, error } = await supabase
                .from('portfolio_list_view')
                .select('id,brand_name,application_number,wipo_ir,aripo_ir')
                .in('id', recordIds.slice(i, i + 60));
            if (error) {
                console.warn('[ClientTasksReport] Portföy bilgisi alınamadı:', error);
                break;
            }
            for (const item of (data || [])) portfolioMap.set(String(item.id), item);
        }

        // 4. Alt tahakkuk işlerini (T-...) çöz ki eski tahakkukların parent_task_id bağlantıları kaçmasın
        const childAccrualTaskToParent = new Map();
        if (mainTaskIds.length > 0) {
            const mainTaskSet = new Set(mainTaskIds);
            for (let i = 0; i < clientIds.length; i += 20) {
                const cChunk = clientIds.slice(i, i + 20);
                const { data: tTasks } = await supabase
                    .from('tasks')
                    .select('id, details')
                    .in('task_owner_id', cChunk)
                    .ilike('id', 'T%')
                    .limit(5000);
                for (const tt of (tTasks || [])) {
                    const d = parseJsonSafe(tt.details, {});
                    const nested = parseJsonSafe(d.details, {});
                    const parentId = String(d.parent_task_id || d.relatedTaskId || nested.parent_task_id || nested.relatedTaskId || '');
                    if (parentId && mainTaskSet.has(parentId)) {
                        childAccrualTaskToParent.set(String(tt.id), parentId);
                    }
                }
            }
        }

        // 5. Görevlere (ve alt T-görevlerine) bağlı tüm tahakkukları çek
        const allLookupTaskIds = [...new Set([...mainTaskIds, ...Array.from(childAccrualTaskToParent.keys())])];
        const accrualsByMainTaskId = new Map();
        const allFetchedAccruals = [];

        for (let i = 0; i < allLookupTaskIds.length; i += 120) {
            const chunk = allLookupTaskIds.slice(i, i + 120);
            const { data: accData, error: accErr } = await supabase
                .from('accruals')
                .select('*, accrual_items(*), accrual_documents(*)')
                .in('task_id', chunk);
            if (accErr) {
                console.warn('[ClientTasksReport] Tahakkuklar okunamadı:', accErr);
                break;
            }
            for (const acc of (accData || [])) {
                if (String(acc.status || '').toLowerCase() === 'cancelled') continue;
                const rawTid = String(acc.task_id || '');
                const resolvedMainTaskId = taskById.has(rawTid)
                    ? rawTid
                    : (childAccrualTaskToParent.get(rawTid) || null);
                if (!resolvedMainTaskId) continue;

                allFetchedAccruals.push({ acc, resolvedMainTaskId });
                if (!accrualsByMainTaskId.has(resolvedMainTaskId)) {
                    accrualsByMainTaskId.set(resolvedMainTaskId, []);
                }
                accrualsByMainTaskId.get(resolvedMainTaskId).push(acc);
            }
        }

        // 6. accrual_invoices köprüsü üzerinden aktif faturaları çek
        const allAccrualIds = [...new Set(allFetchedAccruals.map((x) => String(x.acc.id)))];
        const links = [];
        for (let i = 0; i < allAccrualIds.length; i += 200) {
            const chunk = allAccrualIds.slice(i, i + 200);
            const { data: linkData, error: linkErr } = await supabase
                .from('accrual_invoices')
                .select('accrual_id, invoice_id')
                .in('accrual_id', chunk);
            if (linkErr) {
                console.warn('[ClientTasksReport] Fatura köprüsü okunamadı:', linkErr);
                break;
            }
            if (linkData) links.push(...linkData);
        }

        const uniqueInvoiceIds = [...new Set(links.map((l) => String(l.invoice_id)).filter(Boolean))];
        const activeInvoiceById = new Map();
        const accrualCountPerInvoice = new Map();

        if (uniqueInvoiceIds.length > 0) {
            for (let i = 0; i < uniqueInvoiceIds.length; i += 200) {
                const chunk = uniqueInvoiceIds.slice(i, i + 200);
                const [invRes, allLinksForInvRes] = await Promise.all([
                    supabase.from('invoices').select('*').in('id', chunk),
                    supabase.from('accrual_invoices').select('invoice_id, accrual_id').in('invoice_id', chunk)
                ]);
                for (const inv of (invRes.data || [])) {
                    if (this._isInvoiceActive(inv)) {
                        activeInvoiceById.set(String(inv.id), inv);
                    }
                }
                for (const gl of (allLinksForInvRes.data || [])) {
                    const iid = String(gl.invoice_id);
                    accrualCountPerInvoice.set(iid, (accrualCountPerInvoice.get(iid) || 0) + 1);
                }
            }
        }

        const invoicesByAccrualId = new Map();
        links.forEach((l) => {
            const aId = String(l.accrual_id);
            const inv = activeInvoiceById.get(String(l.invoice_id));
            if (!inv) return;
            if (!invoicesByAccrualId.has(aId)) invoicesByAccrualId.set(aId, []);
            invoicesByAccrualId.get(aId).push(inv);
        });

        // 7. Görev satırlarını fatura/belge bilgileriyle birleştir
        this.allRows = tasks.map((t) => {
            const taskId = String(t.id);
            const type = typeMap.get(String(t.task_type_id)) || {};
            const portfolio = portfolioMap.get(String(t.ip_record_id)) || {};
            const taskAccruals = accrualsByMainTaskId.get(taskId) || [];

            const invoiceEntriesMap = new Map(); // key -> { id, no, date, amount, currency, kolaybiUuid, docUrl, isCombined, kind }
            const accrualTotalMap = {};
            const accrualStatuses = new Set();

            taskAccruals.forEach((acc) => {
                const aId = String(acc.id);
                if (acc.status) accrualStatuses.add(acc.status);

                const amtMap = this._extractAccrualAmountMap(acc);
                Object.entries(amtMap).forEach(([cur, val]) => {
                    accrualTotalMap[cur] = (accrualTotalMap[cur] || 0) + val;
                });

                const linkedInvs = invoicesByAccrualId.get(aId) || [];
                linkedInvs.forEach((inv) => {
                    const invId = String(inv.id);
                    if (!invoiceEntriesMap.has(`INV_${invId}`)) {
                        const invNo = (inv.invoice_no && inv.invoice_no !== '-')
                            ? inv.invoice_no
                            : (inv.kolaybi_invoice_id ? `KB-${inv.kolaybi_invoice_id}` : invId.slice(0, 8));
                        invoiceEntriesMap.set(`INV_${invId}`, {
                            id: invId,
                            no: String(invNo),
                            date: inv.invoice_date || inv.created_at || '',
                            amount: Number(inv.total_amount) || 0,
                            currency: normalizeCurrency(inv.currency || 'TRY'),
                            kolaybiUuid: inv.kolaybi_uuid || null,
                            docUrl: null,
                            isCombined: (accrualCountPerInvoice.get(invId) || 1) > 1,
                            kind: 'efatura',
                            clientName: this.selectedClients.get(String(inv.client_id || t.task_owner_id)) || ''
                        });
                    }
                });

                // Köprüde fatura yoksa ancak manuel Evreka Fatura No girilmişse
                if (linkedInvs.length === 0 && this._hasManualValidInvoiceNo(acc.evreka_invoice_no)) {
                    const manualNo = String(acc.evreka_invoice_no).trim();
                    const firstCur = Object.keys(amtMap)[0] || 'TRY';
                    const firstAmt = amtMap[firstCur] || 0;
                    if (!invoiceEntriesMap.has(`MAN_${manualNo}`)) {
                        invoiceEntriesMap.set(`MAN_${manualNo}`, {
                            id: null,
                            no: manualNo,
                            date: acc.created_at || '',
                            amount: firstAmt,
                            currency: firstCur,
                            kolaybiUuid: null,
                            docUrl: null,
                            isCombined: false,
                            kind: 'manual',
                            clientName: this.selectedClients.get(String(t.task_owner_id)) || ''
                        });
                    }
                }

                // Debit Note veya Masraf Dekontu belgesi varsa onu da göster
                const docs = Array.isArray(acc.accrual_documents) ? acc.accrual_documents : [];
                docs.forEach((d) => {
                    const dType = String(d.document_type || '').toLowerCase();
                    const dName = String(d.document_name || '');
                    const isDebit = dType === 'debit_note';
                    const isMasraf = dType.includes('masraf_dekontu') || dName.toLowerCase().includes('masraf dekontu');
                    if ((isDebit || isMasraf) && invoiceEntriesMap.size === 0) {
                        const firstCur = Object.keys(amtMap)[0] || 'TRY';
                        const firstAmt = amtMap[firstCur] || 0;
                        const label = isDebit ? `Debit Note (${acc.evreka_invoice_no || aId})` : `Masraf Dekontu (${aId})`;
                        invoiceEntriesMap.set(`DOC_${d.id || label}`, {
                            id: null,
                            no: label,
                            date: d.uploaded_at || acc.created_at || '',
                            amount: firstAmt,
                            currency: firstCur,
                            kolaybiUuid: null,
                            docUrl: d.document_url || null,
                            isCombined: false,
                            kind: isDebit ? 'debit_note' : 'masraf_dekontu',
                            clientName: this.selectedClients.get(String(t.task_owner_id)) || ''
                        });
                    }
                });
            });

            const invoices = Array.from(invoiceEntriesMap.values());
            const invoiceAmountMap = {};
            invoices.forEach((inv) => {
                if (inv.amount > 0) {
                    invoiceAmountMap[inv.currency] = (invoiceAmountMap[inv.currency] || 0) + inv.amount;
                }
            });

            let paymentStatusLabel = '-';
            let paymentBadgeClass = 'badge-light text-muted border';
            if (taskAccruals.length > 0) {
                if (accrualStatuses.size === 1) {
                    const onlySt = Array.from(accrualStatuses)[0];
                    paymentStatusLabel = ACCRUAL_STATUS_LABELS[onlySt] || onlySt;
                    paymentBadgeClass = onlySt === 'paid'
                        ? 'badge-success'
                        : (onlySt === 'partially_paid' ? 'badge-warning text-dark' : 'badge-danger');
                } else if (accrualStatuses.has('unpaid') && accrualStatuses.has('paid')) {
                    paymentStatusLabel = 'Kısmi Ödendi';
                    paymentBadgeClass = 'badge-warning text-dark';
                } else {
                    paymentStatusLabel = Array.from(accrualStatuses).map((s) => ACCRUAL_STATUS_LABELS[s] || s).join(' / ');
                    paymentBadgeClass = 'badge-warning text-dark';
                }
            }

            const invoiceNosText = invoices.length > 0
                ? invoices.map((i) => i.no).join(', ')
                : '';
            const invoiceDatesText = invoices.length > 0
                ? [...new Set(invoices.map((i) => dateLabel(i.date)).filter((d) => d !== '-'))].join(', ')
                : '-';
            const displayAmountText = invoices.length > 0
                ? formatCurrencyMap(invoiceAmountMap)
                : (taskAccruals.length > 0 ? `${formatCurrencyMap(accrualTotalMap)} (Tahakkuk)` : '-');

            return {
                id: taskId,
                client: this.selectedClients.get(String(t.task_owner_id)) || String(t.task_owner_id),
                clientId: String(t.task_owner_id),
                type: type.alias || type.name || t.title || `İşlem türü ${t.task_type_id || 'belirsiz'}`,
                title: t.title || '',
                description: t.description || '',
                applicationNo: portfolio.application_number || portfolio.wipo_ir || portfolio.aripo_ir || '',
                mark: portfolio.brand_name || '',
                status: STATUS_LABELS[t.status] || t.status || '-',
                rawStatus: t.status || '',
                priority: t.priority || '',
                created_at: t.created_at || '',
                deliveryDate: t.delivery_date || '',
                officialDue: t.official_due_date || '',
                operationalDue: t.operational_due_date || '',
                assignedTo: t.assigned_to || '',
                accrualCount: taskAccruals.length,
                hasInvoice: invoices.length > 0,
                invoices,
                invoiceNos: invoiceNosText,
                invoiceDates: invoiceDatesText,
                invoiceAmountText: displayAmountText,
                paymentStatusLabel,
                paymentBadgeClass
            };
        });

        this._applyInvoiceFilterAndSort();
        this.page = 0;
    }

    _applyInvoiceFilterAndSort() {
        if (this.invoiceFilter === 'invoiced') {
            this.rows = this.allRows.filter((r) => r.hasInvoice);
        } else if (this.invoiceFilter === 'uninvoiced') {
            this.rows = this.allRows.filter((r) => !r.hasInvoice);
        } else {
            this.rows = [...this.allRows];
        }

        // Görüntülenen işlere bağlı tekil faturaların özetini hesapla (birleşik faturalar tek kez sayılır)
        const uniqMap = new Map();
        this.rows.forEach((row) => {
            row.invoices.forEach((inv) => {
                const key = inv.id ? `ID_${inv.id}` : `NO_${inv.no}`;
                if (!uniqMap.has(key)) {
                    uniqMap.set(key, {
                        ...inv,
                        client: row.client,
                        taskIds: [row.id],
                        marks: row.mark ? [row.mark] : []
                    });
                } else {
                    const ex = uniqMap.get(key);
                    if (!ex.taskIds.includes(row.id)) ex.taskIds.push(row.id);
                    if (row.mark && !ex.marks.includes(row.mark)) ex.marks.push(row.mark);
                }
            });
        });
        this.uniqueInvoicesSummary = Array.from(uniqMap.values());
        this._sortRows();
    }

    _sortRows() {
        const factor = this.sortAscending ? 1 : -1;
        const key = this.sortKey;
        this.rows.sort((a, b) => String(a[key] || '').localeCompare(String(b[key] || ''), 'tr', { numeric: true }) * factor);
    }

    _updateHeaderSummary() {
        const titleEl = document.getElementById('reportResultTitle');
        if (!titleEl) return;
        const invoicedTaskCount = this.rows.filter((r) => r.hasInvoice).length;
        const totalByCur = {};
        this.uniqueInvoicesSummary.forEach((inv) => {
            if (inv.amount > 0) {
                totalByCur[inv.currency] = (totalByCur[inv.currency] || 0) + inv.amount;
            }
        });
        const totalStr = formatCurrencyMap(totalByCur);
        const invNote = this.uniqueInvoicesSummary.length > 0
            ? ` · ${invoicedTaskCount} işte ${this.uniqueInvoicesSummary.length} kesilen fatura (${totalStr})`
            : ' · Kesilmiş fatura bulunmuyor';
        titleEl.textContent = `Müvekkile Ait İşler — ${this.rows.length.toLocaleString('tr-TR')} iş${invNote}`;
    }

    async _openKolaybiInvoicePreview(invoiceId) {
        if (!invoiceId) return;
        const viewerWindow = window.open('', '_blank');
        if (!viewerWindow) {
            alert('Lütfen tarayıcınızda açılır pencere (pop-up) izni verin.');
            return;
        }
        viewerWindow.document.write("<div style='font-family:Segoe UI,sans-serif;padding:30px;text-align:center;'><h3>e-Fatura / e-SMM Yükleniyor...</h3><p>KolayBi üzerinden resmi belge getiriliyor, lütfen bekleyin.</p></div>");

        try {
            const { data, error } = await supabase.functions.invoke('create-kolaybi-invoice', {
                body: { action: 'view', invoiceId }
            });
            if (error || !data?.success) {
                throw new Error(error?.message || data?.error || 'Belge görüntülenemedi.');
            }
            const payload = data.data;
            if (typeof payload === 'string' && payload.toLowerCase().includes('<html')) {
                viewerWindow.document.open();
                viewerWindow.document.write(payload);
                viewerWindow.document.close();
            } else if (payload?.data && (payload.data.src || payload.data.content)) {
                const b64 = payload.data.src || payload.data.content;
                viewerWindow.document.open();
                viewerWindow.document.write(`<title>Fatura Görüntüle</title><body style="margin:0;padding:0;overflow:hidden;"><iframe width="100%" height="100%" style="border:none;" src="data:application/pdf;base64,${b64}"></iframe></body>`);
                viewerWindow.document.close();
            } else if (payload?.data?.url) {
                viewerWindow.location.href = payload.data.url;
            } else {
                throw new Error('Belge formatı çözümlenemedi.');
            }
        } catch (err) {
            viewerWindow.document.open();
            viewerWindow.document.write(`<div style="font-family:Segoe UI,sans-serif;color:#b91c1c;padding:30px;text-align:center;"><h3>Fatura Görüntülenemedi</h3><p>${escapeHtml(err.message)}</p></div>`);
            viewerWindow.document.close();
        }
    }

    renderTable(containerId, theadId, tbodyId) {
        document.getElementById('oppReportTabs')?.remove();
        const thead = document.getElementById(theadId);
        const tbody = document.getElementById(tbodyId);
        this._updateHeaderSummary();

        if (this._thead !== thead) {
            this._thead = thead;
            thead.addEventListener('click', (event) => {
                if (window.MainReportController?.currentStrategy !== this) return;
                const button = event.target.closest('[data-client-task-sort]');
                if (!button) return;
                const newKey = button.dataset.clientTaskSort;
                this.sortAscending = this.sortKey === newKey ? !this.sortAscending : newKey !== 'created_at';
                this.sortKey = newKey;
                this._sortRows();
                this.page = 0;
                this._renderBody(tbody);
            });
        }

        if (this._tbodyBound !== tbody) {
            this._tbodyBound = tbody;
            tbody.addEventListener('click', (event) => {
                if (window.MainReportController?.currentStrategy !== this) return;
                const invBtn = event.target.closest('[data-preview-invoice-id]');
                if (!invBtn) return;
                event.preventDefault();
                this._openKolaybiInvoicePreview(invBtn.dataset.previewInvoiceId);
            });
        }

        thead.innerHTML = `<tr>
            <th><button type="button" class="btn btn-link btn-sm font-weight-bold p-0" data-client-task-sort="id">İş No</button></th>
            <th><button type="button" class="btn btn-link btn-sm font-weight-bold p-0" data-client-task-sort="client">Müvekkil</button></th>
            <th>İşlem Adı</th>
            <th>Marka / Dosya</th>
            <th><button type="button" class="btn btn-link btn-sm font-weight-bold p-0" data-client-task-sort="created_at">Oluşturulma</button></th>
            <th>Son Tarih</th>
            <th><button type="button" class="btn btn-link btn-sm font-weight-bold p-0" data-client-task-sort="status">İş Durumu</button></th>
            <th><button type="button" class="btn btn-link btn-sm font-weight-bold p-0" data-client-task-sort="invoiceNos">Kesilen Fatura(lar)</button></th>
        </tr>`;
        this._renderBody(tbody);
    }

    _renderInvoiceCell(row) {
        if (!row.hasInvoice) {
            if (row.accrualCount > 0) {
                return `
                    <span class="badge badge-light border text-muted">Fatura Kesilmedi</span>
                    <div class="small text-muted mt-1">${escapeHtml(row.invoiceAmountText)}</div>
                    <div class="mt-1"><span class="badge ${row.paymentBadgeClass}" style="font-size:0.72em;">${escapeHtml(row.paymentStatusLabel)}</span></div>
                `;
            }
            return '<span class="text-muted small">-</span>';
        }

        const itemsHtml = row.invoices.map((inv) => {
            const dateStr = dateLabel(inv.date);
            const amtStr = inv.amount > 0 ? formatMoney(inv.amount, inv.currency) : '';
            const combinedBadge = inv.isCombined
                ? '<span class="badge badge-info ml-1" title="Bu fatura birden fazla tahakkuku birleştirerek kesilmiştir" style="font-size:0.68em;">Toplu Fatura</span>'
                : '';

            let noHtml = `<strong class="text-dark"><i class="fas fa-file-invoice mr-1 text-primary"></i>${escapeHtml(inv.no)}</strong>`;
            if (inv.kolaybiUuid && inv.id) {
                noHtml = `<a href="#" data-preview-invoice-id="${escapeHtml(inv.id)}" class="font-weight-bold text-success" title="e-Fatura / e-SMM Görüntüle">
                    <i class="fas fa-file-invoice mr-1"></i>${escapeHtml(inv.no)} <i class="fas fa-external-link-alt" style="font-size:0.75em;"></i>
                </a>`;
            } else if (inv.docUrl) {
                noHtml = `<a href="${escapeHtml(inv.docUrl)}" target="_blank" rel="noopener noreferrer" class="font-weight-bold text-primary" title="Belge PDF Aç">
                    <i class="fas fa-file-pdf mr-1"></i>${escapeHtml(inv.no)}
                </a>`;
            }

            return `
                <div class="mb-1">
                    <div>${noHtml}${combinedBadge}</div>
                    <div class="small text-muted">
                        ${dateStr !== '-' ? `${escapeHtml(dateStr)}` : ''}
                        ${amtStr ? `${dateStr !== '-' ? ' · ' : ''}<strong class="text-dark">${escapeHtml(amtStr)}</strong>` : ''}
                    </div>
                </div>
            `;
        }).join('');

        return `
            ${itemsHtml}
            ${row.paymentStatusLabel !== '-' ? `<span class="badge ${row.paymentBadgeClass}" style="font-size:0.72em;">${escapeHtml(row.paymentStatusLabel)}</span>` : ''}
        `;
    }

    _renderBody(tbody) {
        const pageCount = Math.max(1, Math.ceil(this.rows.length / DISPLAY_PAGE_SIZE));
        this.page = Math.min(this.page, pageCount - 1);
        const visible = this.rows.slice(this.page * DISPLAY_PAGE_SIZE, (this.page + 1) * DISPLAY_PAGE_SIZE);

        tbody.innerHTML = visible.length ? visible.map((row) => `<tr>
            <td style="white-space:nowrap;"><a href="task-update.html?id=${encodeURIComponent(row.id)}" class="font-weight-bold" target="_blank" rel="noopener noreferrer">#${escapeHtml(row.id)}</a></td>
            <td>${escapeHtml(row.client)}</td>
            <td><strong>${escapeHtml(row.type)}</strong>${row.title && row.title !== row.type ? `<div class="text-muted small">${escapeHtml(row.title)}</div>` : ''}</td>
            <td>${escapeHtml(row.mark || '-')} ${row.applicationNo ? `<div class="text-muted small">${escapeHtml(row.applicationNo)}</div>` : ''}</td>
            <td style="white-space:nowrap;">${escapeHtml(dateTimeLabel(row.created_at))}</td>
            <td style="white-space:nowrap;">${escapeHtml(dateLabel(row.officialDue || row.operationalDue || row.deliveryDate))}</td>
            <td><span class="badge badge-light border" style="white-space:normal;">${escapeHtml(row.status)}</span></td>
            <td style="min-width:210px;">${this._renderInvoiceCell(row)}</td>
        </tr>`).join('') : '<tr><td colspan="8" class="text-center py-5 text-muted">Bu kriterlere uygun iş bulunamadı.</td></tr>';

        let pager = document.getElementById('clientTasksPager');
        if (!pager) {
            pager = document.createElement('div');
            pager.id = 'clientTasksPager';
            pager.className = 'px-3 pb-3 d-flex flex-wrap align-items-center justify-content-between';
            const tableWrapper = document.getElementById('dynamicReportTable').closest('.table-responsive');
            tableWrapper.insertAdjacentElement('afterend', pager);
            pager.addEventListener('click', (event) => {
                const button = event.target.closest('button[data-client-page]');
                if (!button || window.MainReportController?.currentStrategy !== this) return;
                this.page = Math.min(Math.max(0, this.page + Number(button.dataset.clientPage)), Math.ceil(this.rows.length / DISPLAY_PAGE_SIZE) - 1 || 0);
                this._renderBody(tbody);
            });
        }
        pager.innerHTML = `<small class="text-muted">Toplam ${this.rows.length.toLocaleString('tr-TR')} iş · ${this.uniqueInvoicesSummary.length.toLocaleString('tr-TR')} tekil fatura · Excel ve PDF çıktıları tüm sonuçları içerir.</small>
            <div class="d-flex align-items-center" style="gap:10px;">
                <button type="button" class="btn btn-outline-secondary btn-sm" data-client-page="-1" ${this.page === 0 ? 'disabled' : ''}>Önceki</button>
                <span class="small">${this.page + 1} / ${pageCount}</span>
                <button type="button" class="btn btn-outline-secondary btn-sm" data-client-page="1" ${this.page >= pageCount - 1 ? 'disabled' : ''}>Sonraki</button>
            </div>`;
    }

    async exportExcel() {
        await loadExternalScript('https://cdnjs.cloudflare.com/ajax/libs/exceljs/4.3.0/exceljs.min.js', () => !!window.ExcelJS);
        await loadExternalScript('https://cdn.jsdelivr.net/npm/file-saver@2.0.5/dist/FileSaver.min.js', () => !!window.saveAs);

        const workbook = new window.ExcelJS.Workbook();
        const styleHeader = (sheet) => {
            sheet.getRow(1).eachCell((cell) => {
                cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
                cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1A2B4C' } };
                cell.alignment = { vertical: 'middle', wrapText: true };
            });
            sheet.getRow(1).height = 30;
        };

        // 1. SEKME: Müvekkile Ait İşler + Bağlı Fatura Sütunları
        const sheet = workbook.addWorksheet('Müvekkile Ait İşler', { views: [{ state: 'frozen', ySplit: 1 }] });
        sheet.columns = [
            { header: 'İş No', key: 'id', width: 14 },
            { header: 'Müvekkil', key: 'client', width: 34 },
            { header: 'İşlem Adı', key: 'type', width: 30 },
            { header: 'Görev Başlığı', key: 'title', width: 34 },
            { header: 'Marka / Dosya', key: 'mark', width: 28 },
            { header: 'Başvuru / IR No', key: 'applicationNo', width: 20 },
            { header: 'Oluşturulma Tarihi', key: 'created', width: 20 },
            { header: 'Resmi Son Tarih', key: 'officialDue', width: 16 },
            { header: 'İş Durumu', key: 'status', width: 22 },
            { header: 'Kesilen Fatura No', key: 'invoiceNos', width: 26 },
            { header: 'Fatura Tarihi', key: 'invoiceDates', width: 18 },
            { header: 'Fatura / Tahakkuk Tutarı', key: 'invoiceAmount', width: 24 },
            { header: 'Tahsilat Durumu', key: 'paymentStatus', width: 18 },
            { header: 'Görev Açıklaması', key: 'description', width: 38 }
        ];
        styleHeader(sheet);

        for (const row of this.rows) {
            sheet.addRow({
                id: row.id,
                client: row.client,
                type: row.type,
                title: row.title,
                mark: row.mark || '-',
                applicationNo: row.applicationNo || '-',
                created: dateTimeLabel(row.created_at),
                officialDue: dateLabel(row.officialDue),
                status: row.status,
                invoiceNos: row.invoiceNos || 'Fatura Kesilmedi',
                invoiceDates: row.invoiceDates,
                invoiceAmount: row.invoiceAmountText,
                paymentStatus: row.paymentStatusLabel,
                description: row.description
            });
        }
        sheet.autoFilter = { from: 'A1', to: 'N1' };

        // 2. SEKME: Kesilen Faturalar Özeti (Toplu faturaların mükerrer toplanmasını önleyen tekilleştirilmiş liste)
        const invSheet = workbook.addWorksheet('Kesilen Faturalar Özeti', { views: [{ state: 'frozen', ySplit: 1 }] });
        invSheet.columns = [
            { header: 'Fatura / Belge No', key: 'no', width: 24 },
            { header: 'Fatura Tarihi', key: 'date', width: 16 },
            { header: 'Müvekkil', key: 'client', width: 36 },
            { header: 'Bağlı İş Numaraları', key: 'tasks', width: 26 },
            { header: 'İlgili Markalar / Dosyalar', key: 'marks', width: 36 },
            { header: 'Fatura Tipi', key: 'typeLabel', width: 20 },
            { header: 'Toplam Tutar', key: 'amount', width: 18 },
            { header: 'Para Birimi', key: 'currency', width: 14 }
        ];
        styleHeader(invSheet);

        for (const inv of this.uniqueInvoicesSummary) {
            invSheet.addRow({
                no: inv.no,
                date: dateLabel(inv.date),
                client: inv.clientName || inv.client || '-',
                tasks: inv.taskIds.map((id) => `#${id}`).join(', '),
                marks: inv.marks.length ? inv.marks.join(', ') : '-',
                typeLabel: inv.isCombined ? 'Toplu / Birleşik Fatura' : (inv.kind === 'debit_note' ? 'Debit Note' : (inv.kind === 'masraf_dekontu' ? 'Masraf Dekontu' : 'Tekil Fatura')),
                amount: inv.amount > 0 ? Number(inv.amount.toFixed(2)) : 0,
                currency: inv.currency
            });
        }
        if (this.uniqueInvoicesSummary.length > 0) {
            invSheet.getColumn('amount').numFmt = '#,##0.00';
            invSheet.autoFilter = { from: 'A1', to: 'H1' };
        }

        const content = await workbook.xlsx.writeBuffer();
        window.saveAs(new Blob([content]), `Muvekkile_Ait_Isler_ve_Faturalar_${new Date().toISOString().slice(0, 10)}.xlsx`);
    }

    async exportPDF() {
        await loadExternalScript('https://cdnjs.cloudflare.com/ajax/libs/jspdf/2.5.1/jspdf.umd.min.js', () => !!window.jspdf);
        await loadExternalScript('https://cdnjs.cloudflare.com/ajax/libs/jspdf-autotable/3.5.29/jspdf.plugin.autotable.min.js', () => !!window.jspdf?.jsPDF?.API?.autoTable);

        const doc = new window.jspdf.jsPDF({ orientation: 'landscape', format: 'a3' });
        const ascii = (value) => String(value || '-').replace(/[ĞğÜüŞşİıÖöÇç]/g, (c) => ({
            'Ğ': 'G', 'ğ': 'g', 'Ü': 'U', 'ü': 'u', 'Ş': 'S', 'ş': 's', 'İ': 'I', 'ı': 'i', 'Ö': 'O', 'ö': 'o', 'Ç': 'C', 'ç': 'c'
        }[c]));

        const totalByCur = {};
        this.uniqueInvoicesSummary.forEach((inv) => {
            if (inv.amount > 0) totalByCur[inv.currency] = (totalByCur[inv.currency] || 0) + inv.amount;
        });
        const totalInvText = formatCurrencyMap(totalByCur);

        doc.setFontSize(14);
        doc.text('MUVEKKILE AIT ISLER VE KESILEN FATURALAR RAPORU', 14, 16);
        doc.setFontSize(9);
        doc.text(
            ascii(`Toplam Is: ${this.rows.length}  |  Kesilen Tekil Fatura: ${this.uniqueInvoicesSummary.length} (${totalInvText})  |  Tarih Araligi: ${this.dateFrom || 'Baslangic yok'} - ${this.dateTo || 'Bitis yok'}`),
            14,
            23
        );

        doc.autoTable({
            startY: 29,
            head: [[
                'Is No', 'Muvekkil', 'Islem Adi', 'Marka / Dosya', 'Basvuru No',
                'Olusturulma', 'Son Tarih', 'Is Durumu', 'Kesilen Fatura No', 'Fatura Tarihi', 'Fatura Tutari', 'Tahsilat'
            ]],
            body: this.rows.map((r) => [
                `#${ascii(r.id)}`,
                ascii(r.client),
                ascii(r.type),
                ascii(r.mark || '-'),
                ascii(r.applicationNo || '-'),
                dateTimeLabel(r.created_at),
                dateLabel(r.officialDue || r.operationalDue || r.deliveryDate),
                ascii(r.status),
                ascii(r.invoiceNos || '-'),
                ascii(r.invoiceDates || '-'),
                ascii(r.invoiceAmountText || '-'),
                ascii(r.paymentStatusLabel || '-')
            ]),
            styles: { fontSize: 7.5, cellPadding: 2, overflow: 'linebreak' },
            headStyles: { fillColor: [26, 43, 76] }
        });

        doc.save(`Muvekkile_Ait_Isler_ve_Faturalar_${new Date().toISOString().slice(0, 10)}.pdf`);
    }
}