// public/js/task-management/my-tasks.js

// 🔥 Firebase importları tamamen kaldırıldı, Supabase ve servislerimiz eklendi
import { authService, taskService, ipRecordsService, accrualService, personService, transactionTypeService, feeCalculationService, supabase, storageService } from '../../supabase-config.js';
import { showNotification, TASK_STATUS_MAP, formatToTRDate } from '../../utils.js';
import { loadSharedLayout } from '../layout-loader.js';
import Pagination from '../pagination.js'; 
import { TaskDetailManager } from '../components/TaskDetailManager.js';
import { AccrualFormManager } from '../components/AccrualFormManager.js';

// Mevcut 83 / Dilekçe Kontrol akışına dava dilekçesi işleri de dahildir.
// 49: YİDK iptal dava açılışı; diğerleri mevcut dava dosyasındaki work görevleri.
const PETITION_REVIEW_SOURCE_TYPES = new Set([
    '1', '7', '19', '20', '37', '38', '39',
    '49', '54', '61', '62', '63', '64', '65', '91', '93', '94', '96', '97'
]);
const PETITION_REVIEW_TASK_TYPE = '83';

document.addEventListener('DOMContentLoaded', async () => {
    await loadSharedLayout({ activeMenuLink: 'my-tasks.html' });

    class MyTasksModule {
        constructor() {
            this.currentUser = null;

            this.allTasks = [];
            this.allIpRecords = [];
            this.allPersons = [];
            this.allUsers = []; 
            this.allAccruals = [];
            this.allTransactionTypes = [];
            this.countryDictionary = {};

            this.processedData = [];
            this.filteredData = [];
            this.activeTab = 'active';
            this.approvalClientNationality = 'all';
            this.approvalTypeIds = new Set();
            this.approvalTasks = [];
            this.approvalOwnerNationality = new Map();
            this.approvalLoaded = false;
            this.approvalLoading = null;

            this.sortState = { key: 'officialDueObj', direction: 'asc' };

            this.pagination = null;
            this.currentTaskForAccrual = null;

            this.taskDetailManager = null;
            this.accrualFormManager = null; 
            this.completeTaskFormManager = null; 
            this.statusDisplayMap = TASK_STATUS_MAP;
            this.selectedTaskIds = new Set();
            this.tasksToAssign = [];
            this.pendingRevisionReviewTaskId = null;
        }

        async init() {
            this.ensurePetitionRevisionModal();
            this.ensurePetitionFeedbackModal();
            this.taskDetailManager = new TaskDetailManager('modalBody');
            
            // 🔥 YENİ: Tahakkuk Oluştur Modalı için buton tetikleyici eklendi
            this.accrualFormManager = new AccrualFormManager('createMyTaskAccrualFormContainer', 'myTaskAcc', [], {
                onAutoCalc: async () => { await this.executeAutoCalc(this.currentTaskForAccrual, this.accrualFormManager); }
            });
            
            // 🔥 YENİ: Görevi Tamamla (Tahakkuklu) Modalı için buton tetikleyici eklendi
            this.completeTaskFormManager = new AccrualFormManager('completeAccrualFormContainer', 'comp', [], {
                onAutoCalc: async () => {
                    const taskId = document.getElementById('targetTaskIdForCompletion')?.value;
                    const task = this.allTasks.find(t => t.id === taskId);
                    await this.executeAutoCalc(task, this.completeTaskFormManager);
                }
            });
            
            this.initializePagination();

            // 🔥 SADECE BURASI DEĞİŞTİ: Yeni Supabase Auth Yapısı
            const session = await authService.getCurrentSession();
            if (session) {
                const { data: profile } = await supabase.from('users').select('*').eq('id', session.user.id).single();
                this.currentUser = { ...session.user, ...(profile || {}), uid: session.user.id };
                this.restoreApprovalTypes();
                this.loadAllData().then(() => {
                    this.setupEventListeners();
                    this.populateStatusFilterDropdown();
                });
            } else {
                window.location.href = 'index.html';
            }

            window.addEventListener('storage', async (e) => {
                if (e.key === 'crossTabUpdatedTaskId' && e.newValue) {
                    await this.loadAllData();
                    localStorage.removeItem('crossTabUpdatedTaskId');
                }
            });
        }

        initializePagination() {
            if (typeof Pagination === 'undefined') {
                console.error("Pagination sınıfı yüklenemedi.");
                return;
            }
            this.pagination = new Pagination({
                containerId: 'paginationControls',
                itemsPerPage: 10,
                itemsPerPageOptions: [10, 25, 50, 100],
                onPageChange: async () => {
                    this.renderTasks();
                }
            });
        }

        async loadAllData() {
            let loader = null;
            if (window.showSimpleLoading) {
                loader = window.showSimpleLoading('İşleriniz Yükleniyor', 'Lütfen bekleyiniz...');
            } else {
                const oldLoader = document.getElementById('loadingIndicator');
                if (oldLoader) oldLoader.style.display = 'block';
            }

            try {
                // Sadece görevleri çek
                const tasksResult = await taskService.getTasksForUser(this.currentUser.uid);
                // Mevcut aktif/biten görev akışı korunur. Onay bekleyenler ayrı,
                // yalnızca müvekkilin portföy yöneticisine göre kapsamı sınırlandırılmış sorgudan gelir.
                this.allTasks = tasksResult.success ? tasksResult.data.filter(t => t.status !== 'awaiting_client_approval') : [];
                this.approvalLoaded = false;
                this.approvalTasks = [];
                this.approvalOwnerNationality.clear();

                const fetchPromises = [];
                if (this.allPersons.length === 0) fetchPromises.push(personService.getPersons());
                if (this.allTransactionTypes.length === 0) fetchPromises.push(transactionTypeService.getTransactionTypes());
                if (this.allUsers.length === 0) fetchPromises.push(taskService.getAllUsers());

                const results = await Promise.all(fetchPromises);
                
                let resIdx = 0;
                if (this.allPersons.length === 0) this.allPersons = results[resIdx++]?.success ? results[resIdx-1].data : [];
                if (this.allTransactionTypes.length === 0) this.allTransactionTypes = results[resIdx++]?.success ? results[resIdx-1].data : [];
                if (this.allUsers.length === 0) this.allUsers = results[resIdx++]?.success ? results[resIdx-1].data : [];

                // 🔥 YENİ EKLENEN: Ülkeleri 'common' tablosundan çek ve sözlüğü dinamik oluştur
                if (Object.keys(this.countryDictionary).length === 0) {
                    const { data: cData } = await supabase.from('common').select('data').eq('id', 'countries').maybeSingle();
                    if (cData && cData.data) {
                        let parsed = typeof cData.data === 'string' ? JSON.parse(cData.data) : cData.data;
                        if (parsed.list) {
                            parsed.list.forEach(c => {
                                this.countryDictionary[c.code] = c.name.toUpperCase();
                            });
                        }
                    }
                }

                this.buildMaps();
                
                this.accrualFormManager.allPersons = this.allPersons;
                this.accrualFormManager.render();
                if (this.completeTaskFormManager) {
                    this.completeTaskFormManager.allPersons = this.allPersons;
                    this.completeTaskFormManager.render();
                }

                if (this.activeTab === 'approval') {
                    if (this.approvalLoading) await this.approvalLoading;
                    this.approvalLoaded = false;
                    await this.loadPortfolioApprovalTasks();
                } else {
                    this.processData();
                }

            } catch (error) {
                console.error(error);
                if (typeof showNotification === 'function') showNotification('Hata: ' + error.message, 'error');
            } finally {
                // 2. İŞLEM BİTİNCE (Başarılı da olsa, hata da verse) ANİMASYONU GİZLE
                if (loader) loader.hide();
                const oldLoader = document.getElementById('loadingIndicator');
                if (oldLoader) oldLoader.style.display = 'none';
            }
        }
        
        // Yenilemeler işin atandığı çalışana, diğer onay işleri portföy sorumlusuna gösterilir.
        // Gizli sekmelerde sorgu yapılmaz; belleğe alınan veri tekrar kullanılır.
        async loadPortfolioApprovalTasks() {
            if (this.approvalLoaded) return;
            if (this.approvalLoading) return this.approvalLoading;
            this.approvalLoading = (async () => {
                const nationality = new Map();
                const rawTasks = [];
                const pageSize = 200;
                if (['admin', 'superadmin'].includes(this.currentUser.role) && !this.currentUser.disabled) {
                    for (let offset = 0; ; offset += pageSize) {
                        const { data: owners, error } = await supabase.from('persons')
                            .select('id,nationality_type')
                            .eq('portfolio_manager_user_id', this.currentUser.uid)
                            .order('id').range(offset, offset + pageSize - 1);
                        if (error) throw error;
                        for (const owner of owners) {
                            nationality.set(String(owner.id), owner.nationality_type === 'foreign' ? 'foreign' : 'domestic');
                        }
                        if (owners.length < pageSize) break;
                    }
                    const ownerIds = [...nationality.keys()];
                    for (let i = 0; i < ownerIds.length; i += 50) {
                        const batch = ownerIds.slice(i, i + 50);
                        for (let offset = 0; ; offset += pageSize) {
                            const { data: tasks, error } = await supabase.from('v_tasks_dashboard')
                                .select('*').eq('status', 'awaiting_client_approval')
                                .neq('task_type_id', '22').in('task_owner_id', batch).order('id').range(offset, offset + pageSize - 1);
                            if (error) throw error;
                            rawTasks.push(...tasks);
                            if (tasks.length < pageSize) break;
                        }
                    }
                }
                if (['user', 'admin', 'superadmin'].includes(this.currentUser.role) && !this.currentUser.disabled) {
                    const missingOwners = new Set();
                    for (let offset = 0; ; offset += pageSize) {
                        const { data: renewals, error } = await supabase.from('v_tasks_dashboard')
                            .select('*').eq('status', 'awaiting_client_approval').eq('task_type_id', '22')
                            .eq('assigned_to', this.currentUser.uid).order('id').range(offset, offset + pageSize - 1);
                        if (error) throw error;
                        rawTasks.push(...renewals);
                        for (const { task_owner_id: id } of renewals) {
                            if (id && !nationality.has(String(id))) missingOwners.add(String(id));
                        }
                        if (renewals.length < pageSize) break;
                    }
                    const ids = [...missingOwners];
                    for (let i = 0; i < ids.length; i += 50) {
                        const { data: owners, error } = await supabase.from('persons')
                            .select('id,nationality_type').in('id', ids.slice(i, i + 50));
                        if (error) throw error;
                        for (const owner of owners) {
                            nationality.set(String(owner.id), owner.nationality_type === 'foreign' ? 'foreign' : 'domestic');
                        }
                    }
                }
                this.approvalOwnerNationality = nationality;
                this.approvalTasks = taskService._mapTaskViewData(rawTasks);
                this.renderApprovalTypeFilter();
                this.updateApprovalCounts();
                this.approvalLoaded = true;
                this.processData();
            })().finally(() => { this.approvalLoading = null; });
            return this.approvalLoading;
        }

        approvalPreferenceKey() {
            return 'ipgate.approvalTypes.v1.' + this.currentUser.uid;
        }

        restoreApprovalTypes() {
            try {
                const stored = JSON.parse(localStorage.getItem(this.approvalPreferenceKey()));
                this.approvalTypeIds = new Set(Array.isArray(stored) ? stored.map(String) : []);
            } catch (error) { this.approvalTypeIds = new Set(); }
        }

        matchesApprovalType(task) {
            return !this.approvalTypeIds.size || this.approvalTypeIds.has(String(task.taskType ?? task.task_type_id));
        }

        updateApprovalCounts() {
            const counts = { all: 0, domestic: 0, foreign: 0 };
            for (const task of this.approvalTasks) {
                if (!this.matchesApprovalType(task)) continue;
                counts.all++;
                const group = this.approvalOwnerNationality.get(String(task.task_owner_id || task.relatedPartyId));
                if (group) counts[group]++;
            }
            document.querySelectorAll('[data-approval-count]').forEach(el => {
                el.textContent = counts[el.dataset.approvalCount];
            });
        }

        renderApprovalTypeFilter() {
            const list = document.getElementById('approvalTypeList');
            const query = document.getElementById('approvalTypeSearch').value.trim().toLocaleLowerCase('tr');
            const names = new Map(this.allTransactionTypes.map(t => [String(t.id), t.alias || t.name]));
            const types = new Map();
            for (const task of this.approvalTasks) {
                const id = task.taskType ?? task.task_type_id;
                if (id != null) types.set(String(id), names.get(String(id)) || 'Tanımsız iş tipi');
            }
            list.replaceChildren();
            for (const [id, text] of [...types].sort((a, b) => a[1].localeCompare(b[1], 'tr'))) {
                if (!text.toLocaleLowerCase('tr').includes(query)) continue;
                const label = document.createElement('label');
                const input = document.createElement('input');
                input.type = 'checkbox';
                input.value = id;
                input.checked = this.approvalTypeIds.has(id);
                label.append(input, text);
                list.append(label);
            }
            if (!list.childElementCount) {
                list.textContent = types.size ? 'Eşleşen iş tipi bulunamadı.' : 'Onay bekleyen iş bulunmuyor.';
            }
            document.getElementById('approvalTypeLabel').textContent = 'İş tipleri · ' +
                (this.approvalTypeIds.size ? this.approvalTypeIds.size + ' seçili' : 'Tümü');
        }

        applyApprovalTypePreference() {
            try {
                localStorage.setItem(this.approvalPreferenceKey(), JSON.stringify([...this.approvalTypeIds]));
            } catch (error) { showNotification('Seçiminiz bu tarayıcıda saklanamadı.', 'warning'); }
            document.getElementById('approvalTypeLabel').textContent = 'İş tipleri · ' +
                (this.approvalTypeIds.size ? this.approvalTypeIds.size + ' seçili' : 'Tümü');
            this.updateApprovalCounts();
            this.handleSearch(document.getElementById('taskSearchInput').value);
        }

        updateApprovalTabUI() {
            const isApproval = this.activeTab === 'approval';
            const nav = document.getElementById('myPortfolioApprovalNationalityTabs');
            if (nav) nav.style.display = isApproval ? '' : 'none';
            for (const button of nav?.querySelectorAll('[data-nationality]') || []) {
                button.setAttribute('aria-pressed', String(button.dataset.nationality === this.approvalClientNationality));
            }
            // Onay listesi yalnızca görüntüleme; mevcut işler için toplu atama korunur.
            const checkAll = document.getElementById('selectAllTasks');
            if (checkAll) checkAll.disabled = isApproval;
            const batch = document.getElementById('batchAssignBtn');
            if (batch && isApproval) batch.style.display = 'none';
            const status = document.getElementById('statusFilter');
            if (status) status.value = 'all';
        }

        buildMaps() {}

        // 🔥 YENİ: Otomatik Hesaplama Motorunu Çağıran Ana Fonksiyon
        async executeAutoCalc(task, formManager) {
            if (!task) return;

            let loader = window.showSimpleLoading ? window.showSimpleLoading('Kriterler Analiz Ediliyor', 'Ücretler hesaplanırken lütfen bekleyiniz...') : null;

            try {
                // 1. Görevin bağlı olduğu asıl dosyanın (Marka/Patent) sınıf bilgilerini çek
                let ipRecord = {};
                if (task.relatedIpRecordId || task.ip_record_id) {
                    const recId = task.relatedIpRecordId || task.ip_record_id;
                    const { data } = await supabase.from('ip_records')
                        .select('*, ip_record_classes(class_no)')
                        .eq('id', String(recId))
                        .single();
                        
                    if (data) {
                        ipRecord = data;
                        ipRecord.niceClasses = data.ip_record_classes || [];
                    }
                }

                // 2. Müvekkil/Müşteri bilgisini tespit et
                const clientId = task.relatedPartyId || task.task_owner_id || null;

                // 3. Hesaplama Motoruna Verileri Gönder
                const calculatedItems = await feeCalculationService.calculateAccrualItems({
                    taskTypeId: task.taskType || task.task_type_id,
                    clientId: clientId,
                    recordId: ipRecord.id || null,
                    extraParams: {
                        task: task,
                        ipRecord: ipRecord,
                        classCount: ipRecord.niceClasses ? ipRecord.niceClasses.length : 1,
                        priorityCount: 0, 
                        retailClassCount: 0 
                    }
                });

                // 4. Dönen sonuçları form tablosuna yansıt
                if (calculatedItems.length === 0) {
                    showNotification('Bu işlem tipi için tanımlanmış otomatik bir hesaplama kuralı bulunamadı. Lütfen kalemleri manuel ekleyiniz.', 'warning');
                } else {
                    formManager.setCalculatedItems(calculatedItems);
                    showNotification('Kalemler başarıyla hesaplandı!', 'success');
                }

            } catch (error) {
                console.error('Auto Calc Error:', error);
                showNotification('Hesaplama sırasında bir hata oluştu.', 'error');
            } finally {
                if (loader) loader.hide();
            }
        }

        processData(preservePage = false) {
            // Supabase'den gelen "YYYY-MM-DD HH:mm:ss+00" formatını tarayıcıların sorunsuz anlaması için standart ISO 8601 formatına çevirir
            const safeDate = (val) => {
                if (!val) return null;
                const isoStr = String(val).replace(' ', 'T');
                const d = new Date(isoStr);
                return isNaN(d.getTime()) ? null : d;
            };

            this.processedData = [...this.allTasks, ...this.approvalTasks].map(task => {
                // Her iki tarih anahtarını da güvene alıyoruz
                const opDueStr = task.operationalDueDate || task.dueDate || task.operational_due_date;
                const offDueStr = task.officialDueDate || task.official_due_date;

                const appNo = task.iprecordApplicationNo || "-";
                const recordTitleDisplay = task.iprecordTitle || task.relatedIpRecordTitle || "-";
                const applicantName = task.iprecordApplicantName || "-";
                
                const transactionType = this.allTransactionTypes.find(t => String(t.id) === String(task.taskType));
                const taskTypeDisplay = transactionType ? (transactionType.alias || transactionType.name) : 'Bilinmiyor';
                const statusText = this.statusDisplayMap[task.status] || task.status;

                // 🔥 EN GÜNCEL HALİ: Menşe (Origin) Belirleme Mantığı
                let originVal = (task.iprecordOrigin || task.origin || (task.details && task.details.origin) || '').toUpperCase().trim();
                let countryCode = (task.iprecordCountryCode || task.country_code || task.countryCode || (task.details && (task.details.countryCode || task.details.country_code)) || '').toUpperCase().trim();
                
                // Ülkeyi veritabanından dinamik çektiğimiz hafızadan okuyoruz
                let countryName = this.countryDictionary[countryCode] || countryCode;

                // Üçüncü Taraf (Rakip) veya Eksik Kayıtlar İçin Tahmin
                if (!originVal || originVal === '-' || originVal === 'UNDEFINED' || originVal === 'NULL') {
                    if (!countryCode || countryCode === 'TR' || countryCode === 'TURKEY') {
                        originVal = 'TÜRKPATENT'; 
                    } else {
                        originVal = 'ULUSAL'; 
                    }
                }

                let originHtml = '-';
                let originDisplay = '-';

                if (originVal === 'TÜRKPATENT' || originVal === 'TURKPATENT' || originVal === 'TP' || originVal === 'YURTİÇİ' || originVal === 'TURKEY') {
                    originDisplay = 'TÜRKPATENT';
                    originHtml = '<span class="badge badge-secondary shadow-sm">TÜRKPATENT</span>';
                } else if (originVal === 'WIPO' || originVal === 'ARIPO' || originVal === 'MADRID') {
                    const suffix = countryName ? ` - ${countryName}` : '';
                    originDisplay = `${originVal}${suffix}`;
                    originHtml = `<span class="badge badge-info shadow-sm">${originDisplay}</span>`;
                } else if (originVal === 'ULUSAL' || originVal === 'NATIONAL' || originVal === 'YURTDIŞI') {
                    originDisplay = countryName || 'YURTDIŞI';
                    originHtml = `<span class="badge badge-warning text-dark shadow-sm">${originDisplay}</span>`;
                } else {
                    originDisplay = originVal;
                    if (countryName && originVal !== countryName && countryName !== countryCode) originDisplay += ` - ${countryName}`;
                    originHtml = `<span class="badge badge-light border text-muted">${originDisplay}</span>`;
                }

                const searchString = `${task.id} ${task.title || ''} ${appNo} ${recordTitleDisplay} ${applicantName} ${taskTypeDisplay} ${statusText} ${originDisplay}`.toLowerCase();

                return {
                    ...task,
                    appNo,
                    originHtml, originDisplay, // 🔥 YENİ EKLENDİ
                    recordTitleDisplay,
                    applicantName,
                    relatedRecordDisplay: appNo,
                    taskTypeDisplay,
                    statusText,
                    searchString,
                    dueDateObj: safeDate(opDueStr),
                    officialDueObj: safeDate(offDueStr),
                    createdAtObj: safeDate(task.created_at || task.createdAt),
                    updatedAtObj: safeDate(task.updated_at || task.updatedAt)
                };
            });

            const currentQuery = document.getElementById('taskSearchInput')?.value || '';
            this.handleSearch(currentQuery, preservePage);
        }

        handleSort(key) {
            if (this.sortState.key === key) {
                this.sortState.direction = this.sortState.direction === 'asc' ? 'desc' : 'asc';
            } else {
                this.sortState.key = key;
                this.sortState.direction = 'asc';
            }
            this.sortData();
            this.renderTasks();
        }

        sortData() {
            const { key, direction } = this.sortState;
            const multiplier = direction === 'asc' ? 1 : -1;

            this.filteredData.sort((a, b) => {
                let valA = a[key];
                let valB = b[key];

                const isEmptyA = (valA === null || valA === undefined || valA === '');
                const isEmptyB = (valB === null || valB === undefined || valB === '');

                if (isEmptyA && isEmptyB) return 0;

                // 🔥 YENİ: Sıralanan kolonun bir 'Tarih' kolonu olup olmadığını isimden yakala
                // (due, date, obj, at gibi kelimeler içeren anahtarları tarih olarak kabul et)
                const isDateColumn = key.toLowerCase().includes('due') || key.toLowerCase().includes('date') || key.toLowerCase().includes('obj') || key.toLowerCase().includes('at');

                if (isDateColumn) {
                    if (isEmptyA) return -1 * multiplier; // A boşsa (Belirtilmemişse) en üste at
                    if (isEmptyB) return 1 * multiplier;  // B boşsa en üste at
                    
                    // Metin tabanlı ISO tarihleri (2026-03-03) çok hızlı matematiksel operatörlerle sıralanır
                    return (valA < valB ? -1 : (valA > valB ? 1 : 0)) * multiplier;
                }

                // Diğer metin (String) sıralamalarında boş olanları alta at (Görsellik ve düzen için)
                if (isEmptyA) return 1; 
                if (isEmptyB) return -1;

                // Sayısal ID Sıralaması
                if (key === 'id') {
                    const numA = parseFloat(String(valA).replace(/[^0-9]/g, ''));
                    const numB = parseFloat(String(valB).replace(/[^0-9]/g, ''));
                    if (!isNaN(numA) && !isNaN(numB)) {
                        return (numA - numB) * multiplier;
                    }
                }

                // Standart Türkçe Metin Sıralaması (isimler, markalar vb. için)
                return String(valA).localeCompare(String(valB), 'tr') * multiplier;
            });
        }

        updateSortIcons() {
            document.querySelectorAll('#myTasksTable thead th[data-sort]').forEach(th => {
                const icon = th.querySelector('i');
                if(!icon) return;
                icon.className = 'fas fa-sort';
                icon.style.opacity = '0.3';
                if (th.dataset.sort === this.sortState.key) {
                    icon.className = this.sortState.direction === 'asc' ? 'fas fa-sort-up' : 'fas fa-sort-down';
                    icon.style.opacity = '1';
                }
            });
        }

        handleSearch(query, preservePage = false) {
            const statusFilter = document.getElementById('statusFilter').value;
            const lowerQuery = (query || '').toLowerCase();

            const currentUserId = this.currentUser.uid;
            const currentUserEmail = this.currentUser.email;

            this.filteredData = this.processedData.filter(item => {
                const matchesSearch = !lowerQuery || item.searchString.includes(lowerQuery);
                const matchesStatusFilter = (statusFilter === 'all' || item.status === statusFilter);

                const activeStatuses = ['open', 'in-progress', 'pending'];
                if (this.activeTab === 'approval') {
                    const ownerId = String(item.task_owner_id || item.relatedPartyId || '');
                    return matchesSearch && matchesStatusFilter
                        && item.status === 'awaiting_client_approval' && this.matchesApprovalType(item)
                        && (this.approvalClientNationality === 'all' || this.approvalOwnerNationality.get(ownerId) === this.approvalClientNationality);
                }
                const isMyTask = String(item.assignedTo_uid || '') === String(currentUserId)
                    || item.assignedTo_email === currentUserEmail;
                const matchesTab = this.activeTab === 'active'
                    ? activeStatuses.includes(item.status)
                    : !activeStatuses.includes(item.status) && item.status !== 'awaiting_client_approval';
                return matchesSearch && matchesStatusFilter && matchesTab && isMyTask;
            });

            this.sortData();

            if (this.pagination) {
                if (!preservePage) this.pagination.reset();
                this.pagination.update(this.filteredData.length);
            }

            this.renderTasks();
        }

        attachCheckboxListeners() {
            const selectAllCb = document.getElementById('selectAllTasks');
            const rowCbs = document.querySelectorAll('.task-checkbox');

            if (selectAllCb) {
                const newSelectAll = selectAllCb.cloneNode(true);
                selectAllCb.parentNode.replaceChild(newSelectAll, selectAllCb);
                newSelectAll.addEventListener('change', (e) => {
                    const isChecked = e.target.checked;
                    rowCbs.forEach(cb => {
                        cb.checked = isChecked;
                        if (isChecked) this.selectedTaskIds.add(cb.value);
                        else this.selectedTaskIds.delete(cb.value);
                    });
                    this.updateBatchAssignButton();
                });
            }

            rowCbs.forEach(cb => {
                cb.addEventListener('change', (e) => {
                    if (e.target.checked) this.selectedTaskIds.add(e.target.value);
                    else this.selectedTaskIds.delete(e.target.value);
                    if (selectAllCb) selectAllCb.checked = Array.from(rowCbs).every(c => c.checked);
                    this.updateBatchAssignButton();
                });
            });
        }

        updateBatchAssignButton() {
            const btn = document.getElementById('batchAssignBtn');
            const countSpan = document.getElementById('selectedTaskCount');
            if (!btn || !countSpan) return;

            if (this.selectedTaskIds.size > 0) {
                countSpan.textContent = this.selectedTaskIds.size;
                btn.style.display = 'inline-block';
            } else {
                btn.style.display = 'none';
            }
        }

        openAssignTaskModal(taskId = null) {
            this.tasksToAssign = [];
            if (taskId) {
                const t = this.allTasks.find(task => task.id === String(taskId));
                if(t) this.tasksToAssign.push(t);
            } else {
                this.tasksToAssign = this.allTasks.filter(t => this.selectedTaskIds.has(String(t.id)));
            }

            if (this.tasksToAssign.length === 0) { 
                showNotification('Atanacak iş bulunamadı veya seçilmedi.', 'error'); 
                return; 
            }

            const select = document.getElementById('newAssignedTo');
            if (select) {
                select.innerHTML = '<option value="">Seçiniz...</option>';
                this.allUsers.forEach(user => {
                    const opt = document.createElement('option');
                    opt.value = user.id;
                    opt.textContent = user.displayName || user.email;
                    if (this.tasksToAssign.length === 1 && user.id === this.tasksToAssign[0].assignedTo_uid) {
                        opt.selected = true;
                    }
                    select.appendChild(opt);
                });
            }
            document.getElementById('assignTaskModal').classList.add('show');
        }

        async saveNewAssignment() {
            const uid = document.getElementById('newAssignedTo')?.value;
            if (!uid) { showNotification('Lütfen kullanıcı seçin.', 'warning'); return; }
            
            let loader = window.showSimpleLoading ? window.showSimpleLoading('Atama Yapılıyor') : null;
            const user = this.allUsers.find(u => u.id === uid);

            try {
                const assignPromises = this.tasksToAssign.map(task => {
                    const updateData = { assignedTo_uid: uid, assignedTo_email: user.email };
                    const historyEntry = { 
                        action: `İş yeniden atandı: ${task.assignedTo_email || 'Atanmamış'} -> ${user.email}`, 
                        timestamp: new Date().toISOString(), 
                        userEmail: this.currentUser.email 
                    };
                    
                    let history = task.history ? [...task.history] : [];
                    history.push(historyEntry);
                    updateData.history = history;

                    return taskService.updateTask(task.id, updateData);
                });

                await Promise.all(assignPromises); 
                
                if (loader) loader.hide();
                showNotification(`${this.tasksToAssign.length} adet iş başarıyla atandı!`, 'success'); 
                
                this.selectedTaskIds.clear();
                this.updateBatchAssignButton();
                this.closeModal('assignTaskModal'); 
                
                const selectAllCb = document.getElementById('selectAllTasks');
                if(selectAllCb) selectAllCb.checked = false;

                await this.loadAllData(); 
            } catch (e) { 
                if (loader) loader.hide();
                showNotification('Atama sırasında hata oluştu.', 'error'); 
            }
        }

        setupEventListeners() {
            document.querySelectorAll('#taskTabs .nav-link').forEach(tab => {
                tab.addEventListener('click', async (e) => {
                    e.preventDefault();
                    document.querySelectorAll('#taskTabs .nav-link').forEach(t => {
                        t.classList.remove('active');
                        t.style.color = '#6c757d'; 
                    });
                    e.currentTarget.classList.add('active');
                    e.currentTarget.style.color = '#495057'; 

                    this.activeTab = e.currentTarget.dataset.tab;
                    this.selectedTaskIds.clear();
                    this.updateApprovalTabUI();
                    const currentQuery = document.getElementById('taskSearchInput').value;
                    if (this.activeTab === 'approval' && !this.approvalLoaded) {
                        try {
                            await this.loadPortfolioApprovalTasks();
                        } catch (error) {
                            console.error('Portföy onay işleri okunamadı:', error);
                            showNotification('Portföyünüzün onay bekleyen işleri yüklenemedi: ' + error.message, 'error');
                        }
                    }
                    this.handleSearch(currentQuery);
                });
            });

            const menu = document.getElementById('approvalTypeMenu');
            document.addEventListener('click', event => {
                if (menu.open && !menu.contains(event.target)) menu.open = false;
            });
            menu.addEventListener('keydown', event => {
                if (event.key === 'Escape') {
                    menu.open = false;
                    menu.querySelector('summary').focus();
                }
            });
            document.getElementById('approvalTypeSearch').addEventListener('input', () => this.renderApprovalTypeFilter());
            document.getElementById('approvalTypeList').addEventListener('change', ({ target }) => {
                if (!target.matches('input[type="checkbox"]')) return;
                if (target.checked) this.approvalTypeIds.add(target.value);
                else this.approvalTypeIds.delete(target.value);
                this.applyApprovalTypePreference();
            });
            document.getElementById('approvalAllTypes').addEventListener('click', () => {
                this.approvalTypeIds.clear();
                document.getElementById('approvalTypeSearch').value = '';
                this.renderApprovalTypeFilter();
                this.applyApprovalTypePreference();
            });
            document.querySelectorAll('[data-nationality]').forEach(btn => {
                btn.addEventListener('click', () => {
                    this.approvalClientNationality = btn.dataset.nationality;
                    this.updateApprovalTabUI();
                    this.handleSearch(document.getElementById('taskSearchInput').value);
                });
            });
            document.getElementById('taskSearchInput').addEventListener('input', (e) => this.handleSearch(e.target.value));
            document.getElementById('statusFilter').addEventListener('change', () => {
                const query = document.getElementById('taskSearchInput').value;
                this.handleSearch(query);
            });
            
            const headers = document.querySelectorAll('#myTasksTable thead th[data-sort]');
            headers.forEach(th => th.addEventListener('click', () => this.handleSort(th.dataset.sort)));

            document.getElementById('myTasksTableBody').addEventListener('click', (e) => {
                const btn = e.target.closest('.action-btn');
                if (!btn) return;
                e.preventDefault();
                const taskId = btn.dataset.id;
                if (this.activeTab === 'approval' && !btn.classList.contains('view-btn')) {
                    showNotification('Onay bekleyen işler bu sekmede yalnızca görüntülenebilir.', 'info');
                    return;
                }

                if (btn.classList.contains('petition-send-review-btn')) {
                    this.handleSendPetitionForReview(taskId, btn);
                }
                else if (btn.classList.contains('petition-feedback-btn')) {
                    this.openPetitionFeedbackModal(taskId);
                }
                else if (btn.classList.contains('petition-approve-btn')) {
                    this.handleCompletePetitionReview(taskId, 'approved', null, btn);
                }
                else if (btn.classList.contains('petition-revision-btn')) {
                    this.openPetitionRevisionModal(taskId);
                }
                else if (btn.classList.contains('view-btn') || btn.dataset.action === 'view') {
                    this.showTaskDetailModal(taskId);
                }
                // 🔥 YENİ: Kopyala butonuna tıklandığında çalışacak kod
                else if (btn.classList.contains('copy-btn') || btn.dataset.action === 'copy') {
                    this.handleDuplicateTask(taskId);
                }
                else if (btn.classList.contains('edit-btn') || btn.dataset.action === 'edit') {
                    const task = this.allTasks.find(t => t.id === taskId);
                    if (!task) return;

                    // Eğer Tahakkuk işiyse modalı aç; 66 Değerlendirme işiyse doğrudan Değerlendirme Editörünü aç
                    const taskTypeStr = String(task.taskType || task.task_type_id || '');
                    if (taskTypeStr === '53' || task.taskType === 'accrual_creation') {
                        this.openCompleteAccrualModal(taskId);
                    } else if (taskTypeStr === '66') {
                        this.showTaskDetailModal(taskId);
                    } 
                    else {
                        // İş tipini analiz et (Garantili uyuşma için yedekli kontrol)
                        const tType = this.allTransactionTypes.find(t => String(t.id) === taskTypeStr);
                        const isApp = taskTypeStr === '2' || (tType && (
                            String(tType.id).includes('application') || 
                            String(tType.name).toLowerCase().includes('başvuru') || 
                            String(tType.alias).toLowerCase().includes('başvuru')
                        ));

                        // 🔥 DUYARLI DEĞİŞİKLİK: Hem "taslak" (pending) hem de "açık" (open) durumlarını kabul et
                        const isValidStatus = ['pending', 'open'].includes(task.status);
                        const targetPage = (isApp && isValidStatus) ? 'data-entry.html' : 'task-update.html';

                        window.location.href = targetPage === 'task-update.html'
                            ? `${targetPage}?id=${taskId}&returnTo=my-tasks`
                            : `${targetPage}?id=${taskId}`;
                    }
                }
                else if (btn.classList.contains('assign-btn')) this.openAssignTaskModal(taskId);
                else if (btn.classList.contains('add-accrual-btn')) this.showCreateAccrualModal(taskId);
            });

            const closeModal = (id) => this.closeModal(id);
            
            document.getElementById('closeTaskDetailModal')?.addEventListener('click', () => closeModal('taskDetailModal'));
            document.getElementById('closeMyTaskAccrualModal')?.addEventListener('click', () => closeModal('createMyTaskAccrualModal'));
            document.getElementById('cancelCreateMyTaskAccrualBtn')?.addEventListener('click', () => closeModal('createMyTaskAccrualModal'));
            document.getElementById('saveNewMyTaskAccrualBtn')?.addEventListener('click', () => this.handleSaveNewAccrual());

            document.getElementById('cancelCompleteAccrualBtn')?.addEventListener('click', () => closeModal('completeAccrualTaskModal'));
            // 🔥 YENİ: Tahakkuk oluşturmadan taslak kaydetme butonu
            document.getElementById('saveDraftAccrualBtn')?.addEventListener('click', () => this.handleSaveAccrualDraft());
            document.getElementById('submitCompleteAccrualBtn')?.addEventListener('click', () => this.handleCompleteAccrualSubmission());
            
            document.getElementById('batchAssignBtn')?.addEventListener('click', () => this.openAssignTaskModal());
            document.getElementById('cancelAssignmentBtn')?.addEventListener('click', () => this.closeModal('assignTaskModal'));
            document.getElementById('closeAssignTaskModal')?.addEventListener('click', () => this.closeModal('assignTaskModal'));
            document.getElementById('saveNewAssignmentBtn')?.addEventListener('click', () => this.saveNewAssignment());
        }

        renderTasks() {
            const tableBody = document.getElementById('myTasksTableBody');
            const noTasksMessage = document.getElementById('noTasksMessage');
            tableBody.innerHTML = '';

            if (this.filteredData.length === 0) {
                if (noTasksMessage) noTasksMessage.textContent = this.activeTab === 'approval'
                    ? 'Bu seçim için onay bekleyen iş bulunmuyor.'
                    : 'Bu kategoride gösterilecek iş bulunmuyor.';
                if(noTasksMessage) noTasksMessage.style.display = 'block';
                return;
            }
            if(noTasksMessage) noTasksMessage.style.display = 'none';

            let displayData = this.filteredData;
            if (this.pagination) displayData = this.pagination.getCurrentPageData(this.filteredData);

            displayData.forEach(task => {
                const statusClass = `status-${(task.status || '').replace(/ /g, '_').toLowerCase()}`;
                const priorityClass = `priority-${(task.priority || 'normal').toLowerCase()}`;

                const opDate = formatToTRDate(task.dueDateObj);
                const offDate = formatToTRDate(task.officialDueObj);
                
                // 🔥 KESİN ÇÖZÜM: toISOString() kullanmak saati UTC'ye çevirip 1 gün geri atar.
                // Bunun yerine yerel saati baz alarak YYYY-MM-DD üretiyoruz.
                const toLocalISOString = (d) => {
                    if (!d) return '';
                    const y = d.getFullYear();
                    const m = String(d.getMonth() + 1).padStart(2, '0');
                    const day = String(d.getDate()).padStart(2, '0');
                    return `${y}-${m}-${day}`;
                };

                const dueDateISO = toLocalISOString(task.dueDateObj);
                const officialDueISO = toLocalISOString(task.officialDueObj);
                
                // 🔥 1) İş ID'si İçin Dinamik Renklendirme Mantığı (Tasarım Diline Uygun)
                let idColorClass = ""; // Varsayılan (Siyah/Koyu)
                let idTooltip = "";
                if (task.client_action_user) {
                    const isApproved = task.client_action_type === 'client_approval';
                    idColorClass = isApproved ? 'text-success' : 'text-danger'; // Onay: Yeşil, Red: Kırmızı
                    idTooltip = `Müvekkil Portalı: ${task.client_action_user} bu işi ${isApproved ? 'ONAYLADI' : 'REDDETTİ'}.`;
                }

                // Eylem menüsü
                const isPetitionReviewTask = String(task.taskType || task.task_type_id || '') === PETITION_REVIEW_TASK_TYPE;
                const copyActionHtml = isPetitionReviewTask ? '' : `<button class="btn btn-sm btn-light text-secondary copy-btn action-btn" data-id="${task.id}" data-action="copy" title="İşi Kopyala (Taslak Oluştur)"><i class="fas fa-copy" style="pointer-events: none;"></i></button>`;
                const assignActionHtml = isPetitionReviewTask ? '' : `<button class="btn btn-sm btn-light text-info assign-btn action-btn" data-id="${task.id}" title="Başkasına Ata"><i class="fas fa-user-plus" style="pointer-events: none;"></i></button>`;
                const accrualActionHtml = isPetitionReviewTask ? '' : `<button class="btn btn-sm btn-light text-success add-accrual-btn action-btn" data-id="${task.id}" title="Ek Tahakkuk Ekle"><i class="fas fa-file-invoice-dollar" style="pointer-events: none;"></i></button>`;
                const actionMenuHtml = this.activeTab === 'approval' ? `
                    <button class="btn btn-sm btn-outline-primary view-btn action-btn" data-id="${task.id}" data-action="view" title="İş detayını görüntüle"><i class="fas fa-eye"></i> Detay</button>
                ` : `
                    <div class="dropdown">
                        <button class="btn btn-sm btn-light text-secondary rounded-circle" type="button" data-toggle="dropdown" aria-haspopup="true" aria-expanded="false" style="width: 32px; height: 32px; display: flex; align-items: center; justify-content: center;">
                            <i class="fas fa-ellipsis-v" style="pointer-events: none;"></i>
                        </button>
                        <div class="dropdown-menu dropdown-menu-right shadow-sm border-0 p-2" style="min-width: auto;">
                            <div class="d-flex justify-content-center align-items-center" style="gap: 5px;">
                                <button class="btn btn-sm btn-light text-primary view-btn action-btn" data-id="${task.id}" data-action="view" title="Görüntüle"><i class="fas fa-eye" style="pointer-events: none;"></i></button>
                                
                                ${copyActionHtml}
                                
                                <button class="btn btn-sm btn-light text-warning edit-btn action-btn" data-id="${task.id}" data-action="edit" title="Düzenle"><i class="fas fa-edit" style="pointer-events: none;"></i></button>
                                ${assignActionHtml}
                                ${accrualActionHtml}
                                ${this.getPetitionActionButtonsHtml(task)}
                            </div>
                        </div>
                    </div>
                `;

                const row = document.createElement('tr');
                row.className = `task-row ${statusClass}`;
                row.setAttribute('data-status', task.status || '');
                
                // 🔥 2) Tablo Şablonu: "Son İşlem" kaldırıldı, ID renklendirildi
                row.innerHTML = `
                    <td>${this.activeTab === 'approval' ? '' : `<input type="checkbox" class="task-checkbox" value="${task.id}" ${this.selectedTaskIds.has(task.id) ? 'checked' : ''}>`}</td>
                    <td>
                        <div class="font-weight-bold ${idColorClass}" style="${idTooltip ? 'cursor:help;' : ''}" title="${idTooltip}">
                            #${task.id}
                        </div>
                    </td>
                    <td class="align-middle text-center">${task.originHtml}</td> <!-- 🔥 YENİ EKLENDİ -->
                    <td>
                        <div class="font-weight-bold text-primary">${task.appNo}</div>
                        <div class="small text-dark">${task.recordTitleDisplay}</div>
                        <div class="small text-muted" style="font-size: 0.8em;">${task.applicantName}</div>
                    </td>
                    <td>${task.taskTypeDisplay}${this.getPetitionReviewStatusHtml(task)}</td>
                    <td><span class="priority-badge ${priorityClass}">${task.priority}</span></td>
                    <td data-field="operationalDue" data-date="${dueDateISO}">${opDate}</td>
                    <td data-field="officialDue" data-date="${officialDueISO}">${offDate}</td>
                    <td>${formatToTRDate(task.createdAtObj)}</td>
                    <td>${task.assignedToDisplay || task.assignedTo_email || '-'}</td>
                    <td><span class="status-badge ${statusClass}">${task.statusText}</span></td>
                    <td class="text-center" style="overflow:visible;">${actionMenuHtml}</td>
                `;
                tableBody.appendChild(row);
            });

            this.updateSortIcons();
            this.attachCheckboxListeners();
            if (window.$) $('.dropdown-toggle').dropdown();

            if (window.DeadlineHighlighter) setTimeout(() => window.DeadlineHighlighter.refresh('islerim'), 50);
        }

        getTaskDetails(task) {
            const raw = task?.details;
            if (!raw) return {};
            if (typeof raw === 'object') return raw;
            try {
                const parsed = JSON.parse(raw);
                return typeof parsed === 'object' && parsed ? parsed : {};
            } catch (_) {
                return {};
            }
        }

        escapeHtml(value) {
            return String(value ?? '')
                .replace(/&/g, '&amp;')
                .replace(/</g, '&lt;')
                .replace(/>/g, '&gt;')
                .replace(/"/g, '&quot;')
                .replace(/'/g, '&#039;');
        }

        getPetitionReviewStatusHtml(task) {
            const taskType = String(task.taskType || task.task_type_id || '');
            const details = this.getTaskDetails(task);

            if (taskType === PETITION_REVIEW_TASK_TYPE) {
                const sourceId = details.source_task_id || details.parent_task_id || '';
                return sourceId ? `<div class="small text-muted mt-1">Kaynak İş #${this.escapeHtml(sourceId)}</div>` : '';
            }

            if (!PETITION_REVIEW_SOURCE_TYPES.has(taskType)) return '';

            const status = details.petition_review_status;
            if (!status) return '';
            const map = {
                ready: ['primary', 'Kontrole Gönderilebilir'],
                in_review: ['warning', 'Dilekçe Kontrolde'],
                approved: ['success', 'Dilekçe Onaylandı'],
                revision_requested: ['danger', 'Düzeltme İstendi']
            };
            const item = map[status];
            if (!item) return '';

            const note = details.petition_review_last_note || '';
            const reviewer = details.petition_review_last_reviewer_name || '';
            const revisedDoc = details.petition_review_revised_document || null;
            let html = `<div class="mt-1"><span class="badge badge-${item[0]}">${item[1]}</span></div>`;
            if (note) {
                const shortNote = note.length > 90 ? note.slice(0, 87) + '...' : note;
                html += `<div class="small text-danger mt-1" title="${this.escapeHtml(note)}"><strong>Not:</strong> ${this.escapeHtml(shortNote)}</div>`;
            }
            if (reviewer) html += `<div class="small text-muted">Kontrol eden: ${this.escapeHtml(reviewer)}</div>`;
            if (status === 'revision_requested') {
                html += `<button type="button" class="btn btn-link btn-sm p-0 mt-1 petition-feedback-btn action-btn" data-id="${task.id}" title="Düzeltme detayını görüntüle">
                    <i class="fas fa-comment-dots mr-1" style="pointer-events:none;"></i>Düzeltme detayını gör
                </button>`;
                if (revisedDoc?.url) {
                    html += `<div><a href="${this.escapeHtml(revisedDoc.url)}" target="_blank" rel="noopener" class="small font-weight-bold">
                        <i class="fas fa-file-download mr-1"></i>Revize dilekçeyi aç
                    </a></div>`;
                }
            }
            return html;
        }

        getPetitionActionButtonsHtml(task) {
            const taskType = String(task.taskType || task.task_type_id || '');
            const details = this.getTaskDetails(task);

            const reviewerRevisionReady =
                details.petition_review_status === 'revision_requested' &&
                !!details.petition_review_revised_document?.url;

            if (PETITION_REVIEW_SOURCE_TYPES.has(taskType) &&
                (details.petition_review_status === 'ready' || reviewerRevisionReady) &&
                !['completed','cancelled'].includes(task.status)) {
                const hasPreviousReview = Array.isArray(details.petition_review_history) && details.petition_review_history.length > 0;
                const title = hasPreviousReview ? 'Dilekçeyi Tekrar Kontrole Gönder' : 'Dilekçeyi Kontrole Gönder';
                return `<button class="btn btn-sm btn-light text-primary petition-send-review-btn action-btn" data-id="${task.id}" title="${title}"><i class="fas fa-paper-plane" style="pointer-events:none;"></i></button>`;
            }

            if (taskType === PETITION_REVIEW_TASK_TYPE && !['completed','cancelled'].includes(task.status) && (details.review_result || 'pending') === 'pending') {
                return `
                    <button class="btn btn-sm btn-light text-success petition-approve-btn action-btn" data-id="${task.id}" title="Dilekçeyi Onayla"><i class="fas fa-check" style="pointer-events:none;"></i></button>
                    <button class="btn btn-sm btn-light text-danger petition-revision-btn action-btn" data-id="${task.id}" title="Düzeltme İste"><i class="fas fa-edit" style="pointer-events:none;"></i></button>`;
            }
            return '';
        }

        ensurePetitionRevisionModal() {
            if (document.getElementById('petitionRevisionModal')) return;
            const modal = document.createElement('div');
            modal.id = 'petitionRevisionModal';
            modal.className = 'modal fade';
            modal.tabIndex = -1;
            modal.setAttribute('role', 'dialog');
            modal.innerHTML = `
                <div class="modal-dialog modal-xl modal-dialog-centered" role="document" style="max-width: 94vw; width: 94vw;">
                    <div class="modal-content shadow-lg" style="min-height: 82vh;">
                        <div class="modal-header">
                            <h5 class="modal-title"><i class="fas fa-edit text-danger mr-2"></i>Dilekçede Düzeltme İste</h5>
                            <button type="button" class="close" data-dismiss="modal"><span>&times;</span></button>
                        </div>
                        <div class="modal-body d-flex flex-column" style="min-height: 68vh;">
                            <div class="form-group flex-grow-1 d-flex flex-column">
                                <label class="font-weight-bold" for="petitionRevisionNote">Düzeltme Notu *</label>
                                <textarea id="petitionRevisionNote" class="form-control flex-grow-1" style="min-height: 46vh; resize: vertical;" placeholder="Düzeltilmesi gereken hususları ayrıntılı olarak yazınız..."></textarea>
                                <small class="text-muted mt-1">Bu not kaynak işi yapan kullanıcının İşlerim ekranında ve iş detayında gösterilecektir.</small>
                            </div>

                            <div class="form-group mb-0 border rounded p-3 bg-light">
                                <label class="font-weight-bold mb-2" for="petitionRevisionFile">
                                    <i class="fas fa-file-upload mr-1 text-primary"></i>Revize Edilmiş Dilekçe <span class="text-muted font-weight-normal">(opsiyonel)</span>
                                </label>
                                <input type="file" id="petitionRevisionFile" class="form-control-file" accept=".doc,.docx,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document">
                                <div id="petitionRevisionFileName" class="small text-muted mt-2">Dosya seçilmedi.</div>
                                <small class="text-muted d-block mt-1">Yalnız Microsoft Word belgeleri (.doc, .docx) kabul edilir.</small>
                                <small class="text-danger d-block mt-2">
                                    Revize dilekçe yüklerseniz kaynak işteki mevcut aktif dilekçe silinerek bununla değiştirilecektir.
                                </small>
                            </div>
                        </div>
                        <div class="modal-footer">
                            <button type="button" class="btn btn-secondary" data-dismiss="modal">İptal</button>
                            <button type="button" class="btn btn-danger px-4" id="savePetitionRevisionBtn"><i class="fas fa-paper-plane mr-1"></i>Düzeltme İste</button>
                        </div>
                    </div>
                </div>`;
            document.body.appendChild(modal);

            document.getElementById('petitionRevisionFile')?.addEventListener('change', (e) => {
                const file = e.target.files?.[0] || null;
                const nameEl = document.getElementById('petitionRevisionFileName');

                if (file && !this.isWordDocument(file)) {
                    e.target.value = '';
                    if (nameEl) nameEl.textContent = 'Dosya seçilmedi.';
                    return showNotification('Revize dilekçe yalnızca Word belgesi (.doc veya .docx) olabilir.', 'warning');
                }

                if (nameEl) nameEl.textContent = file ? `${file.name} (${Math.max(1, Math.round(file.size / 1024))} KB)` : 'Dosya seçilmedi.';
            });

            document.getElementById('savePetitionRevisionBtn')?.addEventListener('click', async (e) => {
                const note = document.getElementById('petitionRevisionNote')?.value?.trim();
                if (!note) return showNotification('Düzeltme notu zorunludur.', 'warning');
                const taskId = this.pendingRevisionReviewTaskId;
                if (!taskId) return;
                const revisedFile = document.getElementById('petitionRevisionFile')?.files?.[0] || null;
                if (revisedFile && !this.isWordDocument(revisedFile)) {
                    return showNotification('Revize dilekçe yalnızca Word belgesi (.doc veya .docx) olabilir.', 'warning');
                }
                await this.handleCompletePetitionReview(taskId, 'revision_requested', note, e.currentTarget, revisedFile);
            });
        }

        ensurePetitionFeedbackModal() {
            if (document.getElementById('petitionFeedbackModal')) return;
            const modal = document.createElement('div');
            modal.id = 'petitionFeedbackModal';
            modal.className = 'modal fade';
            modal.tabIndex = -1;
            modal.setAttribute('role', 'dialog');
            modal.innerHTML = `
                <div class="modal-dialog modal-lg modal-dialog-centered" role="document">
                    <div class="modal-content shadow-lg">
                        <div class="modal-header">
                            <h5 class="modal-title"><i class="fas fa-comment-dots text-danger mr-2"></i>Dilekçe Düzeltme Detayı</h5>
                            <button type="button" class="close" data-dismiss="modal"><span>&times;</span></button>
                        </div>
                        <div class="modal-body">
                            <div id="petitionFeedbackMeta" class="small text-muted mb-3"></div>
                            <div class="border rounded p-3 bg-light" style="white-space: pre-wrap;" id="petitionFeedbackNote"></div>
                            <div id="petitionFeedbackDocument" class="mt-3"></div>
                        </div>
                        <div class="modal-footer">
                            <button type="button" class="btn btn-secondary" data-dismiss="modal">Kapat</button>
                        </div>
                    </div>
                </div>`;
            document.body.appendChild(modal);
        }

        openPetitionFeedbackModal(taskId) {
            const task = this.allTasks.find(t => String(t.id) === String(taskId));
            if (!task) return;
            const details = this.getTaskDetails(task);
            const meta = document.getElementById('petitionFeedbackMeta');
            const note = document.getElementById('petitionFeedbackNote');
            const doc = document.getElementById('petitionFeedbackDocument');

            const reviewer = details.petition_review_last_reviewer_name || 'Kontrol görevlisi';
            const reviewedAt = details.petition_review_last_reviewed_at
                ? new Date(details.petition_review_last_reviewed_at).toLocaleString('tr-TR')
                : '';
            if (meta) meta.textContent = `${reviewer}${reviewedAt ? ' · ' + reviewedAt : ''}`;
            if (note) note.textContent = details.petition_review_last_note || 'Düzeltme notu bulunmuyor.';

            const revisedDoc = details.petition_review_revised_document || null;
            if (doc) {
                doc.innerHTML = revisedDoc?.url
                    ? `<a href="${this.escapeHtml(revisedDoc.url)}" target="_blank" rel="noopener" class="btn btn-outline-primary">
                           <i class="fas fa-file-download mr-1"></i>${this.escapeHtml(revisedDoc.name || 'Revize Dilekçeyi Aç')}
                       </a>`
                    : '<span class="small text-muted">Kontrol görevlisi tarafından revize dilekçe yüklenmemiştir.</span>';
            }

            if (window.$) $('#petitionFeedbackModal').modal('show');
        }

        openPetitionRevisionModal(taskId) {
            this.pendingRevisionReviewTaskId = taskId;
            const textarea = document.getElementById('petitionRevisionNote');
            const fileInput = document.getElementById('petitionRevisionFile');
            const nameEl = document.getElementById('petitionRevisionFileName');
            if (textarea) textarea.value = '';
            if (fileInput) fileInput.value = '';
            if (nameEl) nameEl.textContent = 'Dosya seçilmedi.';
            if (window.$) $('#petitionRevisionModal').modal('show');
        }


        isWordDocument(file) {
            if (!file) return false;
            const fileName = String(file.name || '').toLowerCase();
            const validExtension = fileName.endsWith('.doc') || fileName.endsWith('.docx');
            const validMimeTypes = new Set([
                'application/msword',
                'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
                ''
            ]);
            return validExtension && validMimeTypes.has(String(file.type || '').toLowerCase());
        }

        getStoragePathFromPublicUrl(url) {
            if (!url) return null;
            const marker = '/storage/v1/object/public/documents/';
            const idx = String(url).indexOf(marker);
            if (idx === -1) return null;
            try {
                return decodeURIComponent(String(url).slice(idx + marker.length));
            } catch (_) {
                return String(url).slice(idx + marker.length);
            }
        }

        async handleSendPetitionForReview(taskId, button) {
            if (button) button.disabled = true;
            const loader = window.showSimpleLoading ? window.showSimpleLoading('Dilekçe Kontrole Gönderiliyor', 'Kontrol görevi oluşturuluyor...') : null;
            try {
                const sourceTask = this.allTasks.find(t => String(t.id) === String(taskId));
                const sourceDetails = this.getTaskDetails(sourceTask);
                if (sourceDetails.petition_review_status === 'revision_requested' && sourceDetails.petition_review_revised_document?.url) {
                    const { error: syncError } = await supabase.rpc('sync_petition_review_readiness', {
                        p_source_task_id: String(taskId)
                    });
                    if (syncError) throw syncError;
                }

                const { data, error } = await supabase.rpc('send_petition_for_review', {
                    p_source_task_id: String(taskId)
                });
                if (error) throw error;
                const assignee = data?.assigned_to_name || data?.assigned_to_email || 'kontrol görevlisi';
                showNotification(`Dilekçe ${assignee} kullanıcısına kontrole gönderildi.`, 'success');
                await this.loadAllData();
            } catch (err) {
                console.error('Dilekçe kontrole gönderme hatası:', err);
                showNotification(err.message || 'Dilekçe kontrole gönderilemedi.', 'error');
            } finally {
                if (loader) loader.hide();
                if (button) button.disabled = false;
            }
        }

        async handleCompletePetitionReview(reviewTaskId, result, note = null, button = null, revisedFile = null) {
            if (result === 'approved' && !confirm('Dilekçeyi onaylamak istediğinize emin misiniz?')) return;
            if (button) button.disabled = true;
            const loader = window.showSimpleLoading ? window.showSimpleLoading('Dilekçe Kontrolü Sonuçlandırılıyor', 'Lütfen bekleyiniz...') : null;

            let uploadedPath = null;
            let revisedDocument = null;

            try {
                if (revisedFile && result !== 'revision_requested') {
                    throw new Error('Revize dilekçe yalnız Düzeltme İste işlemi sırasında yüklenebilir.');
                }

                if (revisedFile) {
                    const reviewTask = this.allTasks.find(t => String(t.id) === String(reviewTaskId));
                    const reviewDetails = this.getTaskDetails(reviewTask);
                    const sourceTaskId = reviewDetails.source_task_id || reviewDetails.parent_task_id;
                    if (!sourceTaskId) throw new Error('Kaynak iş bağlantısı bulunamadı.');

                    const documentId = crypto.randomUUID ? crypto.randomUUID() : `revision-${Date.now()}`;
                    const cleanFileName = revisedFile.name.replace(/[^a-zA-Z0-9.\-_]/g, '_');
                    uploadedPath = `tasks/${sourceTaskId}/petition-revisions/${documentId}_${cleanFileName}`;

                    const uploadResult = await storageService.uploadFile('documents', uploadedPath, revisedFile);
                    if (!uploadResult?.success) throw new Error(uploadResult?.error || 'Revize dilekçe yüklenemedi.');

                    revisedDocument = {
                        id: documentId,
                        name: revisedFile.name,
                        url: uploadResult.url,
                        storagePath: uploadedPath
                    };
                }

                const { data, error } = await supabase.rpc('complete_petition_review', {
                    p_review_task_id: String(reviewTaskId),
                    p_result: result,
                    p_note: note,
                    p_revised_document_id: revisedDocument?.id || null,
                    p_revised_document_name: revisedDocument?.name || null,
                    p_revised_document_url: revisedDocument?.url || null,
                    p_revised_document_storage_path: revisedDocument?.storagePath || null
                });
                if (error) throw error;

                const replacedDocs = Array.isArray(data?.replaced_documents) ? data.replaced_documents : [];
                const oldPaths = replacedDocs
                    .map(d => this.getStoragePathFromPublicUrl(d?.url))
                    .filter(Boolean);

                if (oldPaths.length > 0) {
                    try {
                        const { error: removeError } = await supabase.storage.from('documents').remove(oldPaths);
                        if (removeError) console.warn('Eski dilekçe storage temizliği tamamlanamadı:', removeError);
                    } catch (cleanupErr) {
                        console.warn('Eski dilekçe storage temizliği tamamlanamadı:', cleanupErr);
                    }
                }

                if (window.$) $('#petitionRevisionModal').modal('hide');
                this.pendingRevisionReviewTaskId = null;

                if (result === 'approved') {
                    showNotification('Dilekçe onaylandı.', 'success');
                } else if (revisedDocument) {
                    showNotification('Düzeltme notu kaydedildi ve kaynak işteki dilekçe revize belge ile değiştirildi.', 'success');
                } else {
                    showNotification('Düzeltme talebi kaynak işi yapan kullanıcıya iletildi.', 'success');
                }

                await this.loadAllData();
            } catch (err) {
                if (uploadedPath) {
                    try { await supabase.storage.from('documents').remove([uploadedPath]); } catch (_) {}
                }
                console.error('Dilekçe kontrol sonucu kaydedilemedi:', err);
                showNotification(err.message || 'Dilekçe kontrol sonucu kaydedilemedi.', 'error');
            } finally {
                if (loader) loader.hide();
                if (button) button.disabled = false;
            }
        }

        populateStatusFilterDropdown() {
            const select = document.getElementById('statusFilter');
            if(!select) return;
            select.innerHTML = '<option value="all">Tümü</option>';
            Object.entries(this.statusDisplayMap).forEach(([value, text]) => {
                const opt = document.createElement('option');
                opt.value = value;
                opt.textContent = text;
                select.appendChild(opt);
            });
        }

        async showTaskDetailModal(taskId) { 
            const task = [...this.allTasks, ...this.approvalTasks].find(t => String(t.id) === String(taskId));
            if (!task || !this.taskDetailManager) return;

            const modal = document.getElementById('taskDetailModal');
            const title = document.getElementById('modalTaskTitle');
            
            modal.classList.add('show');
            title.textContent = 'Yükleniyor...';
            this.taskDetailManager.showLoading();

            try {
                // 🔥 Supabase'den bu işe ait tahakkukları çek
                const accResult = await accrualService.getAccrualsByTaskId(task.id);
                const relatedAccruals = accResult.success ? accResult.data : [];

                // 🔥 Supabase'den Anlık Portföy Çekimi
                let ipRecord = null;
                if (task.relatedIpRecordId) {
                    try {
                        const { data: ipSnap } = await supabase.from('ip_records').select('*').eq('id', String(task.relatedIpRecordId)).maybeSingle();
                        if (ipSnap) {
                            ipRecord = ipSnap;
                        } else {
                            const { data: suitSnap } = await supabase.from('suits').select('*').eq('id', String(task.relatedIpRecordId)).maybeSingle();
                            if (suitSnap) ipRecord = suitSnap;
                        }
                    } catch(e) { console.warn("Kayıt detayı çekilemedi:", e); }
                }
                
                const transactionType = this.allTransactionTypes.find(t => String(t.id) === String(task.taskType));
                const assignedUser = task.assignedTo_email ? { email: task.assignedTo_email, displayName: task.assignedTo_email } : null;

                title.textContent = `İş Detayı (${task.id})`;
                this.taskDetailManager.render(task, { ipRecord, transactionType, assignedUser, accruals: relatedAccruals });
            } catch (e) {
                console.error("Detay yüklenemedi:", e);
                this.taskDetailManager.showError('Hata oluştu.');
            }
        }

        async showCreateAccrualModal(taskId) {
            this.currentTaskForAccrual = this.allTasks.find(t => t.id === taskId);
            if (!this.currentTaskForAccrual) return;
            this.accrualFormManager.reset();
            
            const getEpats = (t) => {
                if (!t) return null;
                if (t.documents && Array.isArray(t.documents)) return t.documents.find(d => d.type === 'epats_document' || d.type === 'court_filed_pdf');
                return t.epats_doc_url ? { name: t.epats_doc_name, url: t.epats_doc_url, type: 'epats_document' } : null;
            };

            let epatsDoc = getEpats(this.currentTaskForAccrual);
            const parentId = this.currentTaskForAccrual.transactionId || null;
            
            if (!epatsDoc && parentId) {
                let parent = this.allTasks.find(t => String(t.id) === String(parentId));
                if (!parent) {
                    try {
                        const { data: parentSnap } = await supabase.from('tasks').select('*').eq('id', String(parentId)).maybeSingle();
                        if (parentSnap) parent = parentSnap;
                    } catch (e) { console.warn('Parent fetch error:', e); }
                }
                epatsDoc = getEpats(parent);
            }
            
            this.accrualFormManager.showEpatsDoc(epatsDoc);

            // 🔥 3. DÜZELTME: "Ek Tahakkuk Ekle" (myTaskAcc öneki) için Müvekkil Otomatik Doldurma
            const taskOwnerId = this.currentTaskForAccrual.task_owner_id || this.currentTaskForAccrual.relatedPartyId;
            if (taskOwnerId && this.allPersons) {
                const foundPerson = this.allPersons.find(p => String(p.id) === String(taskOwnerId));
                if (foundPerson) {
                    setTimeout(() => {
                        this.accrualFormManager.selectedTpParty = foundPerson;
                        this.accrualFormManager.manualSelectDisplay('myTaskAccTpInvoiceParty', foundPerson);
                        this.accrualFormManager.checkSasRequirement(foundPerson);
                        this.accrualFormManager.calculateTotal();
                    }, 50);
                }
            }

            document.getElementById('createMyTaskAccrualModal').classList.add('show');
        }

        async handleSaveNewAccrual() { 
            if (!this.currentTaskForAccrual) return;

            const btn = document.getElementById('saveNewAccrualBtn') || document.getElementById('submitNewAccrualBtn');
            if (btn) btn.disabled = true;

            const result = this.accrualFormManager.getData();
            if (!result.success) { 
                showNotification(result.error, 'error'); 
                if (btn) btn.disabled = false;
                return; 
            }

            let loader = window.showSimpleLoading ? window.showSimpleLoading('Tahakkuk Kaydediliyor') : null;

            // 🔥 ID ÜRETME VEYA DOSYA YÜKLEME YOK!
            // Tüm veriyi paketleyip doğrudan Merkezi Servise yolluyoruz. Counter işlemini servis yapacak.
            const newAccrual = {
                taskId: this.currentTaskForAccrual.id,
                taskTitle: this.currentTaskForAccrual.title,
                ...result.data, 
                status: 'unpaid',
                remainingAmount: result.data.totalAmount
            };

            try {
                const res = await accrualService.addAccrual(newAccrual);
                if (!res.success) throw new Error(res.error || "Tahakkuk oluşturulamadı.");

                if (loader) loader.hide();
                showNotification('Ek tahakkuk başarıyla oluşturuldu!', 'success'); 
                this.closeModal('createMyTaskAccrualModal'); 
                await this.loadAllData(); 
                
            } catch (e) {
                if (loader) loader.hide();
                showNotification('Hata: ' + (e?.message || e), 'error');
            } finally {
                if (btn) btn.disabled = false;
            }
        }

        async openCompleteAccrualModal(taskId) {
            const task = this.allTasks.find(t => t.id === taskId);
            if (!task) return;

            const taskIdInput = document.getElementById('targetTaskIdForCompletion');
            if(taskIdInput) taskIdInput.value = taskId;

            if(this.completeTaskFormManager) {
                this.completeTaskFormManager.reset();
                
                let detailsObj = {};
                if (task.details) {
                    if (typeof task.details === 'string') {
                        try { detailsObj = JSON.parse(task.details); } catch(e) {}
                    } else {
                        detailsObj = task.details;
                    }
                }
                
                const parentId = task.related_task_id || task.relatedTaskId || detailsObj.parent_task_id || detailsObj.relatedTaskId;
                const docLookupTaskId = parentId ? String(parentId) : String(taskId);
                
                this.completeTaskFormManager.showEpatsDoc(null);

                if (docLookupTaskId) {
                    try {
                        const { data: pTask } = await supabase.from('tasks').select('details').eq('id', docLookupTaskId).single();
                        
                        let epatsDoc = null;
                        
                        if (pTask && pTask.details) {
                            let pDetails = typeof pTask.details === 'string' ? JSON.parse(pTask.details) : pTask.details;
                            if (pDetails.documents && Array.isArray(pDetails.documents)) {
                                epatsDoc = pDetails.documents.find(d => ['epats_document', 'court_filed_pdf', 'supporting_expense_doc'].includes(d.type));
                            }
                        }

                        if (!epatsDoc) {
                            const { data: docData } = await supabase
                                .from('task_documents')
                                .select('document_name, document_url, document_type')
                                .eq('task_id', docLookupTaskId)
                                .order('uploaded_at', { ascending: false });

                            if (docData && docData.length > 0) {
                                const targetDoc = docData.find(d => ['epats_document', 'court_filed_pdf', 'supporting_expense_doc'].includes(d.document_type))
                                    || docData.find(d => !['petition', 'petition_previous'].includes(d.document_type))
                                    || docData[0];
                                epatsDoc = { name: targetDoc.document_name, url: targetDoc.document_url, type: targetDoc.document_type || 'epats_document' };
                            }
                        }

                        if (epatsDoc) {
                            this.completeTaskFormManager.showEpatsDoc(epatsDoc);
                        }
                    } catch (e) { 
                        console.warn('Belge çekilirken hata oluştu:', e); 
                    }
                }

                const autoFillTaskOwner = () => {
                    const taskOwnerId = task.task_owner_id || task.relatedPartyId || detailsObj.relatedPartyId || detailsObj.applicant_id;
                    if (taskOwnerId && this.allPersons) {
                        const foundPerson = this.allPersons.find(p => String(p.id) === String(taskOwnerId));
                        if (foundPerson) {
                            setTimeout(() => {
                                this.completeTaskFormManager.selectedTpParty = foundPerson;
                                this.completeTaskFormManager.manualSelectDisplay('compTpInvoiceParty', foundPerson);
                                this.completeTaskFormManager.checkSasRequirement(foundPerson);
                                this.completeTaskFormManager.calculateTotal();
                            }, 50);
                        }
                    }
                };

                const targetAccrualId = task.targetAccrualId || task.target_accrual_id || detailsObj.target_accrual_id; 
                if (targetAccrualId) {
                    try {
                        const { data: accSnap } = await supabase.from('accruals').select('*, accrual_documents(*)').eq('id', String(targetAccrualId)).single();
                        if (accSnap) {
                            const mappedAcc = {
                                ...accSnap,
                                files: accSnap.accrual_documents ? accSnap.accrual_documents.map(d => ({
                                    id: d.id, name: d.document_name, url: d.document_url, type: d.document_type
                                })) : [],
                                totalAmount: accSnap.total_amount,
                                remainingAmount: accSnap.remaining_amount,
                                officialFee: { amount: accSnap.official_fee_amount, currency: accSnap.official_fee_currency },
                                serviceFee: { amount: accSnap.service_fee_amount, currency: accSnap.service_fee_currency },
                                vatRate: accSnap.vat_rate,
                                tpeInvoiceNo: accSnap.tpe_invoice_no,
                                evrekaInvoiceNo: accSnap.evreka_invoice_no,
                                description: accSnap.description,
                                isForeignTransaction: accSnap.is_foreign_transaction
                            };
                            this.completeTaskFormManager.setData(mappedAcc);

                            // 🔥 YENİ EKLENEN ÇÖZÜM: Tahakkuk veritabanında var ama Fatura Tarafı (Kişi) BOŞSA, görev sahibini otomatik ata!
                            if (!accSnap.tp_invoice_party_id) {
                                autoFillTaskOwner();
                            }
                        }
                    } catch (e) {
                        console.warn('Target accrual fetch error:', e);
                    }
                } else if (detailsObj.draft_accrual) {
                    // 🔥 YENİ: Daha önce kaydedilen taslak form verilerini geri yükle
                    this.completeTaskFormManager.setData(detailsObj.draft_accrual);
                    if (!detailsObj.draft_accrual.tpInvoiceParty && !detailsObj.draft_accrual.tp_invoice_party_id) {
                        autoFillTaskOwner();
                    }
                } else {
                    autoFillTaskOwner();
                    if (detailsObj.expense_category || detailsObj.lawyer_expense_note) {
                        const descEl = document.getElementById('compAccrualDescription');
                        if (descEl && !descEl.value) {
                            descEl.value = [
                                detailsObj.expense_category ? `Masraf Türü: ${detailsObj.expense_category}` : null,
                                detailsObj.lawyer_expense_note ? `Avukat Notu: ${detailsObj.lawyer_expense_note}` : null
                            ].filter(Boolean).join('\n');
                        }
                    }
                }
            }

            const modal = document.getElementById('completeAccrualTaskModal');
            if(modal) modal.classList.add('show');
        }

        // 🔥 YENİ: Tahakkuk Oluşturmadan Form Verilerini Taslak Olarak Kaydetme
        async handleSaveAccrualDraft() {
            const taskId = document.getElementById('targetTaskIdForCompletion')?.value;
            const task = this.allTasks.find(t => String(t.id) === String(taskId));
            if (!task) return;

            const btn = document.getElementById('saveDraftAccrualBtn');
            if (btn) btn.disabled = true;

            const result = this.completeTaskFormManager.getData({ isDraft: true });
            if (!result.success) {
                showNotification(result.error, 'error');
                if (btn) btn.disabled = false;
                return;
            }

            let loader = window.showSimpleLoading ? window.showSimpleLoading('Taslak Kaydediliyor') : null;

            try {
                const formData = result.data || {};
                const rawFiles = Array.isArray(formData.files) ? Array.from(formData.files) : (formData.files ? Array.from(formData.files) : []);
                const hasLocalFile = rawFiles.some(f => typeof File !== 'undefined' && f instanceof File);
                const serializableFiles = rawFiles.filter(f => f && !(typeof File !== 'undefined' && f instanceof File));

                const draftPayload = {
                    ...formData,
                    foreignInvoiceFile: null,
                    files: serializableFiles,
                    savedAt: new Date().toISOString()
                };

                let detailsObj = {};
                if (task.details) {
                    if (typeof task.details === 'string') {
                        try { detailsObj = JSON.parse(task.details); } catch (e) { detailsObj = {}; }
                    } else {
                        detailsObj = { ...task.details };
                    }
                }

                detailsObj.draft_accrual = draftPayload;

                const { error: updateErr } = await supabase
                    .from('tasks')
                    .update({
                        details: detailsObj,
                        updated_at: new Date().toISOString()
                    })
                    .eq('id', String(taskId));

                if (updateErr) throw updateErr;

                await supabase.from('task_history').insert([{
                    task_id: String(taskId),
                    action: 'Tahakkuk form verileri taslak olarak kaydedildi (tahakkuk oluşturulmadı).',
                    user_id: this.currentUser?.uid || this.currentUser?.id || null,
                    created_at: new Date().toISOString()
                }]);

                if (loader) loader.hide();
                const msg = hasLocalFile
                    ? 'Form verileri taslak olarak kaydedildi. (Not: Yeni seçilen dosyalar kesin tahakkuk oluşturma aşamasında yüklenir.)'
                    : 'Form verileri taslak olarak kaydedildi. Tahakkuk henüz oluşturulmadı.';
                showNotification(msg, 'success');

                this.closeModal('completeAccrualTaskModal');
                await this.loadAllData();

            } catch (e) {
                if (loader) loader.hide();
                console.error('Taslak kaydetme hatası:', e);
                showNotification('Taslak kaydedilirken hata oluştu: ' + e.message, 'error');
            } finally {
                if (btn) btn.disabled = false;
            }
        }

        async handleCompleteAccrualSubmission() {
            const taskId = document.getElementById('targetTaskIdForCompletion')?.value;
            const task = this.allTasks.find(t => t.id === taskId);
            if (!task) return;

            const btn = document.getElementById('submitCompleteAccrualBtn');
            if (btn) btn.disabled = true;

            const result = this.completeTaskFormManager.getData();
            if (!result.success) {
                showNotification(result.error, 'error');
                if (btn) btn.disabled = false;
                return;
            }

            const formData = result.data;
            const { files, ...formDataNoFiles } = formData; 

            let loader = window.showSimpleLoading ? window.showSimpleLoading('İşlem Tamamlanıyor') : null;

            // 🔥 ÇÖZÜM 2: Supabase Storage Bucket Adı 'documents' Olarak Düzeltildi
            let uploadedFiles = [];
            if (files && files.length > 0) {
                try {
                    const file = files[0];
                    if (typeof File !== 'undefined' && file instanceof File) {
                        const cleanFileName = file.name.replace(/[^a-zA-Z0-9.\-_]/g, '_');
                        
                        // Dosya yolu: accruals/foreign_invoices/dosya_adi
                        const filePath = `accruals/foreign_invoices/${Date.now()}_${cleanFileName}`;
                        
                        // Bucket adı 'documents' yapıldı
                        const { error: uploadError } = await supabase.storage.from('documents').upload(filePath, file);
                        if (uploadError) throw uploadError;

                        const { data: urlData } = supabase.storage.from('documents').getPublicUrl(filePath);
                        uploadedFiles.push({
                            name: file.name,
                            url: urlData.publicUrl,
                            type: 'foreign_invoice',
                            documentDesignation: 'Yurtdışı Fatura/Debit',
                            uploadedAt: new Date().toISOString()
                        });
                    }
                } catch (err) {
                    if (loader) loader.hide();
                    console.error("Yükleme Hatası:", err);
                    showNotification("Dosya yükleme hatası.", "error");
                    if (btn) btn.disabled = false;
                    return;
                }
            }

            let detailsObj = {};
            if (task.details) {
                if (typeof task.details === 'string') {
                    try { detailsObj = JSON.parse(task.details); } catch(e) {}
                } else {
                    detailsObj = { ...task.details };
                }
            }
            
            const parentId = detailsObj.relatedTaskId || task.relatedTaskId || detailsObj.parent_task_id;
            let targetTaskId = parentId ? String(parentId) : taskId;
            let targetTaskTitle = task.title ? task.title.replace('Tahakkuk Oluşturma: ', '') : 'Tahakkuk';

            if (parentId) {
                try {
                    const { data: pTask } = await supabase.from('tasks').select('title').eq('id', targetTaskId).single();
                    if (pTask) targetTaskTitle = pTask.title;
                } catch(e) {}
            }

            const basePayload = {
                taskId: targetTaskId, 
                taskTitle: targetTaskTitle,
                ...formDataNoFiles,

                officialFeeAmount: formDataNoFiles.officialFee?.amount || 0,
                officialFeeCurrency: formDataNoFiles.officialFee?.currency || 'TRY',
                serviceFeeAmount: formDataNoFiles.serviceFee?.amount || 0,
                serviceFeeCurrency: formDataNoFiles.serviceFee?.currency || 'TRY',

                tpeInvoiceNo: formDataNoFiles.tpeInvoiceNo?.trim() || null,
                evrekaInvoiceNo: formDataNoFiles.evrekaInvoiceNo?.trim() || null
            };

            const targetAccrualId = task.targetAccrualId || task.target_accrual_id || detailsObj.target_accrual_id;

            try {
                if (targetAccrualId) {
                    const { data: existing } = await supabase.from('accruals').select('*').eq('id', String(targetAccrualId)).single();
                    if (!existing) throw new Error('Güncellenecek tahakkuk bulunamadı.');

                    const mergedFiles = uploadedFiles.length > 0
                        ? [ ...(existing.files || []), ...uploadedFiles ]
                        : (existing.files || []);

                    let remainingAmountUpdate = {};
                    try {
                        const sameRemaining = JSON.stringify(existing.remaining_amount || null) === JSON.stringify(existing.total_amount || null);
                        if (sameRemaining) remainingAmountUpdate = { remainingAmount: basePayload.totalAmount };
                    } catch (_) {}

                    const updates = {
                        ...basePayload,
                        files: mergedFiles,
                        ...remainingAmountUpdate
                    };

                    const updRes = await accrualService.updateAccrual(String(targetAccrualId), updates);
                    if (!updRes.success) throw new Error(updRes.error);

                } else {
                    const newAccrual = {
                        ...basePayload,
                        status: 'unpaid',
                        remainingAmount: basePayload.totalAmount,
                        files: uploadedFiles
                    };

                    const addRes = await accrualService.addAccrual(newAccrual);
                    if (!addRes.success) throw new Error(addRes.error);

                    await taskService.updateTask(taskId, { target_accrual_id: addRes.data.id });
                }

                // 🔥 YENİ: Kesin tahakkuk oluştuğu için varsa eski taslak verisini temizle
                if (detailsObj.draft_accrual) {
                    delete detailsObj.draft_accrual;
                    await supabase.from('tasks').update({ details: detailsObj }).eq('id', String(taskId));
                }

                let historyArray = task.history ? [...task.history] : [];
                historyArray.push({
                    action: targetAccrualId ? 'Tahakkuk güncellenerek görev tamamlandı.' : 'Tahakkuk oluşturularak görev tamamlandı.',
                    timestamp: new Date().toISOString(),
                    userEmail: this.currentUser?.email || 'Bilinmeyen Kullanıcı'
                });

                const updateData = {
                    status: 'completed',
                    updatedAt: new Date().toISOString(),
                    history: historyArray
                };

                const taskResult = await taskService.updateTask(taskId, updateData);
                
                if (!taskResult.success) {
                    await supabase.from('tasks').update({ status: 'completed' }).eq('id', taskId);
                }

                if (loader) loader.hide();
                showNotification(targetAccrualId ? 'Tahakkuk güncellendi ve görev tamamlandı.' : 'Tahakkuk oluşturuldu ve asıl işe bağlandı.', 'success');
                this.closeModal('completeAccrualTaskModal');
                
                await this.loadAllData();

            } catch (e) {
                if (loader) loader.hide();
                showNotification('Hata: ' + e.message, 'error');
            } finally {
                if (btn) btn.disabled = false;
            }
        }

        closeModal(modalId) {
            const m = document.getElementById(modalId);
            if(m) m.classList.remove('show');
            if (modalId === 'createMyTaskAccrualModal' && this.accrualFormManager) {
                this.accrualFormManager.reset();
                this.currentTaskForAccrual = null;
            }
            if (modalId === 'completeAccrualTaskModal' && this.completeTaskFormManager) {
                this.completeTaskFormManager.reset();
            }
        }

        // 🔥 GÜNCEL VE KUSURSUZ: Tüm Alt Tabloları ve WIPO Çocuklarını Birebir Klonlayan Derin Kopyalama Motoru
        async handleDuplicateTask(taskId) {
            if (!confirm('Bu işin ve bağlı olduğu portföyün (Marka örneği, WIPO ülkeleri ve emtia listesi dahil) birebir kopyası taslak olarak oluşturulacak. Devam etmek istiyor musunuz?')) return;

            let loader = window.showSimpleLoading ? window.showSimpleLoading('Derin Kopyalama Yapılıyor', 'Tüm ilişkisel veriler analiz edilip klonlanıyor...') : null;

            try {
                // 1. Asıl işi çek
                const { data: originalTask, error: fetchErr } = await supabase.from('tasks').select('*').eq('id', String(taskId)).single();
                if (fetchErr) throw fetchErr;

                // 2. İŞ TİPİNİ ANALİZ ET
                const tTypeId = String(originalTask.task_type_id || originalTask.taskType);
                const transactionType = this.allTransactionTypes.find(t => String(t.id) === tTypeId);
                
                const isApplication = transactionType && (
                    String(transactionType.id).includes('application') || 
                    String(transactionType.name).toLowerCase().includes('başvuru') || 
                    String(transactionType.alias).toLowerCase().includes('başvuru')
                );

                let newIpRecordId = null;
                const oldIpRecordId = originalTask.ip_record_id;
                
                // 🔥 BUG FIX 1: Alt kayıtların ID'lerini işlem (transaction) oluştururken kullanmak için bir dizide tutuyoruz.
                const newChildRecordIds = [];

                // 3. BAŞVURU İŞİ İSE: Portföyü Birebir (Deep Copy) Klonla
                if (isApplication && oldIpRecordId) {
                    const { data: oldIp } = await supabase.from('ip_records').select('*').eq('id', String(oldIpRecordId)).single();
                    
                    if (oldIp) {
                        const { id, created_at, updated_at, application_number, registration_number, old_transactions, ...ipCopyData } = oldIp;
                        
                        // Yeni Portföy (IP Record) için zorunlu benzersiz ID üret
                        const generatedIpRecordId = crypto.randomUUID();
                        
                        const { data: newIp, error: newIpErr } = await supabase.from('ip_records').insert([{
                            ...ipCopyData,
                            id: generatedIpRecordId, 
                            status: 'draft',
                            portfolio_status: 'draft'
                        }]).select('id').single();
                        
                        if (!newIpErr && newIp) {
                            newIpRecordId = newIp.id;

                            // A) Sınıfları (Nice) Kopyala
                            const { data: oldClasses } = await supabase.from('ip_record_classes').select('*').eq('ip_record_id', String(oldIpRecordId));
                            if (oldClasses && oldClasses.length > 0) {
                                const newClasses = oldClasses.map(c => { const { id, created_at, ...cData } = c; return { ...cData, id: crypto.randomUUID(), ip_record_id: newIpRecordId }; });
                                await supabase.from('ip_record_classes').insert(newClasses);
                            }

                            // B) Sahipleri (Applicants) Kopyala
                            const { data: oldApplicants } = await supabase.from('ip_record_applicants').select('*').eq('ip_record_id', String(oldIpRecordId));
                            if (oldApplicants && oldApplicants.length > 0) {
                                const newApplicants = oldApplicants.map(a => { const { id, created_at, ...aData } = a; return { ...aData, id: crypto.randomUUID(), ip_record_id: newIpRecordId }; });
                                await supabase.from('ip_record_applicants').insert(newApplicants);
                            }
                            
                            // C) Marka Detaylarını (Görsel ve Metin) Kopyala
                            const { data: oldDetails } = await supabase.from('ip_record_trademark_details').select('*').eq('ip_record_id', String(oldIpRecordId));
                            if (oldDetails && oldDetails.length > 0) {
                                const newDetails = oldDetails.map(d => { const { id, created_at, ...dData } = d; return { ...dData, id: crypto.randomUUID(), ip_record_id: newIpRecordId, brand_name: d.brand_name ? `[KOPYA] ${d.brand_name}` : '' }; });
                                await supabase.from('ip_record_trademark_details').insert(newDetails);
                            }

                            // D) WIPO / ARIPO Alt Ülkelerini (Child Kayıtları) Kopyala!
                            const { data: oldChildren } = await supabase.from('ip_records')
                                .select('*')
                                .eq('parent_id', String(oldIpRecordId))
                                .eq('transaction_hierarchy', 'child');

                            if (oldChildren && oldChildren.length > 0) {
                                for (const child of oldChildren) {
                                    const childId = child.id;
                                    const { id: cId, created_at: cAt, updated_at: uAt, parent_id: pId, ...childCopyData } = child;
                                    const generatedChildId = crypto.randomUUID();

                                    // Alt ülkenin kendisini kopyala
                                    await supabase.from('ip_records').insert([{
                                        ...childCopyData,
                                        id: generatedChildId,
                                        parent_id: newIpRecordId,
                                        status: 'draft',
                                        portfolio_status: 'draft'
                                    }]);

                                    newChildRecordIds.push(generatedChildId); // 🔥 BUG FIX 1 Devamı: ID'yi listeye ekle

                                    // Alt ülkenin marka detaylarını kopyala
                                    const { data: oldChildDetails } = await supabase.from('ip_record_trademark_details').select('*').eq('ip_record_id', String(childId));
                                    if (oldChildDetails && oldChildDetails.length > 0) {
                                        const newChildDetails = oldChildDetails.map(cd => { const { id, created_at, ...cdData } = cd; return { ...cdData, id: crypto.randomUUID(), ip_record_id: generatedChildId }; });
                                        await supabase.from('ip_record_trademark_details').insert(newChildDetails);
                                    }
                                }
                            }
                        }
                    }
                } else {
                    newIpRecordId = oldIpRecordId;
                }

                // 4. Görevin (Task) Kendi İç JSON Alanını (details) Yeni ID'lere Göre Güncelle
                // 🔥 BUG FIX 2: transaction_id dışarı alınarak eski işlemin ID'sinin kopyalanması KESİNLİKLE ENGELLENDİ!
                const { id, created_at, updated_at, target_accrual_id, status, transaction_id, ...copyData } = originalTask;
                
                let newDetailsJson = copyData.details;
                if (typeof newDetailsJson === 'string') {
                    try {
                        let pDetails = JSON.parse(newDetailsJson);
                        if (pDetails.ip_record_id) pDetails.ip_record_id = newIpRecordId;
                        if (pDetails.relatedIpRecordId) pDetails.relatedIpRecordId = newIpRecordId;
                        newDetailsJson = JSON.stringify(pDetails);
                    } catch(e) {}
                } else if (typeof newDetailsJson === 'object' && newDetailsJson !== null) {
                    if (newDetailsJson.ip_record_id) newDetailsJson.ip_record_id = newIpRecordId;
                    if (newDetailsJson.relatedIpRecordId) newDetailsJson.relatedIpRecordId = newIpRecordId;
                }

                // 5. Sayaç Mimarinizle Yeni Görev (Task) ID'si Üret ve Kaydet
                const generatedTaskId = await taskService._getNextTaskId(tTypeId);

                const newTask = {
                    ...copyData,
                    id: generatedTaskId, 
                    title: `[TASLAK] ${originalTask.title || 'Yeni İş'}`,
                    status: 'pending', 
                    ip_record_id: newIpRecordId || originalTask.ip_record_id,
                    details: newDetailsJson
                    // transaction_id bilerek koymadık, birazdan atayacağız.
                };

                const { data: insertedTask, error: insertErr } = await supabase.from('tasks').insert([newTask]).select('id').single();
                if (insertErr) throw insertErr;

                // 🔥 BUG FIX 3: STANDART TRANSACTION OLUŞTURMA MANTIĞI EKLENDİ
                // Kopyalama işleminde de "TaskSubmitHandler._addTransactionToPortfolio" metodunun yaptığı işi standart alanlarla yapıyoruz.
                if (insertedTask && newIpRecordId) {
                    const session = await authService.getCurrentSession();
                    const dbUser = this.allUsers.find(u => u.email === session?.user?.email);
                    const txDescription = `${transactionType?.name || transactionType?.alias || 'İşlem'} işlemi.`;

                    // A) Ana (Parent) Kayıt İçin Transaction Oluştur
                    const parentTxId = crypto.randomUUID();
                    const parentTxData = {
                        id: parentTxId,
                        ip_record_id: String(newIpRecordId),
                        transaction_type_id: tTypeId,
                        description: txDescription,
                        transaction_hierarchy: 'parent',
                        parent_id: null,
                        task_id: String(insertedTask.id),
                        user_id: dbUser ? dbUser.id : null,
                        user_email: session?.user?.email || null,
                        user_name: dbUser ? (dbUser.display_name || dbUser.name) : null,
                        transaction_date: new Date().toISOString()
                    };
                    
                    await supabase.from('transactions').insert([parentTxData]);
                    
                    // Görev (Task) tablosunu yeni oluşturulan Ana transaction ID'si ile güncelle
                    await supabase.from('tasks').update({ transaction_id: parentTxId }).eq('id', insertedTask.id);

                    // B) Varsa Child (Alt Ülke) Kayıtları İçin Transaction Oluştur ve Ana İşleme (Parent_ID) Bağla
                    if (newChildRecordIds.length > 0) {
                        const childTxs = newChildRecordIds.map(childRecordId => ({
                            id: crypto.randomUUID(),
                            ip_record_id: String(childRecordId),
                            transaction_type_id: tTypeId,
                            description: txDescription,
                            transaction_hierarchy: 'child',
                            parent_id: parentTxId, 
                            task_id: String(insertedTask.id),
                            user_id: dbUser ? dbUser.id : null,
                            user_email: session?.user?.email || null,
                            user_name: dbUser ? (dbUser.display_name || dbUser.name) : null,
                            transaction_date: new Date().toISOString()
                        }));

                        await supabase.from('transactions').insert(childTxs);
                    }
                }

                // 6. İşlem Geçmişine Log Ekle
                if (insertedTask) {
                    await supabase.from('task_history').insert([{
                        task_id: insertedTask.id,
                        action: isApplication 
                            ? `Marka Başvuru işi tüm WIPO alt ülkeleri ve emtia detaylarıyla birlikte derinlemesine kopyalandı.`
                            : `İş kopyalandı. Orijinal marka portföyüne bağlı kalındı.`,
                        user_id: this.currentUser?.uid || this.currentUser?.id, 
                        created_at: new Date().toISOString()
                    }]);
                }

                if (loader) loader.hide();
                showNotification('İş ve bağlı olduğu tüm alt kırılımlar başarıyla kopyalandı! Yönlendiriliyorsunuz...', 'success');

                setTimeout(() => { 
                    const targetPage = isApplication ? 'data-entry.html' : 'task-update.html';
                    window.location.href = targetPage === 'task-update.html'
                        ? `${targetPage}?id=${insertedTask.id}&returnTo=my-tasks`
                        : `${targetPage}?id=${insertedTask.id}`; 
                }, 1000);

            } catch (err) {
                if (loader) loader.hide();
                console.error("Kopyalama Hatası:", err);
                showNotification('Kopyalama sırasında hata oluştu: ' + (err.message || ''), 'error');
            }
        }
    }

    new MyTasksModule().init();

    if (window.DeadlineHighlighter) {
        window.DeadlineHighlighter.init();
        window.DeadlineHighlighter.registerList('islerim', {
            container: 'table',
            rowSelector: 'tbody tr',
            dateFields: [
                { name: 'officialDue', selector: '[data-field="officialDue"]' }
            ],
            strategy: 'earliest',
            applyTo: 'cell',
            addBadgeTo: '[data-field="officialDue"]', 
            showLegend: true
        });
    }
});
