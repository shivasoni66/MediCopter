/**
 * Page 1: Dashboard Overview Renderer (Validated Live Telemetry Snapshot)
 */
(function (global) {
    'use strict';

    function renderDashboardPage(snap) {
        const { escapeHtml, formatLocalTime, fmtAlt, fmtSpeed, t, translateStatus } = global.MedicopterUIHelpers;
        const u = snap.settings.units;

        const armedTxt = snap.armed === true
            ? t('status.armed', {}, 'Armed')
            : snap.armed === false
                ? t('status.disarmed', {}, 'Disarmed')
                : 'N/A';

        document.getElementById('dash-stage').textContent =
            translateStatus(snap.flightStageLabel || 'Waiting') || 'Waiting';

        document.getElementById('dash-mode').textContent = snap.hasHeartbeat
            ? `${snap.flightMode} · ${armedTxt}`
            : translateStatus(snap.deviceConnectionStatus || 'Offline');

        document.getElementById('dash-batt-pct').textContent =
            typeof snap.batteryPct === 'number' ? `${snap.batteryPct}%` : 'N/A';

        const battVoltEl = document.getElementById('dash-batt-volt');
        if (snap.voltageStatus === 'valid' && typeof snap.voltage === 'number') {
            battVoltEl.textContent = `${snap.voltage.toFixed(1)} V · ${t('kpi.battVerified', {}, 'Verified')}`;
            battVoltEl.className = 'text-[12px] mc-mono-num font-medium text-[#16A34A]';
        } else if (snap.voltageStatus === 'unverified' && typeof snap.voltage === 'number') {
            battVoltEl.textContent = `${snap.voltage.toFixed(1)} V · ${t('status.unverified', {}, 'Unverified')}`;
            battVoltEl.className = 'text-[12px] mc-mono-num font-semibold text-[#D97706]';
        } else if (snap.voltageStatus === 'invalid') {
            battVoltEl.textContent = `${t('status.invalid', {}, 'Invalid')} (${snap.voltageRawRejected ?? 'Low'} V)`;
            battVoltEl.className = 'text-[12px] mc-mono-num font-semibold text-[#DC2626]';
        } else {
            battVoltEl.textContent = t('status.unavailable', {}, 'Unavailable');
            battVoltEl.className = 'text-[12px] text-[#64748B]';
        }

        document.getElementById('dash-alt').textContent = fmtAlt(snap.altitude, u);
        const altSrcEl = document.getElementById('dash-alt-source');
        if (altSrcEl) {
            altSrcEl.textContent = `AGL: ${fmtAlt(snap.agl, u)}`;
        }

        document.getElementById('dash-spd').textContent = fmtSpeed(snap.groundSpeed, u);
        document.getElementById('dash-coords').textContent = snap.isLiveGps
            ? `${snap.lat.toFixed(5)}, ${snap.lng.toFixed(5)}`
            : translateStatus(snap.gpsFix || 'No Fix');

        const satsEl = document.getElementById('dash-sats');
        const q = snap.gpsQuality;
        if (typeof snap.satellites === 'number') {
            const qualTxt = translateStatus(q.qualityLabel);
            satsEl.textContent = `${snap.gpsFix} · ${snap.satellites} sats · ${qualTxt}`;
            satsEl.className =
                q.qualityLevel === 'good'
                    ? 'mc-supporting text-[#16A34A] font-medium truncate'
                    : q.qualityLevel === 'poor' || q.qualityLevel === 'moderate'
                        ? 'mc-supporting text-[#D97706] font-medium truncate'
                        : 'mc-supporting truncate';
        } else {
            satsEl.textContent = translateStatus('No Fix');
            satsEl.className = 'mc-supporting truncate';
        }

        const m = snap.activeMission;
        if (m) {
            document.getElementById('dash-mission-code').textContent = `${m.id} · ${m.status}`;
            document.getElementById('dash-mission-dest').textContent = m.destinationName;
            document.getElementById('dash-mission-payload').textContent =
                snap.payloadStatus !== 'Not Reported' ? snap.payloadStatus : m.payloadName;
            document.getElementById('dash-mission-progress').textContent = snap.health.telemetry.autonomousReady
                ? 'Telemetry Only'
                : 'Readiness Blocked';
            document.getElementById('dash-mission-bar').style.width = '0%';
        } else {
            document.getElementById('dash-mission-code').textContent = t('dash.noActiveMission', {}, 'No active mission');
            document.getElementById('dash-mission-dest').textContent =
                snap.target && snap.target.isTemporary
                    ? snap.target.name
                    : snap.target
                        ? snap.target.name
                        : 'N/A';
            document.getElementById('dash-mission-payload').textContent =
                translateStatus(snap.payloadStatus || 'Not Reported');
            document.getElementById('dash-mission-progress').textContent = 'Telemetry Only';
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
                const rawLabel = c.status === 'Connected' && c.warning ? 'Warning' : c.status;
                const label = translateStatus(rawLabel) || rawLabel;
                return `<div class="flex items-center justify-between py-2 px-3 rounded-[8px] mc-subtile text-[13px] gap-2">
                    <span class="font-medium truncate" style="color: var(--text-primary)">${escapeHtml(c.name)}</span>
                    <span class="inline-flex items-center gap-1.5 font-medium shrink-0 whitespace-nowrap ${txtCls}">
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
                ? `<div class="text-[12px] mt-1" style="color: var(--text-muted)">${resolvedCount} ${t('alerts.statusResolved', {}, 'Resolved')}</div>`
                : '';
            alertsEl.innerHTML = `<div class="py-4 px-3 rounded-[8px] mc-subtile text-[13px] text-center" style="color: var(--text-muted)">${escapeHtml(t('dash.noActiveAlerts', {}, 'No active alerts.'))}${histNote}</div>`;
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
                    return `<div class="flex items-start gap-2.5 py-2 px-3 rounded-[8px] mc-subtile text-[13px]">
                        <span class="w-2 h-2 rounded-full ${dot} mt-1.5 shrink-0"></span>
                        <div class="min-w-0 flex-1">
                            <div class="flex justify-between gap-2">
                                <span class="font-semibold truncate" style="color: var(--text-primary)">${escapeHtml(a.title)}</span>
                                <span class="mc-mono-num text-[12px] shrink-0" style="color: var(--text-muted)">${escapeHtml(timeStr)}</span>
                            </div>
                            <p class="text-[12px] truncate mt-0.5" style="color: var(--text-muted)">${escapeHtml(a.message)}</p>
                        </div>
                    </div>`;
                })
                .join('');
        }
    }

    global.MedicopterPages = global.MedicopterPages || {};
    global.MedicopterPages.renderDashboardPage = renderDashboardPage;
})(window);
