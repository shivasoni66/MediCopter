/**
 * Page 8: Settings Form Sync, Geofence Controls & System Connection Diagnostics
 */
(function (global) {
    'use strict';

    function syncSettingsForm(s) {
        document.getElementById('set-drone-name').value = s.droneName;
        document.getElementById('set-drone-id').value = s.droneId;
        const cellsEl = document.getElementById('set-battery-cells');
        if (cellsEl) cellsEl.value = s.batteryCellCount ? String(s.batteryCellCount) : '';
        document.getElementById('set-api-url').value = s.apiBaseUrl || '';
        document.getElementById('set-ws-url').value = s.socketUrl || '';
        document.getElementById('set-home-name').value = s.homeName || '';
        document.getElementById('set-home-lat').value = typeof s.homeLat === 'number' ? s.homeLat : '';
        document.getElementById('set-home-lng').value = typeof s.homeLng === 'number' ? s.homeLng : '';
        document.getElementById('set-geofence-m').value = typeof s.geofenceRadiusM === 'number' ? s.geofenceRadiusM : '';
        document.getElementById('set-units').value = s.units;
        document.getElementById('set-map-layer').value = s.mapDefaultLayer;
        document.getElementById('set-follow-default').checked = Boolean(s.followDroneDefault);
        document.getElementById('set-notify-batt').checked = Boolean(s.notifyLowBattery);
        document.getElementById('set-notify-stale').checked = Boolean(s.notifyStale);
        document.getElementById('set-refresh-ms').value = s.refreshMs;

        const profLayerSel = document.getElementById('prof-map-layer-select');
        if (profLayerSel) profLayerSel.value = s.mapDefaultLayer || 'satellite';
    }

    function renderSettingsDiagnostics(snap) {
        const { t } = global.MedicopterUIHelpers;
        const wsEl = document.getElementById('diag-ws-state');
        if (!wsEl) return;
        const sioLabel = snap.socketStatusLabel || 'DISCONNECTED';
        const hostLabel = snap.backendHost || 'Not Configured';
        wsEl.textContent = `${sioLabel} (${hostLabel})`;

        const devLabel = snap.deviceConnectionStatus || 'Disconnected';
        document.getElementById('diag-esp32-ip').textContent = `${snap.settings.droneId || 'MEDICOPTER-01'}: ${devLabel} (WS:${snap.wsStatusLabel || 'CLOSED'})`;
        document.getElementById('diag-wifi-rssi').textContent =
            typeof snap.wifiRssiDbm === 'number' ? `${snap.wifiRssiDbm} dBm` : 'N/A';
        document.getElementById('diag-last-rx').textContent =
            `${snap.lastPacketTimeStr || 'N/A'} (${snap.packetCount ?? 0} pkts)`;
        document.getElementById('diag-source').textContent = snap.source || 'N/A';

        const db = snap.databaseStatus || { status: 'unconfigured' };
        let errTxt = snap.connectionError;
        if (!errTxt) {
            errTxt = db.connected
                ? 'MongoDB: connected'
                : `DB: ${db.status || 'unavailable'}${db.error ? ' (' + db.error + ')' : ''}`;
        }
        document.getElementById('diag-error').textContent = errTxt;

        const opStatusEl = document.getElementById('operator-auth-status');
        if (opStatusEl) {
            if (snap.operatorAuthenticated) {
                opStatusEl.textContent = t('settings.signedInBadge', {}, 'Session Active');
                opStatusEl.className = 'text-[12px] font-semibold text-[#16A34A]';
            } else if (snap.operatorAuthRequired) {
                opStatusEl.textContent = `${t('settings.signedOutBadge', {}, 'Sign-in required')} (401)`;
                opStatusEl.className = 'text-[12px] font-semibold text-[#D97706]';
            } else {
                opStatusEl.textContent = t('settings.signedOutBadge', {}, 'Not Signed In');
                opStatusEl.className = 'text-[12px] font-medium text-[#64748B]';
            }
        }

        const useDroneHomeBtn = document.getElementById('btn-use-drone-home');
        if (useDroneHomeBtn) {
            useDroneHomeBtn.disabled = !Boolean(snap.isLiveGps || snap.lastKnownCoord);
        }
    }

    global.MedicopterPages = global.MedicopterPages || {};
    global.MedicopterPages.syncSettingsForm = syncSettingsForm;
    global.MedicopterPages.renderSettingsDiagnostics = renderSettingsDiagnostics;
})(window);
