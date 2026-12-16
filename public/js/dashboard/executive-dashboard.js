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
    'archived': 'Arşivlendi',
    'awaiting-approval': 'Onay Bekliyor',
    'awaiting_client_approval': 'Müvekkil Onayı Bekliyor',
    'client_approval_opened': 'Müvekkil Onayı - Açıldı',
    'client_approval_closed': 'Müvekkil Onayı - Kapatıldı',
    'client_no_response_closed': 'Müvekkil Cevaplamadı - Kapatıldı',
    'unknown': 'Belirsiz'
};

const STATUS_COLORS = {
    'open': '#4A90E2',
    'in-progress': '#17A2B8',
    'pending': '#F5A623',
    'awaiting_client_approval': '#FFC107',
    'awaiting-approval': '#FD7E14',
    'client_approval_opened': '#20C997',
    'completed': '#28A745',
    'client_approval_closed': '#50E3C2',
    'client_no_response_closed': '#6C757D',
    'cancelled': '#DC3545',
    'archived': '#9B9B9B'
};

const FALLBACK_COLORS = [
    '#6610F2', '#E83E8C', '#7ED321', '#BD10E0', '#9013FE', '#4A4A4A'
];

const getStatusLabel = (status) => STATUS_LABELS[status] || status;
const getStatusColor = (status, idx) => STATUS_COLORS[status] || FALLBACK_COLORS[idx % FALLBACK_COLORS.length];

const state = {
    startDate: null,
    endDate: null,
    rawTaskDistributionData: [],
    taskDistributionChart: null
};

async function renderTaskDistributionChart(data) {
    const chartContainer = document.getElementById('taskDistributionChart');
    if (!chartContainer) return;

    state.rawTaskDistributionData = Array.isArray(data) ? data : [];

    if (state.taskDistributionChart) {
        state.taskDistributionChart.destroy();
        state.taskDistributionChart = null;
    }

    if (!state.rawTaskDistributionData.length) {
        const ctx = chartContainer.getContext('2d');
        ctx.clearRect(0, 0, chartContainer.width, chartContainer.height);
        ctx.textAlign = 'center';
        ctx.fillStyle = '#9B9B9B';
        ctx.font = '15px sans-serif';
        ctx.fillText('Seçilen kriterlere uygun görev dağılım verisi bulunamadı.', chartContainer.width / 2, chartContainer.height / 2);
        return;
    }

    const labels = state.rawTaskDistributionData.map(d => d.user_name);
    const allStatuses = [...new Set(state.rawTaskDistributionData.flatMap(d => Object.keys(d.status_counts || {})))];

    const datasets = allStatuses.map((status, index) => ({
        label: getStatusLabel(status),
        rawStatus: status,
        data: state.rawTaskDistributionData.map(d => (d.status_counts && d.status_counts[status]) || 0),
        backgroundColor: getStatusColor(status, index)
    }));

    state.taskDistributionChart = new Chart(chartContainer, {
        type: 'bar',
        data: {
            labels,
            datasets
        },
        options: {
            responsive: true,
            maintainAspectRatio: false,
            plugins: {
                title: { display: true, text: 'Kullanıcı Bazında Görev Statü Dağılımı (Detay için çubuğa tıklayın)' },
                tooltip: { mode: 'index', intersect: false },
                legend: { position: 'bottom' }
            },
            onClick: (evt) => {
                const points = state.taskDistributionChart.getElementsAtEventForMode(evt, 'nearest', { intersect: true }, true);
                if (points.length) {
                    const user = state.rawTaskDistributionData[points[0].index];
                    if (user && user.user_id) {
                        showUserDetailModal(user.user_id, user.user_name);
                    }
                }
            },
            scales: {
                x: { stacked: true },
                y: { stacked: true, beginAtZero: true, ticks: { precision: 0 } }
            }
        }
    });
}

async function updateDashboardData() {
    try {
        const { data, error } = await supabase.rpc('get_task_distribution_stats', {
            start_date_param: state.startDate || null,
            end_date_param: state.endDate || null,
            task_type_param: null
        });
        if (error) throw error;
        document.querySelector('.task-chart-error')?.remove();
        await renderTaskDistributionChart(data || []);
    } catch (error) {
        console.error('Görev dağılımı grafiği hatası:', error);
        showNotification('Görev dağılımı verileri yüklenemedi: ' + (error.message || ''), 'error');
        const chartCanvas = document.getElementById('taskDistributionChart');
        if (chartCanvas?.parentElement && !chartCanvas.parentElement.querySelector('.task-chart-error')) {
            const errorMessage = document.createElement('p');
            errorMessage.className = 'text-danger task-chart-error mt-2 mb-0 small';
            errorMessage.textContent = 'Grafik yüklenirken bir hata oluştu.';
            chartCanvas.parentElement.appendChild(errorMessage);
        }
    }
}

async function renderCompletionTimeTable() {
    const tableBody = document.getElementById('completionTimeTableBody');
    if (!tableBody) return;

    tableBody.innerHTML = '<tr><td colspan="5" class="text-center"><i class="fas fa-spinner fa-spin"></i> Yükleniyor...</td></tr>';

    try {
        const { data, error } = await supabase.rpc('get_task_completion_time_stats', {
            start_date_param: state.startDate || null,
            end_date_param: state.endDate || null
        });
        if (error) throw error;

        if (!data || data.length === 0) {
            tableBody.innerHTML = '<tr><td colspan="5" class="text-center text-muted">Seçilen aralıkta tamamlanmış görev verisi bulunamadı.</td></tr>';
            return;
        }

        tableBody.innerHTML = data.map(row => `
            <tr style="cursor: pointer;" data-uid="${row.user_id}" data-uname="${row.user_name}">
                <td><strong>${row.user_name}</strong></td>
                <td class="text-center">${row.completed_task_count}</td>
                <td class="text-center font-weight-bold text-primary">${row.avg_completion_days} gün</td>
                <td class="text-center text-success">${row.min_completion_days} gün</td>
                <td class="text-center text-danger">${row.max_completion_days} gün</td>
            </tr>
        `).join('');

        tableBody.querySelectorAll('tr[data-uid]').forEach(tr => {
            tr.addEventListener('click', () => {
                showUserDetailModal(tr.dataset.uid, tr.dataset.uname);
            });
        });
    } catch (error) {
        console.error('Görev tamamlama süresi tablosu hatası:', error);
        showNotification('Görev tamamlama süreleri yüklenemedi.', 'error');
        tableBody.innerHTML = '<tr><td colspan="5" class="text-center text-danger">Veriler yüklenirken bir hata oluştu.</td></tr>';
    }
}

async function refreshAllBusinessWidgets() {
    await Promise.all([
        updateDashboardData(),
        renderCompletionTimeTable()
    ]);
    requestAnimationFrame(() => state.taskDistributionChart?.resize());
}

async function showUserDetailModal(userId, userName) {
    const modal = window.jQuery ? window.jQuery('#userDetailModal') : null;
    const modalTitle = document.getElementById('modalUserName');
    const modalBody = document.getElementById('modalBodyContent');

    if (modalTitle) modalTitle.textContent = `${userName} - İş Detayları`;
    if (modalBody) {
        modalBody.innerHTML = '<div class="text-center p-5"><i class="fas fa-spinner fa-spin fa-3x"></i><p class="mt-2">Veriler yükleniyor...</p></div>';
    }
    if (modal) modal.modal('show');

    try {
        const { data, error } = await supabase.rpc('get_user_task_details', {
            user_id_param: userId,
            start_date_param: state.startDate || null,
            end_date_param: state.endDate || null
        });
        if (error) throw error;

        const stats = data?.task_distribution?.status_counts || {};
        const totalTasks = data?.task_distribution?.total_tasks || 0;
        const completion = data?.completion_stats || {};
        const recentTasks = data?.recent_tasks || [];

        let statsHtml = '<div class="row">';
        const entries = Object.entries(stats);
        if (entries.length === 0) {
            statsHtml += '<div class="col-12 text-muted small">Bu tarih aralığında kayıtlı görev yok.</div>';
        } else {
            for (const [status, count] of entries) {
                statsHtml += `
                    <div class="col-md-4 mb-3">
                        <div class="card shadow-sm border-0">
                            <div class="card-body text-center py-3">
                                <h4 class="card-title font-weight-bold mb-1">${count}</h4>
                                <p class="card-text text-muted small mb-0">${getStatusLabel(status)}</p>
                            </div>
                        </div>
                    </div>
                `;
            }
        }
        statsHtml += '</div>';

        let recentTasksHtml = '<ul class="list-group list-group-flush rounded shadow-sm">';
        if (recentTasks.length > 0) {
            recentTasks.forEach(task => {
                recentTasksHtml += `
                    <li class="list-group-item d-flex justify-content-between align-items-center">
                        <div>
                            <a href="task-update.html?id=${encodeURIComponent(task.id)}" target="_blank" class="font-weight-bold">${task.title || 'İsimsiz Görev'}</a>
                            <small class="d-block text-muted">Son Tarih: ${task.due_date ? new Date(task.due_date).toLocaleDateString('tr-TR') : '-'}</small>
                        </div>
                        <span class="badge badge-primary badge-pill">${getStatusLabel(task.status)}</span>
                    </li>
                `;
            });
        } else {
            recentTasksHtml += '<li class="list-group-item text-muted text-center">Aktif görev bulunmuyor.</li>';
        }
        recentTasksHtml += '</ul>';

        if (modalBody) {
            modalBody.innerHTML = `
                <h5 class="mb-3 text-primary">Genel İstatistikler</h5>
                <div class="row mb-4">
                    <div class="col-md-4"><strong>Toplam Görev:</strong> <span class="font-weight-bold">${totalTasks}</span></div>
                    <div class="col-md-4"><strong>Bitirilen İş:</strong> <span class="font-weight-bold text-success">${completion.completed_task_count || 0}</span></div>
                    <div class="col-md-4"><strong>Ort. Süre:</strong> <span class="font-weight-bold text-primary">${completion.avg_completion_days || 0} gün</span></div>
                </div>
                <h5 class="mb-3 text-primary">Duruma Göre Görev Dağılımı</h5>
                ${statsHtml}
                <h5 class="mt-4 mb-3 text-primary">Son Aktif Görevler</h5>
                ${recentTasksHtml}
            `;
        }
    } catch (error) {
        console.error('Kullanıcı detayları alınamadı:', error);
        if (modalBody) {
            modalBody.innerHTML = '<div class="alert alert-danger">Kullanıcı detayları yüklenirken bir hata oluştu.</div>';
        }
    }
}

document.addEventListener('DOMContentLoaded', () => {
    let isLoadedOnce = false;

    const loadTaskDataOnDemand = async () => {
        if (typeof Chart === 'undefined') return;
        if (!isLoadedOnce) {
            isLoadedOnce = true;
            await refreshAllBusinessWidgets();
        } else {
            state.taskDistributionChart?.resize();
        }
    };

    // Dışarıdan (ör. superadmin olmayan kullanıcı otomatik İş Verileri sekmesine yönlendirildiğinde) tetiklenebilsin
    window.triggerBusinessTabLoad = () => loadTaskDataOnDemand();

    if (window.jQuery) {
        window.jQuery('#business-tab').on('shown.bs.tab', () => {
            loadTaskDataOnDemand();
            requestAnimationFrame(() => state.taskDistributionChart?.resize());
            const portfolioCanvas = document.getElementById('portfolioDistributionChart');
            if (portfolioCanvas && typeof Chart !== 'undefined' && typeof Chart.getChart === 'function') {
                Chart.getChart(portfolioCanvas)?.resize();
            }
        });
    } else {
        document.getElementById('business-tab')?.addEventListener('click', () => {
            setTimeout(() => loadTaskDataOnDemand(), 50);
        });
    }

    if (document.getElementById('business-tab')?.classList.contains('active')) {
        loadTaskDataOnDemand();
    }

    document.getElementById('applyTaskFilters')?.addEventListener('click', async () => {
        const btn = document.getElementById('applyTaskFilters');
        if (!btn || btn.disabled) return;

        state.startDate = document.getElementById('startDateFilter')?.value || null;
        state.endDate = document.getElementById('endDateFilter')?.value || null;

        if (state.startDate && state.endDate && state.startDate > state.endDate) {
            showNotification('Başlangıç tarihi bitiş tarihinden büyük olamaz.', 'warning');
            return;
        }

        const originalHtml = btn.innerHTML;
        btn.innerHTML = '<i class="fas fa-spinner fa-spin"></i>';
        btn.disabled = true;
        try {
            await refreshAllBusinessWidgets();
        } finally {
            btn.innerHTML = originalHtml;
            btn.disabled = false;
        }
    });

    document.getElementById('clearTaskFilters')?.addEventListener('click', async () => {
        const startEl = document.getElementById('startDateFilter');
        const endEl = document.getElementById('endDateFilter');
        if (startEl) startEl.value = '';
        if (endEl) endEl.value = '';
        state.startDate = null;
        state.endDate = null;
        await refreshAllBusinessWidgets();
    });
});