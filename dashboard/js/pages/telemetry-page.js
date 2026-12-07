/**
 * Page 3: Drone Telemetry Renderer (Validated Hardware Metrics & Independent Source Timestamps)
 */
(function (global) {
    'use strict';

    function renderTelemetryPage(snap) {
        const { formatLocalTime, fmtAlt, fmtSpeed, renderSvgChart, escapeHtml } = global.MedicopterUIHelpers;
        const i18n = global.MedicopterI18n;
        const tr = i18n ? i18n.t : ((_k, fb, vars) => (fb || _k).replace(/\{\{(\w+)\}\}/g, (_, k) => (vars && vars[k] !== undefined ? vars[k] : '')));
        const trStage = i18n ? i18n.translateFlightStage : (v) => v;
        const u = snap.settings.units;

        document.getElementById('tel-agl').textContent = fmtAlt(snap.agl, u);
        document.getElementById('tel-msl').textContent = fmtAlt(snap.altitude, u);
        document.getElementById('tel-gspd').textContent = fmtSpeed(snap.groundSpeed, u);
        document.getElementById('tel-vspd').textContent =
            typeof snap.verticalSpeed === 'number' && Number.isFinite(snap.verticalSpeed)
                ? `${snap.verticalSpeed > 0 ? '+' : ''}${fmtSpeed(snap.verticalSpeed, u)}`
                : 'N/A';
        document.getElementById('tel-hdg').textContent =
            typeof snap.heading === 'number' ? `${snap.heading}° ${snap.headingCompass}` : 'N/A';
        document.getElementById('tel-roll').textContent =
            typeof snap.roll === 'number' && Number.isFinite(snap.roll) ? `${snap.roll.toFixed(1)}°` : 'N/A';
        document.getElementById('tel-pitch').textContent =
            typeof snap.pitch === 'number' && Number.isFinite(snap.pitch) ? `${snap.pitch.toFixed(1)}°` : 'N/A';
        document.getElementById('tel-yaw').textContent =
            typeof snap.yaw === 'number' && Number.isFinite(snap.yaw) ? `${snap.yaw}° ${snap.headingCompass !== 'N/A' && snap.heading === snap.yaw ? snap.headingCompass : ''}`.trim() : 'N/A';
        document.getElementById('tel-mode').textContent = snap.hasHeartbeat && !snap.isStale
            ? `${snap.flightMode} · ${trStage(snap.flightStageLabel)}`
            : 'N/A';

        const altSrcBox = document.getElementById('tel-alt-sources');
        if (altSrcBox) {
            altSrcBox.textContent = snap.altitude !== null || snap.agl !== null
                ? tr('tel.altLine', 'Altitude: {{msl}} MSL · {{agl}} AGL', { msl: fmtAlt(snap.altitude, u), agl: fmtAlt(snap.agl, u) })
                : tr('tel.waitingAlt', 'Waiting for altitude telemetry.');
        }

        const battTime = formatLocalTime(snap.lastBattPctAt, snap.battPctTimeStr || 'N/A');
        const voltTime = formatLocalTime(snap.lastBattVoltAt, snap.battVoltTimeStr || 'N/A');
        document.getElementById('tel-batt-pct').textContent =
            typeof snap.batteryPct === 'number'
                ? `${snap.batteryPct}%${battTime !== 'N/A' ? ` (${battTime})` : ''}`
                : 'N/A';

        const voltEl = document.getElementById('tel-batt-volt');
        if (snap.voltageStatus === 'valid' && typeof snap.voltage === 'number') {
            voltEl.textContent = tr('tel.voltVerified', '{{v}} V · Verified ({{time}})', { v: snap.voltage.toFixed(1), time: voltTime });
            voltEl.className = 'text-[13px] font-semibold text-[#16A34A] text-right leading-snug tabular-nums';
        } else if (snap.voltageStatus === 'unverified' && typeof snap.voltage === 'number') {
            voltEl.textContent = tr('tel.voltUnverified', '{{v}} V · Battery State Unverified ({{time}})', { v: snap.voltage.toFixed(1), time: voltTime });
            voltEl.className = 'text-[13px] font-semibold text-[#D97706] text-right leading-snug tabular-nums';
        } else if (snap.voltageStatus === 'invalid') {
            voltEl.textContent = tr('tel.voltInvalid', 'Invalid Reading ({{v}} V · {{time}})', { v: snap.voltageRawRejected ?? tr('common.invalid', 'Low'), time: voltTime });
            voltEl.className = 'text-[13px] font-semibold text-[#DC2626] text-right leading-snug tabular-nums';
        } else {
            voltEl.textContent = 'N/A';
            voltEl.className = 'font-mono font-semibold text-[18px] text-[#64748B]';
        }

        document.getElementById('tel-batt-amps').textContent =
            typeof snap.currentAmps === 'number'
                ? `${snap.currentAmps.toFixed(1)} A`
                : 'N/A';
        document.getElementById('tel-batt-mah').textContent =
            typeof snap.remainingCapacityMah === 'number' ? `${snap.remainingCapacityMah.toLocaleString()} mAh` : 'N/A';
        document.getElementById('tel-batt-eta').textContent =
            typeof snap.estMinutes === 'number' ? `~${snap.estMinutes} min` : 'N/A';

        const motorsEl = document.getElementById('tel-motors-grid');
        if (Array.isArray(snap.rpm)) {
            motorsEl.innerHTML = snap.rpm
                .map((val, i) => {
                    const validRpm = typeof val === 'number' && Number.isFinite(val);
                    const pct = validRpm ? Math.min(100, Math.round((val / 6000) * 100)) : 0;
                    const rpmStr = validRpm ? `${val.toLocaleString()} RPM` : 'N/A';
                    return `<div class="p-3 rounded-[8px] bg-[#F8FAFC] border border-[#E2E8F0]">
                        <div class="flex justify-between text-[13px] mb-2">
                            <span class="font-medium text-[#64748B]">${escapeHtml(tr('tel.motorLabel', 'Motor {{n}}', { n: i + 1 }))}</span>
                            <span class="font-mono font-semibold text-[#1E293B]">${escapeHtml(rpmStr)}</span>
                        </div>
                        <div class="w-full bg-[#E2E8F0] h-2 rounded-full overflow-hidden">
                            <div class="bg-[#16A34A] h-full transition-all duration-300" style="width:${pct}%"></div>
                        </div>
                    </div>`;
                })
                .join('');
        } else {
            motorsEl.innerHTML = [1, 2, 3, 4]
                .map(
                    (n) => `<div class="p-3 rounded-[8px] bg-[#F8FAFC] border border-[#E2E8F0] flex justify-between items-center gap-2 text-[12px]">
                        <span class="font-medium text-[#64748B] shrink-0">${escapeHtml(tr('tel.motorLabel', 'Motor {{n}}', { n }))}</span>
                        <span class="text-[#64748B] text-right leading-snug">${escapeHtml(tr('tel.rpmNa', 'RPM Not Available — ESC Telemetry Not Connected'))}</span>
                    </div>`
                )
                .join('');
        }

        const altChartVals = u === 'imperial'
            ? snap.altHistory.map((v) => +(v * 3.28084).toFixed(1))
            : snap.altHistory;
        const spdChartVals = u === 'imperial'
            ? snap.speedHistory.map((v) => +(v * 2.23694).toFixed(1))
            : snap.speedHistory;
        renderSvgChart('chart-alt', altChartVals, '#2563EB', 'rgba(37,99,235,0.10)', 0, u === 'imperial' ? ' ft' : ' m');
        renderSvgChart('chart-spd', spdChartVals, '#16A34A', 'rgba(22,163,74,0.10)', 0, u === 'imperial' ? ' mph' : ' m/s');
        renderSvgChart('chart-volt', snap.voltageHistory, '#D97706', 'rgba(217,119,6,0.10)', null, ' V');
    }

    global.MedicopterPages = global.MedicopterPages || {};
    global.MedicopterPages.renderTelemetryPage = renderTelemetryPage;
})(window);
