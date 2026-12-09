/**
 * Page 7: Alerts & Notifications Renderer (Active Grouped + Resolved Historical Preservation)
 */
(function (global) {
    'use strict';

    function renderAlertCard(a, snap, escapeHtml, formatLocalTime, filterState = {}) {
        const i18n = global.MedicopterI18n;
        const tr = i18n ? i18n.t : ((_k, fb, vars) => (fb || _k).replace(/\{\{(\w+)\}\}/g, (_, k) => (vars && vars[k] !== undefined ? vars[k] : '')));
        const isCrit = a.level === 'critical' && !a.resolved;
        const isWarn = a.level === 'warning' && !a.resolved;
        const isSelected = Boolean(filterState.selectedAlertId && String(filterState.selectedAlertId) === String(a.id));
        const inFlightIds = Array.isArray(snap.markReadInFlightIds) ? snap.markReadInFlightIds : [];
        const isBusy = Boolean(snap.markAllAlertsInFlight || inFlightIds.includes(String(a.id)));
        const badgeCls = a.resolved
            ? 'bg-[#F0FDF4] text-[#16A34A] border-[#BBF7D0]'
            : isCrit
                ? 'bg-[#FEF2F2] text-[#DC2626] border-[#FECACA]'
                : isWarn
                    ? 'bg-[#FFFBEB] text-[#D97706] border-[#FDE68A]'
                    : 'bg-[#EFF6FF] text-[#2563EB] border-[#BFDBFE]';
        const cardBg = isSelected
            ? 'bg-[#EFF6FF]/40 border-[#2563EB]'
            : a.resolved
                ? 'bg-[#F8FAFC] border-[#E2E8F0] opacity-90'
                : 'bg-white border-[#E2E8F0]';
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
        return `<div class="p-4 rounded-[8px] border ${cardBg} ${unreadAccent} flex flex-wrap items-center justify-between gap-3 transition-colors">
            <div class="min-w-0 flex-1">
                <div class="flex items-center gap-2.5 flex-wrap">
                    <span class="mc-caption-label px-2 py-0.5 rounded-[6px] border capitalize ${badgeCls}">${escapeHtml(statusText)}</span>
                    <span class="mc-body-text ${a.read || a.resolved ? 'font-medium text-[#64748B]' : 'font-semibold text-[#1E293B]'} break-words">${escapeHtml(locAlert.title)}</span>
                    <span class="mc-supporting-text mc-tech-value">${escapeHtml(localTime)}</span>
                </div>
                <p class="mc-body-text text-[#64748B] mt-1 break-words">${escapeHtml(locAlert.message)}</p>
            </div>
            <div class="flex items-center gap-2 shrink-0">
                ${!a.read && !a.resolved ? `<button type="button" data-read-alert="${safeId}" ${isBusy ? 'disabled' : ''} class="mc-btn-compact h-8 px-3 rounded-[8px] bg-[#F8FAFC] hover:bg-[#E2E8F0] border border-[#E2E8F0] text-[#1E293B] disabled:opacity-50 disabled:cursor-not-allowed transition-colors">${escapeHtml(isBusy ? tr('alerts.markingRead', 'Updating...') : tr('alerts.markRead', 'Mark Read'))}</button>` : ''}
                <button type="button" data-detail-alert="${safeId}" aria-expanded="${isSelected ? 'true' : 'false'}" class="mc-btn-compact h-8 px-3 rounded-[8px] bg-[#EFF6FF] hover:bg-[#DBEAFE] text-[#2563EB] transition-colors">${escapeHtml(tr('common.details', 'Details'))}</button>
            </div>
        </div>`;
    }

    function renderAlertsPage(snap, filterState = {}) {
        const { escapeHtml, formatLocalTime } = global.MedicopterUIHelpers;
        const i18n = global.MedicopterI18n;
        const tr = i18n ? i18n.t : ((_k, fb, vars) => (fb || _k).replace(/\{\{(\w+)\}\}/g, (_, k) => (vars && vars[k] !== undefined ? vars[k] : '')));
        const { alertFilter = 'all', selectedAlertId = null, loading = false, actionFeedback = null } = filterState;

        const alerts = Array.isArray(snap.alerts) ? snap.alerts : [];
        const filtered = alerts.filter((a) => {
            if (alertFilter === 'unread') return !a.read && !a.resolved;
            if (alertFilter === 'critical') return a.level === 'critical' && !a.resolved;
            if (alertFilter === 'warning') return a.level === 'warning' && !a.resolved;
            if (alertFilter === 'resolved') return Boolean(a.resolved);
            return true;
        });

        document.querySelectorAll('.alert-filter-btn').forEach((btn) => {
            const active = btn.dataset.filter === alertFilter;
            btn.className = active
                ? 'alert-filter-btn mc-btn h-9 px-3.5 rounded-[8px] bg-[#2563EB] text-white transition-colors'
                : 'alert-filter-btn mc-btn h-9 px-3.5 rounded-[8px] bg-white hover:bg-[#F8FAFC] border border-[#E2E8F0] text-[#64748B] hover:text-[#1E293B] font-medium transition-colors';
        });

        const markAllBtn = document.getElementById('btn-alerts-mark-all');
        if (markAllBtn) {
            const unreadCount = alerts.filter((a) => !a.read && !a.resolved).length;
            const markAllBusy = Boolean(snap.markAllAlertsInFlight);
            markAllBtn.disabled = markAllBusy || unreadCount === 0;
            markAllBtn.classList.toggle('opacity-50', markAllBtn.disabled);
            markAllBtn.classList.toggle('cursor-not-allowed', markAllBtn.disabled);
            markAllBtn.textContent = markAllBusy
                ? tr('alerts.markingAllRead', 'Marking as Read...')
                : tr('alerts.markAllRead', 'Mark All as Read');
        }

        const feedbackEl = document.getElementById('alerts-action-feedback');
        if (feedbackEl) {
            if (actionFeedback && actionFeedback.message) {
                const cls = actionFeedback.kind === 'error'
                    ? 'p-3 rounded-[8px] border bg-[#FEF2F2] border-[#FECACA] text-[#DC2626] mc-body-text mc-status-text'
                    : actionFeedback.kind === 'warning'
                        ? 'p-3 rounded-[8px] border bg-[#FFFBEB] border-[#FDE68A] text-[#D97706] mc-body-text mc-status-text'
                        : 'p-3 rounded-[8px] border bg-[#F0FDF4] border-[#BBF7D0] text-[#16A34A] mc-body-text mc-status-text';
                feedbackEl.className = cls;
                feedbackEl.textContent = actionFeedback.message;
            } else {
                feedbackEl.className = 'hidden';
                feedbackEl.textContent = '';
            }
        }

        const listEl = document.getElementById('alerts-page-list');
        if (loading && alerts.length === 0) {
            listEl.innerHTML = `<div class="p-8 text-center mc-body-text text-[#64748B] bg-white border border-[#E2E8F0] rounded-[8px]">${escapeHtml(tr('alerts.loading', 'Loading alerts from backend...'))}</div>`;
        } else if (!filtered.length) {
            const msg = alerts.length === 0
                ? tr('alerts.empty', 'No active alerts.')
                : tr('alerts.emptyFiltered', 'No alerts match this filter.');
            listEl.innerHTML = `<div class="p-8 text-center mc-body-text text-[#64748B] bg-white border border-[#E2E8F0] rounded-[8px]">${escapeHtml(msg)}</div>`;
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
                            <h3 class="mc-label font-semibold">${escapeHtml(g.label)} (${g.items.length})</h3>
                        </div>
                        <div class="flex flex-col gap-2">${g.items.map((a) => renderAlertCard(a, snap, escapeHtml, formatLocalTime, filterState)).join('')}</div>
                    </div>`
                )
                .join('');
        } else {
            listEl.innerHTML = filtered.map((a) => renderAlertCard(a, snap, escapeHtml, formatLocalTime, filterState)).join('');
        }

        const detPanel = document.getElementById('alert-detail-panel');
        const detTitle = document.getElementById('alert-det-title');
        const detMsg = document.getElementById('alert-det-msg');
        const detMeta = document.getElementById('alert-det-meta');
        const detLoading = document.getElementById('alert-det-loading');
        const detEmpty = document.getElementById('alert-det-empty');
        const det = selectedAlertId
            ? alerts.find((a) => String(a.id) === String(selectedAlertId))
            : null;

        if (!selectedAlertId && detPanel) {
            detPanel.classList.add('hidden');
            detPanel.setAttribute('aria-hidden', 'true');
            if (detLoading) detLoading.classList.add('hidden');
            if (detEmpty) detEmpty.classList.add('hidden');
            if (detTitle) detTitle.textContent = '';
            if (detMsg) detMsg.textContent = '';
            if (detMeta) detMeta.textContent = '';
            return;
        }

        if (det && detPanel) {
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
            detPanel.setAttribute('aria-hidden', 'false');
            if (detLoading) detLoading.classList.add('hidden');
            if (detEmpty) detEmpty.classList.add('hidden');
            if (detTitle) {
                detTitle.classList.remove('hidden');
                detTitle.textContent = locAlert.title;
            }
            if (detMsg) {
                detMsg.classList.remove('hidden');
                detMsg.textContent = locAlert.message;
            }
            if (detMeta) {
                detMeta.classList.remove('hidden');
                detMeta.textContent = tr(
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
            }
        } else if (detPanel) {
            detPanel.classList.remove('hidden');
            detPanel.setAttribute('aria-hidden', 'false');
            if (detTitle) detTitle.textContent = tr('alerts.detailUnavailableTitle', 'Alert Details');
            if (detMsg) detMsg.classList.add('hidden');
            if (detMeta) detMeta.classList.add('hidden');
            if (loading) {
                if (detLoading) detLoading.classList.remove('hidden');
                if (detEmpty) detEmpty.classList.add('hidden');
            } else {
                if (detLoading) detLoading.classList.add('hidden');
                if (detEmpty) detEmpty.classList.remove('hidden');
            }
        }
    }

    global.MedicopterPages = global.MedicopterPages || {};
    global.MedicopterPages.renderAlertsPage = renderAlertsPage;
})(window);
