/**
 * MEDICOPTER Automated Verification Suite
 * Covers: Empty states, Tests A–I, and Section 7 Telemetry Accuracy Matrix:
 * - Valid scalar & BATTERY_STATUS.voltages[] (UINT16_MAX skipped)
 * - Missing / UINT16_MAX / invalid low-voltage (0.1V) readings & overwrite protection
 * - Independent Battery % vs Voltage & timestamps
 * - Poor GPS quality (3D Fix, 5 sats, HDOP 3.65) vs Improved GPS quality
 * - Stale GPS data & LAST KNOWN POSITION
 * - Different altitude source timestamps + Dashboard/GPS MSL parity
 * - 16-point compass mapping (160° -> SSE, etc.)
 * - Disarmed ALT_HOLD -> Grounded / Disarmed
 * - Legacy "Hardware Mode Connecting" auto-resolution
 * - RC & ESC Unavailable until verified
 */
'use strict';

const fs = require('fs');
const path = require('path');
const http = require('http');
const assert = require('assert');
const fixtures = require('./fixtures/hardware-packets');

const ROOT = path.resolve(__dirname, '..');

function readRepoFile(rel) {
    return fs.readFileSync(path.join(ROOT, rel), 'utf8');
}

function walkJs(dir) {
    let out = [];
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) out = out.concat(walkJs(p));
        else if (p.endsWith('.js')) out.push(p);
    }
    return out;
}

const html = readRepoFile('dashboard/index.html');
const htmlIds = new Set([...html.matchAll(/id="([^"]+)"/g)].map((m) => m[1]));
const jsFiles = walkJs(path.join(ROOT, 'dashboard/js'));

let syntaxOk = 0;
const usedIds = new Set();
for (const f of jsFiles) {
    const code = fs.readFileSync(f, 'utf8');
    new Function(code);
    syntaxOk++;
    for (const m of code.matchAll(/getElementById\(['"]([^'"]+)['"]\)/g)) usedIds.add(m[1]);
}

const inlineScripts = html.match(/<script>([\s\S]*?)<\/script>/g) || [];
let inlineOk = 0;
for (const tag of inlineScripts) {
    const body = tag.replace(/^<script>|<\/script>$/g, '');
    if (body.trim()) {
        new Function(body);
        inlineOk++;
        for (const m of body.matchAll(/getElementById\(['"]([^'"]+)['"]\)/g)) usedIds.add(m[1]);
    }
}

const missingIds = [...usedIds].filter((id) => !htmlIds.has(id) && !id.endsWith('-cur') && !id.endsWith('-svg'));
assert.strictEqual(missingIds.length, 0, `Missing DOM IDs: ${missingIds.join(', ')}`);
console.log(`[PASS] Syntax & DOM check: ${syntaxOk} JS files, ${inlineOk} inline scripts, ${usedIds.size} IDs, 0 missing`);

function createHarness() {
    const elems = {};
    const makeEl = (id) => ({
        id,
        textContent: '',
        innerHTML: '',
        value: '',
        checked: false,
        disabled: false,
        title: '',
        className: '',
        style: {},
        dataset: {},
        classList: {
            _set: new Set(),
            add(...c) { c.forEach((x) => this._set.add(x)); },
            remove(...c) { c.forEach((x) => this._set.delete(x)); },
            toggle(c, force) {
                if (force === undefined) this._set.has(c) ? this._set.delete(c) : this._set.add(c);
                else if (force) this._set.add(c);
                else this._set.delete(c);
            },
            contains(c) { return this._set.has(c); }
        },
        addEventListener() {},
        setAttribute(k, v) { this['attr_' + k] = v; },
        getAttribute(k) { return this['attr_' + k]; },
        querySelectorAll() { return []; },
        querySelector() {
            return {
                setAttribute() {},
                classList: { add() {}, remove() {} },
                textContent: ''
            };
        }
    });
    for (const id of htmlIds) elems[id] = makeEl(id);

    const store = {};
    const wsInstances = [];
    class FakeWebSocket {
        constructor(url) {
            this.url = url;
            this.readyState = 0;
            wsInstances.push(this);
        }
        open() {
            this.readyState = 1;
            if (typeof this.onopen === 'function') this.onopen();
        }
        receive(obj) {
            if (typeof this.onmessage === 'function') {
                this.onmessage({ data: typeof obj === 'string' ? obj : JSON.stringify(obj) });
            }
        }
        close() {
            this.readyState = 3;
            if (typeof this.onclose === 'function') this.onclose();
        }
        send() {}
    }
    FakeWebSocket.CONNECTING = 0;
    FakeWebSocket.OPEN = 1;
    FakeWebSocket.CLOSED = 3;

    const intervals = [];
    global.setInterval = (fn) => {
        intervals.push(fn);
        return intervals.length;
    };
    global.clearInterval = () => {};
    global.setTimeout = () => 1;
    global.clearTimeout = () => {};
    global.window = {
        location: { hash: '#/dashboard' },
        addEventListener() {}
    };
    global.document = {
        getElementById(id) { return elems[id] || null; },
        querySelectorAll() { return []; },
        querySelector() { return null; },
        createElement() { return makeEl('tmp'); },
        addEventListener() {}
    };
    global.localStorage = {
        getItem(k) { return Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null; },
        setItem(k, v) { store[k] = String(v); },
        removeItem(k) { delete store[k]; }
    };
    global.WebSocket = FakeWebSocket;

    const loadOrder = [
        'dashboard/js/telemetry-service.js',
        'dashboard/js/components/ui-helpers.js',
        'dashboard/js/components/header-sidebar.js',
        'dashboard/js/pages/dashboard-page.js',
        'dashboard/js/pages/gps-page.js',
        'dashboard/js/pages/telemetry-page.js',
        'dashboard/js/pages/missions-page.js',
        'dashboard/js/pages/hardware-page.js',
        'dashboard/js/pages/history-page.js',
        'dashboard/js/pages/alerts-page.js',
        'dashboard/js/pages/settings-page.js'
    ];
    for (const rel of loadOrder) {
        (0, eval)(readRepoFile(rel));
    }

    const svc = new global.window.MedicopterTelemetryService();
    const { renderHeaderAndChrome } = global.window.MedicopterChrome;
    const Pages = global.window.MedicopterPages;

    function renderAllPages(snap) {
        renderHeaderAndChrome(snap);
        Pages.renderDashboardPage(snap);
        Pages.renderGpsStrip(snap);
        Pages.renderTelemetryPage(snap);
        Pages.renderMissionsPage(snap, svc.getStages());
        Pages.renderHardwarePage(snap);
        Pages.renderHistoryPage(snap, { historyFilter: 'all', historySearch: '', selectedFlightId: null });
        Pages.renderAlertsPage(snap, { alertFilter: 'all', selectedAlertId: null });
        Pages.syncSettingsForm(svc.getSettings());
        Pages.renderSettingsDiagnostics(snap);
    }

    return { svc, elems, wsInstances, renderAllPages };
}

(async () => {
    const h = createHarness();
    const { svc, elems, wsInstances, renderAllPages } = h;

    // TEST A & I: Disconnected / Empty State
    svc.start();
    let snap = svc.getLatestTelemetry();
    renderAllPages(snap);
    assert.strictEqual(elems['hdr-conn-text'].textContent, 'DISCONNECTED');
    assert.strictEqual(elems['dash-stage'].textContent, 'Disconnected');
    assert.strictEqual(elems['dash-batt-pct'].textContent, 'N/A');
    assert.ok(elems['mis-list-container'].innerHTML.includes('No missions available.'));
    assert.ok(elems['history-table-body'].innerHTML.includes('No flight records.'));
    assert.ok(elems['alerts-page-list'].innerHTML.includes('No active alerts.'));
    console.log('[PASS] TEST A & I: Disconnected & empty states across all 8 pages verified');

    // TEST B + Legacy "Hardware Mode Connecting" auto-resolution check
    svc.saveSettings({ wsEndpoint: 'ws://192.0.2.50:8765/' });
    // Inject a legacy "Hardware Mode Connecting" alert to verify automatic resolution when healthy
    svc._raiseConditionAlert('esp32_connecting', 'info', 'Hardware Mode Connecting', 'Legacy connecting alert.', 'ESP32');
    const ws1 = wsInstances[wsInstances.length - 1];
    ws1.open();
    ws1.receive(fixtures.esp32WaitingForPixhawk);
    snap = svc.getLatestTelemetry();
    renderAllPages(snap);
    const legacyResolved = snap.alerts.find((a) => a.title === 'Hardware Mode Connecting');
    assert.strictEqual(legacyResolved.resolved, true, 'Hardware Mode Connecting must resolve on WS open');
    assert.strictEqual(snap.unreadAlerts, 0, 'Resolved historical connecting alert must not count as unread/active');
    assert.ok(elems['alerts-page-list'].innerHTML.includes('Resolved / Historical'));
    assert.strictEqual(snap.hardwareComponents.find((c) => c.id === 'rc').status, 'Unavailable');
    assert.strictEqual(snap.hardwareComponents.find((c) => c.id === 'esc').status, 'Unavailable');
    console.log('[PASS] TEST B & Alert Resolution: Legacy Connecting alert resolved & RC/ESC Unavailable verified');

    // Observed Live Bench Packet: DISARMED ALT_HOLD, 99% + 0.1V invalid voltage, 5 sats HDOP 3.65, 160° heading, diff alt timestamps
    ws1.receive(fixtures.observedBenchPoorGpsInvalidBatt);
    snap = svc.getLatestTelemetry();
    renderAllPages(snap);

    assert.strictEqual(snap.flightMode, 'ALT_HOLD');
    assert.strictEqual(snap.armed, false);
    assert.strictEqual(snap.flightStageLabel, 'Grounded / Disarmed', 'DISARMED ALT_HOLD must show Grounded / Disarmed');
    assert.strictEqual(elems['dash-stage'].textContent, 'Grounded / Disarmed');
    assert.strictEqual(snap.heading, 160);
    assert.strictEqual(snap.headingCompass, 'SSE', '160 deg must map to SSE');
    assert.strictEqual(elems['gps-val-hdg'].textContent, '160°');
    assert.strictEqual(elems['gps-val-compass'].textContent, 'Bearing SSE');

    // Battery % vs Invalid Low-Voltage Reading (0.1V)
    assert.strictEqual(snap.batteryPct, 99);
    assert.strictEqual(snap.voltage, null);
    assert.strictEqual(snap.voltageStatus, 'invalid');
    assert.strictEqual(elems['dash-batt-pct'].textContent, '99%');
    assert.ok(elems['dash-batt-volt'].textContent.includes('Invalid Reading'), '0.1V must show Invalid Reading');
    assert.ok(elems['tel-batt-volt'].textContent.includes('Invalid Reading'));
    assert.strictEqual(snap.hardwareComponents.find((c) => c.id === 'battery').status, 'Unavailable');
    assert.strictEqual(snap.health.telemetry.batteryReady, false);

    // GPS Quality: 3D Fix with 5 sats & HDOP 3.65 => Poor Quality & autonomous blocked!
    assert.strictEqual(snap.gpsQuality.qualityLevel, 'poor');
    assert.strictEqual(snap.gpsQuality.autonomousReady, false);
    assert.ok(elems['gps-val-quality'].textContent.includes('Poor Quality'));
    assert.ok(elems['gps-quality-banner'].textContent.includes('Poor GPS position quality'));
    assert.strictEqual(elems['dash-alt'].textContent, elems['gps-val-alt'].textContent, 'Dashboard & GPS MSL must match');
    assert.strictEqual(elems['dash-alt'].textContent, elems['tel-msl'].textContent, 'Dashboard & Telemetry MSL must match');
    assert.ok(elems['tel-alt-sources'].textContent.includes('GLOBAL_POSITION_INT.alt: 532.1 m'));
    assert.ok(elems['tel-alt-sources'].textContent.includes('VFR_HUD.alt: 530.4 m'));
    assert.notStrictEqual(snap.altitudeSources.globalPosTimeStr, 'N/A');
    assert.ok(!elems['dash-alt-source'].textContent.includes('Barometric'), 'Never mislabel EKF/GPS MSL as Barometric');
    console.log('[PASS] Live Bench Audit Matrix: 0.1V invalid w/ 99%, Poor GPS (5 sats/3.65), Alt parity, Grounded/Disarmed, 160° SSE');

    // BATTERY_STATUS.voltages[] (4 cells + UINT16_MAX skipped = 15.40V) & Improved GPS Quality (11 sats, HDOP 0.95)
    ws1.receive(fixtures.validBattCellsAndImprovedGps);
    snap = svc.getLatestTelemetry();
    renderAllPages(snap);

    assert.strictEqual(snap.voltage, 15.4);
    assert.strictEqual(snap.voltageStatus, 'valid');
    assert.strictEqual(snap.voltageSource, 'BATTERY_STATUS.voltages[]');
    assert.strictEqual(snap.gpsQuality.qualityLevel, 'good');
    assert.strictEqual(snap.gpsQuality.autonomousReady, true);
    assert.strictEqual(snap.health.telemetry.autonomousReady, true);
    assert.strictEqual(snap.alerts.find((a) => a.condKey === 'poor_gps_quality').resolved, true);
    console.log('[PASS] BATTERY_STATUS.voltages[] (UINT16_MAX skipped = 15.4V) + Improved GPS -> Ready');

    // Do NOT overwrite active valid 15.40V with UINT16_MAX (65.535V) or 0.1V packet!
    ws1.receive(fixtures.uint16MaxAndLowVoltageAttack);
    snap = svc.getLatestTelemetry();
    assert.strictEqual(snap.voltage, 15.4, 'UINT16_MAX packet must not overwrite valid voltage');

    ws1.receive(fixtures.implausibleLowVoltageAfterValid);
    snap = svc.getLatestTelemetry();
    assert.strictEqual(snap.voltage, 15.4, 'Implausible 0.1V packet must not overwrite active valid voltage');
    console.log('[PASS] Overwrite protection: UINT16_MAX & 0.1V frames do not clobber valid 15.4V');

    // Simulate aged voltage (>5s) followed by unavailable voltage + valid 99% battery percentage
    svc.lastBattVoltAt = Date.now() - 6000;
    ws1.receive(fixtures.validPctUnavailableVoltage);
    snap = svc.getLatestTelemetry();
    renderAllPages(snap);
    assert.strictEqual(snap.voltage, null);
    assert.strictEqual(snap.voltageStatus, 'unavailable');
    assert.strictEqual(snap.batteryPct, 99);
    assert.strictEqual(elems['dash-batt-volt'].textContent, 'Voltage N/A');
    assert.strictEqual(elems['tel-batt-volt'].textContent, 'N/A');
    console.log('[PASS] Valid battery % (99%) renders independently when voltage is missing/UINT16_MAX (N/A)');

    // Test compass 8+ cardinal & intercardinal bearings directly
    for (const [deg, exp] of [[0, 'N'], [45, 'NE'], [90, 'E'], [135, 'SE'], [160, 'SSE'], [180, 'S'], [225, 'SW'], [270, 'W'], [315, 'NW'], [360, 'N']]) {
        ws1.receive({ source: 'esp32_mavlink_bridge', timestampMs: 27000 + deg, heading: deg });
        assert.strictEqual(svc.getLatestTelemetry().headingCompass, exp, `${deg}° failed`);
    }
    console.log('[PASS] Compass mapping verified across 10 bearings including 160° -> SSE');

    // Test E: Takeoff -> Disarm Flight Session + Partial/Null (Test F) + Stale/Reconnect (Test G & H)
    ws1.receive(fixtures.validBatteryAndTakeoff);
    snap = svc.getLatestTelemetry();
    assert.strictEqual(snap.hardwareComponents.find((c) => c.id === 'rc').status, 'Connected');
    assert.strictEqual(snap.hardwareComponents.find((c) => c.id === 'esc').status, 'Connected');

    ws1.receive(fixtures.confirmedLandingDisarmed);
    snap = svc.getLatestTelemetry();
    assert.strictEqual(snap.flightHistory.length, 1);

    ws1.receive(fixtures.partialAndNoisyPacket);
    snap = svc.getLatestTelemetry();
    renderAllPages(snap);
    assert.strictEqual(elems['tel-mode'].textContent, 'ALT_HOLD · Takeoff');
    assert.strictEqual(elems['gps-val-lat'].textContent, 'N/A');
    assert.ok(elems['map-lat'].textContent.includes('LAST KNOWN POSITION'));

    const beforeInvalid = snap.packetCount;
    ws1.receive(fixtures.invalidOutOfRangePacket);
    assert.strictEqual(svc.getLatestTelemetry().packetCount, beforeInvalid);

    // Stale (>3.5s) -> Disconnect -> Restore
    svc.lastPacketAt = Date.now() - 4200;
    svc.lastHeartbeatAt = Date.now() - 6000;
    svc._checkStaleNow(Date.now());
    snap = svc.getLatestTelemetry();
    renderAllPages(snap);
    assert.strictEqual(elems['hdr-conn-text'].textContent, 'STALE DATA');
    assert.strictEqual(snap.gpsFix, 'Stale');

    ws1.close();
    assert.strictEqual(svc.getLatestTelemetry().wsStatusLabel, 'CLOSED');
    svc._startHardware();
    const ws2 = wsInstances[wsInstances.length - 1];
    ws2.open();
    ws2.receive(fixtures.validBattCellsAndImprovedGps);
    assert.strictEqual(svc.getLatestTelemetry().wsStatusLabel, 'OPEN');
    assert.strictEqual(svc.sendCommand('START_MISSION').ok, false);
    console.log('[PASS] Takeoff->Disarm history, Partial nulls, Stale/Disconnect/Reconnect & Safety Lock');

    // HTTP 200 checks
    const assetPaths = [
        '/',
        '/index.html',
        ...[...html.matchAll(/(?:href|src)="([^"]+)"/g)]
            .map((m) => m[1])
            .filter((u) => !u.startsWith('http'))
            .map((u) => '/' + u.replace(/^\.\//, '').replace(/^\//, ''))
    ];
    let httpOk = 0;
    for (const p of assetPaths) {
        const res = await new Promise((resolve) => {
            http.get('http://localhost:8787' + p, (r) => { r.resume(); resolve({ p, s: r.statusCode }); })
                .on('error', (e) => resolve({ p, s: e.message }));
        });
        assert.strictEqual(res.s, 200, `Asset ${p} failed: ${res.s}`);
        httpOk++;
    }
    console.log(`[PASS] HTTP 200 asset checks: ${httpOk}/${assetPaths.length} OK`);
})();
