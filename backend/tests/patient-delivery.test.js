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
const Patient = require('../src/models/Patient');
const Mission = require('../src/models/Mission');
const Delivery = require('../src/models/Delivery');
const MedicineRequest = require('../src/models/MedicineRequest');

const TEST_DEVICE_TOKEN = 'test-dev-token-p2b-0123456789abcdef0123456789abcdef';
const TEST_OPERATOR_TOKEN = 'test-op-token-p2b-fedcba9876543210fedcba9876543210';
const TEST_OP_SESSION_SECRET = 'test-op-secret-p2b-00112233445566778899aabbccddeeff';
const TEST_DEVICE_ID = 'MEDICOPTER-01';
const TEST_ORIGIN = 'http://localhost:8787';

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
    const dbDir = fs.mkdtempSync(path.join(os.tmpdir(), 'medicopter-p2b-mongod-'));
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
        uri: `mongodb://127.0.0.1:${port}/medicopter_p2b_test`,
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

function createFakeFirebaseAuth() {
    const tokens = new Map();
    return {
        tokens,
        async verifyIdToken(idToken) {
            if (!tokens.has(idToken)) {
                const err = new Error('Invalid token');
                err.code = 'auth/argument-error';
                throw err;
            }
            return tokens.get(idToken);
        }
    };
}

function connectDeviceWs(url, headers = {}) {
    return new Promise((resolve, reject) => {
        const ws = new WebSocket(url, { headers });
        ws.once('open', () => resolve(ws));
        ws.once('unexpected-response', (_req, res) => {
            reject(new Error(`WS Upgrade Rejected HTTP ${res.statusCode}`));
        });
        ws.once('error', reject);
    });
}

function connectSocket(url, { token, origin, listenEvents = [] } = {}) {
    return new Promise((resolve, reject) => {
        const sock = ioClient(url, {
            transports: ['websocket', 'polling'],
            extraHeaders: origin ? { Origin: origin } : {},
            auth: token ? { token } : undefined,
            reconnection: false
        });
        const events = [];
        for (const evt of listenEvents) {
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
        await delay(40);
    }
    throw new Error(`Timed out waiting for event '${evtName}'`);
}

function assertSanitizedPatientDelivery(d) {
    const str = JSON.stringify(d);
    for (const forbidden of [
        'phoneE164',
        'firebaseUid',
        'deviceId',
        'missionId',
        'patientId',
        'voltage',
        'batteryPct',
        'armed',
        'flightMode',
        'rpm',
        'servoOutputsUs',
        'rcChannels',
        'rssiDbm',
        'wifiRssiDbm',
        'eta',
        'distanceRemaining',
        'routeProgress',
        'alerts'
    ]) {
        assert.ok(!Object.prototype.hasOwnProperty.call(d, forbidden), `Patient delivery DTO must NOT expose '${forbidden}'`);
        if (d.tracking) {
            assert.ok(!Object.prototype.hasOwnProperty.call(d.tracking, forbidden), `Tracking DTO must NOT expose '${forbidden}'`);
        }
    }
    assert.ok(!str.includes('MEDICOPTER-01'), 'Patient delivery DTO must not leak raw hardware deviceId');
    assert.ok(!str.includes('+9198'), 'Patient delivery DTO must not leak patient phone number');
}

(async () => {
    process.env.LOG_LEVEL = 'silent';

    const mongo = await startEphemeralMongod();
    const TEST_PAT_JWT_SECRET = 'test-delivery-patient-jwt-secret-0123456789abcdef';
    const appInstance = createBackendApp(
        {
            port: 0,
            nodeEnv: 'test',
            mongodbUri: mongo.uri,
            dbConnectTimeoutMs: 5000,
            deviceToken: TEST_DEVICE_TOKEN,
            operatorToken: TEST_OPERATOR_TOKEN,
            operatorSessionSecret: TEST_OP_SESSION_SECRET,
            patientJwtSecret: TEST_PAT_JWT_SECRET,
            defaultDeviceId: TEST_DEVICE_ID,
            allowedDeviceIds: [TEST_DEVICE_ID, 'MEDICOPTER-02', 'MEDICOPTER-03'],
            allowedOrigins: [TEST_ORIGIN],
            staleThresholdMs: 600
        }
    );

    try {
        const { port } = await appInstance.start();
        const baseUrl = `http://127.0.0.1:${port}`;
        const wsDeviceUrl = `ws://127.0.0.1:${port}/device`;

        await Promise.all([Patient.deleteMany({}), Mission.deleteMany({}), Delivery.deleteMany({}), MedicineRequest.deleteMany({})]);

        // Seed distinct enrolled patients (A active, B active, C active, SUSP suspended)
        const [patA, patB, patC] = await Patient.create([
            { patientId: 'PAT-A', phoneE164: '+919811111111', displayName: 'Patient Alpha', languagePref: 'en', status: 'active' },
            { patientId: 'PAT-B', phoneE164: '+919822222222', displayName: 'Patient Beta', languagePref: 'hi', status: 'active' },
            { patientId: 'PAT-C', phoneE164: '+919844444444', displayName: 'Patient Gamma', languagePref: 'en', status: 'active' },
            { patientId: 'PAT-SUSP', phoneE164: '+919833333333', displayName: 'Patient Suspended', languagePref: 'en', status: 'suspended' }
        ]);

        const tokPatientA = (await appInstance.patientAuthService.createSessionForPatient(patA)).tokens.accessToken;
        const tokPatientB = (await appInstance.patientAuthService.createSessionForPatient(patB)).tokens.accessToken;
        const tokPatientC = (await appInstance.patientAuthService.createSessionForPatient(patC)).tokens.accessToken;

        // Sign in operator
        const opLoginRes = await fetch(`${baseUrl}/api/auth/login`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ token: TEST_OPERATOR_TOKEN })
        });
        assert.strictEqual(opLoginRes.status, 200);
        const opSessionToken = (await opLoginRes.json()).sessionToken;
        const opHeaders = { 'Content-Type': 'application/json', Authorization: `Bearer ${opSessionToken}` };
        const patAHeaders = { Authorization: `Bearer ${tokPatientA}` };
        const patBHeaders = { Authorization: `Bearer ${tokPatientB}` };

        // Create operator missions (one Active/Saved Config, one Cancelled)
        const mis1Res = await fetch(`${baseUrl}/api/missions`, {
            method: 'POST',
            headers: opHeaders,
            body: JSON.stringify({
                title: 'Insulin Cold-Chain Drop',
                destinationName: 'Bhopal Clinic Wing B',
                lat: 23.2599,
                lng: 77.4126,
                payloadName: 'Medical Cooler #1',
                priority: 'Critical'
            })
        });
        assert.strictEqual(mis1Res.status, 201);
        const mis1 = (await mis1Res.json()).mission;

        const mis2Res = await fetch(`${baseUrl}/api/missions`, {
            method: 'POST',
            headers: opHeaders,
            body: JSON.stringify({
                title: 'Cancelled Supply Mission',
                destinationName: 'West Ward',
                lat: 23.21,
                lng: 77.39,
                payloadName: 'Bandages',
                status: 'Cancelled'
            })
        });
        const mis2 = (await mis2Res.json()).mission;

        // 1. Pre-assignment auth & validation checks on /api/deliveries & /api/patient/deliveries
        assert.strictEqual((await fetch(`${baseUrl}/api/patient/deliveries/current`)).status, 401);
        assert.strictEqual((await fetch(`${baseUrl}/api/patient/deliveries/current`, { headers: { Authorization: `Bearer ${opSessionToken}` } })).status, 401);
        assert.strictEqual((await fetch(`${baseUrl}/api/patient/deliveries/current`, { headers: { Authorization: `Bearer ${TEST_DEVICE_TOKEN}` } })).status, 401);

        assert.strictEqual((await fetch(`${baseUrl}/api/deliveries`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status, 401);
        assert.strictEqual((await fetch(`${baseUrl}/api/deliveries`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokPatientA}` }, body: JSON.stringify({ patientId: 'PAT-A', missionId: mis1.id }) })).status, 401);
        assert.strictEqual((await fetch(`${baseUrl}/api/deliveries`, { headers: patAHeaders })).status, 401);

        // Patient A & B initially have empty active delivery
        const emptyCurRes = await fetch(`${baseUrl}/api/patient/deliveries/current`, { headers: patAHeaders });
        assert.strictEqual(emptyCurRes.status, 200);
        const emptyCurJson = await emptyCurRes.json();
        assert.strictEqual(emptyCurJson.hasActiveDelivery, false);
        assert.strictEqual(emptyCurJson.delivery, null);

        // Invalid references rejected
        assert.strictEqual((await fetch(`${baseUrl}/api/deliveries`, { method: 'POST', headers: opHeaders, body: JSON.stringify({ patientId: 'PAT-MISSING', missionId: mis1.id }) })).status, 404);
        assert.strictEqual((await fetch(`${baseUrl}/api/deliveries`, { method: 'POST', headers: opHeaders, body: JSON.stringify({ patientId: 'PAT-SUSP', missionId: mis1.id }) })).status, 409);
        assert.strictEqual((await fetch(`${baseUrl}/api/deliveries`, { method: 'POST', headers: opHeaders, body: JSON.stringify({ patientId: 'PAT-A', missionId: 'OP-999' }) })).status, 404);
        assert.strictEqual((await fetch(`${baseUrl}/api/deliveries`, { method: 'POST', headers: opHeaders, body: JSON.stringify({ patientId: 'PAT-A', missionId: mis2.id }) })).status, 409);
        assert.strictEqual((await fetch(`${baseUrl}/api/deliveries`, { method: 'POST', headers: opHeaders, body: JSON.stringify({ patientId: 'PAT-A', missionId: mis1.id, deviceId: 'UNKNOWN-DRONE' }) })).status, 400);
        console.log('[PASS] 1. Auth isolation (patient/operator/device) & assignment validation checks verified');

        // 2. Prior unrelated flight GPS on MEDICOPTER-01 MUST NOT leak to a later delivery assignment
        const preWs = await connectDeviceWs(wsDeviceUrl, { 'x-device-token': TEST_DEVICE_TOKEN, 'x-device-id': TEST_DEVICE_ID });
        preWs.send(JSON.stringify({
            timestampMs: 1000,
            gpsFix: '3D Fix',
            satellites: 10,
            hdop: 0.9,
            lat: 23.11111,
            lng: 77.11111,
            heading: 90,
            armed: false,
            flightMode: 'LOITER'
        }));
        await delay(100);
        preWs.close();
        await delay(80);

        // 3. Concurrent assignment conflict safety + successful operator assignment
        const [conc1, conc2] = await Promise.all([
            fetch(`${baseUrl}/api/deliveries`, { method: 'POST', headers: opHeaders, body: JSON.stringify({ patientId: 'PAT-A', missionId: mis1.id, deviceId: TEST_DEVICE_ID }) }),
            fetch(`${baseUrl}/api/deliveries`, { method: 'POST', headers: opHeaders, body: JSON.stringify({ patientId: 'PAT-A', missionId: mis1.id, deviceId: TEST_DEVICE_ID }) })
        ]);
        const statuses = [conc1.status, conc2.status].sort();
        assert.deepStrictEqual(statuses, [201, 409], 'Concurrent duplicate assignment must yield one 201 and one 409 conflict');
        const createdDel = (await (conc1.status === 201 ? conc1 : conc2).json()).delivery;
        assert.ok(createdDel.deliveryId.startsWith('DEL-'));
        assert.strictEqual(createdDel.status, 'assigned');

        // Different patient cannot also be assigned the same currently-assigned drone
        const devConflictRes = await fetch(`${baseUrl}/api/deliveries`, {
            method: 'POST',
            headers: opHeaders,
            body: JSON.stringify({ patientId: 'PAT-B', missionId: mis1.id, deviceId: TEST_DEVICE_ID })
        });
        assert.strictEqual(devConflictRes.status, 409);

        // Operator can view/list deliveries
        const opListRes = await fetch(`${baseUrl}/api/deliveries?patientId=PAT-A`, { headers: opHeaders });
        assert.strictEqual(opListRes.status, 200);
        assert.strictEqual((await opListRes.json()).count, 1);

        // Cross-patient isolation (Patient B cannot read Patient A's delivery -> 404 identical to nonexistent)
        const patBReadA = await fetch(`${baseUrl}/api/patient/deliveries/${createdDel.deliveryId}`, { headers: patBHeaders });
        const patBReadMissing = await fetch(`${baseUrl}/api/patient/deliveries/DEL-20261205-FFFFFF`, { headers: patBHeaders });
        assert.strictEqual(patBReadA.status, 404);
        assert.strictEqual(patBReadMissing.status, 404);
        assert.deepStrictEqual(await patBReadA.json(), await patBReadMissing.json(), 'Owned-by-other and nonexistent IDs must return indistinguishable 404');

        // Patient A reads current delivery while drone is OFFLINE: must NOT leak pre-assignment 23.11111 coord!
        const curOfflineBeforeFix = await (await fetch(`${baseUrl}/api/patient/deliveries/current`, { headers: patAHeaders })).json();
        assert.strictEqual(curOfflineBeforeFix.hasActiveDelivery, true);
        assert.strictEqual(curOfflineBeforeFix.delivery.tracking.state, 'OFFLINE');
        assert.strictEqual(curOfflineBeforeFix.delivery.tracking.available, false);
        assert.strictEqual(curOfflineBeforeFix.delivery.tracking.lat, null);
        assert.strictEqual(curOfflineBeforeFix.delivery.tracking.lng, null);
        assertSanitizedPatientDelivery(curOfflineBeforeFix.delivery);
        console.log('[PASS] 2. Concurrent assignment conflict guard, pre-assignment GPS isolation & cross-patient 404 parity verified');

        // 4. Connect Socket.IO: operator '/', Patient A '/patient', Patient B '/patient'
        const { sock: dashSock, events: dashEvents } = await connectSocket(baseUrl, {
            token: opSessionToken,
            origin: TEST_ORIGIN,
            listenEvents: ['telemetry:update', 'delivery:tracking', 'delivery:status', 'delivery:current']
        });
        const { sock: patASock, events: patAEvents } = await connectSocket(`${baseUrl}/patient`, {
            token: tokPatientA,
            listenEvents: ['delivery:current', 'delivery:tracking', 'delivery:status', 'telemetry:update', 'alert:new', 'mission:update', 'device:status']
        });
        const { sock: patBSock, events: patBEvents } = await connectSocket(`${baseUrl}/patient`, {
            token: tokPatientB,
            listenEvents: ['delivery:current', 'delivery:tracking', 'delivery:status', 'telemetry:update', 'alert:new', 'mission:update', 'device:status']
        });

        // Initial delivery:current push verified
        const patAInit = await waitForEvent(patAEvents, 'delivery:current');
        assert.strictEqual(patAInit.hasActiveDelivery, true);
        assert.strictEqual(patAInit.delivery.deliveryId, createdDel.deliveryId);
        const patBInit = await waitForEvent(patBEvents, 'delivery:current');
        assert.strictEqual(patBInit.hasActiveDelivery, false);

        // Patient B attempts to subscribe to Patient A's deliveryId -> rejected!
        const subDeny = await new Promise((resolve) => {
            patBSock.emit('delivery:subscribe', { deliveryId: createdDel.deliveryId, patientId: 'PAT-A', room: 'patient:PAT-A' }, resolve);
        });
        assert.strictEqual(subDeny.ok, false);
        assert.strictEqual(subDeny.code, 'DELIVERY_NOT_FOUND');

        // Unauthenticated / operator / device sockets rejected by /patient namespace
        await assert.rejects(() => connectSocket(`${baseUrl}/patient`, {}));
        await assert.rejects(() => connectSocket(`${baseUrl}/patient`, { token: opSessionToken }));
        await assert.rejects(() => connectSocket(`${baseUrl}/patient`, { token: TEST_DEVICE_TOKEN }));

        // Operator transitions delivery status -> dispatched -> in_transit
        patAEvents.length = 0;
        patBEvents.length = 0;
        dashEvents.length = 0;
        const dispRes = await fetch(`${baseUrl}/api/deliveries/${createdDel.deliveryId}/status`, {
            method: 'PATCH',
            headers: opHeaders,
            body: JSON.stringify({ status: 'dispatched' })
        });
        assert.strictEqual(dispRes.status, 200);
        const statusEvt = await waitForEvent(patAEvents, 'delivery:status', (p) => p.delivery && p.delivery.status === 'dispatched');
        assertSanitizedPatientDelivery(statusEvt.delivery);
        await fetch(`${baseUrl}/api/deliveries/${createdDel.deliveryId}/status`, {
            method: 'PATCH',
            headers: opHeaders,
            body: JSON.stringify({ status: 'in_transit' })
        });
        await waitForEvent(patAEvents, 'delivery:status', (p) => p.delivery && p.delivery.status === 'in_transit');

        // 5. Connect real ESP32 /device WS: invalid GPS (0,0 No Fix) -> NOT live; valid GPS -> LIVE
        const devWs = await connectDeviceWs(wsDeviceUrl, { 'x-device-token': TEST_DEVICE_TOKEN, 'x-device-id': TEST_DEVICE_ID });
        patAEvents.length = 0;
        devWs.send(JSON.stringify({
            timestampMs: 5000,
            armed: true,
            flightMode: 'AUTO',
            gpsFix: 'No Fix',
            satellites: 2,
            lat: 0.0,
            lng: 0.0,
            voltage: 15.6,
            batteryPct: 88,
            rpm: [4100, 4100, 4100, 4100]
        }));
        await waitForEvent(patAEvents, 'delivery:tracking');
        const noFixCur = (await (await fetch(`${baseUrl}/api/patient/deliveries/current`, { headers: patAHeaders })).json()).delivery;
        assert.strictEqual(noFixCur.tracking.available, false);
        assert.strictEqual(noFixCur.tracking.lat, null);
        assert.strictEqual(noFixCur.tracking.lng, null);
        assertSanitizedPatientDelivery(noFixCur);

        // Valid live GPS
        patAEvents.length = 0;
        dashEvents.length = 0;
        devWs.send(JSON.stringify({
            timestampMs: 6500,
            armed: true,
            flightMode: 'AUTO',
            gpsFix: '3D Fix',
            satellites: 11,
            hdop: 0.85,
            lat: 23.2355,
            lng: 77.4288,
            heading: 142,
            voltage: 15.4,
            batteryPct: 85,
            rpm: [4200, 4210, 4195, 4205],
            wifiRssiDbm: -42
        }));
        const liveTrackEvt = await waitForEvent(patAEvents, 'delivery:tracking', (p) => p.delivery && p.delivery.tracking && p.delivery.tracking.state === 'LIVE');
        assert.strictEqual(liveTrackEvt.delivery.tracking.available, true);
        assert.strictEqual(liveTrackEvt.delivery.tracking.lat, 23.2355);
        assert.strictEqual(liveTrackEvt.delivery.tracking.lng, 77.4288);
        assert.strictEqual(liveTrackEvt.delivery.tracking.heading, 142);
        assert.ok(typeof liveTrackEvt.delivery.tracking.updatedAt === 'string');
        assertSanitizedPatientDelivery(liveTrackEvt.delivery);
        const liveUpdatedAt = liveTrackEvt.delivery.tracking.updatedAt;

        // Verify isolation across sockets:
        // - Patient B received ZERO tracking/status/operator events
        // - Patient A received ZERO operator events (telemetry:update, alert:new, etc.)
        // - Operator '/' received telemetry:update but ZERO patient delivery events
        await waitForEvent(dashEvents, 'telemetry:update', (t) => t.lat === 23.2355);
        assert.strictEqual(patBEvents.filter((e) => e.evt === 'delivery:tracking' || e.evt === 'delivery:status').length, 0, 'Patient B must NEVER receive Patient A events');
        assert.strictEqual(patAEvents.filter((e) => e.evt === 'telemetry:update' || e.evt === 'alert:new' || e.evt === 'mission:update' || e.evt === 'device:status').length, 0, 'Patient socket must NEVER receive operator events');
        assert.strictEqual(dashEvents.filter((e) => e.evt === 'delivery:tracking' || e.evt === 'delivery:status' || e.evt === 'delivery:current').length, 0, 'Operator dashboard socket must NEVER receive patient delivery events');
        console.log('[PASS] 3. Live GPS tracking & strict /patient vs / Socket.IO isolation verified');

        // 6. Stale transition (> 600ms staleThresholdMs): retains last known coord with original timestamp, state='STALE', available=false
        patAEvents.length = 0;
        const staleEvt = await waitForEvent(patAEvents, 'delivery:tracking', (p) => p.delivery && p.delivery.tracking && p.delivery.tracking.state === 'STALE', 3000);
        assert.strictEqual(staleEvt.delivery.tracking.available, false);
        assert.strictEqual(staleEvt.delivery.tracking.lat, 23.2355);
        assert.strictEqual(staleEvt.delivery.tracking.lng, 77.4288);
        assert.strictEqual(staleEvt.delivery.tracking.updatedAt, liveUpdatedAt, 'Stale state must preserve original location timestamp');

        // 7. Offline transition (device WS disconnect): state='OFFLINE', available=false, retains last valid coord
        patAEvents.length = 0;
        devWs.close();
        const offEvt = await waitForEvent(patAEvents, 'delivery:tracking', (p) => p.delivery && p.delivery.tracking && p.delivery.tracking.state === 'OFFLINE');
        assert.strictEqual(offEvt.delivery.tracking.available, false);
        assert.strictEqual(offEvt.delivery.tracking.lat, 23.2355);
        assert.strictEqual(offEvt.delivery.tracking.updatedAt, liveUpdatedAt);
        console.log('[PASS] 4. STALE and OFFLINE tracking transitions verified without forging live state');

        // 8. Complete Patient A's delivery, then verify history + post-completion coordinate withholding + PAT-B cancellation/history pagination
        const compRes = await fetch(`${baseUrl}/api/deliveries/${createdDel.deliveryId}/status`, {
            method: 'PATCH',
            headers: opHeaders,
            body: JSON.stringify({ status: 'completed' })
        });
        assert.strictEqual(compRes.status, 200);
        // Invalid transition after completion rejected
        const postCompFail = await fetch(`${baseUrl}/api/deliveries/${createdDel.deliveryId}/status`, {
            method: 'PATCH',
            headers: opHeaders,
            body: JSON.stringify({ status: 'in_transit' })
        });
        assert.strictEqual(postCompFail.status, 409);

        // Completed delivery must NOT expose live drone location
        const patACompDetail = (await (await fetch(`${baseUrl}/api/patient/deliveries/${createdDel.deliveryId}`, { headers: patAHeaders })).json()).delivery;
        assert.strictEqual(patACompDetail.status, 'completed');
        assert.strictEqual(patACompDetail.tracking.available, false);
        assert.strictEqual(patACompDetail.tracking.lat, null);

        // Assign + cancel delivery for Patient B so both patients have distinct history
        const delBRes = await fetch(`${baseUrl}/api/deliveries`, {
            method: 'POST',
            headers: opHeaders,
            body: JSON.stringify({ patientId: 'PAT-B', missionId: mis1.id, deviceId: TEST_DEVICE_ID })
        });
        assert.strictEqual(delBRes.status, 201);
        const delB = (await delBRes.json()).delivery;
        const cancelBRes = await fetch(`${baseUrl}/api/deliveries/${delB.deliveryId}/cancel`, {
            method: 'POST',
            headers: opHeaders,
            body: JSON.stringify({ reason: 'Weather hold' })
        });
        assert.strictEqual(cancelBRes.status, 200);
        assert.strictEqual((await cancelBRes.json()).delivery.status, 'cancelled');

        // History isolation & pagination
        const histARes = await (await fetch(`${baseUrl}/api/patient/deliveries/history?page=1&limit=10`, { headers: patAHeaders })).json();
        assert.strictEqual(histARes.total, 1);
        assert.strictEqual(histARes.deliveries[0].deliveryId, createdDel.deliveryId);
        assertSanitizedPatientDelivery(histARes.deliveries[0]);

        const histBRes = await (await fetch(`${baseUrl}/api/patient/deliveries/history?page=1&limit=10`, { headers: patBHeaders })).json();
        assert.strictEqual(histBRes.total, 1);
        assert.strictEqual(histBRes.deliveries[0].deliveryId, delB.deliveryId);
        assert.strictEqual(histBRes.deliveries[0].status, 'cancelled');
        console.log('[PASS] 5. Completion/cancellation lifecycle, post-completion GPS withholding & patient-scoped history verified');

        // 6. Patient Socket.IO reconnect resubscription + persisted last-known GPS across backend restart
        const del2Res = await fetch(`${baseUrl}/api/deliveries`, {
            method: 'POST',
            headers: opHeaders,
            body: JSON.stringify({ patientId: 'PAT-A', missionId: mis1.id, deviceId: 'MEDICOPTER-02' })
        });
        assert.strictEqual(del2Res.status, 201);
        const del2 = (await del2Res.json()).delivery;

        for (const nextStatus of ['dispatched', 'in_transit']) {
            const stRes = await fetch(`${baseUrl}/api/deliveries/${del2.deliveryId}/status`, {
                method: 'PATCH',
                headers: opHeaders,
                body: JSON.stringify({ status: nextStatus })
            });
            assert.strictEqual(stRes.status, 200);
        }

        // Simulate patient app disconnect & reconnect (background/resume)
        patASock.disconnect();
        const { sock: patAReconnectedSock, events: patAReconnEvents } = await connectSocket(`${baseUrl}/patient`, {
            token: tokPatientA,
            listenEvents: ['delivery:current', 'delivery:tracking', 'delivery:status']
        });
        const reconnInit = await waitForEvent(patAReconnEvents, 'delivery:current', (p) => p.hasActiveDelivery && p.delivery && p.delivery.deliveryId === del2.deliveryId);
        assertSanitizedPatientDelivery(reconnInit.delivery);

        const resubAck = await new Promise((resolve) => {
            patAReconnectedSock.emit('delivery:subscribe', { deliveryId: del2.deliveryId }, resolve);
        });
        assert.strictEqual(resubAck.ok, true);
        assert.strictEqual(resubAck.delivery.deliveryId, del2.deliveryId);
        assertSanitizedPatientDelivery(resubAck.delivery);

        const devWs2 = await connectDeviceWs(wsDeviceUrl, { 'x-device-token': TEST_DEVICE_TOKEN, 'x-device-id': 'MEDICOPTER-02' });
        patAReconnEvents.length = 0;
        devWs2.send(JSON.stringify({
            timestampMs: 9100,
            armed: true,
            flightMode: 'AUTO',
            gpsFix: '3D Fix',
            satellites: 10,
            hdop: 0.9,
            lat: 23.2566,
            lng: 77.4105,
            heading: 95,
            voltage: 15.2,
            batteryPct: 80,
            rpm: [4300, 4310, 4290, 4305],
            wifiRssiDbm: -48
        }));
        const reconnTrackEvt = await waitForEvent(
            patAReconnEvents,
            'delivery:tracking',
            (p) => p.delivery && p.delivery.deliveryId === del2.deliveryId && p.delivery.tracking && p.delivery.tracking.state === 'LIVE'
        );
        assert.strictEqual(reconnTrackEvt.delivery.tracking.lat, 23.2566);
        assert.strictEqual(reconnTrackEvt.delivery.tracking.lng, 77.4105);

        await fetch(`${baseUrl}/api/deliveries/${del2.deliveryId}/status`, {
            method: 'PATCH',
            headers: opHeaders,
            body: JSON.stringify({ status: 'arrived' })
        });
        const arrivedEvt = await waitForEvent(
            patAReconnEvents,
            'delivery:status',
            (p) => p.delivery && p.delivery.deliveryId === del2.deliveryId && p.delivery.status === 'arrived'
        );
        assertSanitizedPatientDelivery(arrivedEvt.delivery);

        // Wait briefly for throttled last-known coordinate persistence to commit
        const persistDeadline = Date.now() + 2000;
        let persistedDoc = null;
        while (Date.now() < persistDeadline) {
            persistedDoc = await Delivery.findOne({ deliveryId: del2.deliveryId }).lean();
            if (persistedDoc && persistedDoc.lastKnownLat != null) break;
            await new Promise((r) => setTimeout(r, 40));
        }
        assert.ok(persistedDoc && Math.abs(persistedDoc.lastKnownLat - 23.2566) < 0.0001, 'Delivery must persist lastKnownLat in MongoDB');
        assert.ok(persistedDoc && Math.abs(persistedDoc.lastKnownLng - 77.4105) < 0.0001, 'Delivery must persist lastKnownLng in MongoDB');
        assert.ok(persistedDoc.lastKnownAt instanceof Date, 'Delivery must persist original lastKnownAt timestamp');

        await new Promise((resolve) => {
            devWs2.once('close', resolve);
            devWs2.close();
        });
        patAReconnectedSock.disconnect();
        dashSock.disconnect();
        patBSock.disconnect();
        await appInstance.stop();

        // Simulate full backend restart against the same MongoDB database
        const restartedApp = createBackendApp(
            {
                port: 0,
                nodeEnv: 'test',
                mongodbUri: mongo.uri,
                dbConnectTimeoutMs: 5000,
                deviceToken: TEST_DEVICE_TOKEN,
                operatorToken: TEST_OPERATOR_TOKEN,
                operatorSessionSecret: TEST_OP_SESSION_SECRET,
                patientJwtSecret: TEST_PAT_JWT_SECRET,
                defaultDeviceId: TEST_DEVICE_ID,
                allowedDeviceIds: [TEST_DEVICE_ID, 'MEDICOPTER-02', 'MEDICOPTER-03'],
                allowedOrigins: [TEST_ORIGIN],
                staleThresholdMs: 600
            }
        );
        try {
            const { port: restartedPort } = await restartedApp.start();
            const restartedUrl = `http://127.0.0.1:${restartedPort}`;

            const curAfterRestart = await (await fetch(`${restartedUrl}/api/patient/deliveries/current`, { headers: patAHeaders })).json();
            assert.strictEqual(curAfterRestart.hasActiveDelivery, true);
            assert.strictEqual(curAfterRestart.delivery.deliveryId, del2.deliveryId);
            assert.strictEqual(curAfterRestart.delivery.status, 'arrived');
            assert.strictEqual(curAfterRestart.delivery.tracking.state, 'OFFLINE', 'Restarted backend without live WS must report OFFLINE');
            assert.strictEqual(curAfterRestart.delivery.tracking.available, false);
            assert.strictEqual(curAfterRestart.delivery.tracking.heading, null);
            assert.ok(Math.abs(curAfterRestart.delivery.tracking.lat - 23.2566) < 0.0001);
            assert.ok(Math.abs(curAfterRestart.delivery.tracking.lng - 77.4105) < 0.0001);
            assert.ok(curAfterRestart.delivery.tracking.updatedAt, 'Original lastKnownAt timestamp must be retained after restart');
            assertSanitizedPatientDelivery(curAfterRestart.delivery);

            // Socket.IO on restarted backend also emits sanitized OFFLINE tracking with persisted coords
            const { sock: patARestartSock, events: patARestartEvents } = await connectSocket(`${restartedUrl}/patient`, {
                token: tokPatientA,
                listenEvents: ['delivery:current']
            });
            const restartInitEvt = await waitForEvent(patARestartEvents, 'delivery:current', (p) => p.hasActiveDelivery);
            assert.strictEqual(restartInitEvt.delivery.tracking.state, 'OFFLINE');
            assert.strictEqual(restartInitEvt.delivery.tracking.available, false);
            assert.ok(Math.abs(restartInitEvt.delivery.tracking.lat - 23.2566) < 0.0001);
            patARestartSock.disconnect();

            // Completing delivery clears/withholds persisted coordinates
            const opLogin2 = await (await fetch(`${restartedUrl}/api/auth/login`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ token: TEST_OPERATOR_TOKEN })
            })).json();
            const comp2Res = await fetch(`${restartedUrl}/api/deliveries/${del2.deliveryId}/status`, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${opLogin2.sessionToken}` },
                body: JSON.stringify({ status: 'completed' })
            });
            assert.strictEqual(comp2Res.status, 200);
            const afterCompleteDetail = await (await fetch(`${restartedUrl}/api/patient/deliveries/${del2.deliveryId}`, { headers: patAHeaders })).json();
            assert.strictEqual(afterCompleteDetail.delivery.status, 'completed');
            assert.strictEqual(afterCompleteDetail.delivery.tracking.lat, null);
            assert.strictEqual(afterCompleteDetail.delivery.tracking.lng, null);
            assert.strictEqual(afterCompleteDetail.delivery.tracking.available, false);
            assert.strictEqual(afterCompleteDetail.delivery.tracking.state, 'OFFLINE');
            console.log('[PASS] 6. Patient Socket.IO reconnect resubscription & persisted OFFLINE GPS across restart verified');

            // 7. Linked MedicineRequest <-> Delivery Operations Integration (14 scenarios)
            const opHeaders2 = { 'Content-Type': 'application/json', Authorization: `Bearer ${opLogin2.sessionToken}` };
            const patAJsonHeaders = { 'Content-Type': 'application/json', ...patAHeaders };
            const patBJsonHeaders = { 'Content-Type': 'application/json', ...patBHeaders };
            const patCJsonHeaders = { 'Content-Type': 'application/json', Authorization: `Bearer ${tokPatientC}` };

            // Create saved missions specifically configured for MEDICOPTER-02 & MEDICOPTER-03
            const misDev2Res = await fetch(`${restartedUrl}/api/missions`, {
                method: 'POST',
                headers: opHeaders2,
                body: JSON.stringify({
                    deviceId: 'MEDICOPTER-02',
                    title: 'Drone 2 Cold-Chain Drop',
                    destinationName: 'East Clinic Helipad',
                    lat: 23.265,
                    lng: 77.432,
                    payloadName: 'Backup Vaccine Pack',
                    priority: 'Urgent'
                })
            });
            assert.strictEqual(misDev2Res.status, 201);
            const misDev2 = (await misDev2Res.json()).mission;

            const misDev3Res = await fetch(`${restartedUrl}/api/missions`, {
                method: 'POST',
                headers: opHeaders2,
                body: JSON.stringify({
                    deviceId: 'MEDICOPTER-03',
                    title: 'Drone 3 Rollback Test Mission',
                    destinationName: 'South Depot Helipad',
                    lat: 23.245,
                    lng: 77.412,
                    payloadName: 'Emergency Vial Kit',
                    priority: 'Urgent'
                })
            });
            assert.strictEqual(misDev3Res.status, 201);
            const misDev3 = (await misDev3Res.json()).mission;

            const submitPatReq = async (headers, name) => {
                const r = await fetch(`${restartedUrl}/api/patient/medicine-requests`, {
                    method: 'POST',
                    headers,
                    body: JSON.stringify({
                        medicineName: name,
                        strength: '500 mg',
                        medicineForm: 'tablet',
                        quantity: 2,
                        quantityUnit: 'strips',
                        deliveryAddress: '45 Lake View Colony, Sector 3',
                        locality: 'Arera Colony',
                        pinCode: '462016'
                    })
                });
                assert.strictEqual(r.status, 201);
                return (await r.json()).request;
            };

            const reqPend = await submitPatReq(patAJsonHeaders, 'Amoxicillin Pending');
            const reqUnder = await submitPatReq(patAJsonHeaders, 'Ibuprofen UnderReview');
            const reqRej = await submitPatReq(patAJsonHeaders, 'Cefixime Rejected');
            const reqApprA = await submitPatReq(patAJsonHeaders, 'Insulin Glargine ApprovedA');
            const reqApprB = await submitPatReq(patBJsonHeaders, 'Atropine ApprovedB');
            const reqRollback = await submitPatReq(patCJsonHeaders, 'Epinephrine Rollback');

            // Legacy/unassigned request has deliveryId: null
            assert.strictEqual(reqPend.deliveryId, null);

            await fetch(`${restartedUrl}/api/medicine-requests/${reqUnder.requestId}/status`, {
                method: 'PATCH', headers: opHeaders2, body: JSON.stringify({ status: 'under_review' })
            });
            await fetch(`${restartedUrl}/api/medicine-requests/${reqRej.requestId}/status`, {
                method: 'PATCH', headers: opHeaders2, body: JSON.stringify({ status: 'rejected', note: 'Out of stock' })
            });
            for (const apprReq of [reqApprA, reqApprB, reqRollback]) {
                const aRes = await fetch(`${restartedUrl}/api/medicine-requests/${apprReq.requestId}/status`, {
                    method: 'PATCH', headers: opHeaders2, body: JSON.stringify({ status: 'approved' })
                });
                assert.strictEqual(aRes.status, 200);
            }

            // Verify approving did not auto-create deliveries
            assert.strictEqual((await Delivery.findOne({ medicineRequestId: reqApprA.requestId })), null);

            // Scenario 4: non-approved request assignments rejected (409)
            for (const badReqId of [reqPend.requestId, reqUnder.requestId, reqRej.requestId]) {
                const badRes = await fetch(`${restartedUrl}/api/deliveries`, {
                    method: 'POST',
                    headers: opHeaders2,
                    body: JSON.stringify({ medicineRequestId: badReqId, missionId: mis1.id })
                });
                assert.strictEqual(badRes.status, 409, `Non-approved request ${badReqId} must be rejected`);
            }

            // Scenario 5: mismatched patientId rejected (409)
            const mismatchRes = await fetch(`${restartedUrl}/api/deliveries`, {
                method: 'POST',
                headers: opHeaders2,
                body: JSON.stringify({ medicineRequestId: reqApprA.requestId, patientId: 'PAT-B', missionId: mis1.id })
            });
            assert.strictEqual(mismatchRes.status, 409);

            // Scenario 6: unavailable mission (404 / 409) & mission/device mismatch (409)
            assert.strictEqual((await fetch(`${restartedUrl}/api/deliveries`, {
                method: 'POST', headers: opHeaders2, body: JSON.stringify({ medicineRequestId: reqApprA.requestId, missionId: 'OP-999' })
            })).status, 404);
            assert.strictEqual((await fetch(`${restartedUrl}/api/deliveries`, {
                method: 'POST', headers: opHeaders2, body: JSON.stringify({ medicineRequestId: reqApprA.requestId, missionId: mis2.id })
            })).status, 409);
            assert.strictEqual((await fetch(`${restartedUrl}/api/deliveries`, {
                method: 'POST', headers: opHeaders2, body: JSON.stringify({ medicineRequestId: reqApprA.requestId, missionId: mis1.id, deviceId: 'MEDICOPTER-02' })
            })).status, 409);

            // Scenario 7: unauthorized device fails (400)
            assert.strictEqual((await fetch(`${restartedUrl}/api/deliveries`, {
                method: 'POST', headers: opHeaders2, body: JSON.stringify({ medicineRequestId: reqApprA.requestId, missionId: mis1.id, deviceId: 'UNAUTHORIZED-DRONE' })
            })).status, 400);

            // Linked delivery cannot bypass 'assigned' initial status
            assert.strictEqual((await fetch(`${restartedUrl}/api/deliveries`, {
                method: 'POST', headers: opHeaders2, body: JSON.stringify({ medicineRequestId: reqApprA.requestId, missionId: mis1.id, status: 'dispatched' })
            })).status, 400);

            // Connect sockets for live verification (operator '/', PAT-A '/patient', PAT-B '/patient')
            const { sock: dashSock2, events: dashEvents2 } = await connectSocket(restartedUrl, {
                token: opLogin2.sessionToken,
                origin: TEST_ORIGIN,
                listenEvents: ['delivery:updated', 'medicine-request:updated']
            });
            const { sock: patASock2, events: patAEvents2 } = await connectSocket(`${restartedUrl}/patient`, {
                token: tokPatientA,
                listenEvents: ['delivery:status', 'medicine-request:updated']
            });
            const { sock: patBSock2, events: patBEvents2 } = await connectSocket(`${restartedUrl}/patient`, {
                token: tokPatientB,
                listenEvents: ['delivery:status', 'medicine-request:updated']
            });

            // Scenario 1, 2, 3: Valid assignment from approved request (patientId derived from request!)
            const assignARes = await fetch(`${restartedUrl}/api/deliveries`, {
                method: 'POST',
                headers: opHeaders2,
                body: JSON.stringify({
                    medicineRequestId: reqApprA.requestId,
                    missionId: mis1.id
                })
            });
            assert.strictEqual(assignARes.status, 201);
            const delA = (await assignARes.json()).delivery;
            assert.strictEqual(delA.status, 'assigned');
            assert.strictEqual(delA.patientId, 'PAT-A');
            assert.strictEqual(delA.medicineRequestId, reqApprA.requestId);
            assert.strictEqual(delA.deviceId, TEST_DEVICE_ID);

            // Request stores current deliveryId & remains 'approved', Mission remains 'Saved Config'
            const reqAAfterAssign = (await (await fetch(`${restartedUrl}/api/medicine-requests/${reqApprA.requestId}`, { headers: opHeaders2 })).json()).request;
            assert.strictEqual(reqAAfterAssign.deliveryId, delA.deliveryId);
            assert.strictEqual(reqAAfterAssign.status, 'approved');
            const mis1AfterAssign = (await (await fetch(`${restartedUrl}/api/missions/${mis1.id}`, { headers: opHeaders2 })).json()).mission;
            assert.strictEqual(mis1AfterAssign.status, 'Saved Config');

            // Patient owns linked view & Patient B cannot see PAT-A's delivery (404 parity)
            const patAReqView = (await (await fetch(`${restartedUrl}/api/patient/medicine-requests/${reqApprA.requestId}`, { headers: patAHeaders })).json()).request;
            assert.strictEqual(patAReqView.deliveryId, delA.deliveryId);
            const patACurView = (await (await fetch(`${restartedUrl}/api/patient/deliveries/current`, { headers: patAHeaders })).json()).delivery;
            assert.strictEqual(patACurView.medicineRequestId, reqApprA.requestId);
            assertSanitizedPatientDelivery(patACurView);
            assert.strictEqual((await fetch(`${restartedUrl}/api/patient/deliveries/${delA.deliveryId}`, { headers: patBHeaders })).status, 404);

            // Realtime operator + patient events fired, zero cross-patient leakage
            await waitForEvent(dashEvents2, 'delivery:updated', (p) => p.delivery && p.delivery.deliveryId === delA.deliveryId);
            await waitForEvent(patAEvents2, 'medicine-request:updated', (p) => p.request && p.request.requestId === reqApprA.requestId && p.request.deliveryId === delA.deliveryId);
            assert.strictEqual(patBEvents2.filter((e) => e.payload && JSON.stringify(e.payload).includes(reqApprA.requestId)).length, 0);

            // Active linked delivery blocks manual fulfillment / cancellation of the MedicineRequest (409)
            assert.strictEqual((await fetch(`${restartedUrl}/api/medicine-requests/${reqApprA.requestId}/status`, {
                method: 'PATCH', headers: opHeaders2, body: JSON.stringify({ status: 'fulfilled' })
            })).status, 409);
            assert.strictEqual((await fetch(`${restartedUrl}/api/medicine-requests/${reqApprA.requestId}/status`, {
                method: 'PATCH', headers: opHeaders2, body: JSON.stringify({ status: 'cancelled' })
            })).status, 409);

            // Scenario 8: Duplicate active assignment prevented (sequential + concurrent Promise.all)
            assert.strictEqual((await fetch(`${restartedUrl}/api/deliveries`, {
                method: 'POST', headers: opHeaders2, body: JSON.stringify({ medicineRequestId: reqApprA.requestId, missionId: misDev2.id, deviceId: 'MEDICOPTER-02' })
            })).status, 409);

            const [raceB1, raceB2] = await Promise.all([
                fetch(`${restartedUrl}/api/deliveries`, { method: 'POST', headers: opHeaders2, body: JSON.stringify({ medicineRequestId: reqApprB.requestId, missionId: misDev2.id, deviceId: 'MEDICOPTER-02' }) }),
                fetch(`${restartedUrl}/api/deliveries`, { method: 'POST', headers: opHeaders2, body: JSON.stringify({ medicineRequestId: reqApprB.requestId, missionId: misDev2.id, deviceId: 'MEDICOPTER-02' }) })
            ]);
            assert.deepStrictEqual([raceB1.status, raceB2.status].sort(), [201, 409]);
            const delB1 = (await (raceB1.status === 201 ? raceB1 : raceB2).json()).delivery;
            assert.strictEqual(delB1.medicineRequestId, reqApprB.requestId);

            // Scenario 8b: Failure compensation rollback leaves ZERO dangling request deliveryId or orphan Delivery
            const origDeliveryCreate = Delivery.create.bind(Delivery);
            Delivery.create = async () => {
                const err = new Error('Simulated Delivery write error');
                throw err;
            };
            let rollbackResStatus = null;
            try {
                const rbRes = await fetch(`${restartedUrl}/api/deliveries`, {
                    method: 'POST',
                    headers: opHeaders2,
                    body: JSON.stringify({ medicineRequestId: reqRollback.requestId, missionId: misDev3.id, deviceId: 'MEDICOPTER-03' })
                });
                rollbackResStatus = rbRes.status;
            } finally {
                Delivery.create = origDeliveryCreate;
            }
            assert.strictEqual(rollbackResStatus, 500);
            const rbReqAfter = await MedicineRequest.findOne({ requestId: reqRollback.requestId }).lean();
            assert.strictEqual(rbReqAfter.deliveryId, null, 'Failed assignment must roll back MedicineRequest.deliveryId');
            assert.strictEqual((await Delivery.countDocuments({ medicineRequestId: reqRollback.requestId })), 0, 'Failed assignment must leave zero orphan Delivery');

            // Scenarios 10, 11, 12, 14: Dispatch/arrived keeps request approved -> concurrent complete -> single fulfilled timeline; cancel -> clears link -> safe reassign
            for (const step of ['approved', 'dispatched', 'in_transit', 'arrived']) {
                const sRes = await fetch(`${restartedUrl}/api/deliveries/${delA.deliveryId}/status`, {
                    method: 'PATCH', headers: opHeaders2, body: JSON.stringify({ status: step })
                });
                assert.strictEqual(sRes.status, 200);
            }
            const reqABeforeComp = (await (await fetch(`${restartedUrl}/api/medicine-requests/${reqApprA.requestId}`, { headers: opHeaders2 })).json()).request;
            assert.strictEqual(reqABeforeComp.status, 'approved', 'Dispatch/arrived must NOT mark medicine request fulfilled prematurely');

            // Concurrent completion race -> one 200 and one 409, strictly ONE fulfilled timeline entry!
            patAEvents2.length = 0;
            const [compRace1, compRace2] = await Promise.all([
                fetch(`${restartedUrl}/api/deliveries/${delA.deliveryId}/status`, { method: 'PATCH', headers: opHeaders2, body: JSON.stringify({ status: 'completed' }) }),
                fetch(`${restartedUrl}/api/deliveries/${delA.deliveryId}/status`, { method: 'PATCH', headers: opHeaders2, body: JSON.stringify({ status: 'completed' }) })
            ]);
            assert.deepStrictEqual([compRace1.status, compRace2.status].sort(), [200, 409]);

            const reqAComp = (await (await fetch(`${restartedUrl}/api/medicine-requests/${reqApprA.requestId}`, { headers: opHeaders2 })).json()).request;
            assert.strictEqual(reqAComp.status, 'fulfilled');
            assert.strictEqual(reqAComp.deliveryId, delA.deliveryId, 'Completed delivery must retain historical request association');
            assert.strictEqual(reqAComp.timeline.filter((e) => e.status === 'fulfilled').length, 1, 'Duplicate completion must not push duplicate timeline entries');
            await waitForEvent(patAEvents2, 'medicine-request:updated', (p) => p.request && p.request.status === 'fulfilled');

            // Cancellation keeps PAT-B request 'approved', clears deliveryId, preserves cancelled Delivery.medicineRequestId, blocks duplicate cancel, and allows reassignment
            const [cancRace1, cancRace2] = await Promise.all([
                fetch(`${restartedUrl}/api/deliveries/${delB1.deliveryId}/cancel`, { method: 'POST', headers: opHeaders2, body: JSON.stringify({ reason: 'Battery check required' }) }),
                fetch(`${restartedUrl}/api/deliveries/${delB1.deliveryId}/cancel`, { method: 'POST', headers: opHeaders2, body: JSON.stringify({ reason: 'Duplicate cancel click' }) })
            ]);
            assert.deepStrictEqual([cancRace1.status, cancRace2.status].sort(), [200, 409]);

            const reqBAfterCancel = (await (await fetch(`${restartedUrl}/api/medicine-requests/${reqApprB.requestId}`, { headers: opHeaders2 })).json()).request;
            assert.strictEqual(reqBAfterCancel.status, 'approved');
            assert.strictEqual(reqBAfterCancel.deliveryId, null);
            assert.strictEqual(reqBAfterCancel.timeline.filter((e) => e.message && e.message.includes('cancelled')).length, 1);

            const delB1Cancelled = (await (await fetch(`${restartedUrl}/api/deliveries/${delB1.deliveryId}`, { headers: opHeaders2 })).json()).delivery;
            assert.strictEqual(delB1Cancelled.status, 'cancelled');
            assert.strictEqual(delB1Cancelled.medicineRequestId, reqApprB.requestId, 'Cancelled delivery must keep historical medicineRequestId');

            // Reassign cancelled request safely on now-free device
            const delB2Res = await fetch(`${restartedUrl}/api/deliveries`, {
                method: 'POST',
                headers: opHeaders2,
                body: JSON.stringify({ medicineRequestId: reqApprB.requestId, missionId: misDev2.id, deviceId: 'MEDICOPTER-02' })
            });
            assert.strictEqual(delB2Res.status, 201);
            const delB2 = (await delB2Res.json()).delivery;
            assert.notStrictEqual(delB2.deliveryId, delB1.deliveryId);
            const reqBReassigned = (await (await fetch(`${restartedUrl}/api/medicine-requests/${reqApprB.requestId}`, { headers: opHeaders2 })).json()).request;
            assert.strictEqual(reqBReassigned.deliveryId, delB2.deliveryId);

            // Existing unlinked delivery DTOs still work cleanly with medicineRequestId: null
            const histA2 = await (await fetch(`${restartedUrl}/api/patient/deliveries/history?page=1&limit=10`, { headers: patAHeaders })).json();
            const unlinkedLegacy = histA2.deliveries.find((d) => d.deliveryId === del2.deliveryId);
            assert.ok(unlinkedLegacy);
            assert.strictEqual(unlinkedLegacy.medicineRequestId, null);

            dashSock2.disconnect();
            patASock2.disconnect();
            patBSock2.disconnect();
            console.log('[PASS] 7. Full Delivery Operations <-> Medicine Request linkage, concurrency, rollback, sync & isolation verified');
        } finally {
            await restartedApp.stop();
        }
    } finally {
        await appInstance.stop();
        await mongo.stop();
    }

    console.log('\n[ALL PATIENT DELIVERY & LIVE TRACKING TESTS PASSED]');
})();
