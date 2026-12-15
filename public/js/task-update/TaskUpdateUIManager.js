import { formatFileSize, TASK_STATUSES, COURTS_LIST } from '../../utils.js';

export class TaskUpdateUIManager {
    constructor() {
        this.petitionReviewEnabled = false;
        this.elements = {
            title: document.getElementById('taskTitle'),
            desc: document.getElementById('taskDescription'),
            priority: document.getElementById('taskPriority'),
            status: document.getElementById('taskStatus'),
            taskIdDisplay: document.getElementById('taskIdDisplay'),
            assignedDisplay: document.getElementById('assignedToDisplay'),
            dueDate: document.getElementById('taskDueDate'),
            deliveryDate: document.getElementById('deliveryDate'),
            filesContainer: document.getElementById('fileListContainer'),
            epatsContainer: document.getElementById('epatsFileListContainer'),
            accrualsContainer: document.getElementById('accrualsContainer'),
            ipSearch: document.getElementById('relatedIpRecordSearch'),
            ipResults: document.getElementById('relatedIpRecordSearchResults'),
            ipDisplay: document.getElementById('selectedIpRecordDisplay'),
            partySearch: document.getElementById('relatedPartySearch'),
            partyResults: document.getElementById('relatedPartySearchResults'),
            partyDisplay: document.getElementById('selectedRelatedPartyDisplay'),
            aiPetitionBtn: document.getElementById('ai-petition-btn'),
            aiPetitionEditor: document.getElementById('ai-petition-editor')
        };
    }

    fillForm(task, users) {
        this.currentTaskType = String(task.taskType || task.task_type_id || '');
        this.elements.title.value = task.title || '';
        this.elements.desc.value = task.description || '';
        this.elements.priority.value = task.priority || 'medium';

        const officialFormatted = this.formatDateForInput(task.officialDueDate || task.official_due_date);
        const operationalFormatted = this.formatDateForInput(task.operationalDueDate || task.operational_due_date || task.dueDate || task.due_date);

        this.elements.dueDate.value = officialFormatted;
        if (this.elements.dueDate._flatpickr) {
            this.elements.dueDate._flatpickr.setDate(officialFormatted, false);
        }

        this.elements.deliveryDate.value = operationalFormatted;
        if (this.elements.deliveryDate._flatpickr) {
            this.elements.deliveryDate._flatpickr.setDate(operationalFormatted, false);
        }

        this.elements.taskIdDisplay.value = task.id ? `#${task.id}` : '-';

        const user = users.find(u => u.id === task.assignedTo_uid);
        this.elements.assignedDisplay.value = user ? (user.displayName || user.email) : 'Atanmamış';

        const oppOwnerWrapper = document.getElementById('oppositionOwnerWrapper');
        const oppOwnerDisplay = document.getElementById('oppositionOwnerDisplay');

        if (task.oppositionOwner && oppOwnerWrapper && oppOwnerDisplay) {
            oppOwnerDisplay.textContent = task.oppositionOwner;
            oppOwnerWrapper.style.display = 'block';
        } else if (oppOwnerWrapper) {
            oppOwnerWrapper.style.display = 'none';
        }

        this.populateStatusDropdown(task.status);

        // Standart işlerde veritabanında (task.details) kayıtlı EPATS Evrak No ve Tarihini geri yükle
        let rawDetails = task.details || {};
        if (typeof rawDetails === 'string') {
            try { rawDetails = JSON.parse(rawDetails); } catch (_) { rawDetails = {}; }
        }
        const noInput = document.getElementById('turkpatentEvrakNo');
        const dateInput = document.getElementById('epatsDocumentDate');
        if (noInput && rawDetails.epatsDocumentNo) {
            noInput.value = rawDetails.epatsDocumentNo;
        }
        if (dateInput && rawDetails.epatsDocumentDate) {
            const formattedEpatsDate = this.formatDateForInput(rawDetails.epatsDocumentDate) || rawDetails.epatsDocumentDate;
            dateInput.value = formattedEpatsDate;
            if (dateInput._flatpickr) {
                dateInput._flatpickr.setDate(formattedEpatsDate, false);
            }
        }
    }

    buildYidkSuitForm(task, ipRecord, suitData = null) {
        console.log("🔥 Dava kartı düzenleme ve metin değişimleri tetiklendi!");
        const esc = (val) => String(val ?? '').replace(/[&<>"']/g, (m) => ({
            '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;'
        }[m]));

        // Veri gercek suits tablosundan geliyorsa, sadece DOLU alanlari kilitle.
        // tasks.details taslagi bu isleme dahil degildir.
        const fromSuit = suitData?.__isPersistedSuit === true;
        const selectedCourt = suitData?.court_name || '';
        const existingFileNo = suitData?.file_no || '';
        const existingOpeningDate = suitData?.opening_date || '';
        const locks = {
            court: fromSuit && !!String(selectedCourt).trim(),
            fileNo: fromSuit && !!String(existingFileNo).trim(),
            openingDate: fromSuit && !!String(existingOpeningDate).trim(),
            plaintiffs: fromSuit && (suitData?.suit_parties || []).some(p => p.role === 'davaci'),
            defendants: fromSuit && (suitData?.suit_parties || []).some(p => p.role === 'davali')
        };

        const existingParties = suitData?.suit_parties || [];
        const initDavaci = JSON.stringify(existingParties.filter(p => p.role === 'davaci').map(p => ({id: 'free_text', name: p.free_text_name})));
        const initDavali = JSON.stringify(existingParties.filter(p => p.role === 'davali').map(p => ({id: 'free_text', name: p.free_text_name})));
        void initDavaci;
        void initDavali;

        const epatsArea = document.getElementById('epatsFileUploadArea');
        if (epatsArea) {
            const epatsCard = epatsArea.closest('.premium-card, .card');
            if (epatsCard) {
                const header = epatsCard.querySelector('.card-header-custom .section-title span, .card-header-custom span, .card-header h6, .card-header .m-0');
                if (header) header.innerHTML = '<i class="fas fa-gavel mr-2"></i>Mahkemeye Sunulan Dava Dilekçesi / Tevzi PDF';
            }
            const uploadLabel = epatsArea.querySelector('p, span, .upload-text');
            if (uploadLabel) uploadLabel.textContent = 'Dava Dilekçesi ve Tevzi Formu';
        }

        const evrakNoInput = document.getElementById('turkpatentEvrakNo');
        const evrakDateInput = document.getElementById('epatsDocumentDate');
        [evrakNoInput, evrakDateInput].forEach(input => {
            if (input) {
                const wrapper = input.closest('.form-group, .col-md-6, .col-12') || input.parentElement;
                if (wrapper) wrapper.style.setProperty('display', 'none', 'important');
            }
        });

        let courtOptions = '<option value="">Seçiniz...</option>';
        const ankaraGroup = COURTS_LIST?.find(c => c.label === 'Ankara');
        if (ankaraGroup) {
            courtOptions += ankaraGroup.options.map(c => {
                const selected = c.value === selectedCourt ? 'selected' : '';
                return `<option value="${esc(c.value)}" ${selected}>${esc(c.text)}</option>`;
            }).join('');
        }

        if (selectedCourt && !courtOptions.includes(`value="${esc(selectedCourt)}"`)) {
            courtOptions += `<option value="${esc(selectedCourt)}" selected>${esc(selectedCourt)}</option>`;
        }

        const brandDisplay = ipRecord ? `${ipRecord.brand_name || ipRecord.brandName || ipRecord.title} (${ipRecord.application_number || ipRecord.applicationNumber || '-'})` : 'Bilinmiyor';

        const suitFieldsHtml = `
            <div id="yidkSpecificFields" class="mt-3 pt-3 border-top w-100">
                <div class="row m-0">
                    <div class="col-md-12 mb-3 px-1">
                        <label class="font-weight-bold text-muted small">Dava Konusu (Portföy Varlığı)</label>
                        <input type="text" class="form-control bg-white font-weight-bold" value="${brandDisplay}" readonly disabled>
                    </div>
                    <div class="col-md-6 mb-3 px-1">
                        <label for="suitCourtName" class="font-weight-bold small">Mahkeme Adı <span class="text-danger">*</span></label>
                        <select id="suitCourtName" class="form-control select2" ${locks.court ? 'disabled' : ''} required>${courtOptions}</select>
                    </div>
                    <div class="col-md-6 mb-3 px-1">
                        <label for="suitFileNo" class="font-weight-bold small">Esas Numarası <span class="text-danger">*</span></label>
                        <input type="text" id="suitFileNo" class="form-control" placeholder="Örn: 2026/123" value="${esc(existingFileNo)}" ${locks.fileNo ? 'disabled' : ''} required>
                    </div>
                    <div class="col-md-12 mb-3 px-1">
                        <label for="suitOpeningDate" class="font-weight-bold small">Dava Tarihi <span class="text-danger">*</span></label>
                        <input type="text" id="suitOpeningDate" class="form-control bg-white" placeholder="GG.AA.YYYY" value="${esc(existingOpeningDate)}" ${locks.openingDate ? 'disabled' : ''} required>
                    </div>
                </div>
                <div class="row m-0 mt-2 border-top pt-3">
                    <div class="col-md-6 border-right px-2">
                        <label class="font-weight-bold small text-success"><i class="fas fa-user-plus mr-1"></i> Davacılar</label>
                        <div class="d-flex mb-2" style="position:relative;">
                            <div class="w-100 position-relative">
                                <input type="text" id="suitPlaintifSearch" class="form-control form-control-sm" placeholder="DB'den ara veya serbest yaz..." autocomplete="off" ${locks.plaintiffs ? 'disabled' : ''}>
                                <div id="suitPlaintifSearchResults" class="search-results-list shadow-sm" style="display:none; position:absolute; top:100%; left:0; right:0; z-index:1000; background:white; border:1px solid #ccc; max-height:200px; overflow-y:auto;"></div>
                            </div>
                            <button type="button" class="btn btn-sm btn-success ml-2 add-suit-party-btn" data-role="plaintif" ${locks.plaintiffs ? 'disabled' : ''}><i class="fas fa-plus"></i></button>
                        </div>
                        <div id="selectedSuitPlaintifsDisplay" class="d-flex flex-column gap-1" style="min-height:60px;"></div>
                    </div>
                    <div class="col-md-6 px-2">
                        <label class="font-weight-bold small text-danger"><i class="fas fa-user-minus mr-1"></i> Davalılar</label>
                        <div class="d-flex mb-2" style="position:relative;">
                            <div class="w-100 position-relative">
                                <input type="text" id="suitDefendantSearch" class="form-control form-control-sm" placeholder="DB'den ara veya serbest yaz..." autocomplete="off" ${locks.defendants ? 'disabled' : ''}>
                                <div id="suitDefendantSearchResults" class="search-results-list shadow-sm" style="display:none; position:absolute; top:100%; left:0; right:0; z-index:1000; background:white; border:1px solid #ccc; max-height:200px; overflow-y:auto;"></div>
                            </div>
                            <button type="button" class="btn btn-sm btn-danger ml-2 add-suit-party-btn" data-role="defendant" ${locks.defendants ? 'disabled' : ''}><i class="fas fa-plus"></i></button>
                        </div>
                        <div id="selectedSuitDefendantsDisplay" class="d-flex flex-column gap-1" style="min-height:60px;"></div>
                    </div>
                </div>
            </div>
            ${Object.values(locks).some(Boolean) ? '<div class="alert alert-light small mt-2"><i class="fas fa-lock mr-1"></i> Kayıtlı dava bilgileri salt okunurdur. Değişiklikleri Dava Portföyünden yapabilirsiniz.</div>' : ''}`;

        if (epatsArea && !document.getElementById('yidkSpecificFields')) {
            epatsArea.insertAdjacentHTML('beforebegin', suitFieldsHtml);
        }

        setTimeout(() => {
            if (window.$ && $.fn.select2) $('#suitCourtName').select2({ theme: 'bootstrap4', width: '100%' });
            if (window.flatpickr) {
                window.flatpickr('#suitOpeningDate', {
                    dateFormat: "Y-m-d",
                    altInput: true,
                    altFormat: "d.m.Y",
                    locale: "tr",
                    defaultDate: existingOpeningDate || undefined,
                    clickOpens: !locks.openingDate,
                    allowInput: !locks.openingDate
                });
                if (locks.openingDate) {
                    const datePicker = document.getElementById('suitOpeningDate')?._flatpickr;
                    if (datePicker?.altInput) datePicker.altInput.disabled = true;
                }
            }
        }, 100);
    }

    formatDateForInput(date) {
        if (!date) return '';
        try {
            const d = new Date(date);
            if (isNaN(d.getTime())) return '';
            const year = d.getFullYear();
            const month = String(d.getMonth() + 1).padStart(2, '0');
            const day = String(d.getDate()).padStart(2, '0');
            return `${year}-${month}-${day}`;
        } catch { return ''; }
    }

    populateStatusDropdown(currentStatus) {
        this.elements.status.innerHTML = '';
        TASK_STATUSES.forEach(s => {
            // Yabancı müvekkil ETEBS bildirimi yalnız açık / tamamlandı olabilir.
            if (this.currentTaskType === '87' && !['open', 'completed'].includes(s.value)) return;
            const opt = document.createElement('option');
            opt.value = s.value;
            opt.textContent = s.text;
            if (s.value === currentStatus) opt.selected = true;
            this.elements.status.appendChild(opt);
        });
    }

    setPetitionReviewEnabled(enabled) {
        this.petitionReviewEnabled = !!enabled;
    }

    isInheritedDocument(doc) {
        return !!(doc?.isInherited || String(doc?.name || '').startsWith('(Ana Görev)'));
    }

    renderDocuments(docs) {
        const list = Array.isArray(docs) ? docs : [];
        const epatsDoc = list.find(d => d.type === 'epats_document' && !this.isInheritedDocument(d));
        const standardDocs = list.filter(d => d !== epatsDoc && d.type !== 'court_filed_pdf');

        const container = this.elements.filesContainer;
        if (!standardDocs || standardDocs.length === 0) {
            container.innerHTML = '<p class="text-center text-muted p-3">Belge yok.</p>';
        } else {
            container.innerHTML = standardDocs.map(d => this._createFileItemHtml(d, false)).join('');
        }

        this.renderEpatsDocument(epatsDoc || null);
        const courtFiledList = document.getElementById('courtFiledPdfList');
        if (courtFiledList) {
            const courtDocs = list.filter(d => d.type === 'court_filed_pdf');
            courtFiledList.innerHTML = courtDocs.length
                ? courtDocs.map(d => this._createFileItemHtml(d, false)).join('')
                : '<div class="small text-muted">Henüz mahkemeye sunulmuş PDF yüklenmedi.</div>';
        }
    }

    renderEpatsDocument(doc) {
        const container = this.elements.epatsContainer;
        const noInput = document.getElementById('turkpatentEvrakNo');
        const dateInput = document.getElementById('epatsDocumentDate');

        if (doc) {
            if (doc.turkpatentEvrakNo && noInput) noInput.value = doc.turkpatentEvrakNo;
            if (doc.documentDate && dateInput) {
                const formattedDate = this.formatDateForInput(doc.documentDate) || doc.documentDate;
                dateInput.value = formattedDate;
                if (dateInput._flatpickr) dateInput._flatpickr.setDate(formattedDate, true);
            }
            container.innerHTML = this._createFileItemHtml(doc, true);
        } else {
            container.innerHTML = '';
        }
    }

    _createFileItemHtml(d, isEpats) {
        const isParentDocument = this.isInheritedDocument(d);
        // İndekslenen ETEBS PDF'i resmi kayıttır: bu işten silinemez / dilekçeye dönüştürülemez.
        const isForeignEtebsSource = this.currentTaskType === '87' && d.type === 'etebs_notification';
        const removeBtnId = isEpats ? 'id="removeEpatsFileBtn"' : `data-id="${d.id}"`;
        const removeClass = isEpats ? 'btn-danger' : 'btn-outline-danger btn-remove-file';
        const iconColor = isEpats || d.type === 'epats_document' ? '#d63384' : '#e74c3c';
        const isPetition = !isEpats && d.type === 'petition';
        const isPreviousPetition = !isEpats && d.type === 'petition_previous';
        const subText = isForeignEtebsSource
            ? '<span class="badge badge-info ml-2">İndekslenen ETEBS Tebligatı</span>'
            : (isParentDocument && d.type === 'epats_document'
                ? '<span class="badge badge-secondary ml-2">Ana Görev · EPATS</span>'
                : (isEpats
                ? (this.currentTaskType === '49'
                    ? '<span class="badge badge-success ml-2">Mahkemeye Sunulan PDF</span>'
                    : '<span class="badge badge-info ml-2">EPATS</span>')
                : (isPetition
                    ? '<span class="badge badge-primary ml-2"><i class="fas fa-file-signature mr-1"></i>Dilekçe</span>'
                    : (isPreviousPetition ? '<span class="badge badge-secondary ml-2">Eski Dilekçe</span>' : ''))));
        const petitionToggle = (!isEpats && !isForeignEtebsSource && this.petitionReviewEnabled && !isParentDocument && !isPreviousPetition && d.type !== 'epats_document' && d.type !== 'court_filed_pdf')
            ? `<div class="custom-control custom-checkbox d-inline-flex align-items-center ml-2" title="Bu belgenin dilekçe olarak kaydedilip kaydedilmediğini gösterir.">
                    <input type="checkbox" class="custom-control-input petition-document-checkbox" id="petitionDoc_${d.id}" data-id="${d.id}" ${isPetition ? 'checked' : ''}>
                    <label class="custom-control-label small font-weight-bold text-primary mb-0" for="petitionDoc_${d.id}">Dilekçe</label>
               </div>`
            : '';
        const removeButton = (isParentDocument || isForeignEtebsSource)
            ? ''
            : `<button type="button" class="btn btn-sm ${removeClass}" ${removeBtnId}>
                    <i class="fas fa-trash"></i>
               </button>`;

        return `
            <div class="file-item">
                <div class="file-info">
                    <i class="fas fa-file-pdf file-icon" style="color: ${iconColor};"></i>
                    <div class="file-details">
                        <div class="d-flex align-items-center">
                            <a href="${d.downloadURL || d.url}" target="_blank" class="file-name">${d.name}</a>
                            ${subText}
                        </div>
                        <span class="file-size">${formatFileSize(d.size)}</span>
                    </div>
                </div>
                <div class="file-actions">
                    <a href="${d.downloadURL || d.url}" target="_blank" class="btn btn-sm btn-outline-primary">
                        <i class="fas fa-download"></i>
                    </a>
                    ${petitionToggle}
                    ${removeButton}
                </div>
            </div>`;
    }

    renderSelectedIpRecord(record) {
        const display = this.elements.ipDisplay;
        if (!record) {
            display.style.display = 'none';
            this.elements.ipSearch.value = '';
            return;
        }
        display.innerHTML = `
            <div>
                <strong>${record.title || record.brandName || record.brand_name}</strong>
                <br><small>Başvuru: <span id="displayAppNumber">${record.applicationNumber || record.application_number || '-'}</span></small>
            </div>
            <button type="button" class="btn btn-sm text-danger" id="removeIpRecordBtn">&times;</button>`;
        display.style.display = 'flex';
        this.elements.ipSearch.value = '';
        this.elements.ipResults.style.display = 'none';
    }

    renderSelectedPerson(person) {
        const display = this.elements.partyDisplay;
        if (!person) {
            display.style.display = 'none';
            this.elements.partySearch.value = '';
            return;
        }
        display.innerHTML = `
            <div>
                <strong>${person.name}</strong>
                <br><small>${person.email || '-'}</small>
            </div>
            <button type="button" class="btn btn-sm text-danger" id="removeRelatedPartyBtn">&times;</button>`;
        display.style.display = 'flex';
        this.elements.partySearch.value = '';
        this.elements.partyResults.style.display = 'none';
    }

    ensureApplicationDataModal() {
        if (document.getElementById('applicationDataModal')) return;

        const modalHtml = `
        <div class="modal fade" id="applicationDataModal" tabindex="-1" role="dialog" aria-hidden="true" data-backdrop="static" data-keyboard="false">
            <div class="modal-dialog modal-dialog-centered" role="document">
                <div class="modal-content shadow-sm">
                    <div class="modal-header bg-light text-dark border-bottom">
                        <h5 class="modal-title font-weight-bold"><i class="fas fa-file-contract mr-2"></i>Başvuru Bilgileri</h5>
                    </div>
                    <div class="modal-body p-4">
                        <div class="alert alert-secondary border-0 mb-4" style="font-size: 0.9em;">
                            <i class="fas fa-info-circle mr-1"></i>
                            Yüklenen evrak bir başvuru işlemidir. Lütfen ilgili varlığın (Marka/Patent) başvuru bilgilerini güncelleyiniz.
                        </div>
                        <div class="form-group">
                            <label class="font-weight-bold mb-1">Başvuru Numarası</label>
                            <input type="text" id="modalAppNumber" class="form-control" placeholder="Örn: 2025/12345">
                            <small class="text-muted">Bu bilgi Marka/Patent kartına işlenecektir.</small>
                        </div>
                        <div class="form-group mb-0">
                            <label class="font-weight-bold mb-1">Başvuru Tarihi</label>
                            <input type="date" id="modalAppDate" class="form-control">
                        </div>
                    </div>
                    <div class="modal-footer bg-light border-top">
                        <button type="button" class="btn btn-primary px-4" id="btnSaveApplicationData">
                            <i class="fas fa-check mr-2"></i>Kaydet ve Kapat
                        </button>
                    </div>
                </div>
            </div>
        </div>`;
        document.body.insertAdjacentHTML('beforeend', modalHtml);
    }

    ensureRenewalDataModal() {
        if (document.getElementById('renewalDataModal')) return;

        const modalHtml = `
        <div class="modal fade" id="renewalDataModal" tabindex="-1" role="dialog" aria-hidden="true" data-backdrop="static" data-keyboard="false">
            <div class="modal-dialog modal-dialog-centered" role="document">
                <div class="modal-content shadow-sm">
                    <div class="modal-header bg-light text-dark border-bottom">
                        <h5 class="modal-title font-weight-bold"><i class="fas fa-redo mr-2"></i>Yenileme Bilgileri</h5>
                    </div>
                    <div class="modal-body p-4">
                        <div id="renewalWarningArea" class="alert alert-warning border-0 mb-4" style="display: none; font-size: 0.9em;">
                            <i class="fas fa-exclamation-triangle mr-1"></i><span id="renewalWarningText"></span>
                        </div>
                        <div class="form-group mb-0">
                            <label class="font-weight-bold mb-1">Yeni Koruma (Yenileme) Tarihi</label>
                            <input type="date" id="modalRenewalDate" class="form-control">
                            <small class="text-muted d-block mt-1">Yenileme işlemi sonrası geçerli olacak yeni koruma tarihini giriniz.</small>
                        </div>
                    </div>
                    <div class="modal-footer bg-light border-top">
                        <button type="button" class="btn btn-primary px-4" id="btnSaveRenewalData">
                            <i class="fas fa-check mr-2"></i>Kaydet ve Kapat
                        </button>
                    </div>
                </div>
            </div>
        </div>`;
        document.body.insertAdjacentHTML('beforeend', modalHtml);
    }

    setAILoadingState(isLoading) {
        if (!this.elements.aiPetitionBtn) return;
        if (isLoading) {
            this.elements.aiPetitionBtn.innerHTML = '<i class="fas fa-spinner fa-spin mr-1"></i> Yazılıyor...';
            this.elements.aiPetitionBtn.disabled = true;
        } else {
            this.elements.aiPetitionBtn.innerHTML = '<i class="fas fa-magic mr-1"></i> Dilekçe Taslağı Üret';
            this.elements.aiPetitionBtn.disabled = false;
        }
    }

    setAIPetitionText(text) {
        if (this.elements.aiPetitionEditor) this.elements.aiPetitionEditor.value = text;
    }
}
