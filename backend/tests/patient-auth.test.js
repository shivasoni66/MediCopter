'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const assert = require('assert');
const { spawn } = require('child_process');
const { createBackendApp } = require('../server');
const Patient = require('../src/models/Patient');
const { normalizePhoneE164, maskPhoneNumber } = require('../src/models/Patient');
const { normalizePrivateKey } = require('../src/config/environment');

const TEST_DEVICE_TOKEN = 'test-dev-token-patient-suite-0123456789abcdef';
const TEST_OPERATOR_TOKEN = 'test-op-token-patient-suite-fedcba9876543210';
const TEST_OP_SESSION_SECRET = 'test-op-secret-patient-suite-0011223344556677';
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
    const dbDir = fs.mkdtempSync(path.join(os.tmpdir(), 'medicopter-patient-mongod-'));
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
        uri: `mongodb://127.0.0.1:${port}/medicopter_patient_test`,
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
    const calls = [];
    return {
        tokens,
        calls,
        async verifyIdToken(idToken, checkRevoked) {
            calls.push({ idToken, checkRevoked });
            if (!tokens.has(idToken)) {
                const err = new Error('Firebase ID token has invalid signature.');
                err.code = 'auth/argument-error';
                throw err;
            }
            const entry = tokens.get(idToken);
            if (entry.errorCode) {
                const err = new Error(entry.errorMessage || 'Token error');
                err.code = entry.errorCode;
                throw err;
            }
            return entry.claims;
        }
    };
}

(async () => {
    process.env.LOG_LEVEL = 'silent';

    // -------------------------------------------------------------------------
    // PART 0: Helpers & Fail-Closed Startup Without Firebase Env Vars
    // -------------------------------------------------------------------------
    assert.strictEqual(normalizePhoneE164(' +91 98765-43210 '), '+919876543210');
    assert.strictEqual(normalizePhoneE164('9876543210'), null, 'Non-E.164 phone without +country must be rejected');
    assert.strictEqual(maskPhoneNumber('+919876543210'), '+91******3210');
    assert.strictEqual(normalizePrivateKey('"line1\\nline2"'), 'line1\nline2');

    const unconfiguredPort = await getFreePort();
    const unconfApp = createBackendApp({
        port: 0,
        nodeEnv: 'test',
        mongodbUri: `mongodb://127.0.0.1:${unconfiguredPort}/unconf_fb`,
        dbConnectTimeoutMs: 250,
        deviceToken: TEST_DEVICE_TOKEN,
        operatorToken: TEST_OPERATOR_TOKEN,
        operatorSessionSecret: TEST_OP_SESSION_SECRET,
        firebaseProjectId: '',
        firebaseClientEmail: '',
        firebasePrivateKey: '',
        allowedOrigins: [TEST_ORIGIN]
    });
    const { port: unconfHttpPort } = await unconfApp.start();
    try {
        const healthRes = await fetch(`http://127.0.0.1:${unconfHttpPort}/health`);
        assert.strictEqual(healthRes.status, 200, 'Backend must still start cleanly when Firebase env vars are absent');
        const failClosedRes = await fetch(`http://127.0.0.1:${unconfHttpPort}/api/patient/auth/me`, {
            headers: { Authorization: 'Bearer some.firebase.token' }
        });
        assert.strictEqual(failClosedRes.status, 503);
        assert.strictEqual((await failClosedRes.json()).code, 'PATIENT_AUTH_UNCONFIGURED');
        console.log('[PASS] 0. Helpers & fail-closed patient auth when Firebase Admin is unconfigured');
    } finally {
        await unconfApp.stop();
    }

    // -------------------------------------------------------------------------
    // PART 1: Full MongoDB + Firebase Verification & Account Linking Tests
    // -------------------------------------------------------------------------
    const mongo = await startEphemeralMongod();
    const fakeFirebaseAuth = createFakeFirebaseAuth();
    const appInstance = createBackendApp(
        {
            port: 0,
            nodeEnv: 'test',
            mongodbUri: mongo.uri,
            dbConnectTimeoutMs: 5000,
            deviceToken: TEST_DEVICE_TOKEN,
            operatorToken: TEST_OPERATOR_TOKEN,
            operatorSessionSecret: TEST_OP_SESSION_SECRET,
            allowedOrigins: [TEST_ORIGIN]
        },
        { firebaseAuth: fakeFirebaseAuth }
    );

    try {
        const { port } = await appInstance.start();
        const baseUrl = `http://127.0.0.1:${port}`;
        assert.strictEqual(appInstance.dbManager.getStatus().connected, true);

        // Pre-create multiple unlinked patients (verifies partial unique index allows multiple firebaseUid: null)
        await Patient.init();
        await Patient.deleteMany({});
        await Patient.create([
            {
                patientId: 'PAT-001',
                firebaseUid: null,
                phoneE164: '+919876543210',
                displayName: 'Aarav Verma',
                languagePref: 'en',
                status: 'active'
            },
            {
                patientId: 'PAT-002',
                firebaseUid: null,
                phoneE164: '+919876543211',
                displayName: 'Meera Nair',
                languagePref: 'hi',
                status: 'suspended'
            },
            {
                patientId: 'PAT-003',
                firebaseUid: null,
                phoneE164: '+919876543212',
                displayName: 'Rohan Das',
                languagePref: 'en',
                status: 'active'
            }
        ]);

        fakeFirebaseAuth.tokens.set('tok-pat1-uid1', {
            claims: { uid: 'fb-uid-001', phone_number: '+919876543210' }
        });
        fakeFirebaseAuth.tokens.set('tok-pat1-uid2', {
            claims: { uid: 'fb-uid-attacker', phone_number: '+919876543210' }
        });
        fakeFirebaseAuth.tokens.set('tok-pat3-uid1-conflict', {
            claims: { uid: 'fb-uid-001', phone_number: '+919876543212' }
        });
        fakeFirebaseAuth.tokens.set('tok-suspended', {
            claims: { uid: 'fb-uid-002', phone_number: '+919876543211' }
        });
        fakeFirebaseAuth.tokens.set('tok-not-enrolled', {
            claims: { uid: 'fb-uid-999', phone_number: '+919999999999' }
        });
        fakeFirebaseAuth.tokens.set('tok-no-phone', {
            claims: { uid: 'fb-uid-nophone' }
        });
        fakeFirebaseAuth.tokens.set('tok-expired', {
            errorCode: 'auth/id-token-expired',
            errorMessage: 'Firebase ID token has expired.'
        });
        fakeFirebaseAuth.tokens.set('tok-revoked', {
            errorCode: 'auth/id-token-revoked',
            errorMessage: 'Firebase ID token has been revoked.'
        });

        // 1. Missing Bearer token
        const missingRes = await fetch(`${baseUrl}/api/patient/auth/me`);
        assert.strictEqual(missingRes.status, 401);
        assert.strictEqual((await missingRes.json()).code, 'PATIENT_AUTH_REQUIRED');

        // 2. Invalid, expired, revoked, and missing phone claim tokens
        const invalidRes = await fetch(`${baseUrl}/api/patient/auth/me`, {
            headers: { Authorization: 'Bearer unknown-invalid-jwt' }
        });
        assert.strictEqual(invalidRes.status, 401);
        assert.strictEqual((await invalidRes.json()).code, 'PATIENT_AUTH_INVALID');

        const expiredRes = await fetch(`${baseUrl}/api/patient/auth/me`, {
            headers: { Authorization: 'Bearer tok-expired' }
        });
        assert.strictEqual(expiredRes.status, 401);
        assert.strictEqual((await expiredRes.json()).code, 'PATIENT_TOKEN_EXPIRED');

        const revokedRes = await fetch(`${baseUrl}/api/patient/auth/me`, {
            headers: { Authorization: 'Bearer tok-revoked' }
        });
        assert.strictEqual(revokedRes.status, 401);
        assert.strictEqual((await revokedRes.json()).code, 'PATIENT_TOKEN_REVOKED');
        assert.ok(fakeFirebaseAuth.calls.every((c) => c.checkRevoked === true), 'verifyIdToken must always pass checkRevoked=true');

        const noPhoneRes = await fetch(`${baseUrl}/api/patient/auth/me`, {
            headers: { Authorization: 'Bearer tok-no-phone' }
        });
        assert.strictEqual(noPhoneRes.status, 401);
        assert.strictEqual((await noPhoneRes.json()).code, 'PATIENT_PHONE_UNVERIFIED');
        console.log('[PASS] 1. Missing, invalid, expired, revoked, and phone-unverified tokens rejected cleanly');

        // 3. Not enrolled & suspended patient rejections (and zero mutation on suspended record)
        const notEnrolledRes = await fetch(`${baseUrl}/api/patient/auth/me`, {
            headers: { Authorization: 'Bearer tok-not-enrolled' }
        });
        assert.strictEqual(notEnrolledRes.status, 403);
        assert.strictEqual((await notEnrolledRes.json()).code, 'PATIENT_NOT_ENROLLED');

        const suspRes = await fetch(`${baseUrl}/api/patient/auth/me`, {
            headers: { Authorization: 'Bearer tok-suspended' }
        });
        assert.strictEqual(suspRes.status, 403);
        assert.strictEqual((await suspRes.json()).code, 'PATIENT_SUSPENDED');
        const pat2After = await Patient.findOne({ patientId: 'PAT-002' });
        assert.strictEqual(pat2After.firebaseUid, null, 'Suspended patient must NOT be linked to firebaseUid');
        assert.strictEqual(pat2After.lastLoginAt, null, 'Suspended patient lastLoginAt must remain null');
        console.log('[PASS] 2. Non-enrolled (403 PATIENT_NOT_ENROLLED) and suspended patients rejected without linking');

        // 4. Successful first-time UID linking & subsequent login
        const firstLoginRes = await fetch(`${baseUrl}/api/patient/auth/me`, {
            headers: { Authorization: 'Bearer tok-pat1-uid1' }
        });
        assert.strictEqual(firstLoginRes.status, 200);
        const firstJson = await firstLoginRes.json();
        assert.deepStrictEqual(firstJson, {
            ok: true,
            patient: {
                patientId: 'PAT-001',
                displayName: 'Aarav Verma',
                phoneNumberMasked: '+91******3210',
                languagePref: 'en'
            }
        });
        const pat1Linked = await Patient.findOne({ patientId: 'PAT-001' });
        assert.strictEqual(pat1Linked.firebaseUid, 'fb-uid-001');
        assert.ok(pat1Linked.lastLoginAt instanceof Date);
        const firstLoginTs = pat1Linked.lastLoginAt.getTime();

        await delay(20);
        const secondLoginRes = await fetch(`${baseUrl}/api/patient/auth/me`, {
            headers: { Authorization: 'Bearer tok-pat1-uid1' }
        });
        assert.strictEqual(secondLoginRes.status, 200);
        const pat1Relogin = await Patient.findOne({ patientId: 'PAT-001' });
        assert.ok(pat1Relogin.lastLoginAt.getTime() >= firstLoginTs);
        console.log('[PASS] 3. First-time atomic UID linking, safe profile projection, and repeat login verified');

        // 5. Reject when another UID tries to claim already-linked patient record & UID conflict across records
        const mismatchRes = await fetch(`${baseUrl}/api/patient/auth/me`, {
            headers: { Authorization: 'Bearer tok-pat1-uid2' }
        });
        assert.strictEqual(mismatchRes.status, 403);
        assert.strictEqual((await mismatchRes.json()).code, 'PATIENT_UID_MISMATCH');
        assert.strictEqual((await Patient.findOne({ patientId: 'PAT-001' })).firebaseUid, 'fb-uid-001');

        const uidConflictRes = await fetch(`${baseUrl}/api/patient/auth/me`, {
            headers: { Authorization: 'Bearer tok-pat3-uid1-conflict' }
        });
        assert.strictEqual(uidConflictRes.status, 403);
        assert.strictEqual((await uidConflictRes.json()).code, 'PATIENT_UID_CONFLICT');
        console.log('[PASS] 4. Already-linked UID ownership protection & cross-record UID conflict rejection verified');

        // 6. Strict Role Separation: OPERATOR_TOKEN, operator session, DEVICE_TOKEN, and cross-role rejection
        const opLoginRes = await fetch(`${baseUrl}/api/auth/login`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ token: TEST_OPERATOR_TOKEN })
        });
        assert.strictEqual(opLoginRes.status, 200);
        const opSessionToken = (await opLoginRes.json()).sessionToken;
        assert.ok(opSessionToken.startsWith('v1.'));

        const opDirectOnPatient = await fetch(`${baseUrl}/api/patient/auth/me`, {
            headers: { Authorization: `Bearer ${TEST_OPERATOR_TOKEN}` }
        });
        assert.strictEqual(opDirectOnPatient.status, 401);
        assert.strictEqual((await opDirectOnPatient.json()).code, 'OPERATOR_TOKEN_FORBIDDEN');

        const opSessionOnPatient = await fetch(`${baseUrl}/api/patient/auth/me`, {
            headers: { Authorization: `Bearer ${opSessionToken}` }
        });
        assert.strictEqual(opSessionOnPatient.status, 401);
        assert.strictEqual((await opSessionOnPatient.json()).code, 'OPERATOR_TOKEN_FORBIDDEN');

        const devTokenOnPatient = await fetch(`${baseUrl}/api/patient/auth/me`, {
            headers: { Authorization: `Bearer ${TEST_DEVICE_TOKEN}` }
        });
        assert.strictEqual(devTokenOnPatient.status, 401);
        assert.strictEqual((await devTokenOnPatient.json()).code, 'DEVICE_TOKEN_FORBIDDEN');

        // Patient Firebase token MUST be rejected by existing operator routes
        const patientOnMissions = await fetch(`${baseUrl}/api/missions`, {
            headers: { Authorization: 'Bearer tok-pat1-uid1' }
        });
        assert.strictEqual(patientOnMissions.status, 401);
        const patientOnTelemetry = await fetch(`${baseUrl}/api/telemetry/latest`, {
            headers: { Authorization: 'Bearer tok-pat1-uid1' }
        });
        assert.strictEqual(patientOnTelemetry.status, 401);

        // Existing operator auth & mission routes still work identically
        const opMissionsRes = await fetch(`${baseUrl}/api/missions`, {
            headers: { Authorization: `Bearer ${opSessionToken}` }
        });
        assert.strictEqual(opMissionsRes.status, 200);
        console.log('[PASS] 5. Strict credential isolation & existing operator API compatibility verified');
    } finally {
        await appInstance.stop();
        await mongo.stop();
    }

    console.log('\n[ALL PATIENT AUTH TESTS PASSED]');
})();
