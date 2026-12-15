/**
 * Sistem Raporları > Müvekkil Alacak ve Tahsilat Takip Raporu
 *
 * Özellikler:
 * 1) Tarih kısıtı olmaksızın (isteğe bağlı tarih aralığı filtreli) ödenmemiş ('unpaid') ve kısmen ödenmiş ('partially_paid') tüm açık tahakkukları getirir.
 * 2) Faturalandırılmış (e-Fatura / Debit Note / Masraf Dekontu) ve henüz faturalandırılmamış alacakları birlikte veya ayrı ayrı filtreleyebilir.
 * 3) Fatura tarihi (yoksa tahakkuk tarihi) üzerinden geçen gün sayısını hesaplayarak 0-30, 31-60, 61-90 ve 90+ gün yaşlandırma (aging) analizi sunar.
 * 4) Rapor ekranından ayrılmadan doğrudan:
 *    - Hızlı Tahsilat / Ödeme Kaydı (Tam Ödeme veya Kısmi Ödeme + Ödeme Tarihi + Dekont Yükleme)
 *    - Tarih Damgalı Tahsilat Takip Notu Ekleme / Güncelleme
 *    işlemlerini ana Tahakkuklar modülüyle (%100 veritabanı uyumlu) gerçekleştirir.
 * 5) 3 Sekmeli Excel (Özet, Yaşlandırma, Detaylı Takip) ve EVREKA antetli Cari Alacak Ekstresi PDF / ZIP çıktısı üretir.
 */

import { supabase, accrualService } from '../../supabase-config.js';
import { showNotification } from '../../utils.js';

const CURRENCY_ORDER = ['TRY', 'EUR', 'USD', 'GBP', 'CHF'];
const PAGE_BATCH_SIZE = 1000;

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

const formatCurrencyMap = (mapObj, emptyText = '0,00 TRY') => {
    const entries = Object.entries(mapObj || {})
        .filter(([, amt]) => Number(amt) > 0.009)
        .sort(([a], [b]) => {
            const ia = CURRENCY_ORDER.indexOf(a);
            const ib = CURRENCY_ORDER.indexOf(b);
            return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib) || a.localeCompare(b);
        });
    if (!entries.length) return emptyText;
    return entries.map(([cur, amt]) => formatAmount(amt, cur)).join(' + ');
};

const addCurrencyMaps = (target, source) => {
    Object.entries(source || {}).forEach(([cur, amt]) => {
        const val = Number(amt) || 0;
        if (val > 0.009) {
            const c = normalizeCurrency(cur);
            target[c] = (target[c] || 0) + val;
        }
    });
    return target;
};

const primaryNumericScore = (mapObj) => {
    // Sıralama kolaylığı için döviz ağırlıklı yaklaşık büyüklük skoru (yalnızca satır sıralamasında kullanılır, toplamlarda dövizler asla karıştırılmaz)
    const weights = { TRY: 1, USD: 36, EUR: 39, CHF: 41, GBP: 46 };
    let score = 0;
    Object.entries(mapObj || {}).forEach(([c, a]) => {
        score += (Number(a) || 0) * (weights[normalizeCurrency(c)] || 1);
    });
    return score;
};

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
                reject(new Error(`Kütüphane başlatılamadı: ${src}`));
            }
        };
        script.onerror = () => {
            script.remove();
            scriptPromises.delete(src);
            reject(new Error(`Kütüphane yüklenemedi: ${src}`));
        };
        document.head.appendChild(script);
    });

    scriptPromises.set(src, promise);
    return promise;
};

export class ClientReceivablesReport {
    constructor() {
        this.selectedClients = new Map(); // id -> name
        this.selectAllClients = true; // Hızlı takip için varsayılan tüm müvekkiller açık
        this.billingFilter = 'all'; // all | billed | unbilled
        this.paymentStatusFilter = 'all_open'; // all_open | unpaid | partially_paid
        this.agingFilter = 'all'; // all | 0_30 | 31_60 | 61_90 | 30_plus | 60_plus | 90_plus
        this.departmentFilter = 'ALL'; // ALL | EVREKA | HUKUK
        this.dateFrom = '';
        this.dateTo = '';

        this.viewMode = 'summary'; // 'summary' (Müvekkil Bazlı) | 'items' (Kalem Bazlı Takip)
        this.quickSearch = '';
        this.activeAgingQuickBucket = 'all'; // all | 0_30 | 31_60 | 61_90 | 90_plus
        this.summarySort = { key: 'score', asc: false };
        this.itemSort = { key: 'ageDays', asc: false };

        this.allItems = [];
        this.clientSummaries = [];
        this.expandedClients = new Set();

        this.searchTimer = null;
        this.searchSequence = 0;
        this._cachedLogos = {};
        this._eventsBound = false;
        this._activeModalItem = null;
    }

    renderFilters(containerId) {
        const root = document.getElementById(containerId);
        if (!root) return;

        root.innerHTML = `
            <div class="col-lg-5 mb-3">
                <div class="d-flex justify-content-between align-items-center mb-1">
                    <label for="crClientSearch" class="font-weight-bold text-dark mb-0">Müvekkil Seçimi</label>
                    <div class="custom-control custom-switch">
                        <input type="checkbox" class="custom-control-input" id="crSelectAllClients" ${this.selectAllClients ? 'checked' : ''}>
                        <label class="custom-control-label font-weight-bold text-primary small" for="crSelectAllClients">Tüm Müvekkiller</label>
                    </div>
                </div>
                <div class="position-relative">
                    <input id="crClientSearch" type="search" class="form-control" autocomplete="off"
                        placeholder="Belirli müvekkil aramak için yazın..." ${this.selectAllClients ? 'disabled' : ''} />
                    <div id="crClientResults" class="list-group position-absolute w-100 shadow-sm"
                        style="display:none;z-index:1050;max-height:240px;overflow-y:auto;background:white;"></div>
                </div>
            </div>

            <div class="col-sm-6 col-lg-3 mb-3">
                <label for="crBillingFilter" class="font-weight-bold text-dark mb-1">Belge / Fatura Durumu</label>
                <select id="crBillingFilter" class="form-control">
                    <option value="all" ${this.billingFilter === 'all' ? 'selected' : ''}>Tümü (Faturalı + Faturasız)</option>
                    <option value="billed" ${this.billingFilter === 'billed' ? 'selected' : ''}>Belgesi Kesilmiş (Fatura / Debit / Dekont)</option>
                    <option value="unbilled" ${this.billingFilter === 'unbilled' ? 'selected' : ''}>Henüz Faturalandırılmamış Tahakkuklar</option>
                </select>
            </div>

            <div class="col-sm-6 col-lg-2 mb-3">
                <label for="crPaymentStatus" class="font-weight-bold text-dark mb-1">Tahsilat Durumu</label>
                <select id="crPaymentStatus" class="form-control">
                    <option value="all_open" ${this.paymentStatusFilter === 'all_open' ? 'selected' : ''}>Tüm Açık Alacaklar</option>
                    <option value="unpaid" ${this.paymentStatusFilter === 'unpaid' ? 'selected' : ''}>Hiç Ödenmemiş</option>
                    <option value="partially_paid" ${this.paymentStatusFilter === 'partially_paid' ? 'selected' : ''}>Kısmen Ödenmiş</option>
                </select>
            </div>

            <div class="col-sm-6 col-lg-2 mb-3">
                <label for="crDepartment" class="font-weight-bold text-dark mb-1">Departman</label>
                <select id="crDepartment" class="form-control">
                    <option value="ALL" ${this.departmentFilter === 'ALL' ? 'selected' : ''}>Tümü</option>
                    <option value="EVREKA" ${this.departmentFilter === 'EVREKA' ? 'selected' : ''}>EVREKA Danışmanlık</option>
                    <option value="HUKUK" ${this.departmentFilter === 'HUKUK' ? 'selected' : ''}>EVREKA Hukuk</option>
                </select>
            </div>

            <div class="col-sm-6 col-lg-3 mb-3">
                <label for="crAgingFilter" class="font-weight-bold text-dark mb-1">Bekleme / Yaşlandırma Süresi</label>
                <select id="crAgingFilter" class="form-control">
                    <option value="all" ${this.agingFilter === 'all' ? 'selected' : ''}>Tüm Süreler</option>
                    <option value="0_30" ${this.agingFilter === '0_30' ? 'selected' : ''}>0 – 30 Gün (Güncel)</option>
                    <option value="31_60" ${this.agingFilter === '31_60' ? 'selected' : ''}>31 – 60 Gün</option>
                    <option value="61_90" ${this.agingFilter === '61_90' ? 'selected' : ''}>61 – 90 Gün</option>
                    <option value="30_plus" ${this.agingFilter === '30_plus' ? 'selected' : ''}>30+ Gün Bekleyenler</option>
                    <option value="60_plus" ${this.agingFilter === '60_plus' ? 'selected' : ''}>60+ Gün Bekleyenler</option>
                    <option value="90_plus" ${this.agingFilter === '90_plus' ? 'selected' : ''}>90+ Gün (Kritik Gecikme)</option>
                </select>
            </div>

            <div class="col-sm-6 col-lg-3 mb-3">
                <label for="crDateFrom" class="font-weight-bold text-dark mb-1">Başlangıç Tarihi <small class="text-muted">(Opsiyonel)</small></label>
                <input id="crDateFrom" type="date" class="form-control" value="${escapeHtml(this.dateFrom)}" />
            </div>

            <div class="col-sm-6 col-lg-3 mb-3">
                <label for="crDateTo" class="font-weight-bold text-dark mb-1">Bitiş Tarihi <small class="text-muted">(Opsiyonel)</small></label>
                <input id="crDateTo" type="date" class="form-control" value="${escapeHtml(this.dateTo)}" />
            </div>

            <div class="col-lg-3 mb-3 d-flex align-items-end">
                <button type="button" id="btnGenerateReport" class="btn btn-success btn-block font-weight-bold"
                    style="white-space:nowrap;" ${(this.selectAllClients || this.selectedClients.size > 0) ? '' : 'disabled'}>
                    <i class="fas fa-play mr-1"></i> Üret
                </button>
            </div>

            <div class="col-12 mb-1">
                <div id="crSelectedClients" class="p-2 border rounded d-flex flex-wrap align-items-center"
                    style="gap:8px;min-height:44px;background:#f8faff;"></div>
                <small class="text-muted mt-2 d-block">
                    <i class="fas fa-tasks mr-1 text-primary"></i>
                    Ödenmemiş ve kısmen ödenmiş tüm alacakları yaşlandırma (gün) analiziyle listeler. Rapor içerisinden doğrudan <strong>Tahsilat / Ödeme Kaydı</strong> girebilir, <strong>Takip Notu</strong> ekleyebilir ve müvekkile özel <strong>Cari Alacak Ekstresi PDF</strong> indirebilirsiniz.
                </small>
            </div>
        `;

        this._renderSelectedTags();
        this._ensureTrackingModals();

        const searchInput = document.getElementById('crClientSearch');
        const resultsBox = document.getElementById('crClientResults');
        const allSwitch = document.getElementById('crSelectAllClients');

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

        document.getElementById('crSelectedClients').addEventListener('click', (event) => {
            const removeBtn = event.target.closest('button[data-remove-person]');
            if (!removeBtn) return;
            this.selectedClients.delete(removeBtn.dataset.removePerson);
            this._renderSelectedTags();
        });

        document.getElementById('crBillingFilter').addEventListener('change', (e) => { this.billingFilter = e.target.value; });
        document.getElementById('crPaymentStatus').addEventListener('change', (e) => { this.paymentStatusFilter = e.target.value; });
        document.getElementById('crDepartment').addEventListener('change', (e) => { this.departmentFilter = e.target.value; });
        document.getElementById('crAgingFilter').addEventListener('change', (e) => {
            this.agingFilter = e.target.value;
            this.activeAgingQuickBucket = 'all';
        });
        document.getElementById('crDateFrom').addEventListener('change', (e) => { this.dateFrom = e.target.value; });
        document.getElementById('crDateTo').addEventListener('change', (e) => { this.dateTo = e.target.value; });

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
            console.error('[ClientReceivablesReport] Müvekkil arama hatası:', err);
            resultsBox.innerHTML = '<div class="p-3 text-danger small">Arama sırasında hata oluştu.</div>';
            resultsBox.style.display = 'block';
        }
    }

    _renderSelectedTags() {
        const box = document.getElementById('crSelectedClients');
        if (!box) return;

        if (this.selectAllClients) {
            box.innerHTML = `<span class="badge badge-primary px-3 py-2" style="font-size:0.9em;">
                <i class="fas fa-users mr-1"></i> Tüm Müvekkiller Seçili (Açık Alacağı Bulunan Tüm Cariler Taranır)
            </span>`;
        } else if (this.selectedClients.size > 0) {
            box.innerHTML = Array.from(this.selectedClients, ([id, name]) => `
                <span class="d-inline-flex align-items-center border rounded bg-white px-2 py-1" style="gap:8px;">
                    <span class="font-weight-bold text-dark small">${escapeHtml(name)}</span>
                    <button type="button" class="btn btn-link btn-sm text-danger p-0" data-remove-person="${escapeHtml(id)}">&times;</button>
                </span>
            `).join('');
        } else {
            box.innerHTML = '<span class="text-muted small px-2">Henüz müvekkil seçilmedi. Yukarıdan arayıp ekleyin veya "Tüm Müvekkiller" anahtarını açın.</span>';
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

    _hasManualValidInvoiceNo(efnStr) {
        if (!efnStr || efnStr === '-') return false;
        const lower = String(efnStr).toLowerCase().trim();
        if (!/\d/.test(lower)) return false;
        const notInvWords = ['kesil', 'yok', 'iptal', 'bekliyor', 'muaf'];
        return !notInvWords.some((w) => lower.includes(w));
    }

    // AccrualUIManager ile %100 uyumlu dinamik tutar (Tevkifat + Hukuk SMM Stopaj) hesaplayıcı
    _computeAccrualTotalAndBreakdown(acc, person) {
        if (acc.single_item_invoice === true && Number(acc.single_item_invoice_amount) > 0) {
            const cur = normalizeCurrency(acc.single_item_invoice_currency || 'TRY');
            const amt = Number(acc.single_item_invoice_amount);
            return { totalMap: { [cur]: amt }, offMap: {}, srvMap: { [cur]: amt } };
        }

        const items = Array.isArray(acc.accrual_items) ? acc.accrual_items : [];
        if (items.length > 0) {
            const isTevkifatli = person?.has_tevkifat === true;
            const taxNo = String(person?.tax_no || person?.tckn || '').trim();
            const isCorporate = taxNo.length !== 11;
            const dept = String(acc.department || 'EVREKA').toUpperCase();

            const totalMap = {};
            const offMap = {};
            const srvMap = {};

            items.forEach((i) => {
                const qty = Number(i.quantity) || 1;
                const price = Number(i.unit_price) || 0;
                const vat = Number(i.vat_rate) || 0;
                const cur = normalizeCurrency(i.currency || 'TRY');
                const fType = i.fee_type || '';
                const isSrv = (fType === 'Hizmet' || fType === 'Hukuk Danışmanlık');

                let amt = 0;
                if (isSrv) {
                    const effectiveVat = isTevkifatli ? vat * 0.1 : vat;
                    if (dept === 'HUKUK') {
                        if (isCorporate) {
                            const grossPrice = price / 0.8;
                            amt = (qty * grossPrice) * (1 + (effectiveVat / 100) - 0.20);
                        } else {
                            amt = (qty * price) * (1 + (effectiveVat / 100));
                        }
                    } else {
                        amt = (qty * price) * (1 + (effectiveVat / 100));
                    }
                    if (amt > 0) srvMap[cur] = (srvMap[cur] || 0) + amt;
                } else {
                    amt = Number(i.total_amount) || ((qty * price) * (1 + (vat / 100)));
                    if (amt > 0) offMap[cur] = (offMap[cur] || 0) + amt;
                }

                if (amt > 0) totalMap[cur] = (totalMap[cur] || 0) + amt;
            });

            if (Object.keys(totalMap).length > 0) {
                return { totalMap, offMap, srvMap };
            }
        }

        if (Array.isArray(acc.total_amount) && acc.total_amount.length > 0) {
            const totalMap = {};
            acc.total_amount.forEach((entry) => {
                const amt = Number(entry?.amount) || 0;
                const cur = normalizeCurrency(entry?.currency || 'TRY');
                if (amt > 0) totalMap[cur] = (totalMap[cur] || 0) + amt;
            });
            if (Object.keys(totalMap).length > 0) {
                return { totalMap, offMap: {}, srvMap: { ...totalMap } };
            }
        }

        const vatMult = 1 + ((Number(acc.vat_rate) || 0) / 100);
        const offAmt = acc.apply_vat_to_official_fee
            ? (Number(acc.official_fee_amount) || 0) * vatMult
            : (Number(acc.official_fee_amount) || 0);
        const srvAmt = (Number(acc.service_fee_amount) || 0) * vatMult;
        const offCur = normalizeCurrency(acc.official_fee_currency || 'TRY');
        const srvCur = normalizeCurrency(acc.service_fee_currency || 'TRY');
        const totalMap = {};
        const offMap = {};
        const srvMap = {};
        if (offAmt > 0) { offMap[offCur] = offAmt; totalMap[offCur] = (totalMap[offCur] || 0) + offAmt; }
        if (srvAmt > 0) { srvMap[srvCur] = srvAmt; totalMap[srvCur] = (totalMap[srvCur] || 0) + srvAmt; }
        return { totalMap, offMap, srvMap };
    }

    _matchesAgingFilter(ageDays, filterKey) {
        if (!filterKey || filterKey === 'all') return true;
        if (filterKey === '0_30') return ageDays <= 30;
        if (filterKey === '31_60') return ageDays >= 31 && ageDays <= 60;
        if (filterKey === '61_90') return ageDays >= 61 && ageDays <= 90;
        if (filterKey === '30_plus') return ageDays > 30;
        if (filterKey === '60_plus') return ageDays > 60;
        if (filterKey === '90_plus') return ageDays > 90;
        return true;
    }

    _getAgingBucket(ageDays) {
        if (ageDays <= 30) return '0_30';
        if (ageDays <= 60) return '31_60';
        if (ageDays <= 90) return '61_90';
        return '90_plus';
    }

    _extractFollowUpNotes(description) {
        if (!description) return { cleanDesc: '', notes: [] };
        const lines = String(description).split('\n');
        const notes = [];
        const otherLines = [];
        lines.forEach((line) => {
            const trimmed = line.trim();
            if (/^\[Takip[:\s-]/i.test(trimmed)) {
                notes.push(trimmed);
            } else if (trimmed) {
                otherLines.push(trimmed);
            }
        });
        return {
            cleanDesc: otherLines.join(' · '),
            notes
        };
    }

    async fetchData() {
        if (!this.selectAllClients && this.selectedClients.size === 0) {
            throw new Error('Lütfen en az bir müvekkil seçin veya "Tüm Müvekkiller" seçeneğini işaretleyin.');
        }
        if (this.dateFrom && this.dateTo && this.dateFrom > this.dateTo) {
            throw new Error('Başlangıç tarihi bitiş tarihinden sonra olamaz.');
        }

        const selectedIds = this.selectAllClients ? null : Array.from(this.selectedClients.keys());
        const targetStatuses = this.paymentStatusFilter === 'unpaid'
            ? ['unpaid']
            : (this.paymentStatusFilter === 'partially_paid' ? ['partially_paid'] : ['unpaid', 'partially_paid']);

        // 1. Açık tahakkukları sayfalayarak çek (1000 satır limitine takılmaz)
        const rawAccruals = [];
        let offset = 0;
        while (true) {
            let query = supabase
                .from('accruals')
                .select('*, accrual_items(*), accrual_documents(*)')
                .in('status', targetStatuses)
                .order('created_at', { ascending: true })
                .order('id', { ascending: true })
                .range(offset, offset + PAGE_BATCH_SIZE - 1);

            if (this.departmentFilter !== 'ALL') {
                query = query.eq('department', this.departmentFilter);
            }

            const { data, error } = await query;
            if (error) throw new Error('Açık tahakkuklar okunamadı: ' + error.message);
            if (data && data.length > 0) rawAccruals.push(...data);
            if (!data || data.length < PAGE_BATCH_SIZE) break;
            offset += PAGE_BATCH_SIZE;
        }

        if (rawAccruals.length === 0) {
            this.allItems = [];
            this.clientSummaries = [];
            return;
        }

        const accrualIds = rawAccruals.map((a) => String(a.id));

        // 2. accrual_invoices köprüsünü ve aktif faturaları çek
        const links = [];
        for (let i = 0; i < accrualIds.length; i += 200) {
            const chunk = accrualIds.slice(i, i + 200);
            const { data: lData, error: lErr } = await supabase
                .from('accrual_invoices')
                .select('accrual_id, invoice_id')
                .in('accrual_id', chunk);
            if (lErr) throw new Error('Fatura bağlantıları okunamadı: ' + lErr.message);
            if (lData) links.push(...lData);
        }

        const invoiceIds = [...new Set(links.map((l) => String(l.invoice_id)).filter(Boolean))];
        const invoiceById = new Map();
        for (let i = 0; i < invoiceIds.length; i += 200) {
            const chunk = invoiceIds.slice(i, i + 200);
            const { data: invData, error: invErr } = await supabase
                .from('invoices')
                .select('*')
                .in('id', chunk);
            if (invErr) throw new Error('Faturalar okunamadı: ' + invErr.message);
            for (const inv of (invData || [])) {
                if (this._isInvoiceActive(inv)) {
                    invoiceById.set(String(inv.id), inv);
                }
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

        // 3. Bağlı görevleri (v_tasks_dashboard) çek
        const taskIds = [...new Set(rawAccruals.map((a) => String(a.task_id || '')).filter((id) => id && id !== 'null'))];
        const taskMap = new Map();
        for (let i = 0; i < taskIds.length; i += 150) {
            const chunk = taskIds.slice(i, i + 150);
            const { data: tData } = await supabase
                .from('v_tasks_dashboard')
                .select('id, title, task_owner_id, ip_record_id, iprecordApplicationNo, iprecordTitle')
                .in('id', chunk);
            for (const t of (tData || [])) {
                taskMap.set(String(t.id), t);
            }
        }

        // 4. İlgili tüm müvekkil (persons) ve iletişim (persons_related) kayıtlarını çek
        const clientIdsSet = new Set();
        rawAccruals.forEach((acc) => {
            if (acc.tp_invoice_party_id) clientIdsSet.add(String(acc.tp_invoice_party_id));
            if (acc.service_invoice_party_id) clientIdsSet.add(String(acc.service_invoice_party_id));
            const t = acc.task_id ? taskMap.get(String(acc.task_id)) : null;
            if (t?.task_owner_id) clientIdsSet.add(String(t.task_owner_id));
        });
        invoiceById.forEach((inv) => {
            if (inv.client_id) clientIdsSet.add(String(inv.client_id));
        });

        const personMap = new Map();
        const relatedContactsMap = new Map();
        const allClientIds = Array.from(clientIdsSet);
        for (let i = 0; i < allClientIds.length; i += 150) {
            const chunk = allClientIds.slice(i, i + 150);
            const [pRes, prRes] = await Promise.all([
                supabase
                    .from('persons')
                    .select('id, name, address, province, district, country_code, tax_office, tax_no, tckn, email, phone, has_tevkifat')
                    .in('id', chunk),
                supabase
                    .from('persons_related')
                    .select('person_id, name, email, phone')
                    .in('person_id', chunk)
            ]);
            for (const p of (pRes.data || [])) {
                personMap.set(String(p.id), p);
            }
            for (const pr of (prRes.data || [])) {
                const pid = String(pr.person_id);
                if (!relatedContactsMap.has(pid)) relatedContactsMap.set(pid, []);
                relatedContactsMap.get(pid).push(pr);
            }
        }

        const todayMidnight = new Date();
        todayMidnight.setHours(0, 0, 0, 0);

        const processedItems = [];
        const summaryByClient = new Map();

        for (const acc of rawAccruals) {
            const accId = String(acc.id);
            const linkedInvs = invoicesByAccrual.get(accId) || [];
            const task = acc.task_id ? taskMap.get(String(acc.task_id)) : null;

            // Müvekkil (Cari) tespiti: Aktif Fatura Carisi -> Hizmet Fatura Carisi -> TP/Müvekkil Carisi -> Görev Sahibi
            const primaryInv = linkedInvs[0] || null;
            const clientId = String(
                primaryInv?.client_id ||
                acc.service_invoice_party_id ||
                acc.tp_invoice_party_id ||
                task?.task_owner_id ||
                'unassigned'
            );

            if (selectedIds && !selectedIds.includes(clientId)) continue;

            const person = personMap.get(clientId) || {
                id: clientId,
                name: this.selectedClients.get(clientId) || (clientId === 'unassigned' ? 'Cari Atanmamış Tahakkuklar' : 'Bilinmeyen Müvekkil')
            };

            // Belge / Fatura durumu tespiti
            const docs = Array.isArray(acc.accrual_documents) ? acc.accrual_documents : [];
            const debitDoc = docs.find((d) => String(d.document_type || '').toLowerCase() === 'debit_note');
            const masrafDoc = docs.find((d) =>
                String(d.document_type || '').toLowerCase().includes('masraf_dekontu') ||
                String(d.document_name || '').toLowerCase().includes('masraf dekontu')
            );

            const activeInvNos = [...new Set(linkedInvs.map((inv) => inv.invoice_no || inv.kolaybi_invoice_id).filter(Boolean))];
            const hasManualInv = activeInvNos.length === 0 && this._hasManualValidInvoiceNo(acc.evreka_invoice_no);
            const isBilled = activeInvNos.length > 0 || hasManualInv || Boolean(debitDoc) || Boolean(masrafDoc);

            if (this.billingFilter === 'billed' && !isBilled) continue;
            if (this.billingFilter === 'unbilled' && isBilled) continue;

            // Referans tarih & Bekleme / Yaşlandırma günü hesabı
            const earliestInvDateISO = linkedInvs
                .map((inv) => toISODateOnly(inv.invoice_date) || toISODateOnly(inv.created_at))
                .filter(Boolean)
                .sort()[0] || null;
            const createdDateISO = toISODateOnly(acc.created_at);
            const effectiveDateISO = earliestInvDateISO || createdDateISO || new Date().toISOString().slice(0, 10);

            if (this.dateFrom && effectiveDateISO < this.dateFrom) continue;
            if (this.dateTo && effectiveDateISO > this.dateTo) continue;

            const effDateObj = new Date(`${effectiveDateISO}T00:00:00`);
            const ageDays = Number.isNaN(effDateObj.getTime())
                ? 0
                : Math.max(0, Math.floor((todayMidnight.getTime() - effDateObj.getTime()) / (1000 * 60 * 60 * 24)));

            if (!this._matchesAgingFilter(ageDays, this.agingFilter)) continue;

            // Tutar ve Kalan Alacak Hesabı
            const { totalMap, offMap, srvMap } = this._computeAccrualTotalAndBreakdown(acc, person);
            let openMap = {};
            if (acc.status === 'unpaid') {
                openMap = { ...totalMap };
            } else if (acc.status === 'partially_paid') {
                const remArr = Array.isArray(acc.remaining_amount) ? acc.remaining_amount : [];
                remArr.forEach((r) => {
                    const amt = Number(r?.amount) || 0;
                    const cur = normalizeCurrency(r?.currency || 'TRY');
                    if (amt > 0.009) openMap[cur] = (openMap[cur] || 0) + amt;
                });
                if (Object.keys(openMap).length === 0) openMap = { ...totalMap };
            }

            if (Object.keys(openMap).length === 0) continue;

            const paidMap = {};
            Object.entries(totalMap).forEach(([cur, totAmt]) => {
                const remAmt = openMap[cur] || 0;
                const pd = Math.max(0, totAmt - remAmt);
                if (pd > 0.009) paidMap[cur] = pd;
            });

            // Belge etiketi
            let docNoDisplay = '-';
            if (activeInvNos.length > 0) docNoDisplay = activeInvNos.join(', ');
            else if (hasManualInv) docNoDisplay = String(acc.evreka_invoice_no).trim();
            else if (debitDoc) docNoDisplay = debitDoc.document_name?.replace(/\.pdf$/i, '') || 'Debit Note';
            else if (masrafDoc) docNoDisplay = masrafDoc.document_name?.replace(/\.pdf$/i, '') || 'Masraf Dekontu';
            else if (acc.requires_invoice === false) docNoDisplay = 'Faturasız Takip';
            else docNoDisplay = 'Fatura Bekliyor';

            const appNo = task?.iprecordApplicationNo || '-';
            const markName = task?.iprecordTitle || '';
            const fileRef = [appNo !== '-' ? appNo : null, markName || null].filter(Boolean).join(' - ') || '-';
            const { cleanDesc, notes } = this._extractFollowUpNotes(acc.description);
            const subjectDisplay = acc.invoice_description || cleanDesc || acc.subject || task?.title || 'Fikri Mülkiyet / Danışmanlık Hizmeti';

            const relContacts = relatedContactsMap.get(clientId) || [];
            const contactEmail = person.email || relContacts.find((c) => c.email)?.email || '';
            const contactPhone = person.phone || relContacts.find((c) => c.phone)?.phone || '';

            const agingBucket = this._getAgingBucket(ageDays);

            const itemRecord = {
                rawAccrual: acc,
                accrualId: accId,
                clientId,
                clientName: person.name || 'Bilinmeyen Müvekkil',
                contactEmail,
                contactPhone,
                department: String(acc.department || 'EVREKA').toUpperCase(),
                accrualType: acc.accrual_type || 'Hizmet',
                status: acc.status,
                statusLabel: acc.status === 'partially_paid' ? 'Kısmen Ödendi' : 'Ödenmedi',
                isBilled,
                docNoDisplay,
                debitDocUrl: debitDoc?.document_url || null,
                masrafDocUrl: masrafDoc?.document_url || null,
                effectiveDateISO,
                effectiveDateTR: formatDateTR(effectiveDateISO),
                invoiceDateTR: earliestInvDateISO ? formatDateTR(earliestInvDateISO) : '-',
                createdDateTR: formatDateTR(createdDateISO),
                lastPaymentDateTR: acc.payment_date ? formatDateTR(acc.payment_date) : '-',
                ageDays,
                agingBucket,
                orderCode: acc.order_code || '',
                fileRef,
                subject: subjectDisplay,
                rawDescription: acc.description || '',
                followUpNotes: notes,
                latestNote: notes.length > 0 ? notes[notes.length - 1] : '',
                totalMap,
                offMap,
                srvMap,
                paidMap,
                openMap,
                openScore: primaryNumericScore(openMap)
            };

            processedItems.push(itemRecord);

            if (!summaryByClient.has(clientId)) {
                summaryByClient.set(clientId, {
                    clientId,
                    person,
                    clientName: itemRecord.clientName,
                    taxNo: person.tax_no || person.tckn || '',
                    taxOffice: person.tax_office || '',
                    contactEmail,
                    contactPhone,
                    departmentsSet: new Set(),
                    billedCount: 0,
                    unbilledCount: 0,
                    maxAgeDays: 0,
                    totalInvoicedOrAccruedMap: {},
                    totalPaidMap: {},
                    billedOpenMap: {},
                    unbilledOpenMap: {},
                    totalOpenMap: {},
                    agingBuckets: {
                        '0_30': {},
                        '31_60': {},
                        '61_90': {},
                        '90_plus': {}
                    },
                    items: []
                });
            }

            const group = summaryByClient.get(clientId);
            group.departmentsSet.add(itemRecord.department);
            if (isBilled) group.billedCount += 1;
            else group.unbilledCount += 1;
            if (ageDays > group.maxAgeDays) group.maxAgeDays = ageDays;

            addCurrencyMaps(group.totalInvoicedOrAccruedMap, totalMap);
            addCurrencyMaps(group.totalPaidMap, paidMap);
            addCurrencyMaps(group.totalOpenMap, openMap);
            if (isBilled) addCurrencyMaps(group.billedOpenMap, openMap);
            else addCurrencyMaps(group.unbilledOpenMap, openMap);
            addCurrencyMaps(group.agingBuckets[agingBucket], openMap);

            group.items.push(itemRecord);
        }

        this.allItems = processedItems;
        this.clientSummaries = Array.from(summaryByClient.values()).map((g) => {
            g.score = primaryNumericScore(g.totalOpenMap);
            g.items.sort((a, b) => b.ageDays - a.ageDays || b.openScore - a.openScore);
            return g;
        });

        this._sortData();
    }

    _sortData() {
        const sMul = this.summarySort.asc ? 1 : -1;
        this.clientSummaries.sort((a, b) => {
            const k = this.summarySort.key;
            if (k === 'clientName') return a.clientName.localeCompare(b.clientName, 'tr') * sMul;
            if (k === 'maxAgeDays') return (a.maxAgeDays - b.maxAgeDays) * sMul;
            if (k === 'count') return ((a.items.length) - (b.items.length)) * sMul;
            return (a.score - b.score) * sMul;
        });

        const iMul = this.itemSort.asc ? 1 : -1;
        this.allItems.sort((a, b) => {
            const k = this.itemSort.key;
            if (k === 'clientName') return a.clientName.localeCompare(b.clientName, 'tr') * iMul;
            if (k === 'effectiveDateISO') return String(a.effectiveDateISO).localeCompare(String(b.effectiveDateISO)) * iMul;
            if (k === 'openScore') return (a.openScore - b.openScore) * iMul;
            return (a.ageDays - b.ageDays) * iMul;
        });
    }

    _getFilteredItemsForDisplay() {
        const q = this.quickSearch.trim().toLocaleLowerCase('tr');
        return this.allItems.filter((it) => {
            if (this.activeAgingQuickBucket !== 'all' && it.agingBucket !== this.activeAgingQuickBucket) return false;
            if (!q) return true;
            const hay = `${it.accrualId} ${it.clientName} ${it.docNoDisplay} ${it.fileRef} ${it.subject} ${it.orderCode} ${it.latestNote}`.toLocaleLowerCase('tr');
            return hay.includes(q);
        });
    }

    _getFilteredClientSummariesForDisplay() {
        const q = this.quickSearch.trim().toLocaleLowerCase('tr');
        return this.clientSummaries
            .map((g) => {
                const matchingItems = g.items.filter((it) => {
                    if (this.activeAgingQuickBucket !== 'all' && it.agingBucket !== this.activeAgingQuickBucket) return false;
                    if (!q) return true;
                    const hay = `${g.clientName} ${g.taxNo} ${it.accrualId} ${it.docNoDisplay} ${it.fileRef} ${it.subject} ${it.orderCode} ${it.latestNote}`.toLocaleLowerCase('tr');
                    return hay.includes(q);
                });
                if (matchingItems.length === 0) return null;
                if (matchingItems.length === g.items.length) return g;

                // Alt filtre aktifse müvekkil toplamlarını eşleşen kalemlere göre dinamik göster
                const subTotalOpen = {};
                const subBilledOpen = {};
                const subUnbilledOpen = {};
                let subMaxAge = 0;
                let subBilledCount = 0;
                let subUnbilledCount = 0;
                matchingItems.forEach((it) => {
                    addCurrencyMaps(subTotalOpen, it.openMap);
                    if (it.isBilled) { addCurrencyMaps(subBilledOpen, it.openMap); subBilledCount++; }
                    else { addCurrencyMaps(subUnbilledOpen, it.openMap); subUnbilledCount++; }
                    if (it.ageDays > subMaxAge) subMaxAge = it.ageDays;
                });
                return {
                    ...g,
                    billedCount: subBilledCount,
                    unbilledCount: subUnbilledCount,
                    maxAgeDays: subMaxAge,
                    billedOpenMap: subBilledOpen,
                    unbilledOpenMap: subUnbilledOpen,
                    totalOpenMap: subTotalOpen,
                    items: matchingItems
                };
            })
            .filter(Boolean);
    }

    _renderAgeBadge(days) {
        if (days > 90) return `<span class="badge badge-danger px-2 py-1" title="90 Günü Aşan Kritik Gecikme"><i class="fas fa-exclamation-circle mr-1"></i>${days} Gün</span>`;
        if (days > 60) return `<span class="badge px-2 py-1 text-white" style="background-color:#d9534f;" title="61-90 Gün Arası">${days} Gün</span>`;
        if (days > 30) return `<span class="badge badge-warning text-dark px-2 py-1" title="31-60 Gün Arası">${days} Gün</span>`;
        return `<span class="badge badge-success px-2 py-1" title="0-30 Gün (Güncel)">${days} Gün</span>`;
    }

    renderTable(containerId, theadId, tbodyId) {
        const thead = document.getElementById(theadId);
        const tbody = document.getElementById(tbodyId);
        const titleEl = document.getElementById('reportResultTitle');

        // Genel KPI ve Yaşlandırma Toplamları
        const grandOpenMap = {};
        const grandBilledMap = {};
        const grandUnbilledMap = {};
        const agingTotals = { '0_30': {}, '31_60': {}, '61_90': {}, '90_plus': {} };
        const agingCounts = { '0_30': 0, '31_60': 0, '61_90': 0, '90_plus': 0 };

        this.allItems.forEach((it) => {
            addCurrencyMaps(grandOpenMap, it.openMap);
            if (it.isBilled) addCurrencyMaps(grandBilledMap, it.openMap);
            else addCurrencyMaps(grandUnbilledMap, it.openMap);
            addCurrencyMaps(agingTotals[it.agingBucket], it.openMap);
            agingCounts[it.agingBucket] += 1;
        });

        if (titleEl) {
            titleEl.innerHTML = `Müvekkil Alacak ve Tahsilat Takibi <small class="text-muted ml-2">(${this.clientSummaries.length} Müvekkil · ${this.allItems.length} Açık Kalem)</small>`;
        }

        const pdfBtn = document.getElementById('btnExportPDF');
        if (pdfBtn) {
            pdfBtn.innerHTML = this.clientSummaries.length > 1
                ? `<i class="fas fa-file-archive mr-1"></i> Alacak Ekstresi PDF (ZIP - ${this.clientSummaries.length} Firma)`
                : `<i class="fas fa-file-pdf mr-1"></i> Cari Alacak Ekstresi PDF`;
        }

        // Üst Dashboard + Yaşlandırma Kartları + Görünüm Sekmeleri
        document.getElementById('clientRecDashboardArea')?.remove();
        const tableResponsive = document.getElementById('dynamicReportTable')?.closest('.table-responsive');
        if (tableResponsive) {
            const dash = document.createElement('div');
            dash.id = 'clientRecDashboardArea';
            dash.className = 'mx-3 mt-3';

            const cardStyle = (bucketKey, borderHex) => {
                const active = this.activeAgingQuickBucket === bucketKey;
                return `cursor:pointer;border:1px solid ${active ? borderHex : '#e3e8f0'};border-left:4px solid ${borderHex};background:${active ? '#f0f5ff' : '#fff'};border-radius:10px;transition:all .15s;`;
            };

            dash.innerHTML = `
                <div class="p-3 mb-3 rounded d-flex flex-wrap justify-content-between align-items-center"
                     style="background:#f8fafd;border:1px solid #dce4f2;border-left:4px solid #1e3c72;">
                    <div class="mb-2 mb-md-0">
                        <span class="text-muted small font-weight-bold text-uppercase d-block">Toplam Açık Müvekkil Alacağı</span>
                        <span class="font-weight-bold" style="font-size:1.25em;color:#1e3c72;">${escapeHtml(formatCurrencyMap(grandOpenMap))}</span>
                    </div>
                    <div class="d-flex flex-wrap" style="gap:24px;">
                        <div>
                            <span class="text-muted small font-weight-bold d-block">Belgesi / Faturası Kesilmiş</span>
                            <strong class="text-success">${escapeHtml(formatCurrencyMap(grandBilledMap, '0,00 TRY'))}</strong>
                        </div>
                        <div>
                            <span class="text-muted small font-weight-bold d-block">Faturalandırılmayı Bekleyen</span>
                            <strong class="text-warning" style="color:#c87f0a !important;">${escapeHtml(formatCurrencyMap(grandUnbilledMap, '0,00 TRY'))}</strong>
                        </div>
                    </div>
                </div>

                <!-- Tıklanabilir Yaşlandırma (Aging) Kartları -->
                <div class="row mb-3">
                    <div class="col-sm-6 col-lg-3 mb-2">
                        <div class="p-2 px-3 shadow-sm rec-aging-card" data-aging-bucket="0_30" style="${cardStyle('0_30', '#28a745')}">
                            <div class="d-flex justify-content-between align-items-center">
                                <span class="small font-weight-bold text-success">0 – 30 GÜN (GÜNCEL)</span>
                                <span class="badge badge-light border">${agingCounts['0_30']} Kalem</span>
                            </div>
                            <div class="font-weight-bold text-dark mt-1" style="font-size:0.95em;">${escapeHtml(formatCurrencyMap(agingTotals['0_30']))}</div>
                        </div>
                    </div>
                    <div class="col-sm-6 col-lg-3 mb-2">
                        <div class="p-2 px-3 shadow-sm rec-aging-card" data-aging-bucket="31_60" style="${cardStyle('31_60', '#f0ad4e')}">
                            <div class="d-flex justify-content-between align-items-center">
                                <span class="small font-weight-bold" style="color:#b9770e;">31 – 60 GÜN</span>
                                <span class="badge badge-light border">${agingCounts['31_60']} Kalem</span>
                            </div>
                            <div class="font-weight-bold text-dark mt-1" style="font-size:0.95em;">${escapeHtml(formatCurrencyMap(agingTotals['31_60']))}</div>
                        </div>
                    </div>
                    <div class="col-sm-6 col-lg-3 mb-2">
                        <div class="p-2 px-3 shadow-sm rec-aging-card" data-aging-bucket="61_90" style="${cardStyle('61_90', '#e67e22')}">
                            <div class="d-flex justify-content-between align-items-center">
                                <span class="small font-weight-bold" style="color:#d35400;">61 – 90 GÜN</span>
                                <span class="badge badge-light border">${agingCounts['61_90']} Kalem</span>
                            </div>
                            <div class="font-weight-bold text-dark mt-1" style="font-size:0.95em;">${escapeHtml(formatCurrencyMap(agingTotals['61_90']))}</div>
                        </div>
                    </div>
                    <div class="col-sm-6 col-lg-3 mb-2">
                        <div class="p-2 px-3 shadow-sm rec-aging-card" data-aging-bucket="90_plus" style="${cardStyle('90_plus', '#dc3545')}">
                            <div class="d-flex justify-content-between align-items-center">
                                <span class="small font-weight-bold text-danger">90+ GÜN (KRİTİK)</span>
                                <span class="badge badge-danger">${agingCounts['90_plus']} Kalem</span>
                            </div>
                            <div class="font-weight-bold text-danger mt-1" style="font-size:0.95em;">${escapeHtml(formatCurrencyMap(agingTotals['90_plus']))}</div>
                        </div>
                    </div>
                </div>

                <!-- Görünüm Modu Sekmeleri ve Hızlı Filtre Çubuğu -->
                <div class="d-flex flex-wrap justify-content-between align-items-center mb-2 pb-2 border-bottom" style="gap:10px;">
                    <div class="btn-group btn-group-sm" role="group">
                        <button type="button" class="btn ${this.viewMode === 'summary' ? 'btn-primary font-weight-bold' : 'btn-outline-primary'} rec-view-btn" data-view="summary">
                            <i class="fas fa-building mr-1"></i> Müvekkil Bazlı Özet (${this.clientSummaries.length})
                        </button>
                        <button type="button" class="btn ${this.viewMode === 'items' ? 'btn-primary font-weight-bold' : 'btn-outline-primary'} rec-view-btn" data-view="items">
                            <i class="fas fa-list-ol mr-1"></i> Kalem Bazlı Tahsilat Takip Listesi (${this.allItems.length})
                        </button>
                        ${this.activeAgingQuickBucket !== 'all' ? `
                            <button type="button" class="btn btn-outline-danger ml-2" id="btnClearAgingQuickFilter">
                                <i class="fas fa-times mr-1"></i> Yaşlandırma Filtresini Temizle
                            </button>
                        ` : ''}
                    </div>
                    <div style="min-width:270px;">
                        <input type="search" id="crQuickTableSearch" class="form-control form-control-sm"
                            placeholder="Tabloda müvekkil, fatura no, marka, not ara..." value="${escapeHtml(this.quickSearch)}">
                    </div>
                </div>
            `;

            tableResponsive.insertAdjacentElement('beforebegin', dash);

            dash.querySelectorAll('.rec-aging-card').forEach((card) => {
                card.addEventListener('click', () => {
                    const b = card.dataset.agingBucket;
                    this.activeAgingQuickBucket = (this.activeAgingQuickBucket === b) ? 'all' : b;
                    this.renderTable(containerId, theadId, tbodyId);
                });
            });

            dash.querySelectorAll('.rec-view-btn').forEach((btn) => {
                btn.addEventListener('click', () => {
                    this.viewMode = btn.dataset.view;
                    this.renderTable(containerId, theadId, tbodyId);
                });
            });

            dash.querySelector('#btnClearAgingQuickFilter')?.addEventListener('click', () => {
                this.activeAgingQuickBucket = 'all';
                this.renderTable(containerId, theadId, tbodyId);
            });

            const quickInput = dash.querySelector('#crQuickTableSearch');
            quickInput?.addEventListener('input', (e) => {
                this.quickSearch = e.target.value;
                this._renderActiveViewTable(thead, tbody);
            });
        }

        if (!this._eventsBound) {
            this._eventsBound = true;
            this._bindTableDelegatedEvents(thead, tbody);
        }

        this._renderActiveViewTable(thead, tbody);
    }

    _bindTableDelegatedEvents(thead, tbody) {
        thead.addEventListener('click', (e) => {
            if (window.MainReportController?.currentStrategy !== this) return;
            const sortBtn = e.target.closest('[data-rec-sort]');
            if (!sortBtn) return;
            const key = sortBtn.dataset.recSort;
            if (this.viewMode === 'summary') {
                this.summarySort.asc = this.summarySort.key === key ? !this.summarySort.asc : (key === 'clientName');
                this.summarySort.key = key;
            } else {
                this.itemSort.asc = this.itemSort.key === key ? !this.itemSort.asc : (key === 'clientName');
                this.itemSort.key = key;
            }
            this._sortData();
            this._renderActiveViewTable(thead, tbody);
        });

        tbody.addEventListener('click', async (e) => {
            if (window.MainReportController?.currentStrategy !== this) return;

            const payBtn = e.target.closest('.btn-rec-mark-paid');
            if (payBtn) {
                e.stopPropagation();
                const item = this.allItems.find((x) => x.accrualId === payBtn.dataset.accrualId);
                if (item) this._openQuickPaymentModal(item);
                return;
            }

            const noteBtn = e.target.closest('.btn-rec-add-note');
            if (noteBtn) {
                e.stopPropagation();
                const item = this.allItems.find((x) => x.accrualId === noteBtn.dataset.accrualId);
                if (item) this._openFollowUpNoteModal(item);
                return;
            }

            const pdfBtn = e.target.closest('.btn-rec-client-pdf');
            if (pdfBtn) {
                e.stopPropagation();
                const group = this.clientSummaries.find((c) => c.clientId === pdfBtn.dataset.clientId);
                if (group) {
                    pdfBtn.disabled = true;
                    const oldHtml = pdfBtn.innerHTML;
                    pdfBtn.innerHTML = '<i class="fas fa-spinner fa-spin"></i>';
                    try {
                        const blob = await this._generateClientStatementPdfBlob(group, 1);
                        downloadBlob(blob, `Alacak_Ekstresi_${sanitizeFileName(group.clientName)}_${new Date().toISOString().slice(0, 10)}.pdf`);
                    } catch (err) {
                        alert('PDF üretilirken hata oluştu: ' + err.message);
                    } finally {
                        pdfBtn.disabled = false;
                        pdfBtn.innerHTML = oldHtml;
                    }
                }
                return;
            }

            const toggleRow = e.target.closest('tr[data-rec-toggle-client]');
            if (toggleRow) {
                const cid = toggleRow.dataset.recToggleClient;
                if (this.expandedClients.has(cid)) this.expandedClients.delete(cid);
                else this.expandedClients.add(cid);
                this._renderActiveViewTable(thead, tbody);
            }
        });
    }

    _renderActiveViewTable(thead, tbody) {
        if (this.viewMode === 'summary') {
            thead.innerHTML = `
                <tr>
                    <th style="width:42px;"></th>
                    <th><button type="button" class="btn btn-link btn-sm p-0 font-weight-bold text-dark" data-rec-sort="clientName">Müvekkil & İletişim <i class="fas fa-sort ml-1 text-muted"></i></button></th>
                    <th class="text-center"><button type="button" class="btn btn-link btn-sm p-0 font-weight-bold text-dark" data-rec-sort="count">Kalem (Faturalı / Faturasız) <i class="fas fa-sort ml-1 text-muted"></i></button></th>
                    <th class="text-center"><button type="button" class="btn btn-link btn-sm p-0 font-weight-bold text-dark" data-rec-sort="maxAgeDays">En Eski Süre <i class="fas fa-sort ml-1 text-muted"></i></button></th>
                    <th class="text-right">Faturalı Alacak</th>
                    <th class="text-right">Faturasız Alacak</th>
                    <th class="text-right"><button type="button" class="btn btn-link btn-sm p-0 font-weight-bold text-dark" data-rec-sort="score">Toplam Kalan Alacak <i class="fas fa-sort ml-1 text-muted"></i></button></th>
                    <th class="text-center">Ekstre PDF</th>
                </tr>
            `;

            const list = this._getFilteredClientSummariesForDisplay();
            if (!list.length) {
                tbody.innerHTML = '<tr><td colspan="8" class="text-center py-5 text-muted">Seçilen kriterlere uygun açık müvekkil alacağı bulunamadı.</td></tr>';
                return;
            }

            tbody.innerHTML = list.map((g) => {
                const isOpen = this.expandedClients.has(g.clientId);
                const icon = isOpen ? 'fa-chevron-down text-primary' : 'fa-chevron-right text-muted';
                const contactSub = [
                    g.contactEmail ? `<i class="far fa-envelope mr-1"></i>${escapeHtml(g.contactEmail)}` : null,
                    g.contactPhone ? `<i class="fas fa-phone-alt mr-1"></i>${escapeHtml(g.contactPhone)}` : null
                ].filter(Boolean).join(' &nbsp;·&nbsp; ');

                const subTableHtml = isOpen ? `
                    <tr class="bg-light">
                        <td colspan="8" class="p-3">
                            <div class="bg-white border rounded p-3 shadow-sm">
                                <div class="d-flex justify-content-between align-items-center mb-2">
                                    <h6 class="font-weight-bold mb-0" style="color:#1e3c72;font-size:0.9em;">
                                        <i class="fas fa-layer-group mr-1"></i> ${escapeHtml(g.clientName)} — Açık Alacak Kalemleri ve Tahsilat Takibi
                                    </h6>
                                    <a href="accruals.html" target="_blank" class="btn btn-link btn-sm p-0 font-weight-bold">
                                        Tahakkuk Yönetimine Git <i class="fas fa-external-link-alt ml-1"></i>
                                    </a>
                                </div>
                                <div class="table-responsive">
                                    <table class="table table-sm table-bordered mb-0" style="font-size:0.84em;">
                                        <thead class="thead-light">
                                            <tr>
                                                <th>Tahakkuk</th>
                                                <th>Tarih</th>
                                                <th class="text-center">Süre</th>
                                                <th>Belge / Fatura No</th>
                                                <th>Dosya / Marka & Açıklama</th>
                                                <th>Takip Notu</th>
                                                <th class="text-right">Toplam</th>
                                                <th class="text-right">Kalan Alacak</th>
                                                <th class="text-center">Takip İşlemi</th>
                                            </tr>
                                        </thead>
                                        <tbody>
                                            ${g.items.map((it) => this._renderItemRowHtml(it, false)).join('')}
                                        </tbody>
                                    </table>
                                </div>
                            </div>
                        </td>
                    </tr>
                ` : '';

                return `
                    <tr data-rec-toggle-client="${escapeHtml(g.clientId)}" style="cursor:pointer;" title="Kalem detaylarını açmak ve tahsilat/not girmek için tıklayın">
                        <td class="text-center align-middle"><i class="fas ${icon}"></i></td>
                        <td class="align-middle">
                            <div class="font-weight-bold text-dark">${escapeHtml(g.clientName)}</div>
                            ${contactSub ? `<div class="small text-muted mt-1">${contactSub}</div>` : ''}
                        </td>
                        <td class="align-middle text-center">
                            <span class="badge badge-success mr-1" title="Belgesi Kesilmiş">${g.billedCount} Faturalı</span>
                            ${g.unbilledCount > 0 ? `<span class="badge badge-warning text-dark" title="Henüz Faturalandırılmamış">${g.unbilledCount} Faturasız</span>` : ''}
                        </td>
                        <td class="align-middle text-center">${this._renderAgeBadge(g.maxAgeDays)}</td>
                        <td class="align-middle text-right text-dark">${Object.keys(g.billedOpenMap).length ? escapeHtml(formatCurrencyMap(g.billedOpenMap)) : '-'}</td>
                        <td class="align-middle text-right text-muted">${Object.keys(g.unbilledOpenMap).length ? escapeHtml(formatCurrencyMap(g.unbilledOpenMap)) : '-'}</td>
                        <td class="align-middle text-right font-weight-bold" style="color:#1e3c72;font-size:1.03em;">${escapeHtml(formatCurrencyMap(g.totalOpenMap))}</td>
                        <td class="align-middle text-center">
                            <button type="button" class="btn btn-outline-danger btn-sm btn-rec-client-pdf" data-client-id="${escapeHtml(g.clientId)}" title="Müvekkil Cari Alacak Ekstresi PDF İndir">
                                <i class="fas fa-file-pdf"></i>
                            </button>
                        </td>
                    </tr>
                    ${subTableHtml}
                `;
            }).join('');
        } else {
            // Kalem Bazlı Düz Tahsilat Takip Listesi
            thead.innerHTML = `
                <tr>
                    <th>Tahakkuk</th>
                    <th><button type="button" class="btn btn-link btn-sm p-0 font-weight-bold text-dark" data-rec-sort="effectiveDateISO">Tarih <i class="fas fa-sort ml-1 text-muted"></i></button></th>
                    <th class="text-center"><button type="button" class="btn btn-link btn-sm p-0 font-weight-bold text-dark" data-rec-sort="ageDays">Süre <i class="fas fa-sort ml-1 text-muted"></i></button></th>
                    <th><button type="button" class="btn btn-link btn-sm p-0 font-weight-bold text-dark" data-rec-sort="clientName">Müvekkil <i class="fas fa-sort ml-1 text-muted"></i></button></th>
                    <th>Belge / Fatura</th>
                    <th>Dosya / Marka & Açıklama</th>
                    <th>Takip Notu</th>
                    <th class="text-right">Toplam</th>
                    <th class="text-right"><button type="button" class="btn btn-link btn-sm p-0 font-weight-bold text-dark" data-rec-sort="openScore">Kalan Alacak <i class="fas fa-sort ml-1 text-muted"></i></button></th>
                    <th class="text-center">Takip İşlemi</th>
                </tr>
            `;

            const items = this._getFilteredItemsForDisplay();
            if (!items.length) {
                tbody.innerHTML = '<tr><td colspan="10" class="text-center py-5 text-muted">Seçilen kriterlere uygun açık alacak kalemi bulunamadı.</td></tr>';
                return;
            }

            tbody.innerHTML = items.map((it) => this._renderItemRowHtml(it, true)).join('');
        }
    }

    _renderItemRowHtml(it, includeClientCol = true) {
        const docBadge = it.isBilled
            ? `<span class="font-weight-bold text-success">${escapeHtml(it.docNoDisplay)}</span>`
            : `<span class="badge badge-warning text-dark">${escapeHtml(it.docNoDisplay)}</span>`;

        const docLinks = [
            it.debitDocUrl ? `<a href="${escapeHtml(it.debitDocUrl)}" target="_blank" class="badge badge-dark ml-1" title="Debit Note Aç">Debit</a>` : '',
            it.masrafDocUrl ? `<a href="${escapeHtml(it.masrafDocUrl)}" target="_blank" class="badge badge-info ml-1" title="Masraf Dekontu Aç">Dekont</a>` : ''
        ].join('');

        const statusBadge = it.status === 'partially_paid'
            ? `<span class="badge badge-warning text-dark ml-1">Kısmen Ödendi</span>`
            : '';

        const noteHtml = it.latestNote
            ? `<div class="small p-1 px-2 rounded" style="background:#fff9db;border:1px solid #ffe066;color:#5c4b00;max-width:230px;">
                   <i class="fas fa-sticky-note mr-1 text-warning"></i>${escapeHtml(it.latestNote.replace(/^\[Takip[:\s-]*/i, '['))}
               </div>`
            : '<span class="text-muted small">-</span>';

        return `
            <tr>
                <td class="align-middle font-weight-bold" style="white-space:nowrap;">
                    #${escapeHtml(it.accrualId)}
                    <div class="small text-muted">${escapeHtml(it.department)}</div>
                </td>
                <td class="align-middle" style="white-space:nowrap;">${escapeHtml(it.effectiveDateTR)}</td>
                <td class="align-middle text-center" style="white-space:nowrap;">${this._renderAgeBadge(it.ageDays)}</td>
                ${includeClientCol ? `<td class="align-middle font-weight-bold text-dark">${escapeHtml(it.clientName)}</td>` : ''}
                <td class="align-middle" style="white-space:nowrap;">${docBadge}${docLinks}${statusBadge}</td>
                <td class="align-middle">
                    ${it.fileRef !== '-' ? `<div class="font-weight-bold text-dark">${escapeHtml(it.fileRef)}</div>` : ''}
                    <div class="text-muted small">${escapeHtml(it.subject)}</div>
                    ${it.orderCode ? `<div class="small text-primary font-weight-bold">SAS: ${escapeHtml(it.orderCode)}</div>` : ''}
                </td>
                <td class="align-middle">${noteHtml}</td>
                <td class="align-middle text-right text-muted" style="white-space:nowrap;">${escapeHtml(formatCurrencyMap(it.totalMap))}</td>
                <td class="align-middle text-right font-weight-bold text-danger" style="white-space:nowrap;">${escapeHtml(formatCurrencyMap(it.openMap))}</td>
                <td class="align-middle text-center" style="white-space:nowrap;">
                    <div class="btn-group btn-group-sm" role="group">
                        <button type="button" class="btn btn-outline-success btn-rec-mark-paid" data-accrual-id="${escapeHtml(it.accrualId)}" title="Tahsilat / Ödeme Kaydet">
                            <i class="fas fa-check-circle mr-1"></i>Tahsilat
                        </button>
                        <button type="button" class="btn btn-outline-secondary btn-rec-add-note" data-accrual-id="${escapeHtml(it.accrualId)}" title="Tahsilat Takip Notu Ekle">
                            <i class="fas fa-comment-alt"></i>
                        </button>
                    </div>
                </td>
            </tr>
        `;
    }

    // ==================== DOĞRUDAN RAPOR İÇİ TAHSİLAT VE TAKİP NOTU MODALLARI ====================

    _ensureTrackingModals() {
        if (!document.getElementById('crQuickPaymentModal')) {
            const modalHtml = `
                <div class="modal fade" id="crQuickPaymentModal" tabindex="-1" role="dialog" aria-hidden="true">
                    <div class="modal-dialog modal-dialog-centered" role="document">
                        <div class="modal-content" style="border-radius:14px;">
                            <div class="modal-header bg-success text-white" style="border-top-left-radius:14px;border-top-right-radius:14px;">
                                <h5 class="modal-title font-weight-bold"><i class="fas fa-hand-holding-usd mr-2"></i>Hızlı Tahsilat / Ödeme Kaydı</h5>
                                <button type="button" class="close text-white" data-dismiss="modal"><span>&times;</span></button>
                            </div>
                            <div class="modal-body">
                                <div id="crPayModalSummary" class="p-2 px-3 mb-3 rounded bg-light border small"></div>
                                <div class="form-group">
                                    <label class="font-weight-bold small">Müşteri Ödeme Tarihi <span class="text-danger">*</span></label>
                                    <input type="date" id="crPayDateInput" class="form-control" required>
                                </div>
                                <div class="form-group">
                                    <label class="font-weight-bold small d-block">Tahsilat Şekli</label>
                                    <div class="custom-control custom-radio custom-control-inline">
                                        <input type="radio" id="crPayModeFull" name="crPayMode" class="custom-control-input" value="full" checked>
                                        <label class="custom-control-label font-weight-bold text-success" for="crPayModeFull">Tamamı Ödendi (Alacağı Kapat)</label>
                                    </div>
                                    <div class="custom-control custom-radio custom-control-inline">
                                        <input type="radio" id="crPayModePartial" name="crPayMode" class="custom-control-input" value="partial">
                                        <label class="custom-control-label font-weight-bold text-warning" for="crPayModePartial">Kısmi Ödeme Gir</label>
                                    </div>
                                </div>
                                <div id="crPartialInputsArea" class="p-3 mb-3 rounded border bg-light" style="display:none;"></div>
                                <div class="form-group mb-0">
                                    <label class="font-weight-bold small">Ödeme Dekontu Ekle <span class="text-muted font-weight-normal">(Opsiyonel)</span></label>
                                    <input type="file" id="crPayReceiptFile" class="form-control-file" accept=".pdf,.png,.jpg,.jpeg">
                                </div>
                            </div>
                            <div class="modal-footer">
                                <button type="button" class="btn btn-secondary btn-sm" data-dismiss="modal">İptal</button>
                                <button type="button" class="btn btn-success btn-sm font-weight-bold px-3" id="btnSaveCrQuickPayment">
                                    <i class="fas fa-save mr-1"></i> Tahsilatı Kaydet
                                </button>
                            </div>
                        </div>
                    </div>
                </div>

                <div class="modal fade" id="crFollowUpNoteModal" tabindex="-1" role="dialog" aria-hidden="true">
                    <div class="modal-dialog modal-dialog-centered" role="document">
                        <div class="modal-content" style="border-radius:14px;">
                            <div class="modal-header bg-primary text-white" style="border-top-left-radius:14px;border-top-right-radius:14px;">
                                <h5 class="modal-title font-weight-bold"><i class="fas fa-comment-dots mr-2"></i>Alacak Takip Notu</h5>
                                <button type="button" class="close text-white" data-dismiss="modal"><span>&times;</span></button>
                            </div>
                            <div class="modal-body">
                                <div id="crNoteModalSummary" class="p-2 px-3 mb-3 rounded bg-light border small"></div>
                                <div id="crExistingNotesBox" class="mb-3" style="max-height:160px;overflow-y:auto;"></div>
                                <div class="form-group mb-0">
                                    <label class="font-weight-bold small">Yeni Takip / Görüşme Notu <span class="text-danger">*</span></label>
                                    <textarea id="crNewFollowUpNote" class="form-control" rows="3" placeholder="Örn: Muhasebe departmanıyla görüşüldü, Cuma günü ödeme listesine alındı..."></textarea>
                                </div>
                            </div>
                            <div class="modal-footer">
                                <button type="button" class="btn btn-secondary btn-sm" data-dismiss="modal">Kapat</button>
                                <button type="button" class="btn btn-primary btn-sm font-weight-bold px-3" id="btnSaveCrFollowUpNote">
                                    <i class="fas fa-plus-circle mr-1"></i> Notu Kaydet
                                </button>
                            </div>
                        </div>
                    </div>
                </div>
            `;
            document.body.insertAdjacentHTML('beforeend', modalHtml);

            document.querySelectorAll('input[name="crPayMode"]').forEach((radio) => {
                radio.addEventListener('change', (e) => {
                    document.getElementById('crPartialInputsArea').style.display = e.target.value === 'partial' ? 'block' : 'none';
                });
            });

            document.getElementById('btnSaveCrQuickPayment').addEventListener('click', () => this._submitQuickPayment());
            document.getElementById('btnSaveCrFollowUpNote').addEventListener('click', () => this._submitFollowUpNote());
        }
    }

    _openQuickPaymentModal(item) {
        this._activeModalItem = item;
        document.getElementById('crPayDateInput').value = new Date().toISOString().slice(0, 10);
        document.getElementById('crPayModeFull').checked = true;
        document.getElementById('crPayReceiptFile').value = '';
        const partialArea = document.getElementById('crPartialInputsArea');
        partialArea.style.display = 'none';

        document.getElementById('crPayModalSummary').innerHTML = `
            <div><strong>Müvekkil:</strong> ${escapeHtml(item.clientName)}</div>
            <div><strong>Tahakkuk / Belge:</strong> #${escapeHtml(item.accrualId)} · ${escapeHtml(item.docNoDisplay)}</div>
            <div><strong>Mevcut Kalan Alacak:</strong> <span class="text-danger font-weight-bold">${escapeHtml(formatCurrencyMap(item.openMap))}</span></div>
        `;

        partialArea.innerHTML = Object.entries(item.openMap).map(([cur, remAmt]) => `
            <div class="form-group mb-2">
                <label class="small font-weight-bold mb-1">Tahsil Edilen Tutar (${escapeHtml(cur)}) — <span class="text-muted">Kalan: ${escapeHtml(formatAmount(remAmt, cur))}</span></label>
                <input type="number" step="0.01" min="0" max="${Number(remAmt).toFixed(2)}"
                    class="form-control form-control-sm cr-partial-amt-input" data-currency="${escapeHtml(cur)}"
                    placeholder="0.00">
            </div>
        `).join('');

        window.$('#crQuickPaymentModal').modal('show');
    }

    async _submitQuickPayment() {
        const item = this._activeModalItem;
        if (!item) return;

        const payDate = document.getElementById('crPayDateInput').value;
        if (!payDate) {
            alert('Lütfen müşteri ödeme tarihini seçiniz.');
            return;
        }

        const isFull = document.getElementById('crPayModeFull').checked;
        const btn = document.getElementById('btnSaveCrQuickPayment');
        btn.disabled = true;

        try {
            let newStatus = 'paid';
            let newRemainingArr = [];

            if (!isFull) {
                const inputs = Array.from(document.querySelectorAll('.cr-partial-amt-input'));
                let anyPaid = false;

                inputs.forEach((inp) => {
                    const cur = inp.dataset.currency;
                    const paidVal = parseFloat(inp.value) || 0;
                    if (paidVal > 0) anyPaid = true;
                    const currentRem = Number(item.openMap[cur]) || 0;
                    const left = Math.max(0, Number((currentRem - paidVal).toFixed(2)));
                    if (left > 0.01) {
                        newRemainingArr.push({ amount: left, currency: cur });
                    }
                });

                if (!anyPaid) {
                    alert('Kısmi ödeme için en az bir döviz kalemine tahsil edilen tutarı giriniz.');
                    btn.disabled = false;
                    return;
                }

                newStatus = newRemainingArr.length === 0 ? 'paid' : 'partially_paid';
            }

            const updRes = await accrualService.updateAccrual(item.accrualId, {
                status: newStatus,
                paymentDate: payDate,
                remainingAmount: newRemainingArr
            });
            if (!updRes.success) throw new Error(updRes.error || 'Tahakkuk güncellenemedi.');

            // Dekont dosyası seçildiyse yükle
            const fileInput = document.getElementById('crPayReceiptFile');
            const file = fileInput?.files?.[0];
            if (file) {
                const cleanFileName = file.name.replace(/[^a-zA-Z0-9.\-_]/g, '_');
                const cleanPath = `accruals/${item.accrualId}/${Date.now()}_${cleanFileName}`;
                const { error: upErr } = await supabase.storage.from('documents').upload(cleanPath, file, { cacheControl: '3600', upsert: true });
                if (!upErr) {
                    const { data: urlData } = supabase.storage.from('documents').getPublicUrl(cleanPath);
                    if (urlData?.publicUrl) {
                        await supabase.from('accrual_documents').insert([{
                            accrual_id: String(item.accrualId),
                            document_name: `${formatDateTR(payDate)} Ödemesi - ${file.name}`,
                            document_url: urlData.publicUrl,
                            document_type: 'Ödeme Dekontu'
                        }]);
                    }
                }
            }

            window.$('#crQuickPaymentModal').modal('hide');
            if (typeof showNotification === 'function') {
                showNotification(
                    newStatus === 'paid'
                        ? `#${item.accrualId} nolu alacak kapatıldı ve listeden düşüldü.`
                        : `#${item.accrualId} nolu alacak için kısmi tahsilat kaydedildi.`,
                    'success'
                );
            }

            // Raporu anında yenile
            await this.fetchData();
            this.renderTable('reportResultsCard', 'dynamicReportThead', 'dynamicReportTbody');
        } catch (err) {
            console.error('[ClientReceivablesReport] Tahsilat kayıt hatası:', err);
            alert('Tahsilat kaydedilirken hata oluştu: ' + err.message);
        } finally {
            btn.disabled = false;
        }
    }

    _openFollowUpNoteModal(item) {
        this._activeModalItem = item;
        document.getElementById('crNewFollowUpNote').value = '';
        document.getElementById('crNoteModalSummary').innerHTML = `
            <div><strong>Müvekkil:</strong> ${escapeHtml(item.clientName)}</div>
            <div><strong>Tahakkuk / Belge:</strong> #${escapeHtml(item.accrualId)} · ${escapeHtml(item.docNoDisplay)} · <strong class="text-danger">${escapeHtml(formatCurrencyMap(item.openMap))}</strong></div>
        `;

        const notesBox = document.getElementById('crExistingNotesBox');
        if (item.followUpNotes.length > 0) {
            notesBox.innerHTML = `
                <label class="small font-weight-bold text-muted mb-1">Geçmiş Takip Notları</label>
                ${item.followUpNotes.map((n) => `<div class="p-2 mb-1 rounded small" style="background:#fff9db;border:1px solid #ffe066;">${escapeHtml(n)}</div>`).join('')}
            `;
        } else {
            notesBox.innerHTML = '<div class="small text-muted">Bu alacak için henüz takip notu girilmemiş.</div>';
        }

        window.$('#crFollowUpNoteModal').modal('show');
    }

    async _submitFollowUpNote() {
        const item = this._activeModalItem;
        if (!item) return;

        const noteText = document.getElementById('crNewFollowUpNote').value.trim();
        if (!noteText) {
            alert('Lütfen takip notunu yazınız.');
            return;
        }

        const btn = document.getElementById('btnSaveCrFollowUpNote');
        btn.disabled = true;

        try {
            const stamp = formatDateTR(new Date().toISOString().slice(0, 10));
            const cleanSingleLine = noteText.replace(/\s+/g, ' ');
            const formattedEntry = `[Takip: ${stamp}] ${cleanSingleLine}`;
            const updatedDescription = item.rawDescription
                ? `${item.rawDescription.trim()}\n${formattedEntry}`
                : formattedEntry;

            const res = await accrualService.updateAccrual(item.accrualId, {
                description: updatedDescription
            });
            if (!res.success) throw new Error(res.error || 'Takip notu kaydedilemedi.');

            window.$('#crFollowUpNoteModal').modal('hide');
            if (typeof showNotification === 'function') {
                showNotification(`#${item.accrualId} nolu alacak için takip notu kaydedildi.`, 'success');
            }

            await this.fetchData();
            this.renderTable('reportResultsCard', 'dynamicReportThead', 'dynamicReportTbody');
        } catch (err) {
            console.error('[ClientReceivablesReport] Takip notu hatası:', err);
            alert('Not kaydedilirken hata oluştu: ' + err.message);
        } finally {
            btn.disabled = false;
        }
    }

    // ==================== ANTETLİ CARİ ALACAK EKSTRESİ PDF & EXCEL ÇIKTILARI ====================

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

    _buildClientStatementPdfHtml(clientGroup, base64Logo, docRefNo) {
        const person = clientGroup.person || {};
        const todayTR = formatDateTR(new Date().toISOString().slice(0, 10));
        const isLawOnly = clientGroup.departmentsSet.size === 1 && clientGroup.departmentsSet.has('HUKUK');

        const logoHtml = base64Logo
            ? `<img src="${base64Logo}" alt="EVREKA" style="max-height: 50px; object-fit: contain; margin-bottom: 12px;">`
            : `<h1 style="margin: 0 0 10px 0; font-size: 26px; color: #1e3c72; letter-spacing: 2px;">EVREKA</h1>`;

        const companyHeaderHtml = isLawOnly ? `
            <p style="margin: 0 0 6px 0; color: #333; font-size: 13px; font-weight: bold;">Av. ALİ KÜÇÜKŞAHİN — EVREKA Hukuk</p>
            <p style="margin: 2px 0; color: #666; font-size: 11.5px;">TCKN: 65536071542 | Çankaya V.D.</p>
            <p style="margin: 2px 0; color: #666; font-size: 11.5px;">YDA CENTER, Kızılırmak Mah. 1443. Cadde, 9/A3 Lobi 8.Kat No:281 Çankaya / ANKARA</p>
            <p style="margin: 2px 0; color: #666; font-size: 11.5px;">alikucuksahin@evrekapatent.com</p>
        ` : `
            <p style="margin: 0 0 6px 0; color: #333; font-size: 13px; font-weight: bold;">EVREKA GROUP DANIŞMANLIK TİCARET LİMİTED ŞİRKETİ</p>
            <p style="margin: 2px 0; color: #666; font-size: 11.5px;">Vergi No: 3830788579</p>
            <p style="margin: 2px 0; color: #666; font-size: 11.5px;">YDA CENTER, Kızılırmak Mahallesi Dumlupınar Bulvarı 1443. Cadde 9/A3 Lobi 8.Kat No:281 Çankaya / ANKARA</p>
            <p style="margin: 2px 0; color: #666; font-size: 11.5px;">info@evrekagroup.com</p>
        `;

        const bankDetailsHtml = isLawOnly ? `
            <div style="line-height: 1.5; padding-top: 14px; border-top: 1px solid #eee; page-break-inside: avoid;">
                <p style="margin: 0 0 5px 0; color: #333; font-size: 12px; font-weight: bold;">Ödeme İçin Banka Hesap Bilgileri</p>
                <p style="margin: 2px 0; color: #666; font-size: 11px;"><strong style="color: #333;">Alıcı:</strong> Av. ALİ KÜÇÜKŞAHİN · VAKIFBANK (Abidinpaşa / ANKARA)</p>
                <p style="margin: 2px 0; color: #666; font-size: 11px;"><strong style="color: #333;">IBAN (TRY):</strong> TR62 0001 5001 5800 7342 3745 41</p>
            </div>
        ` : `
            <div style="line-height: 1.5; padding-top: 14px; border-top: 1px solid #eee; page-break-inside: avoid;">
                <p style="margin: 0 0 5px 0; color: #333; font-size: 12px; font-weight: bold;">Ödeme İçin Banka Hesap Bilgileri</p>
                <p style="margin: 2px 0; color: #666; font-size: 11px;"><strong style="color: #333;">Alıcı:</strong> EVREKA GROUP DANIŞMANLIK TİCARET LİMİTED ŞİRKETİ · Türkiye Vakıflar Bankası T.A.O. (Abidinpaşa / ANKARA · SWIFT: TVBATR2A)</p>
                <p style="margin: 2px 0; color: #666; font-size: 11px;"><strong style="color: #333;">IBAN (EUR):</strong> TR 0800 0150 0158 0480 2654 1634 &nbsp;|&nbsp; <strong style="color: #333;">IBAN (USD):</strong> TR 3200 0150 0158 0480 2335 7274</p>
                <p style="margin: 2px 0; color: #666; font-size: 11px;"><strong style="color: #333;">IBAN (CHF):</strong> TR 5600 0150 0158 0480 2654 1643 &nbsp;|&nbsp; <strong style="color: #333;">IBAN (GBP):</strong> TR 4000 0150 0158 0480 2654 1640</p>
            </div>
        `;

        const rowsHtml = clientGroup.items.map((it, idx) => `
            <tr style="page-break-inside: avoid;">
                <td style="padding: 7px 6px; border-bottom: 1px solid #ddd; text-align: center; color: #666; font-size: 10.5px;">${idx + 1}</td>
                <td style="padding: 7px 6px; border-bottom: 1px solid #ddd; color: #666; font-size: 10.5px; white-space: nowrap;">${escapeHtml(it.effectiveDateTR)}<br><span style="color:#999;">(${it.ageDays} gün)</span></td>
                <td style="padding: 7px 6px; border-bottom: 1px solid #ddd; color: #333; font-size: 10.5px; font-weight: bold; white-space: nowrap;">${escapeHtml(it.docNoDisplay)}</td>
                <td style="padding: 7px 6px; border-bottom: 1px solid #ddd; color: #666; font-size: 10.5px;">
                    <strong style="color:#333;">${escapeHtml(it.fileRef !== '-' ? it.fileRef : `#${it.accrualId}`)}</strong><br>
                    <span>${escapeHtml(it.subject)}</span>
                    ${it.orderCode ? `<br><span style="color:#1e3c72;">SAS/Sipariş: ${escapeHtml(it.orderCode)}</span>` : ''}
                </td>
                <td style="padding: 7px 6px; border-bottom: 1px solid #ddd; text-align: right; color: #666; font-size: 10.5px; white-space: nowrap;">${escapeHtml(formatCurrencyMap(it.totalMap))}</td>
                <td style="padding: 7px 6px; border-bottom: 1px solid #ddd; text-align: right; color: #666; font-size: 10.5px; white-space: nowrap;">${Object.keys(it.paidMap).length ? escapeHtml(formatCurrencyMap(it.paidMap)) : '-'}</td>
                <td style="padding: 7px 6px; border-bottom: 1px solid #ddd; text-align: right; color: #1e3c72; font-size: 11px; font-weight: bold; white-space: nowrap;">${escapeHtml(formatCurrencyMap(it.openMap))}</td>
            </tr>
        `).join('');

        return `
            <div class="cr-pdf-root" style="font-family: 'Helvetica Neue', Helvetica, Arial, sans-serif; background: white; width: 794px; margin: 0 auto; padding: 32px 40px; box-sizing: border-box; color: #333;">
                <div style="display: flex; justify-content: space-between; align-items: flex-start; padding-bottom: 16px; margin-bottom: 20px; border-bottom: 2px solid #1e3c72;">
                    <div style="width: 55%;">
                        ${logoHtml}
                        ${companyHeaderHtml}
                    </div>
                    <div style="width: 41%; text-align: left;">
                        <h2 style="margin: 0 0 10px 0; font-size: 16.5px; color: #1e3c72; font-weight: bold; letter-spacing: 1px;">CARİ ALACAK VE BAKİYE EKSTRESİ</h2>
                        <table style="width: 100%; border-collapse: collapse;">
                            <tr>
                                <td style="padding: 3px 8px 3px 0; color: #333; font-size: 11.5px; font-weight: bold;">Ekstre No:</td>
                                <td style="padding: 3px 0; color: #666; font-size: 11.5px;">${escapeHtml(docRefNo)}</td>
                            </tr>
                            <tr>
                                <td style="padding: 3px 8px 3px 0; color: #333; font-size: 11.5px; font-weight: bold;">Rapor Tarihi:</td>
                                <td style="padding: 3px 0; color: #1e3c72; font-size: 11.5px; font-weight: bold;">${escapeHtml(todayTR)}</td>
                            </tr>
                            <tr>
                                <td style="padding: 3px 8px 3px 0; color: #333; font-size: 11.5px; font-weight: bold;">Kalem Sayısı:</td>
                                <td style="padding: 3px 0; color: #666; font-size: 11.5px;">${clientGroup.items.length} Adet</td>
                            </tr>
                        </table>
                    </div>
                </div>

                <div style="margin-bottom: 18px;">
                    <p style="margin: 0 0 3px 0; color: #666; font-size: 11.5px;">Sayın,</p>
                    <p style="margin: 0 0 3px 0; color: #333; font-size: 13.5px; font-weight: bold;">${escapeHtml(clientGroup.clientName)}</p>
                    ${person.address ? `<p style="margin: 0 0 2px 0; color: #666; font-size: 11.5px;">${escapeHtml(person.address)}</p>` : ''}
                    ${clientGroup.taxNo ? `<p style="margin: 0; color: #666; font-size: 11.5px;">VKN / TCKN: ${escapeHtml(clientGroup.taxNo)}</p>` : ''}
                </div>

                <!-- Yaşlandırma Özet Bandı -->
                <table style="width: 100%; border-collapse: collapse; margin-bottom: 18px; background: #f9fbfd; border: 1px solid #dce4f2;">
                    <thead>
                        <tr>
                            <th style="padding: 7px 10px; font-size: 10.5px; color: #28a745; text-align: left; border-bottom: 1px solid #dce4f2;">0 – 30 Gün</th>
                            <th style="padding: 7px 10px; font-size: 10.5px; color: #b9770e; text-align: left; border-bottom: 1px solid #dce4f2;">31 – 60 Gün</th>
                            <th style="padding: 7px 10px; font-size: 10.5px; color: #d35400; text-align: left; border-bottom: 1px solid #dce4f2;">61 – 90 Gün</th>
                            <th style="padding: 7px 10px; font-size: 10.5px; color: #dc3545; text-align: left; border-bottom: 1px solid #dce4f2;">90+ Gün</th>
                        </tr>
                    </thead>
                    <tbody>
                        <tr>
                            <td style="padding: 8px 10px; font-size: 11px; font-weight: bold; color: #333;">${escapeHtml(formatCurrencyMap(clientGroup.agingBuckets['0_30'], '-'))}</td>
                            <td style="padding: 8px 10px; font-size: 11px; font-weight: bold; color: #333;">${escapeHtml(formatCurrencyMap(clientGroup.agingBuckets['31_60'], '-'))}</td>
                            <td style="padding: 8px 10px; font-size: 11px; font-weight: bold; color: #333;">${escapeHtml(formatCurrencyMap(clientGroup.agingBuckets['61_90'], '-'))}</td>
                            <td style="padding: 8px 10px; font-size: 11px; font-weight: bold; color: #dc3545;">${escapeHtml(formatCurrencyMap(clientGroup.agingBuckets['90_plus'], '-'))}</td>
                        </tr>
                    </tbody>
                </table>

                <table style="width: 100%; border-collapse: collapse; margin-bottom: 20px;">
                    <thead>
                        <tr>
                            <th style="background-color: #f4f4f4; padding: 8px 6px; border-bottom: 2px solid #ddd; border-top: 2px solid #ddd; text-align: center; width: 4%; color: #333; font-size: 11px; font-weight: bold;">#</th>
                            <th style="background-color: #f4f4f4; padding: 8px 6px; border-bottom: 2px solid #ddd; border-top: 2px solid #ddd; text-align: left; width: 12%; color: #333; font-size: 11px; font-weight: bold;">Tarih / Süre</th>
                            <th style="background-color: #f4f4f4; padding: 8px 6px; border-bottom: 2px solid #ddd; border-top: 2px solid #ddd; text-align: left; width: 16%; color: #333; font-size: 11px; font-weight: bold;">Fatura / Belge No</th>
                            <th style="background-color: #f4f4f4; padding: 8px 6px; border-bottom: 2px solid #ddd; border-top: 2px solid #ddd; text-align: left; width: 35%; color: #333; font-size: 11px; font-weight: bold;">Dosya / Marka & Açıklama</th>
                            <th style="background-color: #f4f4f4; padding: 8px 6px; border-bottom: 2px solid #ddd; border-top: 2px solid #ddd; text-align: right; width: 11%; color: #333; font-size: 11px; font-weight: bold;">Tutar</th>
                            <th style="background-color: #f4f4f4; padding: 8px 6px; border-bottom: 2px solid #ddd; border-top: 2px solid #ddd; text-align: right; width: 10%; color: #333; font-size: 11px; font-weight: bold;">Ödenen</th>
                            <th style="background-color: #f4f4f4; padding: 8px 6px; border-bottom: 2px solid #ddd; border-top: 2px solid #ddd; text-align: right; width: 12%; color: #333; font-size: 11px; font-weight: bold;">Kalan Bakiye</th>
                        </tr>
                    </thead>
                    <tbody>
                        ${rowsHtml}
                    </tbody>
                </table>

                <div style="display: flex; justify-content: flex-end; margin-bottom: 22px; page-break-inside: avoid;">
                    <table style="width: 48%; border-collapse: collapse;">
                        <tr>
                            <td style="padding: 8px 10px; border-bottom: 1px solid #ddd; color: #666; font-size: 11.5px;">Toplam Tahakkuk / Fatura</td>
                            <td style="padding: 8px 10px; border-bottom: 1px solid #ddd; text-align: right; color: #666; font-size: 11.5px;">${escapeHtml(formatCurrencyMap(clientGroup.totalInvoicedOrAccruedMap))}</td>
                        </tr>
                        <tr>
                            <td style="padding: 8px 10px; border-bottom: 1px solid #ddd; color: #666; font-size: 11.5px;">Ödenen Toplam</td>
                            <td style="padding: 8px 10px; border-bottom: 1px solid #ddd; text-align: right; color: #666; font-size: 11.5px;">${Object.keys(clientGroup.totalPaidMap).length ? escapeHtml(formatCurrencyMap(clientGroup.totalPaidMap)) : '0,00 TRY'}</td>
                        </tr>
                        <tr>
                            <td style="padding: 9px 10px; color: #333; font-size: 12.5px; font-weight: bold; border-top: 2px solid #333; background:#f8fafd;">TOPLAM ÖDENECEK BAKİYE</td>
                            <td style="padding: 9px 10px; color: #1e3c72; font-size: 13.5px; font-weight: bold; border-top: 2px solid #333; text-align: right; background:#f8fafd;">${escapeHtml(formatCurrencyMap(clientGroup.totalOpenMap))}</td>
                        </tr>
                    </table>
                </div>

                ${bankDetailsHtml}
            </div>
        `;
    }

    async _generateClientStatementPdfBlob(clientGroup, seqIndex = 1) {
        await loadExternalScript('https://cdnjs.cloudflare.com/ajax/libs/html2pdf.js/0.10.1/html2pdf.bundle.min.js', () => !!window.html2pdf);

        const isLawOnly = clientGroup.departmentsSet.size === 1 && clientGroup.departmentsSet.has('HUKUK');
        const base64Logo = await this._getLogoBase64(isLawOnly);
        const dateCompact = new Date().toISOString().slice(0, 10).replace(/-/g, '');
        const docRefNo = `ALC-${dateCompact}-${String(seqIndex).padStart(3, '0')}`;

        const wrapper = document.createElement('div');
        wrapper.style.position = 'absolute';
        wrapper.style.left = '-9999px';
        wrapper.style.top = '0';
        wrapper.style.background = '#fff';
        wrapper.innerHTML = this._buildClientStatementPdfHtml(clientGroup, base64Logo, docRefNo);
        document.body.appendChild(wrapper);

        try {
            const opt = {
                margin: [5, 0, 6, 0],
                filename: `Alacak_Ekstresi_${sanitizeFileName(clientGroup.clientName)}.pdf`,
                image: { type: 'jpeg', quality: 0.98 },
                html2canvas: { scale: 2, useCORS: true, logging: false },
                pagebreak: { mode: ['css', 'legacy'] },
                jsPDF: { unit: 'mm', format: 'a4', orientation: 'portrait' }
            };
            const targetEl = wrapper.querySelector('.cr-pdf-root');
            return await window.html2pdf().set(opt).from(targetEl).output('blob');
        } finally {
            wrapper.remove();
        }
    }

    async exportPDF() {
        const list = this._getFilteredClientSummariesForDisplay();
        if (!list.length) {
            alert('Dışa aktarılacak alacak kaydı bulunmuyor.');
            return;
        }

        const pdfBtn = document.getElementById('btnExportPDF');
        const originalHtml = pdfBtn ? pdfBtn.innerHTML : '';
        if (pdfBtn) pdfBtn.disabled = true;

        try {
            const todayISO = new Date().toISOString().slice(0, 10);

            if (list.length === 1) {
                if (pdfBtn) pdfBtn.innerHTML = '<i class="fas fa-spinner fa-spin mr-1"></i> PDF Hazırlanıyor...';
                const blob = await this._generateClientStatementPdfBlob(list[0], 1);
                downloadBlob(blob, `Alacak_Ekstresi_${sanitizeFileName(list[0].clientName)}_${todayISO}.pdf`);
                return;
            }

            await loadExternalScript('https://cdnjs.cloudflare.com/ajax/libs/jszip/3.10.1/jszip.min.js', () => !!window.JSZip);
            const zip = new window.JSZip();
            const usedNames = new Set();

            for (let i = 0; i < list.length; i++) {
                const group = list[i];
                if (pdfBtn) {
                    pdfBtn.innerHTML = `<i class="fas fa-spinner fa-spin mr-1"></i> Ekstre Üretiliyor (${i + 1} / ${list.length})...`;
                }
                const blob = await this._generateClientStatementPdfBlob(group, i + 1);
                let baseName = `Alacak_Ekstresi_${sanitizeFileName(group.clientName)}_${todayISO}`;
                let finalName = `${baseName}.pdf`;
                let dup = 2;
                while (usedNames.has(finalName)) {
                    finalName = `${baseName}_${dup++}.pdf`;
                }
                usedNames.add(finalName);
                zip.file(finalName, blob);
            }

            if (pdfBtn) pdfBtn.innerHTML = '<i class="fas fa-cog fa-spin mr-1"></i> ZIP Paketi İndiriliyor...';
            const zipBlob = await zip.generateAsync({ type: 'blob', compression: 'DEFLATE' });
            downloadBlob(zipBlob, `Muvekkil_Alacak_Ekstreleri_${todayISO}.zip`);

            if (typeof showNotification === 'function') {
                showNotification(`${list.length} müvekkil için cari alacak ekstreleri ZIP olarak indirildi.`, 'success');
            }
        } catch (err) {
            console.error('[ClientReceivablesReport] PDF üretim hatası:', err);
            alert('PDF oluşturulurken hata oluştu: ' + err.message);
        } finally {
            if (pdfBtn) {
                pdfBtn.disabled = false;
                pdfBtn.innerHTML = originalHtml;
            }
        }
    }

    async exportExcel() {
        const summaries = this._getFilteredClientSummariesForDisplay();
        const items = this._getFilteredItemsForDisplay();
        if (!items.length) {
            alert('Dışa aktarılacak alacak kaydı bulunmuyor.');
            return;
        }

        await loadExternalScript('https://cdnjs.cloudflare.com/ajax/libs/exceljs/4.3.0/exceljs.min.js', () => !!window.ExcelJS);

        const workbook = new window.ExcelJS.Workbook();
        const styleHeader = (sheet) => {
            sheet.getRow(1).eachCell((cell) => {
                cell.font = { bold: true, color: { argb: 'FFFFFFFF' } };
                cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E3C72' } };
                cell.alignment = { vertical: 'middle', wrapText: true };
            });
            sheet.getRow(1).height = 28;
        };

        // Sekme 1: Müvekkil Alacak Özeti
        const sumSheet = workbook.addWorksheet('Müvekkil Alacak Özeti', { views: [{ state: 'frozen', ySplit: 1 }] });
        sumSheet.columns = [
            { header: 'Müvekkil Unvanı', key: 'client', width: 42 },
            { header: 'VKN / TCKN', key: 'taxNo', width: 16 },
            { header: 'İletişim E-Posta', key: 'email', width: 28 },
            { header: 'Telefon', key: 'phone', width: 18 },
            { header: 'Faturalı Kalem', key: 'billedCnt', width: 15 },
            { header: 'Faturasız Kalem', key: 'unbilledCnt', width: 16 },
            { header: 'En Eski Süre (Gün)', key: 'maxAge', width: 18 },
            { header: 'Faturalı Kalan Alacak', key: 'billedOpen', width: 26 },
            { header: 'Faturasız Kalan Alacak', key: 'unbilledOpen', width: 26 },
            { header: 'Toplam Kalan Alacak', key: 'totalOpen', width: 28 }
        ];
        styleHeader(sumSheet);

        summaries.forEach((g) => {
            sumSheet.addRow({
                client: g.clientName,
                taxNo: g.taxNo || '-',
                email: g.contactEmail || '-',
                phone: g.contactPhone || '-',
                billedCnt: g.billedCount,
                unbilledCnt: g.unbilledCount,
                maxAge: g.maxAgeDays,
                billedOpen: Object.keys(g.billedOpenMap).length ? formatCurrencyMap(g.billedOpenMap) : '-',
                unbilledOpen: Object.keys(g.unbilledOpenMap).length ? formatCurrencyMap(g.unbilledOpenMap) : '-',
                totalOpen: formatCurrencyMap(g.totalOpenMap)
            });
        });

        // Sekme 2: Yaşlandırma (Aging) Analizi
        const ageSheet = workbook.addWorksheet('Yaşlandırma Analizi', { views: [{ state: 'frozen', ySplit: 1 }] });
        ageSheet.columns = [
            { header: 'Müvekkil Unvanı', key: 'client', width: 42 },
            { header: 'En Eski Süre (Gün)', key: 'maxAge', width: 18 },
            { header: '0 - 30 Gün (Güncel)', key: 'b0', width: 26 },
            { header: '31 - 60 Gün', key: 'b31', width: 26 },
            { header: '61 - 90 Gün', key: 'b61', width: 26 },
            { header: '90+ Gün (Kritik)', key: 'b90', width: 26 },
            { header: 'Toplam Kalan Alacak', key: 'total', width: 28 }
        ];
        styleHeader(ageSheet);

        this.clientSummaries.forEach((g) => {
            ageSheet.addRow({
                client: g.clientName,
                maxAge: g.maxAgeDays,
                b0: formatCurrencyMap(g.agingBuckets['0_30'], '-'),
                b31: formatCurrencyMap(g.agingBuckets['31_60'], '-'),
                b61: formatCurrencyMap(g.agingBuckets['61_90'], '-'),
                b90: formatCurrencyMap(g.agingBuckets['90_plus'], '-'),
                total: formatCurrencyMap(g.totalOpenMap)
            });
        });

        // Sekme 3: Detaylı Tahsilat Takip Listesi
        const detSheet = workbook.addWorksheet('Detaylı Tahsilat Takibi', { views: [{ state: 'frozen', ySplit: 1 }] });
        detSheet.columns = [
            { header: 'Tahakkuk No', key: 'accId', width: 14 },
            { header: 'Departman', key: 'dept', width: 14 },
            { header: 'Müvekkil Unvanı', key: 'client', width: 38 },
            { header: 'Referans Tarihi', key: 'effDate', width: 15 },
            { header: 'Fatura Tarihi', key: 'invDate', width: 15 },
            { header: 'Bekleme Süresi (Gün)', key: 'ageDays', width: 20 },
            { header: 'Belge / Fatura No', key: 'docNo', width: 24 },
            { header: 'Tahsilat Durumu', key: 'status', width: 18 },
            { header: 'Dosya / Marka', key: 'fileRef', width: 30 },
            { header: 'İşlem / Fatura Açıklaması', key: 'subject', width: 42 },
            { header: 'SAS / Sipariş No', key: 'orderCode', width: 18 },
            { header: 'Son Takip Notu', key: 'note', width: 40 },
            { header: 'Toplam Tutar', key: 'total', width: 24 },
            { header: 'Ödenen Tutar', key: 'paid', width: 22 },
            { header: 'Kalan Alacak', key: 'open', width: 24 }
        ];
        styleHeader(detSheet);

        items.forEach((it) => {
            detSheet.addRow({
                accId: `#${it.accrualId}`,
                dept: it.department,
                client: it.clientName,
                effDate: it.effectiveDateTR,
                invDate: it.invoiceDateTR,
                ageDays: it.ageDays,
                docNo: it.docNoDisplay,
                status: it.statusLabel,
                fileRef: it.fileRef,
                subject: it.subject,
                orderCode: it.orderCode || '-',
                note: it.followUpNotes.join(' | ') || '-',
                total: formatCurrencyMap(it.totalMap),
                paid: Object.keys(it.paidMap).length ? formatCurrencyMap(it.paidMap) : '-',
                open: formatCurrencyMap(it.openMap)
            });
        });

        sumSheet.autoFilter = { from: 'A1', to: 'J1' };
        ageSheet.autoFilter = { from: 'A1', to: 'G1' };
        detSheet.autoFilter = { from: 'A1', to: 'O1' };

        const buffer = await workbook.xlsx.writeBuffer();
        const todayISO = new Date().toISOString().slice(0, 10);
        downloadBlob(
            new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }),
            `Muvekkil_Alacak_ve_Takip_Raporu_${todayISO}.xlsx`
        );
    }
}
