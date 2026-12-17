/**
 * MEDICOPTER Dashboard Verification Suite — Medicine Requests (Phase 6B)
 * Tests dashboard UI state, filters, pagination, empty/error states,
 * detail view, operator review actions & live Socket.IO/REST against ephemeral MongoDB.
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const net = require('net');
const assert = require('assert');
const { spawn } = require('child_process');
const WebSocket = require(path.resolve(__dirname, '../backend/node_modules/ws'));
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
    const TEST_PAT_JWT_SECRET = 'test-medreq-dash-patient-jwt-secret-0123456789';
    const app = createBackendApp(
        {
            port: 0,
            nodeEnv: 'test',
            mongodbUri: mongo.uri,
            dbConnectTimeoutMs: 5000,
            deviceToken: TEST_DEVICE_TOKEN,
            operatorToken: TEST_OPERATOR_TOKEN,
            operatorSessionSecret: TEST_OP_SESSION_SECRET,
            patientJwtSecret: TEST_PAT_JWT_SECRET,
            defaultDeviceId: 'MEDICOPTER-01',
            allowedDeviceIds: ['MEDICOPTER-01'],
            allowedOrigins: [TEST_ORIGIN]
        }
    );

    try {
        const { port } = await app.start();
        const baseUrl = `http://127.0.0.1:${port}`;
        await Promise.all([Patient.deleteMany({}), MedicineRequest.deleteMany({})]);
        const [patDash1, patDash2] = await Patient.create([
            { patientId: 'PAT-DASH-1', phoneE164: '+919855551111', displayName: 'Meera Kapoor', status: 'active' },
            { patientId: 'PAT-DASH-2', phoneE164: '+919855552222', displayName: 'Arjun Nair', status: 'active' }
        ]);
        const tokPat1 = (await app.patientAuthService.createSessionForPatient(patDash1)).tokens.accessToken;
        const tokPat2 = (await app.patientAuthService.createSessionForPatient(patDash2)).tokens.accessToken;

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
        assert.ok(elems['medreq-table-body'].innerHTML.includes('Operator sign-in required'));
        assert.ok(elems['medreq-table-body'].innerHTML.includes('data-goto="settings"'));
        assert.ok(elems['medreq-error-banner'].classList.contains('hidden'));

        Pages.renderMedicineRequestsPage(svc.getLatestTelemetry(), {
            items: [], summary: null, total: 0, page: 1, limit: 20, statusFilter: 'all', error: 'Temporary server error'
        });
        assert.ok(!elems['medreq-error-banner'].classList.contains('hidden'));
        assert.strictEqual(elems['medreq-error-text'].textContent, 'Temporary server error');

        Pages.renderMedicineRequestsPage(svc.getLatestTelemetry(), {
            items: [], summary: null, total: 0, page: 1, limit: 20, statusFilter: 'all'
        });
        assert.ok(elems['medreq-table-body'].innerHTML.includes('No medicine requests.'));

        // 2. Operator login + patients submit requests
        const loginRes = await svc.loginOperator(TEST_OPERATOR_TOKEN, baseUrl);
        assert.strictEqual(loginRes.ok, true);

        const req1 = (await (await fetch(`${baseUrl}/api/patient/medicine-requests`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokPat1}` },
            body: JSON.stringify({
                medicineName: 'Dolo', strength: '650 mg', medicineForm: 'tablet', quantity: 2, quantityUnit: 'strips',
                instructions: 'Urgent fever dose', deliveryAddress: '10 Park Lane', locality: 'Indiranagar', pinCode: '560038', landmark: 'Near Metro'
            })
        })).json()).request;

        const req2 = (await (await fetch(`${baseUrl}/api/patient/medicine-requests`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tokPat2}` },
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
        assert.strictEqual(elems['medreq-pagination-info'].textContent, 'Page 1 of 2 · 2 total');
        assert.strictEqual(elems['medreq-det-patient-name'].textContent, 'Meera Kapoor');
        assert.ok(elems['medreq-det-patient-phone'].textContent.includes('*'));
        assert.ok(!elems['medreq-confirm-box'].classList.contains('hidden'));
        assert.ok(elems['medreq-actions-buttons'].innerHTML.includes('Start Review'));
        assert.ok(elems['medreq-actions-buttons'].innerHTML.includes('Approve'));
        assert.ok(elems['medreq-actions-buttons'].innerHTML.includes('Reject'));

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
        assert.ok(elems['medreq-actions-buttons'].innerHTML.includes('Mark Completed'));

        svc.logoutOperator();
        console.log('[PASS] Dashboard Medicine Requests UI, filters, pagination, empty/error states, details & review actions verified');
    } finally {
        await app.stop();
        await mongo.stop();
    }

    await runOfflineDroneAndSocketFallbackE2E();
})();

function findBrowserExecutable() {
    const candidates = [
        'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
        'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
        path.join(process.env.LOCALAPPDATA || '', 'Google\\Chrome\\Application\\chrome.exe'),
        'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
        'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe'
    ];
    return candidates.find((c) => c && fs.existsSync(c)) || null;
}

class CDPClient {
    constructor(wsUrl) {
        this.ws = new WebSocket(wsUrl);
        this.nextId = 1;
        this.pending = new Map();
        this.ready = new Promise((resolve, reject) => {
            this.ws.addEventListener('open', resolve);
            this.ws.addEventListener('error', reject);
        });
        this.ws.addEventListener('message', (ev) => {
            const msg = JSON.parse(String(ev.data));
            if (msg.id) {
                const p = this.pending.get(msg.id);
                if (p) {
                    this.pending.delete(msg.id);
                    if (msg.error) p.reject(new Error(msg.error.message));
                    else p.resolve(msg.result);
                }
            }
        });
    }

    async send(method, params = {}) {
        await this.ready;
        const id = this.nextId++;
        const payload = JSON.stringify({ id, method, params });
        return new Promise((resolve, reject) => {
            this.pending.set(id, { resolve, reject });
            this.ws.send(payload);
        });
    }

    async eval(expression) {
        const res = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
        if (res.exceptionDetails) {
            throw new Error(`CDP eval error: ${JSON.stringify(res.exceptionDetails)}`);
        }
        return res.result ? res.result.value : undefined;
    }

    close() {
        this.ws.close();
    }
}

async function runOfflineDroneAndSocketFallbackE2E() {
    const browserBin = findBrowserExecutable();
    assert.ok(browserBin, 'Chrome or Edge executable is required for real browser E2E');

    const mongo = await startEphemeralMongod();
    const dashPort = await getFreePort();
    const profDir = fs.mkdtempSync(path.join(os.tmpdir(), 'medicopter-medreq-e2e-prof-'));
    let apiBase = '';
    const dashDir = path.join(ROOT, 'dashboard');
    const MIME = {
        '.html': 'text/html; charset=utf-8',
        '.js': 'application/javascript; charset=utf-8',
        '.css': 'text/css; charset=utf-8',
        '.png': 'image/png',
        '.svg': 'image/svg+xml',
        '.json': 'application/json'
    };

    const staticServer = http.createServer((req, res) => {
        const cleanPath = (req.url || '/').split('?')[0];
        if (cleanPath === '/js/config.js') {
            res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8' });
            res.end(`window.MEDICOPTER_CONFIG = { PRODUCTION_API_URL: '${apiBase}', PRODUCTION_SOCKET_URL: '${apiBase}', DEFAULT_DEVICE_ID: 'MEDICOPTER-01', SETTINGS_SCHEMA_VERSION: 2 };`);
            return;
        }
        const rel = cleanPath === '/' ? 'index.html' : cleanPath.replace(/^\/+/, '');
        const fullPath = path.resolve(dashDir, rel);
        if (!fullPath.startsWith(dashDir) || !fs.existsSync(fullPath)) {
            res.writeHead(404);
            res.end('Not Found');
            return;
        }
        res.writeHead(200, { 'Content-Type': MIME[path.extname(fullPath)] || 'application/octet-stream' });
        fs.createReadStream(fullPath).pipe(res);
    });
    await new Promise((resolve) => staticServer.listen(dashPort, '127.0.0.1', resolve));

    const app = createBackendApp({
        port: 0,
        nodeEnv: 'test',
        mongodbUri: mongo.uri,
        dbConnectTimeoutMs: 5000,
        deviceToken: TEST_DEVICE_TOKEN,
        operatorToken: TEST_OPERATOR_TOKEN,
        operatorSessionSecret: TEST_OP_SESSION_SECRET,
        patientJwtSecret: 'test-e2e-patient-jwt-secret-0123456789abcdef',
        defaultDeviceId: 'MEDICOPTER-01',
        allowedDeviceIds: ['MEDICOPTER-01'],
        allowedOrigins: [`http://127.0.0.1:${dashPort}`]
    });

    const { port } = await app.start();
    apiBase = `http://127.0.0.1:${port}`;
    let browser = null;
    let cdp = null;
    let espWs = null;

    async function launchChromeTab(initialHash = '#/missions?section=medicine-requests') {
        const cdpPort = await getFreePort();
        const url = `http://127.0.0.1:${dashPort}/${initialHash}`;
        const child = spawn(browserBin, [
            '--headless=new',
            '--disable-gpu',
            '--no-first-run',
            `--remote-debugging-port=${cdpPort}`,
            `--user-data-dir=${profDir}`,
            '--window-size=1280,900',
            url
        ], { stdio: 'ignore', windowsHide: true });

        let wsUrl = null;
        for (let i = 0; i < 60; i += 1) {
            try {
                const list = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json();
                const pageTarget = list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
                if (pageTarget) {
                    wsUrl = pageTarget.webSocketDebuggerUrl;
                    break;
                }
            } catch (_) {}
            await delay(150);
        }
        assert.ok(wsUrl, 'CDP WebSocket target must open');
        const client = new CDPClient(wsUrl);
        await client.send('Runtime.enable');
        for (let i = 0; i < 50; i += 1) {
            const ready = await client.eval(`Boolean(document.body && document.body.dataset && document.body.dataset.mcReady === '1')`);
            if (ready) break;
            await delay(100);
        }
        return {
            client,
            closeAll: async () => {
                client.close();
                await new Promise((resolve) => {
                    child.once('exit', resolve);
                    child.kill('SIGTERM');
                    setTimeout(resolve, 2000);
                });
            }
        };
    }

    async function waitForEval(client, expr, timeoutMs = 8000) {
        const deadline = Date.now() + timeoutMs;
        while (Date.now() < deadline) {
            const val = await client.eval(expr);
            if (val) return val;
            await delay(120);
        }
        throw new Error(`Timed out waiting for: ${expr}`);
    }

    async function submitPatientRequest(token, payload) {
        const res = await fetch(`${apiBase}/api/patient/medicine-requests`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
            body: JSON.stringify(payload)
        });
        assert.strictEqual(res.status, 201, 'Patient medicine request submission must persist even offline/unassigned');
        return (await res.json()).request;
    }

    try {
        await Promise.all([Patient.deleteMany({}), MedicineRequest.deleteMany({})]);
        const [pat1, pat2] = await Patient.create([
            { patientId: 'PAT-IND-1', phoneE164: '+919877770001', displayName: 'Ananya Sen', status: 'active' },
            { patientId: 'PAT-IND-2', phoneE164: '+919877770002', displayName: 'Rohan Verma', status: 'active' }
        ]);
        const tok1 = (await app.patientAuthService.createSessionForPatient(pat1)).tokens.accessToken;
        const tok2 = (await app.patientAuthService.createSessionForPatient(pat2)).tokens.accessToken;

        // Open browser unauthenticated first -> verify explicit sign-in prompt (no silent empty illusion)
        let session = await launchChromeTab('#/missions?section=medicine-requests');
        browser = session;
        cdp = session.client;
        await waitForEval(cdp, `document.getElementById('medreq-table-body').innerText.includes('Operator sign-in required')`);

        // Sign in via Settings UI and navigate to Medicine Requests
        await cdp.eval(`
            document.querySelector('#medreq-table-body [data-goto="settings"]').click();
        `);
        await delay(150);
        await cdp.eval(`
            document.getElementById('set-refresh-ms').value = '400';
            document.getElementById('set-operator-token').value = '${TEST_OPERATOR_TOKEN}';
            document.getElementById('btn-operator-login').click();
        `);
        await waitForEval(cdp, `document.getElementById('hdr-operator-auth-text').textContent.trim() === 'Operator Signed In'`);
        await cdp.eval(`location.hash = '#/missions?section=medicine-requests';`);

        // TEST 1: Quadcopter connected + patient submits -> appears in Dashboard
        espWs = new WebSocket(`ws://127.0.0.1:${port}/device`, {
            headers: { Authorization: `Bearer ${TEST_DEVICE_TOKEN}` }
        });
        await new Promise((resolve) => espWs.once('open', resolve));
        espWs.send(JSON.stringify({
            deviceId: 'MEDICOPTER-01',
            timestampMs: Date.now(),
            flightMode: 'STABILIZE',
            armed: false,
            lat: 23.2599,
            lng: 77.4126,
            gpsFix: '3D Fix',
            satellites: 10
        }));
        await waitForEval(cdp, `document.getElementById('hdr-conn-text').textContent.includes('Live telemetry')`);
        const reqT1 = await submitPatientRequest(tok1, {
            medicineName: 'Test1Paracetamol',
            strength: '500 mg',
            medicineForm: 'tablet',
            quantity: 2,
            quantityUnit: 'strips',
            deliveryAddress: '11 Connected Ward',
            locality: 'TT Nagar',
            pinCode: '462003'
        });
        await waitForEval(cdp, `document.getElementById('medreq-table-body').innerText.includes('${reqT1.requestId}')`);

        // TEST 2: Quadcopter completely disconnected -> patient submits -> still saved & appears
        espWs.close();
        espWs = null;
        await waitForEval(cdp, `document.getElementById('hdr-conn-text').textContent.includes('disconnected')`);
        const reqT2 = await submitPatientRequest(tok1, {
            medicineName: 'Test2Amoxicillin',
            medicineForm: 'capsule',
            quantity: 1,
            quantityUnit: 'packs',
            deliveryAddress: '22 Offline Drone Ave',
            locality: 'Arera Colony',
            pinCode: '462016'
        });
        await waitForEval(cdp, `document.getElementById('medreq-table-body').innerText.includes('${reqT2.requestId}')`);
        assert.ok(await cdp.eval(`document.getElementById('medreq-table-body').innerText.includes('Waiting for drone assignment')`));
        console.log('[PASS] TEST 1 & TEST 2: Request submission & live dashboard display work with quadcopter connected AND disconnected');

        // TEST 3 & TEST 4: Fresh dashboard with NO ESP32 ever connected + Dashboard Socket.IO disconnected -> REST fallback polling retrieves request automatically
        await browser.closeAll();
        browser = null;
        session = await launchChromeTab('#/missions?section=medicine-requests');
        browser = session;
        cdp = session.client;
        await waitForEval(cdp, `document.getElementById('medreq-table-body').innerText.includes('Operator sign-in required')`);
        await cdp.eval(`
            location.hash = '#/settings';
        `);
        await delay(100);
        await cdp.eval(`
            document.getElementById('set-refresh-ms').value = '400';
            document.getElementById('settings-form').dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));
        `);
        await delay(100);
        await cdp.eval(`
            document.getElementById('set-operator-token').value = '${TEST_OPERATOR_TOKEN}';
            document.getElementById('btn-operator-login').click();
        `);
        await waitForEval(cdp, `document.getElementById('hdr-operator-auth-text').textContent.trim() === 'Operator Signed In'`);
        await cdp.eval(`location.hash = '#/missions?section=medicine-requests';`);
        await waitForEval(cdp, `document.getElementById('medreq-table-body').innerText.includes('${reqT2.requestId}')`);

        // Confirm TEST 3 state (ESP32 never connected in this session, yet requests load cleanly)
        assert.ok(await cdp.eval(`document.getElementById('hdr-conn-text').textContent.includes('disconnected')`));
        const reqT3 = await submitPatientRequest(tok2, {
            medicineName: 'Test3InsulinPack',
            medicineForm: 'injection',
            quantity: 3,
            quantityUnit: 'units',
            deliveryAddress: '33 Bridge Offline Lane',
            locality: 'MP Nagar',
            pinCode: '462011'
        });
        await waitForEval(cdp, `document.getElementById('medreq-table-body').innerText.includes('${reqT3.requestId}')`);
        console.log('[PASS] TEST 3: With ESP32 bridge never connected, patient requests still persist & appear');

        // TEST 4: Block Socket.IO realtime transport -> REST fallback polling retrieves new request automatically
        await cdp.send('Network.enable');
        await cdp.send('Network.setBlockedURLs', { urls: ['*/socket.io/*'] });
        for (const s of app.dashboardSocket.io.sockets.sockets.values()) {
            s.disconnect(true);
        }
        await waitForEval(cdp, `!document.getElementById('set-conn-text') || true`);
        await delay(250);
        const reqT4 = await submitPatientRequest(tok2, {
            medicineName: 'Test4Azithromycin',
            medicineForm: 'syrup',
            quantity: 1,
            quantityUnit: 'bottles',
            deliveryAddress: '44 NoSocket Way',
            locality: 'Kolar Road',
            pinCode: '462042'
        });
        await waitForEval(cdp, `document.getElementById('medreq-table-body').innerText.includes('${reqT4.requestId}')`, 10000);
        await cdp.send('Network.setBlockedURLs', { urls: [] });
        console.log('[PASS] TEST 4: With Socket.IO disconnected, dashboard fallback REST polling discovers & renders new request');

        // TEST 5: Dashboard completely closed while patient submits -> reopened dashboard shows saved request via initial REST load
        await browser.closeAll();
        browser = null;
        const reqT5 = await submitPatientRequest(tok1, {
            medicineName: 'Test5Salbutamol',
            medicineForm: 'other',
            quantity: 1,
            quantityUnit: 'packs',
            deliveryAddress: '55 Closed Browser Blvd',
            locality: 'Shahpura',
            pinCode: '462039'
        });
        session = await launchChromeTab('#/settings');
        browser = session;
        cdp = session.client;
        await cdp.eval(`
            document.getElementById('set-operator-token').value = '${TEST_OPERATOR_TOKEN}';
            document.getElementById('btn-operator-login').click();
        `);
        await waitForEval(cdp, `document.getElementById('hdr-operator-auth-text').textContent.trim() === 'Operator Signed In'`);
        await cdp.eval(`location.hash = '#/missions?section=medicine-requests';`);
        await waitForEval(cdp, `document.getElementById('medreq-table-body').innerText.includes('${reqT5.requestId}')`);
        console.log('[PASS] TEST 5: Request submitted while dashboard was closed appears cleanly upon reopen & REST load');

        // TEST 6: Unassigned request remains visible through review/acceptance without drone assigned
        await cdp.eval(`document.querySelector('[data-medreq-view="${reqT5.requestId}"]').click();`);
        await waitForEval(cdp, `document.getElementById('medreq-det-id').textContent === '${reqT5.requestId}'`);
        await cdp.eval(`document.querySelector('[data-medreq-action="under_review"]').click();`);
        await waitForEval(cdp, `document.getElementById('medreq-det-status-badge').textContent === 'Under Review'`);
        await cdp.eval(`document.querySelector('[data-medreq-action="approved"]').click();`);
        await waitForEval(cdp, `document.getElementById('medreq-det-status-badge').textContent === 'Approved'`);
        assert.ok(await cdp.eval(`document.getElementById('medreq-table-body').innerText.includes('${reqT5.requestId}')`));
        assert.ok(await cdp.eval(`document.getElementById('medreq-table-body').innerText.includes('Waiting for drone assignment')`));
        console.log('[PASS] TEST 6: Unassigned request stays visible with Waiting for drone assignment across transitions');

        // TEST 7: Multiple patients' requests displayed separately without mixing patient data & sort control works
        const tableSnapshot = await cdp.eval(`document.getElementById('medreq-table-body').innerText`);
        assert.ok(tableSnapshot.includes('Ananya Sen') && tableSnapshot.includes('Test5Salbutamol'));
        assert.ok(tableSnapshot.includes('Rohan Verma') && tableSnapshot.includes('Test4Azithromycin'));
        assert.strictEqual(await cdp.eval(`document.getElementById('medreq-stat-total').textContent`), '5');

        await cdp.eval(`
            const sortEl = document.getElementById('medreq-filter-sort');
            sortEl.value = 'oldest';
            sortEl.dispatchEvent(new Event('change', { bubbles: true }));
        `);
        await waitForEval(cdp, `document.querySelector('#medreq-table-body tr').innerText.includes('${reqT1.requestId}')`);

        // Patient 1 cannot read Patient 2's request
        const crossPatRes = await fetch(`${apiBase}/api/patient/medicine-requests/${reqT3.requestId}`, {
            headers: { Authorization: `Bearer ${tok1}` }
        });
        assert.strictEqual(crossPatRes.status, 404);
        const pat1ListJson = await (await fetch(`${apiBase}/api/patient/medicine-requests`, {
            headers: { Authorization: `Bearer ${tok1}` }
        })).json();
        assert.ok(pat1ListJson.requests.every((r) => !['Test3InsulinPack', 'Test4Azithromycin'].includes(r.medicineName)));
        console.log('[PASS] TEST 7: Multi-patient dashboard visibility, sorting & cross-patient privacy isolation verified');
        console.log('\n[ALL 7 HARDWARE-INDEPENDENT MEDICINE REQUEST SCENARIOS PASSED]');
    } finally {
        if (espWs && espWs.readyState === WebSocket.OPEN) espWs.close();
        if (browser) await browser.closeAll();
        await app.stop();
        await mongo.stop();
        staticServer.close();
        fs.rmSync(profDir, { recursive: true, force: true });
    }
}
