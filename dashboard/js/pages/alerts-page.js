/**
 * Page 7: Alerts & Notifications Renderer (Active Grouped + Resolved History)
 */
(function (global) {
    'use strict';

    function renderAlertCard(a, escapeHtml, formatLocalTime, t) {
        const isCrit = a.level === 'critical' && !a.resolved;
        const isWarn = a.level === 'warning' && !a.resolved;
        const badgeCls = a.resolved
            ? 'mc-pill mc-pill-success'
            : isCrit
                ? 'mc-pill mc-pill-danger'
                : isWarn
                    ? 'mc-pill mc-pill-warning'
                    : 'mc-pill mc-pill-info';
        const cardBg = a.resolved ? 'mc-subtile opacity-90' : 'mc-card';
        const unreadAccent = !a.read && !a.resolved ? 'border-l-4 border-l-[#2563EB]' : '';
        const localTime = formatLocalTime(a.createdAt || a.time, a.time || 'N/A');
        const localResolved = formatLocalTime(a.resolvedDate || a.resolvedAt, a.resolvedAt || '');
        const statusText = a.resolved
            ? `${t('alerts.statusResolved', {}, 'Resolved')} ${localResolved}`.trim()
            : a.level;
        const safeId = escapeHtml(String(a.id));

        return `<div class="p-4 rounded-[8px] border ${cardBg} ${unreadAccent} flex flex-wrap items-center justify-between gap-3 transition-colors">
            <div class="min-w-0 flex-1">
                <div class="flex items-center gap-2.5 flex-wrap">
                    <span class="capitalize ${badgeCls}">${escapeHtml(statusText)}</span>
                    <span class="text-[14px] ${a.read || a.resolved ? 'font-medium' : 'font-semibold'}" style="color: ${a.read || a.resolved ? 'var(--text-muted)' : 'var(--text-primary)'}">${escapeHtml(a.title)}</span>
                    <span class="mc-mono-num text-[12px]" style="color: var(--text-muted)">${escapeHtml(localTime)}</span>
                </div>
                <p class="text-[13px] mt-1 leading-relaxed" style="color: var(--text-muted)">${escapeHtml(a.message)}</p>
            </div>
            <div class="flex items-center gap-2 shrink-0">
                ${!a.read && !a.resolved ? `<button type="button" data-read-alert="${safeId}" class="h-8 px-3 rounded-[8px] mc-btn-secondary text-[12px] font-medium">${escapeHtml(t('alerts.markRead', {}, 'Mark Read'))}</button>` : ''}
                <button type="button" data-detail-alert="${safeId}" class="h-8 px-3 rounded-[8px] bg-[#EFF6FF] hover:bg-[#DBEAFE] text-[#2563EB] text-[12px] font-medium transition-colors">${escapeHtml(t('history.details', {}, 'Details'))}</button>
            </div>
        </div>`;
    }

    function renderAlertsPage(snap, filterState) {
        const { escapeHtml, formatLocalTime, t } = global.MedicopterUIHelpers;
        const { alertFilter, selectedAlertId } = filterState;

        const filtered = snap.alerts.filter((a) => {
            if (alertFilter === 'unread') return !a.read && !a.resolved;
            if (alertFilter === 'critical') return a.level === 'critical' && !a.resolved;
            if (alertFilter === 'warning') return a.level === 'warning' && !a.resolved;
            if (alertFilter === 'resolved') return Boolean(a.resolved);
            return true;
        });

        document.querySelectorAll('.alert-filter-btn').forEach((btn) => {
            const active = btn.dataset.filter === alertFilter;
            btn.className = active
                ? 'alert-filter-btn h-9 px-3.5 rounded-[8px] bg-[#2563EB] text-white text-[13px] font-semibold transition-colors'
                : 'alert-filter-btn h-9 px-3.5 rounded-[8px] mc-btn-secondary text-[13px] font-medium';
        });

        const listEl = document.getElementById('alerts-page-list');
        if (!filtered.length) {
            const msg = snap.alerts.length === 0
                ? t('dash.noActiveAlerts', {}, 'No active alerts.')
                : t('alerts.noneActive', {}, 'No active alerts in this category.');
            listEl.innerHTML = `<div class="p-8 text-center text-[13px] mc-card" style="color: var(--text-muted)">${escapeHtml(msg)}</div>`;
        } else if (alertFilter === 'all') {
            const groups = [
                { label: t('alerts.critical', {}, 'Critical'), items: filtered.filter((a) => !a.resolved && a.level === 'critical') },
                { label: t('alerts.warning', {}, 'Warning'), items: filtered.filter((a) => !a.resolved && a.level === 'warning') },
                { label: t('alerts.info', {}, 'Info'), items: filtered.filter((a) => !a.resolved && a.level !== 'critical' && a.level !== 'warning') },
                { label: t('alerts.resolvedSection', {}, 'Resolved Alerts'), items: filtered.filter((a) => a.resolved) }
            ].filter((g) => g.items.length > 0);

            listEl.innerHTML = groups
                .map(
                    (g) => `<div class="flex flex-col gap-2">
                        <div class="flex items-center justify-between px-1">
                            <h3 class="text-[13px] font-semibold" style="color: var(--text-muted)">${escapeHtml(g.label)} (${g.items.length})</h3>
                        </div>
                        <div class="flex flex-col gap-2">${g.items.map((a) => renderAlertCard(a, escapeHtml, formatLocalTime, t)).join('')}</div>
                    </div>`
                )
                .join('');
        } else {
            listEl.innerHTML = filtered.map((a) => renderAlertCard(a, escapeHtml, formatLocalTime, t)).join('');
        }

        const det = snap.alerts.find((a) => String(a.id) === String(selectedAlertId));
        const detPanel = document.getElementById('alert-detail-panel');
        if (det) {
            const detTime = formatLocalTime(det.createdAt || det.time, det.time || 'N/A');
            const detRes = det.resolved ? formatLocalTime(det.resolvedDate || det.resolvedAt, det.resolvedAt || 'Yes') : '';
            detPanel.classList.remove('hidden');
            document.getElementById('alert-det-title').textContent = det.title;
            document.getElementById('alert-det-msg').textContent = det.message;
            document.getElementById('alert-det-meta').textContent =
                `${detTime}${det.resolved ? ` · ${t('alerts.statusResolved', {}, 'Resolved')} ${detRes}` : ''} · ${det.relatedHardware} · ${det.relatedMission}`;
        } else {
            detPanel.classList.add('hidden');
        }
    }

    global.MedicopterPages = global.MedicopterPages || {};
    global.MedicopterPages.renderAlertsPage = renderAlertsPage;
})(window);
