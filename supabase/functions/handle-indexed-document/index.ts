import { serve } from "https://deno.land/std@0.168.0/http/server.ts"
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.39.3"
import { handleLitigationIndexed } from "./litigation-handler.ts"

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

const TURKEY_HOLIDAYS = [
    "2025-01-01", "2025-03-30", "2025-03-31", "2025-04-01", "2025-04-23", "2025-05-01", "2025-05-19", "2025-06-06", "2025-06-07", "2025-06-08", "2025-06-09", "2025-07-15", "2025-08-30", "2025-10-29",
    "2026-01-01", "2026-03-19", "2026-03-20", "2026-03-21", "2026-03-22", "2026-04-23", "2026-05-01", "2026-05-27", "2026-05-28", "2026-05-29", "2026-05-30", "2026-07-15", "2026-08-30", "2026-10-29"
];

function isWeekend(date: Date) { return date.getDay() === 0 || date.getDay() === 6; }
function isHoliday(date: Date) { return TURKEY_HOLIDAYS.includes(date.toISOString().split('T')[0]); }

function formatTR(date: Date) {
    // 🔥 Gelen tarihi Türkiye saat dilimine (UTC+3) sabitliyoruz.
    // Böylece 21:00'da veritabanına yazılmış tarih, doğru güne (00:00'a) tamamlanıyor.
    const trDate = new Date(date.getTime() + (3 * 60 * 60 * 1000));
    const day = String(trDate.getUTCDate()).padStart(2, '0');
    const month = String(trDate.getUTCMonth() + 1).padStart(2, '0');
    return `${day}.${month}.${trDate.getUTCFullYear()}`;
}

serve(async (req: Request) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })

  try {
    const payload = await req.json();
    const { record } = payload;

    console.log(`[HANDLE_INDEXED] 🚀 Tetiklendi! Evrak Durumu: ${record?.status}, Kaynak: ${record?.document_source}`);

    // 🔥 KESİN ÇÖZÜM: Manuel işlem sekmesinden girilen işlemler için mail oluşturmayı tamamen iptal et!
    if (record?.document_source === 'manual_entry') {
        console.log(`[HANDLE_INDEXED] ⏭️ İPTAL EDİLDİ: Bu işlem Manuel İşlem sekmesinden yapıldığı için müvekkil maili oluşturulmayacak.`);
        return new Response("Manuel işlem, mail bildirimi atlandı.", { status: 200 });
    }

    // 🏛️ DAVA BRANCH — mevcut marka/patent/design indexed akışından tamamen izole.
    // AŞAMA 6B: litigation_indexed artık yalnız task/status otomasyonu için ara statüdür.
    // Mail SADECE frontend otomasyonu tamamlayıp litigation_mail_ready yazdıktan sonra oluşur.
    if (record?.status === 'litigation_mail_ready') {
        console.log(`[HANDLE_INDEXED_LITIGATION] 🏛️ Dava mail-ready branch'ine yönlendirildi.`);
        const litigationAdmin = createClient(
          Deno.env.get('SUPABASE_URL') ?? '',
          Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
        );

        return await handleLitigationIndexed(
            record,
            litigationAdmin,
            corsHeaders
        );
    }

    if (record?.status !== 'indexed') {
        console.log(`[HANDLE_INDEXED] ⏭️ İPTAL EDİLDİ: Evrak henüz indekslenmemiş.`);
        return new Response("İşlem atlandı.", { status: 200 });
    }

    console.log(`[HANDLE_INDEXED] ✅ Evrak indekslenmiş, işlem başlıyor...`);

    const supabaseAdmin = createClient(
      Deno.env.get('SUPABASE_URL') ?? '',
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? ''
    );

    const ipRecordId = record.ip_record_id;
    const transactionId = record.created_transaction_id;
    let txTypeId = String(record.transaction_type_id || '');

    let viewData: any = null;
    const { data: vwData } = await supabaseAdmin.from('portfolio_list_view').select('*').eq('id', ipRecordId).single();
    if (vwData) viewData = vwData;

    let transactionData = null;
    let taskId = null;

    // --- SOYAĞACI (LINEAGE) ALGORİTMASI ---
    let oppositionOwner = "Belirtilmemiş";
    const lineageTxIds: string[] = []; 

    if (transactionId) {
        let currentTxId = transactionId;

        const { data: firstTx } = await supabaseAdmin.from('transactions').select('*').eq('id', transactionId).single();
        if (firstTx) {
            transactionData = firstTx;
            taskId = firstTx.task_id;
            if (!txTypeId) txTypeId = String(firstTx.transaction_type_id || firstTx.type || '');
        }

        // Birleşik yayına itiraz kararlarında tüm itiraz sahiplerini ve bireysel sonuçlarını işlem notundan oku
        if (transactionData?.note && transactionData.note.includes('[Birleşik İtiraz Özeti:')) {
            const summaryMatch = transactionData.note.match(/\[Birleşik İtiraz Özeti:\s*([^\]]+)\]/);
            if (summaryMatch && summaryMatch[1]) {
                oppositionOwner = summaryMatch[1].trim();
            }
        }

        while (currentTxId) {
            lineageTxIds.push(currentTxId);
            const { data: txData } = await supabaseAdmin.from('transactions').select('opposition_owner, parent_id, task_id').eq('id', currentTxId).single();

            if (!txData) break;

            if (!taskId && txData.task_id) taskId = txData.task_id;

            if (oppositionOwner === "Belirtilmemiş" && txData.opposition_owner && txData.opposition_owner.trim() !== '') {
                oppositionOwner = txData.opposition_owner;
            }

            if (['38', '27', '50', '51', '52', '98', '99'].includes(txTypeId) && txData.parent_id) {
                currentTxId = txData.parent_id;
            } else {
                break;
            }
        }

        // Eğer 98 vb. karar işleminde taskId boş kaldıysa, bağlı olduğu ana işlemin (parent_id) görevini tasks tablosundan çöz
        if (!taskId && transactionData?.parent_id) {
            const { data: parentLinkedTask } = await supabaseAdmin
                .from('tasks')
                .select('id')
                .eq('transaction_id', String(transactionData.parent_id))
                .not('task_owner_id', 'is', null)
                .order('created_at', { ascending: false })
                .limit(1)
                .maybeSingle();
            if (parentLinkedTask?.id) {
                taskId = parentLinkedTask.id;
            }
        }
    }

    if (taskId) {
        const { data: checkTask } = await supabaseAdmin.from('tasks').select('id').eq('id', taskId).maybeSingle();
        if (!checkTask) taskId = null;
    }

    const brandName = viewData?.brand_name || "-";
    const applicantNames = viewData?.applicant_names || "-";
    const isPortfolio = viewData?.record_owner_type === 'self';

    // 🔥 WIPO / ARIPO ve Yurtdışı kayıtlar için IR No + Ülke Adı formatlaması
    let appNo = viewData?.application_number || viewData?.registration_number || "";
    const originVal = String(viewData?.origin || "").toUpperCase().trim();
    const countryCode = String(viewData?.country_code || "").toUpperCase().trim();
    let irNo = String(viewData?.wipo_ir || viewData?.aripo_ir || "").trim();

    // Child kayıtta IR numarası boş kalmışsa parent kayıttan tamamla
    if (!irNo && viewData?.parent_id && ["WIPO", "ARIPO"].some(o => originVal.includes(o))) {
        const { data: parentRec } = await supabaseAdmin
            .from('ip_records')
            .select('wipo_ir, aripo_ir')
            .eq('id', viewData.parent_id)
            .maybeSingle();
        if (parentRec) {
            irNo = String(parentRec.wipo_ir || parentRec.aripo_ir || "").trim();
        }
    }

    let countryName = countryCode;
    if (countryCode && !["TR", "TUR", "TURKEY", "TÜRKİYE"].includes(countryCode)) {
        const { data: commonCountries } = await supabaseAdmin
            .from('common')
            .select('data')
            .eq('id', 'countries')
            .maybeSingle();
        const rawData = typeof commonCountries?.data === 'string'
            ? JSON.parse(commonCountries.data)
            : commonCountries?.data;
        const countryList = rawData?.list || rawData || [];
        if (Array.isArray(countryList)) {
            const found = countryList.find((c: any) =>
                String(c.code || c.iso2 || "").toUpperCase() === countryCode
            );
            if (found && (found.tr || found.name)) {
                countryName = String(found.tr || found.name).toLocaleUpperCase('tr-TR');
            }
        }
    }

    const isWipoOrAripo = ["WIPO", "ARIPO"].some(o => originVal.includes(o));
    const isForeignNational = !isWipoOrAripo && (
        ["YURTDIŞI", "YURT DIŞI", "FOREIGN", "ULUSAL"].some(o => originVal.includes(o)) ||
        (countryCode !== "" && !["TR", "TUR", "TURKEY", "TÜRKİYE"].includes(countryCode))
    );

    if (isWipoOrAripo) {
        const baseNo = appNo && irNo && appNo !== irNo
            ? `${appNo} / IR ${irNo}`
            : (irNo ? `IR ${irNo}` : (appNo || "IR No Yok"));
        const originBadge = countryName ? `${originVal} - ${countryName}` : originVal;
        appNo = `${baseNo} (${originBadge})`;
    } else if (isForeignNational && countryName) {
        appNo = appNo ? `${appNo} (${countryName})` : `(${countryName})`;
    } else {
        appNo = appNo || "-";
    }

    let tebligDate = new Date();
    if (record.teblig_tarihi) {
        const dString = record.teblig_tarihi.split('T')[0];
        const [y, m, d] = dString.split('-');
        tebligDate = new Date(Number(y), Number(m) - 1, Number(d));
    }

    async function getRecipients(viewData: any, currentTaskId: any, currentTaskType: string, explicitPersonIds: string[] | null = null) {
        const to: string[] = [];
        const cc: string[] = [];
        // explicitPersonIds=[] is an intentional fail-closed choice: never fall back
        // to the owner of a third-party trademark when cancellation case ownership is unknown.
        let personIds: string[] = Array.isArray(explicitPersonIds)
            ? [...new Set(explicitPersonIds.map(String).filter(Boolean))]
            : [];

        const ipType = viewData?.ip_type || 'trademark';

        if (!Array.isArray(explicitPersonIds) && currentTaskId) {
            const { data: taskData } = await supabaseAdmin.from('tasks').select('task_owner_id').eq('id', currentTaskId).maybeSingle();
            if (taskData && taskData.task_owner_id) personIds.push(String(taskData.task_owner_id));
        }

        if (!Array.isArray(explicitPersonIds) && personIds.length === 0 && viewData?.applicants_json) {
            let parsedApplicants = [];
            try { parsedApplicants = typeof viewData.applicants_json === 'string' ? JSON.parse(viewData.applicants_json) : viewData.applicants_json; } catch(e) {}
            if (Array.isArray(parsedApplicants)) personIds = parsedApplicants.map((a: any) => String(a.id)).filter(Boolean);
        }

        if (personIds.length > 0) {
            const { data: prData } = await supabaseAdmin.from('persons_related').select('*').in('person_id', personIds);

            if (prData && prData.length > 0) {
                for (const pr of prData) {
                    if (pr.email) {
                        let isResponsible = false, notifyTo = false, notifyCc = false;

                        if (ipType === 'trademark') { isResponsible = pr.resp_trademark; notifyTo = pr.notify_trademark_to; notifyCc = pr.notify_trademark_cc; } 
                        else if (ipType === 'patent') { isResponsible = pr.resp_patent; notifyTo = pr.notify_patent_to; notifyCc = pr.notify_patent_cc; } 
                        else if (ipType === 'design') { isResponsible = pr.resp_design; notifyTo = pr.notify_design_to; notifyCc = pr.notify_design_cc; }

                        if (isResponsible) {
                            if (notifyTo) to.push(pr.email.trim());
                            if (notifyCc) cc.push(pr.email.trim());
                            if (!notifyTo && !notifyCc) to.push(pr.email.trim());
                        }
                    }
                }
            }

            if (to.length === 0 && cc.length > 0) {
                to.push(cc[0]);
            }

            if (to.length === 0) {
                const { data: pData } = await supabaseAdmin.from('persons').select('email').in('id', personIds);
                if (pData && pData.length > 0) {
                    pData.forEach((p: any) => { if (p.email) to.push(p.email.trim()); });
                }
            }
        }

        const { data: internalCcs } = await supabaseAdmin.from('evreka_mail_cc_list').select('email, transaction_types');
        if (internalCcs && internalCcs.length > 0) {
            internalCcs.forEach((internal: any) => {
                if (internal.email) {
                    const types = internal.transaction_types || [];
                    if (types.includes('All') || types.includes(currentTaskType) || types.includes(Number(currentTaskType))) {
                        cc.push(internal.email.trim().toLowerCase());
                    }
                }
            });
        }

        return { 
            to: [...new Set(to)].filter(Boolean), 
            cc: [...new Set(cc)].filter(Boolean).filter(e => !to.includes(e)), 
            primaryClientId: personIds.length > 0 ? personIds[0] : null
        };
    }

    let { to: finalTo, cc: finalCc, primaryClientId } = await getRecipients(viewData, taskId, txTypeId);

    // 🔥 GÖREVLERİ (TASKS) DAHA ERKEN ÇEKİYORUZ Kİ TARİHLERİ KULLANABİLELİM
    const evalTasksRes = await supabaseAdmin.from('tasks').select('id, official_due_date').eq('transaction_id', transactionId).eq('task_type_id', '66').limit(1);
    const evalTaskId = (evalTasksRes.data && evalTasksRes.data.length > 0) ? evalTasksRes.data[0].id : null;

    const { data: triggeredTasks } = await supabaseAdmin
        .from('tasks')
        .select('id, official_due_date')
        .eq('transaction_id', transactionId)
        .eq('status', 'awaiting_client_approval')
        .order('created_at', { ascending: false })
        .limit(1);

    const newTriggeredTaskId = (triggeredTasks && triggeredTasks.length > 0) ? triggeredTasks[0].id : null;

    // 🔥 ÇÖZÜM 1: GERÇEK GÖREV TARİHİNİ BULMA
    let taskOfficialDueDate = null;
    if (triggeredTasks && triggeredTasks.length > 0 && triggeredTasks[0].official_due_date) {
        taskOfficialDueDate = triggeredTasks[0].official_due_date;
    } else if (evalTasksRes.data && evalTasksRes.data.length > 0 && evalTasksRes.data[0].official_due_date) {
        taskOfficialDueDate = evalTasksRes.data[0].official_due_date;
    } else if (taskId) {
        const { data: mainTask } = await supabaseAdmin.from('tasks').select('official_due_date').eq('id', taskId).maybeSingle();
        if (mainTask && mainTask.official_due_date) taskOfficialDueDate = mainTask.official_due_date;
    }

    // --- KARAR VE DAVA ANALİZİ ---
    let decisionAnalysis = {
        isLawsuitRequired: false,
        resultText: "-", statusText: "-", statusColor: "#333", 
        summaryText: "Bu evrak ile ilgili tarafınızca yapılması gereken bir işlem bulunmamaktadır.", 
        boxColor: "#e8f0fe", boxBorder: "#0d6efd"      
    };

    if (["31", "32", "33", "34", "35", "36"].includes(txTypeId)) {
        if (txTypeId === "31") {
            decisionAnalysis.resultText = "BAŞVURU SAHİBİ - İTİRAZ KABUL";
            if (isPortfolio) { decisionAnalysis.statusText = "LEHİMİZE (Kazanıldı)"; decisionAnalysis.statusColor = "#237804"; decisionAnalysis.isLawsuitRequired = false; decisionAnalysis.summaryText = "Başvurumuza ilişkin yapılan itiraz kabul edilmiştir. Tescil süreci devam edecektir."; } 
            else { decisionAnalysis.statusText = "ALEYHİMİZE (Başvuru Sahibi İtirazı Kabul Edildi)"; decisionAnalysis.statusColor = "#d32f2f"; decisionAnalysis.isLawsuitRequired = true; decisionAnalysis.summaryText = "Rakip başvuru lehine karar verilmiştir. Bu karara karşı dava açılması gerekmektedir."; }
        } else if (txTypeId === "32") {
            decisionAnalysis.resultText = "BAŞVURU SAHİBİ - İTİRAZ KISMEN KABUL"; decisionAnalysis.statusText = "KISMEN ALEYHE"; decisionAnalysis.statusColor = "#d97706"; decisionAnalysis.isLawsuitRequired = true; 
            if (isPortfolio) decisionAnalysis.summaryText = "Başvurumuz kısmen kabul edilmiş, kısmen reddedilmiştir. Reddedilen sınıflar için dava açma hakkımız doğmuştur.";
            else decisionAnalysis.summaryText = "Başvuru Sahibi İtirazı Kısmen Kabul Edildi.";
        } else if (txTypeId === "33") {
            decisionAnalysis.resultText = "BAŞVURU SAHİBİ - İTİRAZ RET";
            if (isPortfolio) { decisionAnalysis.statusText = "ALEYHİMİZE (Başvurumuz Reddedildi)"; decisionAnalysis.statusColor = "#d32f2f"; decisionAnalysis.isLawsuitRequired = true; decisionAnalysis.summaryText = "Başvurumuza ilişkin itiraz süreci aleyhimize sonuçlanmış ve başvurumuz reddedilmiştir. Dava açılması gerekmektedir."; } 
            else { decisionAnalysis.statusText = "LEHİMİZE (Başvuru Sahibi İtirazı Reddedildi)"; decisionAnalysis.statusColor = "#237804"; decisionAnalysis.isLawsuitRequired = false; decisionAnalysis.summaryText = "Başvuru sahibi markasının reddedilmesine karar verilmiştir. Karar lehimizedir."; }
        } else if (txTypeId === "34") {
            decisionAnalysis.resultText = "İTİRAZ SAHİBİ - İTİRAZ KABUL";
            if (isPortfolio) { decisionAnalysis.statusText = "ALEYHİMİZE (İtiraz Sahibi İtirazı Kabul Edildi)"; decisionAnalysis.statusColor = "#d32f2f"; decisionAnalysis.isLawsuitRequired = true; decisionAnalysis.summaryText = "İtiraz sahibi lehine karar verilmiştir (Aleyhimize). Dava açılması gerekmektedir."; } 
            else { decisionAnalysis.statusText = "LEHİMİZE"; decisionAnalysis.statusColor = "#237804"; decisionAnalysis.isLawsuitRequired = false; decisionAnalysis.summaryText = "İtiraz sahibi lehine verilen karar bizim lehimizedir."; }
        } else if (txTypeId === "35") {
            decisionAnalysis.resultText = "KISMEN KABUL"; decisionAnalysis.statusText = "KISMEN ALEYHE"; decisionAnalysis.statusColor = "#d97706"; decisionAnalysis.isLawsuitRequired = true;
            if (isPortfolio) decisionAnalysis.summaryText = "Karar kısmen aleyhimize sonuçlanmıştır. Kaybettiğimiz kısımlar için dava açma hakkımız vardır.";
            else decisionAnalysis.summaryText = "Karar kısmen lehimize, kısmen aleyhimizedir. Aleyhe olan kısımlar için dava açılabilir.";
        } else if (txTypeId === "36") {
            decisionAnalysis.resultText = "İTİRAZ SAHİBİ - İTİRAZ RET";
            if (isPortfolio) { decisionAnalysis.statusText = "LEHİMİZE (İtiraz Reddedildi)"; decisionAnalysis.statusColor = "#237804"; decisionAnalysis.isLawsuitRequired = false; decisionAnalysis.summaryText = "İtiraz sahibinin talebi reddedilmiştir. Karar lehimizedir."; } 
            else { decisionAnalysis.statusText = "ALEYHİMİZE (İtirazımız Reddedildi)"; decisionAnalysis.statusColor = "#d32f2f"; decisionAnalysis.isLawsuitRequired = true; decisionAnalysis.summaryText = "Yaptığımız itiraz nihai olarak reddedilmiştir. Dava açma hakkınız bulunmaktadır."; }
        }
    } else if (txTypeId === "29" || txTypeId === "42") { 
        decisionAnalysis = { isLawsuitRequired: true, resultText: "KISMEN KABUL", statusText: "KISMEN RET", statusColor: "#d97706", summaryText: "Karara itirazımız kısmen kabul edilmiştir.", boxColor: "#fff2f0", boxBorder: "#ff4d4f" };
    } else if (txTypeId === "30" || txTypeId === "43") { 
        decisionAnalysis = { isLawsuitRequired: true, resultText: "RET", statusText: "NİHAİ RET", statusColor: "#d32f2f", summaryText: "Karara itirazımız reddedilmiştir.", boxColor: "#fff2f0", boxBorder: "#ff4d4f" };
    }

    if (decisionAnalysis.isLawsuitRequired) { decisionAnalysis.boxColor = "#fff2f0"; decisionAnalysis.boxBorder = "#ff4d4f"; }

    // 🔥 KUSURSUZ ÇÖZÜM: MAİL TARİHİNİ DOĞRUDAN OLUŞTURULAN İŞTEN (TASK) ALIYORUZ
    // Görev oluşturulurken hafta sonu/resmi tatil atlaması zaten yapıldığı için mail de birebir o tarihi kullanacak.
    let kesinSonTarihTR = "-";
    if (taskOfficialDueDate) {
        const d = new Date(taskOfficialDueDate);
        if (!isNaN(d.getTime())) {
            kesinSonTarihTR = formatTR(d);
            console.log(`[HANDLE_INDEXED] 📅 Tarih doğrudan TASK'tan alındı (Hafta sonu atlanmış halde): ${kesinSonTarihTR}`);
        }
    }

    // 🔥 ÇÖZÜM 2: DAVA SON TARİHİ
    let davaSonTarihi = "-";
    if (decisionAnalysis.isLawsuitRequired) {
        if (kesinSonTarihTR !== "-") {
            davaSonTarihi = kesinSonTarihTR; // Task'tan gelen kusursuz tarih
        } else {
            // Herhangi bir sebeple Task yoksa manuel hesapla (Hafta sonu atlayarak)
            let calculatedDavaDate = new Date(tebligDate);
            calculatedDavaDate.setMonth(calculatedDavaDate.getMonth() + 2);
            let iterDava = 0;
            while ((isWeekend(calculatedDavaDate) || isHoliday(calculatedDavaDate)) && iterDava < 30) {
                calculatedDavaDate.setDate(calculatedDavaDate.getDate() + 1);
                iterDava++;
            }
            davaSonTarihi = formatTR(calculatedDavaDate);
        }
    }

    // 🔥 ÇÖZÜM 3: GENEL SON CEVAP TARİHİ
    let genelSonTarih = kesinSonTarihTR;
    if (taskOfficialDueDate) {
        const d = new Date(taskOfficialDueDate);
        if (!isNaN(d.getTime())) {
            genelSonTarih = formatTR(d);
            console.log(`[HANDLE_INDEXED] 📅 Tarih GÖREVDEN (Task) alındı: ${genelSonTarih}`);
        }
    } 

    // 🔥 YENİ EKLENEN KISIM: İşlem Türü Adını (Alias/Name) Veritabanından Çekiyoruz
    let txTypeName = record.description || txTypeId;
    let duePeriodMonths = 2; 

    // 1. Önce kendi (child) işlem tipinin süresini ve varsayılan adını alalım
    if (txTypeId) {
        const { data: ttData } = await supabaseAdmin.from('transaction_types').select('name, alias, due_period').eq('id', txTypeId).maybeSingle();
        if (ttData) {
            txTypeName = ttData.alias || ttData.name || txTypeName;
            if (ttData.due_period !== null) duePeriodMonths = Number(ttData.due_period);
        }
    }

    // 2. 🔥 KULLANICI TALEBİ: Eğer bu bir alt işlemse (parent'ı varsa), mailde Parent'ın (Ana İşlemin) alias değerini gösterelim!
    if (transactionData && transactionData.parent_id) {
        const { data: pTx } = await supabaseAdmin.from('transactions').select('transaction_type_id').eq('id', transactionData.parent_id).maybeSingle();
        if (pTx && pTx.transaction_type_id) {
            const { data: pTtData } = await supabaseAdmin.from('transaction_types').select('name, alias').eq('id', pTx.transaction_type_id).maybeSingle();
            if (pTtData && (pTtData.alias || pTtData.name)) {
                txTypeName = pTtData.alias || pTtData.name;
            }
        }
    }

    if (genelSonTarih === "-") {
        let calculatedGenelDate = new Date(tebligDate);
        calculatedGenelDate.setMonth(calculatedGenelDate.getMonth() + duePeriodMonths);
        let iterGenel = 0;
        while ((isWeekend(calculatedGenelDate) || isHoliday(calculatedGenelDate)) && iterGenel < 30) {
            calculatedGenelDate.setDate(calculatedGenelDate.getDate() + 1);
            iterGenel++;
        }
        genelSonTarih = formatTR(calculatedGenelDate);
    }

    const formattedTeblig = formatTR(tebligDate);
    let finalSubject = "Yeni Evrak Bildirimi";
    let finalBody = "Sistemimize yeni bir evrak eklenmiştir.";
    let templateId = null;

    // 🔥 1. ANA İŞLEM TİPİNİ BUL
    let parentTaskTypeId = null;

    if (transactionData) {
        // 🔥 YENİ SİSTEM: Arayüzden seçilen Orijinal Parent bilgisini işlem notundan (system note) yakalıyoruz
        if (transactionData.note && transactionData.note.includes('[Kaynak İşlem:')) {
            const match = transactionData.note.match(/\[Kaynak İşlem:\s*(\d+)\]/);
            if (match && match[1]) {
                parentTaskTypeId = match[1];
                console.log(`[HANDLE_INDEXED] 🎯 Arayüzden Seçilen Orijinal Parent Tipi Notlardan Okundu: ${parentTaskTypeId}`);
            }
        } 

        // Eğer notta yoksa (eski veya farklı tipteki işlemler vs.), DB'deki fiziksel ebeveynine bak (Fallback)
        if (!parentTaskTypeId && transactionData.parent_id) {
            const { data: pTx } = await supabaseAdmin.from('transactions').select('transaction_type_id, type').eq('id', transactionData.parent_id).maybeSingle();
            if (pTx) {
                parentTaskTypeId = String(pTx.transaction_type_id || pTx.type || '');
                console.log(`[HANDLE_INDEXED] 🎯 Veritabanındaki Ebeveyn Tipi (Fallback): ${parentTaskTypeId}`);
            }
        }
    }

    // İptal talebine ilişkin third_party marka kaydının applicants_json alanı
    // üçüncü kişi MARKA SAHİPLERİNİ içerir. Bu kişiler müvekkil alıcısı değildir.
    // 68 parent'ına bağlı tasks.task_owner_id üzerinden tekil, teyitli bir
    // müvekkil bulunamazsa e-posta eksik bilgi kuyruğunda tutulur.
    if (parentTaskTypeId === '68' && !isPortfolio) {
        const cancellationParentId = transactionData?.parent_id
            ? String(transactionData.parent_id)
            : null;
        let caseOwners: string[] = [];
        if (cancellationParentId) {
            const [caseChildrenResult, caseParentResult] = await Promise.all([
                supabaseAdmin.from('transactions')
                    .select('id, task_id')
                    .eq('parent_id', cancellationParentId),
                supabaseAdmin.from('transactions')
                    .select('id, task_id')
                    .eq('id', cancellationParentId)
                    .maybeSingle()
            ]);
            if (caseChildrenResult.error || caseParentResult.error) {
                throw new Error('İptal dosyası müvekkil doğrulaması sırasında transaction okunamadı.');
            }
            const caseRows = [
                ...(caseParentResult.data ? [caseParentResult.data] : []),
                ...(caseChildrenResult.data || [])
            ];
            const caseTxIds = [...new Set(caseRows.map((tx: any) => String(tx.id)).filter(Boolean))];
            const taskRefIds = [...new Set(caseRows.map((tx: any) => tx.task_id).filter(Boolean).map(String))];
            const ownerTasks: any[] = [];
            if (caseTxIds.length) {
                const { data, error } = await supabaseAdmin.from('tasks')
                    .select('task_owner_id').in('transaction_id', caseTxIds)
                    .not('task_owner_id', 'is', null);
                if (error) throw new Error('İptal dosyası müvekkil görevleri okunamadı.');
                ownerTasks.push(...(data || []));
            }
            if (taskRefIds.length) {
                const { data, error } = await supabaseAdmin.from('tasks')
                    .select('task_owner_id').in('id', taskRefIds)
                    .not('task_owner_id', 'is', null);
                if (error) throw new Error('İptal dosyası bağlı görevleri okunamadı.');
                ownerTasks.push(...(data || []));
            }
            caseOwners = [...new Set(ownerTasks.map((t: any) => String(t.task_owner_id)).filter(Boolean))];
        }
        const verifiedOwners = caseOwners.length === 1 ? caseOwners : [];
        const recipients = await getRecipients(viewData, null, txTypeId, verifiedOwners);
        finalTo = recipients.to;
        finalCc = recipients.cc;
        primaryClientId = recipients.primaryClientId;
        if (verifiedOwners.length !== 1) {
            console.warn('[CANCELLATION 68] Alıcı teyit edilemedi veya birden fazla müvekkil var; bildirim missing_info statüsünde kalacak.');
        }
    }

    // Parent'e özel template_rules satırı önceliklidir. Örn 68/40, 68/43, 68/100.
    // Aksi halde 'marka', 'trademark' vb. genel şablonlar aynen kullanılır.
    const { data: candidateRules, error: templateRuleError } = await supabaseAdmin
        .from('template_rules')
        .select('template_id, main_process_type')
        .eq('source_type', 'document')
        .eq('sub_process_type', txTypeId);
    if (templateRuleError) throw new Error(`Şablon kuralları okunamadı: ${templateRuleError.message}`);
    const eligibleRules = (candidateRules || []).filter((r: any) => r.template_id);
    const contextualRule = parentTaskTypeId
        ? eligibleRules.find((r: any) => String(r.main_process_type || '') === String(parentTaskTypeId))
        : null;
    const genericRule = eligibleRules.find((r: any) =>
        ['marka', 'trademark', 'general', '', 'suit'].includes(String(r.main_process_type || '')));
    const rule = contextualRule || genericRule || null;
    if (parentTaskTypeId === '68' && ['40', '43', '100'].includes(txTypeId) && !contextualRule) {
        throw new Error(`68/${txTypeId} Marka İptal Talebi mail şablonu yok: önce SQL migrasyonunu çalıştırınız.`);
    }
    // İlk derece iptal kararı henüz YİDK'nin nihai kararı değildir.
    if (parentTaskTypeId === '68' && ['40', '43', '100'].includes(txTypeId)) {
        decisionAnalysis.isLawsuitRequired = false;
        davaSonTarihi = '-';
        const ownAppealRelevant =
            (txTypeId === '40' && isPortfolio) ||
            (txTypeId === '100') ||
            (txTypeId === '43' && !isPortfolio);
        // 40 is used by unrelated processes with due_period=0. If appeal task 7
        // could not be found, the generic fallback would incorrectly say TODAY.
        // For cancellation decisions use the statutory 2-month appeal period.
        if (ownAppealRelevant && !taskOfficialDueDate) {
            const appealDate = new Date(tebligDate);
            const dayOfMonth = appealDate.getDate();
            appealDate.setDate(1);
            appealDate.setMonth(appealDate.getMonth() + 2);
            const lastDay = new Date(appealDate.getFullYear(), appealDate.getMonth() + 1, 0).getDate();
            appealDate.setDate(Math.min(dayOfMonth, lastDay));
            let guards = 0;
            while ((isWeekend(appealDate) || isHoliday(appealDate)) && guards++ < 30) {
                appealDate.setDate(appealDate.getDate() + 1);
            }
            genelSonTarih = formatTR(appealDate);
        }
    }

    if (rule && rule.template_id) {
        templateId = rule.template_id;
        const { data: template } = await supabaseAdmin.from('mail_templates').select('subject, mail_subject, body').eq('id', templateId).maybeSingle();

        if (template) {
            finalSubject = template.mail_subject || template.subject || finalSubject;
            let rawBody = template.body || finalBody;

            // 🔥 3. AKTİF ŞARTLARI BELİRLE (Varyantlar için)
            const recordOwnerType = isPortfolio ? 'self' : 'third_party';
            const activeConditions = [`owner_${recordOwnerType}`];

            if (parentTaskTypeId) {
                // Seçilen Parent neyse doğrudan onun varyantlarını dinamik olarak havuza ekle
                // Örn 2 seçildiyse: parent_2 ve parent_2_self
                // Örn 20 seçildiyse: parent_20 ve parent_20_self
                activeConditions.push(`parent_${parentTaskTypeId}`);
                activeConditions.push(`parent_${parentTaskTypeId}_${recordOwnerType}`);
            }

            console.log(`[HANDLE_INDEXED_VARIANT] 🔍 Şablon: ${templateId}, Aranacak Şartlar:`, activeConditions);

            // 🔥 4. VARYANT TABLOSUNDA ARA
            const { data: variants } = await supabaseAdmin
                .from('mail_template_variants')
                .select('condition_key, body')
                .eq('template_id', templateId)
                .in('condition_key', activeConditions);

            console.log(`[HANDLE_INDEXED_VARIANT] 🎯 Veritabanından dönen Eşleşmeler: `, variants?.map((v: any) => v.condition_key));

            if (variants && variants.length > 0) {
                const specParentVariant = variants.find((v: any) => v.condition_key === `parent_${parentTaskTypeId}_${recordOwnerType}`);
                const parentVariant = variants.find((v: any) => v.condition_key === `parent_${parentTaskTypeId}`);
                const ownerVariant = variants.find((v: any) => v.condition_key === `owner_${recordOwnerType}`);

                if (specParentVariant) {
                    rawBody = specParentVariant.body;
                    console.log(`[HANDLE_INDEXED_VARIANT] ✅ Seçilen Varyant: ${specParentVariant.condition_key} (En Spesifik)`);
                } else if (parentVariant) {
                    rawBody = parentVariant.body;
                    console.log(`[HANDLE_INDEXED_VARIANT] ✅ Seçilen Varyant: ${parentVariant.condition_key} (Standart Parent)`);
                } else if (ownerVariant) {
                    rawBody = ownerVariant.body;
                    console.log(`[HANDLE_INDEXED_VARIANT] ✅ Seçilen Varyant: ${ownerVariant.condition_key} (Sadece Aidiyet)`);
                }
            } else { 
                console.log(`[HANDLE_INDEXED_VARIANT] ℹ️ Eşleşen varyant bulunamadı, ana gövde kullanılacak.`);
            }

            // 68 için yanlışlıkla genel kabul/ret metni kullanılmasını engelle.
            if (parentTaskTypeId === '68' && ['40', '43', '100'].includes(txTypeId)) {
                const expectedCondition = `parent_68_${recordOwnerType}`;
                if (!variants?.some((v: any) => v.condition_key === expectedCondition)) {
                    throw new Error(`68/${txTypeId} e-posta varyantı eksik: ${expectedCondition}`);
                }
            }

            const placeholders: Record<string, string> = {
                "{{applicationNo}}": appNo,
                "{{markName}}": brandName,
                "{{basvuru_no}}": appNo,
                "{{proje_adi}}": brandName,
                "{{teblig_tarihi}}": formattedTeblig, 
                "{{transactionDate}}": formattedTeblig,
                "{{islem_turu_adi}}": txTypeName,
                "{{epats_evrak_no}}": record.document_number || "-",
                "{{applicantNames}}": applicantNames,
                "{{karar_sonucu_baslik}}": decisionAnalysis.resultText,
                "{{karar_durumu_metni}}": decisionAnalysis.statusText,
                "{{karar_durumu_renk}}": decisionAnalysis.statusColor,
                "{{aksiyon_kutusu_bg}}": decisionAnalysis.boxColor,
                "{{aksiyon_kutusu_border}}": decisionAnalysis.boxBorder,
                "{{karar_ozeti_detay}}": decisionAnalysis.summaryText + (decisionAnalysis.isLawsuitRequired ? "<br><br>Bu karara karşı belirtilen tarihe kadar <strong>YİDK Kararının İptali davası</strong> açma hakkınız bulunmaktadır." : ""),
                "{{dava_son_tarihi}}": davaSonTarihi,
                "{{dava_son_tarihi_display_style}}": decisionAnalysis.isLawsuitRequired ? "block" : "none",
                "{{markImageUrl}}": viewData?.brand_image_url || "",
                "{{itiraz_sahibi}}": oppositionOwner,
                "{{resmi_son_cevap_tarihi}}": genelSonTarih, 
                "{{son_odeme_tarihi}}": genelSonTarih,
                "{{son_itiraz_tarihi}}": genelSonTarih,
                "{{deadlineDate}}": davaSonTarihi !== "-" ? davaSonTarihi : genelSonTarih // 🔥 YENİ: Taslaktaki Son Tarih
            };

            for (const [k, v] of Object.entries(placeholders)) {
                finalSubject = finalSubject.replaceAll(k, String(v));
                rawBody = rawBody.replaceAll(k, String(v));
            }
            finalBody = rawBody;
        }
    }

    if (finalTo.length === 0) {
        finalBody += `<br><br><hr><p style="color:red; font-size:12px;"><b>⚠️ SİSTEM TEŞHİS BİLGİSİ (Neden Alıcı Bulunamadı?):</b><br>İlgili müvekkilin (veya başvuru sahibinin) sistemde kayıtlı geçerli bir e-posta adresi veya bildirim yetkisi bulunamadı. Lütfen Kişiler menüsünden ayarları kontrol ediniz.</p>`;
    }

    let finalStatus = finalTo.length === 0 ? "missing_info" : (evalTaskId ? "evaluation_pending" : "pending");
    const mailId = crypto.randomUUID();

    // 🔥 TARİH PARÇALAMA (Veritabanı Hatasını Önlemek İçin ISO'ya Çevirme)
    const cancellationDecisionNoOwnAppeal = parentTaskTypeId === '68' && (
        (txTypeId === '40' && !isPortfolio) || (txTypeId === '43' && isPortfolio)
    );
    const rawDeadline = cancellationDecisionNoOwnAppeal
        ? null
        : (davaSonTarihi !== "-" ? davaSonTarihi : (genelSonTarih !== "-" ? genelSonTarih : null));
    let parsedObjectionDeadline = null;
    if (rawDeadline) {
        try {
            const parts = rawDeadline.split(/[.\/]/);
            if (parts.length === 3 && parts[2].length === 4) {
                parsedObjectionDeadline = new Date(`${parts[2]}-${parts[1].padStart(2, '0')}-${parts[0].padStart(2, '0')}T12:00:00Z`).toISOString();
            } else {
                const d = new Date(rawDeadline);
                if (!isNaN(d.getTime())) parsedObjectionDeadline = d.toISOString();
            }
        } catch (e) {}
    }

    const mailPayload = {
        id: mailId, 
        related_ip_record_id: ipRecordId, 
        associated_task_id: evalTaskId || newTriggeredTaskId || taskId, 
        source_document_id: record.id, 
        associated_transaction_id: transactionId,
        template_id: templateId, 
        to_list: finalTo, 
        cc_list: finalCc, 
        client_id: primaryClientId, 
        subject: finalSubject, 
        body: finalBody, 
        status: finalStatus, 
        mode: "draft", 
        objection_deadline: parsedObjectionDeadline, // 🔥 Güvenli tarih yazıldı
        // 🔥 LİSTEDE GÖZÜKMESİ İÇİN DİNAMİK CONTEXT EKLENDİ
        dynamic_parent_context: JSON.stringify({
            application_no: appNo,
            mark_name: brandName,
            doc_type: txTypeName,
            deadline: rawDeadline || "-" // Arayüzün okuyacağı tarih (DD.MM.YYYY)
        }),
        notification_type: 'marka', 
        source: 'document_index', 
        is_draft: finalStatus === "missing_info", 
        missing_fields: finalTo.length === 0 ? ['recipients'] : []
    };

    const { error: mailInsertError } = await supabaseAdmin.from('mail_notifications').insert(mailPayload);
    if (mailInsertError) throw new Error(`Mail tablosuna yazılamadı: ${mailInsertError.message}`);

    console.log(`[HANDLE_INDEXED] 📎 Ekler toplanıyor...`);
    const attachmentsToInsert: any[] = [];
    const uniqueUrls = new Set();

    if (lineageTxIds.length > 0) {
        const { data: txDocs } = await supabaseAdmin
            .from('transaction_documents')
            .select('document_name, document_url')
            .in('transaction_id', lineageTxIds);

        if (txDocs && txDocs.length > 0) {
            txDocs.forEach(doc => {
                if (!uniqueUrls.has(doc.document_url)) {
                    uniqueUrls.add(doc.document_url);
                    attachmentsToInsert.push({
                        notification_id: mailId,
                        file_name: doc.document_name || "Ek_Evrak.pdf",
                        storage_path: null,
                        url: doc.document_url
                    });
                }
            });
        }
    }

    if (record.file_url && !uniqueUrls.has(record.file_url)) {
        attachmentsToInsert.push({
            notification_id: mailId, 
            file_name: record.file_name || "Tebligat.pdf", 
            storage_path: record.file_path || null, 
            url: record.file_url 
        });
    }

    if (attachmentsToInsert.length > 0) {
        await supabaseAdmin.from('mail_attachments').insert(attachmentsToInsert);
    }

    console.log(`[HANDLE_INDEXED] 🎉 İŞLEM TAMAMLANDI!`);
    return new Response(JSON.stringify({ success: true, mailId }), { headers: { ...corsHeaders, 'Content-Type': 'application/json' } });
  } catch (error: any) {
    console.error("❌ Evrak Endeksleme Hatası:", error.message);
    return new Response(JSON.stringify({ error: error.message }), { status: 400, headers: corsHeaders });
  }
});
