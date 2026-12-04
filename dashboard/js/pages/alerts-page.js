/**
 * Page 7: Alerts & Notifications Renderer (Active Grouped + Resolved Historical Preservation)
 */
(function (global) {
    'use strict';

    function renderAlertCard(a, snap, escapeHtml, formatLocalTime) {
        const i18n = global.MedicopterI18n;
        const tr = i18n ? i18n.t : ((_k, fb, vars) => (fb || _k).replace(/\{\{(\w+)\}\}/g, (_, k) => (vars && vars[k] !== undefined ? vars[k] : '')));
        const isCrit = a.level === 'critical' && !a.resolved;
        const isWarn = a.level === 'warning' && !a.resolved;
        const badgeCls = a.resolved
            ? 'bg-[#F0FDF4] text-[#16A34A] border-[#BBF7D0]'
            : isCrit
                ? 'bg-[#FEF2F2] text-[#DC2626] border-[#FECACA]'
                : isWarn
                    ? 'bg-[#FFFBEB] text-[#D97706] border-[#FDE68A]'
                    : 'bg-[#EFF6FF] text-[#2563EB] border-[#BFDBFE]';
        const cardBg = a.resolved ? 'bg-[#F8FAFC] opacity-90' : 'bg-white';
        const unreadAccent = !a.read && !a.resolved ? 'border-l-4 border-l-[#2563EB]' : '';
        const localTime = formatLocalTime(a.createdAt || a.time, a.time || 'N/A');
        const localResolved = formatLocalTime(a.resolvedDate || a.resolvedAt, a.resolvedAt || '');
        const levelTxt = a.level === 'critical'
            ? tr('alerts.level.critical', 'Critical')
            : a.level === 'warning'
                ? tr('alerts.level.warning', 'Warning')
                : tr('alerts.level.info', 'Info');
        const statusText = a.resolved
            ? tr('alerts.statusResolved', 'Resolved {{time}}', { time: localResolved }).trim()
            : levelTxt;
        const locAlert = i18n ? i18n.translateAlert(a, snap) : { title: a.title, message: a.message };
        const safeId = escapeHtml(String(a.id));
        return `<div class="p-4 rounded-[8px] border border-[#E2E8F0] ${cardBg} ${unreadAccent} flex flex-wrap items-center justify-between gap-3 transition-colors">
            <div class="min-w-0 flex-1">
                <div class="flex items-center gap-2.5 flex-wrap">
                    <span class="px-2 py-0.5 rounded-[6px] border text-[12px] font-medium capitalize ${badgeCls}">${escapeHtml(statusText)}</span>
                    <span class="text-[14px] ${a.read || a.resolved ? 'font-medium text-[#64748B]' : 'font-semibold text-[#1E293B]'}">${escapeHtml(locAlert.title)}</span>
                    <span class="font-mono text-[12px] text-[#64748B]">${escapeHtml(localTime)}</span>
                </div>
                <p class="text-[13px] text-[#64748B] mt-1 leading-relaxed">${escapeHtml(locAlert.message)}</p>
            </div>
            <div class="flex items-center gap-2 shrink-0">
                ${!a.read && !a.resolved ? `<button type="button" data-read-alert="${safeId}" class="h-8 px-3 rounded-[8px] bg-[#F8FAFC] hover:bg-[#E2E8F0] border border-[#E2E8F0] text-[#1E293B] text-[12px] font-semibold transition-colors">${escapeHtml(tr('alerts.markRead', 'Mark Read'))}</button>` : ''}
                <button type="button" data-detail-alert="${safeId}" class="h-8 px-3 rounded-[8px] bg-[#EFF6FF] hover:bg-[#DBEAFE] text-[#2563EB] text-[12px] font-semibold transition-colors">${escapeHtml(tr('common.details', 'Details'))}</button>
            </div>
        </div>`;
    }

    function renderAlertsPage(snap, filterState) {
        const { escapeHtml, formatLocalTime } = global.MedicopterUIHelpers;
        const i18n = global.MedicopterI18n;
        const tr = i18n ? i18n.t : ((_k, fb, vars) => (fb || _k).replace(/\{\{(\w+)\}\}/g, (_, k) => (vars && vars[k] !== undefined ? vars[k] : '')));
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
                : 'alert-filter-btn h-9 px-3.5 rounded-[8px] bg-white hover:bg-[#F8FAFC] border border-[#E2E8F0] text-[#64748B] hover:text-[#1E293B] text-[13px] font-medium transition-colors';
        });

        const listEl = document.getElementById('alerts-page-list');
        if (!filtered.length) {
            const msg = snap.alerts.length === 0
                ? tr('alerts.empty', 'No active alerts.')
                : tr('alerts.emptyFiltered', 'No alerts match this filter.');
            listEl.innerHTML = `<div class="p-8 text-center text-[13px] text-[#64748B] bg-white border border-[#E2E8F0] rounded-[8px]">${escapeHtml(msg)}</div>`;
        } else if (alertFilter === 'all') {
            const groups = [
                { label: tr('alerts.group.critical', 'Critical'), items: filtered.filter((a) => !a.resolved && a.level === 'critical') },
                { label: tr('alerts.group.warnings', 'Warnings'), items: filtered.filter((a) => !a.resolved && a.level === 'warning') },
                { label: tr('alerts.group.info', 'Information'), items: filtered.filter((a) => !a.resolved && a.level !== 'critical' && a.level !== 'warning') },
                { label: tr('alerts.group.resolved', 'Resolved / Historical'), items: filtered.filter((a) => a.resolved) }
            ].filter((g) => g.items.length > 0);

            listEl.innerHTML = groups
                .map(
                    (g) => `<div class="flex flex-col gap-2">
                        <div class="flex items-center justify-between px-1">
                            <h3 class="text-[14px] font-semibold text-[#64748B]">${escapeHtml(g.label)} (${g.items.length})</h3>
                        </div>
                        <div class="flex flex-col gap-2">${g.items.map((a) => renderAlertCard(a, snap, escapeHtml, formatLocalTime)).join('')}</div>
                    </div>`
                )
                .join('');
        } else {
            listEl.innerHTML = filtered.map((a) => renderAlertCard(a, snap, escapeHtml, formatLocalTime)).join('');
        }

        const det = snap.alerts.find((a) => String(a.id) === String(selectedAlertId));
        const detPanel = document.getElementById('alert-detail-panel');
        if (det) {
            const detTime = formatLocalTime(det.createdAt || det.time, det.time || 'N/A');
            const detRes = det.resolved ? formatLocalTime(det.resolvedDate || det.resolvedAt, det.resolvedAt || 'Yes') : '';
            const locAlert = i18n ? i18n.translateAlert(det, snap) : { title: det.title, message: det.message };
            const sevLabel = det.level === 'critical'
                ? tr('alerts.level.critical', 'CRITICAL')
                : det.level === 'warning'
                    ? tr('alerts.level.warning', 'WARNING')
                    : tr('alerts.level.info', 'INFO');
            const hwLabel = i18n ? i18n.translateHardwareLabelName(det.relatedHardware) : det.relatedHardware;
            detPanel.classList.remove('hidden');
            document.getElementById('alert-det-title').textContent = locAlert.title;
            document.getElementById('alert-det-msg').textContent = locAlert.message;
            document.getElementById('alert-det-meta').textContent = tr(
                'alerts.metaLine',
                'ID: {{id}} · Time: {{time}}{{resolved}} · Severity: {{sev}} · Hardware: {{hw}} · Mission: {{mis}}',
                {
                    id: det.id,
                    time: detTime,
                    resolved: det.resolved ? tr('alerts.metaResolvedPart', ' · Resolved: {{time}}', { time: detRes }) : '',
                    sev: sevLabel,
                    hw: hwLabel,
                    mis: det.relatedMission
                }
            );
        } else {
            detPanel.classList.add('hidden');
        }
    }

    global.MedicopterPages = global.MedicopterPages || {};
    global.MedicopterPages.renderAlertsPage = renderAlertsPage;
})(window);
