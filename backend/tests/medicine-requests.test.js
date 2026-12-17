'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const assert = require('assert');
const { spawn } = require('child_process');
const { io: ioClient } = require('socket.io-client');
const { createBackendApp } = require('../server');
const Patient = require('../src/models/Patient');
const Mission = require('../src/models/Mission');
const Delivery = require('../src/models/Delivery');
const MedicineRequest = require('../src/models/MedicineRequest');
const { createMedicineRequestService } = require('../src/services/medicine-request.service');

const TEST_DEVICE_TOKEN = 'test-dev-token-p6a-0123456789abcdef0123456789abcdef';
const TEST_OPERATOR_TOKEN = 'test-op-token-p6a-fedcba9876543210fedcba9876543210';
const TEST_OP_SESSION_SECRET = 'test-op-secret-p6a-00112233445566778899aabbccddeeff';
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
    const dbDir = fs.mkdtempSync(path.join(os.tmpdir(), 'medicopter-p6a-mongod-'));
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
        uri: `mongodb://127.0.0.1:${port}/medicopter_p6a_test`,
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

function validPayload(overrides = {}) {
    return {
        medicineName: 'Paracetamol',
        strength: '500 mg',
        medicineForm: 'tablet',
        quantity: 2,
        quantityUnit: 'strips',
        instructions: 'Please seal well against moisture.',
        deliveryAddress: 'Flat 304, Shanti Niketan Apartments, MG Road',
        locality: 'Arera Colony',
        pinCode: '462016',
        landmark: 'Near Habibganj Post Office',
        ...overrides
    };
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

function assertSanitizedPatientRequest(reqDto) {
    const raw = JSON.stringify(reqDto);
    assert.ok(!raw.includes('patientId'), 'Patient response must not expose patientId');
    assert.ok(!raw.includes('firebaseUid'), 'Patient response must not expose firebaseUid');
    assert.ok(!raw.includes('phoneE164'), 'Patient response must not expose phoneE164');
    assert.strictEqual(reqDto._id, undefined, 'Patient response must not include Mongo _id');
}

async function main() {
    const mongo = await startEphemeralMongod();
    const TEST_PAT_JWT_SECRET = 'test-medreq-patient-jwt-secret-0123456789abcdef';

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
            allowedDeviceIds: [TEST_DEVICE_ID],
            allowedOrigins: [TEST_ORIGIN]
        }
    );

    try {
        const { port } = await appInstance.start();
        const baseUrl = `http://127.0.0.1:${port}`;

        await Promise.all([
            Patient.deleteMany({}),
            Mission.deleteMany({}),
            Delivery.deleteMany({}),
            MedicineRequest.deleteMany({})
        ]);

        const [patReqA, patReqB] = await Patient.create([
            { patientId: 'PAT-REQ-A', phoneE164: '+919844441111', displayName: 'Patient Request A', status: 'active' },
            { patientId: 'PAT-REQ-B', phoneE164: '+919844442222', displayName: 'Patient Request B', status: 'active' }
        ]);

        const tokReqA = (await appInstance.patientAuthService.createSessionForPatient(patReqA)).tokens.accessToken;
        const tokReqB = (await appInstance.patientAuthService.createSessionForPatient(patReqB)).tokens.accessToken;

        const opLoginRes = await fetch(`${baseUrl}/api/auth/login`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ token: TEST_OPERATOR_TOKEN })
        });
        assert.strictEqual(opLoginRes.status, 200);
        const opSessionToken = (await opLoginRes.json()).sessionToken;

        const patAHeaders = { 'Content-Type': 'application/json', Authorization: `Bearer ${tokReqA}` };
        const patBHeaders = { 'Content-Type': 'application/json', Authorization: `Bearer ${tokReqB}` };
        const opHeaders = { Authorization: `Bearer ${opSessionToken}` };

        // 1. Valid patient request submission (including attempt to spoof patientId/status/requestId)
        const createARes = await fetch(`${baseUrl}/api/patient/medicine-requests`, {
            method: 'POST',
            headers: patAHeaders,
            body: JSON.stringify(
                validPayload({
                    patientId: 'PAT-REQ-B',
                    status: 'approved',
                    requestId: 'REQ-SPOOFED'
                })
            )
        });
        assert.strictEqual(createARes.status, 201);
        const createABody = await createARes.json();
        assert.strictEqual(createABody.ok, true);
        const reqA1 = createABody.request;
        assert.match(reqA1.requestId, /^REQ-\d{8}-[0-9A-F]{6}$/);
        assert.notStrictEqual(reqA1.requestId, 'REQ-SPOOFED');
        assert.strictEqual(reqA1.status, 'pending_review');
        assert.strictEqual(reqA1.medicineName, 'Paracetamol');
        assert.strictEqual(reqA1.quantity, 2);
        assert.strictEqual(reqA1.pinCode, '462016');
        assert.strictEqual(reqA1.timeline.length, 1);
        assert.strictEqual(reqA1.timeline[0].status, 'pending_review');
        assertSanitizedPatientRequest(reqA1);

        // Verify ownership & zero unintended Mission / Delivery side effects
        const storedA1 = await MedicineRequest.findOne({ requestId: reqA1.requestId }).lean();
        assert.ok(storedA1);
        assert.strictEqual(storedA1.patientId, 'PAT-REQ-A');
        assert.strictEqual(await Mission.countDocuments({}), 0);
        assert.strictEqual(await Delivery.countDocuments({}), 0);
        console.log('[PASS] 1. Valid request stored in MongoDB with server-derived ownership and zero side-effect missions/deliveries');

        // 2-5. Input validation: missing fields, invalid quantity, invalid PIN, oversized inputs
        const invalidCases = [
            { label: 'missing medicineName', body: validPayload({ medicineName: '   ' }) },
            { label: 'missing deliveryAddress', body: validPayload({ deliveryAddress: '' }) },
            { label: 'missing locality', body: validPayload({ locality: '' }) },
            { label: 'invalid medicineForm', body: validPayload({ medicineForm: 'patch' }) },
            { label: 'invalid quantityUnit', body: validPayload({ quantityUnit: 'liters' }) },
            { label: 'zero quantity', body: validPayload({ quantity: 0 }) },
            { label: 'negative quantity', body: validPayload({ quantity: -3 }) },
            { label: 'decimal quantity', body: validPayload({ quantity: 2.5 }) },
            { label: 'excessive quantity', body: validPayload({ quantity: 5000 }) },
            { label: 'non-numeric quantity', body: validPayload({ quantity: 'two' }) },
            { label: '5-digit PIN', body: validPayload({ pinCode: '46201' }) },
            { label: 'PIN starting with 0', body: validPayload({ pinCode: '062016' }) },
            { label: 'non-digit PIN', body: validPayload({ pinCode: '46201A' }) },
            { label: 'excessively long medicineName', body: validPayload({ medicineName: 'M'.repeat(121) }) },
            { label: 'excessively long instructions', body: validPayload({ instructions: 'I'.repeat(401) }) },
            { label: 'excessively long deliveryAddress', body: validPayload({ deliveryAddress: 'A'.repeat(241) }) },
            { label: 'excessively long strength', body: validPayload({ strength: 'S'.repeat(61) }) }
        ];
        for (const c of invalidCases) {
            const badRes = await fetch(`${baseUrl}/api/patient/medicine-requests`, {
                method: 'POST',
                headers: patAHeaders,
                body: JSON.stringify(c.body)
            });
            assert.strictEqual(badRes.status, 400, `Expected 400 for case: ${c.label}`);
            const badBody = await badRes.json();
            assert.strictEqual(badBody.ok, false);
            assert.strictEqual(badBody.code, 'VALIDATION_ERROR');
        }
        console.log('[PASS] 2-5. Missing fields, invalid quantity, invalid PIN & oversized text rejected (400)');

        // 6-8. Auth isolation: unauthenticated, operator token, device token rejected on patient APIs
        for (const [label, hdrs] of [
            ['unauthenticated', { 'Content-Type': 'application/json' }],
            ['operator token', { 'Content-Type': 'application/json', Authorization: `Bearer ${opSessionToken}` }],
            ['device token', { 'Content-Type': 'application/json', Authorization: `Bearer ${TEST_DEVICE_TOKEN}` }]
        ]) {
            const rPost = await fetch(`${baseUrl}/api/patient/medicine-requests`, {
                method: 'POST',
                headers: hdrs,
                body: JSON.stringify(validPayload())
            });
            assert.strictEqual(rPost.status, 401, `POST expected 401 for ${label}`);

            const rGet = await fetch(`${baseUrl}/api/patient/medicine-requests`, { headers: hdrs });
            assert.strictEqual(rGet.status, 401, `GET list expected 401 for ${label}`);
        }
        console.log('[PASS] 6-8. Unauthenticated, operator, and device credentials rejected on patient APIs');

        // 9-10. Create second request for Patient A and one for Patient B -> test isolation + pagination
        const createA2Res = await fetch(`${baseUrl}/api/patient/medicine-requests`, {
            method: 'POST',
            headers: patAHeaders,
            body: JSON.stringify(validPayload({ medicineName: 'Insulin Glargine', medicineForm: 'injection', quantity: 1, quantityUnit: 'packs', strength: '100 IU/mL' }))
        });
        assert.strictEqual(createA2Res.status, 201);
        const reqA2 = (await createA2Res.json()).request;

        const createBRes = await fetch(`${baseUrl}/api/patient/medicine-requests`, {
            method: 'POST',
            headers: patBHeaders,
            body: JSON.stringify(validPayload({ medicineName: 'Amoxicillin', medicineForm: 'capsule', quantity: 10, quantityUnit: 'capsules', pinCode: '110029' }))
        });
        assert.strictEqual(createBRes.status, 201);
        const reqB1 = (await createBRes.json()).request;

        // Patient A cannot read Patient B's request -> 404 identical to nonexistent ID
        const patBReadsA = await fetch(`${baseUrl}/api/patient/medicine-requests/${reqA1.requestId}`, { headers: patBHeaders });
        const patBReadsMissing = await fetch(`${baseUrl}/api/patient/medicine-requests/REQ-20261205-FFFFFF`, { headers: patBHeaders });
        assert.strictEqual(patBReadsA.status, 404);
        assert.strictEqual(patBReadsMissing.status, 404);
        assert.deepStrictEqual(await patBReadsA.json(), await patBReadsMissing.json());

        // Patient A reads own detail -> 200
        const patAReadsOwn = await fetch(`${baseUrl}/api/patient/medicine-requests/${reqA1.requestId}`, { headers: patAHeaders });
        assert.strictEqual(patAReadsOwn.status, 200);
        assert.strictEqual((await patAReadsOwn.json()).request.requestId, reqA1.requestId);

        // Patient-scoped paginated listing
        const patAListP1 = await (await fetch(`${baseUrl}/api/patient/medicine-requests?page=1&limit=1`, { headers: patAHeaders })).json();
        assert.strictEqual(patAListP1.total, 2);
        assert.strictEqual(patAListP1.count, 1);
        assert.strictEqual(patAListP1.requests[0].requestId, reqA2.requestId);
        assertSanitizedPatientRequest(patAListP1.requests[0]);

        const patBList = await (await fetch(`${baseUrl}/api/patient/medicine-requests`, { headers: patBHeaders })).json();
        assert.strictEqual(patBList.total, 1);
        assert.strictEqual(patBList.requests[0].requestId, reqB1.requestId);
        console.log('[PASS] 9-10. Cross-patient isolation (404 parity) & patient-scoped pagination verified');

        // 11. Duplicate requestId collision recovery & uniqueness
        let seq = 0;
        const collidingService = createMedicineRequestService({
            idGenerator: () => {
                seq += 1;
                return seq === 1 ? reqA1.requestId : 'REQ-20261206-RETRY1';
            }
        });
        const retryResult = await collidingService.createPatientRequest('PAT-REQ-A', validPayload({ medicineName: 'Azithromycin' }));
        assert.strictEqual(retryResult.ok, true);
        assert.strictEqual(retryResult.request.requestId, 'REQ-20261206-RETRY1');
        assert.strictEqual(seq, 2);
        await expectUniqueRequestIndex();
        console.log('[PASS] 11. Duplicate requestId collision prevention & auto-retry verified');

        // 12. Operator read-only endpoint auth & filtering
        assert.strictEqual((await fetch(`${baseUrl}/api/medicine-requests`)).status, 401);
        assert.strictEqual((await fetch(`${baseUrl}/api/medicine-requests`, { headers: patAHeaders })).status, 401);
        assert.strictEqual((await fetch(`${baseUrl}/api/medicine-requests`, { headers: { Authorization: `Bearer ${TEST_DEVICE_TOKEN}` } })).status, 401);

        const opAllRes = await fetch(`${baseUrl}/api/medicine-requests?page=1&limit=10`, { headers: opHeaders });
        assert.strictEqual(opAllRes.status, 200);
        const opAllBody = await opAllRes.json();
        assert.strictEqual(opAllBody.total, 4);
        assert.ok(opAllBody.requests.some((r) => r.patientId === 'PAT-REQ-B' && r.requestId === reqB1.requestId));

        const opFilterName = await (await fetch(`${baseUrl}/api/medicine-requests?medicineName=insulin`, { headers: opHeaders })).json();
        assert.strictEqual(opFilterName.total, 1);
        assert.strictEqual(opFilterName.requests[0].requestId, reqA2.requestId);

        const opFilterId = await (await fetch(`${baseUrl}/api/medicine-requests?requestId=${reqB1.requestId}`, { headers: opHeaders })).json();
        assert.strictEqual(opFilterId.total, 1);
        assert.strictEqual(opFilterId.requests[0].medicineName, 'Amoxicillin');

        const opBadStatus = await fetch(`${baseUrl}/api/medicine-requests?status=invalid_status`, { headers: opHeaders });
        assert.strictEqual(opBadStatus.status, 400);
        assert.strictEqual(opAllBody.summary.total, 4);
        assert.strictEqual(opAllBody.summary.pending_review, 4);
        console.log('[PASS] 12. Operator read-only listing auth, filters & summary counts verified');

        // 13. Operator detail view (masked phone + name, zero firebaseUid) & 404
        assert.strictEqual((await fetch(`${baseUrl}/api/medicine-requests/${reqA1.requestId}`)).status, 401);
        const opDetailRes = await fetch(`${baseUrl}/api/medicine-requests/${reqA1.requestId}`, { headers: opHeaders });
        assert.strictEqual(opDetailRes.status, 200);
        const opDetailBody = await opDetailRes.json();
        assert.strictEqual(opDetailBody.request.requestId, reqA1.requestId);
        assert.strictEqual(opDetailBody.request.patientDisplayName, 'Patient Request A');
        assert.ok(opDetailBody.request.patientPhoneMasked && opDetailBody.request.patientPhoneMasked.includes('*'));
        assert.ok(!JSON.stringify(opDetailBody.request).includes('firebaseUid'));
        assert.strictEqual((await fetch(`${baseUrl}/api/medicine-requests/REQ-20261206-NOPE00`, { headers: opHeaders })).status, 404);

        // 14. Connect Patient A, Patient B (/patient) and Operator (/) Socket.IO clients
        const { sock: patASock, events: patAEvents } = await connectSocket(`${baseUrl}/patient`, {
            token: tokReqA,
            listenEvents: ['medicine-request:updated']
        });
        const { sock: patBSock, events: patBEvents } = await connectSocket(`${baseUrl}/patient`, {
            token: tokReqB,
            listenEvents: ['medicine-request:updated']
        });
        const { sock: dashSock, events: dashEvents } = await connectSocket(baseUrl, {
            token: opSessionToken,
            origin: TEST_ORIGIN,
            listenEvents: ['medicine-request:updated']
        });

        // Unauthenticated / patient status updates must fail with 401
        assert.strictEqual((await fetch(`${baseUrl}/api/medicine-requests/${reqA1.requestId}/status`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ status: 'under_review' })
        })).status, 401);
        assert.strictEqual((await fetch(`${baseUrl}/api/medicine-requests/${reqA1.requestId}/status`, {
            method: 'PATCH',
            headers: patAHeaders,
            body: JSON.stringify({ status: 'approved' })
        })).status, 401);

        // Valid transition pending_review -> under_review -> approved -> fulfilled (+ server-derived actor + timeline)
        const opJsonHeaders = { 'Content-Type': 'application/json', ...opHeaders };
        const reviewRes = await fetch(`${baseUrl}/api/medicine-requests/${reqA1.requestId}/status`, {
            method: 'PATCH',
            headers: opJsonHeaders,
            body: JSON.stringify({ status: 'under_review', note: 'Checking cold chain stock.', actor: 'SpoofedAdmin' })
        });
        assert.strictEqual(reviewRes.status, 200);
        const reviewDto = (await reviewRes.json()).request;
        assert.strictEqual(reviewDto.status, 'under_review');
        assert.strictEqual(reviewDto.timeline.length, 2);
        assert.strictEqual(reviewDto.timeline[1].message, 'Checking cold chain stock.');
        assert.ok(reviewDto.timeline[1].actor && !reviewDto.timeline[1].actor.includes('SpoofedAdmin'));

        // Patient A receives real-time update ONLY in Patient A's room; Patient B receives ZERO events
        const patAReviewEvt = await waitForEvent(patAEvents, 'medicine-request:updated', (p) => p && p.request && p.request.status === 'under_review');
        assert.strictEqual(patAReviewEvt.request.requestId, reqA1.requestId);
        assertSanitizedPatientRequest(patAReviewEvt.request);
        assert.ok(!JSON.stringify(patAReviewEvt.request).includes('actor'));
        await delay(120);
        assert.strictEqual(patBEvents.length, 0, 'Patient B must never receive Patient A medicine-request:updated events');

        // Dashboard operator socket receives live medicine-request:updated event
        const dashEvt = await waitForEvent(dashEvents, 'medicine-request:updated', (p) => p && p.request && p.request.requestId === reqA1.requestId);
        assert.strictEqual(dashEvt.request.status, 'under_review');

        // Approve request: verify zero auto-created Missions or Deliveries!
        const approveRes = await fetch(`${baseUrl}/api/medicine-requests/${reqA1.requestId}/status`, {
            method: 'PATCH',
            headers: opJsonHeaders,
            body: JSON.stringify({ status: 'approved', note: 'Approved for pharmacy batch #4.' })
        });
        assert.strictEqual(approveRes.status, 200);
        assert.strictEqual(await Mission.countDocuments({}), 0, 'Approving medicine request must not auto-create a Mission');
        assert.strictEqual(await Delivery.countDocuments({}), 0, 'Approving medicine request must not auto-create a Delivery');

        const fulfillRes = await fetch(`${baseUrl}/api/medicine-requests/${reqA1.requestId}/status`, {
            method: 'PATCH',
            headers: opJsonHeaders,
            body: JSON.stringify({ status: 'fulfilled' })
        });
        assert.strictEqual(fulfillRes.status, 200);

        // Reject transition & terminal transition checks
        const rejectRes = await fetch(`${baseUrl}/api/medicine-requests/${reqB1.requestId}/status`, {
            method: 'PATCH',
            headers: opJsonHeaders,
            body: JSON.stringify({ status: 'rejected', note: 'Out of stock in local dispensary.' })
        });
        assert.strictEqual(rejectRes.status, 200);

        // Patient B received its own rejection in its room
        const patBRejEvt = await waitForEvent(patBEvents, 'medicine-request:updated', (p) => p && p.request && p.request.requestId === reqB1.requestId);
        assert.strictEqual(patBRejEvt.request.status, 'rejected');

        // Invalid status transitions, invalid status value, oversized note, and missing request 404
        assert.strictEqual((await fetch(`${baseUrl}/api/medicine-requests/${reqB1.requestId}/status`, {
            method: 'PATCH', headers: opJsonHeaders, body: JSON.stringify({ status: 'approved' })
        })).status, 400);
        assert.strictEqual((await fetch(`${baseUrl}/api/medicine-requests/${reqA1.requestId}/status`, {
            method: 'PATCH', headers: opJsonHeaders, body: JSON.stringify({ status: 'cancelled' })
        })).status, 400);
        assert.strictEqual((await fetch(`${baseUrl}/api/medicine-requests/${reqA2.requestId}/status`, {
            method: 'PATCH', headers: opJsonHeaders, body: JSON.stringify({ status: 'fulfilled' })
        })).status, 400);
        assert.strictEqual((await fetch(`${baseUrl}/api/medicine-requests/${reqA2.requestId}/status`, {
            method: 'PATCH', headers: opJsonHeaders, body: JSON.stringify({ status: 'magic_status' })
        })).status, 400);
        assert.strictEqual((await fetch(`${baseUrl}/api/medicine-requests/${reqA2.requestId}/status`, {
            method: 'PATCH', headers: opJsonHeaders, body: JSON.stringify({ status: 'under_review', note: 'X'.repeat(241) })
        })).status, 400);
        assert.strictEqual((await fetch(`${baseUrl}/api/medicine-requests/REQ-20261206-MISSING/status`, {
            method: 'PATCH', headers: opJsonHeaders, body: JSON.stringify({ status: 'under_review' })
        })).status, 404);

        const postUpdateSummary = (await (await fetch(`${baseUrl}/api/medicine-requests`, { headers: opHeaders })).json()).summary;
        assert.strictEqual(postUpdateSummary.fulfilled, 1);
        assert.strictEqual(postUpdateSummary.rejected, 1);
        assert.strictEqual(postUpdateSummary.pending_review, 2);

        patASock.disconnect();
        patBSock.disconnect();
        dashSock.disconnect();
        console.log('[PASS] 13-14. Operator detail, status transitions, note validation, Socket.IO room isolation & zero delivery side-effects verified');

        // 15. Post-persistence Socket.IO / notification failures never fail request save, plus sort options
        const isolatedSvc = createMedicineRequestService({
            emitter: {
                emit: () => { throw new Error('Simulated Socket.IO emitter failure'); }
            },
            patientNotificationService: {
                notifyMedicineRequestEvent: async () => { throw new Error('Simulated notification service failure'); }
            }
        });
        const isoCreateRes = await isolatedSvc.createPatientRequest('PAT-REQ-A', {
            medicineName: 'Isolated Persist Med',
            medicineForm: 'tablet',
            quantity: 1,
            quantityUnit: 'packs',
            deliveryAddress: '99 Safe Storage Lane',
            locality: 'Central Sector',
            pinCode: '462016'
        });
        assert.strictEqual(isoCreateRes.ok, true);
        assert.strictEqual(isoCreateRes.request.status, 'pending_review');
        const isoInDb = await MedicineRequest.findOne({ requestId: isoCreateRes.request.requestId }).lean();
        assert.ok(isoInDb && isoInDb.medicineName === 'Isolated Persist Med');

        const isoPatchRes = await isolatedSvc.updateRequestStatus({
            requestId: isoCreateRes.request.requestId,
            nextStatus: 'under_review',
            note: 'Safe even if socket throws',
            operatorAuth: { ok: true, method: 'token' }
        });
        assert.strictEqual(isoPatchRes.ok, true);
        assert.strictEqual(isoPatchRes.request.status, 'under_review');

        const oldestSortJson = await (await fetch(`${baseUrl}/api/medicine-requests?sort=oldest&limit=10`, { headers: opHeaders })).json();
        const newestSortJson = await (await fetch(`${baseUrl}/api/medicine-requests?sort=newest&limit=10`, { headers: opHeaders })).json();
        assert.strictEqual(oldestSortJson.ok, true);
        assert.strictEqual(newestSortJson.ok, true);
        assert.ok(oldestSortJson.requests.length >= 2);
        assert.strictEqual(
            oldestSortJson.requests[0].requestId,
            newestSortJson.requests[newestSortJson.requests.length - 1].requestId
        );
        const badSortRes = await fetch(`${baseUrl}/api/medicine-requests?sort=bogus`, { headers: opHeaders });
        assert.strictEqual(badSortRes.status, 400);
        console.log('[PASS] 15. Post-persistence Socket.IO/notification failure isolation & sort validation verified');
        console.log('\n[ALL MEDICINE REQUEST TESTS PASSED]');
    } finally {
        await appInstance.stop();
        await mongo.stop();
    }
}

async function expectUniqueRequestIndex() {
    await MedicineRequest.init();
    const first = await MedicineRequest.findOne({}).lean();
    assert.ok(first);
    await assert.rejects(
        () => MedicineRequest.create({
            requestId: first.requestId,
            patientId: first.patientId,
            medicineName: 'Duplicate Check',
            medicineForm: 'tablet',
            quantity: 1,
            quantityUnit: 'tablets',
            deliveryAddress: 'Line 1 Main Street',
            locality: 'Zone 1',
            pinCode: '462016'
        }),
        (err) => err && err.code === 11000
    );
}

main().catch((err) => {
    console.error('[FAILED]', err);
    process.exit(1);
});
