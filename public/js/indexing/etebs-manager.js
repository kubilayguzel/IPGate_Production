// public/js/etebs-manager.js

import { authService, ipRecordsService, supabase } from '../../supabase-config.js';
// --- Modüller ---
import { RecordMatcher } from './record-matcher.js';
import Pagination from '../pagination.js';

// Notification Helper
function showNotification(message, type = 'info') {
    if (window.showNotification) window.showNotification(message, type);
    else console.log(`[${type}] ${message}`);
}

const DEFAULT_INDEXER_UID = '788e10fb-f137-4a78-b03d-840b14a14b87'; // Selcan AKOĞLU

export class ETEBSManager {
    constructor() {
        this.currentMode = 'etebs'; // 'etebs' | 'upload'
        this.matcher = new RecordMatcher();

        this.matchedDocs = [];
        this.unmatchedDocs = [];
        this.onlyMyAssigned = false;
        this.currentUser = null;
        this.currentUserRole = null;
        this.canViewAllDocs = false; // Sadece superadmin ve Selcan için true olur
        this.assignableUsers = [];

        this.paginations = { matched: null, unmatched: null };
        this._isLoading = false;

        window.syncIndexingCounters = () => this.syncAllCounters();

        this.init();
    }

    async init() {
        const session = await authService.getCurrentSession();
        this.currentUser = session?.user || null;

        await this.resolveUserPermissions();
        await this.loadAssignableUsers();
        this.bindEvents();
        this.bindMyAssignedFilterButton();

        await this.loadAndProcessDocuments(true);
    }

    async resolveUserPermissions() {
        if (!this.currentUser) return;
        try {
            const { data } = await supabase
                .from('users')
                .select('role, email')
                .eq('id', this.currentUser.id)
                .maybeSingle();

            this.currentUserRole = data?.role || null;
            const email = (data?.email || this.currentUser.email || '').toLowerCase();

            const isSuperAdmin = this.currentUserRole === 'superadmin';
            const isSelcan = this.currentUser.id === DEFAULT_INDEXER_UID || email.startsWith('selcanakoglu@');

            // Yalnızca superadmin ve Selcan tüm evrakları görebilir
            this.canViewAllDocs = isSuperAdmin || isSelcan;

            // Diğer kullanıcılar zorunlu olarak yalnızca kendi evraklarını görür
            if (!this.canViewAllDocs) {
                this.onlyMyAssigned = true;
            }
        } catch (err) {
            console.warn('Kullanıcı yetkisi kontrol edilemedi:', err);
            this.canViewAllDocs = this.currentUser.id === DEFAULT_INDEXER_UID;
            if (!this.canViewAllDocs) this.onlyMyAssigned = true;
        }
    }

    async fetchNotifications(isSilent = false, triggerServerSync = false) {
        if (triggerServerSync) {
            await this.triggerServerSync();
        }
        await this.loadAndProcessDocuments(isSilent);
    }

    async loadAssignableUsers() {
        try {
            const { data, error } = await supabase
                .from('users')
                .select('id, email, display_name, role, disabled')
                .order('display_name', { ascending: true });

            if (!error && data) {
                this.assignableUsers = data
                    .filter(u => u.role !== 'client' && u.role !== 'belirsiz' && u.disabled !== true)
                    .sort((a, b) => (a.display_name || a.email || '').localeCompare(b.display_name || b.email || '', 'tr-TR'));
            }
        } catch (e) {
            console.warn('Atanabilir kullanıcılar çekilemedi:', e);
        }
    }

    bindMyAssignedFilterButton() {
        const btn = document.getElementById('btnToggleMyAssignedFilter');
        if (!btn) return;

        // Tüm evrakları görme yetkisi yoksa geçiş butonunu gizle
        if (!this.canViewAllDocs) {
            btn.style.display = 'none';
            return;
        }

        btn.style.display = 'inline-block';
        if (btn.dataset.bound) return;
        btn.dataset.bound = '1';

        btn.addEventListener('click', () => {
            if (!this.canViewAllDocs) return;

            this.onlyMyAssigned = !this.onlyMyAssigned;
            btn.classList.toggle('btn-danger', this.onlyMyAssigned);
            btn.classList.toggle('text-white', this.onlyMyAssigned);
            btn.classList.toggle('btn-outline-danger', !this.onlyMyAssigned);
            btn.classList.toggle('bg-white', !this.onlyMyAssigned);
            btn.innerHTML = this.onlyMyAssigned
                ? '<i class="fas fa-list mr-1"></i> Tüm Evrakları Göster'
                : '<i class="fas fa-user-check mr-1"></i> Sadece Bana Atananları Göster';

            const bulkTabBtn = document.querySelector('[data-tab="bulk-indexing-pane"]');
            if (bulkTabBtn && !bulkTabBtn.classList.contains('active')) {
                bulkTabBtn.click();
            }

            this.renderAllTabs();
            window.manuelPdfTransactionManager?.updateUI?.();
        });
    }

    isAssignedToMe(doc) {
        if (!this.currentUser) return false;
        const assignee = doc.assigned_user_id || DEFAULT_INDEXER_UID;
        return assignee === this.currentUser.id;
    }

    shouldFilterToMine() {
        return !this.canViewAllDocs || this.onlyMyAssigned;
    }

    // ============================================================
    // 1. BADGE VE SAYAÇ YÖNETİMİ
    // ============================================================
    async syncAllCounters() {
        const manualMgr = window.manuelPdfTransactionManager;
        const pendingManualDocs = (manualMgr?.uploadedFiles || []).filter(f => f.status === 'pending');

        const filterMine = this.shouldFilterToMine();

        // Sekme içi ve ana ETEBS Tebligatları sayacı kullanıcının görme yetkisine göre hesaplanır
        const visibleMatchedCount = filterMine
            ? this.matchedDocs.filter(d => this.isAssignedToMe(d)).length
            : this.matchedDocs.length;

        const visibleUnmatchedCount = filterMine
            ? this.unmatchedDocs.filter(d => this.isAssignedToMe(d)).length
            : this.unmatchedDocs.length;

        const visibleManualCount = filterMine
            ? pendingManualDocs.filter(d => this.isAssignedToMe(d)).length
            : pendingManualDocs.length;

        // ETEBS Tebligatları ana sayacı = Kullanıcının görebildiği (Eşleşen + Eşleşmeyen + Yüklenen) toplamı
        const totalVisiblePendingCount = visibleMatchedCount + visibleUnmatchedCount + visibleManualCount;

        this._updateTabBadge('etebsMatchedBadge', visibleMatchedCount);
        this._updateTabBadge('etebsUnmatchedBadge', visibleUnmatchedCount);
        this._updateTabBadge('manualUploadedBadge', visibleManualCount);

        const totalBadge = document.querySelector('.tab-badge') || document.getElementById('totalBadge');
        if (totalBadge) {
            totalBadge.textContent = totalVisiblePendingCount;
            totalBadge.style.display = 'inline-block';
        }

        // Kırmızı uyarı kutusu her zaman kullanıcının kendi üzerine atanmış evrak sayısını gösterir
        const myCount =
            this.matchedDocs.filter(d => this.isAssignedToMe(d)).length +
            this.unmatchedDocs.filter(d => this.isAssignedToMe(d)).length +
            pendingManualDocs.filter(d => this.isAssignedToMe(d)).length;

        const alertBox = document.getElementById('myPendingIndexingAlert');
        const countBadge = document.getElementById('myPendingIndexingCount');
        const countText = document.getElementById('myPendingIndexingTextCount');

        if (alertBox) {
            if (myCount > 0 || (this.canViewAllDocs && this.onlyMyAssigned)) {
                alertBox.style.display = 'flex';
                if (countBadge) countBadge.textContent = myCount;
                if (countText) countText.textContent = myCount;
            } else {
                alertBox.style.display = 'none';
            }
        }

        if (typeof window.refreshIndexingMenuBadge === 'function') {
            window.refreshIndexingMenuBadge();
        }
    }

    async updateMainBadgeCount() {
        await this.syncAllCounters();
    }

    // ============================================================
    // 2. EDGE FUNCTION SENKRONİZASYONU (SYNC)
    // ============================================================
    async triggerServerSync() {
        const input = document.getElementById('etebsTokenInput');
        const token = input ? input.value.trim() : null;
        
        const session = await authService.getCurrentSession();
        const user = session?.user;

        if (!token || !user) throw new Error('Token eksik veya oturum bulunamadı.');

        try {
            console.log('🚀 Supabase Edge Function Başlatılıyor... (etebs-fetcher)');

            // 🔥 ÇÖZÜM: Session içindeki token'ı yetkilendirme (Authorization) olarak ekliyoruz
            const { data, error } = await supabase.functions.invoke('etebs-fetcher', {
                body: {
                    action: 'CHECK_LIST_ONLY',
                    token: token,
                    userId: user.id 
                },
                headers: {
                    Authorization: `Bearer ${session.access_token}`
                }
            });

            if (error) throw error;
            return data; 

        } catch (e) {
            console.warn("Sync hatası:", e);
            throw e;
        }
    }

    // ============================================================
    // 3. VERİ ÇEKME VE EŞLEŞTİRME (CORE LOGIC)
    // ============================================================
    async handleFetchButton() {
        const input = document.getElementById('etebsTokenInput');
        const token = input ? input.value.trim() : null;

        if (!token) {
            showNotification('Lütfen geçerli bir ETEBS Token giriniz.', 'warning');
            return;
        }

        if (window.SimpleLoadingController) {
            window.SimpleLoadingController.show({
                text: 'Evraklar İndiriliyor',
                subtext: 'TÜRKPATENT ile bağlantı kuruldu. Yeni tebligatlar çekilip işleniyor, lütfen ayrılmayın...'
            });
        }

        await new Promise(r => setTimeout(r, 200));

        try {
            const result = await this.triggerServerSync();
            if (input) input.value = '';

            if (result && result.success) {
                if (window.SimpleLoadingController) window.SimpleLoadingController.showSuccess('Tüm evraklar başarıyla indirildi ve işlendi.');
                setTimeout(() => { this.loadAndProcessDocuments(false); }, 1500);
            } else {
                throw new Error(result?.error || 'Sunucu işlemi tamamlayamadı.');
            }
        } catch (error) {
            console.error("Sorgu hatası:", error);
            if (window.SimpleLoadingController) window.SimpleLoadingController.hide();
            showNotification('Evraklar çekilirken hata oluştu: ' + error.message, 'error');
        }
    }

    async loadAndProcessDocuments(isBackgroundRefresh = false) {
        // 🔥 ÇÖZÜM 2: Eğer zaten yükleniyorsa, ikinci çağrıyı reddet (Çift listelemeyi engeller)
        if (this._isLoading) return;
        this._isLoading = true;

        if (!isBackgroundRefresh && window.SimpleLoadingController) {
            window.SimpleLoadingController.show({ text: 'Evraklar taranıyor...', subtext: 'Veriler kontrol ediliyor...' });
        }

        try {
            let etebsQuery = supabase
                .from('incoming_documents')
                .select('*')
                .eq('status', 'pending')
                .eq('document_source', 'etebs');

            // Superadmin veya Selcan değilse DB'den sadece kendisine atanmış evrakları çek
            if (!this.canViewAllDocs && this.currentUser?.id) {
                etebsQuery = etebsQuery.eq('assigned_user_id', this.currentUser.id);
            }

            const { data: snapPending, error } = await etebsQuery.limit(1000);
                
            if (error) throw error;

            this.matchedDocs = [];
            this.unmatchedDocs = [];

            let needsMatching = false;
            snapPending.forEach(docSnap => {
                if (!docSnap.ip_record_id) {
                    needsMatching = true;
                }
            });

            const portfolioMap = new Map();
            if (needsMatching) {
                if (!isBackgroundRefresh && window.SimpleLoadingController) {
                    window.SimpleLoadingController.updateText('Portföy Taranıyor', 'Yeni evraklar için veritabanı inceleniyor...');
                }
                const recordsResult = await ipRecordsService.getRecords();
                const portfolioRecords = recordsResult.success ? recordsResult.data : [];
                
                portfolioRecords.forEach(record => {
                    [record.applicationNumber, record.applicationNo, record.wipoIR, record.aripoIR]
                        .filter(Boolean)
                        .forEach(num => {
                            const normalized = this.matcher._normalize(num);
                            if (normalized) portfolioMap.set(normalized, record);
                        });
                });
            }

            const updatePromises = [];

            snapPending.forEach(docSnap => {
                const docObj = this._normalizeDocData(docSnap);
                
                if (docObj.matchedRecordId) {
                    docObj.matched = true;
                    this.matchedDocs.push(docObj);
                } else {
                    const rawSearchKey = docObj.dosyaNo || docObj.applicationNo || docObj.extractedAppNumber || docObj.evrakNo;
                    const searchKey = this.matcher._normalize(rawSearchKey);
                    const match = searchKey ? portfolioMap.get(searchKey) : null;

                    if (match) {
                        docObj.matched = true;
                        docObj.matchedRecordId = match.id;
                        docObj.matchedRecordDisplay = this.matcher.getDisplayLabel(match);
                        this.matchedDocs.push(docObj);

                        // 1. Gelen Evraklar (incoming_documents) tablosunu güncelle
                        updatePromises.push(supabase.from('incoming_documents').update({
                            ip_record_id: match.id
                        }).eq('id', docSnap.id));

                        // 🔥 ÇÖZÜM: 2. Bildirim logları (etebs_notifications) tablosunu da güncelle
                        updatePromises.push(supabase.from('etebs_notifications').update({
                            ip_record_id: match.id
                        }).eq('id', docSnap.id));

                    } else {
                        docObj.matched = false;
                        this.unmatchedDocs.push(docObj);
                    }
                }
            });

            if (updatePromises.length > 0) {
                Promise.all(updatePromises).catch(err => console.error("DB Match güncelleme hatası:", err));
            }

            this.renderAllTabs();
            this.updateMainBadgeCount(); 

            if (!isBackgroundRefresh) {
                showNotification(`${this.matchedDocs.length} eşleşen, ${this.unmatchedDocs.length} bekleyen evrak listelendi.`, 'success');
            }

        } catch (error) {
            console.error('Veri yükleme hatası:', error);
            if (!isBackgroundRefresh) showNotification('Evrak listesi alınamadı.', 'error');
        } finally {
            if (!isBackgroundRefresh && window.SimpleLoadingController) window.SimpleLoadingController.hide();
            // 🔥 ÇÖZÜM 3: İşlem bitti, kilidi aç ki sonraki güncellemeler çalışabilsin!
            this._isLoading = false;
        }
    }

    _normalizeDocData(data) {
        return {
            id: data.id,
            ...data,
            fileName: data.file_name || 'Belge',
            fileUrl: data.file_url,
            dosyaNo: data.application_number,
            evrakNo: data.document_number,
            matchedRecordId: data.ip_record_id,
            source: data.document_source,
            uploadedAt: this._toDate(data.created_at),
            belgeTarihi: this._toDate(data.belge_tarihi),
            tebligTarihi: this._toDate(data.teblig_tarihi)
        };
    }

    _toDate(timestamp) {
        if (!timestamp) return null;
        if (typeof timestamp.toDate === 'function') return timestamp.toDate();
        if (timestamp instanceof Date) return timestamp;
        const d = new Date(timestamp);
        return isNaN(d.getTime()) ? null : d;
    }

    // ============================================================
    // 4. UI RENDER VE PAGINATION
    // ============================================================
    renderAllTabs() {
        const sortFn = (a, b) => (b.uploadedAt || 0) - (a.uploadedAt || 0);
        const filterMine = this.shouldFilterToMine();

        const visibleMatched = (filterMine
            ? this.matchedDocs.filter(d => this.isAssignedToMe(d))
            : [...this.matchedDocs]).sort(sortFn);

        const visibleUnmatched = (filterMine
            ? this.unmatchedDocs.filter(d => this.isAssignedToMe(d))
            : [...this.unmatchedDocs]).sort(sortFn);

        this.setupPagination('matched', visibleMatched, 'etebsMatchedList');
        this.setupPagination('unmatched', visibleUnmatched, 'etebsUnmatchedList');

        this.syncAllCounters();
        this._autoSwitchTab(visibleMatched.length, visibleUnmatched.length);
    }

    _updateTabBadge(id, count) {
        const el = document.getElementById(id);
        if (el) el.textContent = count;
    }

    _autoSwitchTab(matchedLen = 0, unmatchedLen = 0) {
        const activeBtn = document.querySelector('.notification-tab-btn.active');
        if (!activeBtn) return;

        const currentTarget = activeBtn.getAttribute('data-target');
        const manualLen = (window.manuelPdfTransactionManager?.uploadedFiles || [])
            .filter(f => f.status === 'pending' && (!this.shouldFilterToMine() || this.isAssignedToMe(f))).length;

        if (currentTarget === 'etebs-matched-tab' && matchedLen === 0) {
            if (unmatchedLen > 0) this.switchNotificationsTab('etebs-unmatched-tab');
            else if (manualLen > 0) this.switchNotificationsTab('manual-uploaded-tab');
        } else if (currentTarget === 'etebs-unmatched-tab' && unmatchedLen === 0) {
            if (matchedLen > 0) this.switchNotificationsTab('etebs-matched-tab');
            else if (manualLen > 0) this.switchNotificationsTab('manual-uploaded-tab');
        }
    }

    _updateTabBadge(id, count) {
        const el = document.getElementById(id);
        if (el) el.textContent = count;
    }

    _autoSwitchTab() {
        const activeBtn = document.querySelector('.notification-tab-btn.active');
        if (!activeBtn) return;

        const currentTarget = activeBtn.getAttribute('data-target');
        
        if (currentTarget === 'etebs-matched-tab' && this.matchedDocs.length === 0 && this.unmatchedDocs.length > 0) {
            this.switchNotificationsTab('etebs-unmatched-tab');
        } else if (currentTarget === 'etebs-unmatched-tab' && this.unmatchedDocs.length === 0 && this.matchedDocs.length > 0) {
            this.switchNotificationsTab('etebs-matched-tab');
        }
    }

    setupPagination(type, dataList, containerId) {
        const paginationId = type === 'matched' ? 'etebsMatchedPagination' : 'etebsUnmatchedPagination';
        
        if (this.paginations[type]) { this.paginations[type].destroy?.(); }

        if (typeof Pagination !== 'undefined') {
            this.paginations[type] = new Pagination({
                containerId: paginationId,
                itemsPerPage: 10,
                showItemsPerPageSelector: true,
                onPageChange: (currentPage, itemsPerPage) => {
                    const start = (currentPage - 1) * itemsPerPage;
                    const pageItems = dataList.slice(start, start + itemsPerPage);
                    this.renderListItems(containerId, pageItems, type);
                }
            });
            this.paginations[type].update(dataList.length);
        }
        
        this.renderListItems(containerId, dataList.slice(0, 10), type);
    }

    async reassignEtebsDoc(docId, newUserId) {
        try {
            const { error } = await supabase
                .from('incoming_documents')
                .update({ assigned_user_id: newUserId })
                .eq('id', docId)
                .eq('status', 'pending');

            if (error) throw error;

            const target = [...this.matchedDocs, ...this.unmatchedDocs].find(d => d.id === docId);
            if (target) target.assigned_user_id = newUserId;

            this.renderAllTabs();
            showNotification('İndeksleme sorumlusu güncellendi.', 'success');
        } catch (err) {
            showNotification('Atama güncellenemedi: ' + err.message, 'error');
        }
    }

    renderListItems(containerId, items, type) {
        const container = document.getElementById(containerId);
        if (!container) return;

        if (items.length === 0) {
            container.innerHTML = `<div class="empty-state" style="padding:20px; text-align:center; color:#999;">
                <i class="fas fa-folder-open fa-2x mb-2"></i><br>Kayıt bulunamadı
            </div>`;
            return;
        }

        container.innerHTML = items.map(item => this._createItemHTML(item, type)).join('');

        container.querySelectorAll('.notification-action-btn').forEach(btn => {
            btn.addEventListener('click', (e) => this._handleItemAction(e, items));
        });

        container.querySelectorAll('.etebs-assignee-select').forEach(sel => {
            sel.addEventListener('change', (e) => {
                const docId = e.target.getAttribute('data-id');
                if (docId && e.target.value) {
                    this.reassignEtebsDoc(docId, e.target.value);
                }
            });
        });
    }

    _createItemHTML(doc, type) {
        const dateStr = doc.uploadedAt ? doc.uploadedAt.toLocaleDateString('tr-TR') : '-';
        const isManual = (doc.source === 'manual' || doc.source === 'MANUEL');
        const currentAssignee = doc.assigned_user_id || DEFAULT_INDEXER_UID;
        const isMine = this.currentUser && currentAssignee === this.currentUser.id;

        const sourceBadge = isManual
            ? '<span class="badge badge-warning text-white mr-2" style="font-size:0.7em;">MANUEL</span>'
            : '<span class="badge badge-info mr-2" style="font-size:0.7em;">ETEBS</span>';

        const myBadge = isMine
            ? '<span class="badge badge-danger ml-2" style="font-size:0.72em;">Size Atandı</span>'
            : '';

        const optionsHtml = this.assignableUsers.map(u => {
            const name = u.display_name || u.email;
            return `<option value="${u.id}" ${u.id === currentAssignee ? 'selected' : ''}>${name}</option>`;
        }).join('');

        const assigneeSelectHtml = this.assignableUsers.length > 0 ? `
            <div class="d-flex align-items-center mr-3">
                <small class="text-muted mr-1 font-weight-bold">İndeksleyecek:</small>
                <select class="form-control form-control-sm etebs-assignee-select" data-id="${doc.id}"
                        style="width: auto; min-width: 160px; height: 32px; padding: 2px 8px; font-size: 0.82rem;">
                    ${optionsHtml}
                </select>
            </div>` : '';

        let statusHtml = '';
        let actionBtn = '';

        if (type === 'matched') {
            statusHtml = `<span class="text-success font-weight-bold"><i class="fas fa-link"></i> ${doc.matchedRecordDisplay || 'Eşleşti'}</span>`;
            actionBtn = `<button class="btn btn-primary btn-sm notification-action-btn" data-action="index" data-id="${doc.id}" title="İndeksle">
                            <i class="fas fa-edit"></i>
                         </button>`;
        } else if (type === 'unmatched') {
            statusHtml = `<span class="text-danger"><i class="fas fa-times"></i> Eşleşmedi</span>`;
            actionBtn = `<button class="btn btn-outline-primary btn-sm notification-action-btn" data-action="index" data-id="${doc.id}" title="Manuel İndeksle">
                            <i class="fas fa-edit"></i>
                         </button>`;
        }

        return `
            <div class="pdf-list-item ${type} p-3 mb-2 bg-white rounded border shadow-sm" style="border-left: 4px solid ${type === 'matched' ? '#28a745' : '#dc3545'} !important;">
                <div class="d-flex align-items-center w-100">
                    <div class="pdf-icon mr-3">
                        <i class="fas fa-file-pdf fa-2x text-danger"></i>
                    </div>
                    <div style="flex:1; min-width:0;">
                        <div class="mb-1 d-flex align-items-center flex-wrap">
                            ${sourceBadge}
                            <strong class="text-dark">${doc.fileName || doc.belgeAciklamasi || 'İsimsiz Belge'}</strong>
                            ${myBadge}
                        </div>
                        <div class="small text-muted">
                            <i class="far fa-calendar-alt"></i> ${dateStr} •
                            <strong>Evrak No:</strong> ${doc.evrakNo || '-'} •
                            <strong>Dosya:</strong> ${doc.dosyaNo || '-'}
                        </div>
                        <div class="small mt-1">${statusHtml}</div>
                    </div>
                    ${assigneeSelectHtml}
                    <div class="ml-2 d-flex flex-column align-items-end">
                        <button class="btn btn-success btn-sm notification-action-btn mb-1" data-action="show" data-id="${doc.id}" title="Görüntüle">
                            <i class="fas fa-eye"></i>
                        </button>
                        ${actionBtn}
                    </div>
                </div>
            </div>
        `;
    }

    _handleItemAction(e, items) {
        const btn = e.target.closest('.notification-action-btn');
        if (!btn) return;
        e.stopPropagation();

        const action = btn.dataset.action;
        const id = btn.dataset.id;
        const doc = items.find(i => i.id === id);

        if (!doc) return;

        if (action === 'show') {
            if (doc.fileUrl) window.open(doc.fileUrl, '_blank');
            else showNotification('Dosya URL\'i bulunamadı', 'error');
        } else if (action === 'index') {
            const q = doc.dosyaNo || doc.evrakNo || '';
            const recordId = doc.matchedRecordId || '';
            
            const targetDate = doc.tebligTarihi || doc.uploadedAt;
            let dateStr = '';
            
            if (targetDate) {
                const yyyy = targetDate.getFullYear();
                const mm = String(targetDate.getMonth() + 1).padStart(2, '0');
                const dd = String(targetDate.getDate()).padStart(2, '0');
                dateStr = `${yyyy}-${mm}-${dd}`;
            }
            
            window.location.href = `indexing-detail.html?pdfId=${encodeURIComponent(doc.id)}&q=${encodeURIComponent(q)}&recordId=${encodeURIComponent(recordId)}&deliveryDate=${encodeURIComponent(dateStr)}`;
        }
    }

    // ============================================================
    // 5. TAB, MOD VE UPLOAD YÖNETİMİ
    // ============================================================
    bindEvents() {
        const fetchBtn = document.getElementById('fetchNotificationsBtn');
        if (fetchBtn) {
            fetchBtn.addEventListener('click', (e) => {
                e.preventDefault();
                this.handleFetchButton();
            });
        }

        document.querySelectorAll('.notification-tab-btn').forEach(btn => {
            btn.addEventListener('click', (e) => {
                e.preventDefault();
                this.switchNotificationsTab(btn.getAttribute('data-target'));
            });
        });

        document.querySelectorAll('.mode-btn').forEach(btn => {
            btn.addEventListener('click', (e) => {
                e.preventDefault();
                this.switchMode(e.target.dataset.mode);
            });
        });
    }

    switchNotificationsTab(targetId) {
        document.querySelectorAll('.notification-tab-btn').forEach(btn => {
            btn.classList.toggle('active', btn.getAttribute('data-target') === targetId);
        });
        document.querySelectorAll('.notification-tab-pane').forEach(pane => {
            pane.classList.toggle('active', pane.id === targetId);
            if (pane.id === targetId) {
                pane.style.display = 'block';
            } else {
                pane.style.display = 'none';
            }
        });
    }

    switchMode(mode) {
        this.currentMode = mode;
        document.querySelectorAll('.mode-btn').forEach(btn => {
            btn.classList.toggle('active', btn.dataset.mode === mode);
        });
        
        const etebsContent = document.getElementById('etebs-content');
        const uploadContent = document.getElementById('upload-content');

        if(etebsContent) etebsContent.style.display = mode === 'etebs' ? 'block' : 'none';
        if(uploadContent) uploadContent.style.display = mode === 'upload' ? 'block' : 'none';
    }
}

window.ETEBSManager = ETEBSManager;