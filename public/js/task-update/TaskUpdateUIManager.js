import { formatFileSize, TASK_STATUSES, STATUSES, COURTS_LIST } from '../../utils.js';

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

    _esc(val) {
        return String(val ?? '').replace(/[&<>"']/g, (m) => ({
            '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;'
        }[m]));
    }

    _fmtTRDate(raw) {
        if (!raw) return '-';
        const d = new Date(raw);
        if (isNaN(d.getTime())) return String(raw);
        return d.toLocaleDateString('tr-TR', { day: '2-digit', month: '2-digit', year: 'numeric' });
    }

    _resolveIpStatusLabel(ipType, statusVal) {
        if (!statusVal) return '-';
        const list = STATUSES?.[ipType] || STATUSES?.trademark || [];
        const found = list.find(s => String(s.value) === String(statusVal));
        return found ? found.text : statusVal;
    }

    fillForm(task, users, transactionTypes = []) {
        this._lastTask = task;
        this._lastUsers = users || [];
        this._lastTransactionTypes = transactionTypes || [];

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

        const user = (users || []).find(u => u.id === task.assignedTo_uid);
        this.elements.assignedDisplay.value = user ? (user.displayName || user.email) : 'Atanmamış';

        let rawDetails = task.details || {};
        if (typeof rawDetails === 'string') {
            try { rawDetails = JSON.parse(rawDetails); } catch (_) { rawDetails = {}; }
        }

        const oppOwnerWrapper = document.getElementById('oppositionOwnerWrapper');
        const oppOwnerDisplay = document.getElementById('oppositionOwnerDisplay');
        const effectiveOppOwner = task.oppositionOwner || task.opposedMarkOwner || rawDetails.opposed_mark_owner || '';

        if (effectiveOppOwner && oppOwnerWrapper && oppOwnerDisplay) {
            oppOwnerDisplay.textContent = effectiveOppOwner;
            oppOwnerWrapper.style.display = 'block';
        } else if (oppOwnerWrapper) {
            oppOwnerWrapper.style.display = 'none';
        }

        this.populateStatusDropdown(task.status);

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

        this.refreshExecutiveSummaryFromInputs();
    }

    refreshExecutiveSummaryFromInputs() {
        const task = this._lastTask || {};
        const users = this._lastUsers || [];
        const txTypes = this._lastTransactionTypes || [];

        let details = task.details || {};
        if (typeof details === 'string') {
            try { details = JSON.parse(details); } catch (_) { details = {}; }
        }

        const typeId = String(task.taskType || task.task_type_id || '');
        const txTypeObj = txTypes.find(t => String(t.id) === typeId);
        const ipTypeMap = { trademark: 'Marka', patent: 'Patent', design: 'Tasarım', suit: 'Dava', general: 'Genel' };
        const ipCatLabel = txTypeObj?.ip_type || txTypeObj?.ipType
            ? (ipTypeMap[txTypeObj.ip_type || txTypeObj.ipType] || '')
            : '';
        const typeName = txTypeObj ? (txTypeObj.alias || txTypeObj.name) : (typeId ? `İş Tipi #${typeId}` : 'Görev');

        const idBadge = document.getElementById('heroTaskIdBadge');
        const typeBadge = document.getElementById('heroTaskTypeBadge');
        const statusBadge = document.getElementById('heroStatusBadge');
        const priorityBadge = document.getElementById('heroPriorityBadge');
        const titleEl = document.getElementById('heroTaskTitleDisplay');
        const subEl = document.getElementById('heroTaskContextSubtitle');

        if (idBadge) idBadge.textContent = task.id ? `#${task.id}` : '#-';
        if (typeBadge) {
            typeBadge.innerHTML = `<i class="fas fa-layer-group mr-1"></i> ${this._esc(ipCatLabel ? `${ipCatLabel} · ${typeName}` : typeName)}`;
        }

        const currentStatus = this.elements.status?.value || task.status || 'open';
        const statusObj = TASK_STATUSES.find(s => s.value === currentStatus);
        if (statusBadge) {
            statusBadge.textContent = statusObj ? statusObj.text : currentStatus;
            statusBadge.className = 'tu-chip tu-chip-status ' + (
                currentStatus === 'completed' ? 'st-completed'
                : currentStatus === 'cancelled' ? 'st-cancelled'
                : currentStatus.includes('awaiting') || currentStatus === 'pending' ? 'st-pending'
                : 'st-open'
            );
        }

        const currentPriority = this.elements.priority?.value || task.priority || 'medium';
        const prioLabels = { low: 'Düşük Öncelik', medium: 'Orta Öncelik', high: 'Yüksek Öncelik', urgent: 'Acil' };
        if (priorityBadge) {
            priorityBadge.textContent = prioLabels[currentPriority] || currentPriority;
            priorityBadge.className = `tu-chip tu-chip-priority pr-${currentPriority}`;
        }

        const liveTitle = this.elements.title?.value?.trim() || task.title || 'İş Detayı ve Düzenleme';
        if (titleEl) titleEl.textContent = liveTitle;

        if (subEl) {
            const parts = [];
            if (this._currentRenderedRecord) {
                const r = this._currentRenderedRecord;
                const rTitle = r.title || r.brandName || r.brand_name || r.brandText || '';
                const rNo = r.applicationNumber || r.application_number || r.wipoIR || '';
                if (rTitle) parts.push(`Varlık: ${rTitle}${rNo ? ` (${rNo})` : ''}`);
            }
            if (this._currentRenderedPerson?.name) {
                parts.push(`İlgili Taraf: ${this._currentRenderedPerson.name}`);
            }
            subEl.textContent = parts.length ? parts.join('  •  ') : 'İşin kapsamını, bağlı varlık/taraf bilgilerini ve evraklarını buradan yönetebilirsiniz.';
        }

        const assignedUser = users.find(u => u.id === task.assignedTo_uid);
        const assigneeEl = document.getElementById('heroAssigneeText');
        if (assigneeEl) assigneeEl.textContent = assignedUser ? (assignedUser.displayName || assignedUser.email) : 'Atanmamış';

        const createdEl = document.getElementById('heroCreatedAtText');
        if (createdEl) createdEl.textContent = this._fmtTRDate(task.created_at || task.createdAt);

        const opDateRaw = this.elements.deliveryDate?.value || task.operationalDueDate || task.operational_due_date;
        const opEl = document.getElementById('heroOperationalDateText');
        if (opEl) opEl.textContent = opDateRaw ? this._fmtTRDate(opDateRaw) : '-';

        const extraEl = document.getElementById('heroExtraContextItem');
        if (extraEl) {
            const extras = [];
            const bNo = task.bulletinNo || details.bulletin_no || details.bulletinNo;
            const bDate = task.bulletinDate || details.bulletin_date || details.bulletinDate;
            if (bNo) {
                extras.push(`<span><i class="fas fa-newspaper text-warning mr-1"></i>Bülten: <strong>${this._esc(bNo)}${bDate ? ` (${this._esc(this._fmtTRDate(bDate))})` : ''}</strong></span>`);
            }
            const parentTaskId = details.parent_task_id || details.relatedTaskId || details.source_task_id;
            if (parentTaskId) {
                extras.push(`<span><i class="fas fa-link text-primary mr-1"></i>Kaynak İş: <a href="task-update.html?id=${encodeURIComponent(parentTaskId)}" class="font-weight-bold">#${this._esc(parentTaskId)}</a></span>`);
            }
            if (details.similarity_score) {
                const scoreNum = Number(details.similarity_score);
                const pct = scoreNum <= 1 ? Math.round(scoreNum * 100) : Math.round(scoreNum);
                extras.push(`<span><i class="fas fa-percentage text-info mr-1"></i>Benzerlik: <strong>%${pct}</strong></span>`);
            }
            if (extras.length) {
                extraEl.innerHTML = extras.join('<span class="mx-2 text-muted">|</span>');
                extraEl.style.display = 'inline-flex';
            } else {
                extraEl.style.display = 'none';
            }
        }

        const offRaw = this.elements.dueDate?.value || task.officialDueDate || task.official_due_date;
        const boxEl = document.getElementById('heroDeadlineBox');
        const offDateEl = document.getElementById('heroOfficialDateText');
        const cdEl = document.getElementById('heroCountdownText');

        if (boxEl && offDateEl && cdEl) {
            boxEl.classList.remove('is-overdue', 'is-soon', 'is-safe');
            if (!offRaw) {
                offDateEl.textContent = 'Belirtilmemiş';
                cdEl.textContent = 'Resmi süre kaydı yok';
            } else {
                const due = new Date(offRaw);
                due.setHours(0, 0, 0, 0);
                const today = new Date();
                today.setHours(0, 0, 0, 0);
                offDateEl.textContent = this._fmtTRDate(due);

                if (currentStatus === 'completed' || currentStatus === 'cancelled') {
                    cdEl.textContent = statusObj ? statusObj.text : 'Kapalı İş';
                } else if (!isNaN(due.getTime())) {
                    const diffDays = Math.round((due - today) / (1000 * 60 * 60 * 24));
                    if (diffDays < 0) {
                        boxEl.classList.add('is-overdue');
                        cdEl.innerHTML = `<i class="fas fa-exclamation-circle mr-1"></i>${Math.abs(diffDays)} gün gecikti`;
                    } else if (diffDays === 0) {
                        boxEl.classList.add('is-overdue');
                        cdEl.innerHTML = `<i class="fas fa-bell mr-1"></i>Bugün son gün!`;
                    } else if (diffDays <= 7) {
                        boxEl.classList.add('is-soon');
                        cdEl.innerHTML = `<i class="fas fa-clock mr-1"></i>${diffDays} gün kaldı`;
                    } else {
                        boxEl.classList.add('is-safe');
                        cdEl.innerHTML = `<i class="fas fa-check-circle mr-1"></i>${diffDays} gün var`;
                    }
                }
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

    renderSelectedIpRecord(record, contextOptions = {}) {
        this._currentRenderedRecord = record || null;
        const display = this.elements.ipDisplay;
        const searchWrapper = document.getElementById('ipRecordSearchWrapper');
        const toggleBtn = document.getElementById('toggleIpSearchBtn');

        if (!record) {
            display.style.display = 'none';
            display.innerHTML = '';
            if (searchWrapper) searchWrapper.style.display = 'block';
            if (toggleBtn) toggleBtn.style.display = 'none';
            if (this.elements.ipSearch) this.elements.ipSearch.value = '';
            this.refreshExecutiveSummaryFromInputs();
            return;
        }

        const isLocked = !!contextOptions.isLocked;
        const sourceRecord = contextOptions.sourceRecord || null;

        const ipType = String(record.type || record.ip_type || 'trademark').toLowerCase();
        const typeLabelMap = { trademark: 'Marka', patent: 'Patent', design: 'Tasarım', suit: 'Dava' };
        const ownerType = String(record.recordOwnerType || record.record_owner_type || 'self').toLowerCase();
        const isThirdParty = ownerType === 'third_party';

        const title = record.title || record.brandName || record.brand_name || record.brandText || 'İsimsiz Varlık';
        const appNo = record.applicationNumber || record.application_number || record.wipoIR || record.aripoIR || '-';
        const regNo = record.registrationNumber || record.registration_number || record.wipoIR || record.aripoIR || '-';
        const appDate = this._fmtTRDate(record.applicationDate || record.application_date);
        const renDate = this._fmtTRDate(record.renewalDate || record.renewal_date);
        const origin = record.origin || 'TÜRKPATENT';
        const country = record.country || record.country_code || 'TR';
        const statusText = this._resolveIpStatusLabel(ipType, record.status);
        const applicantName = record.applicantName && record.applicantName !== '-'
            ? record.applicantName
            : (Array.isArray(record.applicants) && record.applicants.length
                ? record.applicants.map(a => a.name).filter(Boolean).join(', ')
                : '-');

        const niceList = Array.isArray(record.niceClasses)
            ? record.niceClasses
            : (Array.isArray(record.nice_classes) ? record.nice_classes : []);

        const imgUrl = record.brandImageUrl || record.brand_image_url || '';
        const thumbHtml = imgUrl
            ? `<img src="${this._esc(imgUrl)}" alt="${this._esc(title)}" onerror="this.style.display='none'; this.parentElement.innerHTML='<i class=\\'fas fa-image text-muted fa-lg\\'></i>';">`
            : `<i class="fas fa-shield-alt text-muted fa-lg"></i>`;

        const sourceMarkHtml = sourceRecord ? `
            <div class="tu-source-mark-box">
                <i class="fas fa-anchor mr-1"></i>
                <strong>Dayanak (Mesnet) Markamız:</strong>
                ${this._esc(sourceRecord.title || sourceRecord.brandText || '-')}
                <span class="ml-1">(${this._esc(sourceRecord.applicationNumber || sourceRecord.wipoIR || '-')})</span>
                <a href="portfolio-detail.html?id=${encodeURIComponent(sourceRecord.id)}" target="_blank" class="ml-2 font-weight-bold text-success">
                    <i class="fas fa-external-link-alt"></i>
                </a>
            </div>` : '';

        display.innerHTML = `
            <div class="tu-asset-card">
                <div class="tu-asset-top">
                    <div class="tu-asset-thumb">${thumbHtml}</div>
                    <div class="tu-asset-main">
                        <div class="tu-asset-badges">
                            <span class="tu-mini-badge ${isThirdParty ? 'tu-badge-third' : 'tu-badge-self'}">
                                <i class="fas ${isThirdParty ? 'fa-crosshairs' : 'fa-briefcase'}"></i>
                                ${isThirdParty ? '3. Taraf / Rakip Dosyası' : 'Müvekkil Portföyü'}
                            </span>
                            <span class="tu-mini-badge tu-badge-origin">${this._esc(typeLabelMap[ipType] || 'Varlık')} · ${this._esc(origin)}${country && country !== 'TR' ? ` (${this._esc(country)})` : ''}</span>
                            ${statusText && statusText !== '-' ? `<span class="tu-mini-badge tu-badge-status">${this._esc(statusText)}</span>` : ''}
                        </div>
                        <h4 class="tu-asset-title">${this._esc(title)}</h4>
                        <div class="tu-asset-owner-line">
                            <i class="fas fa-building mr-1 text-muted"></i> Sahip: ${this._esc(applicantName)}
                        </div>
                    </div>
                </div>

                <div class="tu-kv-grid">
                    <div class="tu-kv-item">
                        <span class="tu-kv-label">Başvuru / IR No</span>
                        <span class="tu-kv-val" id="displayAppNumber">${this._esc(appNo)}</span>
                    </div>
                    <div class="tu-kv-item">
                        <span class="tu-kv-label">Başvuru Tarihi</span>
                        <span class="tu-kv-val">${this._esc(appDate)}</span>
                    </div>
                    <div class="tu-kv-item">
                        <span class="tu-kv-label">Tescil Numarası</span>
                        <span class="tu-kv-val">${this._esc(regNo)}</span>
                    </div>
                    <div class="tu-kv-item">
                        <span class="tu-kv-label">Koruma / Yenileme</span>
                        <span class="tu-kv-val">${this._esc(renDate)}</span>
                    </div>
                </div>

                ${niceList.length > 0 ? `
                <div class="tu-nice-wrap">
                    <span class="tu-kv-label mb-0 mr-2">Nice Sınıfları:</span>
                    ${niceList.map(c => `<span class="tu-nice-pill">${this._esc(c)}</span>`).join('')}
                </div>` : ''}

                ${sourceMarkHtml}

                <div class="tu-card-actions-footer">
                    <a href="portfolio-detail.html?id=${encodeURIComponent(record.id)}" target="_blank" rel="noopener" class="btn btn-sm btn-outline-primary rounded-pill px-3" style="font-size: 0.78rem;">
                        <i class="fas fa-external-link-alt mr-1"></i> Portföy Detayını Aç
                    </a>
                    <button type="button" class="btn btn-sm btn-outline-danger rounded-pill px-3" id="removeIpRecordBtn" style="${isLocked ? 'display:none;' : ''} font-size: 0.78rem;">
                        <i class="fas fa-unlink mr-1"></i> Bağlantıyı Kaldır
                    </button>
                </div>
            </div>`;

        display.style.display = 'block';
        if (searchWrapper) searchWrapper.style.display = 'none';
        if (toggleBtn) toggleBtn.style.display = isLocked ? 'none' : 'inline-flex';
        if (this.elements.ipSearch) this.elements.ipSearch.value = '';
        if (this.elements.ipResults) this.elements.ipResults.style.display = 'none';
        this.refreshExecutiveSummaryFromInputs();
    }

    renderSelectedPerson(person, contextOptions = {}) {
        this._currentRenderedPerson = person || null;
        const display = this.elements.partyDisplay;
        const searchWrapper = document.getElementById('relatedPartySearchWrapper');
        const toggleBtn = document.getElementById('togglePartySearchBtn');

        if (!person) {
            display.style.display = 'none';
            display.innerHTML = '';
            if (searchWrapper) searchWrapper.style.display = 'block';
            if (toggleBtn) toggleBtn.style.display = 'none';
            if (this.elements.partySearch) this.elements.partySearch.value = '';
            this.refreshExecutiveSummaryFromInputs();
            return;
        }

        const isLocked = !!contextOptions.isLocked;
        const name = person.name || 'İsimsiz Taraf';
        const initials = name.split(/\s+/).filter(Boolean).slice(0, 2).map(w => w[0]?.toLocaleUpperCase('tr-TR') || '').join('') || 'M';
        const isForeign = String(person.nationalityType || '').toLowerCase() === 'foreign' || (person.countryCode && !['TR', 'TUR'].includes(String(person.countryCode).toUpperCase()));
        const personTypeLabel = String(person.type || '').toLowerCase() === 'individual' ? 'Gerçek Kişi' : 'Tüzel Kişi / Firma';
        const taxIdentity = person.taxNo || person.tckn || '-';
        const taxOffice = person.taxOffice || '-';
        const locationParts = [person.district, person.province, person.countryCode].filter(Boolean).join(' / ') || '-';

        const flags = [];
        if (person.is_evaluation_required) flags.push('<span class="tu-flag-pill"><i class="fas fa-clipboard-check mr-1"></i>Değerlendirme İşi Zorunlu</span>');
        if (person.requires_sas_code) flags.push('<span class="tu-flag-pill"><i class="fas fa-barcode mr-1"></i>SAS / Sipariş Kodu Zorunlu</span>');
        if (person.has_tevkifat) flags.push('<span class="tu-flag-pill"><i class="fas fa-percent mr-1"></i>Tevkifatlı Fatura</span>');

        display.innerHTML = `
            <div class="tu-party-card">
                <div class="tu-asset-top">
                    <div class="tu-party-avatar">${this._esc(initials)}</div>
                    <div class="tu-asset-main">
                        <div class="tu-asset-badges">
                            <span class="tu-mini-badge tu-badge-self">${this._esc(personTypeLabel)}</span>
                            <span class="tu-mini-badge tu-badge-origin">
                                <i class="fas ${isForeign ? 'fa-globe' : 'fa-flag'}"></i>
                                ${isForeign ? 'Yabancı Müvekkil' : 'Yerli Müvekkil'}
                            </span>
                        </div>
                        <h4 class="tu-asset-title">${this._esc(name)}</h4>
                        <div class="tu-asset-owner-line">
                            ${person.email ? `<i class="far fa-envelope mr-1"></i>${this._esc(person.email)}` : '<span class="text-muted">E-posta kayıtlı değil</span>'}
                        </div>
                    </div>
                </div>

                <div class="tu-kv-grid">
                    <div class="tu-kv-item">
                        <span class="tu-kv-label">VKN / TCKN</span>
                        <span class="tu-kv-val">${this._esc(taxIdentity)}</span>
                    </div>
                    <div class="tu-kv-item">
                        <span class="tu-kv-label">Vergi Dairesi</span>
                        <span class="tu-kv-val">${this._esc(taxOffice)}</span>
                    </div>
                    <div class="tu-kv-item">
                        <span class="tu-kv-label">Telefon</span>
                        <span class="tu-kv-val">${this._esc(person.phone || '-')}</span>
                    </div>
                    <div class="tu-kv-item">
                        <span class="tu-kv-label">Konum / TPE No</span>
                        <span class="tu-kv-val">${this._esc(person.tpeNo ? `TPE: ${person.tpeNo}` : locationParts)}</span>
                    </div>
                </div>

                ${flags.length ? `<div class="tu-party-flags">${flags.join('')}</div>` : ''}

                <div class="tu-card-actions-footer justify-content-end">
                    <button type="button" class="btn btn-sm btn-outline-danger rounded-pill px-3" id="removeRelatedPartyBtn" style="${isLocked ? 'display:none;' : ''} font-size: 0.78rem;">
                        <i class="fas fa-unlink mr-1"></i> Tarafı Kaldır
                    </button>
                </div>
            </div>`;

        display.style.display = 'block';
        if (searchWrapper) searchWrapper.style.display = 'none';
        if (toggleBtn) toggleBtn.style.display = isLocked ? 'none' : 'inline-flex';
        if (this.elements.partySearch) this.elements.partySearch.value = '';
        if (this.elements.partyResults) this.elements.partyResults.style.display = 'none';
        this.refreshExecutiveSummaryFromInputs();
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
