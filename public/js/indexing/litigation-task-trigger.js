// public/js/indexing/litigation-task-trigger.js
// IPGate Dava Yönetimi - AŞAMA 8C-2 + Yabancı Müvekkil 87 Bildirim İşi Entegrasyonu
// Baz: AŞAMA 5S + 6B + 7.
// Ek:
// - suit_decision_task_rules resolver
// - 76 -> 93 ve 77(İstinaf) -> 96 karar-sonrası işler
// - rule bazlı due_period/due_period_unit
// - Yabancı müvekkilli davalarda (nationality_type = 'foreign') 87 - Karar / Tebligat Bildirim İşi üretimi
//
// Konsolide dava indeksleme modülünün automation hook'larını sağlar.
// Marka / Patent / Tasarım indeksleme akışına dokunmaz.
//
// Amaç:
// 1) Dava task tetiklerini transaction_types.task_triggered_rules üzerinden okumak.
// 2) Müvekkili suits.client_id üzerinden task_owner_id olarak bağlamak.
// 3) Süreyi transaction_types.due_period + due_period_unit üzerinden hesaplamak.
// 4) Aynı source transaction için duplicate task oluşmasını önlemek.
// 5) Tetiklenen task'a karşılık work transaction oluşturmak.
// 6) Yabancı müvekkilli davalarda mail-ready öncesinde 87 numaralı bildirim işini oluşturmak.
// 7) Dava statüsünü OTOMATİK değiştirmemek; statü yalnız indeksleme ekranındaki kullanıcı seçimiyle güncellenir.
//
// incoming_documents.status: litigation_indexed -> task/status/87 automation -> litigation_mail_ready.

import './litigation-indexing-write.js';

import {
    DocumentReviewManager
} from './document-review-manager.js';

import {
    supabase,
    taskService
} from '../../supabase-config.js';

import {
    showNotification,
    formatToTRDate,
    addMonthsToDate,
    findNextWorkingDay,
    isWeekend,
    isHoliday,
    TURKEY_HOLIDAYS
} from '../../utils.js';

const proto = DocumentReviewManager.prototype;

function normRole(value) {
    return String(value || '')
        .toLocaleLowerCase('tr-TR')
        .trim();
}

function normalizeDateInput(raw) {
    if (!raw) return null;

    if (raw instanceof Date) {
        return Number.isNaN(raw.getTime())
            ? null
            : new Date(raw);
    }

    const s = String(raw).trim();

    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
        return new Date(`${s}T12:00:00`);
    }

    if (/^\d{4}-\d{2}-\d{2}T/.test(s)) {
        const d = new Date(s);
        return Number.isNaN(d.getTime()) ? null : d;
    }

    const parts = s.split(/[./]/);

    if (parts.length === 3 && parts[2]?.length === 4) {
        const [day, month, year] = parts;

        const d = new Date(
            Number(year),
            Number(month) - 1,
            Number(day),
            12,
            0,
            0,
            0
        );

        return Number.isNaN(d.getTime()) ? null : d;
    }

    const d = new Date(s);
    return Number.isNaN(d.getTime()) ? null : d;
}

function setSafeNoon(date) {
    const d = new Date(date);
    d.setHours(12, 0, 0, 0);
    return d;
}

function calculateOfficialDeadlineFromType(
    manager,
    transactionTypeId,
    deliveryDate
) {
    const delivery = normalizeDateInput(deliveryDate);
    if (!delivery) {
        return {
            date: null,
            error: 'invalid_delivery_date'
        };
    }

    const typeObj = txTypeObject(
        manager,
        transactionTypeId
    );

    const period = Number(
        typeObj?.due_period ??
        typeObj?.duePeriod ??
        0
    );

    const unit = String(
        typeObj?.due_period_unit ??
        typeObj?.duePeriodUnit ??
        ''
    )
        .toLowerCase()
        .trim();

    if (!Number.isFinite(period) || period <= 0) {
        return {
            date: null,
            error: 'missing_due_period',
            period,
            unit
        };
    }

    if (!unit) {
        return {
            date: null,
            error: 'missing_due_period_unit',
            period,
            unit
        };
    }

    let rawDue = new Date(delivery);

    if (unit === 'day' || unit === 'days') {
        rawDue.setDate(
            rawDue.getDate() + period
        );

    } else if (
        unit === 'week' ||
        unit === 'weeks'
    ) {
        rawDue.setDate(
            rawDue.getDate() +
            (period * 7)
        );

    } else if (
        unit === 'month' ||
        unit === 'months'
    ) {
        rawDue = addMonthsToDate(
            rawDue,
            period
        );

    } else {
        return {
            date: null,
            error: 'unsupported_due_period_unit',
            period,
            unit
        };
    }

    const adjusted = findNextWorkingDay(
        rawDue,
        TURKEY_HOLIDAYS
    );

    return {
        date: setSafeNoon(adjusted),
        error: null,
        period,
        unit
    };
}

function calculateOfficialDeadlineFromRuleOrType(
    manager,
    transactionTypeId,
    deliveryDate,
    rule
) {
    const rulePeriod = Number(
        rule?.duePeriod ??
        rule?.due_period ??
        0
    );

    const ruleUnit = String(
        rule?.duePeriodUnit ??
        rule?.due_period_unit ??
        ''
    )
        .toLowerCase()
        .trim();

    if (
        Number.isFinite(rulePeriod) &&
        rulePeriod > 0 &&
        ruleUnit
    ) {
        const delivery = normalizeDateInput(deliveryDate);

        if (!delivery) {
            return {
                date: null,
                error: 'invalid_delivery_date',
                period: rulePeriod,
                unit: ruleUnit
            };
        }

        let rawDue = new Date(delivery);

        if (ruleUnit === 'day' || ruleUnit === 'days') {
            rawDue.setDate(rawDue.getDate() + rulePeriod);
        } else if (ruleUnit === 'week' || ruleUnit === 'weeks') {
            rawDue.setDate(rawDue.getDate() + (rulePeriod * 7));
        } else if (ruleUnit === 'month' || ruleUnit === 'months') {
            rawDue = addMonthsToDate(rawDue, rulePeriod);
        } else {
            return {
                date: null,
                error: 'unsupported_due_period_unit',
                period: rulePeriod,
                unit: ruleUnit
            };
        }

        const adjusted = findNextWorkingDay(
            rawDue,
            TURKEY_HOLIDAYS
        );

        return {
            date: setSafeNoon(adjusted),
            error: null,
            period: rulePeriod,
            unit: ruleUnit
        };
    }

    return calculateOfficialDeadlineFromType(
        manager,
        transactionTypeId,
        deliveryDate
    );
}

function stageKeyFromParentType(typeId) {
    const id = String(typeId || '');

    if (id === '60') return 'cassation';
    if (id === '59') return 'appeal';

    if (['49', '54', '55', '56', '57', '58'].includes(id)) {
        return 'first_instance';
    }

    return null;
}

function resolveDecisionAutomationRule(
    manager,
    {
        incomingTypeId,
        parentTypeId,
        sourceContext
    }
) {
    const sourceType = txTypeObject(manager, incomingTypeId);

    if (!sourceType) return null;

    const eventKind = String(
        sourceType.suit_event_kind ??
        sourceType.suitEventKind ??
        ''
    )
        .toLowerCase()
        .trim();

    if (eventKind !== 'decision') return null;

    const rules = parseTriggerRules(
        sourceType.suit_decision_task_rules ??
        sourceType.suitDecisionTaskRules
    )
        .filter((rule) => rule && rule.enabled !== false)
        .sort(
            (a, b) =>
                Number(a.priority ?? 100) -
                Number(b.priority ?? 100)
        );

    const stage = String(
        sourceContext?.stage ||
        stageKeyFromParentType(parentTypeId) ||
        ''
    );

    const outcome = String(
        sourceContext?.client_outcome ??
        sourceContext?.clientOutcome ??
        ''
    );

    if (!stage || !outcome) return null;

    for (const rule of rules) {
        const ruleStage = String(rule.stage || '');

        if (ruleStage && ruleStage !== stage) {
            continue;
        }

        const outcomes = normalizeStringArray(
            rule.client_outcomes ??
            rule.clientOutcomes
        );

        if (
            outcomes.length > 0 &&
            !outcomes.includes(outcome)
        ) {
            continue;
        }

        const taskTypeId =
            rule.task_type_id ??
            rule.taskTypeId;

        if (!taskTypeId) continue;

        return {
            taskTypeId: String(taskTypeId),
            legalBasis:
                rule.legal_basis ??
                rule.legalBasis ??
                `Karar sonucu: ${outcome}`,
            deadlineMode:
                rule.deadline_mode ??
                rule.deadlineMode ??
                'decision_rule_due_period',
            ruleId:
                rule.id ??
                rule.rule_id ??
                null,
            duePeriod: Number(
                rule.due_period ??
                rule.duePeriod ??
                0
            ),
            duePeriodUnit: String(
                rule.due_period_unit ??
                rule.duePeriodUnit ??
                ''
            ),
            ruleKind: 'decision',
            stage,
            clientOutcome: outcome,
            nextStage:
                rule.next_stage ??
                rule.nextStage ??
                null
        };
    }

    return null;
}

function calculateOperationalDeadline(officialDueDate) {
    if (!officialDueDate) return null;

    // Mevcut IPGate indeksleme yaklaşımıyla uyumlu:
    // resmî tarihten 3 takvim günü önce; tatil/hafta sonu ise geriye
    // doğru ilk çalışma günü.
    const operational = new Date(officialDueDate);
    operational.setDate(operational.getDate() - 3);

    while (
        isWeekend(operational) ||
        isHoliday(operational, TURKEY_HOLIDAYS)
    ) {
        operational.setDate(
            operational.getDate() - 1
        );
    }

    return setSafeNoon(operational);
}

function txTypeObject(manager, id) {
    return (manager.allTransactionTypes || [])
        .find(
            (type) =>
                String(type.id) === String(id)
        ) || null;
}

function txTypeName(manager, id) {
    const obj = txTypeObject(manager, id);

    return (
        obj?.alias ||
        obj?.name ||
        `İşlem ${id}`
    );
}

function parseTriggerRules(raw) {
    if (!raw) return [];

    if (Array.isArray(raw)) {
        return raw;
    }

    if (typeof raw === 'string') {
        try {
            const parsed = JSON.parse(raw);
            return Array.isArray(parsed)
                ? parsed
                : (parsed ? [parsed] : []);
        } catch {
            return [];
        }
    }

    if (typeof raw === 'object') {
        return [raw];
    }

    return [];
}

function normalizeStringArray(raw) {
    if (!raw) return [];

    if (Array.isArray(raw)) {
        return raw
            .map((item) => String(item))
            .filter(Boolean);
    }

    if (typeof raw === 'string') {
        try {
            const parsed = JSON.parse(raw);

            if (Array.isArray(parsed)) {
                return parsed
                    .map((item) => String(item))
                    .filter(Boolean);
            }
        } catch {
            return raw
                .split(',')
                .map((item) => item.trim())
                .filter(Boolean);
        }
    }

    return [];
}

function resolveAutomationRule(
    manager,
    {
        incomingTypeId,
        clientRole,
        parentTypeId
    }
) {
    const incoming = String(
        incomingTypeId || ''
    );

    const parent = String(
        parentTypeId || ''
    );

    const role = normRole(clientRole);

    const sourceType =
        txTypeObject(
            manager,
            incoming
        );

    if (!sourceType) {
        return null;
    }

    const rules =
        parseTriggerRules(
            sourceType.task_triggered_rules ??
            sourceType.taskTriggeredRules
        )
        .filter(
            (rule) =>
                rule &&
                rule.enabled !== false
        )
        .sort(
            (a, b) =>
                Number(a.priority ?? 100) -
                Number(b.priority ?? 100)
        );

    for (const rule of rules) {
        const requiredRole =
            normRole(
                rule.client_role ??
                rule.clientRole ??
                ''
            );

        if (
            requiredRole &&
            requiredRole !== role
        ) {
            continue;
        }

        const allowedParents =
            normalizeStringArray(
                rule.parent_type_ids ??
                rule.parentTypeIds ??
                rule.parent_transaction_type_ids ??
                rule.parentTransactionTypeIds
            );

        if (
            allowedParents.length > 0 &&
            !allowedParents.includes(parent)
        ) {
            continue;
        }

        const taskTypeId =
            rule.task_type_id ??
            rule.taskTypeId ??
            rule.target_task_type_id ??
            rule.targetTaskTypeId;

        if (!taskTypeId) {
            continue;
        }

        return {
            taskTypeId:
                String(taskTypeId),

            legalBasis:
                rule.legal_basis ??
                rule.legalBasis ??
                null,

            deadlineMode:
                rule.deadline_mode ??
                rule.deadlineMode ??
                'transaction_type_due_period',

            ruleId:
                rule.id ??
                rule.rule_id ??
                null,

            duePeriod: null,
            duePeriodUnit: null,
            ruleKind: 'standard'
        };
    }

    // Geriye dönük uyumluluk:
    // task_triggered scalar alanı koşulsuz tek task tanımları için çalışmaya devam eder.
    const legacyTask =
        sourceType.task_triggered ??
        sourceType.taskTriggered ??
        null;

    if (legacyTask) {
        return {
            taskTypeId:
                String(legacyTask),

            legalBasis:
                null,

            deadlineMode:
                'transaction_type_due_period',

            ruleId:
                'legacy_task_triggered',

            duePeriod: null,
            duePeriodUnit: null,
            ruleKind: 'legacy'
        };
    }

    return null;
}

if (!proto.__litigationTaskAutomationStage5Patched) {
    Object.defineProperty(
        proto,
        '__litigationTaskAutomationStage5Patched',
        {
            value: true,
            writable: false,
            configurable: false,
            enumerable: false
        }
    );

    proto._loadLitigationAutomationContext =
        async function({
            suitId,
            sourceTransactionId
        }) {
            const [
                suitResult,
                txResult
            ] = await Promise.all([
                supabase
                    .from('suits')
                    .select(`
                        id,
                        title,
                        file_no,
                        court_name,
                        client_id,
                        client_role,
                        ip_record_id,
                        task_id,
                        status
                    `)
                    .eq(
                        'id',
                        String(suitId)
                    )
                    .maybeSingle(),

                supabase
                    .from('transactions')
                    .select(`
                        id,
                        ip_record_id,
                        transaction_type_id,
                        parent_id,
                        task_id,
                        transaction_date,
                        suit_context
                    `)
                    .eq(
                        'id',
                        String(sourceTransactionId)
                    )
                    .maybeSingle()
            ]);

            if (suitResult.error) {
                throw suitResult.error;
            }

            if (txResult.error) {
                throw txResult.error;
            }

            const suit = suitResult.data;
            const sourceTx = txResult.data;

            if (!suit || !sourceTx) {
                throw new Error(
                    'Dava veya kaynak transaction bulunamadı.'
                );
            }

            const {
                data: parentTx,
                error: parentError
            } = await supabase
                .from('transactions')
                .select(`
                    id,
                    transaction_type_id,
                    ip_record_id,
                    suit_context
                `)
                .eq(
                    'id',
                    String(sourceTx.parent_id || '')
                )
                .maybeSingle();

            if (parentError) {
                throw parentError;
            }

            return {
                suit,
                sourceTx,
                parentTx
            };
        };

    proto._resolveLitigationClient =
        async function(suit) {
            if (!suit) {
                return {
                    clientId: null,
                    clientRole: null,
                    resolution: 'missing_suit'
                };
            }

            let clientId =
                suit.client_id
                    ? String(suit.client_id)
                    : null;

            let clientRole =
                normRole(suit.client_role);

            // Eski suit kayıtları için client_role boşsa,
            // client_id'nin suit_parties içindeki rolünden tamamla.
            if (
                clientId &&
                !['davaci', 'davali']
                    .includes(clientRole)
            ) {
                const {
                    data: party
                } = await supabase
                    .from('suit_parties')
                    .select(
                        'person_id, role'
                    )
                    .eq(
                        'suit_id',
                        String(suit.id)
                    )
                    .eq(
                        'person_id',
                        clientId
                    )
                    .limit(1)
                    .maybeSingle();

                if (party?.role) {
                    clientRole =
                        normRole(party.role);
                }
            }

            // Eski suit kayıtları için client_id boşsa;
            // client_role biliniyor ve o rolde gerçek person_id varsa fallback.
            if (
                !clientId &&
                ['davaci', 'davali']
                    .includes(clientRole)
            ) {
                const {
                    data: party
                } = await supabase
                    .from('suit_parties')
                    .select(
                        'person_id, role'
                    )
                    .eq(
                        'suit_id',
                        String(suit.id)
                    )
                    .eq(
                        'role',
                        clientRole
                    )
                    .not(
                        'person_id',
                        'is',
                        null
                    )
                    .limit(1)
                    .maybeSingle();

                if (party?.person_id) {
                    clientId =
                        String(party.person_id);
                }
            }

            return {
                clientId,
                clientRole:
                    ['davaci', 'davali']
                        .includes(clientRole)
                        ? clientRole
                        : null,
                resolution:
                    clientId
                        ? 'resolved'
                        : 'missing_client'
            };
        };

    proto._findExistingLitigationTask =
        async function({
            sourceTransactionId,
            taskTypeId
        }) {
            const {
                data,
                error
            } = await supabase
                .from('tasks')
                .select('id')
                .eq(
                    'transaction_id',
                    String(sourceTransactionId)
                )
                .eq(
                    'task_type_id',
                    String(taskTypeId)
                )
                .limit(1);

            if (error) throw error;

            return data?.[0]?.id || null;
        };

    proto._ensureLitigationWorkTransaction =
        async function({
            suitId,
            parentTransactionId,
            taskId,
            taskTypeId,
            sourceTransactionId
        }) {
            const {
                data: existing,
                error
            } = await supabase
                .from('transactions')
                .select('id')
                .eq(
                    'ip_record_id',
                    String(suitId)
                )
                .eq(
                    'task_id',
                    String(taskId)
                )
                .eq(
                    'transaction_type_id',
                    String(taskTypeId)
                )
                .limit(1);

            if (error) {
                throw error;
            }

            if (existing?.length) {
                return existing[0].id;
            }

            const taskTypeLabel =
                txTypeName(
                    this,
                    taskTypeId
                );

            const result =
                await this._addTransaction(
                    String(suitId),
                    {
                        type:
                            String(
                                taskTypeId
                            ),
                        transactionHierarchy:
                            'child',
                        parentId:
                            String(
                                parentTransactionId
                            ),
                        description:
                            taskTypeLabel,
                        taskId:
                            String(taskId),
                        notes:
                            `[Otomatik Dava Görevi]\n` +
                            `[Kaynak Transaction: ${sourceTransactionId}]`,
                        timestamp:
                            new Date()
                                .toISOString()
                    }
                );

            if (!result?.success) {
                throw new Error(
                    result?.error ||
                    'Görev transaction kaydı oluşturulamadı.'
                );
            }

            return result.id;
        };

    proto._createLitigationTriggeredTask =
        async function({
            incomingDocument,
            context,
            client,
            rule
        }) {
            const suit =
                context.suit;

            const sourceTx =
                context.sourceTx;

            const parentTx =
                context.parentTx;

            const sourceTransactionId =
                String(sourceTx.id);

            const existingTaskId =
                await this
                    ._findExistingLitigationTask({
                        sourceTransactionId,
                        taskTypeId:
                            rule.taskTypeId
                    });

            if (existingTaskId) {
                await this
                    ._ensureLitigationWorkTransaction({
                        suitId:
                            suit.id,
                        parentTransactionId:
                            sourceTx.parent_id,
                        taskId:
                            existingTaskId,
                        taskTypeId:
                            rule.taskTypeId,
                        sourceTransactionId
                    });

                return {
                    taskId:
                        existingTaskId,
                    duplicatePrevented:
                        true
                };
            }

            const deliveryDate =
                incomingDocument
                    .teblig_tarihi ||
                sourceTx.transaction_date;

            const deadlineConfig =
                calculateOfficialDeadlineFromRuleOrType(
                    this,
                    sourceTx.transaction_type_id,
                    deliveryDate,
                    rule
                );

            const officialDue =
                deadlineConfig.date;

            const operationalDue =
                calculateOperationalDeadline(
                    officialDue
                );

            if (!officialDue) {
                throw new Error(
                    `İşlem türü ${sourceTx.transaction_type_id} için DB deadline konfigürasyonu eksik/geçersiz (${deadlineConfig.error || 'unknown'}).`
                );
            }

            const taskTypeLabel =
                txTypeName(
                    this,
                    rule.taskTypeId
                );

            const incomingTypeLabel =
                txTypeName(
                    this,
                    sourceTx.transaction_type_id
                );

            const suitLabel =
                suit.file_no ||
                suit.title ||
                String(suit.id);

            const now =
                new Date()
                    .toISOString();

            // client_id çözülemezse görevi yine kaybetmiyoruz:
            // status=pending seçilerek taskService'in mevcut kullanıcıya
            // fallback ataması korunur.
            const taskStatus =
                client.clientId
                    ? 'open'
                    : 'pending';

            const taskPayload = {
                title:
                    `${taskTypeLabel} - ${suitLabel}`,

                description:
                    `${incomingTypeLabel} evrakının dava dosyasına indekslenmesi ile otomatik oluşturuldu.`,

                task_type_id:
                    String(
                        rule.taskTypeId
                    ),

                status:
                    taskStatus,

                priority:
                    'medium',

                ip_record_id:
                    String(suit.id),

                task_owner_id:
                    client.clientId ||
                    null,

                transaction_id:
                    sourceTransactionId,

                official_due_date:
                    officialDue
                        .toISOString(),

                operational_due_date:
                    operationalDue
                        ?.toISOString() ||
                    officialDue
                        .toISOString(),

                details: {
                    litigation_auto_trigger:
                        true,

                    source_document_id:
                        String(
                            this.pdfId ||
                            incomingDocument.id ||
                            ''
                        ),

                    suit_id:
                        String(
                            suit.id
                        ),

                    suit_file_no:
                        suit.file_no ||
                        null,

                    court_name:
                        suit.court_name ||
                        null,

                    client_role:
                        client.clientRole ||
                        null,

                    owner_resolution:
                        client.resolution,

                    triggering_transaction_type:
                        String(
                            sourceTx.transaction_type_id
                        ),

                    triggered_task_type:
                        String(
                            rule.taskTypeId
                        ),

                    source_transaction_id:
                        sourceTransactionId,

                    parent_transaction_id:
                        sourceTx.parent_id
                            ? String(
                                sourceTx.parent_id
                            )
                            : null,

                    parent_transaction_type:
                        parentTx
                            ?.transaction_type_id
                            ? String(
                                parentTx.transaction_type_id
                            )
                            : null,

                    legal_basis:
                        rule.legalBasis,

                    trigger_rule_id:
                        rule.ruleId ||
                        null,

                    trigger_rule_kind:
                        rule.ruleKind ||
                        'standard',

                    source_suit_context:
                        sourceTx.suit_context ||
                        {},

                    decision_client_outcome:
                        rule.clientOutcome ||
                        sourceTx.suit_context?.client_outcome ||
                        null,

                    planned_next_stage:
                        rule.nextStage ||
                        null,

                    deadline_mode:
                        rule.deadlineMode,

                    due_period:
                        deadlineConfig.period,

                    due_period_unit:
                        deadlineConfig.unit,

                    operational_buffer_days:
                        3,

                    deadline_extension_applied:
                        false
                },

                history: [
                    {
                        action:
                            `${incomingTypeLabel} indekslendi; ${taskTypeLabel} görevi otomatik oluşturuldu.`,
                        timestamp:
                            now,
                        userEmail:
                            this.currentUser
                                ?.email ||
                            null
                    }
                ]
            };

            const result =
                await taskService
                    .createTask(
                        taskPayload
                    );

            if (!result?.success) {
                throw new Error(
                    result?.error
                        ?.message ||
                    result?.error ||
                    'Dava görevi oluşturulamadı.'
                );
            }

            const taskId =
                result.data?.id ||
                result.id;

            if (!taskId) {
                throw new Error(
                    'Görev oluşturuldu fakat task id alınamadı.'
                );
            }

            // Kaynak gelen evrak transaction'ına task bağını koy.
            const {
                error: sourceTxUpdateError
            } = await supabase
                .from('transactions')
                .update({
                    task_id:
                        String(taskId)
                })
                .eq(
                    'id',
                    sourceTransactionId
                );

            if (
                sourceTxUpdateError
            ) {
                console.warn(
                    '[LITIGATION AŞAMA 5] Kaynak transaction task_id güncellenemedi:',
                    sourceTxUpdateError
                );
            }

            // 61/62/63/65 transaction placeholder'ı.
            let workTransactionId =
                null;

            try {
                workTransactionId =
                    await this
                        ._ensureLitigationWorkTransaction({
                            suitId:
                                suit.id,

                            parentTransactionId:
                                sourceTx.parent_id,

                            taskId:
                                String(taskId),

                            taskTypeId:
                                rule.taskTypeId,

                            sourceTransactionId
                        });

            } catch (error) {
                console.warn(
                    '[LITIGATION AŞAMA 5] Work transaction oluşturulamadı; task korunuyor:',
                    error
                );
            }

            return {
                taskId:
                    String(taskId),

                workTransactionId,

                officialDue,
                operationalDue,

                ownerMissing:
                    !client.clientId,

                duplicatePrevented:
                    false
            };
        };

    // Yabancı müvekkilli davalarda 87 - Karar / Tebligat Bildirim İşi oluşturucu
    proto._ensureForeignLitigationNotificationTask =
        async function({
            incomingDocument,
            context,
            client,
            officialDueDate = null
        }) {
            const docSource = String(
                incomingDocument?.document_source ||
                this.pdfData?.document_source ||
                ''
            ).toLowerCase().trim();

            // Yalnızca tebligat / manuel yükleme akışında çalışır (Marka ETEBS_NOTIFICATION_SOURCES ile aynı kural)
            if (!['etebs', 'manual'].includes(docSource)) {
                return { created: false, taskId: null, reason: 'non_notification_source' };
            }

            if (!client?.clientId) {
                return { created: false, taskId: null, reason: 'missing_client_id' };
            }

            const { data: person, error: personErr } = await supabase
                .from('persons')
                .select('id, name, nationality_type, portfolio_manager_user_id')
                .eq('id', String(client.clientId))
                .maybeSingle();

            if (personErr) {
                throw new Error('Müvekkil bilgisi okunamadı: ' + personErr.message);
            }

            if (!person || String(person.nationality_type || '').toLowerCase() !== 'foreign') {
                return { created: false, taskId: null, reason: 'not_foreign_client' };
            }

            const managerUid = person.portfolio_manager_user_id
                ? String(person.portfolio_manager_user_id)
                : null;

            if (!managerUid) {
                throw new Error(`${person.name || 'Yabancı müvekkil'} için portföy sorumlusu (portfolio_manager_user_id) tanımlı değil; 87 numaralı bildirim işi oluşturulamadı.`);
            }

            const { data: managerUser, error: userErr } = await supabase
                .from('users')
                .select('id, email, disabled')
                .eq('id', managerUid)
                .maybeSingle();

            if (userErr) {
                throw new Error('Portföy sorumlusu kontrol edilemedi: ' + userErr.message);
            }

            if (!managerUser || managerUser.disabled) {
                throw new Error(`${person.name || 'Yabancı müvekkil'} için tanımlı portföy sorumlusu aktif değil; 87 numaralı bildirim işi oluşturulamadı.`);
            }

            const sourceDocId = String(incomingDocument.id || this.pdfId || '');
            const sourceTxId = String(context.sourceTx.id);
            const suit = context.suit;

            // Duplicate koruması (aynı evrak + aynı müvekkil için ikinci 87 açılmaz)
            const { data: existing87, error: existErr } = await supabase
                .from('tasks')
                .select('id')
                .eq('task_type_id', '87')
                .eq('details->>source_document_id', sourceDocId)
                .eq('details->>client_id', String(person.id))
                .maybeSingle();

            if (existErr) {
                throw new Error('Mevcut 87 işi kontrol edilemedi: ' + existErr.message);
            }

            // 5 takvim günü son tarih (varsa ana işin resmi son tarihini aşamaz)
            const nowDate = new Date();
            const fiveDay = new Date(nowDate);
            fiveDay.setDate(fiveDay.getDate() + 5);
            const finalDeadline = (officialDueDate instanceof Date && !Number.isNaN(officialDueDate.getTime()) && officialDueDate < fiveDay)
                ? new Date(officialDueDate)
                : fiveDay;
            const deadlineIso = finalDeadline.toISOString();

            // PDF bağlantısını çöz (incoming_documents.file_url -> transaction_documents fallback)
            let pdfUrl = incomingDocument.file_url || this.pdfData?.fileUrl || this.pdfData?.file_url || null;
            let pdfName = incomingDocument.file_name || this.pdfData?.fileName || this.pdfData?.file_name || 'Dava_Tebligati.pdf';

            if (!pdfUrl) {
                const { data: txDoc } = await supabase
                    .from('transaction_documents')
                    .select('document_name, document_url')
                    .eq('transaction_id', sourceTxId)
                    .order('uploaded_at', { ascending: false })
                    .limit(1)
                    .maybeSingle();
                if (txDoc?.document_url) {
                    pdfUrl = txDoc.document_url;
                    pdfName = txDoc.document_name || pdfName;
                }
            }

            if (!pdfUrl) {
                throw new Error('Dava tebligatının PDF bağlantısı bulunamadığı için 87 numaralı bildirim işi oluşturulamadı.');
            }

            let task87Id = existing87?.id ? String(existing87.id) : null;

            if (!task87Id) {
                const suitLabel = suit.file_no || suit.title || String(suit.id);
                const incomingLabel = txTypeName(this, context.sourceTx.transaction_type_id);

                const createRes = await taskService.createTask({
                    title: `Karar / Tebligat Bildirim İşi - ${suitLabel} (${incomingLabel}) | ${person.name}`,
                    description: 'Dava tebligatını / kararını Gmail üzerindeki mevcut e-posta zincirinden yabancı müvekkile bildirdikten sonra işi tamamlayınız.',
                    task_type_id: '87',
                    status: 'open',
                    priority: 'high',
                    task_owner_id: String(person.id),
                    assigned_to: managerUid,
                    ip_record_id: String(suit.id),
                    transaction_id: sourceTxId,
                    official_due_date: deadlineIso,
                    operational_due_date: deadlineIso,
                    details: {
                        source: docSource || 'manual',
                        litigation_notification: true,
                        suit_id: String(suit.id),
                        suit_file_no: suit.file_no || null,
                        court_name: suit.court_name || null,
                        source_document_id: sourceDocId,
                        client_id: String(person.id),
                        assigned_to_email: managerUser.email || null,
                        delivery_channel: 'gmail',
                        document_number: incomingDocument.document_number || null,
                        document_type_id: String(context.sourceTx.transaction_type_id),
                        teblig_tarihi: incomingDocument.teblig_tarihi || context.sourceTx.transaction_date || null,
                        foreign_client_notification: true
                    }
                });

                if (!createRes?.success) {
                    throw new Error(createRes?.error?.message || createRes?.error || '87 numaralı dava bildirim işi oluşturulamadı.');
                }
                task87Id = String(createRes.data?.id || createRes.id);
            }

            // PDF belgesini task_documents tablosuna bağla
            const docPayload = {
                document_name: pdfName,
                document_url: pdfUrl
            };
            const { data: updatedDocs, error: updDocErr } = await supabase
                .from('task_documents')
                .update(docPayload)
                .eq('task_id', task87Id)
                .eq('document_type', 'etebs_notification')
                .select('task_id');

            if (updDocErr) {
                throw new Error('87 işi PDF güncelleme hatası: ' + updDocErr.message);
            }

            if (!updatedDocs || updatedDocs.length === 0) {
                const { error: insDocErr } = await supabase
                    .from('task_documents')
                    .insert({
                        ...docPayload,
                        task_id: task87Id,
                        document_type: 'etebs_notification'
                    });
                if (insDocErr && insDocErr.code !== '23505') {
                    throw new Error('87 işine PDF eklenemedi: ' + insDocErr.message);
                }
            }

            return {
                created: !existing87?.id,
                taskId: task87Id
            };
        };

    // Dava PDF indekslemesi ile otomatik açılan dava görevi (örn. 61, 93, 94, 96, 97)
    // transaction_types.triggers_accrual = true ise bağlı "53 - Tahakkuk Oluşturma" görevini
    // status = 'pending' (Beklemede) olarak açar. Asıl dava görevi 'completed' olduğunda
    // DB'deki trg_handle_accrual_task_status trigger'ı bu işi otomatik 'open' (Açık) yapar.
    proto._ensureLitigationAccrualTask =
        async function({
            context,
            client,
            parentTaskId,
            triggeredTaskTypeId
        }) {
            if (!parentTaskId || !triggeredTaskTypeId) {
                return { created: false, taskId: null, reason: 'missing_parent_task' };
            }

            const triggeredTypeObj = txTypeObject(this, triggeredTaskTypeId);
            const triggersAccrual = triggeredTypeObj
                ? (triggeredTypeObj.triggers_accrual !== false && triggeredTypeObj.triggersAccrual !== false)
                : false;

            if (!triggersAccrual) {
                return { created: false, taskId: null, reason: 'triggers_accrual_false' };
            }

            // Duplicate koruması: Aynı parent_task_id için zaten bir 53 işi varsa ikinci kez açma
            const { data: existing53, error: existErr } = await supabase
                .from('tasks')
                .select('id')
                .eq('task_type_id', '53')
                .eq('details->>parent_task_id', String(parentTaskId))
                .limit(1)
                .maybeSingle();

            if (existErr) {
                throw new Error('Mevcut 53 tahakkuk görevi kontrol edilemedi: ' + existErr.message);
            }

            if (existing53?.id) {
                return { created: false, taskId: String(existing53.id), duplicatePrevented: true };
            }

            // 53 atama kuralını (task_assignments -> id='53') ve kullanıcı e-postasını çöz
            let assignedUid = null;
            let assignedEmail = 'Atanmamış';
            try {
                const { data: rule53 } = await supabase
                    .from('task_assignments')
                    .select('assignee_ids')
                    .eq('id', '53')
                    .maybeSingle();

                if (rule53?.assignee_ids?.length > 0) {
                    assignedUid = String(rule53.assignee_ids[0]);
                    const { data: u53 } = await supabase
                        .from('users')
                        .select('id, email, disabled')
                        .eq('id', assignedUid)
                        .maybeSingle();
                    if (u53 && !u53.disabled) {
                        assignedEmail = u53.email || 'Atanmamış';
                    }
                }
            } catch (err) {
                console.warn('[LITIGATION ACCRUAL] 53 atama kuralı okunamadı:', err);
            }

            // Müvekkil adını çöz
            let clientName = '-';
            if (client?.clientId) {
                const { data: pRow } = await supabase
                    .from('persons')
                    .select('name')
                    .eq('id', String(client.clientId))
                    .maybeSingle();
                if (pRow?.name) clientName = pRow.name;
            }

            const suit = context.suit;
            const suitLabel = suit.file_no || suit.title || String(suit.id);
            const taskTypeLabel = txTypeName(this, triggeredTaskTypeId);
            const parentTaskTitle = `${taskTypeLabel} - ${suitLabel}`;

            const createRes = await taskService.createTask({
                task_type_id: '53',
                title: `Tahakkuk Oluşturma: ${parentTaskTitle}`,
                description: `"${parentTaskTitle}" dava işi otomatik oluşturuldu. Dava işi tamamlandığında tahakkuk görevi aktifleşecektir.`,
                priority: 'high',
                status: 'pending',
                assigned_to: assignedUid,
                ip_record_id: String(suit.id),
                task_owner_id: client?.clientId || null,
                details: {
                    parent_task_id: String(parentTaskId),
                    originalTaskType: String(triggeredTaskTypeId),
                    assigned_to_email: assignedEmail,
                    iprecord_application_no: suit.file_no || '-',
                    iprecord_title: suit.title || suit.court_name || parentTaskTitle,
                    iprecord_applicant_name: clientName,
                    source: 'litigation_index_auto_accrual'
                },
                history: [
                    {
                        action: `"${parentTaskTitle}" görevi için Beklemede durumunda otomatik tahakkuk işi oluşturuldu.`,
                        timestamp: new Date().toISOString(),
                        userEmail: this.currentUser?.email || null
                    }
                ]
            });

            if (!createRes?.success) {
                throw new Error(
                    createRes?.error?.message ||
                    createRes?.error ||
                    '53 numaralı Tahakkuk Oluşturma görevi açılamadı.'
                );
            }

            const accrualTaskId = String(createRes.data?.id || createRes.id);
            return {
                created: true,
                taskId: accrualTaskId
            };
        };

    // Tüm dava müvekkilleri ve tüm indekslenen dava evrakları için (is_evaluation_required bakılmaksızın)
    // 66 - İtiraz/Dava Değerlendirme İşi oluşturucu. Atamayı tetiklenen işin sorumlusundan miras alır.
    proto._ensureLitigationEvaluationTask =
        async function({
            incomingDocument,
            context,
            client,
            primaryTaskId = null,
            officialDueDate = null
        }) {
            const suit = context.suit;
            const sourceTx = context.sourceTx;
            const sourceTransactionId = String(sourceTx.id);
            const sourceDocId = String(incomingDocument.id || this.pdfId || '');

            // 1. Duplicate koruması: Aynı gelen evrak transaction'ı için ikinci bir 66 açma
            const existing66Id = await this._findExistingLitigationTask({
                sourceTransactionId,
                taskTypeId: '66'
            });

            if (existing66Id) {
                return {
                    created: false,
                    taskId: String(existing66Id),
                    duplicatePrevented: true
                };
            }

            // 2. Atanacak kişiyi belirle:
            // Öncelik 1: Aynı indekslemede oluşan asıl dava işinin (61/62/63/65/93/94/96/97) atanan sorumlusu
            // Öncelik 2: Bu dava dosyasında (ip_record_id = suit.id) daha önce açılmış son işin sorumlusu
            // Öncelik 3: Davayı doğuran açılış işinin (suit.task_id) sorumlusu
            // Öncelik 4: Müvekkilin portföy yöneticisi veya işlemi yapan mevcut kullanıcı
            let targetAssigneeUid = null;

            if (primaryTaskId) {
                const { data: pTask } = await supabase
                    .from('tasks')
                    .select('assigned_to')
                    .eq('id', String(primaryTaskId))
                    .maybeSingle();
                if (pTask?.assigned_to) {
                    targetAssigneeUid = String(pTask.assigned_to);
                }
            }

            if (!targetAssigneeUid) {
                const { data: latestSuitTask } = await supabase
                    .from('tasks')
                    .select('assigned_to')
                    .eq('ip_record_id', String(suit.id))
                    .not('task_type_id', 'in', '("53","66","83","87")')
                    .not('assigned_to', 'is', null)
                    .order('created_at', { ascending: false })
                    .limit(1)
                    .maybeSingle();
                if (latestSuitTask?.assigned_to) {
                    targetAssigneeUid = String(latestSuitTask.assigned_to);
                }
            }

            if (!targetAssigneeUid && suit.task_id) {
                const { data: openingTask } = await supabase
                    .from('tasks')
                    .select('assigned_to')
                    .eq('id', String(suit.task_id))
                    .maybeSingle();
                if (openingTask?.assigned_to) {
                    targetAssigneeUid = String(openingTask.assigned_to);
                }
            }

            if (!targetAssigneeUid && client?.clientId) {
                const { data: clientPerson } = await supabase
                    .from('persons')
                    .select('portfolio_manager_user_id')
                    .eq('id', String(client.clientId))
                    .maybeSingle();
                if (clientPerson?.portfolio_manager_user_id) {
                    targetAssigneeUid = String(clientPerson.portfolio_manager_user_id);
                }
            }

            if (!targetAssigneeUid && this.currentUser?.id) {
                targetAssigneeUid = String(this.currentUser.id);
            }

            let targetAssigneeEmail = null;
            if (targetAssigneeUid) {
                const { data: uRow } = await supabase
                    .from('users')
                    .select('email, disabled')
                    .eq('id', targetAssigneeUid)
                    .maybeSingle();
                if (uRow && !uRow.disabled) {
                    targetAssigneeEmail = uRow.email || null;
                }
            }

            // 3. Son tarih hesabı: Tetiklenme anı + 5 takvim günü (varsa asıl işin resmi son tarihini aşamaz)
            const nowDate = new Date();
            const fiveDay = new Date(nowDate);
            fiveDay.setDate(fiveDay.getDate() + 5);
            const evalDeadline = (
                officialDueDate instanceof Date &&
                !Number.isNaN(officialDueDate.getTime()) &&
                officialDueDate < fiveDay
            )
                ? new Date(officialDueDate)
                : fiveDay;
            const evalDeadlineIso = evalDeadline.toISOString();

            const suitLabel = suit.file_no || suit.title || String(suit.id);
            const incomingLabel = txTypeName(this, sourceTx.transaction_type_id);

            const createRes = await taskService.createTask({
                title: `İtiraz/Dava Değerlendirme - ${suitLabel} (${incomingLabel})`,
                description: `${incomingLabel} evrakına ilişkin müvekkil bildirim mail taslağını değerlendirip görüşünüzü ekleyerek onaylayınız.`,
                task_type_id: '66',
                status: 'open',
                priority: 'high',
                ip_record_id: String(suit.id),
                task_owner_id: client?.clientId || null,
                transaction_id: sourceTransactionId,
                assigned_to: targetAssigneeUid,
                official_due_date: evalDeadlineIso,
                operational_due_date: evalDeadlineIso,
                details: {
                    litigation_evaluation: true,
                    source_document_id: sourceDocId,
                    source_transaction_id: sourceTransactionId,
                    related_work_task_id: primaryTaskId ? String(primaryTaskId) : null,
                    suit_id: String(suit.id),
                    suit_file_no: suit.file_no || null,
                    court_name: suit.court_name || null,
                    triggering_transaction_type: String(sourceTx.transaction_type_id),
                    assigned_to_email: targetAssigneeEmail
                },
                history: [
                    {
                        action: `${incomingLabel} indekslendi; 66 - İtiraz/Dava Değerlendirme görevi otomatik oluşturuldu.`,
                        timestamp: nowDate.toISOString(),
                        userEmail: this.currentUser?.email || null
                    }
                ]
            });

            if (!createRes?.success) {
                throw new Error(
                    createRes?.error?.message ||
                    createRes?.error ||
                    '66 numaralı İtiraz/Dava Değerlendirme görevi oluşturulamadı.'
                );
            }

            const evalTaskId = String(createRes.data?.id || createRes.id);

            // task_assignments tablosunda 66 için 'portfolio_manager' kuralı tanımlıysa
            // addTask içindeki DB trigger'ı assigned_to alanını farklı kişiye çevirmesin diye hedef sorumluyu kesinleştiriyoruz:
            if (targetAssigneeUid) {
                await supabase
                    .from('tasks')
                    .update({ assigned_to: targetAssigneeUid })
                    .eq('id', evalTaskId);
            }

            return {
                created: true,
                taskId: evalTaskId,
                assignedTo: targetAssigneeUid
            };
        };

    proto._markLitigationMailReady =
        async function() {
            if (!this.pdfId) {
                throw new Error(
                    'Mail-ready için incoming document id bulunamadı.'
                );
            }

            const {
                data,
                error
            } = await supabase
                .from('incoming_documents')
                .update({
                    status:
                        'litigation_mail_ready'
                })
                .eq(
                    'id',
                    String(this.pdfId)
                )
                .eq(
                    'status',
                    'litigation_indexed'
                )
                .select('id, status')
                .maybeSingle();

            if (error) {
                throw error;
            }

            if (data?.status === 'litigation_mail_ready') {
                console.log(
                    '[LITIGATION AŞAMA 6B] Mail-ready statüsü yazıldı:',
                    data.id
                );

                return true;
            }

            // Idempotent retry: zaten mail-ready ise başarılı kabul et.
            const {
                data: current,
                error: currentError
            } = await supabase
                .from('incoming_documents')
                .select('id, status')
                .eq(
                    'id',
                    String(this.pdfId)
                )
                .maybeSingle();

            if (currentError) {
                throw currentError;
            }

            if (
                current?.status ===
                    'litigation_mail_ready'
            ) {
                return true;
            }

            throw new Error(
                `Dava evrakı mail-ready durumuna alınamadı. Mevcut status: ${current?.status || 'bulunamadı'}`
            );
        };

    proto._runLitigationPostIndexAutomation =
        async function() {
            if (
                this.matchedEntityType !==
                'suit'
            ) {
                return {
                    readyForMail: false,
                    reason: 'not_suit'
                };
            }

            const suitId =
                this.matchedSuit?.id ||
                this.matchedRecord?.id;

            if (
                !suitId ||
                !this.pdfId
            ) {
                return {
                    readyForMail: false,
                    reason: 'missing_suit_or_pdf'
                };
            }

            const {
                data: incomingDocument,
                error: incomingError
            } = await supabase
                .from('incoming_documents')
                .select(`
                    id,
                    status,
                    ip_record_id,
                    created_transaction_id,
                    transaction_type_id,
                    teblig_tarihi,
                    file_name,
                    file_url,
                    document_source,
                    document_number
                `)
                .eq(
                    'id',
                    String(this.pdfId)
                )
                .maybeSingle();

            if (
                incomingError ||
                !incomingDocument
            ) {
                console.error(
                    '[LITIGATION AŞAMA 6B] incoming_document okunamadı:',
                    incomingError
                );

                throw (
                    incomingError ||
                    new Error(
                        'incoming_document bulunamadı.'
                    )
                );
            }

            // AŞAMA 4 başarılı olmadan hiçbir otomasyon çalışmasın.
            if (
                incomingDocument.status !==
                    'litigation_indexed' ||
                !incomingDocument
                    .created_transaction_id ||
                String(
                    incomingDocument
                        .ip_record_id
                ) !== String(suitId)
            ) {
                return {
                    readyForMail: false,
                    reason:
                        'incoming_not_ready_for_post_index'
                };
            }

            const context =
                await this
                    ._loadLitigationAutomationContext({
                        suitId:
                            String(suitId),

                        sourceTransactionId:
                            String(
                                incomingDocument
                                    .created_transaction_id
                            )
                    });

            const client =
                await this
                    ._resolveLitigationClient(
                        context.suit
                    );

            const decisionRule =
                resolveDecisionAutomationRule(
                    this,
                    {
                        incomingTypeId:
                            incomingDocument
                                .transaction_type_id,

                        parentTypeId:
                            context.parentTx
                                ?.transaction_type_id,

                        sourceContext:
                            context.sourceTx
                                ?.suit_context ||
                            {}
                    }
                );

            const rule =
                decisionRule ||
                resolveAutomationRule(
                    this,
                    {
                        incomingTypeId:
                            incomingDocument
                                .transaction_type_id,

                        clientRole:
                            client.clientRole,

                        parentTypeId:
                            context.parentTx
                                ?.transaction_type_id
                    }
                );

            if (!rule) {
                // Usul görevi üretmeyen dava evraklarında da (duruşma zaptı, ara karar, tensip, kesinleşme, lehe karar vb.)
                // tüm müvekkiller için 66 - İtiraz/Dava Değerlendirme İşi ve yabancı müvekkil ise 87 işi oluşturulur!
                const eval66 = await this._ensureLitigationEvaluationTask({
                    incomingDocument,
                    context,
                    client,
                    primaryTaskId: null,
                    officialDueDate: null
                });

                const notif87 = await this._ensureForeignLitigationNotificationTask({
                    incomingDocument,
                    context,
                    client,
                    officialDueDate: null
                });

                if (eval66?.created || notif87?.created) {
                    const msgs = [];
                    if (eval66?.created) msgs.push('İtiraz/Dava Değerlendirme (66) görevi oluşturuldu');
                    if (notif87?.created) msgs.push('Yabancı müvekkil için 87 Bildirim İşi açıldı');
                    showNotification(msgs.join(' · ') + '.', 'info', 6500);
                }

                return {
                    readyForMail: true,
                    taskCreated: false,
                    taskId: null,
                    evaluationTaskId: eval66?.taskId || null,
                    notificationTaskId: notif87?.taskId || null,
                    reason: 'no_task_rule'
                };
            }

            const result =
                await this
                    ._createLitigationTriggeredTask({
                        incomingDocument,
                        context,
                        client,
                        rule
                    });

            let existingOfficialDue = result.officialDue || null;
            if (!existingOfficialDue && result.taskId) {
                try {
                    const { data: exTask } = await supabase
                        .from('tasks')
                        .select('official_due_date')
                        .eq('id', String(result.taskId))
                        .maybeSingle();
                    if (exTask?.official_due_date) {
                        const parsed = new Date(exTask.official_due_date);
                        if (!Number.isNaN(parsed.getTime())) existingOfficialDue = parsed;
                    }
                } catch (_) {}
            }

            // Tetiklenen dava görevi ücrete tabiyse (triggers_accrual = true: 61, 93, 94, 96, 97)
            // Beklemede (pending) statüsünde 53 - Tahakkuk Oluşturma işini oluştur!
            const acc53 = await this._ensureLitigationAccrualTask({
                context,
                client,
                parentTaskId: result.taskId || null,
                triggeredTaskTypeId: rule.taskTypeId
            });

            // Mail-ready tetiklenmeden ÖNCE aynı sorumluya 66 Değerlendirme İşi ve yabancıysa 87 Bildirim İşini oluştur!
            const eval66 = await this._ensureLitigationEvaluationTask({
                incomingDocument,
                context,
                client,
                primaryTaskId: result.taskId || null,
                officialDueDate: existingOfficialDue
            });

            const notif87 = await this._ensureForeignLitigationNotificationTask({
                incomingDocument,
                context,
                client,
                officialDueDate: existingOfficialDue
            });

            const taskLabel =
                txTypeName(
                    this,
                    rule.taskTypeId
                );

            const deadlineEl =
                document.getElementById(
                    'calculatedDeadlineDisplay'
                );

            if (
                deadlineEl &&
                result.officialDue
            ) {
                deadlineEl.value =
                    `${taskLabel} · Resmî: ${formatToTRDate(result.officialDue)} · Operasyonel: ${formatToTRDate(result.operationalDue)}`;
            }

            if (
                result.duplicatePrevented
            ) {
                showNotification(
                    `${taskLabel} görevi zaten mevcut; duplicate oluşturulmadı.`,
                    'info',
                    5000
                );

                return {
                    readyForMail: true,
                    taskCreated: false,
                    taskId: result.taskId,
                    evaluationTaskId: eval66?.taskId || null,
                    notificationTaskId: notif87?.taskId || null,
                    duplicatePrevented: true
                };
            }

            if (result.ownerMissing) {
                showNotification(
                    `${taskLabel} görevi oluşturuldu; ancak dava müvekkili çözülemediği için görev Beklemede durumunda mevcut kullanıcıya bırakıldı.`,
                    'warning',
                    9000
                );

                return {
                    readyForMail: true,
                    taskCreated: true,
                    taskId: result.taskId,
                    evaluationTaskId: eval66?.taskId || null,
                    notificationTaskId: notif87?.taskId || null,
                    ownerMissing: true
                };
            }

            const extraNotes = [];
            if (acc53?.created) extraNotes.push('Beklemede Tahakkuk İşi');
            if (eval66?.created) extraNotes.push('66 Değerlendirme İşi');
            if (notif87?.created) extraNotes.push('87 Bildirim İşi');
            const notifSuffix = extraNotes.length
                ? ` (${extraNotes.join(' ve ')} de açıldı.)`
                : '';

            showNotification(
                `${taskLabel} görevi otomatik oluşturuldu. Resmî son tarih: ${formatToTRDate(result.officialDue)}.${notifSuffix}`,
                'success',
                7000
            );

            return {
                readyForMail: true,
                taskCreated: true,
                taskId: result.taskId,
                accrualTaskId: acc53?.taskId || null,
                evaluationTaskId: eval66?.taskId || null,
                notificationTaskId: notif87?.taskId || null,
                duplicatePrevented: false
            };
        };

    // AŞAMA 4 write başarıyla tamamlandıktan sonra task/status otomasyonu.
    // Otomasyon tamamen bittikten sonra mail-ready statüsüne geçilir.
    proto._afterLitigationIndexingSave =
        async function() {
            try {
                const automationResult =
                    await this
                        ._runLitigationPostIndexAutomation();

                if (
                    automationResult
                        ?.readyForMail
                ) {
                    await this
                        ._markLitigationMailReady();

                    console.log(
                        '[LITIGATION V2] Task/status otomasyonu tamamlandı; mail-ready tetiklendi.',
                        automationResult
                    );
                }

            } catch (error) {
                // Ana transaction ve incoming_document başarıyla kaydedilmiş olabilir.
                // Task/mail-ready hatası ana indekslemeyi rollback etmez.
                console.error(
                    '[LITIGATION V2] Post-index / mail-ready otomasyon hatası:',
                    error
                );

                showNotification(
                    `Dava evrakı indekslendi ancak otomatik görev/mail bildirimi tamamlanamadı: ${error.message || error}`,
                    'warning',
                    10000
                );
            }
        };

    // Dava ekranında kaydetmeden önce task/deadline önizlemesi.
    proto._updateLitigationAutomationDeadlinePreview =
        function() {
            const deadlineEl =
                document.getElementById(
                    'calculatedDeadlineDisplay'
                );

            if (!deadlineEl) {
                return;
            }

            const parentTxId =
                document.getElementById(
                    'parentTransactionSelect'
                )?.value || '';

            const childTypeId =
                document.getElementById(
                    'detectedType'
                )?.value || '';

            const deliveryRaw =
                document.getElementById(
                    'detectedDate'
                )?.value || '';

            if (
                !parentTxId ||
                !childTypeId
            ) {
                deadlineEl.value =
                    'Otomatik görev kuralı için parent ve evrak türünü seçin';
                return;
            }

            const parentTx =
                (this.currentTransactions || [])
                    .find(
                        (tx) =>
                            String(tx.id) ===
                            String(parentTxId)
                    );

            const clientRole =
                this.matchedSuit
                    ?.client_role ||
                null;

            const decisionPreviewContext =
                this._getLitigationDecisionContextFromUi?.(
                    childTypeId,
                    parentTx
                ) || {
                    valid: true,
                    stage: stageKeyFromParentType(
                        parentTx?.transaction_type_id
                    )
                };

            if (decisionPreviewContext.valid === false) {
                deadlineEl.value =
                    decisionPreviewContext.error ||
                    'Karar sonucunu seçin';
                return;
            }

            const decisionRule =
                resolveDecisionAutomationRule(
                    this,
                    {
                        incomingTypeId:
                            childTypeId,
                        parentTypeId:
                            parentTx
                                ?.transaction_type_id,
                        sourceContext: {
                            stage:
                                decisionPreviewContext.stage,
                            client_outcome:
                                decisionPreviewContext.clientOutcome
                        }
                    }
                );

            const rule =
                decisionRule ||
                resolveAutomationRule(
                    this,
                    {
                        incomingTypeId:
                            childTypeId,

                        clientRole,

                        parentTypeId:
                            parentTx
                                ?.transaction_type_id
                    }
                );

            if (!rule) {
                deadlineEl.value =
                    'Bu evrak için otomatik task/deadline tanımlı değil';

                return;
            }

            const taskLabel =
                txTypeName(
                    this,
                    rule.taskTypeId
                );

            if (!deliveryRaw) {
                const typeObj =
                    txTypeObject(
                        this,
                        childTypeId
                    );

                const period =
                    rule.duePeriod ||
                    typeObj?.due_period ||
                    typeObj?.duePeriod ||
                    0;

                const unit =
                    rule.duePeriodUnit ||
                    typeObj?.due_period_unit ||
                    typeObj?.duePeriodUnit ||
                    '-';

                deadlineEl.value =
                    `${taskLabel} · DB süre: ${period} ${unit}`;
                return;
            }

            const deadlineConfig =
                calculateOfficialDeadlineFromRuleOrType(
                    this,
                    childTypeId,
                    deliveryRaw,
                    rule
                );

            const official =
                deadlineConfig.date;

            const operational =
                calculateOperationalDeadline(
                    official
                );

            if (!official) {
                deadlineEl.value =
                    `${taskLabel} · DB süre konfigürasyonu eksik (${deadlineConfig.error || 'unknown'})`;
                return;
            }

            deadlineEl.value =
                `${taskLabel} · Resmî: ${formatToTRDate(official)} · Operasyonel: ${formatToTRDate(operational)}`;
        };
}
