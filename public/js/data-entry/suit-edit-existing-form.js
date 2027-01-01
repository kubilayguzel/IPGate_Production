/**
 * IPGate / Davalar - mevcut Portföy Kaydı formuyla düzenleme.
 * `?editSuit=<uuid>` dışında etkin değildir; yeni kayıt akışına dokunmaz.
 * Orijinal DataEntryModule sınıfını, SuitStrategy kodunu ve form alanlarını kullanır.
 * Sadece düzenleme Kaydet düğmesini yakalayarak MEVCUT suits/suit_parties kayıtlarını
 * günceller; yeni suit, transaction, task veya belge oluşturmaz.
 *
 * Sürüm 2026-11-04. Çoklu müvekkiller public.sync_suit_clients ile kaydedilir.
 */
import { supabase, waitForAuthUser, taskService, storageService, authService } from '../../supabase-config.js';

const suitId = new URLSearchParams(location.search).get('editSuit');
if (suitId) {
    const $ = id => document.getElementById(id);
    const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
    const clean = value => String(value ?? '').trim().replace(/\s+/g, ' ');
    const normalized = value => clean(value).toLocaleLowerCase('tr-TR');
    const dateTR = value => {
        const match = String(value || '').match(/^(\d{4})-(\d{2})-(\d{2})/);
        return match ? `${match[3]}.${match[2]}.${match[1]}` : '';
    };
    const parseDate = value => {
        const raw = clean(value);
        if (!raw) return null;
        const m = raw.match(/^(\d{2})\.(\d{2})\.(\d{4})$/) ||
            raw.match(/^(\d{4})-(\d{2})-(\d{2})$/);
        if (!m) throw new Error('Dava açılış tarihi gg.aa.yyyy biçiminde olmalıdır.');
        const iso = m[1].length === 4 ? `${m[1]}-${m[2]}-${m[3]}` : `${m[3]}-${m[2]}-${m[1]}`;
        const dt = new Date(iso + 'T12:00:00Z');
        if (!Number.isFinite(dt.getTime()) || dt.toISOString().slice(0, 10) !== iso) {
            throw new Error('Geçersiz dava açılış tarihi.');
        }
        return dt.toISOString();
    };

    let originalSuit = null;
    let originalParties = [];
    const personNames = new Map();
    let clientId = null;
    let clientRole = null;
    let clientName = '';
    let assetId = null;
    let assetChanged = false;
    let hydrated = false;
    let saving = false;
    let partyObserver = null;

    function inform(message, type = 'info') {
        let box = $('ipgateSuitEditNotice');
        if (!box) {
            box = document.createElement('div');
            box.id = 'ipgateSuitEditNotice';
            box.setAttribute('role', 'status');
            box.style.cssText = 'border-radius:9px;padding:12px 16px;margin:12px 0;line-height:1.45;font-size:13px;';
            const header = document.querySelector('.page-header') || $('portfolioForm');
            header?.insertAdjacentElement('afterend', box);
        }
        const good = type === 'success';
        const bad = type === 'error';
        box.style.background = bad ? '#fff0f0' : good ? '#edf9f0' : '#eef4ff';
        box.style.border = bad ? '1px solid #e9b6b6' : good ? '1px solid #b8e3c3' : '1px solid #c9d9ef';
        box.style.color = bad ? '#8a1c1c' : good ? '#166534' : '#254c82';
        box.textContent = message;
    }

    // DataEntryModule'nin asenkron açılışını ve event listener'larını bekle.
    async function setupOriginalForm() {
        const ipType = $('ipTypeSelect');
        const taskSelect = $('specificTaskType');
        if (!ipType || !taskSelect) throw new Error('Portföy kayıt formu bulunamadı.');
        for (let i = 0; i < 90; i++) {
            if (ipType.value !== 'suit' || !$('clientSection') || taskSelect.options.length < 2) {
                ipType.value = 'suit';
                ipType.dispatchEvent(new Event('change', { bubbles: true }));
            }
            await sleep(170);
            if ($('clientSection') && taskSelect.options.length >= 2) return;
        }
        throw new Error('Dava kayıt formu hazırlanamadı. Sayfayı yeniden açın.');
    }

    function pickPartyKey(role, personId, name) {
        return personId ? `${role}|p:${String(personId)}` : `${role}|n:${normalized(name)}`;
    }

    function currentParties() {
        const state = window.suitPartiesData;
        if (!state || !Array.isArray(state.davaci) || !Array.isArray(state.davali)) {
            throw new Error('Dava tarafı seçicisi henüz hazır değil.');
        }
        const list = [];
        for (const role of ['davaci', 'davali']) {
            for (const party of state[role]) {
                const id = party.id && party.id !== 'free_text' ? String(party.id) : null;
                const name = clean(party.name);
                if (id || name) list.push({ role, person_id: id, free_text_name: name || null });
            }
        }
        return list;
    }

    function renderPartyList(role) {
        // DataEntryModule'nin SuitPartySelector'ı ile AYNI canlı dizi nesnesi.
        // Böylece normal '+' / Enter / X davranışı korunur.
        const container = role === 'davaci' ? $('plaintiffsContainer') : $('defendantsContainer');
        const source = window.suitPartiesData?.[role] || [];
        if (!container) return;
        container.replaceChildren();
        if (!source.length) {
            const empty = document.createElement('div');
            empty.className = 'text-muted small text-center mt-2';
            empty.textContent = 'Henüz taraf eklenmedi.';
            container.appendChild(empty);
            return;
        }
        source.forEach((party, index) => {
            const row = document.createElement('div');
            row.className = 'd-flex justify-content-between align-items-center p-1 mb-1 border-bottom bg-white';
            const name = document.createElement('span');
            name.className = 'small font-weight-bold';
            name.textContent = party.name;
            const remove = document.createElement('button');
            remove.type = 'button';
            remove.className = 'btn btn-xs text-danger border-0 suit-party-remove-btn';
            remove.dataset.role = role;
            remove.dataset.index = String(index);
            remove.setAttribute('aria-label', `${party.name} tarafını kaldır`);
            remove.textContent = '×';
            row.append(name, remove);
            container.appendChild(row);
        });
    }

    function clientKey(id, role) { return `${role || ''}|${id || ''}`; }

    function refreshPrimaryOptions() {
        const select = $('ipgatePrimarySuitClient');
        if (!select) return;
        const currentKey = clientKey(clientId, clientRole);
        const options = [];
        const added = new Set();
        for (const p of currentParties()) {
            if (!p.person_id) continue;
            const key = clientKey(p.person_id, p.role);
            if (added.has(key)) continue;
            added.add(key);
            options.push({ key, name: personNames.get(p.person_id) || p.free_text_name || p.person_id, role: p.role });
        }
        if (clientId && !added.has(currentKey)) {
            options.unshift({ key: currentKey, name: clientName || personNames.get(clientId) || clientId, role: clientRole, legacy: true });
        }
        select.replaceChildren();
        const blank = document.createElement('option');
        blank.value = '';
        blank.textContent = '-- Birincil müvekkili seçin --';
        select.appendChild(blank);
        for (const item of options) {
            const option = document.createElement('option');
            option.value = item.key;
            option.textContent = `${item.name} (${item.role === 'davaci' ? 'Davacı' : 'Davalı'})${item.legacy ? ' – taraf listesinde yok' : ''}`;
            select.appendChild(option);
        }
        select.value = currentKey && options.some(p => p.key === currentKey) ? currentKey : '';
    }

    function showClientSelected(name) {
        const holder = $('selectedSuitClient');
        const label = $('selectedSuitClientName');
        const search = $('suitClientSearch');
        if (label) label.textContent = name || '';
        if (holder) {
            holder.classList.toggle('d-none', !name);
            holder.classList.toggle('d-flex', !!name);
            holder.style.display = name ? 'flex' : 'none';
        }
        if (search) search.style.display = name ? 'none' : 'block';
    }

    async function loadNameMap(rows, primary) {
        const ids = [...new Set([...rows.map(p => p.person_id), primary].filter(Boolean).map(String))];
        if (!ids.length) return;
        const { data, error } = await supabase.from('persons').select('id,name').in('id', ids);
        if (error) throw new Error('Dava tarafı kişi adları yüklenemedi: ' + error.message);
        for (const p of data || []) personNames.set(String(p.id), p.name || String(p.id));
    }

    function hydrateParties(rows) {
        const state = window.suitPartiesData;
        if (!state) throw new Error('Dava tarafları yüklenemedi.');
        for (const role of ['davaci', 'davali']) {
            state[role].splice(0);
            for (const p of rows.filter(p => p.role === role)) {
                const id = p.person_id ? String(p.person_id) : 'free_text';
                const name = clean(personNames.get(id) || p.free_text_name || id);
                if (name) state[role].push({ id, name });
            }
            renderPartyList(role);
        }
    }

    async function hydrateSubjectAsset() {
        if (!assetId) return;
        let name = `Portföy kaydı (${assetId})`, number = '-';
        try {
            const { data } = await supabase.from('portfolio_list_view')
                .select('id,brand_name,application_number,ip_type')
                .eq('id', assetId).maybeSingle();
            if (data) { name = data.brand_name || name; number = data.application_number || '-'; }
        } catch (err) { console.warn('Bağlı IP kaydı adı okunamadı:', err); }
        if ($('selectedSubjectAssetName')) $('selectedSubjectAssetName').textContent = name;
        if ($('selectedSubjectAssetType')) $('selectedSubjectAssetType').textContent = 'Mevcut IP kaydı';
        if ($('selectedSubjectAssetNumber')) $('selectedSubjectAssetNumber').textContent = number;
        $('selectedSubjectAsset')?.classList.remove('d-none');
        $('selectedSubjectAsset')?.classList.add('d-flex');
        if ($('selectedSubjectAsset')) $('selectedSubjectAsset').style.display = 'flex';
        if ($('subjectAssetSearch')) $('subjectAssetSearch').style.display = 'none';
    }

    function addEditTitleField() {
        const card = $('suitDetailsCard');
        if (!card || $('ipgateSuitTitle')) return;
        const group = document.createElement('div');
        group.className = 'form-group full-width';
        group.style.marginBottom = '16px';
        const label = document.createElement('label');
        label.className = 'form-label';
        label.htmlFor = 'ipgateSuitTitle';
        label.textContent = 'Dava Başlığı';
        const input = document.createElement('input');
        input.id = 'ipgateSuitTitle';
        input.className = 'form-input';
        input.type = 'text';
        input.required = true;
        input.value = originalSuit?.title || '';
        group.append(label, input);
        const notesGroup = document.createElement('div');
        notesGroup.className = 'form-group full-width';
        const notesLabel = document.createElement('label');
        notesLabel.className = 'form-label';
        notesLabel.htmlFor = 'suitDescription';
        notesLabel.textContent = 'Dava Açıklaması / Not';
        const notesInput = document.createElement('textarea');
        notesInput.id = 'suitDescription';
        notesInput.className = 'form-input';
        notesInput.rows = 3;
        notesInput.value = originalSuit?.description || '';
        notesGroup.append(notesLabel, notesInput);
        const body = card.querySelector('.card-body-custom') || card;
        body.prepend(notesGroup);
        body.prepend(group);
    }

    function addPrimaryPicker() {
        const card = $('clientSection');
        if (!card || $('ipgatePrimarySuitClient')) return;
        const block = document.createElement('div');
        block.className = 'form-group full-width mt-3';
        const label = document.createElement('label');
        label.htmlFor = 'ipgatePrimarySuitClient';
        label.className = 'form-label';
        label.textContent = 'Taraflar arasından birincil müvekkil (mevcut sistemde tek kişi)';
        const select = document.createElement('select');
        select.id = 'ipgatePrimarySuitClient';
        select.className = 'form-select';
        select.addEventListener('change', () => {
            if (!select.value) {
                clientId = null; clientRole = null; clientName = '';
                showClientSelected('');
                return;
            }
            const split = select.value.indexOf('|');
            clientRole = select.value.slice(0, split);
            clientId = select.value.slice(split + 1);
            clientName = personNames.get(clientId) || select.selectedOptions[0]?.textContent?.split(' (')[0] || clientId;
            if ($('clientRole')) $('clientRole').value = clientRole;
            showClientSelected(clientName);
        });
        const small = document.createElement('div');
        small.className = 'small text-muted mt-2';
        small.textContent = 'Çoklu müvekkil desteği, suit_clients veritabanı migrasyonu ve ayrı UI güncellemesiyle açılacaktır. Mevcut görevler için birincil müvekkil korunur.';
        block.append(label, select, small);
        (card.querySelector('.card-body-custom') || card).appendChild(block);
        refreshPrimaryOptions();
    }

    function hideUnsupportedFileUpload() {
        const input = $('suitDocument');
        const group = input?.closest('.form-group');
        if (group) {
            group.style.display = 'none';
            const info = document.createElement('p');
            info.className = 'small text-muted mt-3';
            info.textContent = 'Mevcut dava evrakları ve işlem geçmişi bu düzenlemede korunur. Evrak ekleme için dava detayındaki/indeksleme ekranındaki belge işlemlerini kullanın.';
            group.insertAdjacentElement('afterend', info);
        }
    }

    async function load() {
        if (!/^[0-9a-f]{8}-[0-9a-f-]{27,}$/i.test(suitId)) throw new Error('Geçersiz dava kayıt ID’si.');
        await waitForAuthUser();
        const [{ data: s, error: se }, { data: p, error: pe }] = await Promise.all([
            supabase.from('suits').select('*').eq('id', suitId).maybeSingle(),
            supabase.from('suit_parties').select('*').eq('suit_id', suitId).order('created_at', { ascending: true })
        ]);
        if (se) throw new Error('Dava kaydı okunamadı: ' + se.message);
        if (pe) throw new Error('Davacı/davalı listesi okunamadı: ' + pe.message);
        if (!s) throw new Error('Dava bulunamadı veya okuma yetkiniz yok.');
        originalSuit = s;
        originalParties = p || [];
        clientId = s.client_id ? String(s.client_id) : null;
        clientRole = s.client_role || null;
        assetId = s.ip_record_id || null;
        await loadNameMap(originalParties, clientId);
        clientName = personNames.get(clientId) || clientId || '';
        await setupOriginalForm();
        const taskSel = $('specificTaskType');
        if (!s.transaction_type_id || ![...taskSel.options].some(opt => opt.value === String(s.transaction_type_id))) {
            throw new Error('Bu davanın kayıtlı spesifik iş tipi mevcut form seçeneklerinde bulunmuyor. Güvenlik nedeniyle düzenleme başlatılmadı.');
        }
        taskSel.value = String(s.transaction_type_id);
        taskSel.dispatchEvent(new Event('change', { bubbles: true }));
        await sleep(40);
        if (!$('suitPartySelector') || !window.suitPartiesData) throw new Error('Dava bilgileri formu yüklenemedi.');
        const court = $('suitCourt');
        if (court) {
            const known = [...court.options].some(opt => opt.value === s.court_name);
            court.value = known ? s.court_name : 'other';
            court.dispatchEvent(new Event('change', { bubbles: true }));
            if (!known && $('customCourtInput')) {
                $('customCourtInput').value = s.court_name || '';
                $('customCourtInput').style.display = 'block';
            }
        }
        if ($('suitCaseNo')) $('suitCaseNo').value = s.file_no || '';
        if ($('suitStatusSelect')) {
            const statusSel = $('suitStatusSelect');
            if (s.status && ![...statusSel.options].some(opt => opt.value === s.status)) {
                statusSel.add(new Option(s.status + ' (mevcut)', s.status));
            }
            statusSel.value = s.status || 'continue';
        }
        if ($('suitOpeningDate')) {
            const opening = $('suitOpeningDate');
            const iso = String(s.opening_date || '').slice(0, 10);
            opening.value = dateTR(iso);
            if (opening._flatpickr && iso) opening._flatpickr.setDate(iso, true, 'Y-m-d');
        }
        if ($('clientRole')) $('clientRole').value = clientRole || '';
        showClientSelected(clientName);
        hydrateParties(originalParties);
        await hydrateSubjectAsset();
        addEditTitleField();
        if (!window.ipgateSuitClients) throw new Error('Çoklu müvekkil seçim modülü yüklenemedi.');
        await window.ipgateSuitClients.initExisting(s);
        hideUnsupportedFileUpload();
        // Düzenleme modunda müvekkil yalnızca TARAF listesinden seçilir.
        // Eski tekli arama/kişi oluşturma kontrolleri ikinci bir bağımsız seçim
        // gibi davranıp istemsiz client_id değişimine yol açmasın.
        const legacyClientSearch = $('suitClientSearch')?.closest('.form-group');
        if (legacyClientSearch) legacyClientSearch.style.display = 'none';
        if ($('clearSuitClient')) $('clearSuitClient').style.display = 'none';
        // Birincil müvekkilin Davacı/Davalı sıfatı değiştirilince ilgili kişi
        // diğer taraf grubuna taşınır; çoklu seçim modülü alanı yönetir.
        if ($('clientRole')) $('clientRole').disabled = false;
        // Mevcut transaction türü, dava ID ve ilişkili görev geçmişi değiştirilemez.
        $('ipTypeSelect').disabled = true;
        taskSel.disabled = true;
        if ($('originSelect')) $('originSelect').disabled = true;
        const title = document.querySelector('.page-title');
        if (title) title.textContent = 'Dava Portföy Kaydı Düzenle';
        const subtitle = document.querySelector('.page-subtitle');
        if (subtitle) subtitle.textContent = `${s.file_no || 'Esas no yok'} · ${s.court_name || 'Mahkeme belirtilmemiş'} — mevcut dava kayıt formu`;
        if ($('savePortfolioBtn')) $('savePortfolioBtn').textContent = 'Değişiklikleri Kaydet';
        const cancel = document.querySelector('.premium-footer-actions button[onclick]');
        if (cancel) cancel.setAttribute('onclick', "window.location.href='portfolio.html?activeTab=litigation'");
        const containers = [$('plaintiffsContainer'), $('defendantsContainer')].filter(Boolean);
        partyObserver = new MutationObserver(() => refreshPrimaryOptions());
        for (const container of containers) partyObserver.observe(container, { childList: true });
        await loadAndRenderSuitFinancials();
        hydrated = true;
        inform('Mevcut dava bilgileri yüklendi. Dava numarası, mahkeme, açıklama, taraflar ve birincil müvekkil bu formdan düzenlenebilir. İlgili işlemler, görevler ve belgeler korunur.');
    }
    // =========================================================================
    // DAVA DOSYASI FİNANSAL HAREKETLER (SALT-OKUNUR TAHAKKUKLAR) &
    // MASRAF / TAHAKKUK İŞİ TETİKLEME MODÜLÜ
    // =========================================================================
    const EXPENSE_CATEGORIES = [
        'Bilirkişi Ücreti / Ek Rapor Ücreti',
        'Teminat Masrafı',
        'Gider Avansı / Delil Avansı',
        'Keşif Harcı ve Masrafı',
        'Harç / Tamamlama Harcı',
        'Vekalet / Hizmet Ücreti',
        'Diğer Masraf'
    ];

    function escHtml(val) {
        return String(val ?? '').replace(/[&<>"']/g, m => ({
            '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;'
        }[m]));
    }

    function parseJsonSafe(raw) {
        if (!raw) return {};
        if (typeof raw === 'object' && !Array.isArray(raw)) return raw;
        if (typeof raw === 'string') {
            try {
                const p = JSON.parse(raw);
                return (p && typeof p === 'object' && !Array.isArray(p)) ? p : {};
            } catch (_) { return {}; }
        }
        return {};
    }

    function formatAccrualMoney(amountData) {
        if (!amountData) return '0 TRY';
        const fmt = (n, curr) => `${new Intl.NumberFormat('tr-TR', { minimumFractionDigits: 0, maximumFractionDigits: 2 }).format(Number(n) || 0)} ${curr || 'TRY'}`;
        if (Array.isArray(amountData)) {
            if (!amountData.length) return '0 TRY';
            return amountData.map(x => fmt(x.amount, x.currency)).join(' + ');
        }
        if (typeof amountData === 'object') {
            return fmt(amountData.amount, amountData.currency);
        }
        return fmt(amountData, 'TRY');
    }

    function getStoragePathFromUrl(url) {
        if (!url) return null;
        const marker = '/documents/';
        const idx = String(url).indexOf(marker);
        if (idx === -1) return null;
        try {
            return decodeURIComponent(String(url).slice(idx + marker.length).split('?')[0]);
        } catch (_) {
            return String(url).slice(idx + marker.length).split('?')[0];
        }
    }

    function ensureSuitFinancialSection() {
        if ($('ipgateSuitFinancialCard')) return;
        const footer = document.querySelector('.premium-footer-actions');
        if (!footer) return;

        const section = document.createElement('div');
        section.id = 'ipgateSuitFinancialCard';
        section.className = 'form-section mt-4';
        section.style.borderLeft = '5px solid #16a34a';

        const optionsHtml = EXPENSE_CATEGORIES
            .map(cat => `<option value="${escHtml(cat)}">${escHtml(cat)}</option>`)
            .join('');

        section.innerHTML = `
            <div class="d-flex justify-content-between align-items-center flex-wrap mb-3 pb-2" style="border-bottom: 2px solid #f1f5f9; gap: 10px;">
                <h3 class="section-title mb-0 border-0 pb-0" style="color: #166534;">
                    <span><i class="fas fa-file-invoice-dollar mr-2 text-success"></i> Finansal Hareketler &amp; Masraf / Tahakkuk Talepleri</span>
                </h3>
                <button type="button" id="btnToggleSuitExpenseTrigger" class="btn btn-sm btn-success rounded-pill px-3 font-weight-bold shadow-sm">
                    <i class="fas fa-plus mr-1"></i> Masraf / Tahakkuk İşi Oluştur
                </button>
            </div>

            <div class="card-body-custom pt-1">
                <div id="suitExpenseTriggerFormBox" class="p-3 mb-4 rounded border bg-light shadow-sm" style="display: none;">
                    <h6 class="font-weight-bold text-dark mb-3">
                        <i class="fas fa-coins text-warning mr-2"></i>Yeni Masraf / Tahakkuk İşi Tetikle
                    </h6>
                    <div class="row">
                        <div class="col-md-5 mb-3">
                            <label class="small font-weight-bold text-dark mb-1" for="suitExpenseTypeSelect">Masraf / İşlem Türü <span class="text-danger">*</span></label>
                            <select id="suitExpenseTypeSelect" class="form-control">
                                ${optionsHtml}
                            </select>
                        </div>
                        <div class="col-md-7 mb-3">
                            <label class="small font-weight-bold text-dark mb-1" for="suitExpenseDocInput">Dayanak Evrak / Ara Karar / Makbuz (Opsiyonel)</label>
                            <input type="file" id="suitExpenseDocInput" class="form-control-file border rounded p-1 bg-white w-100" accept=".pdf,.png,.jpg,.jpeg,.doc,.docx">
                            <small class="text-muted">Tensip zaptı, ara karar veya harç/masraf makbuzunu eklerseniz muhasebe ekranında doğrudan görünür.</small>
                        </div>
                        <div class="col-12 mb-3">
                            <label class="small font-weight-bold text-dark mb-1" for="suitExpenseNoteInput">Tutar ve Açıklama Notu <span class="text-muted font-weight-normal">(Muhasebeye İletilir)</span></label>
                            <textarea id="suitExpenseNoteInput" class="form-control" rows="2" placeholder="Örn: Tensip zaptı gereği 15.000 TL bilirkişi ücreti (2 hafta kesin süre)..."></textarea>
                        </div>
                    </div>
                    <div class="d-flex justify-content-end" style="gap: 8px;">
                        <button type="button" id="btnCancelSuitExpenseTrigger" class="btn btn-sm btn-secondary px-3">Vazgeç</button>
                        <button type="button" id="btnSubmitSuitExpenseTrigger" class="btn btn-sm btn-success px-4 font-weight-bold">
                            <i class="fas fa-paper-plane mr-1"></i> Tahakkuk İşi Oluştur (Açık)
                        </button>
                    </div>
                </div>

                <div id="suitFinancialNotice" class="mb-3" style="display: none;"></div>

                <div class="mb-4">
                    <div class="small font-weight-bold text-uppercase text-muted mb-2">
                        <i class="fas fa-clock mr-1 text-warning"></i> Açık / Bekleyen Tahakkuk İşleri (53)
                    </div>
                    <div id="suitPendingAccrualTasksContainer">
                        <div class="text-muted small p-2">Yükleniyor...</div>
                    </div>
                </div>

                <div>
                    <div class="small font-weight-bold text-uppercase text-muted mb-2">
                        <i class="fas fa-receipt mr-1 text-success"></i> Oluşmuş Tahakkuklar (Salt-Okunur)
                    </div>
                    <div id="suitCreatedAccrualsContainer">
                        <div class="text-muted small p-2">Yükleniyor...</div>
                    </div>
                </div>
            </div>
        `;

        footer.insertAdjacentElement('beforebegin', section);

        $('btnToggleSuitExpenseTrigger')?.addEventListener('click', () => {
            const box = $('suitExpenseTriggerFormBox');
            if (!box) return;
            const willOpen = box.style.display === 'none';
            box.style.display = willOpen ? 'block' : 'none';
        });

        $('btnCancelSuitExpenseTrigger')?.addEventListener('click', () => {
            const box = $('suitExpenseTriggerFormBox');
            if (box) box.style.display = 'none';
            if ($('suitExpenseNoteInput')) $('suitExpenseNoteInput').value = '';
            if ($('suitExpenseDocInput')) $('suitExpenseDocInput').value = '';
        });

        $('btnSubmitSuitExpenseTrigger')?.addEventListener('click', () => {
            void handleCreateSuitExpenseTask();
        });

        $('suitPendingAccrualTasksContainer')?.addEventListener('click', (ev) => {
            const delBtn = ev.target.closest('.btn-delete-suit-accrual-task');
            if (delBtn) {
                ev.preventDefault();
                const tId = delBtn.dataset.taskId;
                if (tId) void handleDeleteSuitExpenseTask(tId, delBtn);
            }
        });
    }

    function showFinancialNotice(msg, kind = 'info') {
        const el = $('suitFinancialNotice');
        if (!el) return;
        const cls = kind === 'error' ? 'alert-danger' : kind === 'success' ? 'alert-success' : 'alert-info';
        el.className = `alert ${cls} small py-2 px-3 mb-3`;
        el.textContent = msg;
        el.style.display = 'block';
    }

    async function loadAndRenderSuitFinancials() {
        ensureSuitFinancialSection();
        const tasksBox = $('suitPendingAccrualTasksContainer');
        const accrualsBox = $('suitCreatedAccrualsContainer');
        if (!tasksBox || !accrualsBox) return;

        try {
            // 1. Bu davaya doğrudan bağlı görevleri (tasks.ip_record_id = suitId) ve varsa davayı doğuran açılış görevini (originalSuit.task_id) bul
            const directTasksQuery = supabase
                .from('tasks')
                .select('id, title, task_type_id, status, priority, assigned_to, created_at, details, task_documents(id, document_name, document_url, document_type)')
                .eq('ip_record_id', String(suitId))
                .order('created_at', { ascending: false });

            const openingTaskId = originalSuit?.task_id ? String(originalSuit.task_id) : null;
            const openingTaskQuery = openingTaskId
                ? supabase
                    .from('tasks')
                    .select('id, title, task_type_id, status, priority, assigned_to, created_at, details, task_documents(id, document_name, document_url, document_type)')
                    .eq('id', openingTaskId)
                    .maybeSingle()
                : Promise.resolve({ data: null });

            const [directRes, openingRes] = await Promise.all([directTasksQuery, openingTaskQuery]);
            if (directRes.error) throw directRes.error;

            const taskMap = new Map();
            (directRes.data || []).forEach(t => taskMap.set(String(t.id), t));
            if (openingRes?.data?.id) {
                taskMap.set(String(openingRes.data.id), openingRes.data);
            }

            // 2. Bu görevlerden herhangi birini parent_task_id olarak referans alan 53 (Tahakkuk) işlerini de yakala (örn. YİDK 49 açılışının 53 işi)
            const baseTaskIds = [...taskMap.keys()];
            if (baseTaskIds.length > 0) {
                const { data: child53Rows } = await supabase
                    .from('tasks')
                    .select('id, title, task_type_id, status, priority, assigned_to, created_at, details, task_documents(id, document_name, document_url, document_type)')
                    .eq('task_type_id', '53')
                    .in('details->>parent_task_id', baseTaskIds);

                (child53Rows || []).forEach(t => taskMap.set(String(t.id), t));
            }

            const allSuitTaskIds = [...taskMap.keys()];

            // 3. Bu görev ailesine bağlı gerçek tahakkukları (accruals) çek
            let accruals = [];
            if (allSuitTaskIds.length > 0) {
                const { data: accRows, error: accErr } = await supabase
                    .from('accruals')
                    .select('*, accrual_items(*), accrual_documents(*)')
                    .in('task_id', allSuitTaskIds)
                    .order('created_at', { ascending: false });
                if (accErr) throw accErr;
                accruals = accRows || [];
            }

            // Müvekkil/Fatura tarafı isimlerini çöz
            const partyIds = [...new Set(
                accruals.flatMap(a => [a.tp_invoice_party_id, a.service_invoice_party_id]).filter(Boolean).map(String)
            )];
            const missingPartyIds = partyIds.filter(id => !personNames.has(id));
            if (missingPartyIds.length > 0) {
                const { data: pRows } = await supabase.from('persons').select('id, name').in('id', missingPartyIds);
                (pRows || []).forEach(p => personNames.set(String(p.id), p.name || String(p.id)));
            }

            const taskIdsWithAccrual = new Set(accruals.map(a => String(a.task_id || '')).filter(Boolean));
            const referencedAccrualIds = new Set(accruals.map(a => String(a.id)));

            // 4. Henüz tamamlanmamış / iptal edilmemiş 53 tahakkuk görevlerini ayır
            const active53Tasks = [...taskMap.values()]
                .filter(t => String(t.task_type_id) === '53' && !['completed', 'cancelled', 'client_approval_closed', 'client_no_response_closed'].includes(String(t.status || '')))
                .sort((a, b) => new Date(b.created_at || 0) - new Date(a.created_at || 0));

            if (active53Tasks.length === 0) {
                tasksBox.innerHTML = `<div class="text-center p-3 text-muted border rounded bg-light small"><i class="fas fa-check-circle mr-1 text-secondary"></i>Açık veya bekleyen tahakkuk oluşturma işi bulunmuyor.</div>`;
            } else {
                tasksBox.innerHTML = active53Tasks.map(t => {
                    const d = parseJsonSafe(t.details);
                    const isSuitEditTriggered = d.source === 'suit_edit_manual_accrual';
                    const hasDraft = Boolean(d.draft_accrual);
                    const hasTargetAcc = Boolean(d.target_accrual_id && referencedAccrualIds.has(String(d.target_accrual_id))) || taskIdsWithAccrual.has(String(t.id));
                    const canDelete = isSuitEditTriggered && !hasDraft && !hasTargetAcc && ['open', 'pending'].includes(String(t.status || ''));

                    const statusBadge = t.status === 'open'
                        ? '<span class="badge badge-primary px-2 py-1">Açık (Muhasebe Bekleniyor)</span>'
                        : '<span class="badge badge-secondary px-2 py-1">Beklemede (Ana İşin Kapanması Bekleniyor)</span>';

                    const categoryBadge = d.expense_category
                        ? `<span class="badge badge-warning text-dark border mr-2">${escHtml(d.expense_category)}</span>`
                        : '';

                    const noteHtml = d.lawyer_expense_note
                        ? `<div class="small text-dark mt-1"><strong>Not:</strong> ${escHtml(d.lawyer_expense_note)}</div>`
                        : (t.description ? `<div class="small text-muted mt-1">${escHtml(t.description)}</div>` : '');

                    const docs = Array.isArray(t.task_documents) ? t.task_documents : [];
                    const docLinksHtml = docs.length
                        ? `<div class="mt-2 d-flex flex-wrap" style="gap:6px;">${docs.map(doc => `
                            <a href="${escHtml(doc.document_url)}" target="_blank" rel="noopener" class="btn btn-xs btn-outline-secondary py-0 px-2" style="font-size:12px;">
                                <i class="fas fa-paperclip mr-1"></i>${escHtml(doc.document_name || 'Dayanak Belge')}
                            </a>`).join('')}</div>`
                        : '';

                    const createdDate = t.created_at ? new Date(t.created_at).toLocaleDateString('tr-TR') : '-';

                    let actionHtml = '';
                    if (isSuitEditTriggered) {
                        if (canDelete) {
                            actionHtml = `
                                <button type="button" class="btn btn-sm btn-outline-danger btn-delete-suit-accrual-task" data-task-id="${escHtml(t.id)}" title="Muhasebe henüz işlem yapmadığı için bu tahakkuk işini geri alıp silebilirsiniz.">
                                    <i class="fas fa-trash-alt mr-1"></i> Talebi Sil
                                </button>`;
                        } else {
                            actionHtml = `<span class="badge badge-light border text-muted p-2" title="Muhasebe tarafından taslak kaydedildiği veya tahakkuk oluşturulduğu için silinemez."><i class="fas fa-lock mr-1"></i>İşlemde (Silinemez)</span>`;
                        }
                    }

                    return `
                        <div class="card shadow-sm border mb-2">
                            <div class="card-body py-2 px-3 d-flex justify-content-between align-items-center flex-wrap" style="gap: 10px;">
                                <div style="min-width: 240px; flex: 1;">
                                    <div class="d-flex align-items-center flex-wrap" style="gap: 6px;">
                                        <strong class="text-dark">#${escHtml(t.id)}</strong>
                                        ${categoryBadge}
                                        <span class="font-weight-bold text-primary">${escHtml(t.title || 'Tahakkuk Oluşturma')}</span>
                                        ${statusBadge}
                                        <small class="text-muted ml-1"><i class="far fa-calendar-alt mr-1"></i>${escHtml(createdDate)}</small>
                                    </div>
                                    ${noteHtml}
                                    ${docLinksHtml}
                                </div>
                                <div>${actionHtml}</div>
                            </div>
                        </div>`;
                }).join('');
            }

            // 5. Oluşmuş gerçek tahakkukları SALT-OKUNUR kartlar halinde çiz (İş Düzenle ekranıyla aynı stil, Düzenle butonu YOK)
            if (accruals.length === 0) {
                accrualsBox.innerHTML = `<div class="text-center p-3 text-muted border rounded bg-light small"><i class="fas fa-receipt mr-2"></i>Bu dava dosyasına ait oluşmuş tahakkuk kaydı bulunamadı.</div>`;
            } else {
                accrualsBox.innerHTML = `
                    <div class="row w-100 m-0">
                        ${accruals.map(a => {
                            const amountStr = formatAccrualMoney(a.total_amount);
                            let statusColor = '#f39c12';
                            let statusText = 'Ödenmedi';
                            if (a.status === 'paid') { statusColor = '#27ae60'; statusText = 'Ödendi'; }
                            else if (a.status === 'partially_paid') { statusColor = '#e67e22'; statusText = 'Kısmen Ödendi'; }
                            else if (a.status === 'cancelled') { statusColor = '#95a5a6'; statusText = 'İptal'; }

                            const linkedTask = taskMap.get(String(a.task_id || ''));
                            const linkedTaskDetails = parseJsonSafe(linkedTask?.details);
                            const relatedTitle = linkedTaskDetails.expense_category
                                || (linkedTask?.title ? String(linkedTask.title).replace(/^Tahakkuk Oluşturma:\s*/i, '') : null)
                                || a.accrual_type
                                || 'Dava Tahakkuku';

                            const partyName = personNames.get(String(a.tp_invoice_party_id || ''))
                                || personNames.get(String(a.service_invoice_party_id || ''))
                                || clientName
                                || '-';
                            const createdStr = a.created_at ? new Date(a.created_at).toLocaleDateString('tr-TR') : '-';
                            const invNo = a.evreka_invoice_no || a.tpe_invoice_no || null;

                            const itemsList = Array.isArray(a.accrual_items) && a.accrual_items.length
                                ? `<div class="small text-muted mt-2 pt-2 border-top">
                                    ${a.accrual_items.map(it => `<span class="mr-3"><i class="fas fa-angle-right mr-1"></i>${escHtml(it.item_name)} (${escHtml(formatAccrualMoney({ amount: it.total_amount, currency: it.currency }))})</span>`).join('')}
                                   </div>`
                                : '';

                            const noteLine = a.description
                                ? `<div class="small text-secondary mt-1" style="white-space: pre-line;">${escHtml(a.description)}</div>`
                                : '';

                            return `
                                <div class="col-12 mb-2 px-0">
                                    <div class="card shadow-sm border-light w-100">
                                        <div class="card-body py-3 px-3">
                                            <div class="d-flex justify-content-between align-items-start flex-wrap" style="gap: 10px;">
                                                <div>
                                                    <div class="d-flex align-items-center flex-wrap" style="gap: 8px;">
                                                        <span class="badge badge-dark">#${escHtml(a.id)}</span>
                                                        <strong class="text-primary">${escHtml(relatedTitle)}</strong>
                                                        <span class="badge badge-light border text-secondary">${escHtml(a.accrual_type || 'Hizmet')}</span>
                                                        ${invNo ? `<span class="badge badge-info"><i class="fas fa-file-invoice mr-1"></i>Fatura: ${escHtml(invNo)}</span>` : ''}
                                                    </div>
                                                    <div class="small text-muted mt-1">
                                                        <i class="fas fa-user-tie mr-1"></i>Müvekkil/Cari: <strong>${escHtml(partyName)}</strong>
                                                        <span class="mx-2">·</span>
                                                        <i class="far fa-calendar-alt mr-1"></i>${escHtml(createdStr)}
                                                        ${a.task_id ? `<span class="mx-2">·</span>Bağlı İş: <strong>#${escHtml(a.task_id)}</strong>` : ''}
                                                    </div>
                                                    ${noteLine}
                                                    ${itemsList}
                                                </div>
                                                <div class="text-right">
                                                    <h5 class="mb-1 font-weight-bold text-dark">${escHtml(amountStr)}</h5>
                                                    <span class="badge badge-pill text-white px-3 py-1" style="background-color: ${statusColor}; font-size: 0.8rem;">${statusText}</span>
                                                </div>
                                            </div>
                                        </div>
                                    </div>
                                </div>`;
                        }).join('')}
                    </div>`;
            }
        } catch (err) {
            console.error('[Suit Financials] Yükleme hatası:', err);
            tasksBox.innerHTML = `<div class="alert alert-danger small mb-0">Tahakkuk verileri yüklenemedi: ${escHtml(err?.message || String(err))}</div>`;
            accrualsBox.innerHTML = '';
        }
    }

    async function handleCreateSuitExpenseTask() {
        const submitBtn = $('btnSubmitSuitExpenseTrigger');
        const category = clean($('suitExpenseTypeSelect')?.value);
        const note = clean($('suitExpenseNoteInput')?.value);
        const file = $('suitExpenseDocInput')?.files?.[0] || null;

        if (!category) {
            showFinancialNotice('Lütfen bir masraf / işlem türü seçin.', 'error');
            return;
        }

        // Aktif birincil müvekkili çöz
        let activeOwnerId = clientId || originalSuit?.client_id || null;
        let activeOwnerName = clientName || personNames.get(String(activeOwnerId || '')) || '-';
        try {
            if (window.ipgateSuitClients) {
                const sel = window.ipgateSuitClients.getSelection();
                if (sel?.primary?.person_id) {
                    activeOwnerId = String(sel.primary.person_id);
                    activeOwnerName = sel.name || personNames.get(activeOwnerId) || activeOwnerName;
                }
            }
        } catch (_) {}

        if (submitBtn) {
            submitBtn.disabled = true;
            submitBtn.innerHTML = '<i class="fas fa-spinner fa-spin mr-1"></i> Oluşturuluyor...';
        }

        let uploadedStoragePath = null;

        try {
            // 1. 53 (Tahakkuk) atama sorumlusunu çöz
            let assignedUid = null;
            let assignedEmail = 'Atanmamış';
            const { data: rule53 } = await supabase
                .from('task_assignments')
                .select('assignee_ids')
                .eq('id', '53')
                .maybeSingle();

            if (rule53?.assignee_ids?.length > 0) {
                assignedUid = String(rule53.assignee_ids[0]);
                const { data: u53 } = await supabase
                    .from('users')
                    .select('id, email, disabled')
                    .eq('id', assignedUid)
                    .maybeSingle();
                if (u53 && !u53.disabled) {
                    assignedEmail = u53.email || 'Atanmamış';
                }
            }

            const session = await authService.getCurrentSession();
            const callerEmail = session?.user?.email || null;

            const currentFileNo = clean($('suitCaseNo')?.value) || originalSuit?.file_no || '-';
            const currentSuitTitle = clean($('ipgateSuitTitle')?.value) || originalSuit?.title || originalSuit?.court_name || 'Dava Dosyası';
            const taskTitle = `Tahakkuk Oluşturma: ${category} - ${currentFileNo !== '-' ? currentFileNo : currentSuitTitle}`;
            const taskDesc = note
                ? `[${category}] ${note}`
                : `"${currentSuitTitle}" (${currentFileNo}) dava dosyası için "${category}" tahakkuk talebi.`;

            // 2. Açık (open) statüde 53 - Tahakkuk Oluşturma görevini oluştur
            const createRes = await taskService.createTask({
                task_type_id: '53',
                title: taskTitle,
                description: taskDesc,
                priority: 'high',
                status: 'open',
                assigned_to: assignedUid,
                ip_record_id: String(suitId),
                task_owner_id: activeOwnerId ? String(activeOwnerId) : null,
                details: {
                    source: 'suit_edit_manual_accrual',
                    suit_id: String(suitId),
                    expense_category: category,
                    lawyer_expense_note: note || null,
                    assigned_to_email: assignedEmail,
                    iprecord_application_no: currentFileNo,
                    iprecord_title: currentSuitTitle,
                    iprecord_applicant_name: activeOwnerName || '-',
                    triggered_by_email: callerEmail
                },
                history: [
                    {
                        action: `Dava Portföy Kaydı Düzenle ekranından "${category}" için açık tahakkuk işi tetiklendi.`,
                        timestamp: new Date().toISOString(),
                        userEmail: callerEmail
                    }
                ]
            });

            if (!createRes?.success) {
                throw new Error(createRes?.error?.message || createRes?.error || 'Tahakkuk işi oluşturulamadı.');
            }

            const newTaskId = String(createRes.data?.id || createRes.id);

            // 3. Varsa dayanak belgeyi (tensip / ara karar / dekont) yükle ve göreve bağla
            if (file) {
                const docId = crypto.randomUUID();
                const safeName = file.name.replace(/[^a-zA-Z0-9.\-_]/g, '_');
                uploadedStoragePath = `tasks/${newTaskId}/${Date.now()}_${docId}_${safeName}`;

                const upRes = await storageService.uploadFile('documents', uploadedStoragePath, file);
                if (!upRes?.success) {
                    throw new Error('Görev açıldı ancak dayanak belge yüklenemedi: ' + (upRes?.error || 'Bilinmeyen hata'));
                }

                const { error: docErr } = await supabase.from('task_documents').insert([{
                    id: docId,
                    task_id: newTaskId,
                    document_name: file.name,
                    document_url: upRes.url,
                    document_type: 'supporting_expense_doc'
                }]);
                if (docErr) throw docErr;

                // Görevin JSON details.documents alanına da yansıt ki tüm eski/yeni modallar belgeyi hemen görsün
                const { data: latestTask } = await supabase.from('tasks').select('details').eq('id', newTaskId).maybeSingle();
                const latestDetails = parseJsonSafe(latestTask?.details);
                latestDetails.documents = [
                    ...(Array.isArray(latestDetails.documents) ? latestDetails.documents : []),
                    { id: docId, name: file.name, url: upRes.url, storagePath: uploadedStoragePath, type: 'supporting_expense_doc' }
                ];
                await supabase.from('tasks').update({ details: latestDetails }).eq('id', newTaskId);
            }

            // Formu temizle & kapat, listeyi yenile
            if ($('suitExpenseNoteInput')) $('suitExpenseNoteInput').value = '';
            if ($('suitExpenseDocInput')) $('suitExpenseDocInput').value = '';
            if ($('suitExpenseTriggerFormBox')) $('suitExpenseTriggerFormBox').style.display = 'none';

            showFinancialNotice(`#${newTaskId} numaralı "${category}" tahakkuk oluşturma işi Açık statüde oluşturuldu.`, 'success');
            await loadAndRenderSuitFinancials();
        } catch (err) {
            console.error('[Suit Financials] Tahakkuk işi oluşturma hatası:', err);
            showFinancialNotice('Hata: ' + (err?.message || String(err)), 'error');
        } finally {
            if (submitBtn) {
                submitBtn.disabled = false;
                submitBtn.innerHTML = '<i class="fas fa-paper-plane mr-1"></i> Tahakkuk İşi Oluştur (Açık)';
            }
        }
    }

    async function handleDeleteSuitExpenseTask(taskId, btnEl) {
        if (!confirm(`#${taskId} numaralı açık tahakkuk talebini geri alıp silmek istediğinize emin misiniz?
(Bu işlem muhasebe ekranındaki açık tahakkuk görevini de silecektir.)`)) {
            return;
        }

        if (btnEl) btnEl.disabled = true;

        try {
            // Silmeden hemen önce veritabanından canlı kontrol: Muhasebe bu sırada tahakkuk veya taslak girmiş mi?
            const [{ data: freshTask, error: tErr }, { data: linkedAccs, error: aErr }] = await Promise.all([
                supabase.from('tasks').select('id, status, task_type_id, details').eq('id', String(taskId)).maybeSingle(),
                supabase.from('accruals').select('id').eq('task_id', String(taskId)).limit(1)
            ]);

            if (tErr) throw tErr;
            if (aErr) throw aErr;

            if (!freshTask) {
                showFinancialNotice('Bu tahakkuk işi zaten silinmiş.', 'info');
                await loadAndRenderSuitFinancials();
                return;
            }

            const d = parseJsonSafe(freshTask.details);
            if (d.source !== 'suit_edit_manual_accrual') {
                throw new Error('Yalnızca Dava Portföy Kaydı Düzenle ekranından tetiklenen masraf/tahakkuk talepleri buradan silinebilir.');
            }
            if (freshTask.status === 'completed' || (linkedAccs && linkedAccs.length > 0) || d.target_accrual_id || d.draft_accrual) {
                throw new Error('Muhasebe tarafından bu işe tahakkuk veya taslak veri girildiği için talep artık silinemez.');
            }

            // Varsa Storage'daki dayanak belgelerini topla
            const { data: taskDocs } = await supabase
                .from('task_documents')
                .select('document_url')
                .eq('task_id', String(taskId));

            const pathsToRemove = (taskDocs || [])
                .map(doc => getStoragePathFromUrl(doc.document_url))
                .filter(Boolean);

            if (pathsToRemove.length > 0) {
                const { error: stErr } = await supabase.storage.from('documents').remove(pathsToRemove);
                if (stErr) console.warn('Dayanak belge storage silme uyarısı:', stErr);
            }

            const { error: delErr } = await supabase.from('tasks').delete().eq('id', String(taskId));
            if (delErr) throw delErr;

            showFinancialNotice(`#${taskId} numaralı tahakkuk talebi ve açık tahakkuk görevi silindi.`, 'success');
            await loadAndRenderSuitFinancials();
        } catch (err) {
            console.error('[Suit Financials] Tahakkuk işi silme hatası:', err);
            showFinancialNotice('Silinemedi: ' + (err?.message || String(err)), 'error');
            await loadAndRenderSuitFinancials();
        } finally {
            if (btnEl && document.body.contains(btnEl)) btnEl.disabled = false;
        }
    }


    // Sadece düzenleme modunda veri kaybını engelleyen kontrollü kayıt.
    async function save() {
        if (saving || !hydrated) return;
        let clientSelection;
        try {
            if (!window.ipgateSuitClients) throw new Error('Çoklu müvekkil seçimi yüklenemedi.');
            clientSelection = window.ipgateSuitClients.getSelection();
            clientId = clientSelection.primary.person_id;
            clientRole = clientSelection.primary.role;
            clientName = clientSelection.name;
        } catch (error) {
            inform(error.message || 'Müvekkil seçiminde hata oluştu.', 'error');
            return;
        }
        const title = clean($('ipgateSuitTitle')?.value);
        const caseNo = clean($('suitCaseNo')?.value);
        const court = $('suitCourt')?.value === 'other' ? clean($('customCourtInput')?.value) : clean($('suitCourt')?.value);
        const status = clean($('suitStatusSelect')?.value);
        if (!title || !court || !status) {
            inform('Dava başlığı, mahkeme ve durum alanları zorunludur.', 'error');
            return;
        }
        if (clientId && !clientRole) {
            inform('Birincil müvekkil için Davacı/Davalı rolü seçilmeli.', 'error');
            return;
        }
        // Var olan birincil müvekkil taraf listesinde yoksa ve kullanıcı onu
        // değiştirmediyse mevcut ilişki aynen korunur.
        if (originalSuit.client_id && !clientId) {
            inform('Birincil müvekkil boş bırakılamaz. İlgili tarafı veya mevcut müvekkili seçin.', 'error');
            return;
        }
        let opened;
        try { opened = parseDate($('suitOpeningDate')?.value); }
        catch (e) { inform(e.message, 'error'); return; }
        if (!opened && originalSuit.opening_date) {
            inform('Dava açılış tarihi boş bırakılamaz.', 'error');
            return;
        }
        // Form içinde yazılıp Enter'a basılmamış isimleri de kaybetme.
        for (const [role, inputId, buttonRole] of [
            ['davaci', 'plaintiffInput', 'davaci'], ['davali', 'defendantInput', 'davali']
        ]) {
            const input = $(inputId);
            if (clean(input?.value)) {
                // Orijinal SuitPartySelector'ın serbest giriş butonunu kullan.
                $('suitPartySelector')?.querySelector(`.suit-free-party-btn[data-role="${buttonRole}"]`)?.click();
            }
        }
        const desired = currentParties();
        const clientChanged = clientId !== (originalSuit.client_id || null) || clientRole !== (originalSuit.client_role || null);
        if (clientId && clientRole && clientChanged && !desired.some(p => p.person_id === clientId && p.role === clientRole)) {
            desired.push({ role: clientRole, person_id: clientId, free_text_name: clientName || personNames.get(clientId) || null });
        }
        const oldKeys = new Set(originalParties.filter(p => ['davaci', 'davali'].includes(p.role)).map(p => pickPartyKey(p.role,p.person_id,p.free_text_name)));
        const desiredKeys = new Set(desired.map(p => pickPartyKey(p.role,p.person_id,p.free_text_name)));
        const inserts = desired.filter(p => !oldKeys.has(pickPartyKey(p.role,p.person_id,p.free_text_name)));
        const deletions = originalParties.filter(p => ['davaci', 'davali'].includes(p.role) && !desiredKeys.has(pickPartyKey(p.role,p.person_id,p.free_text_name)));
        const btn = $('savePortfolioBtn');
        saving = true;
        if (btn) { btn.disabled = true; btn.textContent = 'Kaydediliyor…'; }
        try {
            const payload = {
                title,
                file_no: caseNo || null,
                court_name: court,
                status,
                description: $('suitDescription')?.value ?? originalSuit.description ?? '',
                updated_at: new Date().toISOString()
            };
            // Açılış günü aynıysa orijinal saat/zaman dilimi değerini koru.
            const originalDay = String(originalSuit.opening_date || '').slice(0, 10);
            const newDay = opened ? opened.slice(0, 10) : '';
            if (originalDay !== newDay) payload.opening_date = opened;
            // client_id/client_role alanları aşağıdaki atomik sync_suit_clients RPC'sinde güncellenir.
            if (assetChanged) payload.ip_record_id = assetId || null;
            // Önce eklemeler: insert başarısız olursa mevcut taraflar silinmez.
            if (inserts.length) {
                const { error } = await supabase.from('suit_parties').insert(inserts.map(p => ({
                    suit_id: suitId,
                    role: p.role,
                    person_id: p.person_id,
                    free_text_name: p.free_text_name
                })));
                if (error) throw new Error('Yeni taraflar kaydedilemedi: ' + error.message);
            }
            const { error: suitError } = await supabase.from('suits').update(payload).eq('id', suitId);
            if (suitError) throw new Error('Dava ana bilgileri güncellenemedi: ' + suitError.message);
            // Kaydedilen yeni taraflar artık mevcuttur. Çoklu müvekkil ve birincil
            // seçim, tek DB transaction'ında (RPC) tutarlı biçimde güncellenir.
            const { error: clientsError } = await supabase.rpc('sync_suit_clients', {
                p_suit_id: String(suitId),
                p_members: clientSelection.members,
                p_primary_person_id: clientSelection.primary.person_id,
                p_primary_role: clientSelection.primary.role
            });
            if (clientsError) throw new Error('Müvekkiller güncellenemedi: ' + clientsError.message);
            if (deletions.length) {
                const { error: delError } = await supabase.from('suit_parties')
                    .delete().eq('suit_id', suitId).in('id', deletions.map(p => p.id));
                if (delError) throw new Error('Dava kaydı güncellendi ancak çıkarılan taraflar silinemedi: ' + delError.message);
            }
            try { localStorage.setItem('crossTabUpdatedRecordId', suitId); }
            catch (err) { console.warn('Dava listesine yenileme bilgisi gönderilemedi:', err); }
            inform('Dava bilgileri güncellendi. İşlem geçmişi, görevler ve mevcut belgeler korunmuştur.', 'success');
            await sleep(600);
            location.href = 'portfolio.html?activeTab=litigation';
        } catch (err) {
            console.error('[IPGate same-form suit edit] Kayıt hatası:', err);
            inform('Kayıt tamamlanamadı: ' + (err?.message || String(err)) + '. Taraf eklemesi gerçekleşmiş olabilir; yeniden kaydetmeden önce sayfayı yenileyerek mevcut bilgileri kontrol edin.', 'error');
        } finally {
            saving = false;
            if (btn) { btn.disabled = false; btn.textContent = 'Değişiklikleri Kaydet'; }
        }
    }

    // Capture fazı: normal yeni dava oluşturma/transaction açma handler'ı çalışmaz.
    document.addEventListener('click', event => {
        const target = event.target;
        if (!(target instanceof Element)) return;
        if (target.closest('#savePortfolioBtn')) {
            event.preventDefault();
            event.stopImmediatePropagation();
            event.stopPropagation();
            void save();
            return;
        }
        const clientChoice = target.closest('#suitClientSearchResults [data-person-id]');
        if (clientChoice) {
            clientId = clientChoice.dataset.personId || null;
            clientName = clean(clientChoice.querySelector('strong')?.textContent || '');
            clientRole = $('clientRole')?.value || clientRole;
            if (clientId && clientName) personNames.set(clientId, clientName);
            queueMicrotask(refreshPrimaryOptions);
        }
        const assetChoice = target.closest('#subjectAssetSearchResults .search-result-item[data-id]');
        if (assetChoice) { assetId = assetChoice.dataset.id || null; assetChanged = true; }
        if (target.closest('#clearSubjectAsset')) { assetId = null; assetChanged = true; }
        if (target.closest('#clearSuitClient')) { clientId = null; clientName = ''; clientRole = null; queueMicrotask(refreshPrimaryOptions); }
    }, true);

    const startEditForm = () => {
        void load().catch(err => {
            console.error('[IPGate same-form suit edit] Açılış hatası:', err);
            inform('Dava düzenleme formu açılamadı: ' + (err?.message || String(err)), 'error');
            if ($('savePortfolioBtn')) $('savePortfolioBtn').disabled = true;
        });
    };
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', startEditForm, { once: true });
    } else {
        startEditForm();
    }
}
