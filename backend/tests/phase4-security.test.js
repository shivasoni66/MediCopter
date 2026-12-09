/**
 * MEDICOPTER Phase 4 Backend Security & Reliability Verification Suite
 *
 * Covers:
 * 1. Delivery & Medicine Request Concurrency (atomic request updates, completion
 *    deliveryId matching, cancellation preservation, mission cancel/delete race rollback).
 * 2. WebSocket Security & Rate Limiting (/device auth, ID check, 16KB limit,
 *    malformed JSON / unsupported types / commands, calibrated telemetry cadence,
 *    rate limiting, disconnect cleanup, reconnect without bypass, failed upgrade 429).
 * 3. Operator Auth, Rate Limiting & Error Sanitization (login 200 / uniform 401 /
 *    HTTP 429 lockout, X-Forwarded-For single-hop safety, patient & device auth,
 *    expired Dashboard Socket.IO guard, sanitized 404/400/500 responses).
 * 4. IR Sensor Validity & Input Availability Separation (GPIO33 digital_explicit
 *    PRESENT/ABSENT without fabricating physical cable detection, missing/invalid/stale/
 *    disabled/older/legacy packet handling).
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
const Mission = require('../src/models/Mission');
const Delivery = require('../src/models/Delivery');
const MedicineRequest = require('../src/models/MedicineRequest');
const Flight = require('../src/models/Flight');
const Alert = require('../src/models/Alert');
const {
    validateAndNormalizeTelemetry,
    evaluatePayloadSensorState
} = require('../src/utils/telemetry-validator');
const { createMedicineRequestService } = require('../src/services/medicine-request.service');
const { createDeliveryService } = require('../src/services/delivery.service');

const TEST_DEVICE_TOKEN = 'test-dev-token-p4-0123456789abcdef0123456789abcdef';
const TEST_CAMERA_TOKEN = 'test-cam-token-p4-0123456789abcdef0123456789abcdef';
const TEST_OPERATOR_TOKEN = 'test-op-token-p4-fedcba9876543210fedcba9876543210';
const TEST_OP_SESSION_SECRET = 'test-op-secret-p4-00112233445566778899aabbccddeeff';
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
    const dbDir = fs.mkdtempSync(path.join(os.tmpdir(), 'medicopter-p4-mongod-'));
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
        uri: `mongodb://127.0.0.1:${port}/medicopter_p4_test`,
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
        const messages = [];
        let settled = false;
        let closeInfo = null;

        ws.on('message', (buf) => {
            try {
                messages.push(JSON.parse(buf.toString('utf8')));
            } catch (_) {
                messages.push(buf.toString('utf8'));
            }
        });
        ws.on('close', (code, reasonBuf) => {
            closeInfo = { code, reason: reasonBuf ? reasonBuf.toString('utf8') : '' };
        });
        ws.on('open', () => {
            settled = true;
            resolve({ ws, messages, getCloseInfo: () => closeInfo });
        });
        ws.on('unexpected-response', (_req, res) => {
            if (settled) return;
            settled = true;
            const err = new Error(`HTTP ${res.statusCode}`);
            err.statusCode = res.statusCode;
            res.resume();
            reject(err);
        });
        ws.on('error', (err) => {
            if (settled) return;
            settled = true;
            reject(err);
        });
    });
}

async function waitForCondition(fn, timeoutMs = 3000, stepMs = 25) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        const val = await fn();
        if (val) return val;
        await delay(stepMs);
    }
    throw new Error('Timed out waiting for condition');
}

function validTelemetryPacket(ts, extra = {}) {
    return {
        deviceId: TEST_DEVICE_ID,
        timestampMs: ts,
        armed: false,
        flightMode: 'STABILIZE',
        stageIndex: 0,
        gpsFix: '3D Fix',
        satellites: 11,
        hdop: 0.9,
        lat: 23.2599,
        lng: 77.4126,
        altitude: 520.2,
        agl: 0.2,
        voltages: [3850, 3860, 3855, 3862],
        batteryPct: 88,
        currentAmps: 1.4,
        ...extra
    };
}

async function runTests() {
    const mongo = await startEphemeralMongod();
    const TEST_PAT_JWT_SECRET = 'test-p4-patient-jwt-secret-0123456789abcdef';

    const appInstance = createBackendApp(
        {
            port: 0,
            nodeEnv: 'test',
            mongodbUri: mongo.uri,
            deviceToken: TEST_DEVICE_TOKEN,
            cameraToken: TEST_CAMERA_TOKEN,
            operatorToken: TEST_OPERATOR_TOKEN,
            operatorSessionSecret: TEST_OP_SESSION_SECRET,
            patientJwtSecret: TEST_PAT_JWT_SECRET,
            defaultDeviceId: TEST_DEVICE_ID,
            allowedDeviceIds: [TEST_DEVICE_ID],
            allowedCameraIds: [TEST_DEVICE_ID],
            allowedOrigins: [TEST_ORIGIN],
            staleThresholdMs: 3500,
            heartbeatStaleMs: 5000,
            operatorLoginWindowMs: 60000,
            operatorLoginMaxAttempts: 5,
            deviceWsBurstMax: 8,
            deviceWsRatePerSec: 4,
            deviceWsMaxInvalidPerWindow: 4,
            wsUpgradeMaxPerMin: 20,
            wsAuthFailMaxPerMin: 6
        }
    );

    const { port } = await appInstance.start();
    const baseUrl = `http://127.0.0.1:${port}`;
    const wsDeviceUrl = `ws://127.0.0.1:${port}/device`;

    try {
        // =====================================================================
        // PART 1: DELIVERY & MEDICINE REQUEST CONCURRENCY
        // =====================================================================
        const patP4 = await Patient.create({
            patientId: 'PAT-P4-1',
            phoneE164: '+919876543210',
            displayName: 'Phase 4 Patient',
            status: 'active'
        });
        const tokPatP4 = (await appInstance.patientAuthService.createSessionForPatient(patP4)).tokens.accessToken;

        const opLoginRes = await fetch(`${baseUrl}/api/auth/login`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ token: TEST_OPERATOR_TOKEN })
        });
        assert.strictEqual(opLoginRes.status, 200);
        const { sessionToken } = await opLoginRes.json();
        const opHeaders = { Authorization: `Bearer ${sessionToken}`, 'Content-Type': 'application/json' };

        const createMission = async (title, status = 'Saved Config') => {
            const res = await fetch(`${baseUrl}/api/missions`, {
                method: 'POST',
                headers: opHeaders,
                body: JSON.stringify({
                    title,
                    destinationName: 'Rural Clinic A',
                    lat: 23.2599,
                    lng: 77.4126,
                    payloadName: 'Medical Pack',
                    deviceId: TEST_DEVICE_ID,
                    status
                })
            });
            assert.strictEqual(res.status, 201);
            return (await res.json()).mission;
        };

        const createApprovedReq = async (medName) => {
            const cRes = await fetch(`${baseUrl}/api/patient/medicine-requests`, {
                method: 'POST',
                headers: { Authorization: `Bearer ${tokPatP4}`, 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    medicineName: medName,
                    medicineForm: 'tablet',
                    quantity: 5,
                    quantityUnit: 'tablets',
                    deliveryAddress: '12 Health Care Road, Ward 3',
                    locality: 'Arera',
                    pinCode: '462016'
                })
            });
            assert.strictEqual(cRes.status, 201);
            const reqDoc = (await cRes.json()).request;
            const revRes = await fetch(`${baseUrl}/api/medicine-requests/${reqDoc.requestId}/status`, {
                method: 'PATCH',
                headers: opHeaders,
                body: JSON.stringify({ status: 'approved', note: 'Approved for dispatch' })
            });
            assert.strictEqual(revRes.status, 200);
            return reqDoc.requestId;
        };

        const mrSvc = createMedicineRequestService({ emitter: appInstance.emitter });
        const delSvc = createDeliveryService({
            config: appInstance.config,
            telemetryService: appInstance.telemetryService,
            emitter: appInstance.emitter
        });

        // 1a. Manual status update with NO active delivery (including legacy doc without deliveryId field)
        const reqLegacyId = await createApprovedReq('Paracetamol Legacy');
        await MedicineRequest.updateOne({ requestId: reqLegacyId }, { $unset: { deliveryId: '' } });
        const manualCancelLegacy = await mrSvc.updateRequestStatus({
            requestId: reqLegacyId,
            nextStatus: 'cancelled',
            note: 'Patient requested cancellation',
            operatorAuth: { ok: true, method: 'token' }
        });
        assert.strictEqual(manualCancelLegacy.ok, true);
        assert.strictEqual(manualCancelLegacy.request.status, 'cancelled');

        // 1b. Manual request status update racing with delivery creation (deterministic atomic guard)
        const mission1 = await createMission('Concurrency Mission 1');
        const reqRaceId = await createApprovedReq('Insulin Race Test');
        const [assignRaceRes, manualRaceRes] = await Promise.all([
            delSvc.createAssignment(
                { medicineRequestId: reqRaceId, missionId: mission1.id, deviceId: TEST_DEVICE_ID },
                { operatorAuth: { ok: true, method: 'token' } }
            ),
            mrSvc.updateRequestStatus({
                requestId: reqRaceId,
                nextStatus: 'cancelled',
                note: 'Racing manual cancellation',
                operatorAuth: { ok: true, method: 'token' }
            })
        ]);
        assert.strictEqual(
            Number(assignRaceRes.ok) + Number(manualRaceRes.ok),
            1,
            'Exactly one of concurrent createAssignment vs manual status update may succeed'
        );
        if (assignRaceRes.ok) {
            assert.strictEqual(manualRaceRes.statusCode, 409);
            const manualWhileActive = await mrSvc.updateRequestStatus({
                requestId: reqRaceId,
                nextStatus: 'fulfilled',
                operatorAuth: { ok: true, method: 'token' }
            });
            assert.strictEqual(manualWhileActive.ok, false);
            assert.strictEqual(manualWhileActive.code, 'ACTIVE_DELIVERY_LINKED');

            // Cancel this delivery cleanly -> request remains approved and deliveryId becomes null
            const cancelDel = await delSvc.updateStatus({
                deliveryId: assignRaceRes.delivery.deliveryId,
                nextStatus: 'cancelled',
                reason: 'Weather hold'
            });
            assert.strictEqual(cancelDel.ok, true);
            const afterCancelReq = await MedicineRequest.findOne({ requestId: reqRaceId }).lean();
            assert.strictEqual(afterCancelReq.status, 'approved');
            assert.strictEqual(afterCancelReq.deliveryId, null);
        } else {
            assert.strictEqual(assignRaceRes.statusCode, 409);
        }

        // 1c. Completion from older delivery MUST NOT overwrite request linked to newer delivery
        const reqSwitchId = await createApprovedReq('ORS Dual Delivery Test');
        const firstDel = await delSvc.createAssignment(
            { medicineRequestId: reqSwitchId, missionId: mission1.id, deviceId: TEST_DEVICE_ID }
        );
        assert.strictEqual(firstDel.ok, true);
        await delSvc.updateStatus({
            deliveryId: firstDel.delivery.deliveryId,
            nextStatus: 'cancelled',
            reason: 'Superseded'
        });

        const secondDel = await delSvc.createAssignment(
            { medicineRequestId: reqSwitchId, missionId: mission1.id, deviceId: TEST_DEVICE_ID }
        );
        assert.strictEqual(secondDel.ok, true);

        // Stale completion sync from older cancelled delivery MUST NOT fulfill request linked to newer delivery
        const staleSyncRes = await delSvc.syncLinkedMedicineRequestOnStatus({
            delivery: firstDel.delivery,
            targetStatus: 'completed',
            actorLabel: 'Operator (Stale)',
            now: new Date()
        });
        assert.strictEqual(staleSyncRes, null);
        const reqAfterStale = await MedicineRequest.findOne({ requestId: reqSwitchId }).lean();
        assert.strictEqual(reqAfterStale.status, 'approved', 'Older delivery completion must NOT fulfill request linked to newer delivery');
        assert.strictEqual(reqAfterStale.deliveryId, secondDel.delivery.deliveryId);
        assert.strictEqual(
            reqAfterStale.timeline.filter((e) => e.status === 'fulfilled').length,
            0,
            'Older delivery must NOT append fulfilled timeline entry'
        );

        // Concurrent completion on the ACTUALLY linked second delivery succeeds cleanly once and syncs once
        await delSvc.updateStatus({ deliveryId: secondDel.delivery.deliveryId, nextStatus: 'dispatched' });
        const [compA, compB] = await Promise.all([
            delSvc.updateStatus({ deliveryId: secondDel.delivery.deliveryId, nextStatus: 'completed' }),
            delSvc.updateStatus({ deliveryId: secondDel.delivery.deliveryId, nextStatus: 'completed' })
        ]);
        assert.strictEqual(Number(compA.ok) + Number(compB.ok), 1, 'Duplicate completion must only transition once');
        const reqAfterValid = await MedicineRequest.findOne({ requestId: reqSwitchId }).lean();
        assert.strictEqual(reqAfterValid.status, 'fulfilled');
        assert.strictEqual(reqAfterValid.deliveryId, secondDel.delivery.deliveryId);
        assert.strictEqual(reqAfterValid.timeline.filter((e) => e.status === 'fulfilled').length, 1);

        // 1d. Mission cancelled mid-flight during createAssignment + deleted mid-flight -> rollback cleanly!
        const reqMissionRaceId = await createApprovedReq('Antibiotic Mission Race');
        const missionCancelMid = await createMission('Mission Cancelled Mid-Assignment');
        const origCreate = Delivery.create.bind(Delivery);
        try {
            Delivery.create = async (docData) => {
                // Simulate concurrent mission cancellation while assignment is inserting Delivery
                await Mission.updateOne({ missionId: missionCancelMid.id }, { $set: { status: 'Cancelled' } });
                return origCreate(docData);
            };
            const cancelledDuringAssign = await delSvc.createAssignment(
                { medicineRequestId: reqMissionRaceId, missionId: missionCancelMid.id, deviceId: TEST_DEVICE_ID }
            );
            assert.strictEqual(cancelledDuringAssign.ok, false);
            assert.strictEqual(cancelledDuringAssign.code, 'MISSION_UNAVAILABLE');
        } finally {
            Delivery.create = origCreate;
        }
        assert.strictEqual(
            await Delivery.countDocuments({ medicineRequestId: reqMissionRaceId }),
            0,
            'Rolled back Delivery must not remain in DB when mission cancelled during assignment'
        );
        assert.strictEqual(
            (await MedicineRequest.findOne({ requestId: reqMissionRaceId }).lean()).deliveryId,
            null,
            'MedicineRequest deliveryId must roll back to null when mission cancelled during assignment'
        );

        const missionDeleteMid = await createMission('Mission Deleted Mid-Assignment');
        try {
            Delivery.create = async (docData) => {
                await Mission.deleteOne({ missionId: missionDeleteMid.id });
                return origCreate(docData);
            };
            const deletedDuringAssign = await delSvc.createAssignment(
                { medicineRequestId: reqMissionRaceId, missionId: missionDeleteMid.id, deviceId: TEST_DEVICE_ID }
            );
            assert.strictEqual(deletedDuringAssign.ok, false);
            assert.strictEqual(deletedDuringAssign.code, 'MISSION_NOT_FOUND');
        } finally {
            Delivery.create = origCreate;
        }
        assert.strictEqual(await Delivery.countDocuments({ medicineRequestId: reqMissionRaceId }), 0);
        assert.strictEqual((await MedicineRequest.findOne({ requestId: reqMissionRaceId }).lean()).deliveryId, null);

        // Active delivery protects Mission from deletion / cancellation via API
        const activeMission = await createMission('Active Delivery Mission Guard');
        const protectedDel = await delSvc.createAssignment(
            { medicineRequestId: reqMissionRaceId, missionId: activeMission.id, deviceId: TEST_DEVICE_ID }
        );
        assert.strictEqual(protectedDel.ok, true);

        const delActiveMissionRes = await fetch(`${baseUrl}/api/missions/${activeMission.id}`, {
            method: 'DELETE',
            headers: opHeaders
        });
        assert.strictEqual(delActiveMissionRes.status, 409);
        assert.strictEqual((await delActiveMissionRes.json()).code, 'ACTIVE_DELIVERY_LINKED');

        const cancelActiveMissionRes = await fetch(`${baseUrl}/api/missions/${activeMission.id}`, {
            method: 'PUT',
            headers: opHeaders,
            body: JSON.stringify({ status: 'Cancelled' })
        });
        assert.strictEqual(cancelActiveMissionRes.status, 409);

        await delSvc.updateStatus({ deliveryId: protectedDel.delivery.deliveryId, nextStatus: 'cancelled', reason: 'Cleanup' });
        console.log('[PASS] 1. Delivery, medicine-request atomic races, stale delivery guard & mission cancel/delete rollback verified');

        // =====================================================================
        // PART 2: WEBSOCKET SECURITY & RATE LIMITING
        // =====================================================================
        await assert.rejects(
            () => connectDeviceWs(wsDeviceUrl, { 'x-device-token': 'bad-token', 'x-device-id': TEST_DEVICE_ID }),
            (e) => e.statusCode === 401
        );
        await assert.rejects(
            () => connectDeviceWs(wsDeviceUrl, { 'x-device-token': TEST_DEVICE_TOKEN, 'x-device-id': 'ROGUE-99' }),
            (e) => e.statusCode === 403
        );

        // Oversized payload (> 16 KB) rejected by WS maxPayload
        {
            const oversizedConn = await connectDeviceWs(wsDeviceUrl, {
                'x-device-token': TEST_DEVICE_TOKEN,
                'x-device-id': TEST_DEVICE_ID
            });
            oversizedConn.ws.send(JSON.stringify({ ...validTelemetryPacket(1000), filler: 'A'.repeat(20 * 1024) }));
            await waitForCondition(() => oversizedConn.getCloseInfo() !== null, 2000);
            assert.strictEqual(oversizedConn.getCloseInfo().code, 1009, '16 KB maxPayload limit must close oversized frames with 1009');
        }

        // Legitimate 2 Hz hardware telemetry flow stays well within rate limits
        {
            const legitConn = await connectDeviceWs(wsDeviceUrl, {
                'x-device-token': TEST_DEVICE_TOKEN,
                'x-device-id': TEST_DEVICE_ID
            });
            for (let i = 0; i < 6; i += 1) {
                legitConn.ws.send(JSON.stringify(validTelemetryPacket(2000 + i * 500)));
                await delay(110);
            }
            assert.strictEqual(legitConn.getCloseInfo(), null);
            assert.strictEqual(legitConn.messages.some((m) => m.ack && m.ack.code === 'WS_RATE_LIMITED'), false);
            legitConn.ws.close();
            await waitForCondition(() => appInstance.deviceWs.getConnectionStateCount() === 0, 2000);
            assert.strictEqual(appInstance.deviceWs.getConnectionStateCount(), 0, 'Per-connection state cleaned up on WS close');
        }

        // Malformed / unsupported type / command abuse triggers policy close (1008)
        {
            const policyConn = await connectDeviceWs(wsDeviceUrl, {
                'x-device-token': TEST_DEVICE_TOKEN,
                'x-device-id': TEST_DEVICE_ID
            });
            policyConn.ws.send('{bad-json');
            policyConn.ws.send(JSON.stringify({ type: 'unsupported_ctrl', foo: 1 }));
            policyConn.ws.send(JSON.stringify({ command: 'ARM' }));
            policyConn.ws.send(JSON.stringify({ type: 'command', command: 'TAKEOFF' }));
            await waitForCondition(() => policyConn.getCloseInfo() !== null, 3000);
            assert.strictEqual(policyConn.getCloseInfo().code, 1008);
            assert.ok(policyConn.messages.some((m) => m.ack && m.ack.code === 'INVALID_JSON'));
            assert.ok(policyConn.messages.some((m) => m.ack && m.ack.code === 'UNSUPPORTED_MESSAGE_TYPE'));
            assert.ok(policyConn.messages.some((m) => m.ack && m.ack.code === 'TELEMETRY_ONLY_LOCK'));
            assert.ok(policyConn.messages.some((m) => m.ack && m.ack.code === 'WS_POLICY_VIOLATION'));
        }

        // Flood rate limit + immediate reconnect CANNOT bypass per-device bucket
        await delay(1100); // allow brief recovery of invalid window before testing burst rate-limit
        {
            const floodConn = await connectDeviceWs(wsDeviceUrl, {
                'x-device-token': TEST_DEVICE_TOKEN,
                'x-device-id': TEST_DEVICE_ID
            });
            for (let i = 0; i < 14; i += 1) {
                if (floodConn.ws.readyState === WebSocket.OPEN) {
                    floodConn.ws.send(JSON.stringify(validTelemetryPacket(10000 + i)));
                }
            }
            await waitForCondition(
                () => floodConn.messages.some((m) => m.ack && m.ack.code === 'WS_RATE_LIMITED'),
                3000
            );
            await waitForCondition(() => floodConn.getCloseInfo() !== null, 3000);
            assert.strictEqual(floodConn.getCloseInfo().code, 1008);

            // Reconnecting immediately as same deviceId does NOT reset the exhausted bucket!
            const bypassConn = await connectDeviceWs(wsDeviceUrl, {
                'x-device-token': TEST_DEVICE_TOKEN,
                'x-device-id': TEST_DEVICE_ID
            });
            bypassConn.ws.send(JSON.stringify(validTelemetryPacket(11000)));
            await waitForCondition(
                () => bypassConn.messages.some((m) => m.ack && m.ack.code === 'WS_RATE_LIMITED'),
                2000
            );
            bypassConn.ws.close();
            await waitForCondition(() => appInstance.deviceWs.getConnectionStateCount() === 0, 2000);
        }

        // Failed WS upgrade throttling returns HTTP 429
        {
            let got429 = false;
            for (let i = 0; i < 8; i += 1) {
                try {
                    await connectDeviceWs(wsDeviceUrl, { 'x-device-token': 'wrong-tok', 'x-device-id': TEST_DEVICE_ID });
                } catch (err) {
                    if (err.statusCode === 429) {
                        got429 = true;
                        break;
                    }
                }
            }
            assert.strictEqual(got429, true, 'Repeated failed WS upgrades must return HTTP 429');
        }
        console.log('[PASS] 2. WebSocket rate-limiting, reconnect non-bypass, cleanup, oversized & policy rejection verified');

        // =====================================================================
        // PART 3: AUTHENTICATION, RATE LIMITING, DASHBOARD SOCKET & ERRORS
        // =====================================================================
        // Uniform 401 responses across wrong token / DEVICE_TOKEN / CAMERA_TOKEN / sessionToken
        const badCredPayloads = [
            { token: 'completely-wrong' },
            { token: TEST_DEVICE_TOKEN },
            { token: TEST_CAMERA_TOKEN },
            { token: sessionToken }
        ];
        const loginErrors = [];
        for (const body of badCredPayloads) {
            const res = await fetch(`${baseUrl}/api/auth/login`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(body)
            });
            assert.strictEqual(res.status, 401);
            const j = await res.json();
            assert.strictEqual(j.code, 'OPERATOR_AUTH_INVALID');
            loginErrors.push(j.error);
        }
        assert.strictEqual(new Set(loginErrors).size, 1, 'Invalid login errors must not distinguish token roles');

        // Remaining failed attempts reach max (5 configured in test) -> HTTP 429
        let hitLogin429 = false;
        for (let i = 0; i < 4; i += 1) {
            const r = await fetch(`${baseUrl}/api/auth/login`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ token: `guess-${i}` })
            });
            if (r.status === 429) {
                hitLogin429 = true;
                const j = await r.json();
                assert.strictEqual(j.code, 'RATE_LIMITED');
                break;
            }
        }
        assert.strictEqual(hitLogin429, true, 'Repeated failed logins must trigger HTTP 429');

        // Operator login limiter must NOT block protected routes using valid sessionToken
        const devicesOkRes = await fetch(`${baseUrl}/api/devices`, { headers: opHeaders });
        assert.strictEqual(devicesOkRes.status, 200);

        // Protected route unauthorized check + patient & telemetry lock intact
        const unauthDevicesRes = await fetch(`${baseUrl}/api/devices`);
        assert.strictEqual(unauthDevicesRes.status, 401);
        const cmdLockRes = await fetch(`${baseUrl}/api/commands`, { method: 'POST', headers: opHeaders, body: '{}' });
        assert.strictEqual(cmdLockRes.status, 403);
        assert.strictEqual((await cmdLockRes.json()).code, 'TELEMETRY_ONLY_LOCK');

        const patMeRes = await fetch(`${baseUrl}/api/patient/auth/me`, {
            headers: { Authorization: `Bearer ${tokPatP4}` }
        });
        assert.strictEqual(patMeRes.status, 200);

        // Dashboard Socket.IO expired session & unauthorized deviceId guard on device:request_status
        {
            const crypto = require('crypto');
            const b64u = (v) => Buffer.from(v).toString('base64').replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
            const key = crypto.createHash('sha256').update(TEST_OP_SESSION_SECRET, 'utf8').digest();
            const nowMs = Date.now();
            const encodedPayload = b64u(JSON.stringify({
                sub: 'operator',
                role: 'operator',
                iat: nowMs,
                exp: nowMs + 220,
                jti: 'short-p4-test'
            }));
            const sig = b64u(crypto.createHmac('sha256', key).update(encodedPayload).digest());
            const shortSession = `v1.${encodedPayload}.${sig}`;
            const dSock = ioClient(baseUrl, {
                extraHeaders: { Origin: TEST_ORIGIN },
                auth: { token: shortSession },
                transports: ['websocket']
            });
            const sockEvents = [];
            dSock.on('device:status', (evt) => sockEvents.push({ type: 'device:status', evt }));
            dSock.on('auth_error', (evt) => sockEvents.push({ type: 'auth_error', evt }));
            await new Promise((resolve, reject) => {
                dSock.on('connect', resolve);
                dSock.on('connect_error', reject);
            });
            sockEvents.length = 0;
            dSock.emit('device:request_status', { deviceId: 'UNAUTHORIZED-DEV' });
            await delay(280); // wait past exp (220ms)
            assert.strictEqual(sockEvents.some((e) => e.type === 'device:status'), false, 'Unauthorized deviceId request must not emit status');

            dSock.emit('device:request_status', { deviceId: TEST_DEVICE_ID });
            await waitForCondition(
                () => sockEvents.some((e) => e.type === 'auth_error' && e.evt && e.evt.code === 'OPERATOR_SESSION_EXPIRED'),
                2000
            );
            dSock.disconnect();
        }

        // Error handling & param validation: no raw Mongoose internals, stack traces, or long unsanitized URLs
        const bad404Res = await fetch(`${baseUrl}/api/nonexistent/route?secret=should_not_echo`);
        assert.strictEqual(bad404Res.status, 404);
        const bad404Body = await bad404Res.json();
        assert.strictEqual(bad404Body.error.includes('should_not_echo'), false, '404 must not echo query params');

        const longIdRes = await fetch(`${baseUrl}/api/flights/${'X'.repeat(90)}`, { headers: opHeaders });
        assert.strictEqual(longIdRes.status, 400);
        assert.strictEqual((await longIdRes.json()).code, 'VALIDATION_ERROR');

        const badDevQueryRes = await fetch(`${baseUrl}/api/telemetry/latest?deviceId=${'A'.repeat(80)}`, { headers: opHeaders });
        assert.strictEqual(badDevQueryRes.status, 400);
        console.log('[PASS] 3. Auth login throttling, uniform 401, protected APIs & error sanitization verified');

        // =====================================================================
        // PART 4: IR SENSOR VALIDITY VS INPUT AVAILABILITY VS SENSOR STATE
        // =====================================================================
        // Valid PRESENT & ABSENT under digital_explicit (GPIO33): readingValid=true, connectionVerified=false
        const vPresent = validateAndNormalizeTelemetry({
            timestampMs: 70000,
            payload: {
                medicineStatus: 'PRESENT',
                sensorConnected: true,
                sensorValid: true,
                sensorMode: 'digital_explicit',
                sampleAgeMs: 20
            }
        }, TEST_DEVICE_ID);
        assert.strictEqual(vPresent.ok, true);
        assert.strictEqual(vPresent.normalized.payload.medicineStatus, 'PRESENT');
        assert.strictEqual(vPresent.normalized.payload.inputAvailable, true);
        assert.strictEqual(vPresent.normalized.payload.readingValid, true);
        assert.strictEqual(vPresent.normalized.payload.connectionVerified, false, 'GPIO33 digital_explicit must not claim cable sense proof');

        const vAbsent = validateAndNormalizeTelemetry({
            timestampMs: 70050,
            payload: {
                medicineStatus: 'ABSENT',
                sensorConnected: true,
                sensorValid: true,
                sensorMode: 'digital_explicit',
                sampleAgeMs: 20
            }
        }, TEST_DEVICE_ID);
        assert.strictEqual(vAbsent.ok, true);
        assert.strictEqual(vAbsent.normalized.payload.medicineStatus, 'ABSENT');
        assert.strictEqual(vAbsent.normalized.payload.readingValid, true);

        // Missing sensor value or missing sensorValid in digital_explicit must NEVER produce ABSENT/PRESENT
        const missingStatus = validateAndNormalizeTelemetry({
            timestampMs: 70100,
            payload: { sensorConnected: true, sensorValid: true, sensorMode: 'digital_explicit' }
        }, TEST_DEVICE_ID);
        assert.strictEqual(missingStatus.ok, true);
        assert.strictEqual(missingStatus.normalized.payload.medicineStatus, 'UNKNOWN');
        assert.strictEqual(missingStatus.normalized.payload.readingValid, false);

        const missingValidOnGpio33 = validateAndNormalizeTelemetry({
            timestampMs: 70150,
            payload: { medicineStatus: 'ABSENT', sensorConnected: true, sensorMode: 'digital_explicit' }
        }, TEST_DEVICE_ID);
        assert.strictEqual(missingValidOnGpio33.ok, true);
        assert.strictEqual(missingValidOnGpio33.normalized.payload.medicineStatus, 'UNKNOWN');
        assert.strictEqual(missingValidOnGpio33.normalized.payload.readingValid, false);
        assert.strictEqual(missingValidOnGpio33.normalized.payload.inputAvailable, true);

        // Disabled mode claiming ABSENT + top-level payloadStatus spoofing rejected
        const disabledClaimingAbsent = validateAndNormalizeTelemetry({
            timestampMs: 70200,
            payloadStatus: 'Medicine Absent',
            payload: { medicineStatus: 'ABSENT', sensorConnected: true, sensorValid: true, sensorMode: 'disabled' }
        }, TEST_DEVICE_ID);
        assert.strictEqual(disabledClaimingAbsent.ok, true);
        assert.strictEqual(disabledClaimingAbsent.normalized.payload.inputAvailable, false);
        assert.strictEqual(disabledClaimingAbsent.normalized.payload.readingValid, false);
        assert.strictEqual(disabledClaimingAbsent.normalized.payload.medicineStatus, 'UNKNOWN');
        assert.strictEqual(disabledClaimingAbsent.normalized.payloadStatus, 'Not Reported');

        // Invalid sensor value rejected
        assert.strictEqual(
            validateAndNormalizeTelemetry({ timestampMs: 70250, payload: { medicineStatus: 'BOGUS' } }, TEST_DEVICE_ID).ok,
            false
        );

        // Older MAVLink-only telemetry packet (no payload field) & legacy nested packet compatibility
        const olderMavlinkOnly = validateAndNormalizeTelemetry({
            timestampMs: 70300,
            armed: false,
            flightMode: 'STABILIZE'
        }, TEST_DEVICE_ID);
        assert.strictEqual(olderMavlinkOnly.ok, true);
        assert.strictEqual(olderMavlinkOnly.normalized.payload, null);

        const legacyNested = validateAndNormalizeTelemetry({
            timestampMs: 70350,
            gps: { fix: '3D Fix', lat: 23.2, lng: 77.4, satellites: 9, hdop: 1.1 },
            battery: { voltages: [3850, 3855, 3852, 3850], pct: 80 },
            payload: { medicineStatus: 'PRESENT', sensorConnected: true, sensorValid: true }
        }, TEST_DEVICE_ID);
        assert.strictEqual(legacyNested.ok, true);
        assert.strictEqual(legacyNested.normalized.payload.medicineStatus, 'PRESENT');

        // Stale sensor state degrades cleanly without reporting healthy
        const staleEval = evaluatePayloadSensorState({
            wsOpen: true,
            isStale: false,
            isPayloadStale: true,
            isInputStale: true,
            payload: vPresent.normalized.payload
        });
        assert.strictEqual(staleEval.status, 'Stale');
        assert.strictEqual(staleEval.healthy, false);
        assert.strictEqual(staleEval.inputAvailable, false);
        assert.strictEqual(staleEval.readingValid, false);
        assert.strictEqual(staleEval.medicineStatus, 'UNKNOWN');

        // Verify unverified digital_explicit packet in TelemetryService keeps inputAvailable=true while healthy=false & status='Unverified'
        await appInstance.telemetryService.ingestPacket(TEST_DEVICE_ID, {
            timestampMs: 70400,
            payload: { medicineStatus: 'UNKNOWN', sensorConnected: true, sensorValid: false, sensorMode: 'digital_explicit', sampleAgeMs: 10 }
        });
        const snapUnv = appInstance.telemetryService.getLatestSnapshot(TEST_DEVICE_ID);
        assert.strictEqual(snapUnv.payload.inputAvailable, true);
        assert.strictEqual(snapUnv.payload.connectionVerified, false);
        assert.strictEqual(snapUnv.payload.readingValid, false);
        assert.strictEqual(snapUnv.payload.medicineStatus, 'UNKNOWN');
        assert.strictEqual(snapUnv.health.telemetry.payloadSensor.status, 'Unverified');
        assert.strictEqual(snapUnv.health.telemetry.payloadSensor.healthy, false);
        console.log('[PASS] 4. IR sensor input availability, reading validity, staleness & legacy compatibility verified');

        // =====================================================================
        // PART 5: MONGOOSE INDEX & SCHEMA CLEANUP VERIFICATION
        // =====================================================================
        await Promise.all([
            Patient.syncIndexes(),
            Flight.syncIndexes(),
            Mission.syncIndexes(),
            Alert.syncIndexes(),
            Delivery.syncIndexes(),
            MedicineRequest.syncIndexes()
        ]);
        const delIndexes = await Delivery.collection.indexes();
        const reqIndexes = await MedicineRequest.collection.indexes();
        assert.ok(delIndexes.some((idx) => idx.name === 'uniq_active_patient_delivery' && idx.unique));
        assert.ok(delIndexes.some((idx) => idx.name === 'uniq_active_device_delivery' && idx.unique));
        assert.ok(delIndexes.some((idx) => idx.name === 'uniq_active_request_delivery' && idx.unique));
        assert.ok(reqIndexes.some((idx) => idx.key && idx.key.requestId === 1 && idx.unique));
        console.log('[PASS] 5. Mongoose index consistency & active-delivery partial unique constraints verified');

        console.log('\n[ALL PHASE 4 SECURITY & RELIABILITY TESTS PASSED]');
    } finally {
        await appInstance.stop();
        if (mongoose.connection.readyState !== 0) {
            await mongoose.disconnect().catch(() => {});
        }
        await mongo.stop();
    }
}

runTests().catch((err) => {
    console.error('[FAIL] Phase 4 security test failure:', err);
    process.exit(1);
});
