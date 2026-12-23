// public/js/indexing/document-review-manager.js

import { 
    authService, 
    ipRecordsService, 
    transactionTypeService, 
    taskService,
    supabase,
    mailService
} from '../../supabase-config.js';

import { 
    showNotification, 
    debounce, 
    addMonthsToDate, 
    findNextWorkingDay, 
    isWeekend, 
    isHoliday, 
    TURKEY_HOLIDAYS,
    generateUUID,
    formatToTRDate
} from '../../utils.js';
import '../simple-loading.js';

const INCOMING_DOCS_COLLECTION = 'incoming_documents';
// ETEBS Tebligatları ekranında Token ve Manuel Yükleme aynı tebligat akışını kullanır.
const ETEBS_NOTIFICATION_SOURCES = new Set(['etebs', 'manual']);
const STORAGE_BUCKET = 'documents';

// ⚠️ LÜTFEN DİKKAT: Eski Firebase UID'si (dqk6...) Supabase'de ÇALIŞMAZ. 
// Görevlerin (Task) doğru kişiye atanması için Selcan Hanım'ın Supabase'deki yeni UUID'sini buraya yapıştırın.
const SELCAN_UID = '788e10fb-f137-4a78-b03d-840b14a14b87'; 
const SELCAN_EMAIL = 'selcanakoglu@evrekapatent.com';

/**
 * Marka karar görevini DB'deki parent/owner koşuluna göre belirler.
 * 19/20 için mevcut taskTriggerMatrix davranışı ayrıca korunur.
 *
 * transaction_types.task_triggered_rules örneği:
 * { id:'68-self-40', parent_type_ids:['68'], record_owner_types:['self'],
 *   task_type_id:'7', due_period:2, due_period_unit:'months' }
 *
 * action:'suppress': bu kombinasyonda genel task_triggered alanını bastırır.
 * null dönüş: bu bağlama özel kural yok, eski matrise/scalar'a dön.
 */
export function resolveTrademarkContextualTaskRule(typeObj, parentTypeId, recordOwnerType) {
    if (String(typeObj?.ip_type || typeObj?.ipType || '') !== 'trademark') return null;
    let rules = typeObj.task_triggered_rules ?? typeObj.taskTriggeredRules ?? [];
    if (typeof rules === 'string') {
        try { rules = JSON.parse(rules); }
        catch (e) { console.warn('[INDEXING] Geçersiz task_triggered_rules JSON:', e); return null; }
    }
    if (!Array.isArray(rules)) return null;

    const toStrings = (value) => {
        if (value == null || value === '') return [];
        return (Array.isArray(value) ? value : [value])
            .map(x => String(x).trim()).filter(Boolean);
    };
    const parent = String(parentTypeId ?? '').trim();
    const owner = String(recordOwnerType ?? '').toLowerCase().trim();
    const prioritized = rules.filter(r => r && r.enabled !== false)
        .sort((a,b) => Number(a.priority ?? 100) - Number(b.priority ?? 100));

    for (const rule of prioritized) {
        const parents = toStrings(rule.parent_type_ids ?? rule.parentTypeIds ?? rule.parent_transaction_type_ids);
        const owners = toStrings(rule.record_owner_types ?? rule.recordOwnerTypes ?? rule.record_owner_type)
            .map(x => x.toLowerCase());
        if (parents.length && !parents.includes(parent)) continue;
        if (owners.length && !owners.includes(owner)) continue;

        const suppress = String(rule.action || '').toLowerCase() === 'suppress'
            || rule.suppress_trigger === true;
        const task = rule.task_type_id ?? rule.taskTypeId ?? rule.target_task_type_id ?? rule.targetTaskTypeId;
        if (!suppress && !task) continue;
        const rawPeriod = rule.due_period ?? rule.duePeriod;
        const period = rawPeriod === undefined || rawPeriod === null ? null : Number(rawPeriod);
        return {
            taskTypeId: suppress ? null : String(task),
            suppress,
            ruleId: String(rule.id || rule.rule_id || 'unnamed'),
            duePeriod: Number.isFinite(period) && period >= 0 ? period : null,
            duePeriodUnit: rule.due_period_unit ?? rule.duePeriodUnit ?? null
        };
    }
    return null;
}

function fiveDayDeadline(createdAt, officialDate) {
    const deadline = new Date(createdAt);
    deadline.setDate(deadline.getDate() + 5);
    return officialDate && officialDate < deadline ? new Date(officialDate) : deadline;
}

async function readNotificationData(query) {
    const { data, error } = await query;
    if (error) throw new Error(error.message);
    return data;
}

// İş sahibini yalnızca indekslenen işlem ve onun üst işlemi üzerinden çöz.
async function findNotificationOwner(transactionId) {
    if (!transactionId) return null;
    const tx = await readNotificationData(supabase.from('transactions').select('task_id,parent_id')
        .eq('id', transactionId).single());
    if (tx.task_id) {
        const task = await readNotificationData(supabase.from('tasks').select('task_owner_id')
            .eq('id', tx.task_id).maybeSingle());
        if (task?.task_owner_id) return task.task_owner_id;
    }
    const last = await readNotificationData(supabase.from('tasks').select('task_owner_id')
        .eq('transaction_id', transactionId).neq('task_type_id', '87')
        .not('task_owner_id', 'is', null).order('created_at', { ascending: false })
        .limit(1).maybeSingle());
    return last?.task_owner_id || null;
}

async function foreignClients(record, transactionId, parentId) {
    const owner = await findNotificationOwner(transactionId) || await findNotificationOwner(parentId);
    let ids;
    if (owner) {
        ids = [owner];
    } else {
        if ((record.record_owner_type || record.recordOwnerType) !== 'self') return [];
        const applicants = await readNotificationData(supabase.from('ip_record_applicants').select('person_id')
            .eq('ip_record_id', record.id));
        ids = [...new Set(applicants.map(a => a.person_id).filter(Boolean))];
    }
    if (!ids.length) return [];
    return readNotificationData(supabase.from('persons').select('id,name,portfolio_manager_user_id')
        .in('id', ids).eq('nationality_type', 'foreign'));
}

async function findExistingNotificationTask(documentId, clientId) {
    return readNotificationData(supabase.from('tasks').select('id')
        .eq('task_type_id', '87').eq('details->>source_document_id', documentId)
        .eq('details->>client_id', clientId).maybeSingle());
}

async function attachNotificationPdf(taskId, doc, url) {
    const data = { document_name: doc.file_name || 'ETEBS_Tebligati.pdf', document_url: url };
    const update = () => supabase.from('task_documents').update(data)
        .eq('task_id', taskId).eq('document_type', 'etebs_notification').select('task_id');
    if ((await readNotificationData(update())).length) return;
    const { error } = await supabase.from('task_documents').insert({
        ...data, task_id: taskId, document_type: 'etebs_notification'
    });
    if (error && (error.code !== '23505' || !(await readNotificationData(update())).length)) {
        throw new Error(error.message);
    }
}

async function createEtebsNotificationTasks({ doc, record, transactionId, parentId,
    pdfUrl, documentType, deliveryDate, deadline }) {
    if (!ETEBS_NOTIFICATION_SOURCES.has(doc.document_source)) return 0;
    const clients = await foreignClients(record, transactionId, parentId);
    if (!clients.length) return 0;
    if (!pdfUrl) throw new Error('ETEBS tebligatının PDF bağlantısı eksik.');
    const managers = [...new Set(clients.map(c => c.portfolio_manager_user_id).filter(Boolean))];
    const users = managers.length ? await readNotificationData(supabase.from('users').select('id,disabled')
        .in('id', managers)) : [];
    const active = new Set(users.filter(u => !u.disabled).map(u => u.id));
    for (const client of clients) {
        if (!active.has(client.portfolio_manager_user_id)) {
            throw new Error(client.name + ' için etkin portföy sorumlusu bulunamadı.');
        }
    }
    for (const client of clients) {
        let task = await findExistingNotificationTask(doc.id, client.id);
        if (!task) {
            const result = await taskService.createTask({
                title: 'Karar / Tebligat Bildirim İşi - ' + (record.title || record.brand_name || record.application_number || record.id) + ' | ' + client.name,
                description: 'ETEBS tebligatını Gmail üzerindeki mevcut e-posta zincirinden müvekkile bildirdikten sonra işi tamamlayınız.',
                task_type_id: '87', status: 'open', priority: 'high', task_owner_id: client.id,
                assigned_to: client.portfolio_manager_user_id, ip_record_id: record.id,
                transaction_id: transactionId, official_due_date: deadline, operational_due_date: deadline,
                details: { source: 'etebs', source_document_id: doc.id, client_id: client.id,
                    delivery_channel: 'gmail', document_number: doc.document_number,
                    document_type_id: documentType, teblig_tarihi: deliveryDate,
                    foreign_client_notification: true }
            });
            task = result.success ? result.data : await findExistingNotificationTask(doc.id, client.id);
            if (!task?.id) throw new Error(result.error?.message || '87 numaralı iş oluşturulamadı.');
        }
        await attachNotificationPdf(task.id, doc, pdfUrl);
    }
    return clients.length;
}

export class DocumentReviewManager {
    constructor() {
        this.pdfId = new URLSearchParams(window.location.search).get('pdfId');
        const params = new URLSearchParams(window.location.search);
        this.prefillRecordId = params.get('recordId');     
        this.prefillQuery = params.get('q');               
        this.prefillDeliveryDate = params.get('deliveryDate'); 
        this.currentUser = null;
        this.pdfData = null;
        this.matchedRecord = null;
        this.analysisResult = null;
        this.currentTransactions = []; 
        this.allTransactionTypes = []; 
        this.countryMap = new Map();
        this.init();
    }

    toYMD(raw) {
        if (!raw) return '';
        let d = raw;

        if (typeof d === 'string') {
            if (d.includes('T')) d = d.split('T')[0]; 
            if (/^\d{4}-\d{2}-\d{2}$/.test(d)) return d;
            
            const parts = d.split(/[\.\/]/);
            if (parts.length === 3) {
                return `${parts[2]}-${parts[1].padStart(2, '0')}-${parts[0].padStart(2, '0')}`;
            }
        }

        if (!(d instanceof Date)) d = new Date(d);
        if (isNaN(d.getTime())) return '';

        const yyyy = d.getFullYear();
        const mm = String(d.getMonth() + 1).padStart(2, '0');
        const dd = String(d.getDate()).padStart(2, '0');
        return `${yyyy}-${mm}-${dd}`;
    }

    async init() {
        const params = new URLSearchParams(window.location.search);
        this.pdfId = params.get('pdfId');
        this.prefillRecordId = params.get('recordId');
        this.prefillQuery = params.get('q');
        this.prefillDeliveryDate = params.get('deliveryDate');

        this.matchedRecord = null;
        this.pdfData = null;
        this.currentTransactions = [];
        this.analysisResult = null;

        const searchInput = document.getElementById('manualSearchInput');
        if (searchInput) {
            searchInput.value = '';
            searchInput.removeAttribute('data-temp');
        }

        if (!this.pdfId) {
            console.error("PDF ID bulunamadı.");
            return;
        }

        const session = await authService.getCurrentSession();
        this.currentUser = session?.user || null;

        if (!this.currentUser) {
            console.error("Oturum bulunamadı, işlem durduruldu.");
            return;
        }

        this.setupEventListeners();
        if (window.EvrekaDatePicker) window.EvrekaDatePicker.refresh();
        await this.loadCountriesOnly();
        await this.loadTransactionTypes();
        await this.loadAllRecords(); 
        await this.loadData();
    }

    async loadAllRecords() {
        try {
            const recordsResult = await ipRecordsService.getRecords();
            this.allRecords = recordsResult?.data || recordsResult?.items || recordsResult || [];
        } catch (error) {
            console.error('Kayıtlar yüklenirken hata oluştu:', error);
        }
    }

    async loadCountriesOnly() {
        try {
            const { data, error } = await supabase.from('common').select('data').eq('id', 'countries').single();
            if (!error && data && data.data && data.data.list) {
                data.data.list.forEach(c => this.countryMap.set(c.code, c.name));
            }
        } catch (e) { console.error("Ülke listesi yüklenemedi:", e); }
    }

    async loadTransactionTypes() {
        try {
            const { data: txTypes, error } = await supabase.from('transaction_types').select('*');
            if (error) throw error;
            this.allTransactionTypes = txTypes || [];
        } catch (error) { 
            console.error('İşlem tipleri yüklenemedi:', error); 
        }
    }

    async extractTextFromPDF(url) {
        try {
            if (!window.pdfjsLib) {
                console.warn('PDF.js kütüphanesi bulunamadı.');
                return null;
            }

            pdfjsLib.GlobalWorkerOptions.workerSrc = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.4.120/pdf.worker.min.js';

            const loadingTask = pdfjsLib.getDocument(url);
            const pdf = await loadingTask.promise;
            let fullText = '';

            const maxPages = Math.min(pdf.numPages, 3);
            for (let i = 1; i <= maxPages; i++) {
                const page = await pdf.getPage(i);
                const textContent = await page.getTextContent();
                const pageText = textContent.items.map(item => item.str).join(' ');
                fullText += pageText + ' ';
            }

            return fullText;
        } catch (error) {
            console.error('PDF metin okuma hatası:', error);
            return null;
        }
    }

    findRegistrationDate(text) {
        if (!text) return null;
        const regex = /(\d{1,2}[\.\/]\d{1,2}[\.\/]\d{4})\s+tarihinde\s+tescil\s+edilmiştir/i;
        const match = text.match(regex);
        if (match && match[1]) return match[1]; 
        return null;
    }

    findRegistrationNumber(text) {
        if (!text) return null;
        const regex = /No\s*[:.]?\s*(\d{4}[\s\d]+)/i;
        const match = text.match(regex);
        if (match && match[1]) return match[1].trim(); 
        return null;
    }

    setupEventListeners() {
        const saveBtn = document.getElementById('saveTransactionBtn');
        if (saveBtn) {
            const newSaveBtn = saveBtn.cloneNode(true);
            saveBtn.parentNode.replaceChild(newSaveBtn, saveBtn);
            newSaveBtn.addEventListener('click', (e) => { e.preventDefault(); this.handleSave(); });
        }

        const searchInput = document.getElementById('manualSearchInput');
        if (searchInput) {
            searchInput.addEventListener('input', debounce((e) => this.handleManualSearch(e.target.value), 300));
            document.addEventListener('click', (e) => {
                const searchResults = document.getElementById('manualSearchResults');
                if (searchResults && !searchInput.contains(e.target) && !searchResults.contains(e.target)) {
                    searchResults.style.display = 'none';
                }
            });
        }

        const parentSelect = document.getElementById('parentTransactionSelect');
        if (parentSelect) parentSelect.addEventListener('change', () => this.updateChildTransactionOptions());

        const childSelect = document.getElementById('detectedType');
        const dateInput = document.getElementById('detectedDate');
        
        if (childSelect) {
            childSelect.addEventListener('change', () => {
                this.checkSpecialFields();      
                this.updateCalculatedDeadline(); 
            });
        }
        
        if (dateInput) {
            dateInput.addEventListener('change', () => {
                this._manualOfficialDeadlineDate = null;
                this.updateCalculatedDeadline(); 
            });
        }

        if (childSelect) {
            childSelect.addEventListener('change', () => {
                this._manualOfficialDeadlineDate = null;
            });
        }

        this._setupPdfDropzone('oppositionPetitionDropzone', 'oppositionPetitionFile', 'oppositionPetitionFileName');
        this._setupPdfDropzone('oppositionEpatsDropzone', 'oppositionEpatsPetitionFile', 'oppositionEpatsFileName');
        // 🔥 YENİ: 48 Tipi için Dosya Yükleme Alanı Tetikleyicisi
        this._setupPdfDropzone('proofOfUseDropzone', 'proofOfUseFile', 'proofOfUseFileName');
    }

    _setupPdfDropzone(dropzoneId, inputId, filenameLabelId) {
        const dz = document.getElementById(dropzoneId);
        const input = document.getElementById(inputId);
        const fileLabel = document.getElementById(filenameLabelId);
        if (!dz || !input) return;

        const setFilename = (name) => {
            if (fileLabel) fileLabel.textContent = name || 'Dosya seçilmedi';
        };

        dz.addEventListener('click', () => input.click());
        dz.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); input.click(); }
        });

        input.addEventListener('change', () => {
            const f = input.files && input.files[0];
            setFilename(f ? f.name : 'Dosya seçilmedi');
        });

        const prevent = (e) => { e.preventDefault(); e.stopPropagation(); };

        ['dragenter', 'dragover'].forEach(evt => dz.addEventListener(evt, (e) => { prevent(e); dz.classList.add('drag-over'); }));
        ['dragleave', 'drop'].forEach(evt => dz.addEventListener(evt, (e) => { prevent(e); dz.classList.remove('drag-over'); }));

        dz.addEventListener('drop', (e) => {
            const files = e.dataTransfer?.files;
            if (!files || !files.length) return;
            const file = files[0];
            if (files.length > 1) showNotification('Birden fazla dosya bırakıldı. İlk dosya seçildi.', 'warning');
            
            if (file.type !== 'application/pdf' && !file.name.toLowerCase().endsWith('.pdf')) {
                showNotification('Lütfen sadece PDF dosyası yükleyin.', 'error');
                return;
            }
            try {
                const dt = new DataTransfer();
                dt.items.add(file);
                input.files = dt.files;
            } catch (err) {}
            setFilename(file.name);
        });
    }

    _isTurkpatentRecord(record = this.matchedRecord) {
        if (!record) return true;
        if (this.matchedEntityType === 'suit' || record.entityType === 'suit' || record.ipType === 'suit') return true;

        const rawOrigin = String(record.origin || record.iprecordOrigin || '').toLocaleUpperCase('tr-TR').trim();
        const rawCountry = String(record.country_code || record.countryCode || record.country || '').toUpperCase().trim();

        if (!rawOrigin || rawOrigin === '-') {
            return !rawCountry || rawCountry === 'TR' || rawCountry === 'TUR' || rawCountry === 'TURKEY';
        }
        return ['TÜRKPATENT', 'TURKPATENT', 'TPE', 'TP', 'TR', 'YURTİÇİ', 'YURTICI'].includes(rawOrigin);
    }

    _parseTRorISODate(rawVal) {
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

    _calculateOperationalDueDate(officialDueDate, isNonTurkpatent = false) {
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

    _ensureDeadlineHintElement(displayInput) {
        if (!displayInput) return null;
        const formGroup = displayInput.closest('.form-group') || displayInput.parentElement;
        if (!formGroup) return null;
        let hint = document.getElementById('officialDeadlineModeHint');
        if (!hint) {
            hint = document.createElement('small');
            hint.id = 'officialDeadlineModeHint';
            hint.className = 'form-text mt-1';
            formGroup.appendChild(hint);
        }
        return hint;
    }

    _syncOfficialDeadlineEditability() {
        const displayInput = document.getElementById('calculatedDeadlineDisplay');
        if (!displayInput) return;

        const isSuit = this.matchedEntityType === 'suit';
        const isEditable = Boolean(this.matchedRecord) && !isSuit && !this._isTurkpatentRecord(this.matchedRecord);

        if (!isEditable && displayInput._flatpickr) {
            const currentVal = displayInput.value;
            displayInput._flatpickr.destroy();
            displayInput.value = currentVal;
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
                            this._renderDeadlineOperationalPreview(d, true);
                        }
                    },
                    onClose: (_selectedDates, dateStr) => {
                        const parsed = this._parseTRorISODate(dateStr);
                        if (parsed) {
                            this._manualOfficialDeadlineDate = parsed;
                            this._renderDeadlineOperationalPreview(parsed, true);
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

    _renderDeadlineOperationalPreview(officialDate, isNonTurkpatent) {
        const displayInput = document.getElementById('calculatedDeadlineDisplay');
        const hint = this._ensureDeadlineHintElement(displayInput);
        if (!hint) return;

        if (!officialDate || isNaN(officialDate.getTime())) {
            hint.innerHTML = isNonTurkpatent
                ? '<span class="text-info"><i class="fas fa-edit mr-1"></i>Yurtdışı menşeli dosya: Resmi son tarihi takvimden seçebilir veya gg.aa.yyyy olarak değiştirebilirsiniz.</span>'
                : '';
            return;
        }

        const opDate = this._calculateOperationalDueDate(officialDate, isNonTurkpatent);
        const opStr = opDate.toLocaleDateString('tr-TR', { day: '2-digit', month: '2-digit', year: 'numeric' });

        if (isNonTurkpatent) {
            hint.innerHTML = `<span class="text-primary font-weight-bold"><i class="fas fa-edit mr-1"></i>Menşe TÜRKPATENT dışı (Değiştirilebilir)</span> · <span class="text-dark">Operasyonel Son Tarih: <strong>${opStr}</strong></span>`;
        } else {
            hint.innerHTML = `<span class="text-muted">Operasyonel Son Tarih: <strong>${opStr}</strong></span>`;
        }
    }

    updateCalculatedDeadline() {
        const dateVal = document.getElementById('detectedDate')?.value;
        const typeId = document.getElementById('detectedType')?.value;
        const displayInput = document.getElementById('calculatedDeadlineDisplay');

        this._syncOfficialDeadlineEditability();
        const isNonTP = Boolean(this.matchedRecord) && !this._isTurkpatentRecord(this.matchedRecord);

        if (!typeId || !displayInput) {
            if (displayInput) {
                if (displayInput._flatpickr) displayInput._flatpickr.clear();
                displayInput.value = '';
            }
            this._renderDeadlineOperationalPreview(null, isNonTP);
            return;
        }

        if (isNonTP && this._manualOfficialDeadlineDate instanceof Date && !isNaN(this._manualOfficialDeadlineDate.getTime())) {
            const formattedManual = this._manualOfficialDeadlineDate.toLocaleDateString('tr-TR', { day: '2-digit', month: '2-digit', year: 'numeric' });
            if (displayInput._flatpickr) {
                displayInput._flatpickr.setDate(this._manualOfficialDeadlineDate, false);
            } else {
                displayInput.value = formattedManual;
            }
            this._renderDeadlineOperationalPreview(this._manualOfficialDeadlineDate, true);
            return;
        }

        if (!dateVal) {
            if (displayInput._flatpickr) displayInput._flatpickr.clear();
            displayInput.value = '';
            this._renderDeadlineOperationalPreview(null, isNonTP);
            return;
        }

        const parentTxId = document.getElementById('parentTransactionSelect')?.value || '';
        const parentTx = (this.currentTransactions || []).find(t => String(t.id) === String(parentTxId));
        const parentTypeId = String(parentTx?.transaction_type_id || parentTx?.type || '');
        const ownerType = String(this.matchedRecord?.recordOwnerType || this.matchedRecord?.record_owner_type || '').toLowerCase().trim();

        const typeObj = this.allTransactionTypes.find(t => String(t.id) === String(typeId));
        const contextualRule = (parentTypeId === '68' && ['40', '43', '100'].includes(String(typeId)))
            ? resolveTrademarkContextualTaskRule(typeObj, parentTypeId, ownerType)
            : null;

        let duePeriod = contextualRule?.duePeriod
            ?? (typeObj ? (typeObj.due_period !== undefined ? typeObj.due_period : typeObj.duePeriod) : 0);
        duePeriod = Number(duePeriod) || 0;

        if (!typeObj || duePeriod === 0) {
            if (displayInput._flatpickr) displayInput._flatpickr.clear();
            displayInput.value = isNonTP ? '' : 'Son Süre Hesaplanmaz';
            if (isNonTP) displayInput.placeholder = 'Süre girilmedi (Seçmek için tıklayın)';
            this._renderDeadlineOperationalPreview(null, isNonTP);
            return;
        }

        const deliveryDate = this._parseTRorISODate(dateVal) || new Date(dateVal);
        let officialDate = addMonthsToDate(deliveryDate, duePeriod);
        officialDate = findNextWorkingDay(officialDate, TURKEY_HOLIDAYS);

        const formatted = officialDate.toLocaleDateString('tr-TR', { day: '2-digit', month: '2-digit', year: 'numeric' });
        if (displayInput._flatpickr) {
            displayInput._flatpickr.setDate(officialDate, false);
        } else {
            displayInput.value = formatted;
        }

        this._renderDeadlineOperationalPreview(officialDate, isNonTP);
    }

    showNotificationRecoveryButton() {
        const saveButton = document.getElementById('saveTransactionBtn');
        if (!saveButton || document.getElementById('ensureEtebsNotificationTask')) return;
        const button = document.createElement('button');
        button.type = 'button';
        button.id = 'ensureEtebsNotificationTask';
        button.className = 'btn btn-outline-primary ml-2';
        button.textContent = '87 Bildirim İşini Kontrol Et / Oluştur';
        saveButton.insertAdjacentElement('afterend', button);
        button.addEventListener('click', async () => {
            button.disabled = true;
            try {
                const doc = this.pdfData;
                const [record, transaction, linkedTasks] = await Promise.all([
                    readNotificationData(supabase.from('ip_records').select('*').eq('id', doc.ip_record_id).single()),
                    readNotificationData(supabase.from('transactions').select('parent_id').eq('id', doc.created_transaction_id).single()),
                    readNotificationData(supabase.from('tasks').select('official_due_date')
                        .eq('transaction_id', doc.created_transaction_id).neq('task_type_id', '87')
                        .not('official_due_date', 'is', null)
                        .order('official_due_date').limit(1))
                ]);
                const officialDate = linkedTasks[0] ? new Date(linkedTasks[0].official_due_date) : null;
                const indexedAt = new Date(doc.indexed_at || doc.created_at || Date.now());
                const count = await createEtebsNotificationTasks({
                    doc, record, transactionId: doc.created_transaction_id, parentId: transaction.parent_id,
                    pdfUrl: doc.file_url, documentType: doc.transaction_type_id, deliveryDate: doc.teblig_tarihi,
                    deadline: fiveDayDeadline(indexedAt, officialDate).toISOString()
                });
                showNotification(count ? '87 numaralı bildirim işi hazır.' :
                    'Bu evrak için yabancı müvekkil bulunamadı.', count ? 'success' : 'warning');
            } catch (error) {
                showNotification('Bildirim işi kontrol edilemedi: ' + error.message, 'error');
            } finally {
                button.disabled = false;
            }
        });
    }

    async loadData() {
        if (window.SimpleLoadingController && typeof window.SimpleLoadingController.show === 'function') {
            window.SimpleLoadingController.show({ text: 'PDF yükleniyor', subtext: 'Belge hazırlanıyor, lütfen bekleyin...' });
        }

        try {
            const { data: docSnap, error } = await supabase.from(INCOMING_DOCS_COLLECTION).select('*').eq('id', String(this.pdfId)).single();
            if (error || !docSnap) throw new Error('PDF kaydı bulunamadı.');
            
            this.pdfData = { 
                id: docSnap.id, 
                ...docSnap,
                fileName: docSnap.file_name,
                fileUrl: docSnap.file_url,
                matchedRecordId: docSnap.ip_record_id,
                tebligTarihi: docSnap.teblig_tarihi 
            };

            if (docSnap.status === 'indexed') {
                showNotification('Bu evrak daha önce indekslenmiş.', 'warning');
                if (ETEBS_NOTIFICATION_SOURCES.has(docSnap.document_source) &&
                    docSnap.created_transaction_id && docSnap.ip_record_id) {
                    this.showNotificationRecoveryButton();
                }
            }

            if (this.pdfData.fileUrl || this.pdfData.downloadURL) {
                const pdfUrl = this.pdfData.fileUrl || this.pdfData.downloadURL;
                this.extractTextFromPDF(pdfUrl).then(text => {
                    if (text) {
                        const regNo = this.findRegistrationNumber(text);
                        if (regNo) {
                            this.extractedRegNo = regNo;
                            const regNoInput = document.getElementById('registry-registration-no');
                            if (regNoInput && regNoInput.offsetParent !== null) {
                                regNoInput.value = regNo;
                                regNoInput.dispatchEvent(new Event('input'));
                            }
                        }

                        const regDate = this.findRegistrationDate(text);
                        if (regDate) {
                            this.extractedRegDate = regDate;
                            const regDateInput = document.getElementById('registry-registration-date');
                            if (regDateInput && regDateInput.offsetParent !== null) { 
                                regDateInput.value = regDate;
                                if(regDateInput._flatpickr) regDateInput._flatpickr.setDate(regDate, true);
                                showNotification(`Tescil tarihi ve numarası belgeden okundu.`, 'info');
                            }
                        }
                    }
                });
            } 

            const dateInput = document.getElementById('detectedDate');
            if (dateInput) {
                const ymd = this.prefillDeliveryDate || this.toYMD(this.pdfData.tebligTarihi);
                if (ymd) {
                    dateInput.value = ymd;
                    if (dateInput._flatpickr) dateInput._flatpickr.setDate(ymd, true);
                } else {
                    dateInput.value = '';
                    if (dateInput._flatpickr) dateInput._flatpickr.clear();
                }
            }

            const searchInput = document.getElementById('manualSearchInput');
            if (searchInput && this.prefillQuery) {
                searchInput.value = this.prefillQuery;
                await this.handleManualSearch(this.prefillQuery);
            }

            const pdfViewerEl = document.getElementById('pdfViewer');
            if (pdfViewerEl) {
                const onLoaded = () => {
                    if (window.SimpleLoadingController && typeof window.SimpleLoadingController.show === 'function') {
                        window.SimpleLoadingController.hide();
                    }
                    pdfViewerEl.removeEventListener('load', onLoaded);
                };
                pdfViewerEl.addEventListener('load', onLoaded);

                const pdfUrl = this.pdfData.fileUrl || this.pdfData.downloadURL;
                if (pdfUrl) pdfViewerEl.src = pdfUrl;
                else {
                    if (window.SimpleLoadingController) window.SimpleLoadingController.hide();
                }
            } else {
                if (window.SimpleLoadingController) window.SimpleLoadingController.hide();
            }
     
            if (this.prefillRecordId) {
                await this.selectRecord(this.prefillRecordId);
            } else if (this.pdfData.matchedRecordId) {
                await this.selectRecord(this.pdfData.matchedRecordId);
            } else {
                this.renderHeader();
            }

        } catch (error) {
            console.error('Veri yükleme hatası:', error);
            showNotification('Veri yükleme hatası: ' + error.message, 'error');
            if (window.SimpleLoadingController) window.SimpleLoadingController.hide();
        }
    }

    async selectRecord(recordId) {
        try {
            const result = await ipRecordsService.getRecordById(recordId);
            if (result.success) {
                this.matchedRecord = result.data;

                const manualSearchInput = document.getElementById('manualSearchInput');
                if (manualSearchInput) {
                    manualSearchInput.value = this.matchedRecord.applicationNumber || this.matchedRecord.application_number || '';
                }

                let namesList = [];
                const rawApps = this.matchedRecord.applicants || this.matchedRecord.owners || [];
                
                for (const app of rawApps) {
                    if (typeof app === 'string') {
                        namesList.push(app);
                    } else if (app && typeof app === 'object') {
                        if (app.name || app.applicantName) {
                            namesList.push(app.name || app.applicantName);
                        } else if (app.id) {
                            try {
                                const { data: pData } = await supabase.from('persons').select('*').eq('id', String(app.id)).single();
                                if (pData) namesList.push(pData.name || pData.company_name || pData.details?.companyName || '-');
                            } catch (e) {}
                        }
                    }
                }
                
                this.matchedRecord.resolvedNames = namesList.length > 0 ? namesList.join(', ') : '-';
                this._manualOfficialDeadlineDate = null;
                this.renderHeader(); 
                await this.loadParentTransactions(recordId);
                this._syncOfficialDeadlineEditability();
                this.updateCalculatedDeadline();
                showNotification('Kayıt seçildi: ' + this.matchedRecord.title, 'success');

                document.dispatchEvent(new CustomEvent('record-selected', { detail: { recordId: recordId } }));
            }
        } catch (error) { console.error('Kayıt seçim hatası:', error); }
    }

    async loadParentTransactions(recordId) {
        const parentSelect = document.getElementById('parentTransactionSelect');
        const childSelect = document.getElementById('detectedType');
        if (!parentSelect) return;

        // Yeni bir kayıt seçildiğinde önceki kaydın child seçeneklerini temizle.
        // Özellikle WIPO/ARIPO aile modalında ülke kayıtları arasında geçişte
        // eski seçimin ekranda kalmasını engeller.
        if (childSelect) {
            childSelect.innerHTML = '<option value="">-- Önce Ana İşlem Seçiniz --</option>';
            childSelect.disabled = true;
        }
        
        parentSelect.innerHTML = '<option value="">Yükleniyor...</option>';
        
        try {
            const transactionsResult = await ipRecordsService.getRecordTransactions(recordId);
            this.currentTransactions = transactionsResult.success ? transactionsResult.data : [];
            
            parentSelect.innerHTML = '<option value="">-- Ana İşlem Seçiniz --</option>';
            
            if (this.currentTransactions.length === 0) {
                const opt = document.createElement('option');
                opt.textContent = "(Kayıtlı işlem geçmişi yok)";
                opt.disabled = true;
                parentSelect.appendChild(opt);
                return;
            }

            const resolveDate = (item) => {
                try {
                    if (item.transaction_date) return new Date(item.transaction_date);
                    if (item.timestamp) return new Date(item.timestamp);
                    if (item.creationDate) return new Date(item.creationDate);
                    if (item.created_at) return new Date(item.created_at);
                    if (item.createdAt) return new Date(item.createdAt);
                } catch (e) { return null; }
                return null;
            };

            const parentTransactions = this.currentTransactions
                .filter(t => {
                    const h = t.transaction_hierarchy || t.transactionHierarchy;
                    return h === 'parent' || !h;
                })
                .sort((a, b) => {
                    const dateA = resolveDate(a);
                    const dateB = resolveDate(b);
                    return (dateB ? dateB.getTime() : 0) - (dateA ? dateA.getTime() : 0); 
                });

            for (const t of parentTransactions) {
                const typeId = t.transaction_type_id || t.type;
                const typeObj = this.allTransactionTypes.find(type => String(type.id) === String(typeId));
                let label = typeObj ? (typeObj.alias || typeObj.name) : (t.description || 'İşlem');
                
                const typeIdStr = String(typeId);
                const oppOwner = t.opposition_owner || t.oppositionOwner;

                if (typeIdStr === '20' || typeIdStr === '19' || oppOwner) {
                    let opponentName = null;

                    if (oppOwner) {
                        opponentName = oppOwner;
                    } else if (t.taskId || t.triggeringTaskId || t.task_id) {
                        const targetTaskId = t.taskId || t.triggeringTaskId || t.task_id;
                        try {
                            const taskResult = await taskService.getTaskById(targetTaskId);
                            if (taskResult.success && taskResult.data) {
                                const taskOwner = taskResult.data.taskOwner || taskResult.data.task_owner;
                                const ownerId = Array.isArray(taskOwner) ? taskOwner[0] : taskOwner;
                                
                                if (ownerId) {
                                    const { data: pData } = await supabase.from('persons').select('*').eq('id', String(ownerId)).single();
                                    if (pData) opponentName = pData.name || pData.company_name || null;
                                }
                            }
                        } catch (err) {}
                    }
                    if (opponentName) label += ` [İtiraz Eden: ${opponentName}]`;
                }

                const dateObj = resolveDate(t);
                const dateStr = formatToTRDate(dateObj);
                
                const opt = document.createElement('option');
                opt.value = t.id;
                opt.textContent = `${label} (${dateStr})`;
                parentSelect.appendChild(opt);
            }

            // WIPO/ARIPO ulusal kayıtlarında çoğu zaman yalnızca tek ana işlem
            // (örn. Başvuru) vardır. Aile modalından child kayıt seçildiğinde
            // select'e kullanıcı kaynaklı bir change olayı gelmediği için
            // Evrakın Türü alanı disabled kalıyordu. Tek parent varsa mevcut
            // child-option üreticisini doğrudan çalıştır.
            if (parentTransactions.length === 1) {
                parentSelect.value = String(parentTransactions[0].id);
                this.updateChildTransactionOptions();
            }
        } catch (error) {
            console.error('Transaction yükleme hatası:', error);
            parentSelect.innerHTML = '<option value="">Hata: İşlemler yüklenemedi</option>';
        }
    }

    updateChildTransactionOptions() {
        const parentSelect = document.getElementById('parentTransactionSelect');
        const childSelect = document.getElementById('detectedType');
        const selectedParentTxId = parentSelect.value;
        
        childSelect.innerHTML = '<option value="">-- İşlem Türü Seçiniz --</option>';
        childSelect.disabled = true;
        
        if (!selectedParentTxId) return;
        
        const selectedParentTx = this.currentTransactions.find(t => String(t.id) === String(selectedParentTxId));
        const parentTypeId = selectedParentTx?.transaction_type_id || selectedParentTx?.type;
        
        const parentTypeObj = this.allTransactionTypes.find(t => String(t.id) === String(parentTypeId));
        
        if (!parentTypeObj) return;
        
        let allowedChildIds = [];
        if (Array.isArray(parentTypeObj.index_file) && parentTypeObj.index_file.length > 0) {
            allowedChildIds = parentTypeObj.index_file.map(String);
        } else if (Array.isArray(parentTypeObj.indexFile) && parentTypeObj.indexFile.length > 0) {
            allowedChildIds = parentTypeObj.indexFile.map(String);
        } else if (Array.isArray(parentTypeObj.allowed_child_types) && parentTypeObj.allowed_child_types.length > 0) {
            allowedChildIds = parentTypeObj.allowed_child_types.map(String);
        }

        const allowedChildTypes = this.allTransactionTypes
            .filter(t => allowedChildIds.includes(String(t.id)))
            .sort((a, b) => (a.order_index || a.order || 999) - (b.order_index || b.order || 999));
            
        allowedChildTypes.forEach(type => {
            const opt = document.createElement('option');
            opt.value = type.id;
            opt.textContent = type.alias || type.name;
            childSelect.appendChild(opt);
        });
        
        if (allowedChildTypes.length > 0) {
            childSelect.disabled = false;
        }
        this._syncMultiOppositionDecisionUI();
    }

    checkSpecialFields() {
        const childSelect = document.getElementById('detectedType');
        const parentSelect = document.getElementById('parentTransactionSelect');
        if (!childSelect || !parentSelect) return;

        const childTypeId = String(childSelect.value);
        const parentTxId = String(parentSelect.value);

        const oppositionSection = document.getElementById('oppositionSection');
        if (oppositionSection) {
            const isNoticeWithPetition = ['27', '99'].includes(childTypeId);
            oppositionSection.style.display = isNoticeWithPetition ? 'block' : 'none';
            const noticeHeading = document.getElementById('oppositionSectionHeading');
            if (noticeHeading) noticeHeading.innerHTML = childTypeId === '99'
                ? '<i class="fas fa-file-contract mr-1"></i> İptal Talebi Bildirimi Verileri'
                : '<i class="fas fa-gavel mr-1"></i> İtiraz Verileri';
            const noticeOwnerLabel = document.getElementById('oppositionOwnerLabel');
            if (noticeOwnerLabel) noticeOwnerLabel.textContent = childTypeId === '99' ? 'İptal Talebinde Bulunan Kişi/Kurum' : 'İtiraz Eden Kişi/Kurum';
            const noticeFileLabel = document.getElementById('oppositionPetitionLabel');
            if (noticeFileLabel) noticeFileLabel.textContent = childTypeId === '99' ? 'Karşı Taraf İptal Talebi Dilekçesi' : 'Karşı Taraf İtiraz Dilekçesi';
        }

        // 🔥 YENİ: 48 Seçilirse Formu Göster
        const proofOfUseSection = document.getElementById('proofOfUseSection');
        if (proofOfUseSection) {
            proofOfUseSection.style.display = (childTypeId === '48') ? 'block' : 'none';
        }

        this._syncMultiOppositionDecisionUI();

        const registrationSection = document.getElementById('registry-editor-section'); 
        if (registrationSection) {
            let showRegistration = false;
            
            const selectedOption = childSelect.options[childSelect.selectedIndex];
            const childText = selectedOption ? selectedOption.text.toLowerCase() : '';

            if (childTypeId === '45' || childText.includes('tescil belgesi')) {
                showRegistration = true;
            } else if (childTypeId === '40') {
                if (this.currentTransactions && parentTxId) {
                    const parentTx = this.currentTransactions.find(t => String(t.id) === parentTxId);
                    if (parentTx) {
                        const parentType = String(parentTx.transaction_type_id || parentTx.type);
                        if (parentType === '6' || parentType === '17') showRegistration = true;
                    }
                }
            }
            
            registrationSection.style.display = showRegistration ? 'block' : 'none';
            
            const savePortfolioBtn = document.getElementById('save-portfolio-btn'); 
            const indexBtn = document.getElementById('saveTransactionBtn'); 

            if (showRegistration) {
                if (this.extractedRegNo) {
                    const regNoInput = document.getElementById('registry-registration-no');
                    if (regNoInput && !regNoInput.value) {
                        regNoInput.value = this.extractedRegNo;
                        regNoInput.dispatchEvent(new Event('input'));
                    }
                }
                if (this.extractedRegDate) {
                    const regDateInput = document.getElementById('registry-registration-date');
                    if (regDateInput && !regDateInput.value) {
                        regDateInput.value = this.extractedRegDate;
                        if (regDateInput._flatpickr) regDateInput._flatpickr.setDate(this.extractedRegDate, true);
                    }
                }
                
                const statusSelect = document.getElementById('registry-status') || document.getElementById('status');
                if (statusSelect) {
                    statusSelect.value = 'registered'; 
                    if (statusSelect.selectedIndex === -1) {
                        for (let i = 0; i < statusSelect.options.length; i++) {
                            if (statusSelect.options[i].text.toLowerCase().includes('tescilli')) {
                                statusSelect.selectedIndex = i;
                                break;
                            }
                        }
                    }
                    statusSelect.dispatchEvent(new Event('change'));
                }

                if (savePortfolioBtn && indexBtn) {
                    savePortfolioBtn.style.display = 'none'; 
                    indexBtn.innerHTML = '<i class="fas fa-save mr-2"></i>Kaydet ve İndeksle';
                    indexBtn.classList.remove('btn-primary');
                    indexBtn.classList.add('btn-success');
                }
            } else {
                if (savePortfolioBtn && indexBtn) {
                    savePortfolioBtn.style.display = 'inline-block'; 
                    indexBtn.innerHTML = '<i class="fas fa-check mr-2"></i>İndeksle';
                    indexBtn.classList.remove('btn-success');
                    indexBtn.classList.add('btn-primary');
                }
            }
        }
    }


    _getOpenType20Parents() {
        if (!this.matchedRecord || !Array.isArray(this.currentTransactions)) return [];
        const ownerType = String(this.matchedRecord.recordOwnerType || this.matchedRecord.record_owner_type || 'self').toLowerCase().trim();
        if (ownerType !== 'self') return [];

        const decisionChildTypes = new Set(['50', '51', '52', '98', '21']);
        const decidedParentIds = new Set(
            this.currentTransactions
                .filter(tx => {
                    const h = String(tx.transaction_hierarchy || tx.transactionHierarchy || '').toLowerCase();
                    const tId = String(tx.transaction_type_id || tx.type || '');
                    return h === 'child' && tx.parent_id && decisionChildTypes.has(tId);
                })
                .map(tx => String(tx.parent_id))
        );

        return this.currentTransactions.filter(tx => {
            const h = String(tx.transaction_hierarchy || tx.transactionHierarchy || 'parent').toLowerCase();
            const tId = String(tx.transaction_type_id || tx.type || '');
            return (h === 'parent' || !h) && tId === '20' && !decidedParentIds.has(String(tx.id));
        });
    }

    _resolveOpponentLabelForParent(pTx, fallbackIdx = 1) {
        if (!pTx) return `İtiraz Sahibi #${fallbackIdx}`;
        const direct = pTx.opposition_owner || pTx.oppositionOwner;
        if (direct && String(direct).trim()) return String(direct).trim();

        const parentSelect = document.getElementById('parentTransactionSelect');
        if (parentSelect) {
            const opt = Array.from(parentSelect.options).find(o => String(o.value) === String(pTx.id));
            if (opt && opt.textContent) {
                const m = opt.textContent.match(/\[İtiraz Eden:\s*([^\]]+)\]/i);
                if (m && m[1]) return m[1].trim();
            }
        }
        return `İtiraz Sahibi #${fallbackIdx}`;
    }

    _updateCumulativeOutcomeVisibility() {
        const cumBox = document.getElementById('cumulativeOutcomeBox');
        const listEl = document.getElementById('multiOppositionDecisionList');
        const section = document.getElementById('multiOppositionDecisionSection');
        if (!cumBox || !listEl || !section || section.style.display === 'none') {
            if (cumBox) cumBox.style.display = 'none';
            return;
        }

        const parentSelect = document.getElementById('parentTransactionSelect');
        const childSelect = document.getElementById('detectedType');
        const primaryParentId = String(parentSelect?.value || '');
        const primaryChildVal = String(childSelect?.value || '');

        let count50 = 0;
        let count51 = 0;

        listEl.querySelectorAll('select.multi-opp-decision-select').forEach(sel => {
            const pId = String(sel.dataset.parentId || '');
            const val = pId === primaryParentId ? primaryChildVal : String(sel.value || '');
            if (val === '50') count50++;
            else if (val === '51') count51++;
        });

        // Kural: Tam kabul (50) YOKSA ve 2 veya daha fazla Kısmen Kabul (51) VARSA kümülatif akıbet belirsizdir -> sor
        const isAmbiguousMultiPartial = (count50 === 0 && count51 >= 2);
        if (isAmbiguousMultiPartial) {
            cumBox.style.display = 'block';
        } else {
            cumBox.style.display = 'none';
            document.querySelectorAll('input[name="cumulativeAppOutcome"]').forEach(r => { r.checked = false; });
        }
    }

    _syncMultiOppositionDecisionUI() {
        const section = document.getElementById('multiOppositionDecisionSection');
        const listEl = document.getElementById('multiOppositionDecisionList');
        const badgeEl = document.getElementById('multiOppCountBadge');
        const cumBox = document.getElementById('cumulativeOutcomeBox');
        if (!section || !listEl) return;

        const ownerType = String(this.matchedRecord?.recordOwnerType || this.matchedRecord?.record_owner_type || 'self').toLowerCase().trim();
        const parentSelect = document.getElementById('parentTransactionSelect');
        const childSelect = document.getElementById('detectedType');
        const selectedParentId = String(parentSelect?.value || '');
        const selectedChildType = String(childSelect?.value || '');

        const selectedParentTx = (this.currentTransactions || []).find(t => String(t.id) === selectedParentId);
        const parentTypeId = String(selectedParentTx?.transaction_type_id || selectedParentTx?.type || '');
        const isSelfPubOppDecision = ownerType === 'self' && parentTypeId === '20' && ['50', '51', '52', '98'].includes(selectedChildType);

        if (!isSelfPubOppDecision) {
            section.style.display = 'none';
            listEl.innerHTML = '';
            if (cumBox) cumBox.style.display = 'none';
            return;
        }

        const openParents = this._getOpenType20Parents();
        if (selectedParentTx && !openParents.some(p => String(p.id) === selectedParentId)) {
            openParents.unshift(selectedParentTx);
        }

        if (openParents.length <= 1) {
            section.style.display = 'none';
            listEl.innerHTML = '';
            if (cumBox) cumBox.style.display = 'none';
            return;
        }

        section.style.display = 'block';
        if (badgeEl) badgeEl.textContent = `${openParents.length} Açık İtiraz`;

        const prevSelections = new Map();
        listEl.querySelectorAll('select.multi-opp-decision-select').forEach(sel => {
            prevSelections.set(String(sel.dataset.parentId), sel.value);
        });

        const esc = (s) => String(s ?? '').replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));

        listEl.innerHTML = openParents.map((pTx, idx) => {
            const pId = String(pTx.id);
            const isPrimary = pId === selectedParentId;
            const oppOwner = this._resolveOpponentLabelForParent(pTx, idx + 1);
            const rawDate = pTx.transaction_date || pTx.timestamp || pTx.created_at;
            const dateStr = rawDate ? formatToTRDate(new Date(rawDate)) : '-';

            const currentVal = isPrimary
                ? selectedChildType
                : (prevSelections.has(pId) ? prevSelections.get(pId) : selectedChildType);

            return `
                <div class="p-2 mb-2 bg-white rounded border shadow-sm ${isPrimary ? 'border-primary' : ''}">
                    <div class="d-flex justify-content-between align-items-center mb-1">
                        <div class="small font-weight-bold text-dark text-truncate pr-2" title="${esc(oppOwner)}">
                            <i class="fas fa-user-shield ${isPrimary ? 'text-primary' : 'text-secondary'} mr-1"></i>
                            ${esc(oppOwner)}
                            ${isPrimary ? '<span class="badge badge-primary ml-1" style="font-size:0.68rem;">Seçili Ana İşlem</span>' : ''}
                        </div>
                        <small class="text-muted flex-shrink-0">${esc(dateStr)}</small>
                    </div>
                    <select class="form-control form-control-sm multi-opp-decision-select"
                            data-parent-id="${esc(pId)}"
                            data-opponent="${esc(oppOwner)}"
                            ${isPrimary ? 'disabled title="Seçili ana işlemin sonucu yukarıdaki Evrakın Türü alanından değiştirilir"' : ''}
                            style="padding: 0.3rem 0.6rem; font-size: 0.82rem; font-weight: 600;">
                        <option value="50" ${currentVal === '50' ? 'selected' : ''}>50 - Yayına İtiraz Kabul (Başvuru Tümden Ret)</option>
                        <option value="51" ${currentVal === '51' ? 'selected' : ''}>51 - Yayına İtiraz Kısmen Kabul (Kısmen Ret)</option>
                        <option value="52" ${currentVal === '52' ? 'selected' : ''}>52 - Yayına İtiraz Ret (Başvurumuz Lehine)</option>
                        <option value="98" ${currentVal === '98' ? 'selected' : ''}>98 - Konusuz Kalma Kararı</option>
                        ${!isPrimary ? `<option value="SKIP" ${currentVal === 'SKIP' ? 'selected' : ''}>— Bu Kararda Yer Almıyor (Açık Bırak) —</option>` : ''}
                    </select>
                </div>
            `;
        }).join('');

        listEl.querySelectorAll('select.multi-opp-decision-select').forEach(sel => {
            sel.addEventListener('change', () => this._updateCumulativeOutcomeVisibility());
        });

        this._updateCumulativeOutcomeVisibility();
    }

    _evaluateMultiOppositionDecisions(primaryParentTx, primaryChildTypeId) {
        const listEl = document.getElementById('multiOppositionDecisionList');
        const section = document.getElementById('multiOppositionDecisionSection');
        if (!section || section.style.display === 'none' || !listEl) return null;

        const selects = Array.from(listEl.querySelectorAll('select.multi-opp-decision-select'));
        if (selects.length <= 1) return null;

        const decisions = [];
        for (const sel of selects) {
            const pId = String(sel.dataset.parentId || '');
            const isPrimary = pId === String(primaryParentTx?.id || '');
            const val = isPrimary ? String(primaryChildTypeId) : String(sel.value || '');
            if (!pId || val === 'SKIP') continue;

            const txObj = (this.currentTransactions || []).find(t => String(t.id) === pId);
            const opponent = sel.dataset.opponent || this._resolveOpponentLabelForParent(txObj);
            decisions.push({
                parentTxId: pId,
                parentTx: txObj,
                decisionTypeId: val,
                opponentName: opponent
            });
        }

        if (decisions.length <= 1) return null;

        const count50 = decisions.filter(d => d.decisionTypeId === '50').length;
        const count51 = decisions.filter(d => d.decisionTypeId === '51').length;
        const count52 = decisions.filter(d => d.decisionTypeId === '52').length;

        let cumulativeDecisionTypeId = null;

        if (count50 >= 1) {
            // 1. Kural: En az bir tam kabul varsa başvuru tümden reddedilmiştir (50)
            cumulativeDecisionTypeId = '50';
        } else if (count51 === 1) {
            // 2. Kural: Tam kabul yok ve yalnızca 1 adet kısmen kabul varsa kümülatif sonuç kısmen kabul/kısmen rettir (51)
            cumulativeDecisionTypeId = '51';
        } else if (count51 >= 2) {
            // 3. Kural: Tam kabul yok ancak birden fazla kısmen kabul varsa kullanıcının zorunlu seçimine bak
            const checkedRadio = document.querySelector('input[name="cumulativeAppOutcome"]:checked');
            if (!checkedRadio || !['50', '51'].includes(checkedRadio.value)) {
                throw new Error('Birden fazla "Kısmen Kabul" kararı seçtiğiniz için lütfen "Başvurunun Kümülatif Akıbeti" alanından nihai durumu (Kısmen Devam veya Tümden Ret) işaretleyiniz.');
            }
            cumulativeDecisionTypeId = checkedRadio.value;
        } else if (count52 >= 1) {
            // 4. Kural: Hiç 50/51 yok ve en az bir 52 (Ret) varsa başvuru tüm sınıflarda devam eder (52)
            cumulativeDecisionTypeId = '52';
        } else {
            // Tümü 98 (Konusuz Kalma)
            cumulativeDecisionTypeId = '98';
        }

        return {
            decisions,
            cumulativeDecisionTypeId,
            isAmbiguousResolved: (count50 === 0 && count51 >= 2)
        };
    }

    async _findExistingActiveReconsiderationTask19(ipRecordId) {
        if (!ipRecordId) return null;
        try {
            const { data, error } = await supabase
                .from('tasks')
                .select('id, status, transaction_id, official_due_date, details')
                .eq('ip_record_id', String(ipRecordId))
                .eq('task_type_id', '19')
                .in('status', ['awaiting_client_approval', 'client_approval_opened', 'open', 'in-progress', 'pending'])
                .order('created_at', { ascending: false })
                .limit(1)
                .maybeSingle();
            if (error) return null;
            return data || null;
        } catch (_) {
            return null;
        }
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
            opposition_owner: txData.oppositionOwner || null,
            task_id: txData.taskId || null,
            transaction_date: txData.date || txData.timestamp || new Date().toISOString(),
            user_id: txData.userId || this.currentUser?.id, 
            user_email: txData.userEmail || this.currentUser?.email,
            user_name: txData.userName || this.currentUser?.user_metadata?.name || this.currentUser?.email,
            created_at: new Date().toISOString()
        };
        
        const { error } = await supabase.from('transactions').insert(payload);
        if (error) return { success: false, error: error.message };

        if (txData.documents && txData.documents.length > 0) {
            const docInserts = txData.documents.map(d => ({
                transaction_id: txId,
                document_name: d.name,
                document_url: d.url || d.downloadURL,
                document_type: d.type || 'application/pdf',
                document_designation: d.documentDesignation || 'Evrak',
                uploaded_at: d.uploadedAt || new Date().toISOString()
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

            const modal = $(modalEl);
            const step1 = document.getElementById('renewalModalStep1');
            const step2 = document.getElementById('renewalModalStep2');
            
            // Tarih Ayarlamaları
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
            
            // Buton Dinleyicileri
            $('#btnRenewalNo').off('click').on('click', () => { modal.modal('hide'); resolve({ shouldUpdate: false }); });
            $('#btnRenewalYes').off('click').on('click', () => { step1.style.display = 'none'; step2.style.display = 'block'; });
            $('#btnRenewalCancel').off('click').on('click', () => { modal.modal('hide'); reject(new Error("İptal")); });
            $('#btnRenewalConfirm').off('click').on('click', () => {
                const finalDate = document.getElementById('newRenewalDateInput').value;
                if (!finalDate) return Swal.fire('Hata', 'Lütfen geçerli bir tarih girin.', 'error');
                modal.modal('hide');
                resolve({ shouldUpdate: true, newDate: finalDate });
            });
            
            modal.modal('show');
        });
    }

    async handleSave() {
        if (!this.matchedRecord) { alert('Lütfen önce bir kayıt ile eşleştirin.'); return; }
        const parentTxId = document.getElementById('parentTransactionSelect').value;
        const childTypeId = document.getElementById('detectedType').value;
        const deliveryDateStr = document.getElementById('detectedDate').value;
        const notes = document.getElementById('transactionNotes').value;

        if (!parentTxId || !childTypeId || !deliveryDateStr) {
            showNotification('Lütfen tüm zorunlu alanları doldurun.', 'error');
            return;
        }

        // 🔥 ÇÖZÜM: IP Records güncellenirken "details" json'ı yerine sadece NATIVE SÜTUNLARA kayıt yapılır
        const regSection = document.getElementById('registry-editor-section');
        if (regSection && regSection.style.display !== 'none' && this.matchedRecord) {
            try {
                const regNoVal = document.getElementById('registry-registration-no')?.value;
                const regDateVal = document.getElementById('registry-registration-date')?.value;
                const statusVal = document.getElementById('registry-status')?.value || document.getElementById('status')?.value;
                const renewalDateVal = document.getElementById('registry-renewal-date')?.value; // 🔥 EKLENDİ

                const nativeUpdates = {};

                if (regNoVal) nativeUpdates.registration_number = regNoVal;
                if (regDateVal) nativeUpdates.registration_date = regDateVal;
                if (statusVal) nativeUpdates.status = statusVal;
                if (renewalDateVal) nativeUpdates.renewal_date = renewalDateVal; // 🔥 EKLENDİ

                if (Object.keys(nativeUpdates).length > 0) {
                    await supabase.from('ip_records').update(nativeUpdates).eq('id', this.matchedRecord.id);
                    showNotification('Kayıt bilgileri güncellendi.', 'success');
                }
            } catch (err) {
                console.error("Kayıt güncelleme hatası:", err);
            }
        }

        // 🔥 YENİ: Yenileme Kabul Kararı Tarih Güncelleme Araya Girişi (EPATS)
        let isRenewalAcceptance = false;
        if (String(childTypeId) === '40') {
            const extParent = this.currentTransactions.find(t => String(t.id) === String(parentTxId));
            let pType = extParent ? String(extParent.transaction_type_id || extParent.type) : null;
            if (pType === '22') isRenewalAcceptance = true;
        }

        let renewalUpdateData = { shouldUpdate: false };
        if (isRenewalAcceptance) {
            if (window.SimpleLoadingController) window.SimpleLoadingController.hide();
            try {
                // Modalı çağır ve kullanıcının seçim yapmasını bekle
                renewalUpdateData = await this._promptRenewalDateUpdate(this.matchedRecord.renewal_date || this.matchedRecord.renewalDate);
            } catch (err) {
                return; // Kullanıcı "İptal" butonuna bastı, işlemi tamamen durdur
            }
        }

        const saveBtn = document.getElementById('saveTransactionBtn');
        saveBtn.disabled = true;
        saveBtn.innerHTML = '<i class="fas fa-spinner fa-spin mr-2"></i> İşleniyor...';

        try {

            // 🔥 YENİ EKLENEN KISIM: 33 veya 34 için Type 20 Sorma Mantığı
            let overrideTaskId = null;
            const recOwnerType = this.matchedRecord.recordOwnerType || this.matchedRecord.record_owner_type;
            
            if (recOwnerType === 'third_party' && ['33', '34'].includes(String(childTypeId))) {
                console.log("🔍 [DEBUG] 1. Transactions tablosundan Type 20 aranıyor...");
                
                const { data: type20Txs, error: t20Err } = await supabase
                    .from('transactions')
                    .select('id, task_id, created_at')
                    .eq('ip_record_id', this.matchedRecord.id)
                    .eq('transaction_type_id', '20')
                    .not('task_id', 'is', null)
                    .order('created_at', { ascending: false });

                if (!t20Err && type20Txs && type20Txs.length > 0) {
                    console.log("🔍 [DEBUG] 2. Bulunan Type 20 İşlemleri:", type20Txs);
                    
                    const taskIds = type20Txs.map(t => t.task_id);
                    console.log("🔍 [DEBUG] 3. Tasks tablosunda aranacak Task ID'ler:", taskIds);

                    const { data: tasksData, error: taskErr } = await supabase
                        .from('tasks')
                        .select('id, task_owner_id')
                        .in('id', taskIds);

                    console.log("🔍 [DEBUG] 4. Tasks tablosundan dönen veri:", tasksData);

                    let personsData = [];
                    if (!taskErr && tasksData && tasksData.length > 0) {
                        const ownerIds = [...new Set(tasksData.map(t => t.task_owner_id).filter(id => id))];
                        console.log("🔍 [DEBUG] 5. Persons tablosunda aranacak task_owner_id'ler:", ownerIds);
                        
                        if (ownerIds.length > 0) {
                            const { data: pData, error: pErr } = await supabase
                                .from('persons')
                                .select('id, name')
                                .in('id', ownerIds);
                                
                            if (pData) personsData = pData;
                            console.log("🔍 [DEBUG] 6. Persons tablosundan dönen isimler:", personsData);
                            if (pErr) console.error("🔍 [DEBUG] Persons sorgu hatası:", pErr);
                        }
                    }

                    const validOptions = [];
                    for (const tx of type20Txs) {
                        const task = tasksData?.find(t => t.id === tx.task_id);
                        if (task && task.task_owner_id) {
                            const person = personsData.find(p => p.id === task.task_owner_id);
                            
                            // 🔥 Eğer persons tablosunda isim yoksa, boş çıkmasın diye ID'yi göstereceğiz.
                            const displayName = person && person.name ? person.name : `İsimsiz Müvekkil (${task.task_owner_id.substring(0,8)}...)`;
                            
                            validOptions.push({
                                task_id: tx.task_id,
                                display_name: displayName,
                                created_at: tx.created_at
                            });
                        }
                    }

                    console.log("🔍 [DEBUG] 7. Ekrana basılacak nihai Modal Listesi:", validOptions);

                    if (validOptions.length === 1) {
                        overrideTaskId = validOptions[0].task_id;
                    } else if (validOptions.length > 1) {
                        overrideTaskId = await new Promise((resolve) => {
                            const modalHtml = `
                                <div class="modal fade" id="type20SelectionModal" tabindex="-1" role="dialog" aria-hidden="true" data-backdrop="static">
                                    <div class="modal-dialog modal-dialog-centered modal-lg" role="document">
                                        <div class="modal-content border-0 shadow-lg">
                                            <div class="modal-header bg-primary text-white border-0">
                                                <h5 class="modal-title font-weight-bold"><i class="fas fa-users mr-2"></i>Müvekkil Seçimi</h5>
                                            </div>
                                            <div class="modal-body bg-light">
                                                <p class="mb-3 text-dark">Lütfen işlemi <strong>hangi müvekkil adına</strong> kaydetmek istediğinizi seçin:</p>
                                                <div class="list-group shadow-sm">
                                                    ${validOptions.map(opt => `
                                                        <button type="button" class="list-group-item list-group-item-action type20-select-btn" data-task-id="${opt.task_id}">
                                                            <div class="d-flex w-100 justify-content-between align-items-center">
                                                                <h6 class="mb-0 font-weight-bold text-primary"><i class="fas fa-user-tie mr-2"></i>${opt.display_name}</h6>
                                                                <small class="text-muted">${new Date(opt.created_at).toLocaleDateString('tr-TR')}</small>
                                                            </div>
                                                        </button>
                                                    `).join('')}
                                                </div>
                                            </div>
                                            <div class="modal-footer border-0 bg-light">
                                                <button type="button" class="btn btn-secondary" id="cancelType20Selection">İptal Et</button>
                                            </div>
                                        </div>
                                    </div>
                                </div>
                            `;
                            
                            document.body.insertAdjacentHTML('beforeend', modalHtml);
                            const modalEl = $('#type20SelectionModal');
                            modalEl.modal('show');

                            document.querySelectorAll('.type20-select-btn').forEach(btn => {
                                btn.addEventListener('click', function() {
                                    const selectedTaskId = this.getAttribute('data-task-id');
                                    modalEl.modal('hide');
                                    setTimeout(() => { modalEl.remove(); resolve(selectedTaskId); }, 300);
                                });
                            });

                            document.getElementById('cancelType20Selection').addEventListener('click', () => {
                                modalEl.modal('hide');
                                setTimeout(() => { modalEl.remove(); resolve(null); }, 300);
                            });
                        });

                        if (!overrideTaskId) {
                            saveBtn.disabled = false;
                            saveBtn.innerHTML = '<i class="fas fa-save mr-2"></i> İndekslemeyi Tamamla';
                            showNotification('İşlem iptal edildi.', 'warning');
                            return;
                        }
                    }
                }
            }

            const childTypeObj = this.allTransactionTypes.find(t => String(t.id) === String(childTypeId));
            const parentTx = this.currentTransactions.find(t => String(t.id) === String(parentTxId));
            const parentTypeObj = this.allTransactionTypes.find(t => String(t.id) === String(parentTx?.transaction_type_id || parentTx?.type));

            // Marka İptal Talebi (68) kararlarının görev sonucu, tıpkı 19/20'de olduğu gibi
            // ana işlem + self/third_party + child kombinasyonuna bağlıdır.
            // Bu üç kararın 68/self kuralları DB'de bulunmuyorsa güvenli biçimde DUR:
            // aksi halde 43'ün genel scalar'ı haksız Karara İtiraz işi oluşturabilir.
            const multiEvalResult = this._evaluateMultiOppositionDecisions(parentTx, childTypeId);

            const selectedParentTypeId = String(parentTx?.transaction_type_id || parentTx?.type || '');
            const selectedOwnerType = String(this.matchedRecord.recordOwnerType || this.matchedRecord.record_owner_type || '').toLowerCase().trim();
            const cancellationDecisionContext = selectedParentTypeId === '68' && ['40', '43', '100'].includes(String(childTypeId));
            const cancellationDecisionRule = cancellationDecisionContext
                ? resolveTrademarkContextualTaskRule(childTypeObj, selectedParentTypeId, selectedOwnerType)
                : null;
            if (cancellationDecisionContext && selectedOwnerType === 'self' && !cancellationDecisionRule) {
                throw new Error('Marka İptal Talebi kararına ait koşullu görev kuralı veritabanında bulunamadı. Önce 68/self karar kuralları SQL migrasyonunu uygulayın; indeksleme kaydedilmedi.');
            }

            // 98 ve 99 için parent-child yetkisini yalnız transaction_types belirler.
            // İşlem türü listeleri JS içinde tekrar tanımlanmaz.
            if (['98', '99'].includes(childTypeId)) {
                const allowedChildren = (Array.isArray(parentTypeObj?.index_file) && parentTypeObj.index_file.length
                    ? parentTypeObj.index_file : (Array.isArray(parentTypeObj?.allowed_child_types) ? parentTypeObj.allowed_child_types : []))
                    .map(String);
                if (!allowedChildren.includes(childTypeId)) {
                    throw new Error('Bu alt işlem seçilen ana işlem için transaction_types.index_file alanında yetkili değildir.');
                }
            }

            let newParentTxId = null;
            let oppositionFileUrl = null;
            let oppositionFileName = null;
            let oppositionEpatsFileUrl = null;
            let oppositionEpatsFileName = null;
            
            // 🔥 YENİ: 48 Tipi PDF Değişkenleri
            let proofOfUseFileUrl = null;
            let proofOfUseFileName = null;

            // 🔥 YENİ: 48 Tipi seçilmişse PDF'i Storage'a zorla yükle
            if (String(childTypeId) === '48') {
                const proofFileInput = document.getElementById('proofOfUseFile')?.files?.[0] || null;
                if (!proofFileInput) throw new Error('İşlemi tamamlamak için "Kullanım İspatı Talep Dilekçesi" yüklenmesi zorunludur.');

                const storagePath = `incoming_documents/${this.matchedRecord.id}/${Date.now()}_${proofFileInput.name.replace(/[^a-zA-Z0-9.\-_]/g, '_')}`;
                const { error: upErr } = await supabase.storage.from(STORAGE_BUCKET).upload(storagePath, proofFileInput);
                if (upErr) throw upErr;

                const { data: urlData } = supabase.storage.from(STORAGE_BUCKET).getPublicUrl(storagePath);
                proofOfUseFileUrl = urlData.publicUrl;
                proofOfUseFileName = proofFileInput.name;
            }

            if (['27', '99'].includes(String(childTypeId))) {
                const ownerInput = document.getElementById('oppositionOwnerInput').value;
                const fileInput = document.getElementById('oppositionPetitionFile').files[0];
                const epatsFileInput = document.getElementById('oppositionEpatsPetitionFile')?.files?.[0] || null;
                if (!ownerInput?.trim() || !fileInput) throw new Error(childTypeId === '99' ? 'İptal talebinde bulunan kişi/kurum ve dilekçe PDF zorunludur.' : 'İtiraz Sahibi ve PDF zorunludur.');

                const storagePath = `incoming_documents/${this.matchedRecord.id}/${Date.now()}_${fileInput.name.replace(/[^a-zA-Z0-9.\-_]/g, '_')}`;
                const { error: upErr } = await supabase.storage.from(STORAGE_BUCKET).upload(storagePath, fileInput);
                if (upErr) throw upErr;
                const { data: urlData } = supabase.storage.from(STORAGE_BUCKET).getPublicUrl(storagePath);
                oppositionFileUrl = urlData.publicUrl;
                oppositionFileName = fileInput.name;

                if (epatsFileInput) {
                    const epatsPath = `incoming_documents/${this.matchedRecord.id}/${Date.now()}_${epatsFileInput.name.replace(/[^a-zA-Z0-9.\-_]/g, '_')}`;
                    await supabase.storage.from(STORAGE_BUCKET).upload(epatsPath, epatsFileInput);
                    const { data: epatsUrlData } = supabase.storage.from(STORAGE_BUCKET).getPublicUrl(epatsPath);
                    oppositionEpatsFileUrl = epatsUrlData.publicUrl;
                    oppositionEpatsFileName = epatsFileInput.name;
                }

                // İptal talebi bildirimi (99), itiraz bildirimi (27) ile aynı
                // özel evrak akışını kullanır; ancak parent daima 68'dir.
                // Kullanıcı mevcut 68 parent'ı seçmişse mükerrer parent oluşturulmaz.
                let newParentTypeId = childTypeId === '99' ? '68' : '20';
                let newParentDesc = childTypeId === '99' ? 'Marka İptal Talebi (Otomatik)' : 'Yayına İtiraz (Otomatik)';
                const parentAlias = parentTypeObj?.alias || parentTypeObj?.name || '';
                if (childTypeId === '27' && (parentAlias.includes('İtiraz') || String(parentTypeObj?.id) === '20')) {
                    newParentTypeId = '19';
                    newParentDesc = 'Yayına İtirazın Yeniden İncelenmesi (Otomatik)';
                }

                const parentDocsToSave = [
                    {
                        name: oppositionFileName,
                        url: oppositionFileUrl,
                        documentDesignation: childTypeId === '99' ? 'İptal Talebi Dilekçesi' : 'İtiraz Dilekçesi'
                    }
                ];

                if (oppositionEpatsFileUrl) {
                    parentDocsToSave.push({
                        name: oppositionEpatsFileName,
                        url: oppositionEpatsFileUrl,
                        documentDesignation: 'EPATS Evrakı'
                    });
                }

                const newParentData = {
                    type: newParentTypeId,
                    description: newParentDesc,
                    transactionHierarchy: 'parent',
                    oppositionOwner: ownerInput,
                    documents: parentDocsToSave,
                    timestamp: new Date().toISOString()
                };
                
                if (childTypeId === '99' && String(parentTypeObj?.id) === '68') {
                    // Aynı marka iptal talebi dosyasında yeni bir 68 parent'ı açma.
                    newParentTxId = parentTxId;
                } else {
                    const newParentResult = await this._addTransaction(this.matchedRecord.id, newParentData);
                    if (!newParentResult?.success || !newParentResult.id) {
                        throw new Error('Otomatik ana işlem oluşturulamadı. Bildirim indekslenmedi.');
                    }
                    newParentTxId = newParentResult.id;
                }
            }

            // Bildirim evrakı, otomatik oluşturulan veya mevcut ilgili parent'a bağlanır.
            const finalParentId = newParentTxId || parentTxId;

            let finalPdfUrl = this.pdfData.fileUrl || this.pdfData.download_url;
            let finalPdfPath = this.pdfData.file_path || (this.pdfData.details && this.pdfData.details.file_path) || finalPdfUrl;

            if (finalPdfPath && !finalPdfPath.includes('incoming_documents/indexed/')) {
                let sourcePath = finalPdfPath;
                if (sourcePath.startsWith('http')) {
                    const splitKeyword = `/object/public/${STORAGE_BUCKET}/`;
                    if (sourcePath.includes(splitKeyword)) {
                        sourcePath = sourcePath.split(splitKeyword)[1]; 
                    }
                }
                
                const cleanName = (this.pdfData.fileName || 'evrak.pdf').replace(/[^a-zA-Z0-9.\-_]/g, '_');
                const targetPath = `incoming_documents/indexed/${this.matchedRecord.id}/${Date.now()}_${cleanName}`;
                
                const { error: moveError } = await supabase.storage.from(STORAGE_BUCKET).move(sourcePath, targetPath);
                
                if (!moveError) {
                    finalPdfPath = targetPath;
                    const { data: urlData } = supabase.storage.from(STORAGE_BUCKET).getPublicUrl(targetPath);
                    finalPdfUrl = urlData.publicUrl;
                }
            }

            // 🔥 2. ÇOKLU YAYINA İTİRAZ KARAR DAĞITIMI VE KÜMÜLATİF AKIBET MOTORU
            const selectedParentTx = this.currentTransactions.find(t => String(t.id) === String(parentTxId));
            const origParentTypeId = selectedParentTx ? (selectedParentTx.transaction_type_id || selectedParentTx.type) : null;

            const decisionLabels = {
                '50': 'İtiraz Kabul',
                '51': 'Kısmen Kabul',
                '52': 'İtiraz Ret',
                '98': 'Konusuz Kalma'
            };
            const severityOrder = { '50': 1, '51': 2, '52': 3, '98': 4 };

            let effectiveChildTypeId = String(childTypeId);
            let effectiveChildTypeObj = childTypeObj;
            let effectiveParentId = finalParentId;
            let childTransactionId = null;
            const createdMultiChildren = [];

            if (multiEvalResult && multiEvalResult.decisions.length > 1) {
                const { decisions, cumulativeDecisionTypeId } = multiEvalResult;
                effectiveChildTypeId = String(cumulativeDecisionTypeId);
                effectiveChildTypeObj = this.allTransactionTypes.find(t => String(t.id) === effectiveChildTypeId) || childTypeObj;

                const cumulativeLabel = effectiveChildTypeId === '50'
                    ? 'Başvuru Tümden Ret'
                    : (effectiveChildTypeId === '51' ? 'Kısmen Ret / Kısmen Devam' : 'Başvuru Devam Ediyor');

                const opponentsSummary = decisions
                    .map(d => `${d.opponentName}: ${decisionLabels[d.decisionTypeId] || d.decisionTypeId}`)
                    .join(' | ');
                const consolidatedNoteTag = `[Birleşik İtiraz Özeti: ${opponentsSummary}]\n[Kümülatif Akıbet: ${cumulativeLabel} (${effectiveChildTypeId})]`;

                for (const item of decisions) {
                    const itemTypeObj = this.allTransactionTypes.find(t => String(t.id) === String(item.decisionTypeId)) || childTypeObj;
                    let itemNote = notes || '';
                    itemNote += (itemNote ? '\n' : '') + `[Kaynak İşlem: 20]\n${consolidatedNoteTag}`;

                    const itemTxData = {
                        type: item.decisionTypeId,
                        transactionHierarchy: 'child',
                        parentId: item.parentTxId,
                        description: itemTypeObj?.alias || itemTypeObj?.name || 'Karar',
                        date: deliveryDateStr ? new Date(deliveryDateStr).toISOString() : new Date().toISOString(),
                        notes: itemNote,
                        documents: [{
                            name: this.pdfData.fileName || 'Resmi Yazı.pdf',
                            url: finalPdfUrl,
                            documentDesignation: 'Resmi Yazı'
                        }]
                    };

                    const itemRes = await this._addTransaction(this.matchedRecord.id, itemTxData);
                    if (!itemRes?.success || !itemRes.id) {
                        throw new Error(`İtiraz kararı kaydedilemedi (${item.opponentName}): ` + (itemRes?.error || 'Bilinmeyen hata'));
                    }
                    createdMultiChildren.push({ ...item, childTxId: itemRes.id });

                    try {
                        const { data: pRow } = await supabase.from('transactions').select('note').eq('id', item.parentTxId).maybeSingle();
                        const existingPNote = pRow?.note || '';
                        const nextPNote = existingPNote ? `${existingPNote}\n[Sonuç İşlemi: ${item.decisionTypeId}]` : `[Sonuç İşlemi: ${item.decisionTypeId}]`;
                        await supabase.from('transactions').update({ note: nextPNote }).eq('id', item.parentTxId);
                    } catch (_) {}
                }

                // Ana referans alt işlem olarak en ağır kararı taşıyan satırı seç
                const sortedCreated = [...createdMultiChildren].sort(
                    (a, b) => (severityOrder[a.decisionTypeId] || 99) - (severityOrder[b.decisionTypeId] || 99)
                );
                childTransactionId = sortedCreated[0].childTxId;
                effectiveParentId = sortedCreated[0].parentTxId;
            } else {
                let systemNote = notes || '';
                if (origParentTypeId) {
                    systemNote += systemNote ? `\n[Kaynak İşlem: ${origParentTypeId}]` : `[Kaynak İşlem: ${origParentTypeId}]`;
                }

                const transactionData = {
                    type: childTypeId,
                    transactionHierarchy: 'child',
                    parentId: finalParentId,
                    description: childTypeObj.alias || childTypeObj.name,
                    date: deliveryDateStr ? new Date(deliveryDateStr).toISOString() : new Date().toISOString(),
                    taskId: typeof overrideTaskId !== 'undefined' ? overrideTaskId : null,
                    notes: systemNote,
                    ...(childTypeId === '99' ? { oppositionOwner: document.getElementById('oppositionOwnerInput')?.value.trim() || null } : {}),
                    documents: [{
                        name: this.pdfData.fileName || 'Resmi Yazı.pdf',
                        url: finalPdfUrl,
                        documentDesignation: childTypeId === '99' ? 'İptal Talebi Bildirimi' : 'Resmi Yazı'
                    }]
                };

                if (String(childTypeId) === '48' && proofOfUseFileUrl) {
                    transactionData.documents.push({
                        name: proofOfUseFileName,
                        url: proofOfUseFileUrl,
                        documentDesignation: 'Kullanım İspatı Talep Dilekçesi'
                    });
                }

                const txResult = await this._addTransaction(this.matchedRecord.id, transactionData);
                if (!txResult?.success || !txResult.id) {
                    throw new Error('Alt işlem kaydedilemedi: ' + (txResult?.error || 'Bilinmeyen hata'));
                }
                childTransactionId = txResult.id;
            }

            // 🔥 YENİ: Kullanıcı tarihi güncellemeyi onayladıysa ana portföy kaydını güncelle
            if (renewalUpdateData.shouldUpdate && renewalUpdateData.newDate) {
                await supabase
                    .from('ip_records')
                    .update({ renewal_date: renewalUpdateData.newDate, updated_at: new Date().toISOString() })
                    .eq('id', this.matchedRecord.id);
            }

            let shouldTriggerTask = false;
            const recordType = (this.matchedRecord.recordOwnerType === 'self') ? 'Portföy' : '3. Taraf';
            const pTypeIdStr = String(parentTx?.transaction_type_id || parentTx?.type || ''); 
            const childTypeIdStr = String(effectiveChildTypeId);
            
            const taskTriggerMatrix = {
                "20": { "Portföy": ["50", "51"], "3. Taraf": ["51", "52"] },
                "19": { "Portföy": ["32", "33", "34", "35"], "3. Taraf": ["31", "32", "35", "36"] }
            };
            let skipFallback = false;

            if (taskTriggerMatrix[pTypeIdStr]) {
                const allGovernedChildren = [
                    ...(taskTriggerMatrix[pTypeIdStr]["Portföy"] || []),
                    ...(taskTriggerMatrix[pTypeIdStr]["3. Taraf"] || [])
                ];

                if (allGovernedChildren.includes(childTypeIdStr)) {
                    skipFallback = true; 
                    if (taskTriggerMatrix[pTypeIdStr][recordType] && taskTriggerMatrix[pTypeIdStr][recordType].includes(childTypeIdStr)) {
                        shouldTriggerTask = true;
                    }
                }
            }

            // DB'de parent/owner/child için eşleşen kural, eski 19/20 matrisine ve
            // genel task_triggered scalar'ına göre önceliklidir.
            // 68+self+43: suppress; 68+self+40/100: task_type_id 7.
            if (cancellationDecisionRule) {
                shouldTriggerTask = Boolean(cancellationDecisionRule.taskTypeId);
                skipFallback = true;
                console.info('[INDEXING] Marka iptal kararı görevi:', cancellationDecisionRule.ruleId,
                    cancellationDecisionRule.taskTypeId || 'suppress');
            }
            if (!shouldTriggerTask && !skipFallback) {
                if (effectiveChildTypeObj?.taskTriggered || effectiveChildTypeObj?.task_triggered) shouldTriggerTask = true;
            }

            // 🔥 YENİ: finalTaskOwnerId artık en dışarıda tanımlanıyor ki e-posta bloğu da ulaşabilsin
            let finalTaskOwnerId = null;
            let relatedPartyData = null;

            // --- MÜVEKKİL (TASK OWNER) ŞELALE STRATEJİSİ ---
            // 1. Önce Ebeveyn İşlemden (Parent Transaction) gelen eski Görevin sahibini bul
            let targetTaskId = parentTx ? (parentTx.task_id || parentTx.taskId) : null;
            
            if (!targetTaskId && parentTx && parentTx.parent_id) {
                try {
                    const { data: pTx } = await supabase.from('transactions').select('task_id').eq('id', parentTx.parent_id).maybeSingle();
                    if (pTx && pTx.task_id) targetTaskId = pTx.task_id;
                } catch(e) {}
            }

            if (targetTaskId) {
                try {
                    // 🔥 ÇÖZÜM 1: .single() yerine .maybeSingle() ile 406 hatası kökünden engellendi
                    const { data: prevTask } = await supabase.from('tasks').select('task_owner_id, details').eq('id', targetTaskId).maybeSingle();
                    if (prevTask && prevTask.task_owner_id) {
                        finalTaskOwnerId = String(prevTask.task_owner_id);
                        relatedPartyData = { id: finalTaskOwnerId, name: prevTask.details?.related_party_name || "Müvekkil" };
                    }
                } catch (e) {}
            }

            // 🔥 ÇÖZÜM 2 (Deep Fallback): Eski görev bulunamadıysa, bu IP Record'a bağlı "Sahibi olan EN SON görevi" bul. (Rakip dosyalar için %100 kesin çözümdür)
            if (!finalTaskOwnerId && this.matchedRecord && this.matchedRecord.id) {
                try {
                    const { data: fallbackTask } = await supabase
                        .from('tasks')
                        .select('task_owner_id, details')
                        .eq('ip_record_id', this.matchedRecord.id)
                        .not('task_owner_id', 'is', null)
                        .order('created_at', { ascending: false })
                        .limit(1)
                        .maybeSingle();

                    if (fallbackTask && fallbackTask.task_owner_id) {
                        finalTaskOwnerId = String(fallbackTask.task_owner_id);
                        relatedPartyData = { id: finalTaskOwnerId, name: fallbackTask.details?.related_party_name || "Müvekkil" };
                        console.log(`[INDEXING] Sahip fallback ile bulundu: ${finalTaskOwnerId}`);
                    }
                } catch (e) {}
            }

            // 3. Hala yoksa normal portföy başvuru sahiplerine bak
            if (!finalTaskOwnerId && this.matchedRecord) {
                if (this.matchedRecord.client_id) {
                    finalTaskOwnerId = String(this.matchedRecord.client_id);
                    relatedPartyData = { id: finalTaskOwnerId, name: this.matchedRecord.client?.name || 'Müvekkil' };
                } else if (this.matchedRecord.applicants && this.matchedRecord.applicants.length > 0) {
                    const app = this.matchedRecord.applicants[0];
                    const appId = app.id || app.person_id || (app.persons && app.persons.id);
                    const appName = app.name || (app.persons && app.persons.name);
                    if (appId) {
                        finalTaskOwnerId = String(appId);
                        relatedPartyData = { id: finalTaskOwnerId, name: appName || 'Başvuru Sahibi' };
                    }
                }
            }

            const triggeredAt = new Date();
            let notificationOfficialDate = null;
            if (shouldTriggerTask) {
                const deliveryDate = this._parseTRorISODate(deliveryDateStr) || new Date(deliveryDateStr);
                const isNonTP = !this._isTurkpatentRecord(this.matchedRecord);

                // Kabul (40) işlem türü yenilemede de kullanılıyor (22).
                // 68/self için DB kuralındaki iki ay esas alınır; global type 40 değişmez.
                let duePeriod = cancellationDecisionRule?.duePeriod
                    ?? Number(effectiveChildTypeObj?.duePeriod || effectiveChildTypeObj?.due_period || 0);

                let officialDueDate = addMonthsToDate(deliveryDate, duePeriod);
                officialDueDate = findNextWorkingDay(officialDueDate, TURKEY_HOLIDAYS);

                if (isNonTP) {
                    const uiInputVal = document.getElementById('calculatedDeadlineDisplay')?.value || '';
                    const userSelectedOfficial = this._manualOfficialDeadlineDate || this._parseTRorISODate(uiInputVal);
                    if (userSelectedOfficial instanceof Date && !isNaN(userSelectedOfficial.getTime())) {
                        officialDueDate = new Date(userSelectedOfficial);
                    }
                }

                notificationOfficialDate = officialDueDate;
                let taskDueDate = this._calculateOperationalDueDate(officialDueDate, isNonTP);

                let tasksToCreate = [];
                if (cancellationDecisionRule) {
                    if (cancellationDecisionRule.taskTypeId) tasksToCreate.push(cancellationDecisionRule.taskTypeId);
                } else if (effectiveChildTypeObj?.taskTriggered || effectiveChildTypeObj?.task_triggered) {
                    tasksToCreate.push(String(effectiveChildTypeObj.taskTriggered || effectiveChildTypeObj.task_triggered));
                }

                const currentChildIdStr = String(effectiveChildTypeId);
                const recOwnerType = this.matchedRecord.recordOwnerType;
                let isEligibleFor66 = false;

                // 🔥 ÇÖZÜM: Portföy / 3. Taraf durumuna göre 66'yı tetikleyecek işlemler
                if (['30', '31', '42', '43'].includes(currentChildIdStr)) {
                    isEligibleFor66 = true;
                } else if (recOwnerType === 'self' && ['7', '8', '9', '10', '32', '33', '34', '35', '50', '51'].includes(currentChildIdStr)) {
                    isEligibleFor66 = true;
                } else if (recOwnerType === 'third_party' && ['7', '8', '9', '10', '51', '52', '31', '32', '35', '36', '48'].includes(currentChildIdStr)) { // 🔥 '48' Eklendi
                    isEligibleFor66 = true;
                }

                if (finalTaskOwnerId && isEligibleFor66) {
                    try {
                        const { data: personData } = await supabase.from('persons').select('is_evaluation_required').eq('id', finalTaskOwnerId).single();
                        if (personData && personData.is_evaluation_required && !tasksToCreate.includes("66")) {
                            tasksToCreate.push("66");
                            console.log("🎯 [SİSTEM] Müvekkil için 66 nolu Değerlendirme görevi tetiklendi!");
                        }
                    } catch (e) {}
                }

                // 🔥 TEKİL 19 KORUMASI: Portföy (self) başvurumuza gelen yayına itiraz kararları sonradan ayrı ayrı girilse bile
                // açık/onay bekleyen bir 19 (Yeniden İnceleme) işi zaten varsa ikinci bir 19 ve 66 işi açma; mevcut işe bağla.
                if (this.matchedRecord.recordOwnerType === 'self' && pTypeIdStr === '20' && tasksToCreate.includes('19')) {
                    const existingTask19 = await this._findExistingActiveReconsiderationTask19(this.matchedRecord.id);
                    if (existingTask19) {
                        tasksToCreate = [];
                        const prevDetails = (existingTask19.details && typeof existingTask19.details === 'object') ? existingTask19.details : {};
                        const prevParents = Array.isArray(prevDetails.consolidated_opposition_parents) ? prevDetails.consolidated_opposition_parents : [];
                        const newlyAdded = createdMultiChildren.length > 0
                            ? createdMultiChildren.map(c => ({
                                parentTxId: c.parentTxId,
                                childTxId: c.childTxId,
                                decisionTypeId: c.decisionTypeId,
                                opponentName: c.opponentName
                            }))
                            : [{
                                parentTxId: effectiveParentId,
                                childTxId: childTransactionId,
                                decisionTypeId: effectiveChildTypeId,
                                opponentName: this._resolveOpponentLabelForParent(parentTx)
                            }];

                        const mergedMap = new Map();
                        [...prevParents, ...newlyAdded].forEach(item => {
                            if (item?.parentTxId) mergedMap.set(String(item.parentTxId), item);
                        });
                        const mergedParents = [...mergedMap.values()];
                        const adverseOpponents = mergedParents
                            .filter(x => ['50', '51'].includes(String(x.decisionTypeId)))
                            .map(x => `${x.opponentName} (${decisionLabels[x.decisionTypeId] || x.decisionTypeId})`)
                            .join(', ');

                        const nextCumulative = (prevDetails.cumulative_decision_type_id === '50' || effectiveChildTypeId === '50') ? '50' : effectiveChildTypeId;

                        await supabase.from('tasks').update({
                            details: {
                                ...prevDetails,
                                opposed_mark_owner: adverseOpponents || prevDetails.opposed_mark_owner || null,
                                cumulative_decision_type_id: nextCumulative,
                                consolidated_opposition_parents: mergedParents
                            },
                            updated_at: new Date().toISOString()
                        }).eq('id', existingTask19.id);

                        showNotification(`Bu başvuru için zaten aktif bir Yeniden İnceleme işi (#${existingTask19.id}) bulunduğu için karar mevcut işe bağlandı.`, 'info');
                    }
                }

                let ipAppNo = this.matchedRecord.applicationNumber || this.matchedRecord.application_number || "-";
                let ipTitle = this.matchedRecord.title || this.matchedRecord.mark_name || "-";
                let ipAppName = relatedPartyData ? relatedPartyData.name : "-";

                // 🔥 KUSURSUZ MANTIK: BÜLTEN VE RAKİP BİLGİSİNİ DB'DEN ÇEK
                let opposedMarkOwner = null;
                let bulletinNo = null;
                let bulletinDate = null;
                let similarityScore = this.matchedRecord?.similarityScore || this.matchedRecord?.similarity_score || null;

                if (this.matchedRecord) {
                    const isThirdParty = this.matchedRecord.recordOwnerType === 'third_party' || this.matchedRecord.record_owner_type === 'third_party';
                    
                    if (isThirdParty) {
                        const appNum = this.matchedRecord.applicationNumber || this.matchedRecord.application_number || this.matchedRecord.applicationNo || this.matchedRecord.appNo;
                        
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
                        
                        if (!opposedMarkOwner && parentTx && (parentTx.opposition_owner || parentTx.oppositionOwner)) {
                            opposedMarkOwner = parentTx.opposition_owner || parentTx.oppositionOwner;
                        }
                        if (!opposedMarkOwner && this.matchedRecord.description && this.matchedRecord.description.includes('Bülten Sahibi:')) {
                            opposedMarkOwner = this.matchedRecord.description.split('Bülten Sahibi:')[1].trim();
                        }
                    }
                }

                // 🔥 DETAYLI LOGLU VE KESİN FALLBACK MEKANİZMASI
                const isOwnerInvalid = !opposedMarkOwner || opposedMarkOwner === '-' || opposedMarkOwner === 'Bilinmeyen Sahip';
                const isBulletinInvalid = !bulletinNo || !bulletinDate;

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

                for (const tType of tasksToCreate) {
                    let taskDesc = notes || `İndeksleme işlemi ile otomatik oluşturulan görev.`;
                    let taskStatus = 'awaiting_client_approval';
                    let currentAssignedUser = { uid: SELCAN_UID, email: SELCAN_EMAIL }; 

                    if (String(tType) === "66") {
                        taskDesc = "Müvekkil değerlendirme ayarı açık olduğu için ek olarak tetiklendi.";
                        taskStatus = 'open'; 
                        try {
                            const { data: assignmentRule } = await supabase
                                .from('task_assignments')
                                .select('assignment_type, assignee_ids')
                                .eq('id', '66')
                                .maybeSingle();

                            if (assignmentRule?.assignment_type === 'portfolio_manager') {
                                // Nihai kişi task_owner_id üzerinden DB trigger tarafından belirlenecek.
                                currentAssignedUser = { uid: null, email: null };
                            } else if (assignmentRule?.assignee_ids?.length > 0) {
                                const targetUid = assignmentRule.assignee_ids[0]; 
                                const { data: userData } = await supabase.from('users').select('email').eq('id', targetUid).maybeSingle();
                                currentAssignedUser = { uid: targetUid, email: userData ? userData.email : 'bilinmiyor@evreka.com' };
                            }
                        } catch (err) {
                            console.warn('66 nolu görev için atama kuralı okunamadı:', err);
                        }
                    }

                    // 66 - İtiraz/Dava Değerlendirme görevi için özel son tarih kuralı:
                    // Tetiklenme anı + 5 takvim günü; ancak normal resmi son tarihi hiçbir zaman geçemez.
                    const taskCreatedAt = new Date();
                    let taskOfficialDueDate = new Date(officialDueDate);
                    let taskOperationalDueDate = new Date(taskDueDate);

                    if (String(tType) === "66") {
                        const evaluationDeadline = fiveDayDeadline(triggeredAt, officialDueDate);

                        // 66 tipli işte operasyonel ve resmi son tarih aynıdır.
                        taskOfficialDueDate = new Date(evaluationDeadline);
                        taskOperationalDueDate = new Date(evaluationDeadline);
                    }

                    const multiAdverseOpponents = createdMultiChildren.length > 1
                        ? createdMultiChildren
                            .filter(c => ['50', '51'].includes(String(c.decisionTypeId)))
                            .map(c => `${c.opponentName} (${decisionLabels[c.decisionTypeId] || c.decisionTypeId})`)
                            .join(', ')
                        : null;

                    if (createdMultiChildren.length > 1 && String(tType) === '19') {
                        const allMultiSummary = createdMultiChildren
                            .map(c => `${c.opponentName}: ${decisionLabels[c.decisionTypeId] || c.decisionTypeId}`)
                            .join(' | ');
                        taskDesc = `${taskDesc ? taskDesc + ' — ' : ''}Birleşik Yayına İtiraz Kararı (${allMultiSummary})`;
                    }

                    const taskData = {
                        title: `${effectiveChildTypeObj?.alias || effectiveChildTypeObj?.name || childTypeObj.alias || childTypeObj.name} - ${this.matchedRecord.title || this.matchedRecord.brand_name || ipTitle}`,
                        description: taskDesc,
                        task_type_id: String(tType), 
                        ip_record_id: this.matchedRecord.id,
                        transaction_id: childTransactionId,
                        task_owner_id: finalTaskOwnerId,
                        assigned_to: currentAssignedUser.uid,
                        status: taskStatus,
                        priority: 'medium',
                        details: {
                            assigned_to_email: currentAssignedUser.email,
                            ...(String(tType) === "66" && currentAssignedUser.uid === null ? { assignment_mode: 'portfolio_manager' } : {}),
                            bulletin_no: bulletinNo ? String(bulletinNo) : null,
                            bulletin_date: bulletinDate ? String(bulletinDate) : null,
                            similarity_score: similarityScore,
                            opposed_mark_owner: multiAdverseOpponents || opposedMarkOwner,
                            statusBeforeEpatsUpload: "open",
                            triggering_transaction_type: String(effectiveChildTypeId),
                            ...(createdMultiChildren.length > 1 ? {
                                cumulative_decision_type_id: String(effectiveChildTypeId),
                                consolidated_opposition_parents: createdMultiChildren.map(c => ({
                                    parentTxId: c.parentTxId,
                                    childTxId: c.childTxId,
                                    decisionTypeId: c.decisionTypeId,
                                    opponentName: c.opponentName
                                }))
                            } : {}),
                            target_accrual_id: null,
                            epatsDocumentNo: null,
                            epatsDocumentDate: null,
                            history: [{ action: 'İndeksleme işlemi ile otomatik oluşturuldu.', timestamp: taskCreatedAt.toISOString(), userEmail: this.currentUser.email }]
                        },
                        official_due_date: taskOfficialDueDate.toISOString(),
                        operational_due_date: taskOperationalDueDate.toISOString(),
                        created_at: taskCreatedAt.toISOString(),
                        updated_at: taskCreatedAt.toISOString()
                    };

                    if (taskData.details.similarity_score === null) delete taskData.details.similarity_score;

                    const taskResult = await taskService.createTask(taskData);
                    
                    if (taskResult.success) {
                        const createdTaskId = taskResult.data?.id || taskResult.id;
                        
                        if (String(tType) !== "66" && createdTaskId) {
                            await supabase.from('transactions').update({ task_id: String(createdTaskId) }).eq('id', childTransactionId);

                            const triggeredTypeObj = this.allTransactionTypes.find(t => String(t.id) === String(tType));
                            const triggeredTypeName = triggeredTypeObj ? (triggeredTypeObj.alias || triggeredTypeObj.name) : 'Otomatik İşlem';
                            const targetHierarchy = triggeredTypeObj?.hierarchy || 'child'; 

                            const triggeredTransactionData = {
                                type: tType,
                                description: `${triggeredTypeName} (Otomatik)`,
                                transactionHierarchy: targetHierarchy,
                                taskId: createdTaskId ? String(createdTaskId) : null,
                                timestamp: new Date().toISOString()
                            };
                            if (targetHierarchy === 'child') triggeredTransactionData.parentId = finalParentId;
                            
                            await this._addTransaction(this.matchedRecord.id, triggeredTransactionData);
                        }
                    } else if (childTypeId === '99' && String(tType) === '39') {
                        throw new Error('İptal Talebi Bildirimi kaydedildi, ancak 39 – Kullanım İspatı görevi oluşturulamadı. Kayıtları kontrol edin: ' + (taskResult.error?.message || taskResult.error || 'Bilinmeyen hata'));
                    }
                }
            }

            if (createdMultiChildren.length === 0 && finalParentId && childTypeId) {
                try {
                    const { data: pTx } = await supabase.from('transactions').select('note').eq('id', finalParentId).single();
                    const existingNote = pTx?.note || '';
                    const newNote = existingNote ? `${existingNote}\n[Sonuç İşlemi: ${childTypeId}]` : `[Sonuç İşlemi: ${childTypeId}]`;
                    await supabase.from('transactions').update({ note: newNote }).eq('id', finalParentId);
                } catch (err) {}
            }

            await createEtebsNotificationTasks({
                doc: this.pdfData, record: this.matchedRecord, transactionId: childTransactionId,
                parentId: effectiveParentId, pdfUrl: finalPdfUrl, documentType: effectiveChildTypeId,
                deliveryDate: new Date(deliveryDateStr).toISOString(),
                deadline: fiveDayDeadline(triggeredAt, notificationOfficialDate).toISOString()
            });

            const { error: indexedSaveError } = await supabase.from(INCOMING_DOCS_COLLECTION).update({
                status: 'indexed',
                file_url: finalPdfUrl, 
                file_path: finalPdfPath, 
                indexed_at: new Date().toISOString(),
                created_transaction_id: childTransactionId,
                ip_record_id: this.matchedRecord.id,
                transaction_type_id: effectiveChildTypeId,
                teblig_tarihi: deliveryDateStr ? new Date(deliveryDateStr).toISOString() : new Date().toISOString()
            }).eq('id', String(this.pdfId));
            if (indexedSaveError) {
                throw new Error('ETEBS evrakı indekslenemedi: ' + indexedSaveError.message);
            }

            // 🔥 ÇÖZÜM: Manuel mail tetikleme kodları tamamen SİLİNDİ!
            // Artık statü 'indexed' olduğu için Supabase Trigger devreye girip her şeyi arka planda (tek merkezden) halledecek.
            
            showNotification('İşlem başarıyla tamamlandı ve arka planda bildirim kuyruğuna alındı!', 'success');
            setTimeout(() => window.location.href = 'bulk-indexing-page.html', 1500);

        } catch (error) {
            console.error('Kaydetme hatası:', error);
            showNotification('Hata: ' + error.message, 'error');
            saveBtn.disabled = false;
        }
    }

    renderHeader() {
        if (document.getElementById('fileNameDisplay')) {
            document.getElementById('fileNameDisplay').textContent = this.pdfData?.fileName || 'Dosya yükleniyor...';
        }
        
        const matchInfoEl = document.getElementById('matchInfoDisplay');
        if (!matchInfoEl) return;

        if (this.matchedRecord) {
            // 🔥 ÇÖZÜM: Var olan yerel resminiz (tp-icon.png) kullanıldı
            const imgUrl = this.matchedRecord.brandImageUrl || this.matchedRecord.trademarkImage || this.matchedRecord.publicImageUrl || './tp-icon.png';
            const applicantNames = this.matchedRecord.resolvedNames || '-';

            matchInfoEl.innerHTML = `
                <div class="d-flex align-items-center">
                    <div class="mr-3 border rounded bg-white p-1 shadow-sm" style="width: 70px; height: 70px; overflow: hidden;">
                        <img src="${imgUrl}" class="img-fluid w-100 h-100" style="object-fit: contain;" onerror="this.onerror=null; this.src='./tp-icon.png';">
                    </div>
                    <div class="flex-grow-1 overflow-hidden">
                        <h6 class="mb-1 text-primary font-weight-bold text-truncate" title="${this.matchedRecord.title}">
                            ${this.matchedRecord.title}
                        </h6>
                        <div class="d-flex small text-dark mb-1">
                            <span class="mr-3"><strong>No:</strong> ${this.matchedRecord.applicationNumber || '-'}</span>
                        </div>
                        <div class="small text-muted text-truncate" title="${applicantNames}">
                            <i class="fas fa-user-tie mr-1"></i>${applicantNames}
                        </div>
                    </div>
                    <div class="ml-2">
                        <span class="badge badge-success badge-pill px-3 py-2"><i class="fas fa-check mr-1"></i>Bağlandı</span>
                    </div>
                </div>`;
        } else {
            matchInfoEl.innerHTML = `
                <div class="d-flex align-items-center justify-content-center h-100 py-3">
                    <div class="text-warning font-weight-bold"><i class="fas fa-exclamation-circle mr-2"></i>Eşleşen Kayıt Bulunmuyor</div>
                </div>`;
        }
    }

    async handleManualSearch(query) {
        const container = document.getElementById('manualSearchResults');
        if (!query || query.length < 3) { container.style.display = 'none'; return; }
        
        const lowerQuery = query.toLowerCase();
        
        const filteredData = this.allRecords.filter(r => {
            const title = (r.title || r.markName || r.brand_name || '').toLowerCase();
            const appNo = String(r.applicationNumber || r.application_number || r.wipo_ir || r.aripo_ir || '').toLowerCase();
            return title.includes(lowerQuery) || appNo.includes(lowerQuery);
        }).slice(0, 15);
            
        if (filteredData.length === 0) {
            container.innerHTML = '<div class="p-2 text-muted italic">Sonuç bulunamadı.</div>';
            container.style.display = 'block';
            return;
        }

        container.innerHTML = filteredData.map(r => {
            const countryName = this.countryMap.get(r.country_code || r.country) || r.country_code || r.country || '-';
            const detailText = `${r.applicationNumber || r.application_number || r.wipo_ir || '-'} • ${r.origin || 'WIPO'} • ${countryName}`;
            
            return `
                <div class="search-result-item p-2 border-bottom" style="cursor:pointer" data-id="${r.id}">
                    <div class="font-weight-bold text-primary" style="font-size:0.9rem;">${r.title || r.markName || r.brand_name || '(İsimsiz)'}</div>
                    <div class="small text-muted" style="font-size:0.75rem;">${detailText}</div>
                </div>`;
        }).join('');
            
        container.querySelectorAll('.search-result-item').forEach(el => {
            el.onclick = () => {
                const selected = filteredData.find(rec => rec.id === el.dataset.id);
                if (selected) this.selectRecordWithHierarchy(selected);
                container.style.display = 'none';
            };
        });
        container.style.display = 'block';
    }

    // 🔥 ÇÖZÜM: WIPO alt kayıtlarını (children) ararken eski details objesi yerine native sütunlara bakar
    async selectRecordWithHierarchy(record) {
        if (!record) return;

        const origin = (record.origin || '').toUpperCase();
        const hierarchy = (record.transactionHierarchy || record.transaction_hierarchy || 'parent').toLowerCase();
        const isInternational = ['WIPO', 'ARIPO', 'WO', 'AP'].some(o => origin.includes(o));
        const isParent = hierarchy === 'parent';

        if (isInternational && isParent) {
            if (window.SimpleLoadingController) window.SimpleLoadingController.show({ text: 'Alt dosyalar ve ulusal kayıtlar aranıyor...' });
            
            try {
                const parentId = record.id;
                const parentIR = String(record.internationalRegNumber || record.wipo_ir || record.aripo_ir || '').replace(/\D/g, '');
                
                const { data: childrenData } = await supabase.from('ip_records')
                                        .select(`
                                            *,
                                            details:ip_record_trademark_details(brand_name)
                                        `)
                                        .eq('transaction_hierarchy', 'child');

                const children = (childrenData || []).filter(child => {
                    const childIR = String(child.wipo_ir || child.aripo_ir || '').replace(/\D/g, '');
                    return (child.parent_id === parentId) || (parentIR !== "" && childIR === parentIR);
                });

                if (window.SimpleLoadingController) window.SimpleLoadingController.hide();

                if (children.length > 0) {
                    this._openWipoSelectionModal(record, children);
                    return;
                }
            } catch (err) {
                if (window.SimpleLoadingController) window.SimpleLoadingController.hide();
            }
        }
        await this.selectRecord(record.id);
    }

    _openWipoSelectionModal(parent, children) {
        const listEl = document.getElementById('wipoSelectionList');
        if (!listEl) return;

        listEl.innerHTML = '';
        [parent, ...children].forEach(rec => {
            const isParent = rec.id === parent.id;
            
            const country = isParent ? 'Uluslararası' : (this.countryMap.get(rec.country_code) || rec.country_code || '-');
            const originStr = rec.origin || '-';
            
            // Marka adı join edilmiş tablodan (details) gelebilir veya mevcut recordda olabilir
            const titleStr = rec.brand_name || rec.title || (rec.details && rec.details.brand_name) || '(İsimsiz)';
            const irStr = rec.wipo_ir || rec.aripo_ir || '-';
            
            const item = document.createElement('button');
            item.className = "list-group-item list-group-item-action d-flex justify-content-between align-items-center mb-2 border rounded shadow-sm";
            item.innerHTML = `
                <div class="d-flex align-items-center">
                    <i class="fas ${isParent ? 'fa-globe-americas text-primary' : 'fa-flag text-danger'} fa-lg mr-3"></i>
                    <div>
                        <div class="font-weight-bold">${titleStr}</div>
                        <div class="small text-muted">${irStr} • ${originStr} • ${country}</div>
                    </div>
                </div>
                <span class="badge ${isParent ? 'badge-primary' : 'badge-light border'} px-2 py-1">${isParent ? 'ANA KAYIT' : 'ULUSAL'}</span>
            `;
            item.onclick = () => {
                this.selectRecord(rec.id);
                if (typeof $ !== 'undefined') $('#wipoSelectionModal').modal('hide');
            };
            listEl.appendChild(item);
        });
        if (typeof $ !== 'undefined') $('#wipoSelectionModal').modal('show');
    }
}

export async function resolveApprovalStateAssignee() { return { uid: null, email: null }; }

document.addEventListener('DOMContentLoaded', () => { new DocumentReviewManager(); });

