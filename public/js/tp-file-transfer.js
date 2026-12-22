// public/js/tp-file-transfer.js

import { supabase, personService, ipRecordsService } from '../supabase-config.js';
import { mapTurkpatentToIPRecord } from './turkpatent-mapper.js';

function _el(id) { return document.getElementById(id); }
function _showBlock(el) { if(!el) return; el.classList.remove('hide'); el.style.display=''; }
function _hideBlock(el) { if(!el) return; el.classList.add('hide'); }

function fmtDateToTR(isoOrDDMMYYYY) {
  if(!isoOrDDMMYYYY) return '';
  if(/^\d{2}\.\d{2}\.\d{4}$/.test(isoOrDDMMYYYY)) return isoOrDDMMYYYY;
  const m = String(isoOrDDMMYYYY).match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if(m) return `${m[3]}.${m[2]}.${m[1]}`;
  return String(isoOrDDMMYYYY);
}

// Element Tanımlamaları
const basvuruNoInput = _el('basvuruNoInput');
const sahipNoInput = _el('ownerIdInput');
const loadingEl = _el('loading');
const bulkLoadingEl = _el('bulkLoading');
const singleResultContainer = _el('singleResultContainer');
const singleResultInner = _el('singleResultInner');
const relatedPartyContainer = _el('relatedPartyContainer');

// İlgili Taraf Elementleri
const relatedPartySearchInput = _el('relatedPartySearchInput');
const relatedPartySearchResults = _el('relatedPartySearchResults');
const relatedPartyList = _el('relatedPartyList');
const relatedPartyCount = _el('relatedPartyCount');
const addNewPersonBtn = _el('addNewPersonBtn');

let allPersons = [];
let selectedRelatedParties = [];
let currentOwnerResults = []; 

async function init() {
  try {
    await fetchPersons(); // Kişileri DB'den çek
    setupEventListeners();
    setupMessageListener(); 
  } catch (error) { console.error("Veri yüklenirken hata oluştu:", error); }
}

async function fetchPersons() {
    const personsResult = await personService.getPersons();
    allPersons = Array.isArray(personsResult.data) ? personsResult.data : [];
}

function setupEventListeners() {
    document.addEventListener('click', (e) => {
        if (e.target.id === 'queryBtn' || e.target.id === 'bulkQueryBtn') { e.preventDefault(); handleQuery(); }
        if (e.target.id === 'savePortfolioBtn') { e.preventDefault(); handleSaveToPortfolio(); }
    });

    // 🔥 EKSİK OLAN VE EKLENMESİ GEREKEN KISIM: Arayüz Değiştirici 🔥
    const transferRadios = document.querySelectorAll('input[name="transferOption"]');
    transferRadios.forEach(radio => {
        radio.addEventListener('change', (e) => {
        const singleFields = _el('singleFields');
        const bulkFields = _el('bulkFields');
        
        if (e.target.value === 'single') {
            _showBlock(singleFields);
            _hideBlock(bulkFields);
            sahipNoInput.value = ''; // Gizlenen kutuyu temizle ki hata yapmasın
        } else {
            _hideBlock(singleFields);
            _showBlock(bulkFields);
            basvuruNoInput.value = ''; // Gizlenen kutuyu temizle ki hata yapmasın
        }
        });
    });

    // 🔥 YENİ: Kayıt Tipi Değiştiğinde "İlgili Taraf" Kutusunu Gizle/Göster
    const ownerRadios = document.querySelectorAll('input[name="recordOwnerOption"]');
    ownerRadios.forEach(radio => {
        radio.addEventListener('change', (e) => {
            const isThirdParty = e.target.value === 'third_party';
            const hasResults = (singleResultInner.innerHTML !== '') || (currentOwnerResults.length > 0);
            
            if (hasResults) {
                if (isThirdParty) _hideBlock(relatedPartyContainer);
                else _showBlock(relatedPartyContainer);
            }
        });
    });

  // İlgili Taraf Arama Dinleyicisi
  if (relatedPartySearchInput) {
      relatedPartySearchInput.addEventListener('input', handlePersonSearch);
      
      // Boşluğa tıklanınca arama sonuçlarını gizle
      document.addEventListener('click', (e) => {
          if (!e.target.closest('.search-input-wrapper')) {
              _hideBlock(relatedPartySearchResults);
          }
      });
  }

  // Yeni Kişi Ekle Butonu Dinleyicisi
  if (addNewPersonBtn) {
      addNewPersonBtn.addEventListener('click', () => {
          window.open('persons.html', '_blank');
      });
  }

  // Sekmeye geri dönüldüğünde kişi listesini arka planda sessizce yenile
  window.addEventListener('focus', async () => {
      await fetchPersons();
  });
}

// 🔥 YENİ: İlgili Taraf Arama ve Filtreleme
function handlePersonSearch(e) {
    const term = e.target.value.toLowerCase().trim();
    if (term.length < 2) {
        _hideBlock(relatedPartySearchResults);
        return;
    }

    const filtered = allPersons.filter(p => 
        (p.name && p.name.toLowerCase().includes(term)) || 
        (p.email && p.email.toLowerCase().includes(term)) ||
        (p.tckn && p.tckn.includes(term)) ||
        (p.taxNo && p.taxNo.includes(term))
    ).slice(0, 10); // En fazla 10 sonuç göster

    if (filtered.length === 0) {
        relatedPartySearchResults.innerHTML = `<div class="p-2 text-muted text-center">Sistemde eşleşen kişi bulunamadı.</div>`;
    } else {
        relatedPartySearchResults.innerHTML = filtered.map(p => `
            <div class="search-result-item" data-id="${p.id}">
                <div style="font-weight: 600; color: #1e3c72;">${p.name}</div>
                <div style="font-size: 0.85em; color: #666; margin-top: 3px;">
                    ${p.email ? `<i class="fas fa-envelope mr-1"></i>${p.email}` : ''} 
                    ${p.tckn ? `<i class="fas fa-id-card mr-1 ml-2"></i>${p.tckn}` : ''}
                    ${p.taxNo ? `<i class="fas fa-building mr-1 ml-2"></i>${p.taxNo}` : ''}
                </div>
            </div>
        `).join('');
    }
    
    _showBlock(relatedPartySearchResults);

    // Çıkan sonuçlara tıklama özelliği ekle
    document.querySelectorAll('.search-result-item').forEach(item => {
        item.addEventListener('click', function() {
            const personId = this.getAttribute('data-id');
            const person = allPersons.find(p => String(p.id) === String(personId));
            if (person) addRelatedParty(person);
            
            relatedPartySearchInput.value = '';
            _hideBlock(relatedPartySearchResults);
        });
    });
}

// Seçilen Kişiyi Listeye Ekle
function addRelatedParty(person) {
    if (!selectedRelatedParties.some(p => String(p.id) === String(person.id))) {
        selectedRelatedParties.push(person);
        renderSelectedParties();
    } else {
        alert('Bu kişi zaten listeye eklendi!');
    }
}

// Seçilen Kişiyi Listeden Çıkar (Global fonksiyon olarak atıyoruz ki HTML onclick görebilsin)
window.removeRelatedParty = function(id) {
    selectedRelatedParties = selectedRelatedParties.filter(p => String(p.id) !== String(id));
    renderSelectedParties();
}

// Seçilen Kişileri Ekrana Bas
function renderSelectedParties() {
    if (!relatedPartyList) return;
    
    if (relatedPartyCount) {
        relatedPartyCount.textContent = selectedRelatedParties.length;
    }

    if (selectedRelatedParties.length === 0) {
        relatedPartyList.innerHTML = `
            <div class="empty-state">
                <i class="fas fa-user-friends fa-3x text-muted mb-3"></i>
                <p class="text-muted">Henüz taraf eklenmedi.</p>
            </div>
        `;
        return;
    }

    relatedPartyList.innerHTML = selectedRelatedParties.map(p => `
        <div class="selected-item d-flex justify-content-between align-items-center">
            <div>
                <i class="fas fa-user-tie text-primary mr-2"></i>
                <strong>${p.name}</strong>
                <span class="text-muted ml-2" style="font-size: 0.85em;">${p.email || ''}</span>
            </div>
            <button type="button" class="remove-selected-item-btn" onclick="removeRelatedParty('${p.id}')">
                <i class="fas fa-times"></i>
            </button>
        </div>
    `).join('');
}

// Eklentiden Gelen Mesaj Dinleyicisi
function setupMessageListener() {
    window.addEventListener('message', (event) => {
        const msg = event.data;
        if (!msg || msg.source !== 'tp-sorgu-eklentisi-2') return;

        // 🔥 YENİ: Toplam sayı belli olduğunda yükleme metnini güncelle
        if (msg.type === 'SORGU_BASLADI' && msg.data?.total) {
            const bulkLoading = _el('bulkLoading');
            const loadingText = bulkLoading?.querySelector('span.ml-2');
            _showBlock(bulkLoading);
            if (loadingText) {
                loadingText.innerHTML = `<strong>TPE veritabanı tarandı.</strong> Toplam <b>${msg.data.total}</b> kayıt çekilmeye başlanıyor...`;
            }
        }

        // 1. TEKİL SONUÇ GELDİĞİNDE
        if (msg.type === 'VERI_GELDI_BASVURU' || msg.type === 'VERI_GELDI_OPTS') {
            _hideBlock(loadingEl);
            _showBlock(singleResultContainer);
            
            // 🔥 YENİ: Seçilen kayıt tipine göre kişi seçme kutusunu göster veya gizle
            const ownerType = document.querySelector('input[name="recordOwnerOption"]:checked').value;
            if (ownerType === 'self') _showBlock(relatedPartyContainer); 
            else _hideBlock(relatedPartyContainer);

            const data = Array.isArray(msg.data) ? msg.data[0] : msg.data;
            if (!data) return;
            currentOwnerResults = [data]; 
            renderSingleResult(data);
        }

        // 🔥 2. TOPLU (BATCH) SONUÇLAR GELDİĞİNDE - CANLI PROGRESS!
        if (msg.type === 'BATCH_VERI_GELDI_KISI') {
            const bulkLoading = _el('bulkLoading');
            const bulkContainer = _el('bulkResultsContainer');
            const { batch, isLastBatch, totalCompleted, totalExpected } = msg.data;
            
            // Yüzdelik İlerleme Güncellemesi
            if (!isLastBatch) {
                _showBlock(bulkLoading);
                const loadingText = bulkLoading?.querySelector('span.ml-2');
                if (loadingText) {
                    let percent = Math.round((totalCompleted / totalExpected) * 100);
                    loadingText.innerHTML = `<strong class="text-primary">%${percent}</strong> - Arka planda veriler çekiliyor (${totalCompleted} / ${totalExpected})...`;
                }
            } else {
                _hideBlock(bulkLoading);
                // Bir sonraki sorgu için metni sıfırla
                const loadingText = bulkLoading?.querySelector('span.ml-2');
                if (loadingText) loadingText.innerText = "Sonuçlar çekiliyor..."; 
            }

            _showBlock(bulkContainer);
            
            // 🔥 YENİ: Seçilen kayıt tipine göre kişi seçme kutusunu göster veya gizle
            const currentOwnerType = document.querySelector('input[name="recordOwnerOption"]:checked').value;
            if (currentOwnerType === 'self') _showBlock(relatedPartyContainer);
            else _hideBlock(relatedPartyContainer);
            
            // Tablonun üstündeki ufak bilgi metni (Header Meta)
            const metaEl = _el('bulkMeta');
            if (metaEl) {
                if (isLastBatch) {
                    metaEl.innerHTML = `<span class="text-success" style="font-weight:600;"><i class="fas fa-check-circle"></i> Yükleme Tamamlandı (${totalCompleted} Kayıt)</span>`;
                } else {
                    metaEl.innerHTML = `<span class="text-primary" style="font-weight:600;"><i class="fas fa-spinner fa-spin"></i> İşleniyor (${totalCompleted} / ${totalExpected})</span>`;
                }
            }
            
            renderBulkBatch(batch);
            
            if (isLastBatch) {
                const saveBtn = _el('savePortfolioBtn');
                if (saveBtn) saveBtn.disabled = false;
            }
        }

        if (msg.type === 'HATA_BASVURU' || msg.type === 'HATA_OPTS' || msg.type === 'HATA_KISI') {
            _hideBlock(loadingEl);
            _hideBlock(_el('bulkLoading'));
            alert("Sorgulama Hatası: " + (msg.data?.message || 'Sonuç bulunamadı.'));
        }
    });
}

// 🔥 YENİ EKLENEN KISIM: Tabloya Görselli Satır Ekleyen Fonksiyon
function renderBulkBatch(batch) {
    const tbody = _el('bulkResultsBody');
    if (!tbody) return;
    
    // Eğer ilk paketse tabloyu temizle
    if (currentOwnerResults.length === 0) tbody.innerHTML = '';

    batch.forEach(item => {
        currentOwnerResults.push(item); // Genel listeye ekle (Kaydederken kullanılacak)
        const index = currentOwnerResults.length - 1;
        
        // 🔥 GÖRSEL HTML'İ HAZIRLANIYOR
        const imgHtml = item.brandImageDataUrl 
            ? `<img src="${item.brandImageDataUrl}" alt="Logo" style="width:45px; height:45px; object-fit:contain; border-radius:4px; border:1px solid #ddd; background:#fff;">` 
            : `<div style="width:45px; height:45px; background:#f8f9fa; border-radius:4px; border:1px solid #ddd; display:flex; align-items:center; justify-content:center; color:#adb5bd; font-size:10px;">Yok</div>`;

        const tr = document.createElement('tr');
        tr.innerHTML = `
            <td><input type="checkbox" class="record-checkbox" data-index="${index}" checked></td>
            <td>${imgHtml}</td>
            <td><strong>${item.applicationNumber || '-'}</strong></td>
            <td>${item.brandName || '-'}</td>
            <td style="white-space:normal; max-width:200px;">${item.ownerName || '-'}</td>
            <td style="white-space:normal; max-width:200px;" class="text-muted">${item.agentInfo || '-'}</td> <td>${item.applicationDate || '-'}</td>
            <td>${item.registrationNumber || '-'}</td>
            <td><span class="badge badge-soft">${item.status || '-'}</span></td>
            <td style="white-space:normal; max-width:200px;">${item.niceClasses || '-'}</td>
        `;
        tbody.appendChild(tr);
    });
}

function renderSingleResult(data) {
    if (!singleResultInner) return;
    
    singleResultInner.innerHTML = `
        <div class="hero">
            <div class="hero-img-wrap">
                <img src="${data.brandImageUrl || 'evreka-logo.png'}" class="hero-img" alt="Marka Görseli">
            </div>
            <div style="flex:1;">
                <h4 style="color:#1e3c72; margin-bottom:10px;">${data.brandName || 'İsimsiz Marka'}</h4>
                <div class="kv-grid">
                    <div class="kv-item"><div class="label">Başvuru Numarası</div><div class="value">${data.applicationNumber || '-'}</div></div>
                    <div class="kv-item"><div class="label">Başvuru Tarihi</div><div class="value">${data.applicationDate || '-'}</div></div>
                    <div class="kv-item"><div class="label">Durumu</div><div class="value"><span class="badge badge-soft">${data.status || '-'}</span></div></div>
                    <div class="kv-item owner-wide"><div class="label">Sahip</div><div class="value">${data.ownerName || '-'}</div></div>
                </div>
            </div>
        </div>
        <input type="checkbox" class="record-checkbox hide" data-index="0" checked>
    `;
    
    const saveBtn = _el('savePortfolioBtn');
    if(saveBtn) saveBtn.disabled = false; 
}

let isSavingToPortfolio = false;

function normalizeCompareAppNo(val) {
  return String(val || '').replace(/[^0-9a-zA-Z]/g, '').toUpperCase();
}

function getRecordAppNo(rec) {
  return String(rec?.applicationNumber || rec?.details?.['Başvuru Numarası'] || '').trim();
}

async function findExistingDuplicatesInDb(records) {
  const rawAppNos = Array.from(new Set(records.map(getRecordAppNo).filter(Boolean)));
  if (rawAppNos.length === 0) return new Map();

  const queryCandidates = new Set();
  rawAppNos.forEach((no) => {
    queryCandidates.add(no);
    queryCandidates.add(no.replace(/\s+/g, '/'));
    queryCandidates.add(no.replace(/\//g, ' '));
  });

  const candidateList = Array.from(queryCandidates).filter(Boolean);
  const existingByNorm = new Map();

  for (let i = 0; i < candidateList.length; i += 100) {
    const chunk = candidateList.slice(i, i + 100);
    const { data, error } = await supabase
      .from('ip_records')
      .select('id, application_number, record_owner_type')
      .in('application_number', chunk);

    if (!error && Array.isArray(data)) {
      data.forEach((row) => {
        const n = normalizeCompareAppNo(row.application_number);
        if (n && !existingByNorm.has(n)) {
          existingByNorm.set(n, row);
        }
      });
    }
  }

  return existingByNorm;
}

function showTransferSummaryModal({ successCount, skippedRecords, failCount }) {
  const existingModal = document.getElementById('tpTransferDuplicateModal');
  if (existingModal) existingModal.remove();

  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  const skippedRowsHtml = skippedRecords.map((r, idx) => {
    const ownerBadge = r.existingOwnerType === 'third_party'
      ? '<span class="badge badge-danger">3. Taraf / Rakip</span>'
      : '<span class="badge badge-success">Portföy (Self)</span>';
    return `
      <tr>
        <td>${idx + 1}</td>
        <td><strong>${esc(r.appNo || '-')}</strong></td>
        <td>${esc(r.brandName || '-')}</td>
        <td>${ownerBadge}</td>
      </tr>
    `;
  }).join('');

  const modalHtml = `
    <div class="modal fade" id="tpTransferDuplicateModal" tabindex="-1" role="dialog" aria-hidden="true">
      <div class="modal-dialog modal-lg modal-dialog-centered" role="document">
        <div class="modal-content" style="border-radius: 16px; overflow: hidden; border: none; box-shadow: 0 15px 40px rgba(0,0,0,0.2);">
          <div class="modal-header" style="background: #fff8e6; border-bottom: 1px solid #fde68a;">
            <h5 class="modal-title font-weight-bold" style="color: #92400e;">
              <i class="fas fa-exclamation-triangle text-warning mr-2"></i>Aktarım Özeti ve Mükerrer Kayıt Uyarısı
            </h5>
            <button type="button" class="close" data-dismiss="modal" aria-label="Kapat">
              <span aria-hidden="true">&times;</span>
            </button>
          </div>
          <div class="modal-body p-4">
            <div class="d-flex flex-wrap mb-3" style="gap: 10px;">
              <div class="px-3 py-2 rounded" style="background: #ecfdf5; border: 1px solid #a7f3d0; color: #065f46; font-weight: 600;">
                <i class="fas fa-check-circle mr-1"></i> Yeni Aktarılan: <strong>${successCount}</strong>
              </div>
              <div class="px-3 py-2 rounded" style="background: #fffbeb; border: 1px solid #fcd34d; color: #92400e; font-weight: 600;">
                <i class="fas fa-ban mr-1"></i> Sistemde Mevcut (Atlanan): <strong>${skippedRecords.length}</strong>
              </div>
              ${failCount > 0 ? `
              <div class="px-3 py-2 rounded" style="background: #fef2f2; border: 1px solid #fecaca; color: #991b1b; font-weight: 600;">
                <i class="fas fa-times-circle mr-1"></i> Hata Alınan: <strong>${failCount}</strong>
              </div>` : ''}
            </div>

            <p class="text-muted small mb-2">
              Aşağıdaki <strong>${skippedRecords.length}</strong> kayıt IPGATE veritabanında zaten kayıtlı olduğu için mükerrerlik oluşmaması adına tekrar aktarılmadı:
            </p>

            <div class="table-responsive" style="max-height: 280px; overflow-y: auto; border: 1px solid #e5e7eb; border-radius: 10px;">
              <table class="table table-sm table-striped mb-0">
                <thead style="background: #f8fafc; position: sticky; top: 0;">
                  <tr>
                    <th style="width: 45px;">#</th>
                    <th>Başvuru No</th>
                    <th>Marka Adı</th>
                    <th>Mevcut Kayıt Tipi</th>
                  </tr>
                </thead>
                <tbody>
                  ${skippedRowsHtml}
                </tbody>
              </table>
            </div>
          </div>
          <div class="modal-footer bg-light">
            <button type="button" class="btn btn-primary px-4" data-dismiss="modal">Tamam</button>
          </div>
        </div>
      </div>
    </div>
  `;

  document.body.insertAdjacentHTML('beforeend', modalHtml);
  if (window.$ && typeof window.$('#tpTransferDuplicateModal').modal === 'function') {
    window.$('#tpTransferDuplicateModal').modal('show');
  } else {
    alert(`Yeni Aktarılan: ${successCount}\nZaten Mevcut (Atlanan): ${skippedRecords.length} (${skippedRecords.map(x => x.appNo).join(', ')})`);
  }
}

async function handleSaveToPortfolio() {
  if (isSavingToPortfolio) return;

  const checkedBoxes = document.querySelectorAll('.record-checkbox:checked');
  if (checkedBoxes.length === 0) return alert('Kaydetmek için en az bir kayıt seçin.');

  const selectedIndexes = Array.from(checkedBoxes).map(cb => parseInt(cb.dataset.index));
  const selectedRecords = selectedIndexes.map(index => currentOwnerResults[index]).filter(Boolean);
  if (selectedRecords.length === 0) return alert('Kaydedilecek geçerli kayıt bulunamadı.');

  const relatedParties = selectedRelatedParties.map(person => ({ id: person.id, name: person.name, email: person.email || null }));
  const ownerType = document.querySelector('input[name="recordOwnerOption"]:checked').value;

  const saveBtn = _el('savePortfolioBtn');
  const cancelBtn = _el('cancelBtn');
  const originalBtnHtml = saveBtn ? saveBtn.innerHTML : 'Portföye Kaydet';

  isSavingToPortfolio = true;
  if (saveBtn) {
    saveBtn.disabled = true;
    saveBtn.innerHTML = `<span class="spinner-border spinner-border-sm mr-2" role="status" aria-hidden="true"></span>Mükerrer Kayıtlar Kontrol Ediliyor...`;
  }
  if (cancelBtn) cancelBtn.disabled = true;

  const loader = (typeof window.showSimpleLoading === 'function')
    ? window.showSimpleLoading(
        'Mükerrer Kayıt Kontrolü Yapılıyor...',
        'Seçilen başvurular mevcut portföy ile karşılaştırılıyor...'
      )
    : null;

  let successCount = 0;
  let failCount = 0;
  const skippedRecords = [];

  try {
    const existingByNorm = await findExistingDuplicatesInDb(selectedRecords);
    const seenInCurrentBatch = new Set();
    const recordsToTransfer = [];

    for (const record of selectedRecords) {
      const appNo = getRecordAppNo(record);
      const normNo = normalizeCompareAppNo(appNo);

      if (normNo && existingByNorm.has(normNo)) {
        const existingRow = existingByNorm.get(normNo);
        skippedRecords.push({
          appNo: appNo || existingRow.application_number,
          brandName: record.brandName || record.details?.['Marka Adı'] || '-',
          existingId: existingRow.id,
          existingOwnerType: existingRow.record_owner_type || 'self'
        });
        continue;
      }

      if (normNo && seenInCurrentBatch.has(normNo)) {
        skippedRecords.push({
          appNo,
          brandName: record.brandName || '-',
          existingId: null,
          existingOwnerType: ownerType
        });
        continue;
      }

      if (normNo) seenInCurrentBatch.add(normNo);
      recordsToTransfer.push(record);
    }

    const totalToSave = recordsToTransfer.length;

    if (totalToSave === 0 && skippedRecords.length > 0) {
      if (loader) loader.hide();
      showTransferSummaryModal({ successCount: 0, skippedRecords, failCount: 0 });
      return;
    }

    for (let i = 0; i < totalToSave; i++) {
      const record = recordsToTransfer[i];
      const currentStep = i + 1;
      const percent = Math.round((currentStep / totalToSave) * 100);
      const labelTitle = record.brandName || record.applicationNumber || `Kayıt #${currentStep}`;
      const appLabel = record.applicationNumber ? ` (${record.applicationNumber})` : '';
      const skipNote = skippedRecords.length > 0 ? ` • ${skippedRecords.length} mevcut kayıt atlandı` : '';

      if (loader && typeof loader.update === 'function') {
        loader.update(
          `Portföye Kaydediliyor (%${percent} — ${currentStep} / ${totalToSave})`,
          `İşlenen: ${labelTitle}${appLabel}${skipNote}`
        );
      }
      if (saveBtn) {
        saveBtn.innerHTML = `<span class="spinner-border spinner-border-sm mr-2" role="status" aria-hidden="true"></span>Kaydediliyor (${currentStep} / ${totalToSave})...`;
      }

      try {
        const partiesToPass = ownerType === 'third_party' ? [] : relatedParties;
        const mappedRecord = await mapTurkpatentToIPRecord(record, partiesToPass);
        if (!mappedRecord) {
          failCount++;
          continue;
        }

        mappedRecord.recordOwnerType = ownerType;

        const result = await ipRecordsService.createRecordFromDataEntry(mappedRecord);

        if (result.success) {
          if (mappedRecord.transactions && mappedRecord.transactions.length > 0) {
            const applicationTransactions = mappedRecord.transactions.filter(tx =>
              (tx.description || '').toLowerCase().includes('başvuru')
            );

            if (applicationTransactions.length > 0) {
              const txRows = applicationTransactions.map(tx => {
                const typeId = '2';
                let txDate = new Date().toISOString();
                if (tx.date) {
                  const parsedDate = new Date(tx.date);
                  if (!isNaN(parsedDate.getTime())) txDate = parsedDate.toISOString();
                }

                return {
                  id: crypto.randomUUID(),
                  ip_record_id: result.id,
                  transaction_type_id: typeId,
                  description: tx.description || 'Marka Başvurusu',
                  transaction_date: txDate,
                  transaction_hierarchy: 'parent'
                };
              });

              const { error: txError } = await supabase.from('transactions').insert(txRows);
              if (txError) console.error('İşlem geçmişi yazılamadı:', txError);
            }
          }

          successCount++;
        } else {
          failCount++;
          console.error('Kayıt veritabanına yazılamadı:', result.error);
        }
      } catch (error) {
        failCount++;
        console.error('Kayıt işlenirken hata:', error);
      }
    }

    if (skippedRecords.length > 0) {
      if (loader) loader.hide();
      showTransferSummaryModal({ successCount, skippedRecords, failCount });
    } else {
      const summaryMsg = failCount > 0
        ? `${successCount} kayıt başarıyla portföye eklendi (${failCount} kayıt aktarılamadı).`
        : `${successCount} kayıt başarıyla portföye eklendi.`;

      if (loader && typeof loader.showSuccess === 'function' && successCount > 0) {
        loader.showSuccess(summaryMsg);
      } else if (loader && typeof loader.showError === 'function' && successCount === 0) {
        loader.showError('Seçilen kayıtlar portföye eklenirken hata oluştu.');
      } else {
        if (loader) loader.hide();
        alert(summaryMsg);
      }
    }

    if (successCount > 0) {
      currentOwnerResults = [];
      selectedRelatedParties = [];
      renderSelectedParties();
      if (singleResultInner) singleResultInner.innerHTML = '';
      const bulkTbody = _el('bulkResultsBody');
      if (bulkTbody) bulkTbody.innerHTML = '';
      _hideBlock(singleResultContainer);
      _hideBlock(_el('bulkResultsContainer'));
      _hideBlock(relatedPartyContainer);
    }
  } finally {
    isSavingToPortfolio = false;
    if (cancelBtn) cancelBtn.disabled = false;
    if (saveBtn) {
      saveBtn.innerHTML = originalBtnHtml;
      saveBtn.disabled = currentOwnerResults.length === 0;
    }
  }
}

async function handleQuery() {
  const basvuruNo = (basvuruNoInput?.value || '').trim();
  const sahipNo = (sahipNoInput?.value || '').trim();
  
  if (basvuruNo && !sahipNo) {
    _showBlock(loadingEl);
    _hideBlock(singleResultContainer);
    _hideBlock(_el('bulkResultsContainer'));
    _hideBlock(relatedPartyContainer);
    window.open(`https://opts.turkpatent.gov.tr/trademark#bn=${encodeURIComponent(basvuruNo)}`, '_blank');
  } else if (sahipNo && !basvuruNo) {
    currentOwnerResults = [];
    const tbody = _el('bulkResultsBody');
    if (tbody) tbody.innerHTML = '';
    const saveBtn = _el('savePortfolioBtn');
    if (saveBtn) saveBtn.disabled = true;

    _showBlock(bulkLoadingEl || loadingEl);
    const loadingText = bulkLoadingEl?.querySelector('span.ml-2');
    if (loadingText) {
      loadingText.innerHTML = `<strong>OPTS açıldı (${sahipNo}).</strong> e-Devlet girişi gerekiyorsa tamamlayıp <em>Marka Araştırma</em> ekranına geçin; sorgu otomatik başlayacaktır...`;
    }
    _hideBlock(singleResultContainer);
    _hideBlock(_el('bulkResultsContainer'));
    _hideBlock(relatedPartyContainer);

    // 1) Köprü content script (ipgate_bridge.js) üzerinden eklenti hafızasına sahipNo'yu kaydet (e-Devlet yönlendirmesinde kaybolmaması için)
    window.postMessage({
      source: 'ipgate-page',
      type: 'REGISTER_PENDING_KISI_QUERY',
      ownerId: sahipNo,
      origin: window.location.origin
    }, '*');

    // 2) Doğrudan yeni OPTS Marka Araştırma ekranını aç (oturum açıksa direkt çalışır, kapalıysa e-Devlet sonrası eklenti yakalar)
    window.open(
      `https://opts.turkpatent.gov.tr/trademark-search#kisi=${encodeURIComponent(sahipNo)}&source=${encodeURIComponent(window.location.origin)}`,
      '_blank'
    );
  } else {
    alert('Lütfen sadece bir alan doldurun.');
  }
}

document.addEventListener('DOMContentLoaded', init);