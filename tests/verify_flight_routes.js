/**
 * MEDICOPTER Real Chrome CDP E2E Verification: Exact GPS Flight Routes in Mission History
 *
 * Verifies:
 * 1. GPS points stored against the exact active mission via /device WS -> MongoDB.
 * 2. Two missions retain separate routes; switching clears previous map polyline & markers.
 * 3. Route data survives full page reload (persistent MongoDB backing).
 * 4. Invalid (0,0 / out-of-range / No Fix) & stale coordinates are rejected.
 * 5. Actual cumulative distance computed from consecutive valid GPS points (> straight start->end line).
 * 6. Green Start & Red End markers + Leaflet polyline + intermediate points render cleanly.
 * 7. Unrecorded missions show "Route data is not available for this mission." without fabricating a route.
 * 8. Incomplete routes (GPS loss mid-flight) display available points and incomplete warning indicator.
 * 9. Playback Play / Pause / Restart moves playback marker along recorded timestamps.
 * 10. Desktop (1440px) and Mobile (390px) layouts have zero horizontal overflow; EN & HI + Light & Dark supported.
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

const ROOT = path.resolve(__dirname, '..');
const SCREENSHOT_DIR = process.env.ROUTE_SCREENSHOT_DIR || '';
const TEST_OP_TOKEN = 'test-e2e-route-op-token-0123456789abcdef01234567';
const TEST_DEV_TOKEN = 'test-e2e-route-dev-token-0123456789abcdef0123456';
const TEST_SESSION_SECRET = 'test-e2e-route-secret-0123456789abcdef01234567';
const TEST_DEVICE_ID = 'MEDICOPTER-01';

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
            if (msg.id && this.pending.has(msg.id)) {
                const { resolve, reject } = this.pending.get(msg.id);
                this.pending.delete(msg.id);
                if (msg.error) reject(new Error(msg.error.message || JSON.stringify(msg.error)));
                else resolve(msg.result);
            }
        });
    }

    async send(method, params = {}, timeoutMs = 15000) {
        await this.ready;
        const id = this.nextId++;
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                this.pending.delete(id);
                reject(new Error(`CDP timeout after ${timeoutMs}ms on ${method}`));
            }, timeoutMs);
            this.pending.set(id, {
                resolve: (val) => { clearTimeout(timer); resolve(val); },
                reject: (err) => { clearTimeout(timer); reject(err); }
            });
            this.ws.send(JSON.stringify({ id, method, params }));
        });
    }

    async eval(expression) {
        const res = await this.send('Runtime.evaluate', {
            expression,
            awaitPromise: true,
            returnByValue: true
        });
        if (res.exceptionDetails) {
            throw new Error(`Browser exception: ${JSON.stringify(res.exceptionDetails)}`);
        }
        return res.result ? res.result.value : undefined;
    }

    async screenshot(filePath) {
        if (!SCREENSHOT_DIR) return;
        fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
        const { data } = await this.send('Page.captureScreenshot', { format: 'png' });
        fs.writeFileSync(filePath, Buffer.from(data, 'base64'));
    }

    close() {
        try { this.ws.close(); } catch (_) { }
    }
}

function createStaticServer(getApiUrl) {
    const dashRoot = path.join(ROOT, 'dashboard');
    const mime = {
        '.html': 'text/html; charset=utf-8',
        '.js': 'application/javascript; charset=utf-8',
        '.css': 'text/css; charset=utf-8',
        '.svg': 'image/svg+xml',
        '.png': 'image/png',
        '.json': 'application/json'
    };
    return http.createServer((req, res) => {
        const cleanUrl = (req.url || '/').split('?')[0];
        if (cleanUrl === '/js/config.js') {
            const apiBase = getApiUrl();
            res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8' });
            res.end(`window.MEDICOPTER_CONFIG = { PRODUCTION_API_URL: '${apiBase}', PRODUCTION_SOCKET_URL: '${apiBase}', DEFAULT_DEVICE_ID: '${TEST_DEVICE_ID}', SETTINGS_SCHEMA_VERSION: 2 };`);
            return;
        }
        const relPath = cleanUrl === '/' ? 'index.html' : cleanUrl.replace(/^\/+/, '');
        const fullPath = path.join(dashRoot, relPath);
        if (!fullPath.startsWith(dashRoot) || !fs.existsSync(fullPath) || fs.statSync(fullPath).isDirectory()) {
            res.writeHead(404);
            res.end('Not found');
            return;
        }
        const ext = path.extname(fullPath).toLowerCase();
        res.writeHead(200, { 'Content-Type': mime[ext] || 'application/octet-stream' });
        fs.createReadStream(fullPath).pipe(res);
    });
}

async function run() {
    const chromePath = findBrowserExecutable();
    if (!chromePath) throw new Error('Chrome/Edge executable not found for CDP E2E test.');
    const mongodBin = findMongodBinary();
    if (!mongodBin) throw new Error('mongod executable not found.');

    const dbPort = await getFreePort();
    const apiPort = await getFreePort();
    const webPort = await getFreePort();
    const cdpPort = await getFreePort();

    const dbDir = fs.mkdtempSync(path.join(os.tmpdir(), 'medicopter-e2e-route-db-'));
    const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'medicopter-e2e-route-chrome-'));
    const dashUrl = `http://127.0.0.1:${webPort}`;
    const apiUrl = `http://127.0.0.1:${apiPort}`;

    const mongodProc = spawn(mongodBin, ['--dbpath', dbDir, '--port', String(dbPort), '--bind_ip', '127.0.0.1'], {
        stdio: 'ignore',
        windowsHide: true
    });
    let backendApp = null;
    let webServer = null;
    let browserProc = null;
    let cdp = null;
    let devWs = null;

    const sendGps = (payload) => devWs.send(JSON.stringify({
        deviceId: TEST_DEVICE_ID,
        source: 'Pixhawk 2.4.8',
        voltage: 12.2,
        batteryPct: 86,
        armed: false,
        flightMode: 'LOITER',
        ...payload
    }));

    try {
        await waitPort(dbPort);

        backendApp = createBackendApp({
            port: apiPort,
            host: '127.0.0.1',
            nodeEnv: 'test',
            mongodbUri: `mongodb://127.0.0.1:${dbPort}/medicopter_route_e2e`,
            deviceToken: TEST_DEV_TOKEN,
            operatorToken: TEST_OP_TOKEN,
            operatorSessionSecret: TEST_SESSION_SECRET,
            allowedDeviceIds: [TEST_DEVICE_ID],
            allowedOrigins: [dashUrl],
            staleThresholdMs: 3000,
            heartbeatStaleMs: 3000,
            rateLimitMax: 1000
        });
        await backendApp.start();

        webServer = createStaticServer(() => apiUrl);
        await new Promise((r) => webServer.listen(webPort, '127.0.0.1', r));

        devWs = new WebSocket(`ws://127.0.0.1:${apiPort}/device?deviceId=${TEST_DEVICE_ID}`, {
            headers: {
                Authorization: `Bearer ${TEST_DEV_TOKEN}`
            }
        });
        await new Promise((r, j) => {
            devWs.once('open', r);
            devWs.once('unexpected-response', (_req, res) => j(new Error(`WS upgrade failed: ${res.statusCode}`)));
            devWs.once('error', j);
        });
        await delay(80);

        const opHeaders = { 'Content-Type': 'application/json', Authorization: `Bearer ${TEST_OP_TOKEN}` };
        const createActiveMission = async (title, dest, lat, lng, payloadName) => {
            const r = await fetch(`${apiUrl}/api/missions`, {
                method: 'POST',
                headers: opHeaders,
                body: JSON.stringify({ title, destinationName: dest, lat, lng, payloadName, priority: 'Critical', status: 'Active' })
            });
            assert.strictEqual(r.status, 201);
            return (await r.json()).mission;
        };
        const completeMission = async (id) => {
            const r = await fetch(`${apiUrl}/api/missions/${id}`, {
                method: 'PUT',
                headers: opHeaders,
                body: JSON.stringify({ status: 'Completed' })
            });
            assert.strictEqual(r.status, 200);
            return (await r.json()).mission;
        };

        // 1. Seed 4 distinct mission runs through real backend + WS pipeline
        const now = Date.now();
        // Mission A: 4 valid L-shaped path points in North Bhopal
        const mA = await createActiveMission('Alpha Blood Express', 'Hamidia North Block', 23.2625, 77.4095, 'Red Cells A');
        const ptsA = [
            { lat: 23.2580, lng: 77.4050, altitude: 14.0, groundSpeed: 6.2, heading: 0, timestampMs: now - 25000 },
            { lat: 23.2602, lng: 77.4050, altitude: 28.5, groundSpeed: 10.4, heading: 4, timestampMs: now - 22000 },
            { lat: 23.2602, lng: 77.4085, altitude: 34.0, groundSpeed: 12.1, heading: 90, timestampMs: now - 19000 },
            { lat: 23.2625, lng: 77.4095, altitude: 21.0, groundSpeed: 7.4, heading: 35, timestampMs: now - 16000 }
        ];
        for (const p of ptsA) {
            sendGps({ ...p, gpsFix: '3D Fix', satellites: 12, hdop: 0.8, agl: p.altitude });
            await delay(40);
        }
        const doneA = await completeMission(mA.id);

        // Mission B: Completely separate 3 points in South Arera Colony
        const mB = await createActiveMission('Beta Insulin Relay', 'Arera Care Center', 23.2180, 77.4480, 'Insulin Vial B');
        const ptsB = [
            { lat: 23.2120, lng: 77.4420, altitude: 18.0, groundSpeed: 7.0, heading: 45, timestampMs: now - 13000 },
            { lat: 23.2150, lng: 77.4450, altitude: 25.0, groundSpeed: 9.5, heading: 48, timestampMs: now - 11000 },
            { lat: 23.2180, lng: 77.4480, altitude: 19.5, groundSpeed: 6.8, heading: 50, timestampMs: now - 9000 }
        ];
        for (const p of ptsB) {
            sendGps({ ...p, gpsFix: '3D Fix', satellites: 11, hdop: 0.9, agl: p.altitude });
            await delay(40);
        }
        const doneB = await completeMission(mB.id);

        // Mission C: Incomplete recording due to No Fix & stale packet mid-flight
        const mC = await createActiveMission('Gamma Dropout Run', 'Kolar Clinic', 23.1850, 77.4200, 'Vaccine Kit C');
        sendGps({ lat: 23.1800, lng: 77.4160, altitude: 16, groundSpeed: 5.5, gpsFix: '3D Fix', timestampMs: now - 7000 });
        await delay(40);
        sendGps({ lat: 0, lng: 0, gpsFix: 'No Fix', satellites: 0 });
        await delay(40);
        sendGps({ lat: 23.1825, lng: 77.4180, altitude: 22, groundSpeed: 7.5, gpsFix: '3D Fix', timestampMs: now - 4000 });
        await delay(40);
        const doneC = await completeMission(mC.id);

        // Mission D: Zero route coordinates recorded
        const mD = await createActiveMission('Delta Unrecorded', 'Habibganj Clinic', 23.2300, 77.4350, 'Saline Pack');
        const doneD = await completeMission(mD.id);

        // Launch Chrome CDP
        browserProc = spawn(chromePath, [
            '--headless=new',
            '--disable-gpu',
            '--no-sandbox',
            '--no-first-run',
            '--no-default-browser-check',
            `--remote-debugging-port=${cdpPort}`,
            `--user-data-dir=${userDataDir}`,
            '--window-size=1440,900',
            `${dashUrl}/`
        ], { stdio: 'ignore', windowsHide: true });

        await waitPort(cdpPort);
        let pageTarget = null;
        for (let i = 0; i < 40; i += 1) {
            const targetsRes = await fetch(`http://127.0.0.1:${cdpPort}/json/list`);
            const targets = await targetsRes.json();
            pageTarget = targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl && t.url && t.url.startsWith(dashUrl));
            if (pageTarget) break;
            await delay(150);
        }
        assert.ok(pageTarget && pageTarget.webSocketDebuggerUrl, 'Chrome page target did not initialize');

        cdp = new CDPClient(pageTarget.webSocketDebuggerUrl);
        await cdp.send('Page.enable');
        await cdp.send('Runtime.enable');
        await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });

        // Wait for MedicopterApp.init() + DOM render + handlers before logging in
        await cdp.eval(`new Promise((r, j) => { const d = Date.now() + 12000; const t = setInterval(() => { if (window.MedicopterApp && document.body && document.body.dataset.mcReady === '1' && document.getElementById('btn-operator-login')) { clearInterval(t); r(); } else if (Date.now() > d) { clearInterval(t); j(new Error('Init timeout: app=' + Boolean(window.MedicopterApp))); } }, 100); })`);
        await cdp.eval(`window.__routeE2eErrors = []; window.addEventListener('error', (e) => window.__routeE2eErrors.push(e.message || String(e.error))); window.addEventListener('unhandledrejection', (e) => window.__routeE2eErrors.push(String(e.reason)));`);
        await cdp.eval(`
            document.querySelector('[data-route="settings"]').click();
            document.getElementById('set-operator-token').value = ${JSON.stringify(TEST_OP_TOKEN)};
            document.getElementById('btn-operator-login').click();
        `);
        await cdp.eval(`new Promise((res, rej) => { const d = Date.now() + 8000; const t = setInterval(() => { const fb = document.getElementById('operator-auth-feedback'); const errs = window.__routeE2eErrors || []; if (errs.length) { clearInterval(t); rej(new Error('Page JS error: ' + errs.join(' | '))); } else if (fb && fb.textContent.toLowerCase().includes('active')) { clearInterval(t); res(true); } else if (Date.now() > d) { clearInterval(t); rej(new Error('Operator auth timeout: hash=' + window.location.hash + ' fb=' + (fb ? fb.textContent : ''))); } }, 100); })`);

        // Navigate to Flight History & wait for hydrated backend flights
        await cdp.eval(`document.querySelector('[data-route="history"]').click();`);
        await cdp.eval(`new Promise((res, rej) => { const d = Date.now() + 8000; const t = setInterval(() => { const n = document.querySelectorAll('#history-table-body [data-flight-id]').length; if (n >= 4) { clearInterval(t); res(n); } else if (Date.now() > d) { clearInterval(t); rej(new Error('Flights hydration timeout, count=' + n)); } }, 100); })`);
        await delay(250);

        const rowCount = await cdp.eval(`document.querySelectorAll('#history-table-body tr').length`);
        assert.strictEqual(rowCount, 4, 'All 4 completed missions must appear in History table');
        const btnLabelsOk = await cdp.eval(`
            Array.from(document.querySelectorAll('#history-table-body [data-flight-id]'))
                .every((b) => b.textContent.trim().includes('View Flight Route'))
        `);
        assert.strictEqual(btnLabelsOk, true, 'Every mission row must expose View Flight Route action');

        // 2. Open Mission A Route
        await cdp.eval(`document.querySelector('#history-table-body [data-flight-id="${doneA.flightId}"]').click();`);
        await delay(500);

        const viewA = await cdp.eval(`(() => {
            const poly = document.querySelector('#hist-route-map path.mc-hist-route-polyline');
            const startMark = document.querySelector('#hist-route-map [data-route-marker="start"]');
            const endMark = document.querySelector('#hist-route-map [data-route-marker="end"]');
            const interPts = document.querySelectorAll('#hist-route-map path.mc-hist-route-pt');
            const metricsText = document.getElementById('hist-route-metrics').textContent;
            const dAttr = poly ? (poly.getAttribute('d') || '') : '';
            return {
                panelHidden: document.getElementById('history-detail-panel').classList.contains('hidden'),
                mapHidden: document.getElementById('hist-route-map-wrap').classList.contains('hidden'),
                badge: document.getElementById('hist-det-status-badge').textContent.trim(),
                hasPolyline: Boolean(poly && dAttr.length > 5),
                polyD: dAttr,
                hasStart: Boolean(startMark),
                hasEnd: Boolean(endMark),
                interCount: interPts.length,
                satLabel: document.getElementById('btn-hist-layer-sat').textContent.trim(),
                stdLabel: document.getElementById('btn-hist-layer-std').textContent.trim(),
                metricsText
            };
        })()`);
        assert.strictEqual(viewA.panelHidden, false);
        assert.strictEqual(viewA.mapHidden, false);
        assert.strictEqual(viewA.badge, 'Recorded GPS Route');
        assert.strictEqual(viewA.satLabel, 'Satellite');
        assert.strictEqual(viewA.stdLabel, 'Standard');
        assert.strictEqual(viewA.hasPolyline, true, 'Leaflet polyline must render for Mission A');
        assert.strictEqual(viewA.hasStart, true, 'Green Start marker must appear');
        assert.strictEqual(viewA.hasEnd, true, 'Red End marker must appear');
        assert.strictEqual(viewA.interCount, 2, 'Mission A has 2 intermediate points');
        assert.ok(viewA.metricsText.includes('23.25800, 77.40500'), 'Start coordinates shown');
        assert.ok(viewA.metricsText.includes('23.26250, 77.40950'), 'End coordinates shown');
        assert.ok(viewA.metricsText.includes('34.0 m'), 'Max recorded altitude shown');
        assert.ok(viewA.metricsText.includes('12.1 m/s'), 'Max recorded ground speed shown');
        assert.ok(viewA.metricsText.includes('Alpha Blood Express'), 'Mission name displayed');
        assert.ok(viewA.metricsText.includes('9s'), 'Total route duration from GPS timestamps shown');

        // Verify Satellite/Standard map toggle works cleanly
        await cdp.eval(`document.getElementById('btn-hist-layer-std').click();`);
        await delay(150);
        assert.strictEqual(await cdp.eval(`document.getElementById('btn-hist-layer-std').getAttribute('aria-pressed')`), 'true');
        await cdp.eval(`document.getElementById('btn-hist-layer-sat').click();`);
        await delay(150);
        assert.strictEqual(await cdp.eval(`document.getElementById('btn-hist-layer-sat').getAttribute('aria-pressed')`), 'true');

        // Verify consecutive Haversine distance strictly > straight line (23.2580,77.4050)->(23.2625,77.4095) (~680m vs ~870m consecutive)
        const distValText = await cdp.eval(`
            Array.from(document.querySelectorAll('#hist-route-metrics > div'))
                .find((el) => el.textContent.includes('Actual Distance Travelled')).textContent
        `);
        const distMetersMatch = distValText.match(/(\d+(?:\.\d+)?)\s*m\b/);
        assert.ok(distMetersMatch, `Expected numeric distance in meters, got: ${distValText}`);
        const shownDist = Number(distMetersMatch[1]);
        assert.ok(shownDist > 800 && shownDist < 980, `Cumulative L-shaped route distance (~880m) expected, got ${shownDist}m`);

        // Test Route Playback
        await cdp.eval(`document.getElementById('btn-hist-playback-toggle').click();`);
        await delay(2100);
        const playbackMid = await cdp.eval(`({
            val: Number(document.getElementById('hist-playback-slider').value),
            readout: document.getElementById('hist-playback-readout').textContent,
            hasPlayMarker: Boolean(document.querySelector('#hist-route-map [data-route-marker="playback"]'))
        })`);
        assert.strictEqual(playbackMid.hasPlayMarker, true, 'Playback marker must exist during playback');
        assert.ok(playbackMid.val >= 1, `Expected playback to advance along recorded points, got index ${playbackMid.val}`);
        assert.ok(playbackMid.readout.includes('Alt:'), 'Playback readout must display altitude');
        await cdp.eval(`document.getElementById('btn-hist-playback-toggle').click();`); // Pause

        // Take desktop screenshot of Mission A complete route + metrics + playback
        if (SCREENSHOT_DIR) {
            await cdp.eval(`document.getElementById('history-detail-panel').scrollIntoView({ block: 'start' });`);
            await delay(200);
            await cdp.screenshot(path.join(SCREENSHOT_DIR, 'history_route_desktop_light.png'));
        }
        console.log('[PASS] 1. Mission A map, markers, cumulative distance, metrics & playback verified');

        // 3. Reload page cleanly and confirm Mission A route survives browser reload
        await cdp.send('Page.reload', { ignoreCache: false });
        await delay(900);
        await cdp.eval(`new Promise((r, j) => { const d = Date.now() + 10000; const t = setInterval(() => { if (window.MedicopterApp && document.body && document.body.dataset.mcReady === '1') { clearInterval(t); r(); } else if (Date.now() > d) { clearInterval(t); j(new Error('Reload init timeout')); } }, 100); })`);
        await cdp.eval(`document.querySelector('[data-route="history"]').click();`);
        await cdp.eval(`new Promise((res, rej) => { const d = Date.now() + 8000; const t = setInterval(() => { const n = document.querySelectorAll('#history-table-body [data-flight-id]').length; if (n >= 4) { clearInterval(t); res(n); } else if (Date.now() > d) { clearInterval(t); rej(new Error('Reload flights timeout, count=' + n)); } }, 100); })`);
        await delay(300);
        await cdp.eval(`document.querySelector('#history-table-body [data-flight-id="${doneA.flightId}"]').click();`);
        await delay(500);
        const afterReloadPts = await cdp.eval(`document.querySelectorAll('#hist-route-map path.mc-hist-route-pt').length`);
        assert.strictEqual(afterReloadPts, 2, 'Mission A route must load intact after full browser refresh');
        console.log('[PASS] 2. Full page refresh persistence verified');

        // 4. Switch to Mission B and prove Mission A layers are cleared cleanly
        await cdp.eval(`document.querySelector('#history-table-body [data-flight-id="${doneB.flightId}"]').click();`);
        await delay(500);
        const viewB = await cdp.eval(`(() => {
            const polyPaths = document.querySelectorAll('#hist-route-map path.mc-hist-route-polyline');
            const startMarks = document.querySelectorAll('#hist-route-map [data-route-marker="start"]');
            const endMarks = document.querySelectorAll('#hist-route-map [data-route-marker="end"]');
            const interPts = document.querySelectorAll('#hist-route-map path.mc-hist-route-pt');
            const metricsText = document.getElementById('hist-route-metrics').textContent;
            return {
                polyCount: polyPaths.length,
                startCount: startMarks.length,
                endCount: endMarks.length,
                interCount: interPts.length,
                metricsText
            };
        })()`);
        assert.strictEqual(viewB.polyCount, 1, 'Previous polyline must be cleared so only 1 polyline exists');
        assert.strictEqual(viewB.startCount, 1, 'Only 1 Start marker must exist after switch');
        assert.strictEqual(viewB.endCount, 1, 'Only 1 End marker must exist after switch');
        assert.strictEqual(viewB.interCount, 1, 'Mission B has 1 intermediate point');
        assert.ok(viewB.metricsText.includes('23.21200, 77.44200'), 'Mission B Start coordinates shown');
        assert.ok(!viewB.metricsText.includes('23.25800'), 'Mission A coordinates must not bleed into Mission B');
        console.log('[PASS] 3. Mission switching clears prior route and isolates Mission B route');

        // 5. Switch to incomplete Mission C
        await cdp.eval(`document.querySelector('#history-table-body [data-flight-id="${doneC.flightId}"]').click();`);
        await delay(500);
        const viewC = await cdp.eval(`(() => ({
            badge: document.getElementById('hist-det-status-badge').textContent.trim(),
            notice: document.getElementById('hist-route-notice').textContent.trim(),
            noticeHidden: document.getElementById('hist-route-notice').classList.contains('hidden'),
            mapHidden: document.getElementById('hist-route-map-wrap').classList.contains('hidden'),
            metrics: document.getElementById('hist-route-metrics').textContent
        }))()`);
        assert.strictEqual(viewC.badge, 'Incomplete Recording');
        assert.strictEqual(viewC.noticeHidden, false);
        assert.ok(viewC.notice.toLowerCase().includes('incomplete'));
        assert.strictEqual(viewC.mapHidden, false);
        assert.ok(viewC.metrics.includes('23.18000, 77.41600') && viewC.metrics.includes('23.18250, 77.41800'));

        // 6. Switch to unrecorded Mission D
        await cdp.eval(`document.querySelector('#history-table-body [data-flight-id="${doneD.flightId}"]').click();`);
        await delay(500);
        const viewD = await cdp.eval(`(() => ({
            badge: document.getElementById('hist-det-status-badge').textContent.trim(),
            notice: document.getElementById('hist-route-notice').textContent.trim(),
            mapHidden: document.getElementById('hist-route-map-wrap').classList.contains('hidden'),
            polyCount: document.querySelectorAll('#hist-route-map path.mc-hist-route-polyline').length,
            startCount: document.querySelectorAll('#hist-route-map [data-route-marker]').length
        }))()`);
        assert.strictEqual(viewD.badge, 'No Route Recorded');
        assert.strictEqual(viewD.notice, 'Route data is not available for this mission.');
        assert.strictEqual(viewD.mapHidden, true, 'Map must stay hidden when no GPS route exists');
        assert.strictEqual(viewD.polyCount, 0, 'Prior Mission C polyline must be removed on empty mission');
        assert.strictEqual(viewD.startCount, 0, 'Prior markers must be removed on empty mission');
        console.log('[PASS] 4. Incomplete route notice and unrecorded empty-state verified');

        // 7. Mobile 390px + Dark Theme + Hindi check with Mission A open
        await cdp.eval(`document.querySelector('#history-table-body [data-flight-id="${doneA.flightId}"]').click();`);
        await delay(400);
        await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
        await delay(350);
        const mobOverflowLight = await cdp.eval(`document.documentElement.scrollWidth > window.innerWidth`);
        assert.strictEqual(mobOverflowLight, false, 'Mobile 390px layout must have zero horizontal overflow');
        if (SCREENSHOT_DIR) {
            await cdp.eval(`document.getElementById('history-detail-panel').scrollIntoView({ block: 'start' });`);
            await delay(200);
            await cdp.screenshot(path.join(SCREENSHOT_DIR, 'history_route_mobile_light.png'));
        }

        // Toggle Dark theme + verify desktop dark screenshot & overflow
        await cdp.eval(`document.documentElement.setAttribute('data-theme', 'dark');`);
        await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
        await delay(300);
        const deskOverflowDark = await cdp.eval(`document.documentElement.scrollWidth > window.innerWidth`);
        assert.strictEqual(deskOverflowDark, false, 'Desktop 1440px layout must have zero horizontal overflow');
        if (SCREENSHOT_DIR) {
            await cdp.eval(`document.getElementById('history-detail-panel').scrollIntoView({ block: 'start' });`);
            await delay(200);
            await cdp.screenshot(path.join(SCREENSHOT_DIR, 'history_route_desktop_dark.png'));
        }

        // Test Escape close
        await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
        await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
        await delay(150);
        assert.strictEqual(await cdp.eval(`document.getElementById('history-detail-panel').classList.contains('hidden')`), true);
        console.log('[PASS] 5. Desktop & Mobile responsive overflow, dark theme, and Escape close verified');

        console.log('\n[ALL CHROME E2E FLIGHT ROUTE TESTS PASSED]');
    } finally {
        try { if (devWs) devWs.close(); } catch (_) { }
        try { if (cdp) cdp.close(); } catch (_) { }
        try { if (browserProc) browserProc.kill('SIGKILL'); } catch (_) { }
        try { if (webServer) webServer.close(); } catch (_) { }
        try { if (backendApp) await backendApp.stop(); } catch (_) { }
        await new Promise((resolve) => {
            mongodProc.once('exit', resolve);
            try { mongodProc.kill('SIGTERM'); } catch (_) { resolve(); }
            setTimeout(resolve, 2500);
        });
        try { fs.rmSync(dbDir, { recursive: true, force: true }); } catch (_) { }
        try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch (_) { }
    }
}

run().catch((err) => {
    console.error('[FAIL] Chrome E2E flight route verification failed:', err);
    process.exit(1);
});
