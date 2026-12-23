// public/js/indexing/manuel-pdf-transaction-manager.js

import { authService, ipRecordsService, supabase, taskService } from '../../supabase-config.js';
import { showNotification, debounce, addMonthsToDate, findNextWorkingDay, isWeekend, isHoliday, TURKEY_HOLIDAYS } from '../../utils.js';

const INCOMING_DOCS_COLLECTION = 'incoming_documents';
const STORAGE_BUCKET = 'documents';
const generateUUID = () => crypto.randomUUID ? crypto.randomUUID() : 'id-' + Math.random().toString(36).substr(2, 16);
const DEFAULT_INDEXER_UID = '788e10fb-f137-4a78-b03d-840b14a14b87'; // Selcan AKOĞLU

export class ManuelPdfTransactionManager {
    constructor() {
        this.uploadedFiles = [];
        this.currentUser = null;
        
        this.activeTab = 'manual-indexing-pane'; 
        this.unsubscribe = null;
        
        this.allRecords = [];
        this.allTransactionTypes = [];
        this.uploadedFilesMap = new Map(); 
        this.selectedRecordManual = null;
        this.currentRecordTransactions = []; 
        this._manualSearchSeq = 0;
        this._isDataLoaded = false;
        this._isLoadingData = false;

        this.stagedBulkFiles = [];
        this.assignableUsers = [];
        this.defaultAssigneeId = DEFAULT_INDEXER_UID;
        this.canViewAllDocs = false; // Sadece superadmin ve Selcan için true olur

        if (typeof window !== 'undefined') {
            window.manuelPdfTransactionManager = this;
        }

        this.init();
    }

    async init() {
        try {
            const session = await authService.getCurrentSession();
            this.currentUser = session?.user || null;
            if (!this.currentUser) return;

            await this.resolveUserPermissions();
            await this.loadAssignableUsers();
            this.setupEventListeners();
            this.setupRealtimeListener();
        } catch (error) {
            console.error('Init hatası:', error);
        }
    }

    async resolveUserPermissions() {
        if (!this.currentUser) return;
        try {
            const { data } = await supabase
                .from('users')
                .select('role, email')
                .eq('id', this.currentUser.id)
                .maybeSingle();

            const role = data?.role || null;
            const email = (data?.email || this.currentUser.email || '').toLowerCase();
            const isSuperAdmin = role === 'superadmin';
            const isSelcan = this.currentUser.id === DEFAULT_INDEXER_UID || email.startsWith('selcanakoglu@');

            this.canViewAllDocs = isSuperAdmin || isSelcan;
        } catch (err) {
            this.canViewAllDocs = this.currentUser.id === DEFAULT_INDEXER_UID;
        }
    }

    async loadAssignableUsers() {
        try {
            const { data, error } = await supabase
                .from('users')
                .select('id, email, display_name, role, disabled')
                .order('display_name', { ascending: true });

            if (error) throw error;

            this.assignableUsers = (data || [])
                .filter(u => u.role !== 'client' && u.role !== 'belirsiz' && u.disabled !== true)
                .sort((a, b) => (a.display_name || a.email || '').localeCompare(b.display_name || b.email || '', 'tr-TR'));

            const selcan = this.assignableUsers.find(
                u => u.id === DEFAULT_INDEXER_UID ||
                     (u.email || '').toLowerCase().startsWith('selcanakoglu@') ||
                     (u.display_name || '').toLocaleLowerCase('tr-TR').startsWith('selcan')
            );
            if (selcan) {
                this.defaultAssigneeId = selcan.id;
            } else if (this.assignableUsers.length > 0) {
                this.defaultAssigneeId = this.assignableUsers[0].id;
            }

            this.populateBulkAssigneeSelect();
        } catch (err) {
            console.error('Atanabilir kullanıcı listesi alınamadı:', err);
        }
    }

    populateBulkAssigneeSelect() {
        const selectEl = document.getElementById('bulkAssigneeSelect');
        if (!selectEl) return;

        selectEl.innerHTML = this.assignableUsers.map(u => {
            const label = u.display_name ? `${u.display_name} (${u.email})` : u.email;
            const isDefault = u.id === this.defaultAssigneeId;
            return `<option value="${u.id}" ${isDefault ? 'selected' : ''}>${label}${isDefault ? ' — Varsayılan' : ''}</option>`;
        }).join('');
    }

    async loadAllData() {
        try {
            const recordsResult = await ipRecordsService.getRecords();
            this.allRecords = recordsResult?.data || recordsResult?.items || recordsResult || [];

            const { data: txTypes } = await supabase.from('transaction_types').select('*');
            this.allTransactionTypes = txTypes || [];
            
            this._isDataLoaded = true; 
        } catch (error) {
            showNotification('Veriler yüklenirken hata oluştu: ' + error.message, 'error');
            this._isDataLoaded = true; 
        }
    }

    setupEventListeners() {
        const uploadButton = document.getElementById('bulkFilesButton');
        const fileInput = document.getElementById('bulkFiles');

        if (uploadButton && fileInput) {
            uploadButton.addEventListener('click', () => fileInput.click());
            uploadButton.addEventListener('dragover', (e) => e.preventDefault());
            uploadButton.addEventListener('dragleave', (e) => e.preventDefault());
            uploadButton.addEventListener('drop', (e) => {
                e.preventDefault();
                const files = Array.from(e.dataTransfer.files).filter(
                    file => file.type === 'application/pdf' || /\.pdf$/i.test(file.name)
                );
                if (files.length > 0) this.stageBulkFiles(files);
            });
            fileInput.addEventListener('change', (e) => {
                const files = Array.from(e.target.files).filter(
                    file => file.type === 'application/pdf' || /\.pdf$/i.test(file.name)
                );
                if (files.length > 0) this.stageBulkFiles(files);
                fileInput.value = '';
            });
        }

        document.getElementById('confirmBulkUploadBtn')?.addEventListener('click', (e) => {
            e.preventDefault();
            const assigneeId = document.getElementById('bulkAssigneeSelect')?.value || this.defaultAssigneeId;
            if (this.stagedBulkFiles.length > 0) {
                this.processFiles(this.stagedBulkFiles, assigneeId);
            }
        });

        document.getElementById('clearStagedFilesBtn')?.addEventListener('click', (e) => {
            e.preventDefault();
            this.stagedBulkFiles = [];
            this.renderStagedBulkFiles();
        });

        document.querySelectorAll('.tab-navigation .nav-btn').forEach(btn => {
            btn.addEventListener('click', (e) => {
                this.activeTab = e.currentTarget.getAttribute('data-tab');
                this.checkFormCompleteness();
            });
        });

        document.getElementById('saveManualTransactionBtn')?.addEventListener('click', (e) => {
            e.preventDefault(); // 🔥 ÇÖZÜM 1: Sayfanın aniden yenilenip kodu yarıda kesmesini engeller!
            this.handleManualTransactionSubmit();
        });
        
        document.getElementById('specificManualTransactionType')?.addEventListener('change', () => {
            this._manualOfficialDeadlineDate = null;
            this.updateManualChildOptions();
            this.updateCancellationNoticeFields();
            this.updateManualCalculatedDeadline();
            this.checkFormCompleteness();
        });

        document.getElementById('manualChildTransactionType')?.addEventListener('change', () => {
            this._manualOfficialDeadlineDate = null;
            this.updateManualParentOptions();
            this.updateCancellationNoticeFields();
            this.updateManualCalculatedDeadline();
            this.checkFormCompleteness();
        });

        document.getElementById('manualExistingParentSelect')?.addEventListener('change', () => {
            this.updateManualCalculatedDeadline();
            this.checkFormCompleteness();
        });

        const deliveryEl = document.getElementById('manualTransactionDeliveryDate');
        if (deliveryEl) {
            ['change', 'input'].forEach(evtName => {
                deliveryEl.addEventListener(evtName, () => {
                    this._manualOfficialDeadlineDate = null;
                    this.updateManualCalculatedDeadline();
                });
            });
        }

        this._ensureManualOfficialDeadlineField();
        this.setupManualTransactionListeners();
    }

    setupManualTransactionListeners() {
        const recordSearchInput = document.getElementById('recordSearchInputManual');
        const recordSearchContainer = document.getElementById('searchResultsContainerManual');
        const clearSelectedBtn = document.getElementById('clearSelectedRecordManual');
        
        if (recordSearchInput) {
            recordSearchInput.addEventListener('focus', () => {
                if (!this._isDataLoaded && !this._isLoadingData) {
                    this._isLoadingData = true;
                    this.loadAllData().finally(() => { this._isLoadingData = false; });
                }
            }, { once: true });

            recordSearchInput.addEventListener('input', debounce((e) => this.searchRecords(e.target.value), 100));
            recordSearchInput.addEventListener('blur', () => {
                setTimeout(() => { if (recordSearchContainer) recordSearchContainer.style.display = 'none'; }, 200);
            });
        }

        clearSelectedBtn?.addEventListener('click', (e) => {
            e.preventDefault();
            this.clearSelectedRecordManual();
        });

        const filesManual = document.getElementById('filesManual');
        const filesManualButton = document.getElementById('filesManualButton');
        
        if (filesManual) {
            filesManual.addEventListener('change', (e) => {
                this.handleFileChange(e, 'manual-indexing-pane');
            });
        }

        if (filesManualButton) {
            filesManualButton.addEventListener('click', () => filesManual?.click());
            filesManualButton.addEventListener('dragover', (e) => e.preventDefault());
            filesManualButton.addEventListener('dragleave', (e) => e.preventDefault());
            filesManualButton.addEventListener('drop', (e) => {
                e.preventDefault();
                if(e.dataTransfer.files?.length > 0 && filesManual) {
                    filesManual.files = e.dataTransfer.files;
                    filesManual.dispatchEvent(new Event('change'));
                }
            });
        }

        document.addEventListener('click', (e) => {
            const btn = e.target.closest('.remove-uploaded-file');
            if (btn) {
                const fileId = btn.dataset.fileId;
                const tabKey = btn.dataset.tabKey;
                let files = this.uploadedFilesMap.get(tabKey) || [];
                this.uploadedFilesMap.set(tabKey, files.filter(f => f.id !== fileId));
                this.renderUploadedFilesList(tabKey);
                this.checkFormCompleteness();
            }
        });
    }

    stageBulkFiles(files) {
        files.forEach(file => {
            const exists = this.stagedBulkFiles.some(f => f.name === file.name && f.size === file.size);
            if (!exists) this.stagedBulkFiles.push(file);
        });

        const selectEl = document.getElementById('bulkAssigneeSelect');
        if (selectEl && !selectEl.value) {
            selectEl.value = this.defaultAssigneeId;
        }

        this.renderStagedBulkFiles();
    }

    removeStagedBulkFile(index) {
        this.stagedBulkFiles.splice(index, 1);
        this.renderStagedBulkFiles();
    }

    renderStagedBulkFiles() {
        const box = document.getElementById('bulkUploadStagingBox');
        const listEl = document.getElementById('stagedFilesList');
        const countEl = document.getElementById('stagedFilesCount');
        if (!box || !listEl) return;

        if (this.stagedBulkFiles.length === 0) {
            box.style.display = 'none';
            listEl.innerHTML = '';
            if (countEl) countEl.textContent = '0';
            return;
        }

        box.style.display = 'block';
        if (countEl) countEl.textContent = String(this.stagedBulkFiles.length);

        listEl.innerHTML = this.stagedBulkFiles.map((file, idx) => {
            const extractedNo = this.extractApplicationNumber(file.name);
            return `
                <div class="d-flex justify-content-between align-items-center bg-white border rounded px-3 py-2 mb-1">
                    <div class="text-truncate mr-2">
                        <i class="fas fa-file-pdf text-danger mr-2"></i>
                        <strong class="small text-dark">${file.name}</strong>
                        <span class="badge badge-light border ml-2">${extractedNo ? 'No: ' + extractedNo : 'No Tespit Edilemedi'}</span>
                    </div>
                    <button type="button" class="btn btn-sm btn-light text-danger border"
                            onclick="window.manuelPdfTransactionManager.removeStagedBulkFile(${idx})" title="Listeden Çıkar">
                        <i class="fas fa-times"></i>
                    </button>
                </div>
            `;
        }).join('');
    }

    async processFiles(files, assignedUserId = this.defaultAssigneeId) {
        if (!files || files.length === 0) return;
        if (window.SimpleLoadingController) window.SimpleLoadingController.show({ text: 'Dosyalar Yükleniyor' });
        try {
            const filesCopy = [...files];
            for (const file of filesCopy) {
                await this.uploadFileToSupabase(file, assignedUserId);
            }

            this.stagedBulkFiles = [];
            this.renderStagedBulkFiles();
            const selectEl = document.getElementById('bulkAssigneeSelect');
            if (selectEl) selectEl.value = this.defaultAssigneeId;

            if (window.SimpleLoadingController) {
                window.SimpleLoadingController.showSuccess(`${filesCopy.length} dosya başarıyla yüklendi ve atandı.`);
            }

            await this.fetchManualFiles();

            const mainTabBtn = document.querySelector('[data-tab="bulk-indexing-pane"]');
            if (mainTabBtn) mainTabBtn.click();

            const manualSubTabBtn = document.querySelector('[data-target="manual-uploaded-tab"]');
            if (manualSubTabBtn) {
                document.querySelectorAll('.notification-tab-btn').forEach(b => b.classList.remove('active'));
                document.querySelectorAll('.notification-tab-pane').forEach(p => {
                    p.classList.remove('active');
                    p.style.display = 'none';
                });

                manualSubTabBtn.classList.add('active');
                const targetPane = document.getElementById('manual-uploaded-tab');
                if (targetPane) {
                    targetPane.classList.add('active');
                    targetPane.style.display = 'block';
                }
            }
        } catch (error) {
            if (window.SimpleLoadingController) window.SimpleLoadingController.hide();
            showNotification('Yükleme sırasında bir hata oluştu: ' + error.message, 'error');
        }
    }

    extractApplicationNumber(fileName) {
        if (!fileName) return null;
        const patterns = [ /(\d{4}[-\/\s]\d+)/g, /TR(\d{4}[-\/]\d+)/gi, /(\d{6,})/g ];
        const extractedNumbers = [];
        patterns.forEach(pattern => {
            const matches = fileName.match(pattern);
            if (matches) matches.forEach(match => extractedNumbers.push(match.replace(/^(TR|EP|WO)/i, '').trim()));
        });
        return extractedNumbers.length > 0 ? extractedNumbers[0] : null;
    }

    async uploadFileToSupabase(file, assignedUserId = this.defaultAssigneeId) {
        if (file._isProcessing) return;
        file._isProcessing = true;

        try {
            const id = generateUUID();
            const cleanName = file.name.replace(/[^a-zA-Z0-9.\-_]/g, '_');
            const storagePath = `incoming_documents/${this.currentUser.id}/${Date.now()}_${cleanName}`;

            const { error: uploadError } = await supabase.storage.from(STORAGE_BUCKET).upload(storagePath, file);
            if (uploadError) throw uploadError;

            const { data: urlData } = supabase.storage.from(STORAGE_BUCKET).getPublicUrl(storagePath);
            const extractedAppNumber = this.extractApplicationNumber(file.name);

            const pdfData = {
                id: id,
                file_name: file.name,
                file_url: urlData.publicUrl,
                file_path: storagePath,
                document_source: 'manual',
                status: 'pending',
                application_number: extractedAppNumber || null,
                ip_record_id: null,
                user_id: this.currentUser.id,
                assigned_user_id: assignedUserId || this.defaultAssigneeId,
                created_at: new Date().toISOString()
            };

            const { error: dbError } = await supabase.from(INCOMING_DOCS_COLLECTION).insert(pdfData);
            if (dbError) throw dbError;

            return pdfData;
        } catch (error) {
            throw error;
        }
    }

    async fetchManualFiles() {
        if (!this.currentUser) return;
        let query = supabase.from(INCOMING_DOCS_COLLECTION)
            .select('*')
            .eq('document_source', 'manual')
            .eq('status', 'pending');

        // Superadmin veya Selcan değilse DB'den sadece kendisine atanmış manuel evrakları çek
        if (!this.canViewAllDocs) {
            query = query.eq('assigned_user_id', this.currentUser.id);
        }

        const { data, error } = await query.order('created_at', { ascending: false });

        if (!error) this.processFetchedFiles(data || []);
    }

    setupRealtimeListener() {
        if (!this.currentUser) return;

        this.fetchManualFiles();

        this.unsubscribe = supabase.channel('incoming_documents_changes')
            .on('postgres_changes', { event: '*', schema: 'public', table: INCOMING_DOCS_COLLECTION }, () => {
                this.fetchManualFiles();
                window.etebsManager?.loadAndProcessDocuments?.(true);
            })
            .subscribe();
    }

    processFetchedFiles(data) {
        this.uploadedFiles = data.map(doc => ({
            id: doc.id,
            fileName: doc.file_name,
            fileUrl: doc.file_url,
            filePath: doc.file_path,
            extractedAppNumber: doc.application_number,
            status: doc.status,
            uploadedByUserId: doc.user_id,
            assigned_user_id: doc.assigned_user_id || this.defaultAssigneeId
        }));
        this.updateUI();
    }

    async reassignManualFile(fileId, newAssigneeId) {
        try {
            const { error } = await supabase
                .from(INCOMING_DOCS_COLLECTION)
                .update({ assigned_user_id: newAssigneeId })
                .eq('id', fileId)
                .eq('status', 'pending');

            if (error) throw error;

            const item = this.uploadedFiles.find(f => f.id === fileId);
            if (item) item.assigned_user_id = newAssigneeId;

            this.updateUI();
            showNotification('İndeksleme sorumlusu güncellendi.', 'success');
        } catch (err) {
            showNotification('Atama güncellenemedi: ' + err.message, 'error');
        }
    }

    updateUI() {
        const allPendingFiles = this.uploadedFiles.filter(f => f.status === 'pending');
        const onlyMine = !this.canViewAllDocs || Boolean(window.etebsManager?.onlyMyAssigned);
        const visibleFiles = onlyMine
            ? allPendingFiles.filter(f => (f.assigned_user_id || this.defaultAssigneeId) === this.currentUser?.id)
            : allPendingFiles;

        if (typeof window.syncIndexingCounters === 'function') {
            window.syncIndexingCounters();
        } else {
            const badge = document.getElementById('manualUploadedBadge');
            if (badge) badge.textContent = visibleFiles.length;
        }

        const container = document.getElementById('manualUploadedList');
        if (!container) return;

        if (visibleFiles.length === 0) {
            container.innerHTML = '<div style="padding:20px; text-align:center; color:#999;">Liste boş</div>';
            return;
        }

        container.innerHTML = visibleFiles.map(file => {
            const qParam = file.extractedAppNumber ? `&q=${encodeURIComponent(file.extractedAppNumber)}` : '';
            const currentAssignee = file.assigned_user_id || this.defaultAssigneeId;
            const isMine = currentAssignee === this.currentUser?.id;

            const optionsHtml = this.assignableUsers.map(u => {
                const name = u.display_name || u.email;
                return `<option value="${u.id}" ${u.id === currentAssignee ? 'selected' : ''}>${name}</option>`;
            }).join('');

            return `
            <div class="pdf-list-item" style="border-left: 4px solid ${isMine ? '#e74a3b' : '#0d6efd'};">
                <div style="display:flex; align-items:center; flex:1; min-width:0;">
                    <div class="pdf-icon"><i class="fas fa-file-pdf fa-2x text-danger mr-3"></i></div>
                    <div class="pdf-details" style="min-width:0;">
                        <div class="pdf-name text-truncate" style="font-weight: bold;">
                            ${file.fileName}
                            ${isMine ? '<span class="badge badge-danger ml-2">Size Atandı</span>' : ''}
                        </div>
                        <div class="pdf-meta text-muted small">
                            ${file.extractedAppNumber ? `No: <strong>${file.extractedAppNumber}</strong>` : 'No Bulunamadı'}
                        </div>
                    </div>
                </div>
                <div class="d-flex align-items-center" style="gap: 10px;">
                    <div class="d-flex align-items-center">
                        <small class="text-muted mr-1 font-weight-bold">İndeksleyecek:</small>
                        <select class="form-control form-control-sm manual-assignee-select"
                                style="width: auto; min-width: 165px; height: 32px; padding: 2px 8px; font-size: 0.82rem;"
                                onchange="window.manuelPdfTransactionManager.reassignManualFile('${file.id}', this.value)">
                            ${optionsHtml}
                        </select>
                    </div>
                    <div class="pdf-actions">
                        <button class="btn btn-light btn-sm pdf-action-btn" title="Görüntüle" onclick="window.open('${file.fileUrl}', '_blank')">
                            <i class="fas fa-eye"></i>
                        </button>
                        <button class="btn btn-primary btn-sm pdf-action-btn" title="İndeksle" onclick="window.location.href='indexing-detail.html?pdfId=${file.id}${qParam}'">
                            <i class="fas fa-edit"></i>
                        </button>
                        <button class="btn btn-light btn-sm pdf-action-btn pdf-action-danger" title="Sil" onclick="window.manuelPdfTransactionManager.deleteFilePermanently('${file.id}')">
                            <i class="fas fa-trash"></i>
                        </button>
                    </div>
                </div>
            </div>
            `;
        }).join('');
    }

    async deleteFilePermanently(fileId) {
        if (!confirm('Dosyayı kalıcı olarak silmek istiyor musunuz?')) return;
        
        try {
            const fileToDelete = this.uploadedFiles.find(f => f.id === fileId);
            if (!fileToDelete) return;

            if (fileToDelete.filePath) {
                await supabase.storage.from(STORAGE_BUCKET).remove([fileToDelete.filePath]);
            }
            
            const { error } = await supabase.from(INCOMING_DOCS_COLLECTION).delete().eq('id', fileId);
            if (error) throw error;
            
            showNotification('Dosya başarıyla silindi.', 'success');

            await this.fetchManualFiles();

        } catch (error) { 
            console.error('Silme hatası:', error);
            showNotification('Silme işlemi sırasında hata oluştu.', 'error'); 
        }
    }

    async _resolveRecordImageUrl(record) {
        const potentialPath = record.imagePath || record.brandImageUrl || record.image || record.logo || record.imageUrl;
        if (!potentialPath) return null;

        if (typeof potentialPath === 'string' && (potentialPath.startsWith('http') || potentialPath.startsWith('data:'))) {
            return potentialPath;
        }

        try {
            const { data } = supabase.storage.from('brand_images').getPublicUrl(potentialPath);
            return data ? data.publicUrl : null;
        } catch (e) {
            return null;
        }
    }

    async searchRecords(queryText) {
        const container = document.getElementById('searchResultsContainerManual');
        if (!container) return;

        const rawQuery = (queryText || '').trim();
        // En az 3 karakter girmeden arama yapma
        if (rawQuery.length < 3) { 
            container.style.display = 'none'; 
            return; 
        }

        // Yükleniyor animasyonunu göster
        container.innerHTML = '<div style="padding: 15px; text-align: center; color: #4e73df; font-weight: 600;"><i class="fas fa-spinner fa-spin mr-2"></i>Kayıtlar aranıyor...</div>';
        container.style.display = 'block';

        try {
            // 1. ADIM: MÜŞTERİ PORTFÖYÜNDE ARA (WIPO/ARIPO IR ve ülke kodu dahil)
            const { data: portfolioData, error: pError } = await supabase
                .from('portfolio_list_view')
                .select('id, application_number, wipo_ir, aripo_ir, country_code, brand_name, origin, status, record_owner_type, applicants_json')
                .or(`application_number.ilike.%${rawQuery}%,brand_name.ilike.%${rawQuery}%,wipo_ir.ilike.%${rawQuery}%,aripo_ir.ilike.%${rawQuery}%`)
                .limit(15);

            if (pError) console.error("Portföy arama hatası:", pError);

            // 2. ADIM: YAYINLANAN BÜLTENLERDE (trademark_bulletin_records) ARA
            const { data: bulletinData, error: bError } = await supabase
                .from('trademark_bulletin_records')
                .select('id, application_number, brand_name, bulletin_id, application_date, image_url')
                .or(`application_number.ilike.%${rawQuery}%,brand_name.ilike.%${rawQuery}%`)
                .limit(10);

            if (bError) console.error("Bülten arama hatası:", bError);

            // 3. ADIM: SONUÇLARI HARMANLA VE EKRANA ÇİZ
            container.innerHTML = '';
            let hasResults = false;

            // --- Portföy Sonuçlarını Çiz ---
            if (portfolioData && portfolioData.length > 0) {
                hasResults = true;
                
                // 🔥 ÇÖZÜM: innerHTML yerine element oluşturarak ekliyoruz (Event Listener'lar silinmesin diye)
                const header = document.createElement('div');
                header.className = 'dropdown-header text-primary font-weight-bold bg-light border-bottom';
                header.style.cssText = 'padding: 8px 15px; text-transform: uppercase; font-size: 0.75rem; letter-spacing: 0.05em;';
                header.innerHTML = '<i class="fas fa-briefcase mr-1"></i> Müşteri Portföyü';
                container.appendChild(header);
                
                portfolioData.forEach(record => {
                    const item = document.createElement('div');
                    item.className = 'search-result-item';
                    item.style.cssText = `padding: 10px 15px; cursor: pointer; border-bottom: 1px solid #eee; transition: background 0.2s;`;
                    
                    const title = record.brand_name || '(İsimsiz)';
                    const appNo = record.application_number || record.wipo_ir || record.aripo_ir || '-';
                    const originStr = record.origin || 'TÜRKPATENT';
                    const countryStr = record.country_code || '';

                    // Tıklama efekti için hover olayı
                    item.onmouseover = () => item.style.background = '#f8f9fa';
                    item.onmouseout = () => item.style.background = 'transparent';

                    item.innerHTML = `
                        <div style="flex-grow: 1;">
                            <div style="font-weight: 600; color: #1e3c72; margin-bottom: 3px;">${appNo}</div>
                            <div style="font-size: 0.9em; color: #555;"><span class="text-truncate d-inline-block" style="max-width: 250px; vertical-align: bottom;">${title}</span> <span class="badge badge-light border ml-1">${originStr}</span></div>
                        </div>`;
                        
                    // 🔥 ÇÖZÜM: 'click' yerine 'mousedown' kullanarak input blur olayının menüyü erken kapatmasını engelliyoruz
                    item.addEventListener('mousedown', (e) => { 
                        e.preventDefault();
                        this.selectRecord({
                            id: record.id,
                            title: title,
                            applicationNumber: appNo,
                            origin: originStr,
                            country_code: countryStr,
                            recordOwnerType: record.record_owner_type,
                            client_id: record.client_id,
                            applicants_json: record.applicants_json,
                            _isBulletin: false // Portföy kaydı
                        }); 
                        container.style.display = 'none'; 
                    });
                    container.appendChild(item);
                });
            }

            // --- Bülten Sonuçlarını Çiz ---
            if (bulletinData && bulletinData.length > 0) {
                hasResults = true;
                
                if (portfolioData && portfolioData.length > 0) {
                    const divider = document.createElement('div');
                    divider.className = 'dropdown-divider my-0';
                    container.appendChild(divider);
                }
                
                const header = document.createElement('div');
                header.className = 'dropdown-header text-danger font-weight-bold bg-light border-bottom';
                header.style.cssText = 'padding: 8px 15px; text-transform: uppercase; font-size: 0.75rem; letter-spacing: 0.05em;';
                header.innerHTML = '<i class="fas fa-newspaper mr-1"></i> TPE Bülten Kayıtları';
                container.appendChild(header);
                
                bulletinData.forEach(record => {
                    const item = document.createElement('div');
                    item.className = 'search-result-item';
                    item.style.cssText = `padding: 10px 15px; cursor: pointer; border-bottom: 1px solid #eee; transition: background 0.2s;`;
                    
                    const title = record.brand_name || '(İsimsiz)';
                    const appNo = record.application_number || '-';

                    item.onmouseover = () => item.style.background = '#fff5f5';
                    item.onmouseout = () => item.style.background = 'transparent';

                    item.innerHTML = `
                        <div style="flex-grow: 1;">
                            <div style="font-weight: 600; color: #e74a3b; margin-bottom: 3px;">${appNo}</div>
                            <div style="font-size: 0.9em; color: #555;"><span class="text-truncate d-inline-block" style="max-width: 200px; vertical-align: bottom;">${title}</span> <span class="badge badge-secondary ml-1 float-right mt-1">Bülten: ${record.bulletin_id || '-'}</span></div>
                        </div>`;
                        
                    item.addEventListener('mousedown', (e) => { 
                        e.preventDefault();
                        this.selectRecord({
                            id: record.id,
                            title: title,
                            applicationNumber: appNo,
                            applicationDate: record.application_date,
                            imagePath: record.image_url,
                            _isBulletin: true // Tıklanınca bülteni portföye eklemesini sağlayacak tetikleyici
                        }); 
                        container.style.display = 'none'; 
                    });
                    container.appendChild(item);
                });
            }

            if (!hasResults) {
                container.innerHTML = '<div style="padding: 15px; text-align: center; color: #858796;">Bu kriterlere uygun kayıt bulunamadı.</div>';
            }

        } catch (error) {
            console.error("Arama motoru hatası:", error);
            container.innerHTML = '<div style="padding: 15px; text-align: center; color: #e74a3b;"><i class="fas fa-exclamation-circle mr-1"></i> Arama sırasında bir hata oluştu.</div>';
        }
    }

    async selectRecord(record) {
        this.selectedRecordManual = record;
        const inputElement = document.getElementById('recordSearchInputManual');
        if (inputElement) inputElement.value = ''; 

        document.getElementById('selectedRecordEmptyManual').style.display = 'none';
        document.getElementById('selectedRecordContainerManual').style.display = 'block';
        document.getElementById('selectedRecordLabelManual').textContent = record.title || record.markName || '(İsimsiz)';
        document.getElementById('selectedRecordNumberManual').textContent = record.applicationNumber || record.applicationNo || '-';

        const imgEl = document.getElementById('selectedRecordImageManual');
        const phEl = document.getElementById('selectedRecordPlaceholderManual');
        if (imgEl) { imgEl.style.display = 'none'; imgEl.src = ''; }
        if (phEl) phEl.style.display = 'flex';

        try {
            const imageUrl = await this._resolveRecordImageUrl(record);
            if (imageUrl && imgEl) {
                imgEl.src = imageUrl;
                imgEl.style.display = 'block';
                if (phEl) phEl.style.display = 'none';
            }
        } catch (err) {}

        this.populateManualTransactionTypeSelect();
        
        this._manualOfficialDeadlineDate = null;
        this.currentRecordTransactions = [];
        ipRecordsService.getRecordTransactions(record.id).then(res => {
            if(res.success) this.currentRecordTransactions = res.data || [];
            this.updateManualCalculatedDeadline();
        });
        this._syncManualOfficialDeadlineEditability();
        this.updateManualCalculatedDeadline();
        this.checkFormCompleteness();
    }

    clearSelectedRecordManual() {
        this.selectedRecordManual = null;
        this._manualOfficialDeadlineDate = null;
        document.getElementById('selectedRecordContainerManual').style.display = 'none';
        document.getElementById('selectedRecordEmptyManual').style.display = 'block';
        this._syncManualOfficialDeadlineEditability();
        this.updateManualCalculatedDeadline();
        this.checkFormCompleteness();
    }

    _isTurkpatentManualRecord(record = this.selectedRecordManual) {
        if (!record) return true;
        if (record._isSuit || record.entityType === 'suit') return true;
        if (record._isBulletin) return true;

        const rawOrigin = String(record.origin || '').toLocaleUpperCase('tr-TR').trim();
        const rawCountry = String(record.country_code || record.countryCode || record.country || '').toUpperCase().trim();

        if (!rawOrigin || rawOrigin === '-') {
            return !rawCountry || rawCountry === 'TR' || rawCountry === 'TUR' || rawCountry === 'TURKEY';
        }
        return ['TÜRKPATENT', 'TURKPATENT', 'TPE', 'TP', 'TR', 'YURTİÇİ', 'YURTICI'].includes(rawOrigin);
    }

    _parseManualDate(rawVal) {
        if (!rawVal) return null;
        if (rawVal instanceof Date) {
            if (isNaN(rawVal.getTime())) return null;
            const c = new Date(rawVal);
            c.setHours(0, 0, 0, 0);
            return c;
        }
        const s = String(rawVal).trim();
        const trMatch = s.match(/^(\d{1,2})\.(\d{1,2})\.(\d{4})$/);
        if (trMatch) {
            const d = new Date(Number(trMatch[3]), Number(trMatch[2]) - 1, Number(trMatch[1]));
            d.setHours(0, 0, 0, 0);
            return isNaN(d.getTime()) ? null : d;
        }
        const isoMatch = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
        if (isoMatch) {
            const d = new Date(Number(isoMatch[1]), Number(isoMatch[2]) - 1, Number(isoMatch[3]));
            d.setHours(0, 0, 0, 0);
            return isNaN(d.getTime()) ? null : d;
        }
        return null;
    }

    _calculateManualOperationalDueDate(officialDueDate, isNonTurkpatent = false) {
        const official = new Date(officialDueDate);
        official.setHours(0, 0, 0, 0);

        let operational = new Date(official);

        if (isNonTurkpatent) {
            const today = new Date();
            today.setHours(0, 0, 0, 0);
            const twoMonthsFromToday = addMonthsToDate(today, 2);
            twoMonthsFromToday.setHours(0, 0, 0, 0);

            if (official < twoMonthsFromToday) {
                operational.setDate(operational.getDate() - 15);
            } else {
                operational = addMonthsToDate(official, -1);
            }
        } else {
            operational.setDate(operational.getDate() - 3);
        }

        while (isWeekend(operational) || isHoliday(operational, TURKEY_HOLIDAYS)) {
            operational.setDate(operational.getDate() - 1);
        }
        return operational;
    }

    _ensureManualOfficialDeadlineField() {
        if (document.getElementById('manualOfficialDeadlineGroup')) return;
        const deliveryInput = document.getElementById('manualTransactionDeliveryDate');
        const deliveryGroup = deliveryInput?.closest('.form-group');
        if (!deliveryGroup) return;

        const groupHtml = `
            <div class="form-group" id="manualOfficialDeadlineGroup">
                <label class="form-label text-danger font-weight-bold">Resmi Son Cevap Tarihi</label>
                <div class="input-group shadow-sm">
                    <div class="input-group-prepend">
                        <span class="input-group-text bg-white border-danger"><i class="fas fa-hourglass-end text-danger"></i></span>
                    </div>
                    <input type="text" id="manualCalculatedDeadlineDisplay" class="form-control border-left-0 pl-0 border-danger text-danger font-weight-bold bg-white" readonly placeholder="Otomatik hesaplanır">
                </div>
                <small id="manualOfficialDeadlineHint" class="form-text mt-1"></small>
            </div>
        `;
        deliveryGroup.insertAdjacentHTML('afterend', groupHtml);
    }

    _syncManualOfficialDeadlineEditability() {
        this._ensureManualOfficialDeadlineField();
        const groupEl = document.getElementById('manualOfficialDeadlineGroup');
        const displayInput = document.getElementById('manualCalculatedDeadlineDisplay');
        if (!displayInput) return;

        const isSuit = Boolean(this.selectedRecordManual?._isSuit);
        if (groupEl) groupEl.style.display = isSuit ? 'none' : 'block';

        const isEditable = Boolean(this.selectedRecordManual) && !isSuit && !this._isTurkpatentManualRecord(this.selectedRecordManual);

        if (!isEditable && displayInput._flatpickr) {
            const cur = displayInput.value;
            displayInput._flatpickr.destroy();
            displayInput.value = cur;
        }

        if (isEditable) {
            displayInput.removeAttribute('readonly');
            displayInput.style.cursor = 'pointer';
            displayInput.placeholder = 'gg.aa.yyyy (Değiştirilebilir)';

            if (window.flatpickr && !displayInput._flatpickr) {
                window.flatpickr(displayInput, {
                    dateFormat: 'd.m.Y',
                    allowInput: true,
                    clickOpens: true,
                    locale: 'tr',
                    onChange: (selectedDates) => {
                        if (selectedDates && selectedDates[0]) {
                            const d = new Date(selectedDates[0]);
                            d.setHours(0, 0, 0, 0);
                            this._manualOfficialDeadlineDate = d;
                            this._renderManualDeadlineHint(d, true);
                        }
                    },
                    onClose: (_selectedDates, dateStr) => {
                        const parsed = this._parseManualDate(dateStr);
                        if (parsed) {
                            this._manualOfficialDeadlineDate = parsed;
                            this._renderManualDeadlineHint(parsed, true);
                        } else if (!dateStr || !dateStr.trim()) {
                            this._manualOfficialDeadlineDate = null;
                        }
                    }
                });
            }
        } else {
            displayInput.setAttribute('readonly', 'readonly');
            displayInput.style.cursor = 'default';
            displayInput.placeholder = 'Otomatik hesaplanır';
        }
    }

    _renderManualDeadlineHint(officialDate, isNonTP) {
        const hint = document.getElementById('manualOfficialDeadlineHint');
        if (!hint) return;
        if (!officialDate || isNaN(officialDate.getTime())) {
            hint.innerHTML = isNonTP
                ? '<span class="text-info"><i class="fas fa-edit mr-1"></i>Yurtdışı menşeli dosya: Resmi son tarihi takvimden seçebilir veya gg.aa.yyyy olarak değiştirebilirsiniz.</span>'
                : '';
            return;
        }
        const opDate = this._calculateManualOperationalDueDate(officialDate, isNonTP);
        const opStr = opDate.toLocaleDateString('tr-TR', { day: '2-digit', month: '2-digit', year: 'numeric' });
        if (isNonTP) {
            hint.innerHTML = `<span class="text-primary font-weight-bold"><i class="fas fa-edit mr-1"></i>Menşe TÜRKPATENT dışı (Değiştirilebilir)</span> · <span class="text-dark">Operasyonel Son Tarih: <strong>${opStr}</strong></span>`;
        } else {
            hint.innerHTML = `<span class="text-muted">Operasyonel Son Tarih: <strong>${opStr}</strong></span>`;
        }
    }

    updateManualCalculatedDeadline() {
        this._syncManualOfficialDeadlineEditability();
        const displayInput = document.getElementById('manualCalculatedDeadlineDisplay');
        if (!displayInput) return;

        const isNonTP = Boolean(this.selectedRecordManual) && !this._isTurkpatentManualRecord(this.selectedRecordManual);
        const parentTypeId = document.getElementById('specificManualTransactionType')?.value || '';
        const childTypeId = document.getElementById('manualChildTransactionType')?.value || '';
        const targetTypeId = childTypeId || parentTypeId;
        const rawDelivery = document.getElementById('manualTransactionDeliveryDate')?.value || '';

        if (!targetTypeId) {
            if (displayInput._flatpickr) displayInput._flatpickr.clear();
            displayInput.value = '';
            this._renderManualDeadlineHint(null, isNonTP);
            return;
        }

        if (isNonTP && this._manualOfficialDeadlineDate instanceof Date && !isNaN(this._manualOfficialDeadlineDate.getTime())) {
            const fmt = this._manualOfficialDeadlineDate.toLocaleDateString('tr-TR', { day: '2-digit', month: '2-digit', year: 'numeric' });
            if (displayInput._flatpickr) displayInput._flatpickr.setDate(this._manualOfficialDeadlineDate, false);
            else displayInput.value = fmt;
            this._renderManualDeadlineHint(this._manualOfficialDeadlineDate, true);
            return;
        }

        const deliveryDate = this._parseManualDate(rawDelivery);
        if (!deliveryDate) {
            if (displayInput._flatpickr) displayInput._flatpickr.clear();
            displayInput.value = '';
            this._renderManualDeadlineHint(null, isNonTP);
            return;
        }

        const typeObj = this.allTransactionTypes.find(t => String(t.id) === String(targetTypeId));
        let duePeriod = typeObj ? (typeObj.due_period !== undefined ? typeObj.due_period : typeObj.duePeriod) : 0;
        duePeriod = Number(duePeriod) || 0;

        if (!typeObj || duePeriod === 0) {
            if (displayInput._flatpickr) displayInput._flatpickr.clear();
            displayInput.value = isNonTP ? '' : 'Son Süre Hesaplanmaz';
            if (isNonTP) displayInput.placeholder = 'Süre girilmedi (Seçmek için tıklayın)';
            this._renderManualDeadlineHint(null, isNonTP);
            return;
        }

        let officialDate = addMonthsToDate(deliveryDate, duePeriod);
        officialDate = findNextWorkingDay(officialDate, TURKEY_HOLIDAYS);

        const formatted = officialDate.toLocaleDateString('tr-TR', { day: '2-digit', month: '2-digit', year: 'numeric' });
        if (displayInput._flatpickr) displayInput._flatpickr.setDate(officialDate, false);
        else displayInput.value = formatted;

        this._renderManualDeadlineHint(officialDate, isNonTP);
    }

    populateManualTransactionTypeSelect() {
        const select = document.getElementById('specificManualTransactionType');
        if (!select) return;
        select.innerHTML = '<option value="" disabled selected>İşlem türü seçin...</option>';
        this.allTransactionTypes.filter(t => t.hierarchy === 'parent' || !t.hierarchy).forEach(type => {
            const option = document.createElement('option');
            option.value = type.id; option.textContent = type.alias || type.name;
            select.appendChild(option);
        });
    }

    updateManualChildOptions() {
        const parentTypeSelect = document.getElementById('specificManualTransactionType');
        const childTypeSelect = document.getElementById('manualChildTransactionType');
        const parentContainer = document.getElementById('manualParentSelectContainer');

        childTypeSelect.innerHTML = '<option value="">-- Sadece Ana İşlem Oluştur --</option>';
        childTypeSelect.disabled = true;
        if(parentContainer) parentContainer.style.display = 'none';

        const parentTypeObj = this.allTransactionTypes.find(t => String(t.id) === parentTypeSelect.value);
        if (!parentTypeObj) return; 

        let allowedChildIds = [];
        if (Array.isArray(parentTypeObj.index_manuel) && parentTypeObj.index_manuel.length > 0) {
            allowedChildIds = parentTypeObj.index_manuel.map(String);
        } else if (Array.isArray(parentTypeObj.index_file) && parentTypeObj.index_file.length > 0) {
            allowedChildIds = parentTypeObj.index_file.map(String);
        } else if (Array.isArray(parentTypeObj.allowed_child_types)) {
            allowedChildIds = parentTypeObj.allowed_child_types.map(String);
        }

        const allowedChildTypes = this.allTransactionTypes.filter(t => allowedChildIds.includes(String(t.id)));

        if (allowedChildTypes.length > 0) {
            allowedChildTypes.forEach(type => {
                const opt = document.createElement('option');
                opt.value = type.id; opt.textContent = type.alias || type.name;
                childTypeSelect.appendChild(opt);
            });
            childTypeSelect.disabled = false;
        }
    }

    updateCancellationNoticeFields() {
        const typeId = document.getElementById('manualChildTransactionType')?.value;
        const section = document.getElementById('manualCancellationNoticeSection');
        if (section) section.style.display = String(typeId) === '99' ? 'block' : 'none';
    }

    updateManualParentOptions() {
        const parentTypeSelect = document.getElementById('specificManualTransactionType');
        const childTypeSelect = document.getElementById('manualChildTransactionType');
        const parentContainer = document.getElementById('manualParentSelectContainer');
        const parentSelect = document.getElementById('manualExistingParentSelect');

        if (!childTypeSelect.value) {
            parentContainer.style.display = 'none';
            parentSelect.innerHTML = '<option value="">-- Ana İşlem Seçin --</option>';
            return;
        }

        parentContainer.style.display = 'block';
        parentSelect.innerHTML = '';

        const existingParents = this.currentRecordTransactions.filter(t => String(t.type) === parentTypeSelect.value && (t.transactionHierarchy === 'parent' || !t.transactionHierarchy));

        if (existingParents.length === 0) {
            const opt = document.createElement('option');
            opt.value = "CREATE_NEW"; opt.textContent = "⚠️ Mevcut İşlem Yok - Önce Yeni Ana İşlem Yaratıp Bağla";
            parentSelect.appendChild(opt);
        } else {
            existingParents.forEach(t => {
                const opt = document.createElement('option');
                opt.value = t.id; opt.textContent = `${t.description || 'İşlem'} (${new Date(t.timestamp).toLocaleDateString('tr-TR')})`;
                parentSelect.appendChild(opt);
            });
        }
    }

    handleFileChange(event, tabKey) {
        const files = Array.from(event.target.files);
        if (!this.uploadedFilesMap.has(tabKey)) this.uploadedFilesMap.set(tabKey, []);
        
        const currentFiles = this.uploadedFilesMap.get(tabKey);
        files.forEach(file => {
            currentFiles.push({ id: `temp_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`, fileObject: file, documentDesignation: '' });
        });
        
        this.renderUploadedFilesList(tabKey);
        this.checkFormCompleteness();
    }

    renderUploadedFilesList(tabKey) {
        const container = document.getElementById('fileListManual');
        if (!container) return;
        const files = this.uploadedFilesMap.get(tabKey) || [];
        
        container.innerHTML = files.map(file => `
            <div class="file-item" style="display:flex; justify-content:space-between; border:1px solid #ccc; padding:10px; margin-bottom:5px;">
                <div><i class="fas fa-file-pdf text-danger mr-2"></i>${file.fileObject.name}</div>
                <button type="button" class="btn btn-sm btn-light remove-uploaded-file" data-file-id="${file.id}" data-tab-key="${tabKey}">
                    <i class="fas fa-times text-danger"></i>
                </button>
            </div>
        `).join('');
    }

    checkFormCompleteness() {
        if (this.activeTab !== 'manual-indexing-pane') return;
        const parentType = document.getElementById('specificManualTransactionType')?.value;
        const childType = document.getElementById('manualChildTransactionType')?.value;
        const existingParent = document.getElementById('manualExistingParentSelect')?.value;

        let canSubmit = this.selectedRecordManual !== null && parentType && parentType !== "";
        if (childType && !existingParent) canSubmit = false;
        
        const btn = document.getElementById('saveManualTransactionBtn');
        if (btn) { btn.disabled = !canSubmit; btn.style.opacity = canSubmit ? '1' : '0.6'; }
    }

    async _addTransaction(recordId, txData) {
        const txId = generateUUID();
        const payload = {
            id: txId, 
            ip_record_id: recordId, 
            transaction_type_id: String(txData.type),
            transaction_hierarchy: txData.transactionHierarchy || 'parent', 
            parent_id: txData.parentId || null,
            description: txData.description || '', 
            note: txData.notes || null,
            transaction_date: txData.date || new Date().toISOString(),
            user_id: this.currentUser.id, 
            user_email: this.currentUser.email,
            task_id: txData.taskId || null, // 🔥 GÖREV BAĞLANTISI
            created_at: new Date().toISOString()
        };
        
        const { error } = await supabase.from('transactions').insert(payload);
        if (error) return { success: false, error: error.message };

        if (txData.documents && txData.documents.length > 0) {
            const docInserts = txData.documents.map(d => ({
                transaction_id: txId, 
                document_name: d.name, 
                document_url: d.url, 
                document_type: d.type || 'application/pdf',
                document_designation: d.documentDesignation || null // 🔥 YENİ: Mail toplayıcı için etiket ataması
            }));
            await supabase.from('transaction_documents').insert(docInserts);
        }
        return { success: true, id: txId };
    }

    // 🔥 YENİ: İki Aşamalı Yenileme Tarihi Modal Yöneticisi
    _promptRenewalDateUpdate(currentDateStr) {
        return new Promise((resolve, reject) => {
            let modalEl = document.getElementById('renewalDateUpdateModal');
            if (!modalEl) {
                const modalHtml = `
                <div class="modal fade" id="renewalDateUpdateModal" tabindex="-1" role="dialog" aria-hidden="true" data-backdrop="static" data-keyboard="false" style="z-index: 1060;">
                    <div class="modal-dialog modal-dialog-centered" role="document">
                        <div class="modal-content">
                            <div class="modal-header bg-primary text-white">
                                <h5 class="modal-title"><i class="fas fa-calendar-check mr-2"></i>Yenileme Tarihi Güncellemesi</h5>
                            </div>
                            <div class="modal-body text-dark">
                                <div id="renewalModalStep1">
                                    <p class="mb-2"><strong>Yenileme Kabul Kararı</strong> kaydediyorsunuz.</p>
                                    <p class="mb-2">Mevcut Yenileme Tarihi: <strong id="currentRenewalDateText" class="text-danger">-</strong></p>
                                    <p class="mb-4">Sistemdeki yenileme tarihine otomatik 10 yıl ekleyerek <strong id="proposedRenewalDateText" class="text-success">-</strong> yapmak ister misiniz?</p>
                                    <div class="d-flex justify-content-end">
                                        <button type="button" class="btn btn-outline-secondary mr-2" id="btnRenewalNo">Hayır, Geç</button>
                                        <button type="button" class="btn btn-primary" id="btnRenewalYes">Evet, Güncelle</button>
                                    </div>
                                </div>
                                <div id="renewalModalStep2" style="display: none;">
                                    <p class="mb-3">Lütfen kaydedilecek yeni yenileme tarihini kontrol edin veya düzenleyin:</p>
                                    <div class="form-group">
                                        <label class="font-weight-bold text-primary">Yeni Yenileme Tarihi</label>
                                        <input type="date" id="newRenewalDateInput" class="form-control form-control-lg border-primary shadow-sm">
                                    </div>
                                    <div class="d-flex justify-content-end mt-4">
                                        <button type="button" class="btn btn-secondary mr-2" id="btnRenewalCancel">İptal ve Geri Dön</button>
                                        <button type="button" class="btn btn-success font-weight-bold" id="btnRenewalConfirm"><i class="fas fa-check mr-1"></i> Tarihi Güncelle ve İşlemi Kaydet</button>
                                    </div>
                                </div>
                            </div>
                        </div>
                    </div>
                </div>`;
                document.body.insertAdjacentHTML('beforeend', modalHtml);
                modalEl = document.getElementById('renewalDateUpdateModal');
            }

            const step1 = document.getElementById('renewalModalStep1');
            const step2 = document.getElementById('renewalModalStep2');
            
            let curDate = new Date();
            let hasValidCurrentDate = false;
            if (currentDateStr) {
                const parsed = new Date(currentDateStr);
                if (!isNaN(parsed)) { curDate = parsed; hasValidCurrentDate = true; }
            }
            
            const formatDateTR = (d) => d.toLocaleDateString('tr-TR', { day: '2-digit', month: '2-digit', year: 'numeric' });
            const formatDateInput = (d) => {
                const tzOffset = d.getTimezoneOffset() * 60000;
                return new Date(d - tzOffset).toISOString().split('T')[0];
            };

            const proposedDate = new Date(curDate);
            proposedDate.setFullYear(proposedDate.getFullYear() + 10);
            
            document.getElementById('currentRenewalDateText').textContent = hasValidCurrentDate ? formatDateTR(curDate) : "Belirtilmemiş";
            document.getElementById('proposedRenewalDateText').textContent = formatDateTR(proposedDate);
            document.getElementById('newRenewalDateInput').value = formatDateInput(proposedDate);
            
            step1.style.display = 'block';
            step2.style.display = 'none';

            // 🔥 ÇÖZÜM: jQuery ($) ve Swal kaldırıldı, hata yaratmayan Vanilla JS eklendi
            const hideModal = () => {
                modalEl.classList.remove('show');
                modalEl.style.display = 'none';
                document.body.classList.remove('modal-open');
                const backdrop = document.querySelector('.modal-backdrop');
                if (backdrop) backdrop.remove();
            };

            const showModal = () => {
                modalEl.classList.add('show');
                modalEl.style.display = 'block';
                document.body.classList.add('modal-open');
                if (!document.querySelector('.modal-backdrop')) {
                    const backdrop = document.createElement('div');
                    backdrop.className = 'modal-backdrop fade show';
                    document.body.appendChild(backdrop);
                }
            };
            
            document.getElementById('btnRenewalNo').onclick = () => { hideModal(); resolve({ shouldUpdate: false }); };
            document.getElementById('btnRenewalYes').onclick = () => { step1.style.display = 'none'; step2.style.display = 'block'; };
            document.getElementById('btnRenewalCancel').onclick = () => { hideModal(); reject(new Error("İptal")); };
            document.getElementById('btnRenewalConfirm').onclick = () => {
                const finalDate = document.getElementById('newRenewalDateInput').value;
                if (!finalDate) return showNotification('Lütfen geçerli bir tarih girin.', 'error');
                hideModal();
                resolve({ shouldUpdate: true, newDate: finalDate });
            };
            
            showModal();
        });
    }

    async handleManualTransactionSubmit() {
        const parentTypeId = document.getElementById('specificManualTransactionType')?.value;
        const childTypeId = document.getElementById('manualChildTransactionType')?.value;
        const existingParentId = document.getElementById('manualExistingParentSelect')?.value;
        const deliveryDateStr = document.getElementById('manualTransactionDeliveryDate')?.value;
        const notes = document.getElementById('manualTransactionNotes')?.value;
        const submitBtn = document.getElementById('saveManualTransactionBtn');

        if (!this.selectedRecordManual || !parentTypeId) return;
        submitBtn.disabled = true;

        try {
            if (this.selectedRecordManual._isBulletin) {
                const newRecordData = {
                    title: this.selectedRecordManual.markName || 'İsimsiz Marka',
                    applicationNumber: this.selectedRecordManual.applicationNo || '',
                    recordOwnerType: 'third_party', origin: 'TÜRKPATENT', status: 'published',
                    applicationDate: this.selectedRecordManual.applicationDate || '',
                    brandImageUrl: this.selectedRecordManual.imagePath || null,
                    createdAt: new Date().toISOString()
                };
                const recRes = await ipRecordsService.createRecordFromDataEntry(newRecordData);
                if (!recRes.success) throw new Error("Bülten portföye eklenemedi.");
                this.selectedRecordManual.id = recRes.id;
                this.selectedRecordManual._isBulletin = false; 
                await this._addTransaction(recRes.id, { type: "2", transactionHierarchy: 'parent', description: 'Başvuru', date: newRecordData.applicationDate });
            }

            // Önce değişkenleri tanımlıyoruz
            const isChild = !!childTypeId;
            const targetTypeId = isChild ? childTypeId : parentTypeId;
            const filesToUpload = this.uploadedFilesMap.get('manual-indexing-pane') || [];

            // 🔥 YENİ: Yenileme Kabul Kararı Tarih Güncelleme Araya Girişi (MANUEL)
            let isRenewalAcceptance = false;
            if (isChild && String(childTypeId) === '40') {
                let pType = null;
                if (existingParentId === "CREATE_NEW") {
                    pType = String(parentTypeId);
                } else {
                    const extParent = this.currentRecordTransactions.find(t => String(t.id) === String(existingParentId));
                    if (extParent) pType = String(extParent.transaction_type_id || extParent.type);
                }
                if (pType === '22') isRenewalAcceptance = true;
            }

            let renewalUpdateData = { shouldUpdate: false };
            if (isRenewalAcceptance) {
                submitBtn.disabled = true;
                submitBtn.innerHTML = '<i class="fas fa-spinner fa-spin mr-1"></i> Tarih Bekleniyor...';
                try {
                    renewalUpdateData = await this._promptRenewalDateUpdate(this.selectedRecordManual.renewal_date || this.selectedRecordManual.renewalDate);
                } catch (err) {
                    // Kullanıcı iptal ettiyse veya pencere açılamadıysa butonu eski haline getir
                    submitBtn.disabled = false;
                    submitBtn.innerHTML = 'Manuel İşlemi Kaydet';
                    if (err.message !== "İptal") {
                        console.error("Modal/Pencere Hatası:", err);
                        showNotification('Tarih güncelleme penceresi açılamadı: ' + err.message, 'error');
                    }
                    return; 
                }
            }
            
            // Onay alındıktan veya normal işlemlerde butonu işleniyor moduna al
            submitBtn.disabled = true;
            submitBtn.innerHTML = '<i class="fas fa-spinner fa-spin mr-1"></i> İşleniyor...';

            // 🔥 YENİ: 48 ve 27 Numaralı İşlemler İçin Dosya Zorunluluğu Kontrolü
            if (String(targetTypeId) === '48' && filesToUpload.length === 0) {
                throw new Error('İşlemi tamamlamak için lütfen dosya ekleme alanına "Kullanım İspatı Talep Dilekçesi" belgesini yükleyin.');
            }
            if (String(targetTypeId) === '27' && filesToUpload.length === 0) {
                throw new Error('İşlemi tamamlamak için lütfen dosya ekleme alanına "İtiraz Dilekçesi" belgesini yükleyin.');
            }
            const isCancellationNotice = String(targetTypeId) === '99';
            const cancellationApplicant = document.getElementById('manualCancellationApplicant')?.value?.trim() || '';
            // İzin verilen parent-child ilişkisini veritabanındaki index_manuel belirler.
            if (isChild && ['98', '99'].includes(String(targetTypeId))) {
                const parentConfig = this.allTransactionTypes.find(t => String(t.id) === String(parentTypeId));
                const allowed = (Array.isArray(parentConfig?.index_manuel) && parentConfig.index_manuel.length
                    ? parentConfig.index_manuel : (Array.isArray(parentConfig?.allowed_child_types) ? parentConfig.allowed_child_types : []))
                    .map(String);
                if (!allowed.includes(String(targetTypeId))) {
                    throw new Error('Bu alt işlem seçilen ana işlem için transaction_types.index_manuel alanında yetkili değildir.');
                }
            }
            if (isCancellationNotice) {
                if (!cancellationApplicant) throw new Error('İptal talebinde bulunan kişi/kurumu belirtiniz.');
                if (!filesToUpload.length) throw new Error('İptal talebi dilekçesi PDF dosyasını ekleyiniz.');
            }

            const uploadedDocuments = [];

            for (const fileItem of filesToUpload) {
                const file = fileItem.fileObject;
                const cleanName = file.name.replace(/[^a-zA-Z0-9.\-_]/g, '_');
                const storagePath = `incoming_documents/${this.currentUser.id}/${Date.now()}_${cleanName}`;
                
                // 🔥 YENİ: Yükleme başarısız olursa sessizce geçme, işlemi durdur ve hatayı ekrana bas!
                const { error: uploadError } = await supabase.storage.from(STORAGE_BUCKET).upload(storagePath, file);
                if (uploadError) throw new Error("PDF dosyası yüklenirken bir hata oluştu: " + uploadError.message);

                const { data: urlData } = supabase.storage.from(STORAGE_BUCKET).getPublicUrl(storagePath);
                
                // 🔥 YENİ: Mail motoru için dosyanın adını (designation) veritabanına özel olarak işliyoruz
                let designation = null;
                if (String(targetTypeId) === '48') designation = 'Kullanım İspatı Talep Dilekçesi';
                else if (String(targetTypeId) === '27') designation = 'İtiraz Dilekçesi';
                else if (isCancellationNotice) designation = 'İptal Talebi Dilekçesi';

                uploadedDocuments.push({ 
                    id: generateUUID(), 
                    name: file.name, 
                    url: urlData.publicUrl, 
                    type: 'application/pdf', 
                    path: storagePath,
                    documentDesignation: designation
                });
            }

            let finalParentId = existingParentId === "CREATE_NEW" ? null : existingParentId;

            if (isChild && !finalParentId) {
                const parentTypeObj = this.allTransactionTypes.find(t => String(t.id) === String(parentTypeId));
                const pResult = await this._addTransaction(this.selectedRecordManual.id, {
                    type: parentTypeId, transactionHierarchy: 'parent', description: parentTypeObj ? parentTypeObj.name : 'Ana İşlem'
                });
                finalParentId = pResult.id;
            }

            // 99 bildirimini doğrudan Başvuru parent'ının altına koymayız:
            // İtiraz Bildirimi gibi ayrı bir idari uyuşmazlık parent'ı (68) açılır.
            if (isCancellationNotice && String(parentTypeId) === '2') {
                const pResult = await this._addTransaction(this.selectedRecordManual.id, {
                    type: '68',
                    transactionHierarchy: 'parent',
                    description: 'Marka İptal Talebi (Otomatik)',
                    oppositionOwner: cancellationApplicant,
                    documents: uploadedDocuments.map(d => ({ name: d.name, url: d.url, documentDesignation: d.documentDesignation }))
                });
                if (!pResult?.success || !pResult.id) throw new Error('Marka İptal Talebi (68) ana işlemi oluşturulamadı.');
                finalParentId = pResult.id;
            }

            const typeObj = this.allTransactionTypes.find(t => String(t.id) === String(targetTypeId));
           
            let createdTaskId = null;
            
            // 🔥 GÖREV (TASK) OLUŞTURMA VE BAĞLAMA BLOĞU
            let tasksToCreate = [];
            if (typeObj && typeObj.task_triggered) {
                tasksToCreate.push(String(typeObj.task_triggered));
            }

            // 🔥 TEKİL 19 KORUMASI (MANUEL İŞLEM): Portföy başvurumuzda açık/onay bekleyen 19 işi varsa ikinci bir 19 açma
            const manualOwnerType = String(this.selectedRecordManual.recordOwnerType || this.selectedRecordManual.record_owner_type || 'self').toLowerCase().trim();
            if (manualOwnerType === 'self' && String(parentTypeId) === '20' && tasksToCreate.includes('19')) {
                const { data: existing19 } = await supabase
                    .from('tasks')
                    .select('id, details')
                    .eq('ip_record_id', String(this.selectedRecordManual.id))
                    .eq('task_type_id', '19')
                    .in('status', ['awaiting_client_approval', 'client_approval_opened', 'open', 'in-progress', 'pending'])
                    .order('created_at', { ascending: false })
                    .limit(1)
                    .maybeSingle();

                if (existing19) {
                    tasksToCreate = [];
                    createdTaskId = existing19.id;
                    showNotification(`Bu başvuru için zaten aktif bir Yeniden İnceleme işi (#${existing19.id}) mevcut; karar mevcut işe bağlandı.`, 'info');
                }
            }

            // MÜVEKKİL (TASK OWNER) BULMA
            let taskOwnerId = null;
            try {
                let apps = this.selectedRecordManual.applicants_json;
                if (apps) {
                    if (typeof apps === 'string') apps = JSON.parse(apps);
                    if (Array.isArray(apps) && apps.length > 0 && apps[0].id) {
                        taskOwnerId = apps[0].id;
                    }
                }
            } catch(e) { console.error("JSON parse hatası:", e); }

            if (!taskOwnerId && this.selectedRecordManual.client_id) taskOwnerId = this.selectedRecordManual.client_id;
            if (!taskOwnerId && this.selectedRecordManual.applicants && this.selectedRecordManual.applicants.length > 0) {
                const app = this.selectedRecordManual.applicants[0];
                taskOwnerId = app.id || app.person_id || (app.persons && app.persons.id);
            }

            // 🔥 66 (DEĞERLENDİRME) GÖREVİ İÇİN KONTROL (Burada yoktu, eklendi!)
            if (taskOwnerId && targetTypeId) {
                const recOwnerType = this.selectedRecordManual.recordOwnerType || this.selectedRecordManual.record_owner_type || 'self';
                let isEligibleFor66 = false;
                const cIdStr = String(targetTypeId);

                if (['30', '31', '42', '43'].includes(cIdStr)) {
                    isEligibleFor66 = true;
                } else if (recOwnerType === 'self' && ['32', '33', '34', '35', '50', '51'].includes(cIdStr)) {
                    isEligibleFor66 = true;
                } else if (recOwnerType === 'third_party' && ['51', '52', '31', '32', '35', '36', '48'].includes(cIdStr)) { // 🔥 '48' Eklendi
                    isEligibleFor66 = true;
                }

                if (isEligibleFor66) {
                    try {
                        const { data: personData } = await supabase.from('persons').select('is_evaluation_required').eq('id', taskOwnerId).single();
                        if (personData && personData.is_evaluation_required && !tasksToCreate.includes("66")) {
                            tasksToCreate.push("66");
                            console.log("🎯 [SİSTEM] Müvekkil için 66 nolu Değerlendirme görevi tetiklendi!");
                        }
                    } catch (e) {}
                }
            }

            // 🔥 KUSURSUZ MANTIK: BÜLTEN VE RAKİP BİLGİSİNİ DB'DEN ÇEK
            let opposedMarkOwner = null;
            let bulletinNo = null;
            let bulletinDate = null;
            let similarityScore = this.selectedRecordManual?.similarityScore || this.selectedRecordManual?.similarity_score || null;

            if (this.selectedRecordManual) {
                const isThirdParty = this.selectedRecordManual.recordOwnerType === 'third_party' || this.selectedRecordManual.record_owner_type === 'third_party';
                
                if (isThirdParty) {
                    const appNum = this.selectedRecordManual.applicationNumber || this.selectedRecordManual.application_number || this.selectedRecordManual.applicationNo || this.selectedRecordManual.appNo;
                    
                    if (appNum) {
                        try {
                            const { data: bullRecord } = await supabase
                                .from('trademark_bulletin_records')
                                .select('bulletin_id, holders')
                                .eq('application_number', String(appNum).trim())
                                .limit(1)
                                .maybeSingle();
                                
                            if (bullRecord) {
                                if (bullRecord.bulletin_id) {
                                    const bullId = String(bullRecord.bulletin_id).trim();
                                    bulletinNo = bullId; 
                                    const { data: bullDateRecord } = await supabase
                                        .from('trademark_bulletins')
                                        .select('bulletin_no, bulletin_date')
                                        .eq('id', bullId)
                                        .limit(1)
                                        .maybeSingle();

                                    if (bullDateRecord) {
                                        bulletinNo = bullDateRecord.bulletin_no || bulletinNo;
                                        bulletinDate = bullDateRecord.bulletin_date || null;
                                    }
                                }
                                
                                if (bullRecord.holders) {
                                    let hArr = bullRecord.holders;
                                    if (typeof hArr === 'string') { try { hArr = JSON.parse(hArr); } catch(e){} }
                                    if (Array.isArray(hArr) && hArr.length > 0) {
                                        opposedMarkOwner = hArr.map(h => typeof h === 'object' ? (h.holderName || h.name) : h).filter(Boolean).join(', ');
                                    }
                                }
                            }
                        } catch(e) {}
                    }
                    
                    if (!opposedMarkOwner && this.selectedRecordManual.description && this.selectedRecordManual.description.includes('Bülten Sahibi:')) {
                        opposedMarkOwner = this.selectedRecordManual.description.split('Bülten Sahibi:')[1].trim();
                    }
                }
            }

            // 🔥 DETAYLI LOGLU VE KESİN FALLBACK MEKANİZMASI
            const isOwnerInvalid = !opposedMarkOwner || opposedMarkOwner === '-' || opposedMarkOwner === 'Bilinmeyen Sahip';
            const isBulletinInvalid = !bulletinNo || !bulletinDate;

            // 🔥 ÇÖZÜM: parentTx değişkenini burada tanımlayıp mevcut ana işlemi buluyoruz
            let parentTx = null;
            if (finalParentId) {
                parentTx = this.currentRecordTransactions.find(t => String(t.id) === String(finalParentId));
            }

            console.log("🔍 [FALLBACK KONTROLÜ] Rakip Geçerli Mi:", !isOwnerInvalid, "Mevcut Değer:", opposedMarkOwner);
            console.log("🔍 [FALLBACK KONTROLÜ] Bülten Geçerli Mi:", !isBulletinInvalid, "Mevcut Değer:", bulletinNo);

            if ((isOwnerInvalid || isBulletinInvalid) && parentTx) {
                console.log("🔄 [FALLBACK TETİKLENDİ] Eksik veya geçersiz veri var. Ana İşlem (ParentTx) inceleniyor...");
                console.log("   👉 Parent Transaction ID:", parentTx.id);
                console.log("   👉 Parent Transaction Type:", parentTx.transaction_type_id || parentTx.type);
                
                const pTaskId = parentTx.task_id || parentTx.taskId;
                console.log("   👉 Parent Task ID:", pTaskId);

                if (pTaskId) {
                    try {
                        console.log(`   ⏳ Supabase'den Task verisi çekiliyor (ID: ${pTaskId})...`);
                        const { data: pTaskData } = await supabase
                            .from('tasks')
                            .select('details')
                            .eq('id', String(pTaskId))
                            .maybeSingle();
                        
                        if (pTaskData && pTaskData.details) {
                            console.log("   ✅ Parent Task bulundu! Details objesi:", JSON.stringify(pTaskData.details, null, 2));

                            if (isOwnerInvalid && pTaskData.details.opposed_mark_owner) {
                                opposedMarkOwner = pTaskData.details.opposed_mark_owner;
                                console.log(`   ✨ opposed_mark_owner güncellendi -> ${opposedMarkOwner}`);
                            }
                            if (isBulletinInvalid && pTaskData.details.bulletin_no) {
                                bulletinNo = pTaskData.details.bulletin_no;
                                bulletinDate = pTaskData.details.bulletin_date || bulletinDate;
                                console.log(`   ✨ bulletin_no güncellendi -> ${bulletinNo} (${bulletinDate})`);
                            }
                            if (!similarityScore && pTaskData.details.similarity_score) {
                                similarityScore = pTaskData.details.similarity_score;
                                console.log(`   ✨ similarity_score güncellendi -> ${similarityScore}`);
                            }
                            console.log("🚀 [FALLBACK BAŞARILI] Veriler Ana Görev'den kopyalandı!");
                        } else {
                            console.warn("   ⚠️ Parent Task bulundu ama 'details' kolonu boş veya görev yok!");
                        }
                    } catch(e) { 
                        console.error("❌ Fallback Task Hatası:", e); 
                    }
                } else {
                    console.warn("   ⚠️ Parent İşlemde (Transaction) bağlı bir Task ID bulunamadı!");
                }
            } else if (!parentTx) {
                console.log("ℹ️ [FALLBACK ATLANDI] Parent Transaction (Ana İşlem) bulunamadı.");
            } else {
                console.log("ℹ️ [FALLBACK ATLANDI] Veriler zaten eksiksiz, işlem gerekmiyor.");
            }

            // GÖREVLERİ VERİTABANINA YAZ
            if (tasksToCreate.length > 0) {
                if (!taskOwnerId) {
                    console.error("❌ DİKKAT: task_owner_id (Müvekkil) bulunamadı! Görev tabloya yazılamayacak.");
                    if (isCancellationNotice) throw new Error('39 – Kullanım İspatı işinin oluşturulması için müvekkil belirlenmelidir.');
                    showNotification("Bu evrak bir müvekkile bağlı değil. Görev oluşturulamadı!", "error");
                } else {
                    const parsedDelivery = this._parseManualDate(deliveryDateStr) || new Date();
                    const isNonTP = !this._isTurkpatentManualRecord(this.selectedRecordManual);
                    const rawDuePeriod = typeObj ? (typeObj.due_period !== undefined ? typeObj.due_period : typeObj.duePeriod) : 0;
                    const duePeriod = Number(rawDuePeriod) || 0;

                    let baseOfficialDate = duePeriod > 0
                        ? findNextWorkingDay(addMonthsToDate(parsedDelivery, duePeriod), TURKEY_HOLIDAYS)
                        : new Date(parsedDelivery);

                    if (isNonTP) {
                        const uiOfficialStr = document.getElementById('manualCalculatedDeadlineDisplay')?.value || '';
                        const manualOverride = this._manualOfficialDeadlineDate || this._parseManualDate(uiOfficialStr);
                        if (manualOverride instanceof Date && !isNaN(manualOverride.getTime())) {
                            baseOfficialDate = new Date(manualOverride);
                        }
                    }

                    const baseOperationalDate = this._calculateManualOperationalDueDate(baseOfficialDate, isNonTP);

                    for (const tType of tasksToCreate) {
                        console.log(`⏳ [SİSTEM] ${tType} numaralı görev oluşturuluyor...`);

                        let isPortfolioManagerAssignment = false;
                        if (String(tType) === "66") {
                            try {
                                const { data: assignmentRule } = await supabase
                                    .from('task_assignments')
                                    .select('assignment_type')
                                    .eq('id', '66')
                                    .maybeSingle();
                                isPortfolioManagerAssignment = assignmentRule?.assignment_type === 'portfolio_manager';
                            } catch (err) {
                                console.warn('66 nolu görev için atama kuralı okunamadı:', err);
                            }
                        }

                        // 66 - İtiraz/Dava Değerlendirme görevi için özel son tarih kuralı:
                        // Tetiklenme anı + 5 takvim günü; ancak mevcut normal resmi son tarihi geçemez.
                        const taskCreatedAt = new Date();
                        let taskOfficialDueDate = new Date(baseOfficialDate);
                        let taskOperationalDueDate = new Date(baseOperationalDate);

                        if (String(tType) === "66") {
                            const evaluationFiveDayDeadline = new Date(taskCreatedAt);
                            evaluationFiveDayDeadline.setDate(evaluationFiveDayDeadline.getDate() + 5);

                            const normalOfficialDueDate = new Date(baseOfficialDate);
                            const evaluationDeadline = evaluationFiveDayDeadline.getTime() > normalOfficialDueDate.getTime()
                                ? normalOfficialDueDate
                                : evaluationFiveDayDeadline;

                            // 66 tipli işte operasyonel ve resmi son tarih aynıdır.
                            taskOfficialDueDate = new Date(evaluationDeadline);
                            taskOperationalDueDate = new Date(evaluationDeadline);
                        }

                        const taskPayload = {
                            title: `${tType === "66" ? "Uzman Değerlendirmesi" : typeObj.name || 'Manuel İşlem'} Görevi`,
                            description: tType === "66" ? `Müvekkil değerlendirme ayarı açık olduğu için tetiklendi.` : `Manuel evrak yüklemesi sonucunda otomatik oluşturuldu.`,
                            task_type_id: String(tType),
                            status: tType === "66" ? 'open' : 'pending',
                            priority: 'medium',
                            ip_record_id: String(this.selectedRecordManual.id),
                            created_by: this.currentUser.id,
                            task_owner_id: String(taskOwnerId),
                            transaction_id: finalParentId ? String(finalParentId) : null,
                            official_due_date: taskOfficialDueDate.toISOString(),
                            operational_due_date: taskOperationalDueDate.toISOString(),
                            details: {
                                ...(isCancellationNotice ? { cancellation_applicant: cancellationApplicant, parent_transaction_type_id: '68' } : {}),
                                // portfolio_manager modunda nihai e-posta da DB trigger tarafından senkronize edilir.
                                assigned_to_email: isPortfolioManagerAssignment ? null : (this.currentUser?.email || 'sistem@evrekagroup.com'),
                                ...(isPortfolioManagerAssignment ? { assignment_mode: 'portfolio_manager' } : {}),
                                bulletin_no: bulletinNo ? String(bulletinNo) : null,
                                bulletin_date: bulletinDate ? String(bulletinDate) : null,
                                similarity_score: similarityScore,
                                opposed_mark_owner: opposedMarkOwner,
                                statusBeforeEpatsUpload: "open",
                                triggering_transaction_type: String(targetTypeId),
                                target_accrual_id: null,
                                epatsDocumentNo: null,
                                epatsDocumentDate: null,
                                history: [{ action: 'Manuel evrak yüklemesi ile otomatik oluşturuldu.', timestamp: taskCreatedAt.toISOString(), userEmail: this.currentUser.email }]
                            }
                        };
                        
                        if (taskPayload.details.similarity_score === null) delete taskPayload.details.similarity_score;

                        const taskResult = await taskService.createTask(taskPayload);

                        if (taskResult.success) {
                            if (tType !== "66") createdTaskId = taskResult.data.id; // Ana görevi transaction'a bağlamak için sakla
                            console.log(`✅ ${tType} Görevi BAŞARIYLA oluşturuldu! Task ID: ${taskResult.data.id}`);
                        } else {
                            console.error(`❌ ${tType} GÖREVİ YAZILAMADI! HATA:`, taskResult.error);
                            if (isCancellationNotice && String(tType) === '39') {
                                throw new Error('39 – Kullanım İspatı Delili Sunma işi oluşturulamadı: ' + (taskResult.error?.message || taskResult.error || 'Bilinmeyen hata'));
                            }
                        }
                    }
                }
            } else {
                console.warn(`ℹ️ [BİLGİ] Seçilen işlem tipi için görev oluşturulmadı.`);
            }

            // İŞLEMİ (TRANSACTION) KAYDET VE GÖREVİ BAĞLA
            const txResult = await this._addTransaction(this.selectedRecordManual.id, {
                type: targetTypeId,
                transactionHierarchy: isChild ? 'child' : 'parent',
                parentId: finalParentId,
                date: deliveryDateStr ? (this._parseManualDate(deliveryDateStr) || new Date()).toISOString() : null,
                description: typeObj ? typeObj.name : notes,
                notes: notes,
                ...(isCancellationNotice ? { oppositionOwner: cancellationApplicant } : {}),
                taskId: createdTaskId, // 🔥 SADECE ANA GÖREV ID'Sİ GİDER (66 GİTMEZ)
                documents: uploadedDocuments
            });

            if (isCancellationNotice && (!txResult?.success || !txResult.id)) {
                throw new Error('İptal Talebi Bildirimi alt işlemi kaydedilemedi: ' + (txResult?.error || 'Bilinmeyen hata'));
            }
            if (txResult && txResult.success) {
                const newTransactionId = txResult.id;
                if (isCancellationNotice && createdTaskId) {
                    // Tetiklenen 39 işi, 99 bildirimine bağla (68 parent'ına değil).
                    const { error: linkError } = await supabase.from('tasks')
                        .update({ transaction_id: String(newTransactionId) })
                        .eq('id', String(createdTaskId));
                    if (linkError) throw new Error('Kullanım İspatı işinin bildirim bağlantısı güncellenemedi: ' + linkError.message);
                }

                // Sadece GERÇEK bir dosya yüklendiyse evrak tablosuna ekle
                if (uploadedDocuments.length > 0) {
                    for (const doc of uploadedDocuments) {
                        await supabase.from(INCOMING_DOCS_COLLECTION).insert({
                            id: generateUUID(),
                            file_name: doc.name,
                            file_url: doc.url,
                            file_path: doc.path, 
                            document_source: 'manual_entry',
                            status: 'indexed',
                            teblig_tarihi: deliveryDateStr ? (this._parseManualDate(deliveryDateStr) || new Date()).toISOString() : new Date().toISOString(),
                            ip_record_id: this.selectedRecordManual.id,
                            created_transaction_id: newTransactionId,
                            transaction_type_id: targetTypeId,
                            user_id: this.currentUser.id,
                            indexed_at: new Date().toISOString()
                        });
                    }
                }
                // 🔥 DÜZELTME: Buradaki "else" bloğunu ve içindeki "Sisteme manuel işlem girildi" 
                // şeklindeki sahte evrak oluşturma kodunu tamamen SİLDİK. 
                // Artık dosya yoksa evrak tablosuna hiçbir şey yazılmayacak, 
                // böylece arka plandaki mail tetikleyicisi (trigger) boş yere çalışmayacak!
            }

            // 🔥 YENİ: Kullanıcı tarihi güncellemeyi onayladıysa ana portföy kaydını güncelle
            if (renewalUpdateData.shouldUpdate && renewalUpdateData.newDate) {
                await supabase
                    .from('ip_records')
                    .update({ renewal_date: renewalUpdateData.newDate, updated_at: new Date().toISOString() })
                    .eq('id', this.selectedRecordManual.id);
            }

            showNotification('İşlem başarıyla kaydedildi!', 'success');
            this.resetForm();
        } catch (error) {
            console.error(error);
            showNotification('Hata: ' + error.message, 'error');
        } finally {
            submitBtn.disabled = false;
        }
    }

    resetForm() {
        this._manualOfficialDeadlineDate = null;
        ['recordSearchInputManual', 'manualTransactionDeliveryDate', 'manualCalculatedDeadlineDisplay', 'manualTransactionNotes', 'manualCancellationApplicant'].forEach(id => {
            const el = document.getElementById(id);
            if (el) {
                if (el._flatpickr) el._flatpickr.clear();
                el.value = '';
            }
        });
        const select = document.getElementById('specificManualTransactionType');
        if (select) select.selectedIndex = 0;
        const cancelSection = document.getElementById('manualCancellationNoticeSection');
        if (cancelSection) cancelSection.style.display = 'none';
        this.clearSelectedRecordManual();
        this.uploadedFilesMap.set('manual-indexing-pane', []);
        this.renderUploadedFilesList('manual-indexing-pane');
    }
}