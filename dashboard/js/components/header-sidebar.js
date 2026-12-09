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

    function renderHeaderAndChrome(snap, opts = {}) {
        document.getElementById('hdr-drone-title').textContent = snap.settings.droneName || 'MEDICOPTER';
        document.getElementById('hdr-drone-id').textContent = snap.settings.droneId || 'MEDICOPTER-01';

        const connBadge = document.getElementById('hdr-conn-badge');
        const connText = document.getElementById('hdr-conn-text');
        if (snap.connectionState === 'connected_valid') {
            connBadge.className = 'mc-btn-compact inline-flex items-center gap-2 h-8 px-3 rounded-[8px] bg-[#F0FDF4] border border-[#BBF7D0] text-[#16A34A] whitespace-nowrap';
            connText.textContent = tr('hdr.conn.live', 'Live telemetry received');
        } else if (snap.connectionState === 'stale') {
            connBadge.className = 'mc-btn-compact inline-flex items-center gap-2 h-8 px-3 rounded-[8px] bg-[#FFFBEB] border border-[#FDE68A] text-[#D97706] whitespace-nowrap';
            connText.textContent = tr('hdr.conn.stale', 'Telemetry stale');
        } else if (snap.connectionState === 'reconnecting') {
            connBadge.className = 'mc-btn-compact inline-flex items-center gap-2 h-8 px-3 rounded-[8px] bg-[#FFFBEB] border border-[#FDE68A] text-[#D97706] whitespace-nowrap';
            connText.textContent = tr('hdr.conn.reconnecting', 'Reconnecting to backend...');
        } else if (snap.connectionState === 'connecting') {
            connBadge.className = 'mc-btn-compact inline-flex items-center gap-2 h-8 px-3 rounded-[8px] bg-[#FFFBEB] border border-[#FDE68A] text-[#D97706] whitespace-nowrap';
            connText.textContent = tr('hdr.conn.connecting', 'Connecting to backend...');
        } else if (snap.connectionState === 'ws_connected_no_telemetry') {
            connBadge.className = 'mc-btn-compact inline-flex items-center gap-2 h-8 px-3 rounded-[8px] bg-[#FFFBEB] border border-[#FDE68A] text-[#D97706] whitespace-nowrap';
            connText.textContent = tr('hdr.conn.waiting', 'Waiting for hardware data');
        } else {
            connBadge.className = 'mc-btn-compact inline-flex items-center gap-2 h-8 px-3 rounded-[8px] bg-[#FEF2F2] border border-[#FECACA] text-[#DC2626] whitespace-nowrap';
            connText.textContent = tr('hdr.conn.disconnected', 'Device disconnected');
        }

        const gpsEl = document.getElementById('hdr-gps-text');
        if (gpsEl) {
            const i18n = global.MedicopterI18n;
            const fixDisp = i18n ? i18n.translateStatus(snap.gpsFix || 'GPS') : (snap.gpsFix || 'GPS');
            gpsEl.textContent = snap.isLiveGps && typeof snap.satellites === 'number'
                ? tr('hdr.gps.fixSats', '{{fix}} ({{sats}} sats)', { fix: fixDisp, sats: snap.satellites })
                : snap.gpsFix === 'Stale' || snap.isGpsStale
                    ? tr('hdr.gps.stale', 'GPS telemetry stale')
                    : typeof snap.satellites === 'number' && snap.gpsFix && snap.gpsFix !== 'No Fix'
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

        const medReqCount = Number(snap.medicineRequestPendingCount || 0);
        ['mc-tab-medreq-badge', 'sidebar-medreq-badge'].forEach((badgeId) => {
            const badgeEl = document.getElementById(badgeId);
            if (!badgeEl) return;
            if (medReqCount > 0) {
                badgeEl.textContent = medReqCount;
                badgeEl.classList.remove('hidden');
            } else {
                badgeEl.classList.add('hidden');
            }
        });

        const opAuthBadge = document.getElementById('hdr-operator-auth-badge');
        const opAuthIcon = document.getElementById('hdr-operator-auth-icon');
        const opAuthText = document.getElementById('hdr-operator-auth-text');
        if (opAuthBadge) {
            const signedIn = Boolean(snap && snap.operatorAuthenticated);
            if (signedIn) {
                opAuthBadge.className = 'mc-btn-compact inline-flex items-center gap-1.5 h-8 px-3 bg-[#F0FDF4] hover:bg-[#DCFCE7] text-[#16A34A] border border-[#BBF7D0] rounded-[8px] transition-colors whitespace-nowrap';
                opAuthBadge.title = tr('hdr.opAuth.signedInTitle', 'Operator session active — click to open Settings');
                if (opAuthIcon) opAuthIcon.textContent = 'verified_user';
                if (opAuthText) opAuthText.textContent = tr('hdr.opAuth.signedIn', 'Operator Signed In');
            } else {
                opAuthBadge.className = 'mc-btn-compact inline-flex items-center gap-1.5 h-8 px-3 bg-[#FFFBEB] hover:bg-[#FEF3C7] text-[#D97706] border border-[#FDE68A] rounded-[8px] transition-colors whitespace-nowrap';
                opAuthBadge.title = tr('hdr.opAuth.signInTitle', 'Open Settings to sign in as operator');
                if (opAuthIcon) opAuthIcon.textContent = 'lock';
                if (opAuthText) opAuthText.textContent = tr('hdr.opAuth.signIn', 'Operator Sign In');
            }
        }
    }

    global.MedicopterChrome = {
        toggleSidebar,
        renderHeaderAndChrome
    };
})(window);
