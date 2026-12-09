/**
 * MEDICOPTER Phase 7 Real Chrome CDP Verification Suite
 * Tests consolidated Mission Control navigation (Operations + Medicine Requests),
 * standalone Live Video sidebar navigation, browser reload, duplicate subscription guard,
 * real WebSocket /camera -> operator Socket.IO JPEG rendering, stale/offline state safety,
 * responsive Desktop (1440x1000) & Mobile (390x844) layout, and Dark Mode rendering.
 *
 * Video frames sent in this test are synthetically generated in-memory JPEGs explicitly
 * flagged with `isTestStream: true`.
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

const ROOT = path.resolve(__dirname, '..');
const SCREENSHOT_DIR = process.env.P7_SCREENSHOT_DIR || '';
const TEST_OP_TOKEN = 'test-p7-op-token-0123456789abcdef0123456789abcdef';
const TEST_DEV_TOKEN = 'test-p7-dev-token-0123456789abcdef0123456789abcdef';
const TEST_CAM_TOKEN = 'test-p7-cam-token-0123456789abcdef0123456789abcdef';

function delay(ms) {
    return new Promise((r) => setTimeout(r, ms));
}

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
                    if (msg.error) p.reject(new Error(JSON.stringify(msg.error)));
                    else p.resolve(msg.result);
                }
            }
        });
    }
    async send(method, params = {}) {
        await this.ready;
        const id = this.nextId++;
        return new Promise((resolve, reject) => {
            this.pending.set(id, { resolve, reject });
            this.ws.send(JSON.stringify({ id, method, params }));
        });
    }
    async eval(expression) {
        const res = await this.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
        if (res.exceptionDetails) throw new Error(JSON.stringify(res.exceptionDetails));
        return res.result ? res.result.value : undefined;
    }
    close() { try { this.ws.close(); } catch {} }
}

const MIME = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'application/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.json': 'application/json'
};

(async () => {
    const mongoBin = findMongodBinary();
    const browserBin = findBrowserExecutable();
    assert.ok(mongoBin && browserBin, 'Requires mongod and Chrome/Edge binary');

    const mongoPort = await getFreePort();
    const dashPort = await getFreePort();
    const dbDir = fs.mkdtempSync(path.join(os.tmpdir(), 'medicopter-p7-mongo-'));
    const profDir = fs.mkdtempSync(path.join(os.tmpdir(), 'medicopter-p7-chrome-'));
    const mongod = spawn(mongoBin, ['--dbpath', dbDir, '--port', String(mongoPort), '--bind_ip', '127.0.0.1'], {
        stdio: 'ignore', windowsHide: true
    });
    await waitPort(mongoPort);

    const tokenMap = new Map([
        ['tok-p7-pat', { uid: 'fb-p7-pat', phone_number: '+919866669999' }]
    ]);

    const app = createBackendApp(
        {
            port: 0,
            nodeEnv: 'test',
            mongodbUri: `mongodb://127.0.0.1:${mongoPort}/medicopter_p7_test`,
            dbConnectTimeoutMs: 5000,
            deviceToken: TEST_DEV_TOKEN,
            operatorToken: TEST_OP_TOKEN,
            operatorSessionSecret: 'p7-secret-0123456789abcdef0123456789abcdef',
            cameraToken: TEST_CAM_TOKEN,
            defaultDeviceId: 'MEDICOPTER-01',
            allowedDeviceIds: ['MEDICOPTER-01'],
            allowedCameraIds: ['MEDICOPTER-01', 'MEDICOPTER-CAM-02'],
            cameraMaxFrameBytes: 65536,
            cameraMaxFps: 5,
            cameraStaleThresholdMs: 1800,
            cameraMaxViewers: 4,
            allowedOrigins: [`http://127.0.0.1:${dashPort}`]
        },
        {
            firebaseAuth: {
                async verifyIdToken(token) {
                    if (!tokenMap.has(token)) throw Object.assign(new Error('bad'), { code: 'auth/id-token-expired' });
                    return tokenMap.get(token);
                }
            }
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
            res.writeHead(404); res.end('Not found'); return;
        }
        res.writeHead(200, { 'Content-Type': MIME[path.extname(full)] || 'application/octet-stream' });
        fs.createReadStream(full).pipe(res);
    });

    let cdp = null;
    let chrome = null;
    let camWs = null;

    async function saveShot(name) {
        if (!SCREENSHOT_DIR) return;
        const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
        fs.writeFileSync(path.join(SCREENSHOT_DIR, name), Buffer.from(shot.data, 'base64'));
    }

    try {
        const { port: apiPort } = await app.start();
        apiBase = `http://127.0.0.1:${apiPort}`;
        await new Promise((r) => server.listen(dashPort, '127.0.0.1', r));

        await Promise.all([Patient.deleteMany({}), MedicineRequest.deleteMany({})]);
        await Patient.create({
            patientId: 'PAT-P7-1',
            firebaseUid: null,
            phoneE164: '+919866669999',
            displayName: 'Ananya Rao',
            status: 'active'
        });

        await fetch(`${apiBase}/api/patient/medicine-requests`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: 'Bearer tok-p7-pat' },
            body: JSON.stringify({
                medicineName: 'Epinephrine Auto-Injector',
                strength: '0.3 mg',
                medicineForm: 'injection',
                quantity: 1,
                quantityUnit: 'packs',
                deliveryAddress: '14 Lake View Enclave',
                locality: 'Arera Colony',
                pinCode: '462016'
            })
        });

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

        await cdp.eval(`new Promise(r => { const t = setInterval(() => { if (document.getElementById('sidebar-nav') && window.MedicopterApp && document.getElementById('btn-operator-login')) { clearInterval(t); r(); } }, 100); })`);

        // Track runtime console/page errors
        await cdp.eval(`window.__p7Errors = []; window.addEventListener('error', (e) => window.__p7Errors.push(e.message || 'error'));`);

        // 1. Verify sidebar navigation structure (Items 1-3)
        const navStruct = await cdp.eval(`({
            routes: Array.from(document.querySelectorAll('#sidebar-nav .nav-item')).map(b => b.dataset.route),
            medReqTopLevel: document.querySelectorAll('#sidebar-nav [data-route="medicine-requests"]').length,
            liveVideoOutsideMc: !document.getElementById('page-missions').contains(document.getElementById('page-live-video')),
            medReqInsideMc: document.getElementById('page-missions').contains(document.getElementById('page-medicine-requests'))
        })`);
        assert.ok(navStruct.routes.includes('missions'));
        assert.ok(navStruct.routes.includes('live-video'));
        assert.strictEqual(navStruct.medReqTopLevel, 0, 'Medicine Requests must NOT be top-level sidebar entry');
        assert.strictEqual(navStruct.liveVideoOutsideMc, true, 'Live Video must remain outside Mission Control');
        assert.strictEqual(navStruct.medReqInsideMc, true, 'Medicine Requests must sit inside Mission Control');

        // Sign in via Settings
        await cdp.eval(`
            document.querySelector('[data-route="settings"]').click();
            document.getElementById('set-operator-token').value = '${TEST_OP_TOKEN}';
            document.getElementById('btn-operator-login').click();
        `);
        await delay(1500);

        // 2. Mission Control opens Operations by default (Item 4)
        await cdp.eval(`document.querySelector('[data-route="missions"]').click();`);
        await delay(400);
        const mcDefaultState = await cdp.eval(`({
            hash: window.location.hash,
            opsHidden: document.getElementById('mc-section-operations').classList.contains('hidden'),
            medHidden: document.getElementById('page-medicine-requests').classList.contains('hidden'),
            tabOpsSelected: document.getElementById('mc-tab-operations').getAttribute('aria-selected'),
            navActive: document.querySelector('[data-route="missions"]').getAttribute('class').includes('bg-[#EFF6FF]'),
            badgeText: document.getElementById('mc-tab-medreq-badge').textContent,
            overflow: document.documentElement.scrollWidth > window.innerWidth
        })`);
        assert.strictEqual(mcDefaultState.opsHidden, false);
        assert.strictEqual(mcDefaultState.medHidden, true);
        assert.strictEqual(mcDefaultState.tabOpsSelected, 'true');
        assert.strictEqual(mcDefaultState.navActive, true);
        assert.strictEqual(mcDefaultState.badgeText, '1');
        assert.strictEqual(mcDefaultState.overflow, false);
        await saveShot('phase7_mc_operations.png');

        // 3. Switch to Medicine Requests inside Mission Control (Item 5)
        await cdp.eval(`document.getElementById('mc-tab-medicine-requests').click();`);
        await delay(800);
        const mcMedState = await cdp.eval(`({
            hash: window.location.hash,
            opsHidden: document.getElementById('mc-section-operations').classList.contains('hidden'),
            medHidden: document.getElementById('page-medicine-requests').classList.contains('hidden'),
            tableText: document.getElementById('medreq-table-body').textContent,
            overflow: document.documentElement.scrollWidth > window.innerWidth
        })`);
        assert.strictEqual(mcMedState.hash, '#/missions?section=medicine-requests');
        assert.strictEqual(mcMedState.opsHidden, true);
        assert.strictEqual(mcMedState.medHidden, false);
        assert.ok(mcMedState.tableText.includes('Epinephrine Auto-Injector'));
        assert.strictEqual(mcMedState.overflow, false);
        await saveShot('phase7_mc_medreq.png');

        // 4. Browser refresh preserves Medicine Requests inside Mission Control (Item 8-9)
        await cdp.send('Page.reload', { ignoreCache: true });
        await delay(900);
        await cdp.eval(`new Promise(r => { const t = setInterval(() => { if (document.getElementById('medreq-table-body') && !document.getElementById('page-missions').classList.contains('hidden')) { clearInterval(t); r(); } }, 100); })`);
        await delay(400);
        const afterReloadMc = await cdp.eval(`({
            hash: window.location.hash,
            medHidden: document.getElementById('page-medicine-requests').classList.contains('hidden'),
            tableText: document.getElementById('medreq-table-body').textContent
        })`);
        assert.strictEqual(afterReloadMc.hash, '#/missions?section=medicine-requests');
        assert.strictEqual(afterReloadMc.medHidden, false);
        assert.ok(afterReloadMc.tableText.includes('Epinephrine Auto-Injector'));

        // 5. Navigate independently to Live Video from Medicine Requests, then back -> must restore Medicine Requests!
        await cdp.eval(`document.querySelector('[data-route="live-video"]').click();`);
        await delay(500);
        assert.strictEqual(await cdp.eval(`window.location.hash`), '#/live-video');
        await cdp.eval(`document.querySelector('[data-route="missions"]').click();`);
        await delay(500);
        assert.strictEqual(await cdp.eval(`window.location.hash`), '#/missions?section=medicine-requests');
        assert.strictEqual(await cdp.eval(`document.getElementById('page-medicine-requests').classList.contains('hidden')`), false);

        // Now navigate independently to Live Video (Item 6, 7) -> OFFLINE before camera connects
        await cdp.eval(`document.querySelector('[data-route="live-video"]').click();`);
        await delay(900);
        const liveOffline = await cdp.eval(`({
            hash: window.location.hash,
            mcHidden: document.getElementById('page-missions').classList.contains('hidden'),
            liveHidden: document.getElementById('page-live-video').classList.contains('hidden'),
            liveNavActive: document.querySelector('[data-route="live-video"]').getAttribute('class').includes('bg-[#EFF6FF]'),
            pill: document.getElementById('cam-live-text').textContent,
            statusCard: document.getElementById('cam-info-status').textContent,
            overflow: document.documentElement.scrollWidth > window.innerWidth
        })`);
        assert.strictEqual(liveOffline.hash, '#/live-video');
        assert.strictEqual(liveOffline.mcHidden, true);
        assert.strictEqual(liveOffline.liveHidden, false);
        assert.strictEqual(liveOffline.liveNavActive, true);
        assert.strictEqual(liveOffline.pill, 'Camera Offline');
        assert.strictEqual(liveOffline.overflow, false);

        // Browser refresh directly on #/live-video
        await cdp.send('Page.reload', { ignoreCache: true });
        await delay(900);
        await cdp.eval(`new Promise(r => { const t = setInterval(() => { const el = document.getElementById('page-live-video'); if (el && !el.classList.contains('hidden')) { clearInterval(t); r(); } }, 100); })`);
        await delay(400);
        assert.strictEqual(await cdp.eval(`window.location.hash`), '#/live-video');
        assert.strictEqual(await cdp.eval(`document.getElementById('page-live-video').classList.contains('hidden')`), false);

        // 6. Connect simulated ESP32-CAM on /camera -> stream real synthetic Canvas-encoded JPEG -> verify Chrome renders pixels + LIVE + TEST badge
        const jpegDataUrl = await cdp.eval(`
            (() => {
                const c = document.createElement('canvas');
                c.width = 320; c.height = 240;
                const ctx = c.getContext('2d');
                ctx.fillStyle = '#0F172A'; ctx.fillRect(0, 0, 320, 240);
                ctx.fillStyle = '#16A34A'; ctx.fillRect(20, 20, 280, 40);
                ctx.fillStyle = '#FFFFFF'; ctx.font = 'bold 16px sans-serif';
                ctx.fillText('MEDICOPTER TEST FRAME', 42, 46);
                ctx.fillStyle = '#2563EB'; ctx.beginPath(); ctx.arc(160, 150, 48, 0, Math.PI * 2); ctx.fill();
                return c.toDataURL('image/jpeg', 0.85);
            })()
        `);
        const b64 = jpegDataUrl.split(',')[1];
        const syntheticJpeg = Buffer.from(b64, 'base64');

        const camCtrlMsgs = [];
        camWs = new WebSocket(`ws://127.0.0.1:${apiPort}/camera`, {
            headers: { 'x-camera-token': TEST_CAM_TOKEN, 'x-camera-id': 'MEDICOPTER-01' }
        });
        camWs.on('message', (raw) => {
            try { camCtrlMsgs.push(JSON.parse(raw.toString('utf8'))); } catch {}
        });
        await new Promise((resolve, reject) => {
            camWs.once('open', resolve);
            camWs.once('error', reject);
        });
        await delay(150);
        assert.ok(camCtrlMsgs.some((m) => m.type === 'START_STREAM'), 'Backend must send START_STREAM when Live Video viewer is active');
        camWs.send(JSON.stringify({ type: 'heartbeat', firmware: 'synthetic-test-cam', sensor: 'OV2640', psram: true, isTestStream: true }));
        await delay(250);
        camWs.send(syntheticJpeg);
        await delay(600);

        const liveRendered = await cdp.eval(`({
            imgHidden: document.getElementById('cam-video-img').classList.contains('hidden'),
            naturalWidth: document.getElementById('cam-video-img').naturalWidth,
            naturalHeight: document.getElementById('cam-video-img').naturalHeight,
            overlayHidden: document.getElementById('cam-state-overlay').classList.contains('hidden'),
            pill: document.getElementById('cam-live-text').textContent,
            testBadgeHidden: document.getElementById('cam-test-badge').classList.contains('hidden'),
            metaHud: document.getElementById('cam-meta-hud').textContent
        })`);
        assert.strictEqual(liveRendered.imgHidden, false);
        assert.strictEqual(liveRendered.naturalWidth, 320);
        assert.strictEqual(liveRendered.naturalHeight, 240);
        assert.strictEqual(liveRendered.overlayHidden, true);
        assert.strictEqual(liveRendered.pill, 'LIVE');
        assert.strictEqual(liveRendered.testBadgeHidden, false, 'Synthetic frame badge must be visible during simulated tests');
        assert.ok(liveRendered.metaHud.includes('320x240'));
        await saveShot('phase7_live_video_desktop.png');

        // 7. Compact mobile viewport check (~390px) + Dark Mode check
        await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
        await delay(300);
        assert.strictEqual(await cdp.eval(`document.documentElement.scrollWidth > window.innerWidth`), false, 'Mobile Live Video must not overflow horizontally');
        await saveShot('phase7_live_video_mobile.png');

        await cdp.eval(`document.documentElement.setAttribute('data-theme', 'dark');`);
        await delay(200);
        await saveShot('phase7_live_video_mobile_dark.png');
        await cdp.eval(`document.documentElement.setAttribute('data-theme', 'light');`);
        await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });

        // 8. Pause frames > staleThresholdMs -> verify STALE warning appears cleanly
        await delay(2100);
        const staleState = await cdp.eval(`({
            pill: document.getElementById('cam-live-text').textContent,
            overlayHidden: document.getElementById('cam-state-overlay').classList.contains('hidden')
        })`);
        assert.ok(staleState.pill.includes('Stale'));
        assert.strictEqual(staleState.overlayHidden, false);

        // 9. Camera disconnect -> OFFLINE & cleared img src
        camWs.close();
        await delay(400);
        const disconnectedState = await cdp.eval(`({
            imgHidden: document.getElementById('cam-video-img').classList.contains('hidden'),
            hasSrc: Boolean(document.getElementById('cam-video-img').getAttribute('src')),
            pill: document.getElementById('cam-live-text').textContent
        })`);
        assert.strictEqual(disconnectedState.imgHidden, true);
        assert.strictEqual(disconnectedState.hasSrc, false);
        assert.strictEqual(disconnectedState.pill, 'Camera Offline');

        // 10. Switching away from Live Video back to Mission Control cleans up viewer subscription & stops stream demand
        const camCtrl2Msgs = [];
        const camWs2 = new WebSocket(`ws://127.0.0.1:${apiPort}/camera`, {
            headers: { 'x-camera-token': TEST_CAM_TOKEN, 'x-camera-id': 'MEDICOPTER-01' }
        });
        camWs2.on('message', (raw) => {
            try { camCtrl2Msgs.push(JSON.parse(raw.toString('utf8'))); } catch {}
        });
        await new Promise((resolve, reject) => {
            camWs2.once('open', resolve);
            camWs2.once('error', reject);
        });
        await delay(150);
        assert.ok(camCtrl2Msgs.some((m) => m.type === 'START_STREAM'), 'Reconnected camera must immediately receive START_STREAM for active viewer');
        camWs2.send(JSON.stringify({ type: 'ready', sensor: 'OV2640', psram: true }));
        await delay(100);

        await cdp.eval(`document.querySelector('[data-route="missions"]').click();`);
        await delay(500);
        assert.strictEqual(await cdp.eval(`document.getElementById('page-missions').classList.contains('hidden')`), false);
        assert.strictEqual(await cdp.eval(`document.getElementById('mc-section-operations').classList.contains('hidden')`), false);
        const stAfterLeave = await (await fetch(`${apiBase}/api/cameras/MEDICOPTER-01/status`, {
            headers: { Authorization: `Bearer ${TEST_OP_TOKEN}` }
        })).json();
        assert.strictEqual(stAfterLeave.camera.viewerCount, 0, 'Leaving Live Video must unsubscribe viewer cleanly');
        assert.strictEqual(stAfterLeave.camera.state, 'ready', 'Leaving Live Video returns ready camera to CAMERA ONLINE / READY');
        assert.ok(camCtrl2Msgs.some((m) => m.type === 'STOP_STREAM'), 'Leaving Live Video must send STOP_STREAM to camera');

        // Re-entering Live Video subscribes cleanly with viewerCount === 1 and sends START_STREAM again
        const startCountBefore = camCtrl2Msgs.filter((m) => m.type === 'START_STREAM').length;
        await cdp.eval(`document.querySelector('[data-route="live-video"]').click();`);
        await delay(500);
        const stReenter = await (await fetch(`${apiBase}/api/cameras/MEDICOPTER-01/status`, {
            headers: { Authorization: `Bearer ${TEST_OP_TOKEN}` }
        })).json();
        assert.strictEqual(stReenter.camera.viewerCount, 1, 'Re-entering Live Video must have exactly 1 active subscription');
        assert.strictEqual(camCtrl2Msgs.filter((m) => m.type === 'START_STREAM').length, startCountBefore + 1, 'Re-entering Live Video must resume START_STREAM demand');

        // Scenario 7: Refreshing (#/live-video) while camera is actively streaming recovers LIVE feed cleanly
        camWs2.send(syntheticJpeg);
        await delay(400);
        assert.strictEqual(await cdp.eval(`document.getElementById('cam-live-text').textContent`), 'LIVE');
        const startBeforeReload = camCtrl2Msgs.filter((m) => m.type === 'START_STREAM').length;
        await cdp.send('Page.reload', { ignoreCache: true });
        await delay(900);
        await cdp.eval(`new Promise(r => { const t = setInterval(() => { const el = document.getElementById('page-live-video'); if (el && !el.classList.contains('hidden')) { clearInterval(t); r(); } }, 100); })`);
        for (let i = 0; i < 40; i++) {
            if (camCtrl2Msgs.filter((m) => m.type === 'START_STREAM').length >= startBeforeReload + 1) break;
            await delay(100);
        }
        camWs2.send(syntheticJpeg);
        await delay(500);
        const liveAfterReload = await cdp.eval(`({
            imgHidden: document.getElementById('cam-video-img').classList.contains('hidden'),
            naturalWidth: document.getElementById('cam-video-img').naturalWidth,
            pill: document.getElementById('cam-live-text').textContent
        })`);
        assert.strictEqual(liveAfterReload.imgHidden, false, 'Reloaded Live Video must render video image again');
        assert.strictEqual(liveAfterReload.naturalWidth, 320, 'Reloaded Live Video must display fresh frame');
        assert.strictEqual(liveAfterReload.pill, 'LIVE', 'Reloaded Live Video must return to LIVE state');
        assert.ok(camCtrl2Msgs.filter((m) => m.type === 'START_STREAM').length >= startBeforeReload + 1, 'Reloaded Live Video must re-assert START_STREAM demand');
        camWs2.close();
        await delay(150);

        // Check existing pages open cleanly without errors
        for (const r of ['dashboard', 'gps', 'telemetry', 'hardware', 'history', 'alerts', 'settings']) {
            await cdp.eval(`document.querySelector('[data-route="${r}"]').click();`);
            await delay(120);
            assert.strictEqual(await cdp.eval(`document.documentElement.scrollWidth > window.innerWidth`), false, `Overflow on ${r}`);
        }

        const pageErrors = await cdp.eval(`window.__p7Errors || []`);
        assert.deepStrictEqual(pageErrors, [], `Unexpected page JS errors: ${pageErrors.join('; ')}`);

        console.log('[PASS] Phase 7 Navigation Consolidation & Standalone Live Video Chrome E2E verified');
    } finally {
        if (camWs) { try { camWs.close(); } catch {} }
        await MedicineRequest.deleteMany({});
        await Patient.deleteMany({});
        if (cdp) cdp.close();
        if (chrome) chrome.kill('SIGTERM');
        server.close();
        await app.stop();
        mongod.kill('SIGTERM');
        try { fs.rmSync(dbDir, { recursive: true, force: true }); } catch {}
        try { fs.rmSync(profDir, { recursive: true, force: true }); } catch {}
    }
})();
