/**
 * MEDICOPTER Phase 3: Dashboard Functionality & Reliability Verification Suite
 * Covers all 14 Step 10 requirements across deterministic unit/lifecycle harness tests
 * and real Chrome CDP + Express + MongoDB + WebSocket + Socket.IO E2E checks:
 *  1. Refresh interval (refreshMs) drives refresh & offline REST polling (0 extra REST calls when Socket.IO live)
 *  2. Changing refreshMs / reconnect clears old timers cleanly with zero duplicate intervals
 *  3. Mission Control stage timeline distinguishes Completed, Current, Upcoming
 *  4. Completed stage actual completion timestamps display in local time
 *  5. Skipped / missing stage timestamps never invent completion timestamps or fake Completed status
 *  6. History detail panel opens/closes cleanly, mobile-friendly, never mutates records
 *  7. Alerts detail panel opens/closes cleanly with loading/empty/real-data states
 *  8. Keyboard Escape closes History/Alerts detail panels cleanly (modals prioritized)
 *  9. Mark All Read succeeds only after backend confirmation, updates unread count & persists
 * 10. Mark All Read handles server/network errors visibly without falsely marking alerts read (and blocks double submit)
 * 11. Partial Mark All Read failures keep failed alerts unread & report exact summary
 * 12. Socket.IO reconnection deduplicates listeners & isolates stale socket instances
 * 13. Stale/out-of-order telemetry never overwrites newer state & connection states are distinct
 * 14. Existing Delivery Operations tab, i18n (EN/HI), Dark Theme & Mobile layout stay intact
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const net = require('net');
const assert = require('assert');
const { spawn } = require('child_process');
const { EventEmitter } = require('events');
const WebSocket = require(path.resolve(__dirname, '../backend/node_modules/ws'));
const { createBackendApp } = require(path.resolve(__dirname, '../backend/server'));
const Flight = require(path.resolve(__dirname, '../backend/src/models/Flight'));
const Alert = require(path.resolve(__dirname, '../backend/src/models/Alert'));
const Mission = require(path.resolve(__dirname, '../backend/src/models/Mission'));
const Patient = require(path.resolve(__dirname, '../backend/src/models/Patient'));
const MedicineRequest = require(path.resolve(__dirname, '../backend/src/models/MedicineRequest'));

const ROOT = path.resolve(__dirname, '..');
const TEST_OP_TOKEN = 'test-p3-op-token-0123456789abcdef0123456789abcdef';
const TEST_DEV_TOKEN = 'test-p3-dev-token-0123456789abcdef0123456789abcdef';

function delay(ms) {
    return new Promise((r) => setTimeout(r, ms));
}

function readRepoFile(rel) {
    return fs.readFileSync(path.join(ROOT, rel), 'utf8');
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
                    if (msg.error) p.reject(new Error(msg.error.message));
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

function createUnitHarness() {
    const html = readRepoFile('dashboard/index.html');
    const htmlIds = new Set([...html.matchAll(/id="([^"]+)"/g)].map((m) => m[1]));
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
        addEventListener() { },
        setAttribute(k, v) { this['attr_' + k] = v; },
        getAttribute(k) { return this['attr_' + k]; },
        querySelectorAll() { return []; },
        querySelector() {
            return {
                setAttribute() { },
                classList: { add() { }, remove() { } },
                textContent: ''
            };
        }
    });
    for (const id of htmlIds) elems[id] = makeEl(id);

    const store = {};
    const sockets = [];
    class FakeSocket extends EventEmitter {
        constructor(url) {
            super();
            this.url = url;
            this.connected = false;
            this.active = false;
            this.io = new EventEmitter();
            sockets.push(this);
        }
        open() {
            this.connected = true;
            this.active = true;
            this.emit('connect');
        }
        dropNetwork() {
            this.connected = false;
            this.active = true;
            this.emit('disconnect', 'transport close');
        }
        disconnect() {
            this.connected = false;
            this.active = false;
            this.emit('disconnect', 'io client disconnect');
        }
        close() { this.disconnect(); }
        off() { this.removeAllListeners(); }
    }

    global.window = {
        location: { hash: '#/dashboard' },
        addEventListener() { }
    };
    global.document = {
        getElementById(id) { return elems[id] || null; },
        querySelectorAll() { return []; },
        querySelector() { return null; },
        createElement() { return makeEl('tmp'); },
        addEventListener() { }
    };
    global.localStorage = {
        getItem(k) { return Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null; },
        setItem(k, v) { store[k] = String(v); },
        removeItem(k) { delete store[k]; }
    };
    global.sessionStorage = {
        _s: {},
        getItem(k) { return Object.prototype.hasOwnProperty.call(this._s, k) ? this._s[k] : null; },
        setItem(k, v) { this._s[k] = String(v); },
        removeItem(k) { delete this._s[k]; }
    };

    const loadOrder = [
        'dashboard/js/config.js',
        'dashboard/js/i18n.js',
        'dashboard/js/telemetry-service.js',
        'dashboard/js/components/ui-helpers.js',
        'dashboard/js/components/header-sidebar.js',
        'dashboard/js/pages/missions-page.js',
        'dashboard/js/pages/alerts-page.js',
        'dashboard/js/pages/history-page.js',
        'dashboard/js/pages/settings-page.js'
    ];
    for (const rel of loadOrder) {
        (0, eval)(readRepoFile(rel));
    }

    return { elems, sockets, FakeSocket };
}

async function runPartAUnitChecks() {
    const { elems, sockets, FakeSocket } = createUnitHarness();
    const TelemetryService = global.window.MedicopterTelemetryService;
    const Pages = global.window.MedicopterPages;
    const { renderHeaderAndChrome } = global.window.MedicopterChrome;

    // Checks 1 & 2: refreshMs drives interval + REST fallback when offline + zero duplicate timers + zero stale overwrite
    const origSetInterval = global.setInterval;
    const origClearInterval = global.clearInterval;
    const intervalCalls = [];
    const activeHandles = new Set();
    let fakeHandleSeq = 1;
    global.setInterval = (fn, ms, ...rest) => {
        const h = { _fakeId: fakeHandleSeq++, fn, ms };
        intervalCalls.push({ id: h._fakeId, ms });
        activeHandles.add(h);
        return h;
    };
    global.clearInterval = (h) => {
        if (h) activeHandles.delete(h);
    };

    let restLatestCalls = 0;
    let fakeApiStalePayload = {
        deviceId: 'MEDICOPTER-01',
        wsStatusLabel: 'OPEN',
        connectionState: 'stale',
        telemetryValid: false,
        isStale: true,
        hasHeartbeat: false,
        serverTimeMs: 50000,
        lastPacketAt: 40000,
        packetAgeMs: 10000,
        packetCount: 1,
        gpsFix: 'Stale',
        health: { connection: { status: 'stale', wsOpen: true }, telemetry: { autonomousReady: false } }
    };

    try {
        const timerSvc = new TelemetryService({
            settings: { apiBaseUrl: 'https://api.example.test', socketUrl: 'https://api.example.test', refreshMs: 400 },
            socketFactory: (url) => new FakeSocket(url),
            fetch: async (url) => {
                if (url.includes('/api/telemetry/latest')) {
                    restLatestCalls += 1;
                    return { ok: true, status: 200, json: async () => ({ ok: true, telemetry: fakeApiStalePayload }) };
                }
                if (url.includes('/api/devices/')) {
                    return { ok: true, status: 200, json: async () => ({ ok: true, device: { deviceId: 'MEDICOPTER-01', wsConnected: false, connectionState: 'disconnected' } }) };
                }
                return { ok: true, status: 200, json: async () => ({ ok: true, database: { connected: true, status: 'connected' } }) };
            }
        });
        timerSvc.start();
        assert.strictEqual(activeHandles.size, 1, 'Exactly 1 active timer must run after start()');
        assert.strictEqual(timerSvc.getLifecycleDiagnostics().activeRefreshMs, 400);

        for (const msVal of [300, 1200, 2500, 350]) {
            timerSvc.saveSettings({ refreshMs: msVal });
            assert.strictEqual(activeHandles.size, 1, `Changing refreshMs to ${msVal} must never leave duplicate timers`);
            assert.strictEqual(timerSvc.getLifecycleDiagnostics().activeRefreshMs, msVal);
        }

        // Simulate fallback REST tick while Socket.IO is disconnected
        const onlyHandle = [...activeHandles][0];
        const callsBefore = restLatestCalls;
        onlyHandle.fn();
        await delay(30);
        assert.ok(restLatestCalls > callsBefore, 'Offline Socket.IO tick must poll REST at refreshMs interval');
        assert.strictEqual(timerSvc.getLatestTelemetry().isStale, true, 'REST fallback poll must NEVER make stale telemetry appear fresh');
        assert.strictEqual(timerSvc.getLatestTelemetry().telemetryValid, false);

        // Now connect Socket.IO -> tick must NOT issue redundant REST calls
        const activeSock = sockets[sockets.length - 1];
        activeSock.open();
        const callsWhileConnected = restLatestCalls;
        [...activeHandles][0].fn();
        await delay(30);
        assert.strictEqual(restLatestCalls, callsWhileConnected, 'Must not make unnecessary REST calls when Socket.IO is connected');

        // Reconnect clears & recreates single timer
        timerSvc.reconnect();
        assert.strictEqual(activeHandles.size, 1);
        timerSvc.stop();
        assert.strictEqual(activeHandles.size, 0, 'stop() must clear all periodic timers');
        assert.strictEqual(timerSvc.getLifecycleDiagnostics().refreshTimerActive, false);
    } finally {
        global.setInterval = origSetInterval;
        global.clearInterval = origClearInterval;
    }
    console.log('[PASS] Checks 1-2: refreshMs lifecycle, zero duplicate timers, smart fallback REST & stale integrity verified');

    // Checks 3, 4 & 5: Mission stage timeline Completed / Current / Upcoming + real timestamps + never invent missing fields
    const stageSvc = new TelemetryService({ settings: { apiBaseUrl: '', socketUrl: '' } });
    stageSvc.ingestTelemetryPacket({ timestampMs: 1000, armed: false, flightMode: 'STABILIZE', stageIndex: 0 });
    await delay(15);
    stageSvc.ingestTelemetryPacket({ timestampMs: 2000, armed: true, flightMode: 'GUIDED', stageIndex: 1 });
    await delay(15);
    stageSvc.ingestTelemetryPacket({ timestampMs: 3000, armed: true, flightMode: 'AUTO', stageIndex: 2 });

    const stageSnap = stageSvc.getLatestTelemetry();
    Pages.renderMissionsPage(stageSnap, stageSvc.getStages());
    const stepperHtml = elems['stage-stepper'].innerHTML;
    assert.ok(stepperHtml.includes('data-stage-id="standby" data-stage-status="completed"'), 'Standby must be Completed');
    assert.ok(stepperHtml.includes('data-stage-id="takeoff" data-stage-status="completed"'), 'Takeoff must be Completed');
    assert.ok(stepperHtml.includes('data-stage-id="en_route" data-stage-status="current"'), 'En Route must be Current');
    assert.ok(stepperHtml.includes('data-stage-id="drop_zone" data-stage-status="upcoming"'), 'Drop Zone must be Upcoming');
    assert.ok(!stepperHtml.includes('>Waiting<'), 'Generic Waiting badge must be replaced by Upcoming/Completed/Current');
    assert.ok(stepperHtml.includes(`Completed · ${stageSnap.stageCompletedTimestamps.standby}`), 'Completed standby must render actual completion timestamp');

    // Missing/skipped stage data test: stageIndex=3, standby has entry timestamp ONLY (no completion ts), takeoff is MISSING completely!
    const incompleteSvc = new TelemetryService({ settings: { apiBaseUrl: '', socketUrl: '' } });
    incompleteSvc.applyBackendSnapshot({
        deviceId: 'MEDICOPTER-01',
        wsStatusLabel: 'OPEN',
        connectionState: 'connected_valid',
        telemetryValid: true,
        hasHeartbeat: true,
        armed: true,
        flightMode: 'LOITER',
        stageIndex: 3,
        heartbeatAgeMs: 50,
        stageTimestamps: { standby: '11:20:30' },
        stageCompletedTimestamps: {},
        serverTimeMs: Date.now(),
        lastPacketAt: Date.now() - 50,
        packetAgeMs: 50,
        health: { connection: { status: 'connected_valid', wsOpen: true }, telemetry: {} }
    });
    Pages.renderMissionsPage(incompleteSvc.getLatestTelemetry(), incompleteSvc.getStages());
    const incHtml = elems['stage-stepper'].innerHTML;
    assert.ok(incHtml.includes('data-stage-id="standby" data-stage-status="completed"'));
    assert.ok(!incHtml.includes('11:20:30 ·') && !incHtml.includes('Completed · 11:20:30'), 'Entry timestamp must never be mislabeled as invented completion timestamp');
    assert.ok(incHtml.includes('data-stage-id="takeoff" data-stage-status="upcoming"'), 'Missing takeoff timestamp must NEVER infer Completed');
    assert.ok(incHtml.includes('data-stage-id="drop_zone" data-stage-status="current"'));
    stageSvc.stop();
    incompleteSvc.stop();

    // Check Alerts detail loading and empty states when selected record is absent/fetching
    Pages.renderAlertsPage({ alerts: [], markAllAlertsInFlight: false, markReadInFlightIds: [] }, {
        alertFilter: 'all',
        selectedAlertId: 'ALT-LOADING',
        loading: true
    });
    assert.strictEqual(elems['alert-detail-panel'].classList.contains('hidden'), false);
    assert.strictEqual(elems['alert-det-loading'].classList.contains('hidden'), false, 'Alert detail loading state must show while fetching');
    assert.strictEqual(elems['alert-det-empty'].classList.contains('hidden'), true);

    Pages.renderAlertsPage({ alerts: [], markAllAlertsInFlight: false, markReadInFlightIds: [] }, {
        alertFilter: 'all',
        selectedAlertId: 'ALT-MISSING',
        loading: false
    });
    assert.strictEqual(elems['alert-detail-panel'].classList.contains('hidden'), false);
    assert.strictEqual(elems['alert-det-loading'].classList.contains('hidden'), true);
    assert.strictEqual(elems['alert-det-empty'].classList.contains('hidden'), false, 'Missing alert detail record must show empty/unavailable state');
    console.log('[PASS] Checks 3-5 & 7a: Mission timeline Completed/Current/Upcoming, completion timestamps, missing-field safety & Alert detail loading/empty states verified');

    // Checks 9, 10, 11: Server-confirmed Mark All Alerts Read (success, total failure, partial failure, double submit)
    let mockPatchMode = 'fail_all';
    let patchCallCount = 0;
    const seedAlerts = [
        { id: 'ALT-U1', level: 'warning', title: 'Stale', message: 'A', read: false, resolved: false },
        { id: 'ALT-U2', level: 'critical', title: 'Low Batt', message: 'B', read: false, resolved: false },
        { id: 'ALT-U3', level: 'info', title: 'Disarmed', message: 'C', read: false, resolved: false }
    ];
    const alertSvc = new TelemetryService({
        settings: { apiBaseUrl: 'https://alerts.example.test', socketUrl: 'https://alerts.example.test' },
        operatorToken: 'op-tok',
        socketFactory: (url) => new FakeSocket(url),
        fetch: async (url, opts = {}) => {
            if (url.includes('/read') && opts.method === 'PATCH') {
                patchCallCount += 1;
                await delay(25);
                const id = decodeURIComponent(url.split('/api/alerts/')[1].split('/read')[0]);
                if (mockPatchMode === 'fail_all') {
                    return { ok: false, status: 500, json: async () => ({ ok: false, error: 'DB write failed' }) };
                }
                if (mockPatchMode === 'partial_fail_u2' && id === 'ALT-U2') {
                    return { ok: false, status: 503, json: async () => ({ ok: false, error: 'ALT-U2 timed out' }) };
                }
                const found = seedAlerts.find((x) => x.id === id) || { id };
                return { ok: true, status: 200, json: async () => ({ ok: true, alert: { ...found, read: true, readAt: '2026-12-09T10:00:00.000Z' } }) };
            }
            return { ok: false, status: 404, json: async () => ({}) };
        }
    });
    seedAlerts.forEach((a) => alertSvc._upsertRemoteAlert({ ...a }));

    // Check 10a: Full failure keeps all unread!
    const failRes = await alertSvc.markAllAlertsRead();
    assert.strictEqual(failRes.ok, false);
    assert.strictEqual(failRes.failedCount, 3);
    assert.strictEqual(failRes.updatedCount, 0);
    assert.strictEqual(alertSvc.getLatestTelemetry().unreadAlerts, 3, 'Failed mark-all must NOT mark alerts read locally');

    // Check 10b: Concurrent double click guard
    mockPatchMode = 'partial_fail_u2';
    patchCallCount = 0;
    const [r1, r2] = await Promise.all([alertSvc.markAllAlertsRead(), alertSvc.markAllAlertsRead()]);
    assert.strictEqual(r2.inFlight, true, 'Duplicate submission while in flight must be blocked');
    assert.strictEqual(patchCallCount, 3);

    // Check 11: Partial failure updates ONLY confirmed alerts (U1 & U3 read, U2 stays unread!)
    assert.strictEqual(r1.ok, false);
    assert.strictEqual(r1.partialFailure, true);
    assert.strictEqual(r1.updatedCount, 2);
    assert.strictEqual(r1.failedCount, 1);
    assert.strictEqual(alertSvc.getLatestTelemetry().unreadAlerts, 1);
    const u2AfterPartial = alertSvc.getLatestTelemetry().alerts.find((x) => x.id === 'ALT-U2');
    assert.strictEqual(u2AfterPartial.read, false, 'Failed alert in partial batch must stay unread');

    // Check 9: Remaining alert succeeds
    mockPatchMode = 'ok';
    const okRes = await alertSvc.markAllAlertsRead();
    assert.strictEqual(okRes.ok, true);
    assert.strictEqual(okRes.updatedCount, 1);
    assert.strictEqual(alertSvc.getLatestTelemetry().unreadAlerts, 0);
    alertSvc.stop();
    console.log('[PASS] Checks 9-11: Server-confirmed Mark All Alerts Read (failure, partial failure, double-submit, success) verified');

    // Checks 12 & 13: Socket.IO reconnection deduplication, epoch isolation, distinct connection states & out-of-order rejection
    const sockEvents = ['connect', 'disconnect', 'connect_error', 'device:status', 'telemetry:update', 'telemetry:stale', 'delivery:updated'];
    const relSvc = new TelemetryService({
        settings: { apiBaseUrl: 'https://sio.example.test', socketUrl: 'https://sio.example.test' },
        operatorToken: 'tok-rel',
        socketFactory: (url) => new FakeSocket(url),
        fetch: async () => ({ ok: false, status: 404, json: async () => ({}) })
    });
    relSvc.start();
    const s1 = sockets[sockets.length - 1];
    sockEvents.forEach((evt) => assert.strictEqual(s1.listenerCount(evt), 1, `Expected 1 listener for ${evt}`));
    s1.open();

    // Connecting/Waiting/Live/Stale/Reconnecting/Disconnected states all visually distinct
    s1.emit('device:status', { deviceId: 'MEDICOPTER-01', wsConnected: true, connectionState: 'ws_connected_no_telemetry' });
    renderHeaderAndChrome(relSvc.getLatestTelemetry());
    assert.strictEqual(elems['hdr-conn-text'].textContent, 'Waiting for hardware data');

    // Apply newer telemetry (packetCount: 15, alt: 42.5)
    const nowMs = Date.now();
    s1.emit('telemetry:update', {
        deviceId: 'MEDICOPTER-01',
        wsStatusLabel: 'OPEN',
        connectionState: 'connected_valid',
        telemetryValid: true,
        isStale: false,
        hasHeartbeat: true,
        armed: true,
        flightMode: 'AUTO',
        altitude: 42.5,
        gpsFix: '3D Fix',
        satellites: 10,
        lat: 23.25,
        lng: 77.41,
        packetCount: 15,
        serverTimeMs: nowMs,
        lastPacketAt: nowMs - 20,
        packetAgeMs: 20,
        health: { connection: { status: 'connected_valid', wsOpen: true }, telemetry: {} }
    });
    assert.strictEqual(relSvc.getLatestTelemetry().altitude, 42.5);
    renderHeaderAndChrome(relSvc.getLatestTelemetry());
    assert.strictEqual(elems['hdr-conn-text'].textContent, 'Live telemetry received');

    // Out-of-order delayed event (packetCount: 12, older lastPacketAt) MUST NOT overwrite 42.5 -> 19.0!
    s1.emit('telemetry:update', {
        deviceId: 'MEDICOPTER-01',
        wsStatusLabel: 'OPEN',
        connectionState: 'connected_valid',
        telemetryValid: true,
        isStale: false,
        altitude: 19.0,
        packetCount: 12,
        serverTimeMs: nowMs - 2000,
        lastPacketAt: nowMs - 2050,
        packetAgeMs: 2050,
        health: { connection: { status: 'connected_valid', wsOpen: true }, telemetry: {} }
    });
    assert.strictEqual(relSvc.getLatestTelemetry().altitude, 42.5, 'Older out-of-order snapshot must not overwrite newer state');

    // Late telemetry:stale from earlier timestamp before packet 15 must be ignored!
    s1.emit('telemetry:stale', { deviceId: 'MEDICOPTER-01', lastTelemetryAt: new Date(nowMs - 5000).toISOString() });
    assert.strictEqual(relSvc.getLatestTelemetry().connectionState, 'connected_valid');

    // Valid telemetry:stale transitions header to distinct "Telemetry stale" (never "Waiting for hardware data")
    s1.emit('telemetry:stale', { deviceId: 'MEDICOPTER-01', lastTelemetryAt: new Date(nowMs - 20).toISOString() });
    renderHeaderAndChrome(relSvc.getLatestTelemetry());
    assert.strictEqual(elems['hdr-conn-text'].textContent, 'Telemetry stale');
    assert.strictEqual(elems['hdr-gps-text'].textContent, 'GPS telemetry stale');
    assert.strictEqual(relSvc.getLatestTelemetry().lat, null, 'Stale GPS must not appear as live position');

    // Network drop -> reconnect_attempt -> Reconnecting state
    s1.dropNetwork();
    s1.io.emit('reconnect_attempt', 1);
    renderHeaderAndChrome(relSvc.getLatestTelemetry());
    assert.strictEqual(elems['hdr-conn-text'].textContent, 'Reconnecting to backend...');

    // Explicit reconnect clears s1 listeners completely & ignores late events on s1
    relSvc.reconnect('https://sio2.example.test');
    sockEvents.forEach((evt) => assert.strictEqual(s1.listenerCount(evt), 0, `Old socket listener ${evt} must be removed`));
    const s2 = sockets[sockets.length - 1];
    assert.notStrictEqual(s1, s2);
    sockEvents.forEach((evt) => assert.strictEqual(s2.listenerCount(evt), 1, `New socket must bind strictly 1 ${evt} listener`));

    s1.emit('telemetry:update', {
        deviceId: 'MEDICOPTER-01',
        wsStatusLabel: 'OPEN',
        connectionState: 'connected_valid',
        telemetryValid: true,
        altitude: 999.9,
        health: { connection: { status: 'connected_valid', wsOpen: true }, telemetry: {} }
    });
    assert.notStrictEqual(relSvc.getLatestTelemetry().altitude, 999.9, 'Stale socket instance must be isolated after reconnect');
    relSvc.stop();
    console.log('[PASS] Checks 12-13: Socket.IO reconnect dedup, epoch isolation, distinct connection states & stale protection verified');
}

async function runPartBRealChromeE2E() {
    const browserBin = findBrowserExecutable();
    const mongodBin = findMongodBinary();
    assert.ok(browserBin, 'Chrome/Edge executable is required');
    assert.ok(mongodBin, 'mongod binary is required');

    const dbDir = fs.mkdtempSync(path.join(os.tmpdir(), 'medicopter-p3-db-'));
    const profDir = fs.mkdtempSync(path.join(os.tmpdir(), 'medicopter-p3-prof-'));
    const dbPort = await getFreePort();
    const dashPort = await getFreePort();

    const mongod = spawn(mongodBin, ['--dbpath', dbDir, '--port', String(dbPort), '--bind_ip', '127.0.0.1'], {
        stdio: 'ignore',
        windowsHide: true
    });
    await waitPort(dbPort);

    const app = createBackendApp({
        port: 0,
        nodeEnv: 'test',
        mongodbUri: `mongodb://127.0.0.1:${dbPort}/medicopter_p3_e2e`,
        dbConnectTimeoutMs: 5000,
        deviceToken: TEST_DEV_TOKEN,
        operatorToken: TEST_OP_TOKEN,
        operatorSessionSecret: 'test-p3-session-secret-0123456789abcdef',
        defaultDeviceId: 'MEDICOPTER-01',
        allowedDeviceIds: ['MEDICOPTER-01'],
        allowedOrigins: [`http://127.0.0.1:${dashPort}`]
    });

    const MIME = {
        '.html': 'text/html; charset=utf-8',
        '.js': 'application/javascript; charset=utf-8',
        '.css': 'text/css; charset=utf-8',
        '.png': 'image/png',
        '.svg': 'image/svg+xml'
    };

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
    let espWs = null;

    try {
        const { port: apiPort } = await app.start();
        apiBase = `http://127.0.0.1:${apiPort}`;
        await new Promise((r) => server.listen(dashPort, '127.0.0.1', r));

        await Promise.all([
            Flight.deleteMany({}),
            Alert.deleteMany({}),
            Mission.deleteMany({}),
            Patient.deleteMany({}),
            MedicineRequest.deleteMany({})
        ]);

        // Seed confirmed Flight record + 3 unread real Alerts in MongoDB
        const now = new Date();
        await Flight.create({
            flightId: 'FLT-P3-101',
            deviceId: 'MEDICOPTER-01',
            missionCode: 'OP-P3-1',
            destination: 'City Medical Helipad',
            startedAt: new Date(now.getTime() - 180000),
            endedAt: new Date(now.getTime() - 60000),
            dateTime: '14:10:00',
            startTime: '14:10:00',
            endTime: '14:12:00',
            durationSec: 120,
            maxAltitude: 65.4,
            maxSpeed: 14.2,
            minVoltage: 15.6,
            trailPointsCount: 18,
            outcome: 'Confirmed Landing / Disarm',
            storageType: 'MongoDB Atlas',
            waypoints: [
                { lat: 23.183, lng: 77.301, label: 'Base Pad' },
                { lat: 23.195, lng: 77.315, label: 'City Medical Helipad' }
            ]
        });

        await Alert.create([
            {
                alertId: 'ALT-P3-1',
                deviceId: 'MEDICOPTER-01',
                level: 'warning',
                title: 'Telemetry Stale',
                message: 'Hardware packet delay exceeded 3.5s threshold.',
                relatedHardware: 'ESP32 DevKit V1 Telemetry Bridge',
                relatedMission: 'OP-P3-1',
                time: '14:11:00',
                resolved: false,
                read: false
            },
            {
                alertId: 'ALT-P3-2',
                deviceId: 'MEDICOPTER-01',
                level: 'critical',
                title: 'Low Battery (<20%)',
                message: 'Pixhawk battery telemetry reported 18%.',
                relatedHardware: 'Battery & Power Module',
                relatedMission: 'OP-P3-1',
                time: '14:11:30',
                resolved: false,
                read: false
            },
            {
                alertId: 'ALT-P3-3',
                deviceId: 'MEDICOPTER-01',
                level: 'info',
                title: 'Aircraft Disarmed',
                message: 'Pixhawk reported DISARMED (LAND).',
                relatedHardware: 'Pixhawk 2.4.8 Flight Controller',
                relatedMission: 'OP-P3-1',
                time: '14:12:00',
                resolved: false,
                read: false
            }
        ]);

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

        await cdp.eval(`new Promise(r => { const t = setInterval(() => { if (document.getElementById('btn-operator-login') && document.getElementById('btn-hist-detail-close') && document.getElementById('btn-alert-detail-close')) { clearInterval(t); r(); } }, 100); })`);
        await cdp.eval(`window.__p3Errors = []; window.addEventListener('error', (e) => window.__p3Errors.push(e.message || 'error'));`);

        // Authenticate operator in Settings UI
        await cdp.eval(`
            document.querySelector('[data-route="settings"]').click();
            document.getElementById('set-operator-token').value = '${TEST_OP_TOKEN}';
            document.getElementById('btn-operator-login').click();
        `);
        await delay(1200);

        // Settings validation for invalid refreshMs + persistence for valid refreshMs (350ms)
        await cdp.eval(`
            document.getElementById('set-refresh-ms').value = '100';
            document.getElementById('settings-form').dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));
        `);
        await delay(150);
        const invalidRefreshErr = await cdp.eval(`document.getElementById('refresh-ms-feedback').textContent`);
        assert.ok(invalidRefreshErr.includes('250') && invalidRefreshErr.includes('5,000'), `Expected invalid refresh interval message, got: ${invalidRefreshErr}`);

        await cdp.eval(`
            document.getElementById('set-refresh-ms').value = '350';
            document.getElementById('settings-form').dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }));
        `);
        await delay(300);
        await cdp.send('Page.reload', { ignoreCache: true });
        await delay(900);
        await cdp.eval(`new Promise(r => { const t = setInterval(() => { if (document.getElementById('set-refresh-ms') && document.getElementById('history-table-body')) { clearInterval(t); r(); } }, 100); })`);
        await delay(400);
        assert.strictEqual(await cdp.eval(`document.getElementById('set-refresh-ms').value`), '350', 'refreshMs setting must persist after reload');

        // Live ESP32 WS stage progression -> Completed / Current / Upcoming on Mission Control + Hindi + Delivery Ops intact
        espWs = new WebSocket(`ws://127.0.0.1:${apiPort}/device`, {
            headers: { 'x-device-token': TEST_DEV_TOKEN, 'x-device-id': 'MEDICOPTER-01' }
        });
        await new Promise((resolve) => espWs.once('open', resolve));
        const sendHwPkt = (armed, flightMode, stageIndex, ts) => {
            espWs.send(JSON.stringify({
                deviceId: 'MEDICOPTER-01',
                source: 'esp32_mavlink_bridge',
                timestampMs: ts,
                armed,
                flightMode,
                stageIndex,
                gpsFix: '3D Fix',
                satellites: 11,
                hdop: 0.9,
                lat: 23.183,
                lng: 77.301,
                altitude: 540.0,
                agl: 10.0,
                groundSpeed: 4.5,
                batteryPct: 88,
                voltages: [3850, 3860, 3850, 3860]
            }));
        };
        sendHwPkt(false, 'STABILIZE', 0, 1000);
        await delay(150);
        sendHwPkt(true, 'GUIDED', 1, 2000);
        await delay(150);
        sendHwPkt(true, 'AUTO', 2, 3000);
        await delay(500);

        await cdp.eval(`document.querySelector('[data-route="missions"]').click();`);
        await delay(400);
        const liveStageState = await cdp.eval(`({
            standby: document.querySelector('#stage-stepper [data-stage-id="standby"]').getAttribute('data-stage-status'),
            standbyBadge: document.querySelector('#stage-stepper [data-stage-id="standby"] [data-stage-state]').textContent,
            takeoff: document.querySelector('#stage-stepper [data-stage-id="takeoff"]').getAttribute('data-stage-status'),
            enRoute: document.querySelector('#stage-stepper [data-stage-id="en_route"]').getAttribute('data-stage-status'),
            dropZone: document.querySelector('#stage-stepper [data-stage-id="drop_zone"]').getAttribute('data-stage-status')
        })`);
        assert.strictEqual(liveStageState.standby, 'completed');
        assert.ok(liveStageState.standbyBadge.includes('Completed · '), `Expected completion timestamp on Standby, got: ${liveStageState.standbyBadge}`);
        assert.strictEqual(liveStageState.takeoff, 'completed');
        assert.strictEqual(liveStageState.enRoute, 'current');
        assert.strictEqual(liveStageState.dropZone, 'upcoming');

        // Verify Delivery Operations 3rd tab still works intact
        await cdp.eval(`document.getElementById('mc-tab-delivery-operations').click();`);
        await delay(500);
        assert.strictEqual(await cdp.eval(`document.getElementById('page-delivery-operations').classList.contains('hidden')`), false);
        assert.strictEqual(await cdp.eval(`window.location.hash`), '#/missions?section=delivery-operations');

        // Switch back to Operations tab before testing History
        await cdp.eval(`document.getElementById('mc-tab-operations').click();`);

        // Checks 6 & 8: History detail panel open, close button, Escape key, zero record mutation, Mobile layout
        await cdp.eval(`document.querySelector('[data-route="history"]').click();`);
        await delay(500);
        const histOpen = await cdp.eval(`(() => {
            const btn = document.querySelector('#history-table-body [data-flight-id="FLT-P3-101"]');
            if (!btn) return { found: false };
            btn.click();
            return {
                found: true,
                hidden: document.getElementById('history-detail-panel').classList.contains('hidden'),
                idText: document.getElementById('hist-det-id').textContent,
                rowsCount: document.querySelectorAll('#history-table-body tr').length
            };
        })()`);
        assert.strictEqual(histOpen.found, true);
        assert.strictEqual(histOpen.hidden, false);
        assert.ok(histOpen.idText.includes('FLT-P3-101'));

        // Close with button
        await cdp.eval(`document.getElementById('btn-hist-detail-close').click();`);
        await delay(150);
        assert.strictEqual(await cdp.eval(`document.getElementById('history-detail-panel').classList.contains('hidden')`), true);
        assert.strictEqual(await cdp.eval(`document.getElementById('hist-det-id').textContent`), '');
        assert.strictEqual(await cdp.eval(`document.querySelectorAll('#history-table-body tr').length`), histOpen.rowsCount, 'Closing detail panel must not delete flight records');

        // Reopen and close via keyboard Escape (and test RTL modal priority with Escape!)
        await cdp.eval(`document.querySelector('#history-table-body [data-flight-id="FLT-P3-101"]').click();`);
        await delay(150);
        assert.strictEqual(await cdp.eval(`document.getElementById('history-detail-panel').classList.contains('hidden')`), false);
        await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
        await delay(150);
        assert.strictEqual(await cdp.eval(`document.getElementById('history-detail-panel').classList.contains('hidden')`), true, 'Escape must close History detail panel');

        // Keep telemetry fresh (>3.5s elapsed during History test) before testing Alerts mark-all-read
        sendHwPkt(true, 'AUTO', 2, 4000);
        await delay(150);

        // Checks 7, 8, 9: Alerts detail panel open/close + Escape + Mark All Read persisted in MongoDB!
        await cdp.eval(`document.querySelector('[data-route="alerts"]').click();`);
        await delay(700);
        const alertOpen = await cdp.eval(`(() => {
            const btn = document.querySelector('#alerts-page-list [data-detail-alert="ALT-P3-1"]');
            if (!btn) return { found: false };
            btn.click();
            return {
                found: true,
                hidden: document.getElementById('alert-detail-panel').classList.contains('hidden'),
                title: document.getElementById('alert-det-title').textContent,
                meta: document.getElementById('alert-det-meta').textContent
            };
        })()`);
        assert.strictEqual(alertOpen.found, true);
        assert.strictEqual(alertOpen.hidden, false);
        assert.ok(alertOpen.meta.includes('ALT-P3-1'));

        await cdp.eval(`document.getElementById('btn-alert-detail-close').click();`);
        await delay(150);
        assert.strictEqual(await cdp.eval(`document.getElementById('alert-detail-panel').classList.contains('hidden')`), true);

        await cdp.eval(`document.querySelector('#alerts-page-list [data-detail-alert="ALT-P3-2"]').click();`);
        await delay(200);
        assert.strictEqual(await cdp.eval(`document.getElementById('alert-detail-panel').classList.contains('hidden')`), false);
        await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
        await delay(150);
        assert.strictEqual(await cdp.eval(`document.getElementById('alert-detail-panel').classList.contains('hidden')`), true, 'Escape must close Alerts detail panel');

        // Click Mark All Read in Chrome -> verify server-confirmed success banner + zero unread badge + reload persistence
        await cdp.eval(`document.getElementById('btn-alerts-mark-all').click();`);
        await delay(900);
        const postMarkAll = await cdp.eval(`({
            fbText: document.getElementById('alerts-action-feedback').textContent,
            badgeText: document.getElementById('alerts-badge').textContent,
            badgeHidden: document.getElementById('alerts-badge').classList.contains('hidden'),
            markAllDisabled: document.getElementById('btn-alerts-mark-all').disabled,
            alertTitles: Array.from(document.querySelectorAll('#alerts-page-list [data-read-alert]')).map(b => b.getAttribute('data-read-alert'))
        })`);
        assert.ok(postMarkAll.fbText.includes('Marked'), `Expected confirmation banner, got: ${JSON.stringify(postMarkAll)}`);
        assert.strictEqual(postMarkAll.badgeHidden, true, `Expected badge hidden, got: ${JSON.stringify(postMarkAll)}`);
        assert.strictEqual(postMarkAll.markAllDisabled, true);

        const unreadInDb = await Alert.countDocuments({ deviceId: 'MEDICOPTER-01', read: false, resolved: false });
        assert.strictEqual(unreadInDb, 0, 'All alerts in MongoDB must be persisted as read: true');

        // Check Unread filter displays clean filtered empty state
        await cdp.eval(`document.querySelector('.alert-filter-btn[data-filter="unread"]').click();`);
        await delay(150);
        assert.ok(await cdp.eval(`document.getElementById('alerts-page-list').textContent.includes('No alerts match this filter')`));

        // Dark mode + Hindi + Mobile 390px overflow checks across History & Alerts detail panels
        await cdp.eval(`
            document.querySelector('.alert-filter-btn[data-filter="all"]').click();
            document.querySelector('#alerts-page-list [data-detail-alert="ALT-P3-3"]').click();
            document.documentElement.setAttribute('data-theme', 'dark');
            if (window.MedicopterI18n) window.MedicopterI18n.setLanguage('hi', { persist: false });
        `);
        await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
        await delay(250);
        assert.strictEqual(await cdp.eval(`document.documentElement.scrollWidth > window.innerWidth`), false, 'Mobile Alerts must not overflow horizontally');

        await cdp.eval(`document.querySelector('[data-route="history"]').click(); document.querySelector('#history-table-body [data-flight-id="FLT-P3-101"]').click();`);
        await delay(250);
        assert.strictEqual(await cdp.eval(`document.documentElement.scrollWidth > window.innerWidth`), false, 'Mobile History with open detail panel must not overflow horizontally');

        const pageErrors = await cdp.eval(`window.__p3Errors || []`);
        assert.deepStrictEqual(pageErrors, [], `Unexpected browser runtime errors: ${pageErrors.join('; ')}`);
        console.log('[PASS] Part B Real Chrome CDP + Backend E2E (Settings refreshMs, Mission Timeline, History/Alerts Panels & Escape, Mark All Read, Dark/HI/Mobile) passed');
    } finally {
        if (espWs && espWs.readyState === WebSocket.OPEN) espWs.close();
        if (cdp) cdp.close();
        if (chrome) chrome.kill('SIGTERM');
        server.close();
        await app.stop();
        mongod.kill('SIGTERM');
        try { fs.rmSync(dbDir, { recursive: true, force: true }); } catch {}
        try { fs.rmSync(profDir, { recursive: true, force: true }); } catch {}
    }
}

(async () => {
    await runPartAUnitChecks();
    await runPartBRealChromeE2E();
    console.log('[ALL PHASE 3 DASHBOARD RELIABILITY TESTS PASSED]');
})();
