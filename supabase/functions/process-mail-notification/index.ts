import { serve } from "https://deno.land/std@0.168.0/http/server.ts"
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.39.3'
import nodemailer from "npm:nodemailer" 

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apiKey, content-type',
}

serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })

  try {
    // 🔥 YENİ: Arayüzden gönderilen 'senderEmail' bilgisini yakalıyoruz
    const { notificationId, mode, attachments, senderEmail } = await req.json();
    if (!notificationId) throw new Error("Bildirim ID'si eksik.");

    const supabaseClient = createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
    );

    // 1. Bildirimi veritabanından çek
    const { data: notification, error: fetchErr } = await supabaseClient
      .from('mail_notifications')
      .select('*')
      .eq('id', notificationId)
      .single();

    if (fetchErr || !notification) throw new Error("Bildirim bulunamadı.");

    // ASAMA 2 / Guvenlik: UI butonu veya bildirim statusu degistirilse de
    // 87 no'lu Gmail bildirim isi tamamlanmadan SMTP gonderimine ASLA gecme.
    // Ayri bagli 66 degerlendirme isi varsa onun da tamamlanmis olmasi gerekir.
    if (notification.status === 'decision_notification_pending') {
      throw new Error('Karar / Tebligat Bildirim Isi tamamlanmadan bu mail gonderilemez.');
    }
    if (notification.status === 'evaluation_pending') {
      throw new Error('Itiraz/Dava Degerlendirme Isi tamamlanmadan bu mail gonderilemez.');
    }

    if (notification.source === 'document_index' && notification.source_document_id) {
      const { data: foreignTasks, error: foreignTasksError } = await supabaseClient
        .from('tasks')
        .select('id, status')
        .eq('task_type_id', '87')
        .filter('details->>source_document_id', 'eq', String(notification.source_document_id));
      if (foreignTasksError) {
        throw new Error('Karar bildirim isleri dogrulanamadi; mail gonderimi durduruldu.');
      }
      const taskIds = new Set((foreignTasks || []).map((t: any) => String(t.id)));
      const linkedTaskIds: string[] = Array.isArray(notification.decision_notification_task_ids)
        ? notification.decision_notification_task_ids.map(String)
        : [];
      const missingTaskIds = linkedTaskIds.filter((id: string) => !taskIds.has(id));
      if (notification.decision_notification_task_missing || missingTaskIds.length > 0) {
        throw new Error('Karar / Tebligat Bildirim Isi baglantisi eksik; mail gonderimi durduruldu.');
      }
      if ((foreignTasks || []).some((t: any) => t.status !== 'completed')) {
        throw new Error('Bagli 87 numarali karar bildirim isleri tamamlanmadan mail gonderilemez.');
      }
      // Henüz hic 87 isi olusmamis yabanci muvekkil taslaklari da korunsun.
      if (!taskIds.size) {
        const { data: sourceDoc, error: sourceError } = await supabaseClient
          .from('incoming_documents')
          .select('document_source')
          .eq('id', String(notification.source_document_id))
          .maybeSingle();
        if (sourceError) throw new Error('Kaynak tebligat dogrulanamadi; mail gonderimi durduruldu.');
        if (['etebs', 'manual'].includes(sourceDoc?.document_source) && notification.client_id) {
          const { data: client, error: clientError } = await supabaseClient
            .from('persons')
            .select('nationality_type')
            .eq('id', String(notification.client_id))
            .maybeSingle();
          if (clientError) throw new Error('Müvekkil durumu dogrulanamadi; mail gonderimi durduruldu.');
          if (client?.nationality_type === 'foreign') {
            throw new Error('Yabanci muvekkil icin 87 numarali bildirim isi bulunamadi; gonderim durduruldu.');
          }
        }
      }

      if (notification.associated_task_id) {
        const { data: evalTask, error: evalError } = await supabaseClient
          .from('tasks')
          .select('task_type_id, status')
          .eq('id', String(notification.associated_task_id))
          .maybeSingle();
        if (evalError) throw new Error('Bagli degerlendirme isi kontrol edilemedi.');
        if (String(evalTask?.task_type_id || '') === '66' && evalTask?.status !== 'completed') {
          throw new Error('Bagli Itiraz/Dava Degerlendirme Isi tamamlanmadan mail gonderilemez.');
        }
      }
    }

    // DAVA ISI GUVENLIGI: Bildirim arayuzu, genel gorev eklerini de
    // iletebilir. Kullanici girdisi ve mail_attachments listesi dava isi
    // bildirimleri icin yetkili bir belge kaynagi OLAMAZ.
    const litigationTaskTypes = new Set([
      '49', '54', '55', '56', '57', '58', '59', '60',
      '61', '62', '63', '64', '65', '91', '93', '94', '96', '97'
    ]);
    let task: {task_type_id?: string | number | null} | null = null;
    // Generic mail, dava ozel motoru donusturmeden once goruntulenirse
    // bile is turune bakarak yanlis ekleri engelle.
    if (notification.associated_task_id &&
        (notification.source === 'litigation_task_completion' ||
         notification.source === 'task_completion')) {
      const { data: taskData, error: taskError } = await supabaseClient
        .from('tasks')
        .select('task_type_id')
        .eq('id', String(notification.associated_task_id))
        .maybeSingle();
      if (taskError || !taskData) {
        throw new Error('Tamamlanan isin turu dogrulanamadi; bildirim gonderimi durduruldu.');
      }
      task = taskData;
    }
    const isLitigationCompletion =
      notification.source === 'litigation_task_completion' ||
      (notification.source === 'task_completion' &&
       litigationTaskTypes.has(String(task?.task_type_id || '')));

    let rawAttachments: Array<{name: string; url: string}> = [];
    if (isLitigationCompletion) {
      const taskId = notification.associated_task_id;
      if (!taskId || !task) {
        throw new Error('Dava bildiriminde bagli is bulunamadigi icin ekler dogrulanamadi.');
      }

      // Tip 49 dava acilisi: Mahkemeye Sunulan Dava Dilekcesi / Tevzi PDF
      // (epats_document). Diger dava work isleri: mahkemeye sunulmus
      // resmi PDF (court_filed_pdf). Belgeler & Dosyalar: task_document,
      // petition, petition_previous vb. ASLA mail eki olamaz.
      const taskType = String(task.task_type_id || '');
      const officialType = taskType === '49'
        ? 'epats_document'
        : 'court_filed_pdf';

      // Bir işte aynı alana ait eski/mükerrer kayıtlar bulunsa da
      // yalnız en güncel resmî PDF gönderilir (tek belge).
      const { data: filedDocs, error: filedError } = await supabaseClient
        .from('task_documents')
        .select('id, document_name, document_url, document_type, uploaded_at')
        .eq('task_id', String(taskId))
        .eq('document_type', officialType)
        .not('document_url', 'is', null)
        .neq('document_url', '')
        .order('uploaded_at', { ascending: false, nullsFirst: false })
        .order('id', { ascending: false })
        .limit(1);
      if (filedError) {
        throw new Error('Mahkemeye sunulan resmi PDF kaydi okunamadi; bildirim gonderilmedi.');
      }

      // Yalnizca yukaridaki ayrilmis resmi evrak alanindan kaydedilen
      // dosyalari kabul ediyoruz. Daha onceden yanlis eklenmis kayitlar,
      // arayuzden gelen URL'ler ve transaction_documents dahil DEGIL.
      rawAttachments = (filedDocs || [])
        .filter((doc: any) => Boolean(doc.document_url))
        .map((doc: any) => ({
          name: doc.document_name || 'Mahkemeye_Sunulan_PDF.pdf',
          url: doc.document_url
        }));

      // Eski (henuz gonderilmemis) bildirimlerde kalan yanlis
      // mail_attachments iliskilerini de temizle. Kaynak task_documents
      // veya Supabase Storage dosyalarina DOKUNULMAZ.
      const allowedUrls = new Set(rawAttachments.map(doc => doc.url));
      const { data: existing, error: existingError } = await supabaseClient
        .from('mail_attachments')
        .select('id, url')
        .eq('notification_id', notificationId);
      if (existingError) {
        throw new Error('Dava bildiriminin mevcut ekleri denetlenemedi; gonderim durduruldu.');
      }
      // Önceki iki kayıt aynı URL'yi kullansa bile tek ilişkisi kalsın.
      // Asıl görev/dava PDF'sine, storage'a veya diğer maillere dokunulmaz.
      const keptUrls = new Set<string>();
      const staleIds = (existing || [])
        .filter((doc: any) => {
          if (!allowedUrls.has(doc.url) || keptUrls.has(doc.url)) return true;
          keptUrls.add(doc.url);
          return false;
        })
        .map((doc: any) => doc.id);
      if (staleIds.length > 0) {
        const { error: cleanupError } = await supabaseClient
          .from('mail_attachments')
          .delete()
          .eq('notification_id', notificationId)
          .in('id', staleIds);
        if (cleanupError) {
          throw new Error('Dava bildiriminin izinsiz ekleri temizlenemedi; gonderim durduruldu.');
        }
      }
      console.log(`[LITIGATION_MAIL] task=${taskId}, tip=${taskType}, izinli_pdf=${rawAttachments.length}, temizlenen_ek=${staleIds.length}`);
    } else if (notification.source === 'auto_instruction_response') {
      // "Talimatınız Alındı" / "Dosya Kapatıldı" standart bildirimlerinde yalnızca
      // mail_attachments tablosuna açıkça yazılmış ek varsa dikkate alınır;
      // arayüz fallback'inden gelebilecek görev belgeleri eklenmez.
      const { data: dbAttachments, error: dbError } = await supabaseClient
        .from('mail_attachments')
        .select('file_name, url')
        .eq('notification_id', notificationId);
      if (dbError) throw new Error('Bildirim ekleri okunamadi: ' + dbError.message);
      rawAttachments = (dbAttachments || []).map((doc: any) => ({
        name: doc.file_name,
        url: doc.url
      }));
    } else {
      // Dava olmayan tum bildirimlerin eski davranisi aynen korunur.
      const { data: dbAttachments, error: dbError } = await supabaseClient
        .from('mail_attachments')
        .select('file_name, url')
        .eq('notification_id', notificationId);
      if (dbError) throw new Error('Bildirim ekleri okunamadi: ' + dbError.message);
      rawAttachments = Array.isArray(attachments) ? [...attachments] : [];
      if (dbAttachments?.length) {
        rawAttachments.push(...dbAttachments.map((doc: any) => ({
          name: doc.file_name,
          url: doc.url
        })));
      }
    }

    // Düzenleme ekranında bu bildirim için çıkarılan ekler, resmî PDF
    // güvenlik filtresinden SONRA uygulanır. İstemci isteği buradaki
    // seçimleri değiştiremez; karar doğrudan veritabanından okunur.
    const excludedAttachmentUrls = new Set<string>(
      Array.isArray(notification.excluded_attachment_urls)
        ? notification.excluded_attachment_urls.filter((url: unknown): url is string => typeof url === 'string')
        : []
    );

    // 🔥 ÇÖZÜM: Mükerrer ek sorununu önlemek için URL bazlı tekilleştirme (Deduplication) yapıyoruz
    const allAttachments: any[] = [];
    const seenUrls = new Set();

    for (const att of rawAttachments) {
        if (att.url && !excludedAttachmentUrls.has(att.url) && !seenUrls.has(att.url)) {
            seenUrls.add(att.url);
            allAttachments.push(att);
        }
    }

    const toList = Array.isArray(notification.to_list) ? notification.to_list : [];
    const ccList = Array.isArray(notification.cc_list) ? notification.cc_list : [];

    if (toList.length === 0) throw new Error("Kime (To) alanı boş olamaz.");

    let finalSubject = notification.subject || "";
    if (mode === 'reminder' && !finalSubject.includes('HATIRLATMA:')) {
        finalSubject = `HATIRLATMA: ${finalSubject}`;
    }

    // 🔥 ÇÖZÜM: Ekleri indirip hazırlama ve AKILLI BOYUT KONTROLÜ
    const finalAttachments: any[] = [];
    let totalAttachmentSize = 0;
    const MAX_SAFE_SIZE = 15 * 1024 * 1024; // 15 MB (Base64 çevrimi için bırakılan güvenli sınır)
    let extraLinksHtml = "";

    if (allAttachments && Array.isArray(allAttachments) && allAttachments.length > 0) {
        console.log(`📎 Toplam ${allAttachments.length} adet evrak indiriliyor...`);
        for (const file of allAttachments) {
            try {
                if (!file.url) continue;
                const fileResponse = await fetch(file.url);
                if (!fileResponse.ok) throw new Error(`Dosya indirilemedi. HTTP Status: ${fileResponse.status}`);
                
                const arrayBuffer = await fileResponse.arrayBuffer();
                const fileSize = arrayBuffer.byteLength;

                // Eğer toplam boyut 15MB'ı aşarsa, dosyayı ek yapmak yerine link olarak ayır
                if (totalAttachmentSize + fileSize > MAX_SAFE_SIZE) {
                    console.log(`⚠️ ${file.name} limiti aşıyor, e-postaya link olarak eklenecek.`);
                    const sizeInMb = (fileSize / (1024 * 1024)).toFixed(2);
                    extraLinksHtml += `<li style="margin-bottom: 8px;"><a href="${file.url}" style="color: #0056b3; font-weight: bold; text-decoration: none;">📄 ${file.name || 'Evrak.pdf'}</a> <span style="color: #6c757d; font-size: 12px;">(${sizeInMb} MB)</span></li>`;
                } else {
                    totalAttachmentSize += fileSize;
                    const buffer = new Uint8Array(arrayBuffer);
                    finalAttachments.push({
                        filename: file.name || 'Evrak.pdf',
                        content: buffer 
                    });
                }
            } catch (err) {
                console.error(`❌ Evrak yükleme hatası (${file.name}):`, err);
                if (isLitigationCompletion) {
                    throw new Error('Mahkemeye sunulan PDF eklenemedi; eksik evrakla bildirim gonderilmedi.');
                }
            }
        }
    }

    // Eğer boyutu aştığı için linke dönüşen dosyalar varsa, HTML gövdesinin en altına şık bir kutuyla ekle
    let finalBodyHtml = notification.body || "";

    // 🔥 OUTLOOK GÖRSEL ENGELİ ÇÖZÜMÜ: Marka görselini indirip CID (inline) olarak maile göm
    const supabaseUrlBase = (Deno.env.get('SUPABASE_URL') ?? '').replace(/\/+$/, '');
    const imgTagRegex = /<img\b[^>]*\bsrc=["']([^"']*)["'][^>]*>/gi;
    const imgMatches = [...finalBodyHtml.matchAll(imgTagRegex)];
    let cidCounter = 0;

    for (const match of imgMatches) {
        const fullImgTag = match[0];
        let rawSrc = (match[1] || '').trim();

        // 1) Görsel adresi boşsa veya geçersiz placeholder ise Outlook'ta kırık ikon çıkmaması için etiketi kaldır
        if (!rawSrc || rawSrc === '-' || rawSrc === 'null' || rawSrc === 'undefined' || rawSrc.includes('via.placeholder.com')) {
            finalBodyHtml = finalBodyHtml.replace(fullImgTag, '');
            continue;
        }

        // Data URI (base64) ise CID'e çevir (Outlook data:image/... URI'lerini de engeller)
        if (rawSrc.startsWith('data:image/')) {
            try {
                const mimeMatch = rawSrc.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/);
                if (mimeMatch) {
                    const contentType = mimeMatch[1];
                    const ext = contentType.split('/')[1]?.split('+')[0] || 'png';
                    const binaryStr = atob(mimeMatch[2]);
                    const bytes = new Uint8Array(binaryStr.length);
                    for (let i = 0; i < binaryStr.length; i++) bytes[i] = binaryStr.charCodeAt(i);

                    const cid = `evrekamark_${++cidCounter}@ipgate.local`;
                    finalAttachments.push({
                        filename: `marka_ornegi_${cidCounter}.${ext}`,
                        content: bytes,
                        cid,
                        contentType,
                        contentDisposition: 'inline'
                    });
                    const updatedTag = fullImgTag.replace(match[1], `cid:${cid}`);
                    finalBodyHtml = finalBodyHtml.replace(fullImgTag, updatedTag);
                }
            } catch (e) {
                console.warn('⚠️ Base64 görsel CID dönüşümü başarısız:', e);
            }
            continue;
        }

        // 2) Göreli (relative) Supabase Storage yolu ise tam public URL'ye tamamla
        if (!rawSrc.startsWith('http://') && !rawSrc.startsWith('https://') && !rawSrc.startsWith('cid:')) {
            const cleanPath = rawSrc.replace(/^\/+/, '').replace(/^brand_images\//, '');
            if (supabaseUrlBase && cleanPath) {
                rawSrc = `${supabaseUrlBase}/storage/v1/object/public/brand_images/${cleanPath}`;
            }
        }

        // 3) Görseli indir ve CID inline attachment olarak ekle
        if (rawSrc.startsWith('http://') || rawSrc.startsWith('https://')) {
            try {
                const imgResp = await fetch(rawSrc);
                if (!imgResp.ok) throw new Error(`HTTP ${imgResp.status}`);

                const contentType = imgResp.headers.get('content-type') || 'image/png';
                const imgBuffer = new Uint8Array(await imgResp.arrayBuffer());

                // 2 MB altındaki marka görsellerini doğrudan CID olarak göm
                if (imgBuffer.byteLength > 0 && imgBuffer.byteLength < 2 * 1024 * 1024) {
                    const ext = contentType.includes('jpeg') || contentType.includes('jpg')
                        ? 'jpg'
                        : (contentType.includes('gif') ? 'gif' : 'png');
                    const cid = `evrekamark_${++cidCounter}@ipgate.local`;

                    finalAttachments.push({
                        filename: `marka_ornegi_${cidCounter}.${ext}`,
                        content: imgBuffer,
                        cid,
                        contentType,
                        contentDisposition: 'inline'
                    });

                    const updatedTag = fullImgTag.replace(match[1], `cid:${cid}`);
                    finalBodyHtml = finalBodyHtml.replace(fullImgTag, updatedTag);
                }
            } catch (imgErr) {
                console.warn(`⚠️ Marka görseli indirilemedi (${rawSrc}), kırık ikon önleniyor:`, imgErr);
                finalBodyHtml = finalBodyHtml.replace(fullImgTag, '');
            }
        }
    }

    // Görsel kaldırıldıysa sol tarafta boş kalan 160px'lik <td> hücresini de temizle ki metin sola düzgün hizalansın
    finalBodyHtml = finalBodyHtml.replace(/<td\b[^>]*width=["']?160["']?[^>]*>\s*<\/td>/gi, '');

    if (extraLinksHtml !== "") {
        finalBodyHtml += `
            <br><hr style="border: 0; border-top: 1px solid #eee; margin: 20px 0;">
            <div style="background-color: #f8f9fa; padding: 15px; border-radius: 5px; border: 1px solid #e9ecef;">
                <h4 style="margin-top: 0; color: #495057; font-family: Arial, sans-serif;">📎 E-Posta Boyut Sınırını Aşan Ekler</h4>
                <p style="font-size: 13px; color: #6c757d; font-family: Arial, sans-serif;">Aşağıdaki dosyalar e-posta güvenlik sınırlarını aştığı için güvenli bağlantı (link) olarak sunulmuştur. Tıklayarak indirebilirsiniz:</p>
                <ul style="list-style-type: none; padding-left: 0; font-family: Arial, sans-serif;">
                    ${extraLinksHtml}
                </ul>
            </div>
        `;
    }

    // 🔥 DİNAMİK GÖNDERİCİ, YANITLAMA (REPLY-TO) VE SUPABASE SECRET SMTP AYARLARI
    const smtpUser = (Deno.env.get("SMTP_USER") || "info@evrekagroup.com").trim();
    const smtpPass = (Deno.env.get("SMTP_PASS") || "").replace(/\s+/g, "");

    if (!smtpPass) {
      throw new Error("SMTP_PASS ortam değişkeni tanımlı değil. Lütfen Supabase Secrets üzerinden 16 haneli Google Uygulama Şifresini ekleyin.");
    }

    const systemEmail = smtpUser;
    const replyToAddress = "selcanakoglu@evrekagroup.com"; 
    let senderName = "IPGATE - EVREKA GROUP";

    if (senderEmail) {
        const { data: userData } = await supabaseClient
            .from('users')
            .select('display_name')
            .eq('email', senderEmail)
            .maybeSingle();

        if (userData && userData.display_name) {
            senderName = `${userData.display_name} | IPGATE - EVREKA GROUP`;
        } else {
            const namePart = senderEmail.split('@')[0];
            const capitalized = namePart.charAt(0).toUpperCase() + namePart.slice(1);
            senderName = `${capitalized} | IPGATE - EVREKA GROUP`;
        }
    }

    const transporter = nodemailer.createTransport({
      service: "gmail",
      auth: {
        user: smtpUser,
        pass: smtpPass,
      },
    });

    console.log(`📤 Mail gönderiliyor... Görünür İsim: ${senderName} | Reply-To: ${replyToAddress}`);

    // 3. Maili Gönder
    const info = await transporter.sendMail({
      from: `"${senderName}" <${systemEmail}>`, 
      replyTo: replyToAddress,                  
      to: [...new Set(toList)].join(','),
      cc: [...new Set(ccList)].join(','),
      subject: finalSubject,
      html: finalBodyHtml, // 🔥 Artık linklerin de gömülü olduğu yeni HTML'i kullanıyoruz!
      attachments: finalAttachments 
    });

    console.log(`✅ Mail başarıyla iletildi! MessageID: ${info.messageId}`);

    // 4. Veritabanını Güncelle
    const updatePayload: any = { 
        status: 'sent', 
        sent_at: new Date().toISOString()
    };

    if (mode === 'reminder') {
        updatePayload.last_reminder_at = new Date().toISOString(); 
    }

    await supabaseClient
      .from('mail_notifications')
      .update(updatePayload)
      .eq('id', notificationId);

    return new Response(JSON.stringify({ success: true, messageId: info.messageId }), {
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      status: 200
    });

  } catch (error: any) {
    console.error("❌ Gönderim Hatası:", error.message);
    return new Response(JSON.stringify({ error: error.message }), {
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      status: 400
    });
  }
});
