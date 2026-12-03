/**
 * Shared Header, Sidebar & Cloud Backend / Device Connection Chrome Component
 */
(function (global) {
    'use strict';

    function toggleSidebar(open) {
        const sidebar = document.getElementById('sidebar');
        const backdrop = document.getElementById('sidebar-backdrop');
        if (!sidebar || !backdrop) return;
        sidebar.classList.toggle('-translate-x-full', !open);
        backdrop.classList.toggle('hidden', !open);
    }

    function renderHeaderAndChrome(snap) {
        const { formatLocalTime } = global.MedicopterUIHelpers;
        const pktLocalTime = formatLocalTime(snap.lastPacketAt, snap.lastPacketTimeStr || 'N/A');
        document.getElementById('hdr-drone-title').textContent = snap.settings.droneName || 'MEDICOPTER';
        document.getElementById('hdr-drone-id').textContent = snap.settings.droneId || 'MEDICOPTER-01';
        document.getElementById('sidebar-rate').textContent =
            `Packets Rx: ${snap.packetCount ?? 0} · ${pktLocalTime}`;

        // Connection Badges: LIVE HARDWARE (#16A34A), STALE DATA (#D97706), CONNECTING (#D97706), DISCONNECTED (#DC2626)
        const connBadge = document.getElementById('hdr-conn-badge');
        const connText = document.getElementById('hdr-conn-text');
        if (snap.connectionState === 'connected_valid') {
            connBadge.className = 'inline-flex items-center gap-2 h-8 px-3 rounded-[8px] bg-[#F0FDF4] border border-[#BBF7D0] text-[#16A34A] text-[12px] font-semibold whitespace-nowrap';
            connText.textContent = 'LIVE HARDWARE';
        } else if (snap.connectionState === 'stale') {
            connBadge.className = 'inline-flex items-center gap-2 h-8 px-3 rounded-[8px] bg-[#FFFBEB] border border-[#FDE68A] text-[#D97706] text-[12px] font-semibold whitespace-nowrap';
            connText.textContent = 'STALE DATA';
        } else if (
            snap.connectionState === 'connecting' ||
            snap.connectionState === 'ws_connected_no_telemetry' ||
            snap.connectionState === 'reconnecting'
        ) {
            connBadge.className = 'inline-flex items-center gap-2 h-8 px-3 rounded-[8px] bg-[#FFFBEB] border border-[#FDE68A] text-[#D97706] text-[12px] font-semibold whitespace-nowrap';
            connText.textContent = 'CONNECTING';
        } else {
            connBadge.className = 'inline-flex items-center gap-2 h-8 px-3 rounded-[8px] bg-[#FEF2F2] border border-[#FECACA] text-[#DC2626] text-[12px] font-semibold whitespace-nowrap';
            connText.textContent = 'DISCONNECTED';
        }

        const hwMeta = document.getElementById('hdr-hw-meta');
        if (hwMeta) {
            const sioTxt = snap.socketStatusLabel || 'DISCONNECTED';
            const devTxt = snap.deviceConnectionStatus || 'Disconnected';
            const rssiTxt = typeof snap.wifiRssiDbm === 'number' ? `${snap.wifiRssiDbm} dBm` : 'N/A';
            hwMeta.textContent = `SIO:${sioTxt} · Dev:${devTxt} · RSSI:${rssiTxt} · ${pktLocalTime}`;
        }

        document.getElementById('hdr-gps-text').textContent =
            typeof snap.satellites === 'number'
                ? `${snap.gpsFix || 'No Fix'} (${snap.satellites} sats)`
                : `GPS: ${snap.gpsFix || 'No Fix'}`;

        const badge = document.getElementById('alerts-badge');
        const sideBadge = document.getElementById('sidebar-alerts-badge');
        if (snap.unreadAlerts > 0) {
            badge.textContent = snap.unreadAlerts;
            badge.classList.remove('hidden');
            if (sideBadge) {
                sideBadge.textContent = snap.unreadAlerts;
                sideBadge.classList.remove('hidden');
            }
        } else {
            badge.classList.add('hidden');
            if (sideBadge) sideBadge.classList.add('hidden');
        }

        const authBanner = document.getElementById('auth-required-banner');
        const authBannerText = document.getElementById('auth-required-banner-text');
        if (authBanner) {
            const showAuth = Boolean(snap.operatorAuthRequired && !snap.backendConnected);
            authBanner.classList.toggle('hidden', !showAuth);
            if (showAuth && authBannerText) {
                authBannerText.textContent = snap.connectionError || 'Operator authentication required to connect live telemetry stream. Open Settings and sign in with your OPERATOR_TOKEN.';
            }
        }
    }

    global.MedicopterChrome = {
        toggleSidebar,
        renderHeaderAndChrome
    };
})(window);
