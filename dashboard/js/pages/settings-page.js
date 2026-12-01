/**
 * Page 8: Settings Form Sync & Live Connection Diagnostics (Zero Hardcoded Defaults)
 */
(function (global) {
    'use strict';

    function syncSettingsForm(s) {
        document.getElementById('set-drone-name').value = s.droneName;
        document.getElementById('set-drone-id').value = s.droneId;
        document.getElementById('set-api-url').value = s.apiBaseUrl || '';
        document.getElementById('set-ws-url').value = s.wsEndpoint || '';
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
    }

    function renderSettingsDiagnostics(snap) {
        const wsEl = document.getElementById('diag-ws-state');
        if (!wsEl) return;
        wsEl.textContent = `${snap.wsStatusLabel || 'CLOSED'} (${snap.connectionState || 'disconnected'})`;
        document.getElementById('diag-esp32-ip').textContent = snap.esp32Ip || 'Not Configured';
        document.getElementById('diag-wifi-rssi').textContent =
            typeof snap.wifiRssiDbm === 'number' ? `${snap.wifiRssiDbm} dBm` : 'N/A';
        document.getElementById('diag-last-rx').textContent =
            `${snap.lastPacketTimeStr || 'N/A'} (${snap.packetCount ?? 0} pkts)`;
        document.getElementById('diag-source').textContent = snap.source || 'N/A';
        document.getElementById('diag-error').textContent = snap.connectionError || 'None';
    }

    global.MedicopterPages = global.MedicopterPages || {};
    global.MedicopterPages.syncSettingsForm = syncSettingsForm;
    global.MedicopterPages.renderSettingsDiagnostics = renderSettingsDiagnostics;
})(window);
