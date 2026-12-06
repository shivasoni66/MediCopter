/**
 * MEDICOPTER Dashboard Verification Suite — Medicine Requests (Phase 6B)
 * Tests dashboard UI state, filters, pagination, empty/error states,
 * detail view, operator review actions & live Socket.IO/REST against ephemeral MongoDB.
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const assert = require('assert');
const { spawn } = require('child_process');
const { createBackendApp } = require(path.resolve(__dirname, '../backend/server'));
const Patient = require(path.resolve(__dirname, '../backend/src/models/Patient'));
const MedicineRequest = require(path.resolve(__dirname, '../backend/src/models/MedicineRequest'));
const { io: ioClient } = require(path.resolve(__dirname, '../backend/node_modules/socket.io-client'));

const ROOT = path.resolve(__dirname, '..');
const TEST_DEVICE_TOKEN = 'test-dev-token-p6b-0123456789abcdef0123456789abcdef';
const TEST_OPERATOR_TOKEN = 'test-op-token-p6b-fedcba9876543210fedcba9876543210';
const TEST_OP_SESSION_SECRET = 'test-op-secret-p6b-00112233445566778899aabbccddeeff';
const TEST_ORIGIN = 'http://localhost:8787';

function delay(ms) {
    return new Promise((r) => setTimeout(r, ms));
}

function readRepoFile(rel) {
    return fs.readFileSync(path.join(ROOT, rel), 'utf8');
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
    const bin = findMongodBinary();
    if (!bin) throw new Error('mongod binary not found');
    const port = await getFreePort();
    const dbDir = fs.mkdtempSync(path.join(os.tmpdir(), 'medicopter-p6b-mongod-'));
    const proc = spawn(bin, ['--dbpath', dbDir, '--port', String(port), '--bind_ip', '127.0.0.1'], {
        stdio: 'ignore',
        windowsHide: true
    });
    await waitForPortOpen(port, '127.0.0.1', 15000);
    return {
        uri: `mongodb://127.0.0.1:${port}/medicopter_p6b_test`,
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

function createFakeEl(id) {
    return {
        id,
        value: '',
        textContent: '',
        innerHTML: '',
        disabled: false,
        dataset: {},
        style: {},
        _listeners: {},
        className: '',
        classList: {
            _set: new Set(),
            add(...cls) { cls.forEach((c) => this._set.add(c)); },
            remove(...cls) { cls.forEach((c) => this._set.delete(c)); },
            toggle(c, f) {
                if (f === undefined) {
                    if (this._set.has(c)) this._set.delete(c);
                    else this._set.add(c);
                } else if (f) this._set.add(c);
                else this._set.delete(c);
            },
            contains(c) { return this._set.has(c); }
        },
        addEventListener(evt, fn) {
            this._listeners[evt] = this._listeners[evt] || [];
            this._listeners[evt].push(fn);
        },
        click() {
            (this._listeners.click || []).forEach((fn) => fn({ target: this }));
        },
        querySelector() { return null; }
    };
}

function setupDashboardHarness({ apiBaseUrl }) {
    const html = readRepoFile('dashboard/index.html');
    const htmlIds = new Set([...html.matchAll(/id="([^"]+)"/g)].map((m) => m[1]));
    assert.ok(htmlIds.has('page-missions'), 'dashboard/index.html must define page-missions workspace');
    assert.ok(htmlIds.has('page-medicine-requests'), 'dashboard/index.html must define page-medicine-requests panel inside Mission Control');
    assert.ok(htmlIds.has('hdr-operator-auth-badge'), 'dashboard/index.html must define global header operator auth badge');
    assert.ok(!htmlIds.has('open-rtl-modal-btn'), 'Manual Control header badge must be replaced by operator auth indicator');
    assert.ok(!htmlIds.has('auth-required-banner'), 'Old second-row global auth-required-banner must be removed');
    assert.ok(!htmlIds.has('medreq-auth-banner'), 'Page-specific medreq-auth-banner must not duplicate header auth status');
    assert.ok(!htmlIds.has('cam-auth-banner'), 'Page-specific cam-auth-banner must not duplicate header auth status');
    assert.ok(htmlIds.has('mc-tab-medreq-badge'), 'dashboard/index.html must define mc-tab-medreq-badge');
    assert.ok(html.includes('data-mc-section="medicine-requests"'), 'Mission Control must include internal Medicine Requests tab');
    assert.ok(!html.includes('data-route="medicine-requests"'), 'Sidebar must NOT have a top-level medicine-requests route');
    assert.ok(html.includes('data-route="live-video"'), 'Sidebar must include independent top-level Live Video route');

    const elems = {};
    for (const id of htmlIds) elems[id] = createFakeEl(id);

    const store = {};
    const sess = {};
    global.window = global;
    global.document = {
        getElementById: (id) => elems[id] || null,
        querySelectorAll: () => [],
        addEventListener: () => {}
    };
    global.localStorage = {
        getItem: (k) => (k in store ? store[k] : null),
        setItem: (k, v) => { store[k] = String(v); },
        removeItem: (k) => { delete store[k]; }
    };
    global.sessionStorage = {
        getItem: (k) => (k in sess ? sess[k] : null),
        setItem: (k, v) => { sess[k] = String(v); },
        removeItem: (k) => { delete sess[k]; }
    };
    global.window.io = (url, opts) => ioClient(url, { ...opts, extraHeaders: { Origin: TEST_ORIGIN } });
    global.MEDICOPTER_CONFIG = {
        PRODUCTION_API_URL: apiBaseUrl,
        PRODUCTION_SOCKET_URL: apiBaseUrl,
        DEFAULT_DEVICE_ID: 'MEDICOPTER-01',
        SETTINGS_SCHEMA_VERSION: 2
    };

    for (const rel of [
        'dashboard/js/telemetry-service.js',
        'dashboard/js/i18n.js',
        'dashboard/js/components/ui-helpers.js',
        'dashboard/js/components/header-sidebar.js',
        'dashboard/js/pages/medicine-requests-page.js'
    ]) {
        const code = readRepoFile(rel);
        new Function(code)();
    }

    const svc = new global.window.MedicopterTelemetryService({
        settings: { apiBaseUrl, socketUrl: apiBaseUrl },
        fetch: global.fetch.bind(global)
    });

    return { elems, svc };
}

(async () => {
    const mongo = await startEphemeralMongod();
    const tokens = new Map([
        ['tok-pat-1', { uid: 'uid-pat-1', phone_number: '+919855551111' }],
        ['tok-pat-2', { uid: 'uid-pat-2', phone_number: '+919855552222' }]
    ]);
    const app = createBackendApp(
        {
            port: 0,
            nodeEnv: 'test',
            mongodbUri: mongo.uri,
            dbConnectTimeoutMs: 5000,
            deviceToken: TEST_DEVICE_TOKEN,
            operatorToken: TEST_OPERATOR_TOKEN,
            operatorSessionSecret: TEST_OP_SESSION_SECRET,
            defaultDeviceId: 'MEDICOPTER-01',
            allowedDeviceIds: ['MEDICOPTER-01'],
            allowedOrigins: [TEST_ORIGIN]
        },
        {
            firebaseAuth: {
                async verifyIdToken(t) {
                    if (!tokens.has(t)) throw Object.assign(new Error('bad'), { code: 'auth/argument-error' });
                    return tokens.get(t);
                }
            }
        }
    );

    try {
        const { port } = await app.start();
        const baseUrl = `http://127.0.0.1:${port}`;
        await Promise.all([Patient.deleteMany({}), MedicineRequest.deleteMany({})]);
        await Patient.create([
            { patientId: 'PAT-DASH-1', firebaseUid: null, phoneE164: '+919855551111', displayName: 'Meera Kapoor', status: 'active' },
            { patientId: 'PAT-DASH-2', firebaseUid: null, phoneE164: '+919855552222', displayName: 'Arjun Nair', status: 'active' }
        ]);

        const { elems, svc } = setupDashboardHarness({ apiBaseUrl: baseUrl });
        const Pages = global.window.MedicopterPages;
        const { renderHeaderAndChrome } = global.window.MedicopterChrome;

        // 1. Unauthenticated / Empty / Error state rendering (single header operator auth indicator)
        const unauthRes = await svc.fetchMedicineRequests();
        assert.strictEqual(unauthRes.ok, false);
        assert.strictEqual(unauthRes.status, 401);
        renderHeaderAndChrome(svc.getLatestTelemetry());
        Pages.renderMedicineRequestsPage(svc.getLatestTelemetry(), {
            items: [], summary: null, total: 0, page: 1, limit: 20, statusFilter: 'all', authError: true
        });
        assert.strictEqual(elems['hdr-operator-auth-text'].textContent, 'Operator Sign In');
        assert.strictEqual(elems['hdr-operator-auth-icon'].textContent, 'lock');
        assert.ok(elems['hdr-operator-auth-badge'].className.includes('bg-[#FFFBEB]'));

        Pages.renderMedicineRequestsPage(svc.getLatestTelemetry(), {
            items: [], summary: null, total: 0, page: 1, limit: 20, statusFilter: 'all', error: 'Temporary server error'
        });
        assert.ok(!elems['medreq-error-banner'].classList.contains('hidden'));
        assert.strictEqual(elems['medreq-error-text'].textContent, 'Temporary server error');

        Pages.renderMedicineRequestsPage(svc.getLatestTelemetry(), {
            items: [], summary: null, total: 0, page: 1, limit: 20, statusFilter: 'all'
        });
        assert.ok(elems['medreq-table-body'].innerHTML.includes('No medicine requests have been submitted yet'));

        // 2. Operator login + patients submit requests
        const loginRes = await svc.loginOperator(TEST_OPERATOR_TOKEN, baseUrl);
        assert.strictEqual(loginRes.ok, true);

        const req1 = (await (await fetch(`${baseUrl}/api/patient/medicine-requests`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: 'Bearer tok-pat-1' },
            body: JSON.stringify({
                medicineName: 'Dolo', strength: '650 mg', medicineForm: 'tablet', quantity: 2, quantityUnit: 'strips',
                instructions: 'Urgent fever dose', deliveryAddress: '10 Park Lane', locality: 'Indiranagar', pinCode: '560038', landmark: 'Near Metro'
            })
        })).json()).request;

        const req2 = (await (await fetch(`${baseUrl}/api/patient/medicine-requests`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: 'Bearer tok-pat-2' },
            body: JSON.stringify({
                medicineName: 'Cetirizine', medicineForm: 'syrup', quantity: 1, quantityUnit: 'bottles',
                deliveryAddress: '22 Sector 4', locality: 'HSR Layout', pinCode: '560102'
            })
        })).json()).request;

        // 3. Summary, search, status filter, pagination, detail rendering & review actions
        const page1Res = await svc.fetchMedicineRequests({ page: 1, limit: 1 });
        assert.strictEqual(page1Res.ok, true);
        assert.strictEqual(page1Res.data.summary.pending_review, 2);
        renderHeaderAndChrome(svc.getLatestTelemetry());
        assert.strictEqual(String(elems['mc-tab-medreq-badge'].textContent), '2');
        assert.ok(!elems['mc-tab-medreq-badge'].classList.contains('hidden'));

        const allRes = await svc.fetchMedicineRequests({ search: 'Dolo', status: 'pending_review', page: 1, limit: 20 });
        assert.strictEqual(allRes.data.requests.length, 1);
        const detRes = await svc.fetchMedicineRequestById(req1.requestId);
        assert.strictEqual(detRes.ok, true);

        Pages.renderMedicineRequestsPage(svc.getLatestTelemetry(), {
            items: allRes.data.requests,
            summary: allRes.data.summary,
            total: 2,
            page: 1,
            limit: 1,
            statusFilter: 'pending_review',
            searchQuery: 'Dolo',
            selectedRequestId: req1.requestId,
            selectedDetail: detRes.data.request,
            pendingAction: { requestId: req1.requestId, status: 'approved' }
        });

        assert.strictEqual(elems['medreq-stat-total'].textContent, '2');
        assert.strictEqual(elems['medreq-stat-pending'].textContent, '2');
        assert.ok(elems['medreq-table-body'].innerHTML.includes('Meera Kapoor'));
        assert.ok(elems['medreq-table-body'].innerHTML.includes('Dolo'));
        assert.strictEqual(elems['medreq-pagination-info'].textContent, 'Page 1 of 2 · 2 total requests');
        assert.strictEqual(elems['medreq-det-patient-name'].textContent, 'Meera Kapoor');
        assert.ok(elems['medreq-det-patient-phone'].textContent.includes('*'));
        assert.ok(!elems['medreq-confirm-box'].classList.contains('hidden'));
        assert.ok(elems['medreq-actions-buttons'].innerHTML.includes('Start Review'));
        assert.ok(elems['medreq-actions-buttons'].innerHTML.includes('Approve Request'));
        assert.ok(elems['medreq-actions-buttons'].innerHTML.includes('Reject Request'));

        // Execute review -> approve -> fulfill & reject on req2
        const revUp = await svc.updateMedicineRequestStatus(req1.requestId, { status: 'under_review', note: 'Checking batch.' });
        assert.strictEqual(revUp.ok, true);
        const appUp = await svc.updateMedicineRequestStatus(req1.requestId, { status: 'approved', note: 'Cleared by pharmacy.' });
        assert.strictEqual(appUp.ok, true);
        const rejUp = await svc.updateMedicineRequestStatus(req2.requestId, { status: 'rejected', note: 'Refrigerated pack required.' });
        assert.strictEqual(rejUp.ok, true);

        const refreshed = await svc.fetchMedicineRequests({ page: 1, limit: 20 });
        Pages.renderMedicineRequestsPage(svc.getLatestTelemetry(), {
            items: refreshed.data.requests,
            summary: refreshed.data.summary,
            total: 2,
            page: 1,
            limit: 20,
            selectedRequestId: req1.requestId,
            selectedDetail: appUp.data.request
        });
        assert.strictEqual(elems['medreq-stat-approved'].textContent, '1');
        assert.strictEqual(elems['medreq-stat-rejected'].textContent, '1');
        assert.strictEqual(elems['medreq-det-status-badge'].textContent, 'Approved');
        assert.ok(elems['medreq-det-timeline'].innerHTML.includes('Cleared by pharmacy.'));
        assert.ok(elems['medreq-actions-buttons'].innerHTML.includes('Mark Fulfilled'));

        svc.logoutOperator();
        console.log('[PASS] Dashboard Medicine Requests UI, filters, pagination, empty/error states, details & review actions verified');
    } finally {
        await app.stop();
        await mongo.stop();
    }
})();
