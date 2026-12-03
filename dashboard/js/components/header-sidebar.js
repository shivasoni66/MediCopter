/**
 * Shared Header, Sidebar & Connection Chrome Component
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
        const { t, translateStatus } = global.MedicopterUIHelpers;
        const titleEl = document.getElementById('hdr-drone-title');
        const idEl = document.getElementById('hdr-drone-id');
        if (titleEl) titleEl.textContent = (snap.settings && snap.settings.droneName) || 'MEDICOPTER';
        if (idEl) idEl.textContent = (snap.settings && snap.settings.droneId) || 'MEDICOPTER-01';

        const connBadge = document.getElementById('hdr-conn-badge');
        const connText = document.getElementById('hdr-conn-text');
        if (connBadge && connText) {
            const dotEl = connBadge.querySelector('span:first-child');
            if (snap.connectionState === 'connected_valid') {
                connBadge.className = 'mc-pill mc-pill-success';
                if (dotEl) dotEl.className = 'w-2 h-2 rounded-full bg-[#16A34A] shrink-0';
                connText.textContent = t('status.liveHardware', {}, 'Live Hardware');
            } else if (snap.connectionState === 'stale') {
                connBadge.className = 'mc-pill mc-pill-warning';
                if (dotEl) dotEl.className = 'w-2 h-2 rounded-full bg-[#D97706] shrink-0';
                connText.textContent = t('status.stale', {}, 'Stale');
            } else if (
                snap.connectionState === 'connecting' ||
                snap.connectionState === 'ws_connected_no_telemetry' ||
                snap.connectionState === 'reconnecting'
            ) {
                connBadge.className = 'mc-pill mc-pill-warning';
                if (dotEl) dotEl.className = 'w-2 h-2 rounded-full bg-[#D97706] shrink-0';
                connText.textContent = t('status.waitingTelemetry', {}, 'Waiting for Telemetry');
            } else {
                connBadge.className = 'mc-pill mc-pill-danger';
                if (dotEl) dotEl.className = 'w-2 h-2 rounded-full bg-[#DC2626] shrink-0';
                connText.textContent = translateStatus('Offline') || 'Offline';
            }
        }

        const badge = document.getElementById('alerts-badge');
        const sideBadge = document.getElementById('sidebar-alerts-badge');
        const unread = Number(snap.unreadAlerts) || 0;
        if (badge) {
            badge.textContent = unread;
            badge.classList.toggle('hidden', unread <= 0);
        }
        if (sideBadge) {
            sideBadge.textContent = unread;
            sideBadge.classList.toggle('hidden', unread <= 0);
        }

        const authBanner = document.getElementById('auth-required-banner');
        const authBannerText = document.getElementById('auth-required-banner-text');
        if (authBanner) {
            const showAuth = Boolean(snap.operatorAuthRequired && !snap.backendConnected);
            authBanner.classList.toggle('hidden', !showAuth);
            if (showAuth && authBannerText) {
                authBannerText.textContent = t(
                    'auth.banner',
                    {},
                    'Sign in on the Settings page to view live hardware telemetry and saved records.'
                );
            }
        }

        if (global.MedicopterI18n && typeof global.MedicopterI18n.getProfilePrefs === 'function') {
            const prefs = global.MedicopterI18n.getProfilePrefs();
            const avatarEl = document.getElementById('profile-avatar-initials');
            const nameEl = document.getElementById('profile-display-name');
            const roleEl = document.getElementById('profile-display-role');
            if (avatarEl) avatarEl.textContent = prefs.initials;
            if (nameEl) nameEl.textContent = prefs.displayName;
            if (roleEl) roleEl.textContent = prefs.roleTitle;
        }
    }

    global.MedicopterChrome = {
        toggleSidebar,
        renderHeaderAndChrome
    };
})(window);
