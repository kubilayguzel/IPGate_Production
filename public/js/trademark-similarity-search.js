// public/js/trademark-similarity-search.js

import { supabase, taskService, mailService } from '../supabase-config.js'; 
import { runTrademarkSearch } from './trademark-similarity/run-search.js';
import Pagination from './pagination.js';
import { loadSharedLayout } from './layout-loader.js';
import { showNotification } from '../utils.js';
import { EditCriteriaModalManager } from './components/EditCriteriaModalManager.js';
const criteriaModalManager = new EditCriteriaModalManager();
const SimpleLoading = window.SimpleLoadingController;

console.log("### trademark-similarity-search.js yüklendi (100% Supabase) ###");

// --- 1. GLOBAL DEĞİŞKENLER ---
let allSimilarResults = [];
let monitoringTrademarks = [];
let filteredMonitoringTrademarks = [];
let allPersons = [];
const taskTriggeredStatus = new Map();
const notificationStatus = new Map();
let pagination;
let monitoringPagination;
let selectedMonitoredTrademarkId = null;
let similarityFilter = 'all';
let manualScopeTab = 'domestic'; // 'domestic' | 'international' | 'all'
let manualSelectedFile = null;
let draftBulletinRecordId = null;
let manualSaveInProgress = false;

const RELATED_CLASSES_MAP = {
    // 1-34 ARASI TÜM MALLAR (Kendi aralarındaki ilişkiler + 35. Sınıf)
    "1": ["5", "35"],
    "2": ["35"],
    "3": ["5", "35", "44"],
    "4": ["35"],
    "5": ["1", "3", "10", "35", "44"],
    "6": ["19", "20", "35", "37"],
    "7": ["35", "37"],
    "8": ["35"],
    "9": ["28", "35", "38", "41", "42"],
    "10": ["5", "35", "44"],
    "11": ["21", "35", "37"],
    "12": ["35", "37", "39"],
    "13": ["35"],
    "14": ["18", "25", "35"], // Moda/Aksesuar üçgeni
    "15": ["35"],
    "16": ["35", "41"],
    "17": ["35"],
    "18": ["14", "25", "35"], // Moda/Aksesuar üçgeni
    "19": ["6", "35", "37"],
    "20": ["6", "21", "24", "27", "35"],
    "21": ["11", "20", "35"],
    "22": ["35"],
    "23": ["24", "25", "35"],
    "24": ["20", "23", "25", "27", "35"],
    "25": ["14", "18", "23", "24", "26", "35"], // Moda/Aksesuar üçgeni
    "26": ["25", "35"],
    "27": ["20", "24", "35"],
    "28": ["9", "35", "41"],
    "29": ["30", "31", "35", "43"],
    "30": ["29", "31", "32", "35", "43"],
    "31": ["29", "30", "35", "43"],
    "32": ["30", "33", "35", "43"], // İçecek ve Kafe/Restoran ilişkisi
    "33": ["32", "35", "43"], // İçecek ve Kafe/Restoran ilişkisi
    "34": ["35"],

    // 35. SINIF (Tüm mallar 1-34 ve Finans 36 ile eşleşti)
    "35": [
        "1", "2", "3", "4", "5", "6", "7", "8", "9", "10", 
        "11", "12", "13", "14", "15", "16", "17", "18", "19", "20", 
        "21", "22", "23", "24", "25", "26", "27", "28", "29", "30", 
        "31", "32", "33", "34", "36"
    ],

    // 36-45 ARASI HİZMETLER
    "36": ["35", "37", "39"],
    "37": ["6", "7", "11", "12", "19", "36"],
    "38": ["9", "42"],
    "39": ["12", "36"],
    "41": ["9", "16", "28", "42", "43"],
    "42": ["9", "38", "41"],
    "43": ["29", "30", "31", "32", "33", "41"], // Yiyecek/İçecek malları ile ilişkili
    "44": ["3", "5", "10"]
};
const TSS_RESUME_KEY = 'TSS_LAST_STATE_V1';
const MANUAL_COLLECTION_ID = 'GLOBAL_MANUAL_RECORDS';
let tpSearchResultData = null;
let cachedGroupedData = null; 
const _storageUrlCache = new Map(); 

// --- 2. YARDIMCI FONKSİYONLAR ---
const tssLoadState = () => { try { return JSON.parse(localStorage.getItem(TSS_RESUME_KEY) || '{}'); } catch { return {}; } };
const tssSaveState = (partial) => { try { const prev = tssLoadState(); localStorage.setItem(TSS_RESUME_KEY, JSON.stringify({ ...prev, ...partial, updatedAt: new Date().toISOString() })); } catch (e) {} };
const tssClearState = () => { try { localStorage.removeItem(TSS_RESUME_KEY); } catch (e) {} };

const tssBuildStateFromUI = (extra = {}) => {
    const bulletinSelect = document.getElementById('bulletinSelect');
    return { bulletinValue: bulletinSelect?.value || '', bulletinText: bulletinSelect?.options?.[bulletinSelect.selectedIndex]?.text || '', ...extra };
};

const tssShowResumeBannerIfAny = () => {
    const state = tssLoadState();
    if (!state?.bulletinValue) return;
    let bar = document.getElementById('tssResumeBar');
    if (!bar) {
        bar = document.createElement('div');
        bar.id = 'tssResumeBar';
        bar.style.cssText = 'position:fixed;right:20px;bottom:20px;z-index:9999;background:#1e3c72;color:#fff;padding:12px 16px;border-radius:12px;box-shadow:0 8px 20px rgba(0,0,0,0.2);display:flex;gap:8px;align-items:center;font-size:14px;';
        document.body.appendChild(bar);
    }
    bar.innerHTML = `<span>“${state.bulletinText || 'Seçili bülten'}” → Sayfa ${state.page || 1}</span><button id="tssResumeBtn" style="background:#fff;color:#1e3c72;border:none;padding:6px 10px;border-radius:8px;cursor:pointer">Devam Et</button><button id="tssClearBtn" style="background:#ff5a5f;color:#fff;border:none;padding:6px 10px;border-radius:8px;cursor:pointer">Sıfırla</button>`;
    document.getElementById('tssClearBtn').onclick = () => { tssClearState(); bar.remove(); };
    document.getElementById('tssResumeBtn').onclick = () => {
        const targetPage = tssLoadState().page || 1;
        window.__tssPendingResumeForBulletin = targetPage;
        const sel = document.getElementById('bulletinSelect');
        if (sel) { sel.value = tssLoadState().bulletinValue; sel.dispatchEvent(new Event('change', { bubbles: true })); }
        const startBtn = document.getElementById('startSearchBtn') || document.getElementById('researchBtn');
        if (startBtn) {
            startBtn.click();
            let tries = 0;
            const iv = setInterval(() => {
                tries++;
                const loadingIndicator = document.getElementById('loadingIndicator');
                if (loadingIndicator && loadingIndicator.style.display === 'none' && allSimilarResults.length > 0 && pagination) {
                    clearInterval(iv);
                    if (pagination.goToPage(targetPage)) { bar.style.background = '#28a745'; bar.firstElementChild.textContent = `Devam edildi: Sayfa ${targetPage}`; setTimeout(() => bar.remove(), 2000); window.__tssPendingResumeForBulletin = null; }
                } else if (tries > 300) { clearInterval(iv); window.__tssPendingResumeForBulletin = null; }
            }, 100);
        }
    };
};

window.addEventListener('beforeunload', () => tssSaveState(tssBuildStateFromUI({
    page: pagination?.getCurrentPage ? pagination.getCurrentPage() : undefined,
    itemsPerPage: pagination?.getItemsPerPage ? pagination.getItemsPerPage() : undefined,
    totalResults: Array.isArray(allSimilarResults) ? allSimilarResults.length : 0
})));

const debounce = (func, delay) => { let timeout; return (...args) => { clearTimeout(timeout); timeout = setTimeout(() => func(...args), delay); }; };

const _appNoImgCache = new Map();
const _normalizeImageSrc = (u) => {
    if (!u || typeof u !== 'string') return '';
    if (/^(https?:|data:|blob:)/i.test(u)) return u;
    if (/^[A-Za-z0-9+/=]+$/.test(u.slice(0, 100))) return 'data:image/png;base64,' + u;
    // Eğer sadece dosya yoluysa Supabase Public URL döndür
    const { data } = supabase.storage.from('brand_images').getPublicUrl(u);
    return data.publicUrl;
};

const _getBrandImageByAppNo = async (appNo) => {
    if (!appNo || appNo === '-') return '';
    if (_storageUrlCache.has(appNo)) return _storageUrlCache.get(appNo);

    const safeAppNo = appNo.toString().trim().replace(/\s+/g, '%');

    try {
        // 🔥 GÜNCEL ŞEMA: application_number ve image_url
        const { data: bRec } = await supabase
            .from('trademark_bulletin_records')
            .select('image_url')
            .ilike('application_number', `%${safeAppNo}%`)
            .not('image_url', 'is', null)
            .limit(1);

        if (bRec && bRec.length > 0 && bRec[0].image_url) {
            const url = _normalizeImageSrc(bRec[0].image_url);
            _storageUrlCache.set(appNo, url);
            return url;
        }

        const { data: ipData } = await supabase
            .from('ip_records')
            .select('application_number, ip_record_trademark_details(brand_image_url)')
            .ilike('application_number', `%${safeAppNo}%`)
            .limit(1);

        if (ipData && ipData.length > 0 && ipData[0].ip_record_trademark_details && ipData[0].ip_record_trademark_details.brand_image_url) {
            const url = _normalizeImageSrc(ipData[0].ip_record_trademark_details.brand_image_url);
            _storageUrlCache.set(appNo, url);
            return url;
        }
    } catch (err) {
        console.warn("Görsel aranırken hata oluştu:", err.message);
    }

    _storageUrlCache.set(appNo, '');
    return '';
};

const imageObserver = new IntersectionObserver((entries, observer) => {
    entries.forEach(async (entry) => {
        if (entry.isIntersecting) {
            const container = entry.target;
            try {
                // 🔥 KESİN ÇÖZÜM: HTML'i bozmamak için şifrelenmiş veriyi güvenle çözüyoruz
                const hitData = JSON.parse(decodeURIComponent(container.dataset.hitData));
                observer.unobserve(container);
                
                let imgUrl = hitData.brandImageUrl || '';
                
                // 1. ÖNCELİK: Doğrudan records'daki image_path'i kullan (Bülten Görseli)
                if (!imgUrl && hitData.imagePath) imgUrl = _normalizeImageSrc(hitData.imagePath);
                
                // 2. YEDEK PLÂN: Eğer image_path boşsa, veritabanından Application No ile bul
                if (!imgUrl && hitData.applicationNo) imgUrl = await _getBrandImageByAppNo(hitData.applicationNo);
                
                if (imgUrl) container.innerHTML = `<div class="tm-img-box tm-img-box-lg"><img src="${imgUrl}" loading="lazy" alt="Marka" class="trademark-image-thumbnail-large"></div>`;
                else container.innerHTML = `<div class="tm-img-box tm-img-box-lg"><div class="tm-placeholder">-</div></div>`;
            } catch (err) { 
                container.innerHTML = `<div class="tm-img-box tm-img-box-lg"><div class="tm-placeholder">?</div></div>`; 
            }
        }
    });
}, { rootMargin: '100px 0px', threshold: 0.01 });

const _ipCache = new Map();
const _getIp = async (recordId) => {
    if (!recordId) return null;
    if (_ipCache.has(recordId)) return _ipCache.get(recordId);
    
    try {
        // .single() yerine .limit(1) kullanarak 406 hatasından kaçınıyoruz
        const { data, error } = await supabase
            .from('ip_records')
            .select('*')
            .eq('id', recordId)
            .limit(1);

        if (error || !data || data.length === 0) {
            console.warn(`⚠️ IP kaydı bulunamadı: ${recordId}`);
            return null;
        }

        const record = data[0];

        // JSON parse işlemlerini güvenli hale getiriyoruz
        try { 
            record.applicants = typeof record.applicants === 'string' ? JSON.parse(record.applicants) : (record.applicants || []); 
        } catch(e) { record.applicants = []; }
        
        try { 
            record.details = typeof record.details === 'string' ? JSON.parse(record.details) : (record.details || {}); 
        } catch(e) { record.details = {}; }

        _ipCache.set(recordId, record);
        return record;
    } catch (err) {
        console.error("❌ _getIp kritik hata:", err);
        _ipCache.set(recordId, null);
        return null;
    }
};

const _pickName = (ip, tm) => ip?.mark_name || ip?.title || ip?.brandText || tm?.title || tm?.markName || tm?.brandText || '-';
const _pickImg = (ip, tm) => ip?.brand_image_url || ip?.image_path || tm?.brandImageUrl || tm?.imagePath || tm?.details?.brandInfo?.brandImage || '';
const _pickAppNo = (ip, tm) => ip?.application_number || ip?.applicationNo || tm?.applicationNumber || tm?.applicationNo || '-';
const _pickAppDate = (ip, tm) => { const v = ip?.application_date || ip?.applicationDate || tm?.applicationDate; return v ? new Date(v).toLocaleDateString('tr-TR') : '-'; };

const getTotalCountForMonitoredId = (id) => id ? allSimilarResults.reduce((acc, r) => acc + (r.monitoredTrademarkId === id ? 1 : 0), 0) : 0;

const _getOwnerKey = (ip, tm, persons = []) => {
    // 1. Sahibin adını bul
    let name = ip?.owner_name || tm?.ownerName;
    if (!name && ip?.applicants?.length > 0) name = ip.applicants[0].name || ip.applicants[0].companyName;
    if (!name || name === '-') name = 'Bilinmeyen Sahip';

    // 2. 🔥 HATA DÜZELTMESİ: ID olarak Marka ID'si yerine Sahip ismi üzerinden bir ID (Slug) üretiyoruz.
    // Eğer veritabanınızda gerçek bir client_id varsa onu kullanır, yoksa isme göre gruplar.
    const nameSlug = name.toLowerCase().replace(/[^a-z0-9]/gi, '').substring(0, 20);
    const id = ip?.client_id || tm?.client_id || `owner_${nameSlug}`;

    return { key: id, id, name };
};

const _pickOwners = (ip, tm, persons = []) => ip?.owner_name || tm?.ownerName || '-';

const _uniqNice = (obj) => {
    const set = new Set();
    const classes = obj?.nice_classes || obj?.niceClasses || obj?.niceClass || '';
    if (typeof classes === 'string') classes.split(/[,\s]+/).forEach(n => n && set.add(n));
    else if (Array.isArray(classes)) classes.forEach(n => set.add(String(n)));
    return Array.from(set).sort((a, b) => Number(a) - Number(b)).join(', ');
};

const getNiceClassNumbers = (item) => Array.from(new Set(String(item?.niceClasses || item?.nice_classes || '').split(/[,\s]+/).filter(Boolean)));
const normalizeNiceList = (input) => Array.isArray(input) ? input.map(String) : String(input || '').split(/[^\d]+/).filter(Boolean).map(p => String(parseInt(p, 10))).filter(p => !isNaN(p) && ((Number(p) >= 1 && Number(p) <= 45) || Number(p) === 99));

// --- 3. EVENT LISTENERS ---
const attachMonitoringAccordionListeners = () => {
    const tbody = document.getElementById('monitoringListBody');
    if (!tbody || tbody._accordionSetup) return;
    tbody._accordionSetup = true;
    tbody.addEventListener('click', (e) => {
        if (e.target.closest('.action-btn, button, a')) return;
        const row = e.target.closest('.owner-row');
        if (!row) return;
        const targetId = row.dataset.target || '#' + row.getAttribute('aria-controls');
        const contentRow = document.querySelector(targetId);
        if (!contentRow) return;
        const isExpanded = row.getAttribute('aria-expanded') === 'true';
        contentRow.style.display = isExpanded ? 'none' : 'table-row';
        row.setAttribute('aria-expanded', isExpanded ? 'false' : 'true');
        const icon = row.querySelector('.toggle-icon');
        if (icon) { icon.classList.toggle('fa-chevron-up', !isExpanded); icon.classList.toggle('fa-chevron-down', isExpanded); }
    });
};

const attachGenerateReportListener = () => {
    document.querySelectorAll('.generate-report-btn').forEach(btn => { btn.removeEventListener('click', handleOwnerReportGeneration); btn.addEventListener('click', handleOwnerReportGeneration); });
    document.querySelectorAll('.generate-report-and-notify-btn').forEach(btn => { btn.removeEventListener('click', handleOwnerReportAndNotifyGeneration); btn.addEventListener('click', handleOwnerReportAndNotifyGeneration); });
};

const attachEventListeners = () => {
    const resultsTableBody = document.getElementById('resultsTableBody');
    if (!resultsTableBody) return;
    resultsTableBody.querySelectorAll('.action-btn:not(.individual-report-btn)').forEach(btn => btn.addEventListener('click', handleSimilarityToggle));
    resultsTableBody.querySelectorAll('.bs-select').forEach(select => select.addEventListener('change', handleBsChange));
    resultsTableBody.querySelectorAll('.note-cell').forEach(cell => cell.addEventListener('click', () => handleNoteCellClick(cell)));
    
    // 🔥 YENİ: Tekil Raporlama Butonunu Dinle
    resultsTableBody.querySelectorAll('.individual-report-btn').forEach(btn => btn.addEventListener('click', handleIndividualReportGeneration));
};

// --- 4. DATA LOADER ---
const refreshTriggeredStatus = async (bulletinNo, isActive = () => true) => {
    try {
        if (!isActive()) return;
        if (!bulletinNo) { taskTriggeredStatus.clear(); return; }
        
        // 🔥 DÜZELTME 1: Yayına itiraz görev tipi '20' olarak değiştirildi.
        const { data: tasks, error } = await supabase.from('tasks')
            .select('task_owner_id, details')
            .eq('task_type_id', '20') 
            .in('status', ['open', 'awaiting_client_approval', 'completed']);
            
        if (error) throw error;
        if (!isActive()) return;
        taskTriggeredStatus.clear();
        if (!tasks || tasks.length === 0) return;
        
        tasks.forEach(t => {
            // 🔥 DÜZELTME 2: DB'ye yazılan JSON anahtarı 'bulletin_no' şeklindedir.
            if (t.details && t.details.bulletin_no === String(bulletinNo) && t.task_owner_id) {
                taskTriggeredStatus.set(String(t.task_owner_id), 'Evet');
            }
        });
    } catch (e) { 
        console.error("Görev durumu kontrol hatası:", e); 
    }
};

// 🔥 YENİ: Mail Bildirim Durumunu Supabase'den Çeken Fonksiyon
const refreshNotificationStatus = async (bulletinNo, isActive = () => true) => {
    try {
        if (!isActive()) return;
        if (!bulletinNo) { notificationStatus.clear(); return; }

        // 'bulletin_watch_system' kaynağından oluşturulan mailleri çekiyoruz
        const { data: mails, error } = await supabase.from('mail_notifications')
            .select('client_id, dynamic_parent_context, status')
            .eq('source', 'bulletin_watch_system');

        if (error) throw error;
        if (!isActive()) return;
        notificationStatus.clear();
        if (!mails || mails.length === 0) return;

        mails.forEach(m => {
            if (m.client_id && m.dynamic_parent_context) {
                try {
                    const context = typeof m.dynamic_parent_context === 'string' ? JSON.parse(m.dynamic_parent_context) : m.dynamic_parent_context;
                    if (String(context.bulletin_no) === String(bulletinNo)) {
                        let displayStatus = 'Taslak';
                        if (m.status === 'sent') displayStatus = 'Gönderildi';
                        else if (m.status === 'pending') displayStatus = 'Kuyrukta';
                        else if (m.status === 'awaiting_client_approval') displayStatus = 'Taslak';
                        else if (m.status === 'missing_info') displayStatus = 'Eksik Bilgi';

                        notificationStatus.set(String(m.client_id), displayStatus);
                    }
                } catch(e) {}
            }
        });
    } catch (e) {
        console.error("Mail durumu kontrol hatası:", e);
    }
};

// --- 5. RENDER FUNCTIONS ---
const renderMonitoringList = () => {
    const tbody = document.getElementById('monitoringListBody');
    if (!filteredMonitoringTrademarks.length) { tbody.innerHTML = '<tr><td colspan="6" class="no-records">Filtreye uygun izlenecek marka bulunamadı.</td></tr>'; return; }

    if (!cachedGroupedData) {
        tbody.innerHTML = '<tr><td colspan="6" class="text-center p-3"><i class="fas fa-spinner fa-spin"></i> Veriler işleniyor...</td></tr>';
        const grouped = {};
    for (const tm of filteredMonitoringTrademarks) {
            const ip = tm.ipRecord || null;
            const ownerInfo = tm.ownerInfo; // 🚀 HESAPLAMAK YERİNE DOĞRUDAN HAZIRI ALIYOR
            const nices = _uniqNice(ip || tm);
            const ownerKey = ownerInfo.key;
            if (!grouped[ownerKey]) grouped[ownerKey] = { ownerName: ownerInfo.name, ownerId: ownerInfo.id, trademarks: [], allNiceClasses: new Set() };
            if(nices) nices.split(', ').forEach(n => grouped[ownerKey].allNiceClasses.add(n));
            grouped[ownerKey].trademarks.push({ tm, ip, ownerInfo });
        }
        cachedGroupedData = grouped;
    }

    const groupedByOwner = cachedGroupedData;
    tbody._currentGroupedData = groupedByOwner;
    const sortedOwnerKeys = Object.keys(groupedByOwner).sort((a, b) => groupedByOwner[a].ownerName.localeCompare(groupedByOwner[b].ownerName));
    const itemsPerPage = monitoringPagination ? monitoringPagination.getItemsPerPage() : 5;
    const currentPage = monitoringPagination ? monitoringPagination.getCurrentPage() : 1;
    const paginatedOwnerKeys = sortedOwnerKeys.slice((currentPage - 1) * itemsPerPage, ((currentPage - 1) * itemsPerPage) + itemsPerPage);

    let allRowsHtml = [];
    for (const ownerKey of paginatedOwnerKeys) {
        const group = groupedByOwner[ownerKey];
        const groupUid = `owner-group-${group.ownerId}-${ownerKey.replace(/[^a-zA-Z0-9]/g, '').slice(-10)}`;
        
        // Durumları Haritadan Oku
        const isTriggered = taskTriggeredStatus.get(String(group.ownerId)) === 'Evet';
        const mailStatus = notificationStatus.get(String(group.ownerId)) || 'Gönderilmedi';
        
        // Mail Durumuna Göre Renk Sınıfı Belirle
        let mailBadgeClass = 'initial-status';
        if (mailStatus === 'Taslak' || mailStatus === 'Kuyrukta') mailBadgeClass = 'trigger-ready';
        if (mailStatus === 'Gönderildi') mailBadgeClass = 'trigger-yes';
        if (mailStatus === 'Eksik Bilgi') mailBadgeClass = 'trigger-error';

        allRowsHtml.push(`
        <tr class="owner-row" data-toggle="collapse" data-target="#${groupUid}" aria-expanded="false" aria-controls="${groupUid}">
            <td><i class="fas fa-chevron-down toggle-icon"></i></td>
            <td>${group.ownerName}</td>
            <td>${group.trademarks.length}</td>
            <td><span class="task-triggered-status trigger-status-badge ${isTriggered ? 'trigger-yes' : 'trigger-ready'}" data-owner-id="${group.ownerId}">${isTriggered ? 'Evet' : 'Hazır'}</span></td>
            <td><span class="notification-status-badge trigger-status-badge ${mailBadgeClass}" data-owner-id="${group.ownerId}">${mailStatus}</span></td>
            <td>
                <div class="action-btn-group">
                    <button class="action-btn btn-success generate-report-and-notify-btn" data-owner-id="${group.ownerId}" data-owner-name="${group.ownerName}" title="Rapor + Bildir"><i class="fas fa-paper-plane"></i></button>
                    <button class="action-btn btn-primary generate-report-btn" data-owner-id="${group.ownerId}" data-owner-name="${group.ownerName}" title="Rapor İndir"><i class="fas fa-file-pdf"></i></button>
                </div>
            </td>
        </tr>`);
        allRowsHtml.push(`
            <tr id="${groupUid}" class="accordion-content-row" style="display: none;">
                <td colspan="6"><div class="nested-content-container" data-loaded="false" data-owner-key="${ownerKey}"><div class="p-3 text-muted text-center"><i class="fas fa-spinner fa-spin"></i> Veriler hazırlanıyor...</div></div></td>
            </tr>`);
    }
    
    tbody.innerHTML = allRowsHtml.join('');
    attachGenerateReportListener();
    attachLazyLoadListeners();
};

const attachLazyLoadListeners = () => {
    const tbody = document.getElementById('monitoringListBody');
    if (tbody._lazyLoadAttached) return;
    tbody._lazyLoadAttached = true;
    tbody.addEventListener('click', (e) => {
        const currentGroupedData = tbody._currentGroupedData || {};
        if (e.target.closest('.action-btn, button, a')) return;
        const headerRow = e.target.closest('.owner-row');
        if (!headerRow) return;
        const targetId = headerRow.dataset.target || '#' + headerRow.getAttribute('aria-controls');
        const contentRow = document.querySelector(targetId);
        if (!contentRow) return;
        const isExpanded = headerRow.getAttribute('aria-expanded') === 'true';
        contentRow.style.display = isExpanded ? 'none' : 'table-row';
        headerRow.setAttribute('aria-expanded', isExpanded ? 'false' : 'true');
        const icon = headerRow.querySelector('.toggle-icon');
        if (icon) { icon.classList.toggle('fa-chevron-up', !isExpanded); icon.classList.toggle('fa-chevron-down', isExpanded); }

        if (!isExpanded) {
            const container = contentRow.querySelector('.nested-content-container');
            if (container && container.dataset.loaded === 'false') {
                const group = currentGroupedData[container.dataset.ownerKey];
                if (group && group.trademarks) {
                    container.innerHTML = `<table class="table table-sm nested-table"><thead><tr><th></th><th class="col-nest-img">Görsel</th><th class="col-nest-name">Marka Adı</th><th class="col-nest-appno">Başvuru No</th><th class="col-nest-nice">Nice Sınıfı</th><th class="col-nest-date">B. Tarihi</th></tr></thead><tbody>
                            ${group.trademarks.map(({ tm, ip }) => {
                            const [name, rawImg, appNo, nices, date] = [_pickName(ip, tm), _pickImg(ip, tm), _pickAppNo(ip, tm), _uniqNice(ip || tm), _pickAppDate(ip, tm)];
                            const img = _normalizeImageSrc(rawImg); // 🔥 DÜZELTME: Link formata çevrildi
                            
                            return `<tr class="trademark-detail-row"><td class="td-nested-toggle"></td><td class="td-nested-img">${img ? `<div class="tm-img-box tm-img-box-sm"><img class="trademark-image-thumbnail-large" src="${img}" loading="lazy" alt="Marka"></div>` : `<div class="tm-img-box tm-img-box-sm tm-placeholder left-panel-lazy-img" data-appno="${appNo}">-</div>`}</td><td class="td-nested-name"><strong>${name}</strong></td><td class="td-nested-appno">${appNo}</td><td class="td-nested-nice">${nices || '-'}</td><td class="td-nested-date">${date}</td></tr>`;
                        }).join('')}</tbody></table>`;
                    container.dataset.loaded = 'true';

                    // 🔥 DÜZELTME: Sol paneldeki eksik resimleri arka planda Supabase'den çek
                    setTimeout(() => {
                        container.querySelectorAll('.left-panel-lazy-img').forEach(async (el) => {
                            const appNo = el.dataset.appno;
                            if (appNo && appNo !== '-') {
                                try {
                                    const fetchedUrl = await _getBrandImageByAppNo(appNo);
                                    if (fetchedUrl) {
                                        el.parentElement.innerHTML = `<div class="tm-img-box tm-img-box-sm"><img class="trademark-image-thumbnail-large" src="${fetchedUrl}" loading="lazy" alt="Marka"></div>`;
                                    }
                                } catch (e) {}
                            }
                        });
                    }, 50);
                }
            }
        }
    });
};

    // 🔥 YENİ: Smith-Waterman Dizi Hizalama (Sequence Alignment) Tabanlı Akıllı Vurgulama
const highlightMatchingSubstrings = (searchArray, targetStr) => {
    if (!targetStr || targetStr === '-') return targetStr;
    if (!searchArray || searchArray.length === 0) return targetStr;

    // 1. Aranacak kelimeleri (Source Words) hazırla
    let sourceWords = [];
    searchArray.forEach(item => {
        if (!item) return;
        sourceWords.push(...item.toLowerCase().trim().split(/\s+/));
    });
    // 2 harften kısa olan bağlaçları (ve, vb.) boyamadan dışla
    sourceWords = [...new Set(sourceWords)].filter(w => w.length >= 3); 
    if (sourceWords.length === 0) return targetStr;

    // 2. Hedef metni (Bültendeki marka) kelimelere böl ve orijinal indekslerini sakla
    const targetWords = [];
    const wordRegex = /[a-zA-Z0-9ğüşöçıĞÜŞÖÇİ]+/g;
    let match;
    while ((match = wordRegex.exec(targetStr)) !== null) {
        targetWords.push({
            word: match[0],
            start: match.index,
            end: match.index + match[0].length
        });
    }

    // 3. Backend (rawVisualMap) ile Birebir Aynı Harf Grupları
    const eqGroups = [
        /[oö0]/, /[bpdt]/, /[cçsşz]/, /[gğkq]/, /[iıl1jy]/, /[mnr]/, /[üuvw]/
    ];

    // Harf eşleşme skorları (DNA Match mantığı)
    const getMatchScore = (c1, c2) => {
        if (c1 === c2) return 2.0; // Birebir aynı harf
        for (let g of eqGroups) {
            if (g.test(c1) && g.test(c2)) return 1.5; // Benzer harf (M ve N gibi)
        }
        return -1.0; // Uyumsuz harf
    };

    let finalMask = new Array(targetStr.length).fill(false);

    // 4. Her bir hedef kelimeyi (örn: NEMA), aranacak kelimelerle (örn: MENA) hizala
    targetWords.forEach(tObj => {
        const tWord = tObj.word.toLowerCase();
        let bestMaskForWord = new Array(tWord.length).fill(false);
        let maxOverallScore = 0;

        sourceWords.forEach(sWord => {
            const s = sWord.toLowerCase();
            const t = tWord;
            
            // Dinamik Programlama Matrisi (Smith-Waterman)
            let H = Array(s.length + 1).fill(null).map(() => Array(t.length + 1).fill(0));
            let maxScore = 0;
            let maxPos = { i: 0, j: 0 };

            for (let i = 1; i <= s.length; i++) {
                for (let j = 1; j <= t.length; j++) {
                    let matchVal = H[i - 1][j - 1] + getMatchScore(s[i - 1], t[j - 1]);
                    let deleteGap = H[i - 1][j] - 1; // Aradan harf silinmesi
                    let insertGap = H[i][j - 1] - 1; // Araya harf girmesi
                    
                    H[i][j] = Math.max(0, matchVal, deleteGap, insertGap);
                    
                    if (H[i][j] > maxScore) {
                        maxScore = H[i][j];
                        maxPos = { i, j };
                    }
                }
            }

            // KELİME BARAJI (GÜRÜLTÜYÜ ÖNLEYEN KISIM)
            // Bir kelimenin boyanması için alması gereken minimum puan. (Örn: 4 harfliyse 4 * 1.3 = 5.2 puan almalı)
            // Eğer "ambalaj" kelimesinde sadece "al" eşleşirse maxScore 4 olur, barajı geçemez ve BOYANMAZ!
            let threshold = Math.max(s.length * 1.3, 3);
            if (s.length <= 3) threshold = s.length * 1.5; 

            if (maxScore >= threshold && maxScore > maxOverallScore) {
                maxOverallScore = maxScore;
                
                // Traceback (Geriye Dönük İz Sürme): Sadece skoru yükselten gerçek benzer harfleri bul
                let tempMask = new Array(tWord.length).fill(false);
                let i = maxPos.i;
                let j = maxPos.j;

                while (i > 0 && j > 0 && H[i][j] > 0) {
                    let currentScore = H[i][j];
                    let diag = H[i - 1][j - 1];
                    let left = H[i][j - 1];
                    let up = H[i - 1][j];
                    
                    if (currentScore === diag + getMatchScore(s[i - 1], t[j - 1])) {
                        // Harf eşleşti veya "M-N" gibi dönüştü -> Boya!
                        tempMask[j - 1] = true;
                        i--;
                        j--;
                    } else if (currentScore === left - 1) {
                        // VOD[E]FONE örneğindeki gibi araya giren kaynaştırma harfini de blok bozulmasın diye boya
                        tempMask[j - 1] = true;
                        j--;
                    } else if (currentScore === up - 1) {
                        i--;
                    } else {
                        break;
                    }
                }
                bestMaskForWord = tempMask;
            }
        });

        // Eğer bu kelime barajı geçip boyanmaya hak kazandıysa, genel ana maskeye ekle
        if (maxOverallScore > 0) {
            for (let k = 0; k < bestMaskForWord.length; k++) {
                if (bestMaskForWord[k]) {
                    finalMask[tObj.start + k] = true;
                }
            }
        }
    });

    // 5. HTML ÇIKTISINI OLUŞTUR
    let resultHtml = '';
    let inHighlight = false;
    for (let i = 0; i < targetStr.length; i++) {
        if (finalMask[i] && !inHighlight) {
            resultHtml += `<span style="color: #b45309; background-color: #fef3c7; border-radius: 3px; padding: 0 2px; font-weight: 600;">`;
            inHighlight = true;
        } else if (!finalMask[i] && inHighlight) {
            resultHtml += `</span>`;
            inHighlight = false;
        }
        resultHtml += targetStr[i];
    }
    if (inHighlight) resultHtml += `</span>`;

    return resultHtml;
};

const createResultRow = (hit, rowIndex) => {
    // Şu anki listenin Yurtdışı/Serbest listesi olup olmadığını kontrol et
    const isManualList = document.getElementById('bulletinSelect')?.value === MANUAL_COLLECTION_ID;

    // Sahip verisini çöz
    let rawHolders = hit.holders;
    if (typeof rawHolders === 'string' && (rawHolders.startsWith('{') || rawHolders.startsWith('['))) {
        try { rawHolders = JSON.parse(rawHolders); } catch(e) {}
    }
    
    let holders = '-';
    if (Array.isArray(rawHolders)) {
        holders = rawHolders.map(h => typeof h === 'object' && h !== null ? (h.name || h.holderName || h.title || Object.values(h).join(' ')) : h).filter(Boolean).join(', ');
    } else if (typeof rawHolders === 'object' && rawHolders !== null) {
        holders = rawHolders.name || rawHolders.holderName || rawHolders.title || Object.values(rawHolders).join(' ');
    } else {
        holders = rawHolders || '-';
    }
    if (String(holders).includes('[object Object]')) holders = 'Bilinmeyen Sahip';
    
    // İzlenen markayı bul
    const monitoredTrademark = monitoringTrademarks.find(tm => tm.id === (hit.monitoredTrademarkId || hit.monitoredMarkId)) || {};
    
    // 🔥 YENİ: Aranan Marka Adını Belirleme (searchMarkName doluysa o, yoksa markanın kendi adı)
    let searchedMarkName = monitoredTrademark.searchMarkName;
    if (!searchedMarkName || searchedMarkName.trim() === '') {
        searchedMarkName = monitoredTrademark.markName || monitoredTrademark.title || '-';
    }

    // Nice sınıfları işlemleri
    const resultClasses = normalizeNiceList(hit.niceClasses);
    let goodsAndServicesClasses = normalizeNiceList(getNiceClassNumbers(monitoredTrademark));
    if (goodsAndServicesClasses.length === 0) goodsAndServicesClasses = normalizeNiceList(monitoredTrademark?.niceClasses || _uniqNice(monitoredTrademark));
    
    const greenSet = new Set(goodsAndServicesClasses);
    const orangeSet = new Set(normalizeNiceList(monitoredTrademark?.niceClassSearch || []));
    const blueSet = new Set();
    greenSet.forEach(c => { if (RELATED_CLASSES_MAP[c]) RELATED_CLASSES_MAP[c].forEach(rel => blueSet.add(rel)); });
    greenSet.forEach(c => { orangeSet.delete(c); blueSet.delete(c); });
    orangeSet.forEach(c => blueSet.delete(c));

    const niceClassHtml = [...new Set(resultClasses)].map(cls => {
        let colorCat = 'gray';
        if (greenSet.has(cls)) colorCat = 'green'; else if (orangeSet.has(cls)) colorCat = 'orange'; else if (blueSet.has(cls)) colorCat = 'blue';
        let style = "background-color: #e9ecef; color: #495057; border: 1px solid #ced4da;";
        if (colorCat === 'green') style = "background-color: #28a745; color: white; border: 1px solid #28a745;"; 
        else if (colorCat === 'orange') style = "background-color: #fd7e14; color: white; border: 1px solid #fd7e14;"; 
        else if (colorCat === 'blue') style = "background-color: #0dcaf0; color: white; border: 1px solid #0dcaf0;"; 
        return `<span class="nice-class-badge" style="border-radius: 4px; padding: 3px 7px; margin-right: 4px; font-weight: 600; font-size: 0.85em; display: inline-block; ${style}">${cls}</span>`;
    }).join('');

    const row = document.createElement('tr');
    
    const minimalHitData = encodeURIComponent(JSON.stringify({ 
        imagePath: hit.imagePath || hit.image_path || '', 
        brandImageUrl: hit.brandImageUrl || '', 
        applicationNo: hit.applicationNo || '' 
    }));

    let searchKeywords = [];
    if (monitoredTrademark.searchMarkName) {
        searchKeywords.push(monitoredTrademark.searchMarkName);
    } else {
        const fallbackName = _pickName(null, monitoredTrademark);
        if (fallbackName && fallbackName !== '-') searchKeywords.push(fallbackName);
    }
    if (monitoredTrademark.brandTextSearch && monitoredTrademark.brandTextSearch.length > 0) {
        searchKeywords.push(...monitoredTrademark.brandTextSearch);
    }

    const highlightedMarkName = highlightMatchingSubstrings(searchKeywords, hit.markName || '-');

    // Kaydedilmiş değerin seçenekler arasında olmaması onu gizlememeli.
    const storedChance = normalizeExpertChance(hit.bs);
    const chanceOptions = ['%0', '%20', '%30', '%40', '%45', '%50', '%55', '%60', '%70', '%80'];
    if (storedChance && !chanceOptions.includes(storedChance)) chanceOptions.push(storedChance);
    const chanceOptionsHtml = chanceOptions.map(val =>
        `<option value="${escapeExpertHtml(val)}" ${storedChance === val ? 'selected' : ''}>${escapeExpertHtml(val)}</option>`
    ).join('');
    const storedNote = normalizeExpertNote(hit.note);

    row.innerHTML = `
        <td>${rowIndex}</td>
        <td style="white-space: nowrap;">
            <button class="action-btn ${hit.isSimilar ? 'similar' : 'not-similar'}" data-result-id="${hit.id || hit.applicationNo}" data-monitored-trademark-id="${hit.monitoredTrademarkId}">${hit.isSimilar ? 'Benzer' : 'Benzemez'}</button>
            ${isManualList ? `<button class="btn btn-sm btn-success ml-1 individual-report-btn" data-result-id="${hit.id || hit.applicationNo}" title="Sadece bu kayıt için İş Oluştur ve Raporla"><i class="fas fa-paper-plane"></i></button>` : ''}
        </td>
        <td style="text-align: left; color: #6c757d; font-size: 0.95em; font-weight: 500;">${searchedMarkName}</td>
        <td style="text-align: left;">
            <strong>${highlightedMarkName}</strong>
            ${isManualList ? `
                <div class="mt-1">
                    ${resolveHitScope(hit) === 'international'
                        ? '<span class="badge badge-info mr-1" style="font-size:0.72em;"><i class="fas fa-globe mr-1"></i>Yurtdışı</span>'
                        : '<span class="badge badge-primary mr-1" style="font-size:0.72em;"><i class="fas fa-flag mr-1"></i>Yurtiçi</span>'}
                    ${hit.manualSourceLabel ? `<small class="text-muted">Kaynak: ${escapeExpertHtml(hit.manualSourceLabel)}</small>` : (hit.bulletinId ? '<small class="text-muted">Kaynak: TÜRKPATENT</small>' : '')}
                </div>` : ''}
        </td>
        <td class="trademark-image-cell lazy-load-container" data-hit-data="${minimalHitData}"><div class="tm-img-box tm-img-box-lg"><div class="tm-placeholder"><i class="fas fa-spinner fa-spin text-muted"></i></div></div></td>
        <td>${holders}</td>
        <td>${niceClassHtml}</td>
        <td style="white-space: nowrap;">${hit.applicationNo ? `<a href="#" class="tp-appno-link" onclick="event.preventDefault(); window.queryApplicationNumberWithExtension('${hit.applicationNo}');">${hit.applicationNo}</a>` : '-'}</td>
        <td style="white-space: nowrap;">${hit.similarityScore ? `${(hit.similarityScore * 100).toFixed(0)}%` : '-'}</td>
        <td style="white-space: nowrap;"><select class="bs-select" data-result-id="${hit.id || hit.applicationNo}"><option value="">B.Ş</option>${chanceOptionsHtml}</select></td>
        <td class="note-cell" data-result-id="${escapeExpertHtml(hit.id || hit.applicationNo)}">${renderNotePreview(storedNote)}</td>
    `;
    const imgContainer = row.querySelector('.lazy-load-container');
    if (imgContainer) imageObserver.observe(imgContainer);
    return row;
};

const renderCurrentPageOfResults = () => {
    const resultsTableBody = document.getElementById('resultsTableBody');
    const noRecordsMessage = document.getElementById('noRecordsMessage');
    if (!pagination || !resultsTableBody) return;
    
    resultsTableBody.innerHTML = '';
    const manualSearch = document.getElementById('manualHitSearch');
    const manualTabsBox = document.getElementById('manualScopeTabsContainer');
    const manualList = document.getElementById('bulletinSelect').value === MANUAL_COLLECTION_ID;
    manualSearch.hidden = !manualList;
    if (manualTabsBox) manualTabsBox.style.display = manualList ? 'flex' : 'none';

    const visibleMonitoredIds = new Set(filteredMonitoringTrademarks.map(tm => String(tm.id)));
    let filteredResults = allSimilarResults.filter(r => visibleMonitoredIds.has(String(r.monitoredTrademarkId)));

    if (manualList && manualSearch.value.trim()) {
        const query = manualSearch.value.trim().toLocaleLowerCase('tr');
        filteredResults = filteredResults.filter(hit => [hit.markName, hit.applicationNo, hit.manualSourceLabel]
            .some(value => String(value || '').toLocaleLowerCase('tr').includes(query)));
    }
    if (selectedMonitoredTrademarkId) filteredResults = filteredResults.filter(r => String(r.monitoredTrademarkId) === String(selectedMonitoredTrademarkId));
    if (similarityFilter === 'similar') filteredResults = filteredResults.filter(r => r.isSimilar === true);
    else if (similarityFilter === 'not-similar') filteredResults = filteredResults.filter(r => r.isSimilar !== true);

    // Manuel listedeyken Yurtiçi / Yurtdışı sekme sayaçlarını hesapla ve aktif sekmeye göre süz
    if (manualList) {
        let domCnt = 0;
        let intlCnt = 0;
        filteredResults.forEach(hit => {
            if (resolveHitScope(hit) === 'international') intlCnt++;
            else domCnt++;
        });

        const domEl = document.getElementById('manualDomesticCount');
        const intlEl = document.getElementById('manualInternationalCount');
        const allEl = document.getElementById('manualAllCount');
        if (domEl) domEl.textContent = domCnt;
        if (intlEl) intlEl.textContent = intlCnt;
        if (allEl) allEl.textContent = domCnt + intlCnt;

        // Eğer aktif sekmede hiç kayıt yoksa ve diğer sekmede varsa ilk yüklemede dolu sekmeye geç
        if (manualScopeTab === 'domestic' && domCnt === 0 && intlCnt > 0 && !manualTabsBox?.dataset.userClicked) {
            manualScopeTab = 'international';
        } else if (manualScopeTab === 'international' && intlCnt === 0 && domCnt > 0 && !manualTabsBox?.dataset.userClicked) {
            manualScopeTab = 'domestic';
        }

        document.querySelectorAll('#manualScopeTabsContainer [data-manual-scope]').forEach(btn => {
            btn.classList.toggle('active', btn.dataset.manualScope === manualScopeTab);
        });

        if (manualScopeTab !== 'all') {
            filteredResults = filteredResults.filter(hit => resolveHitScope(hit) === manualScopeTab);
        }
    }

    updateFilterInfo(filteredResults.length);
    pagination.update(filteredResults.length);
    const currentPageData = pagination.getCurrentPageData(filteredResults);

    if (currentPageData.length === 0) {
        if (noRecordsMessage) { noRecordsMessage.textContent = 'Arama sonucu bulunamadı.'; noRecordsMessage.style.display = 'block'; }
        return;
    }
    if (noRecordsMessage) noRecordsMessage.style.display = 'none';

    const groupMap = {}; const groups = [];
    currentPageData.forEach(hit => {
        const key = hit.monitoredTrademarkId || 'unknown';
        if (groupMap[key] === undefined) { groupMap[key] = groups.length; groups.push({ key: key, results: [] }); }
        groups[groupMap[key]].results.push(hit);
    });

    let globalRowIndex = pagination.getStartIndex();
    groups.forEach(group => {
        const tmMeta = monitoringTrademarks.find(t => String(t.id) === String(group.key));
        if (!tmMeta) {
            const header = document.createElement('tr'); header.className = 'group-header';
            header.innerHTML = `<td colspan="11"><div class="group-title"><span><strong>${group.results[0]?.monitoredTrademark || 'Bilinmeyen'}</strong> sonuçları (${group.results.length})</span></div></td>`;
            resultsTableBody.appendChild(header);
            group.results.forEach(hit => { globalRowIndex++; resultsTableBody.appendChild(createResultRow(hit, globalRowIndex)); });
            return;
        }

        const [headerName, rawHeaderImg, appNo] = [_pickName(null, tmMeta), _pickImg(null, tmMeta), _pickAppNo(null, tmMeta)];
        const headerImg = _normalizeImageSrc(rawHeaderImg); // 🔥 DÜZELTME: Link formata çevrildi
        // 🔥 ÇÖZÜM 2: Modala veri gönderirken 'searchMarkName' değerini de gönderiyoruz
        const modalData = { id: tmMeta.id, ipRecordId: tmMeta.ipRecordId, markName: headerName, searchMarkName: tmMeta.searchMarkName, applicationNumber: appNo, owner: tmMeta.ownerName, niceClasses: getNiceClassNumbers(tmMeta), brandImageUrl: headerImg, brandTextSearch: tmMeta.brandTextSearch || [], niceClassSearch: tmMeta.niceClassSearch || [] };
        const imageHtml = headerImg ? `<div class="group-trademark-image"><div class="tm-img-box tm-img-box-sm"><img src="${headerImg}" class="group-header-img"></div></div>` : `<div class="group-trademark-image" data-header-appno="${appNo}"><div class="tm-img-box tm-img-box-sm tm-placeholder">?</div></div>`;

        const groupHeaderRow = document.createElement('tr');
        groupHeaderRow.className = 'group-header';
        groupHeaderRow.dataset.markData = JSON.stringify(modalData);
        
        // 🌟 ORTAK ROZET STİLİ: Font 13px yapıldı, padding biraz genişletildi
        const commonBadgeStyle = "font-size: 13px; font-weight: 500; padding: 5px 10px; border-radius: 6px; display: inline-flex; align-items: center; gap: 6px; line-height: 1; letter-spacing: -0.2px;";

        // 1. Başvuru Numarası Linki
        const portfolioLinkHtml = tmMeta.ipRecordId 
            ? `<a href="portfolio-detail.html?id=${tmMeta.ipRecordId}" target="_blank" style="${commonBadgeStyle} background: #eff6ff; border: 1px solid #bfdbfe; color: #1d4ed8; text-decoration: none;" title="Portföy Detayını Yeni Sekmede Aç"><i class="fas fa-external-link-alt" style="font-size: 11px; opacity: 0.8;"></i>${appNo}</a>`
            : `<span style="${commonBadgeStyle} background: #f8fafc; border: 1px solid #e2e8f0; color: #64748b;">${appNo}</span>`;
            
        // 2. Nice Sınıfları Rozeti
        const classesStr = Array.isArray(modalData.niceClasses) ? modalData.niceClasses.join(', ') : '-';
        const niceClassesHtml = `<span style="${commonBadgeStyle} background: #f8fafc; border: 1px solid #e2e8f0; color: #475569;" title="Nice Sınıfları"><i class="fas fa-tags" style="font-size: 11px; color: #94a3b8;"></i>${classesStr}</span>`;

        // 3. Sonuç Sayısı Rozeti
        const groupTotalInCurrentScope = filteredResults.filter(r => String(r.monitoredTrademarkId) === String(group.key)).length;
        const resultsCountHtml = `<span style="${commonBadgeStyle} background: #fefce8; border: 1px solid #fef08a; color: #854d0e;"><i class="fas fa-list-ul" style="font-size: 11px; opacity: 0.7;"></i>${groupTotalInCurrentScope} Sonuç</span>`;

        // 4. Kapsayıcı: Marka Adı 16px, Sahip Adı 14px yapıldı
        groupHeaderRow.innerHTML = `
            <td colspan="11" style="padding: 14px 16px; background-color: #f8fafc; border-bottom: 2px solid #e2e8f0;">
                <div class="group-title" style="display: flex; align-items: center; gap: 16px; font-family: system-ui, -apple-system, sans-serif;">
                    ${imageHtml}
                    <div style="display: flex; align-items: center; gap: 12px; flex-wrap: wrap; margin-bottom: 0;">
                        
                        <a href="#" class="edit-criteria-link" data-tmid="${tmMeta.id}" style="font-size: 16px; font-weight: 600; color: #0f172a; text-decoration: none; letter-spacing: -0.3px;">${headerName}</a>
                        
                        <span style="color: #cbd5e1; font-size: 14px;">|</span>
                        
                        <span style="font-size: 14px; font-weight: 500; color: #64748b; display: inline-flex; align-items: center; gap: 6px;" title="Marka Sahibi">
                            <i class="far fa-user" style="font-size: 12px;"></i>${tmMeta.ownerName || '-'}
                        </span>
                        
                        <span style="color: #cbd5e1; font-size: 14px;">|</span>
                        
                        ${portfolioLinkHtml}
                        ${niceClassesHtml}
                        ${resultsCountHtml}
                    </div>
                </div>
            </td>
        `;
        
        resultsTableBody.appendChild(groupHeaderRow);
        group.results.forEach(hit => { globalRowIndex++; resultsTableBody.appendChild(createResultRow(hit, globalRowIndex)); });
    });

    setTimeout(() => {
        document.querySelectorAll('.group-trademark-image[data-header-appno]').forEach(async (container) => {
            const appNo = container.dataset.headerAppno;
            if (appNo && appNo !== '-') {
                try { const imgUrl = await _getBrandImageByAppNo(appNo); if (imgUrl) { container.innerHTML = `<div class="tm-img-box tm-img-box-sm"><img src="${imgUrl}" class="group-header-img"></div>`; container.removeAttribute('data-header-appno'); } } catch (e) {}
            }
        });
    }, 100);
    attachEventListeners();
};

const updateFilterInfo = (resultCount) => {
    const info = document.getElementById('selectedTrademarkInfo');
    const filteredResultCount = document.getElementById('filteredResultCount');
    if (filteredResultCount) filteredResultCount.textContent = resultCount;
    if (selectedMonitoredTrademarkId && info) {
        const tm = monitoringTrademarks.find(tm => tm.id === selectedMonitoredTrademarkId);
        document.getElementById('selectedTrademarkName').textContent = `"${tm?.title || tm?.markName || 'Bilinmeyen'}"`;
        info.style.display = 'flex';
    } else if (info) info.style.display = 'none';
};

const initializePagination = () => { if (!pagination) pagination = new Pagination({ containerId: 'paginationContainer', itemsPerPage: 10, onPageChange: (page, itemsPerPage) => { renderCurrentPageOfResults(); tssSaveState(tssBuildStateFromUI({ page, itemsPerPage, totalResults: allSimilarResults.length })); } }); };
const initializeMonitoringPagination = () => { if (!monitoringPagination) monitoringPagination = new Pagination({ containerId: 'monitoringPaginationContainer', itemsPerPage: 5, onPageChange: () => renderMonitoringList() }); };
const updateMonitoringCount = () => {
    // Döngüye girmek yerine hazır gruplanmış verinin sayısını alıyoruz
    const ownerCount = cachedGroupedData ? Object.keys(cachedGroupedData).length : 0;
    document.getElementById('monitoringCount').textContent = `${ownerCount} Sahip (${filteredMonitoringTrademarks.length} Marka)`;
};

const updateOwnerBasedPagination = () => {
    const ownerCount = cachedGroupedData ? Object.keys(cachedGroupedData).length : 0;
    monitoringPagination.update(ownerCount);
    monitoringPagination.reset();
};

// 🔥 YENİ: Listede kalan markaların arama geçmişine göre butonları ayarlayan akıllı fonksiyon
const updateSearchButtonsState = () => {
    const startSearchBtn = document.getElementById('startSearchBtn');
    const researchBtn = document.getElementById('researchBtn');
    const btnGenerateReport = document.getElementById('btnGenerateReportAndNotifyGlobal');
    const bulletinSelect = document.getElementById('bulletinSelect');
    const infoMessageContainer = document.getElementById('infoMessageContainer');

    if (!bulletinSelect || !bulletinSelect.value || filteredMonitoringTrademarks.length === 0) {
        if (startSearchBtn) startSearchBtn.disabled = true;
        if (researchBtn) researchBtn.disabled = true;
        if (btnGenerateReport) btnGenerateReport.disabled = true;
        if (infoMessageContainer) infoMessageContainer.innerHTML = '';
        return;
    }

    if (bulletinSelect.value === MANUAL_COLLECTION_ID) {
        if (startSearchBtn) startSearchBtn.disabled = true;
        if (researchBtn) researchBtn.disabled = true;
        if (btnGenerateReport) btnGenerateReport.disabled = !allSimilarResults.some(r => r.isSimilar);
        return;
    }
    const hasOriginal = bulletinSelect.options[bulletinSelect.selectedIndex]?.dataset?.hasOriginalBulletin === 'true';
    const filteredIds = new Set(filteredMonitoringTrademarks.map(tm => tm.id));
    
    // Arayüzdeki (cache'deki) sonuçların içinde, ŞU AN FİLTRELENMİŞ markalara ait HİÇ sonuç var mı?
    const hasExistingResultsForFiltered = allSimilarResults.some(r => filteredIds.has(r.monitoredTrademarkId));

    if (hasExistingResultsForFiltered) {
        // En az 1 tanesi daha önce aranmış: Yeniden Ara aktif
        if (startSearchBtn) startSearchBtn.disabled = true;
        if (researchBtn) researchBtn.disabled = false;
        
        if (infoMessageContainer) infoMessageContainer.innerHTML = `<div class="info-message success"><strong>Bilgi:</strong> Listedeki markaların (en az birinin) sonuçları mevcut. Yeniden arama yapabilirsiniz.</div>`;
    } else {
        // Hiçbiri daha önce aranmamış: Aramayı Başlat aktif
        if (startSearchBtn) startSearchBtn.disabled = !hasOriginal;
        if (researchBtn) researchBtn.disabled = true;
        
        if (infoMessageContainer) infoMessageContainer.innerHTML = `<div class="info-message info"><strong>Bilgi:</strong> Listedeki markalar için henüz arama yapılmamış. Aramayı başlatabilirsiniz.</div>`;
    }

    // 🔥 ÇÖZÜM: Global Raporla butonu filtreden bağımsız olarak, 
    // genel sonuç listesinde (allSimilarResults) en az bir tane 'Benzer' varsa aktif kalmalıdır!
    // Böylece butona tıklandığında eklediğimiz 'warning' uyarısı sorunsuzca çalışabilir.
    const hasAnySimilarOverall = allSimilarResults.some(r => r.isSimilar);
    if (btnGenerateReport) btnGenerateReport.disabled = !hasAnySimilarOverall;
};

const applyMonitoringListFilters = () => {
    // 🔥 ÇÖZÜM: 'appNoSearch' yani başvuru numarası filtresini de diziye dahil ettik
    const [ownerFilter, niceFilter, brandFilter, appNoFilter] = [
        document.getElementById('ownerSearch')?.value || '', 
        document.getElementById('niceClassSearch')?.value || '', 
        document.getElementById('brandNameSearch')?.value || '',
        document.getElementById('appNoSearch')?.value || ''
    ].map(s => s.toLowerCase().trim());
    
    filteredMonitoringTrademarks = monitoringTrademarks.filter(data => {
        // 🚀 Her seferinde .toLowerCase() hesaplamak yerine peşin hesaplanmış özellikleri kullanır
        return (!ownerFilter || data._searchOwner.includes(ownerFilter)) && 
               (!niceFilter || data._searchNice.includes(niceFilter)) && 
               (!brandFilter || data._searchBrand.includes(brandFilter)) &&
               (!appNoFilter || (data._searchAppNo && data._searchAppNo.includes(appNoFilter)));
    });
    
    cachedGroupedData = null; 
    renderMonitoringList(); 
    updateMonitoringCount(); 
    updateOwnerBasedPagination(); 
    // Butonları mevcut listeye göre güncelle
    updateSearchButtonsState();
    
    if (pagination) { pagination.goToPage(1); renderCurrentPageOfResults(); }
};

// Supabase/PostgREST tek istekte varsayılan 1.000 satır döndürebilir.
// İZLEME LİSTESİNİN TAMAMI arama motoruna gitmeden önce küçük ve sıralı sayfalarda çekilir.
const fetchAllMonitoringRows = async (table, columns = '*') => {
    const pageSize = 500;
    const results = [];
    let offset = 0;
    for (let page = 0; page < 10000; page++) {
        const { data, error } = await supabase.from(table)
            .select(columns)
            .order('id', { ascending: true })
            .range(offset, offset + pageSize - 1);
        if (error) throw new Error(`${table} verilerinin ${page + 1}. sayfası yüklenemedi: ${error.message}`);
        if (!Array.isArray(data)) throw new Error(`${table} yanıtı geçersiz; eksik listeyle arama başlatılmayacak.`);
        results.push(...data);
        offset += data.length;
        if (data.length < pageSize) return results;
    }
    throw new Error(`${table} sayfalaması güvenlik sınırına ulaştı; eksik listeyle arama başlatılmayacak.`);
};

const loadInitialData = async () => {
    await loadSharedLayout({ activeMenuLink: 'trademark-similarity-search.html' });

    // Müvekkil eşleştirmesi de 1.000 kişi sınırına takılmamalı.
    allPersons = await fetchAllMonitoringRows('persons');
    await loadBulletinOptions();

    // İzlenen marka kayıtları artık TAMAMEN yükleniyor (2.150+ marka).
    const monitoringData = await fetchAllMonitoringRows('monitoring_trademarks', `
            id, ip_record_id, search_mark_name, brand_text_search, nice_class_search, criteria_version,
            ip_records (
                application_number, application_date,
                ip_record_trademark_details (brand_name, brand_image_url),
                ip_record_applicants (person_id),
                ip_record_classes (class_no)
            )
        `);

    const intlData = await fetchAllMonitoringRows('international_monitoring');
    console.info('[İzleme] İzlenen marka listesi eksiksiz yüklendi', {
        domestic: monitoringData.length, international: intlData.length
    });

    const ensureArray = (val) => {
        if (!val) return [];
        if (Array.isArray(val)) return val;
        if (typeof val === 'string') return val.split(',').map(s => s.trim()).filter(Boolean);
        return [val];
    };

    let tempTrademarks = [];

    // Yurtiçi Verileri Formatla ve Sepete At
    if (monitoringData) {
        const domesticList = monitoringData.map(d => {
            const ip = d.ip_records || {};
            const details = ip.ip_record_trademark_details ? (Array.isArray(ip.ip_record_trademark_details) ? ip.ip_record_trademark_details[0] : ip.ip_record_trademark_details) : {};
            const applicants = ip.ip_record_applicants || [];
            const classes = ip.ip_record_classes || [];

            const markName = details.brand_name || d.search_mark_name || 'Bilinmeyen Marka';
            let ownerName = 'Bilinmeyen Sahip';
            let ownerId = null;

            if (applicants.length > 0 && applicants[0].person_id) {
                const foundPerson = allPersons.find(p => p.id === applicants[0].person_id);
                if (foundPerson) { ownerName = foundPerson.name; ownerId = foundPerson.id; }
            }
            if (!ownerId) ownerId = `owner_${ownerName.toLowerCase().replace(/[^a-z0-9]/gi, '').substring(0, 20)}`;

            const niceClassesArray = classes.map(c => String(c.class_no));

            const tmData = {
                id: d.id, title: markName, markName: markName, 
                searchMarkName: d.search_mark_name || '', 
                applicationNo: ip.application_number || "-", applicationNumber: ip.application_number || "-",
                applicationDate: ip.application_date, ipRecordId: d.ip_record_id, ownerName: ownerName,
                brandTextSearch: ensureArray(d.brand_text_search), niceClassSearch: ensureArray(d.nice_class_search),
                niceClasses: niceClassesArray, criteriaVersion: Number(d.criteria_version || 1), imagePath: details.brand_image_url || '', 
                applicants: [{ name: ownerName }],
                type: 'domestic' // Tür belirteci
            };
            
            tmData.ownerInfo = { key: ownerId, id: ownerId, name: ownerName };
            tmData._searchOwner = ownerName.toLowerCase();
            tmData._searchNice = niceClassesArray.join(', ');
            tmData._searchBrand = markName.toLowerCase();
            tmData._searchAppNo = String(tmData.applicationNo).toLowerCase();
            
            return tmData;
        });
        tempTrademarks.push(...domesticList);
    }

    // 🔥 YENİ: Yurtdışı Verileri Formatla ve Sepete At
    if (intlData) {
        const intlList = intlData.map(d => {
            const markName = d.mark_name || 'Bilinmeyen Marka';
            const ownerName = d.applicant_name || 'Bilinmeyen Sahip';
            
            // Eğer sahip DB'de varsa ID'sini bağla, yoksa sanal ID üret
            const foundPerson = allPersons.find(p => p.name && p.name.toLowerCase() === ownerName.toLowerCase());
            const ownerId = foundPerson ? foundPerson.id : `owner_${ownerName.toLowerCase().replace(/[^a-z0-9]/gi, '').substring(0, 20)}`;

            const niceClassesArray = ensureArray(d.nice_classes).map(String);

            const tmData = {
                id: d.id, 
                title: markName, 
                markName: markName, 
                searchMarkName: markName, 
                applicationNo: d.application_no || "-", 
                applicationNumber: d.application_no || "-",
                applicationDate: null, 
                ipRecordId: null, // Yurtdışında şimdilik bağımsız
                ownerName: ownerName,
                brandTextSearch: [], 
                niceClassSearch: [],
                niceClasses: niceClassesArray,
                criteriaVersion: 1,
                imagePath: d.image_path || '', 
                applicants: [{ name: ownerName }],
                type: 'international' // Tür belirteci
            };
            
            tmData.ownerInfo = { key: ownerId, id: ownerId, name: ownerName };
            tmData._searchOwner = ownerName.toLowerCase();
            tmData._searchNice = niceClassesArray.join(', ');
            tmData._searchBrand = markName.toLowerCase();
            tmData._searchAppNo = String(tmData.applicationNo).toLowerCase();
            
            return tmData;
        });
        tempTrademarks.push(...intlList);
    }

    // İkisini birleştirdiğimiz ana listeyi sisteme tanıtıyoruz
    monitoringTrademarks = tempTrademarks;
    filteredMonitoringTrademarks = [...monitoringTrademarks];
    
    initializeMonitoringPagination(); 
    cachedGroupedData = null; 
    renderMonitoringList(); 
    updateMonitoringCount(); 
    updateOwnerBasedPagination();
    
    const bs = document.getElementById('bulletinSelect');
    if (bs?.value) { 
        const bNo = String(bs.value).split('_')[0]; 
        if (bNo) { await refreshTriggeredStatus(bNo); renderMonitoringList(); } 
    }
};

const loadBulletinOptions = async () => {
    const bulletinSelect = document.getElementById('bulletinSelect');
    bulletinSelect.innerHTML = '<option value="">Bülten seçin...</option>';
    
    // Sadece Sistemde Kayıtlı (Yüklenmiş) Bültenleri Çekiyoruz
    const { data: registeredData } = await supabase.from('trademark_bulletins').select('*').order('bulletin_no', { ascending: false });
    
    if (registeredData) {
        registeredData.forEach(data => {
            const bulletinKey = `${data.bulletin_no}_${(data.bulletin_date || '').replace(/\D/g, '')}`;
            const option = document.createElement('option');
            option.value = bulletinKey; 
            option.dataset.hasOriginalBulletin = 'true'; 
            option.textContent = `${data.bulletin_no} - ${data.bulletin_date || ''}`;
            bulletinSelect.appendChild(option);
        });
    }
};

// Supabase'e kaydedilmiş uzman görüşlerini farklı veri biçimlerinde de aynı göster.
const normalizeExpertChance = (value) => {
    if (value === null || value === undefined) return '';
    const raw = String(value).trim();
    if (!raw || raw.toLowerCase() === 'null') return '';
    const number = raw.replace(/^%/, '').trim().replace(',', '.');
    return /^\d+(?:\.\d+)?$/.test(number) ? `%${number}` : raw;
};
const normalizeExpertNote = (value) => (value === null || value === undefined) ? '' : String(value);
const escapeExpertHtml = (value) => String(value ?? '').replace(/[&<>"']/g, ch => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
}[ch]));

const BULLETIN_RECORD_COLUMNS = 'id, application_number, application_date, brand_name, nice_classes, holders, image_url, bulletin_id';
const MONITORING_RESULT_COLUMNS = 'id, bulletin_record_id, monitored_trademark_id, monitoring_type, similarity_score, is_similar, success_chance, note, source';

const resolveHitScope = (hit) => {
    if (hit.monitoringType === 'international' || hit.monitoringType === 'domestic') {
        return hit.monitoringType;
    }
    const tm = monitoringTrademarks.find(t => String(t.id) === String(hit.monitoredTrademarkId));
    if (tm?.type === 'international') return 'international';
    if (tm?.type === 'domestic') return 'domestic';
    return hit.bulletinId ? 'domestic' : 'international';
};

const toStoredMonitoringResult = (row, bulletinRecord) => ({
    id: row.id,
    objectID: row.id,
    monitoredTrademarkId: row.monitored_trademark_id,
    monitoringType: row.monitoring_type || null,
    markName: bulletinRecord.brand_name,
    applicationNo: bulletinRecord.application_number,
    applicationDate: bulletinRecord.application_date,
    niceClasses: Array.isArray(bulletinRecord.nice_classes) ? bulletinRecord.nice_classes.join(', ') : bulletinRecord.nice_classes,
    similarityScore: row.similarity_score,
    holders: bulletinRecord.holders,
    imagePath: bulletinRecord.image_url,
    bulletinId: bulletinRecord.bulletin_id,
    bulletinRecordId: bulletinRecord.id,
    manualSourceLabel: bulletinRecord.manual_source_label,
    isSimilar: row.is_similar === true,
    bs: normalizeExpertChance(row.success_chance),
    note: normalizeExpertNote(row.note),
    source: row.source || 'cache'
});

async function readBulletinMatchGroup(records, isActive) {
    const recordsById = new Map(records.map(record => [String(record.id), record]));
    const ids = records.map(record => record.id);
    const results = [];
    let pageSize = 4000;
    while (isActive()) {
        const offset = results.length;
        const { data, error } = await supabase.from('monitoring_trademark_records')
            .select(MONITORING_RESULT_COLUMNS).in('bulletin_record_id', ids)
            .order('bulletin_record_id').order('id').range(offset, offset + pageSize - 1);
        if (!isActive()) break;
        if (error) {
            if (pageSize > 500 && (error.code === '57014' || /statement timeout/i.test(error.message || ''))) {
                pageSize = 500;
                continue;
            }
            throw error;
        }
        if (!data.length) break;
        for (const row of data) {
            results.push(toStoredMonitoringResult(row, recordsById.get(String(row.bulletin_record_id))));
        }
    }
    return results;
}

async function readBulletinCache(bulletinNo, isActive, results) {
    const bulletinKeys = [String(bulletinNo), `bulletin_main_${bulletinNo}`];
    for (const bulletinKey of bulletinKeys) {
        let afterRecordId = null;
        while (isActive()) {
            let query = supabase.from('trademark_bulletin_records')
                .select(BULLETIN_RECORD_COLUMNS)
                .eq('bulletin_id', bulletinKey).order('id').limit(1000);
            if (afterRecordId !== null) query = query.gt('id', afterRecordId);
            const { data: records, error } = await query;
            if (!isActive()) return;
            if (error) throw error;
            if (!records.length) break;

            // URL boyutunu sınırlamak için her istekte en fazla 80 kayıt kimliği gönder.
            // Dört bağımsız grup aynı anda okunur ve bülten sırasıyla birleştirilir.
            for (let start = 0; start < records.length; start += 320) {
                if (!isActive()) return;
                const pending = [];
                const end = Math.min(start + 320, records.length);
                for (let i = start; i < end; i += 80) {
                    pending.push(readBulletinMatchGroup(records.slice(i, Math.min(i + 80, end)), isActive));
                }
                const groups = await Promise.all(pending);
                if (!isActive()) return;
                for (const group of groups) {
                    for (const row of group) results.push(row);
                }
                if (results.length && typeof SimpleLoading !== 'undefined') {
                    SimpleLoading.update('Veriler Yükleniyor...', `${results.length.toLocaleString('tr-TR')} sonuç yüklendi.`);
                }
            }
            afterRecordId = records.at(-1).id;
        }
    }
}

async function readManualCache(isActive, results) {
    let afterId = null;
    while (isActive()) {
        let query = supabase.from('monitoring_trademark_records')
            .select(`${MONITORING_RESULT_COLUMNS}, trademark_bulletin_records!inner(${BULLETIN_RECORD_COLUMNS}, manual_source_label)`)
            .eq('source', 'manual').order('id').limit(500);
        if (afterId !== null) query = query.gt('id', afterId);
        const { data, error } = await query;
        if (!isActive()) return;
        if (error) throw error;
        if (!data.length) break;
        for (const row of data) {
            const record = Array.isArray(row.trademark_bulletin_records)
                ? row.trademark_bulletin_records[0] : row.trademark_bulletin_records;
            if (record) results.push(toStoredMonitoringResult(row, record));
        }
        afterId = data.at(-1).id;
    }
}

// Kullanıcı bülteni değiştirirse eski sorgunun sonuçları ekrana yazılmaz.
const loadDataFromCache = async (realBulletinId, isActive = () => true) => {
    const noRecordsMessage = document.getElementById('noRecordsMessage');
    const infoMessageContainer = document.getElementById('infoMessageContainer');

    try {
        const cachedResults = [];
        if (realBulletinId === MANUAL_COLLECTION_ID) {
            await readManualCache(isActive, cachedResults);
        } else {
            await readBulletinCache(realBulletinId, isActive, cachedResults);
        }
        if (!isActive()) return false;
        allSimilarResults = cachedResults;
        
        if (infoMessageContainer) {
            infoMessageContainer.innerHTML = cachedResults.length > 0 
                ? `<div class="info-message success">Listedeki markalarınız için ${cachedResults.length.toLocaleString('tr-TR')} adet sonuç yüklendi.</div>` 
                : '';
        }
        
        if (noRecordsMessage) noRecordsMessage.style.display = cachedResults.length > 0 ? 'none' : 'block';
        
        await groupAndSortResults();
        
        if (pagination) {
            pagination.update(allSimilarResults.length);
            pagination.goToPage(1); 
        }
        
        renderCurrentPageOfResults();
        return true;
    } catch (error) {
        if (isActive()) console.error('Bülten sonuçları yüklenemedi:', error);
        throw error; // Hata, çağıran ekranda da görünmeli; boş sonuç gibi gösterilmemeli.
    }
};

let bulletinCacheRequestSerial = 0;
const checkCacheAndToggleButtonStates = async () => {
    const bulletinSelect = document.getElementById('bulletinSelect');
    if (!bulletinSelect) return;
    const bulletinKey = bulletinSelect.value;
    const requestSerial = ++bulletinCacheRequestSerial;
    const isActive = () => requestSerial === bulletinCacheRequestSerial && bulletinSelect.value === bulletinKey;
    const isManualList = bulletinKey === MANUAL_COLLECTION_ID;
    const realBulletinId = isManualList ? MANUAL_COLLECTION_ID : (bulletinKey ? String(bulletinKey).split('_')[0] : null);

    const startSearchBtn = document.getElementById('startSearchBtn');
    const researchBtn = document.getElementById('researchBtn');
    const btnGenerateReportAndNotifyGlobal = document.getElementById('btnGenerateReportAndNotifyGlobal');
    const infoMessageContainer = document.getElementById('infoMessageContainer');

    // Bülten seçilmediğinde sonuçları temizle ve önceki sorguların çıktısını geçersiz kıl.
    if (!bulletinKey || (!isManualList && filteredMonitoringTrademarks.length === 0)) {
        taskTriggeredStatus.clear();
        notificationStatus.clear();
        allSimilarResults = [];
        if (pagination) pagination.update(0);
        renderCurrentPageOfResults();
        renderMonitoringList();
        if (startSearchBtn) startSearchBtn.disabled = true;
        if (researchBtn) researchBtn.disabled = true;
        if (btnGenerateReportAndNotifyGlobal) btnGenerateReportAndNotifyGlobal.disabled = true;
        if (infoMessageContainer) infoMessageContainer.innerHTML = '';
        if (typeof SimpleLoading !== 'undefined') SimpleLoading.hide();
        return;
    }

    // GÖSTERGEYİ geciken görev/mail sorgularını BEKLEMEDEN aç.
    if (typeof SimpleLoading !== 'undefined') {
        SimpleLoading.show('Veriler Yükleniyor...', `${realBulletinId}. bültene ait kayıtlar kontrol ediliyor...`);
    }
    if (startSearchBtn) startSearchBtn.disabled = true;
    if (researchBtn) researchBtn.disabled = true;
    if (btnGenerateReportAndNotifyGlobal) btnGenerateReportAndNotifyGlobal.disabled = true;

    try {
        await loadDataFromCache(realBulletinId, isActive);
        if (!isActive()) return;
        updateSearchButtonsState();

        // Bu iki sorgu, sonuçları görmeyi geciktirmemeli.
        if (typeof SimpleLoading !== 'undefined') SimpleLoading.hide();
        if (!isManualList) {
            await Promise.all([
                refreshTriggeredStatus(realBulletinId, isActive),
                refreshNotificationStatus(realBulletinId, isActive)
            ]);
        } else {
            taskTriggeredStatus.clear();
            notificationStatus.clear();
        }
        if (isActive()) renderMonitoringList();
    } catch (error) {
        if (!isActive()) return;
        console.error('[İzleme] Kayıtlı bülten sonuçları yüklenemedi:', error);
        allSimilarResults = [];
        if (pagination) pagination.update(0);
        renderCurrentPageOfResults();
        if (infoMessageContainer) {
            infoMessageContainer.innerHTML = '';
            const message = document.createElement('div');
            message.className = 'info-message error';
            message.textContent = `Bülten sonuçları yüklenemedi: ${error.message || String(error)}. Kayıtlar silinmedi; bülteni yeniden seçerek deneyebilirsiniz.`;
            infoMessageContainer.appendChild(message);
        }
    } finally {
        // Yeni bültenin göstergesini eski sorgu kapatmasın.
        if (isActive() && typeof SimpleLoading !== 'undefined') SimpleLoading.hide();
    }
};

const performSearch = async () => {
    const bulletinSelect = document.getElementById('bulletinSelect');
    const startSearchBtn = document.getElementById('startSearchBtn');
    const researchBtn = document.getElementById('researchBtn');
    const btnGenerateReportAndNotifyGlobal = document.getElementById('btnGenerateReportAndNotifyGlobal');
    const noRecordsMessage = document.getElementById('noRecordsMessage');
    const infoMessageContainer = document.getElementById('infoMessageContainer');
    const resultsTableBody = document.getElementById('resultsTableBody');

    const bulletinKey = bulletinSelect.value;
    if (bulletinKey === MANUAL_COLLECTION_ID) return checkCacheAndToggleButtonStates();
    if (!bulletinKey || filteredMonitoringTrademarks.length === 0) return;
    
    if (typeof SimpleLoading !== 'undefined') {
        SimpleLoading.show('Arama başlatılıyor...', 'Lütfen bekleyin...');
        setTimeout(() => {
            const loadingContent = document.querySelector('.simple-loading-content');
            if (loadingContent) {
                loadingContent.style.top = '80px';
                loadingContent.style.right = '20px';
                loadingContent.style.left = 'auto';
                loadingContent.style.transform = 'none';
            }
        }, 100);
    }

    if (noRecordsMessage) noRecordsMessage.style.display = 'none';
    infoMessageContainer.innerHTML = '';
    resultsTableBody.innerHTML = '';
    allSimilarResults = [];
    
    console.info('[İzleme] Taramaya gönderilecek marka sayısı:', filteredMonitoringTrademarks.length);
    const monitoredMarksPayload = filteredMonitoringTrademarks.map(tm => {
        let appDate = tm.ipRecord?.applicationDate || tm.applicationDate || null;
        let formattedDate = null;
        if (appDate) {
            if (typeof appDate === 'object' && typeof appDate.toDate === 'function') {
                formattedDate = appDate.toDate().toISOString(); 
            } else if (appDate instanceof Date) {
                formattedDate = appDate.toISOString(); 
            } else {
                formattedDate = String(appDate); 
            }
        }

        return {
            id: tm.id,
            applicationNo: tm.applicationNo || tm.applicationNumber || '', // 🔥 YENİ: Log için başvuru no'yu geçici olarak sepete ekledik
            markName: (tm.title || tm.markName || '').trim() || 'BELİRSİZ_MARKA',
            searchMarkName: tm.searchMarkName || '', 
            brandTextSearch: tm.brandTextSearch || [], 
            niceClassSearch: tm.niceClassSearch || [],
            // Orijinal Nice sınıfları Edge Function'a açıkça gönderilir. Böylece 32 -> 43 gibi ilişkili sınıf havuzu kaybolmaz.
            niceClasses: tm.niceClasses || [],
            goodsAndServicesByClass: tm.goodsAndServicesByClass || [],
            criteriaVersion: Number(tm.criteriaVersion || 1),
            applicationDate: formattedDate 
        };
    });

    try {
        const onProgress = (pd) => {
            if (pd.status === 'downloading') {
                 if (typeof SimpleLoading !== 'undefined') SimpleLoading.update(`Sonuçlar Hazırlanıyor...`, pd.message || '');
            } else {
                 if (typeof SimpleLoading !== 'undefined') SimpleLoading.update(`Bülten Taranıyor... %${pd.progress || 0}`, `Tespit Edilen Benzerlik: ${pd.currentResults || 0} adet`);
            }
        };

        // 1. Arama Motorunu Çalıştır (Edge Function sonuçları bulur ve asıl tabloya kaydeder)
        await runTrademarkSearch(monitoredMarksPayload, bulletinKey, onProgress);
        
        // 🔥 ÇÖZÜM 2: Supabase'in on binlerce satırı veritabanına indekslemesi için kısa bir nefes (1.5 sn) veriyoruz.
        if (typeof SimpleLoading !== 'undefined') {
            SimpleLoading.update('Veriler Derleniyor...', 'Sonuçlar ekrana aktarılıyor, lütfen bekleyin...');
        }
        await new Promise(resolve => setTimeout(resolve, 1500));
        
        // 2. İşlem bitince verileri doğrudan "Gerçek" ID'leriyle tablodan çekip ekrana bas!
        const realBulletinId = String(bulletinKey).split('_')[0];
        const loaded = await loadDataFromCache(realBulletinId, () => bulletinSelect.value === bulletinKey);
        if (!loaded) return;

        // 🔥 2. YENİ KURAL: Eğer RAM'de yedeklenmiş eski tercihler varsa, bunları yeni sonuçlara uygula
        if (window._tempSearchBackup && window._tempSearchBackup.size > 0) {
            if (typeof SimpleLoading !== 'undefined') {
                SimpleLoading.update('Kayıtlar Kurtarılıyor...', 'Önceki işaretlemeleriniz ve notlarınız geri getiriliyor...');
            }

            const updatesToPush = [];
            
            // Yeni gelen sonuçların üzerinde dön ve hafızadaki (backup) ID'ler ile eşleşen var mı kontrol et
            allSimilarResults.forEach(r => {
                if (window._tempSearchBackup.has(r.id)) {
                    const backup = window._tempSearchBackup.get(r.id);
                    
                    // Arayüzdeki (RAM) listeyi anında güncelle
                    r.isSimilar = backup.isSimilar;
                    r.bs = backup.bs;
                    r.note = backup.note;
                    
                    // DB'ye toplu güncelleme (update) için pakete ekle
                    updatesToPush.push({
                        id: r.id,
                        is_similar: backup.isSimilar,
                        success_chance: backup.bs,
                        note: backup.note
                    });
                }
            });

            // Eşleşen kayıtları Veritabanında (Supabase) güncelle
            if (updatesToPush.length > 0) {
                // Hızlı işlem için 50'şerli asenkron paketler halinde yolluyoruz
                for (let i = 0; i < updatesToPush.length; i += 50) {
                    const chunk = updatesToPush.slice(i, i + 50);
                    const updatePromises = chunk.map(u => 
                        supabase.from('monitoring_trademark_records')
                            .update({ 
                                is_similar: u.is_similar, 
                                success_chance: u.success_chance, 
                                note: u.note 
                            })
                            .eq('id', u.id)
                    );
                    await Promise.all(updatePromises);
                }
            }
            
            // İşlem bitti, hafızayı temizle
            window._tempSearchBackup.clear(); 
            
            // Ekranı yeni güncellenmiş (kurtarılmış) notlarla birlikte yeniden çiz
            renderCurrentPageOfResults();
        }

    } catch (error) {
        console.error("Arama hatası:", error);
        infoMessageContainer.innerHTML = `<div class="info-message error"><strong>Hata:</strong> ${error.message}</div>`;
    } finally {
        if (typeof SimpleLoading !== 'undefined') SimpleLoading.hide();
        
    // Sonuç ekranını akıllı buton fonksiyonuna devrettik
        updateSearchButtonsState();
        
        if (allSimilarResults.length > 0 && noRecordsMessage) {
            noRecordsMessage.style.display = 'none';
        } else if (allSimilarResults.length === 0 && noRecordsMessage) {
            noRecordsMessage.textContent = 'Arama sonucu bulunamadı.';
            noRecordsMessage.style.display = 'block';
        }
    }
};

const performResearch = async () => {
    const bulletinKey = document.getElementById('bulletinSelect').value;
    if (!bulletinKey) return;
    
    if (bulletinKey === MANUAL_COLLECTION_ID) {
        showNotification('Yurtdışı/Serbest liste üzerinde yeniden otomatik arama yapılamaz.', 'warning');
        return;
    }

    // 🔥 1. YENİ KURAL: Silmeden önce kullanıcı tercihlerini RAM'de (Hafızada) yedekle
    window._tempSearchBackup = new Map();
    if (allSimilarResults && allSimilarResults.length > 0) {
        allSimilarResults.forEach(r => {
            // Eğer "Benzer" seçilmişse VEYA Başarı Şansı (bs) girilmişse VEYA Not girilmişse yedekle
            if (r.isSimilar || (r.bs && r.bs !== '') || (r.note && r.note !== '')) {
                window._tempSearchBackup.set(r.id, { 
                    isSimilar: r.isSimilar, 
                    bs: r.bs, 
                    note: r.note 
                });
            }
        });
    }

    if (typeof SimpleLoading !== 'undefined') {
        SimpleLoading.show('Hazırlanıyor...', 'Veritabanındaki eski sonuçlar tamamen temizleniyor...');
    }
    
    // Yeniden arama eski eşleşmeleri/uzman notlarını ÖNCE silmez.
    // Edge Function id üzerinde upsert yapar; eski kriter sürümleri zaten sonuç ekranında filtrelenir.
    // Başarısız aramada önceki değerlendirmeler veritabanında korunur.
    console.info('[İzleme] Güvenli yeniden arama: mevcut kayıtlar silinmeden güncelleniyor.');

    await performSearch(); // Silme yapılmaz; idempotent upsert
};

const groupAndSortResults = async () => {
    if (!allSimilarResults || allSimilarResults.length === 0) return;
    const uniqueMap = new Map();
    const expertRank = (result) =>
        (normalizeExpertNote(result.note).trim() ? 4 : 0) +
        (normalizeExpertChance(result.bs) ? 2 : 0) +
        (result.isSimilar === true ? 1 : 0);
    allSimilarResults.forEach(result => {
        const uniqueKey = result.source === 'manual' && document.getElementById('bulletinSelect')?.value === MANUAL_COLLECTION_ID
            ? 'manual:' + result.id : `${String(result.monitoredTrademarkId)}_${String(result.applicationNo || result.objectID || 'unknown').trim().toUpperCase()}`;
        if (!uniqueMap.has(uniqueKey)) {
            uniqueMap.set(uniqueKey, { ...result, bs: normalizeExpertChance(result.bs), note: normalizeExpertNote(result.note) });
        } else {
            let existing = uniqueMap.get(uniqueKey);
            // Aynı marka için birden çok sonuç kaydı varsa uzman değerlendirmesi
            // kaydedilen ASIL satırı temel al. Aksi halde doğru not görünse bile
            // yeni değişiklik boş olan başka kayıt kimliğine yazılabiliyor.
            if (expertRank(result) > expertRank(existing)) {
                const previous = existing;
                existing = { ...result, bs: normalizeExpertChance(result.bs), note: normalizeExpertNote(result.note) };
                uniqueMap.set(uniqueKey, existing);
                if (!existing.bs) existing.bs = normalizeExpertChance(previous.bs);
                if (!existing.note) existing.note = normalizeExpertNote(previous.note);
                if (previous.isSimilar === true) existing.isSimilar = true;
                if ((previous.similarityScore || 0) > (existing.similarityScore || 0)) existing.similarityScore = previous.similarityScore;
                existing.niceClasses = [...new Set([
                    ...String(existing.niceClasses || '').split(/[,\s]+/).filter(Boolean),
                    ...String(previous.niceClasses || '').split(/[,\s]+/).filter(Boolean)
                ])].join(', ');
            } else {
                if (result.isSimilar === true) existing.isSimilar = true;
                if (!existing.bs && result.bs) existing.bs = normalizeExpertChance(result.bs);
                if (!existing.note && result.note) existing.note = normalizeExpertNote(result.note);
                if ((result.similarityScore || 0) > (existing.similarityScore || 0)) existing.similarityScore = result.similarityScore;
                const c1 = String(existing.niceClasses || '').split(/[,\s]+/).filter(Boolean);
                const c2 = String(result.niceClasses || '').split(/[,\s]+/).filter(Boolean);
                existing.niceClasses = [...new Set([...c1, ...c2])].join(', ');
            }
        }
    });
    allSimilarResults = Array.from(uniqueMap.values());
    const groupedByTrademark = allSimilarResults.reduce((acc, result) => {
        const id = String(result.monitoredTrademarkId || 'unknown'); 
        if (!acc[id]) acc[id] = []; acc[id].push(result); return acc;
    }, {});
    const sortDataMap = new Map();
    Object.keys(groupedByTrademark).forEach(id => {
        const tm = monitoringTrademarks.find(t => String(t.id) === String(id));
        sortDataMap.set(id, { ownerName: tm ? (_getOwnerKey(tm.ipRecord || null, tm, allPersons).name.toLowerCase()) : 'zzzzzzzz', markName: (tm?.title || tm?.markName || '').toLowerCase() });
    });
    const sortedIds = Object.keys(groupedByTrademark).sort((idA, idB) => {
        const dA = sortDataMap.get(idA); const dB = sortDataMap.get(idB);
        const ownerComp = dA.ownerName.localeCompare(dB.ownerName, 'tr-TR');
        return ownerComp !== 0 ? ownerComp : dA.markName.localeCompare(dB.markName, 'tr-TR');
    });
    allSimilarResults = sortedIds.flatMap(id => groupedByTrademark[id].sort((a, b) => (b.similarityScore || 0) - (a.similarityScore || 0)));
};

const handleSimilarityToggle = async (event) => {
    // 🔥 DÜZELTME 1: İkona veya metne tıklanırsa da butonun kendisini garantili bulur
    const btn = event.currentTarget || event.target.closest('.action-btn');
    const { resultId } = btn.dataset;
    
    // 🔥 DÜZELTME 2: Tip uyuşmazlığına (Int vs String) karşı tam garanti için String() kullanıyoruz
    const currentHit = allSimilarResults.find(r => String(r.objectID) === String(resultId) || String(r.id) === String(resultId));
    if (!currentHit) return;

    btn.disabled = true;
    btn.style.opacity = '0.6';
    btn.innerHTML = '<i class="fas fa-spinner fa-spin"></i>';

    const oldStatus = currentHit.isSimilar;
    const newStatus = oldStatus === false ? true : false;
    
    // 🚀 ÇÖZÜM (OPTIMISTIC UPDATE): DB'yi beklemeden RAM'i ANINDA güncelliyoruz!
    currentHit.isSimilar = newStatus;

    try {
        const { error } = await supabase
            .from('monitoring_trademark_records')
            .update({ is_similar: newStatus })
            .eq('id', resultId);
        
        if (!error) {
            btn.textContent = newStatus ? 'Benzer' : 'Benzemez';
            btn.className = `action-btn ${newStatus ? 'similar' : 'not-similar'}`;
        } else {
            // Hata olursa RAM'i eski haline döndür
            currentHit.isSimilar = oldStatus;
            btn.textContent = oldStatus ? 'Benzer' : 'Benzemez';
            console.error("Güncelleme hatası:", error);
            showNotification('Durum güncellenemedi', 'error');
        }
    } finally {
        btn.disabled = false;
        btn.style.opacity = '1';
    }
};

const handleBsChange = async (event) => {
    const { resultId } = event.target.dataset;
    const bsVal = event.target.value;
    
    const hit = allSimilarResults.find(r => String(r.objectID) === String(resultId) || String(r.id) === String(resultId));
    let oldBs = '';

    // 🚀 ÇÖZÜM (OPTIMISTIC UPDATE): Kullanıcı seçer seçmez RAM dizisini anında güncelle
    if (hit) {
        oldBs = hit.bs;
        hit.bs = bsVal;
    }
    
    const { error } = await supabase.from('monitoring_trademark_records').update({ success_chance: bsVal }).eq('id', resultId);
    
    if (error) {
        if (hit) hit.bs = oldBs; // Hata varsa RAM'i geri al
        event.target.value = normalizeExpertChance(oldBs);
        console.error("BS güncellenemedi:", error);
        showNotification('Başarı şansı güncellenemedi', 'error');
    }
};

// NOT YÖNETİMİ — kayıtlı notlar kırpılmadan korunur; tabloda yalnızca kısa özet gösterilir.
const renderNotePreview = (note) => {
    const full = normalizeExpertNote(note);
    const summary = full.replace(/\s+/g, ' ').trim();
    const hasNote = Boolean(summary);
    const preview = summary.length > 90 ? `${summary.slice(0, 89)}…` : summary;
    return `<button type="button" class="note-preview-button ${hasNote ? 'has-note' : 'is-empty'}" title="${hasNote ? 'Notu görüntüle / düzenle' : 'Not ekle'}" aria-label="${hasNote ? 'Kaydedilmiş notu görüntüle veya düzenle' : 'Bu marka için not ekle'}">
        <span class="note-preview-icon" aria-hidden="true"><i class="${hasNote ? 'far fa-file-alt' : 'fas fa-plus'}"></i></span>
        <span class="note-preview-body">${hasNote ? `<span class="note-preview-text">${escapeExpertHtml(preview)}</span><span class="note-preview-hint">Notu aç</span>` : '<span class="note-preview-empty">Not ekle</span>'}</span>
    </button>`;
};

let activeNoteEditor = null;
let noteEditorRestoreFocus = null;
let noteEditorPreviousScroll = '';
let noteEditorSaving = false;

const setNoteEditorMessage = (message = '', isError = false) => {
    const el = document.getElementById('noteEditorMessage');
    if (!el) return;
    el.textContent = message;
    el.classList.toggle('is-error', isError);
};

const closeNoteEditor = () => {
    const modal = document.getElementById('noteModal');
    if (!modal || !modal.classList.contains('show')) return;
    // Hem Bootstrap hem ortak CSS kurallarından bağımsız olarak gizle.
    modal.classList.remove('show');
    modal.style.display = 'none';
    modal.setAttribute('aria-hidden', 'true');
    document.body.style.overflow = noteEditorPreviousScroll;
    activeNoteEditor = null;
    const focusTarget = noteEditorRestoreFocus;
    noteEditorRestoreFocus = null;
    if (focusTarget && focusTarget.isConnected && typeof focusTarget.focus === 'function') focusTarget.focus();
};

const saveNoteEditor = async () => {
    if (noteEditorSaving || !activeNoteEditor) return;
    const { resultId, noteCell } = activeNoteEditor;
    const input = document.getElementById('noteInputModal');
    const saveBtn = document.getElementById('saveNoteBtn');
    if (!input || !saveBtn) return;
    const nextNote = input.value;
    const originalButtonHtml = saveBtn.innerHTML;
    noteEditorSaving = true;
    saveBtn.disabled = true;
    saveBtn.innerHTML = '<i class="fas fa-spinner fa-spin" aria-hidden="true"></i> Kaydediliyor...';
    setNoteEditorMessage('Not kaydediliyor...');
    try {
        // .select ile etkilenmiş satırı kontrol et: RLS nedeniyle sessiz başarısızlık olmasın.
        const { data, error } = await supabase.from('monitoring_trademark_records')
            .update({ note: nextNote }).eq('id', resultId).select('id, note');
        if (error) throw error;
        if (!Array.isArray(data) || data.length !== 1) {
            throw new Error('Not kaydı doğrulanamadı. Erişim yetkisini veya ilgili kayıt kimliğini kontrol edin.');
        }
        const savedNote = normalizeExpertNote(data[0].note);
        const hit = allSimilarResults.find(r => String(r.objectID) === String(resultId) || String(r.id) === String(resultId));
        if (hit) hit.note = savedNote;
        // Satır o sırada hâlâ görünürse önizlemeyi anında güncelle.
        if (noteCell && noteCell.isConnected) noteCell.innerHTML = renderNotePreview(savedNote);
        setNoteEditorMessage();
        closeNoteEditor();
        showNotification('Değerlendirme notu kaydedildi.', 'success');
    } catch (error) {
        console.error('Marka izleme notu kaydedilemedi:', error);
        setNoteEditorMessage(`Not kaydedilemedi: ${error.message || String(error)}`, true);
        // Hata durumunda kullanıcı metni kaybetmez; modal açık kalır.
    } finally {
        noteEditorSaving = false;
        saveBtn.disabled = false;
        saveBtn.innerHTML = originalButtonHtml;
    }
};

const initializeNoteEditor = () => {
    const modal = document.getElementById('noteModal');
    if (!modal || modal.dataset.ipgateNoteEditor === 'ready') return;
    modal.dataset.ipgateNoteEditor = 'ready';
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-modal', 'true');
    modal.setAttribute('aria-hidden', 'true');
    modal.setAttribute('aria-labelledby', 'noteEditorTitle');
    modal.style.display = 'none';
    // Eski geniş modalın HTML'si, sadece JS dosyası değiştirilerek güncellenir.
    modal.innerHTML = `
        <div class="modal-dialog note-editor-dialog" role="document">
            <div class="modal-content note-editor-panel">
                <div class="note-editor-header">
                    <div class="note-editor-heading">
                        <div class="note-editor-heading-icon"><i class="far fa-edit" aria-hidden="true"></i></div>
                        <div><div class="note-editor-eyebrow">MARKA BÜLTEN İZLEME</div><h3 id="noteEditorTitle">Değerlendirme notu</h3></div>
                    </div>
                    <button id="closeNoteModal" type="button" class="note-editor-close" aria-label="Not penceresini kapat" title="Kapat"><i class="fas fa-times" aria-hidden="true"></i></button>
                </div>
                <div class="note-editor-main">
                    <div class="note-editor-record">
                        <div class="note-editor-record-info"><span class="note-editor-kicker">İLGİLİ MARKA</span><strong id="noteEditorMark">—</strong></div>
                        <div class="note-editor-record-info"><span class="note-editor-kicker">BAŞVURU NO</span><strong id="noteEditorApplication">—</strong></div>
                    </div>
                    <label class="note-editor-label" for="noteInputModal">Uzman değerlendirmesi</label>
                    <textarea id="noteInputModal" class="form-control note-editor-textarea" rows="8" placeholder="Benzerlik değerlendirmesi, örtüşen mal ve hizmetler, itiraz gerekçeleri veya önerilen aksiyonlar..."></textarea>
                    <div class="note-editor-assistance"><span><i class="far fa-lightbulb" aria-hidden="true"></i> Notun tamamı kayıt altında tutulur. <span class="note-editor-shortcut">Ctrl + Enter ile kaydet</span></span><span id="noteEditorCharCount">0 karakter</span></div>
                    <div id="noteEditorMessage" class="note-editor-message" role="status" aria-live="polite"></div>
                </div>
                <div class="note-editor-footer">
                    <button type="button" id="cancelNoteBtn" class="note-editor-cancel">Vazgeç</button>
                    <button type="button" id="saveNoteBtn" class="note-editor-save"><i class="far fa-save" aria-hidden="true"></i> Notu kaydet</button>
                </div>
            </div>
        </div>`;

    if (!document.getElementById('ipgate-note-editor-css')) {
        const style = document.createElement('style');
        style.id = 'ipgate-note-editor-css';
        style.textContent = `
            /* Not hücresini daima kısa tut; uzun notlar tablo satırını uzatmasın. */
            #resultsTableBody td.note-cell { padding: 8px 6px !important; vertical-align: middle; min-width: 110px; max-width: 170px; }
            #resultsTableBody .note-preview-button { width: 100%; min-height: 42px; display: flex; align-items: center; text-align: left; gap: 7px; cursor: pointer; border-radius: 9px; border: 1px solid #d7e1ee; padding: 7px 8px; background: #f8fafc; color: #344256; font-size: 12px; line-height: 1.35; transition: background .16s, border-color .16s, box-shadow .16s; }
            #resultsTableBody .note-preview-button:hover, #resultsTableBody .note-preview-button:focus-visible { background: #eaf2ff; border-color: #9bbbea; box-shadow: 0 0 0 2px rgba(37,99,235,.09); outline: none; }
            #resultsTableBody .note-preview-button.is-empty { color: #32649d; background: #f1f6fe; border-style: dashed; border-color: #b9cdec; }
            #resultsTableBody .note-preview-icon { color: #3b6fad; flex: 0 0 14px; font-size: 12px; }
            #resultsTableBody .note-preview-body { display: block; min-width: 0; flex: 1; }
            #resultsTableBody .note-preview-text { display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; line-clamp: 2; overflow: hidden; overflow-wrap: anywhere; max-height: 2.7em; font-weight: 500; }
            #resultsTableBody .note-preview-hint { display: block; margin-top: 3px; font-size: 10px; color: #6685a9; font-weight: 600; }
            #resultsTableBody .note-preview-empty { font-weight: 600; }
            #noteModal:not(.show) { display: none !important; }
            #noteModal.show { display: flex !important; align-items: center !important; justify-content: center !important; padding: 18px !important; background: rgba(9, 25, 49, .53) !important; z-index: 1200 !important; backdrop-filter: blur(2px); }
            #noteModal .note-editor-dialog { max-width: 740px !important; width: 100% !important; margin: auto !important; pointer-events: auto !important; }
            #noteModal .note-editor-panel { max-width: 740px !important; max-height: calc(100vh - 36px) !important; width: 100% !important; padding: 0 !important; border: 1px solid #e2e8f0 !important; border-radius: 16px !important; box-shadow: 0 24px 75px rgba(10,24,50,.23) !important; overflow-y: auto !important; transform: none !important; background: #fff !important; }
            #noteModal .note-editor-header { padding: 20px 24px; display: flex; align-items: center; justify-content: space-between; gap: 16px; background: #fff; border-bottom: 1px solid #e8edf4; }
            #noteModal .note-editor-heading { display: flex; align-items: center; gap: 13px; min-width: 0; }
            #noteModal .note-editor-heading-icon { flex: 0 0 42px; width: 42px; height: 42px; border-radius: 12px; background: #eef4ff; color: #235aab; display: flex; align-items: center; justify-content: center; font-size: 18px; }
            #noteModal .note-editor-eyebrow { color: #6f82a1; letter-spacing: .09em; font-size: 10px; font-weight: 800; margin-bottom: 4px; }
            #noteModal #noteEditorTitle { margin: 0; font-size: 20px; line-height: 1.3; color: #172b49; font-weight: 700; }
            #noteModal .note-editor-close { flex: 0 0 34px; width: 34px; height: 34px; border: 1px solid #e3eaf4; background: #f8fafc; color: #6b778b; border-radius: 9px; cursor: pointer; font-size: 15px; }
            #noteModal .note-editor-close:hover { color: #1b355f; background: #eef4ff; }
            #noteModal .note-editor-main { padding: 22px 24px 14px; }
            #noteModal .note-editor-record { display: grid; grid-template-columns: minmax(0, 1.4fr) minmax(0, 1fr); gap: 14px; background: #f7f9fd; border: 1px solid #e8edf5; border-radius: 11px; padding: 13px 15px; margin-bottom: 20px; }
            #noteModal .note-editor-record-info { display: flex; flex-direction: column; gap: 5px; min-width: 0; }
            #noteModal .note-editor-kicker { font-size: 10px; color: #7a8ca5; font-weight: 800; letter-spacing: .07em; }
            #noteModal .note-editor-record strong { color: #223650; font-weight: 700; font-size: 13px; overflow-wrap: anywhere; }
            #noteModal .note-editor-label { display: block; margin-bottom: 10px; color: #273955; font-size: 13px; font-weight: 700; }
            #noteModal .note-editor-textarea { display: block; width: 100%; min-height: 210px; max-height: 49vh; padding: 14px 15px; border-radius: 10px; border: 1px solid #cbd6e6; background: #fff; color: #26374b; resize: vertical; line-height: 1.65; font-size: 13px; box-shadow: inset 0 1px 2px rgba(25,53,90,.02); }
            #noteModal .note-editor-textarea:focus { border-color: #4479ca; outline: none; box-shadow: 0 0 0 3px rgba(65,115,193,.12); }
            #noteModal .note-editor-assistance { display: flex; justify-content: space-between; align-items: flex-start; gap: 15px; margin-top: 10px; font-size: 11px; color: #7b8ca1; }
            #noteModal .note-editor-shortcut { white-space: nowrap; }
            #noteModal .note-editor-message { min-height: 15px; font-size: 12px; margin-top: 8px; color: #52709b; }
            #noteModal .note-editor-message.is-error { color: #ad3043; }
            #noteModal .note-editor-footer { display: flex; align-items: center; justify-content: flex-end; gap: 10px; padding: 16px 24px 20px; border-top: 1px solid #e8edf4; background: #fff; }
            #noteModal .note-editor-cancel, #noteModal .note-editor-save { min-height: 39px; padding: 9px 18px; border-radius: 9px; cursor: pointer; font-size: 13px; font-weight: 700; }
            #noteModal .note-editor-cancel { background: #fff; color: #52647d; border: 1px solid #cdd7e5; }
            #noteModal .note-editor-cancel:hover { background: #f5f8fc; }
            #noteModal .note-editor-save { background: #2154a4; color: #fff; border: 1px solid #2154a4; display: inline-flex; align-items: center; gap: 8px; }
            #noteModal .note-editor-save:hover:not(:disabled) { background: #163e80; }
            #noteModal .note-editor-save:disabled { opacity: .7; cursor: wait; }
            @media(max-width: 600px) { #noteModal.show { padding: 10px !important; } #noteModal .note-editor-panel { max-height: calc(100vh - 20px) !important; } #noteModal .note-editor-header { padding: 17px; } #noteModal .note-editor-main { padding: 17px 17px 10px; } #noteModal .note-editor-footer { padding: 14px 17px 17px; } #noteModal .note-editor-record { grid-template-columns: 1fr; gap: 10px; } #noteModal #noteEditorTitle { font-size: 18px; } #noteModal .note-editor-assistance { flex-direction: column; gap: 4px; } }
        `;
        document.head.appendChild(style);
    }

    document.getElementById('closeNoteModal').addEventListener('click', closeNoteEditor);
    document.getElementById('cancelNoteBtn').addEventListener('click', closeNoteEditor);
    document.getElementById('saveNoteBtn').addEventListener('click', saveNoteEditor);
    modal.addEventListener('click', (event) => { if (event.target === modal) closeNoteEditor(); });
    const input = document.getElementById('noteInputModal');
    input.addEventListener('input', () => {
        document.getElementById('noteEditorCharCount').textContent = `${input.value.length.toLocaleString('tr-TR')} karakter`;
        setNoteEditorMessage();
    });
    modal.addEventListener('keydown', (event) => {
        if (event.key === 'Escape') { event.preventDefault(); closeNoteEditor(); }
        if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); saveNoteEditor(); }
        if (event.key === 'Tab') {
            const visibleFocusable = Array.from(modal.querySelectorAll('button:not(:disabled), textarea:not(:disabled)'));
            if (visibleFocusable.length === 0) return;
            const first = visibleFocusable[0], last = visibleFocusable[visibleFocusable.length - 1];
            if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
            else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
        }
    });
};

const handleNoteCellClick = (cell) => {
    initializeNoteEditor();
    const { resultId } = cell.dataset;
    const hit = allSimilarResults.find(r => String(r.objectID) === String(resultId) || String(r.id) === String(resultId));
    if (!hit) {
        showNotification('İlgili sonuç bulunamadı. Listeyi yenileyip tekrar deneyin.', 'error');
        return;
    }
    const modal = document.getElementById('noteModal');
    const noteInput = document.getElementById('noteInputModal');
    if (!modal || !noteInput) return;
    activeNoteEditor = { resultId, noteCell: cell };
    noteEditorRestoreFocus = cell.querySelector('.note-preview-button');
    noteInput.value = normalizeExpertNote(hit.note); // Kırpılmış tablo önizlemesini DEĞİL, tam DB notunu oku.
    document.getElementById('noteEditorMark').textContent = hit.markName || '—';
    document.getElementById('noteEditorApplication').textContent = hit.applicationNo || '—';
    document.getElementById('noteEditorCharCount').textContent = `${noteInput.value.length.toLocaleString('tr-TR')} karakter`;
    setNoteEditorMessage();
    noteEditorPreviousScroll = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    modal.style.display = 'flex';
    modal.classList.add('show');
    modal.setAttribute('aria-hidden', 'false');
    noteInput.focus();
};

// ============================================================================
// RAPOR OLUŞTURMA VE GÖREV TETİKLEME (SUPABASE YAMASI BURADA)
// ============================================================================


// ============================================================================
// TARAYICI TABANLI (CLIENT-SIDE) WORD RAPOR ÜRETİCİ (Büyük Portföyler / WORKER_RESOURCE_LIMIT Yedeği)
// ============================================================================
// Supabase Edge Function 150 MB RAM / CPU sınırı (WORKER_RESOURCE_LIMIT) nedeniyle
// 10+ benzer markası olan büyük müvekkillerde (örn. 66 markalı Sabancı Holding) sunucu bellek sınırına takılır.
// Bu fonksiyon birebir aynı tablo/renk/font tasarımını doğrudan tarayıcıda üretir; sunucu RAM sınırına asla takılmaz.
let _docxModulePromise = null;
const _loadBrowserDocxModule = async () => {
    if (!_docxModulePromise) {
        _docxModulePromise = import('https://esm.sh/docx@8.5.0');
    }
    return await _docxModulePromise;
};

const _validateBrowserDocxImage = (buf) => {
    if (!buf || buf.byteLength < 24) return null;
    const bytes = new Uint8Array(buf);
    // PNG
    if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4E && bytes[3] === 0x47) {
        return { data: bytes, type: 'png' };
    }
    // JPEG (SOF marker kontrolü)
    if (bytes[0] === 0xFF && bytes[1] === 0xD8 && bytes[2] === 0xFF) {
        for (let i = 2; i < bytes.length - 9; i++) {
            if (bytes[i] === 0xFF) {
                const m = bytes[i + 1];
                if ((m >= 0xC0 && m <= 0xC3) || (m >= 0xC5 && m <= 0xC7) || (m >= 0xC9 && m <= 0xCB) || (m >= 0xCD && m <= 0xCF)) {
                    return { data: bytes, type: 'jpg' };
                }
            }
        }
        return null;
    }
    // GIF
    if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38) {
        return { data: bytes, type: 'gif' };
    }
    // BMP
    if (bytes[0] === 0x42 && bytes[1] === 0x4D && bytes.byteLength > 54) {
        return { data: bytes, type: 'bmp' };
    }
    return null;
};

const _convertImageBlobToPngBytes = async (blob) => {
    try {
        if (typeof createImageBitmap !== 'function') return null;
        const bmp = await createImageBitmap(blob);
        const maxSide = 360;
        const scale = Math.min(1, maxSide / Math.max(bmp.width || 1, bmp.height || 1));
        const w = Math.max(1, Math.round((bmp.width || 160) * scale));
        const h = Math.max(1, Math.round((bmp.height || 160) * scale));
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(0, 0, w, h);
        ctx.drawImage(bmp, 0, 0, w, h);
        if (typeof bmp.close === 'function') bmp.close();
        const pngBlob = await new Promise((res) => canvas.toBlob(res, 'image/png'));
        if (!pngBlob) return null;
        const arr = await pngBlob.arrayBuffer();
        return _validateBrowserDocxImage(arr);
    } catch (_) {
        return null;
    }
};

const _fetchValidatedBrowserImage = async (imageUrl, cache) => {
    const key = String(imageUrl || '').trim();
    if (!key) return null;
    if (cache.has(key)) return await cache.get(key);

    const job = (async () => {
        try {
            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), 5000);
            let resp;
            try {
                resp = await fetch(key, { signal: controller.signal, mode: 'cors' });
            } finally {
                clearTimeout(timer);
            }
            if (!resp || !resp.ok) return null;
            const blob = await resp.blob();
            const arr = await blob.arrayBuffer();
            const direct = _validateBrowserDocxImage(arr);
            // Görsel çok büyükse (>800KB) veya WEBP formatındaysa tarayıcı Canvas'ı ile hafif PNG'ye dönüştür
            if (!direct || arr.byteLength > 800_000) {
                const converted = await _convertImageBlobToPngBytes(blob);
                if (converted) return converted;
            }
            return direct;
        } catch (_) {
            return null;
        }
    })();

    cache.set(key, job);
    return await job;
};

const generateSimilarityReportInBrowser = async (reportData, ownerName, bulletinNo) => {
    const docx = await _loadBrowserDocxModule();
    const {
        Document, Packer, Paragraph, TextRun, Table, TableRow, TableCell,
        WidthType, AlignmentType, PageBreak, ImageRun, BorderStyle
    } = docx;

    const FONT_FAMILY = "Montserrat";
    const GLOBAL_FONT_SIZE = 18;
    const COLORS = {
        CLIENT_HEADER: "1E40AF",
        SIMILAR_HEADER: "64748B",
        TEXT_DARK: "1E293B",
        NICE_BG: "F1F5F9",
        BORDER_LIGHT: "E2E8F0",
        DEADLINE_BG: "DBEAFE",
        DEADLINE_TEXT: "1E40AF",
        EXPERT_BG: "F8FAFC",
        EXPERT_BORDER: "1E40AF"
    };

    const imageCache = new Map();
    const safeStr = (v) => {
        const s = String(v ?? "").trim();
        return s || "-";
    };
    const formatNiceClasses = (classes) => {
        if (!classes || classes.length === 0) return "-";
        const arr = Array.isArray(classes) ? classes : String(classes).split(/[,\s]+/).filter(Boolean);
        return arr.length ? arr.map((c) => `[${c}]`).join(" ") : "-";
    };

    const buildPageElements = async (item) => {
        const monitoredMark = item.monitoredMark || {};
        const similarMark = item.similarMark || {};
        const docObjectionDeadline = safeStr(similarMark.calculatedDeadline);

        const [monitoredImg, similarImg] = await Promise.all([
            _fetchValidatedBrowserImage(monitoredMark.imagePath || monitoredMark.brandImageUrl || "", imageCache),
            _fetchValidatedBrowserImage(similarMark.imagePath || similarMark.brandImageUrl || "", imageCache)
        ]);

        const createVisualCell = (img) => {
            const content = [];
            if (img) {
                try {
                    content.push(new Paragraph({
                        children: [new ImageRun({ data: img.data, type: img.type, transformation: { width: 160, height: 160 } })],
                        alignment: AlignmentType.CENTER,
                        spacing: { before: 150, after: 150 }
                    }));
                } catch (_) {
                    content.push(new Paragraph({
                        children: [new TextRun({ text: "(Görsel Yok)", size: GLOBAL_FONT_SIZE, color: "94A3B8", italics: true, font: FONT_FAMILY })],
                        alignment: AlignmentType.CENTER,
                        spacing: { before: 200, after: 200 }
                    }));
                }
            } else {
                content.push(new Paragraph({
                    children: [new TextRun({ text: "(Görsel Yok)", size: GLOBAL_FONT_SIZE, color: "94A3B8", italics: true, font: FONT_FAMILY })],
                    alignment: AlignmentType.CENTER,
                    spacing: { before: 200, after: 200 }
                }));
            }
            return new TableCell({
                children: content,
                verticalAlign: "center",
                shading: { fill: "FFFFFF" },
                borders: { bottom: { style: BorderStyle.SINGLE, size: 4, color: COLORS.BORDER_LIGHT } }
            });
        };

        const createInfoRow = (label, val1, val2, bgColor = "FFFFFF") => new TableRow({
            children: [
                new TableCell({
                    children: [
                        new Paragraph({ children: [new TextRun({ text: label, bold: true, size: GLOBAL_FONT_SIZE, color: COLORS.SIMILAR_HEADER, font: FONT_FAMILY })], spacing: { before: 80, after: 40 } }),
                        new Paragraph({ children: [new TextRun({ text: safeStr(val1), size: GLOBAL_FONT_SIZE, color: COLORS.TEXT_DARK, font: FONT_FAMILY })], spacing: { after: 80 } })
                    ],
                    shading: { fill: bgColor },
                    margins: { left: 120 },
                    verticalAlign: "center",
                    borders: { right: { style: BorderStyle.SINGLE, size: 2, color: COLORS.BORDER_LIGHT } }
                }),
                new TableCell({
                    children: [
                        new Paragraph({ children: [new TextRun({ text: label, bold: true, size: GLOBAL_FONT_SIZE, color: COLORS.SIMILAR_HEADER, font: FONT_FAMILY })], spacing: { before: 80, after: 40 } }),
                        new Paragraph({ children: [new TextRun({ text: safeStr(val2), size: GLOBAL_FONT_SIZE, color: COLORS.TEXT_DARK, font: FONT_FAMILY })], spacing: { after: 80 } })
                    ],
                    shading: { fill: bgColor },
                    margins: { left: 120 },
                    verticalAlign: "center"
                })
            ]
        });

        const tableRows = [
            new TableRow({
                height: { value: 400, rule: "atLeast" },
                children: [
                    new TableCell({
                        width: { size: 50, type: WidthType.PERCENTAGE },
                        children: [
                            new Paragraph({ children: [new TextRun({ text: "MÜVEKKİL MARKASI", bold: true, size: GLOBAL_FONT_SIZE, color: "FFFFFF", font: FONT_FAMILY })], alignment: AlignmentType.CENTER, spacing: { before: 100, after: 50 } }),
                            new Paragraph({ children: [new TextRun({ text: "(İZLENEN)", size: 14, color: "FFFFFF", italics: true, font: FONT_FAMILY })], alignment: AlignmentType.CENTER, spacing: { after: 100 } })
                        ],
                        shading: { fill: COLORS.CLIENT_HEADER },
                        verticalAlign: "center",
                        borders: { right: { style: BorderStyle.SINGLE, size: 6, color: "FFFFFF" } }
                    }),
                    new TableCell({
                        width: { size: 50, type: WidthType.PERCENTAGE },
                        children: [
                            new Paragraph({ children: [new TextRun({ text: "BENZER MARKA", bold: true, size: GLOBAL_FONT_SIZE, color: "FFFFFF", font: FONT_FAMILY })], alignment: AlignmentType.CENTER, spacing: { before: 100, after: 50 } }),
                            new Paragraph({ children: [new TextRun({ text: "(BÜLTEN)", size: 14, color: "FFFFFF", italics: true, font: FONT_FAMILY })], alignment: AlignmentType.CENTER, spacing: { after: 100 } })
                        ],
                        shading: { fill: COLORS.SIMILAR_HEADER },
                        verticalAlign: "center"
                    })
                ]
            }),
            new TableRow({ children: [createVisualCell(monitoredImg), createVisualCell(similarImg)] }),
            createInfoRow("Nice Sınıfları", formatNiceClasses(monitoredMark.niceClasses), formatNiceClasses(similarMark.niceClasses), COLORS.NICE_BG),
            createInfoRow("Başvuru No", monitoredMark.applicationNo, similarMark.applicationNo),
            createInfoRow("Başvuru Tarihi", monitoredMark.applicationDate, similarMark.applicationDate, "FAFAFA"),
            createInfoRow("Sahip", monitoredMark.ownerName, similarMark.ownerName)
        ];

        const successChance = String(similarMark.bs ?? "").trim();
        const deadlineContent = [
            new Paragraph({ children: [new TextRun({ text: "İTİRAZ İÇİN SON TARİH", size: GLOBAL_FONT_SIZE, color: COLORS.DEADLINE_TEXT, font: FONT_FAMILY })], alignment: AlignmentType.CENTER, spacing: { before: 120, after: 60 } }),
            new Paragraph({ children: [new TextRun({ text: docObjectionDeadline, bold: true, size: GLOBAL_FONT_SIZE, color: COLORS.DEADLINE_TEXT, font: FONT_FAMILY })], alignment: AlignmentType.CENTER, spacing: { after: 120 } })
        ];

        if (successChance !== "") {
            tableRows.push(new TableRow({
                height: { value: 600, rule: "atLeast" },
                children: [
                    new TableCell({
                        children: deadlineContent,
                        shading: { fill: COLORS.DEADLINE_BG },
                        verticalAlign: "center",
                        borders: { top: { style: BorderStyle.SINGLE, size: 8, color: COLORS.CLIENT_HEADER }, right: { style: BorderStyle.SINGLE, size: 4, color: "FFFFFF" } }
                    }),
                    new TableCell({
                        children: [
                            new Paragraph({ children: [new TextRun({ text: "İTİRAZ BAŞARI ŞANSI", size: GLOBAL_FONT_SIZE, color: COLORS.DEADLINE_TEXT, font: FONT_FAMILY })], alignment: AlignmentType.CENTER, spacing: { before: 120, after: 60 } }),
                            new Paragraph({ children: [new TextRun({ text: successChance.includes('%') ? successChance : `%${successChance}`, bold: true, size: GLOBAL_FONT_SIZE, color: COLORS.DEADLINE_TEXT, font: FONT_FAMILY })], alignment: AlignmentType.CENTER, spacing: { after: 120 } })
                        ],
                        shading: { fill: COLORS.DEADLINE_BG },
                        verticalAlign: "center",
                        borders: { top: { style: BorderStyle.SINGLE, size: 8, color: COLORS.SIMILAR_HEADER } }
                    })
                ]
            }));
        } else {
            tableRows.push(new TableRow({
                height: { value: 600, rule: "atLeast" },
                children: [
                    new TableCell({
                        columnSpan: 2,
                        children: deadlineContent,
                        shading: { fill: COLORS.DEADLINE_BG },
                        verticalAlign: "center",
                        borders: { top: { style: BorderStyle.SINGLE, size: 8, color: COLORS.CLIENT_HEADER } }
                    })
                ]
            }));
        }

        const elements = [
            new Table({
                width: { size: 100, type: WidthType.PERCENTAGE },
                borders: {
                    top: { style: BorderStyle.SINGLE, size: 4, color: COLORS.SIMILAR_HEADER },
                    bottom: { style: BorderStyle.SINGLE, size: 4, color: COLORS.SIMILAR_HEADER },
                    left: { style: BorderStyle.SINGLE, size: 4, color: COLORS.SIMILAR_HEADER },
                    right: { style: BorderStyle.SINGLE, size: 4, color: COLORS.SIMILAR_HEADER },
                    insideHorizontal: { style: BorderStyle.SINGLE, size: 2, color: COLORS.BORDER_LIGHT },
                    insideVertical: { style: BorderStyle.SINGLE, size: 2, color: COLORS.BORDER_LIGHT }
                },
                rows: tableRows
            })
        ];

        if (similarMark.note && String(similarMark.note).trim() !== "") {
            elements.push(new Paragraph({ text: "", spacing: { after: 150 } }));
            const logoUrl = `${window.location.origin}/evreka-logo.png`;
            const logoImg = await _fetchValidatedBrowserImage(logoUrl, imageCache);
            elements.push(new Table({
                width: { size: 100, type: WidthType.PERCENTAGE },
                rows: [
                    new TableRow({
                        children: [
                            new TableCell({
                                children: [
                                    ...(logoImg ? [new Paragraph({ children: [new ImageRun({ data: logoImg.data, type: logoImg.type, transformation: { width: 100, height: 50 } })], alignment: AlignmentType.CENTER, spacing: { before: 100, after: 80 } })] : []),
                                    new Paragraph({ children: [new TextRun({ text: "UZMAN DEĞERLENDİRMESİ", bold: true, size: GLOBAL_FONT_SIZE, color: COLORS.EXPERT_BORDER, font: FONT_FAMILY })], alignment: AlignmentType.CENTER, spacing: { before: logoImg ? 0 : 120, after: 120 } })
                                ],
                                shading: { fill: "FFFFFF" },
                                verticalAlign: "center",
                                borders: { bottom: { style: BorderStyle.SINGLE, size: 4, color: COLORS.EXPERT_BORDER } }
                            })
                        ]
                    }),
                    new TableRow({
                        children: [
                            new TableCell({
                                children: [
                                    new Paragraph({ children: [new TextRun({ text: String(similarMark.note).trim(), size: GLOBAL_FONT_SIZE, color: COLORS.TEXT_DARK, font: FONT_FAMILY })], alignment: AlignmentType.LEFT, spacing: { before: 100, after: 100 } })
                                ],
                                shading: { fill: COLORS.EXPERT_BG },
                                margins: { left: 150, right: 150, top: 100, bottom: 100 },
                                verticalAlign: "center"
                            })
                        ]
                    })
                ],
                borders: {
                    top: { style: BorderStyle.SINGLE, size: 4, color: COLORS.EXPERT_BORDER },
                    bottom: { style: BorderStyle.SINGLE, size: 4, color: COLORS.EXPERT_BORDER },
                    left: { style: BorderStyle.SINGLE, size: 4, color: COLORS.EXPERT_BORDER },
                    right: { style: BorderStyle.SINGLE, size: 4, color: COLORS.EXPERT_BORDER }
                }
            }));
        }

        elements.push(new Paragraph({ text: "", spacing: { after: 400 } }));
        return elements;
    };

    const pageChunks = [];
    const batchSize = 6;
    for (let i = 0; i < reportData.length; i += batchSize) {
        const slice = reportData.slice(i, i + batchSize);
        const built = await Promise.all(slice.map((item) => buildPageElements(item)));
        pageChunks.push(...built);
    }

    const reportContent = [];
    pageChunks.forEach((els, idx) => {
        if (idx > 0) reportContent.push(new Paragraph({ children: [new PageBreak()] }));
        reportContent.push(...els);
    });

    const doc = new Document({ sections: [{ children: reportContent }] });
    const blob = await Packer.toBlob(doc);
    const safeDocName = String(ownerName || 'Muvekkil').replace(/[^a-zA-Z0-9]/g, '_').replace(/_+/g, '_').substring(0, 25) || 'Muvekkil';
    const fileName = `${safeDocName}_Rapor.docx`;

    // Arşiv yedeklemesini (bulletin_reports/...) Edge Function ile birebir aynı şekilde yap
    const rawClientId = reportData[0]?.monitoredMark?.clientId || null;
    if (rawClientId && bulletinNo) {
        try {
            const safeClientFolder = String(rawClientId).replace(/[^a-zA-Z0-9\-_]/g, '_');
            const safeBulletinFolder = String(bulletinNo).replace(/[^a-zA-Z0-9\-_]/g, '_');
            const storagePath = `bulletin_reports/${safeBulletinFolder}/${safeClientFolder}/${fileName}`;
            await supabase.storage.from('brand_images').upload(storagePath, blob, {
                contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
                upsert: true
            });
        } catch (_) {}
    }

    return { blob, fileName };
};

const buildReportData = async (results) => {
    const reportData = [];
    const bulletinKey = document.getElementById('bulletinSelect')?.value;
    const bulletinNo = bulletinKey ? bulletinKey.split('_')[0] : null;

    let realBulletinDateStr = null;
    if (bulletinNo) {
        const { data: bData } = await supabase.from('trademark_bulletins').select('bulletin_date').eq('bulletin_no', bulletinNo).limit(1).single();
        if (bData && bData.bulletin_date) realBulletinDateStr = bData.bulletin_date;
    }

    let calculatedDeadline = "-";
    if (realBulletinDateStr) {
        const bDate = new Date(realBulletinDateStr);
        if (!isNaN(bDate.getTime())) {
            bDate.setMonth(bDate.getMonth() + 2);
            let iter = 0;
            while ((bDate.getDay() === 0 || bDate.getDay() === 6) && iter < 30) {
                bDate.setDate(bDate.getDate() + 1);
                iter++;
            }
            calculatedDeadline = `${String(bDate.getDate()).padStart(2, '0')}.${String(bDate.getMonth() + 1).padStart(2, '0')}.${bDate.getFullYear()}`;
        }
    }

    // 🔥 KESİN ÇÖZÜM (N+1 Problemi): Döngüye girmeden önce tüm gerekli ID'leri toplayıp tek bir sorgu atıyoruz!
    const appNosToSearch = [];
    const recordIdsToSearch = [];
    
    results.forEach(r => {
        const monitoredTm = monitoringTrademarks.find(mt => mt.id === r.monitoredTrademarkId) || {};
        const appNo = monitoredTm.applicationNumber || monitoredTm.applicationNo;
        const recId = monitoredTm.ipRecordId || monitoredTm.sourceRecordId;
        if (appNo) appNosToSearch.push(appNo);
        if (recId) recordIdsToSearch.push(recId);
    });

    const uniqueAppNos = [...new Set(appNosToSearch)].filter(Boolean);
    const uniqueRecordIds = [...new Set(recordIdsToSearch)].filter(Boolean);
    
    const ipQuery = `*, ip_record_trademark_details(*), ip_record_applicants(*), ip_record_classes(*)`;
    let bulkIpRecords = [];

    // Tek seferde Application Number ile ara
    if (uniqueAppNos.length > 0) {
        const { data } = await supabase.from('ip_records').select(ipQuery).in('application_number', uniqueAppNos);
        if (data) bulkIpRecords.push(...data);
    }
    
    // Tek seferde ID ile ara
    if (uniqueRecordIds.length > 0) {
        const { data } = await supabase.from('ip_records').select(ipQuery).in('id', uniqueRecordIds);
        if (data) {
            data.forEach(d => { if (!bulkIpRecords.find(existing => existing.id === d.id)) bulkIpRecords.push(d); });
        }
    }

    // Artık döngü içinde veritabanına GİTMİYORUZ, her şey hafızadaki `bulkIpRecords` içinde hazır!
    for (const r of results) {
        const monitoredTm = monitoringTrademarks.find(mt => mt.id === r.monitoredTrademarkId) || {};
        const appNoToSearch = monitoredTm.applicationNumber || monitoredTm.applicationNo;
        
        let ipData = null;
        if (appNoToSearch) {
            ipData = bulkIpRecords.find(ip => ip.application_number === appNoToSearch);
        }
        if (!ipData && (monitoredTm.ipRecordId || monitoredTm.sourceRecordId)) {
            ipData = bulkIpRecords.find(ip => ip.id === (monitoredTm.ipRecordId || monitoredTm.sourceRecordId));
        }

        const tmDetails = ipData?.ip_record_trademark_details ? (Array.isArray(ipData.ip_record_trademark_details) ? ipData.ip_record_trademark_details[0] : ipData.ip_record_trademark_details) : {};
        const ipClasses = ipData?.ip_record_classes || [];
        const ipApplicants = ipData?.ip_record_applicants || [];

        let hitHolders = r.holders || [];
        
        let hitAppDateRaw = r.applicationDate || r.application_date || "-"; 
        let hitAppDate = "-";
        let hitAppNo = r.applicationNo || "-";
        let hitNice = r.niceClasses || [];

        if (hitAppDateRaw && hitAppDateRaw !== "-") {
            const hd = new Date(hitAppDateRaw);
            if (!isNaN(hd.getTime())) {
                hitAppDate = `${String(hd.getDate()).padStart(2, '0')}.${String(hd.getMonth() + 1).padStart(2, '0')}.${hd.getFullYear()}`;
            } else {
                hitAppDate = String(hitAppDateRaw);
            }
        }

        let mClasses = [];
        if (ipClasses.length > 0) {
            mClasses = ipClasses.map(c => String(c.class_no));
        } else {
             let rawClasses = monitoredTm?.niceClasses || monitoredTm?.nice_classes;
             if (typeof rawClasses === 'string') mClasses = rawClasses.split(/[,\s]+/).filter(Boolean);
             else if (Array.isArray(rawClasses)) mClasses = rawClasses.map(String).filter(Boolean);
        }
        mClasses = Array.from(new Set(mClasses)).sort((a, b) => Number(a) - Number(b));

        let ownerNameStr = "-";
        if (ipApplicants.length > 0 && ipApplicants[0].person_id) {
             const foundPerson = allPersons.find(p => p.id === ipApplicants[0].person_id);
             if(foundPerson) ownerNameStr = foundPerson.name;
        } else {
             ownerNameStr = monitoredTm?.ownerName || "-";
        }
        
        let monitoredClientId = ipData?.client_id || monitoredTm.ownerInfo?.id;
        if(!monitoredClientId) monitoredClientId = _getOwnerKey(ipData, monitoredTm, allPersons).id;

        const monitoredName = tmDetails?.brand_name || ipData?.title || monitoredTm?.title || monitoredTm?.markName || "Marka Adı Yok";
        const monitoredImg = _normalizeImageSrc(tmDetails?.brand_image_url || ipData?.image_path || monitoredTm?.imagePath || '');
        const monitoredAppNo = ipData?.application_number || monitoredTm?.applicationNo || "-";
        const monitoredAppDate = _pickAppDate(ipData, monitoredTm);

        // 🔥 ÇÖZÜM: Rapor çıktısında da [object Object] hatasını engelle
        let parsedReportHolders = hitHolders;
        if (typeof parsedReportHolders === 'string') { try { parsedReportHolders = JSON.parse(parsedReportHolders); } catch(e) {} }
        
        let hitOwnerStr = "-";
        if (Array.isArray(parsedReportHolders)) {
            hitOwnerStr = parsedReportHolders.map(h => typeof h === 'object' && h !== null ? (h.name || h.holderName || h.title || Object.values(h).join(' ')) : h).filter(Boolean).join(', ');
        } else if (typeof parsedReportHolders === 'object' && parsedReportHolders !== null) {
            hitOwnerStr = parsedReportHolders.name || parsedReportHolders.holderName || parsedReportHolders.title || Object.values(parsedReportHolders).join(' ');
        } else {
            hitOwnerStr = parsedReportHolders || '-';
        }
        if (hitOwnerStr === '[object Object]') hitOwnerStr = '-';

        let realBulletinDateDisplay = "-";
        if (realBulletinDateStr) {
            const bd = new Date(realBulletinDateStr);
            if (!isNaN(bd.getTime())) realBulletinDateDisplay = `${String(bd.getDate()).padStart(2, '0')}.${String(bd.getMonth() + 1).padStart(2, '0')}.${bd.getFullYear()}`;
        }

        reportData.push({
            monitoredMark: {
                clientId: monitoredClientId, name: monitoredName, markName: monitoredName, imagePath: monitoredImg,
                ownerName: ownerNameStr, applicationNo: monitoredAppNo, applicationDate: monitoredAppDate, niceClasses: mClasses
            },
            similarMark: {
                name: r.markName, markName: r.markName, imagePath: _normalizeImageSrc(r.imagePath || ''), niceClasses: hitNice,
                applicationNo: hitAppNo, applicationDate: hitAppDate, bulletinDate: realBulletinDateDisplay,
                similarity: r.similarityScore, holders: hitHolders, ownerName: hitOwnerStr || "-", bs: r.bs || null, note: r.note || null,
                calculatedDeadline: calculatedDeadline 
            }
        });
    }
    
    return reportData;
};
    
const createObjectionTasks = async (results, bulletinNo) => {
    let createdTaskCount = 0;
    const { data: { session } } = await supabase.auth.getSession();
    const callerEmail = session?.user?.email || 'anonim@evreka.com';

    for (const r of results) {
        try {
            console.log(`⏳ ${r.markName} için itiraz görevi tetikleniyor...`);
            
            // 🔥 YENİ EKLENEN KISIM: İzlenen markanın sahibini (Müvekkil ID'sini) buluyoruz
            const monitoredTm = monitoringTrademarks.find(mt => mt.id === r.monitoredTrademarkId) || {};
            let clientId = monitoredTm.ownerInfo?.id || null;
            
            // Eğer sanal bir sahipse (sistemde kayıtlı olmayan, sadece text olarak girilen) null yapıyoruz
            if (String(clientId).startsWith('owner_')) {
                clientId = null;
            }

            // 🔥 Rakip portföy, transaction ve task üretme işlemi TAMAMEN backend'e devredildi! 
            // 406 Hatası kökünden engellendi.
            const { data: taskResponse, error: invokeError } = await supabase.functions.invoke('create-objection-task', {
                body: {
                    clientId: clientId, // 🔥 YENİ EKLENEN KISIM: Backend'e clientId'yi gönderiyoruz
                    monitoredMarkId: r.monitoredTrademarkId,
                    similarMark: { 
                        applicationNo: r.applicationNo, 
                        markName: r.markName, 
                        niceClasses: r.niceClasses, 
                        similarityScore: r.similarityScore,
                        applicationDate: r.applicationDate,
                        imagePath: r.imagePath || r.image_path,
                        holders: r.holders
                    },
                    similarMarkName: r.markName, 
                    bulletinNo: bulletinNo, 
                    callerEmail: callerEmail,
                    bulletinRecordData: {
                        bulletinId: r.bulletinId || r.id, 
                        imagePath: r.imagePath || r.image_path
                    }
                }
            });

            if (invokeError || !taskResponse?.success) {
                console.error("❌ Görev Oluşturulamadı:", invokeError || taskResponse?.error);
            } else if (taskResponse.isDuplicate) {
                console.log(`⚠️ Görev Zaten Mevcut: ${taskResponse.taskId}`);
            } else {
                console.log(`✅ Görev, 3. Taraf Portföy ve Transaction Başarıyla Oluştu. Task ID: ${taskResponse.taskId}`);
                createdTaskCount++;
            }
        } catch (e) { console.error("❌ Beklenmeyen Hata:", e); }
    }
    return createdTaskCount;
};

const handleReportGeneration = async (event, options = {}) => {
    event.stopPropagation();
    const btn = event.currentTarget;
    // 🔥 YENİ: singleResultId parametresini kabul ediyoruz
    const { ownerId, ownerName, createTasks = false, isGlobal = false, singleResultId = null } = options;
    
    const bulletinKey = document.getElementById('bulletinSelect')?.value;
    if (!bulletinKey) { showNotification('Lütfen bülten seçin.', 'error'); return; }
    const bulletinNo = String(bulletinKey).split('_')[0];

    try {
        console.log(`[RAPOR BAŞLADI] ${ownerName || 'Toplu'} için süreç tetiklendi...`);
        btn.disabled = true;
        btn.innerHTML = '<i class="fas fa-spinner fa-spin"></i>';

        let filteredResults = [];
        
        // 🔥 YENİ: Eğer tekil işlem istenmişse sadece o kaydı filtrele
        if (singleResultId) {
            filteredResults = allSimilarResults.filter(r => (String(r.id) === String(singleResultId) || String(r.objectID) === String(singleResultId)) && r.isSimilar === true);
        } 
        else if (isGlobal) {
            filteredResults = allSimilarResults.filter(r =>
                r.isSimilar === true &&
                (bulletinKey !== MANUAL_COLLECTION_ID || manualScopeTab === 'all' || resolveHitScope(r) === manualScopeTab)
            );
        } else {
            const ownerMonitoredIds = monitoringTrademarks
                .filter(tm => tm.ownerInfo && tm.ownerInfo.id === ownerId)
                .map(tm => tm.id);

            filteredResults = allSimilarResults.filter(r =>
                ownerMonitoredIds.includes(r.monitoredTrademarkId) &&
                r.isSimilar === true &&
                (bulletinKey !== MANUAL_COLLECTION_ID || manualScopeTab === 'all' || resolveHitScope(r) === manualScopeTab)
            );
        }

        if (filteredResults.length === 0) {
            showNotification(`${ownerName || 'Seçili liste'} için 'Benzer' (Yeşil) sonuç bulunamadı.`, 'warning'); 
            return;
        }

        // Toplu raporun tamamını durdurma: yalnızca raporda tanımlanamayan
        // BENZER satırlarını ayır. Kalan müvekkiller kesintisiz işlenir.
        // Tamamlanmamış müvekkillerin mail taslakları gönderim onayına açılmaz.
        const reportIssues = [];
        const incompleteOwnerKeys = new Set();
        const watchedById = new Map(monitoringTrademarks.map(tm => [String(tm.id), tm]));
        const resolveReportOwnerKey = (tm) => {
            let key = tm?.ownerInfo?.id || 'sanal_veya_bilinmeyen';
            if (!key || String(key).startsWith('owner_')) {
                key = `sanal_${tm?.ownerName || 'bilinmeyen'}`;
            }
            return String(key);
        };
        const validReportResults = [];
        for (const r of filteredResults) {
            const tm = watchedById.get(String(r?.monitoredTrademarkId || ''));
            const missing = [];
            if (!tm || !r?.monitoredTrademarkId) missing.push('İzlenen marka/portföy bağlantısı bulunamadı');
            if (!r?.applicationNo || String(r.applicationNo).trim() === '-') missing.push('Benzer markanın başvuru numarası eksik');
            if (!r?.markName || String(r.markName).trim() === '-') missing.push('Benzer markanın adı eksik');
            if (missing.length > 0) {
                const ownerKey = resolveReportOwnerKey(tm);
                incompleteOwnerKeys.add(ownerKey);
                reportIssues.push({
                    owner: tm?.ownerName || 'Sahip belirlenemedi',
                    monitoredMark: tm?.title || tm?.markName || '-',
                    monitoredId: String(r?.monitoredTrademarkId || '-'),
                    resultId: String(r?.id || r?.objectID || '-'),
                    similarMark: String(r?.markName || '-'),
                    applicationNo: String(r?.applicationNo || '-'),
                    reason: missing.join('; ')
                });
                continue;
            }
            validReportResults.push(r);
        }
        if (reportIssues.length > 0) {
            console.warn(`[RAPOR KONTROL] ${reportIssues.length} eksik BENZER satırı ayrı incelemeye alındı. Diğer müvekkillerin raporları durdurulmayacak.`, reportIssues);
        }
        filteredResults = validReportResults;

        let createdTaskCount = 0;
        if (createTasks) {
            console.log(`[RAPOR GÖREV] İtiraz görevleri oluşturuluyor...`);
            createdTaskCount = await createObjectionTasks(filteredResults, bulletinNo);
        }

        console.log(`[RAPOR VERİ] Sonuçlar müvekkil bazında gruplanıyor...`);
        const resultsByClient = {};

        for (const r of filteredResults) {
            const monitoredTm = monitoringTrademarks.find(mt => mt.id === r.monitoredTrademarkId) || {};
            let cId = monitoredTm.ownerInfo?.id || 'sanal_veya_bilinmeyen';

            if (String(cId).startsWith('owner_') || !cId) {
                cId = `sanal_${monitoredTm.ownerName || 'bilinmeyen'}`; 
            }

            if (!resultsByClient[cId]) {
                resultsByClient[cId] = {
                    clientId: cId.startsWith('sanal_') ? null : cId,
                    ownerName: monitoredTm.ownerName || "Bilinmeyen Müvekkil",
                    results: []
                };
            }
            
            resultsByClient[cId].results.push(r);
        }

        const { data: { session } } = await supabase.auth.getSession();
        const authHeader = session?.access_token ? { Authorization: `Bearer ${session.access_token}` } : {};

        let reportCount = 0;
        let mailDraftCount = 0;
        let failedOwnerCount = 0;

        for (const [cId, clientData] of Object.entries(resultsByClient)) {
            try {
            console.log(`⚙️ [RAPOR & MAİL] ${clientData.ownerName} için süreç başlıyor... (${clientData.results.length} marka)`);
            
            const reportData = await buildReportData(clientData.results);

            let blob = null;
            let generatedFileName = `${clientData.ownerName.replace(/[^a-zA-Z0-9]/g, '_').substring(0, 25)}_Rapor.docx`;

            // 10'dan fazla benzer markası olan büyük portföylerde (örn. 66 markalı Sabancı Holding)
            // Supabase Edge Function 150 MB RAM sınırına (WORKER_RESOURCE_LIMIT) takılmamak için doğrudan tarayıcıda üret;
            // küçük portföylerde ise Edge Function hata verirse otomatik olarak tarayıcı motoruna düş (fallback).
            const useDirectBrowserEngine = reportData.length > 10;

            if (!useDirectBrowserEngine) {
                console.log(`   -> [RAPOR EDGE FUNCTION] ${clientData.ownerName} için rapor emri gönderiliyor (${reportData.length} kayıt)...`);
                const { data: response, error } = await supabase.functions.invoke('generate-similarity-report', { 
                    body: { results: reportData, bulletinNo: bulletinNo, isGlobalRequest: false },
                    headers: authHeader
                });

                if (!error && response?.success && response?.file) {
                    blob = new Blob([Uint8Array.from(atob(response.file), c => c.charCodeAt(0))], { 
                        type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' 
                    });
                    if (response.fileName) generatedFileName = response.fileName;
                } else {
                    console.warn(`   ⚠️ Edge Function yanıt vermedi, tarayıcı tabanlı DOCX üreticisine geçiliyor (${clientData.ownerName})...`);
                }
            } else {
                console.log(`   -> [TARAYICI RAPOR MOTORU] ${clientData.ownerName} (${reportData.length} marka) bellek sınırı olmadan yerel olarak üretiliyor...`);
            }

            if (!blob) {
                try {
                    const localDoc = await generateSimilarityReportInBrowser(reportData, clientData.ownerName, bulletinNo);
                    blob = localDoc.blob;
                    generatedFileName = localDoc.fileName || generatedFileName;
                } catch (browserDocErr) {
                    failedOwnerCount++;
                    const detail = browserDocErr?.message || String(browserDocErr);
                    console.error(`   ❌ [RAPOR SERVİS HATASI] ${clientData.ownerName} için rapor üretilemedi:`, browserDocErr);
                    reportIssues.push({
                        owner: clientData.ownerName,
                        monitoredMark: '-', monitoredId: '-', resultId: '-',
                        similarMark: '-', applicationNo: '-',
                        reason: `Müvekkil raporu üretilemedi: ${detail}`
                    });
                    continue;
                }
            }

            console.log(`   ✅ [RAPOR BAŞARILI] ${clientData.ownerName} raporu indiriliyor!`);
            reportCount++;

            const link = document.createElement('a');
            link.href = URL.createObjectURL(blob);
            link.download = generatedFileName;
            document.body.appendChild(link); link.click(); document.body.removeChild(link);

            if (createTasks && reportData.length > 0) {
                try {
                    const firstMark = reportData[0].monitoredMark;
                    const targetMonitoredId = clientData.results[0].monitoredTrademarkId;
                    
                    // Müvekkilin izlenen markaları arasında gerçek ip_records bağlantısı olan ilk kaydı bul
                    let realIpRecordId = null;
                    for (const resItem of clientData.results) {
                        const mObj = monitoringTrademarks.find(mt => mt.id === resItem.monitoredTrademarkId);
                        if (mObj?.ipRecordId) {
                            realIpRecordId = mObj.ipRecordId;
                            break;
                        }
                    }

                    let finalClientId = clientData.clientId; 

                    if (!finalClientId && realIpRecordId) {
                        const { data: applicantData } = await supabase.from('ip_record_applicants').select('person_id').eq('ip_record_id', realIpRecordId).order('order_index', { ascending: true }).limit(1).maybeSingle();
                        if (applicantData && applicantData.person_id) finalClientId = applicantData.person_id;
                    }
                    // 🔥 EKLENEN KISIM: Mükerrer (Bekleyen) Mail Kontrolü
                    let mailAlreadyExists = false;
                    let existingPendingMail = null;
                    if (finalClientId) {
                        // Sadece bu müvekkile ait, bülten modülünden çıkan ve gönderilmeyi bekleyen mailleri çekiyoruz
                        const { data: existingMails } = await supabase.from('mail_notifications')
                            .select('id, status, missing_fields, dynamic_parent_context')
                            .eq('client_id', finalClientId)
                            .eq('source', 'bulletin_watch_system')
                            .eq('template_id', 'tmpl_watchnotice')
                            .in('status', ['awaiting_client_approval', 'missing_info', 'pending', 'draft']);

                        if (existingMails && existingMails.length > 0) {
                            for (const m of existingMails) {
                                try {
                                    // Veritabanındaki stringified JSON'ı Javascript objesine çeviriyoruz
                                    const ctx = typeof m.dynamic_parent_context === 'string' ? JSON.parse(m.dynamic_parent_context) : (m.dynamic_parent_context || {});
                                    
                                    // Bülten numarası eşleşiyorsa, bu müvekkil için zaten bir taslak oluşmuş demektir
                                    if (String(ctx.bulletin_no) === String(bulletinNo)) {
                                        mailAlreadyExists = true;
                                        existingPendingMail = m;
                                        break;
                                    }
                                } catch (err) {}
                            }
                        }
                    }

                    if (mailAlreadyExists) {
                        // Bu sahibin raporunda eksik BENZER satırı varsa mevcut
                        // gönderilmeyi bekleyen mail de manuel kontrole düşmeli.
                        if (incompleteOwnerKeys.has(cId) && existingPendingMail?.id) {
                            const missingFields = Array.isArray(existingPendingMail.missing_fields)
                                ? [...existingPendingMail.missing_fields]
                                : [];
                            if (!missingFields.includes('watch_report_incomplete')) missingFields.push('watch_report_incomplete');
                            const { error: markPendingError } = await supabase.from('mail_notifications')
                                .update({ status: 'missing_info', is_draft: true, missing_fields: missingFields })
                                .eq('id', existingPendingMail.id);
                            if (markPendingError) {
                                console.error('[RAPOR KONTROL] Eski mail taslağı incelemeye alınamadı:', markPendingError);
                                reportIssues.push({
                                    owner: clientData.ownerName,
                                    monitoredMark: '-', monitoredId: '-', resultId: '-',
                                    similarMark: '-', applicationNo: '-',
                                    reason: `Mevcut mail taslağı (${existingPendingMail.id}) incelemeye alınamadı: ${markPendingError.message}`
                                });
                            }
                        }
                        console.log(`⚠️ [MAİL ATLANDI] ${clientData.ownerName} için zaten gönderilmeyi bekleyen ${bulletinNo} nolu bülten mail taslağı mevcut.`);
                        continue; // Mükerrer mail üretme; sonraki sahibin raporuna geç.
                    }
                    // 🔥 EKLENEN KISIM BİTİŞİ


                    // Eğer buraya ulaştıysa taslak yok demektir, normal şekilde mail oluşturmaya devam et
                    const mailRecipients = realIpRecordId
                        ? await mailService.resolveMailRecipients(realIpRecordId, '20', finalClientId)
                        : { to: [], cc: [] };
                    let finalTo = mailRecipients.to || [];
                    let finalCc = mailRecipients.cc || [];

                    // realIpRecordId yoksa (örn. yalnızca yurtdışı izleme kaydıysa) doğrudan persons_related üzerinden alıcıları çöz
                    if (finalTo.length === 0 && finalClientId) {
                        const { data: relPersons } = await supabase
                            .from('persons_related')
                            .select('email, resp_trademark, notify_trademark_to, notify_trademark_cc')
                            .eq('person_id', finalClientId);
                        (relPersons || []).forEach(rp => {
                            const em = rp.email ? String(rp.email).trim().toLowerCase() : '';
                            if (em && rp.resp_trademark) {
                                if (rp.notify_trademark_to) finalTo.push(em);
                                if (rp.notify_trademark_cc) finalCc.push(em);
                            }
                        });
                        finalTo = [...new Set(finalTo)];
                        finalCc = [...new Set(finalCc)];
                    }

                    let realBulletinDateStr = null;
                    const { data: bData } = await supabase.from('trademark_bulletins').select('bulletin_date').eq('bulletin_no', bulletinNo).limit(1).maybeSingle();

                    if (bData && bData.bulletin_date) realBulletinDateStr = bData.bulletin_date;

                    let objectionDeadline = "-";
                    if (realBulletinDateStr) {
                        const bDate = new Date(realBulletinDateStr);
                        if (!isNaN(bDate.getTime())) {
                            bDate.setMonth(bDate.getMonth() + 2);
                            let iter = 0;
                            while ((bDate.getDay() === 0 || bDate.getDay() === 6) && iter < 30) { bDate.setDate(bDate.getDate() + 1); iter++; }
                            objectionDeadline = `${String(bDate.getDate()).padStart(2, '0')}.${String(bDate.getMonth() + 1).padStart(2, '0')}.${bDate.getFullYear()}`;
                        }
                    }

                    let subject = `${bulletinNo} Sayılı Bülten İzleme Raporu`;
                    let body = "<p>Sayın İlgili,</p><p>Marka izleme raporunuz ekte sunulmuştur.</p>";

                    const { data: tmplData } = await supabase.from('mail_templates').select('*').eq('id', 'tmpl_watchnotice').maybeSingle();
                    if (tmplData) {
                        subject = tmplData.subject || subject;
                        body = tmplData.body || body;

                        let kisaIsim = clientData.ownerName || "Sayın İlgili";
                        if (kisaIsim.length > 15 && kisaIsim !== "Sayın İlgili") {
                            kisaIsim = kisaIsim.substring(0, 15).trim() + "...";
                        }

                        const replacements = {
                            "{{bulletinNo}}": String(bulletinNo),
                            "{{muvekkil_adi}}": clientData.ownerName || "Sayın İlgili",
                            "{{kisa_muvekkil}}": kisaIsim, 
                            "{{objection_deadline}}": objectionDeadline
                        };
                        for (const [key, val] of Object.entries(replacements)) {
                            subject = subject.split(key).join(val);
                            body = body.split(key).join(val);
                        }
                    }

                    const { data: insertedMail, error: mailError } = await supabase.from('mail_notifications').insert({
                        id: crypto.randomUUID(), 
                        related_ip_record_id: realIpRecordId || null, 
                        client_id: finalClientId,
                        dynamic_parent_context: JSON.stringify({ bulletin_no: bulletinNo, applicant_name: clientData.ownerName }),
                        subject: subject,
                        body: body,
                        template_id: "tmpl_watchnotice",
                        to_list: finalTo, 
                        cc_list: finalCc, 
                        // İlgili müvekkilin BENZER satırlarından biri eksikse
                        // mail taslağı manuel kontrole bırakılır; diğer sahipler etkilenmez.
                        status: (finalTo.length === 0 || incompleteOwnerKeys.has(cId)) ? "missing_info" : "awaiting_client_approval", 
                        missing_fields: [
                            ...(finalTo.length === 0 ? ['to_list'] : []),
                            ...(incompleteOwnerKeys.has(cId) ? ['watch_report_incomplete'] : [])
                        ],
                        notification_type: "marka",
                        source: "bulletin_watch_system",
                        is_draft: finalTo.length === 0 || incompleteOwnerKeys.has(cId)
                    }).select('id').single();

                    if (mailError) throw mailError;
                    if (insertedMail?.id) mailDraftCount++;

                    if (insertedMail && insertedMail.id) {
                        try {
                            const reportFileName = generatedFileName.replace(/\.docx$/i, '') + `_${bulletinNo}.docx`;
                            const storagePath = `watch_reports/${Date.now()}_${reportFileName}`;
                            
                            const { error: uploadError } = await supabase.storage.from('documents').upload(storagePath, blob);
                            
                            if (uploadError) {
                                console.error("⚠️ Dosya Storage'a yüklenemedi:", uploadError);
                            } else {
                                const { data: urlData } = supabase.storage.from('documents').getPublicUrl(storagePath);
                                
                                await supabase.from('mail_attachments').insert({
                                    id: crypto.randomUUID(), 
                                    notification_id: insertedMail.id,
                                    url: urlData.publicUrl,
                                    file_name: reportFileName, 
                                    storage_path: storagePath
                                });
                            }
                        } catch (attErr) {
                            console.error("Ek dosya (Attachment) işleminde beklenmeyen hata:", attErr);
                        }
                    }
                    console.log(`   📧 [MAİL BAŞARILI] ${clientData.ownerName} için mail taslağı oluşturuldu!`);
                } catch (e) { 
                    console.error(`   ❌ Mail oluşturma hatası (${clientData.ownerName}):`, e);
                    reportIssues.push({
                        owner: clientData.ownerName,
                        monitoredMark: '-', monitoredId: '-', resultId: '-',
                        similarMark: '-', applicationNo: '-',
                        reason: `Mail taslağı oluşturulamadı: ${e?.message || String(e)}`
                    });
                }
            } else if (createTasks && !clientData.clientId) {
                console.log(`   ⚠️ ${clientData.ownerName} sistemde kayıtlı olmadığı için mail taslağı atlandı.`);
                reportIssues.push({
                    owner: clientData.ownerName,
                    monitoredMark: '-', monitoredId: '-', resultId: '-',
                    similarMark: '-', applicationNo: '-',
                    reason: 'Sistem tanımlı müvekkil ID bulunmadığından mail taslağı oluşturulamadı'
                });
            }
            } catch (ownerError) {
                // Bir müvekkilde rapor üretimi başarısız olsa bile sonraki sahibin
                // raporu işlemeye devam eder; sessizce yok sayılmaz.
                failedOwnerCount++;
                console.error(`[RAPOR SAHİP HATASI] ${clientData.ownerName}:`, ownerError);
                reportIssues.push({
                    owner: clientData.ownerName,
                    monitoredMark: '-', monitoredId: '-', resultId: '-',
                    similarMark: '-', applicationNo: '-',
                    reason: `Müvekkil raporu üretilemedi: ${ownerError?.message || String(ownerError)}`
                });
            }
        }

        if (reportIssues.length > 0) {
            // Tek bir CSV hata dökümü: bütün DOCX'ler tamamlandıktan sonra indirilir.
            // Kullanıcıya hangi sahibin hangi BENZER kaydının eksik kaldığı gösterilir.
            const cell = (value) => {
                let text = String(value ?? '');
                // Excel / CSV formül enjeksiyonundan koru.
                if (/^[\s]*[=+@-]/.test(text)) text = "'" + text;
                return '"' + text.replace(/"/g, '""') + '"';
            };
            const head = ['Müvekkil', 'İzlenen marka', 'İzleme ID', 'Benzer kayıt ID', 'Benzer marka', 'Başvuru no', 'Sorun'];
            const rows = reportIssues.map(issue => [
                issue.owner, issue.monitoredMark, issue.monitoredId,
                issue.resultId, issue.similarMark, issue.applicationNo, issue.reason
            ]);
            const csv = '\uFEFF' + [head, ...rows].map(row => row.map(cell).join(';')).join('\r\n');
            try {
                const issueBlob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
                const issueUrl = URL.createObjectURL(issueBlob);
                const issueLink = document.createElement('a');
                issueLink.href = issueUrl;
                issueLink.download = `Izleme_Raporu_Kontrol_Gerekenler_Bulten_${bulletinNo}.csv`;
                document.body.appendChild(issueLink);
                issueLink.click();
                issueLink.remove();
                setTimeout(() => URL.revokeObjectURL(issueUrl), 1000);
            } catch (csvError) {
                console.error('Kontrol CSV dosyası indirilemedi:', csvError, reportIssues);
            }
        }

        const summary = `${reportCount} rapor oluşturuldu` +
            (createTasks ? `, ${mailDraftCount} mail taslağı hazırlandı` : '') +
            (reportIssues.length > 0 ? `; ${reportIssues.length} sorun kontrol CSV'sine yazıldı` : '') +
            (failedOwnerCount > 0 ? `; ${failedOwnerCount} müvekkil raporu üretilemedi` : '');
        showNotification(summary + '.', reportIssues.length > 0 ? 'warning' : 'success');
        
        if (createTasks) {
            await refreshTriggeredStatus(bulletinNo);
            await refreshNotificationStatus(bulletinNo);
            await renderMonitoringList();
        }

    } catch (err) {
        console.error("[RAPOR HATASI]:", err);
        showNotification('Kritik hata oluştu!', 'error');
    } finally {
        if (typeof SimpleLoading !== 'undefined') SimpleLoading.hide();
        btn.disabled = false;
        // 🔥 YENİ: İşlemin sonunda butonun içeriğini eski haline döndür
        if (singleResultId) {
            btn.innerHTML = '<i class="fas fa-paper-plane"></i>';
        } else {
            btn.innerHTML = createTasks ? '<i class="fas fa-paper-plane"></i> Rapor + Bildir' : '<i class="fas fa-file-pdf"></i> Rapor';
        }
    }
};

// 🔥 YENİ: Tekil Kayıt İçin İş Oluşturma Tetikleyicisi
const handleIndividualReportGeneration = async (event) => {
    const btn = event.currentTarget;
    const resultId = btn.dataset.resultId;
    await handleReportGeneration(event, { createTasks: true, isGlobal: false, singleResultId: resultId });
};

const handleOwnerReportGeneration = async (event) => { const btn = event.currentTarget; await handleReportGeneration(event, { ownerId: btn.dataset.ownerId, ownerName: btn.dataset.ownerName, createTasks: false, isGlobal: false }); };
const handleOwnerReportAndNotifyGeneration = async (event) => { const btn = event.currentTarget; await handleReportGeneration(event, { ownerId: btn.dataset.ownerId, ownerName: btn.dataset.ownerName, createTasks: true, isGlobal: false }); };
const handleGlobalReportAndNotifyGeneration = async (event) => {
    // 🔥 YENİ KURAL: İzlenen markalar listesinde filtre olup olmadığını kontrol et
    const hasActiveFilters = [
        document.getElementById('ownerSearch')?.value || '',
        document.getElementById('niceClassSearch')?.value || '',
        document.getElementById('brandNameSearch')?.value || '',
        document.getElementById('appNoSearch')?.value || ''
    ].some(val => val.trim().length > 0);

    // Eğer filtreleme varsa kullanıcıyı uyar ve işlemi durdur
    if (hasActiveFilters) {
        showNotification('İzlenen markalar listesinde aktif filtreler bulunuyor. Toplu raporlama yapabilmek için lütfen önce filtreleri temizleyin.', 'warning');
        return; 
    }

    // Filtre yoksa normal şekilde global raporlama fonksiyonunu çalıştır
    await handleReportGeneration(event, { createTasks: true, isGlobal: true }); 
};
const addGlobalOptionToBulletinSelect = () => {
    const select = document.getElementById('bulletinSelect');
    if (!select || select.querySelector('option[value="' + MANUAL_COLLECTION_ID + '"]')) return;
    const opt = document.createElement('option');
    opt.value = MANUAL_COLLECTION_ID; opt.textContent = "🌍 YURTDIŞI / SERBEST KAYITLAR (Tümü)"; opt.style.fontWeight = "bold"; opt.style.color = "#d63384";
    if (select.options[0]) select.options[0].insertAdjacentElement('afterend', opt); else select.appendChild(opt);
};

const openManualEntryModal = () => {
    draftBulletinRecordId = crypto.randomUUID();
    for (const id of ['manSourceInfo', 'manMarkName', 'manOwner', 'manAppNo', 'manAppDate', 'manObjectionDeadline', 'manualImgInput']) {
        document.getElementById(id).value = '';
    }
    manualSelectedFile = null;
    document.getElementById('manualImgPreviewContainer').style.display = 'none';
    $('#addManualResultModal').modal('show');
    document.getElementById('manualTargetSearchInput').value = ''; document.getElementById('manualTargetId').value = '';
    document.getElementById('manualTargetSearchResults').style.display = 'none'; document.getElementById('manualTargetSelectedInfo').style.display = 'none';
    tpSearchResultData = null;
    updateManualFormUI(document.querySelector('input[name="manualSourceType"]:checked').value);

    const niceGrid = document.getElementById('manualNiceGrid'); 
    niceGrid.innerHTML = '';
    
    for (let i = 1; i <= 45; i++) {
        const div = document.createElement('div'); 
        // 🔥 ÇÖZÜM 1: 'nice-class-box-item' yerine HTML'deki CSS ile uyumlu olan 'nice-class-box' yapıldı
        div.className = 'nice-class-box'; 
        div.textContent = i; 
        div.dataset.classNo = i;
        div.onclick = function() { this.classList.toggle('selected'); }; 
        niceGrid.appendChild(div);
    }
};

const updateManualFormUI = (selectedValue) => {
    document.getElementById('tpSourceForm').style.display = selectedValue === 'tp' ? 'block' : 'none';
    document.getElementById('manualSourceForm').style.display = selectedValue === 'manual' ? 'block' : 'none';
    document.getElementById('btnSaveManualResult').disabled = selectedValue === 'tp' ? !tpSearchResultData : false;
};

const queryTpRecordForManualAdd = async () => {
    const bNo = document.getElementById('tpSearchBulletinNo').value.trim();
    const appNo = document.getElementById('tpSearchAppNo').value.trim();
    if (!bNo || !appNo) return showNotification('Lütfen Kaynak Bülten No ve Başvuru No giriniz.', 'warning');
    
    SimpleLoading.show('Sorgulanıyor...', 'Veritabanında aranıyor...');
    try {
        // İlk olarak bültenin UUID'sini buluyoruz
        const { data: bData } = await supabase.from('trademark_bulletins').select('id').eq('bulletin_no', bNo).limit(1);
        if (!bData || bData.length === 0) throw new Error("Bülten bulunamadı.");

        // Ardından record tablosunda doğru kolonlarla arıyoruz
        const { data, error } = await supabase
            .from('trademark_bulletin_records')
            .select('*')
            .eq('bulletin_id', bData[0].id)
            .ilike('application_number', `%${appNo}%`); 

        if (error) throw error;

        if (!data || data.length === 0) {
            SimpleLoading.hide(); 
            showNotification('Kayıt bulunamadı. Numaraları kontrol edin.', 'error');
            document.getElementById('tpPreviewCard').style.display = 'none'; 
            document.getElementById('btnSaveManualResult').disabled = true; 
            tpSearchResultData = null; 
            return;
        }

        const record = data[0];

        tpSearchResultData = { 
            id: record.id, 
            markName: record.brand_name, 
            applicationNo: record.application_number, 
            niceClasses: Array.isArray(record.nice_classes) ? record.nice_classes.join(', ') : record.nice_classes, 
            holders: record.holders, 
            imagePath: record.image_url 
        };
        
        document.getElementById('tpPreviewName').textContent = record.brand_name || '-';
        document.getElementById('tpPreviewAppNo').textContent = record.application_number || '-';
        document.getElementById('tpPreviewClasses').textContent = tpSearchResultData.niceClasses || '-';
        document.getElementById('tpPreviewOwner').textContent = record.holders || '-';
        document.getElementById('tpPreviewImg').src = record.image_url ? _normalizeImageSrc(record.image_url) : '/img/placeholder.png';
        
        document.getElementById('tpPreviewCard').style.display = 'block'; 
        document.getElementById('btnSaveManualResult').disabled = false;

    } catch (error) { 
        showNotification(error.message || 'Hata oluştu.', 'error'); 
    } finally { 
        SimpleLoading.hide(); 
    }
};

const saveManualResultEntry = async () => {
    if (manualSaveInProgress) return;
    const monitoredId = document.getElementById('manualTargetId').value;
    if (!monitoredId) return showNotification('Lütfen hangi markanız için ekleme yaptığınızı seçiniz.', 'warning');

    // 🔥 TR ve Yurtdışı izleme kayıtları farklı ana tablolarda tutuluyor.
    // Seçilen ID'nin hangi izleme tablosuna ait olduğunu RAM'deki birleşik listeden tespit ediyoruz.
    const targetMonitoring = monitoringTrademarks.find(
        tm => String(tm.id) === String(monitoredId)
    );

    if (!targetMonitoring) {
        return showNotification('Seçilen izleme kaydı bulunamadı. Listeyi yenileyip tekrar deneyin.', 'error');
    }

    const monitoringType = targetMonitoring.type === 'international'
        ? 'international'
        : 'domestic';

    const sourceType = document.querySelector('input[name="manualSourceType"]:checked').value;
    let bulletinRecordId = null;

    manualSaveInProgress = true;
    SimpleLoading.show('Kaydediliyor...', 'İşlem başlatılıyor...');

    try {
        if (sourceType === 'tp') {
            // --- TÜRKPATENT SORGULAMA YÖNTEMİ ---
            if (!tpSearchResultData) throw new Error('Önce bir kayıt sorgulayıp bulmalısınız.');
            bulletinRecordId = tpSearchResultData.id;
        } else {
            // --- YURTDIŞI / SERBEST KAYIT YÖNTEMİ ---
            const markName = document.getElementById('manMarkName').value.trim();
            const appNo = document.getElementById('manAppNo').value.trim();
            const sourceInfo = document.getElementById('manSourceInfo').value.trim();
            const appDate = document.getElementById('manAppDate').value;
            const holders = document.getElementById('manOwner').value.trim();
            
            // Seçilen sınıfları dizi olarak topla
            const selectedClasses = Array.from(document.querySelectorAll('#manualNiceGrid .nice-class-box.selected'))
                .map(div => parseInt(div.dataset.classNo))
                .sort((a, b) => a - b);

            if (!sourceInfo) {
                document.getElementById('manSourceInfo').focus();
                throw new Error('Yurt dışı / serbest kayıt için kaynak giriniz.');
            }
            if (!markName) throw new Error('Marka Adı girmek zorunludur.');
            if (selectedClasses.length === 0) throw new Error('En az bir Nice sınıfı seçmelisiniz.');

            // 1. Görseli Storage'a Yükle (Varsa)
            let imagePath = null;
            if (manualSelectedFile) {
                const fileName = `${Date.now()}_manual_${manualSelectedFile.name.replace(/[^a-zA-Z0-9.]/g, '_')}`;
                const { data: uploadData, error: uploadError } = await supabase.storage
                    .from('brand_images')
                    .upload(`manual_results/${fileName}`, manualSelectedFile);
                
                if (uploadError) throw uploadError;
                imagePath = uploadData.path;
            }

            const { data: newBulletinRec, error: bulletinError } = await supabase
                .from('trademark_bulletin_records')
                .upsert([{
                    id: draftBulletinRecordId,
                    manual_source_label: sourceInfo,
                    brand_name: markName,
                    application_number: appNo || `MAN-${Date.now()}`,
                    application_date: appDate || null,
                    nice_classes: selectedClasses,
                    holders: holders || 'Bilinmeyen Sahip',
                    image_url: imagePath,
                    bulletin_id: null // Manuel kayıtlar için null veya özel bir ID
                }])
                .select()
                .single();

            if (bulletinError) throw bulletinError;
            bulletinRecordId = newBulletinRec.id;
        }

        // 4. monitoring_trademark_records tablosuna sonucu bağla
        // Benzersiz ID: İzlenenID_BültenKaydıID (Çakışmaları önlemek için)
        const resultId = `${monitoredId}_${bulletinRecordId}`;
        
        const { data: insertedData, error: finalError } = await supabase
            .from('monitoring_trademark_records')
            .upsert([{
                id: resultId,
                monitored_trademark_id: monitoredId,
                monitoring_type: monitoringType,
                bulletin_record_id: bulletinRecordId,
                is_similar: true,
                similarity_score: 1.0,
                source: 'manual',
                is_earlier: false
            }])
            .select(`
                id, monitored_trademark_id, monitoring_type, similarity_score, is_similar, success_chance, note, source,
                trademark_bulletin_records (
                    id, application_number, application_date, brand_name, nice_classes, holders, image_url, bulletin_id
                )
            `)
            .single();

        if (finalError) throw finalError;

        $('#addManualResultModal').modal('hide');
        showNotification('Manuel eşleşme kaydedildi. Yurt dışı / serbest kayıtlar listesi açılıyor.', 'success');
        addGlobalOptionToBulletinSelect();
        document.getElementById('bulletinSelect').value = MANUAL_COLLECTION_ID;
        manualScopeTab = monitoringType; // Eklenen kayıt Yurtiçi ise Yurtiçi, Yurtdışı ise Yurtdışı sekmesini aç
        const tabsBox = document.getElementById('manualScopeTabsContainer');
        if (tabsBox) tabsBox.dataset.userClicked = '1';
        for (const id of ['ownerSearch', 'niceClassSearch', 'brandNameSearch', 'appNoSearch']) {
            document.getElementById(id).value = '';
        }
        selectedMonitoredTrademarkId = monitoredId;
        similarityFilter = 'all';
        document.getElementById('similarityFilterSelect').value = 'all';
        const record = Array.isArray(insertedData.trademark_bulletin_records)
            ? insertedData.trademark_bulletin_records[0] : insertedData.trademark_bulletin_records;
        document.getElementById('manualHitSearch').value = record?.application_number || record?.brand_name || '';
        applyMonitoringListFilters();
        await checkCacheAndToggleButtonStates();
    } catch (error) {
        console.error("Manuel kayıt hatası:", error);
        showNotification('Hata: ' + error.message, 'error');
    } finally {
        manualSaveInProgress = false;
        SimpleLoading.hide();
    }
};

const setupManualTargetSearch = () => {
    const input = document.getElementById('manualTargetSearchInput');
    const resultsContainer = document.getElementById('manualTargetSearchResults');
    if (!input || !resultsContainer) return;

    // Listeye kaydırma (scroll) özelliği ekle ki çok sonuç çıkarsa ekranı taşırmasın
    resultsContainer.style.maxHeight = '300px';
    resultsContainer.style.overflowY = 'auto';

    input.addEventListener('input', (e) => {
        const term = e.target.value.toLowerCase().trim();
        
        if (term.length === 0) { 
            resultsContainer.style.display = 'none'; 
            return; 
        }
        
        // Eşleşen tüm markaları getir (Yurtiçi ve Yurtdışı dahil)
        const matches = monitoringTrademarks.filter(tm => 
            (tm.title || '').toLowerCase().includes(term) || 
            (tm.applicationNo || '').toLowerCase().includes(term)
        );

        resultsContainer.innerHTML = matches.map(tm => {
            const badgeHtml = tm.type === 'international' 
                ? '<span class="badge badge-info ml-2" style="font-size: 0.75em;"><i class="fas fa-globe mr-1"></i>Yurtdışı</span>' 
                : '<span class="badge badge-secondary ml-2" style="font-size: 0.75em;"><i class="fas fa-flag-turkey mr-1"></i>TR</span>';

            // İsimdeki tırnak işaretlerini HTML attribute'unda kırılmaması için güvenli hale getiriyoruz
            const displayName = tm.title || tm.markName || '';
            const safeName = displayName.replace(/"/g, '&quot;');

            // Inline onclick KALDIRILDI. Yerine data-id ve data-name eklendi, manual-target-item sınıfı atandı.
            return `
            <a href="#" class="list-group-item list-group-item-action py-2 manual-target-item" data-id="${tm.id}" data-name="${safeName}">
                <div class="d-flex w-100 justify-content-between align-items-center">
                    <h6 class="mb-0 font-weight-bold" style="font-size: 14px;">${safeName} ${badgeHtml}</h6>
                    <small class="text-muted border px-2 py-1 rounded bg-light">${tm.applicationNo || '-'}</small>
                </div>
            </a>
            `;
        }).join('');
        
        resultsContainer.style.display = matches.length ? 'block' : 'none';
    });

    // 🔥 ÇÖZÜM: Tıklama olayını sonuç kutusu (resultsContainer) üzerinden yakalıyoruz (Event Delegation)
    resultsContainer.addEventListener('click', (e) => {
        const item = e.target.closest('.manual-target-item');
        if (item) {
            e.preventDefault();
            // Tıklanan öğeden güvenli verileri alıp inputlara yerleştir
            input.value = item.dataset.name;
            document.getElementById('manualTargetId').value = item.dataset.id;
            resultsContainer.style.display = 'none';
            
            // Başarılı seçimi kullanıcıya göster
            const infoLabel = document.getElementById('manualTargetSelectedInfo');
            if (infoLabel) {
                infoLabel.textContent = `Seçilen Kayıt: ${item.dataset.name}`;
                infoLabel.style.display = 'block';
            }
        }
    });

    // Ekranın boş bir yerine tıklayınca arama listesini kapat
    document.addEventListener('click', (e) => {
        if (!input.contains(e.target) && !resultsContainer.contains(e.target)) {
            resultsContainer.style.display = 'none';
        }
    });
};

const setupDragAndDrop = () => {
    const fileInput = document.getElementById('manualImgInput');
    const previewImg = document.getElementById('manualImgPreview');
    const dropZone = document.getElementById('manualImgDropZone'); // 🔥 Dropzone'u seçtik

    if (!fileInput) return;

    // 🔥 ÇÖZÜM 2: Dropzone alanına tıklayınca gizli dosya seçiciyi (fileInput) aç
    if (dropZone) {
        dropZone.style.cursor = 'pointer'; // Fare imlecini tıklanabilir yap
        dropZone.addEventListener('click', (e) => {
            // Eğer silme (çarpı) butonuna tıklanmadıysa dosya penceresini aç
            if (e.target.id !== 'removeManualImgBtn') {
                fileInput.click();
            }
        });
    }

    fileInput.addEventListener('change', (e) => {
        if (e.target.files.length > 0) {
            manualSelectedFile = e.target.files[0];
            const reader = new FileReader();
            reader.onload = (ev) => { 
                previewImg.src = ev.target.result; 
                document.getElementById('manualImgPreviewContainer').style.display = 'block'; 
                // Resmi seçince "Sürükle veya Seç" yazısını gizle
                dropZone.querySelector('.default-content').style.display = 'none';
            };
            reader.readAsDataURL(manualSelectedFile);
        }
    });

    document.getElementById('removeManualImgBtn')?.addEventListener('click', (e) => { 
        e.stopPropagation(); // Silme işleminde dosya seçicinin tekrar açılmasını engelle
        manualSelectedFile = null; 
        fileInput.value = ''; 
        previewImg.src = ''; 
        document.getElementById('manualImgPreviewContainer').style.display = 'none'; 
        // Silince yazıyı tekrar göster
        dropZone.querySelector('.default-content').style.display = 'block';
    });
};

window.queryApplicationNumberWithExtension = (applicationNo) => {
    const appNo = (applicationNo || '').toString().trim();
    if (!appNo) return;
    window.open(`https://opts.turkpatent.gov.tr/trademark#bn=${encodeURIComponent(appNo)}`, '_blank');
};

// --- 8. MAIN ENTRY (DOM Loaded) ---
document.addEventListener('DOMContentLoaded', async () => {
    const startSearchBtn = document.getElementById('startSearchBtn');
    const researchBtn = document.getElementById('researchBtn');
    const clearFiltersBtn = document.getElementById('clearFiltersBtn');
    const bulletinSelect = document.getElementById('bulletinSelect');
    
    initializePagination();
    initializeNoteEditor();
    // Liste sayfalar halinde yüklenirken kullanıcı bülten seçerse henüz bağlanmamış change olayı kaybolabiliyordu.
    if (bulletinSelect) bulletinSelect.disabled = true;
    try {
        await loadInitialData();
    } catch (error) {
        console.error('[İzleme] Tüm markalar yüklenemedi:', error);
        if (startSearchBtn) startSearchBtn.disabled = true;
        if (researchBtn) researchBtn.disabled = true;
        const info = document.getElementById('infoMessageContainer');
        if (info) {
            info.textContent = `İzleme listesi tam yüklenemedi: ${error.message}. Eksik marka listesiyle tarama yapılmayacak.`;
            info.style.display = 'block';
        }
        showNotification('İzleme listesi yüklenemedi. Arama başlatılmadı.', 'error');
        return;
    }
    tssShowResumeBannerIfAny();
    if (bulletinSelect) bulletinSelect.disabled = false;

    startSearchBtn?.addEventListener('click', performSearch);
    researchBtn?.addEventListener('click', performResearch);
    bulletinSelect?.addEventListener('change', () => {
        document.getElementById('manualHitSearch').value = '';
        const tb = document.getElementById('manualScopeTabsContainer');
        if (tb) delete tb.dataset.userClicked;
        checkCacheAndToggleButtonStates();
    });
    document.getElementById('manualHitSearch').addEventListener('input', () => {
        pagination?.goToPage(1);
        renderCurrentPageOfResults();
    });

    document.querySelectorAll('#manualScopeTabsContainer [data-manual-scope]').forEach(btn => {
        btn.addEventListener('click', () => {
            manualScopeTab = btn.dataset.manualScope || 'domestic';
            const tabsBox = document.getElementById('manualScopeTabsContainer');
            if (tabsBox) tabsBox.dataset.userClicked = '1';
            pagination?.goToPage(1);
            renderCurrentPageOfResults();
        });
    });
    // Tarayıcı önceki seçimi geri yüklediyse event tetiklenmeyebilir.
    if (bulletinSelect?.value) checkCacheAndToggleButtonStates();
    
    clearFiltersBtn?.addEventListener('click', () => {
        ['ownerSearch', 'niceClassSearch', 'brandNameSearch', 'appNoSearch'].forEach(id => { if (document.getElementById(id)) document.getElementById(id).value = ''; });
        bulletinSelect.selectedIndex = 0;
        checkCacheAndToggleButtonStates();
        applyMonitoringListFilters();
        showNotification('Filtreler temizlendi.', 'info');
    });

    ['ownerSearch', 'niceClassSearch', 'brandNameSearch', 'appNoSearch'].forEach(id => { document.getElementById(id)?.addEventListener('input', debounce(applyMonitoringListFilters, 400)); });
    
    document.getElementById('btnGenerateReportAndNotifyGlobal')?.addEventListener('click', handleGlobalReportAndNotifyGeneration);
    document.getElementById('openManualEntryBtn')?.addEventListener('click', openManualEntryModal);
    document.querySelectorAll('.btn-group-toggle label.btn').forEach(l => l.addEventListener('click', function() { setTimeout(() => updateManualFormUI(this.querySelector('input').value), 50); }));
    document.getElementById('btnQueryTpRecord')?.addEventListener('click', queryTpRecordForManualAdd);
    document.getElementById('btnSaveManualResult')?.addEventListener('click', saveManualResultEntry);

    document.getElementById('resultsTableBody')?.addEventListener('click', (e) => { 
        const editButton = e.target.closest('.edit-criteria-link'); 
        if (editButton) { 
            e.preventDefault(); 
            const row = editButton.closest('tr.group-header'); 
            if (row?.dataset.markData) {
                const markData = JSON.parse(row.dataset.markData);
                markData.ownerName = markData.owner; // Ufak bir isim eşitlemesi

                // 🔥 SİHİR BURADA: Modal açılır ve bitince bize güncel RAM verisini döner
                criteriaModalManager.open(markData, (updatedData) => {
                    const tmIndex = monitoringTrademarks.findIndex(t => String(t.id) === String(updatedData.id));
                    if (tmIndex !== -1) {
                        monitoringTrademarks[tmIndex].searchMarkName = updatedData.searchMarkName;
                        monitoringTrademarks[tmIndex].brandTextSearch = updatedData.brandTextSearch;
                        monitoringTrademarks[tmIndex].niceClassSearch = updatedData.niceClassSearch;
                        monitoringTrademarks[tmIndex].criteriaVersion = Number(updatedData.criteriaVersion || monitoringTrademarks[tmIndex].criteriaVersion || 1);
                        monitoringTrademarks[tmIndex]._searchNice = _uniqNice(monitoringTrademarks[tmIndex]).toLowerCase();

                        // KRİTİK: Kriterlerin değiştirilmesi, aynı bültenin daha önce
                        // bulunan ve kullanıcı tarafından incelenen sonuçlarını silemez.
                        // Arama kriterleri yalnızca sonraki taramanın girdisini etkiler.
                        // Ekrandaki "Benzer", başarı şansı ve not seçimleri korunur.
                        if (pagination) pagination.update(allSimilarResults.length);
                        renderCurrentPageOfResults();
                    }
                    applyMonitoringListFilters(); // Ekranı ve arama butonlarını anında güncelle
                });
            } 
        } 
    });

    document.getElementById('similarityFilterSelect')?.addEventListener('change', (e) => { similarityFilter = e.target.value; renderCurrentPageOfResults(); });
    document.getElementById('clearTrademarkFilterBtn')?.addEventListener('click', () => { selectedMonitoredTrademarkId = null; renderCurrentPageOfResults(); });

    criteriaModalManager.init(); setupManualTargetSearch(); setupDragAndDrop(); setTimeout(addGlobalOptionToBulletinSelect, 1000);
});

