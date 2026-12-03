/**
 * Page 3: Drone Telemetry Renderer (Validated Hardware Metrics & Trends)
 */
(function (global) {
    'use strict';

    function renderTelemetryPage(snap) {
        const { formatLocalTime, fmtAlt, fmtSpeed, renderSvgChart, t, translateStatus } = global.MedicopterUIHelpers;
        const u = snap.settings.units;

        const btnMetric = document.getElementById('btn-tel-metric');
        const btnImp = document.getElementById('btn-tel-imperial');
        if (btnMetric && btnImp) {
            btnMetric.className = u === 'metric'
                ? 'h-8 px-3 rounded-[6px] text-[12px] font-semibold bg-white text-[#1E293B] border border-[#E2E8F0]'
                : 'h-8 px-3 rounded-[6px] text-[12px] font-medium text-[#64748B]';
            btnImp.className = u === 'imperial'
                ? 'h-8 px-3 rounded-[6px] text-[12px] font-semibold bg-white text-[#1E293B] border border-[#E2E8F0]'
                : 'h-8 px-3 rounded-[6px] text-[12px] font-medium text-[#64748B]';
        }

        document.getElementById('tel-agl').textContent = fmtAlt(snap.agl, u);
        document.getElementById('tel-msl').textContent = fmtAlt(snap.altitude, u);
        document.getElementById('tel-gspd').textContent = fmtSpeed(snap.groundSpeed, u);
        document.getElementById('tel-vspd').textContent =
            typeof snap.verticalSpeed === 'number' && Number.isFinite(snap.verticalSpeed)
                ? `${snap.verticalSpeed > 0 ? '+' : ''}${fmtSpeed(snap.verticalSpeed, u)}`
                : 'N/A';
        document.getElementById('tel-hdg').textContent =
            typeof snap.heading === 'number' ? `${Math.round(snap.heading)}° ${snap.headingCompass || ''}`.trim() : 'N/A';
        document.getElementById('tel-roll').textContent =
            typeof snap.roll === 'number' && Number.isFinite(snap.roll) ? `${snap.roll.toFixed(1)}°` : 'N/A';
        document.getElementById('tel-pitch').textContent =
            typeof snap.pitch === 'number' && Number.isFinite(snap.pitch) ? `${snap.pitch.toFixed(1)}°` : 'N/A';
        document.getElementById('tel-yaw').textContent =
            typeof snap.yaw === 'number' && Number.isFinite(snap.yaw) ? `${Math.round(snap.yaw)}°` : 'N/A';
        document.getElementById('tel-mode').textContent = snap.hasHeartbeat && !snap.isStale
            ? `${snap.flightMode} · ${translateStatus(snap.flightStageLabel)}`
            : 'N/A';

        const altSrcBox = document.getElementById('tel-alt-sources');
        if (altSrcBox) {
            altSrcBox.textContent = snap.altitude !== null || snap.agl !== null
                ? t('tel.altSummaryLive', { msl: fmtAlt(snap.altitude, u), agl: fmtAlt(snap.agl, u) })
                : t('tel.altSummaryWait');
        }

        const battBadge = document.getElementById('tel-batt-status-badge');
        if (battBadge) {
            if (snap.voltageStatus === 'valid') {
                battBadge.className = 'mc-pill mc-pill-success';
                battBadge.textContent = t('kpi.battVerified', {}, 'Verified');
            } else if (snap.voltageStatus === 'unverified') {
                battBadge.className = 'mc-pill mc-pill-warning';
                battBadge.textContent = t('status.unverified', {}, 'Unverified');
            } else if (snap.voltageStatus === 'invalid') {
                battBadge.className = 'mc-pill mc-pill-danger';
                battBadge.textContent = t('status.invalid', {}, 'Invalid');
            } else {
                battBadge.className = 'mc-pill mc-pill-neutral';
                battBadge.textContent = t('status.unavailable', {}, 'Unavailable');
            }
        }

        document.getElementById('tel-batt-pct').textContent =
            typeof snap.batteryPct === 'number' ? `${snap.batteryPct}%` : 'N/A';

        const voltTime = formatLocalTime(snap.lastBattVoltAt, snap.battVoltTimeStr || 'N/A');
        const voltEl = document.getElementById('tel-batt-volt');
        if (snap.voltageStatus === 'valid' && typeof snap.voltage === 'number') {
            voltEl.textContent = `${snap.voltage.toFixed(1)} V (${voltTime})`;
            voltEl.className = 'mc-mono-num text-[14px] font-semibold text-[#16A34A] text-right';
        } else if (snap.voltageStatus === 'unverified' && typeof snap.voltage === 'number') {
            voltEl.textContent = `${snap.voltage.toFixed(1)} V · ${t('status.unverified', {}, 'Unverified')}`;
            voltEl.className = 'mc-mono-num text-[14px] font-semibold text-[#D97706] text-right';
        } else if (snap.voltageStatus === 'invalid') {
            voltEl.textContent = `${t('status.invalid', {}, 'Invalid')} (${snap.voltageRawRejected ?? 'Low'} V)`;
            voltEl.className = 'mc-mono-num text-[14px] font-semibold text-[#DC2626] text-right';
        } else {
            voltEl.textContent = 'N/A';
            voltEl.className = 'mc-mono-num text-[14px] text-[#64748B] text-right';
        }

        document.getElementById('tel-batt-amps').textContent =
            typeof snap.currentAmps === 'number' ? `${snap.currentAmps.toFixed(1)} A` : 'N/A';
        document.getElementById('tel-batt-mah').textContent =
            typeof snap.remainingCapacityMah === 'number' ? `${snap.remainingCapacityMah.toLocaleString()} mAh` : 'N/A';
        document.getElementById('tel-batt-eta').textContent =
            typeof snap.estMinutes === 'number' ? `~${snap.estMinutes} min` : 'N/A';

        const motorsEl = document.getElementById('tel-motors-grid');
        if (Array.isArray(snap.rpm)) {
            motorsEl.innerHTML = snap.rpm
                .map((val, i) => {
                    const pct = Math.min(100, Math.round((val / 6000) * 100));
                    return `<div class="p-3 mc-subtile">
                        <div class="flex justify-between text-[13px] mb-2">
                            <span class="font-medium" style="color: var(--text-muted)">Motor ${i + 1}</span>
                            <span class="mc-mono-num font-semibold" style="color: var(--text-primary)">${val.toLocaleString()} RPM</span>
                        </div>
                        <div class="w-full h-2 rounded-full overflow-hidden" style="background-color: var(--border-subtle)">
                            <div class="bg-[#16A34A] h-full transition-all duration-300" style="width:${pct}%"></div>
                        </div>
                    </div>`;
                })
                .join('');
        } else {
            const naMsg = translateStatus('Unavailable');
            motorsEl.innerHTML = [1, 2, 3, 4]
                .map(
                    (n) => `<div class="p-3 mc-subtile flex justify-between items-center gap-2 text-[12px]">
                        <span class="font-medium shrink-0" style="color: var(--text-muted)">Motor ${n}</span>
                        <span class="text-right truncate" style="color: var(--text-muted)">${naMsg}</span>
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
        renderSvgChart('chart-alt', altChartVals, '#2563EB', 'rgba(37,99,235,0.12)', 0, u === 'imperial' ? ' ft' : ' m');
        renderSvgChart('chart-spd', spdChartVals, '#16A34A', 'rgba(22,163,74,0.12)', 0, u === 'imperial' ? ' mph' : ' m/s');
        renderSvgChart('chart-volt', snap.voltageHistory, '#D97706', 'rgba(217,119,6,0.12)', null, ' V');
    }

    global.MedicopterPages = global.MedicopterPages || {};
    global.MedicopterPages.renderTelemetryPage = renderTelemetryPage;
})(window);
