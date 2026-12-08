'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const assert = require('assert');
const { spawn } = require('child_process');
const WebSocket = require('ws');
const { io: ioClient } = require('socket.io-client');
const { createBackendApp } = require('../server');

const fixtures = require('../../tests/fixtures/hardware-packets');

const TEST_DEVICE_TOKEN = 'test-only-token-a9b8c7d6e5f40123456789abcdef0123456789abcdef';
const TEST_OPERATOR_TOKEN = 'test-operator-token-f1e2d3c4b5a69876543210fedcba9876543210';
const TEST_OP_SESSION_SECRET = 'test-op-session-secret-00112233445566778899aabbccddeeff';
const TEST_DEVICE_ID = 'MEDICOPTER-01';
const TEST_ORIGIN = 'http://localhost:8787';

const { createDatabaseManager } = require('../src/config/database');
const { validateAndNormalizeTelemetry, evaluateRcLinkState, evaluateEscMotorsState } = require('../src/utils/telemetry-validator');

function delay(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

async function getFreePort() {
    return new Promise((resolve, reject) => {
        const srv = net.createServer();
        srv.unref();
        srv.on('error', reject);
        srv.listen(0, '127.0.0.1', () => {
            const { port } = srv.address();
            srv.close(() => resolve(port));
        });
    });
}

function findMongodBinary() {
    const candidates = [
        'C:\\Program Files\\MongoDB\\Server\\8.3\\bin\\mongod.exe',
        'C:\\Program Files\\MongoDB\\Server\\8.2\\bin\\mongod.exe',
        'C:\\Program Files\\MongoDB\\Server\\8.0\\bin\\mongod.exe',
        'C:\\Program Files\\MongoDB\\Server\\7.0\\bin\\mongod.exe',
        'mongod'
    ];
    for (const c of candidates) {
        if (c === 'mongod' || fs.existsSync(c)) return c;
    }
    return null;
}

async function waitForPortOpen(port, host = '127.0.0.1', timeoutMs = 15000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        const open = await new Promise((resolve) => {
            const sock = net.createConnection({ port, host });
            sock.once('connect', () => { sock.destroy(); resolve(true); });
            sock.once('error', () => { sock.destroy(); resolve(false); });
        });
        if (open) return;
        await delay(150);
    }
    throw new Error(`Timed out waiting for ${host}:${port} to listen`);
}

async function startEphemeralMongod() {
    if (process.env.TEST_MONGODB_URI) {
        return { uri: process.env.TEST_MONGODB_URI, stop: async () => { } };
    }
    const bin = findMongodBinary();
    if (!bin) {
        throw new Error('mongod binary not found and TEST_MONGODB_URI not set');
    }
    const port = await getFreePort();
    const dbDir = fs.mkdtempSync(path.join(os.tmpdir(), 'medicopter-mongod-'));
    const proc = spawn(bin, ['--dbpath', dbDir, '--port', String(port), '--bind_ip', '127.0.0.1'], {
        stdio: 'ignore',
        windowsHide: true
    });

    try {
        await waitForPortOpen(port, '127.0.0.1', 15000);
    } catch (err) {
        proc.kill();
        fs.rmSync(dbDir, { recursive: true, force: true });
        throw err;
    }

    return {
        uri: `mongodb://127.0.0.1:${port}/medicopter_test`,
        stop: async () => {
            await new Promise((resolve) => {
                proc.once('exit', resolve);
                proc.kill('SIGTERM');
                setTimeout(resolve, 2500);
            });
            fs.rmSync(dbDir, { recursive: true, force: true });
        }
    };
}

function connectDeviceWs(url, headers = {}) {
    return new Promise((resolve, reject) => {
        const ws = new WebSocket(url, { headers });
        const messages = [];
        ws.on('message', (d) => {
            try { messages.push(JSON.parse(d.toString())); } catch (_) { messages.push(d.toString()); }
        });
        ws.once('open', () => resolve({ ws, messages }));
        ws.once('unexpected-response', (_req, res) => {
            reject(Object.assign(new Error(`WS Upgrade Rejected HTTP ${res.statusCode}`), { statusCode: res.statusCode }));
        });
        ws.once('error', (err) => reject(err));
    });
}

function connectDashboardSocket(baseUrl, origin = TEST_ORIGIN, token = TEST_OPERATOR_TOKEN) {
    return new Promise((resolve, reject) => {
        const sock = ioClient(baseUrl, {
            transports: ['websocket', 'polling'],
            extraHeaders: origin ? { Origin: origin } : {},
            auth: token ? { token } : undefined,
            reconnection: true,
            reconnectionDelay: 150
        });
        const events = [];
        for (const evt of ['device:status', 'telemetry:update', 'telemetry:stale', 'mission:update', 'flight:completed', 'alert:new', 'alert:resolved', 'command:ack']) {
            sock.on(evt, (payload) => events.push({ evt, payload, ts: Date.now() }));
        }
        sock.once('connect', () => resolve({ sock, events }));
        sock.once('connect_error', (err) => reject(err));
    });
}

async function waitForEvent(events, evtName, predicate = () => true, timeoutMs = 4000) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
        const hit = events.find((e) => e.evt === evtName && predicate(e.payload));
        if (hit) return hit.payload;
        await delay(50);
    }
    throw new Error(`Timed out waiting for Socket.IO event '${evtName}'`);
}

(async () => {
    process.env.LOG_LEVEL = 'silent';

    // -------------------------------------------------------------------------
    // PART 0: Pack-Aware Battery Validator & DB Background Reconnect Unit Checks
    // -------------------------------------------------------------------------
    {
        const v301 = validateAndNormalizeTelemetry({
            timestampMs: 12000,
            armed: false,
            flightMode: 'ALT_HOLD',
            voltage: 3.01,
            voltageValid: true,
            batteryPct: 99,
            gpsFix: '3D Fix',
            satellites: 10,
            hdop: 0.9,
            lat: 23.183,
            lng: 77.301
        }, TEST_DEVICE_ID, { batteryCellCount: null });
        assert.strictEqual(v301.ok, true);
        assert.strictEqual(v301.normalized.isValidVoltage, false, '3.01 V bench reading must be rejected without 1S config');
        assert.strictEqual(v301.normalized.isImplausibleLowVoltage, true);

        const v505 = validateAndNormalizeTelemetry({
            timestampMs: 12100,
            voltage: 5.05,
            voltageValid: true
        }, TEST_DEVICE_ID, { batteryCellCount: null });
        assert.strictEqual(v505.normalized.isValidVoltage, false, '5.05 V USB rail reading must be rejected');

        const v3sOn4s = validateAndNormalizeTelemetry({
            timestampMs: 12200,
            voltage: 10.5,
            voltageValid: true
        }, TEST_DEVICE_ID, { batteryCellCount: 4 });
        assert.strictEqual(v3sOn4s.normalized.isValidVoltage, false, '10.5 V must fail configured 4S pack (12.0-17.6V)');

        const v4sCells = validateAndNormalizeTelemetry({
            timestampMs: 12300,
            voltages: [3850, 3860, 3840, 3850, 65535, 65535]
        }, TEST_DEVICE_ID, { batteryCellCount: 4 });
        assert.strictEqual(v4sCells.normalized.isValidVoltage, true);
        assert.strictEqual(v4sCells.normalized.candidateV, 15.4);

        // Observed 7.3V + 99% without confirmed cell count (or conflicting 2S) must flag Battery State Unverified
        const v73Unconf = validateAndNormalizeTelemetry({
            timestampMs: 12400,
            voltage: 7.3,
            voltageValid: true,
            voltageSource: 'SYS_STATUS.voltage_battery',
            batteryPct: 99,
            batteryPctSource: 'SYS_STATUS.battery_remaining',
            currentAmps: 0.0,
            currentSource: 'SYS_STATUS.current_battery',
            gpsFix: 'DGPS',
            satellites: 8,
            hdop: 2.19,
            lat: 23.18300,
            lng: 77.30143,
            gpsRawAltMsl: 544.5,
            servoOutputsUs: [1100, 1100, 1100, 1100, 1500, 1500, 1500, 1500]
        }, TEST_DEVICE_ID, { batteryCellCount: null });
        assert.strictEqual(v73Unconf.ok, true);
        assert.strictEqual(v73Unconf.normalized.voltageStatus, 'unverified');
        assert.strictEqual(v73Unconf.normalized.candidateV, 7.3);
        assert.strictEqual(v73Unconf.normalized.isValidVoltage, false);
        assert.strictEqual(v73Unconf.normalized.currentAmps, 0.0);
        assert.strictEqual(v73Unconf.normalized.gpsRawAltMsl, 544.5);
        assert.strictEqual(v73Unconf.normalized.servoOutputsUs.length, 8);

        const v73Conflict2s = validateAndNormalizeTelemetry({
            timestampMs: 12450,
            voltage: 7.3,
            voltageValid: true,
            batteryPct: 99
        }, TEST_DEVICE_ID, { batteryCellCount: 2 });
        assert.strictEqual(v73Conflict2s.normalized.voltageStatus, 'unverified', '7.3V (3.65V/cell) vs 99% conflict must remain unverified');

        const unitDbPort = await getFreePort();
        const dbRec = createDatabaseManager({
            nodeEnv: 'production',
            mongodbUri: `mongodb://127.0.0.1:${unitDbPort}/reconn_test`,
            dbConnectTimeoutMs: 250,
            dbReconnectIntervalMs: 1200,
            enableDbReconnect: true
        });
        const okConn = await dbRec.connect();
        assert.strictEqual(okConn, false);
        const stAfterFail = dbRec.getStatus();
        assert.strictEqual(stAfterFail.connected, false);
        assert.strictEqual(stAfterFail.ready, false);
        assert.strictEqual(stAfterFail.reconnectScheduled, true, 'Background reconnect timer must be scheduled after DB failure');
        await dbRec.disconnect();
        assert.strictEqual(dbRec.getStatus().reconnectScheduled, false);
        console.log('[PASS] 0. Pack-aware battery validator (3.01V / 5V / 4S bounds) & DB reconnect scheduler');
    }

    // -------------------------------------------------------------------------
    // PART 1: MongoDB Connection Failure & Unreachable Database Behavior
    // -------------------------------------------------------------------------
    const deadDbPort = await getFreePort();
    const failServer = createBackendApp({
        port: 0,
        nodeEnv: 'test',
        mongodbUri: `mongodb://127.0.0.1:${deadDbPort}/fail_db`,
        dbConnectTimeoutMs: 500,
        deviceToken: TEST_DEVICE_TOKEN,
        operatorToken: TEST_OPERATOR_TOKEN,
        operatorSessionSecret: TEST_OP_SESSION_SECRET,
        defaultDeviceId: TEST_DEVICE_ID,
        batteryCellCount: null,
        allowedOrigins: [TEST_ORIGIN]
    });
    const { port: failPort } = await failServer.start();
    const failBase = `http://127.0.0.1:${failPort}`;

    try {
        const hRes = await fetch(`${failBase}/health`);
        assert.strictEqual(hRes.status, 200);
        const hBody = await hRes.json();
        assert.strictEqual(hBody.status, 'degraded');
        assert.strictEqual(hBody.ready, false);
        assert.strictEqual(hBody.database.connected, false);
        assert.strictEqual(hBody.database.status, 'unavailable');

        const apiHealthRes = await fetch(`${failBase}/api/health`);
        assert.strictEqual(apiHealthRes.status, 200);
        const apiHealthJson = await apiHealthRes.json();
        assert.strictEqual(apiHealthJson.database.status, 'unavailable');

        const strictRes = await fetch(`${failBase}/health?strict=true`);
        assert.strictEqual(strictRes.status, 503);
        const readyFailRes = await fetch(`${failBase}/health/ready`);
        assert.strictEqual(readyFailRes.status, 503);

        // Protected routes must reject unauthenticated callers before DB check (401)
        const unauthFailRes = await fetch(`${failBase}/api/missions`);
        assert.strictEqual(unauthFailRes.status, 401);

        const opHdr = { 'x-operator-token': TEST_OPERATOR_TOKEN };
        for (const p of ['/api/missions', '/api/flights', '/api/alerts']) {
            const res = await fetch(`${failBase}${p}`, { headers: opHdr });
            assert.strictEqual(res.status, 503, `${p} must return 503 when MongoDB is unavailable`);
            const errJson = await res.json();
            assert.strictEqual(errJson.code, 'DB_UNAVAILABLE');
        }
        console.log('[PASS] 1. Health/readiness (/health/ready -> 503) & MongoDB connection failure reported cleanly');
    } finally {
        await failServer.stop();
    }

    // -------------------------------------------------------------------------
    // PART 2: Full Stack with Real Ephemeral MongoDB + Express + WS + Socket.IO
    // -------------------------------------------------------------------------
    const mongo = await startEphemeralMongod();
    const appInstance = createBackendApp({
        port: 0,
        nodeEnv: 'test',
        mongodbUri: mongo.uri,
        deviceToken: TEST_DEVICE_TOKEN,
        operatorToken: TEST_OPERATOR_TOKEN,
        operatorSessionSecret: TEST_OP_SESSION_SECRET,
        defaultDeviceId: TEST_DEVICE_ID,
        batteryCellCount: null,
        allowedOrigins: [TEST_ORIGIN],
        staleThresholdMs: 700,
        heartbeatStaleMs: 900,
        telemetrySampleMs: 500
    });
    const { port } = await appInstance.start();
    const baseUrl = `http://127.0.0.1:${port}`;
    const wsDeviceUrl = `ws://127.0.0.1:${port}/device`;

    try {
        // 2. Express health/readiness + Operator API Auth Enforcement + Disconnected device + CORS checks
        const health = await (await fetch(`${baseUrl}/api/health`)).json();
        assert.strictEqual(health.ok, true);
        assert.strictEqual(health.ready, true);
        assert.strictEqual(health.status, 'ok');
        assert.strictEqual(health.database.connected, true);
        const readyOkRes = await fetch(`${baseUrl}/health/ready`);
        assert.strictEqual(readyOkRes.status, 200);

        // Operator auth: missing / wrong / DEVICE_TOKEN cross-use MUST all fail (401)
        for (const p of ['/api/missions', '/api/alerts', '/api/flights', '/api/telemetry/latest', '/api/telemetry/history', '/api/devices']) {
            const unauth = await fetch(`${baseUrl}${p}`);
            assert.strictEqual(unauth.status, 401, `${p} must require operator authentication`);
        }
        const wrongOp = await fetch(`${baseUrl}/api/missions`, { headers: { Authorization: 'Bearer wrong-secret' } });
        assert.strictEqual(wrongOp.status, 401);
        const crossTokenLogin = await fetch(`${baseUrl}/api/auth/login`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ token: TEST_DEVICE_TOKEN })
        });
        assert.strictEqual(crossTokenLogin.status, 401, 'DEVICE_TOKEN must NEVER authenticate operator sessions');

        const opLoginRes = await fetch(`${baseUrl}/api/auth/login`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ token: TEST_OPERATOR_TOKEN })
        });
        assert.strictEqual(opLoginRes.status, 200);
        const { sessionToken } = await opLoginRes.json();
        assert.ok(sessionToken && sessionToken.startsWith('v1.'));
        const opAuthHeaders = { Authorization: `Bearer ${sessionToken}` };

        const devStatusInit = await (await fetch(`${baseUrl}/api/devices/${TEST_DEVICE_ID}/status`, { headers: opAuthHeaders })).json();
        assert.strictEqual(devStatusInit.device.connectionState, 'disconnected');
        assert.strictEqual(devStatusInit.device.wsConnected, false);

        const disallowedOriginRes = await fetch(`${baseUrl}/api/devices`, {
            headers: { Origin: 'https://evil-origin.example', ...opAuthHeaders }
        });
        assert.strictEqual(disallowedOriginRes.status, 403, 'Disallowed CORS origin must be rejected');
        console.log('[PASS] 2. Health/readiness, Operator API Auth (401/session/device-token separation), and CORS');

        // 3. Invalid Device Auth rejected before WS upgrade (401 / 403)
        await assert.rejects(
            () => connectDeviceWs(wsDeviceUrl, { 'x-device-token': 'wrong-token', 'x-device-id': TEST_DEVICE_ID }),
            (err) => err.statusCode === 401
        );
        await assert.rejects(
            () => connectDeviceWs(wsDeviceUrl, {}),
            (err) => err.statusCode === 401
        );
        await assert.rejects(
            () => connectDeviceWs(wsDeviceUrl, { 'x-device-token': TEST_DEVICE_TOKEN, 'x-device-id': 'ROGUE-DRONE' }),
            (err) => err.statusCode === 403
        );
        console.log('[PASS] 3. Invalid/missing device token rejected (401) and unauthorized deviceId blocked (403)');

        // 4. Dashboard Socket.IO auth check + connect + Telemetry-only Command Lock check
        await assert.rejects(() => connectDashboardSocket(baseUrl, TEST_ORIGIN, ''));
        const { sock: dashSock, events: dashEvents } = await connectDashboardSocket(baseUrl, TEST_ORIGIN, sessionToken);
        await waitForEvent(dashEvents, 'device:status', (d) => d.connectionState === 'disconnected');

        dashSock.emit('command', { command: 'TAKEOFF' });
        const ack = await waitForEvent(dashEvents, 'command:ack');
        assert.strictEqual(ack.accepted, false);

        const cmdApiRes = await fetch(`${baseUrl}/api/commands`, {
            method: 'POST',
            body: JSON.stringify({ command: 'ARM' }),
            headers: { 'Content-Type': 'application/json', ...opAuthHeaders }
        });
        assert.strictEqual(cmdApiRes.status, 403);
        console.log('[PASS] 4. Dashboard Socket.IO operator auth & telemetry-only command lock verified');

        // 5. Device WebSocket Authenticated Connection + Valid / Missing GPS / 3.01V rejection / Missing Battery / Null RPM
        const { ws: devWs1, messages: devMsgs1 } = await connectDeviceWs(wsDeviceUrl, {
            'x-device-token': TEST_DEVICE_TOKEN,
            'x-device-id': TEST_DEVICE_ID
        });
        await waitForEvent(dashEvents, 'device:status', (d) => d.wsConnected === true);

        // 5a. Invalid packets rejected without advancing packetCount
        devWs1.send('{bad json');
        devWs1.send(JSON.stringify({ timestampMs: 1000, lat: 199.5, lng: 77.3, batteryPct: 250 }));
        await delay(120);
        assert.ok(devMsgs1.some((m) => m.ack && m.ack.accepted === false));
        let latest = (await (await fetch(`${baseUrl}/api/telemetry/latest`, { headers: opAuthHeaders })).json()).telemetry;
        assert.strictEqual(latest.packetCount, 0, 'Invalid packets must not increment packetCount');

        // 5b. Pixhawk heartbeat with No Fix + (0,0) null-island guard + missing battery + null RPM
        devWs1.send(JSON.stringify({ ...fixtures.pixhawkHeartbeatNoGpsFix, deviceId: TEST_DEVICE_ID }));
        const noFixUpd = await waitForEvent(dashEvents, 'telemetry:update', (t) => t.flightMode === 'STABILIZE');
        assert.strictEqual(noFixUpd.lat, null);
        assert.strictEqual(noFixUpd.lng, null);
        assert.strictEqual(noFixUpd.gpsFix, 'No Fix');
        assert.strictEqual(noFixUpd.voltage, null);
        assert.strictEqual(noFixUpd.batteryPct, null);
        assert.strictEqual(noFixUpd.rpm, null);

        // 5c. Bench 3.01 V false-valid guard with good GPS -> MUST reject voltage and block autonomousReady
        dashEvents.length = 0;
        devWs1.send(JSON.stringify({
            ...fixtures.observedBenchPoorGpsInvalidBatt,
            deviceId: TEST_DEVICE_ID,
            satellites: 10,
            hdop: 0.9,
            voltage: 3.01,
            voltageValid: true,
            batteryPct: 99
        }));
        const volt301Upd = await waitForEvent(dashEvents, 'telemetry:update', (t) => t.voltageStatus === 'invalid');
        assert.strictEqual(volt301Upd.voltage, null);
        assert.strictEqual(volt301Upd.voltageRawRejected, 3.01);
        assert.strictEqual(volt301Upd.health.telemetry.batteryReady, false);
        assert.strictEqual(volt301Upd.health.telemetry.autonomousReady, false);

        // 5d. Observed poor GPS + 0.1V implausible battery voltage w/ 99% batteryPct + 160° -> SSE
        dashEvents.length = 0;
        devWs1.send(JSON.stringify({ ...fixtures.observedBenchPoorGpsInvalidBatt, deviceId: TEST_DEVICE_ID }));
        const benchUpd = await waitForEvent(dashEvents, 'telemetry:update', (t) => t.gpsQuality && t.gpsQuality.qualityLevel === 'poor');
        assert.strictEqual(benchUpd.flightStageLabel, 'Grounded / Disarmed');
        assert.strictEqual(benchUpd.headingCompass, 'SSE');
        assert.strictEqual(benchUpd.voltage, null);
        assert.strictEqual(benchUpd.voltageStatus, 'invalid');
        assert.strictEqual(benchUpd.batteryPct, 99);
        assert.strictEqual(benchUpd.gpsQuality.qualityLevel, 'poor');
        assert.strictEqual(benchUpd.rpm, null);

        // 5d-2. Observed live hardware condition: 7.3V + 99% + 0.0A (Battery State Unverified) + DGPS 8 sats HDOP 2.19 (Moderate)
        dashEvents.length = 0;
        devWs1.send(JSON.stringify({
            timestampMs: 16200,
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
        }));
        const unvUpd = await waitForEvent(dashEvents, 'telemetry:update', (t) => t.voltageStatus === 'unverified');
        assert.strictEqual(unvUpd.voltage, 7.3);
        assert.strictEqual(unvUpd.batteryPct, 99);
        assert.strictEqual(unvUpd.currentAmps, 0.0);
        assert.strictEqual(unvUpd.gpsQuality.qualityLevel, 'moderate');
        assert.strictEqual(unvUpd.health.telemetry.batteryReady, false);
        assert.strictEqual(unvUpd.health.telemetry.autonomousReady, false);
        assert.strictEqual(unvUpd.altitudeSources.gpsRawMsl, 544.5);

        // 5e. Valid BATTERY_STATUS.voltages[] + Improved GPS -> Good Quality & Autonomous Ready
        dashEvents.length = 0;
        devWs1.send(JSON.stringify({ ...fixtures.validBattCellsAndImprovedGps, deviceId: TEST_DEVICE_ID }));
        const goodUpd = await waitForEvent(dashEvents, 'telemetry:update', (t) => t.voltage === 15.4);
        assert.strictEqual(goodUpd.voltageStatus, 'valid');
        assert.strictEqual(goodUpd.health.telemetry.batteryReady, true);
        assert.strictEqual(typeof goodUpd.serverTimeMs, 'number');
        assert.strictEqual(typeof goodUpd.packetAgeMs, 'number');
        assert.strictEqual(typeof goodUpd.heartbeatAgeMs, 'number');

        // 5f. Unknown deviceId query must NOT pollute GET /api/devices
        const ghostRes = await fetch(`${baseUrl}/api/telemetry/latest?deviceId=ghost-probe-device`, { headers: opAuthHeaders });
        assert.strictEqual(ghostRes.status, 200);
        const devicesAfterGhost = await (await fetch(`${baseUrl}/api/devices`, { headers: opAuthHeaders })).json();
        assert.strictEqual(devicesAfterGhost.devices.some((d) => d.deviceId === 'ghost-probe-device'), false);
        assert.strictEqual(goodUpd.health.telemetry.autonomousReady, true);
        console.log('[PASS] 5. Authenticated /device WS, 3.01V rejection, missing GPS/battery, null RPM & Socket.IO');

        // 6. Stale Telemetry (> 700ms configured threshold)
        dashEvents.length = 0;
        const staleEvt = await waitForEvent(dashEvents, 'telemetry:stale', () => true, 2500);
        assert.strictEqual(staleEvt.deviceId, TEST_DEVICE_ID);
        await waitForEvent(dashEvents, 'alert:new', (a) => a.alert && a.alert.condKey === 'telemetry_stale');
        const devStale = (await (await fetch(`${baseUrl}/api/devices/${TEST_DEVICE_ID}/status`, { headers: opAuthHeaders })).json()).device;
        assert.strictEqual(devStale.stale, true);
        assert.strictEqual(devStale.connectionState, 'stale');
        console.log('[PASS] 6. Stale telemetry detection, Socket.IO telemetry:stale & alert:new');

        // 7. Device Disconnect & Reconnection Recovery + Alert Resolution
        dashEvents.length = 0;
        devWs1.close();
        await waitForEvent(dashEvents, 'device:status', (d) => d.wsConnected === false && d.connectionState === 'disconnected');
        await waitForEvent(dashEvents, 'alert:new', (a) => a.alert && a.alert.condKey === 'esp32_disconnected');

        dashEvents.length = 0;
        const { ws: devWs2 } = await connectDeviceWs(wsDeviceUrl, {
            authorization: `Bearer ${TEST_DEVICE_TOKEN}`,
            'x-device-id': TEST_DEVICE_ID
        });
        await waitForEvent(dashEvents, 'device:status', (d) => d.wsConnected === true);
        await waitForEvent(dashEvents, 'alert:resolved', (a) => a.alert && a.alert.condKey === 'esp32_disconnected');
        console.log('[PASS] 7. Device disconnect, Bearer token reconnection & alert resolution');

        // 8. Mission CRUD + Socket.IO mission:update + Validation
        dashEvents.length = 0;
        const badMissionRes = await fetch(`${baseUrl}/api/missions`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', ...opAuthHeaders },
            body: JSON.stringify({ title: '', lat: 999, lng: 77 })
        });
        assert.strictEqual(badMissionRes.status, 400);

        const nullCoordMissionRes = await fetch(`${baseUrl}/api/missions`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', ...opAuthHeaders },
            body: JSON.stringify({ title: 'Null Coords', destinationName: 'Hospital', lat: null, lng: '', payloadName: 'Box' })
        });
        assert.strictEqual(nullCoordMissionRes.status, 400);

        const createMisRes = await fetch(`${baseUrl}/api/missions`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', ...opAuthHeaders },
            body: JSON.stringify({
                title: 'Emergency Insulin Dispatch',
                destinationName: 'Bhopal Trauma Center',
                lat: 23.2599,
                lng: 77.4126,
                payloadName: 'Insulated Medical Box A',
                priority: 'Critical'
            })
        });
        assert.strictEqual(createMisRes.status, 201);
        const createdMission = (await createMisRes.json()).mission;
        assert.strictEqual(createdMission.storageType, 'MongoDB Atlas');
        await waitForEvent(dashEvents, 'mission:update', (m) => m.action === 'created' && m.mission.id === createdMission.id);

        const listMissions = await (await fetch(`${baseUrl}/api/missions`, { headers: opAuthHeaders })).json();
        assert.strictEqual(listMissions.missions.length, 1);

        const putRes = await fetch(`${baseUrl}/api/missions/${createdMission.id}`, {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json', ...opAuthHeaders },
            body: JSON.stringify({ title: 'Emergency Blood Dispatch', priority: 'Urgent' })
        });
        assert.strictEqual(putRes.status, 200);
        assert.strictEqual((await putRes.json()).mission.title, 'Emergency Blood Dispatch');

        // 9. Bench Arming at 547m MSL must NOT create a fake flight; Confirmed Takeoff -> Disarm MUST persist
        devWs2.send(JSON.stringify({ ...fixtures.validBattCellsAndImprovedGps, deviceId: TEST_DEVICE_ID, altitude: 547.0, agl: 0.2, groundSpeed: 0.0, armed: true, flightMode: 'STABILIZE', stageIndex: 1 }));
        await delay(80);
        devWs2.send(JSON.stringify({ ...fixtures.validBattCellsAndImprovedGps, deviceId: TEST_DEVICE_ID, altitude: 547.0, agl: 0.2, groundSpeed: 0.0, armed: false, flightMode: 'STABILIZE', stageIndex: 0 }));
        await delay(80);
        const zeroFlightsCheck = await (await fetch(`${baseUrl}/api/flights`, { headers: opAuthHeaders })).json();
        assert.strictEqual(zeroFlightsCheck.flights.length, 0, 'Bench arming at 547m MSL must not fabricate a flight record');

        dashEvents.length = 0;
        devWs2.send(JSON.stringify({ ...fixtures.validBatteryAndTakeoff, deviceId: TEST_DEVICE_ID }));
        await delay(100);
        devWs2.send(JSON.stringify({ ...fixtures.confirmedLandingDisarmed, deviceId: TEST_DEVICE_ID }));
        const fltEvt = await waitForEvent(dashEvents, 'flight:completed');
        assert.strictEqual(fltEvt.flight.storageType, 'MongoDB Atlas');
        assert.strictEqual(fltEvt.flight.missionCode, createdMission.id);

        const flightsRes = await (await fetch(`${baseUrl}/api/flights`, { headers: opAuthHeaders })).json();
        assert.strictEqual(flightsRes.flights.length, 1);
        const oneFlightRes = await fetch(`${baseUrl}/api/flights/${fltEvt.flight.flightId}`, { headers: opAuthHeaders });
        assert.strictEqual(oneFlightRes.status, 200);
        console.log('[PASS] 8 & 9. Mission CRUD (400/201/200) + Flight history MongoDB persistence & flight:completed');

        // Delete mission cleanup test
        const delRes = await fetch(`${baseUrl}/api/missions/${createdMission.id}`, { method: 'DELETE', headers: opAuthHeaders });
        assert.strictEqual(delRes.status, 200);
        const missingMisRes = await fetch(`${baseUrl}/api/missions/${createdMission.id}`, { headers: opAuthHeaders });
        assert.strictEqual(missingMisRes.status, 404);

        // 10. Alert Persistence + PATCH /api/alerts/:id/read + Sampled Telemetry History
        const alertsJson = await (await fetch(`${baseUrl}/api/alerts`, { headers: opAuthHeaders })).json();
        assert.ok(alertsJson.alerts.length >= 1, 'Expected persisted MongoDB alerts');
        const unreadTarget = alertsJson.alerts[0];
        const readRes = await fetch(`${baseUrl}/api/alerts/${unreadTarget.id}/read`, { method: 'PATCH', headers: opAuthHeaders });
        assert.strictEqual(readRes.status, 200);
        assert.strictEqual((await readRes.json()).alert.read, true);

        const histRes = await (await fetch(`${baseUrl}/api/telemetry/history?limit=10`, { headers: opAuthHeaders })).json();
        assert.ok(histRes.count >= 1, 'Expected sampled telemetry history record');
        console.log('[PASS] 10. Alert MongoDB persistence, PATCH /read & sampled telemetry history');

        // 11. Socket.IO Reconnection Verification (brief disconnect + auto reconnect)
        dashSock.disconnect();
        await delay(100);
        const reconnected = await new Promise((resolve) => {
            dashSock.once('connect', () => resolve(true));
            dashSock.connect();
        });
        assert.strictEqual(reconnected, true);
        console.log('[PASS] 11. Dashboard Socket.IO reconnection verified');

        // 12. FlySky FS-i6S RC Input vs RSSI + SimonK 30A PWM vs ESC RPM End-to-End Verification
        {
            // 12a. Validator rejects out-of-range RC channels & never infers RPM from PWM
            const badRc = validateAndNormalizeTelemetry({
                timestampMs: 51000,
                rcChannels: [1500, 9999, 1000, 1500]
            }, TEST_DEVICE_ID);
            assert.strictEqual(badRc.ok, false, 'Out-of-range rcChannels element 9999 must be rejected');

            const zeroPwmNorm = validateAndNormalizeTelemetry({
                timestampMs: 51100,
                servoOutputsUs: [0, 0, 0, 0, 1500, 1500, 1500, 1500],
                rpm: null
            }, TEST_DEVICE_ID);
            assert.strictEqual(zeroPwmNorm.ok, true);
            assert.strictEqual(zeroPwmNorm.normalized.motorOutputsValid, false, 'All-zero motor PWM must NOT be marked active');
            assert.strictEqual(zeroPwmNorm.normalized.rpm, null);

            // 12b. Live WS /device -> Socket.IO: Valid RC channels + missing RSSI (255/null) + valid SimonK PWM without ESC RPM
            dashEvents.length = 0;
            devWs2.send(JSON.stringify({ ...fixtures.flySkyRcNoRssiSimonKPwm, deviceId: TEST_DEVICE_ID }));
            const rcNoRssiUpd = await waitForEvent(dashEvents, 'telemetry:update', (t) => t.rcLink && t.rcLink.status === 'RC Input Detected' && t.rssiDbm === null);
            assert.strictEqual(rcNoRssiUpd.rcLink.status, 'RC Input Detected');
            assert.strictEqual(rcNoRssiUpd.rcLink.rssiStatus, 'RSSI Unavailable');
            assert.strictEqual(rcNoRssiUpd.rssiDbm, null);
            assert.strictEqual(rcNoRssiUpd.rcChannelCount, 8);
            assert.strictEqual(rcNoRssiUpd.rcValidChannelCount, 8);
            assert.strictEqual(rcNoRssiUpd.escMotors.status, 'PWM Output Detected');
            assert.strictEqual(rcNoRssiUpd.escMotors.motorPwmStatus, 'Motor PWM Output Detected');
            assert.strictEqual(rcNoRssiUpd.escMotors.escRpmStatus, 'ESC RPM Telemetry Unavailable');
            assert.strictEqual(rcNoRssiUpd.rpm, null, 'SimonK PWM must never fabricate RPM');

            // 12c. Valid RC channels + valid RSSI + real ESC RPM
            dashEvents.length = 0;
            devWs2.send(JSON.stringify({ ...fixtures.flySkyRcWithRssiAndEscRpm, deviceId: TEST_DEVICE_ID }));
            const rcWithRssiUpd = await waitForEvent(dashEvents, 'telemetry:update', (t) => t.rssiDbm === -61 && Array.isArray(t.rpm));
            assert.strictEqual(rcWithRssiUpd.rcLink.status, 'RC Input Detected');
            assert.strictEqual(rcWithRssiUpd.rcLink.rssiStatus, 'RSSI Available');
            assert.strictEqual(rcWithRssiUpd.escMotors.status, 'Connected');
            assert.strictEqual(rcWithRssiUpd.escMotors.motorPwmStatus, 'Motor PWM Output Detected');
            assert.strictEqual(rcWithRssiUpd.escMotors.escRpmStatus, 'ESC RPM Telemetry Available');

            // 12d. TX/RX off / failsafe (RC Input Lost) + invalid all-zero PWM
            dashEvents.length = 0;
            devWs2.send(JSON.stringify({ ...fixtures.flySkyRcInputLost, deviceId: TEST_DEVICE_ID }));
            const rcLostUpd = await waitForEvent(dashEvents, 'telemetry:update', (t) => t.rcLink && t.rcLink.status === 'RC Input Lost');
            assert.strictEqual(rcLostUpd.rcLink.status, 'RC Input Lost');
            assert.strictEqual(rcLostUpd.rcInputValid, false);
            assert.strictEqual(rcLostUpd.escMotors.status, 'Unavailable');
            assert.strictEqual(rcLostUpd.escMotors.motorPwmStatus, 'Motor PWM Output Unavailable');
            assert.strictEqual(rcLostUpd.rpm, null);

            // 12e. Stale RC and stale SERVO updates (>5s age while HEARTBEAT remains fresh)
            dashEvents.length = 0;
            devWs2.send(JSON.stringify({
                ...fixtures.flySkyRcNoRssiSimonKPwm,
                deviceId: TEST_DEVICE_ID,
                timestampMs: 59000,
                rcAgeMs: 6500,
                rcInputAgeMs: 6500,
                servoAgeMs: 6500
            }));
            const staleSubUpd = await waitForEvent(dashEvents, 'telemetry:update', (t) => t.rcLink && t.rcLink.status === 'Stale Data');
            assert.strictEqual(staleSubUpd.rcLink.status, 'Stale Data');
            assert.strictEqual(staleSubUpd.escMotors.status, 'Stale Data');
            assert.strictEqual(staleSubUpd.escMotors.motorPwmStatus, 'Stale Data');

            // 12f. Disconnected state evaluators
            const rcDisc = evaluateRcLinkState({ wsOpen: false, isStale: false, isRcStale: false, isRssiStale: false, rcInputValid: true, rssiDbm: -61 });
            const escDisc = evaluateEscMotorsState({ wsOpen: false, isStale: false, isServoStale: false, isEscRpmStale: false, motorOutputsUs: [1000, 1000, 1000, 1000], hasValidMotorPwm: true, rpm: null });
            assert.strictEqual(rcDisc.status, 'Disconnected');
            assert.strictEqual(escDisc.status, 'Disconnected');
            console.log('[PASS] 12. FlySky FS-i6S (RC vs RSSI, failsafe, stale) & SimonK 30A ESC (PWM vs RPM, invalid, stale)');
        }

        // 13. IR Medicine Payload Sensor validation, Socket.IO forwarding, disconnect & staleness
        {
            const validPresent = validateAndNormalizeTelemetry({
                timestampMs: 60000,
                payload: {
                    medicineStatus: 'PRESENT',
                    sensorConnected: true,
                    sensorValid: true,
                    sensorMode: 'digital_with_sense',
                    sampleAgeMs: 40
                }
            }, TEST_DEVICE_ID);
            assert.strictEqual(validPresent.ok, true);
            assert.strictEqual(validPresent.normalized.payload.medicineStatus, 'PRESENT');
            assert.strictEqual(validPresent.normalized.payload.sensorConnected, true);

            // Disconnected sensor must never report ABSENT
            const disconnectedClaimingAbsent = validateAndNormalizeTelemetry({
                timestampMs: 60050,
                payload: {
                    medicineStatus: 'ABSENT',
                    sensorConnected: false,
                    sensorValid: true,
                    sensorMode: 'digital_with_sense'
                }
            }, TEST_DEVICE_ID);
            assert.strictEqual(disconnectedClaimingAbsent.ok, true);
            assert.strictEqual(disconnectedClaimingAbsent.normalized.payload.medicineStatus, 'UNKNOWN');
            assert.strictEqual(disconnectedClaimingAbsent.normalized.payload.sensorConnected, false);
            assert.strictEqual(disconnectedClaimingAbsent.normalized.payload.sensorValid, false);

            // Malformed payload sensor fields must be rejected cleanly
            assert.strictEqual(validateAndNormalizeTelemetry({ timestampMs: 60100, payload: 'bad' }, TEST_DEVICE_ID).ok, false);
            assert.strictEqual(validateAndNormalizeTelemetry({ timestampMs: 60100, payload: { medicineStatus: 'INVALID_STATE' } }, TEST_DEVICE_ID).ok, false);
            assert.strictEqual(validateAndNormalizeTelemetry({ timestampMs: 60100, payload: { medicineStatus: 'PRESENT', sensorConnected: 'yes' } }, TEST_DEVICE_ID).ok, false);
            assert.strictEqual(validateAndNormalizeTelemetry({ timestampMs: 60100, payload: { medicineStatus: 'PRESENT', lastUpdatedAt: 'not-a-timestamp' } }, TEST_DEVICE_ID).ok, false);

            // Live WS -> Socket.IO PRESENT -> ABSENT -> stale -> disconnected
            dashEvents.length = 0;
            devWs2.send(JSON.stringify({
                ...fixtures.flySkyRcNoRssiSimonKPwm,
                deviceId: TEST_DEVICE_ID,
                timestampMs: 61000,
                payload: {
                    medicineStatus: 'PRESENT',
                    sensorConnected: true,
                    sensorValid: true,
                    sensorMode: 'digital_with_sense',
                    sampleAgeMs: 25
                }
            }));
            const irPresentUpd = await waitForEvent(dashEvents, 'telemetry:update', (t) => t.payload && t.payload.medicineStatus === 'PRESENT');
            assert.strictEqual(irPresentUpd.payload.sensorConnected, true);
            assert.strictEqual(irPresentUpd.payload.sensorValid, true);
            assert.ok(typeof irPresentUpd.payload.lastUpdatedAt === 'string');
            assert.ok(typeof irPresentUpd.payload.lastChangedAt === 'string');

            dashEvents.length = 0;
            devWs2.send(JSON.stringify({
                ...fixtures.flySkyRcNoRssiSimonKPwm,
                deviceId: TEST_DEVICE_ID,
                timestampMs: 61500,
                payload: {
                    medicineStatus: 'ABSENT',
                    sensorConnected: true,
                    sensorValid: true,
                    sensorMode: 'digital_with_sense',
                    sampleAgeMs: 20,
                    changedAgoMs: 20
                }
            }));
            const irAbsentUpd = await waitForEvent(dashEvents, 'telemetry:update', (t) => t.payload && t.payload.medicineStatus === 'ABSENT');
            assert.strictEqual(irAbsentUpd.payloadStatus, 'Medicine Absent');

            // Stale sensor reading (>5s age) degrades medicineStatus cleanly to UNKNOWN
            dashEvents.length = 0;
            devWs2.send(JSON.stringify({
                ...fixtures.flySkyRcNoRssiSimonKPwm,
                deviceId: TEST_DEVICE_ID,
                timestampMs: 68000,
                payload: {
                    medicineStatus: 'ABSENT',
                    sensorConnected: true,
                    sensorValid: true,
                    sensorMode: 'digital_with_sense',
                    sampleAgeMs: 6500
                }
            }));
            const irStaleUpd = await waitForEvent(dashEvents, 'telemetry:update', (t) => t.payload && t.payload.isStale === true && t.payload.medicineStatus === 'UNKNOWN');
            assert.strictEqual(irStaleUpd.payload.sensorConnected, false);
            assert.strictEqual(irStaleUpd.payload.sensorValid, false);

            // Unverified polarity packet (sensorConnected:true, sensorValid:false, digital_explicit) stays safely UNKNOWN
            dashEvents.length = 0;
            devWs2.send(JSON.stringify({
                ...fixtures.flySkyRcNoRssiSimonKPwm,
                deviceId: TEST_DEVICE_ID,
                timestampMs: 68500,
                payload: {
                    medicineStatus: 'UNKNOWN',
                    sensorConnected: true,
                    sensorValid: false,
                    sensorMode: 'digital_explicit',
                    sampleAgeMs: 25,
                    lastUpdatedAt: null,
                    lastChangedAt: null
                }
            }));
            const irUnverifiedUpd = await waitForEvent(dashEvents, 'telemetry:update', (t) => t.payload && t.payload.sensorMode === 'digital_explicit' && t.payload.sensorValid === false);
            assert.strictEqual(irUnverifiedUpd.payload.medicineStatus, 'UNKNOWN');
            assert.strictEqual(irUnverifiedUpd.payload.sensorConnected, false);

            // Verified digital_explicit packet with explicit ISO timestamps & sampleAgeMs propagates cleanly
            dashEvents.length = 0;
            devWs2.send(JSON.stringify({
                ...fixtures.flySkyRcNoRssiSimonKPwm,
                deviceId: TEST_DEVICE_ID,
                timestampMs: 68750,
                payload: {
                    medicineStatus: 'PRESENT',
                    sensorConnected: true,
                    sensorValid: true,
                    sensorMode: 'digital_explicit',
                    sampleAgeMs: 15,
                    changedAgoMs: 15,
                    lastUpdatedAt: new Date().toISOString(),
                    lastChangedAt: new Date().toISOString()
                }
            }));
            const irExplicitUpd = await waitForEvent(dashEvents, 'telemetry:update', (t) => t.payload && t.payload.sensorMode === 'digital_explicit' && t.payload.medicineStatus === 'PRESENT');
            assert.strictEqual(irExplicitUpd.payload.sensorConnected, true);
            assert.strictEqual(irExplicitUpd.payload.sensorValid, true);
            assert.strictEqual(irExplicitUpd.payloadStatus, 'Medicine Present');
            assert.ok(typeof irExplicitUpd.payload.lastUpdatedAt === 'string');
            assert.ok(typeof irExplicitUpd.payload.lastChangedAt === 'string');

            // Restoring fresh PRESENT then disconnecting WS must drop back to UNKNOWN
            dashEvents.length = 0;
            devWs2.send(JSON.stringify({
                ...fixtures.flySkyRcNoRssiSimonKPwm,
                deviceId: TEST_DEVICE_ID,
                timestampMs: 69000,
                payload: { medicineStatus: 'PRESENT', sensorConnected: true, sensorValid: true, sensorMode: 'analog_window', sampleAgeMs: 10 }
            }));
            await waitForEvent(dashEvents, 'telemetry:update', (t) => t.payload && t.payload.medicineStatus === 'PRESENT');

            devWs2.close();
            await waitForEvent(dashEvents, 'device:status', (d) => d.wsConnected === false);
            const afterDiscSnap = (await (await fetch(`${baseUrl}/api/telemetry/latest`, { headers: opAuthHeaders })).json()).telemetry;
            assert.strictEqual(afterDiscSnap.payload.medicineStatus, 'UNKNOWN');
            assert.strictEqual(afterDiscSnap.payload.sensorConnected, false);
            assert.strictEqual(afterDiscSnap.payload.sensorValid, false);
            console.log('[PASS] 13. IR Payload Sensor validation, Socket.IO PRESENT/ABSENT/stale/disconnect transitions verified');
        }

        if (devWs2.readyState === WebSocket.OPEN) devWs2.close();
        dashSock.disconnect();
    } finally {
        await appInstance.stop();
        await mongo.stop();
    }

    console.log('\n[ALL BACKEND TESTS PASSED]');
})();
