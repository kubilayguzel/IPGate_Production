// public/js/accrual-management/AccrualDataManager.js

import { 
    authService, taskService, personService, 
    transactionTypeService, supabase, ipRecordsService, accrualService
} from '../../supabase-config.js';

const generateUUID = () => crypto.randomUUID ? crypto.randomUUID() : 'id-' + Math.random().toString(36).substr(2, 16);

export class AccrualDataManager {
    constructor() {
        this.allAccruals = [];
        this.allTasks = {};         
        this.allIpRecords = [];     
        this.ipRecordsMap = {};     
        this.allPersons = [];
        this.allUsers = [];
        this.allTransactionTypes = [];
        this.processedData = [];
        this.allInvoices = [];
        this.accrualInvoicesLinks = []; // 🔥 YENİ: Köprü tablosu verileri
    }

    async fetchAllData() {
        try {
            const accPromise = supabase.from('accruals').select('*, accrual_documents(*), accrual_items(*)').limit(10000).order('created_at', { ascending: false });
            const invPromise = supabase.from('invoices').select('*').limit(5000).order('created_at', { ascending: false });
            // 🔥 ÇÖZÜM 1: Artık yeni kurduğumuz köprü tablosunu (accrual_invoices) çekiyoruz!
            const linksPromise = supabase.from('accrual_invoices').select('*').limit(50000); 
            
            const [accRes, invRes, linksRes, usersRes, typesRes, personsRes] = await Promise.all([
                accPromise,
                invPromise,
                linksPromise,
                taskService.getAllUsers(),
                transactionTypeService.getTransactionTypes(),
                personService.getPersons() 
            ]);

            this.allPersons = personsRes?.success ? (personsRes.data || []) : [];
            this.allUsers = usersRes?.success ? (usersRes.data || []) : [];
            this.allTransactionTypes = typesRes?.success ? (typesRes.data || []).map(t => ({
                ...t, ipType: t.ip_type || t.details?.ipType || t.ipType,
                isTopLevelSelectable: t.is_top_level_selectable ?? t.details?.isTopLevelSelectable ?? t.isTopLevelSelectable
            })) : [];
            
            this.accrualInvoicesLinks = linksRes?.data || []; // 🔥 Köprü verileri hafızaya alındı

            const getPersonName = (id) => {
                if (!id) return null;
                const p = this.allPersons.find(x => x.id === id);
                return p ? p.name : null;
            };

            this.allAccruals = accRes.data ? accRes.data.map(row => {
                const d = row.details || {};
                return {
                    ...d,
                    id: String(row.id),
                    taskId: row.task_id || d.taskId,
                    taskTitle: row.task_title || d.taskTitle,
                    type: row.accrual_type || row.type || d.type,
                    department: row.department || 'EVREKA',
                    status: row.status || d.status,
                    createdAt: row.created_at ? new Date(row.created_at) : new Date(0),
                    updatedAt: row.updated_at || d.updatedAt,
                    isForeignTransaction: row.is_foreign_transaction ?? d.isForeignTransaction ?? false,
                    foreignStatus: row.foreign_status || 'unpaid', 
                    tpeInvoiceNo: row.tpe_invoice_no || d.tpeInvoiceNo,
                    evrekaInvoiceNo: row.evreka_invoice_no || d.evrekaInvoiceNo,
                    orderCode: row.order_code || d.orderCode || null,
                    description: row.description || d.description || '', 
                    invoiceDescription: row.invoice_description || d.invoice_description || '', 
                    items: row.accrual_items || d.items || [],
                    sentToAdvisor: row.sent_to_advisor || false,
                    advisorSentAt: row.advisor_sent_at || null,
                    subject: row.subject || d.subject || '',
                    requiresInvoice: row.requires_invoice ?? true,
                    singleItemInvoice: row.single_item_invoice === true,
                    singleItemInvoiceAmount: row.single_item_invoice_amount,
                    singleItemInvoiceCurrency: row.single_item_invoice_currency || 'TRY',
                    singleItemInvoiceTryAmount: row.single_item_invoice_try_amount ?? null,
                    singleItemInvoiceRates: row.single_item_invoice_rates || null,
                    singleItemInvoiceRateDate: row.single_item_invoice_rate_date || null,
                    // 🔥 ESKİ 'invoiceId' VE 'invoiceId2' ALANLARI SİLİNDİ, BUNLARIN YERİNE KÖPRÜ TABLOSU KULLANILACAK

                    files: [
                        ...(row.files || d.files || []),
                        ...(row.accrual_documents ? row.accrual_documents.map(doc => ({
                            id: doc.id, name: doc.document_name, url: doc.document_url, type: doc.document_type
                        })) : [])
                    ],
                    
                    officialFee: { amount: row.official_fee_amount || 0, currency: row.official_fee_currency || 'TRY' },
                    serviceFee: { amount: row.service_fee_amount || 0, currency: row.service_fee_currency || 'TRY' },
                    totalAmount: Array.isArray(row.total_amount) ? row.total_amount : (d.totalAmount || []),
                    remainingAmount: Array.isArray(row.remaining_amount) ? row.remaining_amount : (d.remainingAmount || []),
                    foreignTotalAmount: Array.isArray(row.foreign_total_amount) ? row.foreign_total_amount : [],
                    foreignRemainingAmount: Array.isArray(row.foreign_remaining_amount) ? row.foreign_remaining_amount : [],
                    vatRate: row.vat_rate || d.vatRate || 20,
                    applyVatToOfficialFee: row.apply_vat_to_official_fee ?? d.applyVatToOfficialFee ?? false,
                    paymentDate: row.payment_date || d.paymentDate || null,
                    foreignPaymentDate: row.foreign_payment_date || null, 
                    tpInvoiceParty: row.tp_invoice_party_id ? { id: row.tp_invoice_party_id, name: getPersonName(row.tp_invoice_party_id) } : d.tpInvoiceParty,
                    serviceInvoiceParty: row.service_invoice_party_id ? { id: row.service_invoice_party_id, name: getPersonName(row.service_invoice_party_id) } : d.serviceInvoiceParty,
                    linkedInvoices: [] // Yeni köprü eşleştirmesi için boş alan
                };
            }) : [];

            await this._fetchTasksInBatches();
            await this._fetchIpRecordsInBatches();

            // 🔥 ÇÖZÜM 2: Faturaları tahakkuklarla YENİ KÖPRÜ TABLOSU üzerinden bağlıyoruz
            this.allInvoices = invRes.data ? invRes.data.map(row => {
                const myAccrualIds = this.accrualInvoicesLinks
                    .filter(l => String(l.invoice_id) === String(row.id))
                    .map(l => String(l.accrual_id));

                return {
                    id: String(row.id),
                    kolaybiInvoiceId: row.kolaybi_invoice_id,
                    invoiceNo: row.invoice_no || '-',
                    invoiceDate: row.invoice_date || null,
                    kolaybiStatus: row.kolaybi_status || null, 
                    kolaybiUuid: row.kolaybi_uuid || null, 
                    status: row.status || 'draft',
                    totalAmount: row.total_amount || 0,
                    currency: row.currency || 'TRY',
                    clientId: row.client_id,
                    clientName: getPersonName(row.client_id) || 'Bilinmiyor',
                    createdAt: row.created_at ? new Date(row.created_at) : new Date(0),
                    
                    accruals: this.allAccruals
                        .filter(a => myAccrualIds.includes(String(a.id)))
                        .map(a => ({ ...a, task_title: a.taskTitle, total_amount: a.totalAmount }))
                };
            }) : [];

            // 🔥 ÇÖZÜM 3: Tahakkuklara bağlı olan fatura numaralarını yazdırıyoruz
            this.allAccruals.forEach(acc => {
                const myInvoiceIds = this.accrualInvoicesLinks
                    .filter(l => String(l.accrual_id) === String(acc.id))
                    .map(l => String(l.invoice_id));

                acc.linkedInvoices = this.allInvoices.filter(inv => myInvoiceIds.includes(String(inv.id)));

                if (acc.linkedInvoices.length > 0) {
                    const nos = acc.linkedInvoices.map(inv => {
                        return (inv.invoiceNo && inv.invoiceNo !== '-') ? inv.invoiceNo : null;
                    }).filter(Boolean); 

                    if (nos.length > 0) {
                        acc.evrekaInvoiceNo = nos.join(', '); 
                    }
                }
            });

            this._buildSearchStrings();
            this.processedData = [...this.allAccruals];
            return true;
        } catch (error) {
            console.error("❌ Veri yükleme hatası:", error);
            throw error;
        }
    }

    async _fetchTasksInBatches() {
        const rawIds = this.allAccruals.map(a => a.taskId);
        const validIds = [...new Set(rawIds.filter(id => id && id !== 'null' && id !== 'undefined'))];
        this.allTasks = {};

        if (validIds.length === 0) return;

        // Tahakkuk listesinde görev + portföy bilgisini tek kaynaktan çöz.
        // v_tasks_dashboard, tasks.ip_record_id üzerinden başvuru no ve marka adını
        // zaten iprecordApplicationNo / iprecordTitle olarak zenginleştiriyor.
        const { data, error } = await supabase
            .from('v_tasks_dashboard')
            .select('*')
            .in('id', validIds);
        if (error) throw new Error("Görev görünümü çekilemedi: " + error.message);

        const parseDetails = (row) => {
            let d = row?.details || {};
            if (typeof d === 'string') { try { d = JSON.parse(d); } catch(e) { d = {}; } }
            return d && typeof d === 'object' ? d : {};
        };

        const getParentTaskId = (row) => {
            const d = parseDetails(row);
            const nestedDetails = d.details && typeof d.details === 'object' ? d.details : {};
            return d.parent_task_id || d.relatedTaskId || nestedDetails.parent_task_id || nestedDetails.relatedTaskId || null;
        };

        // Eski tahakkuklarda task_id bazen Tahakkuk Oluşturma alt görevine bağlı olabilir.
        // Parent desteğini koruyoruz; parent kayıtlarını da aynı view üzerinden çözüyoruz.
        const taskRows = new Map((data || []).map(row => [String(row.id), row]));
        const missingParentIds = [...new Set(
            (data || [])
                .map(row => getParentTaskId(row))
                .filter(id => id && !taskRows.has(String(id)))
                .map(String)
        )];

        if (missingParentIds.length > 0) {
            const { data: parentRows, error: parentError } = await supabase
                .from('v_tasks_dashboard')
                .select('*')
                .in('id', missingParentIds);
            if (parentError) throw new Error("Parent görev görünümü çekilemedi: " + parentError.message);
            (parentRows || []).forEach(row => taskRows.set(String(row.id), row));
        }

        (data || []).forEach(row => {
            const d = parseDetails(row);
            const nestedDetails = d.details && typeof d.details === 'object' ? d.details : {};
            const parentTaskId = getParentTaskId(row);
            const parentRow = parentTaskId ? taskRows.get(String(parentTaskId)) : null;
            const parentDetails = parseDetails(parentRow);
            const parentNestedDetails = parentDetails.details && typeof parentDetails.details === 'object' ? parentDetails.details : {};

            let epats = d.epatsDocument || nestedDetails.epatsDocument || null;
            if (typeof epats === 'string') { try { epats = JSON.parse(epats); } catch(e) {} }

            this.allTasks[String(row.id)] = {
                id: String(row.id),
                title: String(row.title || d.title || 'İsimsiz İş'),
                taskType: String(row.task_type_id || row.task_type || d.taskType || ''),
                relatedIpRecordId: row.ip_record_id
                    ? String(row.ip_record_id)
                    : (parentRow?.ip_record_id ? String(parentRow.ip_record_id) : null),
                iprecordApplicationNo:
                    row.iprecordApplicationNo || row.iprecord_application_no ||
                    d.iprecordApplicationNo || d.iprecord_application_no || d.applicationNo || d.application_number || d.target_app_no ||
                    nestedDetails.iprecordApplicationNo || nestedDetails.iprecord_application_no ||
                    parentRow?.iprecordApplicationNo || parentRow?.iprecord_application_no ||
                    parentDetails.iprecordApplicationNo || parentDetails.iprecord_application_no || parentDetails.applicationNo || parentDetails.application_number || parentDetails.target_app_no ||
                    parentNestedDetails.iprecordApplicationNo || parentNestedDetails.iprecord_application_no || null,
                iprecordTitle:
                    row.iprecordTitle || row.iprecord_title ||
                    d.iprecordTitle || d.iprecord_title || d.relatedIpRecordTitle || d.brand_name || d.markName ||
                    nestedDetails.iprecordTitle || nestedDetails.iprecord_title ||
                    parentRow?.iprecordTitle || parentRow?.iprecord_title ||
                    parentDetails.iprecordTitle || parentDetails.iprecord_title || parentDetails.relatedIpRecordTitle || parentDetails.brand_name || parentDetails.markName ||
                    parentNestedDetails.iprecordTitle || parentNestedDetails.iprecord_title || null,
                assignedTo_uid: row.assigned_to ? String(row.assigned_to) : null,
                epatsDocument: epats
            };
        });
    }

    async _fetchIpRecordsInBatches() {
        const rawIds = Object.values(this.allTasks).map(t => t.relatedIpRecordId);
        const validIds = [...new Set(rawIds.filter(id => id && id !== 'null' && id !== 'undefined'))];
        this.allIpRecords = [];
        this.ipRecordsMap = {};

        if (validIds.length === 0) return;

        const [ipRes, suitRes] = await Promise.all([
            supabase.from('ip_records').select('*, ip_record_trademark_details(*)').in('id', validIds),
            supabase.from('suits').select('*').in('id', validIds)
        ]);

        const mapRecords = (rows, type) => {
            if (!rows) return;
            rows.forEach(row => {
                // 🔥 YENİ KOD: Marka detayı diziyse ilk elemanı, objeyse doğrudan kendini alır (Hata önleyici)
                const tmDetails = row.ip_record_trademark_details ? (Array.isArray(row.ip_record_trademark_details) ? row.ip_record_trademark_details[0] : row.ip_record_trademark_details) : {};
                
                const item = {
                    id: String(row.id),
                    applicationNumber: String(row.application_number || row.file_no || '-'),
                    // 🔥 YENİ KOD: Sizin ilettiğiniz JSON formatındaki "brand_name" değerini burada yakalar
                    markName: String(row.brand_name || row.mark_name || tmDetails?.brand_name || row.title || row.court_name || '-')
                };
                this.allIpRecords.push(item);
                this.ipRecordsMap[item.id] = item;
            });
        };

        mapRecords(ipRes.data, 'ip');
        mapRecords(suitRes.data, 'suit');
    }

    _buildSearchStrings() {
        this.allAccruals.forEach(acc => {
            let searchTerms = [
                acc.id, acc.status === 'paid' ? 'ödendi' : (acc.status === 'unpaid' ? 'ödenmedi' : 'kısmen'),
                acc.tpInvoiceParty?.name, acc.serviceInvoiceParty?.name, acc.orderCode
            ];

            const task = this.allTasks[String(acc.taskId)];
            if (task) {
                searchTerms.push(task.title); 
                const typeObj = this.allTransactionTypes.find(t => t.id === task.taskType);
                if(typeObj) searchTerms.push(typeObj.alias || typeObj.name);

                if (task.relatedIpRecordId) {
                    const ipRec = this.ipRecordsMap[task.relatedIpRecordId]; 
                    if(ipRec) searchTerms.push(ipRec.applicationNumber, ipRec.markName);
                }
                searchTerms.push(task.iprecordApplicationNo, task.iprecordTitle);
            } else {
                searchTerms.push(acc.taskTitle);
            }

            acc.searchString = searchTerms.filter(Boolean).join(' ').toLowerCase();
        });
    }

    filterAndSort(criteria, sort) {
        const { tab, filters } = criteria;

        const normalizeInvStatus = (inv) => {
            const s = String(inv?.kolaybiStatus || inv?.status || 'draft').toLowerCase();
            if (['taslak', 'draft', 'hazır', 'ready', 'preparing', 'ready_to_send'].some(k => s.includes(k))) return 'draft';
            if (['processing', 'queued', 'waiting', 'bekliyor', 'in_queue', 'sending', 'işleniyor'].some(k => s.includes(k))) return 'waiting';
            if (['ulaştı', 'işlendi', 'kabul', 'onay', 'accept', 'approv', 'processed'].some(k => s.includes(k))) return 'approved';
            if (['red', 'reject', 'decline'].some(k => s.includes(k))) return 'rejected';
            if (['iptal', 'cancel'].some(k => s.includes(k))) return 'cancelled';
            if (['error', 'fail', 'hata'].some(k => s.includes(k))) return 'failed';
            if (['gönderildi', 'sent', 'provider', 'qnb'].some(k => s.includes(k))) return 'sent';
            return s;
        };

        const toSelectedList = (val) => {
            if (Array.isArray(val)) return val.map(v => String(v).toLowerCase()).filter(v => v && v !== 'all');
            if (typeof val === 'string' && val && val !== 'all') return [val.toLowerCase()];
            return [];
        };

        if (tab === 'invoices') {
            let invData = [...(this.allInvoices || [])];
            
            if (filters) {
                const selectedInvStatuses = toSelectedList(filters.invoiceStatus);
                if (selectedInvStatuses.length > 0) {
                    const nonUnbilledStatuses = selectedInvStatuses.filter(s => s !== 'not_invoiced');
                    if (nonUnbilledStatuses.length === 0) {
                        invData = [];
                    } else {
                        invData = invData.filter(inv => nonUnbilledStatuses.includes(normalizeInvStatus(inv)));
                    }
                }
                if (filters.party) {
                    const searchVal = filters.party.toLocaleLowerCase('tr-TR');
                    invData = invData.filter(inv => (inv.clientName || '').toLocaleLowerCase('tr-TR').includes(searchVal));
                }
                if (filters.fileNo) {
                    const searchVal = filters.fileNo.toLocaleLowerCase('tr-TR');
                    invData = invData.filter(inv => 
                        (inv.invoiceNo || '').toLocaleLowerCase('tr-TR').includes(searchVal) || 
                        String(inv.kolaybiInvoiceId || '').toLocaleLowerCase('tr-TR').includes(searchVal) ||
                        (inv.id || '').toLocaleLowerCase('tr-TR').includes(searchVal)
                    );
                }
                if (filters.description) {
                    const searchVal = filters.description.toLocaleLowerCase('tr-TR');
                    invData = invData.filter(inv =>
                        (inv.accruals || []).some(a =>
                            (a.description || '').toLocaleLowerCase('tr-TR').includes(searchVal) ||
                            (a.invoiceDescription || '').toLocaleLowerCase('tr-TR').includes(searchVal) ||
                            (a.orderCode || a.order_code || '').toLocaleLowerCase('tr-TR').includes(searchVal)
                        )
                    );
                }
            }
            return invData;
        }

        if (!this.allAccruals || this.allAccruals.length === 0) return [];

        let data = this.allAccruals;

        if (tab === 'foreign') data = data.filter(item => item.isForeignTransaction === true);

        if (filters) {
            if (filters.startDate) {
                const start = new Date(filters.startDate).getTime();
                data = data.filter(item => { const itemDate = item.createdAt ? new Date(item.createdAt).getTime() : 0; return itemDate >= start; });
            }
            if (filters.endDate) {
                const end = new Date(filters.endDate); end.setHours(23, 59, 59, 999); 
                const endTime = end.getTime();
                data = data.filter(item => { const itemDate = item.createdAt ? new Date(item.createdAt).getTime() : 0; return itemDate <= endTime; });
            }
            if (filters.department && filters.department !== '') {
                data = data.filter(item => (item.department || 'EVREKA') === filters.department);
            }
            if (filters.type && filters.type !== '') {
                data = data.filter(item => {
                    const currentType = item.type || item.accrualType || 'Hizmet';
                    return currentType === filters.type;
                });
            }
            const selectedStatuses = toSelectedList(filters.status);
            if (selectedStatuses.length > 0) {
                data = data.filter(item => {
                    const effectiveStatus = (tab === 'foreign' ? (item.foreignStatus || item.status) : item.status) || '';
                    return selectedStatuses.includes(String(effectiveStatus).toLowerCase());
                });
            }
            if (filters.field) {
                const searchVal = filters.field.toLowerCase();
                data = data.filter(item => {
                    const task = this.allTasks[String(item.taskId)];
                    const typeObj = task ? this.allTransactionTypes.find(t => String(t.id) === String(task.taskType)) : null;
                    const itemField = typeObj ? (typeObj.ipType || '') : '';
                    return itemField.toLowerCase().includes(searchVal);
                });
            }
            if (filters.party) {
                const searchVal = filters.party.toLowerCase();
                data = data.filter(item => {
                    const p1 = (item.tpInvoiceParty?.name || '').toLowerCase();
                    const p2 = (item.serviceInvoiceParty?.name || '').toLowerCase();
                    return p1.includes(searchVal) || p2.includes(searchVal);
                });
            }
            if (filters.fileNo) {
                const searchVal = filters.fileNo.toLowerCase();
                data = data.filter(item => {
                    const task = this.allTasks[String(item.taskId)];
                    const ipRec = task?.relatedIpRecordId ? this.ipRecordsMap[task.relatedIpRecordId] : null;
                    return (ipRec?.applicationNumber || '').toLowerCase().includes(searchVal);
                });
            }
            if (filters.subject) {
                const searchVal = filters.subject.toLowerCase();
                data = data.filter(item => {
                    const task = this.allTasks[String(item.taskId)];
                    const ipRec = task?.relatedIpRecordId ? this.ipRecordsMap[task.relatedIpRecordId] : null;
                    return (ipRec?.markName || '').toLowerCase().includes(searchVal);
                });
            }
            if (filters.task) {
                const searchVal = filters.task.toLowerCase();
                data = data.filter(item => {
                    const task = this.allTasks[String(item.taskId)];
                    const typeObj = task ? this.allTransactionTypes.find(t => t.id === task.taskType) : null;
                    const taskName = typeObj ? (typeObj.alias || typeObj.name) : (task?.title || item.taskTitle || '');
                    return taskName.toLowerCase().includes(searchVal);
                });
            }

            const selectedInvStatuses = toSelectedList(filters.invoiceStatus);
            if (selectedInvStatuses.length > 0) {
                const isItemNotInvoiced = (linkedInvoices) => {
                    if (!linkedInvoices || linkedInvoices.length === 0) return true;
                    const hasActiveInvoice = linkedInvoices.some(inv => {
                        const s = String(inv.status || '').toLowerCase();
                        const ks = String(inv.kolaybiStatus || '').toLowerCase();
                        const isDeclined = ks === 'declined' || s === 'declined' || ks.includes('decline');
                        const isRejected = ks === 'rejected' || s === 'rejected' || ks.includes('red') || s.includes('red');
                        const isCancelled = ks === 'cancelled' || s === 'cancelled' || ks.includes('iptal') || s.includes('iptal');
                        const isFailed = ks === 'failed' || s === 'failed' || ks.includes('hata') || s.includes('hata');
                        return !(isDeclined || isRejected || isCancelled || isFailed);
                    });
                    return !hasActiveInvoice;
                };

                data = data.filter(item => {
                    const linkedInvoices = item.linkedInvoices || [];
                    return selectedInvStatuses.some(searchStatus => {
                        if (searchStatus === 'not_invoiced') {
                            return isItemNotInvoiced(linkedInvoices);
                        }
                        if (linkedInvoices.length === 0) return false;
                        return linkedInvoices.some(inv => normalizeInvStatus(inv) === searchStatus);
                    });
                });
            }

            if (filters.description) {
                const searchVal = filters.description.toLocaleLowerCase('tr-TR');
                data = data.filter(item => {
                    const desc1 = String(item.description || '').toLocaleLowerCase('tr-TR');
                    const desc2 = String(item.invoiceDescription || '').toLocaleLowerCase('tr-TR');
                    const sasCode = String(item.orderCode || item.order_code || '').toLocaleLowerCase('tr-TR');
                    return desc1.includes(searchVal) || desc2.includes(searchVal) || sasCode.includes(searchVal);
                });
            }

            // 🔥 YENİ: Yurtdışı Ödeme Belgesi (PDF var/yok) Filtresi
            if (filters.foreignReceipt && filters.foreignReceipt !== 'all') {
                data = data.filter(item => {
                    // Yeni gelen partner faturasi foreign_invoice olarak kaydedilir.
                    // Eski belgelerdeki application/pdf tipi de desteklenir.
                    const hasPdf = item.files && item.files.some(f =>
                        ['application/pdf', 'foreign_invoice'].includes(
                            String(f?.type || '').trim().toLowerCase()
                        )
                    );
                    return filters.foreignReceipt === 'yes' ? hasPdf : !hasPdf;
                });
            }

            // 🔥 YENİ: Müşavire Gönderildi mi (Evet/Hayır) Filtresi
            if (filters.foreignAdvisor && filters.foreignAdvisor !== 'all') {
                data = data.filter(item => {
                    return filters.foreignAdvisor === 'yes' ? (item.sentToAdvisor === true) : !item.sentToAdvisor;
                });
            }

            // 🔥 YENİ: Yurtdışı İşlem (Evet/Hayır) Filtresi
            if (filters.isForeign && filters.isForeign !== 'all') {
                data = data.filter(item => {
                    return filters.isForeign === 'yes' ? (item.isForeignTransaction === true) : !item.isForeignTransaction;
                });
            }
        }

        if (sort && sort.column) {
            data.sort((a, b) => {
                let valA = a[sort.column]; let valB = b[sort.column];
                
                if (sort.column === 'id') {
                    valA = Number(a.id) || 0;
                    valB = Number(b.id) || 0;
                }
                else if (sort.column === 'party') {
                    const getP = (item) => item.tpInvoiceParty?.name || item.serviceInvoiceParty?.name || '';
                    valA = getP(a).toLowerCase();
                    valB = getP(b).toLowerCase();
                }
                else if (sort.column === 'subject') {
                    const getS = (item) => {
                        const task = this.allTasks[String(item.taskId)];
                        if (task && task.relatedIpRecordId) {
                            const ipRec = this.ipRecordsMap[String(task.relatedIpRecordId)];
                            if (ipRec) return ipRec.markName || '';
                        }
                        return item.subject || '';
                    };
                    valA = getS(a).toLowerCase();
                    valB = getS(b).toLowerCase();
                }
                else if (sort.column === 'totalAmount') {
                    const getT = (item) => {
                        if (Array.isArray(item.totalAmount)) return item.totalAmount.reduce((sum, x) => sum + (Number(x.amount)||0), 0);
                        return Number(item.totalAmount) || 0;
                    };
                    valA = getT(a);
                    valB = getT(b);
                }
                else if (sort.column === 'remainingAmount') {
                    const getR = (item) => {
                        let rem = item.remainingAmount;
                        if (item.status === 'unpaid' && (!rem || (Array.isArray(rem) && rem.length === 0))) rem = item.totalAmount;
                        if (Array.isArray(rem)) return rem.reduce((sum, x) => sum + (Number(x.amount)||0), 0);
                        return Number(rem) || 0;
                    };
                    valA = getR(a);
                    valB = getR(b);
                }
                else if (sort.column === 'serviceFee') {
                    const getSrv = (item) => {
                        if (item.type !== 'Hizmet') return 0;
                        const srvItems = (item.items || []).filter(i => i.fee_type === 'Hizmet' || i.fee_type === 'Hukuk Danışmanlık');
                        return srvItems.reduce((sum, i) => sum + (Number(i.total_amount) || 0), 0);
                    };
                    valA = getSrv(a);
                    valB = getSrv(b);
                }
                else if (sort.column === 'officialFee') {
                    const getOff = (item) => {
                        let offItems = (item.items || []);
                        if (item.type === 'Hizmet') offItems = offItems.filter(i => i.fee_type !== 'Hizmet' && i.fee_type !== 'Hukuk Danışmanlık');
                        return offItems.reduce((sum, i) => sum + (Number(i.total_amount) || 0), 0);
                    };
                    valA = getOff(a);
                    valB = getOff(b);
                }
                else {
                    if (typeof valA === 'string') valA = valA.toLowerCase();
                    if (typeof valB === 'string') valB = valB.toLowerCase();
                }

                if (valA < valB) return sort.direction === 'asc' ? -1 : 1;
                if (valA > valB) return sort.direction === 'asc' ? 1 : -1;
                return 0;
            });
        }
        return data;
    }

    async getFreshTaskDetail(taskId) {
        if (!taskId) return null;
        try {
            const { data, error } = await supabase.from('tasks').select('*').eq('id', String(taskId)).single();
            
            if (data && !error) {
                const d = data.details || {};
                let epats = data.epats_document || d.epatsDocument || (d.details && d.details.epatsDocument) || null;
                
                if (typeof epats === 'string') {
                    try { epats = JSON.parse(epats); } catch(e) {}
                }

                const task = { 
                    ...data, 
                    id: String(data.id),
                    taskType: String(data.task_type_id || data.task_type || d.taskType || ''),
                    relatedIpRecordId: String(data.ip_record_id || d.relatedIpRecordId || ''),
                    assignedTo_uid: String(data.assigned_to || data.assigned_to_user_id || d.assignedTo_uid || ''),
                    title: String(data.title || d.title || ''),
                    epatsDocument: epats
                };
                
                this.allTasks[String(taskId)] = task; 
                return task;
            }
            return this.allTasks[String(taskId)] || null;
        } catch (e) { return null; }
    }

    async createFreestyleAccrual(formData, fileToUpload) {

        const newAccrualId = String(await accrualService._getNextAccrualId());
        const session = await authService.getCurrentSession();
        const dbUser = this.allUsers.find(u => u.email === session?.user?.email);

        const finalAccrual = {
            id: newAccrualId,
            task_id: null, 
            status: 'unpaid',
            department: formData.department || 'EVREKA', 
            accrual_type: formData.type || 'Masraf',
            tp_invoice_party_id: formData.tpInvoicePartyId || null,
            service_invoice_party_id: formData.serviceInvoicePartyId || null,
            created_by_uid: dbUser ? dbUser.id : null,
            official_fee_amount: formData.officialFee?.amount || 0,
            official_fee_currency: formData.officialFee?.currency || 'TRY',
            service_fee_amount: formData.serviceFee?.amount || 0,
            service_fee_currency: formData.serviceFee?.currency || 'TRY',
            total_amount: formData.totalAmount || [],
            remaining_amount: formData.totalAmount || [], 
            vat_rate: formData.vatRate || 20,
            apply_vat_to_official_fee: formData.applyVatToOfficialFee || false,
            is_foreign_transaction: formData.isForeignTransaction || false,
            requires_invoice: formData.requiresInvoice !== false,
            description: formData.subject ? `Konu: ${formData.subject}\nNot: ${formData.description || ''}` : (formData.description || null),
            invoice_description: formData.invoice_description || formData.invoiceDescription || null, 
            tpe_invoice_no: formData.tpeInvoiceNo || null,
            evreka_invoice_no: formData.evrekaInvoiceNo || null,
            order_code: formData.orderCode || null,
            single_item_invoice: formData.singleItemInvoice === true,
            single_item_invoice_amount: formData.singleItemInvoice ? formData.singleItemInvoiceAmount : null,
            single_item_invoice_currency: formData.singleItemInvoiceCurrency || 'TRY',
            single_item_invoice_try_amount: formData.singleItemInvoice ? formData.singleItemInvoiceTryAmount : null,
            single_item_invoice_rates: formData.singleItemInvoice ? formData.singleItemInvoiceRates : null,
            single_item_invoice_rate_date: formData.singleItemInvoice ? formData.singleItemInvoiceRateDate : null,
        };

        const { error: accError } = await supabase.from('accruals').insert(finalAccrual);
        if (accError) throw accError;

        if (formData.items && formData.items.length > 0) {
            const itemsToInsert = formData.items.map(item => ({
                accrual_id: String(newAccrualId),
                fee_type: item.fee_type,
                item_name: item.item_name,
                quantity: item.quantity,
                unit_price: item.unit_price,
                vat_rate: item.vat_rate,
                total_amount: item.total_amount,
                currency: item.currency
            }));
            await supabase.from('accrual_items').insert(itemsToInsert);
        }

        const filesToProcess = fileToUpload ? [fileToUpload] : formData.files;
        if (filesToProcess && filesToProcess.length > 0) {
            const docInserts = [];
            for (const fileObj of filesToProcess) {
                const file = fileObj.file || fileObj;
                const cleanFileName = file.name.replace(/[^a-zA-Z0-9.\-_]/g, '_');
                const cleanPath = `accruals/${newAccrualId}/${Date.now()}_${cleanFileName}`;

                const { error: uploadError } = await supabase.storage
                    .from('documents')
                    .upload(cleanPath, file, { cacheControl: '3600', upsert: true });

                if (!uploadError) {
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
            }
            if (docInserts.length > 0) {
                await supabase.from('accrual_documents').insert(docInserts);
            }
        }
        await this.fetchAllData(); 
    }

    // Kesilmiş faturası/ödemesi bulunan tahakkuka sadece gelen yurtdışı faturasını ekler.
    // Accrual tutarlarını, kalemlerini veya kesilmiş fatura ilişkilerini güncellemez.
    async addForeignInvoiceDocument(accrualId, file) {
        const accrual = this.allAccruals.find(a => String(a.id) === String(accrualId));
        if (!accrual) throw new Error('Tahakkuk bulunamadı.');
        if (!file || typeof file.name !== 'string' || !/\.pdf$/i.test(file.name)) {
            throw new Error('Lütfen PDF formatında bir yurtdışı faturası seçin.');
        }
        if (file.size === 0) throw new Error('Seçilen PDF dosyası boş.');

        const cleanName = file.name.replace(/[^a-zA-Z0-9.\-_]/g, '_');
        const unique = generateUUID();
        const filePath = `accruals/${accrualId}/${Date.now()}_${unique}_${cleanName}`;
        const storage = supabase.storage.from('documents');
        const { error: uploadError } = await storage.upload(filePath, file, {
            contentType: 'application/pdf', upsert: false
        });
        if (uploadError) throw new Error('PDF yüklenemedi: ' + uploadError.message);

        const { data: urlData } = storage.getPublicUrl(filePath);
        if (!urlData?.publicUrl) {
            await storage.remove([filePath]).catch(err => console.warn('PDF temizlik hatası:', err));
            throw new Error('Yüklenen PDF bağlantısı oluşturulamadı.');
        }

        const { error: insertError } = await supabase.from('accrual_documents').insert({
            accrual_id: String(accrualId),
            document_name: file.name,
            document_url: urlData.publicUrl,
            document_type: 'foreign_invoice'
        });
        if (insertError) {
            const { error: cleanupError } = await storage.remove([filePath]);
            if (cleanupError) console.warn('Belge temizlenemedi:', cleanupError);
            throw new Error('Yurtdışı faturası tahakkuka eklenemedi: ' + insertError.message);
        }
        // Tam veri yeniden yüklenmesi çağıran controller tarafından yapılır.
        return { success: true };
    }

    async updateAccrual(accrualId, formData, fileToUpload) {
        const currentAccrual = this.allAccruals.find(a => a.id === accrualId);
        if (!currentAccrual) throw new Error("Tahakkuk bulunamadı.");

        let newTotalArray = currentAccrual.totalAmount || [];
        
        if (formData.items && formData.items.length > 0) {
            const sumsMap = {};
            formData.items.forEach(item => {
                const amt = Number(item.total_amount) || 0;
                const curr = item.currency || 'TRY';
                if (!sumsMap[curr]) sumsMap[curr] = 0;
                sumsMap[curr] += amt;
            });
            newTotalArray = formData.singleItemInvoice && formData.totalAmount?.length
                ? formData.totalAmount : Object.entries(sumsMap).map(([c, a]) => ({ amount: a, currency: c }));
        } else if (formData.totalAmount && formData.totalAmount.length > 0) {
            newTotalArray = formData.totalAmount;
        }

        const payload = {
            ...formData,
            description: formData.description || null, 
            invoice_description: formData.invoice_description === undefined ? formData.invoiceDescription : formData.invoice_description,
            tpe_invoice_no: formData.tpeInvoiceNo || null,
            evreka_invoice_no: formData.evrekaInvoiceNo || null,
            order_code: formData.orderCode || null,
            totalAmount: newTotalArray,
            remainingAmount: (formData.status || currentAccrual.status) === 'unpaid' ? newTotalArray : ((formData.status || currentAccrual.status) === 'paid' ? [] : currentAccrual.remainingAmount),
            files: fileToUpload ? [fileToUpload] : formData.files
        };

        const res = await accrualService.updateAccrual(accrualId, payload);
        if (!res.success) throw new Error(res.error);
        if (formData.items) {
            await supabase.from('accrual_items').delete().eq('accrual_id', String(accrualId));
            
            if (formData.items.length > 0) {
                const itemsToInsert = formData.items.map(item => ({
                    accrual_id: String(accrualId),
                    fee_type: item.fee_type,
                    item_name: item.item_name,
                    quantity: item.quantity,
                    unit_price: item.unit_price,
                    vat_rate: item.vat_rate,
                    total_amount: item.total_amount,
                    currency: item.currency
                }));
                await supabase.from('accrual_items').insert(itemsToInsert);
            }
        }
        await this.fetchAllData(); 
    }

    async savePayment(selectedIds, paymentData) {
        const { date, receiptFiles, singlePaymentDetails, isForeignTab } = paymentData;
        const ids = Array.from(selectedIds);

        let formattedDate = null;
        if (date) {
            const parts = date.split('.');
            if (parts.length === 3) formattedDate = `${parts[2]}-${parts[1]}-${parts[0]}`;
            else formattedDate = date; 
        }

        for (const id of ids) {
            const acc = this.allAccruals.find(a => a.id === id);
            if (!acc) continue;

            let updates = {};

            if (isForeignTab) {
                if (ids.length === 1 && singlePaymentDetails) {
                    const { payFullForeign, manualPayments } = singlePaymentDetails;

                    // 1. Yeni Kolondan Kalanı Al (Eğer eski bir kayıt ise veya ilk defa giriliyorsa geçmişten hesapla)
                    let currentRemaining = Array.isArray(acc.foreignRemainingAmount) && acc.foreignRemainingAmount.length > 0 
                                            ? acc.foreignRemainingAmount 
                                            : [];

                    if (currentRemaining.length === 0 && acc.foreignStatus !== 'paid') {
                        let expectedForeignTotals = {};
                        let foreignItems = (acc.items || []).filter(i => i.fee_type === 'Yurtdışı Maliyet');
                        if (foreignItems.length === 0) foreignItems = (acc.items || []).filter(i => i.fee_type !== 'Hizmet');

                        if (foreignItems.length > 0) {
                            foreignItems.forEach(i => {
                                const c = i.currency || 'EUR';
                                const amt = Number(i.total_amount) || 0;
                                const vatMult = acc.applyVatToOfficialFee ? (1 + (Number(i.vat_rate || acc.vatRate || 0) / 100)) : 1;
                                expectedForeignTotals[c] = (expectedForeignTotals[c] || 0) + (amt * vatMult);
                            });
                        } else {
                            const c = acc.officialFee?.currency || 'EUR';
                            const amt = parseFloat(acc.officialFee?.amount) || 0;
                            const vatMult = acc.applyVatToOfficialFee ? (1 + (acc.vatRate || 0) / 100) : 1;
                            if (amt > 0) expectedForeignTotals[c] = amt * vatMult;
                        }
                        Object.entries(expectedForeignTotals).forEach(([c, a]) => {
                            currentRemaining.push({ amount: a, currency: c });
                        });
                    }

                    // 2. Kolay matematik için Map'e çevir
                    let newRemainingMap = {};
                    currentRemaining.forEach(r => newRemainingMap[r.currency] = parseFloat(r.amount) || 0);

                    if (payFullForeign) {
                        // Tamamını ödediyse borçları sıfırla
                        Object.keys(newRemainingMap).forEach(c => newRemainingMap[c] = 0);
                        updates.foreign_status = 'paid';
                    } else {
                        // Kısmi Ödeme yapılıyorsa bakiyeden tek tek düş
                        manualPayments.forEach(mp => {
                            if (newRemainingMap[mp.curr] !== undefined) {
                                newRemainingMap[mp.curr] = Math.max(0, newRemainingMap[mp.curr] - mp.amount);
                            }
                        });
                        updates.foreign_status = 'unpaid'; 
                    }

                    // 3. Map'i tekrar veritabanı formatına (JSON Array) Çevir
                    updates.foreignRemainingAmount = [];
                    Object.entries(newRemainingMap).forEach(([c, a]) => {
                        if (a > 0.01) updates.foreignRemainingAmount.push({ amount: Number(a.toFixed(2)), currency: c });
                    });

                    // 4. Genel Statüyü Kalan Bakiyeye Göre Akıllıca Belirle
                    if (updates.foreignRemainingAmount.length === 0) {
                        updates.foreign_status = 'paid'; 
                    } else {
                        let originalTotal = 0, currentRemTotal = 0;
                        currentRemaining.forEach(x => originalTotal += Number(x.amount) || 0);
                        updates.foreignRemainingAmount.forEach(x => currentRemTotal += Number(x.amount) || 0);

                        if (currentRemTotal < originalTotal && currentRemTotal > 0.01) updates.foreign_status = 'partially_paid';
                        else if (currentRemTotal <= 0.01) updates.foreign_status = 'paid';
                        else updates.foreign_status = 'unpaid';
                    }
                    
                    if (formattedDate && (updates.foreign_status === 'paid' || updates.foreign_status === 'partially_paid')) {
                        updates.foreign_payment_date = formattedDate;
                    }
                    
                } else {
                    updates.foreign_status = 'paid';
                    updates.foreignRemainingAmount = [];
                    if (formattedDate) updates.foreign_payment_date = formattedDate;
                }
            } else {
                // Yurtiçi (Müşteri) Mantığı Aynen Korunuyor...
                if (ids.length === 1 && singlePaymentDetails) {
                    updates.paymentDate = formattedDate;
                    const { localPayments } = singlePaymentDetails;
                    
                    const partyId = acc.tpInvoiceParty?.id || acc.tp_invoice_party_id;
                    const person = partyId ? this.allPersons.find(p => String(p.id) === String(partyId)) : null;
                    const isTevkifatli = person ? (person.has_tevkifat === true) : false;
                    const taxNo = person ? (person.taxNo || person.tax_no || person.tckn || '') : '';
                    const isCorporate = taxNo.length !== 11;

                    // Orijinal hedefleri dövize göre haritala (Map)
                    let dynamicOffMap = {};
                    let dynamicSrvMap = {};

                    const items = acc.items || [];
                    if (items.length > 0) {
                        items.forEach(i => {
                            const qty = Number(i.quantity) || 1;
                            const price = Number(i.unit_price) || 0;
                            const vat = Number(i.vat_rate) || 0;
                            const feeType = i.fee_type || '';
                            const curr = i.currency || 'TRY';
                            let amt = 0;

                            let effectiveVat = vat;
                            if (isTevkifatli && (feeType === 'Hizmet' || feeType === 'Hukuk Danışmanlık')) {
                                effectiveVat = vat * 0.1;
                            }

                            if (acc.department === 'HUKUK' && (feeType === 'Hukuk Danışmanlık' || feeType === 'Hizmet')) {
                                if (isCorporate) {
                                    const grossPrice = price / 0.8; 
                                    amt = (qty * grossPrice) * (1 + (effectiveVat / 100) - 0.20); 
                                } else {
                                    amt = (qty * price) * (1 + (effectiveVat / 100)); 
                                }
                            } else {
                                amt = (qty * price) * (1 + (effectiveVat / 100)); 
                            }

                            if (feeType === 'Hizmet' || feeType === 'Hukuk Danışmanlık') {
                                dynamicSrvMap[curr] = (dynamicSrvMap[curr] || 0) + amt;
                            } else {
                                dynamicOffMap[curr] = (dynamicOffMap[curr] || 0) + amt;
                            }
                        });
                    } else {
                        const vatMultiplier = 1 + ((acc.vatRate || 0) / 100);
                        const offAmt = acc.applyVatToOfficialFee ? (acc.officialFee?.amount || 0) * vatMultiplier : (acc.officialFee?.amount || 0);
                        const srvAmt = (acc.serviceFee?.amount || 0) * vatMultiplier;
                        dynamicOffMap[acc.officialFee?.currency || 'TRY'] = offAmt;
                        dynamicSrvMap[acc.serviceFee?.currency || 'TRY'] = srvAmt;
                    }

                    // 🔥 ÇÖZÜM: MEVCUT (KALAN) HEDEFLERİ MAP OLARAK BELİRLE
                    let currentRemOffMap = { ...dynamicOffMap };
                    let currentRemSrvMap = { ...dynamicSrvMap };

                    if (acc.status === 'partially_paid' && Array.isArray(acc.remainingAmount) && acc.remainingAmount.length > 0) {
                        currentRemOffMap = {}; currentRemSrvMap = {};
                        acc.remainingAmount.forEach(remData => {
                            const c = remData.currency || 'TRY';
                            if (remData.remOff !== undefined && remData.remSrv !== undefined) {
                                currentRemOffMap[c] = remData.remOff;
                                currentRemSrvMap[c] = remData.remSrv;
                            } else {
                                const totalRem = Number(remData.amount) || 0;
                                const expectedSrv = dynamicSrvMap[c] || 0;
                                if (totalRem < expectedSrv) {
                                    currentRemSrvMap[c] = totalRem;
                                    currentRemOffMap[c] = 0;
                                } else {
                                    currentRemSrvMap[c] = expectedSrv;
                                    currentRemOffMap[c] = Math.max(0, totalRem - expectedSrv);
                                }
                            }
                        });
                    }

                    // ŞİMDİ YAPILAN ÖDEME TUTARI (Dinamik Inputlardan)
                    if (localPayments && localPayments.length > 0) {
                        localPayments.forEach(pay => {
                            const { type, curr, isFull, amount } = pay;
                            if (type === 'off') {
                                const newPaidOff = isFull ? (currentRemOffMap[curr] || 0) : (parseFloat(amount) || 0);
                                currentRemOffMap[curr] = Math.max(0, (currentRemOffMap[curr] || 0) - newPaidOff);
                            } else if (type === 'srv') {
                                const newPaidSrv = isFull ? (currentRemSrvMap[curr] || 0) : (parseFloat(amount) || 0);
                                currentRemSrvMap[curr] = Math.max(0, (currentRemSrvMap[curr] || 0) - newPaidSrv);
                            }
                        });
                    }

                    // YENİ KALAN BAKİYE JSON FORMATINI OLUŞTUR
                    const remMap = {};
                    Object.entries(currentRemOffMap).forEach(([c, amt]) => {
                        if (amt > 0.01) {
                            if (!remMap[c]) remMap[c] = { amount: 0, remOff: 0, remSrv: 0 };
                            remMap[c].amount += amt;
                            remMap[c].remOff += amt;
                        }
                    });
                    Object.entries(currentRemSrvMap).forEach(([c, amt]) => {
                        if (amt > 0.01) {
                            if (!remMap[c]) remMap[c] = { amount: 0, remOff: 0, remSrv: 0 };
                            remMap[c].amount += amt;
                            remMap[c].remSrv += amt;
                        }
                    });

                    updates.remainingAmount = Object.entries(remMap).map(([c, data]) => ({ 
                        amount: Number(data.amount.toFixed(2)), 
                        currency: c,
                        remOff: Number(data.remOff.toFixed(2)),
                        remSrv: Number(data.remSrv.toFixed(2))
                    }));

                    if (updates.remainingAmount.length === 0) updates.status = 'paid';
                    else updates.status = 'partially_paid';
                }
                else {
                    updates.status = 'paid';
                    updates.remainingAmount = [];
                    updates.paymentDate = formattedDate;
                }
            }

            // Dekont Yükleme...
            if (receiptFiles && receiptFiles.length > 0) {
                const docInserts = [];
                for (const fileObj of receiptFiles) {
                    const file = fileObj.file || fileObj;
                    const cleanFileName = file.name.replace(/[^a-zA-Z0-9.\-_]/g, '_');
                    const cleanPath = `accruals/${id}/${Date.now()}_${cleanFileName}`;

                    const { error: uploadError } = await supabase.storage.from('documents').upload(cleanPath, file, { cacheControl: '3600', upsert: true });
                    if (!uploadError) {
                        const { data: urlData } = supabase.storage.from('documents').getPublicUrl(cleanPath);
                        if (urlData && urlData.publicUrl) {
                            // Dosya adının başına ödeme yapılan tarihi ekleyerek şık bir görünüm sağlıyoruz
                            const displayDate = date ? date : new Date().toLocaleDateString('tr-TR');
                            const displayName = `${displayDate} Ödemesi - ${file.name}`;
                            
                            docInserts.push({ 
                                accrual_id: String(id), 
                                document_name: displayName, 
                                document_url: urlData.publicUrl, 
                                document_type: 'Ödeme Dekontu' 
                            });
                        }
                    }
                }
                if (docInserts.length > 0) await supabase.from('accrual_documents').insert(docInserts);
            }

            // VERİTABANINA KAYDETME
            if (isForeignTab) {
                const dbPayload = { 
                    foreign_status: updates.foreign_status,
                    foreign_remaining_amount: updates.foreignRemainingAmount // 🔥 EKLENDİ
                };
                if (updates.foreign_payment_date) dbPayload.foreign_payment_date = updates.foreign_payment_date;

                const { error: dbUpdateError } = await supabase.from('accruals').update(dbPayload).eq('id', id);
                if (dbUpdateError) throw new Error('Güncelleme hatası: ' + dbUpdateError.message);
            } else {
                const res = await accrualService.updateAccrual(id, updates);
                if (!res.success) throw new Error('Tahakkuk statüsü güncellenemedi: ' + res.error);
            }
        }

        await this.fetchAllData();
    }

    async batchUpdateStatus(selectedIds, newStatus, isForeignTab = false) {
        const ids = Array.from(selectedIds);
        const promises = ids.map(async (id) => {
            const acc = this.allAccruals.find(a => a.id === id);
            if (!acc) return;
            
            if (isForeignTab) {
                const payload = { foreign_status: newStatus };
                // 🔥 1. ÇÖZÜM: Ödenmedi yapılıyorsa kalan tutar dizisini sıfırla. 
                // Sistem boş diziyi görünce otomatik olarak faturanın orijinal "Tam Tutarına" dönecektir.
                if (newStatus === 'unpaid') {
                    payload.foreign_payment_date = null; 
                    payload.foreign_remaining_amount = []; 
                }
                
                return supabase.from('accruals').update(payload).eq('id', id);
            } else {
                const updates = { status: newStatus };
                if (newStatus === 'unpaid') {
                    updates.paymentDate = null;
                    updates.remainingAmount = acc.totalAmount;
                }
                return accrualService.updateAccrual(id, updates);
            }
        });

        await Promise.all(promises);
        await this.fetchAllData();
    }

    async deleteAccrual(id) {
        const { data: docs } = await supabase.from('accrual_documents').select('document_url').eq('accrual_id', String(id));
        if (docs && docs.length > 0) {
            for (const doc of docs) {
                if (doc.document_url && doc.document_url.includes('/documents/')) {
                    let filePath = doc.document_url.split('/documents/')[1];
                    await supabase.storage.from('documents').remove([decodeURIComponent(filePath)]);
                }
            }
        }
        
        await supabase.from('accruals').delete().eq('id', id);
        await this.fetchAllData();
    }

    async deleteDocument(documentId, fileUrl) {
        return await accrualService.deleteDocumentFully(documentId, fileUrl);
    }

    async markAsSentToAdvisor(accrualIds) {
        if (!accrualIds || accrualIds.length === 0) return;

        // Aynı gönderim grubundaki tüm kayıtlar için tek ve ortak bir gönderim zamanı kullanılır.
        // Kayıt yeniden mali müşavire gönderilirse advisor_sent_at son gönderim zamanına güncellenir.
        const advisorSentAt = new Date().toISOString();
        const normalizedIds = accrualIds.map(id => String(id));

        const { error } = await supabase
            .from('accruals')
            .update({
                sent_to_advisor: true,
                advisor_sent_at: advisorSentAt
            })
            .in('id', normalizedIds);

        if (error) throw error;
        return advisorSentAt;
    }

    async createKolaybiInvoice(selectedIds, mergeStrategy = null) {
        const ids = Array.from(selectedIds);
        if (ids.length === 0) throw new Error("Fatura kesmek için tahakkuk seçmelisiniz.");

        try {
            const { data, error } = await supabase.functions.invoke('create-kolaybi-invoice', {
                body: { action: 'create', accrualIds: ids, mergeStrategy }
            });

            if (error) {
                console.error("Supabase Fonksiyon Hatası:", error);
                throw new Error(error.message || "Fatura oluşturulurken bir hata oluştu.");
            }

            if (!data.success && !data.requireMergeDecision) {
                throw new Error(data.error || data.message || "Beklenmeyen bir hata oluştu.");
            }

            return data;

        } catch (error) {
            console.error("KolayBi Fatura Hatası:", error);
            throw error;
        }
    }

    async syncKolaybiInvoice(invoiceId) {
        const { data, error } = await supabase.functions.invoke('create-kolaybi-invoice', {
            body: { action: 'sync', invoiceId }
        });
        if (error || !data.success) throw new Error(error?.message || data?.error || data?.message || "Senkronizasyon başarısız.");
        return data;
    }

    async viewKolaybiInvoice(invoiceId) {
        const { data, error } = await supabase.functions.invoke('create-kolaybi-invoice', {
            body: { action: 'view', invoiceId }
        });
        if (error || !data.success) throw new Error(error?.message || data?.error || data?.message || "Görüntüleme başarısız.");
        return data;
    }

    async syncBulkKolaybiInvoices(invoiceIds) {
        const { data, error } = await supabase.functions.invoke('create-kolaybi-invoice', {
            body: { action: 'sync_bulk', invoiceIds }
        });
        if (error || !data.success) throw new Error(error?.message || data?.error || "Toplu senkronizasyon başarısız.");
        return data;
    }

    async autoSyncPendingInvoices() {
        if (!this.allInvoices || this.allInvoices.length === 0) return false;

        const finalKeywords = ['approved', 'rejected', 'cancelled', 'failed', 'accept', 'decline', 'kabul', 'red', 'iptal'];

        const pendingIds = this.allInvoices
            .filter(inv => {
                const kId = String(inv.kolaybiInvoiceId);
                if (!inv.kolaybiInvoiceId || kId === 'undefined' || kId === 'null') return false;
                
                const s = (inv.status || '').toLowerCase().trim();
                const ks = (inv.kolaybiStatus || '').toLowerCase().trim();
                
                const isFinal = finalKeywords.some(word => s.includes(word) || ks.includes(word));
                if (isFinal) return false;

                return true; 
            })
            .map(inv => inv.id);

        if (pendingIds.length > 0) {
            console.log(`[OTO-SYNC] Sorgulanacak ${pendingIds.length} adet fatura var. Limit kaldırıldı.`);
            try {
                await this.syncBulkKolaybiInvoices(pendingIds);
                await this.fetchAllData(); 
                return true; 
            } catch (e) {
                console.error("[OTO-SYNC] Otomatik güncelleme hatası:", e);
            }
        } else {
            console.log("[OTO-SYNC] Tüm faturalar nihai durumda. Güncellenecek fatura yok.");
        }
        return false;
    }

    async createRecursiveAccrual(accrualData) {
        try {
            const { data, error } = await supabase
                .from('accruals_recursive')
                .insert([{
                    person_id: accrualData.personId,
                    type: accrualData.type,
                    department: accrualData.department, 
                    amount: accrualData.amount,
                    currency: accrualData.currency,
                    period: accrualData.period,
                    start_date: accrualData.startDate,
                    next_trigger_date: accrualData.startDate,
                    description: accrualData.description,
                    is_active: true,
                    items: accrualData.items,
                    single_item_invoice: accrualData.singleItemInvoice === true,
                    single_item_invoice_amount: accrualData.singleItemInvoice ? accrualData.singleItemInvoiceAmount : null,
                    single_item_invoice_currency: accrualData.singleItemInvoiceCurrency || 'TRY',
                    single_item_invoice_try_amount: accrualData.singleItemInvoice ? accrualData.singleItemInvoiceTryAmount : null,
                    single_item_invoice_rates: accrualData.singleItemInvoice ? accrualData.singleItemInvoiceRates : null,
                    single_item_invoice_rate_date: accrualData.singleItemInvoice ? accrualData.singleItemInvoiceRateDate : null
                }])
                .select();
            if (error) throw error;
            return { success: true, data: data[0] };
        } catch (error) { throw new Error(error.message); }
    }

    async getRecursiveAccruals() {
        try {
            const { data, error } = await supabase
                .from('accruals_recursive')
                .select('*')
                .order('created_at', { ascending: false });
                
            if (error) throw error;
            return { success: true, data };
        } catch (error) {
            console.error('Tekrarlayan tahakkukları getirme hatası:', error);
            return { success: false, error: error.message };
        }
    }

    async deleteRecursiveAccrual(id) {
        try {
            const { error } = await supabase.from('accruals_recursive').delete().eq('id', id);
            if (error) throw error;
            return { success: true };
        } catch (error) {
            console.error('Tekrarlayan tahakkuk silme hatası:', error);
            return { success: false, error: error.message };
        }
    }

    async updateRecursiveAccrual(id, accrualData) {
        try {
            const updatePayload = {
                person_id: accrualData.personId,
                type: accrualData.type,
                department: accrualData.department, 
                amount: accrualData.amount,
                currency: accrualData.currency,
                period: accrualData.period,
                start_date: accrualData.startDate,
                description: accrualData.description,
                items: accrualData.items,
                single_item_invoice: accrualData.singleItemInvoice === true,
                single_item_invoice_amount: accrualData.singleItemInvoice ? accrualData.singleItemInvoiceAmount : null,
                single_item_invoice_currency: accrualData.singleItemInvoiceCurrency || 'TRY',
                single_item_invoice_try_amount: accrualData.singleItemInvoice ? accrualData.singleItemInvoiceTryAmount : null,
                single_item_invoice_rates: accrualData.singleItemInvoice ? accrualData.singleItemInvoiceRates : null,
                single_item_invoice_rate_date: accrualData.singleItemInvoice ? accrualData.singleItemInvoiceRateDate : null,
                updated_at: new Date().toISOString()
            };

            if (accrualData.nextTriggerDate) {
                updatePayload.next_trigger_date = accrualData.nextTriggerDate;
            }

            const { data, error } = await supabase
                .from('accruals_recursive')
                .update(updatePayload)
                .eq('id', id)
                .select();
            if (error) throw error;
            return { success: true, data: data[0] };
        } catch (error) { throw new Error(error.message); }
    }

    async updateRecursiveSchedule(id, { nextTriggerDate, period = undefined }) {
        try {
            if (!nextTriggerDate) throw new Error('Sonraki düzenlenme tarihi boş olamaz.');
            const payload = {
                next_trigger_date: nextTriggerDate,
                updated_at: new Date().toISOString()
            };
            if (period) payload.period = period;

            const { data, error } = await supabase
                .from('accruals_recursive')
                .update(payload)
                .eq('id', id)
                .select();
            if (error) throw error;
            return { success: true, data: data?.[0] || null };
        } catch (error) {
            return { success: false, error: error.message };
        }
    }
}