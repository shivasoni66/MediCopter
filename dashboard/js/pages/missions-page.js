/**
 * Page 4: Mission Control Renderer (Telemetry-Only Safety Lock + Autonomous Readiness Gating)
 */
(function (global) {
    'use strict';

    function renderMissionsPage(snap, stages) {
        const { escapeHtml, formatLocalTime } = global.MedicopterUIHelpers;
        const i18n = global.MedicopterI18n;
        const tr = i18n ? i18n.t : ((_k, fb, vars) => (fb || _k).replace(/\{\{(\w+)\}\}/g, (_, k) => (vars && vars[k] !== undefined ? vars[k] : '')));
        const trStage = i18n ? i18n.translateFlightStage : (v) => v;
        const trStatus = i18n ? i18n.translateStatus : (v) => v;
        const trQual = i18n ? i18n.translateGpsQuality(snap.gpsQuality, snap) : { label: snap.gpsQuality.qualityLabel };
        const pktLocal = formatLocalTime(snap.lastPacketAt, snap.lastPacketTimeStr || 'N/A');

        const armedTxt = snap.armed === true
            ? tr('common.armedCaps', 'ARMED')
            : snap.armed === false
                ? tr('common.disarmedCaps', 'DISARMED')
                : 'N/A';
        document.getElementById('stage-counter-badge').textContent = snap.hasHeartbeat
            ? `${trStage(snap.flightStageLabel)} · ${snap.flightMode} · ${armedTxt}`
            : snap.connectionState === 'disconnected'
                ? tr('stage.disconnected', 'Disconnected')
                : tr('stage.waitingPixhawk', 'Waiting for Pixhawk');

        const stageTsMap = snap.stageTimestamps || {};
        const stageMsMap = snap.stageTimestampsMs || {};
        const compTsMap = snap.stageCompletedTimestamps || {};
        const compMsMap = snap.stageCompletedTimestampsMs || {};
        const hasCurrentStage = snap.hasHeartbeat && !snap.isStale && typeof snap.stageIndex === 'number' && snap.stageIndex >= 0;

        document.getElementById('stage-stepper').innerHTML = stages
            .map((st, idx) => {
                const isCurrent = hasCurrentStage && snap.stageIndex === idx;
                const rawCompMs = typeof compMsMap[st.id] === 'number' && Number.isFinite(compMsMap[st.id]) ? compMsMap[st.id] : null;
                const rawCompStr = typeof compTsMap[st.id] === 'string' && compTsMap[st.id].trim() && compTsMap[st.id] !== '--:--:--'
                    ? compTsMap[st.id].trim()
                    : null;
                const compFormatted = rawCompMs !== null
                    ? formatLocalTime(rawCompMs, null)
                    : rawCompStr
                        ? formatLocalTime(rawCompStr, null)
                        : null;
                const hasRecordedStageTs = (typeof stageMsMap[st.id] === 'number' && Number.isFinite(stageMsMap[st.id])) ||
                    (typeof stageTsMap[st.id] === 'string' && Boolean(stageTsMap[st.id].trim()) && stageTsMap[st.id] !== '--:--:--');
                const hasStageIndexBefore = typeof snap.stageIndex === 'number' && snap.stageIndex >= 0 && idx < snap.stageIndex;
                const isCompleted = !isCurrent && (Boolean(compFormatted) || (hasStageIndexBefore && hasRecordedStageTs));

                let rowCls = 'bg-[#F8FAFC] border-[#E2E8F0] text-[#64748B]';
                let iconHtml = `<span class="mc-badge w-5 h-5 rounded-full bg-[#E2E8F0] text-[#64748B] flex items-center justify-center tabular-nums shrink-0">${idx + 1}</span>`;
                let badgeHtml = `<span class="mc-supporting-text" data-stage-state="upcoming">${escapeHtml(tr('stage.state.upcoming', 'Upcoming'))}</span>`;
                let titleCls = 'font-medium text-[#64748B]';

                if (isCurrent) {
                    const labelTxt = snap.armed === false && idx === 0
                        ? tr('stage.groundedDisarmed', 'Grounded / Disarmed')
                        : snap.flightMode;
                    rowCls = 'bg-white border-[#2563EB] text-[#1E293B]';
                    titleCls = 'font-semibold text-[#1E293B]';
                    iconHtml = `<span class="w-5 h-5 rounded-full bg-[#2563EB] text-white flex items-center justify-center shrink-0"><span class="w-2 h-2 rounded-full bg-white"></span></span>`;
                    const activeTs = stageMsMap[st.id] ? formatLocalTime(stageMsMap[st.id], pktLocal) : (stageTsMap[st.id] || pktLocal);
                    badgeHtml = `<span class="mc-caption-label px-2 py-0.5 rounded-[6px] border tabular-nums bg-[#EFF6FF] text-[#2563EB] border-[#BFDBFE]" data-stage-state="current">${escapeHtml(tr('stage.state.currentWithInfo', 'Current · {{label}} · {{time}}', { label: labelTxt || 'N/A', time: activeTs || 'N/A' }))}</span>`;
                } else if (isCompleted) {
                    rowCls = 'bg-[#F0FDF4] border-[#BBF7D0] text-[#1E293B]';
                    titleCls = 'font-medium text-[#1E293B]';
                    iconHtml = `<span class="w-5 h-5 rounded-full bg-[#16A34A] text-white flex items-center justify-center shrink-0"><span class="material-symbols-outlined text-[14px]">check</span></span>`;
                    const compText = compFormatted
                        ? tr('stage.state.completedAt', 'Completed · {{time}}', { time: compFormatted })
                        : tr('stage.state.completed', 'Completed');
                    badgeHtml = `<span class="mc-caption-label px-2 py-0.5 rounded-[6px] border tabular-nums bg-white text-[#16A34A] border-[#BBF7D0]" data-stage-state="completed">${escapeHtml(compText)}</span>`;
                }

                return `<div data-stage-id="${escapeHtml(st.id)}" data-stage-status="${isCurrent ? 'current' : isCompleted ? 'completed' : 'upcoming'}" class="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-[8px] border ${rowCls} transition-colors">
                    <div class="flex items-center gap-2.5 min-w-0">${iconHtml}<span class="mc-body-text ${titleCls}">${escapeHtml(trStage(st.label))}</span></div>
                    ${badgeHtml}
                </div>`;
            })
            .join('');

        ['btn-start-mission', 'btn-pause-hold', 'btn-rth', 'btn-estop', 'btn-reset-mission', 'btn-toggle-payload'].forEach((id) => {
            const btn = document.getElementById(id);
            if (!btn) return;
            btn.disabled = true;
            btn.title = tr('mis.cmd.disabledTitle', 'Manual Flight Control — Use FlySky FS-i6S (Disabled in telemetry-only bridge v1.0)');
        });

        const usePinBtn = document.getElementById('btn-use-map-pin');
        if (usePinBtn) {
            const hasTempPin = Boolean(snap.target && snap.target.isTemporary);
            usePinBtn.classList.toggle('hidden', !hasTempPin);
        }

        const m = snap.activeMission;
        document.getElementById('mis-detail-code').textContent = m
            ? tr('mis.codeSavedOnly', '{{id}} · {{status}} (Config Only · Not Autopilot Active)', { id: m.id, status: trStatus(m.status) })
            : snap.hasHeartbeat
                ? tr('mis.codeNoSavedPixhawk', 'No saved mission · Pixhawk: {{stage}} ({{mode}})', {
                    stage: trStage(snap.flightStageLabel),
                    mode: snap.flightMode
                })
                : tr('dash.noActiveMission', 'No active mission');
        document.getElementById('mis-detail-dest').textContent = m
            ? m.destinationName
            : snap.target && snap.target.isTemporary
                ? tr('map.tempMapPinLabel', 'Temp Map Pin (Not Saved): {{name}}', { name: snap.target.name })
                : snap.target
                    ? snap.target.name
                    : 'N/A';
        const dispPayloadStatus = snap.payloadStatus === 'Not Reported' ? tr('common.notReported', 'Not Reported') : snap.payloadStatus;
        document.getElementById('mis-detail-payload').textContent = m
            ? tr('mis.payloadServoWithCfg', 'Physical Servo: {{status}} (Config Payload: {{cfg}})', { status: dispPayloadStatus, cfg: m.payloadName })
            : tr('mis.payloadServo', 'Physical Servo: {{status}}', { status: dispPayloadStatus });
        document.getElementById('mis-detail-prog-text').textContent = snap.health.telemetry.autonomousReady
            ? tr('mis.execFlySky', 'Telemetry Only (FlySky FS-i6S Manual Control)')
            : tr('mis.execBlocked', 'Autonomous Readiness Blocked');
        document.getElementById('mis-detail-prog-bar').style.width = '0%';

        const wpEl = document.getElementById('mis-waypoints-list');
        if (!snap.waypoints.length) {
            const tempHint = snap.target && snap.target.isTemporary
                ? tr('mis.tempPinUnsavedHint', ' Temporary map pin ({{lat}}, {{lng}}) is not saved as a mission yet.', {
                    lat: snap.target.lat.toFixed(4),
                    lng: snap.target.lng.toFixed(4)
                })
                : '';
            wpEl.innerHTML = `<div class="mc-body-text py-3 px-3 rounded-[8px] bg-[#F8FAFC] border border-[#E2E8F0] text-[#64748B]">${escapeHtml(tr('mis.noWaypoints', 'No saved waypoints configured.'))}${escapeHtml(tempHint)}</div>`;
        } else {
            wpEl.innerHTML = snap.waypoints
                .map(
                    (w, i) => `<div class="mc-body-text flex items-center justify-between py-2 px-3 rounded-[8px] bg-[#F8FAFC] border border-[#E2E8F0]">
                        <span class="font-medium text-[#1E293B]">${i + 1}. ${escapeHtml(w.label)}</span>
                        <span class="mc-supporting-text mc-tech-value">${w.lat.toFixed(4)}, ${w.lng.toFixed(4)}</span>
                    </div>`
                )
                .join('');
        }

        const listEl = document.getElementById('mis-list-container');
        if (!snap.missions.length) {
            listEl.innerHTML = `<div class="mc-body-text py-6 px-4 rounded-[8px] bg-[#F8FAFC] border border-[#E2E8F0] text-center text-[#64748B]">${escapeHtml(tr('mis.noMissions', 'No missions available.'))}</div>`;
        } else {
            listEl.innerHTML = snap.missions
                .map((item) => {
                    const isSelected = item.id === snap.activeMissionId;
                    const statusCls =
                        item.status === 'Cancelled'
                            ? 'bg-[#F8FAFC] text-[#64748B] border-[#E2E8F0]'
                            : 'bg-[#FFFBEB] text-[#D97706] border-[#FDE68A]';
                    const isEditable = item.status === 'Saved Config' || item.status === 'Pending';
                    const safeId = escapeHtml(item.id);
                    const pendingActions = isEditable
                        ? `<button type="button" data-select-mis="${safeId}" class="mc-btn-compact h-8 px-2.5 rounded-[6px] bg-[#EFF6FF] hover:bg-[#DBEAFE] text-[#2563EB] transition-colors">${escapeHtml(tr('common.select', 'Select'))}</button>
                           <button type="button" data-edit-mis="${safeId}" class="mc-btn-compact h-8 px-2.5 rounded-[6px] bg-[#F8FAFC] hover:bg-[#E2E8F0] border border-[#E2E8F0] text-[#1E293B] transition-colors">${escapeHtml(tr('common.edit', 'Edit'))}</button>
                           <button type="button" data-cancel-mis="${safeId}" class="mc-btn-compact h-8 px-2.5 rounded-[6px] bg-[#FEF2F2] hover:bg-[#FEE2E2] text-[#DC2626] transition-colors">${escapeHtml(tr('common.delete', 'Delete'))}</button>`
                        : '';
                    return `<div class="p-3.5 rounded-[8px] border ${isSelected ? 'border-[#2563EB] bg-[#EFF6FF]/40' : 'border-[#E2E8F0] bg-white'} flex flex-wrap items-center justify-between gap-3">
                        <div class="min-w-0">
                            <div class="flex items-center gap-2 flex-wrap">
                                <span class="mc-body-text mc-tech-value font-semibold">${escapeHtml(item.id)}</span>
                                <span class="mc-caption-label px-2 py-0.5 rounded-[6px] border ${statusCls}">${escapeHtml(trStatus(item.status))}</span>
                                <span class="mc-body-text font-medium">${escapeHtml(item.title)}</span>
                            </div>
                            <p class="mc-supporting-text mt-1">${escapeHtml(item.destinationName)} (${item.lat.toFixed(4)}, ${item.lng.toFixed(4)}) · ${escapeHtml(item.payloadName)}</p>
                        </div>
                        <div class="flex items-center gap-1.5">${pendingActions}</div>
                    </div>`;
                })
                .join('');
        }

        const logEl = document.getElementById('mission-log-list');
        if (!snap.logs.length) {
            logEl.innerHTML = `<div class="mc-body-text py-4 px-3 rounded-[8px] bg-[#F8FAFC] border border-[#E2E8F0] text-center text-[#64748B]">${escapeHtml(tr('mis.noLogs', 'No mission events recorded.'))}</div>`;
        } else {
            logEl.innerHTML = snap.logs
                .map(
                    (l) => `<div class="mc-body-text flex items-start gap-2.5 px-3 py-2 rounded-[8px] bg-[#F8FAFC] border border-[#E2E8F0]">
                        <span class="mc-supporting-text mc-tech-value shrink-0">${escapeHtml(formatLocalTime(l.timestampIso || l.time))}</span>
                        <span class="font-semibold text-[#2563EB] shrink-0">[${escapeHtml(l.stage)}]</span>
                        <span class="text-[#1E293B]">${escapeHtml(l.message)}</span>
                    </div>`
                )
                .join('');
        }
    }

    global.MedicopterPages = global.MedicopterPages || {};
    global.MedicopterPages.renderMissionsPage = renderMissionsPage;
})(window);
