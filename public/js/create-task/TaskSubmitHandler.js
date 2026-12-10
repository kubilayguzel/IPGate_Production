import { showNotification } from '../../utils.js';
import { TaskValidator } from './TaskValidator.js';
import { authService, taskService, accrualService, ipRecordsService, supabase } from '../../supabase-config.js';
import { TASK_IDS, RELATED_PARTY_REQUIRED, asId } from './TaskConstants.js';
import { getSelectedNiceClasses } from '../nice-classification.js'; 
import { addMonthsToDate, findNextWorkingDay, isWeekend, isHoliday, TURKEY_HOLIDAYS } from '../../utils.js';

export class TaskSubmitHandler {
    constructor(dataManager, uiManager) {
        this.dataManager = dataManager;
        this.uiManager = uiManager;
        this.validator = new TaskValidator();
        this.selectedParentTransactionId = null;
    }

    setupValidationListeners() {
        const form = document.getElementById('createTaskForm');
        if (form) {
            form.addEventListener('input', () => {
                const isValid = this.validator.validateForm();
                const submitBtn = document.getElementById('submitTaskBtn');
                if (submitBtn) submitBtn.disabled = !isValid;
            });
        }
    }

    generateUUID() {
        return crypto.randomUUID ? crypto.randomUUID() : 'id-' + Math.random().toString(36).substr(2, 16);
    }

    async handleFormSubmit(e, state) {
        e.preventDefault();
        console.log('🚀 [DEBUG] handleFormSubmit tetiklendi (Tam Supabase Uyumlu).');
        
        const { 
            selectedTaskType, selectedIpRecord, selectedRelatedParties, selectedRelatedParty,
            selectedApplicants, priorities, uploadedFiles, accrualData
        } = state; // isFreeTransaction state'den çıkarıldı

        // 🔥 ÇÖZÜM 3: Ücretsiz işlem bilgisini anlık olarak DOM'dan (ekrandan) okuyoruz
        const isFreeTransaction = document.getElementById('isFreeTransaction')?.checked || false;

        if (!selectedTaskType) { alert('Geçerli bir işlem tipi seçmediniz.'); return; }

        const submitBtn = document.getElementById('saveTaskBtn') || document.getElementById('submitTaskBtn');
        if (submitBtn) submitBtn.disabled = true;

        try {
            const isPortfolioManagerAssignment = state?.assignmentRule?.assignmentType === 'portfolio_manager';
            const assignedTo = document.getElementById('assignedTo')?.value;
            const assignedUser = isPortfolioManagerAssignment ? null : state.allUsers.find(u => u.id === assignedTo);
            const isMonitoringRequest = String(selectedTaskType.id) === TASK_IDS.MARKA_IZLEME_TALEBI;
            const monitoringRequest = isMonitoringRequest ? await this._prepareInternationalMonitoringRequest(state) : null;
            
            let taskTitle = document.getElementById('taskTitle')?.value;
            let taskDesc = document.getElementById('taskDescription')?.value;

            if (isMonitoringRequest) {
                const markName = monitoringRequest?.markName || 'Marka';
                taskTitle = `${markName} - Marka İzleme Talebi`;
                taskDesc = taskDesc || `${markName} markası için yurtdışı marka izleme talebi.`;
            } else if (selectedTaskType.alias === 'Başvuru' && selectedTaskType.ipType === 'trademark') {
                const brandText = document.getElementById('brandExampleText')?.value;
                taskTitle = brandText ? `${brandText} Marka Başvurusu` : selectedTaskType.alias;
                taskDesc = taskDesc || `'${brandText || 'Yeni'}' markası için başvuru işlemi.`;
            } else {
                const recordTitle = selectedIpRecord ? (selectedIpRecord.title || selectedIpRecord.brand_name || selectedIpRecord.markName) : '';
                taskTitle = taskTitle || (recordTitle ? `${recordTitle} ${selectedTaskType.alias || selectedTaskType.name}` : (selectedTaskType.alias || selectedTaskType.name));
                if (!taskDesc) taskDesc = `${selectedTaskType.alias || selectedTaskType.name} işlemi.`;
            }

            // 🔥 YENİ, TERTEMİZ VE MİNİMAL JSON HAZIRLIĞI
            // 🔥 TERTEMİZ JSON HAZIRLIĞI (Bülten & Sahip)
            let ipAppName = "-";
            let bulletinNo = null;
            let bulletinDate = null;
            let similarityScore = null;

            if (selectedIpRecord) {
                // 1. SAHİP (HOLDER) BİLGİSİNİ ÇIKAR
                if (Array.isArray(selectedIpRecord.applicants) && selectedIpRecord.applicants.length > 0) {
                    ipAppName = selectedIpRecord.applicants[0].name || "-";
                } else if (selectedIpRecord.client && selectedIpRecord.client.name) {
                    ipAppName = selectedIpRecord.client.name;
                } else if (selectedIpRecord.holders) {
                    let hArr = selectedIpRecord.holders;
                    if (typeof hArr === 'string') { try { hArr = JSON.parse(hArr); } catch(e){} }
                    if (Array.isArray(hArr) && hArr.length > 0) {
                        ipAppName = hArr.map(h => typeof h === 'object' ? (h.holderName || h.name) : h).filter(Boolean).join(', ');
                    }
                } else if (selectedIpRecord.applicantName || selectedIpRecord.holder) {
                    ipAppName = selectedIpRecord.applicantName || selectedIpRecord.holder;
                }

                // 2. BÜLTEN BİLGİLERİNİ DOĞRUDAN TABLOLARDAN ÇEK
                const appNum = selectedIpRecord.applicationNumber || selectedIpRecord.application_number || selectedIpRecord.applicationNo || selectedIpRecord.appNo;
                
                if (appNum) {
                    // ADIM A: trademark_bulletin_records tablosundan bulletin_id ve HOLDERS (Rakip Firma) bilgisini al
                    const { data: bullRecord } = await supabase
                        .from('trademark_bulletin_records')
                        .select('bulletin_id, holders')
                        .eq('application_number', String(appNum).trim())
                        .limit(1)
                        .maybeSingle();
                    
                    if (bullRecord) {
                        if (bullRecord.bulletin_id) {
                            const bullId = String(bullRecord.bulletin_id).trim();
                            bulletinNo = bullId; // En kötü ihtimalle ID'yi cebimize koyalım
                            
                            // ADIM B: trademark_bulletins tablosundan bulletin_no ve bulletin_date al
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

                        // 🔥 ÇÖZÜM: SAHİP (HOLDER) BİLGİSİ EĞER İLK AŞAMADA BULUNAMADIYSA BÜLTEN TABLOSUNDAN ÇEK!
                        if (ipAppName === "-" && bullRecord.holders) {
                            let hArr = bullRecord.holders;
                            if (typeof hArr === 'string') { try { hArr = JSON.parse(hArr); } catch(e){} }
                            if (Array.isArray(hArr) && hArr.length > 0) {
                                ipAppName = hArr.map(h => typeof h === 'object' ? (h.holderName || h.name) : h).filter(Boolean).join(', ');
                            }
                        }
                    }
                }
                
                // (İkincil Güvenlik) Bülten tablosunda da yoksa, daha önce oluşturulurken açıklama (description) kısmına yazılan isimden kurtar.
                if (ipAppName === "-" && selectedIpRecord.description && selectedIpRecord.description.includes('Bülten Sahibi:')) {
                    ipAppName = selectedIpRecord.description.split('Bülten Sahibi:')[1].trim();
                }

                similarityScore = selectedIpRecord.similarityScore || selectedIpRecord.similarity_score || null;
            } else if (selectedTaskType.alias === 'Başvuru' && selectedTaskType.ipType === 'trademark') {
                if (selectedApplicants && selectedApplicants.length > 0) ipAppName = selectedApplicants[0].name || "-";
            }

            const session = await authService.getCurrentSession();
            const currentUserEmail = session?.user?.email;
            const dbUser = state.allUsers.find(u => u.email === currentUserEmail);
            const userNameOrEmail = dbUser?.display_name || dbUser?.name || currentUserEmail || 'Sistem';

            // 🔥 YEPYENİ, TEK TİP VE İLİŞKİSEL JSON YAPISI
            let taskData = {
                task_type_id: String(selectedTaskType.id),
                title: taskTitle,
                description: taskDesc,
                priority: document.getElementById('taskPriority')?.value || 'medium',
                assigned_to: assignedUser ? assignedUser.id : null,
                status: 'open',
                ip_record_id: isMonitoringRequest ? null : (selectedIpRecord ? selectedIpRecord.id : null),
                task_owner_id: isMonitoringRequest ? (monitoringRequest?.ownerPersonId || null) : null,
                
                details: {
                    assigned_to_email: assignedUser ? assignedUser.email : null,
                    ...(monitoringRequest ? {
                        monitoring_type: 'international',
                        international_monitoring_id: monitoringRequest.id,
                        monitoring_record_created: !!monitoringRequest.createdFromTask,
                        monitoring_mark_name: monitoringRequest.markName || null,
                        monitoring_applicant_name: monitoringRequest.applicantName || null,
                        monitoring_application_no: monitoringRequest.applicationNo || null,
                        monitoring_nice_classes: monitoringRequest.niceClasses || [],
                        monitoring_countries: monitoringRequest.countries || [],
                        monitoring_country_codes: monitoringRequest.countryCodes || [],
                        monitoring_start_date: monitoringRequest.startDate || null,
                        monitoring_end_date: monitoringRequest.endDate || null,
                        monitoring_image_path: monitoringRequest.imagePath || null,
                        monitoring_owner_person_id: monitoringRequest.ownerPersonId || null,

                        // Mevcut görev/mail altyapısının kullandığı ortak alanlar.
                        // 86 tipi ip_records kaydına bağlı olmadığı için bu snapshot alanlarını
                        // doğrudan monitoring kaydından dolduruyoruz.
                        iprecordTitle: monitoringRequest.markName || null,
                        iprecordApplicationNo: monitoringRequest.applicationNo || null,
                        applicationNo: monitoringRequest.applicationNo || null,
                        iprecordApplicantName: monitoringRequest.applicantName || null,
                        brandImageUrl: monitoringRequest.imagePath || null
                    } : {}),
                    ...(isPortfolioManagerAssignment ? { assignment_mode: 'portfolio_manager' } : {}),
                    bulletin_no: bulletinNo ? String(bulletinNo) : null,
                    bulletin_date: bulletinDate ? String(bulletinDate) : null,
                    similarity_score: similarityScore || null,
                    opposed_mark_owner: ipAppName !== "-" ? ipAppName : null,
                    
                    // Şema Standart Alanları (Başlangıç null olarak set edilir)
                    statusBeforeEpatsUpload: 'open',
                    target_accrual_id: null,
                    epatsDocumentNo: null,
                    epatsDocumentDate: null,

                    documents: [],
                    history: [{
                        action: "Görev oluşturuldu",
                        timestamp: new Date().toISOString(),
                        userEmail: userNameOrEmail
                    }]
                }
            };

            // 🔥 3. TARİH KONTROLÜ (Boşsa set etme, doluysa formatla)
            const manualDueDate = document.getElementById('taskDueDate')?.value;
            if (manualDueDate && manualDueDate.trim() !== '') {
                let parsedDate;
                if (manualDueDate.includes('.')) {
                    const parts = manualDueDate.split('.');
                    parsedDate = new Date(`${parts[2]}-${parts[1]}-${parts[0]}`); // TR Format
                } else {
                    parsedDate = new Date(manualDueDate);
                }
                
                if (!isNaN(parsedDate.getTime())) {
                    taskData.official_due_date = parsedDate.toISOString();
                    taskData.operational_due_date = parsedDate.toISOString();
                }
            }

            this._enrichTaskWithParties(taskData, selectedTaskType, selectedRelatedParties, selectedRelatedParty, selectedIpRecord);

            if (monitoringRequest?.applicantName) {
                const monitoringOwnerId = monitoringRequest.ownerPersonId ? String(monitoringRequest.ownerPersonId) : null;

                taskData.details.related_party_name = monitoringRequest.applicantName;
                taskData.details.relatedPartyName = monitoringRequest.applicantName;

                if (monitoringOwnerId) {
                    // Yurtdışı izleme listesindeki kayıtlı sahip bu işin gerçek sahibi / ilgili tarafıdır.
                    taskData.task_owner_id = monitoringOwnerId;
                    taskData.details.task_owner_id = monitoringOwnerId;
                    taskData.details.related_party_id = monitoringOwnerId;
                    taskData.details.relatedPartyId = monitoringOwnerId;
                    taskData.details.clientId = monitoringOwnerId;
                    taskData.details.client_id = monitoringOwnerId;
                }
            }

            if (selectedTaskType.alias === 'Başvuru' && selectedTaskType.ipType === 'trademark') {
                if (selectedApplicants && selectedApplicants.length > 0) {
                    taskData.task_owner_id = String(selectedApplicants[0].id);
                    taskData.details.related_party_name = selectedApplicants[0].name;
                    // Edge Function uyumu için camelCase versiyonları da ekleniyor
                    taskData.details.relatedPartyId = String(selectedApplicants[0].id);
                    taskData.details.relatedPartyName = selectedApplicants[0].name;
                }
            }
            
            const isRawBulletinRecord = selectedIpRecord && (selectedIpRecord.source === 'bulletin' || selectedIpRecord._source === 'bulletin') && !selectedIpRecord.portfolio_status;
            if (isRawBulletinRecord) {
                const newRealRecordId = await this._createRecordFromBulletin(selectedIpRecord);
                if (newRealRecordId) {
                    taskData.ip_record_id = newRealRecordId;
                    state.selectedIpRecord.id = newRealRecordId;
                }
            }

            if (selectedTaskType.alias === 'Başvuru' && selectedTaskType.ipType === 'trademark') {
                const newRecordId = await this._handleTrademarkApplication(state, taskData);
                if (!newRecordId) throw new Error("Marka kaydı oluşturulamadı.");
                taskData.ip_record_id = newRecordId;
            }

            await this._calculateTaskDates(taskData, selectedTaskType, selectedIpRecord);
            // 1. GÖREVİ VERİTABANINA YAZ
            console.log("🔥 1. SUPABASE'E GÖNDERİLEN HAM VERİ:", JSON.stringify(taskData.details, null, 2));
            
            const taskResult = await taskService.addTask(taskData);
            if (!taskResult.success) throw new Error(taskResult.error);
            const newTaskId = taskResult.data?.id || taskResult.id;
            
            // Veritabanına yazıldıktan hemen sonra okuyup kontrol edelim.
            // portfolio_manager görevlerinde BEFORE trigger assigned_to_email / assignment_mode
            // alanlarını burada nihai değerleriyle yazmış olur. Aşağıdaki dosya güncellemesinin
            // bu değerleri eski local JSON ile ezmemesi için DB'deki trigger çıktısını koruyoruz.
            const { data: checkDb } = await supabase.from('tasks').select('details').eq('id', newTaskId).single();
            console.log("🔥 2. SUPABASE'E YAZILDIKTAN SONRAKİ VERİ:", JSON.stringify(checkDb?.details, null, 2));

            if (isPortfolioManagerAssignment && checkDb?.details) {
                taskData.details = {
                    ...checkDb.details,
                    ...taskData.details,
                    assigned_to_email: checkDb.details.assigned_to_email ?? taskData.details.assigned_to_email ?? null,
                    assignment_mode: checkDb.details.assignment_mode || 'portfolio_manager'
                };
            }

            // 2. DOSYALARI OLUŞAN GÖREVİN ID'Sİ İLE "tasks/TASK_ID/" DİZİNİNE YÜKLE
            if (uploadedFiles && uploadedFiles.length > 0) {
                const docs = [];
                const taskDocInserts = [];
                
                for (const fileObj of uploadedFiles) {
                    const file = fileObj.file || fileObj;
                    const docId = this.generateUUID();
                    const cleanFileName = file.name.replace(/[^a-zA-Z0-9.\-_]/g, '_');
                    
                    // 🔥 ÇÖZÜM: 'documents' bucket'ı altında 'tasks/TASK_ID/' klasörü
                    let storagePath = `tasks/${newTaskId}/${Date.now()}_${docId}_${cleanFileName}`;

                    const url = await this.dataManager.uploadFileToStorage(file, storagePath);
                    if (url) {
                        docs.push({ id: docId, name: file.name, url: url, storagePath: storagePath, type: fileObj.isEpats ? 'epats_document' : 'standard_document' });
                        
                        taskDocInserts.push({
                            task_id: String(newTaskId),
                            document_name: file.name,
                            document_url: url,
                            document_type: fileObj.isEpats ? 'epats_document' : 'task_document'
                        });

                        if (fileObj.isEpats) {
                            taskData.details.epats_doc_url = url;
                            taskData.details.epats_doc_name = file.name;
                        }
                    }
                }
                
                // URL'leri taskData objesine ekle (Aşağıdaki işlem ve dava modüllerine paslamak için)
                taskData.details.documents = docs;

                // Dosyaları SQL'deki task_documents tablosuna kaydet
                if (taskDocInserts.length > 0) {
                    await supabase.from('task_documents').insert(taskDocInserts);
                }
                
                // Görevin detaylarını (JSON) yeni dosya URL'leri ile GÜNCELLE
                console.log("🔥 3. DOSYALAR YÜKLENDİKTEN SONRA GÜNCELLENEN VERİ:", JSON.stringify(taskData.details, null, 2));
                const { error: finalUpdateErr } = await supabase.from('tasks').update({ details: taskData.details }).eq('id', newTaskId);
                if(finalUpdateErr) console.error("Update hatası:", finalUpdateErr);
            }

            // Dava İşlemleri
            if (selectedTaskType.ipType === 'suit' || String(selectedTaskType.id) === '49') {
                await this._handleSuitCreation(state, taskData, newTaskId);
            }

            // 🔥 4. İŞLEM OLUŞTUR VE TASK'A BAĞLA
            if (taskData.ip_record_id) {
                const txId = await this._addTransactionToPortfolio(taskData.ip_record_id, selectedTaskType, newTaskId, state, taskData.details.documents);
                if (txId) {
                    // Task tablosundaki transaction_id'yi güncelle
                    await supabase.from('tasks').update({ transaction_id: txId }).eq('id', newTaskId);
                }

                // 🔥 ÇÖZÜM 2: WIPO/ARIPO alt kayıtları (child) için de teker teker transaction (işlem) oluştur
                if (state.createdChildRecordIds && state.createdChildRecordIds.length > 0) {
                    console.log(`🌐 ${state.createdChildRecordIds.length} adet Child (Alt) Kayıt için işlem (Transaction) oluşturuluyor...`);
                    for (const childId of state.createdChildRecordIds) {
                        // Aynı evraklar ve task detaylarıyla child için de transaction atıyoruz
                        await this._addTransactionToPortfolio(childId, selectedTaskType, newTaskId, state, taskData.details.documents);
                    }
                }
            }

            await this._handleAccrualLogic(newTaskId, taskData.title, selectedTaskType, state, accrualData, isFreeTransaction);

            showNotification('İş başarıyla oluşturuldu!', 'success');
            setTimeout(() => { window.location.href = 'task-management.html'; }, 1500);

        } catch (error) {
            console.error('Submit Hatası:', error);
            showNotification('İşlem sırasında hata: ' + error.message, 'error');
            if (submitBtn) submitBtn.disabled = false;
        }
    }

    async _resolveImageUrl(path) {
        if (!path) return null;
        if (/^https?:\/\//i.test(path)) return path;
        try {
            const { data } = supabase.storage.from('brand_images').getPublicUrl(path);
            return data ? data.publicUrl : path;
        } catch (e) { return path; }
    }

    async _createRecordFromBulletin(bulletinRecord) {
        try {
            const rawImageSource = bulletinRecord.imagePath || bulletinRecord.imageUrl || bulletinRecord.image || bulletinRecord.brandImageUrl || null;
            const brandImageUrl = await this._resolveImageUrl(rawImageSource);

            let ownerStr = 'Bilinmeyen Sahip';
            if (Array.isArray(bulletinRecord.holders) && bulletinRecord.holders.length > 0) {
                ownerStr = bulletinRecord.holders.map(h => typeof h === 'object' ? (h.name || h.holderName || h.title) : h).join(', ');
            } else if (bulletinRecord.holder || bulletinRecord.applicantName) {
                ownerStr = bulletinRecord.holder || bulletinRecord.applicantName;
            }

            const newRecordData = {
                title: bulletinRecord.markName || bulletinRecord.title || `Başvuru No: ${bulletinRecord.applicationNo}`,
                type: 'trademark',
                portfoyStatus: 'active',
                status: 'published_in_bulletin', 
                recordOwnerType: 'third_party',
                applicationNumber: bulletinRecord.applicationNo || bulletinRecord.applicationNumber || null,
                applicationDate: bulletinRecord.applicationDate || bulletinRecord.adDate || null,
                brandText: bulletinRecord.markName || null,
                brandImageUrl: brandImageUrl,
                description: `Bülten Sahibi: ${ownerStr}`, 
                createdFrom: 'bulletin_record', 
                createdAt: new Date().toISOString()
            };

            const result = await ipRecordsService.createRecordFromDataEntry(newRecordData);
            return result.success ? result.id : null;
        } catch (error) { return null; }
    }

    async _handleAccrualLogic(taskId, taskTitle, taskType, state, accrualData, isFree) {
        if (isFree) return; 

        const offFee = parseFloat(accrualData?.officialFee?.amount || accrualData?.officialFee || 0);
        const srvFee = parseFloat(accrualData?.serviceFee?.amount || accrualData?.serviceFee || 0);
        const hasItems = Array.isArray(accrualData?.items) && accrualData.items.length > 0;

        // Form açılarak geçerli kalem girildiyse doğrudan tahakkuk oluştur ve çık (Tip 53 işi AÇMA!)
        const hasValidAccrualData = Boolean(accrualData && (hasItems || offFee > 0 || srvFee > 0));

        if (hasValidAccrualData) {
            const session = await authService.getCurrentSession();
            const dbUser = state.allUsers.find(u => u.email === session?.user?.email);
            
            const newAccrualId = await accrualService._getNextAccrualId();

            let effectiveAccrualDescription = String(accrualData.description || '').trim();
            if (!effectiveAccrualDescription) {
                effectiveAccrualDescription = await accrualService._buildDefaultAccrualDescription(taskId, taskTitle);
            }

            const finalAccrual = {
                id: String(newAccrualId),
                task_id: String(taskId),
                status: 'unpaid',
                accrual_type: accrualData.type || accrualData.accrualType || 'Hizmet', // 🔥 SABİT DEĞER YERİNE FORMDAN GELEN TÜR EKLENDİ
                department: accrualData.department || 'EVREKA', // 🔥 EKSİK OLAN DEPARTMAN BİLGİSİ EKLENDİ
                requires_invoice: accrualData.requiresInvoice !== false, // 🔥 EKSİK OLAN FATURAYA TABİ DEĞİL DURUMU EKLENDİ
                tp_invoice_party_id: accrualData.tpInvoiceParty?.id || null,
                service_invoice_party_id: accrualData.serviceInvoiceParty?.id || null,
                created_by_uid: dbUser ? dbUser.id : null,
                
                official_fee_amount: offFee,
                official_fee_currency: accrualData.officialFee?.currency || 'TRY',
                service_fee_amount: srvFee,
                service_fee_currency: accrualData.serviceFee?.currency || 'TRY',
                
                total_amount: accrualData.totalAmount ? (Array.isArray(accrualData.totalAmount) ? accrualData.totalAmount : [accrualData.totalAmount]) : [],
                remaining_amount: accrualData.totalAmount ? (Array.isArray(accrualData.totalAmount) ? accrualData.totalAmount : [accrualData.totalAmount]) : [],
                
                vat_rate: Number(accrualData.vatRate) || 20,
                apply_vat_to_official_fee: Boolean(accrualData.applyVatToOfficialFee),
                is_foreign_transaction: Boolean(accrualData.isForeignTransaction),
                description: effectiveAccrualDescription || null, 
                invoice_description: accrualData.invoice_description || accrualData.invoiceDescription || null, // 🔥 EKSİK OLAN FATURA AÇIKLAMASI EKLENDİ
                created_at: new Date().toISOString(),
                updated_at: new Date().toISOString()
            };

            try {
                const { error: accError } = await supabase.from('accruals').insert(finalAccrual);
                if (accError) throw accError;

                // 🔥 ÇÖZÜM: İş oluşturma ekranından gelen alt kalemleri (items) accrual_items tablosuna kaydet!
                if (accrualData.items && accrualData.items.length > 0) {
                    const itemInserts = accrualData.items.map(item => ({
                        accrual_id: String(newAccrualId),
                        fee_type: item.fee_type,
                        item_name: item.item_name,
                        quantity: item.quantity,
                        unit_price: item.unit_price,
                        vat_rate: item.vat_rate,
                        total_amount: item.total_amount,
                        currency: item.currency || 'TRY'
                    }));
                    const { error: itemsError } = await supabase.from('accrual_items').insert(itemInserts);
                    if (itemsError) console.error("❌ accrual_items tablosuna yazılamadı:", itemsError);
                }
                
                // 🔥 ÇÖZÜM 2: Oluşan Tahakkuk ID'sini ana görevin details objesine bağla!
                const { data: taskDataDb } = await supabase.from('tasks').select('details').eq('id', String(taskId)).single();
                if (taskDataDb) {
                    let currentDetails = taskDataDb.details || {};
                    currentDetails.target_accrual_id = String(newAccrualId);
                    await supabase.from('tasks').update({ details: currentDetails }).eq('id', String(taskId));
                }

                if (!accrualData.files || accrualData.files.length === 0) {
                    console.warn("⚠️ Tahakkuk PDF dosyası eklenmemiş, işlem atlandı.");
                } else {
                    console.log(`➡️ Yüklenecek ${accrualData.files.length} adet dosya bulundu. Yükleme başlıyor...`);
                    
                    const docInserts = [];
                    for (const fileObj of accrualData.files) {
                        const file = fileObj.file || fileObj; 
                        
                        const cleanFileName = file.name.replace(/[^a-zA-Z0-9.\-_]/g, '_');
                        
                        // Dosya yolu: accruals / Tahakkuk_ID / Dosya_Adı
                        const cleanPath = `accruals/${newAccrualId}/${Date.now()}_${cleanFileName}`;
                        
                        // 🔥 ÇÖZÜM: Bucket adı 'documents' olarak ayarlandı
                        const { error: uploadError } = await supabase.storage
                            .from('documents')
                            .upload(cleanPath, file, { cacheControl: '3600', upsert: true });

                        if (uploadError) {
                            console.error(`❌ Storage Yükleme Hatası (${file.name}):`, uploadError);
                            continue; 
                        }
                        
                        const { data: urlData } = supabase.storage.from('documents').getPublicUrl(cleanPath);
                        
                        if (urlData && urlData.publicUrl) {
                            docInserts.push({
                                accrual_id: String(newAccrualId),
                                document_name: file.name,
                                document_url: urlData.publicUrl,
                                document_type: file.type || 'other'
                            });
                        }
                    }

                    if (docInserts.length > 0) {
                        const { error: docError } = await supabase.from('accrual_documents').insert(docInserts);
                        if (docError) console.error("❌ accrual_documents tablosuna yazılamadı:", docError);
                    }
                }
                } catch (err) {
                console.error("❌ Tahakkuk kaydedilemedi:", err);
                showNotification('İş oluşturuldu ancak tahakkuk kaydedilirken hata oluştu: ' + (err.message || err), 'warning');
            }
            return; // 🔥 Tahakkuk verisi girildiği için hata olsa bile mükerrer Tip 53 işi açma
        }

        // --- Tahakkuk Girilmediyse "Tahakkuk Oluşturma Görevi" Ata ---
        let assignedUid = null, assignedEmail = "Atanmamış";
        try {
            const rule = await this.dataManager.getAssignmentRule("53");
            if (rule && rule.assigneeIds && rule.assigneeIds.length > 0) {
                const user = state.allUsers.find(u => u.id === rule.assigneeIds[0]);
                if (user) { assignedUid = user.id; assignedEmail = user.email; }
            }
        } catch (e) { }

        let accAppNo = "-", accTitle = taskTitle, accAppName = "-";
        if (state.selectedIpRecord) {
            const sip = state.selectedIpRecord;
            accAppNo = sip.application_number || sip.applicationNo || sip.appNo || sip.caseNo || "-";
            accTitle = sip.title || sip.brand_name || sip.markName || taskTitle;
            if (Array.isArray(sip.applicants) && sip.applicants.length > 0) accAppName = sip.applicants[0].name || "-";
            else if (sip.client && sip.client.name) accAppName = sip.client.name;
        }

        let targetOwnerId = null;
        if (state.selectedRelatedParties && state.selectedRelatedParties.length > 0) {
            targetOwnerId = String(state.selectedRelatedParties[0].id);
        } else if (state.selectedIpRecord) {
            if (state.selectedIpRecord.client_id) {
                targetOwnerId = String(state.selectedIpRecord.client_id);
            } else if (state.selectedIpRecord.applicants && state.selectedIpRecord.applicants.length > 0) {
                const firstApp = state.selectedIpRecord.applicants[0];
                targetOwnerId = String(firstApp.id || firstApp.person_id || (firstApp.persons && firstApp.persons.id));
            }
        } else if (state.selectedApplicants && state.selectedApplicants.length > 0) {
            targetOwnerId = String(state.selectedApplicants[0].id);
        }

        const accrualTaskData = {
            task_type_id: "53", 
            title: `Tahakkuk Oluşturma: ${taskTitle}`,
            description: `"${taskTitle}" işi oluşturuldu ancak tahakkuk girilmedi. Lütfen finansal kaydı oluşturun.`,
            priority: 'high',
            status: 'pending',
            assigned_to: assignedUid,
            ip_record_id: state.selectedIpRecord ? state.selectedIpRecord.id : null,
            task_owner_id: targetOwnerId, 
            details: {
                assigned_to_email: assignedEmail,
                iprecord_application_no: accAppNo,
                iprecord_title: accTitle,
                iprecord_applicant_name: accAppName,
                parent_task_id: String(taskId) 
            }
        };

        const accResult = await taskService.addTask(accrualTaskData);
        
        if (accResult && accResult.success) {
            const newAccTaskId = accResult.data?.id || accResult.id;
            if (newAccTaskId) {
                const { data: dbData } = await supabase.from('tasks').select('details').eq('id', newAccTaskId).single();
                let mergedDetails = dbData?.details || {};
                
                mergedDetails.assigned_to_email = assignedEmail;
                mergedDetails.iprecord_application_no = accAppNo;
                mergedDetails.iprecord_title = accTitle;
                mergedDetails.iprecord_applicant_name = accAppName;
                mergedDetails.parent_task_id = String(taskId); 
                
                await supabase.from('tasks').update({ details: mergedDetails }).eq('id', newAccTaskId);
            }
        }
    }

    async _calculateTaskDates(taskData, taskType, ipRecord) {
        try {
            const isRenewal = String(taskType.id) === '22' || /yenileme/i.test(taskType.name);
            if (isRenewal && ipRecord) {
                const rawDate = ipRecord.renewal_date || ipRecord.renewalDate || ipRecord.registration_date || ipRecord.application_date;
                let baseDate = rawDate ? new Date(rawDate) : new Date();
                if (isNaN(baseDate.getTime())) baseDate = new Date();
                if (baseDate < new Date()) baseDate.setFullYear(baseDate.getFullYear() + 10);

                const official = findNextWorkingDay(baseDate, TURKEY_HOLIDAYS);
                const operational = new Date(official);
                operational.setDate(operational.getDate() - 3);
                while (isWeekend(operational) || isHoliday(operational, TURKEY_HOLIDAYS)) {
                    operational.setDate(operational.getDate() - 1);
                }

                taskData.official_due_date = official.toISOString();
                taskData.operational_due_date = operational.toISOString();
            }
        } catch (e) { }
    }

    _enrichTaskWithParties(taskData, taskType, relatedParties, singleParty, ipRecord) {
        const tIdStr = String(taskType.id);
        let finalOwnerId = null;
        let finalOwnerName = null;

        if (relatedParties && relatedParties.length > 0) {
            finalOwnerId = String(relatedParties[0].id);
            finalOwnerName = relatedParties[0].name;
            
            // 🔥 ÇÖZÜM: 19 ve 20 nolu tertemiz işlemler DIŞINDAYSA eski çöp alanları ekle
            if (!['19', '20'].includes(tIdStr) && RELATED_PARTY_REQUIRED.has(tIdStr)) {
                taskData.details.related_party_id = finalOwnerId;
                taskData.details.related_party_name = finalOwnerName;
            }
        } else if (ipRecord) {
            if (ipRecord.client_id) {
                finalOwnerId = String(ipRecord.client_id);
                finalOwnerName = ipRecord.client?.name || "Müvekkil";
            } else if (ipRecord.applicants && ipRecord.applicants.length > 0) {
                const firstApp = ipRecord.applicants[0];
                finalOwnerId = String(firstApp.id || firstApp.person_id || (firstApp.persons && firstApp.persons.id));
                finalOwnerName = firstApp.name || (firstApp.persons && firstApp.persons.name) || "Başvuru Sahibi";
            }
        }

        if (finalOwnerId) {
            taskData.task_owner_id = finalOwnerId;
            if (!['19', '20'].includes(tIdStr)) {
                taskData.details.relatedPartyId = finalOwnerId;
                taskData.details.relatedPartyName = finalOwnerName;
            }
        }

        if (['7', '19', '20'].includes(tIdStr)) {
            const opponent = singleParty || (relatedParties && relatedParties.length > 1 ? relatedParties[1] : null);
            if (opponent) {
                // 🔥 ÇÖZÜM: 19 ve 20 işlemleri için ÇÖP ALANLARI YAZMA.
                // Ayrıca 'opposed_mark_owner' alanını BURADA EZMİYORUZ. 
                // Çünkü handleFormSubmit'in en başında (tam da Yayına İtiraz'da olduğu gibi) dosyadan doğru şekilde çekilmişti.
                if (!['19', '20'].includes(tIdStr)) {
                    taskData.details.opponent_id = opponent.id;
                    taskData.details.opponent_name = opponent.name;
                    taskData.details.competitorOwner = opponent.name;
                }
            }
        }
        
        // 🔥 EKSTRA TEMİZLİK: similarity_score alanı boşsa sil (json kalabalık yapmasın)
        if (taskData.details.similarity_score === null || taskData.details.similarity_score === undefined) {
            delete taskData.details.similarity_score;
        }
    }

    _resolveMonitoringOwnerPerson(state, applicantName) {
        const rawName = String(applicantName || '').trim();
        if (!rawName) return null;

        const normalizeName = (value) => String(value || '')
            .toLocaleLowerCase('tr-TR')
            .replace(/\s+/g, ' ')
            .trim();

        const target = normalizeName(rawName);
        const matches = (state?.allPersons || []).filter(person => normalizeName(person?.name) === target);

        // Aynı isimde birden fazla kişi varsa otomatik bağlamak risklidir.
        if (matches.length !== 1) return null;
        return matches[0];
    }

    _requireMonitoringOwnerPerson(state, applicantName) {
        const rawName = String(applicantName || '').trim();
        if (!rawName) {
            throw new Error('İzleme markasının sahip bilgisi bulunmuyor. Önce yurtdışı izleme kaydına sahip bilgisini ekleyiniz.');
        }

        const ownerPerson = this._resolveMonitoringOwnerPerson(state, rawName);
        if (!ownerPerson?.id) {
            throw new Error(`İzleme markası sahibi "${rawName}" Kişiler tablosunda tekil bir kayıtla eşleştirilemedi. İş sahibi ve e-posta alıcısının doğru belirlenebilmesi için Kişiler kaydını kontrol ediniz.`);
        }
        return ownerPerson;
    }

    async _prepareInternationalMonitoringRequest(state) {
        const mode = state?.monitoringMode || 'existing';
        const niceClasses = (state?.monitoringSelectedClasses || []).map(String).filter(Boolean);
        const selectedCountries = state?.monitoringSelectedCountries || [];
        const countries = selectedCountries.map(c => String(c?.name || c?.code || '').trim()).filter(Boolean);
        const countryCodes = selectedCountries.map(c => String(c?.code || '').trim()).filter(Boolean);
        const startDate = document.getElementById('monitoringStartDate')?.value || '';
        const endDate = document.getElementById('monitoringEndDate')?.value || '';

        if (!niceClasses.length) throw new Error('En az bir Nice sınıfı seçiniz.');
        if (!countries.length) throw new Error('En az bir ülke seçiniz.');
        if (!startDate || !endDate) throw new Error('İzleme başlangıç ve bitiş tarihlerini seçiniz.');
        if (new Date(endDate) < new Date(startDate)) throw new Error('İzleme bitiş tarihi başlangıç tarihinden önce olamaz.');

        if (mode === 'existing') {
            const record = state?.selectedInternationalMonitoring;
            if (!record) throw new Error('Lütfen yurtdışı izleme listesinden bir marka seçiniz.');
            const ownerPerson = this._requireMonitoringOwnerPerson(state, record.applicantName);
            return {
                id: record.id,
                markName: record.markName || '',
                applicantName: record.applicantName || '',
                applicationNo: record.applicationNo || '',
                niceClasses,
                countries,
                countryCodes,
                startDate,
                endDate,
                imagePath: record.imagePath || null,
                ownerPersonId: String(ownerPerson.id),
                ownerPersonName: ownerPerson.name || record.applicantName || '',
                createdFromTask: false
            };
        }

        // Aynı submit tekrar denenirse daha önce bu formdan oluşturduğumuz kaydı yeniden insert etmeyelim.
        if (state?.monitoringNewRecordCreated && state?.selectedInternationalMonitoring?.id) {
            const existingCreated = state.selectedInternationalMonitoring;
            const ownerPerson = this._requireMonitoringOwnerPerson(state, existingCreated.applicantName);
            return {
                id: existingCreated.id,
                markName: existingCreated.markName || '',
                applicantName: existingCreated.applicantName || '',
                applicationNo: existingCreated.applicationNo || '',
                niceClasses,
                countries,
                countryCodes,
                startDate,
                endDate,
                imagePath: existingCreated.imagePath || null,
                ownerPersonId: String(ownerPerson.id),
                ownerPersonName: ownerPerson.name || existingCreated.applicantName || '',
                createdFromTask: true
            };
        }

        const markName = document.getElementById('monitoringNewMarkName')?.value?.trim() || '';
        const applicantName = document.getElementById('monitoringNewApplicantName')?.value?.trim() || '';
        const applicationNo = document.getElementById('monitoringNewApplicationNo')?.value?.trim() || '';
        const imageFile = document.getElementById('monitoringNewBrandImage')?.files?.[0] || null;

        if (!markName) throw new Error('Yeni marka için marka adı zorunludur.');
        if (!applicantName) throw new Error('Yeni marka için marka sahibi zorunludur.');
        const ownerPerson = this._requireMonitoringOwnerPerson(state, applicantName);

        let imagePath = null;
        if (imageFile) imagePath = await this.dataManager.uploadInternationalMonitoringImage(imageFile);

        const created = await this.dataManager.createInternationalMonitoringRecord({
            markName,
            applicantName,
            applicationNo,
            niceClasses,
            countries,
            startDate,
            endDate,
            imagePath
        });

        state.selectedInternationalMonitoring = created;
        state.monitoringNewRecordCreated = true;

        return {
            id: created.id,
            markName: created.markName || markName,
            applicantName: created.applicantName || applicantName,
            applicationNo: created.applicationNo || applicationNo,
            niceClasses,
            countries,
            countryCodes,
            startDate,
            endDate,
            imagePath: created.imagePath || imagePath,
            ownerPersonId: String(ownerPerson.id),
            ownerPersonName: ownerPerson.name || created.applicantName || applicantName,
            createdFromTask: true
        };
    }

    async _handleTrademarkApplication(state, taskData) {
        // 🔥 ÇÖZÜM 3: selectedCountries state'den çekildi
        const { selectedApplicants, priorities, uploadedFiles, selectedCountries } = state;
        
        // --- 🔥 YENİ: SONRAKİ BELİRLEME KONTROLÜ VE MOTORU ---
        let origin = document.getElementById('originSelect')?.value || 'TÜRKPATENT';
        const isWipoAripo = ['WIPO', 'ARIPO'].includes(origin);
        const isSubsequent = isWipoAripo && document.getElementById('subsequentYes')?.checked;

        if (isSubsequent) {
            if (!state.selectedSubsequentParent) {
                showNotification("Lütfen bağlanacak WIPO/ARIPO ana kaydını arayıp seçin.", "warning");
                return null;
            }
            if (!selectedCountries || selectedCountries.length === 0) {
                showNotification("Sonraki belirleme için en az bir ülke seçmelisiniz.", "warning");
                return null;
            }

            const parentId = state.selectedSubsequentParent.id;
            const parentWipoIr = state.selectedSubsequentParent.wipoIR || state.selectedSubsequentParent.wipo_ir || state.selectedSubsequentParent.application_number;
            const parentAripoIr = state.selectedSubsequentParent.aripoIR || state.selectedSubsequentParent.aripo_ir || state.selectedSubsequentParent.application_number;

            state.createdChildRecordIds = [];

            // Sadece alt kayıtları (child) oluştur
            for (const country of selectedCountries) {
                const childId = this.generateUUID();
                const childCountryCode = typeof country === 'object' ? (country.code || country.id || country.name) : country;
                
                const childData = {
                    id: childId,
                    title: state.selectedSubsequentParent.title || state.selectedSubsequentParent.brand_name || taskData.title,
                    brandText: state.selectedSubsequentParent.brandText || state.selectedSubsequentParent.brand_name || taskData.title,
                    type: 'trademark',
                    recordOwnerType: 'self',
                    portfoyStatus: 'active',
                    status: 'filed',
                    applicationDate: new Date().toISOString().split('T')[0],
                    applicationNumber: null,
                    parentId: parentId,
                    transactionHierarchy: 'child',
                    countryCode: childCountryCode,
                    origin: origin,
                    wipoIR: origin === 'WIPO' ? parentWipoIr : null,
                    aripoIR: origin === 'ARIPO' ? parentAripoIr : null,
                    createdFrom: 'create_task',
                    applicants: selectedApplicants.map(p => ({ id: p.id }))
                };
                
                const childResult = await ipRecordsService.createRecordFromDataEntry(childData);
                if (childResult.success) {
                    console.log(`✅ ${childCountryCode} için alt kayıt başarıyla oluşturuldu (ID: ${childId})`);
                    state.createdChildRecordIds.push(childId);
                }
            }

            // Task'in detaylarına is_subsequent_designation bayrağını ekle
            if (taskData && taskData.details) {
                taskData.details.is_subsequent_designation = true;
            }

            // Yeni Parent OLUŞTURMUYORUZ. Var olan Parent'ın ID'sini döndürüyoruz ki Görev (Task) buna bağlansın!
            return parentId;
        }
        // --- SONRAKİ BELİRLEME BİTİŞ ---

        const newRecordId = this.generateUUID();

        let brandImageUrl = null;
        const brandImgInput = document.getElementById('brandExample');
        let brandFile = null;
        
        if (brandImgInput && brandImgInput.files && brandImgInput.files.length > 0) {
            brandFile = brandImgInput.files[0];
        } else if (uploadedFiles && uploadedFiles.length > 0) {
            brandFile = uploadedFiles[0].file || uploadedFiles[0];
        }

        if (brandFile) {
            const cleanFileName = brandFile.name.replace(/[^a-zA-Z0-9.\-_]/g, '_');
            const storagePath = `${newRecordId}/${Date.now()}_${cleanFileName}`;
            
            try {
                const { error: uploadError } = await supabase.storage
                    .from('brand_images')
                    .upload(storagePath, brandFile, { cacheControl: '3600', upsert: true });

                if (!uploadError) {
                    const { data: urlData } = supabase.storage.from('brand_images').getPublicUrl(storagePath);
                    if (urlData && urlData.publicUrl) {
                        brandImageUrl = urlData.publicUrl;
                        
                        // 🔥 ÇÖZÜM: Görev detaylarına da URL'yi mutlaka ekliyoruz!
                        if (taskData && taskData.details) {
                            taskData.details.brand_image_url = brandImageUrl;
                            taskData.details.image_url = brandImageUrl;
                        }
                    }
                }
            } catch (e) { console.error(e); }
        }

        const brandType = document.getElementById('brandType')?.value || '';
        const brandCategory = document.getElementById('brandCategory')?.value || '';
        const visualDescription = document.getElementById('brandExampleText')?.value?.trim() || ''; 
        const nonLatin = document.getElementById('nonLatinAlphabet')?.value || '';
        
        let cleanBrandName = visualDescription;
        if (!cleanBrandName && taskData.title) {
            cleanBrandName = taskData.title.replace(/ Marka Başvurusu$/i, '').trim();
        }

        // 🔥 ÇÖZÜM 1: Ülke ve Menşe (Origin) atamaları WIPO/ARIPO'ya uygun hale getirildi
        let originCountry = 'TR'; 
        
        if (origin === 'Yurtdışı Ulusal' || origin === 'FOREIGN_NATIONAL') {
            origin = 'FOREIGN_NATIONAL';
            originCountry = document.getElementById('countrySelect')?.value || '';
        } else if (origin === 'WIPO' || origin === 'ARIPO') {
            originCountry = ''; // WIPO/ARIPO ana kaydı için ülke kodu boş (null) bırakılır
        }

        let goodsAndServicesByClass = [];
        try {
            const rawNiceClasses = getSelectedNiceClasses();
            
            if (Array.isArray(rawNiceClasses)) {
                goodsAndServicesByClass = rawNiceClasses.reduce((acc, item) => {
                    let classNo = NaN;
                    let rawText = '';
                    
                    const match = String(item).match(/(?:sınıf|class)?\s*\(?(\d+)\)?\s*[-:]?\s*([\s\S]*)/i);
                    
                    if (match) {
                        classNo = parseInt(match[1]);
                        rawText = match[2] ? match[2].trim() : '';
                    } else {
                        classNo = parseInt(item);
                    }

                    if (!isNaN(classNo)) {
                        let classObj = acc.find(obj => obj.classNo === classNo);
                        if (!classObj) {
                            classObj = { classNo, items: [] };
                            acc.push(classObj);
                        }
                        if (rawText && rawText !== '-' && rawText !== '') {
                            const lines = rawText.split(/[\n]/).map(l => l.trim()).filter(Boolean);
                            lines.forEach(line => {
                                const cleanLine = line.replace(/^\)+|\)+$/g, '').trim(); 
                                if (cleanLine && !classObj.items.includes(cleanLine)) {
                                    classObj.items.push(cleanLine);
                                }
                            });
                        }
                    }
                    return acc;
                }, []).sort((a, b) => a.classNo - b.classNo);
            }
        } catch (e) { 
            console.error("❌ Sınıf ayrıştırma hatası:", e);
        }

        const applicantsData = selectedApplicants.map(p => ({ id: p.id }));

        const newRecordData = {
            id: newRecordId, 
            title: cleanBrandName,
            brandText: cleanBrandName,
            type: 'trademark',
            recordOwnerType: 'self',
            portfoyStatus: 'active',
            status: 'filed',
            applicationDate: new Date().toISOString().split('T')[0],
            
            // 🔥 DÜZELTME: Veritabanına '-' yerine temiz bir şekilde null gönderiyoruz
            applicationNumber: null, 
            
            renewalDate: (() => {
                const d = new Date();
                d.setFullYear(d.getFullYear() + 10);
                return d.toISOString().split('T')[0];
            })(),
            brandType: brandType,
            brandCategory: brandCategory,
            nonLatinAlphabet: nonLatin !== '', 
            
            // 🔥 ÇÖZÜM 2: Veritabanının beklediği tüm potansiyel (snake_case vb.) kolon isimlerini yedekli gönderiyoruz!
            brandImageUrl: brandImageUrl, // 🔥 ÇÖZÜM: Servisin beklediği asıl CamelCase parametresi eklendi!
            origin: origin,
            countryCode: originCountry,
            createdFrom: 'create_task', 
            
            applicants: applicantsData,
            goodsAndServicesByClass: goodsAndServicesByClass,
            priorities: priorities || []
        };

        // 1. Ana Kaydı (Parent) Veritabanına Yaz
        const result = await ipRecordsService.createRecordFromDataEntry(newRecordData);

        // WIPO veya ARIPO seçildiyse, seçilen ülkeler için Child (Alt) kayıtları oluştur
        if (result.success && ['WIPO', 'ARIPO'].includes(origin) && selectedCountries && selectedCountries.length > 0) {
            console.log(`🌐 ${origin} Menşeli ${selectedCountries.length} adet Child (Alt) Kayıt Oluşturuluyor...`);
            
            // 🔥 ÇÖZÜM 1: Oluşan alt kayıtların ID'lerini state üzerinde bir listede topluyoruz
            state.createdChildRecordIds = [];

            for (const country of selectedCountries) {
                const childId = this.generateUUID();
                const childCountryCode = typeof country === 'object' ? (country.code || country.id || country.name) : country;
                
                const childData = {
                    ...newRecordData,
                    id: childId,
                    parentId: newRecordId, 
                    transactionHierarchy: 'child', 
                    countryCode: childCountryCode, 
                    wipoIR: null, 
                    aripoIR: null 
                };
                
                const childResult = await ipRecordsService.createRecordFromDataEntry(childData);
                if (childResult.success) {
                    console.log(`✅ ${childCountryCode} için alt kayıt başarıyla oluşturuldu (ID: ${childId})`);
                    state.createdChildRecordIds.push(childId);
                } else {
                    console.error(`❌ ${childCountryCode} alt kaydı oluşturulamadı:`, childResult.error);
                }
            }
        }

        return result.success ? result.id : null;
    }
    
    async _handleSuitCreation(state, taskData, taskId) {
        if (!['49', '54', '55', '56', '57', '58'].includes(String(state.selectedTaskType.id))) return; 

        const courtSelect = document.getElementById('suitCourt');
        const customInput = document.getElementById('customCourtInput');
        const finalCourtName = courtSelect?.value === 'other' ? customInput?.value.trim() : courtSelect?.value;

        const newSuitId = this.generateUUID();
        const suitRow = {
            id: newSuitId,
            file_no: document.getElementById('suitCaseNo')?.value || null,
            court_name: finalCourtName,
            subject: taskData.title,
            status: document.getElementById('suitStatusSelect')?.value || 'continue',
            title: taskData.title,
            transaction_type_id: state.selectedTaskType.id,
            suit_type: state.selectedTaskType.alias || state.selectedTaskType.name,
            related_task_id: taskId,
            created_at: new Date().toISOString()
        };

        const { error: suitError } = await supabase.from('suits').insert(suitRow);
        if (suitError) return;

        // 🔥 YENİ: Tarafları suit_parties tablosuna yaz
        const partyInserts = [];
        const partiesData = window.suitPartiesData || { davaci: [], davali: [] };
        
        partiesData.davaci.forEach(p => partyInserts.push({ suit_id: newSuitId, role: 'davaci', free_text_name: p.name }));
        partiesData.davali.forEach(p => partyInserts.push({ suit_id: newSuitId, role: 'davali', free_text_name: p.name }));

        if (partyInserts.length > 0) await supabase.from('suit_parties').insert(partyInserts);

        await this._addTransactionToPortfolio(newSuitId, state.selectedTaskType, taskId, state, taskData.details.documents);
    }

    async _addTransactionToPortfolio(recordId, taskType, taskId, state, taskDocuments = []) {
        let hierarchy = 'parent', parentId = null;
        if (['8', '21', '37'].includes(String(taskType.id)) && this.selectedParentTransactionId) { hierarchy = 'child'; parentId = this.selectedParentTransactionId; }

        // 🔥 KULLANICI DOĞRULAMASI (FK HATASI BURADA ÇÖZÜLDÜ)
        const session = await authService.getCurrentSession();
        const dbUser = state.allUsers.find(u => u.email === session?.user?.email);

        const transactionData = {
            id: this.generateUUID(), 
            ip_record_id: String(recordId),
            transaction_type_id: String(taskType.id),
            description: `${taskType.name} işlemi.`,
            transaction_hierarchy: hierarchy,
            parent_id: parentId,
            task_id: String(taskId),
            user_id: dbUser ? dbUser.id : null, // Geçerli ID
            user_email: session?.user?.email || null,
            user_name: dbUser ? (dbUser.display_name || dbUser.name) : null,
            transaction_date: new Date().toISOString()
        };

        try {
            const { data: newTx, error: txError } = await supabase.from('transactions').insert(transactionData).select('id').single();
            if (txError) throw txError;

            if (taskDocuments.length > 0) {
                const docInserts = taskDocuments.map(d => ({
                    transaction_id: newTx.id, document_name: d.name, document_url: d.url, document_type: 'other'
                }));
                await supabase.from('transaction_documents').insert(docInserts);
            }
            return newTx.id; 
        } catch (error) { return null; }
    }
}