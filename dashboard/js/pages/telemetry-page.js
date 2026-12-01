/**
 * Page 3: Drone Telemetry Renderer (Validated Hardware Metrics & Independent Source Timestamps)
 */
(function (global) {
    'use strict';

    function renderTelemetryPage(snap) {
        const { fmtAlt, fmtSpeed, renderSvgChart } = global.MedicopterUIHelpers;
        const u = snap.settings.units;

        document.getElementById('tel-agl').textContent = fmtAlt(snap.agl, u);
        document.getElementById('tel-msl').textContent = fmtAlt(snap.altitude, u);
        document.getElementById('tel-gspd').textContent = fmtSpeed(snap.groundSpeed, u);
        document.getElementById('tel-vspd').textContent =
            typeof snap.verticalSpeed === 'number' && Number.isFinite(snap.verticalSpeed)
                ? `${snap.verticalSpeed > 0 ? '+' : ''}${snap.verticalSpeed.toFixed(1)} m/s`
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
            ? `${snap.flightMode} · ${snap.flightStageLabel}`
            : 'N/A';

        // Altitude source transparency (distinguish GLOBAL_POSITION_INT vs VFR_HUD vs Baro)
        const altSrcBox = document.getElementById('tel-alt-sources');
        if (altSrcBox && snap.altitudeSources) {
            const as = snap.altitudeSources;
            altSrcBox.textContent =
                `GLOBAL_POSITION_INT.alt: ${fmtAlt(as.globalPosMsl, u)} (${as.globalPosTimeStr}) · relative_alt: ${fmtAlt(as.globalPosRelAgl, u)} · VFR_HUD.alt: ${fmtAlt(as.vfrHudMsl, u)} (${as.vfrHudTimeStr}) · Baro: ${fmtAlt(as.baroMsl, u)}`;
        }

        // Battery Percentage & Voltage rendered independently with accurate source timestamps
        document.getElementById('tel-batt-pct').textContent =
            typeof snap.batteryPct === 'number' ? `${snap.batteryPct}% (${snap.battPctTimeStr})` : 'N/A';

        const voltEl = document.getElementById('tel-batt-volt');
        if (snap.voltageStatus === 'valid' && typeof snap.voltage === 'number') {
            voltEl.textContent = `${snap.voltage.toFixed(1)} V (${snap.battVoltTimeStr})`;
            voltEl.className = 'font-mono text-[18px] text-[#1E293B]';
        } else if (snap.voltageStatus === 'invalid') {
            voltEl.textContent = `Invalid Reading (${snap.voltageRawRejected ?? 'Low'} V · ${snap.battVoltTimeStr})`;
            voltEl.className = 'font-mono text-[14px] font-semibold text-[#DC2626]';
        } else {
            voltEl.textContent = 'N/A';
            voltEl.className = 'font-mono text-[18px] text-[#64748B]';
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
                    return `<div class="p-3 rounded-[8px] bg-[#F8FAFC] border border-[#E2E8F0]">
                        <div class="flex justify-between text-[13px] mb-2">
                            <span class="font-medium text-[#64748B]">Motor ${i + 1}</span>
                            <span class="font-mono font-semibold text-[#1E293B]">${val.toLocaleString()} RPM</span>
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
                    (n) => `<div class="p-3 rounded-[8px] bg-[#F8FAFC] border border-[#E2E8F0] flex justify-between items-center text-[13px]">
                        <span class="font-medium text-[#64748B]">Motor ${n}</span>
                        <span class="font-mono text-[#64748B]">Unavailable (No ESC RPM)</span>
                    </div>`
                )
                .join('');
        }

        renderSvgChart('chart-alt', snap.altHistory, '#2563EB', 'rgba(37,99,235,0.10)', 0, ' m');
        renderSvgChart('chart-spd', snap.speedHistory, '#16A34A', 'rgba(22,163,74,0.10)', 0, ' m/s');
        renderSvgChart('chart-volt', snap.voltageHistory, '#D97706', 'rgba(217,119,6,0.10)', null, ' V');
    }

    global.MedicopterPages = global.MedicopterPages || {};
    global.MedicopterPages.renderTelemetryPage = renderTelemetryPage;
})(window);
