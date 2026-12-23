/**
 * public/js/monitoring/infringement-analysis.js
 * IPGATE - İhlal Analizi, Taklit Ürün İstihbaratı ve Müvekkil Raporlama Modülü (v1)
 */

import { supabase } from '../../supabase-config.js';
import { showNotification } from '../../utils.js';

const PLATFORM_OPTIONS = [
    { key: 'trendyol', label: 'Trendyol', defaultChecked: true },
    { key: 'hepsiburada', label: 'Hepsiburada', defaultChecked: true },
    { key: 'n11', label: 'N11', defaultChecked: true },
    { key: 'amazon', label: 'Amazon.com.tr', defaultChecked: true },
    { key: 'pazarama', label: 'Pazarama', defaultChecked: true },
    { key: 'pttavm', label: 'PttAVM', defaultChecked: true },
    { key: 'ciceksepeti', label: 'Çiçeksepeti', defaultChecked: true },
    { key: 'akakce_cimri', label: 'Akakçe & Cimri (Tüm E-Ticaret)', defaultChecked: true },
    { key: 'independent_web', label: 'Bağımsız E-Ticaret Siteleri', defaultChecked: true },
    { key: 'sahibinden', label: 'Sahibinden.com', defaultChecked: true },
    { key: 'dolap_gardrops', label: '2. El (Dolap / Gardrops / Letgo) — Opsiyonel', defaultChecked: false },
    { key: 'instagram', label: 'Instagram Açık Profiller — Opsiyonel', defaultChecked: false }
];

const CATEGORY_LABELS = {
    counterfeit_suspect: 'Taklit / Sahte Ürün Şüphesi',
    unauthorized_logo_oem: 'Yetkisiz Logo / Sahte OEM İddiası',
    domain_store_impersonation: 'Ticaret Unvanı / Alan Adı / Mağaza İhlali',
    compatibility_claim: 'Uyumluluk Beyanı (SMK m.7/3-c Kontrolü)',
    parallel_import_gray: 'Paralel İthalat / Gri Pazar'
};

const STATUS_META = {
    pending_review: { label: 'İnceleniyor', badge: 'badge-warning text-dark' },
    confirmed_infringement: { label: 'İhlal Onaylandı (Raporda)', badge: 'badge-danger' },
    takedown_requested: { label: 'Kaldırma Talep Edildi', badge: 'badge-info text-white' },
    removed: { label: 'Yayından Kaldırıldı', badge: 'badge-success' },
    legal_action: { label: 'Hukuki İşlem / Dava', badge: 'badge-dark' },
    whitelisted_safe: { label: 'Yetkili Satıcı / Güvenli', badge: 'badge-light border text-success' },
    dismissed: { label: 'İlgisiz / Yoksayıldı', badge: 'badge-secondary' }
};

const REPORT_INCLUDED_STATUSES = new Set([
    'confirmed_infringement',
    'takedown_requested',
    'removed',
    'legal_action'
]);

const escapeHtml = (val) => String(val ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
}[c]));

const sanitizeFileName = (name) => String(name || 'Marka')
    .replace(/[\\/:*?"<>|]+/g, '_')
    .replace(/\s+/g, '_')
    .slice(0, 80);

const parseCsvInput = (str) => String(str || '')
    .split(/[,;\n]+/)
    .map((s) => s.trim())
    .filter(Boolean);

const formatPriceTR = (num, cur = 'TRY') => {
    const val = Number(num);
    if (!Number.isFinite(val) || val <= 0) return '-';
    return `${new Intl.NumberFormat('tr-TR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(val)} ${cur || 'TRY'}`;
};

const formatDateTimeTR = (iso) => {
    if (!iso) return 'Henüz taranmadı';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '-';
    return new Intl.DateTimeFormat('tr-TR', { dateStyle: 'short', timeStyle: 'short' }).format(d);
};

const foldTR = (val) => String(val ?? '')
    .toLocaleLowerCase('tr-TR')
    .replace(/ğ/g, 'g')
    .replace(/ü/g, 'u')
    .replace(/ş/g, 's')
    .replace(/ı/g, 'i')
    .replace(/i̇/g, 'i')
    .replace(/ö/g, 'o')
    .replace(/ç/g, 'c')
    .replace(/\s+/g, ' ')
    .trim();

const compactAlphaNum = (val) => foldTR(val).replace(/[^a-z0-9]/g, '');

const SHARED_PLATFORM_HOSTS = [
    'facebook.com', 'fb.com', 'linkedin.com', 'instagram.com', 'youtube.com',
    'twitter.com', 'x.com', 'tiktok.com', 'pinterest.com',
    'trendyol.com', 'hepsiburada.com', 'n11.com', 'sahibinden.com',
    'amazon.com.tr', 'amazon.com', 'dolap.com', 'gardrops.com', 'letgo.com',
    'akakce.com', 'cimri.com', 'pazarama.com', 'pttavm.com', 'ciceksepeti.com'
];

const isBareSharedPlatformToken = (foldedVal) => {
    if (!foldedVal) return false;
    const clean = foldedVal.replace(/^https?:\/\/(?:[a-z0-9-]+\.)?/, '').replace(/\/+$/, '').trim();
    const bareNames = new Set([
        'facebook', 'linkedin', 'instagram', 'youtube', 'twitter', 'tiktok',
        'trendyol', 'hepsiburada', 'n11', 'sahibinden', 'amazon', 'dolap',
        'gardrops', 'letgo', 'akakce', 'cimri', 'pazarama', 'pttavm', 'ciceksepeti'
    ]);
    if (bareNames.has(clean)) return true;
    return SHARED_PLATFORM_HOSTS.some((h) => clean === h);
};

// URL üzerinden Facebook/LinkedIn/Instagram/Pazaryeri hesap uzantısını veya bağımsız domain bilgisini çıkarır
// Örn: https://tr-tr.facebook.com/mesaholding/posts/123 -> "facebook.com/mesaholding"
// Örn: https://www.linkedin.com/company/mesa-mesken/posts -> "linkedin.com/company/mesa-mesken"
// Örn: https://www.linkedin.com/posts/mesa-holding_proje-activity-123 -> "linkedin.com/in/mesa-holding" (veya kaynak slug: "linkedin.com/.../mesa-holding")
const extractSourceChannelIdentifier = (rawUrl) => {
    if (!rawUrl) return { host: '', channelPath: '', shortUrl: '', isSharedPlatform: false };
    try {
        const u = new URL(rawUrl);
        let host = u.hostname.toLowerCase().replace(/^(?:www|m|mobile|web|tr-tr|tr|en-gb)\./i, '');
        if (host === 'fb.com') host = 'facebook.com';

        const decodedPath = (() => {
            try { return decodeURIComponent(u.pathname); }
            catch (_) { return u.pathname; }
        })();
        const segs = decodedPath.split('/').map((s) => s.trim()).filter(Boolean);
        const isShared = SHARED_PLATFORM_HOSTS.some((m) => host === m || (host.endsWith(`.${m}`) && !host.endsWith('.sahibinden.com')));

        let channelPath = '';

        if (host === 'facebook.com' || host.endsWith('.facebook.com')) {
            host = 'facebook.com';
            const genericFirst = new Set(['watch', 'reel', 'reels', 'share', 'sharer', 'photo', 'photo.php', 'permalink.php', 'story.php', 'events', 'marketplace', 'hashtag', 'login']);
            if (segs[0] === 'profile.php' && u.searchParams.get('id')) {
                channelPath = `facebook.com/profile.php?id=${u.searchParams.get('id')}`;
            } else if (segs[0] === 'groups' && segs[1]) {
                channelPath = `facebook.com/groups/${segs[1]}`;
            } else if (segs[0] === 'pages' && segs[1]) {
                channelPath = segs[2] && /^\d+$/.test(segs[2])
                    ? `facebook.com/pages/${segs[1]}/${segs[2]}`
                    : `facebook.com/pages/${segs[1]}`;
            } else if (segs[0] === 'people' && segs[1]) {
                channelPath = `facebook.com/people/${segs[1]}`;
            } else if (segs[0] && !genericFirst.has(segs[0].toLowerCase())) {
                channelPath = `facebook.com/${segs[0]}`;
            }
        } else if (host === 'linkedin.com' || host.endsWith('.linkedin.com')) {
            host = 'linkedin.com';
            if (['company', 'in', 'school', 'showcase'].includes((segs[0] || '').toLowerCase()) && segs[1]) {
                channelPath = `linkedin.com/${segs[0].toLowerCase()}/${segs[1]}`;
            } else if ((segs[0] || '').toLowerCase() === 'posts' && segs[1]) {
                // LinkedIn post URL formatı: /posts/hesap-adi_baslik-activity-12345
                const actorSlug = segs[1].split('_')[0];
                if (actorSlug && actorSlug.length >= 2) {
                    channelPath = `linkedin.com/${actorSlug}`;
                }
            }
        } else if (host === 'instagram.com' || host.endsWith('.instagram.com')) {
            host = 'instagram.com';
            const igGeneric = new Set(['p', 'reel', 'reels', 'tv', 'explore', 'stories', 'accounts']);
            if (segs[0] && !igGeneric.has(segs[0].toLowerCase())) {
                channelPath = `instagram.com/${segs[0]}`;
            }
        } else if ((host === 'x.com' || host === 'twitter.com') && segs[0] && !['i', 'search', 'hashtag', 'intent', 'explore'].includes(segs[0].toLowerCase())) {
            channelPath = `${host}/${segs[0]}`;
        } else if (host === 'youtube.com' || host.endsWith('.youtube.com')) {
            host = 'youtube.com';
            if (segs[0]?.startsWith('@')) channelPath = `youtube.com/${segs[0]}`;
            else if (['c', 'channel', 'user'].includes((segs[0] || '').toLowerCase()) && segs[1]) {
                channelPath = `youtube.com/${segs[0]}/${segs[1]}`;
            }
        } else if (host === 'trendyol.com' && (segs[0] === 'magaza' || segs[0] === 'sr') && segs[1] && segs[0] === 'magaza') {
            channelPath = `trendyol.com/magaza/${segs[1]}`;
        } else if (host === 'hepsiburada.com' && segs[0] === 'magaza' && segs[1]) {
            channelPath = `hepsiburada.com/magaza/${segs[1]}`;
        } else if (host === 'n11.com' && segs[0] === 'magaza' && segs[1]) {
            channelPath = `n11.com/magaza/${segs[1]}`;
        } else if (host.endsWith('.sahibinden.com') && host !== 'sahibinden.com') {
            channelPath = host;
        } else if (!isShared) {
            channelPath = host;
        }

        const rawShort = `${host}${segs.length ? '/' + segs.slice(0, 2).join('/') : ''}`;
        const shortUrl = rawShort.length > 56 ? rawShort.slice(0, 53) + '...' : rawShort;

        return { host, channelPath, shortUrl, isSharedPlatform: isShared };
    } catch (_) {
        return { host: '', channelPath: '', shortUrl: '', isSharedPlatform: false };
    }
};

// DİKKAT: cleanWhitelistToken ARTIK `/company/mesa` veya `/mesaholding` path uzantısını SİLMEZ!
// Böylece "facebook.com/mesaholding" veya "linkedin.com/company/mesa" yazıldığında tüm Facebook/LinkedIn değil SADECE o hesap beyaz listeye alınır!
const cleanWhitelistToken = (raw) => {
    let s = foldTR(raw);
    if (!s) return { folded: '', compact: '', isBarePlatform: false, hasPath: false };
    s = s
        .replace(/^https?:\/\//, '')
        .replace(/^(?:www|m|mobile|web|tr-tr|tr|en-gb)\./, '')
        .replace(/[?#].*$/, '')
        .replace(/\/+$/, '')
        .trim();
    if (s.startsWith('fb.com/')) s = 'facebook.com/' + s.slice(7);

    const isBarePlatform = isBareSharedPlatformToken(s);
    const hasPath = s.includes('/');
    return {
        folded: s,
        compact: s.replace(/[^a-z0-9]/g, ''),
        isBarePlatform,
        hasPath
    };
};

const isFindingMatchingWhitelist = (finding, whitelistedSellers = []) => {
    if (!finding || !Array.isArray(whitelistedSellers) || whitelistedSellers.length === 0) return false;

    const sellerFold = foldTR(finding.seller_name);
    const sellerCompact = compactAlphaNum(finding.seller_name);
    const legalFold = foldTR(finding.seller_legal_title);
    const legalCompact = compactAlphaNum(finding.seller_legal_title);
    const storeUrlClean = cleanWhitelistToken(finding.seller_store_url || '').folded;
    const listingUrlClean = cleanWhitelistToken(finding.listing_url || '').folded;
    const titleFold = foldTR(finding.listing_title);

    const srcInfo = extractSourceChannelIdentifier(finding.listing_url || '');
    const channelFold = foldTR(srcInfo.channelPath);
    const hostFold = foldTR(srcInfo.host);

    for (const rawWhite of whitelistedSellers) {
        const { folded: wFold, compact: wCompact, isBarePlatform, hasPath } = cleanWhitelistToken(rawWhite);
        if (!wFold || wFold.length < 2) continue;

        // GÜVENLİK KİLİDİ: Yanlışlıkla tek başına "facebook.com", "linkedin.com", "trendyol.com", "instagram" vb. yazılırsa
        // o platformdaki tüm sonuçları körü körüne gizleme!
        if (isBarePlatform) continue;

        // Eğer beyaz liste kaydı bir hesap yolu içeriyorsa (örn: "facebook.com/mesaholding" veya "linkedin.com/company/mesa")
        if (hasPath) {
            if (listingUrlClean && (listingUrlClean === wFold || listingUrlClean.startsWith(wFold + '/') || listingUrlClean.includes(wFold))) return true;
            if (storeUrlClean && (storeUrlClean === wFold || storeUrlClean.startsWith(wFold + '/') || storeUrlClean.includes(wFold))) return true;
            if (channelFold && (channelFold === wFold || channelFold.startsWith(wFold + '/'))) return true;
            if (sellerFold && sellerFold === wFold) return true;
            continue;
        }

        // 1) Mağaza / Satıcı adı veya Ticaret Unvanı eşleşmesi
        if (sellerFold && !isBareSharedPlatformToken(sellerFold) && sellerFold.includes(wFold)) return true;
        if (legalFold && legalFold.includes(wFold)) return true;
        if (wCompact.length >= 3 && sellerCompact && !isBareSharedPlatformToken(sellerFold) && sellerCompact.includes(wCompact)) return true;
        if (wCompact.length >= 3 && legalCompact && legalCompact.includes(wCompact)) return true;

        // 2) Bağımsız Domain veya Mağaza/Hesap Slug eşleşmesi
        if (channelFold && channelFold.includes(wFold)) return true;
        if (!srcInfo.isSharedPlatform && hostFold && hostFold.includes(wFold)) return true;
        if (storeUrlClean && storeUrlClean.includes(wFold)) return true;
        if (!srcInfo.isSharedPlatform && listingUrlClean && listingUrlClean.includes(wFold)) return true;

        // Paylaşımlı platformda (Facebook/LinkedIn/Trendyol vb.) URL'nin sadece PATH kısmında eşleşme varsa (host'ta değil!) kabul et
        if (srcInfo.isSharedPlatform && wFold.length >= 4 && listingUrlClean.includes('/')) {
            const pathOnly = listingUrlClean.slice(listingUrlClean.indexOf('/') + 1);
            if (pathOnly && (pathOnly.includes(wFold) || (wCompact.length >= 4 && pathOnly.replace(/[^a-z0-9]/g, '').includes(wCompact)))) {
                return true;
            }
        }

        // 3) Başlıkta özgün satıcı/hesap adı eşleşmesi (platform adlarını hariç tut)
        if (wFold.length >= 4 && !wFold.includes('.') && titleFold) {
            const escaped = wFold.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            const wordBoundaryRegex = new RegExp(`(^|[^a-z0-9])${escaped}([^a-z0-9]|$)`, 'i');
            if (wordBoundaryRegex.test(titleFold)) {
                return true;
            }
        }
    }

    return false;
};

const normalizeSellerKey = (sellerName, url) => {
    const clean = String(sellerName || '').toLocaleLowerCase('tr-TR').replace(/\s+/g, ' ').trim();
    if (clean && clean !== '-' && !isBareSharedPlatformToken(foldTR(clean))) return clean;
    const src = extractSourceChannelIdentifier(url);
    if (src.channelPath) return src.channelPath.toLowerCase();
    return '';
};

const downloadBlob = (blob, fileName) => {
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    setTimeout(() => {
        a.remove();
        URL.revokeObjectURL(url);
    }, 2500);
};

const scriptPromises = new Map();
const loadExternalScript = (src, isPresent) => {
    if (isPresent()) return Promise.resolve();
    if (scriptPromises.has(src)) return scriptPromises.get(src);

    const p = new Promise((resolve, reject) => {
        const existing = document.querySelector(`script[src="${src}"]`);
        if (existing) {
            if (isPresent()) { resolve(); return; }
            existing.remove();
        }
        const s = document.createElement('script');
        s.src = src;
        s.async = true;
        s.onload = () => isPresent() ? resolve() : reject(new Error(`Kütüphane başlatılamadı: ${src}`));
        s.onerror = () => {
            s.remove();
            scriptPromises.delete(src);
            reject(new Error(`Kütüphane yüklenemedi: ${src}`));
        };
        document.head.appendChild(s);
    });
    scriptPromises.set(src, p);
    return p;
};

class InfringementAnalysisController {
    constructor() {
        this.profiles = [];
        this.clientsMap = new Map();
        this.activeProfile = null;
        this.findings = [];
        this.sellerCounts = new Map();

        this.kpiQuickMode = 'all'; // all | high_critical | pending_review | report_included | repeat_sellers
        this.modalEvidenceFiles = [];
        this._logoCache = null;

        this.portfolioSearchTimer = null;
        this.clientSearchTimer = null;

        this.init();
    }

    async init() {
        this._renderPlatformCheckboxes();
        this._bindEvents();
        await this.loadProfiles();
    }

    _notify(msg, type = 'info') {
        if (typeof showNotification === 'function') showNotification(msg, type);
        else alert(msg);
    }

    _renderPlatformCheckboxes(selectedList = null) {
        const container = document.getElementById('profPlatformsContainer');
        if (!container) return;
        const defaultKeys = PLATFORM_OPTIONS.filter((p) => p.defaultChecked !== false).map((p) => p.key);
        const activeSet = new Set(selectedList || defaultKeys);
        container.innerHTML = PLATFORM_OPTIONS.map((p) => `
            <div class="col-sm-6 col-md-4 col-lg-3 mb-2">
                <div class="custom-control custom-checkbox">
                    <input type="checkbox" class="custom-control-input prof-platform-chk" id="plt_${p.key}" value="${p.key}" ${activeSet.has(p.key) ? 'checked' : ''}>
                    <label class="custom-control-label small font-weight-bold" for="plt_${p.key}">${escapeHtml(p.label)}</label>
                </div>
            </div>
        `).join('');
    }

    _bindEvents() {
        document.getElementById('btnOpenGuideModal')?.addEventListener('click', () => window.$('#guideModal').modal('show'));
        document.getElementById('btnNewProfile')?.addEventListener('click', () => this.openProfileModal(null));
        document.getElementById('btnEmptyCreateProfile')?.addEventListener('click', () => this.openProfileModal(null));
        document.getElementById('btnEditProfile')?.addEventListener('click', () => {
            if (this.activeProfile) this.openProfileModal(this.activeProfile);
        });

        document.getElementById('profileSelector')?.addEventListener('change', (e) => {
            this.selectProfile(e.target.value);
        });

        document.getElementById('profSectorMode')?.addEventListener('change', (e) => {
            if (!document.getElementById('profId')?.value && e.target.value === 'corporate_service') {
                this._renderPlatformCheckboxes(['independent_web', 'sahibinden']);
            }
        });
        document.getElementById('btnSaveProfile')?.addEventListener('click', () => this.saveProfile());
        document.getElementById('btnDeleteProfile')?.addEventListener('click', () => this.deleteProfile());

        document.getElementById('btnAddProductRule')?.addEventListener('click', () => {
            this._appendProductRuleRow({ group_name: '', keywords: '', min_price: '', always_high_risk: false });
        });

        document.getElementById('btnLoadAutoRulesTemplate')?.addEventListener('click', () => {
            document.getElementById('profSectorMode').value = 'multi_part';
            const sampleRules = [
                { group_name: 'Logo / Amblem / Jant Kapağı', keywords: 'logo, amblem, jant kapağı, jant göbeği, panjur logosu, arma', min_price: 0, always_high_risk: true },
                { group_name: 'Far & Aydınlatma Grubu', keywords: 'far, stop lambası, gündüz ledi, sis farı', min_price: 9500, always_high_risk: false },
                { group_name: 'Periyodik Bakım & Filtre', keywords: 'hava filtresi, polen filtresi, yağ filtresi, balata', min_price: 550, always_high_risk: false },
                { group_name: 'Kaporta & Tampon Aksamı', keywords: 'ön tampon, arka tampon, panjur, çamurluk, ayna', min_price: 6500, always_high_risk: false }
            ];
            document.getElementById('profRulesTbody').innerHTML = '';
            sampleRules.forEach((r) => this._appendProductRuleRow(r));
            const ctxEl = document.getElementById('profContextKeywords');
            if (!ctxEl.value.trim()) ctxEl.value = 'yedek parça, otomotiv, tiggo, omoda, filtre, tampon, far';
            const negEl = document.getElementById('profNegativeKeywords');
            if (!negEl.value.trim()) negEl.value = 'parfüm, dudak, ruj, kiraz, reçel, klavye, switch, çikolata';
        });

        document.getElementById('profRulesTbody')?.addEventListener('click', (e) => {
            const delBtn = e.target.closest('.btn-remove-rule-row');
            if (delBtn) delBtn.closest('tr')?.remove();
        });

        // Portföy Marka Arama + Menşe Filtresi
        const portInput = document.getElementById('profPortfolioSearch');
        const portResults = document.getElementById('profPortfolioResults');
        const originFilterEl = document.getElementById('profOriginFilter');
        portInput?.addEventListener('input', () => {
            clearTimeout(this.portfolioSearchTimer);
            const term = portInput.value.trim();
            if (term.length < 2) { portResults.style.display = 'none'; return; }
            this.portfolioSearchTimer = setTimeout(() => this._searchPortfolioMarks(term), 300);
        });
        originFilterEl?.addEventListener('change', () => {
            const term = portInput?.value.trim() || '';
            if (term.length >= 2) this._searchPortfolioMarks(term);
        });

        // Doğrudan Ana Ekran Hızlı Kriter Düzenleme & Yeniden Tarama Butonları
        document.getElementById('btnOpenFullProfileFromInline')?.addEventListener('click', () => {
            if (this.activeProfile) this.openProfileModal(this.activeProfile);
        });
        document.getElementById('btnSaveInlineCriteria')?.addEventListener('click', () => this.saveInlineCriteria(false));
        document.getElementById('btnSaveAndRescanInline')?.addEventListener('click', () => this.saveInlineCriteria(true));
        portResults?.addEventListener('click', (e) => {
            const btn = e.target.closest('button[data-ip-id]');
            if (!btn) return;
            document.getElementById('profIpRecordId').value = btn.dataset.ipId;
            document.getElementById('profBrandName').value = btn.dataset.brandName || '';
            document.getElementById('profAppNo').value = btn.dataset.appNo || '';
            document.getElementById('profBrandImg').value = btn.dataset.imgUrl || '';
            document.getElementById('profClasses').value = btn.dataset.classes || '';
            if (btn.dataset.clientId) {
                document.getElementById('profClientId').value = btn.dataset.clientId;
                document.getElementById('profClientSearch').value = btn.dataset.clientName || '';
            }
            portInput.value = `${btn.dataset.brandName} (${btn.dataset.appNo || '-'})`;
            portResults.style.display = 'none';
        });

        // Müvekkil Arama
        const cliInput = document.getElementById('profClientSearch');
        const cliResults = document.getElementById('profClientResults');
        cliInput?.addEventListener('input', () => {
            clearTimeout(this.clientSearchTimer);
            const term = cliInput.value.trim();
            if (term.length < 2) { cliResults.style.display = 'none'; return; }
            this.clientSearchTimer = setTimeout(() => this._searchClients(term), 300);
        });
        cliResults?.addEventListener('click', (e) => {
            const btn = e.target.closest('button[data-person-id]');
            if (!btn) return;
            document.getElementById('profClientId').value = btn.dataset.personId;
            cliInput.value = btn.dataset.personName;
            cliResults.style.display = 'none';
        });

        document.addEventListener('click', (e) => {
            if (portResults && !portResults.contains(e.target) && e.target !== portInput) portResults.style.display = 'none';
            if (cliResults && !cliResults.contains(e.target) && e.target !== cliInput) cliResults.style.display = 'none';
        });

        // Tarama Modalı
        document.getElementById('btnOpenScanModal')?.addEventListener('click', () => {
            document.getElementById('scanCustomQueryInput').value = '';
            document.getElementById('scanProgressBox').style.display = 'none';
            window.$('#scanLaunchModal').modal('show');
        });
        document.getElementById('btnConfirmStartScan')?.addEventListener('click', () => this.runAutoScan());

        // Manuel Bulgu & Tablo Etkileşimleri
        document.getElementById('btnAddManualFinding')?.addEventListener('click', () => this.openFindingModal(null));
        document.getElementById('btnSaveFinding')?.addEventListener('click', () => this.saveFindingFromModal());
        document.getElementById('btnDeleteFinding')?.addEventListener('click', () => this.deleteFindingFromModal());

        document.getElementById('fdUrl')?.addEventListener('input', (e) => {
            const v = e.target.value.trim();
            const btn = document.getElementById('fdOpenUrlBtn');
            if (btn) btn.href = v.startsWith('http') ? v : '#';
        });

        // Dosya yükleme ve Ctrl+V Panodan Ekran Görüntüsü Yapıştırma
        document.getElementById('fdEvidenceFileInput')?.addEventListener('change', async (e) => {
            const files = Array.from(e.target.files || []);
            if (files.length) await this._uploadEvidenceFiles(files);
            e.target.value = '';
        });

        document.addEventListener('paste', async (e) => {
            const modalOpen = document.getElementById('findingDetailModal')?.classList.contains('show');
            if (!modalOpen || !this.activeProfile) return;
            const items = Array.from(e.clipboardData?.items || []);
            const imageFiles = items
                .filter((it) => it.type.startsWith('image/'))
                .map((it) => {
                    const blob = it.getAsFile();
                    if (!blob) return null;
                    const ext = blob.type.split('/')[1] || 'png';
                    return new File([blob], `ekran_goruntusu_${Date.now()}.${ext}`, { type: blob.type });
                })
                .filter(Boolean);
            if (imageFiles.length > 0) {
                e.preventDefault();
                await this._uploadEvidenceFiles(imageFiles);
            }
        });

        document.getElementById('fdEvidenceList')?.addEventListener('click', (e) => {
            const rm = e.target.closest('button[data-rm-evidence]');
            if (!rm) return;
            const idx = Number(rm.dataset.rmEvidence);
            this.modalEvidenceFiles.splice(idx, 1);
            this._renderModalEvidenceList();
        });

        // KPI Kartları ve Filtreler
        document.querySelectorAll('.kpi-card').forEach((card) => {
            card.addEventListener('click', () => {
                document.querySelectorAll('.kpi-card').forEach((c) => c.classList.remove('active-kpi'));
                card.classList.add('active-kpi');
                this.kpiQuickMode = card.dataset.kpiFilter || 'all';
                this.renderFindingsTable();
            });
        });

        ['fltSearch', 'fltRisk', 'fltCategory', 'fltPlatform', 'fltStatus'].forEach((id) => {
            const el = document.getElementById(id);
            el?.addEventListener(id === 'fltSearch' ? 'input' : 'change', () => this.renderFindingsTable());
        });

        // Tablo Hızlı Aksiyonları
        document.getElementById('findingsTbody')?.addEventListener('click', async (e) => {
            const btn = e.target.closest('button[data-action]');
            if (!btn) return;
            const findingId = btn.dataset.id;
            const action = btn.dataset.action;
            const finding = this.findings.find((f) => f.id === findingId);
            if (!finding) return;

            if (action === 'detail') {
                this.openFindingModal(finding);
            } else if (action === 'confirm') {
                await this._quickUpdateStatus(finding, 'confirmed_infringement');
            } else if (action === 'dismiss') {
                await this._quickUpdateStatus(finding, 'dismissed');
            } else if (action === 'whitelist') {
                await this._addSellerToWhitelist(finding);
            }
        });

        // Onaysız / Eski Bulguları Tek Tıkla Temizle
        document.getElementById('btnClearPendingFindings')?.addEventListener('click', () => this.clearUnconfirmedFindings());

        // Rapor Çıktıları
        document.getElementById('btnExportInfringementExcel')?.addEventListener('click', () => this.exportExcel());
        document.getElementById('btnExportInfringementPDF')?.addEventListener('click', () => this.exportClientReportPDF());
    }

    // ==================== PROFİL YÖNETİMİ ====================

    async loadProfiles(selectIdAfter = null) {
        try {
            const { data, error } = await supabase
                .from('brand_protection_profiles')
                .select('*')
                .order('created_at', { ascending: false });

            if (error) {
                if (error.message?.includes('does not exist')) {
                    this._notify('Lütfen önce Supabase SQL Editor üzerinden brand_infringement_setup.sql kurulum betiğini çalıştırın.', 'error');
                }
                throw error;
            }

            this.profiles = data || [];

            const clientIds = [...new Set(this.profiles.map((p) => p.client_id).filter(Boolean))];
            if (clientIds.length > 0) {
                const { data: pData } = await supabase.from('persons').select('id, name, tax_no, tckn, address').in('id', clientIds);
                (pData || []).forEach((p) => this.clientsMap.set(String(p.id), p));
            }

            const selector = document.getElementById('profileSelector');
            if (this.profiles.length === 0) {
                selector.innerHTML = '<option value="">Henüz profil oluşturulmadı...</option>';
                document.getElementById('emptyStateCard').style.display = 'block';
                document.getElementById('activeProfileBanner').style.display = 'none';
                document.getElementById('inlineCriteriaPanel').style.display = 'none';
                document.getElementById('kpiRow').style.display = 'none';
                document.getElementById('findingsMainCard').style.display = 'none';
                this._setToolbarEnabled(false);
                return;
            }

            document.getElementById('emptyStateCard').style.display = 'none';
            selector.innerHTML = this.profiles.map((p) => {
                const clientName = p.client_id ? (this.clientsMap.get(String(p.client_id))?.name || '') : '';
                return `<option value="${escapeHtml(p.id)}">${escapeHtml(p.brand_name)}${clientName ? ` — ${escapeHtml(clientName)}` : ''}</option>`;
            }).join('');

            const targetId = selectIdAfter && this.profiles.some((p) => p.id === selectIdAfter)
                ? selectIdAfter
                : this.profiles[0].id;
            selector.value = targetId;
            await this.selectProfile(targetId);
        } catch (err) {
            console.error('[InfringementAnalysis] Profiller yüklenemedi:', err);
        }
    }

    _setToolbarEnabled(enabled) {
        ['btnEditProfile', 'btnOpenScanModal', 'btnAddManualFinding', 'btnExportInfringementExcel', 'btnExportInfringementPDF'].forEach((id) => {
            const btn = document.getElementById(id);
            if (btn) btn.disabled = !enabled;
        });
    }

    async selectProfile(profileId) {
        const prof = this.profiles.find((p) => p.id === profileId);
        if (!prof) return;
        this.activeProfile = prof;
        this._setToolbarEnabled(true);
        this._renderProfileBanner(prof);
        this._populateInlineCriteria(prof);
        document.getElementById('kpiRow').style.display = 'flex';
        document.getElementById('findingsMainCard').style.display = 'block';
        await this.loadFindings();
    }

    _populateInlineCriteria(prof) {
        const panel = document.getElementById('inlineCriteriaPanel');
        if (!panel) return;
        document.getElementById('inlBrandName').value = prof.brand_name || '';
        document.getElementById('inlSectorMode').value = prof.sector_mode || 'general';
        document.getElementById('inlMinPrice').value = prof.base_min_price || '';
        document.getElementById('inlContextKws').value = (prof.context_keywords || []).join(', ');
        document.getElementById('inlNegativeKws').value = (prof.negative_keywords || []).join(', ');
        document.getElementById('inlWhitelist').value = (prof.whitelisted_sellers || []).join(', ');
        const plats = Array.isArray(prof.target_platforms) ? prof.target_platforms : [];
        const hasC2C = plats.includes('dolap_gardrops') || plats.includes('instagram');
        const c2cChk = document.getElementById('inlExcludeC2C');
        if (c2cChk) c2cChk.checked = !hasC2C;
        panel.style.display = 'block';
    }

    async saveInlineCriteria(triggerScanAfter = false) {
        if (!this.activeProfile) return;
        const brandName = document.getElementById('inlBrandName').value.trim();
        if (!brandName) {
            alert('Marka adı boş bırakılamaz.');
            return;
        }
        const excludeC2C = document.getElementById('inlExcludeC2C')?.checked ?? true;
        let currentPlats = Array.isArray(this.activeProfile.target_platforms) && this.activeProfile.target_platforms.length > 0
            ? [...this.activeProfile.target_platforms]
            : PLATFORM_OPTIONS.filter((p) => p.defaultChecked !== false).map((p) => p.key);

        if (excludeC2C) {
            currentPlats = currentPlats.filter((k) => k !== 'dolap_gardrops' && k !== 'instagram');
            if (currentPlats.length === 0) {
                currentPlats = PLATFORM_OPTIONS.filter((p) => p.defaultChecked !== false).map((p) => p.key);
            }
        }

        const updates = {
            brand_name: brandName,
            sector_mode: document.getElementById('inlSectorMode').value,
            base_min_price: parseFloat(document.getElementById('inlMinPrice').value) || null,
            context_keywords: parseCsvInput(document.getElementById('inlContextKws').value),
            negative_keywords: parseCsvInput(document.getElementById('inlNegativeKws').value),
            whitelisted_sellers: parseCsvInput(document.getElementById('inlWhitelist').value),
            target_platforms: currentPlats
        };

        const btnSave = document.getElementById('btnSaveInlineCriteria');
        const btnScan = document.getElementById('btnSaveAndRescanInline');
        if (btnSave) btnSave.disabled = true;
        if (btnScan) btnScan.disabled = true;

        try {
            const { error } = await supabase
                .from('brand_protection_profiles')
                .update(updates)
                .eq('id', this.activeProfile.id);
            if (error) throw error;

            Object.assign(this.activeProfile, updates);
            this._renderProfileBanner(this.activeProfile);
            const autoWhitelistedCnt = await this._syncWhitelistToExistingFindings();
            this._recomputeSellerStatsAndKPIs();
            this.renderFindingsTable();
            this._notify(
                autoWhitelistedCnt > 0
                    ? `Kriterler güncellendi ve beyaz listedeki satıcılara ait ${autoWhitelistedCnt} mevcut sonuç listeden çıkarıldı.`
                    : 'Arama ve fiyat kriterleri güncellendi.',
                'success'
            );

            if (triggerScanAfter) {
                document.getElementById('scanCustomQueryInput').value = '';
                document.getElementById('scanProgressBox').style.display = 'none';
                window.$('#scanLaunchModal').modal('show');
                await this.runAutoScan();
            }
        } catch (err) {
            alert('Kriterler güncellenemedi: ' + err.message);
        } finally {
            if (btnSave) btnSave.disabled = false;
            if (btnScan) btnScan.disabled = false;
        }
    }

    _renderProfileBanner(prof) {
        const banner = document.getElementById('activeProfileBanner');
        if (!banner) return;
        const client = prof.client_id ? this.clientsMap.get(String(prof.client_id)) : null;
        const rulesCount = Array.isArray(prof.product_rules) ? prof.product_rules.length : 0;
        const whiteCount = Array.isArray(prof.whitelisted_sellers) ? prof.whitelisted_sellers.length : 0;
        const modeText = prof.sector_mode === 'corporate_service'
            ? 'Kurumsal / Hizmet & Firma Unvanı Modu'
            : (prof.sector_mode === 'multi_part'
                ? 'Çoklu Ürün / Yedek Parça Modu (SMK m.7/3-c)'
                : `E-Ticaret Ürün Modu${prof.base_min_price ? ` (Min: ${formatPriceTR(prof.base_min_price)})` : ''}`);

        const imgHtml = prof.brand_image_url
            ? `<img src="${escapeHtml(prof.brand_image_url)}" alt="Marka" style="width:46px;height:46px;object-fit:contain;background:#fff;border:1px solid #dce4f2;border-radius:8px;padding:3px;margin-right:14px;" onerror="this.style.display='none'">`
            : '';

        banner.innerHTML = `
            <div class="d-flex flex-wrap justify-content-between align-items-center" style="gap: 12px;">
                <div class="d-flex align-items-center">
                    ${imgHtml}
                    <div>
                        <div class="d-flex align-items-center flex-wrap" style="gap:8px;">
                            <span class="font-weight-bold text-dark" style="font-size:1.15em;">${escapeHtml(prof.brand_name)}</span>
                            ${prof.application_number ? `<span class="badge badge-light border">${escapeHtml(prof.application_number)}</span>` : ''}
                            ${prof.nice_classes ? `<span class="badge badge-light border">Sınıf: ${escapeHtml(prof.nice_classes)}</span>` : ''}
                            <span class="badge badge-primary">${escapeHtml(modeText)}</span>
                        </div>
                        <div class="small text-muted mt-1">
                            <strong>Müvekkil:</strong> ${escapeHtml(client?.name || 'Belirtilmedi')}
                            &nbsp;·&nbsp; <strong>Alt Parça/Ürün Kuralı:</strong> ${rulesCount} Adet
                            &nbsp;·&nbsp; <strong>Beyaz Liste (Yetkili Satıcı):</strong> ${whiteCount} Kayıt
                        </div>
                    </div>
                </div>
                <div class="text-right small text-muted">
                    <div><strong>Son Otomatik Tarama:</strong></div>
                    <div class="font-weight-bold text-dark">${escapeHtml(formatDateTimeTR(prof.last_scanned_at))}</div>
                </div>
            </div>
        `;
        banner.style.display = 'block';
    }

    async _searchPortfolioMarks(term) {
        const box = document.getElementById('profPortfolioResults');
        const originPref = document.getElementById('profOriginFilter')?.value || 'turkpatent';
        try {
            const escaped = term.replace(/[%_\\]/g, '\\$&');
            // DİKKAT: TÜRKPATENT (eski/migrasyon) kayıtlarında record_owner_type NULL olabildiği için
            // SQL'de .eq('record_owner_type', 'self') KULLANILMAZ; sadece third_party ve bülten kayıtları JS'de elenir!
            const { data, error } = await supabase
                .from('portfolio_list_view')
                .select('id, ip_type, origin, country_code, transaction_hierarchy, record_owner_type, portfolio_status, status, wipo_ir, brand_name, application_number, registration_number, brand_image_url, nice_classes, applicant_names, applicants_json')
                .or(`brand_name.ilike.%${escaped}%,application_number.ilike.%${escaped}%,registration_number.ilike.%${escaped}%`)
                .limit(80);

            if (error) throw error;

            const isTurkishOrigin = (r) => {
                const orig = String(r.origin || '').toUpperCase();
                const cc = String(r.country_code || '').toUpperCase();
                return orig.includes('TÜRKPATENT') || orig.includes('TURKPATENT') || orig === 'TR' || cc === 'TR' || (!orig && !r.wipo_ir);
            };

            let filtered = (data || []).filter((r) => {
                if (r.record_owner_type === 'third_party') return false;
                if (['third_party', 'published_in_bulletin', 'inactive', 'pasif'].includes(r.portfolio_status || r.status)) return false;
                if (r.ip_type && r.ip_type !== 'trademark') return false;
                // WIPO alt ülke çoğaltmalarını gizle, sadece ana markaları ve ulusal markaları göster
                if ((r.origin === 'WIPO' || r.origin === 'ARIPO') && r.transaction_hierarchy === 'child') return false;
                if (originPref === 'turkpatent') return isTurkishOrigin(r);
                if (originPref === 'foreign') return !isTurkishOrigin(r);
                return true;
            });

            // "Önce TÜRKPATENT" seçili olup hiç yerli kayıt bulunamazsa otomatik olarak tüm menşeleri göster
            if (filtered.length === 0 && originPref === 'turkpatent') {
                filtered = (data || []).filter((r) =>
                    r.record_owner_type !== 'third_party' &&
                    !['third_party', 'published_in_bulletin'].includes(r.portfolio_status || r.status) &&
                    !((r.origin === 'WIPO' || r.origin === 'ARIPO') && r.transaction_hierarchy === 'child')
                );
            }

            // Her zaman TÜRKPATENT kayıtlarını en üstte sırala
            filtered.sort((a, b) => {
                const aTR = isTurkishOrigin(a) ? 0 : 1;
                const bTR = isTurkishOrigin(b) ? 0 : 1;
                return aTR - bTR || String(a.brand_name || '').localeCompare(String(b.brand_name || ''), 'tr');
            });

            filtered = filtered.slice(0, 30);

            if (!filtered.length) {
                box.innerHTML = '<div class="p-2 text-muted small">Portföyde eşleşen marka bulunamadı. Marka adını aşağıya doğrudan yazabilirsiniz.</div>';
            } else {
                box.innerHTML = filtered.map((r) => {
                    let firstAppId = '';
                    let firstAppName = r.applicant_names || '';
                    try {
                        const apps = typeof r.applicants_json === 'string' ? JSON.parse(r.applicants_json) : r.applicants_json;
                        if (Array.isArray(apps) && apps[0]) {
                            firstAppId = apps[0].id || '';
                            firstAppName = apps[0].name || firstAppName;
                        }
                    } catch (_) {}
                    const isTR = isTurkishOrigin(r);
                    const originBadge = isTR
                        ? '<span class="badge badge-danger mr-1">TÜRKPATENT</span>'
                        : `<span class="badge badge-secondary mr-1">${escapeHtml(r.origin || r.country_code || 'Yurtdışı')}</span>`;
                    const appNo = r.application_number || r.registration_number || r.wipo_ir || '';
                    const classesStr = Array.isArray(r.nice_classes) ? r.nice_classes.join(', ') : String(r.nice_classes || '');
                    return `
                        <button type="button" class="list-group-item list-group-item-action py-2"
                            data-ip-id="${escapeHtml(r.id)}"
                            data-brand-name="${escapeHtml(r.brand_name || '')}"
                            data-app-no="${escapeHtml(appNo)}"
                            data-img-url="${escapeHtml(r.brand_image_url || '')}"
                            data-classes="${escapeHtml(classesStr)}"
                            data-client-id="${escapeHtml(firstAppId)}"
                            data-client-name="${escapeHtml(firstAppName)}">
                            <div class="font-weight-bold text-dark small">${originBadge}${escapeHtml(r.brand_name || '-')} <span class="text-primary">(${escapeHtml(appNo || 'No Yok')})</span></div>
                            <div class="text-muted" style="font-size:0.75em;">Sahip: ${escapeHtml(r.applicant_names || '-')} · Sınıf: ${escapeHtml(classesStr || '-')}</div>
                        </button>
                    `;
                }).join('');
            }
            box.style.display = 'block';
        } catch (err) {
            console.warn('[InfringementAnalysis] Portföy arama hatası:', err);
        }
    }

    async _searchClients(term) {
        const box = document.getElementById('profClientResults');
        try {
            const escaped = term.replace(/[%_\\]/g, '\\$&');
            const { data } = await supabase
                .from('persons')
                .select('id, name, tax_no, tckn')
                .ilike('name', `%${escaped}%`)
                .order('name')
                .limit(20);
            if (!data?.length) {
                box.innerHTML = '<div class="p-2 text-muted small">Müvekkil bulunamadı.</div>';
            } else {
                box.innerHTML = data.map((p) => `
                    <button type="button" class="list-group-item list-group-item-action py-2 small"
                        data-person-id="${escapeHtml(p.id)}" data-person-name="${escapeHtml(p.name)}">
                        <strong>${escapeHtml(p.name)}</strong>
                    </button>
                `).join('');
            }
            box.style.display = 'block';
        } catch (err) {
            console.warn('[InfringementAnalysis] Müvekkil arama hatası:', err);
        }
    }

    _appendProductRuleRow(rule = {}) {
        const tbody = document.getElementById('profRulesTbody');
        if (!tbody) return;
        const tr = document.createElement('tr');
        tr.innerHTML = `
            <td><input type="text" class="form-control form-control-sm rule-group-name" placeholder="Örn: Logo / Amblem" value="${escapeHtml(rule.group_name || '')}"></td>
            <td><input type="text" class="form-control form-control-sm rule-keywords" placeholder="logo, amblem, jant kapağı" value="${escapeHtml(rule.keywords || '')}"></td>
            <td><input type="number" step="0.01" min="0" class="form-control form-control-sm rule-min-price" placeholder="0" value="${rule.min_price ? escapeHtml(rule.min_price) : ''}"></td>
            <td class="text-center align-middle"><input type="checkbox" class="rule-high-risk" ${rule.always_high_risk ? 'checked' : ''}></td>
            <td class="text-center align-middle"><button type="button" class="btn btn-link btn-sm text-danger p-0 btn-remove-rule-row">&times;</button></td>
        `;
        tbody.appendChild(tr);
    }

    openProfileModal(profile = null) {
        document.getElementById('profId').value = profile?.id || '';
        document.getElementById('profIpRecordId').value = profile?.ip_record_id || '';
        document.getElementById('profClientId').value = profile?.client_id || '';
        document.getElementById('profPortfolioSearch').value = '';
        document.getElementById('profClientSearch').value = profile?.client_id
            ? (this.clientsMap.get(String(profile.client_id))?.name || '')
            : '';

        document.getElementById('profBrandName').value = profile?.brand_name || '';
        document.getElementById('profAppNo').value = profile?.application_number || '';
        document.getElementById('profClasses').value = profile?.nice_classes || '';
        document.getElementById('profBrandImg').value = profile?.brand_image_url || '';
        document.getElementById('profSectorMode').value = profile?.sector_mode || 'general';
        document.getElementById('profBaseMinPrice').value = profile?.base_min_price || '';

        document.getElementById('profContextKeywords').value = (profile?.context_keywords || []).join(', ');
        document.getElementById('profNegativeKeywords').value = (profile?.negative_keywords || []).join(', ');
        document.getElementById('profSuspiciousKeywords').value = (profile?.suspicious_keywords?.length
            ? profile.suspicious_keywords
            : ['replika', 'birebir', 'a kalite', '1. kalite', 'ithal', 'orijinal logolu', 'oem', 'yan sanayi', 'muadil', 'çıkma', 'faturasız']
        ).join(', ');
        document.getElementById('profWhitelist').value = (profile?.whitelisted_sellers || []).join(', ');

        const rulesTbody = document.getElementById('profRulesTbody');
        rulesTbody.innerHTML = '';
        const rules = Array.isArray(profile?.product_rules) ? profile.product_rules : [];
        if (rules.length > 0) {
            rules.forEach((r) => this._appendProductRuleRow(r));
        } else {
            this._appendProductRuleRow({ group_name: '', keywords: '', min_price: '', always_high_risk: false });
        }

        this._renderPlatformCheckboxes(profile?.target_platforms || null);
        document.getElementById('btnDeleteProfile').style.display = profile?.id ? 'inline-block' : 'none';
        document.getElementById('profileModalTitle').innerHTML = profile?.id
            ? `<i class="fas fa-sliders-h mr-2"></i>İzleme Profilini Düzenle — ${escapeHtml(profile.brand_name)}`
            : `<i class="fas fa-shield-alt mr-2"></i>Yeni Marka İzleme Profili Oluştur`;

        window.$('#profileModal').modal('show');
    }

    async saveProfile() {
        const brandName = document.getElementById('profBrandName').value.trim();
        if (!brandName) {
            alert('Lütfen aranacak marka adını giriniz.');
            return;
        }

        const rules = [];
        document.querySelectorAll('#profRulesTbody tr').forEach((tr) => {
            const gName = tr.querySelector('.rule-group-name')?.value.trim() || '';
            const kws = tr.querySelector('.rule-keywords')?.value.trim() || '';
            const minP = parseFloat(tr.querySelector('.rule-min-price')?.value || '') || null;
            const highR = tr.querySelector('.rule-high-risk')?.checked || false;
            if (gName || kws) {
                rules.push({
                    group_name: gName || kws.split(',')[0].trim(),
                    keywords: kws,
                    min_price: minP,
                    always_high_risk: highR
                });
            }
        });

        const selectedPlatforms = Array.from(document.querySelectorAll('.prof-platform-chk:checked')).map((el) => el.value);
        if (selectedPlatforms.length === 0) {
            alert('Lütfen taranacak en az bir platform seçiniz.');
            return;
        }

        const payload = {
            client_id: document.getElementById('profClientId').value || null,
            ip_record_id: document.getElementById('profIpRecordId').value || null,
            brand_name: brandName,
            application_number: document.getElementById('profAppNo').value.trim() || null,
            nice_classes: document.getElementById('profClasses').value.trim() || null,
            brand_image_url: document.getElementById('profBrandImg').value.trim() || null,
            sector_mode: document.getElementById('profSectorMode').value,
            base_min_price: parseFloat(document.getElementById('profBaseMinPrice').value) || null,
            context_keywords: parseCsvInput(document.getElementById('profContextKeywords').value),
            negative_keywords: parseCsvInput(document.getElementById('profNegativeKeywords').value),
            suspicious_keywords: parseCsvInput(document.getElementById('profSuspiciousKeywords').value),
            whitelisted_sellers: parseCsvInput(document.getElementById('profWhitelist').value),
            product_rules: rules,
            target_platforms: selectedPlatforms
        };

        const existingId = document.getElementById('profId').value;
        const btn = document.getElementById('btnSaveProfile');
        btn.disabled = true;

        try {
            let savedId = existingId;
            if (existingId) {
                const { error } = await supabase.from('brand_protection_profiles').update(payload).eq('id', existingId);
                if (error) throw error;
                this._notify('İzleme profili güncellendi.', 'success');
            } else {
                const { data, error } = await supabase.from('brand_protection_profiles').insert(payload).select('id').single();
                if (error) throw error;
                savedId = data.id;
                this._notify('Yeni marka izleme profili oluşturuldu.', 'success');
            }

            window.$('#profileModal').modal('hide');
            await this.loadProfiles(savedId);
        } catch (err) {
            console.error('[InfringementAnalysis] Profil kayıt hatası:', err);
            alert('Profil kaydedilirken hata oluştu: ' + err.message);
        } finally {
            btn.disabled = false;
        }
    }

    async deleteProfile() {
        const id = document.getElementById('profId').value;
        if (!id) return;
        if (!confirm('Bu marka izleme profilini ve bağlı tüm bulguları silmek istediğinize emin misiniz?')) return;

        try {
            const { error } = await supabase.from('brand_protection_profiles').delete().eq('id', id);
            if (error) throw error;
            window.$('#profileModal').modal('hide');
            this._notify('Profil silindi.', 'info');
            await this.loadProfiles();
        } catch (err) {
            alert('Profil silinemedi: ' + err.message);
        }
    }

    // ==================== OTOMATİK HİBRİT TARAMA ====================

    async runAutoScan() {
        if (!this.activeProfile) return;
        const btn = document.getElementById('btnConfirmStartScan');
        const progressBox = document.getElementById('scanProgressBox');
        const customQuery = document.getElementById('scanCustomQueryInput').value.trim();

        btn.disabled = true;
        progressBox.style.display = 'block';

        try {
            const { data, error } = await supabase.functions.invoke('brand-infringement-scan', {
                body: {
                    profileId: this.activeProfile.id,
                    customQuery
                }
            });

            if (error) throw new Error(error.message || 'Edge Function çağrısı başarısız.');
            if (!data?.success) throw new Error(data?.error || 'Tarama tamamlanamadı.');

            window.$('#scanLaunchModal').modal('hide');
            this._notify(
                `Tarama tamamlandı (${data.engineUsed === 'serper_corporate_web' ? 'Serper Kurumsal Web Keşfi' : (data.engineUsed === 'serper_shopping_hybrid' ? 'Serper Shopping + Canlı Doğrulama' : 'Yedek Motor')}): ${data.insertedCount} aktif bulgu eklendi (${data.skippedExistingCount} mevcut atlandı, ${data.filteredOutCount} stok dışı/alakasız ilan elendi).`,
                'success'
            );

            await this.loadProfiles(this.activeProfile.id);
        } catch (err) {
            console.error('[InfringementAnalysis] Otomatik tarama hatası:', err);
            alert('Tarama sırasında hata oluştu: ' + err.message + '\n\n(Not: brand-infringement-scan Edge Function deploy edildiğinden emin olunuz.)');
        } finally {
            btn.disabled = false;
            progressBox.style.display = 'none';
        }
    }

    // ==================== BULGULAR VE SATICI İSTİHBARATI ====================

    async clearUnconfirmedFindings() {
        if (!this.activeProfile) return;
        const pendingOrDismissed = this.findings.filter((f) => !REPORT_INCLUDED_STATUSES.has(f.status));
        if (pendingOrDismissed.length === 0) {
            this._notify('Temizlenecek onaysız bulgu bulunmuyor.', 'info');
            return;
        }
        if (!confirm(`Onaylanmış ihlaller korunacak; inceleme bekleyen / yoksayılan ${pendingOrDismissed.length} adet eski bulgu silinecek. Devam edilsin mi?`)) {
            return;
        }
        try {
            const ids = pendingOrDismissed.map((f) => f.id);
            const { error } = await supabase.from('infringement_findings').delete().in('id', ids);
            if (error) throw error;
            this._notify(`${ids.length} adet eski bulgu temizlendi. Yeni tarama yapabilirsiniz.`, 'success');
            await this.loadFindings();
        } catch (err) {
            alert('Temizleme sırasında hata oluştu: ' + err.message);
        }
    }

    async loadFindings() {
        if (!this.activeProfile) return;
        const { data, error } = await supabase
            .from('infringement_findings')
            .select('*')
            .eq('profile_id', this.activeProfile.id)
            .order('risk_score', { ascending: false })
            .order('detected_at', { ascending: false });

        if (error) {
            console.error('[InfringementAnalysis] Bulgular çekilemedi:', error);
            return;
        }

        this.findings = data || [];
        await this._syncWhitelistToExistingFindings();
        this._recomputeSellerStatsAndKPIs();
        this._populatePlatformFilter();
        this.renderFindingsTable();
    }

    _isEffectivelyWhitelisted(finding) {
        if (!finding) return false;
        if (finding.status === 'whitelisted_safe') return true;
        // Uzman tarafından açıkça "İhlal Onaylandı / Hukuki İşlem" olarak işaretlenmiş kayıtları ezme
        if (REPORT_INCLUDED_STATUSES.has(finding.status)) return false;
        const whiteList = this._getEffectiveWhitelistWithoutBrandCollision();
        return isFindingMatchingWhitelist(finding, whiteList);
    }

    _getEffectiveWhitelistWithoutBrandCollision() {
        const rawList = Array.isArray(this.activeProfile?.whitelisted_sellers)
            ? this.activeProfile.whitelisted_sellers
            : [];
        const brandFold = foldTR(this.activeProfile?.brand_name || '');
        return rawList.filter((w) => {
            const wf = foldTR(w);
            // Eğer kullanıcı yanlışlıkla sadece çıplak marka adını (örn. "Mesa") beyaz listeye yazarsa tüm sonuçların gizlenmesini önle;
            // ancak domain ("mesaholding.com.tr") veya tam mağaza adı ("Mesa Resmi Satıcısı") geçerlidir.
            if (!wf) return false;
            if (wf === brandFold && !wf.includes('.')) return false;
            return true;
        });
    }

    async _syncWhitelistToExistingFindings() {
        if (!this.activeProfile || !Array.isArray(this.findings) || this.findings.length === 0) return 0;
        const whiteList = this._getEffectiveWhitelistWithoutBrandCollision();
        if (whiteList.length === 0) return 0;

        const matchingIds = [];
        this.findings.forEach((f) => {
            if (f.status !== 'whitelisted_safe' && f.status !== 'dismissed' && !REPORT_INCLUDED_STATUSES.has(f.status)) {
                if (isFindingMatchingWhitelist(f, whiteList)) {
                    f.status = 'whitelisted_safe';
                    matchingIds.push(f.id);
                }
            }
        });

        if (matchingIds.length > 0) {
            try {
                await supabase
                    .from('infringement_findings')
                    .update({ status: 'whitelisted_safe' })
                    .in('id', matchingIds);
            } catch (err) {
                console.warn('[InfringementAnalysis] Beyaz liste senkronizasyon uyarısı:', err);
            }
        }

        return matchingIds.length;
    }

    _recomputeSellerStatsAndKPIs() {
        this.sellerCounts = new Map();
        const activePool = this.findings.filter((f) => f.status !== 'dismissed' && !this._isEffectivelyWhitelisted(f));

        activePool.forEach((f) => {
            const key = normalizeSellerKey(f.seller_name, f.listing_url);
            if (key) {
                this.sellerCounts.set(key, (this.sellerCounts.get(key) || 0) + 1);
            }
        });

        let repeatSellerCount = 0;
        this.sellerCounts.forEach((cnt) => { if (cnt >= 2) repeatSellerCount++; });

        const highCritCount = activePool.filter((f) => Number(f.risk_score) >= 60).length;
        const pendingCount = activePool.filter((f) => f.status === 'pending_review').length;
        const confirmedCount = this.findings.filter((f) => REPORT_INCLUDED_STATUSES.has(f.status)).length;

        document.getElementById('kpiTotalCount').textContent = activePool.length;
        document.getElementById('kpiHighRiskCount').textContent = highCritCount;
        document.getElementById('kpiPendingCount').textContent = pendingCount;
        document.getElementById('kpiConfirmedCount').textContent = confirmedCount;
        document.getElementById('kpiRepeatSellerCount').textContent = repeatSellerCount;
    }

    _populatePlatformFilter() {
        const sel = document.getElementById('fltPlatform');
        if (!sel) return;
        const current = sel.value;
        const platforms = [...new Set(this.findings.map((f) => f.platform).filter(Boolean))].sort();
        sel.innerHTML = '<option value="all">Tüm Platformlar</option>' +
            platforms.map((p) => `<option value="${escapeHtml(p)}">${escapeHtml(p)}</option>`).join('');
        if (platforms.includes(current)) sel.value = current;
    }

    _getFilteredFindings() {
        const q = (document.getElementById('fltSearch')?.value || '').trim().toLocaleLowerCase('tr-TR');
        const riskF = document.getElementById('fltRisk')?.value || 'all';
        const catF = document.getElementById('fltCategory')?.value || 'all';
        const platF = document.getElementById('fltPlatform')?.value || 'all';
        const statF = document.getElementById('fltStatus')?.value || 'active_default';

        return this.findings.filter((f) => {
            const isWhitelisted = this._isEffectivelyWhitelisted(f);
            const isExcludedFromActive = (f.status === 'dismissed' || isWhitelisted);

            // KPI Hızlı Filtresi
            if (this.kpiQuickMode === 'high_critical' && (Number(f.risk_score) < 60 || isExcludedFromActive)) return false;
            if (this.kpiQuickMode === 'pending_review' && (f.status !== 'pending_review' || isExcludedFromActive)) return false;
            if (this.kpiQuickMode === 'report_included' && !REPORT_INCLUDED_STATUSES.has(f.status)) return false;
            if (this.kpiQuickMode === 'repeat_sellers') {
                const sk = normalizeSellerKey(f.seller_name, f.listing_url);
                if (!sk || (this.sellerCounts.get(sk) || 0) < 2 || isExcludedFromActive) return false;
            }

            // Durum Filtresi
            if (statF === 'active_default' && this.kpiQuickMode === 'all') {
                if (isExcludedFromActive) return false;
            } else if (statF === 'whitelisted_safe') {
                if (!isWhitelisted) return false;
            } else if (statF === 'pending_review') {
                if (f.status !== 'pending_review' || isWhitelisted) return false;
            } else if (statF !== 'all' && statF !== 'active_default') {
                if (f.status !== statF) return false;
            }

            if (riskF !== 'all' && f.risk_level !== riskF) return false;
            if (catF !== 'all' && f.infringement_category !== catF) return false;
            if (platF !== 'all' && f.platform !== platF) return false;

            if (q) {
                const hay = [
                    f.listing_title, f.listing_url, f.platform, f.matched_product_group,
                    f.seller_name, f.seller_legal_title, f.seller_mersis_no, f.seller_tax_no,
                    f.seller_city, f.seller_address, f.lawyer_notes
                ].filter(Boolean).join(' ').toLocaleLowerCase('tr-TR');
                if (!hay.includes(q)) return false;
            }

            return true;
        });
    }

    renderFindingsTable() {
        const tbody = document.getElementById('findingsTbody');
        if (!tbody) return;
        const rows = this._getFilteredFindings();

        if (rows.length === 0) {
            tbody.innerHTML = `
                <tr>
                    <td colspan="8" class="text-center py-5 text-muted">
                        Bu filtrede görüntülenecek bulgu yok. Üstteki <strong>"Şimdi Otomatik Tara"</strong> butonuyla web/pazaryeri taraması başlatabilir veya <strong>"Manuel / Saha Bulgusu Ekle"</strong> ile tespit girebilirsiniz.
                    </td>
                </tr>
            `;
            return;
        }

        tbody.innerHTML = rows.map((f) => {
            const evList = Array.isArray(f.evidence_files) ? f.evidence_files : [];
            const firstImgEv = evList.find((e) => /\.(png|jpe?g|webp|gif)$/i.test(e.name || e.url || ''));
            const displayImg = firstImgEv?.url || f.product_image_url || '';

            const thumbHtml = displayImg
                ? `<img src="${escapeHtml(displayImg)}" class="finding-thumb" alt="Ürün" onerror="this.outerHTML='<div class=\\'finding-thumb-placeholder\\'><i class=\\'fas fa-image\\'></i></div>'">`
                : `<div class="finding-thumb-placeholder"><i class="fas fa-camera"></i></div>`;

            const score = Number(f.risk_score) || 0;
            const rCls = score >= 80 ? 'risk-critical' : (score >= 60 ? 'risk-high' : (score >= 40 ? 'risk-medium' : 'risk-low'));
            const rLbl = score >= 80 ? 'KRİTİK' : (score >= 60 ? 'YÜKSEK' : (score >= 40 ? 'ORTA' : 'DÜŞÜK'));

            // Fiyat ve Referans Sapması
            let priceHtml = `<div class="font-weight-bold text-dark">${escapeHtml(formatPriceTR(f.detected_price, f.currency))}</div>`;
            if (f.detected_price > 0 && f.reference_original_price > 0 && f.detected_price < f.reference_original_price) {
                const diffPct = Math.round((1 - (f.detected_price / f.reference_original_price)) * 100);
                priceHtml += `<div class="small text-danger font-weight-bold">-%${diffPct} (Ref: ${escapeHtml(formatPriceTR(f.reference_original_price))})</div>`;
            }

            // Satıcı & Domain / Hesap Uzantısı Özeti
            const srcInfo = extractSourceChannelIdentifier(f.listing_url);
            const sk = normalizeSellerKey(f.seller_name, f.listing_url);
            const repeatCnt = sk ? (this.sellerCounts.get(sk) || 0) : 0;
            const hasLegalId = Boolean(f.seller_legal_title || f.seller_mersis_no || f.seller_tax_no || f.seller_address);

            const cleanSellerName = (f.seller_name && !isBareSharedPlatformToken(foldTR(f.seller_name))) ? f.seller_name : '';
            const sellerDisplay = cleanSellerName || srcInfo.channelPath || srcInfo.host || 'Satıcı Belirtilmemiş';
            const showSubChannel = srcInfo.channelPath && foldTR(sellerDisplay) !== foldTR(srcInfo.channelPath);
            const sourceBadgeText = srcInfo.channelPath || srcInfo.shortUrl || srcInfo.host;

            const sellerBlock = `
                <div class="font-weight-bold text-dark" style="word-break:break-word;">${escapeHtml(sellerDisplay)}</div>
                ${showSubChannel ? `<div class="small text-primary font-weight-bold" style="word-break:break-all;"><i class="fas fa-link mr-1"></i>${escapeHtml(srcInfo.channelPath)}</div>` : ''}
                ${!srcInfo.channelPath && srcInfo.shortUrl ? `<div class="small text-muted" style="word-break:break-all;">${escapeHtml(srcInfo.shortUrl)}</div>` : ''}
                ${f.seller_legal_title ? `<div class="small text-muted">${escapeHtml(f.seller_legal_title)}</div>` : ''}
                <div class="mt-1 d-flex flex-wrap" style="gap:4px;">
                    ${repeatCnt >= 2 ? `<span class="badge badge-danger" title="Bu satıcının/kanalın ${repeatCnt} ayrı şüpheli kaydı tespit edildi"><i class="fas fa-redo-alt mr-1"></i>${repeatCnt} Kayıt</span>` : ''}
                    ${hasLegalId ? `<span class="badge badge-info text-white" title="Resmi Unvan / MERSİS / VKN / Adres Kayıtlı"><i class="fas fa-id-card mr-1"></i>Kimlik Tespitli</span>` : ''}
                    ${f.seller_city ? `<span class="badge badge-light border">${escapeHtml(f.seller_city)}</span>` : ''}
                    ${evList.length > 0 ? `<span class="badge badge-dark"><i class="fas fa-paperclip mr-1"></i>${evList.length} Delil</span>` : ''}
                </div>
            `;

            const reasons = Array.isArray(f.risk_reasons) ? f.risk_reasons : [];
            const reasonsHtml = reasons.slice(0, 3).map((r) => `<span class="reason-chip">${escapeHtml(r)}</span>`).join('');
            const statusObj = STATUS_META[f.status] || STATUS_META.pending_review;
            const isConfirmed = REPORT_INCLUDED_STATUSES.has(f.status);

            return `
                <tr>
                    <td class="text-center align-middle">${thumbHtml}</td>
                    <td class="align-middle">
                        <span class="risk-pill ${rCls}">${score}/100 · ${rLbl}</span>
                        <div class="small text-muted mt-1 font-weight-bold">${escapeHtml(CATEGORY_LABELS[f.infringement_category] || f.infringement_category)}</div>
                    </td>
                    <td class="align-middle">
                        <span class="badge badge-primary px-2 py-1">${escapeHtml(f.platform)}</span>
                        ${srcInfo.host ? `<div class="small text-muted mt-1" style="font-size:0.75em;word-break:break-all;">${escapeHtml(srcInfo.host)}</div>` : ''}
                        ${f.matched_product_group ? `<div class="small font-weight-bold text-dark mt-1">${escapeHtml(f.matched_product_group)}</div>` : ''}
                        <div class="text-muted" style="font-size:0.73em;">${escapeHtml(formatDateTimeTR(f.detected_at))}</div>
                    </td>
                    <td class="align-middle">
                        <div class="font-weight-bold text-dark">
                            ${escapeHtml(f.listing_title)}
                            ${f.listing_url ? `<a href="${escapeHtml(f.listing_url)}" target="_blank" rel="noopener" class="ml-1 text-primary" title="${escapeHtml(f.listing_url)}"><i class="fas fa-external-link-alt"></i></a>` : ''}
                        </div>
                        ${sourceBadgeText ? `
                        <div class="mt-1">
                            <a href="${escapeHtml(f.listing_url || '#')}" target="_blank" rel="noopener" class="badge badge-light border text-monospace text-primary px-2 py-1" style="font-size:0.77em;font-weight:600;word-break:break-all;" title="${escapeHtml(f.listing_url || '')}">
                                <i class="fas fa-globe mr-1 text-secondary"></i>${escapeHtml(sourceBadgeText)}
                            </a>
                        </div>` : ''}
                        <div class="mt-1">${reasonsHtml}</div>
                        ${f.lawyer_notes ? `<div class="small mt-1 p-1 px-2 rounded" style="background:#fff9db;border:1px solid #ffe066;color:#5c4b00;"><i class="fas fa-gavel mr-1"></i>${escapeHtml(f.lawyer_notes)}</div>` : ''}
                    </td>
                    <td class="align-middle text-right" style="white-space:nowrap;">${priceHtml}</td>
                    <td class="align-middle">${sellerBlock}</td>
                    <td class="align-middle">
                        <span class="badge ${statusObj.badge} p-1 px-2" style="white-space:normal;">${escapeHtml(statusObj.label)}</span>
                        ${f.recommended_action ? `<div class="text-muted mt-1" style="font-size:0.74em;">${escapeHtml(f.recommended_action)}</div>` : ''}
                    </td>
                    <td class="align-middle text-center" style="white-space:nowrap;">
                        <div class="btn-group btn-group-sm mb-1" role="group">
                            <button type="button" class="btn ${isConfirmed ? 'btn-success' : 'btn-outline-success'}" data-action="confirm" data-id="${escapeHtml(f.id)}" title="İhlali Onayla ve Müvekkil Raporuna Ekle">
                                <i class="fas fa-check"></i> Onayla
                            </button>
                            <button type="button" class="btn btn-outline-dark" data-action="detail" data-id="${escapeHtml(f.id)}" title="Satıcı İstihbarat Kartı ve Delil Ekle">
                                <i class="fas fa-user-secret"></i> Kart
                            </button>
                        </div>
                        <div class="d-block">
                            <button type="button" class="btn btn-link btn-sm text-success p-0 mr-2" data-action="whitelist" data-id="${escapeHtml(f.id)}" title="Satıcıyı Yetkili Beyaz Listeye Al">
                                <i class="fas fa-shield-alt"></i> Yetkili
                            </button>
                            <button type="button" class="btn btn-link btn-sm text-muted p-0" data-action="dismiss" data-id="${escapeHtml(f.id)}" title="İlgisiz / Yoksay">
                                <i class="fas fa-times"></i> Yoksay
                            </button>
                        </div>
                    </td>
                </tr>
            `;
        }).join('');
    }

    async _quickUpdateStatus(finding, newStatus) {
        try {
            const { error } = await supabase
                .from('infringement_findings')
                .update({ status: newStatus })
                .eq('id', finding.id);
            if (error) throw error;
            finding.status = newStatus;
            this._recomputeSellerStatsAndKPIs();
            this.renderFindingsTable();
        } catch (err) {
            alert('Durum güncellenemedi: ' + err.message);
        }
    }

    async _addSellerToWhitelist(finding) {
        if (!this.activeProfile) return;
        const srcInfo = extractSourceChannelIdentifier(finding.listing_url);
        const cleanSeller = (finding.seller_name && !isBareSharedPlatformToken(foldTR(finding.seller_name)))
            ? finding.seller_name.trim()
            : '';

        // Facebook / LinkedIn / Instagram gibi paylaşımlı platformlarda çıplak domain ("facebook.com") yerine
        // doğrudan resmi hesap yolunu ("facebook.com/mesaholding" veya "linkedin.com/company/mesa") öner!
        let candidateName = '';
        if (srcInfo.isSharedPlatform) {
            candidateName = srcInfo.channelPath || cleanSeller || (finding.listing_url ? finding.listing_url.replace(/^https?:\/\/(?:www\.)?/i, '').replace(/[?#].*$/, '') : '');
        } else {
            candidateName = cleanSeller || srcInfo.channelPath || srcInfo.host || '';
        }

        const sellerToWhite = prompt(
            'Yetkili Satıcı / Resmi Hesap / Domain Beyaz Listesine eklenecek kaynak:\n(Not: Facebook, LinkedIn, Instagram gibi platformlarda tüm platformu gizlememek için "linkedin.com/company/hesap-adi" gibi hesap uzantısıyla ekleyiniz.)',
            candidateName
        );
        if (sellerToWhite === null) return;

        const cleanEntry = sellerToWhite.trim();
        if (cleanEntry && isBareSharedPlatformToken(cleanWhitelistToken(cleanEntry).folded)) {
            alert(`"${cleanEntry}" genel bir platform adıdır. Bu şekilde eklenirse ${cleanEntry} üzerindeki tüm ihlal paylaşımları gizlenir.\n\nLütfen bunun yerine sadece resmi sayfa/hesap uzantısını (Örn: linkedin.com/company/firma-adi veya facebook.com/sayfa-adi) giriniz.`);
            return;
        }

        try {
            if (cleanEntry) {
                const currentWhite = Array.isArray(this.activeProfile.whitelisted_sellers)
                    ? [...this.activeProfile.whitelisted_sellers]
                    : [];
                const alreadyExists = currentWhite.some((x) => foldTR(x) === foldTR(cleanEntry));
                if (!alreadyExists) {
                    currentWhite.push(cleanEntry);
                    const { error: profErr } = await supabase
                        .from('brand_protection_profiles')
                        .update({ whitelisted_sellers: currentWhite })
                        .eq('id', this.activeProfile.id);
                    if (profErr) throw profErr;

                    this.activeProfile.whitelisted_sellers = currentWhite;
                    this._renderProfileBanner(this.activeProfile);
                    // Satır içi kriter kutusunu da senkronla ki sonradan "Kriterleri Kaydet"e basılınca silinmesin!
                    const inlInput = document.getElementById('inlWhitelist');
                    if (inlInput) inlInput.value = currentWhite.join(', ');
                }
            }

            // Seçilen satırı ve aynı yetkili satıcı kanalına ait diğer tüm mevcut bulguları topluca güvenli işaretle
            await this._quickUpdateStatus(finding, 'whitelisted_safe');
            const syncedExtra = await this._syncWhitelistToExistingFindings();
            this._recomputeSellerStatsAndKPIs();
            this.renderFindingsTable();

            const totalCleared = 1 + syncedExtra;
            this._notify(
                `"${cleanEntry || 'Kayıt'}" yetkili satıcılara eklendi ve bu kanala ait ${totalCleared} sonuç aktif listeden çıkarıldı.`,
                'success'
            );
        } catch (err) {
            alert('Beyaz liste güncellenemedi: ' + err.message);
        }
    }

    // ==================== SATICI KARTI & DELİL MODALI ====================

    openFindingModal(finding = null) {
        document.getElementById('fdId').value = finding?.id || '';
        document.getElementById('fdSourceType').value = finding?.source_type || 'manual_online';
        document.getElementById('fdPlatform').value = finding?.platform || 'Trendyol';
        document.getElementById('fdProductGroup').value = finding?.matched_product_group || '';
        document.getElementById('fdTitle').value = finding?.listing_title || '';
        document.getElementById('fdUrl').value = finding?.listing_url || '';
        document.getElementById('fdOpenUrlBtn').href = finding?.listing_url?.startsWith('http') ? finding.listing_url : '#';
        document.getElementById('fdPrice').value = finding?.detected_price || '';
        document.getElementById('fdRefPrice').value = finding?.reference_original_price ?? (this.activeProfile?.base_min_price || '');
        document.getElementById('fdImageUrl').value = finding?.product_image_url || '';

        document.getElementById('fdCategory').value = finding?.infringement_category || 'counterfeit_suspect';
        document.getElementById('fdRiskScore').value = finding?.risk_score ?? 80;
        document.getElementById('fdStatus').value = finding?.status || 'confirmed_infringement';
        document.getElementById('fdRecommendedAction').value = finding?.recommended_action || 'Pazaryeri İhlal Bildirimi (UİB / Takedown)';
        document.getElementById('fdLawyerNotes').value = finding?.lawyer_notes || finding?.ai_assessment || '';

        // Satıcı İstihbarat Alanları
        document.getElementById('fdSellerName').value = finding?.seller_name || '';
        document.getElementById('fdSellerStoreUrl').value = finding?.seller_store_url || '';
        document.getElementById('fdSellerLegalTitle').value = finding?.seller_legal_title || '';
        document.getElementById('fdSellerMersis').value = finding?.seller_mersis_no || '';
        document.getElementById('fdSellerTaxNo').value = finding?.seller_tax_no || '';
        document.getElementById('fdSellerTaxOffice').value = finding?.seller_tax_office || '';
        document.getElementById('fdSellerCity').value = finding?.seller_city || '';
        document.getElementById('fdSellerPhone').value = finding?.seller_phone || '';
        document.getElementById('fdSellerEmail').value = finding?.seller_email || '';
        document.getElementById('fdSellerAddress').value = finding?.seller_address || '';

        this.modalEvidenceFiles = Array.isArray(finding?.evidence_files) ? [...finding.evidence_files] : [];
        this._renderModalEvidenceList();

        document.getElementById('btnDeleteFinding').style.display = finding?.id ? 'inline-block' : 'none';
        document.getElementById('findingModalTitle').innerHTML = finding?.id
            ? `<i class="fas fa-user-secret mr-2"></i>Satıcı İstihbarat Kartı & Deliller`
            : `<i class="fas fa-camera mr-2"></i>Manuel Online / Saha / Gümrük Bulgusu Ekle`;

        window.$('#findingDetailModal').modal('show');
    }

    async _uploadEvidenceFiles(files) {
        if (!this.activeProfile) return;
        const zone = document.getElementById('fdEvidencePasteZone');
        const oldHtml = zone.innerHTML;
        zone.innerHTML = '<div class="py-2 text-primary font-weight-bold"><i class="fas fa-spinner fa-spin mr-2"></i>Delil dosyası yükleniyor...</div>';

        try {
            for (const file of files) {
                const safeName = file.name.replace(/[^a-zA-Z0-9.\-_]/g, '_');
                const storagePath = `brand-protection/${this.activeProfile.id}/${Date.now()}_${safeName}`;
                const { error: upErr } = await supabase.storage
                    .from('documents')
                    .upload(storagePath, file, { cacheControl: '3600', upsert: true });
                if (upErr) throw upErr;

                const { data: urlData } = supabase.storage.from('documents').getPublicUrl(storagePath);
                if (urlData?.publicUrl) {
                    this.modalEvidenceFiles.push({
                        name: file.name,
                        url: urlData.publicUrl,
                        uploaded_at: new Date().toISOString()
                    });
                }
            }
            this._notify(`${files.length} adet delil görseli/dosyası eklendi.`, 'success');
        } catch (err) {
            console.error('[InfringementAnalysis] Delil yükleme hatası:', err);
            alert('Delil yüklenemedi: ' + err.message);
        } finally {
            zone.innerHTML = oldHtml;
            document.getElementById('fdEvidenceFileInput')?.addEventListener('change', async (e) => {
                const fls = Array.from(e.target.files || []);
                if (fls.length) await this._uploadEvidenceFiles(fls);
                e.target.value = '';
            });
            this._renderModalEvidenceList();
        }
    }

    _renderModalEvidenceList() {
        const listEl = document.getElementById('fdEvidenceList');
        if (!listEl) return;
        if (!this.modalEvidenceFiles.length) {
            listEl.innerHTML = '<span class="small text-muted">Henüz yüklenmiş ekran görüntüsü veya tutanak yok.</span>';
            return;
        }
        listEl.innerHTML = this.modalEvidenceFiles.map((ev, idx) => {
            const isImg = /\.(png|jpe?g|webp|gif)$/i.test(ev.name || ev.url || '');
            return `
                <div class="border rounded p-1 bg-light position-relative" style="width:96px;">
                    <a href="${escapeHtml(ev.url)}" target="_blank" title="${escapeHtml(ev.name)}">
                        ${isImg
                            ? `<img src="${escapeHtml(ev.url)}" style="width:86px;height:64px;object-fit:cover;border-radius:4px;">`
                            : `<div class="d-flex align-items-center justify-content-center" style="width:86px;height:64px;"><i class="fas fa-file-pdf text-danger fa-2x"></i></div>`
                        }
                    </a>
                    <button type="button" class="btn btn-danger btn-sm py-0 px-1 position-absolute" style="top:2px;right:2px;font-size:0.7em;" data-rm-evidence="${idx}">&times;</button>
                </div>
            `;
        }).join('');
    }

    async saveFindingFromModal() {
        if (!this.activeProfile) return;
        const title = document.getElementById('fdTitle').value.trim();
        const platform = document.getElementById('fdPlatform').value.trim();
        if (!title || !platform) {
            alert('Lütfen Platform ve İlan Başlığı / Tespit Konusu alanlarını doldurunuz.');
            return;
        }

        const score = Math.max(0, Math.min(100, Number(document.getElementById('fdRiskScore').value) || 50));
        const riskLevel = score >= 80 ? 'critical' : (score >= 60 ? 'high' : (score >= 40 ? 'medium' : 'low'));
        const sellerName = document.getElementById('fdSellerName').value.trim() || null;

        const sellerFields = {
            seller_name: sellerName,
            seller_store_url: document.getElementById('fdSellerStoreUrl').value.trim() || null,
            seller_legal_title: document.getElementById('fdSellerLegalTitle').value.trim() || null,
            seller_mersis_no: document.getElementById('fdSellerMersis').value.trim() || null,
            seller_tax_no: document.getElementById('fdSellerTaxNo').value.trim() || null,
            seller_tax_office: document.getElementById('fdSellerTaxOffice').value.trim() || null,
            seller_city: document.getElementById('fdSellerCity').value.trim() || null,
            seller_phone: document.getElementById('fdSellerPhone').value.trim() || null,
            seller_email: document.getElementById('fdSellerEmail').value.trim() || null,
            seller_address: document.getElementById('fdSellerAddress').value.trim() || null
        };

        const payload = {
            profile_id: this.activeProfile.id,
            source_type: document.getElementById('fdSourceType').value,
            platform,
            matched_product_group: document.getElementById('fdProductGroup').value.trim() || null,
            listing_title: title,
            listing_url: document.getElementById('fdUrl').value.trim() || null,
            detected_price: parseFloat(document.getElementById('fdPrice').value) || null,
            reference_original_price: parseFloat(document.getElementById('fdRefPrice').value) || null,
            product_image_url: document.getElementById('fdImageUrl').value.trim() || null,
            infringement_category: document.getElementById('fdCategory').value,
            risk_score: score,
            risk_level: riskLevel,
            status: document.getElementById('fdStatus').value,
            recommended_action: document.getElementById('fdRecommendedAction').value.trim() || null,
            lawyer_notes: document.getElementById('fdLawyerNotes').value.trim() || null,
            evidence_files: this.modalEvidenceFiles,
            ...sellerFields
        };

        const existingId = document.getElementById('fdId').value;
        const btn = document.getElementById('btnSaveFinding');
        btn.disabled = true;

        try {
            if (existingId) {
                const { error } = await supabase.from('infringement_findings').update(payload).eq('id', existingId);
                if (error) throw error;
            } else {
                payload.risk_reasons = ['Manuel / Saha Tespiti olarak uzman tarafından eklendi'];
                const { error } = await supabase.from('infringement_findings').insert(payload);
                if (error) throw error;
            }

            // Aynı mağaza adına sahip diğer bulgulara da satıcı kimlik kartını yay
            const propagate = document.getElementById('fdPropagateSellerInfo')?.checked;
            if (propagate && sellerName && (sellerFields.seller_legal_title || sellerFields.seller_mersis_no || sellerFields.seller_tax_no || sellerFields.seller_address)) {
                const nonEmptyIdentity = {};
                Object.entries(sellerFields).forEach(([k, v]) => {
                    if (v && k !== 'seller_name') nonEmptyIdentity[k] = v;
                });
                if (Object.keys(nonEmptyIdentity).length > 0) {
                    await supabase
                        .from('infringement_findings')
                        .update(nonEmptyIdentity)
                        .eq('profile_id', this.activeProfile.id)
                        .ilike('seller_name', sellerName);
                }
            }

            window.$('#findingDetailModal').modal('hide');
            this._notify('Bulgu ve satıcı istihbarat kartı kaydedildi.', 'success');
            await this.loadFindings();
        } catch (err) {
            console.error('[InfringementAnalysis] Bulgu kayıt hatası:', err);
            alert('Kaydedilirken hata oluştu: ' + err.message);
        } finally {
            btn.disabled = false;
        }
    }

    async deleteFindingFromModal() {
        const id = document.getElementById('fdId').value;
        if (!id) return;
        if (!confirm('Bu bulguyu kalıcı olarak silmek istediğinize emin misiniz?')) return;

        try {
            const { error } = await supabase.from('infringement_findings').delete().eq('id', id);
            if (error) throw error;
            window.$('#findingDetailModal').modal('hide');
            await this.loadFindings();
        } catch (err) {
            alert('Silinemedi: ' + err.message);
        }
    }

    // ==================== ANTETLİ MÜVEKKİL İHLAL RAPORU (PDF) & EXCEL ====================

    async _toBase64Safe(url) {
        if (!url) return '';
        try {
            const res = await fetch(url, { mode: 'cors' });
            if (!res.ok) return '';
            const blob = await res.blob();
            return await new Promise((resolve) => {
                const reader = new FileReader();
                reader.onloadend = () => resolve(reader.result || '');
                reader.onerror = () => resolve('');
                reader.readAsDataURL(blob);
            });
        } catch (_) {
            return '';
        }
    }

    async exportClientReportPDF() {
        if (!this.activeProfile) return;

        // Öncelik: Onaylanmış İhlaller
        let reportItems = this.findings.filter((f) => REPORT_INCLUDED_STATUSES.has(f.status));
        let isPreliminaryDraft = false;

        if (reportItems.length === 0) {
            const filteredActive = this._getFilteredFindings().filter((f) => !['dismissed', 'whitelisted_safe'].includes(f.status));
            if (filteredActive.length === 0) {
                alert('Rapora eklenecek bulgu bulunmuyor.');
                return;
            }
            const ok = confirm(
                `Henüz "İhlal Onaylandı" olarak işaretlenmiş bulgu bulunmuyor.\n\nEkrandaki ${filteredActive.length} adet aktif bulguyu "Ön İstihbarat ve Risk Raporu" olarak PDF'e aktarmak ister misiniz?`
            );
            if (!ok) return;
            reportItems = filteredActive;
            isPreliminaryDraft = true;
        }

        // Risk skoruna göre sırala
        reportItems = [...reportItems].sort((a, b) => (Number(b.risk_score) || 0) - (Number(a.risk_score) || 0));

        const pdfBtn = document.getElementById('btnExportInfringementPDF');
        const oldBtnHtml = pdfBtn.innerHTML;
        pdfBtn.disabled = true;
        pdfBtn.innerHTML = '<i class="fas fa-spinner fa-spin mr-1"></i> Rapor Hazırlanıyor...';

        try {
            await loadExternalScript('https://cdnjs.cloudflare.com/ajax/libs/html2pdf.js/0.10.1/html2pdf.bundle.min.js', () => !!window.html2pdf);

            if (this._logoCache === null) {
                this._logoCache = await this._toBase64Safe(window.location.origin + '/evreka-logo.png');
            }
            const brandLogoB64 = await this._toBase64Safe(this.activeProfile.brand_image_url);

            // Delil görsellerini CORS güvenliği için mümkün oldukça base64'e çevir
            const itemImages = await Promise.all(
                reportItems.map(async (it) => {
                    const evList = Array.isArray(it.evidence_files) ? it.evidence_files : [];
                    const firstEvImg = evList.find((e) => /\.(png|jpe?g|webp|gif)$/i.test(e.name || e.url || ''));
                    const targetUrl = firstEvImg?.url || it.product_image_url || '';
                    if (!targetUrl) return '';
                    const b64 = await this._toBase64Safe(targetUrl);
                    return b64 || '';
                })
            );

            const html = this._buildClientInfringementPdfHtml(reportItems, itemImages, brandLogoB64, isPreliminaryDraft);

            const wrapper = document.createElement('div');
            wrapper.style.position = 'absolute';
            wrapper.style.left = '-9999px';
            wrapper.style.top = '0';
            wrapper.style.background = '#fff';
            wrapper.innerHTML = html;
            document.body.appendChild(wrapper);

            try {
                const todayISO = new Date().toISOString().slice(0, 10);
                const fileName = `Marka_Ihlal_Analiz_Raporu_${sanitizeFileName(this.activeProfile.brand_name)}_${todayISO}.pdf`;
                const opt = {
                    margin: [5, 0, 6, 0],
                    filename: fileName,
                    image: { type: 'jpeg', quality: 0.98 },
                    html2canvas: { scale: 2, useCORS: true, logging: false },
                    pagebreak: { mode: ['css', 'legacy'] },
                    jsPDF: { unit: 'mm', format: 'a4', orientation: 'portrait' }
                };
                const blob = await window.html2pdf().set(opt).from(wrapper.querySelector('.inf-pdf-root')).output('blob');
                downloadBlob(blob, fileName);
                this._notify('Müvekkil Marka İhlal ve Taklit Araştırma Raporu indirildi.', 'success');
            } finally {
                wrapper.remove();
            }
        } catch (err) {
            console.error('[InfringementAnalysis] PDF üretim hatası:', err);
            alert('PDF raporu oluşturulurken hata oluştu: ' + err.message);
        } finally {
            pdfBtn.disabled = false;
            pdfBtn.innerHTML = oldBtnHtml;
        }
    }

    _buildClientInfringementPdfHtml(items, itemImages, brandLogoB64, isPreliminaryDraft) {
        const prof = this.activeProfile;
        const client = prof.client_id ? this.clientsMap.get(String(prof.client_id)) : null;
        const todayTR = new Intl.DateTimeFormat('tr-TR').format(new Date());
        const refNo = `IHL-${new Date().toISOString().slice(0, 10).replace(/-/g, '')}-${String(items.length).padStart(2, '0')}`;

        const logoHtml = this._logoCache
            ? `<img src="${this._logoCache}" alt="EVREKA" style="max-height: 50px; object-fit: contain; margin-bottom: 10px;">`
            : `<h1 style="margin: 0 0 10px 0; font-size: 26px; color: #1e3c72; letter-spacing: 2px;">EVREKA</h1>`;

        // İstatistikler
        const critCnt = items.filter((x) => Number(x.risk_score) >= 80).length;
        const highCnt = items.filter((x) => Number(x.risk_score) >= 60 && Number(x.risk_score) < 80).length;
        const medLowCnt = items.length - critCnt - highCnt;

        const platMap = {};
        const sellerMap = {};
        items.forEach((it) => {
            platMap[it.platform] = (platMap[it.platform] || 0) + 1;
            const sk = it.seller_name || normalizeSellerKey(it.seller_name, it.listing_url);
            if (sk) sellerMap[sk] = (sellerMap[sk] || 0) + 1;
        });

        const platRowsHtml = Object.entries(platMap)
            .sort((a, b) => b[1] - a[1])
            .map(([pName, cnt]) => {
                const pct = Math.round((cnt / items.length) * 100);
                return `
                    <tr>
                        <td style="padding: 6px 10px; border-bottom: 1px solid #e5e7eb; font-size: 11.5px; color: #333; font-weight: bold;">${escapeHtml(pName)}</td>
                        <td style="padding: 6px 10px; border-bottom: 1px solid #e5e7eb; font-size: 11.5px; color: #666; text-align: center;">${cnt} Adet</td>
                        <td style="padding: 6px 10px; border-bottom: 1px solid #e5e7eb; font-size: 11.5px; color: #1e3c72; font-weight: bold; text-align: right;">%${pct}</td>
                    </tr>
                `;
            }).join('');

        const repeatSellers = Object.entries(sellerMap).filter(([, c]) => c >= 2).sort((a, b) => b[1] - a[1]);
        const repeatSellersHtml = repeatSellers.length > 0
            ? `<div style="margin-top: 14px; padding: 10px 14px; background: #fff5f5; border-left: 4px solid #dc3545; font-size: 11.5px; color: #444;">
                   <strong style="color:#b91c1c;">Öncelikli Hedef (Tekrarlayan) Satıcılar:</strong>
                   ${repeatSellers.map(([s, c]) => `${escapeHtml(s)} (<strong>${c} ilan</strong>)`).join(' · ')}
               </div>`
            : '';

        const dossierCardsHtml = items.map((it, idx) => {
            const imgB64 = itemImages[idx];
            const score = Number(it.risk_score) || 0;
            const badgeBg = score >= 80 ? '#b91c1c' : (score >= 60 ? '#c2410c' : '#92400e');
            const badgeTxt = score >= 80 ? 'KRİTİK RİSK' : (score >= 60 ? 'YÜKSEK RİSK' : 'ORTA RİSK');

            let priceText = formatPriceTR(it.detected_price, it.currency);
            if (it.detected_price > 0 && it.reference_original_price > 0 && it.detected_price < it.reference_original_price) {
                const diffPct = Math.round((1 - (it.detected_price / it.reference_original_price)) * 100);
                priceText += ` (Ref: ${formatPriceTR(it.reference_original_price)} · -%${diffPct} Sapma)`;
            }

            const sellerIdentityParts = [
                it.seller_name ? `<strong>Mağaza / Satıcı:</strong> ${escapeHtml(it.seller_name)}` : null,
                it.seller_legal_title ? `<strong>Ticaret Unvanı:</strong> ${escapeHtml(it.seller_legal_title)}` : null,
                it.seller_mersis_no ? `<strong>MERSİS:</strong> ${escapeHtml(it.seller_mersis_no)}` : null,
                it.seller_tax_no ? `<strong>VKN/TCKN:</strong> ${escapeHtml(it.seller_tax_no)}${it.seller_tax_office ? ` (${escapeHtml(it.seller_tax_office)} V.D.)` : ''}` : null,
                it.seller_city ? `<strong>İl/İlçe:</strong> ${escapeHtml(it.seller_city)}` : null,
                it.seller_phone ? `<strong>Tel:</strong> ${escapeHtml(it.seller_phone)}` : null,
                it.seller_address ? `<strong>Adres:</strong> ${escapeHtml(it.seller_address)}` : null
            ].filter(Boolean);

            const reasonsText = Array.isArray(it.risk_reasons) && it.risk_reasons.length > 0
                ? it.risk_reasons.map(escapeHtml).join(' • ')
                : '';
            const evalNote = it.lawyer_notes || it.ai_assessment || '';

            return `
                <div style="border: 1px solid #d6dce5; border-radius: 6px; padding: 14px; margin-bottom: 16px; background: #fff; page-break-inside: avoid;">
                    <div style="display: flex; justify-content: space-between; align-items: center; padding-bottom: 8px; margin-bottom: 10px; border-bottom: 1px solid #eef2f7;">
                        <div>
                            <span style="font-size: 12px; font-weight: bold; color: #1e3c72;">BULGU #${idx + 1}</span>
                            <span style="margin-left: 8px; padding: 2px 8px; background: #eef3fb; color: #1e3c72; border-radius: 4px; font-size: 11px; font-weight: bold;">${escapeHtml(it.platform)}</span>
                            ${it.matched_product_group ? `<span style="margin-left: 6px; padding: 2px 8px; background: #f3f4f6; color: #374151; border-radius: 4px; font-size: 10.5px;">${escapeHtml(it.matched_product_group)}</span>` : ''}
                        </div>
                        <div>
                            <span style="padding: 3px 9px; background: ${badgeBg}; color: #fff; border-radius: 12px; font-size: 10.5px; font-weight: bold;">${score}/100 · ${badgeTxt}</span>
                        </div>
                    </div>

                    <div style="display: flex; gap: 14px; align-items: flex-start;">
                        <div style="width: 115px; flex-shrink: 0; text-align: center;">
                            ${imgB64
                                ? `<img src="${imgB64}" style="width: 110px; height: 110px; object-fit: contain; border: 1px solid #e2e8f0; border-radius: 6px; padding: 3px; background: #fafafa;">`
                                : `<div style="width: 110px; height: 95px; border: 1px dashed #cbd5e1; border-radius: 6px; background: #f8fafc; display: flex; align-items: center; justify-content: center; color: #94a3b8; font-size: 10px; padding: 6px;">Görsel Ekran Görüntüsü Dosyadadır</div>`
                            }
                        </div>
                        <div style="flex-grow: 1; font-size: 11px; color: #444; line-height: 1.5;">
                            <div style="font-size: 12.5px; font-weight: bold; color: #222; margin-bottom: 4px;">${escapeHtml(it.listing_title)}</div>
                            <div><strong>İhlal Sınıflandırması:</strong> ${escapeHtml(CATEGORY_LABELS[it.infringement_category] || it.infringement_category)}</div>
                            <div><strong>Tespit Edilen Satış Fiyatı:</strong> <span style="color:#b91c1c;font-weight:bold;">${escapeHtml(priceText)}</span></div>
                            ${it.listing_url ? `<div style="word-break: break-all;"><strong>Kaynak URL:</strong> <span style="color:#1e3c72;">${escapeHtml(it.listing_url)}</span></div>` : ''}
                            ${reasonsText ? `<div style="margin-top:4px;"><strong>Tespit Sinyalleri:</strong> <span style="color:#555;">${reasonsText}</span></div>` : ''}
                        </div>
                    </div>

                    ${sellerIdentityParts.length > 0 ? `
                        <div style="margin-top: 10px; padding: 8px 10px; background: #f8fafd; border: 1px solid #e2e8f0; border-radius: 4px; font-size: 10.5px; color: #444; line-height: 1.5;">
                            ${sellerIdentityParts.join(' &nbsp;|&nbsp; ')}
                        </div>
                    ` : ''}

                    <div style="margin-top: 8px; padding-top: 8px; border-top: 1px dashed #e2e8f0; font-size: 10.8px; color: #333; line-height: 1.5;">
                        ${evalNote ? `<div style="margin-bottom: 4px;"><strong>Hukuki Değerlendirme:</strong> ${escapeHtml(evalNote)}</div>` : ''}
                        <div><strong style="color:#1e3c72;">Önerilen Aksiyon:</strong> ${escapeHtml(it.recommended_action || 'Pazaryeri İhlal Bildirimi & Delil Tespiti')}</div>
                    </div>
                </div>
            `;
        }).join('');

        return `
            <div class="inf-pdf-root" style="font-family: 'Helvetica Neue', Helvetica, Arial, sans-serif; background: white; width: 794px; margin: 0 auto; color: #333; box-sizing: border-box;">

                <!-- SAYFA 1: YÖNETİCİ ÖZETİ VE MARKA KÜNYESİ -->
                <div style="padding: 32px 42px 28px 42px; box-sizing: border-box;">
                    <div style="display: flex; justify-content: space-between; align-items: flex-start; padding-bottom: 16px; margin-bottom: 22px; border-bottom: 2px solid #1e3c72;">
                        <div style="width: 55%;">
                            ${logoHtml}
                            <p style="margin: 0 0 4px 0; color: #333; font-size: 12.5px; font-weight: bold;">EVREKA GROUP DANIŞMANLIK & HUKUK</p>
                            <p style="margin: 2px 0; color: #666; font-size: 11px;">YDA CENTER, Kızılırmak Mah. Dumlupınar Blv. No:9/A3 Kat:8 No:281 Çankaya / ANKARA</p>
                            <p style="margin: 2px 0; color: #666; font-size: 11px;">info@evrekagroup.com</p>
                        </div>
                        <div style="width: 42%; text-align: left;">
                            <h2 style="font-size: 16.5px; color: #1e3c72; margin: 0 0 10px 0; font-weight: bold; letter-spacing: 0.8px;">
                                MARKA İHLAL VE TAKLİT ÜRÜN ARAŞTIRMA RAPORU
                            </h2>
                            <table style="width: 100%; border-collapse: collapse;">
                                <tr>
                                    <td style="padding: 3px 8px 3px 0; font-size: 11.5px; font-weight: bold; color: #333;">Rapor No:</td>
                                    <td style="padding: 3px 0; font-size: 11.5px; color: #666;">${escapeHtml(refNo)}</td>
                                </tr>
                                <tr>
                                    <td style="padding: 3px 8px 3px 0; font-size: 11.5px; font-weight: bold; color: #333;">Rapor Tarihi:</td>
                                    <td style="padding: 3px 0; font-size: 11.5px; color: #1e3c72; font-weight: bold;">${escapeHtml(todayTR)}</td>
                                </tr>
                                <tr>
                                    <td style="padding: 3px 8px 3px 0; font-size: 11.5px; font-weight: bold; color: #333;">Rapor Statüsü:</td>
                                    <td style="padding: 3px 0; font-size: 11.5px; color: #666;">${isPreliminaryDraft ? 'Ön İstihbarat Taraması' : 'Onaylı İhlal Dosyası'}</td>
                                </tr>
                            </table>
                        </div>
                    </div>

                    <!-- Müvekkil ve Korunan Marka Künyesi -->
                    <div style="display: flex; justify-content: space-between; align-items: center; background: #f8fafd; border: 1px solid #dce4f2; border-left: 4px solid #1e3c72; border-radius: 6px; padding: 14px 18px; margin-bottom: 22px;">
                        <div>
                            <div style="font-size: 11px; color: #666; text-transform: uppercase; font-weight: bold; margin-bottom: 4px;">Korunan Marka & Hak Sahibi Künyesi</div>
                            <div style="font-size: 15px; font-weight: bold; color: #1e3c72; margin-bottom: 3px;">${escapeHtml(prof.brand_name)}</div>
                            <div style="font-size: 12px; color: #333;"><strong>Hak Sahibi / Müvekkil:</strong> ${escapeHtml(client?.name || '-')}</div>
                            <div style="font-size: 11.5px; color: #666; margin-top: 2px;">
                                ${prof.application_number ? `<strong>Tescil / Başvuru No:</strong> ${escapeHtml(prof.application_number)} &nbsp;·&nbsp; ` : ''}
                                ${prof.nice_classes ? `<strong>Nice Sınıfları:</strong> ${escapeHtml(prof.nice_classes)}` : ''}
                            </div>
                        </div>
                        ${brandLogoB64 ? `<img src="${brandLogoB64}" style="max-height: 64px; max-width: 130px; object-fit: contain; background: #fff; border: 1px solid #e2e8f0; border-radius: 6px; padding: 5px;">` : ''}
                    </div>

                    <!-- Yönetici Özeti Metni -->
                    <div style="font-size: 12px; color: #444; line-height: 1.6; margin-bottom: 20px;">
                        Türkiye pazarında e-ticaret pazaryerleri, çevrimiçi ilan platformları, bağımsız web siteleri ve saha kaynakları üzerinde <strong>"${escapeHtml(prof.brand_name)}"</strong> markasına yönelik gerçekleştirilen marka koruma ve taklit ürün araştırması neticesinde, yetkili dağıtım ağı dışında yer alan toplam <strong>${items.length} adet</strong> şüpheli/ihlal niteliğinde satış ve kullanım tespit edilerek delillendirilmiştir.
                    </div>

                    <!-- Özet Risk Metrikleri -->
                    <table style="width: 100%; border-collapse: separate; border-spacing: 8px 0; margin: 0 -8px 20px -8px;">
                        <tr>
                            <td style="width: 25%; background: #f8fafc; border: 1px solid #cbd5e1; border-radius: 6px; padding: 12px; text-align: center;">
                                <div style="font-size: 10.5px; color: #64748b; font-weight: bold;">TOPLAM BULGU</div>
                                <div style="font-size: 20px; font-weight: bold; color: #1e3c72; margin-top: 4px;">${items.length}</div>
                            </td>
                            <td style="width: 25%; background: #fef2f2; border: 1px solid #fca5a5; border-radius: 6px; padding: 12px; text-align: center;">
                                <div style="font-size: 10.5px; color: #b91c1c; font-weight: bold;">KRİTİK RİSK (80+)</div>
                                <div style="font-size: 20px; font-weight: bold; color: #b91c1c; margin-top: 4px;">${critCnt}</div>
                            </td>
                            <td style="width: 25%; background: #fff7ed; border: 1px solid #fdba74; border-radius: 6px; padding: 12px; text-align: center;">
                                <div style="font-size: 10.5px; color: #c2410c; font-weight: bold;">YÜKSEK RİSK (60-79)</div>
                                <div style="font-size: 20px; font-weight: bold; color: #c2410c; margin-top: 4px;">${highCnt}</div>
                            </td>
                            <td style="width: 25%; background: #fefce8; border: 1px solid #fde047; border-radius: 6px; padding: 12px; text-align: center;">
                                <div style="font-size: 10.5px; color: #854d0e; font-weight: bold;">ORTA / İZLEME</div>
                                <div style="font-size: 20px; font-weight: bold; color: #854d0e; margin-top: 4px;">${medLowCnt}</div>
                            </td>
                        </tr>
                    </table>

                    <!-- Platform Dağılım Tablosu -->
                    <h4 style="font-size: 12.5px; color: #1e3c72; font-weight: bold; margin: 0 0 8px 0; text-transform: uppercase;">Tespitlerin Platform / Kanal Dağılımı</h4>
                    <table style="width: 100%; border-collapse: collapse; margin-bottom: 14px;">
                        <thead>
                            <tr>
                                <th style="background: #f4f4f4; padding: 7px 10px; border-top: 2px solid #ddd; border-bottom: 2px solid #ddd; text-align: left; font-size: 11.5px; color: #333;">Platform / Kanal</th>
                                <th style="background: #f4f4f4; padding: 7px 10px; border-top: 2px solid #ddd; border-bottom: 2px solid #ddd; text-align: center; font-size: 11.5px; color: #333;">Tespit Sayısı</th>
                                <th style="background: #f4f4f4; padding: 7px 10px; border-top: 2px solid #ddd; border-bottom: 2px solid #ddd; text-align: right; font-size: 11.5px; color: #333;">Pay (%)</th>
                            </tr>
                        </thead>
                        <tbody>${platRowsHtml}</tbody>
                    </table>

                    ${repeatSellersHtml}

                    <!-- Genel Hukuki Strateji Çerçevesi -->
                    <div style="margin-top: 18px; padding: 14px 16px; background: #f9f9f9; border: 1px solid #e5e7eb; border-radius: 6px; font-size: 11.5px; color: #444; line-height: 1.55;">
                        <strong style="color:#1e3c72; display:block; margin-bottom:5px;">6769 Sayılı Sınai Mülkiyet Kanunu (SMK) Kapsamında Önerilen Eylem Planı:</strong>
                        1. <strong>Çevrimiçi Yayından Kaldırma (Notice & Takedown):</strong> E-ticaret pazaryerlerindeki (Trendyol, Hepsiburada, N11 vb.) taklit ve yetkisiz logo içeren ilanlara karşı tescil belgesiyle fikri mülkiyet ihlal bildirimi yapılarak ilanların ivedi kaldırılması.<br>
                        2. <strong>Noter e-Tespit & İhtarname:</strong> Markayı alan adında veya mağaza unvanında kullanarak yetkili servis/bayi izlenimi yaratan bağımsız sitelere ve tekrarlayan satıcılara Noter Birliği e-Tespit tutanağı sonrası resmi ihtarname keşide edilmesi.<br>
                        3. <strong>Test Alımı & SMK m.30 Ceza Şikayeti (Arama ve El Koyma):</strong> Ticari stok hacmi yüksek, toptan veya birden çok platformda sahte logolu ürün arz eden satıcılara yönelik test alımı yapılarak Cumhuriyet Başsavcılığı nezdinde arama ve el koyma talepli suç duyurusunda bulunulması.
                    </div>
                </div>

                <!-- SAYFA 2+: DETAYLI İHLAL VE SATICI DELİL KARTLARI -->
                <div class="html2pdf__page-break" style="page-break-before: always; break-before: page;"></div>

                <div style="padding: 30px 42px 28px 42px; box-sizing: border-box;">
                    <div style="display: flex; justify-content: space-between; align-items: center; padding-bottom: 10px; margin-bottom: 18px; border-bottom: 2px solid #1e3c72;">
                        <h3 style="margin: 0; font-size: 15px; color: #1e3c72; font-weight: bold;">EK-1: TESPİT EDİLEN İHLAL BULGULARI VE SATICI İSTİHBARAT KARTLARI</h3>
                        <span style="font-size: 11px; color: #666;"><strong>Marka:</strong> ${escapeHtml(prof.brand_name)} · <strong>Tarih:</strong> ${escapeHtml(todayTR)}</span>
                    </div>

                    ${dossierCardsHtml}
                </div>

            </div>
        `;
    }

    async exportExcel() {
        if (!this.activeProfile) return;
        const rows = this._getFilteredFindings();
        if (!rows.length) {
            alert('Excel\'e aktarılacak bulgu bulunmuyor.');
            return;
        }

        await loadExternalScript('https://cdnjs.cloudflare.com/ajax/libs/exceljs/4.3.0/exceljs.min.js', () => !!window.ExcelJS);

        const workbook = new window.ExcelJS.Workbook();
        const styleHeader = (sheet) => {
            sheet.getRow(1).eachCell((c) => {
                c.font = { bold: true, color: { argb: 'FFFFFFFF' } };
                c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E3C72' } };
                c.alignment = { vertical: 'middle', wrapText: true };
            });
            sheet.getRow(1).height = 28;
        };

        // Sekme 1: Tüm Bulgular
        const sheet = workbook.addWorksheet('İhlal Bulguları', { views: [{ state: 'frozen', ySplit: 1 }] });
        sheet.columns = [
            { header: '#', key: 'idx', width: 6 },
            { header: 'Risk Skoru', key: 'score', width: 12 },
            { header: 'İhlal Türü', key: 'cat', width: 32 },
            { header: 'Durum', key: 'status', width: 24 },
            { header: 'Platform / Kanal', key: 'platform', width: 20 },
            { header: 'Ürün / Parça Grubu', key: 'group', width: 22 },
            { header: 'İlan Başlığı', key: 'title', width: 45 },
            { header: 'Satış Fiyatı', key: 'price', width: 16 },
            { header: 'Orijinal Ref. Fiyat', key: 'refPrice', width: 18 },
            { header: 'Mağaza / Satıcı Adı', key: 'seller', width: 26 },
            { header: 'Resmi Ticaret Unvanı', key: 'legalTitle', width: 36 },
            { header: 'MERSİS No', key: 'mersis', width: 20 },
            { header: 'VKN / TCKN', key: 'taxNo', width: 16 },
            { header: 'İl / İlçe', key: 'city', width: 20 },
            { header: 'Açık Adres', key: 'address', width: 38 },
            { header: 'Önerilen Hukuki Aksiyon', key: 'action', width: 34 },
            { header: 'Uzman / Hukuki Not', key: 'notes', width: 42 },
            { header: 'Kaynak URL', key: 'url', width: 45 }
        ];
        styleHeader(sheet);

        rows.forEach((f, idx) => {
            sheet.addRow({
                idx: idx + 1,
                score: `${f.risk_score}/100`,
                cat: CATEGORY_LABELS[f.infringement_category] || f.infringement_category,
                status: STATUS_META[f.status]?.label || f.status,
                platform: f.platform,
                group: f.matched_product_group || '-',
                title: f.listing_title,
                price: formatPriceTR(f.detected_price, f.currency),
                refPrice: formatPriceTR(f.reference_original_price, f.currency),
                seller: f.seller_name || '-',
                legalTitle: f.seller_legal_title || '-',
                mersis: f.seller_mersis_no || '-',
                taxNo: f.seller_tax_no || '-',
                city: f.seller_city || '-',
                address: f.seller_address || '-',
                action: f.recommended_action || '-',
                notes: f.lawyer_notes || f.ai_assessment || '-',
                url: f.listing_url || '-'
            });
        });

        // Sekme 2: Satıcı İstihbarat Özeti
        const sellerSheet = workbook.addWorksheet('Satıcı İstihbarat Özeti', { views: [{ state: 'frozen', ySplit: 1 }] });
        sellerSheet.columns = [
            { header: 'Mağaza / Satıcı Adı', key: 'seller', width: 30 },
            { header: 'Tespit Edilen İlan Sayısı', key: 'cnt', width: 22 },
            { header: 'En Yüksek Risk Skoru', key: 'maxScore', width: 20 },
            { header: 'Aktif Olduğu Platformlar', key: 'platforms', width: 30 },
            { header: 'Resmi Ticaret Unvanı', key: 'legalTitle', width: 38 },
            { header: 'MERSİS No', key: 'mersis', width: 20 },
            { header: 'VKN / TCKN', key: 'taxNo', width: 16 },
            { header: 'İl / İlçe', key: 'city', width: 20 },
            { header: 'Fiziksel Adres', key: 'address', width: 40 }
        ];
        styleHeader(sellerSheet);

        const sellerGroups = new Map();
        rows.forEach((f) => {
            const key = normalizeSellerKey(f.seller_name, f.listing_url) || 'belirsiz';
            if (key === 'belirsiz') return;
            if (!sellerGroups.has(key)) {
                sellerGroups.set(key, {
                    seller: f.seller_name || key,
                    cnt: 0,
                    maxScore: 0,
                    platforms: new Set(),
                    legalTitle: '',
                    mersis: '',
                    taxNo: '',
                    city: '',
                    address: ''
                });
            }
            const g = sellerGroups.get(key);
            g.cnt++;
            if ((Number(f.risk_score) || 0) > g.maxScore) g.maxScore = Number(f.risk_score) || 0;
            if (f.platform) g.platforms.add(f.platform);
            if (!g.legalTitle && f.seller_legal_title) g.legalTitle = f.seller_legal_title;
            if (!g.mersis && f.seller_mersis_no) g.mersis = f.seller_mersis_no;
            if (!g.taxNo && f.seller_tax_no) g.taxNo = f.seller_tax_no;
            if (!g.city && f.seller_city) g.city = f.seller_city;
            if (!g.address && f.seller_address) g.address = f.seller_address;
        });

        Array.from(sellerGroups.values())
            .sort((a, b) => b.cnt - a.cnt || b.maxScore - a.maxScore)
            .forEach((g) => {
                sellerSheet.addRow({
                    seller: g.seller,
                    cnt: g.cnt,
                    maxScore: `${g.maxScore}/100`,
                    platforms: Array.from(g.platforms).join(', '),
                    legalTitle: g.legalTitle || '-',
                    mersis: g.mersis || '-',
                    taxNo: g.taxNo || '-',
                    city: g.city || '-',
                    address: g.address || '-'
                });
            });

        sheet.autoFilter = { from: 'A1', to: 'R1' };
        sellerSheet.autoFilter = { from: 'A1', to: 'I1' };

        const buffer = await workbook.xlsx.writeBuffer();
        const todayISO = new Date().toISOString().slice(0, 10);
        downloadBlob(
            new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }),
            `Ihlal_Analizi_${sanitizeFileName(this.activeProfile.brand_name)}_${todayISO}.xlsx`
        );
    }
}

window.InfringementAnalysisApp = new InfringementAnalysisController();
