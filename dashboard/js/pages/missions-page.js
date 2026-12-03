/**
 * Page 4: Mission Control Renderer (Telemetry-Only Safety Lock + Autonomous Readiness Gating)
 */
(function (global) {
    'use strict';

    const STAGE_KEY_MAP = {
        prelaunch: 'missions.stagePrelaunch',
        takeoff: 'missions.stageTakeoff',
        enroute: 'missions.stageEnroute',
        arrived: 'missions.stageArrived',
        delivery: 'missions.stageDelivery',
        returning: 'missions.stageReturning',
        landed: 'missions.stageLanded'
    };

    function renderMissionsPage(snap, stages) {
        const { escapeHtml, formatLocalTime, t, translateStatus } = global.MedicopterUIHelpers;
        const pktLocal = formatLocalTime(snap.lastPacketAt, snap.lastPacketTimeStr || 'N/A');

        const armedTxt = snap.armed === true
            ? t('status.armed', {}, 'Armed')
            : snap.armed === false
                ? t('status.disarmed', {}, 'Disarmed')
                : 'N/A';

        document.getElementById('stage-counter-badge').textContent = snap.hasHeartbeat
            ? `${translateStatus(snap.flightStageLabel)} · ${snap.flightMode} · ${armedTxt}`
            : snap.connectionState === 'disconnected'
                ? t('status.disconnected', {}, 'Disconnected')
                : t('status.waiting', {}, 'Waiting');

        document.getElementById('stage-stepper').innerHTML = stages
            .map((st, idx) => {
                const isActive = snap.hasHeartbeat && !snap.isStale && snap.stageIndex === idx;
                const ts = snap.stageTimestamps[st.id] || '--:--:--';
                const stageName = STAGE_KEY_MAP[st.id] ? t(STAGE_KEY_MAP[st.id], {}, st.label) : st.label;
                let rowCls = 'mc-subtile';
                let labelColor = 'var(--text-muted)';
                let iconHtml = `<span class="w-5 h-5 rounded-full bg-[#CBD5E1] dark:bg-[#334155] text-[#475569] dark:text-[#CBD5E1] flex items-center justify-center text-[11px] font-semibold shrink-0">${idx + 1}</span>`;
                let badgeHtml = `<span class="text-[12px]" style="color: var(--text-muted)">${escapeHtml(t('status.waiting', {}, 'Waiting'))}</span>`;

                if (isActive) {
                    const labelTxt = snap.armed === false && idx === 0
                        ? translateStatus('Grounded / Disarmed')
                        : snap.flightMode;
                    rowCls = 'mc-card border-[#2563EB]';
                    labelColor = 'var(--text-primary)';
                    iconHtml = `<span class="w-5 h-5 rounded-full bg-[#2563EB] text-white flex items-center justify-center shrink-0"><span class="w-2 h-2 rounded-full bg-white"></span></span>`;
                    badgeHtml = `<span class="mc-pill mc-pill-info mc-mono-num">${escapeHtml(labelTxt)} · ${escapeHtml(pktLocal || ts)}</span>`;
                }

                return `<div class="flex items-center justify-between gap-2 px-3 py-2 rounded-[8px] border ${rowCls} transition-colors">
                    <div class="flex items-center gap-2.5 min-w-0">
                        ${iconHtml}
                        <span class="text-[13px] ${isActive ? 'font-semibold' : 'font-medium'} truncate" style="color: ${labelColor}">${escapeHtml(stageName)}</span>
                    </div>
                    ${badgeHtml}
                </div>`;
            })
            .join('');

        const ackEl = document.getElementById('cmd-ack-banner');
        const readyIssues = [];
        if (snap.gpsQuality.qualityLevel !== 'good') {
            readyIssues.push(`GPS: ${translateStatus(snap.gpsQuality.qualityLabel)}`);
        }
        if (!snap.health.telemetry.batteryReady) {
            readyIssues.push(
                snap.voltageStatus === 'invalid'
                    ? `${t('kpi.battery', {}, 'Battery')}: ${t('status.invalid', {}, 'Invalid')}`
                    : snap.voltageStatus === 'unverified'
                        ? `${t('kpi.battery', {}, 'Battery')}: ${t('status.unverified', {}, 'Unverified')}`
                        : `${t('kpi.battery', {}, 'Battery')}: ${t('status.unavailable', {}, 'Unavailable')}`
            );
        }

        if (snap.commandAck) {
            ackEl.classList.remove('hidden');
            const cls =
                snap.commandAck.status === 'REJECTED'
                    ? 'mc-banner mc-pill-danger'
                    : 'mc-banner mc-pill-warning';
            ackEl.className = `${cls} flex items-center justify-between gap-2`;
            ackEl.innerHTML = `<span>${escapeHtml(snap.commandAck.message)}</span><span class="mc-mono-num text-[12px] shrink-0">${escapeHtml(snap.commandAck.time)}</span>`;
        } else {
            ackEl.classList.remove('hidden');
            ackEl.className = 'mc-banner mc-pill-warning';
            const readyText = readyIssues.length ? ` · ${readyIssues.join(' · ')}` : '';
            ackEl.textContent = `Manual Flight Control · FlySky FS-i6S${readyText}`;
        }

        ['btn-start-mission', 'btn-pause-hold', 'btn-rth', 'btn-estop', 'btn-reset-mission', 'btn-toggle-payload'].forEach((id) => {
            const btn = document.getElementById(id);
            if (!btn) return;
            btn.disabled = true;
            btn.title = t('rtlModal.body');
        });

        const usePinBtn = document.getElementById('btn-use-map-pin');
        if (usePinBtn) {
            const hasTempPin = Boolean(snap.target && snap.target.isTemporary);
            usePinBtn.classList.toggle('hidden', !hasTempPin);
        }

        const m = snap.activeMission;
        document.getElementById('mis-detail-code').textContent = m
            ? `${m.id} · ${m.status}`
            : snap.hasHeartbeat
                ? `${translateStatus(snap.flightStageLabel)} (${snap.flightMode})`
                : t('dash.noActiveMission', {}, 'No active mission');

        document.getElementById('mis-detail-dest').textContent = m
            ? m.destinationName
            : snap.target && snap.target.isTemporary
                ? `Temp Map Pin: ${snap.target.name}`
                : snap.target
                    ? snap.target.name
                    : 'N/A';

        document.getElementById('mis-detail-payload').textContent = m
            ? (snap.payloadStatus !== 'Not Reported' ? snap.payloadStatus : m.payloadName)
            : translateStatus(snap.payloadStatus || 'Not Reported');

        document.getElementById('mis-detail-prog-text').textContent = snap.health.telemetry.autonomousReady
            ? 'Telemetry Only'
            : 'Readiness Blocked';
        document.getElementById('mis-detail-prog-bar').style.width = '0%';

        const wpEl = document.getElementById('mis-waypoints-list');
        if (!snap.waypoints.length) {
            const tempHint = snap.target && snap.target.isTemporary
                ? ` (${snap.target.lat.toFixed(4)}, ${snap.target.lng.toFixed(4)})`
                : '';
            wpEl.innerHTML = `<div class="py-3 px-3 mc-subtile text-[13px]" style="color: var(--text-muted)">${escapeHtml(t('missions.noPlans', {}, 'No saved waypoints configured.'))}${escapeHtml(tempHint)}</div>`;
        } else {
            wpEl.innerHTML = snap.waypoints
                .map(
                    (w, i) => `<div class="flex items-center justify-between py-2 px-3 mc-subtile text-[13px] gap-2">
                        <span class="font-medium truncate" style="color: var(--text-primary)">${i + 1}. ${escapeHtml(w.label)}</span>
                        <span class="mc-mono-num text-[12px] shrink-0" style="color: var(--text-muted)">${w.lat.toFixed(4)}, ${w.lng.toFixed(4)}</span>
                    </div>`
                )
                .join('');
        }

        const listEl = document.getElementById('mis-list-container');
        if (!snap.missions.length) {
            listEl.innerHTML = `<div class="py-6 px-4 mc-subtile text-center text-[13px]" style="color: var(--text-muted)">${escapeHtml(t('missions.noPlans', {}, 'No missions available.'))}</div>`;
        } else {
            listEl.innerHTML = snap.missions
                .map((item) => {
                    const isSelected = item.id === snap.activeMissionId;
                    const statusCls = item.status === 'Cancelled' ? 'mc-pill mc-pill-neutral' : 'mc-pill mc-pill-warning';
                    const isEditable = item.status === 'Saved Config' || item.status === 'Pending';
                    const pendingActions = isEditable
                        ? `<button type="button" data-select-mis="${escapeHtml(item.id)}" class="h-8 px-2.5 rounded-[6px] bg-[#EFF6FF] hover:bg-[#DBEAFE] text-[#2563EB] text-[12px] font-medium transition-colors">${escapeHtml(t('missions.loadRoute', {}, 'Show Route'))}</button>
                           <button type="button" data-edit-mis="${escapeHtml(item.id)}" class="h-8 px-2.5 rounded-[6px] mc-btn-secondary text-[12px] font-medium transition-colors">${escapeHtml(t('missions.edit', {}, 'Edit'))}</button>
                           <button type="button" data-cancel-mis="${escapeHtml(item.id)}" class="h-8 px-2.5 rounded-[6px] bg-[#FEF2F2] hover:bg-[#FEE2E2] text-[#DC2626] text-[12px] font-medium transition-colors">${escapeHtml(t('missions.delete', {}, 'Delete'))}</button>`
                        : '';
                    return `<div class="p-3.5 rounded-[8px] border ${isSelected ? 'border-[#2563EB] bg-[#EFF6FF]/40' : 'mc-card'} flex flex-wrap items-center justify-between gap-3">
                        <div class="min-w-0 flex-1">
                            <div class="flex items-center gap-2 flex-wrap">
                                <span class="mc-mono-num text-[13px] font-semibold" style="color: var(--text-primary)">${escapeHtml(item.id)}</span>
                                <span class="${statusCls}">${escapeHtml(item.status)}</span>
                                <span class="text-[14px] font-medium truncate" style="color: var(--text-primary)">${escapeHtml(item.title)}</span>
                            </div>
                            <p class="text-[12px] mt-1 truncate" style="color: var(--text-muted)">${escapeHtml(item.destinationName)} (${item.lat.toFixed(4)}, ${item.lng.toFixed(4)}) · ${escapeHtml(item.payloadName)}</p>
                        </div>
                        <div class="flex items-center gap-1.5 shrink-0">${pendingActions}</div>
                    </div>`;
                })
                .join('');
        }

        const logEl = document.getElementById('mission-log-list');
        if (!snap.logs.length) {
            logEl.innerHTML = `<div class="py-4 px-3 mc-subtile text-center text-[13px]" style="color: var(--text-muted)">${escapeHtml(t('missions.noLogs', {}, 'No activity recorded yet.'))}</div>`;
        } else {
            logEl.innerHTML = snap.logs
                .map(
                    (l) => `<div class="flex items-start gap-2.5 px-3 py-2 mc-subtile text-[13px]">
                        <span class="mc-mono-num text-[12px] shrink-0" style="color: var(--text-muted)">${escapeHtml(formatLocalTime(l.timestampIso || l.time))}</span>
                        <span class="font-medium text-[#2563EB] shrink-0">${escapeHtml(l.stage)}</span>
                        <span style="color: var(--text-primary)">${escapeHtml(l.message)}</span>
                    </div>`
                )
                .join('');
        }
    }

    global.MedicopterPages = global.MedicopterPages || {};
    global.MedicopterPages.renderMissionsPage = renderMissionsPage;
})(window);
