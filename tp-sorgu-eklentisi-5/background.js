console.log('[IPGate BG] Güvenli Tek-IP Arka Plan Servisi aktif. Görev bekleniyor...');

// Önceki denemelerden kalan herhangi bir proxy ayarı varsa tamamen temizle (Kendi IP'nize döner)
if (chrome.proxy && chrome.proxy.settings) {
    chrome.proxy.settings.clear({ scope: 'regular' }, () => {
        console.log('[IPGate BG] ✅ Tüm proxy ayarları temizlendi. Doğrudan kendi internetiniz (DIRECT) aktif.');
    });
}

chrome.runtime.onMessageExternal.addListener((request, sender, sendResponse) => {
    // Web sayfasından emir gelince TürkPatent sekmesine otomatik F5 atar ve yüklenmesini bekler
    if (request.type === 'RELOAD_TPE_TAB') {
        chrome.tabs.query({}, function(tabs) {
            const targetTab = tabs.find(t => (t.url || "").includes("turkpatent.gov.tr"));
            if (!targetTab) {
                sendResponse({ success: false });
                return;
            }

            const onUpdated = function(tabId, changeInfo) {
                if (tabId === targetTab.id && changeInfo.status === 'complete') {
                    chrome.tabs.onUpdated.removeListener(onUpdated);
                    setTimeout(() => sendResponse({ success: true }), 1500);
                }
            };
            chrome.tabs.onUpdated.addListener(onUpdated);
            chrome.tabs.reload(targetTab.id);
        });
        return true;
    }

    if (request.type === 'FETCH_TRADEMARK_API') {
        const appNo = request.data.applicationNo;
        console.log(`[IPGate BG] 📩 İstek işleniyor: ${appNo}`);

        chrome.tabs.query({}, function(tabs) {
            let targetTab = tabs.find(t => (t.url || "").includes("turkpatent.gov.tr"));

            if (!targetTab) {
                console.error('[IPGate BG] ❌ Açık bir TürkPatent sekmesi bulunamadı!');
                sendResponse(null);
                return;
            }

            chrome.tabs.sendMessage(targetTab.id, {
                type: 'FIRE_FETCH',
                data: request.data
            }, function(response) {
                if (chrome.runtime.lastError) {
                    console.error('[IPGate BG] ❌ Content Script ile iletişim koptu:', chrome.runtime.lastError.message);
                    sendResponse(null);
                } else {
                    sendResponse(response);
                }
            });
        });
        return true;
    }
});