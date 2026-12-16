// public/js/dashboard/executive-dashboard.js

import { supabase } from '../../supabase-config.js';
import { showNotification, TASK_STATUS_MAP } from '../../utils.js';

const STATUS_LABELS = {
    ...(TASK_STATUS_MAP || {}),
    'open': 'Açık',
    'in-progress': 'Devam Ediyor',
    'pending': 'Beklemede',
    'completed': 'Tamamlandı',
    'cancelled': 'İptal Edildi',
    'closed': 'Kapatıldı',
    'archived': 'Arşivlendi',
    'awaiting-approval': 'Onay Bekliyor',
    'awaiting_client_approval': 'Müvekkil Onayı Bekliyor',
    'client_approval_opened': 'Müvekkil Onayı - Açıldı',
    'client_approval_closed': 'Müvekkil Onayı - Kapatıldı',
    'client_no_response_closed': 'Müvekkil Cevaplamadı - Kapatıldı',
    'unknown': 'Belirsiz'
};

const STATUS_COLORS = {
    'open': '#3b82f6',
    'in-progress': '#06b6d4',
    'pending': '#f59e0b',
    'awaiting_client_approval': '#eab308',
    'awaiting-approval': '#f97316',
    'client_approval_opened': '#14b8a6',
    'completed': '#10b981',
    'client_approval_closed': '#34d399',
    'client_no_response_closed': '#64748b',
    'cancelled': '#ef4444',
    'archived': '#94a3b8'
};

const USER_COMPARE_PALETTE = [
    '#2563eb', '#10b981', '#f59e0b', '#ef4444', '#8b5cf6',
    '#06b6d4', '#ec4899', '#84cc16', '#f97316', '#14b8a6',
    '#6366f1', '#dc2626'
];

// Müvekkil (task_owner) & İş Menşei Kırılım Tanımları
const CLIENT_SCOPE_META = {
    'domestic_tr': {
        key: 'domestic_tr',
        label: 'Yerli Müvekkil (Yurtiçi İşi)',
        shortLabel: 'Yerli Müvekkil',
        color: '#2563eb',
        rgb: '37, 99, 235',
        badgeClass: 'badge-scope-dom-tr'
    },
    'domestic_foreign': {
        key: 'domestic_foreign',
        label: 'Yerli Müvekkilin Yurtdışı İşi',
        shortLabel: 'Yerli Müv. Yurtdışı',
        color: '#f59e0b',
        rgb: '245, 158, 11',
        badgeClass: 'badge-scope-dom-int'
    },
    'foreign_tr': {
        key: 'foreign_tr',
        label: 'Yabancı Müvekkilin Yurtiçi İşi',
        shortLabel: 'Yabancı Müv. Yurtiçi',
        color: '#10b981',
        rgb: '16, 185, 129',
        badgeClass: 'badge-scope-for-tr'
    },
    'foreign_foreign': {
        key: 'foreign_foreign',
        label: 'Yabancı Müvekkil (Yurtdışı İşi)',
        shortLabel: 'Yabancı Müv. Yurtdışı',
        color: '#8b5cf6',
        rgb: '139, 92, 246',
        badgeClass: 'badge-scope-other'
    },
    'unlinked': {
        key: 'unlinked',
        label: 'Taraf Kaydı Belirtilmemiş',
        shortLabel: 'Tarafsız',
        color: '#94a3b8',
        rgb: '148, 163, 184',
        badgeClass: 'badge-scope-other'
    }
};

const COMPLETED_STATUSES = new Set([
    'completed',
    'client_approval_closed',
    'client_no_response_closed'
]);

const INACTIVE_TERMINAL_STATUSES = new Set([
    'completed',
    'cancelled',
    'closed',
    'archived',
    'client_approval_closed',
    'client_no_response_closed'
]);

const WAITING_APPROVAL_STATUSES = new Set([
    'awaiting_client_approval',
    'awaiting-approval'
]);

const SPECIAL_TASK_TYPE_NAMES = {
    '53': 'Tahakkuk / Fatura İşi',
    '66': 'Uzman Değerlendirmesi',
    '87': 'Yurtdışı Tebligat Bildirimi'
};

const IP_CATEGORY_LABELS = {
    'trademark': 'Marka',
    'patent': 'Patent',
    'design': 'Tasarım',
    'litigation': 'Dava / Hukuk',
    'accrual': 'Finans / Tahakkuk',
    'other': 'Diğer'
};

const state = {
    isInitialized: false,
    isLoading: false,
    usersMap: new Map(),      // id -> { id, name, email, role }
    txTypesMap: new Map(),    // id -> { id, name, ipType }
    personsMap: new Map(),    // id -> { id, name, isForeign }
    allTasks: [],             // Zenginleştirilmiş tüm görevler
    filteredTasks: [],
    userMetrics: [],
    typeMetrics: [],
    stagedTableCheckIds: new Set(),
    freqChartViewMode: 'status', // 'status' | 'client_scope'
    matrixScopeMode: 'all',      // 'all' | 'domestic_tr' | 'domestic_foreign' | 'foreign_tr'
    filters: {
        startDate: null,
        endDate: null,
        clientScope: 'all',
        ipCategory: 'all',
        taskTypeId: 'all',
        selectedUserIds: [],
        personnelSearch: '',
        dropdownSearch: ''
    },
    charts: {
        userDistribution: null,
        userDuration: null,
        typeFrequency: null,
        arrivalTrend: null,
        comparisonTypeGrouped: null,
        comparisonMonthlyOutput: null,
        modalChart: null
    }
};

const getStatusLabel = (s) => STATUS_LABELS[s] || s || 'Belirsiz';
const getStatusColor = (s, i = 0) => STATUS_COLORS[s] || ['#6366f1', '#ec4899', '#8b5cf6', '#0ea5e9'][i % 4];
const getUserCompareColor = (idx) => USER_COMPARE_PALETTE[idx % USER_COMPARE_PALETTE.length];
const getScopeMeta = (key) => CLIENT_SCOPE_META[key] || CLIENT_SCOPE_META.unlinked;

function escapeHtml(str) {
    return String(str ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

function calcMedian(nums) {
    if (!nums || nums.length === 0) return null;
    const sorted = [...nums].sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    return sorted.length % 2 !== 0
        ? sorted[mid]
        : (sorted[mid - 1] + sorted[mid]) / 2;
}

function formatDays(val) {
    if (val === null || val === undefined || isNaN(val)) return '-';
    if (val < 1 && val > 0) return `${Math.max(1, Math.round(val * 24))} sa`;
    return `${Number(val).toFixed(1)} g`;
}

function destroyModalChart() {
    if (state.charts.modalChart) {
        state.charts.modalChart.destroy();
        state.charts.modalChart = null;
    }
}

function openExpandModal(titleHtml, bodyHtml, onShownCallback = null) {
    destroyModalChart();
    const titleEl = document.getElementById('analyticsExpandModalTitle');
    const bodyEl = document.getElementById('analyticsExpandModalBody');
    if (titleEl) titleEl.innerHTML = titleHtml;
    if (bodyEl) {
        bodyEl.innerHTML = bodyHtml;
        bodyEl.scrollTop = 0;
    }

    if (window.jQuery) {
        const $modal = window.jQuery('#analyticsExpandModal');
        $modal.off('shown.bs.modal.execExpand');
        if (typeof onShownCallback === 'function') {
            $modal.on('shown.bs.modal.execExpand', () => {
                onShownCallback();
            });
        }
        $modal.modal('show');
    } else if (typeof onShownCallback === 'function') {
        setTimeout(onShownCallback, 100);
    }
}

/**
 * Supabase 1000 satır limitine takılmadan tüm satırları sayfalı çeker
 */
async function fetchAllRows(tableName, selectCols, orderCol = null) {
    const all = [];
    const pageSize = 1000;
    let from = 0;

    while (true) {
        let query = supabase.from(tableName).select(selectCols).range(from, from + pageSize - 1);
        if (orderCol) query = query.order(orderCol, { ascending: true });

        const { data, error } = await query;
        if (error) throw error;
        if (!data || data.length === 0) break;

        all.push(...data);
        if (data.length < pageSize) break;
        from += pageSize;
    }
    return all;
}

/**
 * Görev tipinin adını ve IP kategorisini çözümler
 */
function resolveTaskTypeMeta(taskTypeId) {
    const key = String(taskTypeId || '').trim();
    if (!key) return { id: 'unknown', name: 'Belirtilmemiş İş Tipi', category: 'other' };

    if (key === '53') {
        return { id: '53', name: SPECIAL_TASK_TYPE_NAMES['53'], category: 'accrual' };
    }

    const txType = state.txTypesMap.get(key);
    if (txType) {
        let cat = String(txType.ipType || 'other').toLowerCase();
        if (cat === 'suit' || cat === 'lawsuit' || txType.isLitigation) cat = 'litigation';
        if (!IP_CATEGORY_LABELS[cat]) cat = 'other';
        return {
            id: key,
            name: txType.name,
            category: cat
        };
    }

    if (SPECIAL_TASK_TYPE_NAMES[key]) {
        return { id: key, name: SPECIAL_TASK_TYPE_NAMES[key], category: 'trademark' };
    }

    if (['61', '62', '63', '64', '65', '91', '93', '94', '96', '97'].includes(key)) {
        return { id: key, name: `Dava İşi (#${key})`, category: 'litigation' };
    }

    return { id: key, name: `İş Tipi #${key}`, category: 'other' };
}

/**
 * Görevin yurtdışı mı yoksa yurtiçi (TR / TÜRKPATENT) işi mi olduğunu tespit eder
 */
function isForeignJurisdictionTask(rawTask, parentTaskMap, foreignAccrualTaskIds) {
    const checkSingle = (row) => {
        if (!row) return null;
        const details = (row.details && typeof row.details === 'object') ? row.details : {};
        const origin = String(row.iprecordOrigin || details.origin || '').trim().toUpperCase();
        const country = String(row.iprecordCountryCode || details.country_code || details.countryCode || '').trim().toUpperCase();

        if (['WIPO', 'ARIPO', 'MADRID', 'FOREIGN_NATIONAL', 'YURTDIŞI', 'YURTDISI', 'YURTDIŞI ULUSAL', 'ULUSAL', 'NATIONAL'].includes(origin)) {
            if (['ULUSAL', 'NATIONAL'].includes(origin) && (country === 'TR' || country === 'TURKEY')) {
                return false;
            }
            return true;
        }
        if (['TÜRKPATENT', 'TURKPATENT', 'TP', 'TR', 'TURKEY', 'YURTİÇİ', 'YURTICI'].includes(origin)) {
            return false;
        }
        if (country && country !== 'TR' && country !== 'TURKEY') {
            return true;
        }
        if (foreignAccrualTaskIds.has(String(row.id))) {
            return true;
        }
        return null;
    };

    const direct = checkSingle(rawTask);
    if (direct !== null) return direct;

    // 53 nolu tahakkuk işi veya alt görev ise ana görevin menşeini kontrol et
    const details = (rawTask.details && typeof rawTask.details === 'object') ? rawTask.details : {};
    const parentId = details.parent_task_id || details.relatedTaskId || null;
    if (parentId && parentTaskMap.has(String(parentId))) {
        const parentRes = checkSingle(parentTaskMap.get(String(parentId)));
        if (parentRes !== null) return parentRes;
    }

    return false; // Varsayılan: Yurtiçi (TR)
}

/**
 * İlgili taraf (task_owner) kaydına ve işin menşeine göre kapsam sınıfını belirler:
 * - domestic_tr: Yerli Müvekkil (Yurtiçi İşi)
 * - domestic_foreign: Yerli Müvekkilin Yurtdışı İşi
 * - foreign_tr: Yabancı Müvekkilin Yurtiçi İşi
 * - foreign_foreign: Yabancı Müvekkil (Yurtdışı İşi)
 */
function resolveTaskClientScope(rawTask, parentTaskMap, foreignAccrualTaskIds) {
    const details = (rawTask.details && typeof rawTask.details === 'object') ? rawTask.details : {};
    let ownerId = rawTask.task_owner_id || details.relatedPartyId || details.task_owner_id || details.applicant_id || null;

    if (!ownerId) {
        const parentId = details.parent_task_id || details.relatedTaskId || null;
        if (parentId && parentTaskMap.has(String(parentId))) {
            const p = parentTaskMap.get(String(parentId));
            const pDet = (p.details && typeof p.details === 'object') ? p.details : {};
            ownerId = p.task_owner_id || pDet.relatedPartyId || pDet.task_owner_id || null;
        }
    }

    const person = ownerId ? state.personsMap.get(String(ownerId)) : null;
    const isForeignWork = isForeignJurisdictionTask(rawTask, parentTaskMap, foreignAccrualTaskIds);

    if (!person) {
        // Kişi kaydı bulunamazsa görev tipine göre yedek çıkarım (87 nolu görev yabancı müvekkil tebligat işidir)
        if (String(rawTask.task_type_id) === '87') {
            return { scopeKey: isForeignWork ? 'foreign_foreign' : 'foreign_tr', ownerName: rawTask.iprecordApplicantName || 'Yabancı Müvekkil', ownerId: null };
        }
        // Eğer iprecordApplicantName varsa varsayılan yerli kabul et, hiç yoksa unlinked
        if (rawTask.iprecordApplicantName) {
            return {
                scopeKey: isForeignWork ? 'domestic_foreign' : 'domestic_tr',
                ownerName: rawTask.iprecordApplicantName,
                ownerId: null
            };
        }
        return {
            scopeKey: isForeignWork ? 'domestic_foreign' : 'domestic_tr',
            ownerName: 'Belirtilmemiş',
            ownerId: null
        };
    }

    if (person.isForeign) {
        return {
            scopeKey: isForeignWork ? 'foreign_foreign' : 'foreign_tr',
            ownerName: person.name,
            ownerId: person.id
        };
    }

    return {
        scopeKey: isForeignWork ? 'domestic_foreign' : 'domestic_tr',
        ownerName: person.name,
        ownerId: person.id
    };
}

/**
 * Tüm görev, ilgili taraf (persons), personel, işlem tipi ve geçmiş verilerini yükler
 */
async function loadRawAnalyticsDataset(forceReload = false) {
    if (state.isInitialized && !forceReload) return;
    if (state.isLoading) return;
    state.isLoading = true;

    try {
        const [usersRes, txTypesRes, rawPersons, rawTasks, rawHistory, foreignAccrualsRes] = await Promise.all([
            supabase.from('users').select('id, email, display_name, role, disabled'),
            supabase.from('transaction_types').select('id, name, alias, ip_type, suit_event_kind'),
            fetchAllRows('persons', 'id, name, nationality_type, country_code'),
            fetchAllRows(
                'v_tasks_dashboard',
                'id, title, task_type_id, status, priority, task_owner_id, assigned_to, created_at, updated_at, official_due_date, operational_due_date, details, iprecordApplicationNo, iprecordTitle, iprecordApplicantName, iprecordOrigin, iprecordCountryCode'
            ),
            fetchAllRows('task_history', 'task_id, action, created_at'),
            supabase.from('accruals').select('task_id').eq('is_foreign_transaction', true).not('task_id', 'is', null)
        ]);

        if (usersRes.error) throw usersRes.error;
        if (txTypesRes.error) throw txTypesRes.error;

        // 1. İç Personel Haritası
        state.usersMap.clear();
        (usersRes.data || []).forEach(u => {
            if (u.role !== 'client' && u.role !== 'belirsiz' && u.disabled !== true) {
                state.usersMap.set(String(u.id), {
                    id: String(u.id),
                    name: (u.display_name || u.email || 'İsimsiz').trim(),
                    email: u.email || '',
                    role: u.role || 'user'
                });
            }
        });

        // 2. İlgili Taraf (Persons / Task Owner) Haritası (Yerli vs Yabancı Müvekkil)
        state.personsMap.clear();
        (rawPersons || []).forEach(p => {
            const nat = String(p.nationality_type || '').trim().toLowerCase();
            const cc = String(p.country_code || '').trim().toUpperCase();
            const isForeign = nat === 'foreign' || (!nat && cc !== '' && cc !== 'TR' && cc !== 'TURKEY');
            state.personsMap.set(String(p.id), {
                id: String(p.id),
                name: (p.name || 'İsimsiz Taraf').trim(),
                isForeign
            });
        });

        // 3. İşlem / Görev Tipi Haritası
        state.txTypesMap.clear();
        (txTypesRes.data || []).forEach(t => {
            const label = (t.alias || t.name || `Tip #${t.id}`).trim();
            const ipLabel = t.ip_type === 'patent' ? ' (Patent)'
                : t.ip_type === 'design' ? ' (Tasarım)'
                : t.ip_type === 'litigation' || t.suit_event_kind ? ' (Dava)'
                : '';
            state.txTypesMap.set(String(t.id), {
                id: String(t.id),
                name: label.includes('(') ? label : `${label}${ipLabel}`,
                ipType: t.suit_event_kind ? 'litigation' : (t.ip_type || 'other'),
                isLitigation: Boolean(t.suit_event_kind || t.ip_type === 'litigation')
            });
        });

        // 4. Yurtdışı tahakkuk bağlantılı görev seti ve ana görev haritası
        const foreignAccrualTaskIds = new Set(
            (foreignAccrualsRes?.data || []).map(a => String(a.task_id)).filter(Boolean)
        );
        const parentTaskMap = new Map();
        (rawTasks || []).forEach(rt => parentTaskMap.set(String(rt.id), rt));

        // 5. Task History tamamlanma zamanları
        const completionHistoryMap = new Map();
        const completionRegex = /(tamamlan|kapatıl|completed|closed|güncellendi)/i;
        (rawHistory || []).forEach(h => {
            if (!h.task_id || !h.created_at) return;
            if (!completionRegex.test(String(h.action || ''))) return;
            const tId = String(h.task_id);
            const ts = new Date(h.created_at).getTime();
            if (isNaN(ts)) return;
            const prev = completionHistoryMap.get(tId);
            if (!prev || ts > prev) completionHistoryMap.set(tId, ts);
        });

        const now = new Date();
        const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
        const next7DaysEnd = todayStart + (7 * 86400000) + 86399999;

        // 6. Görevleri Zenginleştir
        state.allTasks = (rawTasks || []).map(t => {
            const id = String(t.id);
            const assignedTo = t.assigned_to ? String(t.assigned_to) : null;
            const userObj = assignedTo ? state.usersMap.get(assignedTo) : null;
            const status = String(t.status || 'unknown').trim();
            const createdDate = t.created_at ? new Date(t.created_at) : null;
            const createdTs = createdDate && !isNaN(createdDate.getTime()) ? createdDate.getTime() : null;

            const dueRaw = t.operational_due_date || t.official_due_date || null;
            const dueDate = dueRaw ? new Date(dueRaw) : null;
            const dueTs = dueDate && !isNaN(dueDate.getTime()) ? dueDate.getTime() : null;

            const isCompleted = COMPLETED_STATUSES.has(status);
            const isTerminal = INACTIVE_TERMINAL_STATUSES.has(status);
            const isActive = !isTerminal;
            const isWaitingApproval = WAITING_APPROVAL_STATUSES.has(status);

            let finishedTs = null;
            let durationDays = null;

            if (isCompleted && createdTs) {
                const histTs = completionHistoryMap.get(id);
                const updTs = t.updated_at ? new Date(t.updated_at).getTime() : null;
                if (histTs && histTs >= createdTs) {
                    finishedTs = histTs;
                } else if (updTs && !isNaN(updTs) && updTs >= createdTs) {
                    finishedTs = updTs;
                } else {
                    finishedTs = createdTs;
                }
                durationDays = Math.max(0, (finishedTs - createdTs) / 86400000);
            }

            const isOverdue = Boolean(isActive && dueTs && dueTs < todayStart);
            const isDueSoon7d = Boolean(isActive && dueTs && dueTs >= todayStart && dueTs <= next7DaysEnd);

            let isOnTimeSla = null;
            if (isCompleted && dueTs && finishedTs) {
                const dueDayEnd = new Date(dueDate.getFullYear(), dueDate.getMonth(), dueDate.getDate(), 23, 59, 59, 999).getTime();
                isOnTimeSla = finishedTs <= dueDayEnd;
            }

            const typeMeta = resolveTaskTypeMeta(t.task_type_id);
            const scopeInfo = resolveTaskClientScope(t, parentTaskMap, foreignAccrualTaskIds);

            return {
                id,
                title: t.title || t.iprecordTitle || typeMeta.name,
                appNo: t.iprecordApplicationNo || '',
                status,
                priority: t.priority || 'medium',
                assignedTo,
                userName: userObj ? userObj.name : null,
                isInternalStaff: Boolean(userObj),
                taskTypeId: typeMeta.id,
                taskTypeName: typeMeta.name,
                ipCategory: typeMeta.category,
                clientScope: scopeInfo.scopeKey,
                ownerName: scopeInfo.ownerName,
                ownerId: scopeInfo.ownerId,
                originDisplay: t.iprecordOrigin || (t.iprecordCountryCode || 'TR'),
                createdDate,
                createdTs,
                createdMonth: createdDate && !isNaN(createdDate.getTime()) ? createdDate.toISOString().slice(0, 7) : null,
                finishedTs,
                finishedMonth: finishedTs ? new Date(finishedTs).toISOString().slice(0, 7) : null,
                dueDate,
                dueTs,
                isCompleted,
                isActive,
                isWaitingApproval,
                isOverdue,
                isDueSoon7d,
                durationDays,
                isOnTimeSla
            };
        });

        renderPersonnelMultiSelectList();
        updatePersonnelMultiSelectSummary();
        updateTaskTypeDropdownOptions();
        state.isInitialized = true;
    } catch (err) {
        console.error('Analitik veri seti yüklenemedi:', err);
        showNotification('İş analitiği verileri yüklenirken hata oluştu: ' + (err.message || ''), 'error');
    } finally {
        state.isLoading = false;
    }
}

function emptyScopeCounter() {
    return {
        domestic_tr: 0,
        domestic_foreign: 0,
        foreign_tr: 0,
        foreign_foreign: 0,
        unlinked: 0
    };
}

function renderScopeBadgeHtml(scopeKey) {
    const meta = getScopeMeta(scopeKey);
    return `<span class="badge ${meta.badgeClass} px-2 py-1" style="font-size:0.74rem;">${escapeHtml(meta.shortLabel)}</span>`;
}

/**
 * Çoklu Personel Seçim Dropdown Listesini Çizer
 */
function renderPersonnelMultiSelectList() {
    const listEl = document.getElementById('personnelMultiList');
    if (!listEl) return;

    const q = (state.filters.dropdownSearch || '').toLocaleLowerCase('tr-TR').trim();
    const selectedSet = new Set(state.filters.selectedUserIds);

    const totalByUser = new Map();
    state.allTasks.forEach(t => {
        if (t.isInternalStaff && t.assignedTo) {
            totalByUser.set(t.assignedTo, (totalByUser.get(t.assignedTo) || 0) + 1);
        }
    });

    const sortedUsers = [...state.usersMap.values()]
        .filter(u => !q || u.name.toLocaleLowerCase('tr-TR').includes(q))
        .sort((a, b) => a.name.localeCompare(b.name, 'tr-TR'));

    if (!sortedUsers.length) {
        listEl.innerHTML = '<div class="text-muted small text-center py-2">Eşleşen personel yok</div>';
        return;
    }

    listEl.innerHTML = sortedUsers.map(u => {
        const checked = selectedSet.has(u.id) ? 'checked' : '';
        const cnt = totalByUser.get(u.id) || 0;
        return `
            <label class="multi-select-item">
                <input type="checkbox" class="personnel-multi-cb" value="${escapeHtml(u.id)}" ${checked}>
                <span class="flex-grow-1 text-truncate font-weight-bold">${escapeHtml(u.name)}</span>
                <span class="badge badge-light border text-muted">${cnt}</span>
            </label>
        `;
    }).join('');

    listEl.querySelectorAll('.personnel-multi-cb').forEach(cb => {
        cb.addEventListener('change', (e) => {
            const uid = e.target.value;
            const set = new Set(state.filters.selectedUserIds);
            if (e.target.checked) set.add(uid);
            else set.delete(uid);
            state.filters.selectedUserIds = [...set];
            state.stagedTableCheckIds = new Set(state.filters.selectedUserIds);
            updatePersonnelMultiSelectSummary();
        });
    });
}

function updatePersonnelMultiSelectSummary() {
    const labelEl = document.getElementById('personnelMultiLabel');
    const hintEl = document.getElementById('personnelSelectionHint');
    const selectedIds = state.filters.selectedUserIds;

    if (hintEl) {
        hintEl.textContent = selectedIds.length === 0 ? 'Tümü aktif' : `${selectedIds.length} kişi seçili`;
    }
    if (!labelEl) return;

    if (selectedIds.length === 0) {
        labelEl.innerHTML = '<i class="fas fa-users text-primary mr-1"></i> Tüm Personel';
    } else if (selectedIds.length === 1) {
        const name = state.usersMap.get(selectedIds[0])?.name || '1 Personel';
        labelEl.innerHTML = `<i class="fas fa-user-check text-primary mr-1"></i> ${escapeHtml(name)}`;
    } else {
        labelEl.innerHTML = `<i class="fas fa-balance-scale text-primary mr-1"></i> ${selectedIds.length} Personel Kıyaslanıyor`;
    }
}

function renderSelectedPersonnelChipsBar() {
    const barEl = document.getElementById('selectedPersonnelBar');
    const chipsContainer = document.getElementById('selectedPersonnelChips');
    if (!barEl || !chipsContainer) return;

    const selectedIds = state.filters.selectedUserIds;
    if (!selectedIds || selectedIds.length === 0) {
        barEl.classList.remove('active');
        chipsContainer.innerHTML = '';
        return;
    }

    barEl.classList.add('active');
    chipsContainer.innerHTML = selectedIds.map((uid, idx) => {
        const u = state.usersMap.get(uid);
        const name = u ? u.name : uid;
        const color = getUserCompareColor(idx);
        return `
            <span class="personnel-chip">
                <span class="chip-dot" style="background:${color};"></span>
                ${escapeHtml(name)}
                <span class="chip-remove" data-remove-uid="${escapeHtml(uid)}" title="Kıyaslamadan Çıkar">&times;</span>
            </span>
        `;
    }).join('');

    chipsContainer.querySelectorAll('[data-remove-uid]').forEach(btn => {
        btn.addEventListener('click', (e) => {
            const uidToRemove = e.currentTarget.getAttribute('data-remove-uid');
            state.filters.selectedUserIds = state.filters.selectedUserIds.filter(id => id !== uidToRemove);
            state.stagedTableCheckIds = new Set(state.filters.selectedUserIds);
            renderPersonnelMultiSelectList();
            updatePersonnelMultiSelectSummary();
            applyFiltersAndCompute();
        });
    });
}

function updateTaskTypeDropdownOptions() {
    const typeSelect = document.getElementById('taskTypeFilter');
    if (!typeSelect) return;

    const selectedCat = document.getElementById('ipCategoryFilter')?.value || 'all';
    const prevVal = typeSelect.value || 'all';

    const countsByType = new Map();
    state.allTasks.forEach(t => {
        if (!t.isInternalStaff) return;
        if (selectedCat !== 'all' && t.ipCategory !== selectedCat) return;
        const prev = countsByType.get(t.taskTypeId) || { id: t.taskTypeId, name: t.taskTypeName, count: 0 };
        prev.count++;
        countsByType.set(t.taskTypeId, prev);
    });

    const sortedTypes = [...countsByType.values()].sort((a, b) => b.count - a.count);
    typeSelect.innerHTML = '<option value="all">Tüm İş Tipleri</option>' +
        sortedTypes.map(item => `<option value="${escapeHtml(item.id)}">${escapeHtml(item.name)} (${item.count})</option>`).join('');

    if ([...countsByType.keys()].includes(prevVal)) {
        typeSelect.value = prevVal;
    } else {
        typeSelect.value = 'all';
        state.filters.taskTypeId = 'all';
    }
}

/**
 * Seçili filtrelere göre veriyi süzer ve tüm bileşenleri çizer
 */
function applyFiltersAndCompute() {
    const { startDate, endDate, clientScope, ipCategory, taskTypeId, selectedUserIds } = state.filters;

    const startTs = startDate ? new Date(`${startDate}T00:00:00`).getTime() : null;
    const endTs = endDate ? new Date(`${endDate}T23:59:59.999`).getTime() : null;
    const selectedSet = selectedUserIds.length > 0 ? new Set(selectedUserIds) : null;

    state.filteredTasks = state.allTasks.filter(t => {
        if (!t.isInternalStaff) return false;
        if (startTs && (!t.createdTs || t.createdTs < startTs)) return false;
        if (endTs && (!t.createdTs || t.createdTs > endTs)) return false;
        if (clientScope !== 'all' && t.clientScope !== clientScope) return false;
        if (ipCategory !== 'all' && t.ipCategory !== ipCategory) return false;
        if (taskTypeId !== 'all' && t.taskTypeId !== taskTypeId) return false;
        if (selectedSet && !selectedSet.has(t.assignedTo)) return false;
        return true;
    });

    state.stagedTableCheckIds = new Set(state.filters.selectedUserIds);
    updateCompareCheckedButtonUI();

    renderSelectedPersonnelChipsBar();
    computeUserAndTypeMetrics();
    updateMatrixScopePillCounts();
    renderOpsKpiCards();
    renderHeadToHeadComparisonArena();
    renderUserWorkloadChart();
    renderUserDurationBenchmarkChart();
    renderTaskTypeFrequencyChart();
    renderTaskArrivalTrendChart();
    renderPersonnelScorecardTable();
    renderWorkloadMatrix();
    renderTaskTypeBreakdownTable();
}

function computeUserAndTypeMetrics() {
    const byUser = new Map();
    const byType = new Map();

    if (state.filters.selectedUserIds.length > 0) {
        state.filters.selectedUserIds.forEach(uid => {
            const uObj = state.usersMap.get(uid);
            if (uObj) {
                byUser.set(uid, {
                    userId: uid,
                    userName: uObj.name,
                    total: 0,
                    active: 0,
                    waitingApproval: 0,
                    overdue: 0,
                    dueSoon7d: 0,
                    completed: 0,
                    durations: [],
                    slaEvaluated: 0,
                    slaOnTime: 0,
                    statusCounts: {},
                    typeCounts: {},
                    typeScopeCounts: {}, // typeId -> { all, domestic_tr, domestic_foreign, foreign_tr, ... }
                    scopeCounts: emptyScopeCounter(),
                    completedByMonth: {}
                });
            }
        });
    }

    state.filteredTasks.forEach(t => {
        if (!byUser.has(t.assignedTo)) {
            byUser.set(t.assignedTo, {
                userId: t.assignedTo,
                userName: t.userName,
                total: 0,
                active: 0,
                waitingApproval: 0,
                overdue: 0,
                dueSoon7d: 0,
                completed: 0,
                durations: [],
                slaEvaluated: 0,
                slaOnTime: 0,
                statusCounts: {},
                typeCounts: {},
                typeScopeCounts: {},
                scopeCounts: emptyScopeCounter(),
                completedByMonth: {}
            });
        }
        const u = byUser.get(t.assignedTo);
        u.total++;
        if (t.isActive) u.active++;
        if (t.isWaitingApproval) u.waitingApproval++;
        if (t.isOverdue) u.overdue++;
        if (t.isDueSoon7d) u.dueSoon7d++;
        if (t.isCompleted) {
            u.completed++;
            if (t.finishedMonth) {
                u.completedByMonth[t.finishedMonth] = (u.completedByMonth[t.finishedMonth] || 0) + 1;
            }
        }
        if (t.durationDays !== null) u.durations.push(t.durationDays);
        if (t.isOnTimeSla !== null) {
            u.slaEvaluated++;
            if (t.isOnTimeSla) u.slaOnTime++;
        }
        u.statusCounts[t.status] = (u.statusCounts[t.status] || 0) + 1;
        u.typeCounts[t.taskTypeId] = (u.typeCounts[t.taskTypeId] || 0) + 1;
        u.scopeCounts[t.clientScope] = (u.scopeCounts[t.clientScope] || 0) + 1;

        if (!u.typeScopeCounts[t.taskTypeId]) {
            u.typeScopeCounts[t.taskTypeId] = { all: 0, ...emptyScopeCounter() };
        }
        u.typeScopeCounts[t.taskTypeId].all++;
        u.typeScopeCounts[t.taskTypeId][t.clientScope] = (u.typeScopeCounts[t.taskTypeId][t.clientScope] || 0) + 1;

        // İş Tipi Bazlı Biriktirme
        if (!byType.has(t.taskTypeId)) {
            byType.set(t.taskTypeId, {
                typeId: t.taskTypeId,
                typeName: t.taskTypeName,
                category: t.ipCategory,
                total: 0,
                active: 0,
                overdue: 0,
                completed: 0,
                durations: [],
                scopeCounts: emptyScopeCounter()
            });
        }
        const tp = byType.get(t.taskTypeId);
        tp.total++;
        if (t.isActive) tp.active++;
        if (t.isOverdue) tp.overdue++;
        if (t.isCompleted) tp.completed++;
        if (t.durationDays !== null) tp.durations.push(t.durationDays);
        tp.scopeCounts[t.clientScope] = (tp.scopeCounts[t.clientScope] || 0) + 1;
    });

    state.userMetrics = [...byUser.values()].map(u => {
        const avgDays = u.durations.length ? u.durations.reduce((a, b) => a + b, 0) / u.durations.length : null;
        const medianDays = calcMedian(u.durations);
        const minDays = u.durations.length ? Math.min(...u.durations) : null;
        const maxDays = u.durations.length ? Math.max(...u.durations) : null;
        const slaRate = u.slaEvaluated > 0 ? (u.slaOnTime / u.slaEvaluated) * 100 : null;
        const completionRate = u.total > 0 ? (u.completed / u.total) * 100 : 0;

        let topTypeId = null;
        let topTypeCount = 0;
        Object.entries(u.typeCounts).forEach(([tId, cnt]) => {
            if (cnt > topTypeCount) {
                topTypeCount = cnt;
                topTypeId = tId;
            }
        });
        const topTypeName = topTypeId ? resolveTaskTypeMeta(topTypeId).name : '-';

        return {
            ...u,
            avgDays,
            medianDays,
            minDays,
            maxDays,
            slaRate,
            completionRate,
            topTypeName,
            topTypeCount
        };
    }).sort((a, b) => b.total - a.total);

    const grandTotal = state.filteredTasks.length || 1;
    state.typeMetrics = [...byType.values()].map(tp => {
        const avgDays = tp.durations.length ? tp.durations.reduce((a, b) => a + b, 0) / tp.durations.length : null;
        const medianDays = calcMedian(tp.durations);
        return {
            ...tp,
            sharePct: (tp.total / grandTotal) * 100,
            avgDays,
            medianDays
        };
    }).sort((a, b) => b.total - a.total);
}

function updateMatrixScopePillCounts() {
    const counts = { all: state.filteredTasks.length, ...emptyScopeCounter() };
    state.filteredTasks.forEach(t => {
        counts[t.clientScope] = (counts[t.clientScope] || 0) + 1;
    });

    const setEl = (id, v) => {
        const el = document.getElementById(id);
        if (el) el.textContent = String(v || 0);
    };
    setEl('matCntAll', counts.all);
    setEl('matCntDomTr', counts.domestic_tr);
    setEl('matCntDomInt', counts.domestic_foreign);
    setEl('matCntForTr', counts.foreign_tr);
}

/**
 * 2.5 Bölüm: ÇOKLU PERSONEL BAŞA BAŞ KIYASLAMA ARENASI
 */
function renderHeadToHeadComparisonArena() {
    const arenaEl = document.getElementById('personnelComparisonArena');
    if (!arenaEl) return;

    const selectedIds = state.filters.selectedUserIds;
    if (!selectedIds || selectedIds.length < 2) {
        arenaEl.classList.remove('active');
        if (state.charts.comparisonTypeGrouped) {
            state.charts.comparisonTypeGrouped.destroy();
            state.charts.comparisonTypeGrouped = null;
        }
        if (state.charts.comparisonMonthlyOutput) {
            state.charts.comparisonMonthlyOutput.destroy();
            state.charts.comparisonMonthlyOutput = null;
        }
        return;
    }

    arenaEl.classList.add('active');
    const badgeEl = document.getElementById('comparisonCountBadge');
    if (badgeEl) badgeEl.textContent = `${selectedIds.length} Personel Kıyaslanıyor`;

    const comparedUsers = selectedIds
        .map((uid, idx) => {
            const m = state.userMetrics.find(u => u.userId === uid);
            return m ? { ...m, color: getUserCompareColor(idx) } : null;
        })
        .filter(Boolean);

    renderHeadToHeadTable(comparedUsers);
    renderComparisonTypeGroupedChart(comparedUsers);
    renderComparisonMonthlyOutputChart(comparedUsers);
}

function renderHeadToHeadTable(comparedUsers) {
    const thead = document.getElementById('comparisonTableHead');
    const tbody = document.getElementById('comparisonTableBody');
    if (!thead || !tbody || !comparedUsers.length) return;

    thead.innerHTML = `
        <tr>
            <th style="min-width: 210px;">Kıyaslama Metriği</th>
            ${comparedUsers.map(u => `
                <th class="text-center" style="min-width: 150px; cursor: pointer;" data-comp-uid="${escapeHtml(u.userId)}" title="Detay kartını aç">
                    <span style="display:inline-block; width:10px; height:10px; border-radius:50%; background:${u.color}; margin-right:6px;"></span>
                    <span class="text-dark font-weight-bold">${escapeHtml(u.userName)}</span>
                </th>
            `).join('')}
        </tr>
    `;

    const maxTotal = Math.max(...comparedUsers.map(u => u.total));
    const maxCompleted = Math.max(...comparedUsers.map(u => u.completed));
    const maxCompRate = Math.max(...comparedUsers.map(u => u.completionRate || 0));
    const minOverdue = Math.min(...comparedUsers.map(u => u.overdue));

    const validAvgs = comparedUsers.map(u => u.avgDays).filter(v => v !== null);
    const bestAvg = validAvgs.length ? Math.min(...validAvgs) : null;

    const validMedians = comparedUsers.map(u => u.medianDays).filter(v => v !== null);
    const bestMedian = validMedians.length ? Math.min(...validMedians) : null;

    const validSlas = comparedUsers.map(u => u.slaRate).filter(v => v !== null);
    const bestSla = validSlas.length ? Math.max(...validSlas) : null;

    const metricRows = [
        {
            label: 'Toplam Atanan İş',
            render: u => ({ text: u.total.toLocaleString('tr-TR'), isBest: maxTotal > 0 && u.total === maxTotal })
        },
        {
            label: 'Müvekkil Kapsamı (Yerli / YD / Yab.)',
            render: u => ({
                text: `<span class="badge badge-scope-dom-tr mr-1" title="Yerli Müvekkil (Yurtiçi)">${u.scopeCounts.domestic_tr}</span>` +
                      `<span class="badge badge-scope-dom-int mr-1" title="Yerli Müvekkilin Yurtdışı İşi">${u.scopeCounts.domestic_foreign}</span>` +
                      `<span class="badge badge-scope-for-tr" title="Yabancı Müvekkilin Yurtiçi İşi">${u.scopeCounts.foreign_tr}</span>`,
                isBest: false,
                isHtml: true
            })
        },
        {
            label: 'Tamamlanan İş Sayısı',
            render: u => ({
                text: `${u.completed.toLocaleString('tr-TR')} (%${u.completionRate.toFixed(0)})`,
                isBest: maxCompleted > 0 && u.completed === maxCompleted && u.completionRate >= maxCompRate - 0.01
            })
        },
        {
            label: 'Aktif İş Yükü / Onay Bekleyen',
            render: u => ({ text: `${u.active} aktif (${u.waitingApproval} onayda)`, isBest: false })
        },
        {
            label: 'Geciken İş Sayısı',
            render: u => ({
                text: u.overdue > 0 ? `<span class="text-danger font-weight-bold">${u.overdue} geciken</span>` : '<span class="text-success font-weight-bold">0 (Yok)</span>',
                isBest: u.total > 0 && u.overdue === minOverdue && minOverdue === 0,
                isHtml: true
            })
        },
        {
            label: 'Ortalama Bitirme Süresi',
            render: u => ({ text: formatDays(u.avgDays), isBest: bestAvg !== null && u.avgDays !== null && Math.abs(u.avgDays - bestAvg) < 0.01 })
        },
        {
            label: 'Medyan Bitirme Süresi',
            render: u => ({ text: formatDays(u.medianDays), isBest: bestMedian !== null && u.medianDays !== null && Math.abs(u.medianDays - bestMedian) < 0.01 })
        },
        {
            label: 'Zamanında Bitirme (SLA %)',
            render: u => ({ text: u.slaRate !== null ? `%${u.slaRate.toFixed(1)}` : '-', isBest: bestSla !== null && u.slaRate !== null && Math.abs(u.slaRate - bestSla) < 0.01 })
        },
        {
            label: 'En Yoğun İş Tipi',
            render: u => ({
                text: u.topTypeCount > 0 ? `${escapeHtml(u.topTypeName)} <span class="badge badge-light border">${u.topTypeCount}</span>` : '-',
                isBest: false,
                isHtml: true
            })
        }
    ];

    tbody.innerHTML = metricRows.map(row => `
        <tr>
            <td class="font-weight-bold text-secondary bg-light">${escapeHtml(row.label)}</td>
            ${comparedUsers.map(u => {
                const res = row.render(u);
                const content = res.isHtml ? res.text : escapeHtml(res.text);
                const bestClass = res.isBest ? 'comp-best-cell' : '';
                const crown = res.isBest ? '<span class="comp-leader-badge">En İyi</span>' : '';
                return `<td class="text-center ${bestClass}">${content}${crown}</td>`;
            }).join('')}
        </tr>
    `).join('');

    thead.querySelectorAll('[data-comp-uid]').forEach(th => {
        th.addEventListener('click', () => showUserDetailModal(th.getAttribute('data-comp-uid')));
    });
}

function renderComparisonTypeGroupedChart(comparedUsers) {
    const canvas = document.getElementById('comparisonTypeGroupedChart');
    if (!canvas || typeof Chart === 'undefined') return;

    if (state.charts.comparisonTypeGrouped) {
        state.charts.comparisonTypeGrouped.destroy();
        state.charts.comparisonTypeGrouped = null;
    }

    const topTypes = state.typeMetrics.slice(0, 8);
    if (!topTypes.length || !comparedUsers.length) return;

    const labels = topTypes.map(t => t.typeName.length > 22 ? t.typeName.slice(0, 20) + '…' : t.typeName);
    const datasets = comparedUsers.map(u => ({
        label: u.userName,
        data: topTypes.map(tp => u.typeCounts[tp.typeId] || 0),
        backgroundColor: u.color,
        borderRadius: 4
    }));

    state.charts.comparisonTypeGrouped = new Chart(canvas, {
        type: 'bar',
        data: { labels, datasets },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            plugins: {
                tooltip: { mode: 'index', intersect: false },
                legend: { position: 'bottom', labels: { boxWidth: 12, font: { size: 11 } } }
            },
            scales: { y: { beginAtZero: true, ticks: { precision: 0 } } }
        }
    });
}

function renderComparisonMonthlyOutputChart(comparedUsers) {
    const canvas = document.getElementById('comparisonMonthlyOutputChart');
    if (!canvas || typeof Chart === 'undefined') return;

    if (state.charts.comparisonMonthlyOutput) {
        state.charts.comparisonMonthlyOutput.destroy();
        state.charts.comparisonMonthlyOutput = null;
    }

    const monthSet = new Set();
    if (!state.filters.startDate && !state.filters.endDate) {
        const now = new Date();
        for (let i = 7; i >= 0; i--) {
            const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
            monthSet.add(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`);
        }
    } else {
        comparedUsers.forEach(u => Object.keys(u.completedByMonth || {}).forEach(m => monthSet.add(m)));
        state.filteredTasks.forEach(t => { if (t.createdMonth) monthSet.add(t.createdMonth); });
    }

    const sortedMonths = [...monthSet].sort();
    if (!sortedMonths.length) return;

    const labels = sortedMonths.map(m => {
        const [y, mo] = m.split('-');
        return new Date(Number(y), Number(mo) - 1, 1).toLocaleDateString('tr-TR', { month: 'short', year: '2-digit' });
    });

    const datasets = comparedUsers.map(u => ({
        label: u.userName,
        data: sortedMonths.map(m => u.completedByMonth[m] || 0),
        borderColor: u.color,
        backgroundColor: u.color,
        fill: false,
        tension: 0.35,
        borderWidth: 2.5,
        pointRadius: 3.5
    }));

    state.charts.comparisonMonthlyOutput = new Chart(canvas, {
        type: 'line',
        data: { labels, datasets },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            interaction: { mode: 'index', intersect: false },
            plugins: { legend: { position: 'bottom', labels: { boxWidth: 12, font: { size: 11 } } } },
            scales: { y: { beginAtZero: true, ticks: { precision: 0 } } }
        }
    });
}

/**
 * 2. Bölüm: 6'lı Operasyonel KPI Kartları
 */
function renderOpsKpiCards() {
    const tasks = state.filteredTasks;
    const total = tasks.length;
    const active = tasks.filter(t => t.isActive).length;
    const waiting = tasks.filter(t => t.isWaitingApproval).length;
    const completed = tasks.filter(t => t.isCompleted).length;
    const overdue = tasks.filter(t => t.isOverdue).length;
    const dueSoon7d = tasks.filter(t => t.isDueSoon7d).length;

    const allDurations = tasks.map(t => t.durationDays).filter(d => d !== null);
    const avgDuration = allDurations.length ? allDurations.reduce((a, b) => a + b, 0) / allDurations.length : null;
    const medianDuration = calcMedian(allDurations);

    const slaTasks = tasks.filter(t => t.isOnTimeSla !== null);
    const slaOnTime = slaTasks.filter(t => t.isOnTimeSla === true).length;
    const slaRate = slaTasks.length > 0 ? (slaOnTime / slaTasks.length) * 100 : null;

    let spanDays = 1;
    if (state.filters.startDate && state.filters.endDate) {
        const d1 = new Date(state.filters.startDate).getTime();
        const d2 = new Date(state.filters.endDate).getTime();
        spanDays = Math.max(1, Math.round((d2 - d1) / 86400000) + 1);
    } else if (tasks.length > 1) {
        const validTs = tasks.map(t => t.createdTs).filter(Boolean);
        if (validTs.length > 1) {
            spanDays = Math.max(1, Math.round((Math.max(...validTs) - Math.min(...validTs)) / 86400000) + 1);
        }
    }
    const dailyArrival = (total / spanDays).toFixed(1);
    const weeklyArrival = ((total / spanDays) * 7).toFixed(1);

    const setTxt = (id, val) => {
        const el = document.getElementById(id);
        if (el) el.textContent = val;
    };

    setTxt('opsTotalTasks', total.toLocaleString('tr-TR'));
    setTxt('opsDailyVelocity', `${dailyArrival}/gün (${weeklyArrival}/hf)`);

    setTxt('opsActiveTasks', active.toLocaleString('tr-TR'));
    setTxt('opsWaitingClientSub', `${waiting} müvekkil onayında`);

    const compPct = total > 0 ? ((completed / total) * 100).toFixed(1) : '0.0';
    setTxt('opsCompletedTasks', completed.toLocaleString('tr-TR'));
    setTxt('opsCompletionRateSub', `%${compPct} tamamlanma`);

    setTxt('opsAvgCycleTime', avgDuration !== null ? `${avgDuration.toFixed(1)} gün` : '-');
    setTxt('opsMedianCycleSub', `Medyan: ${medianDuration !== null ? medianDuration.toFixed(1) + ' gün' : '-'}`);

    setTxt('opsSlaRate', slaRate !== null ? `%${slaRate.toFixed(1)}` : '-');
    setTxt('opsSlaSub', slaTasks.length > 0 ? `${slaOnTime}/${slaTasks.length} zamanında` : 'Son tarih verisi yok');

    setTxt('opsOverdueTasks', overdue.toLocaleString('tr-TR'));
    setTxt('opsUpcoming7dSub', `7 gün vadeli: ${dueSoon7d} iş`);
}

/**
 * Küçük KPI Kartlarına Tıklayınca Açılan Geniş Analiz Modalı
 */
function openOpsKpiCardDetailModal(cardType) {
    const tasks = state.filteredTasks;

    const renderTasksTable = (list, dateColLabel = 'Son Tarih', showDuration = false) => {
        if (!list.length) {
            return '<div class="text-center py-4 text-muted bg-white rounded border">Bu kriterde kayıt bulunamadı.</div>';
        }
        const rows = list.slice(0, 150).map(t => `
            <tr>
                <td class="font-weight-bold text-nowrap"><a href="task-update.html?id=${encodeURIComponent(t.id)}" target="_blank">#${escapeHtml(t.id)}</a></td>
                <td>
                    <div class="font-weight-bold text-dark">${escapeHtml(t.title)}</div>
                    ${t.appNo ? `<small class="text-muted">Dosya: ${escapeHtml(t.appNo)}</small>` : ''}
                </td>
                <td>${escapeHtml(t.taskTypeName)}</td>
                <td>
                    <div class="small font-weight-bold text-dark text-truncate" style="max-width:180px;" title="${escapeHtml(t.ownerName)}">${escapeHtml(t.ownerName)}</div>
                    ${renderScopeBadgeHtml(t.clientScope)}
                </td>
                <td class="font-weight-bold">${escapeHtml(t.userName || '-')}</td>
                <td class="text-center"><span class="badge badge-light border">${escapeHtml(getStatusLabel(t.status))}</span></td>
                <td class="text-center text-nowrap ${t.isOverdue ? 'text-danger font-weight-bold' : ''}">
                    ${showDuration
                        ? `<strong class="text-primary">${formatDays(t.durationDays)}</strong>`
                        : (t.dueDate ? t.dueDate.toLocaleDateString('tr-TR') : (t.createdDate ? t.createdDate.toLocaleDateString('tr-TR') : '-'))}
                </td>
            </tr>
        `).join('');

        return `
            <div class="small text-muted mb-2">Toplam <strong>${list.length}</strong> kayıttan ilk ${Math.min(150, list.length)} tanesi listeleniyor:</div>
            <div class="table-responsive bg-white rounded shadow-sm border">
                <table class="table table-sm table-hover analytics-table mb-0">
                    <thead>
                        <tr>
                            <th>İş No</th>
                            <th>Başlık / Dosya</th>
                            <th>İş Tipi</th>
                            <th>İlgili Taraf &amp; Kapsam</th>
                            <th>Personel</th>
                            <th class="text-center">Statü</th>
                            <th class="text-center">${escapeHtml(showDuration ? 'Bitirme Süresi' : dateColLabel)}</th>
                        </tr>
                    </thead>
                    <tbody>${rows}</tbody>
                </table>
            </div>
        `;
    };

    const scopeSummaryBar = (subset) => {
        const c = emptyScopeCounter();
        subset.forEach(t => { c[t.clientScope] = (c[t.clientScope] || 0) + 1; });
        const tot = subset.length || 1;
        return `
            <div class="row mb-4">
                <div class="col-md-3 col-6 mb-2">
                    <div class="card border-0 shadow-sm p-3" style="border-left: 4px solid #2563eb !important;">
                        <div class="small text-muted font-weight-bold">YERLİ MÜVEKKİL (YURTİÇİ)</div>
                        <div class="h4 font-weight-bold mb-0 text-dark">${c.domestic_tr} <small class="text-muted">(%${((c.domestic_tr / tot) * 100).toFixed(1)})</small></div>
                    </div>
                </div>
                <div class="col-md-3 col-6 mb-2">
                    <div class="card border-0 shadow-sm p-3" style="border-left: 4px solid #f59e0b !important;">
                        <div class="small text-muted font-weight-bold">YERLİ MÜVEKKİL YURTDIŞI İŞİ</div>
                        <div class="h4 font-weight-bold mb-0 text-dark">${c.domestic_foreign} <small class="text-muted">(%${((c.domestic_foreign / tot) * 100).toFixed(1)})</small></div>
                    </div>
                </div>
                <div class="col-md-3 col-6 mb-2">
                    <div class="card border-0 shadow-sm p-3" style="border-left: 4px solid #10b981 !important;">
                        <div class="small text-muted font-weight-bold">YABANCI MÜVEKKİL YURTİÇİ İŞİ</div>
                        <div class="h4 font-weight-bold mb-0 text-dark">${c.foreign_tr} <small class="text-muted">(%${((c.foreign_tr / tot) * 100).toFixed(1)})</small></div>
                    </div>
                </div>
                <div class="col-md-3 col-6 mb-2">
                    <div class="card border-0 shadow-sm p-3" style="border-left: 4px solid #8b5cf6 !important;">
                        <div class="small text-muted font-weight-bold">DİĞER / YABANCI YURTDIŞI</div>
                        <div class="h4 font-weight-bold mb-0 text-dark">${c.foreign_foreign + c.unlinked}</div>
                    </div>
                </div>
            </div>
        `;
    };

    if (cardType === 'total') {
        const sorted = [...tasks].sort((a, b) => (b.createdTs || 0) - (a.createdTs || 0));
        openExpandModal(
            `<i class="fas fa-layer-group mr-2"></i>Gelen Toplam İş ve Müvekkil Kapsamı Analizi (${tasks.length} İş)`,
            `${scopeSummaryBar(tasks)}
             <h6 class="font-weight-bold text-primary mb-2">Son Açılan İşler</h6>
             ${renderTasksTable(sorted, 'Açılış Tarihi', false)}`
        );
    } else if (cardType === 'active') {
        const activeList = tasks.filter(t => t.isActive).sort((a, b) => (a.dueTs || Number.MAX_SAFE_INTEGER) - (b.dueTs || Number.MAX_SAFE_INTEGER));
        openExpandModal(
            `<i class="fas fa-briefcase mr-2"></i>Aktif İş Yükü Detayı (${activeList.length} Açık İş)`,
            `${scopeSummaryBar(activeList)}
             <h6 class="font-weight-bold text-primary mb-2">Vadesine Göre Aktif İş Listesi</h6>
             ${renderTasksTable(activeList, 'Son Tarih', false)}`
        );
    } else if (cardType === 'completed') {
        const compList = tasks.filter(t => t.isCompleted).sort((a, b) => (b.finishedTs || 0) - (a.finishedTs || 0));
        openExpandModal(
            `<i class="fas fa-check-double mr-2"></i>Tamamlanan İşler ve Kapsam Kırılımı (${compList.length} İş)`,
            `${scopeSummaryBar(compList)}
             <h6 class="font-weight-bold text-primary mb-2">Son Tamamlanan İşler</h6>
             ${renderTasksTable(compList, 'Süre', true)}`
        );
    } else if (cardType === 'duration') {
        const withDur = tasks.filter(t => t.isCompleted && t.durationDays !== null).sort((a, b) => b.durationDays - a.durationDays);
        const buckets = { '0-1 Gün (Aynı Gün)': 0, '1-3 Gün': 0, '3-7 Gün': 0, '7-15 Gün': 0, '15-30 Gün': 0, '30+ Gün': 0 };
        withDur.forEach(t => {
            const d = t.durationDays;
            if (d <= 1) buckets['0-1 Gün (Aynı Gün)']++;
            else if (d <= 3) buckets['1-3 Gün']++;
            else if (d <= 7) buckets['3-7 Gün']++;
            else if (d <= 15) buckets['7-15 Gün']++;
            else if (d <= 30) buckets['15-30 Gün']++;
            else buckets['30+ Gün']++;
        });
        const bucketCards = Object.entries(buckets).map(([lbl, cnt]) => `
            <div class="col-md-2 col-4 mb-2">
                <div class="card border-0 shadow-sm p-2 text-center bg-white">
                    <div class="small text-muted font-weight-bold" style="font-size:0.72rem;">${lbl}</div>
                    <div class="h5 font-weight-bold text-primary mb-0">${cnt}</div>
                </div>
            </div>
        `).join('');

        openExpandModal(
            `<i class="fas fa-stopwatch mr-2"></i>Tamamlama Süresi Dağılımı (${withDur.length} Tamamlanan İş)`,
            `<h6 class="font-weight-bold text-secondary mb-2">Tamamlanma Süresi Dağılım Aralıkları</h6>
             <div class="row mb-4">${bucketCards}</div>
             <h6 class="font-weight-bold text-primary mb-2">En Uzun Sürede Tamamlanan İşler</h6>
             ${renderTasksTable(withDur, 'Süre', true)}`
        );
    } else if (cardType === 'sla') {
        const slaList = tasks.filter(t => t.isOnTimeSla !== null);
        const lateDone = slaList.filter(t => t.isOnTimeSla === false).sort((a, b) => (b.durationDays || 0) - (a.durationDays || 0));
        const onTimeCount = slaList.length - lateDone.length;

        openExpandModal(
            `<i class="fas fa-bullseye mr-2"></i>Zamanında Bitirme (SLA) Performans Detayı`,
            `<div class="row mb-4">
                <div class="col-md-4 mb-2"><div class="card border-0 shadow-sm p-3 text-center"><div class="small text-muted font-weight-bold">SLA DEĞERLENDİRİLEN İŞ</div><div class="h4 font-weight-bold mb-0">${slaList.length}</div></div></div>
                <div class="col-md-4 mb-2"><div class="card border-0 shadow-sm p-3 text-center"><div class="small text-muted font-weight-bold">ZAMANINDA BİTEN</div><div class="h4 font-weight-bold text-success mb-0">${onTimeCount}</div></div></div>
                <div class="col-md-4 mb-2"><div class="card border-0 shadow-sm p-3 text-center"><div class="small text-muted font-weight-bold">SON TARİH SONRASI BİTEN</div><div class="h4 font-weight-bold text-danger mb-0">${lateDone.length}</div></div></div>
             </div>
             <h6 class="font-weight-bold text-danger mb-2">Son Tarihten Sonra Tamamlanan İşler (${lateDone.length})</h6>
             ${renderTasksTable(lateDone, 'Süre', true)}`
        );
    } else if (cardType === 'overdue') {
        const overdueList = tasks.filter(t => t.isOverdue).sort((a, b) => (a.dueTs || 0) - (b.dueTs || 0));
        const soonList = tasks.filter(t => t.isDueSoon7d).sort((a, b) => (a.dueTs || 0) - (b.dueTs || 0));

        openExpandModal(
            `<i class="fas fa-exclamation-triangle mr-2"></i>Geciken (${overdueList.length}) ve Önümüzdeki 7 Günde Vadeli (${soonList.length}) İşler`,
            `${scopeSummaryBar([...overdueList, ...soonList])}
             <h6 class="font-weight-bold text-danger mb-2"><i class="fas fa-fire mr-1"></i> Vadesi Geçmiş (Geciken) Açık İşler (${overdueList.length})</h6>
             ${renderTasksTable(overdueList, 'Son Tarih', false)}
             <h6 class="font-weight-bold text-warning mt-4 mb-2"><i class="fas fa-clock mr-1"></i> Önümüzdeki 7 Gün İçinde Vadesi Dolacak İşler (${soonList.length})</h6>
             ${renderTasksTable(soonList, 'Son Tarih', false)}`
        );
    }
}

/**
 * İş Tipine Tıklandığında Açılan "İş Tipi × Müvekkil Kapsamı × Personel" Detay Modalı
 */
function showTaskTypeScopeModal(typeId) {
    const tp = state.typeMetrics.find(x => x.typeId === String(typeId));
    if (!tp) return;

    const matchingTasks = state.filteredTasks.filter(t => t.taskTypeId === String(typeId));
    const tot = tp.total || 1;
    const sc = tp.scopeCounts;

    // Bu iş tipinde çalışan personellerin kapsam kırılımı
    const byPerson = new Map();
    matchingTasks.forEach(t => {
        if (!byPerson.has(t.assignedTo)) {
            byPerson.set(t.assignedTo, {
                userId: t.assignedTo,
                userName: t.userName,
                total: 0,
                active: 0,
                completed: 0,
                durations: [],
                scopes: emptyScopeCounter()
            });
        }
        const p = byPerson.get(t.assignedTo);
        p.total++;
        if (t.isActive) p.active++;
        if (t.isCompleted) p.completed++;
        if (t.durationDays !== null) p.durations.push(t.durationDays);
        p.scopes[t.clientScope] = (p.scopes[t.clientScope] || 0) + 1;
    });

    const personRows = [...byPerson.values()]
        .sort((a, b) => b.total - a.total)
        .map(p => {
            const avg = p.durations.length ? p.durations.reduce((a, b) => a + b, 0) / p.durations.length : null;
            return `
                <tr>
                    <td class="font-weight-bold">${escapeHtml(p.userName)}</td>
                    <td class="text-center font-weight-bold">${p.total}</td>
                    <td class="text-center"><span class="badge badge-scope-dom-tr px-2 py-1">${p.scopes.domestic_tr}</span></td>
                    <td class="text-center"><span class="badge badge-scope-dom-int px-2 py-1">${p.scopes.domestic_foreign}</span></td>
                    <td class="text-center"><span class="badge badge-scope-for-tr px-2 py-1">${p.scopes.foreign_tr}</span></td>
                    <td class="text-center">${p.active}</td>
                    <td class="text-center text-success font-weight-bold">${p.completed}</td>
                    <td class="text-center text-primary font-weight-bold">${formatDays(avg)}</td>
                </tr>
            `;
        }).join('');

    const recentRows = matchingTasks
        .sort((a, b) => (b.createdTs || 0) - (a.createdTs || 0))
        .slice(0, 80)
        .map(t => `
            <tr>
                <td class="font-weight-bold"><a href="task-update.html?id=${encodeURIComponent(t.id)}" target="_blank">#${escapeHtml(t.id)}</a></td>
                <td>${escapeHtml(t.title)} ${t.appNo ? `<span class="text-muted small">(${escapeHtml(t.appNo)})</span>` : ''}</td>
                <td><strong class="small">${escapeHtml(t.ownerName)}</strong></td>
                <td class="text-center">${renderScopeBadgeHtml(t.clientScope)}</td>
                <td>${escapeHtml(t.userName || '-')}</td>
                <td class="text-center"><span class="badge badge-light border">${escapeHtml(getStatusLabel(t.status))}</span></td>
                <td class="text-center">${t.createdDate ? t.createdDate.toLocaleDateString('tr-TR') : '-'}</td>
            </tr>
        `).join('');

    openExpandModal(
        `<i class="fas fa-sitemap mr-2"></i>${escapeHtml(tp.typeName)} — Müvekkil Kapsamı ve Personel Dağılımı`,
        `
        <div class="row mb-4">
            <div class="col-md-3 col-6 mb-2">
                <div class="card border-0 shadow-sm p-3 text-center">
                    <div class="small text-muted font-weight-bold">TOPLAM GELEN</div>
                    <div class="h4 font-weight-bold mb-0">${tp.total} <small class="text-muted">(%${tp.sharePct.toFixed(1)})</small></div>
                </div>
            </div>
            <div class="col-md-3 col-6 mb-2">
                <div class="card border-0 shadow-sm p-3 text-center" style="border-bottom: 3px solid #2563eb !important;">
                    <div class="small text-muted font-weight-bold">YERLİ MÜVEKKİL (YURTİÇİ)</div>
                    <div class="h4 font-weight-bold text-primary mb-0">${sc.domestic_tr} <small class="text-muted">(%${((sc.domestic_tr / tot) * 100).toFixed(0)})</small></div>
                </div>
            </div>
            <div class="col-md-3 col-6 mb-2">
                <div class="card border-0 shadow-sm p-3 text-center" style="border-bottom: 3px solid #f59e0b !important;">
                    <div class="small text-muted font-weight-bold">YERLİ MÜV. YURTDIŞI İŞİ</div>
                    <div class="h4 font-weight-bold text-warning mb-0">${sc.domestic_foreign} <small class="text-muted">(%${((sc.domestic_foreign / tot) * 100).toFixed(0)})</small></div>
                </div>
            </div>
            <div class="col-md-3 col-6 mb-2">
                <div class="card border-0 shadow-sm p-3 text-center" style="border-bottom: 3px solid #10b981 !important;">
                    <div class="small text-muted font-weight-bold">YABANCI MÜV. YURTİÇİ İŞİ</div>
                    <div class="h4 font-weight-bold text-success mb-0">${sc.foreign_tr} <small class="text-muted">(%${((sc.foreign_tr / tot) * 100).toFixed(0)})</small></div>
                </div>
            </div>
        </div>

        <h6 class="font-weight-bold text-primary mb-2"><i class="fas fa-users mr-1"></i> Bu İş Tipinde Personel × Müvekkil Kapsamı Dağılımı</h6>
        <div class="table-responsive bg-white rounded shadow-sm border mb-4">
            <table class="table table-sm table-hover analytics-table mb-0">
                <thead>
                    <tr>
                        <th>Personel</th>
                        <th class="text-center">Toplam</th>
                        <th class="text-center">Yerli Müvekkil (TR)</th>
                        <th class="text-center">Yerli Müv. Yurtdışı</th>
                        <th class="text-center">Yabancı Müv. Yurtiçi</th>
                        <th class="text-center">Aktif</th>
                        <th class="text-center">Tamamlanan</th>
                        <th class="text-center">Ort. Süre</th>
                    </tr>
                </thead>
                <tbody>${personRows}</tbody>
            </table>
        </div>

        <h6 class="font-weight-bold text-primary mb-2"><i class="fas fa-list-ul mr-1"></i> Bu İş Tipine Ait Son Kayıtlar (İlk 80)</h6>
        <div class="table-responsive bg-white rounded shadow-sm border">
            <table class="table table-sm table-hover analytics-table mb-0">
                <thead>
                    <tr>
                        <th>İş No</th>
                        <th>Başlık / Dosya</th>
                        <th>İlgili Taraf (Task Owner)</th>
                        <th class="text-center">Kapsam</th>
                        <th>Personel</th>
                        <th class="text-center">Statü</th>
                        <th class="text-center">Açılış</th>
                    </tr>
                </thead>
                <tbody>${recentRows}</tbody>
            </table>
        </div>
        `
    );
}

/**
 * Matristeki Tek Bir Hücreye (Personel × İş Tipi) Tıklandığında Açılan Kesişim Modalı
 */
function showMatrixCellDrilldownModal(userId, typeId) {
    const u = state.userMetrics.find(x => x.userId === String(userId));
    const tp = state.typeMetrics.find(x => x.typeId === String(typeId));
    if (!u || !tp) return;

    const cellTasks = state.filteredTasks
        .filter(t => t.assignedTo === String(userId) && t.taskTypeId === String(typeId))
        .sort((a, b) => (b.createdTs || 0) - (a.createdTs || 0));

    const sc = u.typeScopeCounts[typeId] || { all: 0, ...emptyScopeCounter() };

    const rowsHtml = cellTasks.map(t => `
        <tr>
            <td class="font-weight-bold"><a href="task-update.html?id=${encodeURIComponent(t.id)}" target="_blank">#${escapeHtml(t.id)}</a></td>
            <td>
                <div class="font-weight-bold text-dark">${escapeHtml(t.title)}</div>
                ${t.appNo ? `<small class="text-muted">Başvuru/Dosya: ${escapeHtml(t.appNo)}</small>` : ''}
            </td>
            <td class="font-weight-bold">${escapeHtml(t.ownerName)}</td>
            <td class="text-center">${renderScopeBadgeHtml(t.clientScope)}</td>
            <td class="text-center"><span class="badge badge-light border">${escapeHtml(getStatusLabel(t.status))}</span></td>
            <td class="text-center">${t.createdDate ? t.createdDate.toLocaleDateString('tr-TR') : '-'}</td>
            <td class="text-center font-weight-bold text-primary">${t.isCompleted ? formatDays(t.durationDays) : (t.dueDate ? t.dueDate.toLocaleDateString('tr-TR') : '-')}</td>
        </tr>
    `).join('');

    openExpandModal(
        `<i class="fas fa-th-large mr-2"></i>${escapeHtml(u.userName)} × ${escapeHtml(tp.typeName)} — Müvekkil Kapsamı Kırılımı`,
        `
        <div class="row mb-4">
            <div class="col-md-3 col-6 mb-2"><div class="card border-0 shadow-sm p-3 text-center"><div class="small text-muted font-weight-bold">TOPLAM İŞ</div><div class="h4 font-weight-bold mb-0">${sc.all}</div></div></div>
            <div class="col-md-3 col-6 mb-2"><div class="card border-0 shadow-sm p-3 text-center" style="border-bottom:3px solid #2563eb !important;"><div class="small text-muted font-weight-bold">YERLİ MÜVEKKİL (TR)</div><div class="h4 font-weight-bold text-primary mb-0">${sc.domestic_tr}</div></div></div>
            <div class="col-md-3 col-6 mb-2"><div class="card border-0 shadow-sm p-3 text-center" style="border-bottom:3px solid #f59e0b !important;"><div class="small text-muted font-weight-bold">YERLİ MÜV. YURTDIŞI</div><div class="h4 font-weight-bold text-warning mb-0">${sc.domestic_foreign}</div></div></div>
            <div class="col-md-3 col-6 mb-2"><div class="card border-0 shadow-sm p-3 text-center" style="border-bottom:3px solid #10b981 !important;"><div class="small text-muted font-weight-bold">YABANCI MÜV. YURTİÇİ</div><div class="h4 font-weight-bold text-success mb-0">${sc.foreign_tr}</div></div></div>
        </div>
        <h6 class="font-weight-bold text-primary mb-2">İlgili Görev Listesi (${cellTasks.length} Kayıt)</h6>
        <div class="table-responsive bg-white rounded shadow-sm border">
            <table class="table table-sm table-hover analytics-table mb-0">
                <thead>
                    <tr>
                        <th>İş No</th>
                        <th>Başlık / Dosya</th>
                        <th>İlgili Taraf (Task Owner)</th>
                        <th class="text-center">Kapsam</th>
                        <th class="text-center">Statü</th>
                        <th class="text-center">Açılış</th>
                        <th class="text-center">Süre / Vade</th>
                    </tr>
                </thead>
                <tbody>${rowsHtml || '<tr><td colspan="7" class="text-center py-3 text-muted">Kayıt bulunamadı.</td></tr>'}</tbody>
            </table>
        </div>
        `
    );
}

/**
 * Widget "Geniş Görünüm" Butonları İçin Tam Ekran Grafik / Matris Modalı
 */
function openWidgetLargeModal(widgetKey) {
    if (widgetKey === 'matrix') {
        // Tüm iş tipleri (ilk 15) ve tüm personellerle geniş matris + hücre içi kapsam rozetleri
        const topTypes = state.typeMetrics.slice(0, 14);
        const users = state.userMetrics;
        const headerCols = topTypes.map(tp => `<th class="text-center" title="${escapeHtml(tp.typeName)}">${escapeHtml(tp.typeName.length > 22 ? tp.typeName.slice(0, 20) + '…' : tp.typeName)}</th>`).join('');

        const bodyRows = users.map(u => {
            const cells = topTypes.map(tp => {
                const sc = u.typeScopeCounts[tp.typeId];
                if (!sc || sc.all === 0) return '<td class="text-center text-muted" style="opacity:0.3;">·</td>';
                return `
                    <td class="text-center" style="cursor:pointer;" data-m-uid="${escapeHtml(u.userId)}" data-m-tid="${escapeHtml(tp.typeId)}">
                        <div class="font-weight-bold text-dark">${sc.all}</div>
                        <div class="d-flex justify-content-center mt-1" style="gap:3px; font-size:0.68rem;">
                            ${sc.domestic_tr ? `<span class="badge badge-scope-dom-tr px-1" title="Yerli Müvekkil">${sc.domestic_tr}</span>` : ''}
                            ${sc.domestic_foreign ? `<span class="badge badge-scope-dom-int px-1" title="Yerli Müv. Yurtdışı">${sc.domestic_foreign}</span>` : ''}
                            ${sc.foreign_tr ? `<span class="badge badge-scope-for-tr px-1" title="Yabancı Müv. Yurtiçi">${sc.foreign_tr}</span>` : ''}
                        </div>
                    </td>
                `;
            }).join('');
            return `<tr><td class="font-weight-bold text-nowrap">${escapeHtml(u.userName)}</td>${cells}</tr>`;
        }).join('');

        openExpandModal(
            `<i class="fas fa-th mr-2"></i>Genişletilmiş Personel × İş Tipi × Müvekkil Kapsamı Matrisi`,
            `
            <div class="mb-3 small">
                <span class="badge badge-scope-dom-tr px-2 py-1 mr-2">Mavi: Yerli Müvekkil (TR)</span>
                <span class="badge badge-scope-dom-int px-2 py-1 mr-2">Turuncu: Yerli Müvekkilin Yurtdışı İşi</span>
                <span class="badge badge-scope-for-tr px-2 py-1">Yeşil: Yabancı Müvekkilin Yurtiçi İşi</span>
                <span class="text-muted ml-2">(Detaylı görev listesi için herhangi bir hücreye tıklayın)</span>
            </div>
            <div class="table-responsive bg-white rounded shadow-sm border">
                <table class="table table-bordered table-sm analytics-table mb-0">
                    <thead><tr><th>Personel</th>${headerCols}</tr></thead>
                    <tbody id="expandedFullMatrixBody">${bodyRows}</tbody>
                </table>
            </div>
            `,
            () => {
                document.querySelectorAll('#expandedFullMatrixBody [data-m-uid]').forEach(td => {
                    td.addEventListener('click', () => {
                        showMatrixCellDrilldownModal(td.getAttribute('data-m-uid'), td.getAttribute('data-m-tid'));
                    });
                });
            }
        );
        return;
    }

    if (widgetKey === 'type_table' || widgetKey === 'type_frequency') {
        const rows = state.typeMetrics.map(tp => `
            <tr style="cursor:pointer;" data-exp-tid="${escapeHtml(tp.typeId)}">
                <td class="font-weight-bold">${escapeHtml(tp.typeName)}</td>
                <td class="text-center font-weight-bold">${tp.total}</td>
                <td class="text-center">%${tp.sharePct.toFixed(1)}</td>
                <td class="text-center"><span class="badge badge-scope-dom-tr px-2 py-1">${tp.scopeCounts.domestic_tr}</span></td>
                <td class="text-center"><span class="badge badge-scope-dom-int px-2 py-1">${tp.scopeCounts.domestic_foreign}</span></td>
                <td class="text-center"><span class="badge badge-scope-for-tr px-2 py-1">${tp.scopeCounts.foreign_tr}</span></td>
                <td class="text-center">${tp.active}</td>
                <td class="text-center">${tp.overdue > 0 ? `<span class="badge badge-danger">${tp.overdue}</span>` : '0'}</td>
                <td class="text-center font-weight-bold text-primary">${formatDays(tp.avgDays)}</td>
                <td class="text-center">${formatDays(tp.medianDays)}</td>
            </tr>
        `).join('');

        openExpandModal(
            `<i class="fas fa-chart-bar mr-2"></i>Tüm İş Tipleri Gelme Frekansı ve Müvekkil Kapsamı Dağılımı (${state.typeMetrics.length} İş Tipi)`,
            `
            <div class="bg-white p-3 rounded border shadow-sm mb-4" style="height: 440px;">
                <canvas id="expandedModalCanvas"></canvas>
            </div>
            <h6 class="font-weight-bold text-primary mb-2">Tüm İş Tipleri Detay Tablosu (Personel dağılımı için satıra tıklayın)</h6>
            <div class="table-responsive bg-white rounded shadow-sm border">
                <table class="table table-sm table-hover analytics-table mb-0">
                    <thead>
                        <tr>
                            <th>İş Tipi</th>
                            <th class="text-center">Toplam</th>
                            <th class="text-center">Pay</th>
                            <th class="text-center">Yerli Müvekkil</th>
                            <th class="text-center">Yerli Müv. Yurtdışı</th>
                            <th class="text-center">Yabancı Müv. Yurtiçi</th>
                            <th class="text-center">Aktif</th>
                            <th class="text-center">Geciken</th>
                            <th class="text-center">Ort. Süre</th>
                            <th class="text-center">Medyan</th>
                        </tr>
                    </thead>
                    <tbody id="expandedTypeTableRows">${rows}</tbody>
                </table>
            </div>
            `,
            () => {
                const top20 = state.typeMetrics.slice(0, 18);
                const ctx = document.getElementById('expandedModalCanvas');
                if (ctx && top20.length) {
                    state.charts.modalChart = new Chart(ctx, {
                        type: 'bar',
                        data: {
                            labels: top20.map(t => t.typeName),
                            datasets: [
                                { label: 'Yerli Müvekkil (Yurtiçi)', data: top20.map(t => t.scopeCounts.domestic_tr), backgroundColor: '#2563eb' },
                                { label: 'Yerli Müvekkilin Yurtdışı İşi', data: top20.map(t => t.scopeCounts.domestic_foreign), backgroundColor: '#f59e0b' },
                                { label: 'Yabancı Müvekkilin Yurtiçi İşi', data: top20.map(t => t.scopeCounts.foreign_tr), backgroundColor: '#10b981' }
                            ]
                        },
                        options: {
                            indexAxis: 'y',
                            responsive: true,
                            maintainAspectRatio: false,
                            scales: { x: { stacked: true, beginAtZero: true, ticks: { precision: 0 } }, y: { stacked: true } },
                            plugins: { legend: { position: 'bottom' } }
                        }
                    });
                }
                document.querySelectorAll('#expandedTypeTableRows [data-exp-tid]').forEach(tr => {
                    tr.addEventListener('click', () => showTaskTypeScopeModal(tr.getAttribute('data-exp-tid')));
                });
            }
        );
        return;
    }

    if (widgetKey === 'workload' || widgetKey === 'duration' || widgetKey === 'arrival_trend') {
        const sourceId = widgetKey === 'workload' ? 'taskDistributionChart'
            : widgetKey === 'duration' ? 'userDurationBenchmarkChart'
            : 'taskArrivalTrendChart';
        const srcChart = Chart.getChart ? Chart.getChart(document.getElementById(sourceId)) : null;
        if (!srcChart) return;

        const titleMap = {
            workload: 'Personel İş Yükü ve Statü Dağılımı (Geniş Görünüm)',
            duration: 'Personel Bazlı Tamamlama Hızı Kıyaslaması (Geniş Görünüm)',
            arrival_trend: 'Aylık İş Geliş Frekansı ve Tamamlama Akışı (Geniş Görünüm)'
        };

        openExpandModal(
            `<i class="fas fa-chart-area mr-2"></i>${titleMap[widgetKey]}`,
            `<div class="bg-white p-4 rounded border shadow-sm" style="height: 540px;"><canvas id="expandedModalCanvas"></canvas></div>`,
            () => {
                const ctx = document.getElementById('expandedModalCanvas');
                if (ctx) {
                    state.charts.modalChart = new Chart(ctx, {
                        type: srcChart.config.type,
                        data: JSON.parse(JSON.stringify(srcChart.config.data)),
                        options: {
                            indexAxis: srcChart.config.options?.indexAxis || 'x',
                            responsive: true,
                            maintainAspectRatio: false,
                            scales: srcChart.config.options?.scales || {},
                            plugins: { legend: { position: 'bottom' } }
                        }
                    });
                }
            }
        );
    }
}

/**
 * 3A: Personel İş Yükü ve Statü Dağılımı
 */
function renderUserWorkloadChart() {
    const canvas = document.getElementById('taskDistributionChart');
    if (!canvas || typeof Chart === 'undefined') return;

    if (state.charts.userDistribution) {
        state.charts.userDistribution.destroy();
        state.charts.userDistribution = null;
    }

    const users = state.userMetrics;
    if (!users.length) return;

    const labels = users.map(u => u.userName);
    const allStatuses = [...new Set(users.flatMap(u => Object.keys(u.statusCounts)))];

    const datasets = allStatuses.map((st, idx) => ({
        label: getStatusLabel(st),
        data: users.map(u => u.statusCounts[st] || 0),
        backgroundColor: getStatusColor(st, idx),
        borderRadius: 3
    }));

    state.charts.userDistribution = new Chart(canvas, {
        type: 'bar',
        data: { labels, datasets },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            plugins: {
                tooltip: { mode: 'index', intersect: false },
                legend: { position: 'bottom', labels: { boxWidth: 12, font: { size: 11 } } }
            },
            onClick: (evt) => {
                const pts = state.charts.userDistribution.getElementsAtEventForMode(evt, 'nearest', { intersect: true }, true);
                if (pts.length) {
                    const u = users[pts[0].index];
                    if (u) showUserDetailModal(u.userId);
                }
            },
            scales: {
                x: { stacked: true },
                y: { stacked: true, beginAtZero: true, ticks: { precision: 0 } }
            }
        }
    });
}

/**
 * 3B: Personel Bazlı Ortalama ve Medyan Tamamlama Süresi
 */
function renderUserDurationBenchmarkChart() {
    const canvas = document.getElementById('userDurationBenchmarkChart');
    if (!canvas || typeof Chart === 'undefined') return;

    if (state.charts.userDuration) {
        state.charts.userDuration.destroy();
        state.charts.userDuration = null;
    }

    const withCompleted = state.userMetrics
        .filter(u => u.completed > 0 && u.avgDays !== null)
        .sort((a, b) => a.avgDays - b.avgDays);

    if (!withCompleted.length) return;

    state.charts.userDuration = new Chart(canvas, {
        type: 'bar',
        data: {
            labels: withCompleted.map(u => `${u.userName} (${u.completed})`),
            datasets: [
                {
                    label: 'Ortalama Süre (Gün)',
                    data: withCompleted.map(u => Number(u.avgDays.toFixed(2))),
                    backgroundColor: 'rgba(59, 130, 246, 0.85)',
                    borderRadius: 4
                },
                {
                    label: 'Medyan Süre (Gün)',
                    data: withCompleted.map(u => Number((u.medianDays ?? 0).toFixed(2))),
                    backgroundColor: 'rgba(16, 185, 129, 0.85)',
                    borderRadius: 4
                }
            ]
        },
        options: {
            indexAxis: 'y',
            responsive: true,
            maintainAspectRatio: false,
            plugins: {
                tooltip: { mode: 'index', intersect: false },
                legend: { position: 'bottom', labels: { boxWidth: 12 } }
            },
            onClick: (evt) => {
                const pts = state.charts.userDuration.getElementsAtEventForMode(evt, 'nearest', { intersect: true }, true);
                if (pts.length) {
                    const u = withCompleted[pts[0].index];
                    if (u) showUserDetailModal(u.userId);
                }
            },
            scales: { x: { beginAtZero: true, title: { display: true, text: 'Gün' } } }
        }
    });
}

/**
 * 4A: İş Tipi Gelme Frekansı (Genel Mod vs Müvekkil Kapsamı Modu + Çubuğa Tıklayınca Detay Modalı)
 */
function renderTaskTypeFrequencyChart() {
    const canvas = document.getElementById('taskTypeFrequencyChart');
    if (!canvas || typeof Chart === 'undefined') return;

    if (state.charts.typeFrequency) {
        state.charts.typeFrequency.destroy();
        state.charts.typeFrequency = null;
    }

    const topTypes = state.typeMetrics.slice(0, 12);
    if (!topTypes.length) return;

    const isScopeMode = state.freqChartViewMode === 'client_scope';

    const datasets = isScopeMode
        ? [
            {
                label: 'Yerli Müvekkil (Yurtiçi)',
                data: topTypes.map(t => t.scopeCounts.domestic_tr),
                backgroundColor: CLIENT_SCOPE_META.domestic_tr.color,
                borderRadius: 3
            },
            {
                label: 'Yerli Müvekkilin Yurtdışı İşi',
                data: topTypes.map(t => t.scopeCounts.domestic_foreign),
                backgroundColor: CLIENT_SCOPE_META.domestic_foreign.color,
                borderRadius: 3
            },
            {
                label: 'Yabancı Müvekkilin Yurtiçi İşi',
                data: topTypes.map(t => t.scopeCounts.foreign_tr),
                backgroundColor: CLIENT_SCOPE_META.foreign_tr.color,
                borderRadius: 3
            },
            ...(topTypes.some(t => (t.scopeCounts.foreign_foreign + t.scopeCounts.unlinked) > 0) ? [{
                label: 'Diğer / Yabancı Yurtdışı',
                data: topTypes.map(t => t.scopeCounts.foreign_foreign + t.scopeCounts.unlinked),
                backgroundColor: '#94a3b8',
                borderRadius: 3
            }] : [])
        ]
        : [
            {
                label: 'Gelen İş Sayısı',
                data: topTypes.map(t => t.total),
                backgroundColor: 'rgba(30, 60, 114, 0.88)',
                borderRadius: 4
            },
            {
                label: 'Aktif Bekleyen',
                data: topTypes.map(t => t.active),
                backgroundColor: 'rgba(245, 158, 11, 0.85)',
                borderRadius: 4
            }
        ];

    state.charts.typeFrequency = new Chart(canvas, {
        type: 'bar',
        data: {
            labels: topTypes.map(t => t.typeName.length > 28 ? t.typeName.slice(0, 26) + '…' : t.typeName),
            datasets
        },
        options: {
            indexAxis: 'y',
            responsive: true,
            maintainAspectRatio: false,
            plugins: {
                tooltip: {
                    mode: 'index',
                    intersect: false,
                    callbacks: {
                        afterBody: (items) => {
                            const idx = items[0]?.dataIndex;
                            const row = topTypes[idx];
                            if (!row) return '';
                            const sc = row.scopeCounts;
                            const avgTxt = row.avgDays !== null ? `${row.avgDays.toFixed(1)} gün` : '-';
                            return [
                                `Toplam: ${row.total} (%${row.sharePct.toFixed(1)}) | Ort. Süre: ${avgTxt}`,
                                `• Yerli Müvekkil (TR): ${sc.domestic_tr}`,
                                `• Yerli Müv. Yurtdışı: ${sc.domestic_foreign}`,
                                `• Yabancı Müv. Yurtiçi: ${sc.foreign_tr}`
                            ];
                        }
                    }
                },
                legend: { position: 'bottom', labels: { boxWidth: 12, font: { size: 11 } } }
            },
            onClick: (evt) => {
                const pts = state.charts.typeFrequency.getElementsAtEventForMode(evt, 'nearest', { intersect: true }, true);
                if (pts.length) {
                    const row = topTypes[pts[0].index];
                    if (row) showTaskTypeScopeModal(row.typeId);
                }
            },
            scales: {
                x: { stacked: isScopeMode, beginAtZero: true, ticks: { precision: 0 } },
                y: { stacked: isScopeMode }
            }
        }
    });
}

/**
 * 4B: Aylık İş Geliş Frekansı ve Tamamlanan İş Akışı
 */
function renderTaskArrivalTrendChart() {
    const canvas = document.getElementById('taskArrivalTrendChart');
    if (!canvas || typeof Chart === 'undefined') return;

    if (state.charts.arrivalTrend) {
        state.charts.arrivalTrend.destroy();
        state.charts.arrivalTrend = null;
    }

    const monthBuckets = new Map();

    if (!state.filters.startDate && !state.filters.endDate) {
        const now = new Date();
        for (let i = 11; i >= 0; i--) {
            const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
            const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
            monthBuckets.set(key, { arrived: 0, completed: 0 });
        }
    }

    state.filteredTasks.forEach(t => {
        if (t.createdMonth) {
            if (!state.filters.startDate && !state.filters.endDate) {
                if (monthBuckets.has(t.createdMonth)) monthBuckets.get(t.createdMonth).arrived++;
            } else {
                if (!monthBuckets.has(t.createdMonth)) monthBuckets.set(t.createdMonth, { arrived: 0, completed: 0 });
                monthBuckets.get(t.createdMonth).arrived++;
            }
        }
        if (t.isCompleted && t.finishedMonth) {
            if (!state.filters.startDate && !state.filters.endDate) {
                if (monthBuckets.has(t.finishedMonth)) monthBuckets.get(t.finishedMonth).completed++;
            } else {
                if (!monthBuckets.has(t.finishedMonth)) monthBuckets.set(t.finishedMonth, { arrived: 0, completed: 0 });
                monthBuckets.get(t.finishedMonth).completed++;
            }
        }
    });

    const sortedMonths = [...monthBuckets.keys()].sort();
    if (!sortedMonths.length) return;

    const monthLabels = sortedMonths.map(m => {
        const [y, mo] = m.split('-');
        return new Date(Number(y), Number(mo) - 1, 1).toLocaleDateString('tr-TR', { month: 'short', year: '2-digit' });
    });

    state.charts.arrivalTrend = new Chart(canvas, {
        type: 'line',
        data: {
            labels: monthLabels,
            datasets: [
                {
                    label: 'Gelen (Açılan) İş',
                    data: sortedMonths.map(m => monthBuckets.get(m).arrived),
                    borderColor: '#2563eb',
                    backgroundColor: 'rgba(37, 99, 235, 0.12)',
                    fill: true,
                    tension: 0.35,
                    borderWidth: 2.5
                },
                {
                    label: 'Tamamlanan İş',
                    data: sortedMonths.map(m => monthBuckets.get(m).completed),
                    borderColor: '#10b981',
                    backgroundColor: 'rgba(16, 185, 129, 0.08)',
                    fill: true,
                    tension: 0.35,
                    borderWidth: 2.5
                }
            ]
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            interaction: { mode: 'index', intersect: false },
            plugins: { legend: { position: 'bottom', labels: { boxWidth: 12 } } },
            scales: { y: { beginAtZero: true, ticks: { precision: 0 } } }
        }
    });
}

function updateCompareCheckedButtonUI() {
    const btn = document.getElementById('compareCheckedRowsBtn');
    const countSpan = document.getElementById('checkedRowsCount');
    if (!btn || !countSpan) return;

    const cnt = state.stagedTableCheckIds.size;
    countSpan.textContent = String(cnt);

    const currentKey = [...state.filters.selectedUserIds].sort().join(',');
    const stagedKey = [...state.stagedTableCheckIds].sort().join(',');

    if (cnt >= 1 && currentKey !== stagedKey) {
        btn.style.display = 'inline-block';
    } else {
        btn.style.display = 'none';
    }
}

/**
 * 5. Bölüm: Personel Performans Karnesi Tablosu
 */
function renderPersonnelScorecardTable() {
    const tbody = document.getElementById('completionTimeTableBody');
    if (!tbody) return;

    const searchQ = (state.filters.personnelSearch || '').toLocaleLowerCase('tr-TR').trim();
    const rows = state.userMetrics.filter(u =>
        !searchQ || u.userName.toLocaleLowerCase('tr-TR').includes(searchQ)
    );

    if (!rows.length) {
        tbody.innerHTML = '<tr><td colspan="13" class="text-center py-4 text-muted">Seçilen kriterlere uygun personel görev verisi bulunamadı.</td></tr>';
        return;
    }

    tbody.innerHTML = rows.map(u => {
        const initials = u.userName.split(' ').map(p => p[0]).join('').slice(0, 2).toUpperCase();
        const slaVal = u.slaRate !== null ? u.slaRate : null;
        const slaColor = slaVal === null ? '#94a3b8' : slaVal >= 85 ? '#10b981' : slaVal >= 65 ? '#f59e0b' : '#ef4444';
        const isChecked = state.stagedTableCheckIds.has(u.userId) ? 'checked' : '';
        const sc = u.scopeCounts;

        return `
            <tr style="cursor: pointer;" data-uid="${escapeHtml(u.userId)}">
                <td class="text-center row-check-cell" onclick="event.stopPropagation();">
                    <input type="checkbox" class="scorecard-compare-cb" value="${escapeHtml(u.userId)}" ${isChecked}
                           style="width:16px; height:16px; cursor:pointer; accent-color:#1e3c72;" title="Kıyaslamak için seç">
                </td>
                <td>
                    <div class="d-flex align-items-center">
                        <span class="user-avatar-sm">${escapeHtml(initials)}</span>
                        <div class="font-weight-bold text-dark">${escapeHtml(u.userName)}</div>
                    </div>
                </td>
                <td class="text-center font-weight-bold">${u.total}</td>
                <td class="text-center text-nowrap">
                    <span class="badge badge-scope-dom-tr px-2 py-1" title="Yerli Müvekkil (Yurtiçi): ${sc.domestic_tr}">${sc.domestic_tr}</span>
                    <span class="badge badge-scope-dom-int px-2 py-1" title="Yerli Müvekkilin Yurtdışı İşi: ${sc.domestic_foreign}">${sc.domestic_foreign}</span>
                    <span class="badge badge-scope-for-tr px-2 py-1" title="Yabancı Müvekkilin Yurtiçi İşi: ${sc.foreign_tr}">${sc.foreign_tr}</span>
                </td>
                <td class="text-center"><span class="badge badge-primary px-2 py-1" style="font-size:0.82rem;">${u.active}</span></td>
                <td class="text-center">${u.waitingApproval > 0 ? `<span class="badge badge-warning text-dark px-2 py-1">${u.waitingApproval}</span>` : '<span class="text-muted">0</span>'}</td>
                <td class="text-center">${u.overdue > 0 ? `<span class="badge badge-danger px-2 py-1">${u.overdue}</span>` : '<span class="text-success font-weight-bold">0</span>'}</td>
                <td class="text-center font-weight-bold text-success">${u.completed}</td>
                <td class="text-center font-weight-bold text-primary">${formatDays(u.avgDays)}</td>
                <td class="text-center">${formatDays(u.medianDays)}</td>
                <td class="text-center small text-muted">${u.minDays !== null ? `${formatDays(u.minDays)} / ${formatDays(u.maxDays)}` : '-'}</td>
                <td class="text-center">
                    ${slaVal !== null ? `
                        <div class="d-inline-flex align-items-center">
                            <div class="sla-bar-bg"><div class="sla-bar-fill" style="width:${Math.min(100, slaVal).toFixed(0)}%; background:${slaColor};"></div></div>
                            <span class="small font-weight-bold" style="color:${slaColor};">%${slaVal.toFixed(0)}</span>
                        </div>
                    ` : '<span class="text-muted small">-</span>'}
                </td>
                <td>
                    <div class="text-truncate" style="max-width: 195px;" title="${escapeHtml(u.topTypeName)} (${u.topTypeCount})">
                        <span class="small font-weight-bold text-dark">${escapeHtml(u.topTypeName)}</span>
                        ${u.topTypeCount > 0 ? `<span class="badge badge-light border ml-1">${u.topTypeCount}</span>` : ''}
                    </div>
                </td>
            </tr>
        `;
    }).join('');

    tbody.querySelectorAll('tr[data-uid]').forEach(tr => {
        tr.addEventListener('click', (e) => {
            if (e.target.closest('.row-check-cell')) return;
            showUserDetailModal(tr.dataset.uid);
        });
    });

    tbody.querySelectorAll('.scorecard-compare-cb').forEach(cb => {
        cb.addEventListener('change', (e) => {
            const uid = e.target.value;
            if (e.target.checked) state.stagedTableCheckIds.add(uid);
            else state.stagedTableCheckIds.delete(uid);
            updateCompareCheckedButtonUI();
        });
    });
}

/**
 * 6A: Personel x İş Tipi Dağılım Matrisi (Kapsam Sekmeli + Hücreye Tıklayınca Kesişim Modalı)
 */
function renderWorkloadMatrix() {
    const container = document.getElementById('workloadMatrixContainer');
    if (!container) return;

    const scopeMode = state.matrixScopeMode || 'all';
    const baseRgb = scopeMode === 'all' ? '37, 99, 235' : (CLIENT_SCOPE_META[scopeMode]?.rgb || '37, 99, 235');

    // Seçili kapsama göre en yoğun 8 iş tipini sırala
    const rankedTypes = [...state.typeMetrics]
        .map(tp => ({
            ...tp,
            modeCount: scopeMode === 'all' ? tp.total : (tp.scopeCounts[scopeMode] || 0)
        }))
        .filter(tp => tp.modeCount > 0)
        .sort((a, b) => b.modeCount - a.modeCount)
        .slice(0, 8);

    const users = state.userMetrics.filter(u =>
        scopeMode === 'all' ? u.total > 0 : (u.scopeCounts[scopeMode] || 0) > 0
    ).slice(0, 15);

    if (!rankedTypes.length || !users.length) {
        container.innerHTML = '<div class="text-center py-4 text-muted">Seçilen müvekkil kapsamında gösterilecek matris verisi bulunamadı.</div>';
        return;
    }

    let maxCell = 1;
    users.forEach(u => {
        rankedTypes.forEach(tp => {
            const cellObj = u.typeScopeCounts[tp.typeId];
            const cnt = cellObj ? (scopeMode === 'all' ? cellObj.all : (cellObj[scopeMode] || 0)) : 0;
            if (cnt > maxCell) maxCell = cnt;
        });
    });

    const headerCols = rankedTypes.map(tp => {
        const shortName = tp.typeName.length > 18 ? tp.typeName.slice(0, 16) + '…' : tp.typeName;
        return `<th class="text-center" style="cursor:pointer;" data-mat-header-tid="${escapeHtml(tp.typeId)}" title="${escapeHtml(tp.typeName)} — Tıklayarak detay aç">${escapeHtml(shortName)}</th>`;
    }).join('');

    const bodyRows = users.map(u => {
        const cells = rankedTypes.map(tp => {
            const cellObj = u.typeScopeCounts[tp.typeId];
            const cnt = cellObj ? (scopeMode === 'all' ? cellObj.all : (cellObj[scopeMode] || 0)) : 0;
            if (cnt === 0) {
                return `<td class="text-center text-muted" style="opacity:0.32;">·</td>`;
            }
            const intensity = Math.max(0.16, Math.min(0.9, cnt / maxCell));
            const textColor = intensity > 0.54 ? '#ffffff' : '#0f172a';
            const tooltip = `${u.userName} — ${tp.typeName}\nToplam: ${cellObj.all} | Yerli(TR): ${cellObj.domestic_tr} | Yerli(YD): ${cellObj.domestic_foreign} | Yabancı(TR): ${cellObj.foreign_tr}\n(Görevleri görmek için tıklayın)`;
            return `
                <td class="text-center">
                    <div class="matrix-cell py-1 px-2 mx-auto"
                         data-cell-uid="${escapeHtml(u.userId)}"
                         data-cell-tid="${escapeHtml(tp.typeId)}"
                         style="background: rgba(${baseRgb}, ${intensity.toFixed(2)}); color: ${textColor};"
                         title="${escapeHtml(tooltip)}">
                        ${cnt}
                    </div>
                </td>`;
        }).join('');

        return `
            <tr>
                <td class="font-weight-bold text-nowrap" style="cursor:pointer;" data-mat-row-uid="${escapeHtml(u.userId)}" title="Personel karnesini aç">
                    ${escapeHtml(u.userName)}
                </td>
                ${cells}
            </tr>
        `;
    }).join('');

    container.innerHTML = `
        <table class="table table-sm analytics-table mb-0">
            <thead>
                <tr>
                    <th>Personel</th>
                    ${headerCols}
                </tr>
            </thead>
            <tbody>${bodyRows}</tbody>
        </table>
    `;

    // Hücre tıklaması -> Kesişim (Personel × İş Tipi × Kapsam) Modalı
    container.querySelectorAll('[data-cell-uid]').forEach(cell => {
        cell.addEventListener('click', (e) => {
            e.stopPropagation();
            showMatrixCellDrilldownModal(cell.getAttribute('data-cell-uid'), cell.getAttribute('data-cell-tid'));
        });
    });

    // Satır personel adı tıklaması -> Personel Modalı
    container.querySelectorAll('[data-mat-row-uid]').forEach(td => {
        td.addEventListener('click', () => showUserDetailModal(td.getAttribute('data-mat-row-uid')));
    });

    // Sütun iş tipi başlığı tıklaması -> İş Tipi Kapsam Modalı
    container.querySelectorAll('[data-mat-header-tid]').forEach(th => {
        th.addEventListener('click', () => showTaskTypeScopeModal(th.getAttribute('data-mat-header-tid')));
    });
}

/**
 * 6B: İş Tipi Frekans & Kapsam Analizi Tablosu (Satıra Tıklayınca İş Tipi Kapsam Modalı)
 */
function renderTaskTypeBreakdownTable() {
    const tbody = document.getElementById('taskTypeBreakdownBody');
    if (!tbody) return;

    if (!state.typeMetrics.length) {
        tbody.innerHTML = '<tr><td colspan="5" class="text-center py-3 text-muted">Veri bulunamadı.</td></tr>';
        return;
    }

    tbody.innerHTML = state.typeMetrics.map(tp => {
        const tot = tp.total || 1;
        const pDomTr = ((tp.scopeCounts.domestic_tr / tot) * 100).toFixed(1);
        const pDomInt = ((tp.scopeCounts.domestic_foreign / tot) * 100).toFixed(1);
        const pForTr = ((tp.scopeCounts.foreign_tr / tot) * 100).toFixed(1);

        return `
        <tr style="cursor:pointer;" data-row-tid="${escapeHtml(tp.typeId)}"
            title="Yerli(TR): ${tp.scopeCounts.domestic_tr} | Yerli(YD): ${tp.scopeCounts.domestic_foreign} | Yabancı(TR): ${tp.scopeCounts.foreign_tr} — Detay için tıklayın">
            <td>
                <div class="font-weight-bold text-dark" style="font-size:0.84rem;">${escapeHtml(tp.typeName)}</div>
                <div class="type-freq-bar">
                    <div class="type-freq-seg" style="width:${pDomTr}%; background:#2563eb;"></div>
                    <div class="type-freq-seg" style="width:${pDomInt}%; background:#f59e0b;"></div>
                    <div class="type-freq-seg" style="width:${pForTr}%; background:#10b981;"></div>
                </div>
            </td>
            <td class="text-center font-weight-bold">${tp.total}</td>
            <td class="text-center small text-muted">%${tp.sharePct.toFixed(1)}</td>
            <td class="text-center">${tp.active > 0 ? `<span class="badge badge-primary">${tp.active}</span>` : '0'}</td>
            <td class="text-center font-weight-bold text-primary">${formatDays(tp.avgDays)}</td>
        </tr>
        `;
    }).join('');

    tbody.querySelectorAll('tr[data-row-tid]').forEach(tr => {
        tr.addEventListener('click', () => showTaskTypeScopeModal(tr.getAttribute('data-row-tid')));
    });
}

/**
 * Personel Detay Modalı (Müvekkil Kapsamı Kırılımı + Düzgün Kaydırma Destekli)
 */
function showUserDetailModal(userId) {
    const userMetric = state.userMetrics.find(u => u.userId === userId);
    const userInfo = state.usersMap.get(userId);
    if (!userInfo && !userMetric) return;

    const userName = userInfo?.name || userMetric?.userName || 'Personel';
    const userTasks = state.filteredTasks.filter(t => t.assignedTo === userId);

    const modalTitle = document.getElementById('modalUserName');
    const modalBody = document.getElementById('modalBodyContent');
    if (modalTitle) modalTitle.textContent = `${userName} — Çalışma Durumu & Müvekkil Kapsamı Karnesi`;

    const byType = new Map();
    userTasks.forEach(t => {
        if (!byType.has(t.taskTypeId)) {
            byType.set(t.taskTypeId, {
                typeId: t.taskTypeId,
                name: t.taskTypeName,
                total: 0,
                active: 0,
                overdue: 0,
                completed: 0,
                durations: [],
                scopes: emptyScopeCounter()
            });
        }
        const item = byType.get(t.taskTypeId);
        item.total++;
        if (t.isActive) item.active++;
        if (t.isOverdue) item.overdue++;
        if (t.isCompleted) item.completed++;
        if (t.durationDays !== null) item.durations.push(t.durationDays);
        item.scopes[t.clientScope] = (item.scopes[t.clientScope] || 0) + 1;
    });

    const typeRowsHtml = [...byType.values()]
        .sort((a, b) => b.total - a.total)
        .map(item => {
            const avg = item.durations.length ? item.durations.reduce((a, b) => a + b, 0) / item.durations.length : null;
            return `
                <tr>
                    <td class="font-weight-bold">${escapeHtml(item.name)}</td>
                    <td class="text-center font-weight-bold">${item.total}</td>
                    <td class="text-center"><span class="badge badge-scope-dom-tr">${item.scopes.domestic_tr}</span></td>
                    <td class="text-center"><span class="badge badge-scope-dom-int">${item.scopes.domestic_foreign}</span></td>
                    <td class="text-center"><span class="badge badge-scope-for-tr">${item.scopes.foreign_tr}</span></td>
                    <td class="text-center">${item.active}</td>
                    <td class="text-center text-success font-weight-bold">${item.completed}</td>
                    <td class="text-center text-primary font-weight-bold">${formatDays(avg)}</td>
                </tr>
            `;
        }).join('');

    const activeTasks = userTasks
        .filter(t => t.isActive)
        .sort((a, b) => (a.dueTs || Number.MAX_SAFE_INTEGER) - (b.dueTs || Number.MAX_SAFE_INTEGER))
        .slice(0, 40);

    const activeTasksHtml = activeTasks.length > 0
        ? activeTasks.map(t => `
            <li class="list-group-item d-flex justify-content-between align-items-center py-2">
                <div class="pr-2">
                    <a href="task-update.html?id=${encodeURIComponent(t.id)}" target="_blank" class="font-weight-bold text-dark">
                        #${escapeHtml(t.id)} — ${escapeHtml(t.title)}
                    </a>
                    <div class="small text-muted mt-1">
                        ${renderScopeBadgeHtml(t.clientScope)}
                        <span class="ml-1">Taraf: <strong>${escapeHtml(t.ownerName)}</strong></span> •
                        Tip: <strong>${escapeHtml(t.taskTypeName)}</strong> •
                        Vade: <strong class="${t.isOverdue ? 'text-danger' : ''}">${t.dueDate ? t.dueDate.toLocaleDateString('tr-TR') : 'Belirtilmemiş'}</strong>
                        ${t.isOverdue ? '<span class="badge badge-danger ml-1">Gecikti</span>' : ''}
                    </div>
                </div>
                <span class="badge badge-primary badge-pill">${escapeHtml(getStatusLabel(t.status))}</span>
            </li>
        `).join('')
        : '<li class="list-group-item text-center text-muted py-3">Seçili kriterlerde açık/aktif görev bulunmuyor.</li>';

    if (modalBody) {
        const m = userMetric || { total: 0, active: 0, overdue: 0, completed: 0, avgDays: null, medianDays: null, slaRate: null, scopeCounts: emptyScopeCounter() };
        const sc = m.scopeCounts || emptyScopeCounter();

        modalBody.innerHTML = `
            <div class="row mb-3">
                <div class="col-md-2 col-6 mb-2"><div class="card border-0 shadow-sm text-center py-2"><div class="text-muted small font-weight-bold">TOPLAM İŞ</div><div class="h4 font-weight-bold mb-0 text-dark">${m.total}</div></div></div>
                <div class="col-md-2 col-6 mb-2"><div class="card border-0 shadow-sm text-center py-2"><div class="text-muted small font-weight-bold">AKTİF YÜK</div><div class="h4 font-weight-bold mb-0 text-primary">${m.active}</div></div></div>
                <div class="col-md-2 col-6 mb-2"><div class="card border-0 shadow-sm text-center py-2"><div class="text-muted small font-weight-bold">GECİKEN</div><div class="h4 font-weight-bold mb-0 text-danger">${m.overdue}</div></div></div>
                <div class="col-md-2 col-6 mb-2"><div class="card border-0 shadow-sm text-center py-2"><div class="text-muted small font-weight-bold">TAMAMLANAN</div><div class="h4 font-weight-bold mb-0 text-success">${m.completed}</div></div></div>
                <div class="col-md-2 col-6 mb-2"><div class="card border-0 shadow-sm text-center py-2"><div class="text-muted small font-weight-bold">ORT. / MEDYAN</div><div class="h5 font-weight-bold mb-0 text-info">${formatDays(m.avgDays)} / ${formatDays(m.medianDays)}</div></div></div>
                <div class="col-md-2 col-6 mb-2"><div class="card border-0 shadow-sm text-center py-2"><div class="text-muted small font-weight-bold">SLA UYUMU</div><div class="h4 font-weight-bold mb-0 text-success">${m.slaRate !== null ? '%' + m.slaRate.toFixed(0) : '-'}</div></div></div>
            </div>

            <div class="row mb-4">
                <div class="col-md-4 mb-2"><div class="card border-0 shadow-sm p-2 px-3 d-flex flex-row justify-content-between align-items-center" style="border-left:4px solid #2563eb !important;"><span class="small font-weight-bold text-secondary">Yerli Müvekkil (Yurtiçi)</span><span class="h5 font-weight-bold text-primary mb-0">${sc.domestic_tr}</span></div></div>
                <div class="col-md-4 mb-2"><div class="card border-0 shadow-sm p-2 px-3 d-flex flex-row justify-content-between align-items-center" style="border-left:4px solid #f59e0b !important;"><span class="small font-weight-bold text-secondary">Yerli Müvekkilin Yurtdışı İşi</span><span class="h5 font-weight-bold text-warning mb-0">${sc.domestic_foreign}</span></div></div>
                <div class="col-md-4 mb-2"><div class="card border-0 shadow-sm p-2 px-3 d-flex flex-row justify-content-between align-items-center" style="border-left:4px solid #10b981 !important;"><span class="small font-weight-bold text-secondary">Yabancı Müvekkilin Yurtiçi İşi</span><span class="h5 font-weight-bold text-success mb-0">${sc.foreign_tr}</span></div></div>
            </div>

            <div class="row">
                <div class="col-lg-7 mb-3">
                    <div class="card border-0 shadow-sm">
                        <div class="card-header bg-white font-weight-bold text-primary">
                            <i class="fas fa-sitemap mr-1"></i> İş Tipine ve Müvekkil Kapsamına Göre Dağılım
                        </div>
                        <div class="table-responsive">
                            <table class="table table-sm table-hover analytics-table mb-0">
                                <thead>
                                    <tr>
                                        <th>İş Tipi</th>
                                        <th class="text-center">Toplam</th>
                                        <th class="text-center" title="Yerli Müvekkil (TR)">Yerli</th>
                                        <th class="text-center" title="Yerli Müvekkilin Yurtdışı İşi">Yerli-YD</th>
                                        <th class="text-center" title="Yabancı Müvekkilin Yurtiçi İşi">Yab.-TR</th>
                                        <th class="text-center">Aktif</th>
                                        <th class="text-center">Biten</th>
                                        <th class="text-center">Ort. Süre</th>
                                    </tr>
                                </thead>
                                <tbody>${typeRowsHtml || '<tr><td colspan="8" class="text-center text-muted">Kayıt yok</td></tr>'}</tbody>
                            </table>
                        </div>
                    </div>
                </div>

                <div class="col-lg-5 mb-3">
                    <div class="card border-0 shadow-sm">
                        <div class="card-header bg-white font-weight-bold text-primary">
                            <i class="fas fa-tasks mr-1"></i> Öncelikli Aktif Görevler (İlk 40)
                        </div>
                        <ul class="list-group list-group-flush">
                            ${activeTasksHtml}
                        </ul>
                    </div>
                </div>
            </div>
        `;
        modalBody.scrollTop = 0;
    }

    if (window.jQuery) {
        window.jQuery('#userDetailModal').modal('show');
    }
}

function resizeAllBusinessCharts() {
    Object.values(state.charts).forEach(ch => ch?.resize?.());
    const portfolioCanvas = document.getElementById('portfolioDistributionChart');
    if (portfolioCanvas && typeof Chart !== 'undefined' && typeof Chart.getChart === 'function') {
        Chart.getChart(portfolioCanvas)?.resize();
    }
}

function setQuickDateRange(rangeKey) {
    const startEl = document.getElementById('startDateFilter');
    const endEl = document.getElementById('endDateFilter');
    if (!startEl || !endEl) return;

    const today = new Date();
    const toYMD = (d) => {
        const y = d.getFullYear();
        const m = String(d.getMonth() + 1).padStart(2, '0');
        const day = String(d.getDate()).padStart(2, '0');
        return `${y}-${m}-${day}`;
    };

    if (rangeKey === 'all') {
        startEl.value = '';
        endEl.value = '';
    } else if (rangeKey === 'ytd') {
        startEl.value = `${today.getFullYear()}-01-01`;
        endEl.value = toYMD(today);
    } else {
        const days = Number(rangeKey) || 30;
        const from = new Date(today);
        from.setDate(today.getDate() - days);
        startEl.value = toYMD(from);
        endEl.value = toYMD(today);
    }

    state.filters.startDate = startEl.value || null;
    state.filters.endDate = endEl.value || null;
}

function setupMultiSelectDropdownEvents() {
    const dropdown = document.getElementById('personnelMultiSelect');
    const trigger = document.getElementById('personnelMultiTrigger');
    const menu = document.getElementById('personnelMultiMenu');
    const searchInput = document.getElementById('personnelMultiSearch');
    const selectAllBtn = document.getElementById('personnelSelectAllBtn');
    const clearBtn = document.getElementById('personnelClearSelectionBtn');
    const applyInlineBtn = document.getElementById('personnelApplyInlineBtn');

    if (!dropdown || !trigger || !menu) return;

    const closeMenu = () => {
        menu.classList.remove('show');
        trigger.classList.remove('open');
    };

    trigger.addEventListener('click', (e) => {
        e.stopPropagation();
        const isOpen = menu.classList.toggle('show');
        trigger.classList.toggle('open', isOpen);
        if (isOpen && searchInput) searchInput.focus();
    });

    document.addEventListener('click', (e) => {
        if (!dropdown.contains(e.target)) closeMenu();
    });

    searchInput?.addEventListener('input', (e) => {
        state.filters.dropdownSearch = e.target.value || '';
        renderPersonnelMultiSelectList();
    });

    selectAllBtn?.addEventListener('click', (e) => {
        e.preventDefault();
        state.filters.selectedUserIds = [...state.usersMap.keys()];
        state.stagedTableCheckIds = new Set(state.filters.selectedUserIds);
        renderPersonnelMultiSelectList();
        updatePersonnelMultiSelectSummary();
    });

    clearBtn?.addEventListener('click', (e) => {
        e.preventDefault();
        state.filters.selectedUserIds = [];
        state.stagedTableCheckIds.clear();
        renderPersonnelMultiSelectList();
        updatePersonnelMultiSelectSummary();
    });

    applyInlineBtn?.addEventListener('click', async () => {
        closeMenu();
        await loadRawAnalyticsDataset(false);
        applyFiltersAndCompute();
    });

    document.getElementById('clearComparisonBtn')?.addEventListener('click', () => {
        state.filters.selectedUserIds = [];
        state.stagedTableCheckIds.clear();
        renderPersonnelMultiSelectList();
        updatePersonnelMultiSelectSummary();
        applyFiltersAndCompute();
    });

    document.getElementById('compareCheckedRowsBtn')?.addEventListener('click', () => {
        state.filters.selectedUserIds = [...state.stagedTableCheckIds];
        renderPersonnelMultiSelectList();
        updatePersonnelMultiSelectSummary();
        applyFiltersAndCompute();

        const arena = document.getElementById('personnelComparisonArena');
        if (arena && state.filters.selectedUserIds.length >= 2) {
            arena.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }
    });
}

document.addEventListener('DOMContentLoaded', () => {
    setupMultiSelectDropdownEvents();

    const initAndRenderBusinessTab = async () => {
        await loadRawAnalyticsDataset(false);
        applyFiltersAndCompute();
        requestAnimationFrame(() => resizeAllBusinessCharts());
    };

    window.triggerBusinessTabLoad = () => initAndRenderBusinessTab();

    if (window.jQuery) {
        window.jQuery('#business-tab').on('shown.bs.tab', () => initAndRenderBusinessTab());
        window.jQuery('#analyticsExpandModal').on('hidden.bs.modal', () => destroyModalChart());
    } else {
        document.getElementById('business-tab')?.addEventListener('click', () => {
            setTimeout(() => initAndRenderBusinessTab(), 50);
        });
    }

    if (document.getElementById('business-tab')?.classList.contains('active')) {
        initAndRenderBusinessTab();
    }

    // 1. Küçük KPI Kartlarına Tıklama -> Geniş Modal
    document.querySelectorAll('[data-ops-card]').forEach(card => {
        card.addEventListener('click', async () => {
            await loadRawAnalyticsDataset(false);
            openOpsKpiCardDetailModal(card.getAttribute('data-ops-card'));
        });
    });

    // 2. Grafik / Tablo "Geniş Görünüm" Butonları
    document.querySelectorAll('[data-expand-widget]').forEach(btn => {
        btn.addEventListener('click', async () => {
            await loadRawAnalyticsDataset(false);
            openWidgetLargeModal(btn.getAttribute('data-expand-widget'));
        });
    });

    // 3. İş Tipi Frekans Grafiği Görünüm Modu Değiştirici (Genel vs Müvekkil Kırılımı)
    document.querySelectorAll('#freqChartViewModePills [data-freq-mode]').forEach(btn => {
        btn.addEventListener('click', () => {
            document.querySelectorAll('#freqChartViewModePills [data-freq-mode]').forEach(b => b.classList.remove('active'));
            btn.classList.add('active');
            state.freqChartViewMode = btn.getAttribute('data-freq-mode') || 'status';
            renderTaskTypeFrequencyChart();
        });
    });

    // 4. Matris Müvekkil Kapsamı Sekmeleri (Tümü | Yerli Müvekkil | Yerli Müv. Yurtdışı | Yabancı Müv. Yurtiçi)
    document.querySelectorAll('#matrixScopePills [data-matrix-scope]').forEach(btn => {
        btn.addEventListener('click', () => {
            document.querySelectorAll('#matrixScopePills [data-matrix-scope]').forEach(b => b.classList.remove('active'));
            btn.classList.add('active');
            state.matrixScopeMode = btn.getAttribute('data-matrix-scope') || 'all';
            renderWorkloadMatrix();
        });
    });

    document.getElementById('ipCategoryFilter')?.addEventListener('change', (e) => {
        state.filters.ipCategory = e.target.value || 'all';
        updateTaskTypeDropdownOptions();
    });

    // Ana Uygula Butonu
    document.getElementById('applyTaskFilters')?.addEventListener('click', async () => {
        const startVal = document.getElementById('startDateFilter')?.value || null;
        const endVal = document.getElementById('endDateFilter')?.value || null;

        if (startVal && endVal && startVal > endVal) {
            showNotification('Başlangıç tarihi bitiş tarihinden büyük olamaz.', 'warning');
            return;
        }

        state.filters.startDate = startVal;
        state.filters.endDate = endVal;
        state.filters.clientScope = document.getElementById('clientScopeFilter')?.value || 'all';
        state.filters.ipCategory = document.getElementById('ipCategoryFilter')?.value || 'all';
        state.filters.taskTypeId = document.getElementById('taskTypeFilter')?.value || 'all';

        document.getElementById('personnelMultiMenu')?.classList.remove('show');
        document.getElementById('personnelMultiTrigger')?.classList.remove('open');

        await loadRawAnalyticsDataset(false);
        applyFiltersAndCompute();
    });

    // Sıfırla Butonu
    document.getElementById('clearTaskFilters')?.addEventListener('click', () => {
        ['startDateFilter', 'endDateFilter'].forEach(id => {
            const el = document.getElementById(id);
            if (el) el.value = '';
        });
        ['clientScopeFilter', 'ipCategoryFilter', 'taskTypeFilter'].forEach(id => {
            const el = document.getElementById(id);
            if (el) el.value = 'all';
        });
        const searchEl = document.getElementById('personnelTableSearch');
        if (searchEl) searchEl.value = '';
        const multiSearchEl = document.getElementById('personnelMultiSearch');
        if (multiSearchEl) multiSearchEl.value = '';

        state.filters = {
            startDate: null,
            endDate: null,
            clientScope: 'all',
            ipCategory: 'all',
            taskTypeId: 'all',
            selectedUserIds: [],
            personnelSearch: '',
            dropdownSearch: ''
        };
        state.stagedTableCheckIds.clear();

        document.querySelectorAll('.quick-range-btns .btn').forEach(b => {
            b.classList.toggle('active', b.dataset.range === 'all');
        });

        renderPersonnelMultiSelectList();
        updatePersonnelMultiSelectSummary();
        updateTaskTypeDropdownOptions();
        applyFiltersAndCompute();
    });

    // Hızlı Dönem Seçimi
    document.querySelectorAll('.quick-range-btns .btn').forEach(btn => {
        btn.addEventListener('click', async () => {
            document.querySelectorAll('.quick-range-btns .btn').forEach(b => b.classList.remove('active'));
            btn.classList.add('active');
            setQuickDateRange(btn.dataset.range);

            await loadRawAnalyticsDataset(false);
            applyFiltersAndCompute();
        });
    });

    // Personel Tablosu Arama
    document.getElementById('personnelTableSearch')?.addEventListener('input', (e) => {
        state.filters.personnelSearch = e.target.value || '';
        renderPersonnelScorecardTable();
    });
});
