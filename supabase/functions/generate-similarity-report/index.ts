// supabase/functions/generate-similarity-report/index.ts

import { serve } from "https://deno.land/std@0.192.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.39.0";
import { encode } from "https://deno.land/std@0.192.0/encoding/base64.ts";
import {
    Document,
    Packer,
    Paragraph,
    TextRun,
    Table,
    TableRow,
    TableCell,
    WidthType,
    AlignmentType,
    PageBreak,
    ImageRun,
    BorderStyle
} from "npm:docx@8.5.0";

const corsHeaders = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type'
};

const FONT_FAMILY = "Montserrat";
const GLOBAL_FONT_SIZE = 18;
const COLORS = {
    CLIENT_HEADER: "1E40AF",
    SIMILAR_HEADER: "64748B",
    TEXT_DARK: "1E293B",
    NICE_BG: "F1F5F9",
    BORDER_LIGHT: "E2E8F0",
    DEADLINE_BG: "DBEAFE",
    DEADLINE_TEXT: "1E40AF",
    EXPERT_BG: "F8FAFC",
    EXPERT_BORDER: "1E40AF"
};

type DocxImageType = "png" | "jpg" | "gif" | "bmp";

interface ValidatedImage {
    data: Uint8Array;
    type: DocxImageType;
}

// docx@8.5.0 Packer.toBuffer() aşamasında WEBP, SVG, TIFF veya bozuk/404 HTML yanıtları
// "Unsupported image type" / "Invalid JPG" hatasıyla tüm fonksiyonu çökertir.
// Bu fonksiyon gerçek dosya imzasını (magic bytes) doğrular; desteklenmeyen formatları güvenle eler.
function validateDocxImageBytes(buf: ArrayBuffer | null): ValidatedImage | null {
    if (!buf || buf.byteLength < 24 || buf.byteLength > 2_000_000) return null; // 2MB üstü dev görsellerin Edge RAM'ini tüketmesini önle
    const bytes = new Uint8Array(buf);

    // PNG: 89 50 4E 47 0D 0A 1A 0A
    if (
        bytes[0] === 0x89 &&
        bytes[1] === 0x50 &&
        bytes[2] === 0x4E &&
        bytes[3] === 0x47 &&
        bytes[4] === 0x0D &&
        bytes[5] === 0x0A &&
        bytes[6] === 0x1A &&
        bytes[7] === 0x0A
    ) {
        return { data: bytes, type: "png" };
    }

    // JPEG: FF D8 FF (ve içinde geçerli SOF marker bulunmalı ki image-size çökmesin)
    if (bytes[0] === 0xFF && bytes[1] === 0xD8 && bytes[2] === 0xFF) {
        let hasSof = false;
        for (let i = 2; i < bytes.length - 9; i++) {
            if (bytes[i] === 0xFF) {
                const marker = bytes[i + 1];
                if (
                    (marker >= 0xC0 && marker <= 0xC3) ||
                    (marker >= 0xC5 && marker <= 0xC7) ||
                    (marker >= 0xC9 && marker <= 0xCB) ||
                    (marker >= 0xCD && marker <= 0xCF)
                ) {
                    hasSof = true;
                    break;
                }
            }
        }
        return hasSof ? { data: bytes, type: "jpg" } : null;
    }

    // GIF: "GIF87a" veya "GIF89a"
    if (
        bytes[0] === 0x47 &&
        bytes[1] === 0x49 &&
        bytes[2] === 0x46 &&
        bytes[3] === 0x38 &&
        (bytes[4] === 0x37 || bytes[4] === 0x39) &&
        bytes[5] === 0x61
    ) {
        return { data: bytes, type: "gif" };
    }

    // BMP: "BM"
    if (bytes[0] === 0x42 && bytes[1] === 0x4D && bytes.byteLength > 54) {
        return { data: bytes, type: "bmp" };
    }

    // WEBP ("RIFF....WEBP"), SVG ("<svg"), HTML ("<!DOC") vb. docx@8.5.0 tarafından desteklenmez -> "(Görsel Yok)" göster
    return null;
}

async function downloadValidatedImage(
    imagePath: string,
    supabase: any,
    cache: Map<string, Promise<ValidatedImage | null>>
): Promise<ValidatedImage | null> {
    const key = String(imagePath || "").trim();
    if (!key) return null;
    if (cache.has(key)) return await cache.get(key)!;

    const job = (async (): Promise<ValidatedImage | null> => {
        try {
            if (key.startsWith("data:image")) {
                const base64Data = key.split(",")[1];
                if (!base64Data) return null;
                const binaryString = atob(base64Data);
                const bytes = new Uint8Array(binaryString.length);
                for (let i = 0; i < binaryString.length; i++) {
                    bytes[i] = binaryString.charCodeAt(i);
                }
                return validateDocxImageBytes(bytes.buffer);
            }

            if (key.startsWith("http")) {
                const resp = await fetch(key, {
                    signal: AbortSignal.timeout(4500)
                });
                if (!resp.ok) return null;
                const arr = await resp.arrayBuffer();
                return validateDocxImageBytes(arr);
            }

            const { data, error } = await supabase.storage.from("brand_images").download(key);
            if (error || !data) return null;
            const arr = await data.arrayBuffer();
            return validateDocxImageBytes(arr);
        } catch (err) {
            console.warn(`[generate-similarity-report] Görsel indirilemedi (${key.slice(0, 80)}):`, err);
            return null;
        }
    })();

    cache.set(key, job);
    return await job;
}

async function createComparisonPage(
    group: any,
    supabase: any,
    imageCache: Map<string, Promise<ValidatedImage | null>>
) {
    const similarMark = group.similarMark || {};
    const monitoredMarks = group.monitoredMarks || [];
    const monitoredMark = monitoredMarks.length > 0 ? monitoredMarks[0] : {};
    const elements: any[] = [];
    const tableRows: TableRow[] = [];

    const docObjectionDeadline = String(similarMark.calculatedDeadline || "-");

    // İki görseli sırayla değil paralel indir (çok markalı müvekkillerde süreyi %60 kısaltır)
    const [monitoredImg, similarImg] = await Promise.all([
        downloadValidatedImage(monitoredMark.imagePath || monitoredMark.brandImageUrl || "", supabase, imageCache),
        downloadValidatedImage(similarMark.imagePath || similarMark.brandImageUrl || "", supabase, imageCache)
    ]);

    tableRows.push(new TableRow({
        height: { value: 400, rule: "atLeast" },
        children: [
            new TableCell({
                width: { size: 50, type: WidthType.PERCENTAGE },
                children: [
                    new Paragraph({
                        children: [new TextRun({ text: "MÜVEKKİL MARKASI", bold: true, size: GLOBAL_FONT_SIZE, color: "FFFFFF", font: FONT_FAMILY })],
                        alignment: AlignmentType.CENTER,
                        spacing: { before: 100, after: 50 }
                    }),
                    new Paragraph({
                        children: [new TextRun({ text: "(İZLENEN)", size: 14, color: "FFFFFF", italics: true, font: FONT_FAMILY })],
                        alignment: AlignmentType.CENTER,
                        spacing: { after: 100 }
                    })
                ],
                shading: { fill: COLORS.CLIENT_HEADER },
                verticalAlign: "center",
                borders: { right: { style: BorderStyle.SINGLE, size: 6, color: "FFFFFF" } }
            }),
            new TableCell({
                width: { size: 50, type: WidthType.PERCENTAGE },
                children: [
                    new Paragraph({
                        children: [new TextRun({ text: "BENZER MARKA", bold: true, size: GLOBAL_FONT_SIZE, color: "FFFFFF", font: FONT_FAMILY })],
                        alignment: AlignmentType.CENTER,
                        spacing: { before: 100, after: 50 }
                    }),
                    new Paragraph({
                        children: [new TextRun({ text: "(BÜLTEN)", size: 14, color: "FFFFFF", italics: true, font: FONT_FAMILY })],
                        alignment: AlignmentType.CENTER,
                        spacing: { after: 100 }
                    })
                ],
                shading: { fill: COLORS.SIMILAR_HEADER },
                verticalAlign: "center"
            })
        ]
    }));

    const createVisualCell = (img: ValidatedImage | null) => {
        const content: Paragraph[] = [];
        if (img) {
            try {
                content.push(new Paragraph({
                    children: [new ImageRun({
                        data: img.data,
                        type: img.type,
                        transformation: { width: 160, height: 160 }
                    } as any)],
                    alignment: AlignmentType.CENTER,
                    spacing: { before: 150, after: 150 }
                }));
            } catch (_) {
                content.push(new Paragraph({
                    children: [new TextRun({ text: "(Görsel Yok)", size: GLOBAL_FONT_SIZE, color: "94A3B8", italics: true, font: FONT_FAMILY })],
                    alignment: AlignmentType.CENTER,
                    spacing: { before: 200, after: 200 }
                }));
            }
        } else {
            content.push(new Paragraph({
                children: [new TextRun({ text: "(Görsel Yok)", size: GLOBAL_FONT_SIZE, color: "94A3B8", italics: true, font: FONT_FAMILY })],
                alignment: AlignmentType.CENTER,
                spacing: { before: 200, after: 200 }
            }));
        }
        return new TableCell({
            children: content,
            verticalAlign: "center",
            shading: { fill: "FFFFFF" },
            borders: { bottom: { style: BorderStyle.SINGLE, size: 4, color: COLORS.BORDER_LIGHT } }
        });
    };

    tableRows.push(new TableRow({
        children: [createVisualCell(monitoredImg), createVisualCell(similarImg)]
    }));

    const safeStr = (v: unknown) => {
        const s = String(v ?? "").trim();
        return s || "-";
    };

    const createInfoRow = (label: string, val1: unknown, val2: unknown, bgColor = "FFFFFF") => {
        return new TableRow({
            children: [
                new TableCell({
                    children: [
                        new Paragraph({ children: [new TextRun({ text: label, bold: true, size: GLOBAL_FONT_SIZE, color: COLORS.SIMILAR_HEADER, font: FONT_FAMILY })], spacing: { before: 80, after: 40 } }),
                        new Paragraph({ children: [new TextRun({ text: safeStr(val1), size: GLOBAL_FONT_SIZE, color: COLORS.TEXT_DARK, font: FONT_FAMILY })], spacing: { after: 80 } })
                    ],
                    shading: { fill: bgColor },
                    margins: { left: 120 },
                    verticalAlign: "center",
                    borders: { right: { style: BorderStyle.SINGLE, size: 2, color: COLORS.BORDER_LIGHT } }
                }),
                new TableCell({
                    children: [
                        new Paragraph({ children: [new TextRun({ text: label, bold: true, size: GLOBAL_FONT_SIZE, color: COLORS.SIMILAR_HEADER, font: FONT_FAMILY })], spacing: { before: 80, after: 40 } }),
                        new Paragraph({ children: [new TextRun({ text: safeStr(val2), size: GLOBAL_FONT_SIZE, color: COLORS.TEXT_DARK, font: FONT_FAMILY })], spacing: { after: 80 } })
                    ],
                    shading: { fill: bgColor },
                    margins: { left: 120 },
                    verticalAlign: "center"
                })
            ]
        });
    };

    const formatNiceClasses = (classes: any) => {
        if (!classes || classes.length === 0) return "-";
        const classArray = Array.isArray(classes) ? classes : String(classes).split(/[,\s]+/).filter(Boolean);
        if (classArray.length === 0) return "-";
        return classArray.map((c: string) => `[${c}]`).join(" ");
    };

    tableRows.push(createInfoRow("Nice Sınıfları", formatNiceClasses(monitoredMark.niceClasses), formatNiceClasses(similarMark.niceClasses), COLORS.NICE_BG));
    tableRows.push(createInfoRow("Başvuru No", monitoredMark.applicationNo, similarMark.applicationNo));
    tableRows.push(createInfoRow("Başvuru Tarihi", monitoredMark.applicationDate, similarMark.applicationDate, "FAFAFA"));
    tableRows.push(createInfoRow("Sahip", monitoredMark.ownerName, similarMark.ownerName));

    const successChance = String(similarMark.bs ?? "").trim();

    const deadlineContent = [
        new Paragraph({ children: [new TextRun({ text: "İTİRAZ İÇİN SON TARİH", size: GLOBAL_FONT_SIZE, color: COLORS.DEADLINE_TEXT, font: FONT_FAMILY })], alignment: AlignmentType.CENTER, spacing: { before: 120, after: 60 } }),
        new Paragraph({ children: [new TextRun({ text: docObjectionDeadline, bold: true, size: GLOBAL_FONT_SIZE, color: COLORS.DEADLINE_TEXT, font: FONT_FAMILY })], alignment: AlignmentType.CENTER, spacing: { after: 120 } })
    ];

    if (successChance !== "") {
        tableRows.push(new TableRow({
            height: { value: 600, rule: "atLeast" },
            children: [
                new TableCell({
                    children: deadlineContent,
                    shading: { fill: COLORS.DEADLINE_BG },
                    verticalAlign: "center",
                    borders: { top: { style: BorderStyle.SINGLE, size: 8, color: COLORS.CLIENT_HEADER }, right: { style: BorderStyle.SINGLE, size: 4, color: "FFFFFF" } }
                }),
                new TableCell({
                    children: [
                        new Paragraph({ children: [new TextRun({ text: "İTİRAZ BAŞARI ŞANSI", size: GLOBAL_FONT_SIZE, color: COLORS.DEADLINE_TEXT, font: FONT_FAMILY })], alignment: AlignmentType.CENTER, spacing: { before: 120, after: 60 } }),
                        new Paragraph({ children: [new TextRun({ text: successChance.includes('%') ? successChance : `%${successChance}`, bold: true, size: GLOBAL_FONT_SIZE, color: COLORS.DEADLINE_TEXT, font: FONT_FAMILY })], alignment: AlignmentType.CENTER, spacing: { after: 120 } })
                    ],
                    shading: { fill: COLORS.DEADLINE_BG },
                    verticalAlign: "center",
                    borders: { top: { style: BorderStyle.SINGLE, size: 8, color: COLORS.SIMILAR_HEADER } }
                })
            ]
        }));
    } else {
        tableRows.push(new TableRow({
            height: { value: 600, rule: "atLeast" },
            children: [
                new TableCell({
                    columnSpan: 2,
                    children: deadlineContent,
                    shading: { fill: COLORS.DEADLINE_BG },
                    verticalAlign: "center",
                    borders: { top: { style: BorderStyle.SINGLE, size: 8, color: COLORS.CLIENT_HEADER } }
                })
            ]
        }));
    }

    const comparisonTable = new Table({
        width: { size: 100, type: WidthType.PERCENTAGE },
        borders: {
            top: { style: BorderStyle.SINGLE, size: 4, color: COLORS.SIMILAR_HEADER },
            bottom: { style: BorderStyle.SINGLE, size: 4, color: COLORS.SIMILAR_HEADER },
            left: { style: BorderStyle.SINGLE, size: 4, color: COLORS.SIMILAR_HEADER },
            right: { style: BorderStyle.SINGLE, size: 4, color: COLORS.SIMILAR_HEADER },
            insideHorizontal: { style: BorderStyle.SINGLE, size: 2, color: COLORS.BORDER_LIGHT },
            insideVertical: { style: BorderStyle.SINGLE, size: 2, color: COLORS.BORDER_LIGHT }
        },
        rows: tableRows
    });
    elements.push(comparisonTable);

    if (similarMark.note && String(similarMark.note).trim() !== "") {
        elements.push(new Paragraph({ text: "", spacing: { after: 150 } }));
        const logoImg = await downloadValidatedImage('https://ip-manager-production-aab4b.web.app/evreka-logo.png', supabase, imageCache);
        const noteTable = new Table({
            width: { size: 100, type: WidthType.PERCENTAGE },
            rows: [
                new TableRow({
                    children: [
                        new TableCell({
                            children: [
                                ...(logoImg ? [new Paragraph({
                                    children: [new ImageRun({ data: logoImg.data, type: logoImg.type, transformation: { width: 100, height: 50 } } as any)],
                                    alignment: AlignmentType.CENTER,
                                    spacing: { before: 100, after: 80 }
                                })] : []),
                                new Paragraph({
                                    children: [new TextRun({ text: "UZMAN DEĞERLENDİRMESİ", bold: true, size: GLOBAL_FONT_SIZE, color: COLORS.EXPERT_BORDER, font: FONT_FAMILY })],
                                    alignment: AlignmentType.CENTER,
                                    spacing: { before: logoImg ? 0 : 120, after: 120 }
                                })
                            ],
                            shading: { fill: "FFFFFF" },
                            verticalAlign: "center",
                            borders: { bottom: { style: BorderStyle.SINGLE, size: 4, color: COLORS.EXPERT_BORDER } }
                        })
                    ]
                }),
                new TableRow({
                    children: [
                        new TableCell({
                            children: [
                                new Paragraph({
                                    children: [new TextRun({ text: String(similarMark.note).trim(), size: GLOBAL_FONT_SIZE, color: COLORS.TEXT_DARK, font: FONT_FAMILY })],
                                    alignment: AlignmentType.LEFT,
                                    spacing: { before: 100, after: 100 }
                                })
                            ],
                            shading: { fill: COLORS.EXPERT_BG },
                            margins: { left: 150, right: 150, top: 100, bottom: 100 },
                            verticalAlign: "center"
                        })
                    ]
                })
            ],
            borders: {
                top: { style: BorderStyle.SINGLE, size: 4, color: COLORS.EXPERT_BORDER },
                bottom: { style: BorderStyle.SINGLE, size: 4, color: COLORS.EXPERT_BORDER },
                left: { style: BorderStyle.SINGLE, size: 4, color: COLORS.EXPERT_BORDER },
                right: { style: BorderStyle.SINGLE, size: 4, color: COLORS.EXPERT_BORDER }
            }
        });
        elements.push(noteTable);
    }

    elements.push(new Paragraph({ text: "", spacing: { after: 400 } }));
    return elements;
}

serve(async (req) => {
    if (req.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders });

    try {
        const supabaseUrl = Deno.env.get('SUPABASE_URL')!;
        const supabaseKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
        const supabase = createClient(supabaseUrl, supabaseKey);

        const { results, bulletinNo, isGlobalRequest } = await req.json();

        if (!results || !Array.isArray(results) || results.length === 0) {
            throw new Error("Rapor üretilecek benzer marka verisi (results) boş veya geçersiz.");
        }

        const owners: Record<string, any[]> = {};
        results.forEach((m) => {
            const ownerName = isGlobalRequest ? "Toplu_Rapor" : (m.monitoredMark?.ownerName || "Bilinmeyen_Sahip");
            if (!owners[ownerName]) owners[ownerName] = [];
            owners[ownerName].push(m);
        });

        const imageCache = new Map<string, Promise<ValidatedImage | null>>();
        let finalDocBase64 = "";
        let finalFileName = "Benzerlik_Raporu.docx";

        for (const [ownerNameKey, matches] of Object.entries(owners)) {
            const groups = matches.map((m) => ({
                similarMark: m.similarMark,
                monitoredMarks: [m.monitoredMark]
            }));

            // Sayfaları 5'erli paralel paketler halinde hazırla (hem hızlı hem bellek dostu)
            const pageElementChunks: any[][] = [];
            const batchSize = 2; // Edge Function 150MB RAM limitini (WORKER_RESOURCE_LIMIT) aşmamak için düşük eşzamanlılık
            for (let b = 0; b < groups.length; b += batchSize) {
                const slice = groups.slice(b, b + batchSize);
                const built = await Promise.all(
                    slice.map((grp) => createComparisonPage(grp, supabase, imageCache))
                );
                pageElementChunks.push(...built);
            }

            const reportContent: any[] = [];
            pageElementChunks.forEach((pageElements, idx) => {
                if (idx > 0) reportContent.push(new Paragraph({ children: [new PageBreak()] }));
                reportContent.push(...pageElements);
            });

            const doc = new Document({ sections: [{ children: reportContent }] });
            const docBuffer = await Packer.toBuffer(doc);

            const safeDocName = ownerNameKey.replace(/[^a-zA-Z0-9]/g, '_').replace(/_+/g, '_').substring(0, 25) || "Muvekkil";
            const fileName = `${safeDocName}_Rapor.docx`;

            finalDocBase64 = encode(new Uint8Array(docBuffer));
            finalFileName = fileName;

            const rawClientId = matches[0]?.monitoredMark?.clientId || matches[0]?.monitoredMark?.details?.clientId || null;
            if (rawClientId && bulletinNo) {
                try {
                    const safeClientFolder = String(rawClientId).replace(/[^a-zA-Z0-9\-_]/g, '_');
                    const safeBulletinFolder = String(bulletinNo).replace(/[^a-zA-Z0-9\-_]/g, '_');
                    const storagePath = `bulletin_reports/${safeBulletinFolder}/${safeClientFolder}/${fileName}`;
                    await supabase.storage.from('brand_images').upload(storagePath, docBuffer, {
                        contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
                        upsert: true
                    });
                } catch (storageErr) {
                    console.warn("[generate-similarity-report] Yedek arşiv yüklemesi atlandı:", storageErr);
                }
            }
        }

        return new Response(
            JSON.stringify({ success: true, file: finalDocBase64, fileName: finalFileName }),
            { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
        );
    } catch (error: any) {
        const errMsg = error?.message || String(error);
        console.error("❌ [generate-similarity-report] Rapor Hatası:", errMsg, error?.stack || "");
        // HTTP 200 ile dönüyoruz ki Supabase JS SDK gerçek hata mesajını "non-2xx status code" diyerek gizlemesin!
        return new Response(
            JSON.stringify({
                success: false,
                error: errMsg,
                stack: error?.stack ? String(error.stack).split('\n').slice(0, 4).join(' | ') : undefined
            }),
            { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
        );
    }
});
