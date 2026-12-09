/**
 * Page 1: Dashboard Overview Renderer (Validated Live Telemetry Snapshot)
 */
(function (global) {
    'use strict';

    function renderDashboardPage(snap) {
        const { escapeHtml, formatLocalTime, fmtAlt, fmtSpeed } = global.MedicopterUIHelpers;
        const i18n = global.MedicopterI18n;
        const tr = i18n ? i18n.t : ((_k, fb, vars) => (fb || _k).replace(/\{\{(\w+)\}\}/g, (_, k) => (vars && vars[k] !== undefined ? vars[k] : '')));
        const trStage = i18n ? i18n.translateFlightStage : (v) => v;
        const trStatus = i18n ? i18n.translateStatus : (v) => v;
        const trHwName = i18n ? i18n.translateHardwareName : (c) => c.name;
        const trQual = i18n ? i18n.translateGpsQuality(snap.gpsQuality, snap) : { label: snap.gpsQuality.qualityLabel, warning: snap.gpsQuality.warning };
        const u = snap.settings.units;

        const armedTxt = snap.armed === true
            ? tr('common.armed', 'Armed')
            : snap.armed === false
                ? tr('common.disarmed', 'Disarmed')
                : 'N/A';
        document.getElementById('dash-stage').textContent = trStage(snap.flightStageLabel) || tr('hdr.conn.waiting', 'Waiting for hardware data');
        document.getElementById('dash-mode').textContent = snap.hasHeartbeat
            ? `${snap.flightMode} · ${armedTxt}`
            : snap.connectionState === 'disconnected'
                ? tr('hdr.conn.disconnected', 'Device disconnected')
                : tr('hdr.conn.waiting', 'Waiting for hardware data');

        // Battery % and Voltage rendered independently without inventing voltage from %
        document.getElementById('dash-batt-pct').textContent = typeof snap.batteryPct === 'number' ? `${snap.batteryPct}%` : 'N/A';
        const battVoltEl = document.getElementById('dash-batt-volt');
        if (snap.voltageStatus === 'valid' && typeof snap.voltage === 'number') {
            battVoltEl.textContent = tr('dash.voltVerified', '{{v}} V · Verified', { v: snap.voltage.toFixed(1) });
            battVoltEl.className = 'mc-supporting-text text-[#16A34A] tabular-nums';
        } else if (snap.voltageStatus === 'unverified' && typeof snap.voltage === 'number') {
            battVoltEl.textContent = tr('dash.voltUnverified', '{{v}} V · Battery State Unverified', { v: snap.voltage.toFixed(1) });
            battVoltEl.className = 'mc-supporting-text mc-status-text text-[#D97706] tabular-nums';
        } else if (snap.voltageStatus === 'invalid') {
            battVoltEl.textContent = tr('dash.voltInvalid', 'Invalid Reading ({{v}} V)', { v: snap.voltageRawRejected ?? tr('common.invalid', 'Low') });
            battVoltEl.className = 'mc-supporting-text mc-status-text text-[#DC2626] tabular-nums';
        } else {
            battVoltEl.textContent = tr('dash.voltUnavailable', 'Voltage unavailable');
            battVoltEl.className = 'mc-supporting-text';
        }

        // Canonical Altitude MSL + simple AGL readout without internal register names
        document.getElementById('dash-alt').textContent = fmtAlt(snap.altitude, u);
        const altSrcEl = document.getElementById('dash-alt-source');
        if (altSrcEl) {
            altSrcEl.textContent = typeof snap.agl === 'number'
                ? tr('dash.altAgl', 'AGL: {{alt}}', { alt: fmtAlt(snap.agl, u) })
                : tr('dash.altUnavailable', 'Altitude unavailable');
        }

        document.getElementById('dash-spd').textContent = fmtSpeed(snap.groundSpeed, u);
        document.getElementById('dash-coords').textContent = snap.isLiveGps
            ? `${snap.lat.toFixed(5)}, ${snap.lng.toFixed(5)}`
            : trStatus(snap.gpsFix || 'No Fix');

        const satsEl = document.getElementById('dash-sats');
        const q = snap.gpsQuality;
        if (typeof snap.satellites === 'number') {
            const hdopTxt = typeof snap.hdop === 'number' ? ` · HDOP ${snap.hdop.toFixed(2)}` : '';
            satsEl.textContent = tr('dash.satsLine', '{{fix}} · {{sats}} sats{{hdop}} ({{quality}})', {
                fix: trStatus(snap.gpsFix || 'No Fix'),
                sats: snap.satellites,
                hdop: hdopTxt,
                quality: trQual.label
            });
            satsEl.className =
                q.qualityLevel === 'good'
                    ? 'mc-caption-label text-[#16A34A] mt-2 tabular-nums'
                    : q.qualityLevel === 'poor' || q.qualityLevel === 'moderate'
                        ? 'mc-caption-label text-[#D97706] mt-2 tabular-nums'
                        : 'mc-caption-label mt-2 tabular-nums';
        } else {
            satsEl.textContent = tr('dash.satsEmpty', 'Sats: N/A');
            satsEl.className = 'mc-caption-label mt-2';
        }

        const m = snap.activeMission;
        if (m) {
            document.getElementById('dash-mission-code').textContent = `${m.id} · ${trStatus(m.status)}`;
            document.getElementById('dash-mission-dest').textContent = m.destinationName;
            document.getElementById('dash-mission-payload').textContent =
                snap.payloadStatus !== 'Not Reported' ? snap.payloadStatus : m.payloadName;
            const autoBlocker = q.qualityLevel !== 'good'
                ? trQual.label
                : snap.voltageStatus === 'invalid'
                    ? tr('dash.blocker.invalidBatt', 'Invalid Battery')
                    : snap.voltageStatus === 'unverified'
                        ? tr('dash.blocker.unverifiedBatt', 'Battery Unverified')
                        : !snap.hasHeartbeat
                            ? tr('dash.blocker.noHeartbeat', 'No Heartbeat')
                            : tr('dash.blocker.checkHw', 'Check Hardware');
            document.getElementById('dash-mission-progress').textContent = snap.health.telemetry.autonomousReady
                ? tr('dash.telemetryOnlyExecDisabled', 'Telemetry Only (Execution Disabled)')
                : tr('dash.blockedReason', 'Blocked ({{reason}})', { reason: autoBlocker });
            document.getElementById('dash-mission-bar').style.width = '0%';
        } else {
            document.getElementById('dash-mission-code').textContent = tr('dash.noActiveMission', 'No active mission');
            document.getElementById('dash-mission-dest').textContent =
                snap.target && snap.target.isTemporary
                    ? tr('map.tempPinLabel', 'Temp Pin (Not Saved): {{name}}', { name: snap.target.name })
                    : snap.target
                        ? snap.target.name
                        : 'N/A';
            document.getElementById('dash-mission-payload').textContent = snap.payloadStatus === 'Not Reported'
                ? tr('common.notReported', 'Not Reported')
                : (snap.payloadStatus || tr('common.notReported', 'Not Reported'));
            document.getElementById('dash-mission-progress').textContent = snap.health.telemetry.autonomousReady
                ? tr('dash.telemetryOnlyFlySky', 'Telemetry Only (FlySky FS-i6S)')
                : tr('dash.autoReadinessBlocked', 'Auto Readiness Blocked');
            document.getElementById('dash-mission-bar').style.width = '0%';
        }

        document.getElementById('dash-hw-list').innerHTML = snap.hardwareComponents
            .slice(0, 4)
            .map((c) => {
                const effStatus = c.id === 'bridge' && snap.operatorAuthRequired && !snap.backendConnected
                    ? 'Status Unavailable'
                    : c.status;
                const ok = (effStatus === 'Connected' || effStatus === 'Active') && !c.warning;
                const neutral = (effStatus === 'Not Reported' || effStatus === 'Unavailable' || effStatus === 'Status Unavailable' || effStatus === 'Unknown') && !c.warning;
                const crit = effStatus === 'Invalid' || effStatus === 'Disconnected';
                const warn = !crit && (Boolean(c.warning) || effStatus === 'Unverified' || effStatus === 'Waiting for Data' || effStatus === 'Stale' || effStatus === 'No Fix');
                const dotCls = ok ? 'bg-[#16A34A]' : neutral ? 'bg-[#64748B]' : warn ? 'bg-[#D97706]' : 'bg-[#DC2626]';
                const txtCls = ok ? 'text-[#16A34A]' : neutral ? 'text-[#64748B]' : warn ? 'text-[#D97706]' : 'text-[#DC2626]';
                const label = trStatus(effStatus === 'Connected' && c.warning ? 'Warning' : effStatus);
                return `<div class="mc-body-text flex items-center justify-between py-2 px-3 rounded-[8px] bg-[#F8FAFC] border border-[#E2E8F0]">
                    <span class="font-medium text-[#1E293B] truncate pr-2">${escapeHtml(trHwName(c))}</span>
                    <span class="mc-status-text inline-flex items-center gap-1.5 shrink-0 ${txtCls}">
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
                ? `<div class="mc-supporting-text mt-1">${escapeHtml(resolvedCount === 1 ? tr('dash.resolvedHistorySingle', '1 resolved event in Alerts History') : tr('dash.resolvedHistoryPlural', '{{count}} resolved events in Alerts History', { count: resolvedCount }))}</div>`
                : '';
            alertsEl.innerHTML = `<div class="mc-body-text py-4 px-3 rounded-[8px] bg-[#F8FAFC] border border-[#E2E8F0] text-[#64748B] text-center">${escapeHtml(tr('dash.noActiveAlerts', 'No active alerts.'))}${histNote}</div>`;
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
                    const locAlert = i18n ? i18n.translateAlert(a, snap) : { title: a.title, message: a.message };
                    return `<div class="mc-body-text flex items-start gap-2.5 py-2 px-3 rounded-[8px] bg-[#F8FAFC] border border-[#E2E8F0]">
                        <span class="w-2 h-2 rounded-full ${dot} mt-1.5 shrink-0"></span>
                        <div class="min-w-0 flex-1">
                            <div class="flex justify-between gap-2">
                                <span class="font-semibold text-[#1E293B] leading-snug">${escapeHtml(locAlert.title)}</span>
                                <span class="mc-supporting-text mc-tech-value shrink-0">${escapeHtml(timeStr)}</span>
                            </div>
                            <p class="mc-supporting-text mt-0.5">${escapeHtml(locAlert.message)}</p>
                        </div>
                    </div>`;
                })
                .join('');
        }

        // Medicine Payload Status (6th Overview KPI Card)
        const pl = snap.payload || {};
        const wsOpen = Boolean(snap.health && snap.health.connection && snap.health.connection.wsOpen);
        const hasFormattedTs = Boolean(pl.lastUpdatedAt || (pl.lastUpdatedTimeStr && pl.lastUpdatedTimeStr !== 'N/A'));
        const isStaleState = Boolean(
            pl.isStale ||
            snap.isStale ||
            snap.connectionState === 'stale' ||
            (!wsOpen && hasFormattedTs)
        );
        const sensorConnLive = Boolean(wsOpen && !isStaleState && pl.sensorConnected);
        const sensorValidLive = Boolean(sensorConnLive && pl.sensorValid);

        const statusTextEl = document.getElementById('dash-ir-status-text');
        const descEl = document.getElementById('dash-ir-desc');

        if (sensorValidLive && pl.medicineStatus === 'PRESENT') {
            statusTextEl.textContent = tr('dash.ir.present', 'PRESENT');
            statusTextEl.className = 'mc-kpi-text text-[#16A34A] mt-2';
            if (descEl) descEl.textContent = tr('dash.ir.descPresent', 'Medicine detected');
        } else if (sensorValidLive && pl.medicineStatus === 'ABSENT') {
            statusTextEl.textContent = tr('dash.ir.absent', 'ABSENT');
            statusTextEl.className = 'mc-kpi-text text-[#DC2626] mt-2';
            if (descEl) descEl.textContent = tr('dash.ir.descAbsent', 'Medicine not detected');
        } else if (isStaleState) {
            statusTextEl.textContent = tr('dash.ir.stale', 'STALE');
            statusTextEl.className = 'mc-kpi-text text-[#D97706] mt-2';
            if (descEl) descEl.textContent = tr('dash.ir.descStale', 'Waiting for fresh sensor data');
        } else {
            statusTextEl.textContent = tr('dash.ir.unknown', 'UNKNOWN');
            statusTextEl.className = 'mc-kpi-text text-[#D97706] mt-2';
            if (descEl) descEl.textContent = tr('dash.ir.descUnknown', 'Waiting for valid sensor data');
        }
    }

    global.MedicopterPages = global.MedicopterPages || {};
    global.MedicopterPages.renderDashboardPage = renderDashboardPage;
})(window);
