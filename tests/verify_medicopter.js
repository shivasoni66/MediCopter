/**
 * MEDICOPTER Automated Verification Suite (Frontend 8 Pages + Live Backend Integration)
 * Covers:
 * - Syntax & 160 DOM ID checks across dashboard/
 * - Empty / Disconnected states across all 8 pages
 * - Live Bench Audit Matrix: battery cells, invalid 0.1V, Poor GPS (5 sats, HDOP 3.65),
 *   Altitude MSL/source parity, Grounded/Disarmed, 16-point compass (160° -> SSE)
 * - End-to-End Frontend TelemetryService <-> Express/WS/Socket.IO Backend integration
 * - HTTP 200 dashboard asset checks
 */
'use strict';

const fs = require('fs');
const path = require('path');
const http = require('http');
const net = require('net');
const assert = require('assert');
const { EventEmitter } = require('events');
const WebSocket = require(path.resolve(__dirname, '../backend/node_modules/ws'));
const { io: ioClient } = require(path.resolve(__dirname, '../backend/node_modules/socket.io-client'));
const { createBackendApp } = require(path.resolve(__dirname, '../backend/server'));
const fixtures = require('./fixtures/hardware-packets');

const ROOT = path.resolve(__dirname, '..');

function readRepoFile(rel) {
    return fs.readFileSync(path.join(ROOT, rel), 'utf8');
}

function walkJs(dir) {
    let out = [];
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) out = out.concat(walkJs(p));
        else if (p.endsWith('.js')) out.push(p);
    }
    return out;
}

const html = readRepoFile('dashboard/index.html');
const htmlIds = new Set([...html.matchAll(/id="([^"]+)"/g)].map((m) => m[1]));
const jsFiles = walkJs(path.join(ROOT, 'dashboard/js'));

let syntaxOk = 0;
const usedIds = new Set();
for (const f of jsFiles) {
    const code = fs.readFileSync(f, 'utf8');
    new Function(code);
    syntaxOk++;
    for (const m of code.matchAll(/getElementById\(['"]([^'"]+)['"]\)/g)) usedIds.add(m[1]);
}

const inlineScripts = html.match(/<script>([\s\S]*?)<\/script>/g) || [];
let inlineOk = 0;
for (const tag of inlineScripts) {
    const body = tag.replace(/^<script>|<\/script>$/g, '');
    if (body.trim()) {
        new Function(body);
        inlineOk++;
        for (const m of body.matchAll(/getElementById\(['"]([^'"]+)['"]\)/g)) usedIds.add(m[1]);
    }
}

const missingIds = [...usedIds].filter((id) => !htmlIds.has(id) && !id.endsWith('-cur') && !id.endsWith('-svg'));
assert.strictEqual(missingIds.length, 0, `Missing DOM IDs: ${missingIds.join(', ')}`);

const renderSioScriptIdx = html.indexOf('https://medicopter-backend.onrender.com/socket.io/socket.io.js');
const configScriptIdx = html.indexOf('./js/config.js');
const telemetrySvcScriptIdx = html.indexOf('./js/telemetry-service.js');
const appScriptIdx = html.indexOf('./js/app.js');
assert.ok(renderSioScriptIdx > 0, 'Render Socket.IO client script tag must be present in dashboard/index.html');
assert.ok(configScriptIdx > renderSioScriptIdx && configScriptIdx < telemetrySvcScriptIdx, 'config.js must load cleanly between Socket.IO and telemetry-service.js');
assert.ok(!html.includes('cdn.socket.io'), 'Timed-out cdn.socket.io script tag must not be used');
assert.ok(renderSioScriptIdx < telemetrySvcScriptIdx && telemetrySvcScriptIdx < appScriptIdx, 'Socket.IO client must load strictly before telemetry-service.js and app.js');
const logoSvgPath = path.join(ROOT, 'dashboard', 'assets', 'images', 'medicopter-icon.svg');
assert.ok(fs.existsSync(logoSvgPath), 'Expected dashboard/assets/images/medicopter-icon.svg logo file');
assert.ok(fs.readFileSync(logoSvgPath, 'utf8').includes('<svg'), 'medicopter-icon.svg must be valid SVG markup');
assert.ok(html.includes('<link rel="icon" type="image/svg+xml" href="./assets/images/medicopter-icon.svg'), 'Favicon must use medicopter-icon.svg');
assert.ok(html.includes('<img src="./assets/images/medicopter-icon.svg'), 'Top-left sidebar branding must use medicopter-icon.svg');
assert.ok(html.includes('>MEDICOPTER<'), 'Sidebar branding must preserve MEDICOPTER title');
assert.ok(!html.includes('<span class="material-symbols-outlined text-[20px]">emergency</span>'), 'Generic blue emergency sidebar icon must be removed');
console.log(`[PASS] Syntax & DOM check: ${syntaxOk} JS files, ${inlineOk} inline scripts, ${usedIds.size} IDs, 0 missing`);

function createHarness() {
    const elems = {};
    const makeEl = (id) => ({
        id,
        textContent: '',
        innerHTML: '',
        value: '',
        checked: false,
        disabled: false,
        title: '',
        className: '',
        style: {},
        dataset: {},
        classList: {
            _set: new Set(),
            add(...c) { c.forEach((x) => this._set.add(x)); },
            remove(...c) { c.forEach((x) => this._set.delete(x)); },
            toggle(c, force) {
                if (force === undefined) this._set.has(c) ? this._set.delete(c) : this._set.add(c);
                else if (force) this._set.add(c);
                else this._set.delete(c);
            },
            contains(c) { return this._set.has(c); }
        },
        addEventListener() { },
        setAttribute(k, v) { this['attr_' + k] = v; },
        getAttribute(k) { return this['attr_' + k]; },
        querySelectorAll() { return []; },
        querySelector() {
            return {
                setAttribute() { },
                classList: { add() { }, remove() { } },
                textContent: ''
            };
        }
    });
    for (const id of htmlIds) elems[id] = makeEl(id);

    const store = {};
    const sockets = [];
    class FakeSocket extends EventEmitter {
        constructor(url) {
            super();
            this.url = url;
            this.connected = false;
            sockets.push(this);
        }
        open() {
            this.connected = true;
            this.emit('connect');
        }
        disconnect() {
            this.connected = false;
            this.emit('disconnect', 'io client disconnect');
        }
        close() { this.disconnect(); }
        off() { this.removeAllListeners(); }
    }

    global.window = {
        location: { hash: '#/dashboard' },
        addEventListener() { }
    };
    global.document = {
        getElementById(id) { return elems[id] || null; },
        querySelectorAll() { return []; },
        querySelector() { return null; },
        createElement() { return makeEl('tmp'); },
        addEventListener() { }
    };
    global.localStorage = {
        getItem(k) { return Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null; },
        setItem(k, v) { store[k] = String(v); },
        removeItem(k) { delete store[k]; }
    };

    const loadOrder = [
        'dashboard/js/config.js',
        'dashboard/js/telemetry-service.js',
        'dashboard/js/components/ui-helpers.js',
        'dashboard/js/components/header-sidebar.js',
        'dashboard/js/pages/dashboard-page.js',
        'dashboard/js/pages/gps-page.js',
        'dashboard/js/pages/telemetry-page.js',
        'dashboard/js/pages/missions-page.js',
        'dashboard/js/pages/hardware-page.js',
        'dashboard/js/pages/history-page.js',
        'dashboard/js/pages/alerts-page.js',
        'dashboard/js/pages/settings-page.js'
    ];
    for (const rel of loadOrder) {
        (0, eval)(readRepoFile(rel));
    }

    const svc = new global.window.MedicopterTelemetryService({
        socketFactory: (url) => new FakeSocket(url),
        fetch: async () => ({ ok: false, status: 404, json: async () => ({}) })
    });
    const { renderHeaderAndChrome } = global.window.MedicopterChrome;
    const Pages = global.window.MedicopterPages;

    function renderAllPages(snap, service = svc) {
        renderHeaderAndChrome(snap);
        Pages.renderDashboardPage(snap);
        Pages.renderGpsStrip(snap);
        Pages.renderTelemetryPage(snap);
        Pages.renderMissionsPage(snap, service.getStages());
        Pages.renderHardwarePage(snap);
        Pages.renderHistoryPage(snap, { historyFilter: 'all', historySearch: '', selectedFlightId: null });
        Pages.renderAlertsPage(snap, { alertFilter: 'all', selectedAlertId: null });
        Pages.syncSettingsForm(service.getSettings());
        Pages.renderSettingsDiagnostics(snap);
    }

    return { svc, elems, sockets, renderAllPages };
}

(async () => {
    const h = createHarness();
    const { svc, elems, sockets, renderAllPages } = h;

    // 0. Verify missing window.io diagnostic & dynamic late window.io resolution
    const origIo = global.window.io;
    delete global.window.io;
    const noIoSvc = new global.window.MedicopterTelemetryService({
        settings: { apiBaseUrl: 'https://medicopter-backend.onrender.com', socketUrl: 'https://medicopter-backend.onrender.com' },
        fetch: async () => ({ ok: true, status: 200, json: async () => ({ database: { connected: true, status: 'connected' }, devices: [] }) })
    });
    noIoSvc.start();
    const noIoSnap = noIoSvc.getLatestTelemetry();
    assert.strictEqual(noIoSnap.backendConnected, false, 'Backend must not mark connected without window.io');
    assert.strictEqual(noIoSnap.socketStatusLabel, 'DISCONNECTED');
    assert.ok(noIoSnap.connectionError.includes('Socket.IO client library (window.io) not loaded'));
    const noIoTest = await noIoSvc.testConnection('https://medicopter-backend.onrender.com', 'https://medicopter-backend.onrender.com');
    assert.strictEqual(noIoTest.ok, false);
    assert.ok(noIoTest.message.includes('window.io'));
    noIoSvc.stop();
    if (origIo) global.window.io = origIo;

    // 0b. Production defaults on first launch + migration of empty/outdated saved URLs + sync/override
    const freshDefaults = svc.getSettings();
    assert.strictEqual(freshDefaults.apiBaseUrl, 'https://medicopter-backend.onrender.com');
    assert.strictEqual(freshDefaults.socketUrl, 'https://medicopter-backend.onrender.com');
    assert.strictEqual(freshDefaults.droneId, 'MEDICOPTER-01');
    renderAllPages(svc.getLatestTelemetry());
    assert.strictEqual(elems['set-api-url'].value, 'https://medicopter-backend.onrender.com');
    assert.strictEqual(elems['set-ws-url'].value, 'https://medicopter-backend.onrender.com');

    global.localStorage.setItem('medicopter_settings_v6', JSON.stringify({
        apiBaseUrl: '',
        socketUrl: 'ws://192.168.1.44:8765',
        wsEndpoint: 'http://localhost:10000',
        droneId: ''
    }));
    const migratedSvc = new global.window.MedicopterTelemetryService({
        socketFactory: (url) => new FakeSocket(url),
        fetch: async () => ({ ok: false, status: 404, json: async () => ({}) })
    });
    assert.strictEqual(migratedSvc.getSettings().apiBaseUrl, 'https://medicopter-backend.onrender.com');
    assert.strictEqual(migratedSvc.getSettings().socketUrl, 'https://medicopter-backend.onrender.com');
    assert.strictEqual(migratedSvc.getSettings().droneId, 'MEDICOPTER-01');
    migratedSvc.saveSettings({ apiBaseUrl: 'https://custom-ops.example.com', socketUrl: '' });
    assert.strictEqual(migratedSvc.getSettings().socketUrl, 'https://custom-ops.example.com', 'Empty socketUrl must sync to custom API URL');
    migratedSvc.resetSettings();
    assert.strictEqual(migratedSvc.getSettings().apiBaseUrl, 'https://medicopter-backend.onrender.com');
    assert.strictEqual(migratedSvc.getSettings().socketUrl, 'https://medicopter-backend.onrender.com');
    migratedSvc.stop();

    // 1. Disconnected & Empty States across all 8 pages (when Socket.IO is disconnected)
    svc.start();
    const initSock = sockets[sockets.length - 1];
    assert.strictEqual(initSock.url, 'https://medicopter-backend.onrender.com');
    initSock.disconnect();
    let snap = svc.getLatestTelemetry();
    renderAllPages(snap);
    assert.strictEqual(elems['hdr-conn-text'].textContent, 'Device disconnected');
    assert.strictEqual(elems['dash-stage'].textContent, 'Disconnected');
    assert.strictEqual(elems['dash-batt-pct'].textContent, 'N/A');
    assert.ok(elems['mis-list-container'].innerHTML.includes('No missions available.'));
    assert.ok(elems['history-table-body'].innerHTML.includes('No flight records.'));
    assert.ok(elems['alerts-page-list'].innerHTML.includes('No active alerts.'));
    console.log('[PASS] Production defaults, outdated URL migration, Settings sync & disconnected states verified');

    // 2. Backend Socket.IO simulation with direct packets
    svc.saveSettings({ apiBaseUrl: 'https://example-backend.onrender.com', socketUrl: 'https://example-backend.onrender.com' });
    const sock1 = sockets[sockets.length - 1];
    sock1.open();
    sock1.emit('device:status', { deviceId: 'MEDICOPTER-01', wsConnected: true, connectionState: 'ws_connected_no_telemetry' });
    svc.ingestTelemetryPacket(fixtures.esp32WaitingForPixhawk);
    snap = svc.getLatestTelemetry();
    renderAllPages(snap);
    assert.strictEqual(snap.socketStatusLabel, 'CONNECTED');
    assert.strictEqual(snap.hardwareComponents.find((c) => c.id === 'rc').status, 'Unavailable');
    assert.strictEqual(snap.hardwareComponents.find((c) => c.id === 'esc').status, 'Unavailable');

    // Observed Live Bench Packet: DISARMED ALT_HOLD, 99% + 0.1V invalid voltage, 5 sats HDOP 3.65, 160° heading
    svc.ingestTelemetryPacket(fixtures.observedBenchPoorGpsInvalidBatt);
    snap = svc.getLatestTelemetry();
    renderAllPages(snap);
    assert.strictEqual(snap.flightStageLabel, 'Grounded / Disarmed');
    assert.strictEqual(snap.headingCompass, 'SSE');
    assert.strictEqual(snap.voltageStatus, 'invalid');
    assert.strictEqual(snap.gpsQuality.qualityLevel, 'poor');
    assert.strictEqual(elems['dash-alt'].textContent, elems['gps-val-alt'].textContent);
    assert.strictEqual(elems['dash-alt'].textContent, elems['tel-msl'].textContent);
    assert.ok(!elems['dash-alt-source'].textContent.includes('Barometric'));
    console.log('[PASS] Live Bench Audit Matrix rendered identically across Dashboard, GPS & Telemetry pages');

    // BATTERY_STATUS.voltages[] (UINT16_MAX skipped = 15.40V) + 3.01V bench noise rejection + Overwrite protection
    svc.ingestTelemetryPacket({ ...fixtures.observedBenchPoorGpsInvalidBatt, gpsFix: '3D Fix', satellites: 10, hdop: 0.9, voltage: 3.01, voltageValid: true });
    assert.strictEqual(svc.getLatestTelemetry().voltageStatus, 'invalid', 'Frontend must reject 3.01V bench voltage');
    assert.strictEqual(svc.getLatestTelemetry().health.telemetry.batteryReady, false);
    assert.strictEqual(svc.getLatestTelemetry().health.telemetry.autonomousReady, false);

    svc.ingestTelemetryPacket(fixtures.validBattCellsAndImprovedGps);
    assert.strictEqual(svc.getLatestTelemetry().voltage, 15.4);
    assert.strictEqual(svc.getLatestTelemetry().health.telemetry.autonomousReady, true);

    svc.ingestTelemetryPacket(fixtures.uint16MaxAndLowVoltageAttack);
    svc.ingestTelemetryPacket(fixtures.implausibleLowVoltageAfterValid);
    assert.strictEqual(svc.getLatestTelemetry().voltage, 15.4);
    assert.strictEqual(svc.sendCommand('START_MISSION').ok, false);

    // Regression 1: Cross-machine clock skew resilience (-60s server vs local browser)
    const fakeSkewServerNow = Date.now() - 60000;
    svc.applyBackendSnapshot({
        deviceId: 'MEDICOPTER-01',
        wsStatusLabel: 'OPEN',
        connectionState: 'connected_valid',
        telemetryValid: true,
        isStale: false,
        hasHeartbeat: true,
        armed: false,
        flightMode: 'STABILIZE',
        serverTimeMs: fakeSkewServerNow,
        lastPacketAt: fakeSkewServerNow - 120,
        packetAgeMs: 120,
        heartbeatAgeMs: 120,
        gpsFix: '3D Fix',
        satellites: 10,
        hdop: 1.0,
        lat: 23.18305,
        lng: 77.30152,
        altitude: 531.6,
        voltageStatus: 'invalid',
        voltageRawRejected: 2.22,
        batteryPct: 98,
        health: { connection: { status: 'connected_valid', wsOpen: true }, telemetry: { autonomousReady: false } }
    });
    const skewSnap = svc.getLatestTelemetry();
    assert.strictEqual(skewSnap.isStale, false, '60s server clock skew must not trigger false stale state');
    assert.strictEqual(skewSnap.deviceConnectionStatus, 'Connected');
    assert.strictEqual(skewSnap.hasHeartbeat, true);
    assert.strictEqual(skewSnap.telemetryValid, true);
    // Regression 1b: Invalid battery status must render in RED (#DC2626), not Amber
    renderAllPages(skewSnap);
    assert.ok(elems['dash-hw-list'].innerHTML.includes('Invalid') && elems['dash-hw-list'].innerHTML.includes('text-[#DC2626]'), 'Invalid battery must render red on Dashboard');
    assert.ok(elems['hw-cards-grid'].innerHTML.includes('text-[#DC2626] border-[#FECACA]'), 'Invalid battery badge must render red on Hardware Status');

    // Regression 2: wsStatusLabel === CLOSED must NOT force deviceWsOpen = true
    svc.applyBackendSnapshot({
        deviceId: 'MEDICOPTER-01',
        wsStatusLabel: 'CLOSED',
        connectionState: 'disconnected',
        telemetryValid: false,
        isStale: false,
        hasHeartbeat: false,
        serverTimeMs: Date.now(),
        lastPacketAt: Date.now() - 8000,
        packetAgeMs: 8000,
        gpsFix: 'No Fix',
        health: { connection: { status: 'disconnected', wsOpen: false }, telemetry: { autonomousReady: false } }
    });
    const closedSnap = svc.getLatestTelemetry();
    assert.strictEqual(closedSnap.wsStatusLabel, 'CLOSED', 'Closed backend device WS must stay CLOSED');

    // Regression 3: Unauthorized Socket.IO error sets operatorAuthRequired & shows Operator Sign In prompt
    const sockLast = sockets[sockets.length - 1];
    sockLast.emit('connect_error', new Error('Unauthorized: operator authentication required.'));
    const authErrSnap = svc.getLatestTelemetry();
    assert.strictEqual(authErrSnap.operatorAuthRequired, true);
    renderAllPages(authErrSnap);
    assert.strictEqual(elems['hdr-operator-auth-text'].textContent, 'Operator Sign In');

    // Regression 4: logoutOperator immediately flips connectionState to disconnected (no stale LIVE badge)
    svc.deviceWsOpen = true;
    svc.connectionState = 'connected_valid';
    svc.logoutOperator();
    assert.strictEqual(svc.getLatestTelemetry().connectionState, 'disconnected');
    assert.strictEqual(svc.getLatestTelemetry().wsStatusLabel, 'CLOSED');

    svc.stop();
    console.log('[PASS] BATTERY_STATUS, 3.01V rejection, clock-skew immunity, CLOSED state, auth banner, red invalid badge, logout & lock verified');

    // 2b. Full Audit Checks: 7.3V+99% unverified battery, DGPS 8 sats HDOP 2.19 Moderate,
    //     all 8 hardware unavailable strings, temp map pin vs saved mission, UTC ISO -> local formatting
    const auditSvc = new global.window.MedicopterTelemetryService({
        settings: { apiBaseUrl: '', socketUrl: '' }
    });
    auditSvc.ingestTelemetryPacket({
        timestampMs: 55000,
        wifiRssiDbm: -33,
        armed: false,
        flightMode: 'ALT_HOLD',
        stageIndex: 0,
        gpsFix: 'DGPS',
        satellites: 8,
        hdop: 2.19,
        lat: 23.18300,
        lng: 77.30143,
        altitude: 544.3,
        agl: 2.0,
        globalPosAltMsl: 544.3,
        globalPosAgl: 2.0,
        gpsRawAltMsl: 544.5,
        vfrHudAltMsl: 543.8,
        groundSpeed: 0.0,
        verticalSpeed: 0.0,
        heading: 193,
        voltage: 7.3,
        voltageValid: true,
        voltageSource: 'SYS_STATUS.voltage_battery',
        batteryPct: 99,
        batteryPctSource: 'SYS_STATUS.battery_remaining',
        currentAmps: 0.0,
        currentSource: 'SYS_STATUS.current_battery',
        servoOutputsUs: [1000, 1000, 1000, 1000, 1500, 1500, 1500, 1500]
    });
    // Also inject an old resolved UTC alert alongside active unverified_battery alert
    auditSvc._upsertRemoteAlert({
        id: 'ALT-OLD-01',
        condKey: 'pixhawk_heartbeat_lost',
        level: 'warning',
        title: 'Pixhawk Heartbeat Lost',
        message: 'Recovered',
        relatedHardware: 'Pixhawk 2.4.8 Flight Controller',
        relatedMission: 'None',
        createdAt: '2026-12-03T10:45:00.000Z',
        time: '10:45:00',
        resolved: true,
        resolvedDate: '2026-12-03T10:46:00.000Z',
        resolvedAt: '10:46:00',
        read: true
    });
    // Drop a temporary map pin and confirm it never turns into saved mission waypoints
    auditSvc.setTarget(23.19, 77.31, 'Temp Clinic Pin');
    const auditSnap = auditSvc.getLatestTelemetry();
    renderAllPages(auditSnap, auditSvc);

    assert.strictEqual(auditSnap.voltageStatus, 'unverified');
    assert.strictEqual(auditSnap.voltage, 7.3);
    assert.strictEqual(auditSnap.health.telemetry.batteryReady, false);
    assert.strictEqual(auditSnap.gpsQuality.qualityLevel, 'moderate');
    assert.strictEqual(auditSnap.health.telemetry.autonomousReady, false);
    assert.ok(elems['dash-batt-volt'].textContent.includes('Battery State Unverified'));
    assert.ok(elems['tel-batt-volt'].textContent.includes('Battery State Unverified'));
    assert.strictEqual(elems['tel-batt-amps'].textContent, '0.0 A');
    assert.ok(elems['tel-alt-sources'].textContent.includes('544.3 m MSL'));
    assert.ok(elems['tel-motors-grid'].innerHTML.includes('RPM Not Available — ESC Telemetry Not Connected'));
    assert.ok(elems['hw-cards-grid'].innerHTML.includes('PWM Output Detected'));
    assert.ok(elems['hw-cards-grid'].innerHTML.includes('Pixhawk motor output signals detected'));
    assert.ok(elems['hw-cards-grid'].innerHTML.includes('IR Payload Sensor (GPIO33)'));
    assert.ok(elems['hw-cards-grid'].innerHTML.includes('Video: Unavailable · Connection: Unknown'));
    assert.ok(elems['hw-cards-grid'].innerHTML.includes('Controls the mechanism that releases the medical kit.'));
    const rcCard = auditSnap.hardwareComponents.find((c) => c.id === 'rc');
    assert.strictEqual(rcCard.status, 'Unavailable');
    assert.ok(!rcCard.diagnostic.includes('-33') && !rcCard.telemetryAvailability.includes('-33'), 'FlySky must never substitute ESP32 Wi-Fi RSSI');
    const camCard = auditSnap.hardwareComponents.find((c) => c.id === 'camera');
    assert.strictEqual(camCard.installed, true);
    assert.strictEqual(camCard.status, 'Unknown');
    assert.strictEqual(camCard.videoAvailability, 'Unavailable');
    const irCard = auditSnap.hardwareComponents.find((c) => c.id === 'ir_sensor');
    assert.strictEqual(irCard.installed, true);
    const battCard = auditSnap.hardwareComponents.find((c) => c.id === 'battery');
    assert.strictEqual(battCard.status, 'Unverified');
    assert.strictEqual(auditSnap.waypoints.length, 0, 'Temporary pin must NOT create saved mission waypoints');
    assert.ok(elems['mis-detail-dest'].textContent.includes('Temp Map Pin'));
    assert.ok(!elems['dash-alerts-list'].innerHTML.includes('Pixhawk Heartbeat Lost'), 'Resolved alert must not show as active fault on Dashboard');
    // Verify browser local time formatting helper converts ISO UTC into local HH:MM:SS cleanly
    const isoUtcSample = '2026-12-03T10:45:00.000Z';
    const expectedLocal = new Date(isoUtcSample).toLocaleTimeString('en-US', { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' });
    assert.strictEqual(global.window.MedicopterUIHelpers.formatLocalTime(isoUtcSample), expectedLocal);
    auditSvc.stop();
    console.log('[PASS] Audit Checks 2b: 7.3V unverified, DGPS moderate, 8 hardware statuses, temp pin & local timezone verified');

    // 3. End-to-End Frontend TelemetryService <-> Real Backend (Express + /device WS + Socket.IO + Operator Auth)
    process.env.LOG_LEVEL = 'silent';
    const deadDbPort = await new Promise((resolve) => {
        const s = net.createServer();
        s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
    });
    const testToken = 'frontend-e2e-test-token-123456';
    const testOpToken = 'frontend-e2e-operator-token-789012';
    const backend = createBackendApp({
        port: 0,
        nodeEnv: 'test',
        mongodbUri: `mongodb://127.0.0.1:${deadDbPort}/e2e_no_db`,
        dbConnectTimeoutMs: 250,
        deviceToken: testToken,
        operatorToken: testOpToken,
        operatorSessionSecret: 'frontend-e2e-session-secret-0123456789abcdef',
        batteryCellCount: null,
        defaultDeviceId: 'MEDICOPTER-01',
        allowedOrigins: ['http://localhost:8787'],
        staleThresholdMs: 3500
    });
    const { port } = await backend.start();
    const backendUrl = `http://127.0.0.1:${port}`;

    try {
        const unauthDevices = await fetch(`${backendUrl}/api/devices`);
        assert.strictEqual(unauthDevices.status, 401, 'Unauthenticated operator request must fail 401');

        const realSvc = new global.window.MedicopterTelemetryService({
            settings: { apiBaseUrl: backendUrl, socketUrl: backendUrl, droneId: 'MEDICOPTER-01' },
            socketFactory: (url, opts) => ioClient(url, { ...opts, extraHeaders: { Origin: 'http://localhost:8787' } }),
            fetch: global.fetch
        });
        const loginRes = await realSvc.loginOperator(testOpToken, backendUrl);
        assert.strictEqual(loginRes.ok, true, `Operator sign-in failed: ${loginRes.error}`);
        realSvc.start();

        await new Promise((resolve) => setTimeout(resolve, 250));
        const testRes = await realSvc.testConnection(backendUrl, backendUrl);
        assert.strictEqual(testRes.ok, true, `Backend testConnection failed: ${testRes.message}`);

        const espWs = new WebSocket(`ws://127.0.0.1:${port}/device`, {
            headers: { 'x-device-token': testToken, 'x-device-id': 'MEDICOPTER-01' }
        });
        await new Promise((resolve) => espWs.once('open', resolve));
        espWs.send(JSON.stringify({ ...fixtures.validBattCellsAndImprovedGps, deviceId: 'MEDICOPTER-01' }));

        const deadline = Date.now() + 3000;
        while (Date.now() < deadline && !realSvc.getLatestTelemetry().telemetryValid) {
            await new Promise((resolve) => setTimeout(resolve, 50));
        }

        const snap1 = realSvc.getLatestTelemetry();
        renderAllPages(snap1, realSvc);
        assert.strictEqual(snap1.backendConnected, true);
        assert.strictEqual(snap1.deviceConnectionStatus, 'Connected');
        assert.strictEqual(snap1.voltage, 15.4);
        assert.strictEqual(snap1.gpsQuality.qualityLevel, 'good');
        assert.strictEqual(elems['hdr-conn-text'].textContent, 'Live telemetry received');
        assert.strictEqual(elems['diag-ws-state'].textContent, 'CONNECTED (127.0.0.1)');
        assert.strictEqual(elems['hdr-operator-auth-text'].textContent, 'Operator Signed In');

        // Stream second updated hardware packet without reload and verify live refresh across pages
        const pkt1Count = snap1.packetCount;
        const pkt1Ts = snap1.timestampMs;
        espWs.send(JSON.stringify({
            ...fixtures.validBattCellsAndImprovedGps,
            deviceId: 'MEDICOPTER-01',
            timestampMs: 25500,
            altitude: 534.8,
            globalPosAltMsl: 534.8,
            groundSpeed: 3.4,
            heading: 172,
            batteryPct: 74,
            satellites: 12,
            hdop: 0.88
        }));
        const dl2 = Date.now() + 3000;
        while (Date.now() < dl2 && realSvc.getLatestTelemetry().timestampMs === pkt1Ts) {
            await new Promise((resolve) => setTimeout(resolve, 40));
        }
        const snap2 = realSvc.getLatestTelemetry();
        renderAllPages(snap2, realSvc);
        assert.ok(snap2.packetCount > pkt1Count, 'Packet count must advance without page reload');
        assert.strictEqual(snap2.timestampMs, 25500);
        assert.strictEqual(elems['dash-alt'].textContent, '534.8 m');
        assert.strictEqual(elems['gps-val-alt'].textContent, '534.8 m');
        assert.strictEqual(elems['tel-msl'].textContent, '534.8 m');
        assert.strictEqual(elems['dash-spd'].textContent, '3.4 m/s');
        assert.strictEqual(elems['gps-val-spd'].textContent, '3.4 m/s');
        assert.strictEqual(elems['dash-batt-pct'].textContent, '74%');
        assert.strictEqual(elems['gps-val-hdg'].textContent, '172°');
        assert.strictEqual(snap2.socketStatusLabel, 'CONNECTED');
        assert.strictEqual(elems['dash-ir-status-text'].textContent, 'UNKNOWN');
        assert.ok(elems['dash-ir-status-text'].className.includes('text-[#D97706]'));
        assert.strictEqual(elems['dash-ir-desc'].textContent, 'Waiting for valid sensor data');

        // Verify connected-but-unverified sensor remains UNKNOWN (connection never proves medicine)
        realSvc.ingestTelemetryPacket({
            deviceId: 'MEDICOPTER-01',
            timestampMs: 25800,
            payload: { medicineStatus: 'UNKNOWN', sensorConnected: true, sensorValid: false, sensorMode: 'digital_explicit' }
        });
        renderAllPages(realSvc.getLatestTelemetry(), realSvc);
        assert.strictEqual(elems['dash-ir-status-text'].textContent, 'UNKNOWN');
        assert.ok(elems['dash-ir-status-text'].className.includes('text-[#D97706]'));
        assert.strictEqual(elems['dash-ir-desc'].textContent, 'Waiting for valid sensor data');

        // Verify IR sensor live PRESENT -> ABSENT -> disconnected/UNKNOWN -> STALE on Dashboard Overview 6th KPI Box
        espWs.send(JSON.stringify({
            ...fixtures.validBattCellsAndImprovedGps,
            deviceId: 'MEDICOPTER-01',
            timestampMs: 26000,
            payload: { medicineStatus: 'PRESENT', sensorConnected: true, sensorValid: true, sensorMode: 'digital_with_sense', sampleAgeMs: 15 }
        }));
        const dl3 = Date.now() + 3000;
        while (Date.now() < dl3 && (!realSvc.getLatestTelemetry().payload || realSvc.getLatestTelemetry().payload.medicineStatus !== 'PRESENT')) {
            await new Promise((resolve) => setTimeout(resolve, 40));
        }
        renderAllPages(realSvc.getLatestTelemetry(), realSvc);
        assert.strictEqual(elems['dash-ir-status-text'].textContent, 'PRESENT');
        assert.ok(elems['dash-ir-status-text'].className.includes('text-[#16A34A]'));
        assert.strictEqual(elems['dash-ir-desc'].textContent, 'Medicine detected');

        espWs.send(JSON.stringify({
            ...fixtures.validBattCellsAndImprovedGps,
            deviceId: 'MEDICOPTER-01',
            timestampMs: 26500,
            payload: { medicineStatus: 'ABSENT', sensorConnected: true, sensorValid: true, sensorMode: 'digital_with_sense', sampleAgeMs: 15 }
        }));
        const dl4 = Date.now() + 3000;
        while (Date.now() < dl4 && (!realSvc.getLatestTelemetry().payload || realSvc.getLatestTelemetry().payload.medicineStatus !== 'ABSENT')) {
            await new Promise((resolve) => setTimeout(resolve, 40));
        }
        renderAllPages(realSvc.getLatestTelemetry(), realSvc);
        assert.strictEqual(elems['dash-ir-status-text'].textContent, 'ABSENT');
        assert.ok(elems['dash-ir-status-text'].className.includes('text-[#DC2626]'));
        assert.strictEqual(elems['dash-ir-desc'].textContent, 'Medicine not detected');

        // Disconnected sensor packet never displays ABSENT; shows UNKNOWN & Waiting for valid sensor data
        espWs.send(JSON.stringify({
            ...fixtures.validBattCellsAndImprovedGps,
            deviceId: 'MEDICOPTER-01',
            timestampMs: 27000,
            payload: { medicineStatus: 'ABSENT', sensorConnected: false, sensorValid: false, sensorMode: 'disabled' }
        }));
        const dl5 = Date.now() + 3000;
        while (Date.now() < dl5 && (!realSvc.getLatestTelemetry().payload || realSvc.getLatestTelemetry().payload.medicineStatus !== 'UNKNOWN')) {
            await new Promise((resolve) => setTimeout(resolve, 40));
        }
        renderAllPages(realSvc.getLatestTelemetry(), realSvc);
        assert.strictEqual(elems['dash-ir-status-text'].textContent, 'UNKNOWN');
        assert.ok(elems['dash-ir-status-text'].className.includes('text-[#D97706]'));
        assert.strictEqual(elems['dash-ir-desc'].textContent, 'Waiting for valid sensor data');

        // Stale IR reading (>5s age while WS stays OPEN) must show STALE
        espWs.send(JSON.stringify({
            ...fixtures.validBattCellsAndImprovedGps,
            deviceId: 'MEDICOPTER-01',
            timestampMs: 27200,
            payload: { medicineStatus: 'PRESENT', sensorConnected: true, sensorValid: true, sensorMode: 'digital_explicit', sampleAgeMs: 6500 }
        }));
        const dlStale = Date.now() + 3000;
        while (Date.now() < dlStale && (!realSvc.getLatestTelemetry().payload || !realSvc.getLatestTelemetry().payload.isStale)) {
            await new Promise((resolve) => setTimeout(resolve, 40));
        }
        renderAllPages(realSvc.getLatestTelemetry(), realSvc);
        assert.strictEqual(elems['dash-ir-status-text'].textContent, 'STALE');
        assert.ok(elems['dash-ir-status-text'].className.includes('text-[#D97706]'));
        assert.strictEqual(elems['dash-ir-desc'].textContent, 'Waiting for fresh sensor data');

        // Restore PRESENT before disconnect check
        espWs.send(JSON.stringify({
            ...fixtures.validBattCellsAndImprovedGps,
            deviceId: 'MEDICOPTER-01',
            timestampMs: 27400,
            payload: { medicineStatus: 'PRESENT', sensorConnected: true, sensorValid: true, sensorMode: 'digital_explicit', sampleAgeMs: 15 }
        }));
        const dlRest = Date.now() + 3000;
        while (Date.now() < dlRest && (!realSvc.getLatestTelemetry().payload || realSvc.getLatestTelemetry().payload.medicineStatus !== 'PRESENT')) {
            await new Promise((resolve) => setTimeout(resolve, 40));
        }

        // Device WS disconnect must degrade to STALE (never show stale PRESENT/ABSENT)
        espWs.close();
        const dl6 = Date.now() + 3000;
        while (Date.now() < dl6 && realSvc.getLatestTelemetry().health.connection.wsOpen) {
            await new Promise((resolve) => setTimeout(resolve, 40));
        }
        renderAllPages(realSvc.getLatestTelemetry(), realSvc);
        assert.strictEqual(elems['dash-ir-status-text'].textContent, 'STALE');
        assert.ok(elems['dash-ir-status-text'].className.includes('text-[#D97706]'));
        assert.strictEqual(elems['dash-ir-desc'].textContent, 'Waiting for fresh sensor data');
        realSvc.stop();
        console.log('[PASS] End-to-End Frontend TelemetryService <-> Real Backend WSS/Socket.IO integration verified');
    } finally {
        await backend.stop();
    }

    // 4. Verify local static HTTP server assets if port 8787 is active
    const assetPaths = [
        '/',
        '/index.html',
        ...[...html.matchAll(/(?:href|src)="([^"]+)"/g)]
            .map((m) => m[1])
            .filter((u) => !u.startsWith('http'))
            .map((u) => '/' + u.replace(/^\.\//, '').replace(/^\//, ''))
    ];
    let httpOk = 0;
    for (const p of assetPaths) {
        const res = await new Promise((resolve) => {
            http.get('http://localhost:8787' + p, (r) => { r.resume(); resolve({ p, s: r.statusCode }); })
                .on('error', (e) => resolve({ p, s: e.message }));
        });
        if (res.s === 'connect ECONNREFUSED 127.0.0.1:8787' || typeof res.s === 'string') {
            console.log('[SKIP] HTTP 200 asset checks skipped (port 8787 offline)');
            httpOk = -1;
            break;
        }
        assert.strictEqual(res.s, 200, `Asset ${p} failed: ${res.s}`);
        httpOk++;
    }
    if (httpOk > 0) {
        console.log(`[PASS] HTTP 200 asset checks: ${httpOk}/${assetPaths.length} OK`);
    }
})();
