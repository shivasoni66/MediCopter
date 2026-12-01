/**
 * Page 5: Hardware Status Renderer (Backend, Device WS & Subsystem Health)
 */
(function (global) {
    'use strict';

    function renderHardwarePage(snap) {
        const { escapeHtml } = global.MedicopterUIHelpers;

        const banner = document.getElementById('hw-mode-banner');
        const wsOpen = snap.wsStatusLabel === 'OPEN';
        const fullyHealthy = snap.backendConnected && wsOpen && snap.telemetryValid && snap.health.telemetry.autonomousReady;
        banner.className = fullyHealthy
            ? 'p-3.5 rounded-[8px] bg-[#F0FDF4] border border-[#BBF7D0] text-[#16A34A] text-[13px] font-medium'
            : snap.connectionState === 'disconnected'
            ? 'p-3.5 rounded-[8px] bg-[#FEF2F2] border border-[#FECACA] text-[#DC2626] text-[13px] font-medium'
            : 'p-3.5 rounded-[8px] bg-[#FFFBEB] border border-[#FDE68A] text-[#D97706] text-[13px] font-medium';

        const dbTxt = snap.databaseStatus ? snap.databaseStatus.status : 'unconfigured';
        const tHealth = snap.health.telemetry;
        banner.textContent =
            `Backend Socket.IO: ${snap.socketStatusLabel || 'DISCONNECTED'} (${snap.backendHost || 'Not Configured'}, DB: ${dbTxt}) · ` +
            `Device ${snap.settings.droneId}: ${snap.deviceConnectionStatus || 'Disconnected'} (${snap.packetCount} pkts, Last: ${snap.lastPacketTimeStr}) · ` +
            `GPS ${tHealth.gpsPositionQuality} | Battery Volt ${tHealth.batteryVoltageStatus === 'valid' ? 'OK' : tHealth.batteryVoltageStatus} | Auto Readiness: ${tHealth.autonomousReady ? 'Ready' : 'Blocked'}`;

        document.getElementById('hw-cards-grid').innerHTML = snap.hardwareComponents
            .map((c) => {
                const isOk = c.status === 'Connected' && !c.warning;
                const isWarn = Boolean(c.warning) || c.status === 'Stale' || c.status === 'Waiting for Data' || c.status === 'No Fix';
                const isNeutral = (c.status === 'Not Reported' || c.status === 'Unavailable') && !c.warning;
                const dotCls = isOk ? 'bg-[#16A34A]' : isNeutral ? 'bg-[#64748B]' : isWarn ? 'bg-[#D97706]' : 'bg-[#DC2626]';
                const badgeCls = isOk
                    ? 'bg-[#F0FDF4] text-[#16A34A] border-[#BBF7D0]'
                    : isNeutral
                    ? 'bg-[#F8FAFC] text-[#64748B] border-[#E2E8F0]'
                    : isWarn
                    ? 'bg-[#FFFBEB] text-[#D97706] border-[#FDE68A]'
                    : 'bg-[#FEF2F2] text-[#DC2626] border-[#FECACA]';
                return `<div class="bg-white border border-[#E2E8F0] rounded-[8px] p-4 flex flex-col justify-between gap-2.5">
                    <div class="flex items-start justify-between gap-2">
                        <h3 class="text-[14px] font-semibold text-[#1E293B] leading-snug">${escapeHtml(c.name)}</h3>
                        <span class="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-[6px] border text-[12px] font-medium shrink-0 ${badgeCls}">
                            <span class="w-1.5 h-1.5 rounded-full ${dotCls}"></span>${escapeHtml(c.status)}
                        </span>
                    </div>
                    <div class="text-[13px] text-[#64748B]">${escapeHtml(c.diagnostic)}</div>
                    ${c.warning ? `<div class="text-[12px] font-medium text-[#D97706] bg-[#FFFBEB] border border-[#FDE68A] rounded-[6px] px-2.5 py-1.5">${escapeHtml(c.warning)}</div>` : ''}
                    <div class="text-[12px] text-[#64748B] font-mono pt-2 border-t border-[#E2E8F0]">Last update: ${escapeHtml(c.lastUpdate)}</div>
                </div>`;
            })
            .join('');
    }

    global.MedicopterPages = global.MedicopterPages || {};
    global.MedicopterPages.renderHardwarePage = renderHardwarePage;
})(window);
