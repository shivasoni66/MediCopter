/**
 * Page 1: Dashboard Overview Renderer (Validated Live Telemetry Snapshot)
 */
(function (global) {
    'use strict';

    function renderDashboardPage(snap) {
        const { escapeHtml, formatLocalTime, fmtAlt, fmtSpeed } = global.MedicopterUIHelpers;
        const u = snap.settings.units;

        const armedTxt = snap.armed === true ? 'ARMED' : snap.armed === false ? 'DISARMED' : 'N/A';
        document.getElementById('dash-stage').textContent = snap.flightStageLabel || 'Waiting for Pixhawk';
        document.getElementById('dash-mode').textContent = snap.hasHeartbeat
            ? `${snap.flightMode} · ${armedTxt} · ${snap.backendHost || snap.esp32Ip}`
            : `SIO:${snap.socketStatusLabel || 'DISCONNECTED'} · Dev:${snap.deviceConnectionStatus || 'Disconnected'}`;

        // Battery % and Voltage rendered independently without inventing voltage from %
        document.getElementById('dash-batt-pct').textContent = typeof snap.batteryPct === 'number' ? `${snap.batteryPct}%` : 'N/A';
        const battVoltEl = document.getElementById('dash-batt-volt');
        if (snap.voltageStatus === 'valid' && typeof snap.voltage === 'number') {
            battVoltEl.textContent = `${snap.voltage.toFixed(1)} V · Verified (${snap.voltageSource || 'MAVLink'})`;
            battVoltEl.className = 'text-[12px] font-mono text-[#16A34A]';
        } else if (snap.voltageStatus === 'unverified' && typeof snap.voltage === 'number') {
            battVoltEl.textContent = `${snap.voltage.toFixed(1)} V · Battery State Unverified`;
            battVoltEl.className = 'text-[12px] font-mono font-semibold text-[#D97706]';
        } else if (snap.voltageStatus === 'invalid') {
            battVoltEl.textContent = `Invalid Reading (${snap.voltageRawRejected ?? 'Low'} V)`;
            battVoltEl.className = 'text-[12px] font-mono font-semibold text-[#DC2626]';
        } else {
            battVoltEl.textContent = 'Voltage N/A';
            battVoltEl.className = 'text-[12px] font-mono text-[#64748B]';
        }

        // Canonical Altitude MSL + exact telemetry source label (never mislabel EKF/GPS as barometric)
        document.getElementById('dash-alt').textContent = fmtAlt(snap.altitude, u);
        const altSrcEl = document.getElementById('dash-alt-source');
        if (altSrcEl) {
            altSrcEl.textContent = snap.altitude !== null ? `Source: ${snap.altitudeSource}` : 'No Altitude Telemetry';
        }

        document.getElementById('dash-spd').textContent = fmtSpeed(snap.groundSpeed, u);
        document.getElementById('dash-coords').textContent = snap.isLiveGps
            ? `${snap.lat.toFixed(5)}, ${snap.lng.toFixed(5)}`
            : snap.gpsFix || 'No Fix';

        const satsEl = document.getElementById('dash-sats');
        const q = snap.gpsQuality;
        if (typeof snap.satellites === 'number') {
            const hdopTxt = typeof snap.hdop === 'number' ? ` · HDOP ${snap.hdop.toFixed(2)}` : '';
            satsEl.textContent = `${snap.gpsFix} · ${snap.satellites} sats${hdopTxt} (${q.qualityLabel})`;
            satsEl.className =
                q.qualityLevel === 'good'
                    ? 'text-[12px] text-[#16A34A] font-medium mt-2 whitespace-nowrap truncate'
                    : q.qualityLevel === 'poor' || q.qualityLevel === 'moderate'
                    ? 'text-[12px] text-[#D97706] font-medium mt-2 whitespace-nowrap truncate'
                    : 'text-[12px] text-[#64748B] font-medium mt-2 whitespace-nowrap truncate';
        } else {
            satsEl.textContent = 'Sats: N/A';
            satsEl.className = 'text-[12px] text-[#64748B] font-medium mt-2 whitespace-nowrap';
        }

        const m = snap.activeMission;
        if (m) {
            document.getElementById('dash-mission-code').textContent = `${m.id} · ${m.status}`;
            document.getElementById('dash-mission-dest').textContent = m.destinationName;
            document.getElementById('dash-mission-payload').textContent =
                snap.payloadStatus !== 'Not Reported' ? snap.payloadStatus : m.payloadName;
            const autoBlocker = q.qualityLevel !== 'good'
                ? q.qualityLabel
                : snap.voltageStatus === 'invalid'
                    ? 'Invalid Battery'
                    : snap.voltageStatus === 'unverified'
                        ? 'Battery Unverified'
                        : !snap.hasHeartbeat
                            ? 'No Heartbeat'
                            : 'Check Hardware';
            document.getElementById('dash-mission-progress').textContent = snap.health.telemetry.autonomousReady
                ? 'Telemetry Only (Execution Disabled)'
                : `Blocked (${autoBlocker})`;
            document.getElementById('dash-mission-bar').style.width = '0%';
        } else {
            document.getElementById('dash-mission-code').textContent = 'No active mission';
            document.getElementById('dash-mission-dest').textContent =
                snap.target && snap.target.isTemporary
                    ? `Temp Pin (Not Saved): ${snap.target.name}`
                    : snap.target
                    ? snap.target.name
                    : 'N/A';
            document.getElementById('dash-mission-payload').textContent = snap.payloadStatus || 'Not Reported';
            document.getElementById('dash-mission-progress').textContent = snap.health.telemetry.autonomousReady
                ? 'Telemetry Only (FlySky FS-i6S)'
                : 'Auto Readiness Blocked';
            document.getElementById('dash-mission-bar').style.width = '0%';
        }

        document.getElementById('dash-hw-list').innerHTML = snap.hardwareComponents
            .slice(0, 4)
            .map((c) => {
                const ok = c.status === 'Connected' && !c.warning;
                const neutral = (c.status === 'Not Reported' || c.status === 'Unavailable' || c.status === 'Camera Not Connected') && !c.warning;
                const crit = c.status === 'Invalid' || c.status === 'Disconnected';
                const warn = !crit && (Boolean(c.warning) || c.status === 'Unverified' || c.status === 'Waiting for Data' || c.status === 'Stale' || c.status === 'No Fix');
                const dotCls = ok ? 'bg-[#16A34A]' : neutral ? 'bg-[#64748B]' : warn ? 'bg-[#D97706]' : 'bg-[#DC2626]';
                const txtCls = ok ? 'text-[#16A34A]' : neutral ? 'text-[#64748B]' : warn ? 'text-[#D97706]' : 'text-[#DC2626]';
                const label = c.status === 'Connected' && c.warning ? 'Warning' : c.status;
                return `<div class="flex items-center justify-between py-2 px-3 rounded-[8px] bg-[#F8FAFC] border border-[#E2E8F0] text-[13px]">
                    <span class="font-medium text-[#1E293B] truncate pr-2">${escapeHtml(c.name)}</span>
                    <span class="inline-flex items-center gap-1.5 font-semibold shrink-0 ${txtCls}">
                        <span class="w-1.5 h-1.5 rounded-full ${dotCls}"></span>${escapeHtml(label)}
                    </span>
                </div>`;
            })
            .join('');

        const alertsEl = document.getElementById('dash-alerts-list');
        const activeAlerts = snap.alerts.filter((a) => !a.resolved);
        const resolvedCount = snap.alerts.length - activeAlerts.length;
        if (!activeAlerts.length) {
            const histNote = resolvedCount > 0
                ? `<div class="text-[12px] text-[#64748B] mt-1">${resolvedCount} resolved event${resolvedCount === 1 ? '' : 's'} in Alerts History</div>`
                : '';
            alertsEl.innerHTML = `<div class="py-4 px-3 rounded-[8px] bg-[#F8FAFC] border border-[#E2E8F0] text-[13px] text-[#64748B] text-center">No active alerts.${histNote}</div>`;
        } else {
            alertsEl.innerHTML = activeAlerts
                .slice(0, 3)
                .map((a) => {
                    const dot = a.level === 'critical'
                        ? 'bg-[#DC2626]'
                        : a.level === 'warning'
                        ? 'bg-[#D97706]'
                        : 'bg-[#2563EB]';
                    const timeStr = formatLocalTime(a.createdAt || a.time);
                    return `<div class="flex items-start gap-2.5 py-2 px-3 rounded-[8px] bg-[#F8FAFC] border border-[#E2E8F0] text-[13px]">
                        <span class="w-2 h-2 rounded-full ${dot} mt-1.5 shrink-0"></span>
                        <div class="min-w-0 flex-1">
                            <div class="flex justify-between gap-2">
                                <span class="font-semibold text-[#1E293B] truncate">${escapeHtml(a.title)}</span>
                                <span class="font-mono text-[12px] text-[#64748B] shrink-0">${escapeHtml(timeStr)}</span>
                            </div>
                            <p class="text-[12px] text-[#64748B] truncate mt-0.5">${escapeHtml(a.message)}</p>
                        </div>
                    </div>`;
                })
                .join('');
        }
    }

    global.MedicopterPages = global.MedicopterPages || {};
    global.MedicopterPages.renderDashboardPage = renderDashboardPage;
})(window);
