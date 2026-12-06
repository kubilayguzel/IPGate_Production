window.addEventListener('message', async function(event) {
    if (event.data.type === 'FETCH_TRADEMARK_FILE') {
        const appNo = event.data.appNo;
        try {
            if (typeof grecaptcha === 'undefined') {
                throw new Error("Google reCAPTCHA yüklenemedi. Lütfen TPE sayfasını yenileyin.");
            }

            // Google reCAPTCHA v3 için sayfa içi doğal etkileşim sinyali
            window.dispatchEvent(new MouseEvent('mousemove', {
                bubbles: true,
                clientX: Math.floor(Math.random() * 600) + 100,
                clientY: Math.floor(Math.random() * 400) + 100
            }));
            
            grecaptcha.ready(async function() {
                try {
                    const token = await grecaptcha.execute('6LelrR8uAAAAAB8dBvQQm3RGxGNBuXvgyT5PnhWJ', {action: 'submit'});
                    
                    const response = await fetch('https://www.turkpatent.gov.tr/api/research', {
                        method: 'POST',
                        headers: {
                            'Accept': 'application/json, text/plain, */*',
                            'Content-Type': 'application/json'
                        },
                        body: JSON.stringify({
                            type: 'trademark-file',
                            params: { applicationNo: appNo },
                            token: token
                        })
                    });

                    const json = await response.json();
                    window.postMessage({ type: 'FETCH_RESULT', appNo: appNo, data: json }, '*');
                } catch(innerErr) {
                    window.postMessage({ type: 'FETCH_RESULT', appNo: appNo, error: innerErr.message }, '*');
                }
            });
        } catch(err) {
            window.postMessage({ type: 'FETCH_RESULT', appNo: appNo, error: err.message }, '*');
        }
    }
});