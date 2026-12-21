// ============================================
// tp-sorgu-eklentisi-2/background.js (v2.3.1)
// Mevcut 4 dosya yapısı korundu — ek dosya gerektirmez.
// ============================================
const resultCache = new Map();
const processedAppNos = new Set();
const PENDING_KISI_TTL_MS = 15 * 60 * 1000; // 15 dakika (e-Devlet girişi için bekleme süresi)

console.log('[Background] Service worker v2.3.1 yüklendi.');

async function savePendingKisiQuery(ownerId, ipgateTabId = null, origin = '') {
  const payload = {
    ownerId: String(ownerId || '').trim(),
    ipgateTabId: ipgateTabId || null,
    origin: origin || '',
    createdAt: Date.now()
  };
  await chrome.storage.local.set({ pending_opts_kisi_query: payload });
  console.log('[Background] 📌 Bekleyen Kişi No kaydedildi:', payload);
}

async function getValidPendingKisiQuery() {
  const data = await chrome.storage.local.get(['pending_opts_kisi_query']);
  const item = data?.pending_opts_kisi_query;
  if (!item || !item.ownerId) return null;
  if (Date.now() - (item.createdAt || 0) > PENDING_KISI_TTL_MS) {
    await chrome.storage.local.remove(['pending_opts_kisi_query']);
    return null;
  }
  return item;
}

async function clearPendingKisiQuery() {
  await chrome.storage.local.remove(['pending_opts_kisi_query']);
  console.log('[Background] 🧹 Bekleyen Kişi No temizlendi.');
}

// ============================================
// EXTERNAL MESSAGES (Ana Uygulamadan Gelen)
// ============================================
chrome.runtime.onMessageExternal.addListener((request, sender, sendResponse) => {
  console.log('[Background] External mesaj alındı:', request?.type, 'from:', sender?.origin);

  if (request?.type === 'PING') {
    sendResponse({ status: 'OK', version: '2.3.1' });
    return;
  }

  // Başvuru No (Tekil OPTS)
  if ((request.type === 'SORGULA' || request.type === 'SORGULA_BASVURU') && request.data) {
    const appNo = String(request.data).trim();
    const targetUrl = `https://opts.turkpatent.gov.tr/trademark#bn=${encodeURIComponent(appNo)}`;

    chrome.tabs.create({ url: targetUrl }, (newTab) => {
      if (chrome.runtime.lastError || !newTab?.id) return;

      const listener = (tabId, changeInfo) => {
        if (tabId === newTab.id && changeInfo.status === 'complete') {
          setTimeout(() => {
            chrome.tabs.sendMessage(tabId, {
              type: 'AUTO_FILL_OPTS',
              data: appNo
            }).catch(() => {});
          }, 1000);
          chrome.tabs.onUpdated.removeListener(listener);
        }
      };
      chrome.tabs.onUpdated.addListener(listener);
    });

    sendResponse({ status: 'OK', message: 'İşlem başlatıldı.' });
    return;
  }

  // Sahip / Kişi No (Yeni OPTS Marka Araştırma Akışı)
  if (request.type === 'SORGULA_KISI' && request.data) {
    const ownerId = String(request.data).trim();
    savePendingKisiQuery(ownerId, sender?.tab?.id || null, sender?.origin || '').then(() => {
      const targetUrl = `https://opts.turkpatent.gov.tr/trademark-search#kisi=${encodeURIComponent(ownerId)}`;
      chrome.tabs.create({ url: targetUrl });
    });

    sendResponse({ status: 'OK', message: 'OPTS Marka Araştırma sekmesi açıldı.' });
    return;
  }

  if (request.type === 'GET_RESULT' && request.applicationNumber) {
    const appNo = request.applicationNumber;
    const cached = resultCache.get(appNo);
    if (cached) {
      resultCache.delete(appNo);
      sendResponse({ status: 'READY', data: cached.data, messageType: cached.type });
    } else {
      sendResponse({ status: 'WAITING' });
    }
    return;
  }

  sendResponse({ status: 'IGNORED' });
});

// ============================================
// INTERNAL MESSAGES (Content Script'ten Gelen)
// ============================================
chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  // 1) IPGate sekmesindeki content_script.js üzerinden bekleyen Kişi No kaydetme
  if (request.type === 'SAVE_PENDING_KISI_QUERY' && request.ownerId) {
    savePendingKisiQuery(request.ownerId, sender?.tab?.id || null, request.origin || '')
      .then(() => sendResponse({ status: 'OK' }))
      .catch((e) => sendResponse({ status: 'ERROR', message: e?.message }));
    return true;
  }

  // 2) OPTS sekmesi e-Devlet sonrası açıldığında bekleyen Kişi No'yu sorar
  if (request.type === 'GET_PENDING_KISI_QUERY') {
    getValidPendingKisiQuery()
      .then((pending) => sendResponse({ status: 'OK', pending }))
      .catch(() => sendResponse({ status: 'OK', pending: null }));
    return true;
  }

  // 3) Kişi No sorgusu başladığında bekleyen kaydı temizle
  if (request.type === 'CONSUME_PENDING_KISI_QUERY') {
    clearPendingKisiQuery()
      .then(() => sendResponse({ status: 'OK' }))
      .catch(() => sendResponse({ status: 'OK' }));
    return true;
  }

  // 4) Content script'ten gelen verileri ana uygulamaya ilet (Broadcast)
  if (request.type === 'FORWARD_TO_APP') {
    const { messageType, data } = request;
    console.log(`[Background] Content script'ten veri alındı: ${messageType}`);

    const allowedOrigins = [
      'http://localhost',
      'http://127.0.0.1',
      'https://ip-manager-production-aab4b.web.app',
      'https://ip-manager-production-aab4b.firebaseapp.com',
      'https://ipgate-31bd2.web.app',
      'https://ipgate-31bd2.firebaseapp.com',
      'https://kubilayguzel.github.io',
      'https://ipgate.evrekagroup.com',
      'https://ipgate-supa-test.web.app'
    ];

    chrome.tabs.query({}, (tabs) => {
      tabs.forEach((tab) => {
        const tabUrl = tab.url || '';
        if (allowedOrigins.some((origin) => tabUrl.startsWith(origin))) {
          chrome.tabs.sendMessage(tab.id, {
            type: messageType,
            source: 'tp-sorgu-eklentisi-2',
            data: data
          }).catch(() => {});
        }
      });
    });

    let appNo = null;
    if (Array.isArray(data) && data[0]?.applicationNumber) {
      appNo = data[0].applicationNumber;
    } else if (data?.applicationNumber) {
      appNo = data.applicationNumber;
    }

    if (appNo) {
      resultCache.set(appNo, { type: messageType, data: data, timestamp: Date.now() });
      setTimeout(() => resultCache.delete(appNo), 300000);

      if (sender?.tab?.id) {
        chrome.tabs.sendMessage(sender.tab.id, { type: 'VERI_ALINDI_OK', appNo }).catch(() => {});
      }
    }

    sendResponse({ status: 'OK' });
    return;
  }

  if (request.type === 'GET_RESULT' && request.applicationNumber) {
    const appNo = request.applicationNumber;
    const cached = resultCache.get(appNo);
    if (cached) {
      resultCache.delete(appNo);
      sendResponse({ status: 'READY', data: cached.data, messageType: cached.type });
    } else {
      sendResponse({ status: 'WAITING' });
    }
    return;
  }

  sendResponse({ status: 'IGNORED' });
});

setInterval(() => {
  const now = Date.now();
  resultCache.forEach((value, key) => {
    if (now - value.timestamp > 300000) resultCache.delete(key);
  });
}, 600000);
