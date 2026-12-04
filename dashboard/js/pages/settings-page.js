/**
 * Page 8: Settings Form Sync & Backend/Device Connection Diagnostics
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
    }

    function renderSettingsDiagnostics(snap) {
        const { formatLocalTime } = global.MedicopterUIHelpers;
        const i18n = global.MedicopterI18n;
        const tr = i18n ? i18n.t : ((_k, fb, vars) => (fb || _k).replace(/\{\{(\w+)\}\}/g, (_, k) => (vars && vars[k] !== undefined ? vars[k] : '')));
        const trStatus = i18n ? i18n.translateStatus : (v) => v;
        const wsEl = document.getElementById('diag-ws-state');
        if (!wsEl) return;

        const apiUrl = snap.settings && snap.settings.apiBaseUrl ? String(snap.settings.apiBaseUrl).trim() : '';
        const hostLabel = snap.backendHost || tr('common.notConfigured', 'Not Configured');
        const restEl = document.getElementById('diag-rest-state');
        if (restEl) {
            if (!apiUrl) {
                restEl.textContent = tr('common.notConfigured', 'Not Configured');
            } else if (snap.operatorAuthRequired && !snap.backendConnected) {
                restEl.textContent = tr('set.diag.restAuthReq', 'Auth Required ({{host}})', { host: hostLabel });
            } else if (snap.backendConnected) {
                restEl.textContent = tr('set.diag.restConnected', 'Connected ({{host}})', { host: hostLabel });
            } else {
                restEl.textContent = tr('set.diag.restConfigured', 'Configured ({{host}})', { host: hostLabel });
            }
        }

        const sioLabel = snap.socketStatusLabel || 'DISCONNECTED';
        wsEl.textContent = `${sioLabel} (${hostLabel})`;

        const devLabel = trStatus(snap.deviceConnectionStatus || 'Disconnected');
        document.getElementById('diag-esp32-ip').textContent = `${snap.settings.droneId || 'MEDICOPTER-01'}: ${devLabel} (WS:${snap.wsStatusLabel || 'CLOSED'})`;
        document.getElementById('diag-wifi-rssi').textContent =
            typeof snap.wifiRssiDbm === 'number' ? `${snap.wifiRssiDbm} dBm` : 'N/A';

        const pktCountEl = document.getElementById('diag-pkt-count');
        const pktCount = snap.packetCount ?? 0;
        if (pktCountEl) {
            pktCountEl.textContent = tr('set.diag.pktUnit', '{{count}} packets', { count: pktCount });
        }
        const lastRxLocal = formatLocalTime(snap.lastPacketAt, snap.lastPacketTimeStr || tr('set.diag.never', 'Never'));
        document.getElementById('diag-last-rx').textContent = snap.lastPacketAt ? lastRxLocal : tr('set.diag.never', 'Never');
        document.getElementById('diag-source').textContent = snap.source || 'N/A';

        const db = snap.databaseStatus || { status: 'unconfigured' };
        const dbEl = document.getElementById('diag-db-state');
        if (dbEl) {
            dbEl.textContent = db.connected
                ? tr('set.diag.dbConnected', 'MongoDB: connected')
                : `${db.status || tr('common.unavailable', 'unavailable')}${db.error ? ' (' + db.error + ')' : ''}`;
        }

        document.getElementById('diag-error').textContent =
            snap.connectionError || (db.error ? db.error : tr('set.diag.none', 'None'));

        const opStatusEl = document.getElementById('operator-auth-status');
        if (opStatusEl) {
            if (snap.operatorAuthenticated) {
                opStatusEl.textContent = tr('set.auth.signedIn', 'Authenticated (Session active)');
                opStatusEl.className = 'text-[12px] font-semibold text-[#16A34A]';
            } else if (snap.operatorAuthRequired) {
                opStatusEl.textContent = tr('set.auth.required', 'Sign-in required (401)');
                opStatusEl.className = 'text-[12px] font-semibold text-[#D97706]';
            } else {
                opStatusEl.textContent = tr('set.auth.notSignedIn', 'Not signed in');
                opStatusEl.className = 'text-[12px] font-medium text-[#64748B]';
            }
        }
    }

    global.MedicopterPages = global.MedicopterPages || {};
    global.MedicopterPages.syncSettingsForm = syncSettingsForm;
    global.MedicopterPages.renderSettingsDiagnostics = renderSettingsDiagnostics;
})(window);
