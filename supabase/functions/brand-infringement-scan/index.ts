// supabase/functions/brand-infringement-scan/index.ts
// IPGATE - Hibrit Marka İhlal, Kurumsal Unvan ve Taklit Ürün Araştırma Motoru (v7)
//
// v7 Yenilikleri (MESA / RAST GRUP Kurumsal & Hizmet Markaları + E-Ticaret Çift Motor Mimarisi):
// 1) Akıllı Mod Tespiti (E-Ticaret Ürün Modu vs. Kurumsal / Hizmet & Firma Unvanı Modu):
//    - Profilde `sector_mode === "corporate_service"` seçiliyse VEYA hedef platformlarda e-ticaret pazaryeri
//      seçilmeyip sadece `independent_web` / `sahibinden` / `instagram` seçilmişse (örn. MESA, RAST GRUP inşaat/hizmet profilleri),
//      sorgular Google Shopping yerine doğrudan yüksek hacimli Google Web Arama (`/search`, sorgu başı 20-30 sonuç) motoruna yönlendirilir!
//    - Çoklu bağlam kelimelerinin tamamı (`inşaat`, `yapı`, `gayrimenkul`, `residence`, `grup`, `mimarlık` vb.) taranarak
//      `mesaagroupinsaat.com.tr`, `bymesa.com.tr`, `mekan360.com/...`, rehber ve firma siteleri eksiksiz yakalanır.
// 2) Türkçe Karakter / ASCII Katlama (`foldTR`):
//    - `"inşaat"` ile `"insaat"`, `"yapı"` ile `"yapi"`, `"şirket"` ile `"sirket"` URL ve başlıklarda birebir eşleşir.
// 3) Domain Çeşitlendirme Koruması:
//    - Tek bir resmi sitenin (örn. `mesaholding.com.tr`) 20 alt sayfasının tüm kotayı doldurması engellendi (domain başına maks. 2 sayfa);
//      böylece 35-45 farklı firma ve web sitesi tek taramada havuza düşer.
// 4) Kurumsal Slogan `<h1>` Koruması ve Tam Türkçe HTML Entity Çözümleme (`&ouml;`, `&uuml;`, `&ccedil;`, `&#x27;` vb.):
//    - Kurumsal sitelerde `<h1>` etiketi markayı içermeyen bir reklam sloganıysa ("Yapıları, inşaat sektörünün...") Serper'ın
//      gerçek firma/sayfa başlığını ezmesi engellendi.
// 5) Sahibinden Login Yönlendirmesi (`secure.sahibinden.com/giris?return_url=...`) otomatik temizlenerek doğrudan mağaza linkine çevrilir.

import { serve } from "https://deno.land/std@0.192.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.39.3";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

const DEFAULT_COMMERCIAL_PLATFORMS = [
  "trendyol",
  "hepsiburada",
  "n11",
  "amazon",
  "pazarama",
  "pttavm",
  "ciceksepeti",
  "akakce_cimri",
  "sahibinden",
  "independent_web",
];

const ECOMMERCE_MARKETPLACE_KEYS = new Set([
  "trendyol",
  "hepsiburada",
  "n11",
  "amazon",
  "pazarama",
  "pttavm",
  "ciceksepeti",
  "akakce_cimri",
]);

const PLATFORM_DEFS: Record<string, { label: string; domains: string[]; optionalC2C?: boolean }> = {
  trendyol: { label: "Trendyol", domains: ["trendyol.com"] },
  hepsiburada: { label: "Hepsiburada", domains: ["hepsiburada.com"] },
  n11: { label: "N11", domains: ["n11.com"] },
  amazon: { label: "Amazon TR", domains: ["amazon.com.tr"] },
  pazarama: { label: "Pazarama", domains: ["pazarama.com"] },
  pttavm: { label: "PttAVM", domains: ["pttavm.com"] },
  ciceksepeti: { label: "Çiçeksepeti", domains: ["ciceksepeti.com"] },
  akakce_cimri: { label: "Akakçe / Cimri", domains: ["akakce.com", "cimri.com"] },
  sahibinden: { label: "Sahibinden", domains: ["sahibinden.com"] },
  independent_web: { label: "Bağımsız Web / Firma", domains: [] },
  dolap_gardrops: { label: "Dolap / Gardrops / Letgo", domains: ["dolap.com", "gardrops.com", "letgo.com"], optionalC2C: true },
  instagram: { label: "Instagram", domains: ["instagram.com"], optionalC2C: true },
};

interface ProductRule {
  group_name: string;
  keywords: string;
  min_price?: number | null;
  always_high_risk?: boolean;
}

interface RawCandidate {
  title: string;
  url: string;
  price?: number | null;
  currency?: string;
  seller_name?: string;
  seller_store_url?: string;
  image_url?: string;
  snippet?: string;
  platform_hint?: string;
  from_shopping?: boolean;
}

interface PageVerificationResult {
  finalUrl: string;
  fetchSucceeded: boolean;
  httpStatus: number;
  isDeadOrOutOfStock: boolean;
  deadReason?: string;
  verifiedTitle?: string;
  livePrice?: number | null;
  liveSeller?: string;
  ogImage?: string;
}

function normTR(val: unknown): string {
  return String(val ?? "")
    .toLocaleLowerCase("tr-TR")
    .replace(/\s+/g, " ")
    .trim();
}

// Türkçe karakterleri ASCII karşılıklarına katlar ("inşaat" === "insaat", "yapı" === "yapi")
function foldTR(val: unknown): string {
  return normTR(val)
    .replace(/ğ/g, "g")
    .replace(/ü/g, "u")
    .replace(/ş/g, "s")
    .replace(/ı/g, "i")
    .replace(/i̇/g, "i")
    .replace(/ö/g, "o")
    .replace(/ç/g, "c");
}

function decodeHtmlEntities(str: string): string {
  const namedMap: Record<string, string> = {
    "&amp;": "&",
    "&quot;": '"',
    "&#39;": "'",
    "&apos;": "'",
    "&lsquo;": "'",
    "&rsquo;": "'",
    "&ldquo;": '"',
    "&rdquo;": '"',
    "&nbsp;": " ",
    "&ndash;": "-",
    "&mdash;": "—",
    "&bull;": "•",
    "&lt;": "<",
    "&gt;": ">",
    "&ouml;": "ö",
    "&Ouml;": "Ö",
    "&uuml;": "ü",
    "&Uuml;": "Ü",
    "&ccedil;": "ç",
    "&Ccedil;": "Ç",
    "&scedil;": "ş",
    "&Scedil;": "Ş",
    "&gbreve;": "ğ",
    "&Gbreve;": "Ğ",
    "&inodot;": "ı",
    "&Idot;": "İ",
  };
  return String(str || "").replace(/&[a-zA-Z0-9#]+;/g, (entity) => {
    if (namedMap[entity] !== undefined) return namedMap[entity];
    const lower = entity.toLowerCase();
    if (namedMap[lower] !== undefined) return namedMap[lower];
    const hexMatch = entity.match(/^&#x([0-9a-fA-F]+);$/i);
    if (hexMatch) {
      const code = parseInt(hexMatch[1], 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : entity;
    }
    const decMatch = entity.match(/^&#(\d+);$/);
    if (decMatch) {
      const code = parseInt(decMatch[1], 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : entity;
    }
    return entity;
  });
}

function toStringArray(val: unknown): string[] {
  if (!val) return [];
  if (Array.isArray(val)) return val.map((x) => String(x ?? "").trim()).filter(Boolean);
  if (typeof val === "string") {
    try {
      const parsed = JSON.parse(val);
      if (Array.isArray(parsed)) return parsed.map((x) => String(x ?? "").trim()).filter(Boolean);
    } catch (_) {}
    return val.split(/[,;\n]+/).map((x) => x.trim()).filter(Boolean);
  }
  return [];
}

// Profilin Kurumsal / Hizmet & Ticaret Unvanı odaklı olup olmadığını tespit eder
function isCorporateOrServiceProfile(profile: any, selectedPlatforms: string[]): boolean {
  if (profile.sector_mode === "corporate_service") return true;

  // Eğer hiçbir e-ticaret pazaryeri (Trendyol, HB, N11, Amazon, Akakçe vb.) seçilmemişse (örn. MESA & RAST GRUP: sadece independent_web, sahibinden, instagram)
  const hasAnyEcommerceMp = selectedPlatforms.some((p) => ECOMMERCE_MARKETPLACE_KEYS.has(p));
  if (!hasAnyEcommerceMp) return true;

  return false;
}

function parsePriceNumber(raw: unknown): number | null {
  if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) return Number(raw.toFixed(2));
  if (!raw) return null;
  const str = String(raw).trim();
  const cleaned = str.replace(/[^\d.,]/g, "");
  if (!cleaned) return null;

  let normalized = cleaned;
  if (cleaned.includes(".") && cleaned.includes(",")) {
    if (cleaned.lastIndexOf(",") > cleaned.lastIndexOf(".")) {
      normalized = cleaned.replace(/\./g, "").replace(",", ".");
    } else {
      normalized = cleaned.replace(/,/g, "");
    }
  } else if (cleaned.includes(",")) {
    const parts = cleaned.split(",");
    normalized = parts[parts.length - 1].length <= 2
      ? cleaned.replace(",", ".")
      : cleaned.replace(/,/g, "");
  } else if (cleaned.includes(".")) {
    const parts = cleaned.split(".");
    normalized = parts[parts.length - 1].length === 3 && parts.length > 1
      ? cleaned.replace(/\./g, "")
      : cleaned;
  }

  const num = Number(normalized);
  return Number.isFinite(num) && num > 1 && num < 50_000_000 ? Number(num.toFixed(2)) : null;
}

function extractPriceFromText(text: string): number | null {
  if (!text) return null;
  const regex = /(\d{1,3}(?:[.\s]\d{3})*(?:,\d{1,2})?|\d+(?:[.,]\d{1,2})?)\s*(?:TL|TRY|₺)/gi;
  let m;
  while ((m = regex.exec(text)) !== null) {
    const p = parsePriceNumber(m[1]);
    if (p && p >= 5) return p;
  }
  return null;
}

const BARE_SHARED_PLATFORMS = new Set([
  "facebook", "facebook.com", "fb.com",
  "linkedin", "linkedin.com",
  "instagram", "instagram.com",
  "youtube", "youtube.com",
  "twitter", "twitter.com", "x.com",
  "trendyol", "trendyol.com",
  "hepsiburada", "hepsiburada.com",
  "n11", "n11.com",
  "sahibinden", "sahibinden.com",
  "amazon", "amazon.com.tr", "amazon.com",
  "dolap", "dolap.com", "gardrops", "gardrops.com", "letgo", "letgo.com",
  "akakce", "akakce.com", "cimri", "cimri.com",
  "pazarama", "pazarama.com", "pttavm", "pttavm.com", "ciceksepeti", "ciceksepeti.com"
]);

function normalizeWhitelistToken(raw: string): { folded: string; compact: string; hasPath: boolean; isBarePlatform: boolean } {
  let s = foldTR(raw)
    .replace(/^https?:\/\//, "")
    .replace(/^(?:www|m|mobile|web|tr-tr|tr|en-gb)\./, "")
    .replace(/[?#].*$/, "")
    .replace(/\/+$/, "")
    .trim();
  if (s.startsWith("fb.com/")) s = "facebook.com/" + s.slice(7);
  const isBarePlatform = BARE_SHARED_PLATFORMS.has(s);
  return {
    folded: s,
    compact: s.replace(/[^a-z0-9]/g, ""),
    hasPath: s.includes("/"),
    isBarePlatform,
  };
}

function extractSocialOrStoreChannel(rawUrl: string): string {
  try {
    const u = new URL(rawUrl);
    let host = u.hostname.toLowerCase().replace(/^(?:www|m|mobile|web|tr-tr|tr|en-gb)\./, "");
    if (host === "fb.com") host = "facebook.com";
    const decodedPath = (() => {
      try { return decodeURIComponent(u.pathname); }
      catch (_) { return u.pathname; }
    })();
    const segs = decodedPath.split("/").map((s) => s.trim()).filter(Boolean);

    if (host === "facebook.com" || host.endsWith(".facebook.com")) {
      const genericFirst = new Set(["watch", "reel", "reels", "share", "sharer", "photo", "photo.php", "permalink.php", "story.php", "events", "marketplace", "hashtag", "login"]);
      if (segs[0] === "profile.php" && u.searchParams.get("id")) return `facebook.com/profile.php?id=${u.searchParams.get("id")}`;
      if (segs[0] === "groups" && segs[1]) return `facebook.com/groups/${segs[1]}`;
      if (segs[0] === "pages" && segs[1]) return segs[2] && /^\d+$/.test(segs[2]) ? `facebook.com/pages/${segs[1]}/${segs[2]}` : `facebook.com/pages/${segs[1]}`;
      if (segs[0] === "people" && segs[1]) return `facebook.com/people/${segs[1]}`;
      if (segs[0] && !genericFirst.has(segs[0].toLowerCase())) return `facebook.com/${segs[0]}`;
      return "";
    }
    if (host === "linkedin.com" || host.endsWith(".linkedin.com")) {
      if (["company", "in", "school", "showcase"].includes((segs[0] || "").toLowerCase()) && segs[1]) {
        return `linkedin.com/${segs[0].toLowerCase()}/${segs[1]}`;
      }
      if ((segs[0] || "").toLowerCase() === "posts" && segs[1]) {
        const actor = segs[1].split("_")[0];
        if (actor && actor.length >= 2) return `linkedin.com/${actor}`;
      }
      return "";
    }
    if (host === "instagram.com" || host.endsWith(".instagram.com")) {
      const igGeneric = new Set(["p", "reel", "reels", "tv", "explore", "stories", "accounts"]);
      if (segs[0] && !igGeneric.has(segs[0].toLowerCase())) return `instagram.com/${segs[0]}`;
      return "";
    }
    return "";
  } catch (_) {
    return "";
  }
}

function detectPlatformInfo(urlStr: string, fallbackHint = "", isCorporateMode = false): { key: string; label: string } {
  const lower = String(urlStr || "").toLowerCase();
  if (lower.includes("facebook.com") || lower.includes("fb.com")) {
    return { key: "independent_web", label: "Facebook" };
  }
  if (lower.includes("linkedin.com")) {
    return { key: "independent_web", label: "LinkedIn" };
  }
  for (const [key, def] of Object.entries(PLATFORM_DEFS)) {
    for (const dom of def.domains) {
      if (lower.includes(dom)) {
        if (dom === "akakce.com") return { key, label: "Akakçe" };
        if (dom === "cimri.com") return { key, label: "Cimri" };
        if (dom === "dolap.com") return { key, label: "Dolap" };
        if (dom === "gardrops.com") return { key, label: "Gardrops" };
        if (dom === "letgo.com") return { key, label: "Letgo" };
        return { key, label: def.label };
      }
    }
  }
  return {
    key: "independent_web",
    label: fallbackHint || (isCorporateMode ? "Kurumsal Web / Firma" : "Bağımsız E-Ticaret"),
  };
}

function isPlatformAllowed(urlStr: string, selectedPlatforms: string[]): boolean {
  const info = detectPlatformInfo(urlStr);
  if (info.key === "dolap_gardrops" && !selectedPlatforms.includes("dolap_gardrops")) return false;
  if (info.key === "instagram" && !selectedPlatforms.includes("instagram")) return false;
  if (info.key !== "independent_web" && !selectedPlatforms.includes(info.key)) return false;
  if (info.key === "independent_web" && !selectedPlatforms.includes("independent_web") && !selectedPlatforms.includes("akakce_cimri")) {
    return false;
  }
  return true;
}

function canonicalizeUrl(rawUrl: string): string {
  try {
    let targetStr = rawUrl.trim();
    const initialUrl = new URL(targetStr);
    // Sahibinden login yönlendirme duvarındaki gerçek mağaza/ilan URL'sini çıkar
    if (
      initialUrl.hostname.includes("sahibinden.com") &&
      initialUrl.pathname.includes("/giris") &&
      initialUrl.searchParams.get("return_url")
    ) {
      targetStr = decodeURIComponent(initialUrl.searchParams.get("return_url")!);
    }

    const u = new URL(targetStr);
    [
      "utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content",
      "gclid", "srsltid", "fbclid", "boutiqueId", "v"
    ].forEach((p) => u.searchParams.delete(p));
    return u.toString().replace(/\/$/, "");
  } catch (_) {
    return String(rawUrl || "").trim();
  }
}

function getRootHost(rawUrl: string): string {
  try {
    return new URL(rawUrl).hostname.toLowerCase().replace(/^www\./, "");
  } catch (_) {
    return "";
  }
}

function isNonProductOrGenericUrl(rawUrl: string, isCorporateMode = false): boolean {
  try {
    const u = new URL(rawUrl);
    const host = u.hostname.toLowerCase();
    const path = u.pathname.replace(/\/+/g, "/").trim().toLowerCase();

    // Bilgi / sözlük / haber / resmi kurum / genel sosyal ağ gürültüsünü ele
    const alwaysBlockedDomains = [
      "wikipedia.org", "eksisozluk.com", "sikayetvar.com", "youtube.com",
      "twitter.com", "x.com", "tiktok.com", "pinterest.com",
      "gov.tr", "edu.tr", "kap.org.tr", "kariyer.net", "yenibiris.com",
      "hurriyet.com.tr", "milliyet.com.tr", "sabah.com.tr", "sozcu.com.tr",
      "haberturk.com", "ntv.com.tr", "cnnturk.com", "ensonhaber.com", "emlakkulisi.com"
    ];
    if (alwaysBlockedDomains.some((d) => host === d || host.endsWith(`.${d}`))) return true;

    // Kurumsal modda değilsek Facebook/LinkedIn'i de ele; kurumsal modda ise firma sayfaları bazen faydalı olabilir ama bağımsız web önceliklidir
    if (!isCorporateMode && (host.includes("facebook.com") || host.includes("linkedin.com"))) {
      return true;
    }

    const knownMps = [
      "trendyol.com", "hepsiburada.com", "n11.com", "sahibinden.com",
      "amazon.com.tr", "pazarama.com", "pttavm.com", "ciceksepeti.com",
      "akakce.com", "cimri.com", "dolap.com", "gardrops.com", "letgo.com", "google.com"
    ];
    const isKnownMp = knownMps.some((m) => host === m || host.endsWith(`.${m}`));
    if (isKnownMp) {
      // Sahibinden alt alan adı mağazalarına (örn: mesainsaatemlakmamak.sahibinden.com) izin ver!
      const isSahibindenSubdomainStore = host.endsWith(".sahibinden.com") && host !== "www.sahibinden.com" && host !== "secure.sahibinden.com";
      if (!isSahibindenSubdomainStore && (!path || path === "/")) return true;

      if (path === "/sr" || path === "/arama" || path === "/ara" || path === "/s" || path.startsWith("/s/") || path.startsWith("/b/")) {
        return true;
      }
      if (host.includes("amazon.com.tr") && !path.includes("/dp/") && !path.includes("/gp/product/")) {
        return true;
      }
      if (!isCorporateMode) {
        if (host.includes("trendyol.com") && !path.includes("-p-")) return true;
        if (host.includes("hepsiburada.com") && (path.includes("-c-") || path.startsWith("/ara")) && !path.includes("-p-") && !path.includes("-pm-")) {
          return true;
        }
        if (host.includes("n11.com") && !path.includes("/urun/")) return true;
      }
    }

    return false;
  } catch (_) {
    return true;
  }
}

async function sha256Short(input: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input.toLowerCase().trim()));
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 32);
}

// ==================== CANLI SAYFA, STOK, BAŞLIK VE JSON-LD DOĞRULAYICI ====================
function parseJsonLdProducts(html: string): {
  name?: string;
  price?: number | null;
  availability?: string;
  seller?: string;
  image?: string;
} {
  const result: { name?: string; price?: number | null; availability?: string; seller?: string; image?: string } = {};
  const scriptRegex = /<script[^>]+type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let match;

  const inspectNode = (node: any) => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) {
      node.forEach(inspectNode);
      return;
    }
    if (node["@graph"] && Array.isArray(node["@graph"])) {
      node["@graph"].forEach(inspectNode);
    }

    const rawType = node["@type"];
    const types = Array.isArray(rawType) ? rawType.map(String) : [String(rawType || "")];
    const isProduct = types.some((t) => t.toLowerCase().includes("product"));

    if (isProduct) {
      if (!result.name && node.name) result.name = decodeHtmlEntities(String(node.name).trim());
      if (!result.image && node.image) {
        const img = Array.isArray(node.image) ? node.image[0] : node.image;
        result.image = typeof img === "string" ? img : (img?.url || img?.contentUrl || "");
      }

      const offersRaw = node.offers;
      const offersList = Array.isArray(offersRaw)
        ? offersRaw
        : (offersRaw?.offers && Array.isArray(offersRaw.offers) ? offersRaw.offers : (offersRaw ? [offersRaw] : []));

      if (offersRaw && !Array.isArray(offersRaw)) {
        const directPrice = parsePriceNumber(offersRaw.price ?? offersRaw.lowPrice ?? offersRaw.highPrice);
        if (directPrice && !result.price) result.price = directPrice;
        if (offersRaw.availability && !result.availability) result.availability = String(offersRaw.availability);
        if (offersRaw.seller?.name && !result.seller) result.seller = decodeHtmlEntities(String(offersRaw.seller.name));
      }

      for (const off of offersList) {
        if (!off || typeof off !== "object") continue;
        const p = parsePriceNumber(off.price ?? off.lowPrice ?? off.priceSpecification?.price);
        if (p && !result.price) result.price = p;
        if (off.availability) {
          const av = String(off.availability);
          if (!result.availability || av.toLowerCase().includes("instock")) {
            result.availability = av;
          }
        }
        if (off.seller?.name && !result.seller) {
          result.seller = decodeHtmlEntities(String(off.seller.name));
        }
      }
    }
  };

  while ((match = scriptRegex.exec(html)) !== null) {
    const rawJson = match[1]?.trim();
    if (!rawJson) continue;
    try {
      const parsed = JSON.parse(rawJson);
      inspectNode(parsed);
    } catch (_) {}
  }

  return result;
}

function isGenericOrBotTitle(title: string): boolean {
  const t = normTR(decodeHtmlEntities(title));
  if (!t || t.length < 3) return true;
  const exactOrGeneric = [
    "amazon.com.tr",
    "amazon.com.tr:",
    "amazon.com",
    "trendyol",
    "trendyol.com",
    "hepsiburada",
    "hepsiburada.com",
    "n11",
    "n11.com",
    "sahibinden.com",
    "akakçe",
    "akakce.com",
    "cimri",
    "cimri.com",
    "pazarama",
    "pttavm",
    "çiçeksepeti",
    "anasayfa",
    "ana sayfa",
    "home",
    "homepage",
    "hoşgeldiniz",
    "welcome",
  ];
  if (exactOrGeneric.includes(t)) return true;

  const botMarkers = [
    "just a moment",
    "attention required",
    "access denied",
    "robot check",
    "captcha",
    "bot doğrulama",
    "güvenlik doğrulaması",
    "olağandışı trafik",
    "ürün grubu:",
    "üye girişi",
  ];
  return botMarkers.some((m) => t.includes(m));
}

function isCategoryStyleTitle(title: string): boolean {
  const t = normTR(decodeHtmlEntities(title));
  if (!t) return true;
  const catTokens = [
    "ürün grubu:",
    "fiyatları ve modelleri",
    "modelleri ve fiyatları",
    "çeşitleri ve fiyatları",
    "kampanyaları",
  ];
  return catTokens.some((c) => t.includes(c));
}

async function verifyAndEnrichProductPage(rawUrl: string, isCorporateMode = false): Promise<PageVerificationResult> {
  if (!rawUrl || !rawUrl.startsWith("http")) {
    return { finalUrl: rawUrl, fetchSucceeded: false, httpStatus: 0, isDeadOrOutOfStock: true, deadReason: "Geçersiz URL" };
  }

  const isRedirector = rawUrl.includes("vertexaisearch.cloud.google.com") || rawUrl.includes("google.com/url");

  try {
    const res = await fetch(rawUrl, {
      method: "GET",
      redirect: "follow",
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
        "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
        "Accept-Language": "tr-TR,tr;q=0.9,en-US;q=0.7",
      },
      signal: AbortSignal.timeout(isRedirector ? 3800 : 2800),
    });

    const finalUrl = canonicalizeUrl(res.url || rawUrl);

    if (res.status === 404 || res.status === 410) {
      return {
        finalUrl,
        fetchSucceeded: true,
        httpStatus: res.status,
        isDeadOrOutOfStock: true,
        deadReason: `Sayfa mevcut değil (HTTP ${res.status})`,
      };
    }

    if (!res.ok) {
      return {
        finalUrl,
        fetchSucceeded: false,
        httpStatus: res.status,
        isDeadOrOutOfStock: false,
      };
    }

    if (isNonProductOrGenericUrl(finalUrl, isCorporateMode)) {
      return {
        finalUrl,
        fetchSucceeded: true,
        httpStatus: res.status,
        isDeadOrOutOfStock: true,
        deadReason: "Genel veya haber/bilgi sayfasına yönlendirildi",
      };
    }

    const htmlChunk = (await res.text()).slice(0, 120000);
    const ld = parseJsonLdProducts(htmlChunk);

    if (!isCorporateMode && ld.availability) {
      const avLower = ld.availability.toLowerCase();
      if (
        (avLower.includes("outofstock") || avLower.includes("soldout") || avLower.includes("discontinued")) &&
        !avLower.includes("instock")
      ) {
        return {
          finalUrl,
          fetchSucceeded: true,
          httpStatus: res.status,
          isDeadOrOutOfStock: true,
          deadReason: "Ürün stokta yok / tükendi (OutOfStock)",
        };
      }
    }

    const ogTitleMatch = htmlChunk.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i)
      || htmlChunk.match(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:title["']/i);
    const h1Match = htmlChunk.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i);
    const titleTagMatch = htmlChunk.match(/<title[^>]*>([\s\S]*?)<\/title>/i);

    const cleanH1 = h1Match?.[1] ? decodeHtmlEntities(h1Match[1].replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim()) : "";
    const cleanOgTitle = ogTitleMatch?.[1] ? decodeHtmlEntities(ogTitleMatch[1].trim()) : "";
    const cleanTitleTag = titleTagMatch?.[1] ? decodeHtmlEntities(titleTagMatch[1].replace(/\s+/g, " ").trim()) : "";

    // Kurumsal sitelerde <h1> genellikle reklam sloganıdır ("Yapıları, inşaat sektörünün..."); bu yüzden kurumsal modda <title> ve og:title önceliklidir!
    const bestTitle = isCorporateMode
      ? (cleanTitleTag || cleanOgTitle || ld.name || cleanH1 || "")
      : (ld.name || cleanH1 || cleanOgTitle || cleanTitleTag || "");

    const upperVisibleText = normTR(
      `${cleanTitleTag} ${cleanH1} ${
        htmlChunk
          .slice(0, 30000)
          .replace(/<script[\s\S]*?<\/script>/gi, " ")
          .replace(/<style[\s\S]*?<\/style>/gi, " ")
          .replace(/<[^>]+>/g, " ")
      }`
    );

    const deadPhrases = [
      "bu ilan yayında değildir",
      "ilan yayından kaldırılmıştır",
      "aradığınız ürün bulunamadı",
      "aradığınız sayfa bulunamadı",
      "bu ürün satışa kapalıdır",
      "ürün satıştan kaldırılmıştır",
      "geçici olarak temin edilememektedir",
      "bu ürün tükendi",
      "domain parked",
      "bu alan adı satılıktır",
    ];
    const hitDead = deadPhrases.find((p) => upperVisibleText.includes(p));
    if (hitDead) {
      return {
        finalUrl,
        fetchSucceeded: true,
        httpStatus: res.status,
        isDeadOrOutOfStock: true,
        deadReason: `Aktif olmayan sayfa (${hitDead})`,
      };
    }

    const ogImgMatch = htmlChunk.match(/<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i)
      || htmlChunk.match(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:image["']/i);
    const metaPriceMatch = htmlChunk.match(/<meta[^>]+(?:property|name)=["'](?:product:price:amount|og:price:amount)["'][^>]+content=["']([^"']+)["']/i)
      || htmlChunk.match(/<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["'](?:product:price:amount|og:price:amount)["']/i);

    const livePrice = ld.price ?? (metaPriceMatch?.[1] ? parsePriceNumber(metaPriceMatch[1]) : null);

    if (isGenericOrBotTitle(bestTitle) && !livePrice) {
      return {
        finalUrl,
        fetchSucceeded: false,
        httpStatus: res.status,
        isDeadOrOutOfStock: false,
      };
    }

    return {
      finalUrl,
      fetchSucceeded: true,
      httpStatus: res.status,
      isDeadOrOutOfStock: false,
      verifiedTitle: isGenericOrBotTitle(bestTitle) ? undefined : bestTitle,
      livePrice,
      liveSeller: ld.seller || undefined,
      ogImage: ld.image || (ogImgMatch?.[1] ? ogImgMatch[1].trim() : undefined),
    };
  } catch (_) {
    return {
      finalUrl: canonicalizeUrl(rawUrl),
      fetchSucceeded: false,
      httpStatus: 0,
      isDeadOrOutOfStock: false,
    };
  }
}

// BAŞLIK VE ALAN ADI MARKA DOĞRULAMASI (Türkçe/ASCII katlama + Bitişik Domain Desteği: bymesa.com.tr, mesaagroupinsaat.com.tr)
function isBrandStrictlyInProduct(
  brandName: string,
  candidateTitle: string,
  verifiedPageTitle: string | undefined,
  finalUrl: string,
  fetchSucceeded: boolean,
  isCorporateMode = false
): boolean {
  const bFold = foldTR(brandName);
  if (!bFold) return true;

  const tokens = bFold.split(/\s+/).filter((t) => t.length >= 2);
  const primaryToken = tokens[0] || bFold;
  const compactBrand = bFold.replace(/[^a-z0-9]/g, "");

  const hasBrandInText = (txt: string, allowSubstringInCompound = false): boolean => {
    const f = foldTR(txt);
    if (!f) return false;
    if (f.includes(bFold)) {
      // Kısa markalarda (örn. "adel") "model" gibi kelimelerin içindeki tesadüfi heceyi engellemek için kelime sınırı kontrolü
      if (!allowSubstringInCompound && tokens.length === 1 && primaryToken.length <= 4) {
        const escaped = primaryToken.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const wb = new RegExp(`(^|[^a-z0-9])${escaped}([^a-z0-9]|$)`, "i");
        if (wb.test(f)) return true;
        // "bymesa", "mesagrup", "mesainsaat" gibi yaygın Türkçe/İngilizce eklerle bitişik yazılmış marka kullanımlarına izin ver!
        const compoundPrefixes = "(?:by|my|oz|öz|yeni|grup|group|pro|oto|e|tr)";
        const compoundSuffixes = "(?:grup|group|insaat|yapi|konut|gayrimenkul|emlak|mimarlik|muhendislik|holding|otel|hotel|park|ofis|villa|auto|oto|parca|market|store|shop|tr|com)";
        const compoundRegex = new RegExp(
          `(^|[^a-z0-9])(?:${compoundPrefixes}${escaped}|${escaped}[a-z]?${compoundSuffixes})([^a-z0-9]|$)`,
          "i"
        );
        return compoundRegex.test(f);
      }
      return true;
    }

    const compactTxt = f.replace(/[^a-z0-9]/g, "");
    if (allowSubstringInCompound && compactBrand.length >= 3 && compactTxt.includes(compactBrand)) {
      return true;
    }
    return false;
  };

  const decodedUrl = (() => {
    try { return decodeURIComponent(finalUrl); }
    catch (_) { return finalUrl; }
  })();
  const host = getRootHost(finalUrl);

  // Domain adında bitişik marka kullanımı varsa (bymesa.com.tr, mesaagroupinsaat.com.tr, mesainsaat.com) doğrudan geçerlidir!
  if (compactBrand.length >= 3 && foldTR(host).replace(/[^a-z0-9]/g, "").includes(compactBrand)) {
    return true;
  }

  // URL path içinde bitişik kullanım varsa (örn: mekan360.com/sanaltur_mesainsaat_16756.html)
  if (isCorporateMode && hasBrandInText(decodedUrl, true)) {
    return true;
  }

  if (fetchSucceeded && verifiedPageTitle && verifiedPageTitle.length >= 3) {
    return (
      hasBrandInText(verifiedPageTitle, isCorporateMode) ||
      hasBrandInText(candidateTitle, isCorporateMode) ||
      hasBrandInText(decodedUrl, false)
    );
  }

  return hasBrandInText(candidateTitle, isCorporateMode) || hasBrandInText(decodedUrl, false);
}

// ==================== MOTOR 1: SERPER.DEV (ÇİFT MOTOR: E-TİCARET SHOPPING + KURUMSAL WEB ARAMA) ====================
function sanitizeSerperFreeQuery(raw: string): string {
  return String(raw || "")
    .replace(/\b(?:site|intitle|inurl|filetype|allintitle):[^\s)]*/gi, " ")
    .replace(/["'()|]/g, " ")
    .replace(/(^|\s)-[a-zA-Z0-9çğıöşüÇĞİÖŞÜ]+/g, " ")
    .replace(/\b(?:OR|AND)\b/g, " ")
    .replace(/[:+]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

async function discoverViaSerper(
  serperKey: string,
  brandName: string,
  selectedPlatforms: string[],
  contextKeywords: string[],
  _negativeKeywords: string[],
  productRules: ProductRule[],
  customQuery = "",
  isCorporateMode = false,
  diagnostics: string[] = []
): Promise<RawCandidate[]> {
  const candidates: RawCandidate[] = [];
  const cleanBrand = sanitizeSerperFreeQuery(brandName);
  const cleanContext = contextKeywords.map(sanitizeSerperFreeQuery).filter(Boolean);
  const firstCtx = cleanContext[0] || "";

  const queries: { type: "shopping" | "search"; q: string; num: number }[] = [];

  if (customQuery.trim()) {
    const cleanCustom = sanitizeSerperFreeQuery(customQuery);
    if (isCorporateMode) {
      queries.push({ type: "search", q: `${cleanBrand} ${cleanCustom}`.trim(), num: 30 });
      queries.push({ type: "search", q: `${cleanBrand} ${cleanCustom} firma iletişim`.trim(), num: 20 });
    } else {
      queries.push({ type: "shopping", q: `${cleanBrand} ${cleanCustom}`.trim(), num: 30 });
      queries.push({ type: "search", q: `${cleanBrand} ${cleanCustom} satın al TL`.trim(), num: 15 });
    }
  } else if (isCorporateMode) {
    // === MOD A: KURUMSAL / HİZMET & FİRMA UNVANI KEŞİF MOTORU (MESA, RAST GRUP vb. için 100% Google Web Search) ===
    if (cleanContext.length > 0) {
      // Kullanıcının girdiği bağlam kelimelerini (inşaat, residence, yapı, gayrimenkul, otel, villa vb.) geniş sonuçla tara
      for (const ctxKw of cleanContext.slice(0, 6)) {
        queries.push({
          type: "search",
          q: `${cleanBrand} ${ctxKw}`.trim(),
          num: 30,
        });
      }
      // Bitişik veya Grup/Mimarlık/Mühendislik varyasyonlarını da yakala (mesa grup inşaat, by mesa inşaat vb.)
      queries.push({
        type: "search",
        q: `${cleanBrand} grup ${firstCtx} projeler`.replace(/\s+/g, " ").trim(),
        num: 25,
      });
    } else {
      queries.push({ type: "search", q: cleanBrand, num: 30 });
      queries.push({ type: "search", q: `${cleanBrand} grup şirketi iletişim`, num: 25 });
    }

    if (selectedPlatforms.includes("sahibinden")) {
      queries.push({
        type: "search",
        q: `${cleanBrand} ${firstCtx} sahibinden`.replace(/\s+/g, " ").trim(),
        num: 20,
      });
    }
    if (selectedPlatforms.includes("instagram")) {
      queries.push({
        type: "search",
        q: `${cleanBrand} ${firstCtx} instagram`.replace(/\s+/g, " ").trim(),
        num: 20,
      });
    }
  } else {
    // === MOD B: E-TİCARET ÜRÜN & YEDEK PARÇA KEŞİF MOTORU (Shopping + Pazaryeri + Bağımsız Web) ===
    queries.push({
      type: "shopping",
      q: cleanBrand,
      num: 30,
    });

    if (cleanContext.length > 0) {
      for (const ctxKw of cleanContext.slice(0, 2)) {
        queries.push({
          type: "shopping",
          q: `${cleanBrand} ${ctxKw}`.trim(),
          num: 25,
        });
      }
    }

    for (const rule of productRules.slice(0, 2)) {
      const firstKw = sanitizeSerperFreeQuery(String(rule.keywords || "").split(",")[0] || "");
      if (firstKw) {
        queries.push({
          type: "shopping",
          q: `${cleanBrand} ${firstKw}`.trim(),
          num: 20,
        });
      }
    }

    const mpTargets: { key: string; term: string }[] = [
      { key: "trendyol", term: "trendyol" },
      { key: "hepsiburada", term: "hepsiburada" },
      { key: "n11", term: "n11" },
      { key: "amazon", term: "amazon" },
      { key: "akakce_cimri", term: "akakçe" },
      { key: "sahibinden", term: "sahibinden" },
    ];

    for (const pm of mpTargets) {
      if (selectedPlatforms.includes(pm.key) && queries.length < 8) {
        const qType = (pm.key === "akakce_cimri" || pm.key === "sahibinden") ? "search" : "shopping";
        queries.push({
          type: qType,
          q: `${cleanBrand} ${firstCtx} ${pm.term}`.replace(/\s+/g, " ").trim(),
          num: qType === "shopping" ? 20 : 15,
        });
      }
    }

    // Bağımsız web siteleri seçiliyse mutlaka organik web araması da ekle!
    if (selectedPlatforms.includes("independent_web") && queries.length < 9) {
      queries.push({
        type: "search",
        q: `${cleanBrand} ${firstCtx}`.replace(/\s+/g, " ").trim(),
        num: 25,
      });
    }
  }

  const limitedQueries = queries.filter((x) => x.q.length >= 2).slice(0, 9);

  await Promise.all(
    limitedQueries.map(async (qObj) => {
      try {
        const endpoint = qObj.type === "shopping"
          ? "https://google.serper.dev/shopping"
          : "https://google.serper.dev/search";

        const resp = await fetch(endpoint, {
          method: "POST",
          headers: {
            "X-API-KEY": serperKey,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ q: qObj.q, gl: "tr", hl: "tr", num: qObj.num }),
          signal: AbortSignal.timeout(12000),
        });

        if (!resp.ok) {
          const errTxt = await resp.text().catch(() => "");
          const msg = `Serper (${qObj.type} "${qObj.q}") HTTP ${resp.status}: ${errTxt.slice(0, 160)}`;
          console.warn(`[brand-infringement-scan] ${msg}`);
          diagnostics.push(msg);
          return;
        }

        const data = await resp.json();

        if (qObj.type === "shopping" && Array.isArray(data.shopping)) {
          for (const item of data.shopping) {
            if (!item.link || !item.title) continue;
            candidates.push({
              title: decodeHtmlEntities(String(item.title)).trim(),
              url: String(item.link).trim(),
              price: parsePriceNumber(item.price),
              currency: "TRY",
              seller_name: String(item.source || "").trim(),
              image_url: String(item.imageUrl || item.thumbnailUrl || "").trim(),
              snippet: decodeHtmlEntities([item.source, item.delivery].filter(Boolean).join(" · ")),
              platform_hint: String(item.source || "").trim(),
              from_shopping: true,
            });
          }
        } else if (Array.isArray(data.organic)) {
          for (const item of data.organic) {
            if (!item.link || !item.title) continue;
            const richPrice = parsePriceNumber(item.price)
              ?? parsePriceNumber(item.attributes?.Fiyat)
              ?? extractPriceFromText(`${item.title} ${item.snippet || ""}`);
            candidates.push({
              title: decodeHtmlEntities(String(item.title)).trim(),
              url: String(item.link).trim(),
              price: richPrice,
              currency: "TRY",
              seller_name: "",
              image_url: item.imageUrl ? String(item.imageUrl) : "",
              snippet: decodeHtmlEntities(String(item.snippet || "")).trim(),
              from_shopping: false,
            });
          }
        }
      } catch (err: any) {
        const msg = `Serper ağ hatası: ${err?.message || String(err)}`;
        console.warn("[brand-infringement-scan]", msg);
        diagnostics.push(msg);
      }
    })
  );

  return candidates;
}

// ==================== MOTOR 2: GEMINI YEDEK MOTORU ====================
async function discoverViaGeminiFallback(
  geminiKey: string,
  brandName: string,
  selectedPlatforms: string[],
  contextKeywords: string[],
  negativeKeywords: string[],
  customQuery = "",
  isCorporateMode = false
): Promise<RawCandidate[]> {
  const modelsToTry = ["gemini-3.5-flash-lite", "gemini-3.8-flash"];
  const domains = selectedPlatforms
    .flatMap((k) => PLATFORM_DEFS[k]?.domains || [])
    .join(", ");

  const promptText = isCorporateMode
    ? `Türkiye'de ticaret unvanında, alan adında veya hizmet/proje adında "${brandName}" ibaresini kullanan aktif şirketleri, firma web sitelerini, rehber kayıtlarını ve ilan mağazalarını Google Search ile ara.
${contextKeywords.length ? `Sektör bağlamı: ${contextKeywords.join(", ")}.` : ""}
${negativeKeywords.length ? `Hariç tutulacaklar: ${negativeKeywords.join(", ")}.` : ""}
Gerçek web sayfalarını JSON dizisi olarak döndür: [{"title":"...","url":"https://...","price":null,"seller_name":"...","snippet":"..."}]`
    : `Türkiye'de (${domains || "Trendyol, Hepsiburada, N11, Akakçe, Cimri, Amazon.com.tr"}) sitelerinde bizzat ürün başlığında "${brandName}" geçen ve şu an aktif satışta olan ürünleri Google Search ile ara.
${customQuery ? `Özel ürün odağı: ${customQuery}.` : ""}
${contextKeywords.length ? `Sektör kelimeleri: ${contextKeywords.join(", ")}.` : ""}
${negativeKeywords.length ? `Hariç tutulacak kelimeler: ${negativeKeywords.join(", ")}.` : ""}
Sadece gerçek ürün sayfalarını JSON dizisi olarak döndür: [{"title":"...","url":"https://...","price":0,"seller_name":"...","snippet":"..."}]`;

  for (const modelName of modelsToTry) {
    try {
      const generationConfig: Record<string, unknown> = {
        temperature: 0.05,
        maxOutputTokens: 4000,
        thinkingConfig: { thinkingLevel: "low" },
      };
      const resp = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${modelName}:generateContent`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-goog-api-key": geminiKey },
          body: JSON.stringify({
            contents: [{ role: "user", parts: [{ text: promptText }] }],
            tools: [{ google_search: {} }],
            generationConfig,
          }),
          signal: AbortSignal.timeout(45000),
        }
      );
      if (!resp.ok) continue;
      const data = await resp.json();
      const rawText = (data?.candidates?.[0]?.content?.parts || []).map((p: any) => String(p?.text ?? "")).join("");
      const jsonMatch = rawText.match(/\[[\s\S]*\]/);
      if (!jsonMatch) continue;
      const arr = JSON.parse(jsonMatch[0]);
      if (Array.isArray(arr)) {
        return arr
          .filter((x) => x?.url && x?.title)
          .map((x) => ({
            title: decodeHtmlEntities(String(x.title)).trim(),
            url: String(x.url).trim(),
            price: parsePriceNumber(x.price),
            currency: "TRY",
            seller_name: String(x.seller_name || "").trim(),
            snippet: decodeHtmlEntities(String(x.snippet || "")).trim(),
          }));
      }
    } catch (_) {}
  }
  return [];
}

// ==================== HUKUKİ RİSK SKORLAMA MOTORU ====================
function evaluateCandidateRisk(
  cand: RawCandidate,
  profile: any,
  brandName: string,
  negativeKeywords: string[],
  contextKeywords: string[],
  suspiciousKeywords: string[],
  whitelistedSellers: string[],
  productRules: ProductRule[],
  isCorporateMode = false
) {
  const fullText = normTR(`${cand.title} ${cand.snippet || ""} ${cand.seller_name || ""} ${cand.url}`);
  const fullFolded = foldTR(fullText);
  const titleNorm = normTR(cand.title);
  const brandNorm = normTR(brandName);
  const brandFolded = foldTR(brandName);

  // 1. Negatif kelime kontrolü (ASCII katlamalı)
  for (const neg of negativeKeywords) {
    const negFold = foldTR(neg);
    if (negFold && fullFolded.includes(negFold)) {
      return { skip: true, reason: `Negatif kelime eşleşmesi: ${neg}` };
    }
  }

  // 2. Bağlam kelimesi kontrolü (Türkçe/ASCII katlamalı: "inşaat" === "insaat", "yapı" === "yapi")
  // Ayrıca kurumsal modda genişletilmiş sektörel eşanlamlılar (mimarlık, mühendislik, konut, proje, emlak, taahhüt, grup) da bağlamı destekler
  if (contextKeywords.length > 0) {
    const hasContext = contextKeywords.some((kw) => fullFolded.includes(foldTR(kw)));
    const hasRuleKw = productRules.some((r) =>
      toStringArray(r.keywords).some((kw) => fullFolded.includes(foldTR(kw)))
    );
    const corporateRelatedExpansion = isCorporateMode && [
      "insaat", "yapi", "konut", "proje", "mimarlik", "muhendislik", "gayrimenkul", "emlak", "taahhut", "holding", "grup", "group"
    ].some((tok) => fullFolded.includes(tok));

    if (!hasContext && !hasRuleKw && !corporateRelatedExpansion) {
      return { skip: true, reason: "Tanımlanan bağlam kelimeleriyle eşleşmedi" };
    }
  }

  // 3. Beyaz Liste (Yetkili Satıcı / Resmi Hesap / Resmi Site) Kontrolü
  const sellerFold = foldTR(cand.seller_name);
  const sellerCompact = sellerFold.replace(/[^a-z0-9]/g, "");
  const urlNorm = normalizeWhitelistToken(cand.url).folded;
  const socialChannel = foldTR(extractSocialOrStoreChannel(cand.url));
  const hostOnly = foldTR(getRootHost(cand.url));
  const isSharedHost = BARE_SHARED_PLATFORMS.has(hostOnly);
  const titleFold = foldTR(cand.title);
  const snippetFold = foldTR(cand.snippet);

  for (const white of whitelistedSellers) {
    const { folded: wFold, compact: wCompact, hasPath, isBarePlatform } = normalizeWhitelistToken(white);
    if (!wFold || wFold.length < 2) continue;
    // Tek başına "facebook.com", "linkedin.com", "trendyol.com" vb. yazılmışsa tüm platformu körü körüne eleme!
    if (isBarePlatform) continue;
    if (wFold === brandFolded && !wFold.includes(".")) continue;

    if (hasPath) {
      if (
        (urlNorm && (urlNorm === wFold || urlNorm.startsWith(wFold + "/") || urlNorm.includes(wFold))) ||
        (socialChannel && (socialChannel === wFold || socialChannel.startsWith(wFold + "/")))
      ) {
        return { skip: true, reason: `Yetkili resmi hesap beyaz listesinde: ${white}` };
      }
      continue;
    }

    if (
      (sellerFold && !BARE_SHARED_PLATFORMS.has(sellerFold) && sellerFold.includes(wFold)) ||
      (!isSharedHost && urlNorm.includes(wFold)) ||
      (socialChannel && socialChannel.includes(wFold)) ||
      (wCompact.length >= 3 && sellerCompact && !BARE_SHARED_PLATFORMS.has(sellerFold) && sellerCompact.includes(wCompact))
    ) {
      return { skip: true, reason: `Yetkili / resmi site beyaz listesinde: ${white}` };
    }

    if (isSharedHost && wFold.length >= 4 && urlNorm.includes("/")) {
      const pathPart = urlNorm.slice(urlNorm.indexOf("/") + 1);
      if (pathPart && (pathPart.includes(wFold) || (wCompact.length >= 4 && pathPart.replace(/[^a-z0-9]/g, "").includes(wCompact)))) {
        return { skip: true, reason: `Yetkili resmi hesap uzantısı eşleşmesi: ${white}` };
      }
    }

    if (wFold.length >= 4 && !wFold.includes(".")) {
      const escaped = wFold.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const wb = new RegExp(`(^|[^a-z0-9])${escaped}([^a-z0-9]|$)`, "i");
      if (wb.test(titleFold) || wb.test(snippetFold)) {
        return { skip: true, reason: `Yetkili satıcı kanalı eşleşmesi: ${white}` };
      }
    }
  }

  // 4. Alt Ürün Grubu Eşleştirme
  let matchedGroup: string | null = null;
  let refPrice: number | null = profile.base_min_price ? Number(profile.base_min_price) : null;
  let alwaysHighRiskGroup = false;

  for (const rule of productRules) {
    const kws = toStringArray(rule.keywords);
    if (kws.some((kw) => fullFolded.includes(foldTR(kw)))) {
      matchedGroup = rule.group_name || kws[0];
      if (rule.min_price && Number(rule.min_price) > 0) {
        refPrice = Number(rule.min_price);
      }
      if (rule.always_high_risk) {
        alwaysHighRiskGroup = true;
      }
      break;
    }
  }

  let score = isCorporateMode ? 48 : 38;
  const reasons: string[] = [];
  let category = isCorporateMode ? "domain_store_impersonation" : "counterfeit_suspect";

  const hostName = getRootHost(cand.url);
  const platInfo = detectPlatformInfo(cand.url, cand.platform_hint, isCorporateMode);
  const platform = platInfo.label;
  const isIndependentSite = platInfo.key === "independent_web";
  const brandSlug = brandFolded.split(/\s+/)[0]?.replace(/[^a-z0-9]/g, "") || "";

  // Sahibinden alt mağazası, Facebook/LinkedIn/Instagram hesap uzantısı veya bağımsız site domainini satıcı/kaynak olarak çıkar
  let effectiveSeller = cand.seller_name || "";
  const extractedChannel = extractSocialOrStoreChannel(cand.url);
  if (!effectiveSeller && extractedChannel) {
    // Örn: "facebook.com/mesaholding" veya "linkedin.com/company/mesa-mesken" (çıplak "facebook.com" ASLA yazılmaz!)
    effectiveSeller = extractedChannel;
  } else if (!effectiveSeller && hostName.endsWith(".sahibinden.com") && hostName !== "sahibinden.com") {
    effectiveSeller = hostName.replace(".sahibinden.com", "");
  } else if (!effectiveSeller && isIndependentSite && !BARE_SHARED_PLATFORMS.has(hostName)) {
    effectiveSeller = hostName;
  }

  const hostFold = foldTR(hostName).replace(/[^a-z0-9]/g, "");

  if (isIndependentSite && brandSlug.length >= 3 && hostFold.includes(brandSlug)) {
    score += 34;
    category = "domain_store_impersonation";
    reasons.push(`Alan adında (${hostName}) tescilli "${brandName}" markası doğrudan kullanılıyor`);
  } else if (hostName.endsWith(".sahibinden.com") && brandSlug.length >= 3 && hostFold.includes(brandSlug)) {
    score += 30;
    category = "domain_store_impersonation";
    reasons.push(`Sahibinden kurumsal mağaza adında (${effectiveSeller}) tescilli "${brandName}" markası kullanılıyor`);
  } else if (sellerFold && brandFolded.length >= 3 && sellerFold.includes(brandFolded) && !sellerFold.includes("trendyol")) {
    score += 30;
    category = "domain_store_impersonation";
    reasons.push(`Firma / mağaza unvanında ("${cand.seller_name}") tescilli marka kullanımı`);
  } else if (isCorporateMode && foldTR(cand.title).includes(brandFolded)) {
    score += 18;
    reasons.push(`Ticari işletme / proje / rehber kaydı başlığında "${brandName}" ibaresi kullanılıyor`);
  }

  const logoKeywords = ["logo", "amblem", "jant göbeği", "jant kapağı", "panjur logosu", "arma", "sticker", "anahtarlık"];
  const hasLogoPart = alwaysHighRiskGroup || (!isCorporateMode && logoKeywords.some((lk) => titleNorm.includes(lk)));
  if (hasLogoPart) {
    score += 24;
    if (category === "counterfeit_suspect") category = "unauthorized_logo_oem";
    reasons.push(
      matchedGroup
        ? `Taklit riski yüksek ürün grubu eşleşti: ${matchedGroup}`
        : "Ürün üzerinde doğrudan marka logosu/amblemi kullanımını içeren ürün/aksesuar"
    );
  }

  const price = cand.price && cand.price > 0 ? cand.price : null;
  if (price && refPrice && refPrice > 0) {
    const ratio = price / refPrice;
    const discountPct = Math.round((1 - ratio) * 100);
    if (ratio < 0.35) {
      score += 38;
      reasons.push(`Referans orijinal fiyatın (${refPrice.toLocaleString("tr-TR")} TL) %${discountPct} altında kritik fiyat anomalisi`);
    } else if (ratio < 0.65) {
      score += 24;
      reasons.push(`Referans orijinal fiyatın (%${discountPct}) belirgin altında şüpheli satış fiyatı`);
    } else if (ratio < 0.85) {
      score += 12;
      reasons.push(`Referans fiyatın %${discountPct} altında fiyatlama`);
    }
  }

  const hardCounterfeitTokens = ["replika", "birebir", "1. kalite", "1.kalite", "a kalite", "super clone", "imitasyon", "faturasız", "sahte"];
  const deceptiveOemTokens = ["orijinal logolu", "orjinal logolu", "oem kalite", "ithal orijinal", "ithal orjinal", "kutulu logolu", "çıkma"];
  const compatibilityTokens = ["uyumlu", "muadil", "yan sanayi", "tipi"];

  const matchedHard = hardCounterfeitTokens.filter((t) => fullText.includes(t));
  const matchedOem = deceptiveOemTokens.filter((t) => fullText.includes(t));
  const matchedCustomSusp = suspiciousKeywords.filter((kw) => {
    const k = normTR(kw);
    return k && !hardCounterfeitTokens.includes(k) && !compatibilityTokens.includes(k) && fullText.includes(k);
  });
  const matchedCompat = compatibilityTokens.filter((t) => fullText.includes(t));

  if (matchedHard.length > 0) {
    score += 35;
    category = "counterfeit_suspect";
    reasons.push(`Açık taklit ürün ifadesi tespit edildi: "${matchedHard.join(", ")}"`);
  }

  if (matchedOem.length > 0) {
    score += 25;
    if (category === "counterfeit_suspect") category = "unauthorized_logo_oem";
    reasons.push(`Yanıltıcı orijinallik / logolu ürün iddiası: "${matchedOem.join(", ")}"`);
  } else if (matchedCustomSusp.length > 0) {
    score += 15;
    reasons.push(`Şüpheli anahtar kelime tespit edildi: "${matchedCustomSusp.slice(0, 3).join(", ")}"`);
  }

  if (["Akakçe", "Cimri"].includes(platform)) {
    reasons.push(`${platform} fiyat karşılaştırma kaydı (birden çok e-ticaret satıcısı içeriyor olabilir)`);
  }

  if (
    profile.sector_mode === "multi_part" &&
    matchedCompat.length > 0 &&
    matchedHard.length === 0 &&
    matchedOem.length === 0 &&
    !hasLogoPart &&
    category !== "domain_store_impersonation"
  ) {
    category = "compatibility_claim";
    score = Math.min(score, 56);
    reasons.push(
      `İlanda "${matchedCompat.join("/")}" ifadesi mevcut: SMK m.7/3-c uyarınca ürün veya ambalaj üzerinde yetkisiz "${brandName}" logosu kullanılıp kullanılmadığı kontrol edilmelidir`
    );
  }

  if (reasons.length === 0) {
    reasons.push(
      isCorporateMode
        ? `Aynı faaliyet alanında "${brandName}" ibaresini ticari unvan, proje veya tanıtım materyalinde kullanan işletme tespiti`
        : `Yetkili satıcı beyaz listesinde yer almayan e-ticaret kanalında "${brandName}" markalı ürün satışı`
    );
  }

  const finalScore = Math.max(25, Math.min(99, Math.round(score)));
  const riskLevel = finalScore >= 80
    ? "critical"
    : (finalScore >= 60 ? "high" : (finalScore >= 40 ? "medium" : "low"));

  let recommendedAction = "Pazaryeri İhlal Bildirimi (UİB / Takedown)";
  let aiAssessment = "";

  if (isCorporateMode || category === "domain_store_impersonation") {
    recommendedAction = "MERSİS / TÜRKPATENT Sicil Sorgusu, Noter e-Tespit & İhtarname / Unvan Terkini & TRABİS İptali";
    aiAssessment = `İlgili işletmenin aynı/benzer sektörde "${brandName}" markasını alan adı, ticaret unvanı veya işletme adında kullanarak iltibas ve haksız rekabet yarattığı değerlendirilmektedir (SMK m.7/3-d, m.29 & TTK m.54). MERSİS/Ticaret Sicili kontrolü ve Noter e-Tespit sonrası ihtarname keşidesi önerilir.`;
  } else if (category === "compatibility_claim") {
    recommendedAction = "Görsel / Kutu İncelemesi & Gerekirse Test Alımı";
    aiAssessment = `Satıcı uyumluluk/muadil beyanında bulunmaktadır. SMK m.7/3-c kapsamında ürün veya ambalaj üzerinde sahte "${brandName}" logosu bulunup bulunmadığı kontrol edilmelidir.`;
  } else if (finalScore >= 80) {
    recommendedAction = isIndependentSite || platform === "Sahibinden"
      ? "Noter e-Tespit, Test Alımı & SMK m.30 Ceza Şikayeti (Arama / El Koyma)"
      : "Pazaryeri Yayından Kaldırma (Takedown) & Satıcı Kimlik/Stok Tespiti";
    aiAssessment = `Yüksek marka tecavüzü / taklit şüphesi (${finalScore}/100). İlan ekran görüntüsü ile delillendirilerek yayından kaldırılmalı; satıcının ticari hacmi yüksekse SMK m.30 kapsamında ceza şikayeti değerlendirilmelidir.`;
  } else {
    recommendedAction = "Pazaryeri İhlal Bildirimi (UİB / Takedown) / Fatura Sorgulama";
    aiAssessment = `Yetkili satıcı listesinde yer almayan kaynakta "${brandName}" markalı satış tespiti. Orijinallik/tedarik zinciri faturası sorgulanmalı veya marka koruma paneli üzerinden yayından kaldırma talep edilmelidir.`;
  }

  return {
    skip: false,
    platform,
    effectiveSeller,
    matchedGroup,
    refPrice,
    category,
    riskScore: finalScore,
    riskLevel,
    reasons,
    recommendedAction,
    aiAssessment,
  };
}

serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: corsHeaders });
  }

  try {
    const supabaseUrl = Deno.env.get("SUPABASE_URL") ?? "";
    const serviceRoleKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY") ?? "";
    const serperKey = Deno.env.get("SERPER_API_KEY") || "ec212a31c1dd4ec84279f8a0bf0314a360f1d504";
    const geminiKey = Deno.env.get("GEMINI_API_KEY") ?? "";

    if (!supabaseUrl || !serviceRoleKey) {
      throw new Error("Supabase ortam değişkenleri eksik.");
    }

    const supabaseAdmin = createClient(supabaseUrl, serviceRoleKey);
    const body = await req.json().catch(() => ({}));
    const profileId = String(body.profileId || "").trim();
    const customQuery = String(body.customQuery || "").trim();

    if (!profileId) {
      throw new Error("Taranacak Marka İzleme Profili (profileId) belirtilmedi.");
    }

    const { data: profile, error: profErr } = await supabaseAdmin
      .from("brand_protection_profiles")
      .select("*")
      .eq("id", profileId)
      .single();

    if (profErr || !profile) {
      throw new Error("Marka izleme profili bulunamadı: " + (profErr?.message || ""));
    }

    const brandName = String(profile.brand_name || "").trim();
    const selectedPlatforms = Array.isArray(profile.target_platforms) && profile.target_platforms.length > 0
      ? profile.target_platforms.map(String)
      : DEFAULT_COMMERCIAL_PLATFORMS;

    const isCorporateMode = isCorporateOrServiceProfile(profile, selectedPlatforms);
    const contextKeywords = toStringArray(profile.context_keywords);
    const negativeKeywords = toStringArray(profile.negative_keywords);
    const suspiciousKeywords = toStringArray(profile.suspicious_keywords);
    const whitelistedSellers = toStringArray(profile.whitelisted_sellers);
    const productRules: ProductRule[] = Array.isArray(profile.product_rules) ? profile.product_rules : [];

    // 1. Adayları Keşfet
    let rawCandidates: RawCandidate[] = [];
    let engineUsed = isCorporateMode ? "serper_corporate_web" : "serper_shopping_hybrid";
    const serperDiagnostics: string[] = [];

    if (serperKey) {
      rawCandidates = await discoverViaSerper(
        serperKey,
        brandName,
        selectedPlatforms,
        contextKeywords,
        negativeKeywords,
        productRules,
        customQuery,
        isCorporateMode,
        serperDiagnostics
      );

      if (rawCandidates.length === 0 && serperDiagnostics.length > 0 && geminiKey) {
        engineUsed = "gemini_fallback";
        rawCandidates = await discoverViaGeminiFallback(
          geminiKey,
          brandName,
          selectedPlatforms,
          contextKeywords,
          negativeKeywords,
          customQuery,
          isCorporateMode
        );
      }
    } else if (geminiKey) {
      engineUsed = "gemini_fallback";
      rawCandidates = await discoverViaGeminiFallback(
        geminiKey,
        brandName,
        selectedPlatforms,
        contextKeywords,
        negativeKeywords,
        customQuery,
        isCorporateMode
      );
    }

    if (rawCandidates.length === 0 && serperDiagnostics.length > 0) {
      throw new Error(`Serper API sorguyu reddetti: ${serperDiagnostics[0]}`);
    }

    // 2. Ön Eleme + Domain Çeşitlendirme (Tek bir resmi domainin 15 alt sayfası diğer firmaları boğmasın!)
    const preFiltered: RawCandidate[] = [];
    const preSeenUrls = new Set<string>();
    const domainCounter = new Map<string, number>();
    let filteredOutCount = 0;

    for (const c of rawCandidates) {
      if (!c.url || !c.url.startsWith("http")) continue;
      const clean = canonicalizeUrl(c.url);
      if (isNonProductOrGenericUrl(clean, isCorporateMode) || !isPlatformAllowed(clean, selectedPlatforms)) {
        filteredOutCount++;
        continue;
      }
      if (preSeenUrls.has(clean)) continue;

      // Beyaz listedeki resmi domaini veya satıcı kanalını daha en başta ele ki canlı doğrulama kotasını harcamasın!
      const urlFold = foldTR(clean);
      const urlCompact = urlFold.replace(/[^a-z0-9]/g, "");
      const candSellerFold = foldTR(c.seller_name);
      const candSellerCompact = candSellerFold.replace(/[^a-z0-9]/g, "");
      const brandFoldCheck = foldTR(brandName);

      const cleanUrlToken = normalizeWhitelistToken(clean).folded;
      const cleanHostOnly = foldTR(getRootHost(clean));
      const isSharedCleanHost = BARE_SHARED_PLATFORMS.has(cleanHostOnly);

      const isWhitelistedEarly = whitelistedSellers.some((w) => {
        const { folded: wFold, compact: wCompact, hasPath, isBarePlatform } = normalizeWhitelistToken(w);
        if (!wFold || wFold.length < 3 || isBarePlatform) return false;
        if (wFold === brandFoldCheck && !wFold.includes(".")) return false;

        if (hasPath) {
          return cleanUrlToken === wFold || cleanUrlToken.startsWith(wFold + "/") || cleanUrlToken.includes(wFold);
        }
        if (isSharedCleanHost) {
          const pathOnly = cleanUrlToken.includes("/") ? cleanUrlToken.slice(cleanUrlToken.indexOf("/") + 1) : "";
          return Boolean(pathOnly && (pathOnly.includes(wFold) || (wCompact.length >= 4 && pathOnly.replace(/[^a-z0-9]/g, "").includes(wCompact))));
        }
        return (
          urlFold.includes(wFold) ||
          (candSellerFold && !BARE_SHARED_PLATFORMS.has(candSellerFold) && candSellerFold.includes(wFold)) ||
          (wCompact.length >= 4 && urlCompact.includes(wCompact)) ||
          (wCompact.length >= 3 && candSellerCompact && candSellerCompact.includes(wCompact))
        );
      });
      if (isWhitelistedEarly) {
        filteredOutCount++;
        continue;
      }

      // Bağımsız web sitelerinde aynı domainden en fazla 2 sayfa al (böylece 40+ FARKLI firma yakalanır!)
      const platInfo = detectPlatformInfo(clean, "", isCorporateMode);
      if (platInfo.key === "independent_web") {
        const host = getRootHost(clean);
        const cnt = domainCounter.get(host) || 0;
        if (cnt >= 2) continue;
        domainCounter.set(host, cnt + 1);
      }

      preSeenUrls.add(clean);
      preFiltered.push({ ...c, url: clean });
    }

    // 3. Mevcut kayıtların url_hash listesini çek
    const { data: existingRows } = await supabaseAdmin
      .from("infringement_findings")
      .select("url_hash")
      .eq("profile_id", profileId);

    const existingHashes = new Set((existingRows || []).map((r: any) => String(r.url_hash || "")).filter(Boolean));

    // 4. Canlı Sayfa Doğrulama - En fazla 42 yeni adayı paralel doğrula
    const candidatesToVerify: RawCandidate[] = [];
    let skippedExistingCount = 0;

    for (const c of preFiltered) {
      const h = await sha256Short(c.url);
      if (existingHashes.has(h)) {
        skippedExistingCount++;
        continue;
      }
      candidatesToVerify.push(c);
      if (candidatesToVerify.length >= 42) break;
    }

    const verifiedList = await Promise.all(
      candidatesToVerify.map(async (cand) => {
        const page = await verifyAndEnrichProductPage(cand.url, isCorporateMode);
        return { cand, page };
      })
    );

    const toInsert: any[] = [];
    const batchHashes = new Set<string>();

    for (const { cand, page } of verifiedList) {
      if (page.isDeadOrOutOfStock) {
        filteredOutCount++;
        continue;
      }

      const finalCleanUrl = canonicalizeUrl(page.finalUrl || cand.url);
      if (isNonProductOrGenericUrl(finalCleanUrl, isCorporateMode) || !isPlatformAllowed(finalCleanUrl, selectedPlatforms)) {
        filteredOutCount++;
        continue;
      }

      const strictMatch = isBrandStrictlyInProduct(
        brandName,
        cand.title,
        page.verifiedTitle,
        finalCleanUrl,
        page.fetchSucceeded,
        isCorporateMode
      );
      if (!strictMatch) {
        filteredOutCount++;
        continue;
      }

      const urlHash = await sha256Short(finalCleanUrl);
      if (existingHashes.has(urlHash) || batchHashes.has(urlHash)) {
        skippedExistingCount++;
        continue;
      }
      batchHashes.add(urlHash);

      const bestPrice = page.livePrice ?? cand.price ?? null;

      // Kurumsal modda Serper'ın Google başlığı markayı içeriyorsa ve sayfadaki başlık markayı içermeyen bir slogansa Serper başlığını koru!
      const candHasBrand = foldTR(cand.title).includes(foldTR(brandName));
      const pageHasBrand = page.verifiedTitle ? foldTR(page.verifiedTitle).includes(foldTR(brandName)) : false;

      let rawBestTitle = cand.title;
      if (page.verifiedTitle && !isGenericOrBotTitle(page.verifiedTitle)) {
        if (!isCorporateMode || pageHasBrand || !candHasBrand) {
          rawBestTitle = page.verifiedTitle;
        }
      }
      const bestTitle = decodeHtmlEntities(rawBestTitle).trim();

      if (isGenericOrBotTitle(bestTitle) || (!isCorporateMode && isCategoryStyleTitle(bestTitle) && !bestPrice)) {
        filteredOutCount++;
        continue;
      }

      const bestSeller = decodeHtmlEntities(page.liveSeller || cand.seller_name || "").trim();
      const bestImage = cand.image_url || page.ogImage || null;

      const enrichedCand: RawCandidate = {
        ...cand,
        title: bestTitle,
        url: finalCleanUrl,
        price: bestPrice,
        seller_name: bestSeller,
        image_url: bestImage || "",
      };

      const evalRes = evaluateCandidateRisk(
        enrichedCand,
        profile,
        brandName,
        negativeKeywords,
        contextKeywords,
        suspiciousKeywords,
        whitelistedSellers,
        productRules,
        isCorporateMode
      );

      if (evalRes.skip) {
        filteredOutCount++;
        continue;
      }

      toInsert.push({
        profile_id: profileId,
        source_type: "auto_scan",
        platform: evalRes.platform,
        listing_title: bestTitle.slice(0, 300),
        listing_url: finalCleanUrl,
        url_hash: urlHash,
        detected_price: bestPrice,
        currency: cand.currency || "TRY",
        reference_original_price: evalRes.refPrice ?? null,
        matched_product_group: evalRes.matchedGroup ?? null,
        product_image_url: bestImage,
        snippet: cand.snippet ? cand.snippet.slice(0, 600) : null,
        seller_name: evalRes.effectiveSeller ? evalRes.effectiveSeller.slice(0, 160) : null,
        seller_store_url: cand.seller_store_url || null,
        infringement_category: evalRes.category,
        risk_score: evalRes.riskScore,
        risk_level: evalRes.riskLevel,
        risk_reasons: evalRes.reasons,
        ai_assessment: evalRes.aiAssessment,
        recommended_action: evalRes.recommendedAction,
        status: "pending_review",
      });
    }

    if (toInsert.length > 0) {
      const { error: insErr } = await supabaseAdmin
        .from("infringement_findings")
        .insert(toInsert);
      if (insErr) {
        throw new Error("Bulgular veritabanına kaydedilemedi: " + insErr.message);
      }
    }

    await supabaseAdmin
      .from("brand_protection_profiles")
      .update({ last_scanned_at: new Date().toISOString() })
      .eq("id", profileId);

    return new Response(
      JSON.stringify({
        success: true,
        engineUsed,
        discoveredRawCount: rawCandidates.length,
        insertedCount: toInsert.length,
        skippedExistingCount,
        filteredOutCount,
      }),
      { headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  } catch (error: any) {
    console.error("[brand-infringement-scan] Hata:", error);
    return new Response(
      JSON.stringify({ success: false, error: error?.message || "Tarama sırasında beklenmeyen hata oluştu." }),
      { status: 200, headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  }
});
