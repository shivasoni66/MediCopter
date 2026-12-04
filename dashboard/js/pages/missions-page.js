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

        document.getElementById('stage-stepper').innerHTML = stages
            .map((st, idx) => {
                const isActive = snap.hasHeartbeat && !snap.isStale && snap.stageIndex === idx;
                const ts = snap.stageTimestamps[st.id] || '--:--:--';
                let rowCls = 'bg-[#F8FAFC] border-[#E2E8F0] text-[#64748B]';
                let iconHtml = `<span class="w-5 h-5 rounded-full bg-[#E2E8F0] text-[#64748B] flex items-center justify-center text-[12px] font-semibold tabular-nums">${idx + 1}</span>`;
                let badgeHtml = `<span class="text-[12px] text-[#64748B]">${escapeHtml(tr('common.waiting', 'Waiting'))}</span>`;

                if (isActive) {
                    const labelTxt = snap.armed === false && idx === 0
                        ? tr('stage.groundedDisarmed', 'Grounded / Disarmed')
                        : snap.flightMode;
                    rowCls = 'bg-white border-[#2563EB] text-[#1E293B]';
                    iconHtml = `<span class="w-5 h-5 rounded-full bg-[#2563EB] text-white flex items-center justify-center"><span class="w-2 h-2 rounded-full bg-white"></span></span>`;
                    badgeHtml = `<span class="px-2 py-0.5 rounded-[6px] border text-[12px] font-medium tabular-nums bg-[#EFF6FF] text-[#2563EB] border-[#BFDBFE]">${escapeHtml(labelTxt)} · ${pktLocal || ts}</span>`;
                }

                return `<div class="flex items-center justify-between px-3 py-2 rounded-[8px] border ${rowCls} transition-colors">
                    <div class="flex items-center gap-2.5">${iconHtml}<span class="text-[13px] ${isActive ? 'font-semibold' : 'font-medium'}">${escapeHtml(trStage(st.label))}</span></div>
                    ${badgeHtml}
                </div>`;
            })
            .join('');

        const ackEl = document.getElementById('cmd-ack-banner');
        const readyIssues = [];
        if (snap.gpsQuality.qualityLevel !== 'good') {
            readyIssues.push(`GPS: ${trQual.label} (${snap.satellites ?? 'N/A'} ${tr('common.na', 'sats') === 'N/A' ? 'sats' : 'उपग्रह'}, HDOP ${typeof snap.hdop === 'number' ? snap.hdop.toFixed(2) : 'N/A'})`);
        }
        if (!snap.health.telemetry.batteryReady) {
            readyIssues.push(
                snap.voltageStatus === 'invalid'
                    ? `${tr('dash.kpi.battery', 'Battery')}: ${tr('dash.voltInvalid', 'Invalid Reading ({{v}} V)', { v: snap.voltageRawRejected })}`
                    : snap.voltageStatus === 'unverified'
                        ? tr('dash.voltUnverified', '{{v}} V · Battery State Unverified', { v: typeof snap.voltage === 'number' ? snap.voltage.toFixed(1) : 'N/A' })
                        : `${tr('dash.kpi.battery', 'Battery')}: ${tr('dash.voltUnavailable', 'Voltage N/A')}`
            );
        }

        if (snap.commandAck) {
            ackEl.classList.remove('hidden');
            const cls =
                snap.commandAck.status === 'REJECTED'
                    ? 'bg-[#FEF2F2] border-[#FECACA] text-[#DC2626]'
                    : 'bg-[#FFFBEB] border-[#FDE68A] text-[#D97706]';
            ackEl.className = `p-3.5 rounded-[8px] border text-[13px] flex items-center justify-between gap-2 ${cls}`;
            ackEl.innerHTML = `<span><strong>[${escapeHtml(snap.commandAck.status)}]</strong> ${escapeHtml(snap.commandAck.message)}</span><span class="font-mono text-[12px] shrink-0">${escapeHtml(snap.commandAck.time)}</span>`;
        } else {
            ackEl.classList.remove('hidden');
            ackEl.className = 'p-3.5 rounded-[8px] border text-[13px] bg-[#FFFBEB] border-[#FDE68A] text-[#D97706] font-medium';
            const readyText = readyIssues.length
                ? tr('mis.cmd.blockedSuffix', ' · Autonomous Readiness Blocked ({{reasons}})', { reasons: readyIssues.join(' | ') })
                : '';
            ackEl.textContent = tr(
                'mis.cmd.bannerIdle',
                'Manual Flight Control — Use FlySky FS-i6S (Telemetry-only mode: RTL, takeoff, brake & servo commands disabled in browser v1.0){{ready}}.',
                { ready: readyText }
            );
        }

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
            wpEl.innerHTML = `<div class="py-3 px-3 rounded-[8px] bg-[#F8FAFC] border border-[#E2E8F0] text-[13px] text-[#64748B]">${escapeHtml(tr('mis.noWaypoints', 'No saved waypoints configured.'))}${escapeHtml(tempHint)}</div>`;
        } else {
            wpEl.innerHTML = snap.waypoints
                .map(
                    (w, i) => `<div class="flex items-center justify-between py-2 px-3 rounded-[8px] bg-[#F8FAFC] border border-[#E2E8F0] text-[13px]">
                        <span class="font-medium text-[#1E293B]">${i + 1}. ${escapeHtml(w.label)}</span>
                        <span class="font-mono text-[12px] text-[#64748B]">${w.lat.toFixed(4)}, ${w.lng.toFixed(4)}</span>
                    </div>`
                )
                .join('');
        }

        const listEl = document.getElementById('mis-list-container');
        if (!snap.missions.length) {
            listEl.innerHTML = `<div class="py-6 px-4 rounded-[8px] bg-[#F8FAFC] border border-[#E2E8F0] text-center text-[13px] text-[#64748B]">${escapeHtml(tr('mis.noMissions', 'No missions available.'))}</div>`;
        } else {
            listEl.innerHTML = snap.missions
                .map((item) => {
                    const isSelected = item.id === snap.activeMissionId;
                    const statusCls =
                        item.status === 'Cancelled'
                            ? 'bg-[#F8FAFC] text-[#64748B] border-[#E2E8F0]'
                            : 'bg-[#FFFBEB] text-[#D97706] border-[#FDE68A]';
                    const isEditable = item.status === 'Saved Config' || item.status === 'Pending';
                    const pendingActions = isEditable
                        ? `<button type="button" data-select-mis="${item.id}" class="h-8 px-2.5 rounded-[6px] bg-[#EFF6FF] hover:bg-[#DBEAFE] text-[#2563EB] text-[12px] font-semibold transition-colors">${escapeHtml(tr('common.select', 'Select'))}</button>
                           <button type="button" data-edit-mis="${item.id}" class="h-8 px-2.5 rounded-[6px] bg-[#F8FAFC] hover:bg-[#E2E8F0] border border-[#E2E8F0] text-[#1E293B] text-[12px] font-semibold transition-colors">${escapeHtml(tr('common.edit', 'Edit'))}</button>
                           <button type="button" data-cancel-mis="${item.id}" class="h-8 px-2.5 rounded-[6px] bg-[#FEF2F2] hover:bg-[#FEE2E2] text-[#DC2626] text-[12px] font-semibold transition-colors">${escapeHtml(tr('common.delete', 'Delete'))}</button>`
                        : '';
                    return `<div class="p-3.5 rounded-[8px] border ${isSelected ? 'border-[#2563EB] bg-[#EFF6FF]/40' : 'border-[#E2E8F0] bg-white'} flex flex-wrap items-center justify-between gap-3">
                        <div class="min-w-0">
                            <div class="flex items-center gap-2 flex-wrap">
                                <span class="font-mono text-[13px] font-semibold text-[#1E293B]">${escapeHtml(item.id)}</span>
                                <span class="px-2 py-0.5 rounded-[6px] border text-[12px] font-medium ${statusCls}">${escapeHtml(trStatus(item.status))}</span>
                                <span class="text-[14px] font-medium text-[#1E293B]">${escapeHtml(item.title)}</span>
                            </div>
                            <p class="text-[12px] text-[#64748B] mt-1">${escapeHtml(item.destinationName)} (${item.lat.toFixed(4)}, ${item.lng.toFixed(4)}) · ${escapeHtml(item.payloadName)}</p>
                        </div>
                        <div class="flex items-center gap-1.5">${pendingActions}</div>
                    </div>`;
                })
                .join('');
        }

        const logEl = document.getElementById('mission-log-list');
        if (!snap.logs.length) {
            logEl.innerHTML = `<div class="py-4 px-3 rounded-[8px] bg-[#F8FAFC] border border-[#E2E8F0] text-center text-[13px] text-[#64748B]">${escapeHtml(tr('mis.noLogs', 'No mission events recorded.'))}</div>`;
        } else {
            logEl.innerHTML = snap.logs
                .map(
                    (l) => `<div class="flex items-start gap-2.5 px-3 py-2 rounded-[8px] bg-[#F8FAFC] border border-[#E2E8F0] text-[13px]">
                        <span class="font-mono text-[12px] text-[#64748B] shrink-0">${escapeHtml(formatLocalTime(l.timestampIso || l.time))}</span>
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
