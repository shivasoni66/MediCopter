/**
 * MEDICOPTER Phase 2: Delivery Operations Real Chrome CDP E2E Verification Suite
 * Covers:
 * - Mission Control 3rd tab (#mc-tab-delivery-operations) navigation & persistence
 * - Delivery list load from real backend records & status filters
 * - Eligibility filtering (only approved unassigned requests, compatible saved missions for selected drone)
 * - No-mission guidance when an authorized drone has no saved mission
 * - Explicit address-vs-coordinate confirmation gating & double-click duplicate guard
 * - Status transitions (Assigned -> Approved -> Dispatched -> Completed / Cancelled) & confirmation dialogs
 * - Linked Medicine Request active lock, completion -> fulfilled, cancellation -> approved + reassignable
 * - API conflict error rendering (patient busy) + Dark Mode + Hindi i18n + Mobile responsiveness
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
const Mission = require(path.resolve(__dirname, '../backend/src/models/Mission'));
const Delivery = require(path.resolve(__dirname, '../backend/src/models/Delivery'));
const MedicineRequest = require(path.resolve(__dirname, '../backend/src/models/MedicineRequest'));

const ROOT = path.resolve(__dirname, '..');
const SCREENSHOT_DIR = process.env.P2_SCREENSHOT_DIR || '';
const TEST_OP_TOKEN = 'test-p2-op-token-0123456789abcdef0123456789abcdef';
const TEST_DEV_TOKEN = 'test-p2-dev-token-0123456789abcdef0123456789abcdef';

function delay(ms) {
    return new Promise((r) => setTimeout(r, ms));
}

function findBrowserExecutable() {
    const candidates = [
        'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
        'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
        path.join(process.env.LOCALAPATA || process.env.LOCALAPPDATA || '', 'Google\\Chrome\\Application\\chrome.exe'),
        'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
        'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe'
    ];
    return candidates.find((c) => c && fs.existsSync(c)) || null;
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

async function getFreePort() {
    return new Promise((resolve, reject) => {
        const s = net.createServer();
        s.unref();
        s.listen(0, '127.0.0.1', () => {
            const { port } = s.address();
            s.close(() => resolve(port));
        });
        s.on('error', reject);
    });
}

async function waitPort(port) {
    const deadline = Date.now() + 15000;
    while (Date.now() < deadline) {
        const ok = await new Promise((r) => {
            const c = net.createConnection({ port, host: '127.0.0.1' });
            c.once('connect', () => { c.destroy(); r(true); });
            c.once('error', () => { c.destroy(); r(false); });
        });
        if (ok) return;
        await delay(150);
    }
    throw new Error(`Timed out waiting for port ${port}`);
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

const MIME = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'application/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.svg': 'image/svg+xml',
    '.json': 'application/json'
};

(async () => {
    const browserBin = findBrowserExecutable();
    const mongodBin = findMongodBinary();
    assert.ok(browserBin, 'Chrome or Edge executable is required');
    assert.ok(mongodBin, 'mongod binary is required');

    const dbDir = fs.mkdtempSync(path.join(os.tmpdir(), 'medicopter-p2-db-'));
    const profDir = fs.mkdtempSync(path.join(os.tmpdir(), 'medicopter-p2-prof-'));
    const dbPort = await getFreePort();
    const dashPort = await getFreePort();

    const mongod = spawn(mongodBin, ['--dbpath', dbDir, '--port', String(dbPort), '--bind_ip', '127.0.0.1'], {
        stdio: 'ignore',
        windowsHide: true
    });
    await waitPort(dbPort);

    const TEST_PAT_JWT_SECRET = 'test-p2-patient-jwt-secret-0123456789abcdef';

    const app = createBackendApp(
        {
            port: 0,
            nodeEnv: 'test',
            mongodbUri: `mongodb://127.0.0.1:${dbPort}/medicopter_p2_e2e`,
            dbConnectTimeoutMs: 5000,
            deviceToken: TEST_DEV_TOKEN,
            operatorToken: TEST_OP_TOKEN,
            operatorSessionSecret: 'test-p2-session-secret-0123456789abcdef',
            patientJwtSecret: TEST_PAT_JWT_SECRET,
            defaultDeviceId: 'MEDICOPTER-01',
            allowedDeviceIds: ['MEDICOPTER-01', 'MEDICOPTER-02', 'MEDICOPTER-03'],
            allowedOrigins: [`http://127.0.0.1:${dashPort}`]
        }
    );

    const dashDir = path.join(ROOT, 'dashboard');
    let apiBase = '';
    const server = http.createServer((req, res) => {
        const cleanPath = (req.url || '/').split('?')[0];
        if (cleanPath === '/js/config.js') {
            res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8' });
            res.end(`window.MEDICOPTER_CONFIG = { PRODUCTION_API_URL: '${apiBase}', PRODUCTION_SOCKET_URL: '${apiBase}', DEFAULT_DEVICE_ID: 'MEDICOPTER-01', SETTINGS_SCHEMA_VERSION: 2 };`);
            return;
        }
        const rel = cleanPath === '/' ? 'index.html' : cleanPath.replace(/^\/+/, '');
        const full = path.resolve(dashDir, rel);
        if (!full.startsWith(dashDir) || !fs.existsSync(full) || fs.statSync(full).isDirectory()) {
            res.writeHead(404);
            res.end('Not found');
            return;
        }
        res.writeHead(200, { 'Content-Type': MIME[path.extname(full)] || 'application/octet-stream' });
        fs.createReadStream(full).pipe(res);
    });

    let cdp = null;
    let chrome = null;

    async function saveShot(name) {
        if (!SCREENSHOT_DIR) return;
        const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
        fs.writeFileSync(path.join(SCREENSHOT_DIR, name), Buffer.from(shot.data, 'base64'));
    }

    try {
        const { port: apiPort } = await app.start();
        apiBase = `http://127.0.0.1:${apiPort}`;
        await new Promise((r) => server.listen(dashPort, '127.0.0.1', r));

        await Promise.all([
            Patient.deleteMany({}),
            MedicineRequest.deleteMany({}),
            Mission.deleteMany({}),
            Delivery.deleteMany({})
        ]);

        const [patOps1, patOps2] = await Patient.create([
            { patientId: 'PAT-OPS-1', phoneE164: '+919800010001', displayName: 'Kavita Verma', status: 'active' },
            { patientId: 'PAT-OPS-2', phoneE164: '+919800010002', displayName: 'Rohan Joshi', status: 'active' }
        ]);
        const tokOps1 = (await app.patientAuthService.createSessionForPatient(patOps1)).tokens.accessToken;
        const tokOps2 = (await app.patientAuthService.createSessionForPatient(patOps2)).tokens.accessToken;

        const opLogin = await (await fetch(`${apiBase}/api/auth/login`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ token: TEST_OP_TOKEN })
        })).json();
        const opHeaders = { 'Content-Type': 'application/json', Authorization: `Bearer ${opLogin.sessionToken}` };

        const submitReq = async (tok, payload) => {
            const res = await fetch(`${apiBase}/api/patient/medicine-requests`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${tok}` },
                body: JSON.stringify(payload)
            });
            assert.strictEqual(res.status, 201);
            return (await res.json()).request;
        };

        const reqPending = await submitReq(tokOps1, {
            medicineName: 'Azithromycin',
            strength: '500 mg',
            medicineForm: 'tablet',
            quantity: 1,
            quantityUnit: 'strips',
            deliveryAddress: '101 Hill View Road',
            locality: 'Arera Colony',
            pinCode: '462016'
        });
        const reqAppr1 = await submitReq(tokOps1, {
            medicineName: 'Insulin Lispro',
            strength: '100 IU/mL',
            medicineForm: 'injection',
            quantity: 2,
            quantityUnit: 'packs',
            instructions: 'Keep refrigerated between 2C and 8C.',
            deliveryAddress: '24 Lotus Enclave, Block C',
            locality: 'Shahpura',
            pinCode: '462039',
            landmark: 'Opposite Community Clinic'
        });
        const reqAppr2 = await submitReq(tokOps2, {
            medicineName: 'Salbutamol Inhaler',
            strength: '100 mcg',
            medicineForm: 'other',
            quantity: 1,
            quantityUnit: 'units',
            deliveryAddress: '78 Vidya Vihar Lane',
            locality: 'Kolar Road',
            pinCode: '462042'
        });
        const reqConflict = await submitReq(tokOps2, {
            medicineName: 'ORS Sachets',
            strength: '21.8 g',
            medicineForm: 'other',
            quantity: 4,
            quantityUnit: 'packs',
            deliveryAddress: '78 Vidya Vihar Lane',
            locality: 'Kolar Road',
            pinCode: '462042'
        });

        for (const r of [reqAppr1, reqAppr2, reqConflict]) {
            const ar = await fetch(`${apiBase}/api/medicine-requests/${r.requestId}/status`, {
                method: 'PATCH',
                headers: opHeaders,
                body: JSON.stringify({ status: 'approved' })
            });
            assert.strictEqual(ar.status, 200);
        }

        // Seed missions for MEDICOPTER-01, MEDICOPTER-02, and a Cancelled mission (none for MEDICOPTER-03)
        const mis1 = (await (await fetch(`${apiBase}/api/missions`, {
            method: 'POST',
            headers: opHeaders,
            body: JSON.stringify({
                deviceId: 'MEDICOPTER-01',
                title: 'Shahpura Clinic Drop',
                destinationName: 'Shahpura Community Clinic Helipad',
                lat: 23.2145,
                lng: 77.4281,
                payloadName: 'Insulated Medical Box A'
            })
        })).json()).mission;
        const misCancelled = (await (await fetch(`${apiBase}/api/missions`, {
            method: 'POST',
            headers: opHeaders,
            body: JSON.stringify({
                deviceId: 'MEDICOPTER-01',
                title: 'Cancelled Old Pad',
                destinationName: 'Closed Helipad',
                lat: 23.2001,
                lng: 77.4001,
                payloadName: 'Box Old',
                status: 'Cancelled'
            })
        })).json()).mission;
        const mis2 = (await (await fetch(`${apiBase}/api/missions`, {
            method: 'POST',
            headers: opHeaders,
            body: JSON.stringify({
                deviceId: 'MEDICOPTER-02',
                title: 'Kolar Dispatch Drop',
                destinationName: 'Kolar Health Center Pad',
                lat: 23.1822,
                lng: 77.4198,
                payloadName: 'Inhaler Carrier Pack B'
            })
        })).json()).mission;

        // Launch Chrome
        const cdpPort = await getFreePort();
        chrome = spawn(browserBin, [
            '--headless=new', '--disable-gpu', '--no-sandbox',
            `--remote-debugging-port=${cdpPort}`, `--user-data-dir=${profDir}`,
            '--window-size=1440,1000', `http://127.0.0.1:${dashPort}/`
        ], { stdio: 'ignore', windowsHide: true });
        await waitPort(cdpPort);

        let targets = [];
        for (let i = 0; i < 30; i++) {
            targets = await (await fetch(`http://127.0.0.1:${cdpPort}/json/list`)).json();
            if (targets.some((t) => t.type === 'page' && t.webSocketDebuggerUrl)) break;
            await delay(150);
        }
        cdp = new CDPClient(targets.find((t) => t.type === 'page').webSocketDebuggerUrl);
        await cdp.send('Page.enable');
        await cdp.send('Runtime.enable');
        await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });

        await cdp.eval(`new Promise(r => { const t = setInterval(() => { if (document.getElementById('mc-tab-delivery-operations') && window.MedicopterApp && document.getElementById('btn-operator-login')) { clearInterval(t); r(); } }, 100); })`);
        await cdp.eval(`window.__p2Errors = []; window.addEventListener('error', (e) => window.__p2Errors.push(e.message || 'error'));`);

        // 0. Open Delivery Operations BEFORE operator sign-in:
        // verify removed explanatory text is gone while Operator Sign-In & Settings buttons still work
        await cdp.eval(`document.querySelector('[data-route="missions"]').click();`);
        await delay(250);
        await cdp.eval(`document.getElementById('mc-tab-delivery-operations').click();`);
        await delay(400);
        const unauthDelOps = await cdp.eval(`(() => {
            const notice = document.getElementById('delops-auth-notice');
            const signInBtn = notice ? notice.querySelector('[data-goto="settings"]') : null;
            const hdrBtn = document.getElementById('hdr-operator-auth-badge');
            return {
                pageVisible: !document.getElementById('page-delivery-operations').classList.contains('hidden'),
                noticeHidden: notice ? notice.classList.contains('hidden') : true,
                noticeText: notice ? notice.textContent.trim() : '',
                hasSettingsBtn: Boolean(signInBtn),
                hasHeaderSignIn: Boolean(hdrBtn && !hdrBtn.classList.contains('hidden')),
                headerText: hdrBtn ? hdrBtn.textContent.trim() : '',
                bodyHasOldMsg: document.body.innerText.includes('Operator sign-in required to manage deliveries.'),
                overflow: document.documentElement.scrollWidth > window.innerWidth
            };
        })()`);
        assert.strictEqual(unauthDelOps.pageVisible, true);
        assert.strictEqual(unauthDelOps.noticeHidden, false);
        assert.strictEqual(unauthDelOps.hasSettingsBtn, true);
        assert.ok(unauthDelOps.noticeText.includes('Sign In in Settings'), `Expected Sign In in Settings label, got: ${unauthDelOps.noticeText}`);
        assert.strictEqual(unauthDelOps.hasHeaderSignIn, true);
        assert.ok(unauthDelOps.headerText.includes('Operator Sign In'));
        assert.strictEqual(unauthDelOps.bodyHasOldMsg, false, 'Removed auth notice copy must not appear in DOM');
        assert.strictEqual(unauthDelOps.overflow, false);
        await saveShot('delops_unauth_light.png');

        // Click Sign In in Settings button inside Delivery Operations and authenticate via Settings UI
        await cdp.eval(`document.querySelector('#delops-auth-notice [data-goto="settings"]').click();`);
        await delay(250);
        assert.strictEqual(await cdp.eval(`!document.getElementById('page-settings').classList.contains('hidden')`), true);
        await cdp.eval(`
            document.getElementById('set-operator-token').value = '${TEST_OP_TOKEN}';
            document.getElementById('btn-operator-login').click();
        `);
        await delay(1500);

        // 1. Open Mission Control -> Delivery Operations 3rd tab
        await cdp.eval(`document.querySelector('[data-route="missions"]').click();`);
        await delay(300);
        await cdp.eval(`document.getElementById('mc-tab-delivery-operations').click();`);
        await delay(1000);

        const initDelOps = await cdp.eval(`({
            hash: window.location.hash,
            tabSelected: document.getElementById('mc-tab-delivery-operations').getAttribute('aria-selected'),
            panelHidden: document.getElementById('page-delivery-operations').classList.contains('hidden'),
            opsHidden: document.getElementById('mc-section-operations').classList.contains('hidden'),
            medHidden: document.getElementById('page-medicine-requests').classList.contains('hidden'),
            tableText: document.getElementById('delops-table-body').textContent,
            reqOptions: Array.from(document.getElementById('delops-req-select').options).map(o => o.value),
            devOptions: Array.from(document.getElementById('delops-device-select').options).map(o => o.value),
            misOptionsM1: Array.from(document.getElementById('delops-mission-select').options).map(o => o.value),
            overflow: document.documentElement.scrollWidth > window.innerWidth
        })`);
        assert.strictEqual(initDelOps.hash, '#/missions?section=delivery-operations');
        assert.strictEqual(initDelOps.tabSelected, 'true');
        assert.strictEqual(initDelOps.panelHidden, false);
        assert.strictEqual(initDelOps.opsHidden, true);
        assert.strictEqual(initDelOps.medHidden, true);
        assert.ok(initDelOps.tableText.includes('No delivery records'));
        // Only approved requests listed; pending_review excluded
        assert.ok(initDelOps.reqOptions.includes(reqAppr1.requestId));
        assert.ok(initDelOps.reqOptions.includes(reqAppr2.requestId));
        assert.ok(!initDelOps.reqOptions.includes(reqPending.requestId));
        // Authorized devices from backend config
        assert.deepStrictEqual(initDelOps.devOptions, ['MEDICOPTER-01', 'MEDICOPTER-02', 'MEDICOPTER-03']);
        // Missions restricted to compatible saved missions for MEDICOPTER-01 (excludes Cancelled and mis2)
        assert.ok(initDelOps.misOptionsM1.includes(mis1.id));
        assert.ok(!initDelOps.misOptionsM1.includes(mis2.id));
        assert.ok(!initDelOps.misOptionsM1.includes(misCancelled.id));
        assert.strictEqual(initDelOps.overflow, false);

        // 2. Drone with zero saved missions shows clear Operations tab instruction
        await cdp.eval(`(() => {
            const ds = document.getElementById('delops-device-select');
            ds.value = 'MEDICOPTER-03';
            ds.dispatchEvent(new Event('change'));
        })()`);
        await delay(150);
        const noMisState = await cdp.eval(`({
            noticeHidden: document.getElementById('delops-no-mission-notice').classList.contains('hidden'),
            noticeText: document.getElementById('delops-no-mission-notice').textContent,
            misDisabled: document.getElementById('delops-mission-select').disabled
        })`);
        assert.strictEqual(noMisState.noticeHidden, false);
        assert.ok(noMisState.noticeText.includes('Operations'));
        assert.strictEqual(noMisState.misDisabled, true);

        // 3. Switch back to MEDICOPTER-01, select reqAppr1 & mis1, verify preview + confirmation checkbox gating
        await cdp.eval(`(() => {
            const ds = document.getElementById('delops-device-select');
            ds.value = 'MEDICOPTER-01';
            ds.dispatchEvent(new Event('change'));
            const rs = document.getElementById('delops-req-select');
            rs.value = '${reqAppr1.requestId}';
            rs.dispatchEvent(new Event('change'));
            const ms = document.getElementById('delops-mission-select');
            ms.value = '${mis1.id}';
            ms.dispatchEvent(new Event('change'));
        })()`);
        await delay(200);

        const beforeConfirm = await cdp.eval(`({
            reqPreviewHidden: document.getElementById('delops-req-preview').classList.contains('hidden'),
            reqAddr: document.getElementById('delops-prev-address').textContent,
            misPreviewHidden: document.getElementById('delops-mission-preview').classList.contains('hidden'),
            misCoords: document.getElementById('delops-prev-mis-coords').textContent,
            submitDisabled: document.getElementById('btn-delops-create-assignment').disabled
        })`);
        assert.strictEqual(beforeConfirm.reqPreviewHidden, false);
        assert.ok(beforeConfirm.reqAddr.includes('24 Lotus Enclave'));
        assert.strictEqual(beforeConfirm.misPreviewHidden, false);
        assert.ok(beforeConfirm.misCoords.includes('23.214500'));
        assert.strictEqual(beforeConfirm.submitDisabled, true, 'Confirmation checkbox must gate assignment creation');

        // 4. Check confirmation box & fire two immediate clicks -> single assignment created cleanly
        await cdp.eval(`(() => {
            const cb = document.getElementById('delops-verify-checkbox');
            cb.checked = true;
            cb.dispatchEvent(new Event('change'));
        })()`);
        await delay(100);
        assert.strictEqual(await cdp.eval(`document.getElementById('btn-delops-create-assignment').disabled`), false);
        await cdp.eval(`(() => {
            const btn = document.getElementById('btn-delops-create-assignment');
            btn.click();
            btn.click();
        })()`);
        await delay(1200);

        const afterAssign = await cdp.eval(`({
            countInDbCheckLater: true,
            assignFb: document.getElementById('delops-assign-feedback').textContent,
            tableText: document.getElementById('delops-table-body').textContent,
            reqOptions: Array.from(document.getElementById('delops-req-select').options).map(o => o.value),
            detHidden: document.getElementById('delops-detail-panel').classList.contains('hidden'),
            detId: document.getElementById('delops-det-id').textContent,
            detReqId: document.getElementById('delops-det-request-id').textContent,
            detStatus: document.getElementById('delops-det-status-badge').textContent,
            transitionBtns: Array.from(document.querySelectorAll('#delops-status-buttons [data-delops-transition]')).map(b => b.getAttribute('data-delops-transition'))
        })`);
        assert.ok(afterAssign.assignFb.includes('DEL-'));
        assert.ok(afterAssign.tableText.includes(reqAppr1.requestId));
        assert.ok(afterAssign.tableText.includes('MEDICOPTER-01'));
        assert.ok(afterAssign.tableText.includes(mis1.destinationName));
        assert.ok(!afterAssign.reqOptions.includes(reqAppr1.requestId), 'Assigned request must be removed from unassigned dropdown');
        assert.strictEqual(afterAssign.detHidden, false);
        assert.strictEqual(afterAssign.detReqId, reqAppr1.requestId);
        assert.strictEqual(afterAssign.detStatus, 'Assigned');
        assert.deepStrictEqual(afterAssign.transitionBtns, ['approved', 'cancelled']);
        assert.strictEqual(await Delivery.countDocuments({ medicineRequestId: reqAppr1.requestId }), 1, 'Double click must NOT create duplicate Delivery');
        const createdDelId = afterAssign.detId.trim();
        await saveShot('delops_desktop_assigned.png');

        // 5. Verify Medicine Requests tab displays linked deliveryId & blocks manual fulfillment
        await cdp.eval(`document.getElementById('mc-tab-medicine-requests').click();`);
        await delay(900);
        await cdp.eval(`document.querySelector('[data-medreq-view="${reqAppr1.requestId}"]').click();`);
        await delay(500);
        const medReqLockState = await cdp.eval(`({
            delRowHidden: document.getElementById('medreq-det-delivery-row').classList.contains('hidden'),
            delId: document.getElementById('medreq-det-delivery-id').textContent,
            lockHidden: document.getElementById('medreq-linked-delivery-lock').classList.contains('hidden'),
            fulfillDisabled: document.querySelector('[data-medreq-action="fulfilled"]').disabled
        })`);
        assert.strictEqual(medReqLockState.delRowHidden, false);
        assert.strictEqual(medReqLockState.delId, createdDelId);
        assert.strictEqual(medReqLockState.lockHidden, false);
        assert.strictEqual(medReqLockState.fulfillDisabled, true);

        // Return via Open Delivery Operations shortcut button
        await cdp.eval(`document.getElementById('btn-medreq-open-delops').click();`);
        await delay(800);
        assert.strictEqual(await cdp.eval(`window.location.hash`), '#/missions?section=delivery-operations');

        // 6. Advance status: Assigned -> Approve -> Dispatch -> In Transit -> Confirm Completed
        await cdp.eval(`document.querySelector('[data-delops-transition="approved"]').click();`);
        await delay(600);
        assert.deepStrictEqual(
            await cdp.eval(`Array.from(document.querySelectorAll('#delops-status-buttons [data-delops-transition]')).map(b => b.getAttribute('data-delops-transition'))`),
            ['dispatched', 'cancelled']
        );

        await cdp.eval(`document.querySelector('[data-delops-transition="dispatched"]').click();`);
        await delay(600);
        assert.deepStrictEqual(
            await cdp.eval(`Array.from(document.querySelectorAll('#delops-status-buttons [data-delops-transition]')).map(b => b.getAttribute('data-delops-transition'))`),
            ['in_transit', 'arrived', 'completed', 'cancelled']
        );

        // Clicking Completed opens confirmation box (does NOT complete prematurely)
        await cdp.eval(`document.querySelector('[data-delops-transition="completed"]').click();`);
        await delay(150);
        assert.strictEqual(await cdp.eval(`document.getElementById('delops-status-confirm-box').classList.contains('hidden')`), false);
        assert.strictEqual(await cdp.eval(`document.getElementById('delops-det-status-badge').textContent`), 'Dispatched');

        // Confirm completion
        await cdp.eval(`document.getElementById('btn-delops-status-confirm').click();`);
        await delay(900);
        const postComplete = await cdp.eval(`({
            detStatus: document.getElementById('delops-det-status-badge').textContent,
            btnCount: document.querySelectorAll('#delops-status-buttons [data-delops-transition]').length
        })`);
        assert.strictEqual(postComplete.detStatus, 'Completed');
        assert.strictEqual(postComplete.btnCount, 0);
        const linkedReqDb = await MedicineRequest.findOne({ requestId: reqAppr1.requestId }).lean();
        assert.strictEqual(linkedReqDb.status, 'fulfilled');

        // 7. Assign reqAppr2 to MEDICOPTER-02, then test conflict message on reqConflict (PAT-OPS-2 busy!)
        await cdp.eval(`(() => {
            document.getElementById('delops-req-select').value = '${reqAppr2.requestId}';
            document.getElementById('delops-req-select').dispatchEvent(new Event('change'));
            document.getElementById('delops-device-select').value = 'MEDICOPTER-02';
            document.getElementById('delops-device-select').dispatchEvent(new Event('change'));
            document.getElementById('delops-mission-select').value = '${mis2.id}';
            document.getElementById('delops-mission-select').dispatchEvent(new Event('change'));
            const cb = document.getElementById('delops-verify-checkbox');
            cb.checked = true;
            cb.dispatchEvent(new Event('change'));
            document.getElementById('btn-delops-create-assignment').click();
        })()`);
        await delay(1000);

        // Attempt assigning second request for already-active PAT-OPS-2 on MEDICOPTER-01 -> clear API conflict banner shown
        await cdp.eval(`(() => {
            document.getElementById('delops-req-select').value = '${reqConflict.requestId}';
            document.getElementById('delops-req-select').dispatchEvent(new Event('change'));
            document.getElementById('delops-device-select').value = 'MEDICOPTER-01';
            document.getElementById('delops-device-select').dispatchEvent(new Event('change'));
            document.getElementById('delops-mission-select').value = '${mis1.id}';
            document.getElementById('delops-mission-select').dispatchEvent(new Event('change'));
            const cb = document.getElementById('delops-verify-checkbox');
            cb.checked = true;
            cb.dispatchEvent(new Event('change'));
            document.getElementById('btn-delops-create-assignment').click();
        })()`);
        await delay(900);
        const conflictMsg = await cdp.eval(`document.getElementById('delops-assign-feedback').textContent`);
        assert.ok(conflictMsg.includes('Patient already has an active delivery'), `Expected patient conflict message, got: ${conflictMsg}`);

        // 8. Cancel reqAppr2 delivery via confirmation -> reqAppr2 returns to unassigned approved list
        const del2Id = (await Delivery.findOne({ medicineRequestId: reqAppr2.requestId }).lean()).deliveryId;
        await cdp.eval(`document.querySelector('[data-delops-select="${del2Id}"]').click();`);
        await delay(400);
        await cdp.eval(`
            document.getElementById('delops-status-note').value = 'High wind advisory';
            document.querySelector('[data-delops-transition="cancelled"]').click();
        `);
        await delay(150);
        assert.strictEqual(await cdp.eval(`document.getElementById('delops-status-confirm-box').classList.contains('hidden')`), false);
        await cdp.eval(`document.getElementById('btn-delops-status-confirm').click();`);
        await delay(900);
        const postCancelReqOpts = await cdp.eval(`Array.from(document.getElementById('delops-req-select').options).map(o => o.value)`);
        assert.ok(postCancelReqOpts.includes(reqAppr2.requestId), 'Cancelled request delivery must make approved request eligible again');

        // 9. Status filter, Dark Mode, Hindi i18n, Mobile 390px overflow & zero runtime errors
        await cdp.eval(`document.querySelector('[data-delops-filter="completed"]').click();`);
        await delay(150);
        const compRowsCount = await cdp.eval(`document.querySelectorAll('#delops-table-body tr').length`);
        assert.strictEqual(compRowsCount, 1);

        await cdp.eval(`document.querySelector('[data-delops-filter="all"]').click();`);
        await cdp.eval(`document.documentElement.setAttribute('data-theme', 'dark');`);
        await delay(200);
        await saveShot('delops_desktop_dark.png');

        await cdp.eval(`if (window.MedicopterI18n) window.MedicopterI18n.setLanguage('hi', { persist: false });`);
        await delay(200);
        const hiHeading = await cdp.eval(`document.querySelector('#page-delivery-operations [data-i18n="delops.title"]').textContent`);
        assert.strictEqual(hiHeading.trim(), 'डिलीवरी ऑपरेशंस');
        await cdp.eval(`if (window.MedicopterI18n) window.MedicopterI18n.setLanguage('en', { persist: false });`);

        await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
        await delay(250);
        assert.strictEqual(await cdp.eval(`document.documentElement.scrollWidth > window.innerWidth`), false, 'No horizontal overflow on mobile 390px');
        await saveShot('delops_mobile_dark.png');

        const pageErrors = await cdp.eval(`window.__p2Errors || []`);
        assert.deepStrictEqual(pageErrors, [], `Unexpected browser runtime errors: ${pageErrors.join('; ')}`);

        console.log('[PASS] Phase 2 Delivery Operations Real Chrome E2E Verification Passed');
    } finally {
        await Promise.allSettled([
            Delivery.deleteMany({}),
            MedicineRequest.deleteMany({}),
            Mission.deleteMany({}),
            Patient.deleteMany({})
        ]);
        if (cdp) cdp.close();
        if (chrome) chrome.kill('SIGTERM');
        server.close();
        await app.stop();
        mongod.kill('SIGTERM');
        try { fs.rmSync(dbDir, { recursive: true, force: true }); } catch {}
        try { fs.rmSync(profDir, { recursive: true, force: true }); } catch {}
    }
})();
