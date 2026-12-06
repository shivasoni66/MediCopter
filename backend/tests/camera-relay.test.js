/**
 * MEDICOPTER Camera Relay & Security Verification Suite (Phase 7)
 * Tests /camera WebSocket authentication, JPEG frame validation, limits,
 * stale/offline/reconnect lifecycle, operator Socket.IO isolation, patient isolation,
 * MongoDB non-persistence, and coexistence with telemetry & medicine requests.
 *
 * All binary image frames in this suite are synthetically constructed test JPEGs
 * explicitly flagged as test streams (`isTestStream: true`).
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const assert = require('assert');
const { spawn } = require('child_process');
const WebSocket = require('ws');
const mongoose = require('mongoose');
const { io: ioClient } = require('socket.io-client');
const { createBackendApp } = require('../server');
const Patient = require('../src/models/Patient');

const TEST_DEVICE_TOKEN = 'test-device-token-cam-0123456789abcdef0123456789';
const TEST_CAMERA_TOKEN = 'test-camera-token-cam-abcdef0123456789abcdef0123';
const TEST_OPERATOR_TOKEN = 'test-operator-token-cam-9876543210fedcba98765432';
const TEST_OP_SECRET = 'test-op-secret-cam-00112233445566778899aabbccddeeff';
const TEST_ORIGIN = 'http://localhost:8787';

function delay(ms) {
    return new Promise((r) => setTimeout(r, ms));
}

/**
 * Construct a synthetically generated valid baseline JPEG (SOI + SOF0 width/height + EOI)
 * purely for automated test-frame validation.
 */
function buildSyntheticTestJpeg(width = 320, height = 240, padBytes = 0) {
    const sofPayload = Buffer.from([
        0x00, 0x11, // length 17
        0x08,       // precision 8-bit
        (height >> 8) & 0xff, height & 0xff,
        (width >> 8) & 0xff, width & 0xff,
        0x03,       // 3 components
        0x01, 0x22, 0x00,
        0x02, 0x11, 0x01,
        0x03, 0x11, 0x01
    ]);
    const chunks = [
        Buffer.from([0xff, 0xd8]), // SOI
        Buffer.from([0xff, 0xc0]), // SOF0
        sofPayload
    ];
    if (padBytes > 0) {
        const appLen = Math.max(2, padBytes);
        const appBuf = Buffer.alloc(2 + appLen, 0x41);
        appBuf.writeUInt16BE(appLen, 0);
        chunks.push(Buffer.from([0xff, 0xe0]), appBuf);
    }
    chunks.push(Buffer.from([0xff, 0xd9])); // EOI
    return Buffer.concat(chunks);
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
    return candidates.find((c) => c === 'mongod' || fs.existsSync(c)) || null;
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
    throw new Error(`Timeout waiting for ${host}:${port}`);
}

async function startEphemeralMongod() {
    const bin = findMongodBinary();
    assert.ok(bin, 'mongod binary is required for camera-relay tests');
    const port = await getFreePort();
    const dbDir = fs.mkdtempSync(path.join(os.tmpdir(), 'medicopter-cam-mongo-'));
    const proc = spawn(bin, ['--dbpath', dbDir, '--port', String(port), '--bind_ip', '127.0.0.1'], {
        stdio: 'ignore',
        windowsHide: true
    });
    await waitForPortOpen(port, '127.0.0.1', 15000);
    return {
        uri: `mongodb://127.0.0.1:${port}/medicopter_cam_test`,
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

function attemptWsUpgrade(url, headers = {}) {
    return new Promise((resolve, reject) => {
        const ws = new WebSocket(url, { headers });
        const messages = [];
        ws.on('message', (raw) => {
            try { messages.push(JSON.parse(raw.toString('utf8'))); } catch {}
        });
        let settled = false;
        const finish = (res) => {
            if (settled) return;
            settled = true;
            resolve(res);
        };
        ws.once('open', () => finish({ opened: true, ws, messages }));
        ws.once('unexpected-response', (_req, res) => finish({ opened: false, statusCode: res.statusCode }));
        ws.once('error', (err) => {
            if (!settled) {
                const match = String(err.message || '').match(/(\d{3})/);
                if (match) finish({ opened: false, statusCode: Number(match[1]) });
                else reject(err);
            }
        });
    });
}

(async () => {
    const mongo = await startEphemeralMongod();
    const patientTokens = new Map([
        ['tok-cam-pat', { uid: 'fb-cam-pat-1', phone_number: '+919877770001' }]
    ]);

    // 1. Fail-closed verification when CAMERA_TOKEN is unset
    const unconfiguredApp = createBackendApp({
        port: 0,
        nodeEnv: 'test',
        mongodbUri: mongo.uri,
        dbConnectTimeoutMs: 5000,
        deviceToken: TEST_DEVICE_TOKEN,
        operatorToken: TEST_OPERATOR_TOKEN,
        operatorSessionSecret: TEST_OP_SECRET,
        cameraToken: '',
        defaultDeviceId: 'MEDICOPTER-01',
        allowedDeviceIds: ['MEDICOPTER-01'],
        allowedOrigins: [TEST_ORIGIN]
    });

    try {
        const { port } = await unconfiguredApp.start();
        const unconfBase = `http://127.0.0.1:${port}`;
        const wsReject = await attemptWsUpgrade(`ws://127.0.0.1:${port}/camera`, {
            'x-camera-token': TEST_CAMERA_TOKEN,
            'x-camera-id': 'MEDICOPTER-01'
        });
        assert.strictEqual(wsReject.opened, false);
        assert.strictEqual(wsReject.statusCode, 503);

        const listRes = await fetch(`${unconfBase}/api/cameras`, {
            headers: { Authorization: `Bearer ${TEST_OPERATOR_TOKEN}` }
        });
        assert.strictEqual(listRes.status, 200);
        const listJson = await listRes.json();
        assert.strictEqual(listJson.cameraConfigured, false);
        assert.deepStrictEqual(listJson.cameras, []);
        console.log('[PASS] 1. Unconfigured camera relay fails closed (503 WS / cameraConfigured:false)');
    } finally {
        await unconfiguredApp.stop();
    }

    // 2. Full camera relay, auth separation, frame limits, staleness & E2E viewer verification
    const app = createBackendApp(
        {
            port: 0,
            nodeEnv: 'test',
            mongodbUri: mongo.uri,
            dbConnectTimeoutMs: 5000,
            deviceToken: TEST_DEVICE_TOKEN,
            operatorToken: TEST_OPERATOR_TOKEN,
            operatorSessionSecret: TEST_OP_SECRET,
            cameraToken: TEST_CAMERA_TOKEN,
            defaultDeviceId: 'MEDICOPTER-01',
            allowedDeviceIds: ['MEDICOPTER-01'],
            allowedCameraIds: ['MEDICOPTER-01', 'MEDICOPTER-CAM-02'],
            cameraMaxFrameBytes: 4096,
            cameraMaxFps: 5,
            cameraStaleThresholdMs: 1100,
            cameraHeartbeatTimeoutMs: 5000,
            cameraMaxViewers: 2,
            allowedOrigins: [TEST_ORIGIN]
        },
        {
            firebaseAuth: {
                async verifyIdToken(tok) {
                    if (!patientTokens.has(tok)) throw Object.assign(new Error('invalid'), { code: 'auth/id-token-expired' });
                    return patientTokens.get(tok);
                }
            }
        }
    );

    const sockets = [];
    try {
        const { port } = await app.start();
        const baseUrl = `http://127.0.0.1:${port}`;
        const wsBase = `ws://127.0.0.1:${port}`;

        await Patient.deleteMany({});
        await Patient.create({
            patientId: 'PAT-CAM-1',
            firebaseUid: null,
            phoneE164: '+919877770001',
            displayName: 'Camera Isolation Patient',
            status: 'active'
        });

        // 2a. Auth checks on /camera WS
        assert.strictEqual((await attemptWsUpgrade(`${wsBase}/camera`)).statusCode, 401);
        assert.strictEqual((await attemptWsUpgrade(`${wsBase}/camera`, { 'x-camera-token': 'wrong' })).statusCode, 401);
        assert.strictEqual((await attemptWsUpgrade(`${wsBase}/camera`, { 'x-camera-token': TEST_DEVICE_TOKEN })).statusCode, 401);
        assert.strictEqual((await attemptWsUpgrade(`${wsBase}/camera`, { 'x-camera-token': TEST_OPERATOR_TOKEN })).statusCode, 401);
        assert.strictEqual((await attemptWsUpgrade(`${wsBase}/camera`, {
            'x-camera-token': TEST_CAMERA_TOKEN,
            'x-camera-id': 'UNKNOWN-DRONE-99'
        })).statusCode, 403);

        // 2b. Operator REST & Patient isolation
        assert.strictEqual((await fetch(`${baseUrl}/api/cameras`)).status, 401);
        assert.strictEqual((await fetch(`${baseUrl}/api/cameras/MEDICOPTER-01/status`)).status, 401);
        assert.strictEqual((await fetch(`${baseUrl}/api/cameras`, {
            headers: { Authorization: 'Bearer tok-cam-pat' }
        })).status, 401);
        assert.strictEqual((await fetch(`${baseUrl}/api/cameras`, {
            headers: { Authorization: `Bearer ${TEST_CAMERA_TOKEN}` }
        })).status, 401);

        const opHdr = { Authorization: `Bearer ${TEST_OPERATOR_TOKEN}` };
        const camListRes = await fetch(`${baseUrl}/api/cameras`, { headers: opHdr });
        assert.strictEqual(camListRes.status, 200);
        const camListText = await camListRes.text();
        assert.ok(!camListText.includes(TEST_CAMERA_TOKEN), 'Response must never leak CAMERA_TOKEN');
        assert.ok(!camListText.includes('192.168.'), 'Response must never expose private LAN IPs');
        const camListData = JSON.parse(camListText);
        assert.strictEqual(camListData.cameraConfigured, true);
        assert.strictEqual(camListData.cameras.length, 2);
        assert.strictEqual((await fetch(`${baseUrl}/api/cameras/NOT-REGISTERED/status`, { headers: opHdr })).status, 404);
        console.log('[PASS] 2. Camera WS auth (401/403), token isolation, and operator-only /api/cameras verified');

        const connectOpSocket = () => new Promise((resolve, reject) => {
            const s = ioClient(baseUrl, {
                transports: ['websocket', 'polling'],
                auth: { token: TEST_OPERATOR_TOKEN },
                extraHeaders: { Origin: TEST_ORIGIN },
                reconnection: false
            });
            sockets.push(s);
            s.once('connect', () => resolve(s));
            s.once('connect_error', reject);
        });

        // 2c-bis. On-demand streaming lifecycle on isolated second camera (MEDICOPTER-CAM-02)
        const cam2Conn = await attemptWsUpgrade(`${wsBase}/camera`, {
            'x-camera-token': TEST_CAMERA_TOKEN,
            'x-camera-id': 'MEDICOPTER-CAM-02'
        });
        assert.strictEqual(cam2Conn.opened, true);
        const cam2Ws = cam2Conn.ws;
        const cam2ServerMsgs = cam2Conn.messages;
        await delay(100);
        const connEvt2 = cam2ServerMsgs.find((m) => m.event === 'camera:connected');
        assert.ok(connEvt2 && connEvt2.streamActive === false, 'Idle camera handshake must set streamActive:false');

        // Send unsupported control type -> rejected cleanly; then send ready heartbeat
        cam2Ws.send(JSON.stringify({ type: 'execute_arbitrary_action' }));
        cam2Ws.send(JSON.stringify({ type: 'ready', sensor: 'OV2640', psram: true, resolution: '320x240', wifiRssi: -58 }));
        await delay(100);
        assert.ok(cam2ServerMsgs.some((m) => m.code === 'UNSUPPORTED_CONTROL_TYPE'));
        let st2 = await (await fetch(`${baseUrl}/api/cameras/MEDICOPTER-CAM-02/status`, { headers: opHdr })).json();
        assert.strictEqual(st2.camera.state, 'ready', 'Ready heartbeat with 0 viewers must produce READY state');
        assert.strictEqual(st2.camera.sensor, 'OV2640');
        assert.strictEqual(st2.camera.psram, true);

        // Idle ready camera must NOT falsely go stale after > staleThresholdMs (1100ms)
        await delay(1250);
        st2 = await (await fetch(`${baseUrl}/api/cameras/MEDICOPTER-CAM-02/status`, { headers: opHdr })).json();
        assert.strictEqual(st2.camera.state, 'ready', 'Idle ready camera with 0 viewers must remain READY');

        // Two operators subscribe -> exactly ONE START_STREAM emitted; camera responds STARTING VIDEO -> LIVE
        const opCam2A = await connectOpSocket();
        const opCam2B = await connectOpSocket();
        opCam2A.emit('camera:subscribe', { deviceId: 'MEDICOPTER-CAM-02' });
        await delay(100);
        opCam2B.emit('camera:subscribe', { deviceId: 'MEDICOPTER-CAM-02' });
        await delay(120);
        const startsSent = cam2ServerMsgs.filter((m) => m.type === 'START_STREAM');
        assert.strictEqual(startsSent.length, 1, 'Multiple viewers must trigger exactly ONE START_STREAM');
        st2 = await (await fetch(`${baseUrl}/api/cameras/MEDICOPTER-CAM-02/status`, { headers: opHdr })).json();
        assert.strictEqual(st2.camera.state, 'starting');

        // First viewer leaves -> no STOP_STREAM yet; final viewer leaves -> STOP_STREAM emitted & returns READY
        opCam2A.emit('camera:unsubscribe');
        await delay(100);
        assert.strictEqual(cam2ServerMsgs.filter((m) => m.type === 'STOP_STREAM').length, 0);
        opCam2B.emit('camera:unsubscribe');
        await delay(120);
        assert.strictEqual(cam2ServerMsgs.filter((m) => m.type === 'STOP_STREAM').length, 1, 'Final viewer leaving must send STOP_STREAM');
        st2 = await (await fetch(`${baseUrl}/api/cameras/MEDICOPTER-CAM-02/status`, { headers: opHdr })).json();
        assert.strictEqual(st2.camera.state, 'ready');

        // Camera hardware error message transitions cleanly to ERROR
        cam2Ws.send(JSON.stringify({ type: 'camera_error', error: 'Sensor init test error' }));
        await delay(100);
        st2 = await (await fetch(`${baseUrl}/api/cameras/MEDICOPTER-CAM-02/status`, { headers: opHdr })).json();
        assert.strictEqual(st2.camera.state, 'error');
        cam2Ws.close();
        opCam2A.disconnect();
        opCam2B.disconnect();
        await delay(100);

        // 2c. Connect Operator Socket.IO viewers (max 2 allowed) & Patient Socket.IO viewer
        const patSocket = await new Promise((resolve, reject) => {
            const s = ioClient(`${baseUrl}/patient`, {
                transports: ['websocket', 'polling'],
                auth: { token: 'tok-cam-pat' },
                extraHeaders: { Origin: TEST_ORIGIN },
                reconnection: false
            });
            sockets.push(s);
            s.once('connect', () => resolve(s));
            s.once('connect_error', reject);
        });
        const patCamFrames = [];
        patSocket.on('camera:frame', (p) => patCamFrames.push(p));
        patSocket.on('camera:status', (p) => patCamFrames.push(p));
        patSocket.emit('camera:subscribe', { deviceId: 'MEDICOPTER-01' });

        const op1 = await connectOpSocket();
        const op2 = await connectOpSocket();
        const op3 = await connectOpSocket();
        const op1Frames = [];
        const op1Statuses = [];
        const op3Errors = [];
        op1.on('camera:frame', (p) => op1Frames.push(p));
        op1.on('camera:status', (p) => op1Statuses.push(p));
        op3.on('camera:error', (p) => op3Errors.push(p));

        op1.emit('camera:subscribe', { deviceId: 'MEDICOPTER-01' });
        op2.emit('camera:subscribe', { deviceId: 'MEDICOPTER-01' });
        await delay(120);
        op3.emit('camera:subscribe', { deviceId: 'MEDICOPTER-01' });
        await delay(120);
        assert.ok(op3Errors.some((e) => e.code === 'VIEWER_CAPACITY_REACHED'), '3rd concurrent viewer must be blocked by maxViewers=2');

        // 2d. Connect genuine registered camera on /camera
        const camConn = await attemptWsUpgrade(`${wsBase}/camera`, {
            'x-camera-token': TEST_CAMERA_TOKEN,
            'x-camera-id': 'MEDICOPTER-01'
        });
        assert.strictEqual(camConn.opened, true);
        const camWs = camConn.ws;
        const camAcks = [];
        camWs.on('message', (raw) => {
            try { camAcks.push(JSON.parse(raw.toString('utf8'))); } catch {}
        });

        await delay(120);
        let stJson = await (await fetch(`${baseUrl}/api/cameras/MEDICOPTER-01/status`, { headers: opHdr })).json();
        assert.strictEqual(stJson.camera.state, 'connecting');
        assert.strictEqual(stJson.camera.connected, true);

        // Heartbeat & command rejection
        camWs.send(JSON.stringify({ command: 'START_MISSION' }));
        camWs.send(JSON.stringify({ type: 'heartbeat', firmware: 'esp32-cam-test', isTestStream: true }));
        await delay(100);
        assert.ok(camAcks.some((m) => m.code === 'COMMANDS_NOT_ALLOWED'));
        stJson = await (await fetch(`${baseUrl}/api/cameras/MEDICOPTER-01/status`, { headers: opHdr })).json();
        assert.strictEqual(stJson.camera.state, 'connecting', 'Heartbeat alone must NOT fake LIVE state without a real JPEG frame');

        // Reject invalid binary data & oversized JPEG
        camWs.send(Buffer.from('NOT_A_JPEG_BYTES'));
        camWs.send(buildSyntheticTestJpeg(320, 240, 4200)); // > 4096 maxFrameBytes
        await delay(120);
        assert.ok(camAcks.some((m) => m.code === 'INVALID_JPEG_FRAME'));
        assert.ok(camAcks.some((m) => m.code === 'FRAME_TOO_LARGE'));
        stJson = await (await fetch(`${baseUrl}/api/cameras/MEDICOPTER-01/status`, { headers: opHdr })).json();
        assert.strictEqual(stJson.camera.state, 'connecting');
        assert.strictEqual(stJson.camera.rejectedFrameCount, 2);
        console.log('[PASS] 3. Invalid JPEG, oversized frame, viewer cap, and heartbeat-without-fake-live verified');

        // 2e. Send valid synthetic JPEG frame + verify delivery, dimensions, FPS cap & patient isolation
        const validJpeg = buildSyntheticTestJpeg(320, 240);
        camWs.send(validJpeg);
        await delay(120);
        assert.strictEqual(op1Frames.length, 1);
        assert.strictEqual(op1Frames[0].deviceId, 'MEDICOPTER-01');
        assert.strictEqual(op1Frames[0].width, 320);
        assert.strictEqual(op1Frames[0].height, 240);
        assert.strictEqual(op1Frames[0].isTestFrame, true);
        assert.strictEqual(patCamFrames.length, 0, 'Patient Socket.IO must NEVER receive camera frames');

        // Rapid burst within 5 FPS interval (200ms) -> excess frames dropped cleanly rather than queued
        camWs.send(validJpeg);
        camWs.send(validJpeg);
        await delay(100);
        stJson = await (await fetch(`${baseUrl}/api/cameras/MEDICOPTER-01/status`, { headers: opHdr })).json();
        assert.strictEqual(stJson.camera.state, 'live');
        assert.ok(stJson.camera.dropCount >= 2, 'Rapid burst should increment dropCount under 5 FPS ceiling');

        // Operator unsubscribe stops frame reception immediately & frees slot
        op2.emit('camera:unsubscribe');
        const op1CountBeforeUnsub = op1Frames.length;
        op1.emit('camera:unsubscribe');
        await delay(260);
        camWs.send(validJpeg);
        await delay(120);
        assert.strictEqual(op1Frames.length, op1CountBeforeUnsub, 'Unsubscribed operator must stop receiving frames');

        // Re-subscribe op1 for stale/disconnect/reconnect checks
        op1.emit('camera:subscribe', { deviceId: 'MEDICOPTER-01' });
        await delay(100);

        // 2f. Stale detection when frames pause > 1100ms
        await delay(1250);
        stJson = await (await fetch(`${baseUrl}/api/cameras/MEDICOPTER-01/status`, { headers: opHdr })).json();
        assert.strictEqual(stJson.camera.state, 'stale');
        assert.strictEqual(app.cameraService.getLatestFrame('MEDICOPTER-01'), null, 'Stale camera must clear cached frame');
        console.log('[PASS] 4. Valid JPEG live delivery, FPS cap, unsubscribe cleanup, patient isolation & stale transition verified');

        // 2g. Disconnect produces OFFLINE; reconnect stays CONNECTING until a fresh JPEG arrives
        camWs.close();
        await delay(150);
        stJson = await (await fetch(`${baseUrl}/api/cameras/MEDICOPTER-01/status`, { headers: opHdr })).json();
        assert.strictEqual(stJson.camera.state, 'offline');
        assert.strictEqual(stJson.camera.connected, false);
        assert.strictEqual(app.cameraService.getLatestFrame('MEDICOPTER-01'), null);

        const reConn = await attemptWsUpgrade(`${wsBase}/camera`, {
            'x-camera-token': TEST_CAMERA_TOKEN,
            'x-camera-id': 'MEDICOPTER-01'
        });
        assert.strictEqual(reConn.opened, true);
        await delay(100);
        stJson = await (await fetch(`${baseUrl}/api/cameras/MEDICOPTER-01/status`, { headers: opHdr })).json();
        assert.strictEqual(stJson.camera.state, 'connecting', 'Reconnect must NOT mark LIVE until fresh frame arrives');

        reConn.ws.send(JSON.stringify({ type: 'heartbeat', isTestStream: true }));
        reConn.ws.send(validJpeg);
        await delay(120);
        stJson = await (await fetch(`${baseUrl}/api/cameras/MEDICOPTER-01/status`, { headers: opHdr })).json();
        assert.strictEqual(stJson.camera.state, 'live');
        reConn.ws.close();

        // 2h. Zero MongoDB video persistence + telemetry & medicine requests remain unaffected
        const collections = await mongoose.connection.db.listCollections().toArray();
        const colNames = collections.map((c) => c.name.toLowerCase());
        assert.ok(!colNames.some((n) => n.includes('camera') || n.includes('frame') || n.includes('video')),
            `Video frames must not persist in MongoDB (collections: ${colNames.join(', ')})`);

        const devConn = await attemptWsUpgrade(`${wsBase}/device`, {
            'x-device-token': TEST_DEVICE_TOKEN,
            'x-device-id': 'MEDICOPTER-01'
        });
        assert.strictEqual(devConn.opened, true);
        devConn.ws.send(JSON.stringify({
            deviceId: 'MEDICOPTER-01',
            timestampMs: Date.now(),
            armed: false,
            flightMode: 'STABILIZE',
            voltage: 12.1,
            batteryPct: 80
        }));
        const telRes = await fetch(`${baseUrl}/api/telemetry/latest?deviceId=MEDICOPTER-01`, { headers: opHdr });
        assert.strictEqual(telRes.status, 200);
        devConn.ws.close();

        const reqCreate = await fetch(`${baseUrl}/api/patient/medicine-requests`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: 'Bearer tok-cam-pat' },
            body: JSON.stringify({
                medicineName: 'Paracetamol',
                medicineForm: 'tablet',
                quantity: 1,
                quantityUnit: 'strips',
                deliveryAddress: '15 Link Road',
                locality: 'Bhopal',
                pinCode: '462001'
            })
        });
        assert.strictEqual(reqCreate.status, 201);
        console.log('[PASS] 5. Offline/reconnect gating, zero MongoDB storage & telemetry/medreq coexistence verified');
        console.log('\n[ALL CAMERA RELAY VERIFICATION TESTS PASSED]');
    } finally {
        for (const s of sockets) {
            try { s.disconnect(); } catch {}
        }
        await Patient.deleteMany({});
        await app.stop();
        await mongo.stop();
    }
})();
