import { PersonDataManager } from '../persons/PersonDataManager.js';
import { personService, supabase } from '../../supabase-config.js';
import { showNotification } from '../../utils.js';
import { portfolioManagerService } from '../persons/PortfolioManagerService.js'; // IPGATE_PORTFOLIO_MANAGER_V1

const $ = window.jQuery || window.$;

// Portföy yöneticisi seçilmemiş kişiler için varsayılan kullanıcı: Muhammed Özcan
const DEFAULT_PORTFOLIO_MANAGER_USER_ID = '28f07d5d-f1c6-456f-8b4b-3bb8226b5253';
// Yeni kisi icin dilekce kontrol sorumlusu VARSAYILANLARI (elle degistirilebilir).
const DEFAULT_PETITION_ADMIN_FOR_MUHAMMED = '4e742c1e-911f-4f0a-a565-419335685402'; // Cengizhan Egemen
const DEFAULT_PETITION_ALI = '63cf9fff-a22c-4aeb-8f1e-4e01e9f9067f'; // Ali Kucuksahin
const FOREIGN_PORTFOLIO_MANAGERS = new Set([
    '752b2087-2513-4b25-841a-b6acd6ab4141', // Sinejan Güngör
    'f712cbf3-5156-4bfa-ad86-1425b12901ee'  // Beyza Sevinç
]);


export class PersonModalManager {
    constructor(options = {}) {
        this.dataManager = new PersonDataManager();
        this.onSuccess = options.onSuccess || (() => {});
        this.isEdit = false;
        this.currentPersonId = null;
        this.documents = []; 
        this.docsToDelete = []; 
        this.relatedDraft = [];
        this.relatedLoaded = [];
        this.relatedToDelete = [];
        this.portfolioNationalityChangeToken = 0;
        this.portfolioAutoManagerPending = false;
        this.portfolioAutoManagerError = null;
        this.portfolioAutoManagerReady = false;
        this.init();
    }

    async init() {
        this.ensureModalMarkup();
        this.setupEventListeners();
    }

    ensureModalMarkup() {
        if (document.getElementById('personModal')) return;

    // Modal HTML'i (Aynı bıraktım, arayüzünüz bozulmasın)
        const modalHtml = `
        <div id="personModal" class="modal fade" tabindex="-1" role="dialog" aria-hidden="true" data-backdrop="static">
            <div class="modal-dialog modal-xl modal-dialog-centered" role="document">
                <div class="modal-content shadow-lg border-0" style="border-radius: 20px; background: #f8fafc;">
                    <div class="modal-header bg-white border-bottom p-4">
                        <h5 class="modal-title font-weight-bold text-primary" id="personModalTitle">Yeni Kişi Ekle</h5>
                        <button type="button" class="close" data-dismiss="modal" aria-label="Close">
                            <span aria-hidden="true" style="font-size: 1.5rem;">&times;</span>
                        </button>
                    </div>
                    <div class="modal-body p-4" style="max-height: 75vh; overflow-y: auto;">
                        <form id="personForm">
                            <!-- IPGATE_CLIENT_SETTINGS_TABS_V1 -->
                            <ul class="nav nav-tabs border-bottom mb-4" id="personModalTabs" role="tablist">
                                <li class="nav-item">
                                    <a class="nav-link active font-weight-bold" id="person-general-tab" data-toggle="tab" href="#personGeneralTab" role="tab" aria-controls="personGeneralTab" aria-selected="true">
                                        <i class="fas fa-address-card mr-2"></i>Genel Bilgiler
                                    </a>
                                </li>
                                <li class="nav-item">
                                    <a class="nav-link font-weight-bold" id="person-client-settings-tab" data-toggle="tab" href="#personClientSettingsTab" role="tab" aria-controls="personClientSettingsTab" aria-selected="false">
                                        <i class="fas fa-sliders-h mr-2"></i>Müvekkil Ayarları
                                    </a>
                                </li>
                            </ul>

                            <div class="tab-content" id="personModalTabContent">
                                <div class="tab-pane fade show active" id="personGeneralTab" role="tabpanel" aria-labelledby="person-general-tab">
                            <div class="card border-0 shadow-sm rounded-lg mb-4 p-4">
                                <h6 class="text-primary font-weight-bold mb-4 border-bottom pb-2"><i class="fas fa-info-circle mr-2"></i>Genel Bilgiler</h6>
                                <div class="row">
                                    <div class="col-md-6 border-right">
                                        <div class="form-row">
                                            <div class="form-group col-md-6">
                                                <label class="small font-weight-bold text-muted">KİŞİ STATÜSÜ *</label>
                                                <select id="personNationalityType" class="form-control rounded-lg border-2" required>
                                                    <option value="domestic">Yerli</option>
                                                    <option value="foreign">Yabancı</option>
                                                </select>
                                            </div>
                                            <div class="form-group col-md-6">
                                                <label class="small font-weight-bold text-muted">KİŞİ TİPİ *</label>
                                                <select id="personType" class="form-control rounded-lg border-2" required>
                                                    <option value="gercek">Gerçek Kişi</option>
                                                    <option value="tuzel">Tüzel Kişi (Firma)</option>
                                                </select>
                                            </div>
                                        </div>
                                        <div id="personNationalityHelp" class="small text-muted mb-3">Yerli kişiler için ülke Türkiye olarak kullanılır.</div>
                                        <div class="form-group">
                                            <label class="small font-weight-bold text-muted" id="personNameLabel">AD SOYAD / FİRMA ADI *</label>
                                            <input type="text" id="personName" class="form-control rounded-lg border-2 shadow-sm" required>
                                        </div>
                                        <div id="gercekFields">
                                            <div class="form-row">
                                                <div class="form-group col-md-6">
                                                    <label class="small font-weight-bold text-muted" id="personTcknLabel">TC KİMLİK NO</label>
                                                    <input type="text" id="personTckn" class="form-control rounded-lg border-2" maxlength="11">
                                                </div>
                                                <div class="form-group col-md-6">
                                                    <label class="small font-weight-bold text-muted">DOĞUM TARİHİ</label>
                                                    <input type="date" id="personBirthDate" class="form-control rounded-lg border-2">
                                                </div>
                                            </div>
                                        </div>
                                        <div id="tuzelFields" style="display:none;">
                                            <div class="form-row">
                                                <div class="form-group col-md-6">
                                                    <label class="small font-weight-bold text-muted" id="personVknLabel">VERGİ NO (VKN)</label>
                                                    <input type="text" id="personVkn" class="form-control rounded-lg border-2" maxlength="10">
                                                </div>
                                                <div class="form-group col-md-6">
                                                    <label class="small font-weight-bold text-muted" id="personTaxOfficeLabel">VERGİ DAİRESİ</label>
                                                    <input list="taxOfficeDatalist" id="personTaxOffice" class="form-control rounded-lg border-2" placeholder="Yazarak arayın...">
                                                    <datalist id="taxOfficeDatalist"></datalist>
                                                </div>
                                            </div>
                                        </div>
                                    </div>
                                    <div class="col-md-6">
                                        <div class="form-row">
                                            <div class="form-group col-md-6">
                                                <label class="small font-weight-bold text-muted">TPE MÜŞTERİ NO</label>
                                                <input type="text" id="personTpeNo" class="form-control rounded-lg border-2">
                                            </div>
                                            <div class="form-group col-md-6">
                                                <label class="small font-weight-bold text-muted">TELEFON</label>
                                                <input type="tel" id="personPhone" class="form-control rounded-lg border-2" placeholder="+90 5__ ___ __ __">
                                            </div>
                                        </div>
                                        <div class="form-group">
                                            <label class="small font-weight-bold text-muted">E-POSTA</label>
                                            <input type="email" id="personEmail" class="form-control rounded-lg border-2">
                                        </div>
                                        
                                    </div>
                                </div>
                            </div>

                            <div class="card border-0 shadow-sm rounded-lg mb-4 p-4">
                                <h6 class="text-primary font-weight-bold mb-4 border-bottom pb-2"><i class="fas fa-map-marker-alt mr-2"></i>Adres Bilgileri</h6>
                                <div class="row">
                                    <div class="col-md-3"><label class="small font-weight-bold text-muted" id="personCountryLabel">ÜLKE</label><select id="countrySelect" class="form-control rounded-lg border-2"></select></div>
                                    <div class="col-md-3"><label class="small font-weight-bold text-muted">İL / EYALET</label><select id="provinceSelect" class="form-control rounded-lg border-2"></select><input type="text" id="provinceText" class="form-control rounded-lg border-2" style="display:none;"></div>
                                    <div class="col-md-3"><label class="small font-weight-bold text-muted">İLÇE</label><select id="districtSelect" class="form-control rounded-lg border-2"></select><input type="text" id="districtText" class="form-control rounded-lg border-2" style="display:none;"></div>
                                    <div class="col-md-3"><label class="small font-weight-bold text-muted">TAM ADRES</label><input type="text" id="personAddress" class="form-control rounded-lg border-2"></div>
                                </div>
                            </div>

                            <div class="card border-0 shadow-sm rounded-lg mb-4 overflow-hidden">
                                <div class="card-header bg-white d-flex justify-content-between align-items-center p-3">
                                    <h6 class="text-primary font-weight-bold mb-0"><i class="fas fa-users-cog mr-2"></i>İlgili Kişiler & Bildirim Tercihleri</h6>
                                    <button type="button" class="btn btn-sm btn-outline-primary px-3 rounded-pill" id="toggleRelatedSectionBtn">İlgilileri Yönet</button>
                                </div>
                                <div id="relatedSection" style="display:none;" class="card-body bg-light">
                                    <div class="row bg-white p-3 rounded border mx-0 shadow-sm mb-3">
                                        <div class="col-md-4">
                                            <input type="hidden" id="relatedId"> 
                                            <div class="form-group mb-2">
                                                <label class="small font-weight-bold">İlgili Adı *</label>
                                                <input type="text" id="relatedName" class="form-control form-control-sm border-2">
                                            </div>
                                            <div class="form-group mb-2">
                                                <label class="small font-weight-bold">E-posta</label>
                                                <input type="email" id="relatedEmail" class="form-control form-control-sm border-2">
                                            </div>
                                            <div class="form-group mb-0">
                                                <label class="small font-weight-bold">Telefon</label>
                                                <input type="tel" id="relatedPhone" class="form-control form-control-sm border-2" placeholder="+90 5__ ___ __ __">
                                            </div>
                                        </div>
                                        
                                        <div class="col-md-4 border-left">
                                            <label class="small font-weight-bold text-dark">Sorumlu Alanlar</label>
                                            <div class="d-flex flex-wrap gap-2 mt-1">
                                                ${['Patent', 'Marka', 'Tasarim', 'Dava', 'Muhasebe'].map(s => `
                                                    <div class="custom-control custom-checkbox mr-3 mb-2">
                                                        <input type="checkbox" class="custom-control-input scope-cb" id="scope${s}" value="${s.toLowerCase()}" checked> <label class="custom-control-label small" for="scope${s}">${s}</label>
                                                    </div>`).join('')}
                                            </div>
                                        </div>

                                        <div class="col-md-4 border-left">
                                            <label class="small font-weight-bold text-dark">Mail To / CC</label>
                                            <div class="mail-prefs-grid small bg-light p-2 border rounded">
                                                ${['patent','marka','tasarim','dava','muhasebe'].map(s => `
                                                    <div class="mail-scope-row d-flex justify-content-between align-items-center mb-1">
                                                        <span class="text-capitalize font-weight-bold">${s}</span>
                                                        <div class="toggles">
                                                            <label class="mb-0 mr-2"><input type="checkbox" class="mail-to" data-scope="${s}" checked> To</label> 
                                                            <label class="mb-0"><input type="checkbox" class="mail-cc" data-scope="${s}"> CC</label>
                                                        </div>
                                                    </div>`).join('')}
                                            </div>
                                        </div>
                                        
                                        <div class="col-12 d-flex justify-content-end align-items-center mt-3 border-top pt-3" style="gap: 10px;">
                                            <button type="button" class="btn btn-sm btn-primary px-4" id="addRelatedBtn">
                                                <i class="fas fa-plus-circle mr-1"></i> İlgiliyi Ekle
                                            </button>
                                            <div id="relatedEditButtons" style="display:none; align-items: center; justify-content: flex-end; gap: 10px;">
                                                <button type="button" class="btn btn-sm btn-success px-4" id="updateRelatedBtn">
                                                    <i class="fas fa-save mr-1"></i> Güncelle
                                                </button>
                                                <button type="button" class="btn btn-sm btn-secondary px-3" id="cancelRelatedBtn">
                                                    <i class="fas fa-times mr-1"></i> İptal
                                                </button>
                                            </div>
                                        </div>
                                    </div>
                                    <div id="relatedListContainer" class="list-group list-group-flush rounded border bg-white shadow-sm"></div>
                                </div>
                            </div>

                            <div class="card border-0 shadow-sm rounded-lg p-4" id="personDocumentsCard">
                                <h6 class="text-primary font-weight-bold mb-4 border-bottom pb-2"><i class="fas fa-file-pdf mr-2"></i>Evraklar (PDF)</h6>
                                <div class="bg-light p-3 rounded-lg border mb-3">
                                    <div class="row align-items-end mb-3">
                                        <div class="col-md-3 mb-2">
                                            <label class="small font-weight-bold text-muted">EVRAK TÜRÜ</label>
                                            <select id="docType" class="form-control form-control-sm border-2">
                                                <option value="Vekaletname">Vekaletname</option>
                                                <option value="Kimlik Belgesi">Kimlik Belgesi</option>
                                                <option value="İmza Sirküleri">İmza Sirküleri</option>
                                                <option value="Diğer">Diğer</option>
                                            </select>
                                        </div>
                                        <div class="col-md-3 mb-2" id="docCustomDescGroup" style="display: none;">
                                            <label class="small font-weight-bold text-primary">DOKÜMAN AÇIKLAMASI *</label>
                                            <input type="text" id="docCustomDescription" class="form-control form-control-sm border-primary" placeholder="Örn: Gizlilik Sözleşmesi">
                                        </div>
                                        <div class="col-md-3 mb-2">
                                            <label class="small font-weight-bold text-muted">VEKALET VERİLEN TARAF</label>
                                            <input type="text" id="docProxyParty" class="form-control form-control-sm border-2">
                                        </div>
                                        
                                        <div class="col-md-3 mb-2">
                                            <label class="small font-weight-bold text-muted">GEÇERLİLİK TARİHİ</label>
                                            <div class="input-group input-group-sm">
                                                <input type="date" id="docDate" class="form-control border-2">                                                <div class="input-group-append">
                                                    <div class="input-group-text bg-white border-2">
                                                        <input type="checkbox" id="docDateIndefinite">
                                                        <label for="docDateIndefinite" class="mb-0 ml-1 small" style="cursor:pointer;">Süresiz</label>
                                                    </div>
                                                </div>
                                            </div>
                                        </div>

                                        <div class="col-md-3 mb-2">
                                            <label class="small font-weight-bold text-muted">ÜLKE</label>
                                            <select id="docCountry" class="form-control form-control-sm border-2"></select>
                                        </div>
                                    </div>
                                    <div class="row align-items-center">
                                        <div class="col-md-9">
                                            <div id="docDropZone" class="file-upload-area py-3" style="border: 2px dashed #a8dadc; background: #f1faee; cursor: pointer; text-align: center; border-radius: 12px;">
                                                <i class="fas fa-cloud-upload-alt text-primary mr-2"></i>
                                                <span class="font-weight-bold" id="docFileNameDisplay">PDF Sürükle veya Tıkla</span>
                                                <input type="file" id="docFile" style="display: none;" accept=".pdf">
                                            </div>
                                        </div>
                                        <div class="col-md-3">
                                            <button type="button" class="btn btn-primary btn-block" id="addDocBtn" style="height: 52px; font-weight: bold;">➕ Listeye Ekle</button>
                                        </div>
                                    </div>
                                </div>
                                <div id="docListContainer" class="list-group list-group-flush rounded border bg-white"></div>
                            </div>
                                </div>

                                <div class="tab-pane fade" id="personClientSettingsTab" role="tabpanel" aria-labelledby="person-client-settings-tab">
                                    <div class="card border-0 shadow-sm rounded-lg mb-4 overflow-hidden">
                                        <div class="card-header bg-white p-4 border-bottom">
                                            <h6 class="text-primary font-weight-bold mb-1">
                                                <i class="fas fa-sliders-h mr-2"></i>Müvekkil Ayarları
                                            </h6>
                                            <small class="text-muted">Bu müvekkile özel işlem, faturalama ve sorumluluk ayarlarını buradan yönetin.</small>
                                        </div>
                                        <div class="card-body p-4">
                                            <div class="row">
                                                <div class="col-lg-6 mb-4">
                                                    <div class="h-100 bg-light p-4 rounded border">
                                                        <label class="small font-weight-bold text-muted mb-2" for="person-portfolio-manager">
                                                            <i class="fas fa-user-tie mr-1"></i> PORTFÖY YÖNETİCİSİ
                                                        </label>
                                                        <select id="person-portfolio-manager" class="form-control rounded-lg border-2">
                                                            <option value="">Atanmadı</option>
                                                        </select>
                                                        <small class="form-text text-muted mt-2">
                                                            Yerli müvekkillerde varsayılan Muhammed Özcan; yabancı müvekkillerde Sinejan Güngör ve Beyza Sevinç sırayla atanır.
                                                        </small>
                                                        <small id="portfolio-manager-nationality-hint" class="form-text text-primary mt-2" aria-live="polite"></small>
                                                    </div>
                                                </div>

                                                <div class="col-lg-6 mb-4">
                                                    <div class="h-100 bg-light p-4 rounded border">
                                                        <label class="small font-weight-bold text-muted mb-2">
                                                            <i class="fas fa-user-check mr-1"></i> DİLEKÇE KONTROL SORUMLULARI
                                                        </label>
                                                        <div id="person-petition-controllers" class="mb-2" aria-label="Müvekkile özel dilekçe kontrol sorumluları"></div>
                                                        <button type="button" id="add-person-petition-controller" class="btn btn-sm btn-outline-primary">
                                                            <i class="fas fa-plus mr-1"></i> Kontrol Sorumlusu Ekle
                                                        </button>
                                                        <small class="form-text text-muted mt-2">
                                                            <strong>İdari:</strong> marka itirazları ve dava dışı dilekçeler.
                                                            <strong>Yargı:</strong> dava dilekçeleri. Her alanda bir sorumlu seçilir;
                                                            aynı kişi iki alan için de atanabilir. Yeni müvekkilde portföy yöneticisi Muhammed Özcan ise İdari: Cengizhan Egemen; diğer yöneticilerde İdari: Ali Küçükşahin. Yargı varsayılanı: Ali Küçükşahin. Bu seçimler elle değiştirilebilir.
                                                        </small>
                                                    </div>
                                                </div>

                                                <div class="col-lg-6 mb-4">
                                                    <div class="h-100 bg-light p-4 rounded border d-flex align-items-center">
                                                        <div class="custom-control custom-switch">
                                                            <input type="checkbox" class="custom-control-input" id="is_evaluation_required">
                                                            <label class="custom-control-label font-weight-bold text-dark" for="is_evaluation_required">Değerlendirme İşlemi Gerekli (ID 66)</label>
                                                            <small class="form-text text-muted mt-2">İtiraz/dava değerlendirme iş akışının gerekli olup olmadığını belirler.</small>
                                                        </div>
                                                    </div>
                                                </div>

                                                <div class="col-lg-6 mb-3">
                                                    <div class="h-100 bg-light p-4 rounded border">
                                                        <div class="custom-control custom-switch">
                                                            <input type="checkbox" class="custom-control-input" id="person-has-tevkifat">
                                                            <label class="custom-control-label font-weight-bold text-dark" for="person-has-tevkifat">Tevkifat Uygulansın mı?</label>
                                                        </div>
                                                        <div class="form-group mt-3 mb-0 pl-4" id="tevkifat-rate-group" style="display: none;">
                                                            <label class="small font-weight-bold text-muted">TEVKİFAT ORANI (NET KDV) *</label>
                                                            <select id="person-tevkifat-rate" class="form-control form-control-sm border-2">
                                                                <option value="2" selected>%2 (9/10 Tevkifat - Danışmanlık)</option>
                                                                <option value="10">%10 (5/10 Tevkifat)</option>
                                                            </select>
                                                        </div>
                                                    </div>
                                                </div>

                                                <div class="col-lg-6 mb-3">
                                                    <div class="h-100 bg-light p-4 rounded border d-flex align-items-center">
                                                        <div class="custom-control custom-switch">
                                                            <input type="checkbox" class="custom-control-input" id="person-requires-sas">
                                                            <label class="custom-control-label font-weight-bold text-dark" for="person-requires-sas">SAS (Sipariş) Kodu Zorunlu mu?</label>
                                                            <small class="form-text text-muted mt-2">Müvekkil işlemlerinde sipariş/SAS kodunun zorunlu olup olmadığını belirler.</small>
                                                        </div>
                                                    </div>
                                                </div>
                                            </div>
                                        </div>
                                    </div>
                                </div>
                            </div>
                        </form>
                    </div>
                    <div class="modal-footer bg-white border-top p-4">
                        <button type="button" class="btn btn-secondary px-4 rounded-pill" data-dismiss="modal">Vazgeç</button>
                        <button type="button" class="btn btn-primary btn-lg px-5 rounded-pill shadow" id="savePersonBtn"><i class="fas fa-save mr-2"></i>Kaydet</button>
                    </div>
                </div>
            </div>
        </div>`;
        document.body.insertAdjacentHTML('beforeend', modalHtml);
    }

    setupEventListeners() {
        const el = (id) => document.getElementById(id);
        
        if(el('personTckn')) el('personTckn').oninput = (e) => {
            if (this.getNationalityType() === 'domestic') {
                e.target.value = e.target.value.replace(/\D/g, '').slice(0, 11);
            } else {
                e.target.value = e.target.value.slice(0, 50);
            }
        };
        if(el('personVkn')) el('personVkn').oninput = (e) => {
            if (this.getNationalityType() === 'domestic') {
                e.target.value = e.target.value.replace(/\D/g, '').slice(0, 10);
            } else {
                e.target.value = e.target.value.slice(0, 50);
            }
        };

        if(el('personNationalityType')) el('personNationalityType').onchange = async (e) => {
            // Veri tabani nihai atamayi yapar; burada kullaniciya beklenen sorumluyu goster.
            await this.applyNationalityUi(e.target.value, { resetCountry: true });
            await this.syncPortfolioManagerAfterNationalityChange();
        };
        
        if(el('personType')) el('personType').onchange = (e) => {
            const isGercek = e.target.value === 'gercek';
            el('gercekFields').style.display = isGercek ? '' : 'none';
            el('tuzelFields').style.display = isGercek ? 'none' : '';
            el('personNameLabel').innerText = isGercek ? 'Ad Soyad *' : 'Firma Adı *';
            this.applyPersonIdentityUi();
        };

        if(el('countrySelect')) el('countrySelect').onchange = async (e) => {
            await this.applyAddressMode(e.target.value);
        };

        // 🔥 YENİ: İl değiştiğinde ilçeleri yükle
        if(el('provinceSelect')) el('provinceSelect').onchange = async (e) => {
            const provinceId = e.target.value;
            if(provinceId) {
                await this.loadDistricts(provinceId);
            } else {
                if(el('districtSelect')) el('districtSelect').innerHTML = '<option value="">Önce İl Seçiniz</option>';
            }
        };

        document.querySelectorAll('.scope-cb').forEach(cb => {
            cb.onchange = () => this.syncMailPrefsAvailability();
        });

        if(el('toggleRelatedSectionBtn')) el('toggleRelatedSectionBtn').onclick = () => {
            const sect = el('relatedSection');
            sect.style.display = sect.style.display === 'none' ? 'block' : 'none';
        };

        if(el('addRelatedBtn')) el('addRelatedBtn').onclick = () => this.addRelatedHandler();
        if(el('updateRelatedBtn')) el('updateRelatedBtn').onclick = () => this.updateRelatedHandler();
        if(el('cancelRelatedBtn')) el('cancelRelatedBtn').onclick = () => this.resetRelatedForm();
        if(el('addDocBtn')) el('addDocBtn').onclick = () => this.addDocumentHandler();
        if(el('docType')) el('docType').onchange = (e) => {
            const isOther = e.target.value === 'Diğer';
            const descGroup = el('docCustomDescGroup');
            const descInput = el('docCustomDescription');
            if (descGroup) descGroup.style.display = isOther ? '' : 'none';
            if (descInput) {
                if (!isOther) descInput.value = '';
                else descInput.focus();
            }
        };
        if(el('savePersonBtn')) el('savePersonBtn').onclick = (e) => this.handleSave(e);
        if(el('add-person-petition-controller')) el('add-person-petition-controller').onclick = () => {
            this.petitionAssignmentsManuallyEdited = true;
            this.addPetitionControllerRow();
        };
        // Yeni kisi formunda portfoy yoneticisi elle degisirse yalnizca HENUZ
        // elle duzenlenmemis varsayilan kontrol sorumlularini yenile.
        if(el('person-portfolio-manager')) el('person-portfolio-manager').onchange = () => {
            this.applyNewPersonPetitionDefaults();
        };

        this.addPhoneListeners('personPhone');
        this.addPhoneListeners('relatedPhone');

        const dropZone = el('docDropZone');
        const fileInput = el('docFile');
        const fileNameDisplay = el('docFileNameDisplay');

        if (dropZone && fileInput) {
            dropZone.onclick = () => fileInput.click();
            dropZone.ondragover = (e) => { e.preventDefault(); dropZone.style.background = "#e0f2f1"; dropZone.style.borderColor = "#4db6ac"; };
            dropZone.ondragleave = () => { dropZone.style.background = "#f1faee"; dropZone.style.borderColor = "#a8dadc"; };
            dropZone.ondrop = (e) => {
                e.preventDefault();
                dropZone.style.background = "#f1faee";
                dropZone.style.borderColor = "#a8dadc";
                if (e.dataTransfer.files.length) { fileInput.files = e.dataTransfer.files; fileNameDisplay.innerText = e.dataTransfer.files[0].name; }
            };
            fileInput.onchange = () => { if (fileInput.files.length) fileNameDisplay.innerText = fileInput.files[0].name; };
        }
        const indefiniteCb = el('docDateIndefinite');
        const docDateInput = el('docDate');
        
        if(indefiniteCb && docDateInput) {
            indefiniteCb.onchange = (e) => {
                docDateInput.disabled = e.target.checked;
                if(e.target.checked) docDateInput.value = ''; 
            };
        }
        const tevkifatCb = document.getElementById('person-has-tevkifat');
        if(tevkifatCb) {
            tevkifatCb.onchange = (e) => {
                const group = document.getElementById('tevkifat-rate-group');
                if(group) group.style.display = e.target.checked ? 'block' : 'none';
            };
        }
    }

    getNationalityType() {
        return document.getElementById('personNationalityType')?.value === 'foreign' ? 'foreign' : 'domestic';
    }

    applyPersonIdentityUi() {
        const isForeign = this.getNationalityType() === 'foreign';
        const isGercek = document.getElementById('personType')?.value !== 'tuzel';
        const tcknInput = document.getElementById('personTckn');
        const vknInput = document.getElementById('personVkn');
        const phoneInput = document.getElementById('personPhone');
        const tcknLabel = document.getElementById('personTcknLabel');
        const vknLabel = document.getElementById('personVknLabel');
        const taxOfficeLabel = document.getElementById('personTaxOfficeLabel');
        const help = document.getElementById('personNationalityHelp');

        if (tcknLabel) tcknLabel.textContent = isForeign ? 'KİMLİK / PASAPORT NO' : 'TC KİMLİK NO';
        if (vknLabel) vknLabel.textContent = isForeign ? 'VERGİ / KAYIT NO' : 'VERGİ NO (VKN)';
        if (taxOfficeLabel) taxOfficeLabel.textContent = isForeign ? 'VERGİ DAİRESİ / KAYIT MERCİİ' : 'VERGİ DAİRESİ';
        if (tcknInput) tcknInput.maxLength = isForeign ? 50 : 11;
        if (vknInput) vknInput.maxLength = isForeign ? 50 : 10;
        if (phoneInput) phoneInput.placeholder = isForeign ? '+__ ___ ___ ____' : '+90 5__ ___ __ __';
        if (help) {
            help.textContent = isForeign
                ? 'Yabancı kişilerde ülke seçimi zorunludur; il/eyalet ve ilçe serbest metin olarak girilir.'
                : 'Yerli kişiler için ülke Türkiye olarak kullanılır; il ve ilçe listeden seçilir.';
        }

        // Kişi tipi görünürlüğünü koru.
        const gercekFields = document.getElementById('gercekFields');
        const tuzelFields = document.getElementById('tuzelFields');
        if (gercekFields) gercekFields.style.display = isGercek ? '' : 'none';
        if (tuzelFields) tuzelFields.style.display = isGercek ? 'none' : '';
    }

    async applyAddressMode(countryCode) {
        const isTR = /^(TR|TUR)$/i.test(String(countryCode || ''));
        const provinceSelect = document.getElementById('provinceSelect');
        const provinceText = document.getElementById('provinceText');
        const districtSelect = document.getElementById('districtSelect');
        const districtText = document.getElementById('districtText');

        if (provinceSelect) provinceSelect.style.display = isTR ? '' : 'none';
        if (provinceText) provinceText.style.display = isTR ? 'none' : '';
        if (districtSelect) districtSelect.style.display = isTR ? '' : 'none';
        if (districtText) districtText.style.display = isTR ? 'none' : '';

        if (isTR) {
            await this.loadProvinces(countryCode);
        } else if (districtSelect) {
            districtSelect.innerHTML = '';
        }
    }

    async applyNationalityUi(nationalityType, { resetCountry = false } = {}) {
        const isForeign = nationalityType === 'foreign';
        const countrySelect = document.getElementById('countrySelect');

        if (countrySelect) {
            const trOption = Array.from(countrySelect.options).find(option => /^(TR|TUR)$/i.test(option.value));
            if (trOption) trOption.disabled = isForeign;

            if (isForeign) {
                countrySelect.disabled = false;
                if (resetCountry && /^(TR|TUR)$/i.test(countrySelect.value)) countrySelect.value = '';
            } else {
                // Yeni kişi veya kullanıcı tarafından açıkça Yerli seçimi yapıldığında Türkiye'ye sabitle.
                if (resetCountry && trOption) countrySelect.value = trOption.value;
                countrySelect.disabled = true;
            }

            await this.applyAddressMode(countrySelect.value);
        }

        this.applyPersonIdentityUi();
    }

    // Sadece yeni yabanci kayitlarda veya mevcut kisinin statuyu DEGISTIRDIGI durumda
    // otomatik atama yapilir. Daha once tanimlanmis kisilerin yoneticileri korunur.
    requiresNationalityPortfolioManagerReassignment() {
        const newNationality = this.getNationalityType();
        if (!this.isEdit) return newNationality === 'foreign';
        const previous = this.originalPersonData?.nationalityType;
        return Boolean(previous && previous !== newNationality);
    }

    async syncPortfolioManagerAfterNationalityChange() {
        const managerSelect = document.getElementById('person-portfolio-manager');
        const hint = document.getElementById('portfolio-manager-nationality-hint');
        if (!managerSelect) return;

        const token = ++this.portfolioNationalityChangeToken;
        const nationality = this.getNationalityType();
        const shouldAutoAssign = this.requiresNationalityPortfolioManagerReassignment();
        this.portfolioAutoManagerPending = shouldAutoAssign;
        this.portfolioAutoManagerError = null;
        this.portfolioAutoManagerReady = false;
        managerSelect.disabled = true;
        if (hint) hint.textContent = '';

        try {
            if (shouldAutoAssign) {
                // Yalniz goruntuleme: sirayi ARTIRMAZ. Kesin atama kisi INSERT/UPDATE
                // transaction'i icindeki Postgres trigger ile atomik yapilir.
                const { data: previewUserId, error } = await supabase.rpc(
                    'preview_person_portfolio_manager',
                    { p_nationality_type: nationality }
                );
                if (error) throw new Error('Portföy yöneticisi önizlemesi alınamadı. SQL güncellemesini kontrol edin: ' + error.message);
                if (token !== this.portfolioNationalityChangeToken || nationality !== this.getNationalityType()) return;
                const nextId = String(previewUserId || '');
                if (!nextId || !Array.from(managerSelect.options).some(option => option.value === nextId)) {
                    throw new Error('Otomatik atanacak portföy sorumlusu aktif kullanıcılar arasında bulunamadı.');
                }
                managerSelect.value = nextId;
                this.applyNewPersonPetitionDefaults();
                this.portfolioAutoManagerReady = true;
                const displayed = managerSelect.selectedOptions[0]?.textContent || 'Seçilen personel';
                if (hint) {
                    hint.textContent = nationality === 'foreign'
                        ? `${displayed} sıradaki sorumlu olarak gösteriliyor. Kesin atama kayıt sırasında yapılır.`
                        : `${displayed} statü değişikliği nedeniyle otomatik atanacak.`;
                }
                // Statü değişirken yanlış portföy yöneticisinin elle korunmasına izin verme.
                managerSelect.disabled = true;
            } else {
                if (this.isEdit && this.currentPersonId) {
                    await this.loadAssignedPortfolioManager(this.currentPersonId);
                } else {
                    managerSelect.value = DEFAULT_PORTFOLIO_MANAGER_USER_ID;
                }
                if (token !== this.portfolioNationalityChangeToken || nationality !== this.getNationalityType()) return;
                managerSelect.disabled = false;
                this.applyNewPersonPetitionDefaults();
                if (hint) hint.textContent = 'Mevcut statüde portföy sorumlusu elle düzenlenebilir.';
            }
        } catch (err) {
            if (token !== this.portfolioNationalityChangeToken) return;
            this.portfolioAutoManagerError = err.message || String(err);
            managerSelect.value = '';
            managerSelect.disabled = true;
            if (hint) hint.textContent = 'Atama doğrulanamadı. Kayıt yapılamaz: ' + this.portfolioAutoManagerError;
            showNotification('Portföy yöneticisi belirlenemedi: ' + this.portfolioAutoManagerError, 'error');
        } finally {
            if (token === this.portfolioNationalityChangeToken) {
                this.portfolioAutoManagerPending = false;
            }
        }
    }

    setDocsOnlyUiMode(isDocsOnly) {
        this.isDocsOnlyMode = !!isDocsOnly;
        const modalDialog = document.querySelector('#personModal .modal-dialog');
        if (modalDialog) {
            modalDialog.classList.remove('modal-lg');
            modalDialog.classList.add('modal-xl');
            // İsterseniz standart Düzenle ekranından da biraz daha geniş olsun derseniz alt satırı bırakabilirsiniz:
            modalDialog.style.maxWidth = this.isDocsOnlyMode ? '1140px' : '';
        }

        const tabs = document.getElementById('personModalTabs');
        if (tabs) tabs.style.display = this.isDocsOnlyMode ? 'none' : '';

        const generalPane = document.getElementById('personGeneralTab');
        if (generalPane) {
            Array.from(generalPane.children).forEach(card => {
                if (card.id === 'personDocumentsCard') {
                    card.style.display = '';
                } else {
                    card.style.display = this.isDocsOnlyMode ? 'none' : '';
                }
            });
        }
    }

    showBootstrapPersonModal() {
        if (window.$) {
            const $modal = window.$('#personModal');
            $modal.appendTo('body');
            $modal.modal({ backdrop: 'static', keyboard: false });
            $modal.modal('show');
            $modal.off('shown.bs.modal.stack').on('shown.bs.modal.stack', function () {
                const zIndex = 1050 + (10 * window.$('.modal:visible').length);
                window.$(this).css('z-index', zIndex);
                setTimeout(() => { window.$('.modal-backdrop').not('.modal-stack').css('z-index', zIndex - 1).addClass('modal-stack'); }, 0);
            });
        }
    }

    async openDocumentsModal(personId, callback = null) {
        if (!personId) return;
        this.isEdit = true;
        this.currentPersonId = personId;
        this.tempCallback = callback;
        this.originalPersonData = null;
        this.resetForm();
        this.setDocsOnlyUiMode(true);

        const generalTabLink = document.querySelector('#personModalTabs a[href="#personGeneralTab"]');
        if (generalTabLink && window.$ && typeof window.$(generalTabLink).tab === 'function') {
            window.$(generalTabLink).tab('show');
        }

        // Ülke listesini yalnızca evrak ülke seçimi (#docCountry) için yükle
        const countries = await this.dataManager.getCountries();
        const docCountry = document.getElementById('docCountry');
        if (docCountry) {
            docCountry.innerHTML = ['<option value="">Ülke Seçiniz</option>']
                .concat(countries.map(c => `<option value="${c.code}">${c.name}</option>`))
                .join('');
            const trOption = countries.find(c => /^(TR|TUR)$/i.test(c.code));
            if (trOption) docCountry.value = trOption.code;
        }

        const res = await personService.getPersonById(personId);
        if (!res.success) {
            showNotification('Evrak bilgileri yüklenemedi: ' + res.error, 'error');
            return;
        }

        const p = res.data;
        this.originalPersonData = p;
        document.getElementById('personModalTitle').textContent = `Evraklar (PDF) — ${p.name || ''}`;

        this.documents = (p.documents || []).map(doc => ({
            ...doc,
            type: doc.documentType,
            proxyParty: doc.authorizedParty || doc.proxyParty || ''
        }));
        this.renderDocuments();
        this.showBootstrapPersonModal();
    }

    async open(personId = null, callback = null) {
        this.isEdit = !!personId;
        this.currentPersonId = personId || crypto.randomUUID(); 
        this.tempCallback = callback; 
        this.originalPersonData = null;
        ++this.portfolioNationalityChangeToken;
        this.portfolioAutoManagerPending = false;
        this.portfolioAutoManagerError = null;
        this.portfolioAutoManagerReady = false;
        this.resetForm();
        this.setDocsOnlyUiMode(false);
        this.petitionAssignmentsLoadError = null;
        this.petitionControllerOptionsError = null;
        this.petitionAssignmentsManuallyEdited = false;

        const generalTabLink = document.querySelector('#personModalTabs a[href="#personGeneralTab"]');
        if (generalTabLink && window.$ && typeof window.$(generalTabLink).tab === 'function') {
            window.$(generalTabLink).tab('show');
        }

        await this.loadInitialData();

        if (this.isEdit) {
            document.getElementById('personModalTitle').textContent = 'Kişiyi Düzenle';
            await this.loadPersonData(personId);
        } else {
            document.getElementById('personModalTitle').textContent = 'Yeni Kişi Ekle';
        }

        this.showBootstrapPersonModal();
    }

    syncMailPrefsAvailability() {
        ['patent', 'marka', 'tasarim', 'dava', 'muhasebe'].forEach(s => {
            const capitalized = s.charAt(0).toUpperCase() + s.slice(1);
            const cb = document.getElementById('scope' + capitalized);
            const toEl = document.querySelector(`.mail-to[data-scope="${s}"]`);
            const ccEl = document.querySelector(`.mail-cc[data-scope="${s}"]`);
            
            if (!cb || !toEl || !ccEl) return; 

            const toLabel = toEl.parentElement;
            const ccLabel = ccEl.parentElement;
            
            if (cb.checked) {
                toLabel.classList.remove('disabled');
                ccLabel.classList.remove('disabled');
                toEl.disabled = false;
                ccEl.disabled = false;
            } else {
                toLabel.classList.add('disabled');
                ccLabel.classList.add('disabled');
                toEl.disabled = true;
                ccEl.disabled = true;
                if (!this.editingRelated) { toEl.checked = false; ccEl.checked = false; }
            }
        });
    }

    async handleSave(e) {
        e.preventDefault();
        const saveBtn = document.getElementById('savePersonBtn');

        // Sadece Evrak Modu açıksa kişi alanlarına dokunmadan yalnız person_documents tablosunu güncelle
        if (this.isDocsOnlyMode) {
            saveBtn.disabled = true;
            saveBtn.innerHTML = '<i class="fas fa-spinner fa-spin mr-2"></i>Kaydediliyor...';
            try {
                const docsPayload = [];
                for (const doc of this.documents) {
                    if (doc.isNew && doc.fileObj) {
                        doc.url = await this.dataManager.uploadDocument(doc.fileObj, this.currentPersonId);
                        doc.isNew = false;
                    }
                    docsPayload.push({
                        person_id: this.currentPersonId,
                        file_name: doc.fileName || doc.name || 'Belge',
                        document_type: doc.type || doc.documentType || 'Vekaletname',
                        url: doc.url,
                        country_code: doc.countryCode || null,
                        validity_date: doc.validityDate || null,
                        authorized_party: doc.proxyParty || doc.authorizedParty || null
                    });
                }

                const { error: delErr } = await supabase
                    .from('person_documents')
                    .delete()
                    .eq('person_id', this.currentPersonId);
                if (delErr) throw delErr;

                if (docsPayload.length > 0) {
                    const { error: insErr } = await supabase
                        .from('person_documents')
                        .insert(docsPayload);
                    if (insErr) throw insErr;
                }

                if (this.docsToDelete && this.docsToDelete.length > 0) {
                    for (const delUrl of this.docsToDelete) {
                        if (this.dataManager.deleteDocument) {
                            await this.dataManager.deleteDocument(delUrl);
                        }
                    }
                    this.docsToDelete = [];
                }

                if (this.tempCallback) this.tempCallback({ id: this.currentPersonId });
                else this.onSuccess({ id: this.currentPersonId });

                showNotification('Evraklar başarıyla kaydedildi.', 'success');
                window.$('#personModal').modal('hide');
            } catch (err) {
                showNotification('Evrak kayıt hatası: ' + err.message, 'error');
            } finally {
                saveBtn.disabled = false;
                saveBtn.innerHTML = '<i class="fas fa-save mr-2"></i>Kaydet';
            }
            return;
        }

        const nameVal = document.getElementById('personName').value.trim();

        if (!nameVal) {
            const generalTabLink = document.querySelector('#personModalTabs a[href="#personGeneralTab"]');
            if (generalTabLink && window.$ && typeof window.$(generalTabLink).tab === 'function') {
                window.$(generalTabLink).tab('show');
            }
            return showNotification('Lütfen isim/firma adı giriniz.', 'warning');
        }

        saveBtn.disabled = true;
        saveBtn.innerHTML = '<i class="fas fa-spinner fa-spin mr-2"></i>Yükleniyor...';

        try {
            let autoAssignedPortfolioManagerName = null;
            const countrySel = document.getElementById('countrySelect');
            const provinceSel = document.getElementById('provinceSelect');
            const districtSel = document.getElementById('districtSelect'); // 🔥 YENİ
            const nationalityType = this.getNationalityType();
            const countryCode = countrySel?.value || '';
            const isTurkey = /^(TR|TUR)$/i.test(countryCode);

            // Dosya yüklemelerine başlamadan önce yerli/yabancı - ülke tutarlılığını doğrula.
            if (nationalityType === 'domestic' && !isTurkey) {
                saveBtn.disabled = false;
                saveBtn.innerHTML = '<i class="fas fa-save mr-2"></i>Kaydet';
                return showNotification('Yerli kişi için ülke Türkiye olmalıdır. Kayıt yabancıysa Kişi Statüsü alanından Yabancı seçiniz.', 'warning');
            }
            if (nationalityType === 'foreign' && (!countryCode || isTurkey)) {
                saveBtn.disabled = false;
                saveBtn.innerHTML = '<i class="fas fa-save mr-2"></i>Kaydet';
                return showNotification('Yabancı kişi için Türkiye dışında bir ülke seçiniz.', 'warning');
            }

            // Statü değişikliği / yeni yabancı kişi kaydında yöneticiyi Postgres
            // otomatik belirleyecek. Önizleme çalışmadıysa kaydı DURDUR.
            const autoManagerRequired = this.requiresNationalityPortfolioManagerReassignment();
            if (autoManagerRequired) {
                if (this.portfolioAutoManagerPending || this.portfolioAutoManagerError || !this.portfolioAutoManagerReady) {
                    throw new Error('Kişi statüsü değişti, ancak portföy yöneticisi doğrulanamadı. Önce statü seçimini tekrarlayıp otomatik atamayı tamamlayın. ' + (this.portfolioAutoManagerError || ''));
                }
                const managerSelect = document.getElementById('person-portfolio-manager');
                const { data: currentPreviewId, error: previewError } = await supabase.rpc(
                    'preview_person_portfolio_manager',
                    { p_nationality_type: nationalityType }
                );
                if (previewError || !currentPreviewId) {
                    throw new Error('Kayıt öncesi portföy yöneticisi kontrolü başarısız: ' + (previewError?.message || 'Sorumlu yok'));
                }
                if (String(managerSelect?.value || '') !== String(currentPreviewId)) {
                    if (managerSelect) managerSelect.value = String(currentPreviewId);
                    throw new Error('Bu sırada başka bir yabancı müvekkil kaydedildi. Portföy yöneticisi yeni sıraya göre güncellendi; lütfen kontrol edip yeniden Kaydet seçin.');
                }
            }

            const processedDocs = [];
            for (const doc of this.documents) {
                if (doc.isNew && doc.fileObj) {
                    doc.url = await this.dataManager.uploadDocument(doc.fileObj, this.currentPersonId);
                }
                processedDocs.push({
                    documentType: doc.type,
                    url: doc.url, 
                    validityDate: doc.validityDate,
                    countryCode: doc.countryCode, 
                    fileName: doc.fileName,
                    authorizedParty: doc.proxyParty || doc.authorizedParty || null
                });
            }

            const petitionAssignments = this.getPetitionControllerAssignments();
            for (const assignment of petitionAssignments) {
                const controllerResult = await portfolioManagerService.getUserById(assignment.user_id);
                const user = controllerResult.data;
                if (!controllerResult.success || !user) throw new Error('Seçilen kontrol sorumlusu bulunamadı.');
                if (user.role === 'client' || user.disabled === true) {
                    throw new Error('Pasif veya müvekkil rolündeki kullanıcı kontrol sorumlusu olamaz.');
                }
            }
            // Diğer kayıt servisleri eski alanı kullanmaya devam ediyor. SQL RPC atama
            // başarıyla sonuçlandığında bu alanı İdari sorumluyla eşitliyor.
            const petitionControllerUserId = this.isEdit
                ? (this.originalPersonData?.petitionControllerUserId || null)
                : (petitionAssignments.find(x => x.is_administrative)?.user_id || null);

            const personData = {
                ...(this.isEdit && this.originalPersonData ? this.originalPersonData : {}),
                id: this.currentPersonId,
                name: nameVal,
                type: document.getElementById('personType').value,
                nationalityType: nationalityType,
                tckn: document.getElementById('personTckn').value,
                birthDate: document.getElementById('personBirthDate').value,
                taxNo: document.getElementById('personVkn').value,
                taxOffice: document.getElementById('personTaxOffice') ? document.getElementById('personTaxOffice').value : null,
                tpeNo: document.getElementById('personTpeNo').value,
                email: document.getElementById('personEmail').value,
                phone: document.getElementById('personPhone').value,
                address: document.getElementById('personAddress').value,
                countryCode: countrySel.value,
                countryName: countrySel.options[countrySel.selectedIndex]?.text,
                province: provinceSel.style.display === 'none' 
                            ? document.getElementById('provinceText').value 
                            : provinceSel.options[provinceSel.selectedIndex]?.text,
                // 🔥 EKLEMEN GEREKEN SATIR:
                district: document.getElementById('districtSelect').style.display === 'none'
                            ? document.getElementById('districtText').value
                            : document.getElementById('districtSelect').value,
                
                is_evaluation_required: document.getElementById('is_evaluation_required').checked,
                has_tevkifat: document.getElementById('person-has-tevkifat')?.checked || false,
                // YENİ EKLENEN SATIR: Tevkifat aktifse dropdown'dan oranı al (2 veya 10), değilse varsayılan 2 kalsın
                tevkifat_rate: document.getElementById('person-has-tevkifat')?.checked 
                               ? parseInt(document.getElementById('person-tevkifat-rate').value) || 2
                               : 2,
                requires_sas_code: document.getElementById('person-requires-sas')?.checked || false,
                portfolioManagerUserId: document.getElementById('person-portfolio-manager')?.value || null,
                petitionControllerUserId: petitionControllerUserId,
                documents: processedDocs,
                updatedAt: new Date().toISOString()
            };

            // HATA AYIKLAMA İÇİN EKLENEN LOG:
            console.log("🚀 SUPABASE'E GİDECEK KİŞİ VERİSİ (Arayüzden Okunan):", personData);

            let savedId = this.currentPersonId;
            if (this.isEdit) {
                const res = await personService.updatePerson(this.currentPersonId, personData);
                if(!res.success) throw new Error(res.error);
            } else {
                const res = await personService.addPerson(personData);
                if(!res.success) throw new Error(res.error);
                savedId = res.data.id;
            }

            if (autoManagerRequired) {
                // INSERT/UPDATE nationality_type trigger'i aynı SQL transaction'ında
                // sıradaki sorumluyu belirler. Buradan ikinci UPDATE yaparsak
                // eş zamanlı iki kayıtta doğru round-robin atamayı yanlışlıkla ezeriz.
                const result = await portfolioManagerService.getPersonPortfolioManager(savedId);
                if (!result.success || !result.data) {
                    throw new Error('Otomatik atanan portföy yöneticisi veritabanından teyit edilemedi: ' + (result.error || 'Boş sorumlu'));
                }
                if (nationalityType === 'foreign' && !FOREIGN_PORTFOLIO_MANAGERS.has(String(result.data))) {
                    throw new Error('Yabancı müvekkile Sinejan/Beyza dışında bir sorumlu atanmış. SQL trigger kontrol edilmeli.');
                }
                if (nationalityType === 'domestic' && String(result.data) !== DEFAULT_PORTFOLIO_MANAGER_USER_ID) {
                    throw new Error('Yerli statüsüne geçişte Muhammed Özcan atanmadı. SQL trigger kontrol edilmeli.');
                }
                personData.portfolioManagerUserId = result.data;
                const selectedManager = await portfolioManagerService.getUserById(result.data);
                autoAssignedPortfolioManagerName = selectedManager.success
                    ? (selectedManager.data?.display_name || selectedManager.data?.email || result.data)
                    : result.data;
            } else {
                // Statü değişmiyorsa mevcut elle seçilebilen portföy yöneticisi akışı korunur.
                const portfolioManagerResult = await portfolioManagerService.setPersonPortfolioManager(
                    savedId,
                    personData.portfolioManagerUserId
                );
                if (!portfolioManagerResult.success) {
                    throw new Error('Portföy yöneticisi kaydedilemedi: ' + portfolioManagerResult.error);
                }
            }

            const { error: reviewAssignmentsError } = await supabase.rpc('set_client_petition_controllers', {
                p_person_id: String(savedId),
                p_assignments: petitionAssignments
            });
            if (reviewAssignmentsError) throw new Error('Kontrol sorumlusu atamaları kaydedilemedi: ' + reviewAssignmentsError.message);

            await this.saveRelatedToDb(savedId);

            if (this.docsToDelete && this.docsToDelete.length > 0) {
                for (const delUrl of this.docsToDelete) {
                    // Storage'dan silme metodu dataManager'da varsa çağrılır
                    if (this.dataManager.deleteDocument) {
                        await this.dataManager.deleteDocument(delUrl);
                    }
                }
            }

            const finalPersonObject = { id: savedId, ...personData };

            if (this.tempCallback) this.tempCallback(finalPersonObject);
            else this.onSuccess(finalPersonObject);

            showNotification(autoManagerRequired
                ? `Kişi kaydedildi. Portföy yöneticisi: ${autoAssignedPortfolioManagerName || 'otomatik atandı'}.`
                : 'Kişi bilgileri başarıyla kaydedildi.', 'success');
            window.$('#personModal').modal('hide');

        } catch (err) {
            showNotification('Kayıt hatası: ' + err.message, 'error');
        } finally {
            saveBtn.disabled = false;
            saveBtn.innerHTML = '<i class="fas fa-save mr-2"></i>Kaydet';
        }
    }

    addRelatedHandler() {
        const name = document.getElementById('relatedName').value.trim();
        if (!name) return showNotification('İlgili adı zorunludur.', 'warning');

        const scopeMap = { marka: 'trademark', patent: 'patent', tasarim: 'design', dava: 'litigation', muhasebe: 'finance' };
        
        const draftObj = {
            name,
            email: document.getElementById('relatedEmail').value.trim(),
            phone: document.getElementById('relatedPhone').value.trim(),
            resp_trademark: document.getElementById('scopeMarka').checked,
            resp_patent: document.getElementById('scopePatent').checked,
            resp_design: document.getElementById('scopeTasarim').checked,
            resp_litigation: document.getElementById('scopeDava').checked,
            resp_finance: document.getElementById('scopeMuhasebe').checked,
        };

        ['marka','patent','tasarim','dava','muhasebe'].forEach(s => {
            draftObj[`notify_${scopeMap[s]}_to`] = document.querySelector(`.mail-to[data-scope="${s}"]`).checked;
            draftObj[`notify_${scopeMap[s]}_cc`] = document.querySelector(`.mail-cc[data-scope="${s}"]`).checked;
        });

        this.relatedDraft.push(draftObj);

        this.renderRelatedList();
        this.resetRelatedForm();
    }

    renderRelatedList() {
        const container = document.getElementById('relatedListContainer');
        container.innerHTML = '';
        const all = [...this.relatedLoaded, ...this.relatedDraft];

        if (all.length === 0) {
            container.innerHTML = '<div class="alert alert-info py-2 small">Henüz ilgili kişi eklenmedi.</div>';
            return;
        }

        all.forEach((r, idx) => {
            const isLoaded = !!r.id;

            const itemDiv = document.createElement('div');
            itemDiv.className = 'list-group-item list-group-item-action d-flex justify-content-between align-items-center p-2';
            itemDiv.style.cursor = 'pointer';

            itemDiv.innerHTML = `
                <div style="flex-grow: 1;">
                    <strong class="d-block text-dark">${r.name}</strong>
                    <small class="text-muted">${r.email || ''} ${r.phone || ''}</small>
                </div>
                <div>
                    <button type="button" class="btn btn-sm btn-outline-danger border-0 remove-related-btn">
                        <i class="fas fa-trash"></i>
                    </button>
                </div>
            `;

            itemDiv.addEventListener('click', () => {
                this.editRelated(idx, isLoaded);
            });

            const removeBtn = itemDiv.querySelector('.remove-related-btn');
            removeBtn.addEventListener('click', (e) => {
                e.stopPropagation(); 
                this.removeRelated(idx, isLoaded);
            });

            container.appendChild(itemDiv);
        });
    }

    editRelated(idx, isLoaded) {
        const data = isLoaded ? this.relatedLoaded[idx] : this.relatedDraft[idx];
        if (!data) return;

        const safeSet = (id, val) => {
            const el = document.getElementById(id);
            if (el) el.value = val || '';
        };

        safeSet('relatedId', isLoaded ? data.id : idx);
        safeSet('relatedName', data.name);
        safeSet('relatedEmail', data.email);
        safeSet('relatedPhone', data.phone);

        const scopeMap = { marka: 'trademark', patent: 'patent', tasarim: 'design', dava: 'litigation', muhasebe: 'finance' };
        
        ['marka', 'patent', 'tasarim', 'dava', 'muhasebe'].forEach(s => {
            const capitalized = s.charAt(0).toUpperCase() + s.slice(1);
            const cb = document.getElementById('scope' + capitalized);
            
            const isResp = data[`resp_${scopeMap[s]}`] || (data.responsible && (data.responsible[s] || data.responsible[capitalized]));
            if (cb) cb.checked = !!isResp;
        });

        this.syncMailPrefsAvailability(); 

        ['marka', 'patent', 'tasarim', 'dava', 'muhasebe'].forEach(s => {
            const toInput = document.querySelector(`.mail-to[data-scope="${s}"]`);
            const ccInput = document.querySelector(`.mail-cc[data-scope="${s}"]`);
            
            const isNotifyTo = data[`notify_${scopeMap[s]}_to`] || (data.notify && data.notify[s] && data.notify[s].to);
            const isNotifyCc = data[`notify_${scopeMap[s]}_cc`] || (data.notify && data.notify[s] && data.notify[s].cc);
            
            if (toInput) toInput.checked = !!isNotifyTo;
            if (ccInput) ccInput.checked = !!isNotifyCc;
        });

        const addBtn = document.getElementById('addRelatedBtn');
        if (addBtn) addBtn.style.display = 'none';

        const editGroup = document.getElementById('relatedEditButtons');
        if (editGroup) editGroup.style.display = 'flex'; 
        
        this.editingRelated = { idx, isLoaded };
        
        const formSection = document.getElementById('relatedSection');
        if(formSection) formSection.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }

    updateRelatedHandler() {
        if (!this.editingRelated) return;
        const { idx, isLoaded } = this.editingRelated;

        const name = document.getElementById('relatedName').value.trim();
        if (!name) return showNotification('İlgili adı zorunludur.', 'warning');

        const scopeMap = { marka: 'trademark', patent: 'patent', tasarim: 'design', dava: 'litigation', muhasebe: 'finance' };
        
        const updatedData = {
            name,
            email: document.getElementById('relatedEmail').value.trim(),
            phone: document.getElementById('relatedPhone').value.trim(),
            resp_trademark: document.getElementById('scopeMarka').checked,
            resp_patent: document.getElementById('scopePatent').checked,
            resp_design: document.getElementById('scopeTasarim').checked,
            resp_litigation: document.getElementById('scopeDava').checked,
            resp_finance: document.getElementById('scopeMuhasebe').checked,
        };

        ['marka','patent','tasarim','dava','muhasebe'].forEach(s => {
            updatedData[`notify_${scopeMap[s]}_to`] = document.querySelector(`.mail-to[data-scope="${s}"]`).checked;
            updatedData[`notify_${scopeMap[s]}_cc`] = document.querySelector(`.mail-cc[data-scope="${s}"]`).checked;
        });

        if (isLoaded) {
            const oldId = this.relatedLoaded[idx].id;
            this.relatedLoaded[idx] = { id: oldId, ...updatedData };
        } else {
            this.relatedDraft[idx] = updatedData;        }

        this.renderRelatedList();
        this.resetRelatedForm();
        showNotification('İlgili bilgileri güncellendi.', 'success');
    }

    resetRelatedForm() {
        const textIds = ['relatedId', 'relatedName', 'relatedEmail', 'relatedPhone'];
        textIds.forEach(id => {
            const el = document.getElementById(id);
            if(el) el.value = '';
        });

        this.editingRelated = null;

        document.querySelectorAll('.scope-cb').forEach(cb => cb.checked = true);

        document.querySelectorAll('.mail-to').forEach(cb => {
            cb.checked = true; 
            cb.disabled = false; 
            if(cb.parentElement) cb.parentElement.classList.remove('disabled');
        });

        document.querySelectorAll('.mail-cc').forEach(cb => {
            cb.checked = false; 
            cb.disabled = false; 
            if(cb.parentElement) cb.parentElement.classList.remove('disabled');
        });

        const editGroup = document.getElementById('relatedEditButtons');
        if (editGroup) editGroup.style.display = 'none';

        const addBtn = document.getElementById('addRelatedBtn');
        // 👇 DEĞİŞTİRİLEN KISIM: 'inline-block' yerine boş string ('') atayarak flex yapısının bozulmasını engelliyoruz
        if (addBtn) addBtn.style.display = '';
    }

    async removeRelated(idx, isLoaded) {
        if (!confirm('Bu ilgiliyi listeden kaldırmak istiyor musunuz? (İşlem "Kaydet" butonuna basınca tamamlanacaktır)')) return;
        
        if (isLoaded) {
            const item = this.relatedLoaded[idx];
            this.relatedToDelete.push(item.id); 
            this.relatedLoaded.splice(idx, 1);
        } else {
            this.relatedDraft.splice(idx, 1);
        }
        this.renderRelatedList();
    }

    addDocumentHandler() {
        const fileInput = document.getElementById('docFile');
        const file = fileInput.files[0];
        const selectedDocType = document.getElementById('docType').value;
        const customDescInput = document.getElementById('docCustomDescription');
        const customDesc = customDescInput ? customDescInput.value.trim() : '';
        const proxyParty = document.getElementById('docProxyParty').value.trim();
        
        const isIndefinite = document.getElementById('docDateIndefinite').checked;
        const rawDate = document.getElementById('docDate').value;
        const validityDate = isIndefinite ? 'Süresiz' : rawDate;

        if (selectedDocType === 'Diğer' && !customDesc) {
            if (customDescInput) customDescInput.focus();
            return showNotification('Lütfen "Diğer" evrak türü için doküman açıklaması giriniz.', 'warning');
        }

        if (!file) return showNotification('Lütfen bir PDF dosyası seçin.', 'warning');

        // "Diğer" seçildiyse doküman tipi doğrudan girilen açıklama olarak kaydedilir ve gösterilir
        const finalDocType = selectedDocType === 'Diğer' ? customDesc : selectedDocType;

        this.documents.push({
            type: finalDocType,
            proxyParty: proxyParty,
            validityDate: validityDate, 
            countryCode: document.getElementById('docCountry').value,
            fileName: file.name,
            fileObj: file,
            isNew: true
        });

        this.renderDocuments();
        
        fileInput.value = '';
        document.getElementById('docType').value = 'Vekaletname';
        if (customDescInput) customDescInput.value = '';
        const customDescGroup = document.getElementById('docCustomDescGroup');
        if (customDescGroup) customDescGroup.style.display = 'none';
        document.getElementById('docProxyParty').value = '';
        document.getElementById('docDate').value = '';
        document.getElementById('docDateIndefinite').checked = false; 
        document.getElementById('docDate').disabled = false; 
        document.getElementById('docFileNameDisplay').innerText = 'PDF Sürükle veya Tıkla';    
    }

    renderDocuments() {
        const cont = document.getElementById('docListContainer');
        cont.innerHTML = '';
        
        if (this.documents.length === 0) {
            cont.innerHTML = '<div class="p-4 text-center text-muted small">Henüz evrak eklenmedi.</div>';
            return;
        }
        
        this.documents.forEach((d, i) => {
            const itemDiv = document.createElement('div');
            itemDiv.className = 'list-group-item d-flex justify-content-between align-items-center p-3 border-bottom';

            // 🔥 YENİ: Belge daha önceden veritabanına kaydedilmişse (URL'si varsa) tıklanabilir link ve buton oluştur!
            const fileUrl = d.url || d.document_url;
            let titleHtml = `<div class="font-weight-bold text-dark">${d.type} ${d.proxyParty ? `(${d.proxyParty})` : ''}</div>`;
            let downloadHtml = '';

            // isNew false ise (yani önceden eklenmişse) ve linki varsa
            if (fileUrl && !d.isNew) {
                titleHtml = `<a href="${fileUrl}" target="_blank" class="font-weight-bold text-primary" style="text-decoration: underline;" title="Belgeyi Yeni Sekmede Aç">${d.type} ${d.proxyParty ? `(${d.proxyParty})` : ''}</a>`;
                downloadHtml = `<a href="${fileUrl}" target="_blank" class="btn btn-sm btn-outline-primary mr-3"><i class="fas fa-download mr-1"></i> İndir / Aç</a>`;
            }

            itemDiv.innerHTML = `
                <div class="d-flex align-items-center flex-grow-1" style="min-width: 0;">
                    <i class="fas fa-file-pdf text-danger fa-2x mr-3"></i>
                    <div style="white-space: nowrap; overflow: hidden; text-overflow: ellipsis; padding-right: 15px;">
                        ${titleHtml}
                        <div class="small text-muted" style="white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">
                            ${d.fileName || 'Belge'} ${d.validityDate ? ` • S.T: ${d.validityDate}` : ''}
                        </div>
                    </div>
                </div>
                <div class="d-flex align-items-center flex-shrink-0">
                    ${downloadHtml}
                    <button type="button" class="btn btn-sm btn-outline-danger border-0 rounded-circle remove-doc-btn" title="Kaldır">
                        <i class="fas fa-times"></i>
                    </button>
                </div>
            `;

            const removeBtn = itemDiv.querySelector('.remove-doc-btn');
            removeBtn.addEventListener('click', (e) => {
                e.stopPropagation();
                this.removeDocument(i);
            });

            cont.appendChild(itemDiv);
        });
    }

    removeDocument(idx) {
        if (!confirm('Bu evrakı listeden kaldırmak istediğinize emin misiniz? (Kayıt işlemiyle kalıcı silinecektir)')) return;
        
        const docToDel = this.documents[idx];
        
        if (!docToDel.isNew && docToDel.url) {
            this.docsToDelete.push(docToDel.url);
        }
        
        this.documents.splice(idx, 1);
        this.renderDocuments();
    }

    async loadInitialData() {
        const countries = await this.dataManager.getCountries();
        const options = ['<option value="">Ülke Seçiniz</option>']
            .concat(countries.map(c => `<option value="${c.code}">${c.name}</option>`))
            .join('');
        
        const countrySelect = document.getElementById('countrySelect');
        const docCountry = document.getElementById('docCountry');

        if(countrySelect) countrySelect.innerHTML = options;
        if(docCountry) docCountry.innerHTML = options;

        const trOption = countries.find(c => /^(TR|TUR)$/i.test(c.code));
        
        if (trOption) {
            if(countrySelect) countrySelect.value = trOption.code;
            if(docCountry) docCountry.value = trOption.code;
            await this.loadProvinces(trOption.code);
        }

        const nationalitySelect = document.getElementById('personNationalityType');
        if (nationalitySelect) nationalitySelect.value = 'domestic';
        await this.applyNationalityUi('domestic', { resetCountry: true });

        // IPGATE_PORTFOLIO_MANAGER_V1: Portföy yöneticisi adaylarını yükle
        await this.loadPortfolioManagers();
        await this.loadPetitionControllers();

        // YENİ EKLENEN: Vergi Dairelerini Çek ve Datalist'e Doldur
        try {
            const { data: taxData, error: taxError } = await supabase.from('common').select('data').eq('id', 'tax_offices').single();
            if (taxData && taxData.data) {
                const datalist = document.getElementById('taxOfficeDatalist');
                if (datalist) {
                    // Veritabanındaki JSON yapısına göre "isim" ve "il" alanlarını kullanarak option'ları oluşturuyoruz
                    datalist.innerHTML = taxData.data.map(vd => `<option value="${vd.isim}">${vd.isim} (${vd.il})</option>`).join('');
                }
            }
        } catch (e) {
            console.error("Vergi daireleri yüklenirken hata:", e);
        }
    }

    // IPGATE_PORTFOLIO_MANAGER_V1: Atanabilir portföy yöneticilerini select box'a doldur
    async loadPortfolioManagers() {
        const select = document.getElementById('person-portfolio-manager');
        if (!select) return;

        select.disabled = true;
        select.innerHTML = '<option value="">Yükleniyor...</option>';

        const result = await portfolioManagerService.getAssignableUsers();
        if (!result.success) {
            console.error('Portföy yöneticileri yüklenemedi:', result.error);
            select.innerHTML = '<option value="">Kullanıcı listesi yüklenemedi</option>';
            select.disabled = false;
            return;
        }

        const escapeHtml = (value) => String(value ?? '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#039;');

        const options = result.data.map(user => {
            const label = user.display_name || user.email || user.id;
            const roleText = user.role ? ' (' + user.role + ')' : '';
            return '<option value="' + escapeHtml(user.id) + '">' + escapeHtml(label + roleText) + '</option>';
        }).join('');

        select.innerHTML = '<option value="">Atanmadı</option>' + options;

        // Yeni YERLİ kişi oluştururken Muhammed Özcan varsayılan kalır.
        // Yabancıya geçince seçim preview RPC ve SQL trigger üzerinden değiştirilir.
        const defaultOptionExists = Array.from(select.options)
            .some(option => option.value === DEFAULT_PORTFOLIO_MANAGER_USER_ID);
        if (defaultOptionExists) {
            select.value = DEFAULT_PORTFOLIO_MANAGER_USER_ID;
        }

        select.disabled = false;
    }

    // Yalniz YENI kisi formundaki onerilen atamalari olusturur.
    // Mevcut kayitlarin tercihleri ve kullanicinin elle yaptigi degisiklikler korunur.
    getNewPersonPetitionDefaults(portfolioManagerUserId) {
        const managerId = String(portfolioManagerUserId || '');
        const adminUserId = managerId === DEFAULT_PORTFOLIO_MANAGER_USER_ID
            ? DEFAULT_PETITION_ADMIN_FOR_MUHAMMED
            : managerId ? DEFAULT_PETITION_ALI : '';
        if (adminUserId && adminUserId === DEFAULT_PETITION_ALI) {
            // Ayni kisiyi iki satirda yinelemeyelim; tek satirda iki yetki.
            return [{ user_id: DEFAULT_PETITION_ALI, is_administrative: true, is_judicial: true }];
        }
        return [
            { user_id: adminUserId, is_administrative: true, is_judicial: false },
            { user_id: DEFAULT_PETITION_ALI, is_administrative: false, is_judicial: true }
        ];
    }

    applyNewPersonPetitionDefaults() {
        if (this.isEdit || this.petitionAssignmentsManuallyEdited) return;
        if (this.petitionControllerOptionsError || !Array.isArray(this.petitionControllerOptions)) return;
        const managerId = document.getElementById('person-portfolio-manager')?.value || '';
        this.renderPetitionControllerRows(this.getNewPersonPetitionDefaults(managerId));
    }

    // Dilekçe kontrol sorumlularında her satır bir kullanıcı + iki yetkiyi temsil eder.
    // Veritabanında client_petition_controller_assignments tablosu RPC üzerinden yönetilir.
    async loadPetitionControllers() {
        const result = await portfolioManagerService.getAssignableUsers();
        if (!result.success) {
            this.petitionControllerOptions = [];
            this.petitionControllerOptionsError = result.error || 'Kullanıcı listesi alınamadı.';
            this.renderPetitionControllerRows([]);
            return;
        }
        this.petitionControllerOptionsError = null;
        this.petitionControllerOptions = result.data || [];
        this.applyNewPersonPetitionDefaults();
    }

    // Eski kayıtların idari ataması SQL geçişinde aynen korunur.
    // RPC hatasında eski kayıtları sıfırlamak yerine kaydı durdururuz.
    async loadAssignedPetitionController(legacyControllerId) {
        if (!this.isEdit) return;
        const { data, error } = await supabase.rpc('get_client_petition_controllers', {
            p_person_id: String(this.currentPersonId)
        });
        if (error) {
            this.petitionAssignmentsLoadError = error.message;
            this.renderPetitionControllerRows([{user_id: legacyControllerId || '', is_administrative: true, is_judicial: false}]);
            showNotification('Dilekçe kontrol sorumluları okunamadı. Önce SQL güncellemesini çalıştırın: ' + error.message, 'error');
            return;
        }
        this.petitionAssignmentsLoadError = null;
        let records = Array.isArray(data) ? data : [];
        // Geçiş SQL'i henüz mevcut kişiye atama taşımamışsa eski idari alanı koru.
        if (!records.length && legacyControllerId) {
            records = [{user_id: legacyControllerId, is_administrative: true, is_judicial: false}];
        }
        await Promise.all(records.map(async row => {
            if (!this.petitionControllerOptions?.some(u => String(u.id) === String(row.user_id))) {
                const found = await portfolioManagerService.getUserById(row.user_id);
                if (found.success && found.data) this.petitionControllerOptions.push(found.data);
            }
        }));
        this.renderPetitionControllerRows(records);
    }

    renderPetitionControllerRows(rows) {
        const container = document.getElementById('person-petition-controllers');
        if (!container) return;
        container.replaceChildren();
        (rows || []).forEach(row => this.addPetitionControllerRow(row));
        if (!(rows || []).length) {
            const help = document.createElement('div');
            help.className = 'text-muted small mb-2';
            help.textContent = 'Henüz kontrol sorumlusu atanmadı. Yargı dilekçeleri atama yapılana kadar kontrole gönderilemez.';
            container.appendChild(help);
        }
    }

    addPetitionControllerRow({user_id = '', is_administrative = false, is_judicial = false} = {}) {
        const container = document.getElementById('person-petition-controllers');
        if (!container) return;
        // Bilgilendirme metni varsa yeni satır eklerken kaldır.
        container.querySelectorAll('.text-muted.small.mb-2').forEach(n => n.remove());
        const row = document.createElement('div');
        row.className = 'petition-controller-row border rounded p-2 mb-2 bg-white';
        const top = document.createElement('div');
        top.className = 'd-flex flex-wrap align-items-center';
        const select = document.createElement('select');
        select.className = 'form-control form-control-sm flex-grow-1 mr-2 mb-2 petition-controller-user';
        select.style.minWidth = '190px';
        const placeholder = new Option('Kullanıcı seçiniz', '');
        select.appendChild(placeholder);
        (this.petitionControllerOptions || []).forEach(user => {
            select.appendChild(new Option(
                (user.display_name || user.email || user.id) + (user.disabled ? ' (pasif)' : ''),
                String(user.id)
            ));
        });
        select.value = String(user_id || '');
        select.onchange = () => { this.petitionAssignmentsManuallyEdited = true; };
        const remove = document.createElement('button');
        remove.type = 'button';
        remove.className = 'btn btn-outline-danger btn-sm mb-2';
        remove.title = 'Bu sorumluyu kaldır';
        remove.textContent = 'Kaldır';
        remove.onclick = () => {
            this.petitionAssignmentsManuallyEdited = true;
            row.remove();
            if (!container.querySelector('.petition-controller-row')) this.renderPetitionControllerRows([]);
        };
        top.append(select,remove);
        const options = document.createElement('div');
        options.className = 'd-flex flex-wrap align-items-center';
        const addCheck = (cls,label,checked) => {
            const wrapper = document.createElement('label');
            wrapper.className = 'mr-4 mb-0 small font-weight-bold';
            const checkbox = document.createElement('input');
            checkbox.type = 'checkbox';
            checkbox.className = cls;
            checkbox.checked = !!checked;
            checkbox.onchange = () => { this.petitionAssignmentsManuallyEdited = true; };
            wrapper.append(checkbox,document.createTextNode(' ' + label));
            options.appendChild(wrapper);
        };
        addCheck('petition-controller-administrative','İdari',is_administrative);
        addCheck('petition-controller-judicial','Yargı',is_judicial);
        row.append(top,options);
        container.appendChild(row);
    }

    getPetitionControllerAssignments() {
        if (this.petitionControllerOptionsError) throw new Error(this.petitionControllerOptionsError);
        if (this.petitionAssignmentsLoadError) throw new Error('Kontrol görevlisi atamaları yüklenemedi; kaydetme durduruldu: ' + this.petitionAssignmentsLoadError);
        const rows = [...document.querySelectorAll('#person-petition-controllers .petition-controller-row')];
        const assignments = rows.map(row => ({
            user_id: row.querySelector('.petition-controller-user')?.value || '',
            is_administrative: !!row.querySelector('.petition-controller-administrative')?.checked,
            is_judicial: !!row.querySelector('.petition-controller-judicial')?.checked
        }));
        if (assignments.some(x => !x.user_id || (!x.is_administrative && !x.is_judicial))) {
            throw new Error('Her kontrol sorumlusu için kullanıcı ve en az bir yetki (İdari/Yargı) seçiniz.');
        }
        if (new Set(assignments.map(x => x.user_id)).size !== assignments.length) {
            throw new Error('Aynı kullanıcıyı birden fazla satıra eklemeyin; iki yetkiyi aynı satırdan seçebilirsiniz.');
        }
        for (const [key, label] of [['is_administrative','İdari'],['is_judicial','Yargı']]) {
            if (assignments.filter(x => x[key]).length > 1) {
                throw new Error('Bir müvekkilde ' + label + ' kontrolü için yalnız bir kişi atanabilir.');
            }
        }
        if (assignments.filter(x => x.is_administrative).length !== 1) {
            throw new Error('Her müvekkil için bir İdari dilekçe kontrol sorumlusu seçilmelidir. Yargı kontrol sorumlusu ayrıca tanımlanabilir.');
        }
        return assignments;
    }

    // IPGATE_PORTFOLIO_MANAGER_V1: Düzenlenen müvekkilin mevcut portföy yöneticisini seçili getir
    async loadAssignedPortfolioManager(personId) {
        const select = document.getElementById('person-portfolio-manager');
        if (!select || !personId) return;

        const result = await portfolioManagerService.getPersonPortfolioManager(personId);
        if (!result.success) {
            console.error('Mevcut portföy yöneticisi yüklenemedi:', result.error);
            return;
        }

        const managerUserId = result.data;
        if (!managerUserId) {
            // Mevcut kişi DB'de gerçekten atanmadıysa bunu olduğu gibi göster.
            // Muhammed Özcan yalnızca YENİ kişi oluştururken varsayılan seçilidir.
            select.value = '';
            return;
        }

        let optionExists = Array.from(select.options).some(option => option.value === managerUserId);

        // Daha önce atanmış kullanıcı sonradan pasif olmuşsa atamayı görünür tut.
        if (!optionExists) {
            const userResult = await portfolioManagerService.getUserById(managerUserId);
            if (userResult.success && userResult.data) {
                const user = userResult.data;
                const option = document.createElement('option');
                option.value = user.id;
                option.textContent = (user.display_name || user.email || user.id) + ' (mevcut / pasif olabilir)';
                select.appendChild(option);
                optionExists = true;
            }
        }

        if (optionExists) select.value = managerUserId;
    }

    async loadProvinces(code) {
        const provinces = await this.dataManager.getProvinces(code);
        const options = ['<option value="">İl Seçiniz</option>'].concat(
            provinces.map(p => {
                const pCode = (p.code || p.id || p).toString();
                const pName = (p.name || p.label || p).toString();
                return `<option value="${pCode}">${pName}</option>`;
            })
        ).join('');
        
        const provinceSel = document.getElementById('provinceSelect');
        if (provinceSel) provinceSel.innerHTML = options;
    }

    // 🔥 YENİ: Seçilen İle Göre İlçeleri Getirme
    async loadDistricts(provinceId) {
        const districts = await this.dataManager.getDistricts(provinceId);
        const options = ['<option value="">İlçe Seçiniz</option>'].concat(
            districts.map(d => `<option value="${d.name}">${d.name}</option>`)
        ).join('');
        
        const districtSel = document.getElementById('districtSelect');
        if (districtSel) districtSel.innerHTML = options;
    }

    // YENİ ŞEMA UYUMU: getPersons() yerine getPersonById() kullanılarak evraklar dahil tüm veriler çekiliyor
    async loadPersonData(id) {
        const res = await personService.getPersonById(id); 
        
        // 🔥 YENİ: Veri çekilemezse sessizce durmak yerine ekrana hata uyarısı ver
        if (!res.success) {
            console.error("Kişi bilgileri yüklenemedi:", res.error);
            if (typeof showNotification === 'function') {
                showNotification('Kişi bilgileri yüklenemedi: ' + res.error, 'error');
            } else {
                alert('Kişi bilgileri yüklenemedi: ' + res.error);
            }
            window.$('#personModal').modal('hide'); // Hata varsa modalı kapat
            return;
        }        
        const p = res.data;
        this.originalPersonData = p; // 🔥 GÜVENLİK 2: Tarife (price_list) gibi formda olmayan verileri hafızaya alıyoruz!

        const nationalityType = p.nationalityType === 'foreign' ? 'foreign' : 'domestic';
        const nationalitySelect = document.getElementById('personNationalityType');
        if (nationalitySelect) nationalitySelect.value = nationalityType;
        await this.applyNationalityUi(nationalityType, { resetCountry: false });

        document.getElementById('personType').value = p.type || 'gercek';
        document.getElementById('personType').dispatchEvent(new Event('change'));
        document.getElementById('personName').value = p.name || '';
        document.getElementById('personTckn').value = p.tckn || '';
        document.getElementById('personBirthDate').value = p.birthDate || '';
        document.getElementById('personVkn').value = p.taxNo || '';
        if(document.getElementById('personTaxOffice')) document.getElementById('personTaxOffice').value = p.taxOffice || p.tax_office || '';
        document.getElementById('personTpeNo').value = p.tpeNo || '';
        document.getElementById('personEmail').value = p.email || '';
        document.getElementById('personPhone').value = p.phone || '';
        document.getElementById('personAddress').value = p.address || '';
        document.getElementById('is_evaluation_required').checked = !!p.is_evaluation_required;
        if(document.getElementById('person-has-tevkifat')) {
            const hasTevkifat = !!p.has_tevkifat;
            document.getElementById('person-has-tevkifat').checked = hasTevkifat;
            
            // Toggle açıksa, tevkifat oran container'ını görünür yap
            const rateGroup = document.getElementById('tevkifat-rate-group');
            if(rateGroup) rateGroup.style.display = hasTevkifat ? 'block' : 'none';
            
            // Eğer tevkifat varsa ve oran da veritabanından gelmişse
            if (hasTevkifat && p.tevkifat_rate) {
                // Seçilen oranı dropdown üzerinde işaretle (Örn: "2" veya "10")
                const rateSelect = document.getElementById('person-tevkifat-rate');
                if(rateSelect) rateSelect.value = p.tevkifat_rate.toString();
            }
        }
        if(document.getElementById('person-requires-sas')) document.getElementById('person-requires-sas').checked = !!p.requires_sas_code;

        // IPGATE_PORTFOLIO_MANAGER_V1: Mevcut portföy yöneticisini seçili getir
        await this.loadAssignedPortfolioManager(id);
        await this.loadAssignedPetitionController(p.petitionControllerUserId);

        const countrySelect = document.getElementById('countrySelect');
        if (p.countryCode && countrySelect) {
            countrySelect.value = p.countryCode;
            
            if (/^(TR|TUR)$/i.test(p.countryCode)) {
                document.getElementById('provinceSelect').style.display = '';
                document.getElementById('provinceText').style.display = 'none';
                
                await this.loadProvinces(p.countryCode);
                
                if (p.province) {
                    const provinceSelect = document.getElementById('provinceSelect');
                    let found = false;
                    for (let i = 0; i < provinceSelect.options.length; i++) {
                        if (provinceSelect.options[i].text === p.province) {
                            provinceSelect.selectedIndex = i;
                            found = true;
                            // 🔥 YENİ: İli bulduysak ilçelerini de çekelim
                            await this.loadDistricts(provinceSelect.value);
                            break;
                        }
                    }
                    if (!found) provinceSelect.value = p.province;
                }

                // 🔥 YENİ: Kayıtlı İlçeyi Seçili Hale Getirme
                if (p.district) {
                    const districtSelect = document.getElementById('districtSelect');
                    if (districtSelect && districtSelect.style.display !== 'none') {
                        districtSelect.value = p.district;
                    } else if (document.getElementById('districtText')) {
                        document.getElementById('districtText').value = p.district;
                    }
                }
            } else {
                document.getElementById('provinceSelect').style.display = 'none';
                document.getElementById('provinceText').style.display = '';
                document.getElementById('provinceText').value = p.province || '';
                
                // 🔥 YENİ: Yabancı adresler için ilçe ayarı
                document.getElementById('districtSelect').style.display = 'none';
                if(document.getElementById('districtText')) {
                    document.getElementById('districtText').style.display = '';
                    document.getElementById('districtText').value = p.district || '';
                }
            }
        }

        // YENİ ŞEMA UYUMU: p.documents artık person_documents tablosundan doğru isimlerle geliyor
        // documentType bilgisini arayüzdeki type ile eşliyoruz
        if (p.documents) {
            this.documents = p.documents.map(doc => ({
                ...doc,
                type: doc.documentType,
                proxyParty: doc.authorizedParty || doc.proxyParty || ''
            }));
        } else {
            this.documents = [];
        }
        
        this.renderDocuments();

        const related = await this.dataManager.getRelatedPersons(id);
        this.relatedLoaded = related;
        this.renderRelatedList();
    }

    resetForm() {
        const form = document.getElementById('personForm');
        if (form) form.reset();
        const nationalitySelect = document.getElementById('personNationalityType');
        if (nationalitySelect) nationalitySelect.value = 'domestic';
        const managerHint = document.getElementById('portfolio-manager-nationality-hint');
        if (managerHint) managerHint.textContent = '';
        this.applyPersonIdentityUi();
        
        this.documents = [];
        this.docsToDelete = []; 
        this.relatedDraft = [];
        this.relatedLoaded = [];
        this.relatedToDelete = [];
        
        const relatedSection = document.getElementById('relatedSection');
        if (relatedSection) relatedSection.style.display = 'none';
        
        const docList = document.getElementById('docListContainer');
        if (docList) docList.innerHTML = '';
        
        const relatedList = document.getElementById('relatedListContainer');
        if (relatedList) relatedList.innerHTML = '';

        const customDescInput = document.getElementById('docCustomDescription');
        if (customDescInput) customDescInput.value = '';
        const customDescGroup = document.getElementById('docCustomDescGroup');
        if (customDescGroup) customDescGroup.style.display = 'none';

        // 👇 EKLENEN KISIM: İlgili kişi formunun UI durumu da sıfırlanmalı
        this.resetRelatedForm();
    }

    addPhoneListeners(id) {
        const el = document.getElementById(id);
        if (!el) return;

        el.onfocus = () => {
            if (!el.value && this.getNationalityType() === 'domestic') el.value = '+90 ';
        };
        el.oninput = (e) => {
            if (this.getNationalityType() === 'foreign') {
                // Yabancı kişi/ilgili telefonlarında uluslararası formatı serbest bırak.
                e.target.value = e.target.value.replace(/[^0-9+()\-\s]/g, '').slice(0, 30);
                return;
            }

            let v = e.target.value.replace(/\D/g, '');
            if (v.startsWith('90')) v = v.slice(2);
            v = v.slice(0, 10);
            let res = '+90 ';
            if(v.length > 0) res += v.substring(0,3);
            if(v.length > 3) res += ' ' + v.substring(3,6);
            if(v.length > 6) res += ' ' + v.substring(6,8);
            if(v.length > 8) res += ' ' + v.substring(8,10);
            e.target.value = res.trim();
        };
    }

    async saveRelatedToDb(personId) {
        const res = await personService.saveRelatedPersons(personId, this.relatedDraft, this.relatedLoaded, this.relatedToDelete);
        if (!res.success) throw new Error("İlgili kişiler kaydedilemedi: " + res.error);
        
        this.relatedDraft = [];
        this.relatedToDelete = [];
    }
}

window.personModalManager = new PersonModalManager();