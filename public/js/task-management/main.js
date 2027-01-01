// public/js/task-management/main.js

// 🔥 Firebase yerine Supabase importları ve servisleri
import { authService, taskService, ipRecordsService, accrualService, personService, transactionTypeService, feeCalculationService, supabase } from '../../supabase-config.js';
import { showNotification } from '../../utils.js';
import { loadSharedLayout } from '../layout-loader.js';

// Modüller
import Pagination from '../pagination.js'; 
import { AccrualFormManager } from '../components/AccrualFormManager.js';
import { TaskDetailManager } from '../components/TaskDetailManager.js';

document.addEventListener('DOMContentLoaded', async () => {
    // Ortak Layout Yüklemesi
    await loadSharedLayout({ activeMenuLink: 'task-management.html' });

    class TaskManagementModule {
        constructor() {
            this.currentUser = null;

            // Veri Havuzları (Arrays)
            this.allTasks = [];
            this.allIpRecords = [];
            this.allPersons = [];
            this.allUsers = [];
            this.allTransactionTypes = [];
            this.allAccruals = [];

            // 🔥 YENİ EKLENEN: Ülke isimlerini tutacağımız hafıza
            this.countryDictionary = {};

            // --- PERFORMANS HARİTALARI (MAPS) ---
            this.usersMap = new Map();
            this.transactionTypesMap = new Map();

            // İşlenmiş ve Filtrelenmiş Veriler
            this.processedData = []; 
            this.filteredData = [];

            // Sıralama ve Sayfalama Durumu
            this.sortState = { key: 'officialDueObj', direction: 'asc' };
            this.pagination = null;

            // Seçili İşlem Durumları
            this.selectedTaskForAssignment = null;
            this.currentTaskForAccrual = null;
            this.selectedTaskIds = new Set();
            this.tasksToAssign = []; 

            // Component Yöneticileri
            this.createTaskFormManager = null;
            this.completeTaskFormManager = null;
            this.taskDetailManager = null;

            this.activeMainTab = 'active'; 
            this.activeSubTab = 'active';  

            this.statusDisplayMap = {
                'open': 'Açık',
                'in-progress': 'Devam Ediyor',
                'completed': 'Tamamlandı',
                'pending': 'Beklemede',
                'cancelled': 'İptal Edildi',
                'on-hold': 'Askıda',
                'awaiting-approval': 'Onay Bekliyor',
                'awaiting_client_approval': 'Müvekkil Onayı Bekliyor',
                'client_approval_opened': 'Müvekkil Onayı - Açıldı',
                'client_approval_closed': 'Müvekkil Onayı - Kapatıldı',
                'client_no_response_closed': 'Müvekkil Cevaplamadı - Kapatıldı'
            };
        }

        async init() {
            this.setupStaticEventListeners();
            this.initializePagination();

            // 🔥 SADECE BURASI DEĞİŞTİ: Yeni Supabase Auth Yapısı
            const session = await authService.getCurrentSession();
            if (session) {
                const { data: profile } = await supabase.from('users').select('*').eq('id', session.user.id).single();
                this.currentUser = { ...session.user, ...(profile || {}), uid: session.user.id };
                this.loadAllData();
            } else {
                window.location.href = 'index.html';
            }

            // YENİ SEKMELERDE YAPILAN DÜZENLEMELERİ (TASK UPDATE) CANLI YAKALA
            window.addEventListener('storage', async (e) => {
                if (e.key === 'crossTabUpdatedTaskId' && e.newValue) {
                    console.log('🔄 Görev başka bir sekmede güncellendi, İş Yönetimi listesi yenileniyor...');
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
                containerId: 'paginationContainer',
                itemsPerPage: 10,
                itemsPerPageOptions: [10, 25, 50, 100],
                onPageChange: async () => {
                    this.renderTable();
                }
            });
        }

        async loadAllData() {
            let loader = null;
            if (window.showSimpleLoading) {
                loader = window.showSimpleLoading('İş Listesi Yükleniyor', 'Lütfen bekleyiniz...');
            } else {
                const oldLoader = document.getElementById('loadingIndicator');
                if(oldLoader) oldLoader.style.display = 'block';
            }

            try {
                // 1. Görevleri her zaman taze çek
                const tasksResult = await taskService.getTasksForUser(); // _enrichTasksWithRelations kullanıyor
                this.allTasks = tasksResult.success ? tasksResult.data : [];

                // 2. Sabit sözlükleri sadece BOŞSA çek
                const fetchPromises = [];
                if (this.allPersons.length === 0) fetchPromises.push(personService.getPersons());
                if (this.allUsers.length === 0) fetchPromises.push(taskService.getAllUsers());
                if (this.allTransactionTypes.length === 0) fetchPromises.push(transactionTypeService.getTransactionTypes());

                const results = await Promise.all(fetchPromises);
                
                let resIndex = 0;
                if (this.allPersons.length === 0) this.allPersons = results[resIndex++]?.success ? results[resIndex-1].data : [];
                if (this.allUsers.length === 0) this.allUsers = results[resIndex++]?.success ? results[resIndex-1].data : [];
                if (this.allTransactionTypes.length === 0) this.allTransactionTypes = results[resIndex++]?.success ? results[resIndex-1].data : [];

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
                this.initForms();

                this.processData();
                if (this.pagination) {
                    this.pagination.update(this.filteredData.length);
                }
                this.renderTable();

                if (loader) loader.hide();
                const oldLoader = document.getElementById('loadingIndicator');
                if(oldLoader) oldLoader.style.display = 'none';

            } catch (error) {
                console.error(error);
                if (loader) loader.hide(); 
                showNotification('Veriler yüklenirken hata oluştu: ' + error.message, 'error');
            }
        }

        buildMaps() {
            this.usersMap.clear();
            this.allUsers.forEach(u => {
                // 🔥 ÇÖZÜM 1: Eşleşme hatasını önlemek için ID'leri kesin olarak String yapıyoruz
                if(u.id) this.usersMap.set(String(u.id), u);
            });

            this.transactionTypesMap.clear();
            this.allTransactionTypes.forEach(t => {
                // 🔥 ÇÖZÜM 1: Tip ID'lerini String'e çeviriyoruz
                if(t.id) this.transactionTypesMap.set(String(t.id), t);
            });
        }

        initForms() {
            this.createTaskFormManager = new AccrualFormManager(
                'createTaskAccrualFormContainer', 
                'createTask', 
                this.allPersons,
                {
                    // 🔥 YENİ: Tahakkuk oluştur modalındaki hesapla butonu
                    onAutoCalc: async () => { await this.executeAutoCalc(this.currentTaskForAccrual, this.createTaskFormManager); }
                }
            );
            this.createTaskFormManager.render();

            this.completeTaskFormManager = new AccrualFormManager(
                'completeAccrualFormContainer', 
                'comp', 
                this.allPersons,
                {
                    // 🔥 YENİ: Görevi tamamla modalındaki hesapla butonu
                    onAutoCalc: async () => {
                        const taskId = document.getElementById('targetTaskIdForCompletion')?.value;
                        const task = this.allTasks.find(t => t.id === taskId);
                        await this.executeAutoCalc(task, this.completeTaskFormManager);
                    }
                }
            );
            this.completeTaskFormManager.render();
            
            this.taskDetailManager = new TaskDetailManager('modalBody');
        }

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
            // 🔥 YENİ VE HAFİFLETİLMİŞ PROCESS DATA
            this.processedData = this.allTasks.map(task => {
                const appNo = task.iprecordApplicationNo || task.target_app_no || task.iprecord_application_no || "-";
                const recordTitle = task.iprecordTitle || task.relatedIpRecordTitle || task.iprecord_title || "-";
                const applicantName = task.iprecordApplicantName || task.relatedPartyName || task.iprecord_applicant_name || "-";

                const transactionTypeObj = this.transactionTypesMap.get(String(task.taskType));
                const taskTypeDisplay = transactionTypeObj ? (transactionTypeObj.alias || transactionTypeObj.name) : (task.taskType || 'Bilinmiyor');

                const assignedUser = this.usersMap.get(String(task.assignedTo_uid));
                const assignedToDisplay = assignedUser ? (assignedUser.displayName || assignedUser.email) : (task.assignedTo_email || 'Atanmamış');

                const opDueStr = task.operationalDueDate || task.dueDate || task.operational_due_date;
                const offDueStr = task.officialDueDate || task.official_due_date;
                
                // Supabase'den gelen "2026-05-24 21:00:00+00" gibi tarihleri güvenli ISO formatına çevir (" " yerine "T")
                const parseSafeDate = (dStr) => {
                    if (!dStr) return null;
                    const isoStr = String(dStr).replace(' ', 'T');
                    const d = new Date(isoStr);
                    return isNaN(d.getTime()) ? null : d;
                };

                const operationalDueObj = parseSafeDate(opDueStr);
                const officialDueObj = parseSafeDate(offDueStr);

                // TR Saat dilimine (Local) göre tarihi formatla
                const formatDateTR = (dObj) => {
                    if (!dObj) return 'Belirtilmemiş';
                    return `${String(dObj.getDate()).padStart(2, '0')}.${String(dObj.getMonth() + 1).padStart(2, '0')}.${dObj.getFullYear()}`;
                };

                const operationalDueDisplay = formatDateTR(operationalDueObj);
                const officialDueDisplay = formatDateTR(officialDueObj);
                const statusText = this.statusDisplayMap[task.status] || task.status;

                // 🔥 EN GÜNCEL HALİ: Menşe (Origin) Belirleme Mantığı
                let originVal = (task.iprecordOrigin || task.origin || (task.details && task.details.origin) || '').toUpperCase().trim();
                let countryCode = (task.iprecordCountryCode || task.country_code || task.countryCode || (task.details && (task.details.countryCode || task.details.country_code)) || '').toUpperCase().trim();
                
                let countryName = this.countryDictionary[countryCode] || countryCode;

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

                // searchString içine originDisplay dahil edildi
                const searchString = [task.title, appNo, recordTitle, applicantName, taskTypeDisplay, assignedToDisplay, originDisplay]
                    .filter(Boolean)
                    .join(' ')
                    .toLowerCase();

                return {
                    ...task,
                    appNo, recordTitle, applicantName, relatedRecord: appNo,
                    originHtml, originDisplay,
                    taskTypeDisplay, assignedToDisplay, statusText,
                    operationalDueDisplay, officialDueDisplay,
                    operationalDueObj, officialDueObj,
                    searchString
                };
            });

            const currentQuery = document.getElementById('searchInput')?.value || '';
            this.handleSearch(currentQuery, preservePage);
        }

        handleSearch(query, preservePage = false) {
            const searchInput = document.getElementById('searchInput');
            const searchValue = (query !== undefined ? query : (searchInput?.value || '')).toLowerCase();

            const statusFilterDropdown = document.getElementById('statusFilter');
            const selectedStatus = statusFilterDropdown ? statusFilterDropdown.value : 'all';

            this.filteredData = this.processedData.filter(item => {
                const matchesSearch = !searchValue || item.searchString.includes(searchValue);
                const matchesStatus = (selectedStatus === 'all' || item.status === selectedStatus);

                let matchesTab = false;
                const isFinished = ['completed', 'cancelled', 'client_approval_closed', 'client_no_response_closed'].includes(item.status);
                const isAccrualTask = String(item.taskType) === '53';

                if (this.activeMainTab === 'active') {
                    matchesTab = !isAccrualTask && !isFinished;
                } 
                else if (this.activeMainTab === 'completed') {
                    matchesTab = !isAccrualTask && isFinished;
                } 
                else if (this.activeMainTab === 'accrual') {
                    if (isAccrualTask) {
                        matchesTab = (this.activeSubTab === 'active') ? !isFinished : isFinished;
                    }
                }

                return matchesSearch && matchesStatus && matchesTab;
            });

            this.sortData();

            if (this.pagination) {
                if (!preservePage) {
                    this.pagination.reset();
                }
                this.pagination.update(this.filteredData.length);
            }
            
            this.renderTable();
        }

        handleSort(key) {
            if (this.sortState.key === key) {
                this.sortState.direction = this.sortState.direction === 'asc' ? 'desc' : 'asc';
            } else {
                this.sortState.key = key;
                this.sortState.direction = 'asc';
            }
            
            this.sortData();
            this.renderTable();
        }

        sortData() {
            const { key, direction } = this.sortState;
            const multiplier = direction === 'asc' ? 1 : -1;

            this.filteredData.sort((a, b) => {
                let valA = a[key];
                let valB = b[key];

                if (key === 'priority') {
                    const priorityWeight = { 'yüksek': 3, 'high': 3, 'normal': 2, 'düşük': 1, 'low': 1 };
                    const pA = priorityWeight[String(valA || 'normal').toLowerCase()] || 0;
                    const pB = priorityWeight[String(valB || 'normal').toLowerCase()] || 0;
                    return (pB - pA) * multiplier; 
                }

                const isEmptyA = (valA === null || valA === undefined || valA === '');
                const isEmptyB = (valB === null || valB === undefined || valB === '');

                if (isEmptyA && isEmptyB) return 0;

                const isDateColumn = key.toLowerCase().includes('due') || key.toLowerCase().includes('date') || key.toLowerCase().includes('obj') || key.toLowerCase().includes('at');

                if (isDateColumn) {
                    if (isEmptyA) return 1;
                    if (isEmptyB) return -1;
                    const timeA = new Date(valA).getTime();
                    const timeB = new Date(valB).getTime();
                    return (timeA < timeB ? -1 : (timeA > timeB ? 1 : 0)) * multiplier;
                }

                if (isEmptyA) return 1; 
                if (isEmptyB) return -1;

                if (key === 'id') {
                    const numA = parseFloat(String(valA).replace(/[^0-9]/g, ''));
                    const numB = parseFloat(String(valB).replace(/[^0-9]/g, ''));
                    if (!isNaN(numA) && !isNaN(numB)) {
                        return (numA - numB) * multiplier;
                    }
                }

                return String(valA).localeCompare(String(valB), 'tr') * multiplier;
            });
        }

        updateSortIcons() {
            document.querySelectorAll('#tasksTableHeaderRow th[data-sort]').forEach(th => {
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

        renderTable() {
            const tbody = document.getElementById('tasksTableBody');
            const noRecordsMsg = document.getElementById('noTasksMessage');
            
            if (!tbody) return;
            tbody.innerHTML = '';

            if (this.filteredData.length === 0) {
                if (noRecordsMsg) noRecordsMsg.style.display = 'block';
                return;
            } else {
                if (noRecordsMsg) noRecordsMsg.style.display = 'none';
            }

            let currentData = this.filteredData;
            if (this.pagination) {
                currentData = this.pagination.getCurrentPageData(this.filteredData);
            }

            let html = '';
            currentData.forEach(task => {
                const safeStatus = (task.status || '').toString();
                const statusClass = `status-${safeStatus.replace(/ /g, '_').toLowerCase()}`;
                
                const safePriority = (task.priority || 'normal').toString();
                const priorityClass = `priority-${safePriority.toLowerCase()}`;

                const opDueISO = task.operationalDueObj ? task.operationalDueObj.toISOString().slice(0,10) : '';
                const offDueISO = task.officialDueObj ? task.officialDueObj.toISOString().slice(0,10) : '';

                let idColorClass = ""; 
                let idTooltip = "";
                if (task.client_action_user) {
                    const isApproved = task.client_action_type === 'client_approval';
                    idColorClass = isApproved ? 'text-success' : 'text-danger';
                    idTooltip = `Müvekkil Portalı: ${task.client_action_user} bu işi ${isApproved ? 'ONAYLADI' : 'REDDETTİ'}.`;
                }

                html += `
                    <tr class="task-row ${statusClass}" data-status="${safeStatus}">
                        <td><input type="checkbox" class="task-checkbox" value="${task.id}" ${this.selectedTaskIds.has(task.id) ? 'checked' : ''}></td>
                        
                        <td>
                            <div class="font-weight-bold ${idColorClass}" style="${idTooltip ? 'cursor:help;' : ''}" title="${idTooltip}">
                                #${task.id}
                            </div>
                        </td>
                        <td class="align-middle text-center">${task.originHtml}</td>
                        <td>
                            <div class="font-weight-bold text-primary">${task.appNo}</div>
                            <div class="small text-dark">${task.recordTitle}</div>
                            <div class="small text-muted" style="font-size: 0.8em;">${task.applicantName}</div>
                        </td>
                        <td>${task.taskTypeDisplay}</td>
                        <td><span class="priority-badge ${priorityClass}">${safePriority}</span></td>
                        <td>${task.assignedToDisplay}</td>
                        <td data-field="operationalDue" data-date="${opDueISO}">${task.operationalDueDisplay}</td>
                        <td data-field="officialDue" data-date="${offDueISO}">${task.officialDueDisplay}</td>
                        <td><span class="status-badge ${statusClass}">${task.statusText}</span></td>
                        <td class="text-center" style="overflow:visible;">${this.getActionButtonsHtml(task)}</td>
                    </tr>
                `;
            });
            tbody.innerHTML = html;

            this.updateSortIcons();
            this.attachCheckboxListeners(); 
            if (window.$) $('.dropdown-toggle').dropdown();

            if (window.DeadlineHighlighter && typeof window.DeadlineHighlighter.refresh === 'function') {
                setTimeout(() => window.DeadlineHighlighter.refresh('taskManagement'), 50);
            }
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
                    
                    if (selectAllCb) {
                        selectAllCb.checked = Array.from(rowCbs).every(c => c.checked);
                    }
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

        getActionButtonsHtml(task) {
            const safeStatus = (task.status || '').toString();
            const isCompleted = safeStatus === 'completed';
            const isAccrualTask = (String(task.taskType) === '53' || task.taskType === 'accrual_creation');
            const hideModificationButtons = isAccrualTask && isCompleted;

            let buttonsHtml = `<button class="btn btn-sm btn-light text-primary view-btn action-btn" data-id="${task.id}" title="Görüntüle"><i class="fas fa-eye" style="pointer-events: none;"></i></button>`;

            if (!hideModificationButtons) {
                buttonsHtml += `
                    <button class="btn btn-sm btn-light text-warning edit-btn action-btn" data-id="${task.id}" title="Düzenle"><i class="fas fa-edit" style="pointer-events: none;"></i></button>
                    <button class="btn btn-sm btn-light text-danger delete-btn action-btn" data-id="${task.id}" title="Sil"><i class="fas fa-trash-alt" style="pointer-events: none;"></i></button>
                `;
            }

            if (safeStatus !== 'cancelled' && !hideModificationButtons) {
                buttonsHtml += `<button class="btn btn-sm btn-light text-info assign-btn action-btn" data-id="${task.id}" title="Başkasına Ata"><i class="fas fa-user-plus" style="pointer-events: none;"></i></button>`;
            }

            if (!isAccrualTask) {
                buttonsHtml += `<button class="btn btn-sm btn-light text-success add-accrual-btn action-btn" data-id="${task.id}" title="Ek Tahakkuk Ekle"><i class="fas fa-file-invoice-dollar" style="pointer-events: none;"></i></button>`;
            }

            return `
            <div class="dropdown">
                <button class="btn btn-sm btn-light text-secondary rounded-circle" type="button" data-toggle="dropdown" aria-haspopup="true" aria-expanded="false" style="width: 32px; height: 32px; display: flex; align-items: center; justify-content: center;">
                    <i class="fas fa-ellipsis-v" style="pointer-events: none;"></i>
                </button>
                
                <div class="dropdown-menu dropdown-menu-right shadow-sm border-0 p-2" style="min-width: auto;">
                    <div class="d-flex justify-content-center align-items-center" style="gap: 5px;">
                        ${buttonsHtml}
                    </div>
                </div>
            </div>
            `;
        }

        // --- EVENT LISTENERS ---
        setupStaticEventListeners() {
            const mainTabs = document.querySelectorAll('#mainTaskTabs .nav-link');
            const subTabContainer = document.getElementById('accrualSubTabsContainer');

            mainTabs.forEach(tab => {
                tab.addEventListener('click', (e) => {
                    e.preventDefault();
                    
                    mainTabs.forEach(t => {
                        t.classList.remove('active');
                        t.style.color = '#6c757d';
                    });
                    e.currentTarget.classList.add('active');
                    e.currentTarget.style.color = '#495057';

                    this.activeMainTab = e.currentTarget.dataset.tab;

                    if (this.activeMainTab === 'accrual') {
                        subTabContainer.style.display = 'block';
                    } else {
                        subTabContainer.style.display = 'none';
                    }

                    this.handleSearch();
                });
            });

            const subTabs = document.querySelectorAll('#accrualSubTabs .nav-link');
            subTabs.forEach(tab => {
                tab.addEventListener('click', (e) => {
                    e.preventDefault();
                    subTabs.forEach(t => t.classList.remove('active'));
                    e.currentTarget.classList.add('active');
                    this.activeSubTab = e.currentTarget.dataset.subtab;
                    this.handleSearch();
                });
            });

            const searchInput = document.getElementById('searchInput');
            if (searchInput) {
                searchInput.addEventListener('input', (e) => {
                    if (this.searchTimeout) clearTimeout(this.searchTimeout);
                    this.searchTimeout = setTimeout(() => {
                        this.handleSearch(e.target.value);
                    }, 300);
                });
            }

            const statusFilter = document.getElementById('statusFilter');
            if (statusFilter) {
                statusFilter.addEventListener('change', () => {
                    const currentSearchValue = document.getElementById('searchInput')?.value || '';
                    this.handleSearch(currentSearchValue);
                });
            }
            
            const headers = document.querySelectorAll('#tasksTableHeaderRow th[data-sort]');
            headers.forEach(th => {
                th.style.cursor = 'pointer';
                th.addEventListener('click', () => {
                    this.handleSort(th.dataset.sort);
                });
            });

            const tbody = document.getElementById('tasksTableBody');
            if (tbody) {
                tbody.addEventListener('click', (e) => {
                    const btn = e.target.closest('.action-btn');
                    if (!btn) return;
                    e.preventDefault();
                    e.stopPropagation();
                    
                    const taskId = btn.dataset.id;
                    
                    if (btn.classList.contains('edit-btn')) {
                        const task = this.allTasks.find(t => t.id === taskId);
                        if (task && (String(task.taskType) === '53' || task.taskType === 'accrual_creation')) {
                            this.openCompleteAccrualModal(taskId);
                        } else if (task && String(task.taskType || task.task_type_id || '') === '66') {
                            this.showTaskDetailModal(taskId);
                        } else {
                            window.location.href = `task-update.html?id=${taskId}`;
                        }
                    } else if (btn.classList.contains('delete-btn')) {
                        this.deleteTask(taskId);
                    } else if (btn.classList.contains('view-btn')) {
                        this.showTaskDetailModal(taskId);
                    } else if (btn.classList.contains('assign-btn')) {
                        this.openAssignTaskModal(taskId);
                    } else if (btn.classList.contains('add-accrual-btn')) {
                        this.showCreateTaskAccrualModal(taskId);
                    }
                });
            }

            document.querySelectorAll('.close-modal-btn').forEach(btn => {
                btn.addEventListener('click', (e) => {
                    const modal = e.target.closest('.modal');
                    if (modal) this.closeModal(modal.id);
                });
            });

            document.getElementById('cancelAssignmentBtn')?.addEventListener('click', () => this.closeModal('assignTaskModal'));
            document.getElementById('saveNewAssignmentBtn')?.addEventListener('click', () => this.saveNewAssignment());

            document.getElementById('cancelCreateTaskAccrualBtn')?.addEventListener('click', () => this.closeModal('createTaskAccrualModal'));
            document.getElementById('saveNewAccrualBtn')?.addEventListener('click', () => this.handleSaveNewAccrual());

            document.getElementById('cancelCompleteAccrualBtn')?.addEventListener('click', () => this.closeModal('completeAccrualTaskModal'));
            // 🔥 YENİ: Tahakkuk oluşturmadan taslak kaydetme butonu
            document.getElementById('saveDraftAccrualBtn')?.addEventListener('click', () => this.handleSaveAccrualDraft());
            document.getElementById('submitCompleteAccrualBtn')?.addEventListener('click', () => this.handleCompleteAccrualSubmission());
            document.getElementById('batchAssignBtn')?.addEventListener('click', () => this.openAssignTaskModal());
            
            document.getElementById('btnExportSelected')?.addEventListener('click', (e) => { 
                e.preventDefault(); 
                this.exportToExcel('selected'); 
            });
            document.getElementById('btnExportAll')?.addEventListener('click', (e) => { 
                e.preventDefault(); 
                this.exportToExcel('all'); 
            });      
                
        }

        // --- İŞLEMLER ve MODALLAR ---

        async showTaskDetailModal(taskId) {
            const modalElement = document.getElementById('taskDetailModal');
            const modalTitle = document.getElementById('modalTaskTitle');
            if (!modalElement || !this.taskDetailManager) return;

            modalElement.classList.add('show');
            modalTitle.textContent = 'Yükleniyor...';
            this.taskDetailManager.showLoading();

            try {
                const taskResult = await taskService.getTaskById(taskId);
                if (!taskResult.success) {
                    this.taskDetailManager.showError('Bu iş kaydı bulunamadı.');
                    return;
                }
                const task = taskResult.data;
                modalTitle.textContent = `İş Detayı (${task.id})`;

                let ipRecord = null;
                if (task.relatedIpRecordId) {
                    try {
                        const { data: ipData } = await supabase.from('ip_records').select('*').eq('id', String(task.relatedIpRecordId)).maybeSingle();
                        if (ipData) {
                            ipRecord = ipData;
                        } else {
                            const { data: suitData } = await supabase.from('suits').select('*').eq('id', String(task.relatedIpRecordId)).maybeSingle();
                            if (suitData) ipRecord = suitData;
                        }
                    } catch(e) { console.warn("Kayıt detayı çekilemedi:", e); }
                }

                const transactionType = this.transactionTypesMap.get(task.taskType);
                const assignedUser = this.usersMap.get(task.assignedTo_uid);
                
                const accResult = await accrualService.getAccrualsByTaskId(task.id);
                const relatedAccruals = accResult.success ? accResult.data : [];

                this.taskDetailManager.render(task, {
                    ipRecord: ipRecord,
                    transactionType: transactionType,
                    assignedUser: assignedUser,
                    accruals: relatedAccruals
                });

            } catch (error) {
                console.error(error);
                this.taskDetailManager.showError('Hata: ' + error.message);
            }
        }

        openAssignTaskModal(taskId = null) {
            this.tasksToAssign = [];
            
            if (taskId) {
                const t = this.allTasks.find(task => task.id === String(taskId));
                if(t) this.tasksToAssign.push(t);
            } 
            else {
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
            const user = this.usersMap.get(uid);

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
                console.error(e);
                showNotification('Atama sırasında hata oluştu.', 'error'); 
            }
        }

        async deleteTask(taskId) {
            const confirmMessage = `DİKKAT: Bu görevi silmek üzeresiniz!\n\nBu işlem sonucunda aşağıdakiler sistemden KALICI OLARAK silinecektir:\n1. Bu görev ve göreve ait tüm detaylar.\n2. Bu göreve yüklenmiş tüm evraklar (EPATS belgeleri vb.).\n3. Bu göreve bağlı oluşturulmuş tüm "Resmi İşlemler (Transactions)" ve işlem belgeleri.\n4. Bu göreve bağlı kesilmiş tüm "Ek Tahakkuklar" ve fatura/dekont dosyaları.\n\nNot: Güvenlik amacıyla görev silinme logu sistemde tutulacaktır.\n\nBunu onaylıyor musunuz? Bu işlem kesinlikle geri alınamaz!`;
            if (confirm(confirmMessage)) {
                let loader = window.showSimpleLoading ? window.showSimpleLoading('Sistemden Tamamen Siliniyor...') : null;
                
                try {
                    const storageToEmpty = new Set();

                    const { data: taskDocs } = await supabase.from('task_documents').select('document_url').eq('task_id', String(taskId));
                    if (taskDocs) taskDocs.forEach(d => {
                        if (d.document_url && d.document_url.includes('/documents/')) storageToEmpty.add(decodeURIComponent(d.document_url.split('/documents/')[1]));
                    });

                    const { data: transactions } = await supabase.from('transactions').select('id').eq('task_id', String(taskId));
                    if (transactions && transactions.length > 0) {
                        const txIds = transactions.map(t => t.id);
                        const { data: txDocs } = await supabase.from('transaction_documents').select('document_url').in('transaction_id', txIds);
                        if (txDocs) txDocs.forEach(d => {
                            if (d.document_url && d.document_url.includes('/documents/')) storageToEmpty.add(decodeURIComponent(d.document_url.split('/documents/')[1]));
                        });
                        await supabase.from('transactions').delete().in('id', txIds);
                    }

                    const { data: accruals } = await supabase.from('accruals').select('id').eq('task_id', String(taskId));
                    if (accruals && accruals.length > 0) {
                        const accIds = accruals.map(a => a.id);
                        const { data: accDocs } = await supabase.from('accrual_documents').select('document_url').in('accrual_id', accIds);
                        if (accDocs) accDocs.forEach(d => {
                            if (d.document_url && d.document_url.includes('/documents/')) storageToEmpty.add(decodeURIComponent(d.document_url.split('/documents/')[1]));
                        });
                        await supabase.from('accruals').delete().in('id', accIds);
                    }

                    if (storageToEmpty.size > 0) {
                        const filePathsArray = Array.from(storageToEmpty);
                        const { error: storageError } = await supabase.storage.from('documents').remove(filePathsArray);
                        if (storageError) console.warn("Storage silme uyarıları:", storageError);
                    }

                    const { error: taskError } = await supabase.from('tasks').delete().eq('id', String(taskId));
                    if (taskError) throw taskError;
                    
                    if (loader) loader.hide();
                    showNotification('Görev ve ona bağlı tüm veriler sistemden tamamen silindi.', 'success'); 
                    await this.loadAllData(); 

                } catch (error) {
                    if (loader) loader.hide();
                    console.error("Silme Hatası:", error);
                    showNotification('Kritik Hata: ' + error.message, 'error'); 
                }
            }
        }

        async showCreateTaskAccrualModal(taskId) {
            this.currentTaskForAccrual = this.allTasks.find(t => t.id === taskId);
            if (!this.currentTaskForAccrual) { showNotification('İş bulunamadı.', 'error'); return; }
            
            document.getElementById('createTaskAccrualTaskTitleDisplay').value = `${this.currentTaskForAccrual.title} (${this.currentTaskForAccrual.id})`;
            
            if(this.createTaskFormManager) {
                this.createTaskFormManager.reset();

                const getEpats = (t) => {
                    if (!t) return null;
                    if (t.documents && Array.isArray(t.documents)) return t.documents.find(d => d.type === 'epats_document' || d.type === 'court_filed_pdf');
                    return t.epatsDocument || null;
                };

                let epatsDoc = getEpats(this.currentTaskForAccrual);
                const parentId = this.currentTaskForAccrual.transactionId || null;
                
                if (!epatsDoc && parentId) {
                    try {
                        const { data: tx } = await supabase.from('transactions').select('task_id').eq('id', parentId).maybeSingle();
                        if (tx && tx.task_id) {
                            const { data: parentSnap } = await supabase.from('tasks').select('*').eq('id', String(tx.task_id)).maybeSingle();
                            if (parentSnap) epatsDoc = getEpats(parentSnap);
                        }
                    } catch (e) { console.warn('Parent task fetch error:', e); }
                }
                
                this.createTaskFormManager.showEpatsDoc(epatsDoc);
            }
            
            document.getElementById('createTaskAccrualModal').classList.add('show');
        }

        async handleSaveNewAccrual() { 
            if (!this.currentTaskForAccrual) return;

            const btn = document.getElementById('saveNewAccrualBtn') || document.getElementById('submitNewAccrualBtn');
            if (btn) btn.disabled = true;

            const result = this.createTaskFormManager.getData();
            if (!result.success) { 
                showNotification(result.error, 'error'); 
                if (btn) btn.disabled = false;
                return; 
            }

            let loader = window.showSimpleLoading ? window.showSimpleLoading('Tahakkuk Kaydediliyor') : null;

            const newAccrual = {
                taskId: this.currentTaskForAccrual.id,
                taskTitle: this.currentTaskForAccrual.title,
                ...result.data, 
                status: 'unpaid',
                remainingAmount: result.data.totalAmount
            };

            try {
                const res = await accrualService.addAccrual(newAccrual); 
                if (loader) loader.hide();

                if (res.success) { 
                    showNotification('Ek tahakkuk başarıyla oluşturuldu!', 'success'); 
                    this.closeModal('createTaskAccrualModal'); 
                    await this.loadAllData(); 
                } else { 
                    showNotification('Hata: ' + res.error, 'error'); 
                }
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
                const rawFiles = Array.isArray(formData.files) ? formData.files : [];
                const hasLocalFile = rawFiles.some(f => typeof File !== 'undefined' && f instanceof File);
                const serializableFiles = rawFiles.filter(f => f && !(typeof File !== 'undefined' && f instanceof File));

                const draftPayload = {
                    ...formData,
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

            let loader = window.showSimpleLoading ? window.showSimpleLoading('İşlem Tamamlanıyor') : null;

            let detailsObj = {};
            if (task.details) {
                if (typeof task.details === 'string') { try { detailsObj = JSON.parse(task.details); } catch(e) {} } 
                else { detailsObj = { ...task.details }; }
            }
            
            const targetAccrualId = task.targetAccrualId || task.target_accrual_id || detailsObj.target_accrual_id;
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
                ...result.data
            };

            try {
                let currentAccrualId = targetAccrualId;

                if (targetAccrualId) {
                    const updRes = await accrualService.updateAccrual(targetAccrualId, basePayload);
                    if (!updRes.success) throw new Error(updRes.error);
                } else {
                    const newAccrual = { ...basePayload, status: 'unpaid', remainingAmount: basePayload.totalAmount };
                    const addRes = await accrualService.addAccrual(newAccrual);
                    if (!addRes.success) throw new Error(addRes.error);
                    
                    currentAccrualId = addRes.data.id;
                    await taskService.updateTask(taskId, { target_accrual_id: currentAccrualId });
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

                const updateData = { status: 'completed', updatedAt: new Date().toISOString(), history: historyArray };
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

        async exportToExcel(mode) {
            let dataToExport = [];

            if (mode === 'selected') {
                if (this.selectedTaskIds.size === 0) {
                    showNotification('Lütfen en az bir iş seçiniz.', 'warning');
                    return;
                }
                dataToExport = this.processedData.filter(item => this.selectedTaskIds.has(String(item.id)));
            } else {
                dataToExport = [...this.filteredData];
            }

            if (dataToExport.length === 0) {
                showNotification('Aktarılacak veri bulunamadı.', 'warning');
                return;
            }

            let loader = window.showSimpleLoading ? window.showSimpleLoading('Excel Hazırlanıyor') : null;

            try {
                const loadScript = (src) => {
                    return new Promise((resolve, reject) => {
                        if (document.querySelector(`script[src="${src}"]`)) { resolve(); return; }
                        const script = document.createElement('script');
                        script.src = src;
                        script.onload = resolve;
                        script.onerror = reject;
                        document.head.appendChild(script);
                    });
                };

                if (!window.ExcelJS) await loadScript('https://cdn.jsdelivr.net/npm/exceljs@4.3.0/dist/exceljs.min.js');
                if (!window.saveAs) await loadScript('https://cdn.jsdelivr.net/npm/file-saver@2.0.5/dist/FileSaver.min.js');

                const workbook = new window.ExcelJS.Workbook();
                const worksheet = workbook.addWorksheet('İş Listesi');

                worksheet.columns = [
                    { header: 'İş No', key: 'id', width: 15 },
                    { header: 'Menşe', key: 'originDisplay', width: 20 },
                    { header: 'İlgili Kayıt', key: 'relatedRecord', width: 30 },
                    { header: 'İş Tipi', key: 'taskTypeDisplay', width: 25 },
                    { header: 'Konu', key: 'title', width: 40 },
                    { header: 'Öncelik', key: 'priority', width: 12 },
                    { header: 'Atanan', key: 'assignedToDisplay', width: 25 },
                    { header: 'Operasyonel Son Tarih', key: 'operationalDueDisplay', width: 20 },
                    { header: 'Resmi Son Tarih', key: 'officialDueDisplay', width: 20 },
                    { header: 'Durum', key: 'statusText', width: 20 }
                ];

                const headerRow = worksheet.getRow(1);
                headerRow.font = { bold: true, color: { argb: 'FFFFFFFF' } };
                headerRow.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E3C72' } };
                headerRow.alignment = { vertical: 'middle', horizontal: 'center' };

                dataToExport.forEach(task => {
                    worksheet.addRow({
                        id: task.id,
                        originDisplay: task.originDisplay || '-',
                        relatedRecord: task.appNo,
                        taskTypeDisplay: task.taskTypeDisplay,
                        title: task.title || '-',
                        priority: task.priority,
                        assignedToDisplay: task.assignedToDisplay,
                        operationalDueDisplay: task.operationalDueDisplay,
                        officialDueDisplay: task.officialDueDisplay,
                        statusText: task.statusText
                    });
                });

                const buffer = await workbook.xlsx.writeBuffer();
                const blob = new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
                const dateStr = new Date().toISOString().slice(0, 10);
                window.saveAs(blob, `Is_Yonetimi_Export_${dateStr}.xlsx`);
                
                showNotification('Excel başarıyla oluşturuldu.', 'success');
            } catch (error) {
                console.error('Excel Export Hatası:', error);
                showNotification('Excel oluşturulurken bir hata oluştu.', 'error');
            } finally {
                if (loader) loader.hide();
            }
        }

        closeModal(modalId) {
            const m = document.getElementById(modalId);
            if(m) m.classList.remove('show');
            if(modalId === 'createTaskAccrualModal' && this.createTaskFormManager) this.createTaskFormManager.reset();
            if(modalId === 'completeAccrualTaskModal' && this.completeTaskFormManager) this.completeTaskFormManager.reset();
        }
    }

    const module = new TaskManagementModule();
    module.init();

    if (window.DeadlineHighlighter) {
        window.DeadlineHighlighter.init();
        window.DeadlineHighlighter.registerList('taskManagement', {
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
