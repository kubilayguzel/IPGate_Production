import { ipRecordsService, personService, taskService, transactionTypeService, supabase, commonService } from '../../supabase-config.js';

export class TaskDataManager {
    constructor() {
        this.bulletinDataCache = {};
    }

    async loadInitialData() {
        try {
            const [ipRecords, persons, users, transactionTypes, countries] = await Promise.all([
                this.fetchAllIpRecords(),
                personService.getPersons(),
                taskService.getAllUsers(),
                transactionTypeService.getTransactionTypes(),
                this.getCountries()
            ]);

            let formattedTransactionTypes = this._normalizeData(transactionTypes).map(t => ({
                ...t,
                ipType: t.ip_type || t.ipType,
                isTopLevelSelectable: t.is_top_level_selectable ?? t.isTopLevelSelectable ?? true,
                applicableToMainType: t.applicable_to_main_type || t.applicableToMainType || [],
                order: t.order_index ?? t.order ?? t.details?.order ?? 999 
            }));

            return {
                allIpRecords: this._normalizeData(ipRecords),
                allPersons: this._normalizeData(persons),
                allUsers: this._normalizeData(users),
                allTransactionTypes: formattedTransactionTypes,
                allCountries: this._normalizeData(countries)
            };
        } catch (error) {
            console.error("Veri yükleme hatası:", error);
            throw error;
        }
    }

    async fetchAllIpRecords() {
        try {
            return await ipRecordsService.getRecords();
        } catch (e) { return []; }
    }

    async getCountries() {
        try {
            const res = await commonService.getCountries();
            return res.success ? res.data : [];
        } catch (error) { return []; }
    }

    async getCities() {
        try {
            const { data, error } = await supabase.from('common').select('data').eq('id', 'cities_TR').single();
            if (data && data.data && data.data.list) {
                const rawList = data.data.list;
                if (rawList.length > 0 && typeof rawList[0] === 'string') {
                    return rawList.map(cityName => ({ name: cityName }));
                }
                return rawList;
            }
            return [];
        } catch (error) { return []; }
    }

    async searchBulletinRecords(term) {
        if (!term || term.length < 2) return [];
        const lowerTerm = term.toLowerCase();

        try {
            // 🔥 ÇÖZÜM 1: Tablo adı 'trademark_bulletin_records' olarak düzeltildi
            const { data, error } = await supabase
                .from('trademark_bulletin_records')
                .select('*')
                .or(`brand_name.ilike.%${lowerTerm}%,application_number.ilike.%${lowerTerm}%`)
                .limit(50);
                
            if (error) {
                console.error("Bülten arama SQL hatası:", error);
                throw error;
            }

            return data.map(d => ({
                id: d.id,
                ...d,
                markName: d.brand_name,
                applicationNo: d.application_number,
                applicationDate: d.application_date,
                niceClasses: d.nice_classes,
                holders: d.holders, 
                imagePath: d.image_url,
                bulletinId: d.bulletin_id // 🔥 ÇÖZÜM 2: Detay çekmek için gerçek bülten ID'si eklendi
            }));
        } catch (err) {
            console.error('Bulletin arama hatası:', err);
            return [];
        }
    }

    // 🔥 GÜNCELLENDİ: "details" objesine bağımlılık kaldırıldı. Direkt kolonlara bakar.
    async searchSuits(searchText, allowedTypeIds = []) {
        if (!searchText || searchText.length < 2) return [];

        try {
            let query = supabase
                .from('suits')
                .select('*, client_person:persons!client_id(id, name, email)');
            query = query.or(`file_no.ilike.%${searchText}%,court_name.ilike.%${searchText}%,title.ilike.%${searchText}%,opposing_party.ilike.%${searchText}%,suit_type.ilike.%${searchText}%`);

            const { data, error } = await query.limit(50);
            if (error) {
                const fallback = await supabase
                    .from('suits')
                    .select('*')
                    .or(`file_no.ilike.%${searchText}%,court_name.ilike.%${searchText}%,title.ilike.%${searchText}%,opposing_party.ilike.%${searchText}%,suit_type.ilike.%${searchText}%`)
                    .limit(50);
                if (fallback.error) throw fallback.error;
                return (fallback.data || []).map(doc => ({
                    id: doc.id,
                    ...doc,
                    caseNo: doc.file_no || '-',
                    displayFileNumber: doc.file_no || '-',
                    displayCourt: doc.court_name || 'Mahkeme Yok',
                    displayClient: '-',
                    client: doc.client_id ? { id: doc.client_id, name: '-' } : null,
                    opposingParty: doc.opposing_party || '-',
                    _source: 'suit'
                }));
            }

            return (data || []).map(doc => {
                let validMatch = true;
                if (allowedTypeIds && allowedTypeIds.length > 0 && allowedTypeIds.length <= 10) {
                    if (!allowedTypeIds.includes(String(doc.transaction_type_id))) validMatch = false;
                }
                if (!validMatch) return null;

                const clientObj = doc.client_person
                    ? { id: doc.client_person.id, name: doc.client_person.name, email: doc.client_person.email }
                    : (doc.client_id ? { id: doc.client_id, name: '-' } : null);

                return {
                    id: doc.id,
                    ...doc,
                    caseNo: doc.file_no || '-',
                    displayFileNumber: doc.file_no || '-',
                    displayCourt: doc.court_name || 'Mahkeme Yok',
                    displayClient: clientObj?.name || '-',
                    client: clientObj,
                    opposingParty: doc.opposing_party || '-',
                    _source: 'suit'
                };
            }).filter(Boolean);
        } catch (error) {
            console.error('Dava arama hatası:', error);
            return [];
        }
    }

    async fetchAndStoreBulletinData(bulletinId) {
        if (!bulletinId) return null;
        if (this.bulletinDataCache[bulletinId]) return this.bulletinDataCache[bulletinId];

        try {
            const { data, error } = await supabase.from('trademark_bulletins').select('*').eq('id', bulletinId).single();
            if (error || !data) return null;

            const cacheObj = {
                id: data.id,
                bulletinNo: data.bulletin_no,
                bulletinDate: data.bulletin_date,
                type: data.type
            };
            this.bulletinDataCache[bulletinId] = cacheObj;
            return cacheObj;
        } catch (e) { return null; }
    }

    async searchInternationalMonitoring(term) {
        const q = String(term || '').trim().replace(/[(),]/g, ' ');
        if (q.length < 2) return [];

        try {
            const { data, error } = await supabase
                .from('international_monitoring')
                .select('id, mark_name, applicant_name, application_no, nice_classes, countries, start_date, end_date, image_path, created_at')
                .or(`mark_name.ilike.%${q}%,applicant_name.ilike.%${q}%,application_no.ilike.%${q}%`)
                .order('created_at', { ascending: false })
                .limit(20);

            if (error) throw error;

            const ensureArray = (value) => {
                if (!value) return [];
                if (Array.isArray(value)) return value.map(v => String(v)).filter(Boolean);
                if (typeof value === 'string') {
                    try {
                        const parsed = JSON.parse(value);
                        if (Array.isArray(parsed)) return parsed.map(v => String(v)).filter(Boolean);
                    } catch (_) {}
                    return value.split(',').map(v => v.trim()).filter(Boolean);
                }
                return [String(value)];
            };

            // Eski yurtdışı izleme kayıtlarında nice_classes bazen
            // ["32 33 43"], "32,33,43" veya benzeri biçimlerde tutulmuş olabiliyor.
            // UI'daki 1-45 sınıf butonlarıyla doğru eşleşebilmesi için tüm bu biçimleri
            // tek tek sınıf numaralarına normalize ediyoruz.
            const normalizeNiceClasses = (value) => {
                const rawItems = ensureArray(value);
                const result = [];
                rawItems.forEach(item => {
                    const matches = String(item || '').match(/\d{1,2}/g) || [];
                    matches.forEach(match => {
                        const no = Number(match);
                        if (no >= 1 && no <= 45) {
                            const normalized = String(no);
                            if (!result.includes(normalized)) result.push(normalized);
                        }
                    });
                });
                return result.sort((a, b) => Number(a) - Number(b));
            };

            return (data || []).map(row => ({
                id: row.id,
                markName: row.mark_name || '',
                applicantName: row.applicant_name || '',
                applicationNo: row.application_no || '',
                niceClasses: normalizeNiceClasses(row.nice_classes),
                countries: ensureArray(row.countries),
                startDate: row.start_date || '',
                endDate: row.end_date || '',
                imagePath: row.image_path || '',
                createdAt: row.created_at || null,
                _source: 'international_monitoring'
            }));
        } catch (error) {
            console.error('Yurtdışı izleme markası arama hatası:', error);
            return [];
        }
    }

    async createInternationalMonitoringRecord(recordData) {
        const payload = {
            mark_name: String(recordData.markName || '').trim(),
            applicant_name: String(recordData.applicantName || '').trim() || null,
            application_no: String(recordData.applicationNo || '').trim() || null,
            nice_classes: Array.isArray(recordData.niceClasses) ? recordData.niceClasses.map(String) : [],
            countries: Array.isArray(recordData.countries) ? recordData.countries.map(String) : [],
            start_date: recordData.startDate || null,
            end_date: recordData.endDate || null,
            image_path: recordData.imagePath || null
        };

        const { data, error } = await supabase
            .from('international_monitoring')
            .insert([payload])
            .select('id, mark_name, applicant_name, application_no, nice_classes, countries, start_date, end_date, image_path, created_at')
            .single();

        if (error) throw error;

        return {
            id: data.id,
            markName: data.mark_name || '',
            applicantName: data.applicant_name || '',
            applicationNo: data.application_no || '',
            niceClasses: Array.isArray(data.nice_classes) ? data.nice_classes.map(String) : [],
            countries: Array.isArray(data.countries) ? data.countries.map(String) : [],
            startDate: data.start_date || '',
            endDate: data.end_date || '',
            imagePath: data.image_path || '',
            createdAt: data.created_at || null,
            _source: 'international_monitoring'
        };
    }

    async uploadInternationalMonitoringImage(file) {
        if (!file) return null;
        try {
            const ext = (file.name && file.name.includes('.')) ? file.name.split('.').pop() : 'jpg';
            const cleanExt = String(ext || 'jpg').replace(/[^a-zA-Z0-9]/g, '').toLowerCase() || 'jpg';
            const path = `monitoring/manual_monitoring_${Date.now()}_${Math.random().toString(36).slice(2, 8)}.${cleanExt}`;
            const { error } = await supabase.storage.from('brand_images').upload(path, file, { cacheControl: '3600', upsert: false });
            if (error) throw error;
            const { data } = supabase.storage.from('brand_images').getPublicUrl(path);
            return data?.publicUrl || path;
        } catch (error) {
            console.error('Yurtdışı izleme marka görseli yükleme hatası:', error);
            throw error;
        }
    }

    async getAssignmentRule(taskTypeId) {
        if (!taskTypeId) return null;
        try {
            const { data, error } = await supabase
                .from('task_assignments')
                .select('*')
                .eq('id', String(taskTypeId))
                .single();
                
            if (error || !data) return null;

            return {
                transactionTypeId: data.id,
                assignmentType: data.assignment_type,
                assigneeIds: data.assignee_ids,
                allowManualOverride: data.allow_manual_override
            };
        } catch (e) {
            console.error('Assignment rule error:', e);
            return null;
        }
    }

    async uploadFileToStorage(file, path) {
        if (!file || !path) return null;
        try {
            // 🔥 ÇÖZÜM: 'task_documents' yerine ortak 'documents' bucket'ı kullanılıyor
            const { error } = await supabase.storage.from('documents').upload(path, file);
            if (error) throw error;
            
            const { data } = supabase.storage.from('documents').getPublicUrl(path);
            return data.publicUrl;
        } catch (error) {
            console.error("Dosya yükleme hatası:", error);
            return null;
        }
    }

    async resolveImageUrl(path) {
        if (!path) return '';
        if (typeof path === 'string' && path.startsWith('http')) return path;
        try {
            const { data } = supabase.storage.from('brand_images').getPublicUrl(path);
            return data ? data.publicUrl : '';
        } catch { return ''; }
    }

    _normalizeData(result) {
        if (!result) return [];
        return Array.isArray(result.data) ? result.data :
               Array.isArray(result.items) ? result.items :
               (Array.isArray(result) ? result : []);
    }

    async getRecordTransactions(recordId, collectionName = 'ip_records') {
        if (!recordId) return { success: false, message: 'Kayıt ID yok.' };
        try {
            const { data, error } = await supabase
                .from('transactions')
                .select('*')
                .eq('ip_record_id', String(recordId))
                .order('created_at', { ascending: false });

            if (error) throw error;
            const rows = data || [];

            const txIds = rows.map(r => String(r.id)).filter(Boolean);
            const directTaskIds = rows.map(r => r.task_id ? String(r.task_id) : null).filter(Boolean);
            const ownerByTxId = new Map();
            const ownerByTaskId = new Map();

            if (txIds.length > 0) {
                const [byTxRes, byIdRes] = await Promise.all([
                    supabase.from('tasks').select('id, transaction_id, task_owner_id').in('transaction_id', txIds),
                    directTaskIds.length > 0
                        ? supabase.from('tasks').select('id, task_owner_id').in('id', directTaskIds)
                        : Promise.resolve({ data: [] })
                ]);

                (byTxRes.data || []).forEach(tk => {
                    if (tk.transaction_id && tk.task_owner_id && !ownerByTxId.has(String(tk.transaction_id))) {
                        ownerByTxId.set(String(tk.transaction_id), String(tk.task_owner_id));
                    }
                });
                (byIdRes.data || []).forEach(tk => {
                    if (tk.id && tk.task_owner_id) {
                        ownerByTaskId.set(String(tk.id), String(tk.task_owner_id));
                    }
                });
            }

            const mappedData = rows.map(t => ({
                id: t.id,
                ...t,
                type: String(t.transaction_type_id || ''),
                transactionTypeName: t.description || 'İşlem',
                timestamp: t.transaction_date || t.created_at,
                taskOwnerId: ownerByTxId.get(String(t.id)) || (t.task_id ? ownerByTaskId.get(String(t.task_id)) : null) || null
            }));

            return { success: true, data: mappedData };
        } catch (error) {
            return { success: false, error: error };
        }
    }
}