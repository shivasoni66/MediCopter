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

    function tr(key, fallback, vars) {
        const i18n = global.MedicopterI18n;
        if (i18n && typeof i18n.t === 'function') return i18n.t(key, fallback, vars);
        let s = typeof fallback === 'string' ? fallback : key;
        if (vars && typeof s === 'string') {
            s = s.replace(/\{\{(\w+)\}\}/g, (_, k) => (vars[k] !== undefined && vars[k] !== null ? String(vars[k]) : ''));
        }
        return s;
    }

    function renderHeaderAndChrome(snap) {
        document.getElementById('hdr-drone-title').textContent = snap.settings.droneName || 'MEDICOPTER';
        document.getElementById('hdr-drone-id').textContent = snap.settings.droneId || 'MEDICOPTER-01';

        const connBadge = document.getElementById('hdr-conn-badge');
        const connText = document.getElementById('hdr-conn-text');
        if (snap.connectionState === 'connected_valid') {
            connBadge.className = 'inline-flex items-center gap-2 h-8 px-3 rounded-[8px] bg-[#F0FDF4] border border-[#BBF7D0] text-[#16A34A] text-[12px] font-semibold whitespace-nowrap';
            connText.textContent = tr('hdr.conn.live', 'Live telemetry received');
        } else if (snap.connectionState === 'stale') {
            connBadge.className = 'inline-flex items-center gap-2 h-8 px-3 rounded-[8px] bg-[#FFFBEB] border border-[#FDE68A] text-[#D97706] text-[12px] font-semibold whitespace-nowrap';
            connText.textContent = tr('hdr.conn.waiting', 'Waiting for hardware data');
        } else if (
            snap.connectionState === 'connecting' ||
            snap.connectionState === 'ws_connected_no_telemetry' ||
            snap.connectionState === 'reconnecting'
        ) {
            connBadge.className = 'inline-flex items-center gap-2 h-8 px-3 rounded-[8px] bg-[#FFFBEB] border border-[#FDE68A] text-[#D97706] text-[12px] font-semibold whitespace-nowrap';
            connText.textContent = tr('hdr.conn.waiting', 'Waiting for hardware data');
        } else {
            connBadge.className = 'inline-flex items-center gap-2 h-8 px-3 rounded-[8px] bg-[#FEF2F2] border border-[#FECACA] text-[#DC2626] text-[12px] font-semibold whitespace-nowrap';
            connText.textContent = tr('hdr.conn.disconnected', 'Device disconnected');
        }

        const gpsEl = document.getElementById('hdr-gps-text');
        if (gpsEl) {
            const i18n = global.MedicopterI18n;
            const fixDisp = i18n ? i18n.translateStatus(snap.gpsFix || 'GPS') : (snap.gpsFix || 'GPS');
            gpsEl.textContent = snap.isLiveGps && typeof snap.satellites === 'number'
                ? tr('hdr.gps.fixSats', '{{fix}} ({{sats}} sats)', { fix: fixDisp, sats: snap.satellites })
                : typeof snap.satellites === 'number' && snap.gpsFix && snap.gpsFix !== 'No Fix' && snap.gpsFix !== 'Stale'
                    ? tr('hdr.gps.fixSats', '{{fix}} ({{sats}} sats)', { fix: fixDisp, sats: snap.satellites })
                    : tr('hdr.gps.unavailable', 'GPS signal unavailable');
        }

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
                authBannerText.textContent = snap.connectionError || tr(
                    'hdr.authRequiredDefault',
                    'Operator authentication is required by the backend to stream live Socket.IO telemetry. Sign in under Settings with your OPERATOR_TOKEN.'
                );
            }
        }
    }

    global.MedicopterChrome = {
        toggleSidebar,
        renderHeaderAndChrome
    };
})(window);
