'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const assert = require('assert');
const { spawn } = require('child_process');
const bcrypt = require('bcryptjs');
const { io: ioClient } = require('socket.io-client');
const { createBackendApp } = require('../server');
const Patient = require('../src/models/Patient');
const PatientSession = require('../src/models/PatientSession');
const PatientPasswordResetToken = require('../src/models/PatientPasswordResetToken');
const PatientNotification = require('../src/models/PatientNotification');
const {
    normalizeEmail,
    normalizePhoneE164,
    maskPhoneNumber
} = Patient;
const {
    TOKEN_TYPE_ACCESS,
    issuePatientAccessToken,
    issuePatientRefreshToken,
    verifyPatientJwt
} = require('../src/utils/patient-jwt');

const TEST_DEVICE_TOKEN = 'test-dev-token-pa-0123456789abcdef0123456789abcdef';
const TEST_CAMERA_TOKEN = 'test-cam-token-pa-0123456789abcdef0123456789abcdef';
const TEST_OPERATOR_TOKEN = 'test-op-token-pa-fedcba9876543210fedcba9876543210';
const TEST_OP_SESSION_SECRET = 'test-op-secret-pa-00112233445566778899aabbccddeeff';
const TEST_PATIENT_JWT_SECRET = 'test-pat-jwt-secret-pa-0123456789abcdef0123456789abcdef';
const TEST_PATIENT_REFRESH_SECRET = 'test-pat-ref-secret-pa-fedcba9876543210fedcba9876543210';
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
        return { uri: process.env.TEST_MONGODB_URI, stop: async () => {} };
    }
    const bin = findMongodBinary();
    if (!bin) {
        throw new Error('mongod binary not found and TEST_MONGODB_URI not set');
    }
    const port = await getFreePort();
    const dbDir = fs.mkdtempSync(path.join(os.tmpdir(), 'medicopter-pa-mongod-'));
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
        uri: `mongodb://127.0.0.1:${port}/medicopter_pa_test`,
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

function createFakeEmailProvider() {
    let shouldFail = false;
    const sent = [];
    return {
        providerName: 'test_email_stub',
        sent,
        setShouldFail(flag) {
            shouldFail = Boolean(flag);
        },
        async sendPasswordReset({ toEmail, resetToken, expiresInSec }) {
            if (shouldFail) {
                return {
                    ok: false,
                    statusCode: 502,
                    code: 'EMAIL_DELIVERY_FAILED',
                    error: 'Simulated email upstream outage.'
                };
            }
            sent.push({ toEmail, resetToken, expiresInSec, ts: Date.now() });
            return { ok: true, provider: 'test_email_stub' };
        }
    };
}

async function connectPatientSocket(url, token, events = ['notification:new', 'delivery:current']) {
    return new Promise((resolve, reject) => {
        const s = ioClient(url, {
            transports: ['websocket', 'polling'],
            auth: { token },
            reconnection: false
        });
        const log = [];
        for (const ev of events) {
            s.on(ev, (payload) => log.push({ ev, payload }));
        }
        s.once('connect', () => resolve({ socket: s, log }));
        s.once('connect_error', (err) => {
            try { s.disconnect(); } catch (_) {}
            reject(err);
        });
    });
}

(async () => {
    process.env.LOG_LEVEL = 'silent';

    // -------------------------------------------------------------------------
    // PART 0: Helpers, JWT claims & fail-closed startup/email checks
    // -------------------------------------------------------------------------
    assert.strictEqual(normalizeEmail('  Aarav.Verma@Example.COM '), 'aarav.verma@example.com');
    assert.strictEqual(normalizeEmail('not-an-email'), null);
    assert.strictEqual(normalizeEmail(''), null);
    assert.strictEqual(normalizePhoneE164(' +91 98765-43210 '), '+919876543210');
    assert.strictEqual(maskPhoneNumber('+919876543210'), '+91******3210');

    const unitCfg = {
        patientJwtSecret: TEST_PATIENT_JWT_SECRET,
        patientJwtRefreshSecret: TEST_PATIENT_REFRESH_SECRET,
        patientJwtIssuer: 'medicopter-backend',
        patientJwtAudience: 'medicopter-patient-app',
        patientAccessTokenTtlSec: 60,
        patientRefreshTokenTtlSec: 3600
    };
    const nowSec = Math.floor(Date.now() / 1000);
    const unitAcc = issuePatientAccessToken({ patientId: 'PAT-U1', sessionId: 'SES-U1', config: unitCfg, nowSec });
    const unitRef = issuePatientRefreshToken({ patientId: 'PAT-U1', sessionId: 'SES-U1', familyId: 'FAM-U1', config: unitCfg, nowSec });

    const decodedUnitAcc = verifyPatientJwt(unitAcc.token, { expectedType: TOKEN_TYPE_ACCESS, config: unitCfg, nowSec: nowSec + 10 });
    assert.strictEqual(decodedUnitAcc.ok, true);
    assert.strictEqual(decodedUnitAcc.payload.role, 'patient');
    assert.strictEqual(verifyPatientJwt(unitAcc.token, { expectedType: TOKEN_TYPE_ACCESS, config: unitCfg, nowSec: nowSec + 61 }).code, 'PATIENT_TOKEN_EXPIRED');
    assert.strictEqual(verifyPatientJwt(unitRef.token, { expectedType: TOKEN_TYPE_ACCESS, config: unitCfg, nowSec }).code, 'PATIENT_AUTH_INVALID', 'Refresh token must not verify as access token');
    assert.strictEqual(
        verifyPatientJwt(unitAcc.token, { expectedType: TOKEN_TYPE_ACCESS, config: { ...unitCfg, patientJwtSecret: 'wrong-secret-0123456789abcdef' }, nowSec }).code,
        'PATIENT_AUTH_INVALID'
    );
    assert.strictEqual(
        verifyPatientJwt(unitAcc.token, { expectedType: TOKEN_TYPE_ACCESS, config: { ...unitCfg, patientJwtIssuer: 'other-iss' }, nowSec }).code,
        'PATIENT_AUTH_INVALID'
    );
    assert.strictEqual(
        verifyPatientJwt(unitAcc.token, { expectedType: TOKEN_TYPE_ACCESS, config: { ...unitCfg, patientJwtAudience: 'other-aud' }, nowSec }).code,
        'PATIENT_AUTH_INVALID'
    );

    const mongo = await startEphemeralMongod();

    // Fail-closed startup: missing PATIENT_JWT_SECRET + dev_console email in production
    const unconfApp = createBackendApp({
        port: 0,
        nodeEnv: 'production',
        mongodbUri: mongo.uri,
        dbConnectTimeoutMs: 5000,
        deviceToken: TEST_DEVICE_TOKEN,
        operatorToken: TEST_OPERATOR_TOKEN,
        operatorSessionSecret: TEST_OP_SESSION_SECRET,
        patientJwtSecret: '',
        emailProvider: 'dev_console',
        allowedOrigins: [TEST_ORIGIN]
    });
    assert.strictEqual(unconfApp.emailProvider.getStatus().configured, false, 'dev_console email mode must fail closed in production');

    const { port: unconfHttpPort } = await unconfApp.start();
    try {
        const healthRes = await fetch(`http://127.0.0.1:${unconfHttpPort}/health`);
        assert.strictEqual(healthRes.status, 200);
        const failJwtRes = await fetch(`http://127.0.0.1:${unconfHttpPort}/api/patient/auth/me`, {
            headers: { Authorization: `Bearer ${unitAcc.token}` }
        });
        assert.strictEqual(failJwtRes.status, 503);
        assert.strictEqual((await failJwtRes.json()).code, 'PATIENT_AUTH_UNCONFIGURED');

        const failResetStatus = await fetch(`http://127.0.0.1:${unconfHttpPort}/api/patient/auth/password-reset-status`);
        assert.strictEqual(failResetStatus.status, 200);
        assert.strictEqual((await failResetStatus.json()).enabled, false);

        const failRegRes = await fetch(`http://127.0.0.1:${unconfHttpPort}/api/patient/auth/register`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ name: 'Test User', email: 'aarav@example.com', password: 'Password123' })
        });
        assert.strictEqual(failRegRes.status, 503);
        assert.strictEqual((await failRegRes.json()).code, 'PATIENT_AUTH_UNCONFIGURED');

        const failForgotRes = await fetch(`http://127.0.0.1:${unconfHttpPort}/api/patient/auth/forgot-password`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ email: 'aarav@example.com' })
        });
        assert.strictEqual(failForgotRes.status, 503);
        assert.strictEqual((await failForgotRes.json()).code, 'PATIENT_AUTH_UNCONFIGURED');
        console.log('[PASS] 0. Helpers, JWT claim checks & fail-closed startup/email checks verified');
    } finally {
        await unconfApp.stop();
    }

    // Also test EMAIL_PROVIDER=disabled with valid JWT secret returns honest unconfigured status
    const noEmailApp = createBackendApp({
        port: 0,
        nodeEnv: 'test',
        mongodbUri: mongo.uri,
        dbConnectTimeoutMs: 5000,
        deviceToken: TEST_DEVICE_TOKEN,
        operatorToken: TEST_OPERATOR_TOKEN,
        operatorSessionSecret: TEST_OP_SESSION_SECRET,
        patientJwtSecret: TEST_PATIENT_JWT_SECRET,
        emailProvider: 'disabled',
        allowedOrigins: [TEST_ORIGIN]
    });
    const { port: noEmailPort } = await noEmailApp.start();
    try {
        const resetStatusRes = await fetch(`http://127.0.0.1:${noEmailPort}/api/patient/auth/password-reset-status`);
        assert.strictEqual(resetStatusRes.status, 200);
        const resetStatusJson = await resetStatusRes.json();
        assert.strictEqual(resetStatusJson.enabled, false);
        assert.strictEqual(resetStatusJson.provider, 'disabled');

        const noEmailForgot = await fetch(`http://127.0.0.1:${noEmailPort}/api/patient/auth/forgot-password`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ email: 'aarav@example.com' })
        });
        assert.strictEqual(noEmailForgot.status, 503);
        assert.strictEqual((await noEmailForgot.json()).code, 'EMAIL_PROVIDER_UNCONFIGURED');
    } finally {
        await noEmailApp.stop();
    }

    // -------------------------------------------------------------------------
    // PART 1: Register, Login, Refresh Rotation, Logout, Forgot/Reset, Notifications
    // -------------------------------------------------------------------------
    const emailStub = createFakeEmailProvider();
    const appInstance = createBackendApp(
        {
            port: 0,
            nodeEnv: 'test',
            mongodbUri: mongo.uri,
            dbConnectTimeoutMs: 5000,
            deviceToken: TEST_DEVICE_TOKEN,
            cameraToken: TEST_CAMERA_TOKEN,
            operatorToken: TEST_OPERATOR_TOKEN,
            operatorSessionSecret: TEST_OP_SESSION_SECRET,
            patientJwtSecret: TEST_PATIENT_JWT_SECRET,
            patientJwtRefreshSecret: TEST_PATIENT_REFRESH_SECRET,
            patientAccessTokenTtlSec: 120,
            patientRefreshTokenTtlSec: 86400,
            bcryptRounds: 4, // fast test hash while verifying full bcrypt roundtrip
            passwordResetTtlSec: 600,
            patientLoginWindowMs: 60000,
            patientLoginMaxAttempts: 12,
            allowedOrigins: [TEST_ORIGIN]
        },
        { emailProvider: emailStub }
    );

    const sockets = [];
    try {
        const { port } = await appInstance.start();
        const baseUrl = `http://127.0.0.1:${port}`;

        await Promise.all([
            Patient.deleteMany({}),
            PatientSession.deleteMany({}),
            PatientPasswordResetToken.deleteMany({}),
            PatientNotification.deleteMany({})
        ]);

        // Seed a suspended patient and a secondary patient directly to verify status & isolation
        const suspendedHash = await bcrypt.hash('SuspendedPass!23', 4);
        const rohanHash = await bcrypt.hash('RohanPass!23', 4);
        await Patient.create([
            {
                patientId: 'PAT-SUSP',
                email: 'meera.suspended@example.com',
                passwordHash: suspendedHash,
                displayName: 'Meera Nair',
                languagePref: 'hi',
                status: 'suspended',
                role: 'patient'
            },
            {
                patientId: 'PAT-003',
                email: 'rohan@example.com',
                passwordHash: rohanHash,
                displayName: 'Rohan Das',
                languagePref: 'en',
                status: 'active',
                role: 'patient'
            }
        ]);

        // 1. Registration validation errors
        for (const [body, expectedCode] of [
            [{ name: '', email: 'a@example.com', password: 'Password123' }, 'NAME_REQUIRED'],
            [{ name: 'Aarav Verma', email: '', password: 'Password123' }, 'EMAIL_REQUIRED'],
            [{ name: 'Aarav Verma', email: 'bad-email', password: 'Password123' }, 'INVALID_EMAIL'],
            [{ name: 'Aarav Verma', email: 'a@example.com', password: '' }, 'PASSWORD_REQUIRED'],
            [{ name: 'Aarav Verma', email: 'a@example.com', password: 'short' }, 'WEAK_PASSWORD']
        ]) {
            const r = await fetch(`${baseUrl}/api/patient/auth/register`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(body)
            });
            assert.strictEqual(r.status, 400);
            assert.strictEqual((await r.json()).code, expectedCode);
        }

        // 2. Successful registration (ignores attempted privileged role, normalizes email, hashes password)
        const regRes = await fetch(`${baseUrl}/api/patient/auth/register`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                name: '  Aarav Verma  ',
                email: '  Aarav.Verma@Example.COM ',
                password: 'ValidPassword123',
                role: 'operator'
            })
        });
        assert.strictEqual(regRes.status, 201);
        const regBody = await regRes.json();
        assert.strictEqual(regBody.ok, true);
        assert.strictEqual(regBody.patient.displayName, 'Aarav Verma');
        assert.strictEqual(regBody.patient.email, 'aarav.verma@example.com');
        assert.strictEqual(regBody.patient.role, 'patient');
        assert.strictEqual(regBody.patient.passwordHash, undefined, 'passwordHash must never be returned');
        assert.strictEqual(JSON.stringify(regBody).includes('ValidPassword123'), false);
        assert.ok(regBody.tokens && regBody.tokens.accessToken && regBody.tokens.refreshToken);
        const regPatId = regBody.patient.patientId;

        const savedPatient = await Patient.findOne({ patientId: regPatId }).select('+passwordHash').lean();
        assert.ok(savedPatient && savedPatient.passwordHash);
        assert.strictEqual(savedPatient.role, 'patient');
        assert.notStrictEqual(savedPatient.passwordHash, 'ValidPassword123');
        assert.strictEqual(await bcrypt.compare('ValidPassword123', savedPatient.passwordHash), true);

        // Duplicate email registration rejected (case/whitespace insensitive)
        const dupRes = await fetch(`${baseUrl}/api/patient/auth/register`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                name: 'Duplicate User',
                email: 'aarav.verma@example.com',
                password: 'AnotherPassword123'
            })
        });
        assert.strictEqual(dupRes.status, 409);
        assert.strictEqual((await dupRes.json()).code, 'EMAIL_ALREADY_EXISTS');
        console.log('[PASS] 1. Registration validation, normalized unique email, bcrypt hash & role hardening verified');

        // 3. Login validation, uniform invalid credentials, suspended account, and successful login
        for (const [body, expectedCode] of [
            [{ email: '', password: 'ValidPassword123' }, 'EMAIL_REQUIRED'],
            [{ email: 'not-valid', password: 'ValidPassword123' }, 'INVALID_EMAIL'],
            [{ email: 'aarav.verma@example.com', password: '' }, 'PASSWORD_REQUIRED']
        ]) {
            const r = await fetch(`${baseUrl}/api/patient/auth/login`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(body)
            });
            assert.strictEqual(r.status, 400);
            assert.strictEqual((await r.json()).code, expectedCode);
        }

        const unknownLoginRes = await fetch(`${baseUrl}/api/patient/auth/login`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ email: 'nobody@example.com', password: 'ValidPassword123' })
        });
        assert.strictEqual(unknownLoginRes.status, 401);
        assert.strictEqual((await unknownLoginRes.json()).code, 'INVALID_CREDENTIALS');

        const wrongPassRes = await fetch(`${baseUrl}/api/patient/auth/login`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ email: 'aarav.verma@example.com', password: 'WrongPassword999' })
        });
        assert.strictEqual(wrongPassRes.status, 401);
        assert.strictEqual((await wrongPassRes.json()).code, 'INVALID_CREDENTIALS');

        const suspLoginRes = await fetch(`${baseUrl}/api/patient/auth/login`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ email: 'meera.suspended@example.com', password: 'SuspendedPass!23' })
        });
        assert.strictEqual(suspLoginRes.status, 403);
        assert.strictEqual((await suspLoginRes.json()).code, 'PATIENT_SUSPENDED');

        const loginRes = await fetch(`${baseUrl}/api/patient/auth/login`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ email: '  AARAV.VERMA@example.com ', password: 'ValidPassword123' })
        });
        assert.strictEqual(loginRes.status, 200);
        const loginBody = await loginRes.json();
        assert.strictEqual(loginBody.ok, true);
        assert.strictEqual(loginBody.patient.patientId, regPatId);
        assert.strictEqual(loginBody.patient.email, 'aarav.verma@example.com');
        assert.strictEqual(loginBody.patient.role, 'patient');
        assert.strictEqual(loginBody.patient.passwordHash, undefined);
        const accessTok1 = loginBody.tokens.accessToken;
        const refreshTok1 = loginBody.tokens.refreshToken;

        // Verify MongoDB session stores hash (never plaintext refresh token)
        const sessionDoc = await PatientSession.findOne({ patientId: regPatId, revokedAt: null }).sort({ createdAt: -1 }).lean();
        assert.ok(sessionDoc);
        assert.notStrictEqual(sessionDoc.currentTokenHash, refreshTok1);
        assert.ok(!JSON.stringify(sessionDoc).includes(refreshTok1));
        console.log('[PASS] 2. Email/password login, uniform 401 error, suspended check & hashed refresh session verified');

        // 4. Refresh rotation & reuse compromise detection
        await delay(1100);
        const refreshRes = await fetch(`${baseUrl}/api/patient/auth/refresh`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ refreshToken: refreshTok1 })
        });
        assert.strictEqual(refreshRes.status, 200);
        const refreshedBody = await refreshRes.json();
        const accessTok2 = refreshedBody.tokens.accessToken;
        const refreshTok2 = refreshedBody.tokens.refreshToken;
        assert.notStrictEqual(refreshTok2, refreshTok1, 'Refresh must rotate token');

        const meRes = await fetch(`${baseUrl}/api/patient/auth/me`, {
            headers: { Authorization: `Bearer ${accessTok2}` }
        });
        assert.strictEqual(meRes.status, 200);
        assert.strictEqual((await meRes.json()).patient.email, 'aarav.verma@example.com');

        const reuseRes = await fetch(`${baseUrl}/api/patient/auth/refresh`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ refreshToken: refreshTok1 })
        });
        assert.strictEqual(reuseRes.status, 401);
        assert.strictEqual((await reuseRes.json()).code, 'REFRESH_TOKEN_REUSED');

        const postReuseRefRes = await fetch(`${baseUrl}/api/patient/auth/refresh`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ refreshToken: refreshTok2 })
        });
        assert.strictEqual(postReuseRefRes.status, 401);
        assert.strictEqual((await postReuseRefRes.json()).code, 'SESSION_REVOKED');
        const postReuseMeRes = await fetch(`${baseUrl}/api/patient/auth/me`, {
            headers: { Authorization: `Bearer ${accessTok2}` }
        });
        assert.strictEqual(postReuseMeRes.status, 401);
        assert.strictEqual((await postReuseMeRes.json()).code, 'SESSION_REVOKED');
        console.log('[PASS] 3. Refresh token rotation & compromise reuse family revocation verified');

        // 5. Forgot Password + Reset Password (hashed single-use token + session/socket revocation)
        const resetStatusConfigured = await fetch(`${baseUrl}/api/patient/auth/password-reset-status`);
        assert.strictEqual(resetStatusConfigured.status, 200);
        assert.strictEqual((await resetStatusConfigured.json()).enabled, true);

        // Unknown / suspended email returns 200 anti-enumeration and dispatches zero emails
        const unknownForgotRes = await fetch(`${baseUrl}/api/patient/auth/forgot-password`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ email: 'does-not-exist@example.com' })
        });
        assert.strictEqual(unknownForgotRes.status, 200);
        assert.strictEqual(emailStub.sent.length, 0);

        // Delivery failure does not leak or keep unconsumed token
        emailStub.setShouldFail(true);
        const failedForgotRes = await fetch(`${baseUrl}/api/patient/auth/forgot-password`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ email: 'aarav.verma@example.com' })
        });
        assert.strictEqual(failedForgotRes.status, 502);
        assert.strictEqual((await failedForgotRes.json()).code, 'EMAIL_DELIVERY_FAILED');
        assert.strictEqual(await PatientPasswordResetToken.countDocuments({ patientId: regPatId }), 0);
        emailStub.setShouldFail(false);

        // Create an active session + Socket.IO connection before reset to prove password reset revokes all sessions
        const patAarav = await Patient.findOne({ patientId: regPatId });
        const preResetSess = await appInstance.patientAuthService.createSessionForPatient(patAarav);
        const preResetSock = await connectPatientSocket(`${baseUrl}/patient`, preResetSess.tokens.accessToken);
        sockets.push(preResetSock.socket);
        const waitPreResetDisconnect = new Promise((resolve) => preResetSock.socket.once('disconnect', resolve));

        const validForgotRes = await fetch(`${baseUrl}/api/patient/auth/forgot-password`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ email: 'aarav.verma@example.com' })
        });
        assert.strictEqual(validForgotRes.status, 200);
        const validForgotJson = await validForgotRes.json();
        assert.strictEqual(validForgotJson.resetToken, undefined, 'Reset token must NEVER appear in API responses');
        assert.strictEqual(emailStub.sent.length, 1);
        const resetToken1 = emailStub.sent[0].resetToken;
        assert.ok(resetToken1 && resetToken1.length >= 24);
        assert.strictEqual(JSON.stringify(validForgotJson).includes(resetToken1), false);

        const storedResetDoc = await PatientPasswordResetToken.findOne({ patientId: regPatId, usedAt: null }).lean();
        assert.ok(storedResetDoc);
        assert.notStrictEqual(storedResetDoc.tokenHash, resetToken1);
        assert.strictEqual(JSON.stringify(storedResetDoc).includes(resetToken1), false);

        // Weak password on reset rejected without consuming token
        const weakResetRes = await fetch(`${baseUrl}/api/patient/auth/reset-password`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ token: resetToken1, newPassword: 'short' })
        });
        assert.strictEqual(weakResetRes.status, 400);
        assert.strictEqual((await weakResetRes.json()).code, 'WEAK_PASSWORD');

        // Successful reset consumes token, updates password, revokes all sessions & disconnects sockets
        const resetRes = await fetch(`${baseUrl}/api/patient/auth/reset-password`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ token: resetToken1, newPassword: 'NewStrongPassword456' })
        });
        assert.strictEqual(resetRes.status, 200);
        await waitPreResetDisconnect;

        assert.strictEqual((await fetch(`${baseUrl}/api/patient/auth/me`, {
            headers: { Authorization: `Bearer ${preResetSess.tokens.accessToken}` }
        })).status, 401);

        // Single-use token replay rejected
        const replayResetRes = await fetch(`${baseUrl}/api/patient/auth/reset-password`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ token: resetToken1, newPassword: 'YetAnotherPassword789' })
        });
        assert.strictEqual(replayResetRes.status, 400);
        assert.strictEqual((await replayResetRes.json()).code, 'RESET_TOKEN_INVALID_OR_EXPIRED');

        // Expired reset token rejected cleanly
        const expForgotRes = await fetch(`${baseUrl}/api/patient/auth/forgot-password`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ email: 'aarav.verma@example.com' })
        });
        assert.strictEqual(expForgotRes.status, 200);
        const resetTokenExpired = emailStub.sent[1].resetToken;
        await PatientPasswordResetToken.updateMany(
            { patientId: regPatId, usedAt: null },
            { $set: { expiresAt: new Date(Date.now() - 5000) } }
        );
        const expiredResetRes = await fetch(`${baseUrl}/api/patient/auth/reset-password`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ token: resetTokenExpired, newPassword: 'ExpiredAttemptPassword99' })
        });
        assert.strictEqual(expiredResetRes.status, 400);
        assert.strictEqual((await expiredResetRes.json()).code, 'RESET_TOKEN_INVALID_OR_EXPIRED');

        // Old password rejected, new password succeeds
        assert.strictEqual((await fetch(`${baseUrl}/api/patient/auth/login`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ email: 'aarav.verma@example.com', password: 'ValidPassword123' })
        })).status, 401);
        assert.strictEqual((await fetch(`${baseUrl}/api/patient/auth/login`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ email: 'aarav.verma@example.com', password: 'NewStrongPassword456' })
        })).status, 200);
        console.log('[PASS] 4. Forgot/reset password flow, hashed single-use tokens & session revocation verified');

        // 6. Logout & Logout-All revoke sessions and disconnect live Socket.IO connections
        const pat3 = await Patient.findOne({ patientId: 'PAT-003' });
        const sessA = await appInstance.patientAuthService.createSessionForPatient(patAarav);
        const sessB = await appInstance.patientAuthService.createSessionForPatient(patAarav);
        const sessPat3 = await appInstance.patientAuthService.createSessionForPatient(pat3);

        const sockConn = await connectPatientSocket(`${baseUrl}/patient`, sessA.tokens.accessToken);
        sockets.push(sockConn.socket);
        const waitDisconnect = new Promise((resolve) => sockConn.socket.once('disconnect', resolve));

        const logoutOneRes = await fetch(`${baseUrl}/api/patient/auth/logout`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${sessA.tokens.accessToken}` },
            body: JSON.stringify({})
        });
        assert.strictEqual(logoutOneRes.status, 200);
        await waitDisconnect;

        assert.strictEqual((await fetch(`${baseUrl}/api/patient/auth/me`, {
            headers: { Authorization: `Bearer ${sessA.tokens.accessToken}` }
        })).status, 401);
        assert.strictEqual((await fetch(`${baseUrl}/api/patient/auth/me`, {
            headers: { Authorization: `Bearer ${sessB.tokens.accessToken}` }
        })).status, 200);

        const logoutAllRes = await fetch(`${baseUrl}/api/patient/auth/logout-all`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${sessB.tokens.accessToken}` }
        });
        assert.strictEqual(logoutAllRes.status, 200);
        assert.strictEqual((await fetch(`${baseUrl}/api/patient/auth/me`, {
            headers: { Authorization: `Bearer ${sessB.tokens.accessToken}` }
        })).status, 401);
        console.log('[PASS] 5. Single logout, logout-all & instant Socket.IO disconnect on revocation verified');

        // 7. Persistent Patient Notifications + Real-time Socket.IO + Cross-Patient Isolation
        const freshPat1Sess = await appInstance.patientAuthService.createSessionForPatient(patAarav);
        const pat1Hdr = { 'Content-Type': 'application/json', Authorization: `Bearer ${freshPat1Sess.tokens.accessToken}` };
        const pat3Hdr = { 'Content-Type': 'application/json', Authorization: `Bearer ${sessPat3.tokens.accessToken}` };

        const sockNotifConn = await connectPatientSocket(`${baseUrl}/patient`, freshPat1Sess.tokens.accessToken);
        sockets.push(sockNotifConn.socket);
        const sockPat3Conn = await connectPatientSocket(`${baseUrl}/patient`, sessPat3.tokens.accessToken);
        sockets.push(sockPat3Conn.socket);

        const reqCreateRes = await fetch(`${baseUrl}/api/patient/medicine-requests`, {
            method: 'POST',
            headers: pat1Hdr,
            body: JSON.stringify({
                medicineName: 'Amoxicillin',
                strength: '500 mg',
                medicineForm: 'capsule',
                quantity: 1,
                quantityUnit: 'strips',
                deliveryAddress: '10 Health Care Colony',
                locality: 'Arera',
                pinCode: '462016'
            })
        });
        assert.strictEqual(reqCreateRes.status, 201);
        await delay(150);

        assert.ok(sockNotifConn.log.some((e) => e.ev === 'notification:new'), 'Patient 1 socket should receive notification:new');
        assert.strictEqual(sockPat3Conn.log.some((e) => e.ev === 'notification:new'), false, 'Patient 3 must NOT receive Patient 1 notification');

        const notifListRes = await fetch(`${baseUrl}/api/patient/notifications`, { headers: pat1Hdr });
        assert.strictEqual(notifListRes.status, 200);
        const notifBody = await notifListRes.json();
        assert.strictEqual(notifBody.unreadCount, 1);
        assert.strictEqual(notifBody.notifications.length, 1);
        const notifId = notifBody.notifications[0].notificationId;

        const pat3MarkAttempt = await fetch(`${baseUrl}/api/patient/notifications/${notifId}/read`, {
            method: 'PATCH',
            headers: pat3Hdr
        });
        assert.strictEqual(pat3MarkAttempt.status, 404);

        const pat1MarkRes = await fetch(`${baseUrl}/api/patient/notifications/${notifId}/read`, {
            method: 'PATCH',
            headers: pat1Hdr
        });
        assert.strictEqual(pat1MarkRes.status, 200);
        assert.strictEqual((await pat1MarkRes.json()).unreadCount, 0);
        console.log('[PASS] 6. Persistent notifications API, Socket.IO push & cross-patient isolation verified');

        // 8. Strict Role Separation: OPERATOR_TOKEN, operator session, DEVICE_TOKEN, CAMERA_TOKEN
        const opLoginRes = await fetch(`${baseUrl}/api/auth/login`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ token: TEST_OPERATOR_TOKEN })
        });
        assert.strictEqual(opLoginRes.status, 200);
        const opSessionToken = (await opLoginRes.json()).sessionToken;
        assert.ok(opSessionToken.startsWith('v1.'));

        for (const [tok, expectedCode] of [
            [TEST_OPERATOR_TOKEN, 'OPERATOR_TOKEN_FORBIDDEN'],
            [opSessionToken, 'OPERATOR_TOKEN_FORBIDDEN'],
            [TEST_DEVICE_TOKEN, 'DEVICE_TOKEN_FORBIDDEN'],
            [TEST_CAMERA_TOKEN, 'CAMERA_TOKEN_FORBIDDEN']
        ]) {
            const r = await fetch(`${baseUrl}/api/patient/auth/me`, {
                headers: { Authorization: `Bearer ${tok}` }
            });
            assert.strictEqual(r.status, 401);
            assert.strictEqual((await r.json()).code, expectedCode);
        }

        const patJwt = freshPat1Sess.tokens.accessToken;
        assert.strictEqual((await fetch(`${baseUrl}/api/missions`, { headers: { Authorization: `Bearer ${patJwt}` } })).status, 401);
        assert.strictEqual((await fetch(`${baseUrl}/api/telemetry/latest`, { headers: { Authorization: `Bearer ${patJwt}` } })).status, 401);
        assert.strictEqual((await fetch(`${baseUrl}/api/auth/login`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ token: patJwt })
        })).status, 401);

        assert.strictEqual((await fetch(`${baseUrl}/api/missions`, {
            headers: { Authorization: `Bearer ${opSessionToken}` }
        })).status, 200);
        console.log('[PASS] 7. Strict patient/operator/device/camera credential separation verified');

        // 9. Login rate limiting check (remaining attempts up to 12 in window)
        let sawRateLimit = false;
        for (let i = 0; i < 12; i += 1) {
            const r = await fetch(`${baseUrl}/api/patient/auth/login`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ email: 'ratelimit-target@example.com', password: 'WrongPassword123' })
            });
            if (r.status === 429) {
                sawRateLimit = true;
                break;
            }
        }
        assert.strictEqual(sawRateLimit, true, 'Expected login endpoint to enforce 429 rate limit');
        console.log('[PASS] 8. Login rate limiting verified');
    } finally {
        for (const s of sockets) {
            try { s.disconnect(); } catch (_) {}
        }
        await appInstance.stop();
        await mongo.stop();
    }

    console.log('\n[ALL PATIENT EMAIL/PASSWORD AUTH, JWT & NOTIFICATION TESTS PASSED]');
})();
