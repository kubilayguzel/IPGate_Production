// public/js/accrual-management/AccrualUIManager.js

import { AccrualFormManager } from '../components/AccrualFormManager.js';
import { TaskDetailManager } from '../components/TaskDetailManager.js';
import { supabase } from '../../supabase-config.js';

export class AccrualUIManager {
    constructor() {
        this.tableBody = document.getElementById('accrualsTableBody');
        this.foreignTableBody = document.getElementById('foreignTableBody');
        this.invoicesTableBody = document.getElementById('invoicesTableBody');
        this.recursiveTableBody = document.getElementById('recursiveTableBody');
        this.noRecordsMessage = document.getElementById('noRecordsMessage');
        this.bulkActions = document.getElementById('bulkActions');
        this.loadingIndicator = document.getElementById('loadingIndicator');
        
        this.editModal = document.getElementById('editAccrualModal');
        this.viewModal = document.getElementById('viewAccrualDetailModal');
        this.paymentModal = document.getElementById('markPaidModal');
        this.taskDetailModal = document.getElementById('taskDetailModal');

        this.editFormManager = null;
        this.taskDetailManager = new TaskDetailManager('modalBody');

        this.currentData = [];
        this._bindInternalEvents();
    }

    _bindInternalEvents() {
        const handleTableClick = (e) => {
            const viewBtn = e.target.closest('.view-btn');
            if (viewBtn) {
                e.preventDefault();
                const id = viewBtn.dataset.id;
                const item = this.currentData.find(x => String(x.id) === String(id));
                if (item) this.showViewDetailModal(item);
                return;
            }

            // 🔥 YENİ: Fatura Numarasına Tıklanınca Resmi Belgeyi Aç
            const viewInvoiceBtn = e.target.closest('.view-invoice-btn');
            if (viewInvoiceBtn) {
                e.preventDefault();
                const id = viewInvoiceBtn.dataset.id; // Fatura UUID'si
                document.dispatchEvent(new CustomEvent('invoice-view-request', { detail: { id } }));
                return;
            }

            // 🔥 YENİ: Tahakkuklar sekmesinde Fatura Numarasına tıklanınca veritabanından faturayı bul ve aç
            const viewAccrualInvoiceBtn = e.target.closest('.view-accrual-invoice-btn');
            if (viewAccrualInvoiceBtn) {
                e.preventDefault();
                const invoiceNo = viewAccrualInvoiceBtn.dataset.invoiceNo;
                
                // Kullanıcıya arama yapıldığını göstermek için ikonu spinner yap
                const icon = viewAccrualInvoiceBtn.querySelector('i');
                if (icon) icon.className = 'fas fa-spinner fa-spin mr-1';

                // Invoices (Faturalar) tablosunda bu numarayı ara
                supabase.from('invoices').select('id')
                    .eq('invoice_no', invoiceNo)
                    .limit(1)
                    .then(({data, error}) => {
                        if (data && data.length > 0) {
                            if (icon) icon.className = 'fas fa-file-invoice mr-1';
                            // Gerçek Fatura ID'sini bulduk, Faturalar sekmesinin mevcut görüntüleme eventini tetikliyoruz
                            document.dispatchEvent(new CustomEvent('invoice-view-request', { detail: { id: data[0].id } }));
                        } else {
                            // invoice_no alanında bulamazsa, kolaybi_invoice_id alanında şansını denesin
                            supabase.from('invoices').select('id').eq('kolaybi_invoice_id', invoiceNo).limit(1)
                            .then(({data: data2}) => {
                                if (icon) icon.className = 'fas fa-file-invoice mr-1';
                                if (data2 && data2.length > 0) {
                                    document.dispatchEvent(new CustomEvent('invoice-view-request', { detail: { id: data2[0].id } }));
                                } else {
                                    alert('Bu fatura numarasına ait resmi kayıt sistemde (Faturalar sekmesinde) bulunamadı.');
                                }
                            });
                        }
                    })
                    .catch(err => {
                        if (icon) icon.className = 'fas fa-file-invoice mr-1';
                        console.error('Fatura aranırken hata:', err);
                        alert('Fatura aranırken bir hata oluştu.');
                    });
                return;
            }

            // 🔥 YENİ: Fatura Senkronizasyon (Sync) Butonu
            const syncBtn = e.target.closest('.sync-invoice-btn');
            if (syncBtn) {
                e.preventDefault();
                const id = syncBtn.dataset.id;
                document.dispatchEvent(new CustomEvent('invoice-sync-request', { detail: { id } }));
                return;
            }

            const editBtn = e.target.closest('.edit-btn');
            if (editBtn && !editBtn.classList.contains('disabled')) {
                const id = editBtn.dataset.id;
                document.dispatchEvent(new CustomEvent('accrual-edit-request', { detail: { id } }));
                return;
            }

            const deleteBtn = e.target.closest('.delete-btn');
            if (deleteBtn) {
                 const id = deleteBtn.dataset.id;
                 document.dispatchEvent(new CustomEvent('accrual-delete-request', { detail: { id } }));
                 return;
            }
        };

        if (this.tableBody) this.tableBody.addEventListener('click', handleTableClick);
        if (this.foreignTableBody) this.foreignTableBody.addEventListener('click', handleTableClick);
        if (this.invoicesTableBody) this.invoicesTableBody.addEventListener('click', handleTableClick);
        if (this.recursiveTableBody) this.recursiveTableBody.addEventListener('click', handleTableClick);
    }

    setupRecursiveFormListeners() {
        const structureSelect = document.getElementById('accrualStructure');
        const recursiveFields = document.querySelectorAll('.recursive-field');
        
        // Form alanını kapsayan div (Müvekkil, para, kdv vb. burada yükleniyor)
        const freestyleFormContainer = document.getElementById('freestyleAccrualFormContainer'); 

        if (structureSelect) {
            structureSelect.addEventListener('change', (e) => {
                const isRecursive = e.target.value === 'recursive';
                
                // Seçime göre periyot ve tarih alanlarını gizle/göster
                recursiveFields.forEach(el => el.style.display = isRecursive ? 'block' : 'none');
                
                // Tekrarlayan seçildiğinde tarihi bugüne kur (eğer boşsa)
                const recStartDateInput = document.getElementById('recStartDate');
                if (isRecursive && recStartDateInput && !recStartDateInput.value) {
                    recStartDateInput.value = new Date().toISOString().split('T')[0];
                }

                // 🔥 ÇÖZÜM BURADA: Alttaki formun gizlenmesini engelle
                if (freestyleFormContainer) {
                    freestyleFormContainer.style.display = 'block'; 
                }
            });
        }

        // Modal kapandığında formu sıfırla (Bir sonraki açılışta temiz gelsin)
        $('#freestyleAccrualModal').on('hidden.bs.modal', () => {
            if (structureSelect) structureSelect.value = 'single';
            recursiveFields.forEach(el => el.style.display = 'none');
            const recStartDateInput = document.getElementById('recStartDate');
            if (recStartDateInput) recStartDateInput.value = '';
        });
    }

    renderTable(data, lookups, activeTab = 'main') {
        this.currentData = data || [];

        const { tasks, transactionTypes, ipRecordsMap, selectedIds } = lookups;
        let targetBody = this.tableBody;
        if (activeTab === 'foreign') targetBody = this.foreignTableBody;
        else if (activeTab === 'invoices') targetBody = this.invoicesTableBody;
        
        if (targetBody) targetBody.innerHTML = '';
        if (!data || data.length === 0) {
            if (this.noRecordsMessage) this.noRecordsMessage.style.display = 'block';
            return;
        }
        if (this.noRecordsMessage) this.noRecordsMessage.style.display = 'none';

        const rowsHtml = data.map((acc, index) => {
            try {
                const isSelected = selectedIds.has(acc.id);
                
                // 🔥 TEK TİP STATÜ: Artık foreignStatus yok, her şey acc.status üzerinden yürüyor.
                let sTxt = 'Bilinmiyor', sCls = 'badge-secondary';
                if (acc.status === 'paid') { sTxt = 'Ödendi'; sCls = 'status-paid bg-success text-white'; }
                else if (acc.status === 'unpaid') { sTxt = 'Ödenmedi'; sCls = 'status-unpaid bg-danger text-white'; }
                else if (acc.status === 'partially_paid') { sTxt = 'K.Ödendi'; sCls = 'status-partially-paid bg-warning text-dark'; }

                const dateStr = acc.createdAt ? new Date(acc.createdAt).toLocaleDateString('tr-TR') : '-';
                
                const accType = acc.type || 'Hizmet';
                let typeBadgeClass = 'badge-primary'; 
                if (accType === 'Masraf') typeBadgeClass = 'badge-warning text-dark';
                else if (accType === 'Kur Farkı') typeBadgeClass = 'badge-info';
                else if (accType === 'Resmi Ücret Farkı') typeBadgeClass = 'badge-danger';
                else if (accType === 'SWIFT Maliyeti') typeBadgeClass = 'badge-secondary';
                else if (accType === 'Diğer') typeBadgeClass = 'badge-dark';

                // 🔥 YENİ: Departman Rozetini Oluştur
                const deptBadge = acc.department === 'HUKUK' 
                    ? `<span class="badge badge-dark mt-1 shadow-sm"><i class="fas fa-balance-scale mr-1"></i> HUKUK</span>` 
                    : `<span class="badge badge-primary mt-1 shadow-sm"><i class="fas fa-trademark mr-1"></i> EVREKA</span>`;

                // İkisini alt alta birleştir
                const typeHtml = `<span class="badge ${typeBadgeClass}">${accType}</span><br>${deptBadge}`;

                let taskDisplay = '-', relatedFileDisplay = '-', fieldDisplay = '-', fullSubject = '-';
                const task = tasks[String(acc.taskId)];
                
                if (task) {
                    const typeObj = transactionTypes.find(t => String(t.id) === String(task.taskType));
                    taskDisplay = typeObj ? (typeObj.alias || typeObj.name) : (task.title || '-');
                    
                    if (activeTab === 'main' && task.relatedIpRecordId) {
                        const ipRec = ipRecordsMap[String(task.relatedIpRecordId)];
                        if (ipRec) {
                            relatedFileDisplay = ipRec.applicationNumber || '-';
                            fullSubject = ipRec.markName || '-';
                        }
                    }

                    // Doğrudan ip_record bağlantısı olmayan/eski görevlerde snapshot alanlarını kullan.
                    // Böylece normal tahakkuklarda da serbest tahakkuktaki gibi dosya no ve marka adı görünür.
                    if (relatedFileDisplay === '-' && task.iprecordApplicationNo && task.iprecordApplicationNo !== '-') {
                        relatedFileDisplay = String(task.iprecordApplicationNo);
                    }
                    if (fullSubject === '-' && task.iprecordTitle && task.iprecordTitle !== '-') {
                        fullSubject = String(task.iprecordTitle);
                    }

                    if (typeObj && typeObj.ipType) {
                        const ipTypeMap = { 'trademark': 'Marka', 'patent': 'Patent', 'design': 'Tasarım', 'suit': 'Dava' };
                        fieldDisplay = ipTypeMap[typeObj.ipType] || typeObj.ipType.toUpperCase();
                    }
                } else { 
                    // 🔥 ÇÖZÜM: Bağımsız (Otomatik/Serbest) tahakkuklar için gelişmiş gösterim
                    taskDisplay = acc.taskTitle || (acc.isForeignTransaction ? 'Yurtdışı İşlemi' : 'Serbest Tahakkuk'); 
                    // Eğer konu boşsa açıklamayı konu yerine göster
                    fullSubject = acc.subject || acc.description || '-';
                    // Tasarımın bozulmaması için alt satıra geçişleri temizleyelim
                    fullSubject = fullSubject.replace(/\n/g, ' - ');
                }

                // Konu/İş detayı için limiti 40 karaktere çıkardık
                let shortSubject = fullSubject.length > 40 ? fullSubject.substring(0, 40) + '..' : fullSubject;
                const subjectHtml = `<span title="${fullSubject}" style="cursor:help;">${shortSubject}</span>`;

                // 🔥 ÇÖZÜM: Müvekkil adı tespit kuralını genişlettik (Ücret koşulu olmadan)
                let fullPartyName = acc.tpInvoiceParty?.name || acc.serviceInvoiceParty?.name || acc.paymentParty || '-';
                // Müvekkil adı için limiti 35 karaktere çıkardık (yerimiz bol)
                let shortPartyName = fullPartyName.length > 35 ? fullPartyName.substring(0, 35) + '..' : fullPartyName;
                const partyHtml = `<span title="${fullPartyName}" style="cursor:help;">${shortPartyName}</span>`;

                // 🔥 KESİN ÇÖZÜM: Değişkenler tablonun en başında, doğru yerde tanımlanıyor
                let tfn = acc.tpeInvoiceNo || '-';
                if (tfn.length > 15) tfn = tfn.substring(0, 12) + '...';

                // 🔥 YENİ: EVREKA Fatura No için Akıllı ve Veritabanı Uyumlu Link Oluşturucu
                let efnHtml = '-';
                if (acc.evrekaInvoiceNo && acc.evrekaInvoiceNo !== '-') {
                    // Fatura numaralarını virgülle ayırıp temizle
                    const efnArray = acc.evrekaInvoiceNo.split(',').map(s => s.trim()).filter(s => s !== '');

                    const efnBadges = efnArray.map(displayEfn => {
                        let shortEfn = displayEfn;
                        if (shortEfn.length > 35) shortEfn = shortEfn.substring(0, 32) + '...';

                        // Metni küçük harfe çevirerek analiz et
                        const lowerEfn = displayEfn.toLowerCase();
                        
                        // Fatura numarası OLMAYAN durumları tespit et (kesilmeyecek, yok, iptal vb. kelimeler geçiyorsa veya metinde hiç rakam yoksa)
                        const isNotInvoice = lowerEfn.includes('kesil') || 
                                             lowerEfn.includes('yok') || 
                                             lowerEfn.includes('iptal') || 
                                             lowerEfn.includes('bekliyor') ||
                                             lowerEfn.includes('muaf') || 
                                             !/\d/.test(lowerEfn); // İçinde hiç rakam (\d) yoksa

                        if (isNotInvoice) {
                            // Fatura numarası değilse: Gri ve tıklanamaz rozet (Badge Secondary)
                            return `<span class="badge badge-secondary p-2 shadow-sm mb-1" style="display: inline-block;">
                                        <i class="fas fa-info-circle mr-1"></i> ${shortEfn}
                                    </span>`;
                        } else {
                            // Gerçek bir fatura numarasıysa: Yeşil ve tıklanabilir link (Badge Success)
                            return `<a href="#" class="badge badge-success p-2 shadow-sm text-white mb-1 view-accrual-invoice-btn" data-invoice-no="${displayEfn}" style="text-decoration: none; display: inline-block;" title="Resmi Faturayı Görüntüle">
                                        <i class="fas fa-file-invoice mr-1" style="pointer-events: none;"></i> ${shortEfn}
                                    </a>`;
                        }
                    });

                    // Rozetleri dikey (alt alta) hizalayarak birleştir
                    efnHtml = `<div class="d-flex flex-column align-items-start">${efnBadges.join('')}</div>`;
                }

                // 🔥 YENİ: SADECE "Fatura Kesilecek Kişi (Müvekkil/TP)" Kontrolü ve Tevkifat Durumu
                let isForeignClient = false;
                let isTevkifatli = false;
                const partyId = acc.tpInvoiceParty?.id; // Sadece Müvekkil alanına bak!
                if (partyId && lookups.persons) {
                    const person = lookups.persons.find(p => String(p.id) === String(partyId));
                    if (person) {
                        if (person.has_tevkifat === true) isTevkifatli = true;
                        
                        if (person.countryCode) {
                            const code = person.countryCode.toUpperCase().trim();
                            if (code !== '' && code !== 'TR' && code !== 'TÜRKİYE' && code !== 'TURKEY') {
                                isForeignClient = true;
                            }
                        }
                    }
                }

                const items = acc.items || [];
                let srvItems = [];
                let offItems = [];

                // KESİN GRUPLAMA: Sadece "Hizmet" ve "Hukuk Danışmanlık" hizmet bedelidir.
                items.forEach(i => {
                    const fType = i.fee_type || '';
                    if (fType === 'Hizmet' || fType === 'Hukuk Danışmanlık') {
                        srvItems.push(i);
                    } else {
                        offItems.push(i);
                    }
                });

                // 🔥 ÇÖZÜM: Canlı Tevkifat Hesaplaması (Ana Listede doğru göstermek için)
                let dynamicTotalMap = {};

                // 1. Hizmet Ücreti Toplamı
                const srvMap = {};
                srvItems.forEach(i => {
                    const curr = i.currency || 'TRY';
                    let amt = Number(i.total_amount) || 0;
                    
                    const qty = Number(i.quantity) || 1;
                    const price = Number(i.unit_price) || 0; // Eğer SMM ise bu net tutardır
                    const vat = Number(i.vat_rate) || 0;

                    let effectiveVat = vat;
                    if (isTevkifatli && (i.fee_type === 'Hizmet' || i.fee_type === 'Hukuk Danışmanlık')) {
                        effectiveVat = vat * 0.1; // 9/10 Tevkifat hesaplaması
                    }

                    // 🔥 HUKUK SMM DÜZELTMESİ: Brüt ve Stopaj Hesabı
                    if (acc.department === 'HUKUK' && (i.fee_type === 'Hukuk Danışmanlık' || i.fee_type === 'Hizmet')) {
                        let isCorporate = true;
                        if (partyId && lookups.persons) {
                            const person = lookups.persons.find(p => String(p.id) === String(partyId));
                            if (person) {
                                const taxNo = person.taxNo || person.tax_no || person.tckn || '';
                                if (taxNo.length === 11) isCorporate = false;
                            }
                        }
                        
                        if (isCorporate) {
                            const grossPrice = price / 0.8; 
                            amt = (qty * grossPrice) * (1 + (effectiveVat / 100) - 0.20); // Brüt + Tevkifatlı KDV - Stopaj
                        } else {
                            amt = (qty * price) * (1 + (effectiveVat / 100)); 
                        }
                    } 
                    // EVREKA DEPARTMANI İÇİN
                    else {
                        amt = (qty * price) * (1 + (effectiveVat / 100)); 
                    }
                    
                    srvMap[curr] = (srvMap[curr] || 0) + amt;
                    dynamicTotalMap[curr] = (dynamicTotalMap[curr] || 0) + amt;
                });

                const serviceStr = Object.keys(srvMap).length > 0 
                    ? Object.entries(srvMap).map(([c, a]) => this._formatMoney(a, c)).join(' + ') 
                    : '-';

                // 2. Yansıtma / Resmi Ücret Toplamı
                const offMap = {};
                offItems.forEach(i => {
                    const curr = i.currency || 'TRY';
                    let amt = Number(i.total_amount) || 0;
                    offMap[curr] = (offMap[curr] || 0) + amt;
                    dynamicTotalMap[curr] = (dynamicTotalMap[curr] || 0) + amt;
                });
                const officialStr = Object.keys(offMap).length > 0 
                    ? Object.entries(offMap).map(([c, a]) => this._formatMoney(a, c)).join(' + ') 
                    : '-';

                // 🔥 Dinamik Toplam Tutar
                let displayTotalAmount = acc.totalAmount;
                if (items.length > 0) {
                    displayTotalAmount = Object.entries(dynamicTotalMap).map(([curr, amt]) => ({ amount: amt, currency: curr }));
                }

                const editBtnClass = 'btn btn-sm btn-light text-warning edit-btn action-btn';
                const editBtnStyle = 'cursor: pointer;';
                const editTitle = acc.status === 'paid' ? 'Fatura Bilgilerini Düzenle' : 'Düzenle';

                // 🔥 YENİ: Masraf Dekontu Üretme Butonu Mantığı
                let showMasrafBtn = false;
                if (acc.department === 'HUKUK') {
                    if (accType !== 'Hizmet') {
                        // KURAL 1: Hukuk Departmanı ve Tür Hizmet DEĞİLSE göster
                        showMasrafBtn = true;
                    } else {
                        // KURAL 2: Hukuk Departmanı, Tür Hizmet, FAKAT Kalemlerde 'Hukuk Danışmanlık' dışında bir şey varsa göster
                        const hasNonDanismanlik = (acc.items || []).some(i => i.fee_type !== 'Hukuk Danışmanlık');
                        if (hasNonDanismanlik) {
                            showMasrafBtn = true;
                        }
                    }
                }

                let masrafDekontuBtn = '';
                if (showMasrafBtn) {
                    masrafDekontuBtn = `
                        <div class="dropdown-divider mt-2 mb-2"></div>
                        <button class="dropdown-item generate-masraf-dekontu-btn action-btn font-weight-bold text-dark" data-id="${acc.id}" style="font-size: 0.85em; cursor: pointer;">
                            <i class="fas fa-file-invoice-dollar mr-2 text-warning" style="pointer-events: none;"></i> Masraf Dekontu Üret
                        </button>
                    `;
                }

                // 🔥 Debit Note Butonu (Renk ve tasarım düzeltildi)
                const debitNoteBtn = isForeignClient ? `
                    <div class="dropdown-divider mt-2 mb-2"></div>
                    <button class="dropdown-item generate-debit-note-btn action-btn font-weight-bold text-dark" data-id="${acc.id}" style="font-size: 0.85em; cursor: pointer;">
                        <i class="fas fa-file-invoice mr-2 text-primary" style="pointer-events: none;"></i> Debit Note Üret
                    </button>
                ` : '';

                const actionMenuHtml = `
                    <div class="dropdown">
                        <button class="btn btn-sm btn-light text-secondary rounded-circle" type="button" data-toggle="dropdown" aria-haspopup="true" aria-expanded="false" style="width: 32px; height: 32px; display: flex; align-items: center; justify-content: center;">
                            <i class="fas fa-ellipsis-v" style="pointer-events: none;"></i>
                        </button>
                        <div class="dropdown-menu dropdown-menu-right shadow-sm border-0 p-2" style="min-width: 150px;">
                            <div class="d-flex justify-content-center align-items-center" style="gap: 5px;">
                                <button class="btn btn-sm btn-light text-primary view-btn action-btn" data-id="${acc.id}" title="Görüntüle">
                                    <i class="fas fa-eye" style="pointer-events: none;"></i>
                                </button>
                                <button class="${editBtnClass}" data-id="${acc.id}" style="${editBtnStyle}" title="${editTitle}">
                                    <i class="fas fa-edit" style="pointer-events: none;"></i>
                                </button>
                                <button class="btn btn-sm btn-light text-danger delete-btn action-btn" data-id="${acc.id}" title="Sil">
                                    <i class="fas fa-trash-alt" style="pointer-events: none;"></i>
                                </button>
                            </div>
                            ${debitNoteBtn}
                            ${masrafDekontuBtn}
                        </div>
                    </div>
                `;

                // Ortak Dizi (Array) Kalan Tutar Hesaplaması
                let rem = acc.remainingAmount;
                
                // 🔥 ÇÖZÜM: Eğer status 'unpaid' (ödenmedi) ise, Kalan Tutarı HER ZAMAN dinamik (Tevkifatlı) hesapladığımız displayTotalAmount'a eşitliyoruz.
                if (acc.status === 'unpaid') {
                    rem = displayTotalAmount;
                }

                // Sadece statüsü 'paid' olanlar tam ödenmiş sayılır
                const isFullyPaid = acc.status === 'paid';

                let remainingHtml = '-';
                if (!isFullyPaid) {
                    remainingHtml = `<span class="text-danger font-weight-bold">${this._formatMoney(rem)}</span>`;
                } else {
                    remainingHtml = `<span class="text-success font-weight-bold">Tamamlandı</span>`;
                }

                // 🔥 YENİ: Debit Note ve Masraf Dekontu Tespiti ve Tıklanabilir Rozeti
                let debitNoteHtml = '';
                if (acc.files && acc.files.length > 0) {
                    // 1. Debit Note: sadece IPGate'in duzenledigi giden belgeyi goster.
                    // Partnerin bize gonderdigi fatura/debit, dosya adi 'debit' icerse bile
                    // sistemimizin olusturdugu debit_note belgesi sayilmamalidir.
                    const debitDoc = acc.files.find(f =>
                        String(f?.type ?? '').trim().toLowerCase() === 'debit_note'
                    );
                    if (debitDoc) {
                        const docUrl = debitDoc.url || debitDoc.content;
                        debitNoteHtml += `<a href="${docUrl}" target="_blank" class="badge badge-dark p-1 px-2 shadow-sm text-white mb-1 mr-1" title="Düzenlenen Debit Note'u Görüntüle" style="text-decoration: none;"><i class="fas fa-file-invoice-dollar mr-1"></i> Debit</a>`;
                    }

                    // 2. Masraf Dekontu Bul
                    const masrafDoc = acc.files.find(f => 
                        (f.type && f.type.toLowerCase().includes('masraf_dekontu')) || 
                        (f.name && f.name.toLowerCase().includes('masraf dekontu'))
                    );
                    if (masrafDoc) {
                        const docUrl = masrafDoc.url || masrafDoc.content;
                        debitNoteHtml += `<a href="${docUrl}" target="_blank" class="badge badge-info p-1 px-2 shadow-sm text-white mb-1 mr-1" title="Düzenlenen Masraf Dekontunu Görüntüle" style="text-decoration: none;"><i class="fas fa-file-invoice-dollar mr-1"></i> M.Dekontu</a>`;
                    }
                }

                if (activeTab === 'invoices') {
                    // 🔥 ÇÖZÜM 1: Kesim Tarihi (Sisteme kayıt) ve Fatura Tarihi (Resmi) olarak 2'ye ayrıldı
                    const kesimTarihi = acc.createdAt ? new Date(acc.createdAt).toLocaleDateString('tr-TR') : '-';
                    const faturaTarihi = acc.invoiceDate ? new Date(acc.invoiceDate).toLocaleDateString('tr-TR') : '-'; 
                    
                    // 🔥 DÜZELTME 1: Faturalar sekmesinde, faturanın kendi döviz cinsini (acc.currency) ve tutarını kullanmalıyız.
                    const invTotal = this._formatMoney(acc.totalAmount, acc.currency);
                    
                    // Fatura No'yu belirle
                    const displayInvoiceNo = acc.invoiceNo && acc.invoiceNo !== '-' ? acc.invoiceNo : (acc.kolaybiInvoiceId && acc.kolaybiInvoiceId !== 'undefined' ? acc.kolaybiInvoiceId : '-');
                    
                    // Durum Belirleme: Gelişmiş Akıllı Eşleştirme (KolayBi Sözlüğü)
                    let sysStatus = (acc.status || '').toLowerCase().trim(); 
                    let kStatus = (acc.kolaybiStatus || '').toLowerCase().trim(); 

                    let invStatusText = acc.kolaybiStatus || acc.status || 'Bilinmiyor';
                    let invStatusClass = 'badge-secondary';

                    const statusDictionary = {
                        'ready': 'Gönderime Hazır',
                        'preparing': 'Hazırlanıyor',
                        'in_queue': 'Kuyrukta İşleniyor',
                        'sending': 'GİB\'e Gönderiliyor',
                        'sent_to_qnb': 'Entegratöre (QNB) Gönderildi',
                        'sent_to_provider': 'Entegratöre İletildi',
                        'sent to provider': 'Entegratöre İletildi',
                        'sent_to_gib': 'GİB\'e Gönderildi',
                        'processed_in_gib': 'GİB Tarafından İşlendi',
                        'sent_to_receiver': 'Alıcıya Ulaştı',
                        'waiting_gib': 'GİB Onayı Bekleniyor',
                        'awaiting': 'Durum Bekleniyor',
                        'failed': 'İşlem Başarısız',
                        'sending_failed': 'Gönderim Başarısız',
                        'processing_failed': 'GİB İşleme Hatası',
                        'queue_failed': 'Kuyruk Hatası',
                        'cancelled': 'İptal Edildi',
                        'rejected': 'Karşı Taraf Reddetti',
                        'declined': 'Karşı Taraf Reddetti',
                        'approved': 'Kabul Edildi',
                        'accepted': 'Kabul Edildi',
                        'draft': 'Taslak',
                        'ready_to_send': 'Gönderime Hazır'
                    };

                    // Kelimelerin içinde geçip geçmediğini kontrol eden esnek yardımcı fonksiyon
                    const isMatch = (str, keywords) => keywords.some(k => str.includes(k));

                    // 1. İPTAL ve RED
                    if (isMatch(sysStatus, ['reject', 'decline', 'red']) || isMatch(kStatus, ['reject', 'decline', 'red'])) {
                        invStatusText = '<i class="fas fa-times-circle mr-1"></i> Reddedildi';
                        invStatusClass = 'badge-danger';
                    } 
                    else if (isMatch(sysStatus, ['cancel', 'iptal']) || isMatch(kStatus, ['cancel', 'iptal'])) {
                        invStatusText = '<i class="fas fa-ban mr-1"></i> İptal Edildi';
                        invStatusClass = 'badge-danger';
                    } 
                    // 2. BAŞARILI İŞLEMLER
                    else if (isMatch(sysStatus, ['approv', 'accept', 'kabul', 'onay']) || isMatch(kStatus, ['approv', 'accept', 'kabul', 'onay'])) {
                        invStatusText = '<i class="fas fa-check-circle mr-1"></i> Kabul Edildi';
                        invStatusClass = 'badge-success';
                    } 
                    else if (isMatch(kStatus, ['ulaştı', 'sent_to_receiver', 'delivered'])) {
                        invStatusText = '<i class="fas fa-check-double mr-1"></i> Alıcıya Ulaştı';
                        invStatusClass = 'badge-info text-white'; // 🔥 GÜNCELLEME: Rengi mavi/turkuaz yapıldı
                    } 
                    else if (isMatch(kStatus, ['işlendi', 'processed_in_gib', 'processed'])) {
                        invStatusText = '<i class="fas fa-check mr-1"></i> GİB\'de İşlendi';
                        invStatusClass = 'badge-success';
                    }
                    // 3. SÜRECİ DEVAM EDENLER
                    else if (isMatch(kStatus, ['gönderildi', 'sent_to_gib', 'sent_to_qnb', 'provider']) || sysStatus === 'sent') {
                        let txt = (kStatus.includes('qnb') || kStatus.includes('provider')) ? 'Entegratöre İletildi' : 'GİB\'e Gönderildi';
                        invStatusText = `<i class="fas fa-paper-plane mr-1"></i> ${txt}`;
                        invStatusClass = 'badge-primary';
                    } 
                    else if (isMatch(kStatus, ['bekliyor', 'waiting', 'awaiting'])) {
                        invStatusText = '<i class="fas fa-hourglass-half mr-1"></i> GİB Cevabı Bekleniyor';
                        invStatusClass = 'badge-info text-white';
                    } 
                    else if (isMatch(kStatus, ['kuyruk', 'queue', 'processing', 'işleniyor', 'sending'])) {
                        invStatusText = '<i class="fas fa-spinner fa-spin mr-1"></i> İşleniyor / Kuyrukta';
                        invStatusClass = 'badge-warning text-dark';
                    } 
                    // 4. TASLAK ve HATALAR
                    else if (sysStatus === 'draft' || sysStatus === 'ready_to_send' || isMatch(kStatus, ['taslak', 'draft', 'hazır', 'ready', 'preparing'])) {
                        invStatusText = '<i class="fas fa-file-alt mr-1"></i> Taslak';
                        invStatusClass = 'badge-secondary';
                    }
                    else if (isMatch(kStatus, ['hata', 'fail', 'error']) || isMatch(sysStatus, ['fail', 'error'])) {
                        invStatusText = '<i class="fas fa-exclamation-triangle mr-1"></i> Gönderim Hatası';
                        invStatusClass = 'badge-dark';
                    } 
                    else {
                        // Eğer hiçbir şarta uymadıysa SÖZLÜKTEN (Dictionary) direkt Türkçesini al
                        let translated = statusDictionary[kStatus] || statusDictionary[sysStatus] || (kStatus || sysStatus);
                        translated = translated.replace(/_/g, ' ').replace(/\b\w/g, l => l.toUpperCase());
                        invStatusText = `<i class="fas fa-info-circle mr-1"></i> ${translated}`;
                        invStatusClass = 'badge-light border text-dark';
                    }

                    // Fatura No Linki (Tıklanabilir olması için view-invoice-btn sınıfı var)
                    let invoiceNoHtml = `<span class="font-weight-bold text-primary">${displayInvoiceNo}</span>`;
                    if (acc.kolaybiUuid) {
                        invoiceNoHtml = `<a href="#" class="font-weight-bold text-success view-invoice-btn" data-id="${acc.id}" title="Resmi Faturayı Görüntüle" style="text-decoration: underline;">${displayInvoiceNo} <i class="fas fa-external-link-alt ml-1" style="font-size: 0.8em;"></i></a>`;
                    }

                    // Tahakkuk İçeriği (İlişkili Tahakkuklar)
                    let linkedAccrualsHtml = '<span class="text-muted">-</span>';
                    if (acc.accruals && acc.accruals.length > 0) {
                        const accList = acc.accruals.map(a => `<li class="mb-1 border-bottom pb-1"><strong>#${a.id}</strong> - ${a.task_title || a.subject || 'İşlem'} <br><small class="text-success">${this._formatMoney(a.total_amount || 0, a.currency)}</small></li>`).join('');
                        linkedAccrualsHtml = `<div class="dropdown"><button class="btn btn-sm btn-outline-info dropdown-toggle font-weight-bold" type="button" data-toggle="dropdown"><i class="fas fa-layer-group mr-1"></i> ${acc.accruals.length} İşlem</button><div class="dropdown-menu p-3 shadow" style="min-width: 300px; max-height: 250px; overflow-y: auto; white-space: normal;"><h6 class="dropdown-header px-0 text-primary border-bottom mb-2">Fatura İçeriği</h6><ul class="list-unstyled mb-0" style="font-size: 0.85em;">${accList}</ul></div></div>`;
                    }

                    // İşlem Menüsü
                    const viewKolaybiBtn = acc.kolaybiInvoiceId && acc.kolaybiInvoiceId !== 'undefined' ? `<a href="https://ofis.kolaybi.com/sales/invoices/sale_invoice/edit/${acc.kolaybiInvoiceId}" target="_blank" class="dropdown-item text-info"><i class="fas fa-external-link-alt mr-2"></i> KolayBi Panelinde Aç</a>` : '';
                    const syncBtn = `<a href="#" class="dropdown-item text-primary sync-invoice-btn" data-id="${acc.id}"><i class="fas fa-sync-alt mr-2"></i> Durumu Güncelle (Sync)</a>`;
                    const cancelBtn = acc.status === 'draft' ? `<a href="#" class="dropdown-item text-danger cancel-invoice-btn" data-id="${acc.id}"><i class="fas fa-trash-alt mr-2"></i> Faturayı Sil / İptal Et</a>` : `<span class="dropdown-item text-muted"><i class="fas fa-lock mr-2"></i> Sadece Taslaklar Silinebilir</span>`;
                    const actionMenuHtml = `<div class="dropdown"><button class="btn btn-sm btn-light text-secondary rounded-circle" type="button" data-toggle="dropdown"><i class="fas fa-ellipsis-v"></i></button><div class="dropdown-menu dropdown-menu-right shadow-sm border-0">${viewKolaybiBtn}${syncBtn}<div class="dropdown-divider"></div>${cancelBtn}</div></div>`;

                    const serialNumber = index + 1;

                    // 🔥 ÇÖZÜM 2: HTML Tablosundaki 10 başlığa denk gelecek 10 adet <td> hücresi eklendi!
                    return `
                    <tr>
                        <td><input type="checkbox" class="row-checkbox" data-id="${acc.id}" ${isSelected ? 'checked' : ''}></td>
                        <td class="font-weight-bold text-muted">${serialNumber}</td>
                        <td>${kesimTarihi}</td>
                        <td>${faturaTarihi}</td>
                        <td>${invoiceNoHtml}</td> 
                        <td><span class="font-weight-bold">${acc.clientName}</span></td>
                        <td>${linkedAccrualsHtml}</td>
                        <td><span class="badge ${invStatusClass}">${invStatusText}</span></td>
                        <td><span class="font-weight-bold text-success">${invTotal}</span></td>
                        <td class="text-center" style="overflow:visible;">${actionMenuHtml}</td>
                    </tr>`;
                }
                else if (activeTab === 'main') {
                    // Departman ve Tür rozetlerini yan yana ve şık almak için yeniden düzenledik
                    const deptBadgeInline = acc.department === 'HUKUK' 
                        ? `<span class="badge badge-dark shadow-sm"><i class="fas fa-balance-scale mr-1"></i> HUKUK</span>` 
                        : `<span class="badge badge-primary shadow-sm"><i class="fas fa-trademark mr-1"></i> EVREKA</span>`;
                    
                    // 🔥 BURASI EKSİKTİ: requiresInvoice false ise özel rozet bas
                    const efnDisplay = acc.requiresInvoice === false 
                        ? `<span class="badge badge-dark p-2 shadow-sm text-white"><i class="fas fa-ban mr-1"></i> Fatura Kesilmeyecek</span>`
                        : (efnHtml !== '-' ? efnHtml : `<span class="text-muted" style="font-size: 0.85em;"><i class="fas fa-file-invoice"></i> Fatura Kesilmedi</span>`);
                    const tfnDisplay = tfn !== '-' ? `<span class="text-muted ml-2" style="font-size: 0.8em;" title="TÜRKPATENT Fatura No"><i class="fas fa-receipt"></i> TP: ${tfn}</span>` : '';

                    return `
                    <tr class="align-middle border-bottom">
                        <td class="align-middle"><input type="checkbox" class="row-checkbox" data-id="${acc.id}" ${isSelected ? 'checked' : ''}></td>
                        
                        <td class="align-middle">
                            <div class="font-weight-bold text-dark" style="font-size: 1.05em;">#${acc.id}</div>
                            <div class="text-muted mt-1" style="font-size: 0.85em;"><i class="far fa-calendar-alt"></i> ${dateStr}</div>
                        </td>

                        <td class="align-middle">
                            <div class="d-flex align-items-center mb-1" style="gap: 5px;">
                                <span class="font-weight-bold text-dark" style="font-size: 1.05em;">${partyHtml}</span>
                                ${deptBadgeInline}
                                <span class="badge ${typeBadgeClass} shadow-sm">${accType}</span>
                            </div>
                            <div class="text-muted d-flex align-items-center flex-wrap" style="font-size: 0.85em; gap: 5px;">
                                <span class="badge badge-light border text-secondary" title="İşlem Alanı">${fieldDisplay}</span>
                                <a href="#" class="task-detail-link text-info font-weight-bold" data-task-id="${acc.taskId}" title="Bağlı İş/Görev">${taskDisplay}</a> 
                                <span>| ${relatedFileDisplay !== '-' ? relatedFileDisplay + ' - ' : ''}${subjectHtml}</span>
                            </div>
                        </td>

                        <td class="align-middle">
                            <div class="font-weight-bold text-primary mb-1" style="font-size: 1.15em;">
                                ${this._formatMoney(displayTotalAmount)} </div>
                            <div class="d-flex flex-column text-muted" style="font-size: 0.8em; gap: 2px;">
                                <span><i class="fas fa-briefcase text-secondary" style="width:14px"></i> Hizm: <span class="font-weight-bold">${serviceStr}</span></span>
                                <span><i class="fas fa-university text-secondary" style="width:14px"></i> Yans: <span class="font-weight-bold">${officialStr}</span></span>
                            </div>
                        </td>

                        <td class="align-middle">
                            <div class="d-flex align-items-center mb-2" style="gap: 8px;">
                                <span class="badge ${sCls} p-1 px-2" style="font-size:0.85em">${sTxt}</span>
                                ${debitNoteHtml}
                                <div style="font-size: 0.85em;">${remainingHtml}</div>
                            </div>
                            <div class="d-flex align-items-center">
                                ${efnDisplay}
                                ${tfnDisplay}
                            </div>
                        </td>

                        <td class="align-middle text-center">${actionMenuHtml}</td>
                    </tr>`;
                } else {
                    // Yurtdışı (Foreign) Sekmesi İçin Çizim
                    let paymentParty = acc.serviceInvoiceParty?.name || '-';
                    let documentHtml = '-';
                    if (acc.files && acc.files.length > 0) {
                        // Eski PDF belgelerinin tipi application/pdf, yeni gelen partner
                        // faturasinin tipi foreign_invoice'dir. Debit_note (bizim
                        // duzenledigimiz giden belge) burada yansitma belgesi degildir.
                        // Gelen partner faturasini diger PDF'lere tercih et.
                        const incomingDocs = acc.files.filter(f =>
                            String(f?.type || '').trim().toLowerCase() === 'foreign_invoice'
                        );
                        const legacyPdfDocs = acc.files.filter(f =>
                            String(f?.type || '').trim().toLowerCase() === 'application/pdf'
                        );
                        const pdfFiles = incomingDocs.length ? incomingDocs : legacyPdfDocs;

                        if (pdfFiles.length > 0) {
                            const lastPdf = pdfFiles[pdfFiles.length - 1];
                            const link = lastPdf.url || lastPdf.content;
                            documentHtml = `<a href="${link}" target="_blank" class="text-secondary" title="${lastPdf.name}"><i class="fas fa-file-contract fa-lg hover-primary"></i></a>`;
                        }
                    }

                    let advisorStatusHtml = acc.sentToAdvisor 
                        ? '<span class="badge badge-success">Evet</span>' 
                        : '<span class="badge badge-secondary">Hayır</span>';

                    let advisorSentAtHtml = '<span class="text-muted">-</span>';
                    if (acc.sentToAdvisor) {
                        if (acc.advisorSentAt) {
                            const advisorDate = new Date(acc.advisorSentAt);
                            if (!Number.isNaN(advisorDate.getTime())) {
                                const datePart = advisorDate.toLocaleDateString('tr-TR');
                                const timePart = advisorDate.toLocaleTimeString('tr-TR', { hour: '2-digit', minute: '2-digit' });
                                advisorSentAtHtml = `<span class="text-secondary"><i class="far fa-calendar-check mr-1"></i>${datePart} ${timePart}</span>`;
                            }
                        } else {
                            // advisor_sent_at alanı eklenmeden önce gönderilmiş eski kayıtların kesin tarihi bulunmuyor.
                            advisorSentAtHtml = '<span class="text-muted small" title="Bu kayıt tarih alanı eklenmeden önce mali müşavire gönderilmiş.">Eski kayıt</span>';
                        }
                    }

                    // 🔥 YURTDIŞI ÖDEMEYE ÖZEL DURUM VE KALAN TUTAR HESAPLAMASI
                    let expectedForeignTotals = {}; 
                    let remainingForeignTotals = {};
                    let isFullyPaidForeign = true;
                    let hasAnyForeignDebt = false;

                    // 1. KURAL: Doğrudan "Yurtdışı Maliyet" türündeki kalemleri ara
                    let foreignItems = (acc.items || []).filter(i => i.fee_type === 'Yurtdışı Maliyet');
                    
                    // 2. KURAL: Eğer "Yurtdışı Maliyet" yoksa, SADECE "Hizmet" olmayan kalemleri topla (Para birimi ne olursa olsun)
                    if (foreignItems.length === 0) {
                        foreignItems = (acc.items || []).filter(i => i.fee_type !== 'Hizmet');
                    }
                    
                    if (foreignItems.length > 0) {
                        // 3. Bu kalemleri kendi para birimlerine göre topla
                        foreignItems.forEach(i => {
                            const c = i.currency || 'EUR';
                            const amt = Number(i.total_amount) || 0;
                            const vatMult = acc.applyVatToOfficialFee ? (1 + (Number(i.vat_rate || acc.vatRate || 0) / 100)) : 1;
                            expectedForeignTotals[c] = (expectedForeignTotals[c] || 0) + (amt * vatMult);
                        });
                    } else {
                        // Geriye dönük uyumluluk: Çok eski kayıtlarda items yoksa resmi ücreti baz al
                        const c = acc.officialFee?.currency || 'EUR';
                        const amt = parseFloat(acc.officialFee?.amount) || 0;
                        const vatMult = acc.applyVatToOfficialFee ? (1 + (acc.vatRate || 0) / 100) : 1;
                        if(amt > 0) expectedForeignTotals[c] = amt * vatMult;
                    }

                    // 4. ve 5. Adım: Yeni Veritabanı Kolonundan Kalan Bakiyeyi Oku ve Statüyü Belirle
                    let fStatusTxt = 'Ödenmedi';
                    let fStatusCls = 'status-unpaid bg-danger text-white';
                    
                    if (acc.foreignStatus === 'paid') {
                        fStatusTxt = 'Ödendi';
                        fStatusCls = 'status-paid bg-success text-white';
                    } else if (acc.foreignStatus === 'partially_paid') {
                        fStatusTxt = 'K.Ödendi';
                        fStatusCls = 'status-partially-paid bg-warning text-dark';
                    }

                    const foreignStatusHtml = `<span class="badge ${fStatusCls}">${fStatusTxt}</span> ${debitNoteHtml}`;

                    let fPaymentDateHtml = '-';
                    if ((acc.foreignStatus === 'paid' || acc.foreignStatus === 'partially_paid') && acc.foreignPaymentDate) {
                        if (acc.foreignPaymentDate.includes('.')) fPaymentDateHtml = acc.foreignPaymentDate;
                        else fPaymentDateHtml = new Date(acc.foreignPaymentDate).toLocaleDateString('tr-TR');
                    }
                    
                    const remTexts = [];
                    if (acc.foreignStatus !== 'paid') {
                        // Yeni veritabanı kolonu: foreignRemainingAmount (Eski veriler için fallback olarak expectedForeignTotals kullanılır)
                        let remArr = [];
                        if (Array.isArray(acc.foreignRemainingAmount) && acc.foreignRemainingAmount.length > 0) {
                            remArr = acc.foreignRemainingAmount;
                        } else {
                            remArr = Object.entries(expectedForeignTotals).map(([c, a]) => ({currency: c, amount: a}));
                        }

                        remArr.forEach(item => {
                            if (Number(item.amount) > 0.01) remTexts.push(this._formatMoney(item.amount, item.currency)); 
                        });
                    }

                    const foreignRemainingHtml = (acc.foreignStatus === 'paid' || remTexts.length === 0)
                        ? `<span class="text-success font-weight-bold">Tamamlandı</span>` 
                        : `<span class="text-danger font-weight-bold">${remTexts.join(' + ')}</span>`;

                    return `
                    <tr>
                        <td><input type="checkbox" class="row-checkbox" data-id="${acc.id}" ${isSelected ? 'checked' : ''}></td>
                        <td><a href="#" class="view-btn text-primary font-weight-bold" data-id="${acc.id}" title="Tahakkuk Detayını Görüntüle">#${acc.id}</a></td>
                        <td class="text-secondary"><i class="far fa-calendar-plus mr-1"></i>${dateStr}</td>
                        <td>${foreignStatusHtml}</td>
                        <td class="text-secondary"><i class="far fa-calendar-alt mr-1"></i>${acc.foreignPaymentDate ? new Date(acc.foreignPaymentDate).toLocaleDateString('tr-TR') : '-'}</td>
                        <td><a href="#" class="task-detail-link" data-task-id="${acc.taskId}">${taskDisplay}</a></td>
                        <td>${paymentParty}</td>
                        <td>${officialStr}</td>
                        <td>${foreignRemainingHtml}</td>
                        <td>${documentHtml}</td>
                        <td class="text-center">${advisorStatusHtml}</td>
                        <td>${advisorSentAtHtml}</td>
                    </tr>`;
                }

            } catch (err) {
                console.error(`Satır çizim hatası (ID: ${acc.id}):`, err);
                return `<tr><td colspan="15" class="text-danger text-center font-weight-bold">⚠️ Hatalı Veri Formatı (ID: ${acc.id})</td></tr>`;
            }
        }).join('');

        if (targetBody) targetBody.innerHTML = rowsHtml;
        this.updateBulkActionsVisibility(selectedIds, activeTab);
    }

    initEditModal(accrual, personList, epatsDocument = null) {
        if (!accrual) return;

        if (!this.editFormManager) {
            this.editFormManager = new AccrualFormManager('editAccrualFormContainer', 'edit', personList);
            this.editFormManager.render();
        } else {
            this.editFormManager.persons = personList;
            this.editFormManager.render(); 
        }

        document.getElementById('editAccrualId').value = accrual.id;
        document.getElementById('editAccrualTaskTitleDisplay').value = accrual.taskTitle || '';
        
        this.editFormManager.reset();
        this.editFormManager.setData(accrual);
        
        // 🔥 LOGLU YAPI
        console.log(`\n[DEBUG-DOC] --- BELGE ARAMA BAŞLADI ---`);
        console.log(`[DEBUG-DOC] Tahakkuk Objyesi:`, accrual);

        if (epatsDocument) {
            console.log(`[DEBUG-DOC] ✅ Belge zaten parametre olarak gelmiş, gösteriliyor.`);
            this.editFormManager.showEpatsDoc(epatsDocument);
        } else if (accrual.taskId && accrual.taskId !== 'null' && accrual.taskId !== 'undefined') {
            
            console.log(`[DEBUG-DOC] 1. Supabase'den tahakkuk görevi (ID: ${accrual.taskId}) çekiliyor...`);
            
        supabase.from('tasks').select('details').eq('id', accrual.taskId).single()
            .then(({data, error}) => {
                if (error) {
                    console.error("[DEBUG-DOC] ❌ Tahakkuk işi çekilirken hata:", error.message);
                    return;
                }
                
                if (data && data.details) {
                    let pDetails = typeof data.details === 'string' ? JSON.parse(data.details) : data.details;
                    const targetTaskId = pDetails.parent_task_id || pDetails.relatedTaskId || accrual.taskId;
                    
                    console.log(`[DEBUG-DOC] 3. Aranacak Asıl Görev ID'si (Target Task ID): ${targetTaskId}`);
                    
                    // 🔥 ÇÖZÜM 1: Önce Parent Task'ın kendisine (JSON içine) bakıyoruz, yoksa task_documents tablosuna iniyoruz!
                    supabase.from('tasks').select('details, documents').eq('id', targetTaskId).single()
                    .then(({data: pTask}) => {
                        let epatsDoc = null;
                        
                        if (pTask) {
                            // 1. documents array'inde ara
                            if (pTask.documents && Array.isArray(pTask.documents)) {
                                epatsDoc = pTask.documents.find(d => d.type === 'epats_document' || d.type === 'court_filed_pdf');
                            }
                            // 2. details JSON'ında ara
                            if (!epatsDoc && pTask.details) {
                                let pd = typeof pTask.details === 'string' ? JSON.parse(pTask.details) : pTask.details;
                                if (pd.documents && Array.isArray(pd.documents)) {
                                    epatsDoc = pd.documents.find(d => d.type === 'epats_document' || d.type === 'court_filed_pdf');
                                }
                            }
                        }

                        // JSON içinde bulduysak gönder
                        if (epatsDoc) {
                            console.log(`[DEBUG-DOC] ✅ JSON'dan EPATS Belgesi Bulundu:`, epatsDoc);
                            this.editFormManager.showEpatsDoc(epatsDoc);
                        } else {
                            // JSON'da yoksa eski task_documents tablosuna bak
                            console.log(`[DEBUG-DOC] 4. task_documents tablosunda aranıyor...`);
                            supabase.from('task_documents')
                                .select('document_name, document_url, document_type')
                                .eq('task_id', targetTaskId)
                                .order('uploaded_at', { ascending: false })
                            .then(({data: docData, error: docError}) => {
                                if (docData && docData.length > 0) {
                                    const targetDoc = docData.find(d => d.document_type === 'epats_document' || d.document_type === 'court_filed_pdf')
                                        || docData.find(d => !['petition', 'petition_previous'].includes(d.document_type))
                                        || docData[0];
                                    console.log(`[DEBUG-DOC] ✅ task_documents tablosundan Belge Seçildi:`, targetDoc);
                                    this.editFormManager.showEpatsDoc({
                                        url: targetDoc.document_url,
                                        name: targetDoc.document_name
                                    });
                                } else {
                                    console.warn(`[DEBUG-DOC] ⚠️ EPATS hiçbir yerde bulunamadı!`);
                                    this.editFormManager.showEpatsDoc(null);
                                }
                            });
                        }
                    });
                }
            }).catch(err => console.error("[DEBUG-DOC] ❌ Yakalanamayan hata:", err));
        } else {
             console.log(`[DEBUG-DOC] ⚠️ Tahakkuk kaydında taskId yok veya geçersiz!`);
        }

        this.editModal.classList.add('show');
    }

    showViewDetailModal(accrual) {
        if (!accrual) return;

        const body = this.viewModal.querySelector('.modal-body-content');
        const title = document.getElementById('viewAccrualTitle');
        if(title) title.style.display = 'none';

        const dFmt = (d) => { try { return d ? new Date(d).toLocaleDateString('tr-TR') : '-'; } catch{return '-'} };
        
        let statusText = 'Bilinmiyor', statusBadge = 'badge-secondary';
        if(accrual.status === 'paid') { statusText = 'Ödendi'; statusBadge = 'badge-success'; }
        else if(accrual.status === 'unpaid') { statusText = 'Ödenmedi'; statusBadge = 'badge-danger'; }
        else if(accrual.status === 'partially_paid') { statusText = 'Kısmen Ödendi'; statusBadge = 'badge-warning text-dark'; }

        // 🔥 DEKONT ROZETİ VE LİSTELEME MANTIĞI BURADA
        let filesHtml = '';
        if (accrual.files && accrual.files.length > 0) {
            filesHtml = accrual.files.map(f => `
                <div class="d-flex align-items-center justify-content-between p-2 mb-2 border rounded bg-light">
                    <div class="d-flex align-items-center">
                        <i class="fas ${f.type === 'Ödeme Dekontu' ? 'fa-receipt text-success' : 'fa-file-pdf text-danger'} fa-lg mr-3"></i>
                        <span class="text-dark font-weight-bold" style="font-size: 0.95em;">${f.type === 'Ödeme Dekontu' ? 'Ödeme Dekontu' : f.name}</span>
                        ${f.type === 'Ödeme Dekontu' ? '<span class="badge badge-success ml-2">Dekont</span>' : ''}
                    </div>
                    <div class="d-flex align-items-center">
                        <a href="${f.content || f.url}" target="_blank" class="btn btn-sm btn-outline-primary"><i class="fas fa-download mr-1"></i> İndir</a>
                        <button type="button" class="btn btn-sm btn-outline-danger delete-document-btn ml-1" data-id="${f.id}" data-url="${f.content || f.url}" data-accrual-id="${accrual.id}" title="Belgeyi Sil">
                            <i class="fas fa-trash-alt" style="pointer-events: none;"></i>
                        </button>
                    </div>
                </div>
            `).join('');
        } else {
            filesHtml = '<span class="text-muted small">Ekli belge bulunmamaktadır.</span>';
        }

        const tfn = accrual.tpeInvoiceNo || '-';
        const efn = accrual.evrekaInvoiceNo || '-';
        const description = accrual.description || '-';
        // Faturaya giden metni sistem içi tahakkuk notundan ayrı göster.
        const invoiceDescriptionRaw = accrual.invoiceDescription ?? accrual.invoice_description ?? '';
        const escapeInvoiceDescription = value => String(value).replace(/[&<>"']/g, char => ({
            '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
        })[char]);
        const invoiceDescription = invoiceDescriptionRaw.trim()
            ? escapeInvoiceDescription(invoiceDescriptionRaw)
            : '<span class="text-muted">Fatura açıklaması girilmemiş.</span>';
        const orderCode = accrual.orderCode || '-';
        const tpParty = accrual.tpInvoiceParty?.name || '-';
        const foreignParty = accrual.serviceInvoiceParty?.name || '-';
        const applyVatToOfficial = accrual.applyVatToOfficialFee ? 'Evet' : 'Hayır';

        const offFeeStr = accrual.officialFee ? this._formatMoney(accrual.officialFee) : '0 TRY';
        const srvFeeStr = accrual.serviceFee ? this._formatMoney(accrual.serviceFee) : '0 TRY';
        const totalStr = this._formatMoney(accrual.totalAmount);
        const remainingStr = this._formatMoney(accrual.remainingAmount);

        let itemsHtml = '';
        if (accrual.items && accrual.items.length > 0) {
            itemsHtml = accrual.items.map(i => {
                const qty = Number(i.quantity) || 1;
                const unitPrice = Number(i.unit_price) || 0;
                const vat = Number(i.vat_rate) || 0;
                const total = Number(i.total_amount) || 0;
                const curr = i.currency || 'TRY';
                
                return `
                <div class="d-flex justify-content-between mb-2 pb-2 border-bottom" style="font-size: 0.9em;">
                    <div class="d-flex flex-column">
                        <span class="font-weight-bold text-dark">${i.item_name || '-'} <span class="badge badge-light text-muted ml-1 border">${i.fee_type || '-'}</span></span>
                        <span class="text-muted" style="font-size: 0.85em;">${qty} x ${this._formatMoney(unitPrice, curr)} (KDV: %${vat})</span>
                    </div>
                    <strong class="text-dark align-self-center">${this._formatMoney(total, curr)}</strong>
                </div>`;
            }).join('');
        } else {
            itemsHtml = `
                <div class="d-flex justify-content-between mb-3 pb-2 border-bottom">
                    <span class="text-secondary">Resmi Ücret:</span>
                    <strong class="text-dark">${offFeeStr}</strong>
                </div>
                <div class="d-flex justify-content-between mb-3 pb-2 border-bottom">
                    <span class="text-secondary">Hizmet/Masraf:</span>
                    <strong class="text-dark">${srvFeeStr}</strong>
                </div>
                <div class="d-flex justify-content-between mb-3 pb-2 border-bottom">
                    <span class="text-secondary">KDV Oranı:</span>
                    <strong class="text-dark">%${accrual.vatRate || 0} <small class="text-muted font-weight-normal">(Resmiye Dahil: ${applyVatToOfficial})</small></strong>
                </div>
            `;
        }

        body.innerHTML = `
            <div class="container-fluid p-0" style="font-size: 0.95rem; color: #333;">
                
                <div class="d-flex justify-content-between align-items-center mb-4 border-bottom pb-3">
                    <h4 class="m-0 font-weight-bold text-dark">Tahakkuk Özeti <span class="text-muted ml-2" style="font-size: 0.6em; font-weight: normal;">#${accrual.id}</span></h4>
                    <span class="badge ${statusBadge} p-2 px-3" style="font-size: 0.9rem;">${statusText}</span>
                </div>

                <div class="row">
                    <div class="col-md-7">
                        <div class="card mb-4 shadow-sm border-0" style="border: 1px solid #e0e0e0 !important;">
                            <div class="card-header bg-light font-weight-bold text-dark border-bottom">
                                <i class="fas fa-info-circle mr-2 text-primary"></i>Genel Bilgiler
                            </div>
                            <div class="card-body p-3">
                                <p class="mb-3"><strong>İlgili İş/Konu:</strong> <span class="ml-2">${accrual.taskTitle || accrual.subject || '-'}</span></p>
                                <p class="mb-3"><strong>Tür:</strong> <span class="ml-2 text-uppercase text-secondary">${accrual.type || 'Hizmet'}</span> ${accrual.isForeignTransaction ? '<span class="badge badge-danger ml-2">Yurtdışı İşlem</span>' : ''}</p>
                                <p class="mb-3"><strong>Müvekkil/TP Kişisi:</strong> <span class="ml-2">${tpParty}</span></p>
                                ${accrual.isForeignTransaction ? `<p class="mb-3"><strong>Yurtdışı Ödeme Tarafı:</strong> <span class="ml-2 text-primary font-weight-bold">${foreignParty}</span></p>` : ''}
                                <div class="row border-top pt-3 mt-1">
                                    <div class="col-4"><p class="mb-0"><strong>Sipariş No/SAS:</strong> ${orderCode}</p></div>
                                    <div class="col-4"><p class="mb-0"><strong>TPE Fatura No:</strong> ${tfn}</p></div>
                                    <div class="col-4"><p class="mb-0"><strong>EVREKA Fatura:</strong> ${efn}</p></div>
                                </div>
                            </div>
                        </div>

                        <div class="card mb-4 shadow-sm border-0" style="border: 1px solid #e0e0e0 !important;">
                            <div class="card-header bg-light font-weight-bold text-dark border-bottom">
                                <i class="fas fa-edit mr-2 text-warning"></i>Tahakkuk Açıklaması / Notu
                            </div>
                            <div class="card-body p-3">
                                <p class="mb-0 text-dark" style="white-space: pre-wrap; line-height: 1.6;">${description}</p>
                            </div>
                        </div>
                        
                        <div class="card mb-4 shadow-sm border-0" style="border: 1px solid #e0e0e0 !important;">
                            <div class="card-header bg-light font-weight-bold text-primary border-bottom">
                                <i class="fas fa-file-invoice mr-2"></i>Fatura Açıklaması <small class="text-muted font-weight-normal">(Müşteriye Gider)</small>
                            </div>
                            <div class="card-body p-3">
                                <p class="mb-0 text-dark" style="white-space: pre-wrap; overflow-wrap: anywhere; line-height: 1.6;">${invoiceDescription}</p>
                            </div>
                        </div>

                        <div class="card mb-4 shadow-sm border-0" style="border: 1px solid #e0e0e0 !important;">
                            <div class="card-header bg-light font-weight-bold text-dark border-bottom">
                                <i class="fas fa-folder-open mr-2 text-info"></i>Ekli Belgeler
                            </div>
                            <div class="card-body p-3">
                                ${filesHtml}
                            </div>
                        </div>
                    </div>

                    <div class="col-md-5">
                        <div class="card mb-4 shadow-sm border-0" style="border: 1px solid #e0e0e0 !important;">
                            <div class="card-header bg-light font-weight-bold text-dark border-bottom">
                                <i class="fas fa-coins mr-2 text-success"></i>Finansal Detaylar
                            </div>
                            <div class="card-body p-3">
                                <div class="mb-3">
                                    <h6 class="text-secondary font-weight-bold border-bottom pb-2 mb-3">Kalem Detayları</h6>
                                    ${itemsHtml}
                                </div>
                                <div class="d-flex justify-content-between mb-3 pt-2">
                                    <span class="font-weight-bold text-primary">GENEL TOPLAM:</span>
                                    <strong class="text-primary" style="font-size: 1.2em;">${totalStr}</strong>
                                </div>
                                <div class="d-flex justify-content-between p-3 mt-3 rounded ${accrual.status === 'paid' ? 'bg-success text-white' : 'bg-warning text-dark'}">
                                    <span class="font-weight-bold">KALAN TUTAR (ÖDENECEK):</span>
                                    <strong style="font-size: 1.25em;">${remainingStr}</strong>
                                </div>
                            </div>
                        </div>
                        
                        <div class="card mb-4 shadow-sm border-0" style="border: 1px solid #e0e0e0 !important;">
                            <div class="card-header bg-light font-weight-bold text-dark border-bottom">
                                <i class="far fa-calendar-alt mr-2 text-secondary"></i>Tarih Bilgileri
                            </div>
                            <div class="card-body p-3">
                                <p class="mb-3"><strong>Oluşturma:</strong> <span class="ml-2">${dFmt(accrual.createdAt)}</span></p>
                                <p class="${accrual.isForeignTransaction ? 'mb-3' : 'mb-0'}"><strong>Müvekkil Ödeme Tarihi:</strong> <span class="ml-2">${accrual.paymentDate ? dFmt(accrual.paymentDate) : '-'}</span></p>
                                ${accrual.isForeignTransaction 
                                    ? `<p class="mb-0 text-danger"><strong>Yurtdışı Ödeme Tarihi:</strong> <span class="ml-2 font-weight-bold text-dark">${accrual.foreignPaymentDate ? dFmt(accrual.foreignPaymentDate) : '-'}</span></p>` 
                                    : ''}
                            </div>
                        </div>
                    </div>
                </div>
            </div>
        `;
        this.viewModal.classList.add('show');
    }

    showPaymentModal(selectedAccrualsList, activeTab = 'main') {
        document.getElementById('paidAccrualCount').textContent = selectedAccrualsList.length;
        
        const dateInput = document.getElementById('paymentDate');
        const today = new Date();
        const dd = String(today.getDate()).padStart(2, '0');
        const mm = String(today.getMonth() + 1).padStart(2, '0');
        const yyyy = today.getFullYear();
        
        dateInput.value = `${dd}.${mm}.${yyyy}`;
        if (dateInput._flatpickr) {
            dateInput._flatpickr.setDate(today, true);
        }

        document.getElementById('paymentReceiptFileList').innerHTML = '';

        const localArea = document.getElementById('detailedPaymentInputs');
        const foreignArea = document.getElementById('foreignPaymentInputs');

        if(localArea) localArea.style.display = 'none';
        if(foreignArea) foreignArea.style.display = 'none';

        if (selectedAccrualsList.length === 1) {
            const acc = selectedAccrualsList[0];

            if (activeTab === 'foreign') {
                if(foreignArea) foreignArea.style.display = 'block';

                // 🔥 2. ÇÖZÜM: Modal açıldığında en baştan hesaplamak yerine Yeni Kolondan Kalan Bakiyeyi Oku
                let currentRemainingArr = [];
                if (Array.isArray(acc.foreignRemainingAmount) && acc.foreignRemainingAmount.length > 0) {
                    currentRemainingArr = acc.foreignRemainingAmount;
                } else {
                    // Veritabanında (kolonda) henüz bakiye yoksa (ilk defa açılıyorsa) asıl fatura toplamını hesapla
                    let expectedMap = {};
                    let foreignItems = (acc.items || []).filter(i => i.fee_type === 'Yurtdışı Maliyet');
                    if (foreignItems.length === 0) foreignItems = (acc.items || []).filter(i => i.fee_type !== 'Hizmet');

                    if (foreignItems.length > 0) {
                        foreignItems.forEach(i => {
                            const c = i.currency || 'EUR';
                            const amt = Number(i.total_amount) || 0;
                            const vatMult = acc.applyVatToOfficialFee ? (1 + (Number(i.vat_rate || acc.vatRate || 0) / 100)) : 1;
                            expectedMap[c] = (expectedMap[c] || 0) + (amt * vatMult);
                        });
                    } else {
                        const c = acc.officialFee?.currency || 'EUR';
                        const amt = parseFloat(acc.officialFee?.amount) || 0;
                        const vatMult = acc.applyVatToOfficialFee ? (1 + (acc.vatRate || 0) / 100) : 1;
                        if(amt > 0) expectedMap[c] = amt * vatMult;
                    }
                    Object.entries(expectedMap).forEach(([c, a]) => {
                        currentRemainingArr.push({ currency: c, amount: a });
                    });
                }

                // Ekranda gösterilecek rozet ve inputları kalan bakiyeye göre hazırla
                let groupedInputs = {};
                const remTexts = [];

                currentRemainingArr.forEach((rem, idx) => {
                    const c = rem.currency;
                    const amt = Number(rem.amount) || 0;
                    
                    if (amt > 0.01) {
                        remTexts.push(this._formatMoney(amt, c));
                        
                        groupedInputs['rem_' + c] = { 
                            label: 'Kalan Bakiye Tutarı', 
                            curr: c, 
                            amount: amt, 
                            rawType: 'rem' 
                        };
                    }
                });

                document.getElementById('foreignTotalBadge').textContent = remTexts.length > 0 ? remTexts.join(' + ') : '0 EUR';

                const payFullCb = document.getElementById('payFullForeign');
                const splitInputs = document.getElementById('foreignSplitInputs');
                
                if (splitInputs) {
                    let html = '';
                    Object.values(groupedInputs).forEach((g, index) => {
                        let safeId = 'manualForeignRem_' + index;
                        html += `
                            <div class="form-group mb-3">
                                <label class="small text-muted font-weight-bold">${g.label} <span class="text-info">(${g.curr})</span></label>
                                <div class="input-group input-group-sm">
                                    <input type="number" id="${safeId}" class="form-control foreign-manual-input" data-curr="${g.curr}" data-rawtype="${g.rawType}" value="0" max="${g.amount.toFixed(2)}">
                                    <div class="input-group-append">
                                        <span class="input-group-text font-weight-bold">${g.curr}</span>
                                    </div>
                                </div>
                                <small class="text-success mt-1 d-block">Ödenecek Maksimum Bakiye: ${this._formatMoney(g.amount, g.curr)}</small>
                            </div>
                        `;
                    });
                    splitInputs.innerHTML = html;
                }
                
                if(payFullCb) payFullCb.checked = true;
                if(splitInputs) splitInputs.style.display = 'none';
                } else {
                if(localArea) {
                    localArea.style.display = 'block';
                    let html = '';

                    // 1. Resmi Ücret Kartları (Dövize Göre Dinamik)
                    Object.entries(acc.dynamicOffMap || {}).forEach(([curr, amt]) => {
                        if (amt > 0.01) {
                            html += `
                            <div class="card mb-3 border-secondary shadow-sm">
                                <div class="card-header bg-light d-flex justify-content-between align-items-center p-2">
                                    <span class="font-weight-bold text-secondary"><i class="fas fa-university mr-1"></i> Resmi Ücret / Masraf (${curr})</span>
                                    <span class="badge badge-secondary p-1 px-2" style="font-size:1em;">${this._formatMoney(amt, curr)}</span>
                                </div>
                                <div class="card-body p-2">
                                    <div class="custom-control custom-checkbox mb-2">
                                        <input type="checkbox" class="custom-control-input local-pay-full-cb" id="payFullOff_${curr}" data-type="off" data-curr="${curr}">
                                        <label class="custom-control-label font-weight-bold" for="payFullOff_${curr}">Tamamını Öde</label>
                                    </div>
                                    <div class="input-group input-group-sm local-manual-input-container" id="manualOffContainer_${curr}">
                                        <div class="input-group-prepend"><span class="input-group-text font-weight-bold bg-white">Ödenen Tutar</span></div>
                                        <input type="number" class="form-control local-manual-input font-weight-bold text-primary" data-type="off" data-curr="${curr}" value="" max="${amt.toFixed(2)}" placeholder="Tutar girin...">
                                        <div class="input-group-append"><span class="input-group-text font-weight-bold">${curr}</span></div>
                                    </div>
                                </div>
                            </div>`;
                        }
                    });

                    // 2. Hizmet Bedeli Kartları (Dövize Göre Dinamik)
                    Object.entries(acc.dynamicSrvMap || {}).forEach(([curr, amt]) => {
                        if (amt > 0.01) {
                            html += `
                            <div class="card mb-3 border-primary shadow-sm">
                                <div class="card-header bg-light d-flex justify-content-between align-items-center p-2">
                                    <span class="font-weight-bold text-primary"><i class="fas fa-briefcase mr-1"></i> Hizmet Bedeli (${curr})</span>
                                    <span class="badge badge-primary p-1 px-2" style="font-size:1em;">${this._formatMoney(amt, curr)}</span>
                                </div>
                                <div class="card-body p-2">
                                    <div class="custom-control custom-checkbox mb-2">
                                        <input type="checkbox" class="custom-control-input local-pay-full-cb" id="payFullSrv_${curr}" data-type="srv" data-curr="${curr}">
                                        <label class="custom-control-label font-weight-bold" for="payFullSrv_${curr}">Tamamını Öde</label>
                                    </div>
                                    <div class="input-group input-group-sm local-manual-input-container" id="manualSrvContainer_${curr}">
                                        <div class="input-group-prepend"><span class="input-group-text font-weight-bold bg-white">Ödenen Tutar</span></div>
                                        <input type="number" class="form-control local-manual-input font-weight-bold text-primary" data-type="srv" data-curr="${curr}" value="" max="${amt.toFixed(2)}" placeholder="Tutar girin...">
                                        <div class="input-group-append"><span class="input-group-text font-weight-bold">${curr}</span></div>
                                    </div>
                                </div>
                            </div>`;
                        }
                    });

                    if (html === '') {
                        html = '<div class="alert alert-success text-center font-weight-bold"><i class="fas fa-check-circle mr-2"></i> Kapatılacak bakiye bulunmuyor.</div>';
                    }

                    localArea.innerHTML = html;

                    // Checkbox etkileşimleri
                    localArea.querySelectorAll('.local-pay-full-cb').forEach(cb => {
                        cb.addEventListener('change', (e) => {
                            const type = e.target.dataset.type;
                            const curr = e.target.dataset.curr;
                            const container = document.getElementById(`manual${type === 'off' ? 'Off' : 'Srv'}Container_${curr}`);
                            const input = container.querySelector('input');
                            if (e.target.checked) {
                                container.style.display = 'none';
                            } else {
                                container.style.display = 'flex';
                                input.value = '';
                                input.focus();
                            }
                        });
                    });
                }
            }
        }
        
        this.paymentModal.classList.add('show');
    }

    showTaskDetailLoading() {
        this.taskDetailModal.classList.add('show');
        document.getElementById('modalTaskTitle').textContent = 'Yükleniyor...';
        this.taskDetailManager.showLoading();
    }
    
    updateTaskDetailContent(task, extraData) {
        document.getElementById('modalTaskTitle').textContent = `İş Detayı (${task.id})`;
        this.taskDetailManager.render(task, extraData);
    }

    updateTaskDetailError(msg) {
        this.taskDetailManager.showError(msg);
    }

    updateBulkActionsVisibility(hasSelectionOrSelectedIds, activeTab = 'main') {
        if (!this.bulkActions) return;
        
        let hasSelection = false;
        let selectedIds = new Set();
        
        // Gelen verinin boolean (eski yapı) veya Set objesi (yeni yapı) olmasını destekliyoruz
        if (typeof hasSelectionOrSelectedIds === 'boolean') {
            hasSelection = hasSelectionOrSelectedIds;
        } else if (hasSelectionOrSelectedIds && typeof hasSelectionOrSelectedIds.size === 'number') {
            hasSelection = hasSelectionOrSelectedIds.size > 0;
            selectedIds = hasSelectionOrSelectedIds;
        }

        const btnCreateInvoice = document.getElementById('bulkCreateInvoiceBtn');
        const btnMarkPaid = document.getElementById('bulkMarkPaidBtn');
        const btnMarkUnpaid = document.getElementById('bulkMarkUnpaidBtn');
        const btnSendAdvisor = document.getElementById('bulkSendAdvisorBtn');
        const btnSyncAll = document.getElementById('btnSyncAllInvoices');

        // 🔥 YENİ: Seçilen tahakkukların ödenme durumunu kontrol et
        let isAllPaid = false;
        let isAllUnpaid = false;

        if (hasSelection && selectedIds.size > 0 && this.currentData) {
            const selectedItems = this.currentData.filter(a => selectedIds.has(String(a.id)));
            if (selectedItems.length > 0) {
                if (activeTab === 'foreign') {
                    isAllPaid = selectedItems.every(a => a.foreignStatus === 'paid');
                    isAllUnpaid = selectedItems.every(a => a.foreignStatus === 'unpaid');
                } else {
                    isAllPaid = selectedItems.every(a => a.status === 'paid');
                    isAllUnpaid = selectedItems.every(a => a.status === 'unpaid');
                }
            }
        }

        // Butonların pasiflik/görünürlük durumlarını yöneten yardımcı fonksiyon
        const applyBtnState = (btn, isHidden, isDisabled) => {
            if (!btn) return;
            if (isHidden) {
                btn.style.display = 'none';
            } else {
                btn.style.display = 'inline-block';
                btn.disabled = isDisabled;
                btn.style.opacity = isDisabled ? '0.5' : '1';
                btn.style.cursor = isDisabled ? 'not-allowed' : 'pointer';
                if (isDisabled && btn.id === 'bulkMarkPaidBtn') btn.title = "Seçilen tahakkuklar zaten ödendiği için işlem yapılamaz.";
                else if (isDisabled && btn.id === 'bulkMarkUnpaidBtn') btn.title = "Seçilen tahakkuklar zaten ödenmediği için işlem yapılamaz.";
                else btn.title = "";
            }
        };

        if (activeTab === 'invoices') {
            this.bulkActions.style.display = 'flex';
            applyBtnState(btnCreateInvoice, true, false);
            applyBtnState(btnMarkPaid, true, false);
            applyBtnState(btnMarkUnpaid, true, false);
            applyBtnState(btnSendAdvisor, true, false);
            applyBtnState(btnSyncAll, false, false);
        } else if (activeTab === 'foreign') {
            this.bulkActions.style.display = hasSelection ? 'flex' : 'none';
            applyBtnState(btnCreateInvoice, true, false);
            applyBtnState(btnMarkPaid, false, isAllPaid);
            applyBtnState(btnMarkUnpaid, false, isAllUnpaid);
            applyBtnState(btnSendAdvisor, false, false);
            applyBtnState(btnSyncAll, true, false);
        } else if (activeTab === 'recursive') {
            this.bulkActions.style.display = 'none';
        } else {
            this.bulkActions.style.display = hasSelection ? 'flex' : 'none';
            applyBtnState(btnCreateInvoice, false, false);
            applyBtnState(btnMarkPaid, false, isAllPaid);
            applyBtnState(btnMarkUnpaid, false, isAllUnpaid);
            applyBtnState(btnSendAdvisor, true, false);
            applyBtnState(btnSyncAll, true, false);
        }
    }

    toggleLoading(show) {
        if (window.SimpleLoadingController && typeof window.SimpleLoadingController.show === 'function') {
            if (show) window.SimpleLoadingController.show({ text: 'Veriler Yükleniyor...' });
            else window.SimpleLoadingController.hide();
        }
        if(this.loadingIndicator) this.loadingIndicator.style.display = show ? 'block' : 'none';
    }

    closeModal(modalId) {
        document.getElementById(modalId).classList.remove('show');
    }

    _formatMoney(val, curr) {
        if (!val) return '0 ' + (curr || 'TRY');
        
        if (Array.isArray(val)) {
            if (val.length === 0) return '0 ' + (curr || 'TRY');
            return val.map(item => {
                const num = parseFloat(item.amount) || 0;
                return `${new Intl.NumberFormat('tr-TR', { minimumFractionDigits: 0, maximumFractionDigits: 0 }).format(num)} ${item.currency || curr || 'TRY'}`;
            }).join(' + ');
        }
        
        if (typeof val === 'object') {
            const num = parseFloat(val.amount) || 0;
            return `${new Intl.NumberFormat('tr-TR', { minimumFractionDigits: 0, maximumFractionDigits: 0 }).format(num)} ${val.currency || curr || 'TRY'}`;
        }
        
        const num = parseFloat(val) || 0;
        return `${new Intl.NumberFormat('tr-TR', { minimumFractionDigits: 0, maximumFractionDigits: 0 }).format(num)} ${curr || 'TRY'}`;
    }

    getEditFormData() {
        return this.editFormManager ? this.editFormManager.getData() : { success: false, error: 'Form yüklenmedi' };
    }

    // 👇 EKLENECEK: TEKRARLAYAN TAHAKKUK TABLOSUNU ÇİZME 👇
    renderRecursiveTable(accruals, allPersonsList) {
        if (!this.recursiveTableBody) return;
        
        if (!accruals || accruals.length === 0) {
            this.recursiveTableBody.innerHTML = '<tr><td colspan="9" class="text-center py-4 text-muted">Kayıtlı abonelik / tekrarlayan tahakkuk bulunamadı.</td></tr>';
            return;
        }

        const periodMap = { 'monthly': 'Aylık', 'quarterly': '3 Aylık', 'biannually': '6 Aylık', 'annually': 'Yıllık' };

        const html = accruals.map(a => {
            const personObj = allPersonsList.find(p => p.id === a.person_id);
            const personName = personObj ? personObj.name : 'Bilinmiyor';
            const statusBadge = a.is_active ? '<span class="badge badge-success">Aktif</span>' : '<span class="badge badge-secondary">Pasif</span>';
            
            return `
                <tr data-id="${a.id}">
                    <td><input type="checkbox" class="recursive-row-checkbox" value="${a.id}"></td>
                    <td><strong>${personName}</strong></td>
                    <td><span class="badge badge-primary">${a.type}</span></td>
                    <td><span class="badge badge-info">${periodMap[a.period] || a.period}</span></td>
                    <td class="font-weight-bold text-success">${this._formatMoney(a.amount, a.currency)}</td>
                    <td>${a.start_date ? new Date(a.start_date).toLocaleDateString('tr-TR') : '-'}</td>
                    <td>
                        <div class="d-inline-flex align-items-center" style="gap: 6px;">
                            <span class="text-primary font-weight-bold">${a.next_trigger_date ? new Date(a.next_trigger_date).toLocaleDateString('tr-TR') : '-'}</span>
                            <button type="button" class="btn btn-xs btn-light text-primary border change-recursive-date-btn" data-id="${a.id}" data-next-date="${a.next_trigger_date || ''}" data-period="${a.period || 'monthly'}" title="Sonraki Düzenlenme Tarihini Değiştir" style="padding: 2px 6px; line-height: 1.1;">
                                <i class="fas fa-calendar-alt" style="pointer-events: none;"></i>
                            </button>
                        </div>
                    </td>
                    <td>${statusBadge}</td>
                    <td class="text-center">
                        <div class="dropdown">
                            <button class="btn btn-sm btn-light text-secondary rounded-circle" type="button" data-toggle="dropdown" aria-haspopup="true" aria-expanded="false" style="width: 32px; height: 32px; display: flex; align-items: center; justify-content: center;">
                                <i class="fas fa-ellipsis-v" style="pointer-events: none;"></i>
                            </button>
                            <div class="dropdown-menu dropdown-menu-right shadow-sm border-0 p-2" style="min-width: auto;">
                                <div class="d-flex justify-content-center align-items-center" style="gap: 5px;">
                                    <button class="btn btn-sm btn-light text-primary change-recursive-date-btn" data-id="${a.id}" data-next-date="${a.next_trigger_date || ''}" data-period="${a.period || 'monthly'}" title="Sonraki Düzenlenme Tarihini Değiştir">
                                        <i class="fas fa-calendar-alt" style="pointer-events: none;"></i>
                                    </button>
                                    <button class="btn btn-sm btn-light text-warning edit-recursive-btn" data-id="${a.id}" title="Düzenle">
                                        <i class="fas fa-edit" style="pointer-events: none;"></i>
                                    </button>
                                    <button class="btn btn-sm btn-light text-danger delete-recursive-btn" data-id="${a.id}" title="Sil">
                                        <i class="fas fa-trash-alt" style="pointer-events: none;"></i>
                                    </button>
                                </div>
                            </div>
                        </div>
                    </td>
                </tr>
            `;
        }).join('');

        this.recursiveTableBody.innerHTML = html;
    }
}