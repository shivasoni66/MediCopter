/**
 * MEDICOPTER Geofence Comprehensive Verification Suite
 * Tests Settings validation, Home marker & Leaflet geofence circle lifecycle,
 * duplicate prevention, visibility toggle, Dashboard<->GPS navigation,
 * reload persistence, live inside/outside detection, advisory safety lock,
 * stale/last-known GPS isolation, and real headless Chrome SVG rendering.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const http = require('http');
const net = require('net');
const os = require('os');
const assert = require('assert');
const { EventEmitter } = require('events');
const { spawn } = require('child_process');

const ROOT = path.resolve(__dirname, '..');

function readRepoFile(rel) {
    return fs.readFileSync(path.join(ROOT, rel), 'utf8');
}

function makeFakeElement(id = '', tagName = 'div') {
    const events = new EventEmitter();
    const classSet = new Set();
    let _className = '';
    const el = {
        id,
        tagName: tagName.toUpperCase(),
        textContent: '',
        innerHTML: '',
        value: '',
        checked: false,
        disabled: false,
        title: '',
        get className() { return _className; },
        set className(val) {
            _className = String(val || '');
            classSet.clear();
            _className.split(/\s+/).filter(Boolean).forEach((c) => classSet.add(c));
        },
        style: {},
        dataset: {},
        children: [],
        classList: {
            add(...cls) { cls.forEach((c) => classSet.add(c)); },
            remove(...cls) { cls.forEach((c) => classSet.delete(c)); },
            toggle(c, force) {
                if (force === undefined) classSet.has(c) ? classSet.delete(c) : classSet.add(c);
                else if (force) classSet.add(c);
                else classSet.delete(c);
            },
            contains(c) { return classSet.has(c); }
        },
        appendChild(child) {
            this.children.push(child);
            return child;
        },
        addEventListener(type, fn) {
            events.on(type, fn);
        },
        removeEventListener(type, fn) {
            events.removeListener(type, fn);
        },
        dispatchEvent(type, payload) {
            const evt = {
                type,
                currentTarget: el,
                target: el,
                preventDefault() {},
                ...(payload || {})
            };
            events.emit(type, evt);
        },
        setAttribute(k, v) { this['attr_' + k] = v; },
        getAttribute(k) { return this['attr_' + k]; },
        focus() {},
        querySelectorAll() { return []; },
        querySelector() {
            return {
                setAttribute() {},
                classList: { add() {}, remove() {} },
                textContent: ''
            };
        }
    };
    return el;
}

function bootAppInNodeHarness(sharedStore = {}) {
    const html = readRepoFile('dashboard/index.html');
    const htmlIds = [...html.matchAll(/id="([^"]+)"/g)].map((m) => m[1]);
    const elems = {};
    for (const id of htmlIds) elems[id] = makeFakeElement(id);
    if (elems['set-drone-name']) elems['set-drone-name'].value = 'MEDICOPTER';
    if (elems['set-drone-id']) elems['set-drone-id'].value = 'MEDICOPTER-01';
    if (elems['set-units']) elems['set-units'].value = 'metric';
    if (elems['set-map-layer']) elems['set-map-layer'].value = 'satellite';
    if (elems['set-follow-default']) elems['set-follow-default'].checked = true;
    if (elems['set-refresh-ms']) elems['set-refresh-ms'].value = '500';

    const navItems = ['dashboard', 'gps', 'telemetry', 'missions', 'hardware', 'history', 'alerts', 'settings'].map((r) => {
        const el = makeFakeElement('', 'button');
        el.dataset.route = r;
        el.querySelector = () => makeFakeElement('', 'span');
        return el;
    });

    const stats = {
        circleCreateCount: 0,
        circleRedrawCount: 0,
        homeMarkerCreateCount: 0,
        circlesCreated: [],
        homeMarkersCreated: [],
        fitBoundsCalls: [],
        setViewCalls: [],
        sentCommands: [],
        map: null,
        sockets: []
    };

    class MockLayer extends EventEmitter {
        constructor(kind, latlngOrCoords, opts) {
            super();
            this.kind = kind;
            this.latlng = latlngOrCoords;
            this.opts = { ...(opts || {}) };
            this.radius = opts && typeof opts.radius === 'number' ? opts.radius : null;
            this.tooltip = null;
        }
        addTo(m) { m._layers.add(this); return this; }
        setLatLng(ll) { this.latlng = ll; return this; }
        setLatLngs(pts) { this.latLngs = pts; return this; }
        setRadius(r) { this.radius = r; return this; }
        setStyle(st) { this.opts = { ...this.opts, ...(st || {}) }; return this; }
        redraw() { stats.circleRedrawCount++; return this; }
        getBounds() { return { isValid: () => true, center: this.latlng, radius: this.radius }; }
        bindTooltip(txt) { this.tooltip = txt; return this; }
        getTooltip() { return this.tooltip; }
        setTooltipContent(txt) { this.tooltip = txt; return this; }
        setIcon(ic) { this.opts.icon = ic; return this; }
    }

    global.L = {
        map(id, opts) {
            const layers = new Set();
            stats.map = {
                id,
                opts,
                _layers: layers,
                events: new EventEmitter(),
                on(ev, fn) { this.events.on(ev, fn); return this; },
                hasLayer(l) { return Boolean(l && layers.has(l)); },
                addLayer(l) { layers.add(l); return this; },
                removeLayer(l) { layers.delete(l); return this; },
                setView(c, z) { stats.setViewCalls.push({ c, z }); },
                fitBounds(b, o) { stats.fitBoundsCalls.push({ b, o }); },
                panTo() {},
                flyTo() {},
                zoomIn() {},
                zoomOut() {},
                invalidateSize() {}
            };
            return stats.map;
        },
        tileLayer(url, opts) { return new MockLayer('tile', url, opts); },
        polyline(pts, opts) { return new MockLayer('polyline', pts, opts); },
        circle(c, opts) {
            stats.circleCreateCount++;
            const circle = new MockLayer('circle', c, opts);
            stats.circlesCreated.push(circle);
            return circle;
        },
        divIcon(cfg) { return { kind: 'divIcon', ...cfg }; },
        marker(latlng, opts) {
            const isHome = opts && opts.icon && typeof opts.icon.html === 'string' && opts.icon.html.includes('>H<');
            const m = new MockLayer(isHome ? 'home-marker' : 'marker', latlng, opts);
            if (isHome) {
                stats.homeMarkerCreateCount++;
                stats.homeMarkersCreated.push(m);
            }
            m.getElement = () => null;
            m.bindPopup = () => m;
            m.setPopupContent = () => m;
            return m;
        }
    };

    const windowEvents = new EventEmitter();
    const docEvents = new EventEmitter();
    let currentHash = '#/dashboard';
    const locationMock = {
        get hash() { return currentHash; },
        set hash(v) {
            if (v !== currentHash) {
                currentHash = v;
                windowEvents.emit('hashchange');
            }
        }
    };

    class FakeSocket extends EventEmitter {
        constructor(url) {
            super();
            this.url = url;
            this.connected = true;
            stats.sockets.push(this);
        }
        disconnect() { this.connected = false; }
        close() { this.connected = false; }
        off() { this.removeAllListeners(); }
    }

    global.localStorage = {
        getItem(k) { return Object.prototype.hasOwnProperty.call(sharedStore, k) ? sharedStore[k] : null; },
        setItem(k, v) { sharedStore[k] = String(v); },
        removeItem(k) { delete sharedStore[k]; }
    };

    global.document = {
        getElementById(id) { return elems[id] || null; },
        querySelectorAll(sel) {
            if (sel === '.nav-item') return navItems;
            return [];
        },
        querySelector() { return null; },
        createElement(tag) { return makeFakeElement('', tag); },
        addEventListener(t, fn) { docEvents.on(t, fn); }
    };

    global.window = {
        location: locationMock,
        innerWidth: 1280,
        confirm: () => true,
        localStorage: global.localStorage,
        io(url) { return new FakeSocket(url); },
        addEventListener(t, fn) { windowEvents.on(t, fn); }
    };
    global.location = locationMock;
    global.confirm = global.window.confirm;

    for (const rel of [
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
        'dashboard/js/pages/settings-page.js',
        'dashboard/js/app.js'
    ]) {
        (0, eval)(readRepoFile(rel));
    }

    // Track TelemetryService instances & wrap sendCommand to prove zero flight commands ever emitted
    const instances = [];
    const OrigSvc = global.window.MedicopterTelemetryService;
    global.window.MedicopterTelemetryService = class extends OrigSvc {
        constructor(opts) {
            super({
                ...(opts || {}),
                fetch: async () => ({ ok: false, status: 404, json: async () => ({}) }),
                socketFactory: (url) => new FakeSocket(url)
            });
            const origSend = this.sendCommand.bind(this);
            this.sendCommand = (cmd) => {
                stats.sentCommands.push(cmd);
                return origSend(cmd);
            };
            instances.push(this);
        }
    };

    global.window.MedicopterApp.init();
    const service = instances[0];
    service.stop(); // prevent background timers in deterministic unit checks

    return { elems, navItems, stats, service };
}

function submitSettings(elems, { homeName = '', lat = '', lng = '', radius = '' }) {
    elems['set-home-name'].value = String(homeName);
    elems['set-home-lat'].value = String(lat);
    elems['set-home-lng'].value = String(lng);
    elems['set-geofence-m'].value = String(radius);
    elems['settings-form'].dispatchEvent('submit');
}

async function runUnitAndIntegrationTests() {
    const sharedStore = {};
    const app1 = bootAppInNodeHarness(sharedStore);
    const { elems, navItems, stats, service } = app1;

    // 1. Validation tests (no save when invalid; clear understandable errors)
    submitSettings(elems, { homeName: 'Base', lat: '95', lng: '77.4564', radius: '500' });
    assert.ok(elems['geofence-form-feedback'].textContent.includes('-90 and 90'), 'Reject latitude > 90');
    assert.strictEqual(service.getHomeCoords(), null, 'Invalid lat must not save home');

    submitSettings(elems, { homeName: 'Base', lat: '23.2105', lng: '190', radius: '500' });
    assert.ok(elems['geofence-form-feedback'].textContent.includes('-180 and 180'), 'Reject longitude > 180');

    submitSettings(elems, { homeName: 'Base', lat: '23.2105', lng: '', radius: '500' });
    assert.ok(elems['geofence-form-feedback'].textContent.includes('entered together'), 'Reject lone latitude');

    submitSettings(elems, { homeName: 'Base', lat: '', lng: '77.4564', radius: '500' });
    assert.ok(elems['geofence-form-feedback'].textContent.includes('entered together'), 'Reject lone longitude');

    submitSettings(elems, { homeName: 'Base', lat: '', lng: '', radius: '500' });
    assert.ok(elems['geofence-form-feedback'].textContent.includes('without valid Home'), 'Reject radius without Home');

    submitSettings(elems, { homeName: 'Base', lat: '23.2105', lng: '77.4564', radius: '5' });
    assert.ok(elems['geofence-form-feedback'].textContent.includes('10 and 50,000'), 'Reject radius below 10m');

    submitSettings(elems, { homeName: 'Base', lat: '23.2105', lng: '77.4564', radius: '60000' });
    assert.ok(elems['geofence-form-feedback'].textContent.includes('10 and 50,000'), 'Reject radius above 50,000m');
    assert.strictEqual(stats.circleCreateCount, 0, 'Zero circles created on validation failures');

    // SanitizeSettings directly refuses orphaned geofence radius
    service.saveSettings({ homeLat: null, homeLng: null, geofenceRadiusM: 750 });
    assert.strictEqual(service.getRouteConfig().geofenceRadiusM, null, 'sanitizeSettings must clear radius without valid home');
    console.log('[PASS] Settings form & TelemetryService input validation (all 5 constraints)');

    // 2. Initial circle creation & home marker
    submitSettings(elems, { homeName: 'Anveshna Pad', lat: '23.2105', lng: '77.4564', radius: '500' });
    assert.strictEqual(stats.homeMarkerCreateCount, 1, 'Home marker created once');
    assert.strictEqual(stats.circleCreateCount, 1, 'Geofence circle created once');
    const homeM = stats.homeMarkersCreated[0];
    const geoC = stats.circlesCreated[0];
    assert.ok(stats.map.hasLayer(homeM), 'Home marker added to map');
    assert.ok(stats.map.hasLayer(geoC), 'Geofence circle added to map');
    assert.deepStrictEqual(homeM.latlng, [23.2105, 77.4564]);
    assert.ok(homeM.opts.icon.html.includes('Anveshna Pad'));
    assert.deepStrictEqual(geoC.latlng, [23.2105, 77.4564]);
    assert.strictEqual(geoC.radius, 500);
    console.log('[PASS] Initial Home marker & Geofence circle creation');

    // 3. Updating Home coordinates moves marker & circle without creating duplicates
    submitSettings(elems, { homeName: 'Relocated Pad', lat: '23.2500', lng: '77.5000', radius: '500' });
    assert.strictEqual(stats.homeMarkerCreateCount, 1, 'Home marker updated in place (no duplicate)');
    assert.strictEqual(stats.circleCreateCount, 1, 'Geofence circle moved in place (no duplicate)');
    assert.deepStrictEqual(homeM.latlng, [23.25, 77.5]);
    assert.deepStrictEqual(geoC.latlng, [23.25, 77.5]);
    assert.ok(homeM.opts.icon.html.includes('Relocated Pad'));
    console.log('[PASS] Coordinate updates move Home marker & circle without duplicates');

    // 4. Updating Radius resizes circle accurately without duplicates
    submitSettings(elems, { homeName: 'Relocated Pad', lat: '23.2500', lng: '77.5000', radius: '1200' });
    assert.strictEqual(stats.circleCreateCount, 1, 'Geofence circle resized in place (no duplicate)');
    assert.strictEqual(geoC.radius, 1200);
    console.log('[PASS] Radius update resizes Geofence circle accurately');

    // 5. Visibility toggle hides & shows circle cleanly
    elems['toggle-layer-corridor'].dispatchEvent('click');
    assert.strictEqual(stats.map.hasLayer(geoC), false, 'Geofence button hides circle');
    assert.strictEqual(elems['toggle-layer-corridor'].getAttribute('aria-pressed'), 'false');
    elems['toggle-layer-corridor'].dispatchEvent('click');
    assert.strictEqual(stats.map.hasLayer(geoC), true, 'Geofence button shows circle again');
    assert.strictEqual(elems['toggle-layer-corridor'].getAttribute('aria-pressed'), 'true');
    assert.strictEqual(stats.circleCreateCount, 1, 'Toggle does not recreate circle');
    console.log('[PASS] Geofence visibility toggle verified');

    // 6. Dashboard <-> GPS Tracking page navigation preserves geofence
    navItems[1].dispatchEvent('click'); // GPS page
    assert.strictEqual(elems['gps-map-slot'].children[0], elems['shared-map-card']);
    assert.strictEqual(stats.map.hasLayer(geoC), true, 'Circle stays active on GPS Tracking page');
    assert.strictEqual(stats.map.hasLayer(homeM), true, 'Home marker stays active on GPS Tracking page');
    assert.strictEqual(geoC.radius, 1200);
    navItems[0].dispatchEvent('click'); // Back to Dashboard
    assert.strictEqual(elems['dashboard-map-slot'].children[0], elems['shared-map-card']);
    assert.strictEqual(stats.map.hasLayer(geoC), true, 'Circle stays active returning to Dashboard');
    console.log('[PASS] Page navigation retains Geofence overlay cleanly');

    // 7. Live geofence status: Inside -> Outside -> Inside (plus zero flight commands)
    // Inside (~111m from 23.2500, 77.5000 with 1200m radius)
    assert.strictEqual(service.ingestTelemetryPacket({
        armed: true,
        flightMode: 'LOITER',
        gpsFix: '3D Fix',
        satellites: 11,
        hdop: 1.0,
        lat: 23.2510,
        lng: 77.5000,
        altitude: 30,
        groundSpeed: 4
    }), true);
    let snap = service.getLatestTelemetry();
    assert.strictEqual(snap.geofence.configured, true);
    assert.strictEqual(snap.geofence.status, 'inside');
    assert.strictEqual(snap.geofence.isOutside, false);
    assert.ok(snap.geofence.distanceM >= 100 && snap.geofence.distanceM <= 130, `Unexpected inside dist: ${snap.geofence.distanceM}`);
    assert.strictEqual(snap.distToHomeM, snap.geofence.distanceM);
    assert.ok(elems['map-geofence-status'].textContent.includes('INSIDE'));
    assert.strictEqual(elems['gps-geofence-banner'].className, 'hidden');
    assert.strictEqual(geoC.opts.color, '#2563EB');
    assert.ok(!snap.alerts.some((a) => a.condKey === 'geofence_outside' && !a.resolved));

    // Outside (~2,224m North of 23.2500, 77.5000 with 1200m radius)
    service.ingestTelemetryPacket({
        armed: true,
        flightMode: 'AUTO',
        gpsFix: '3D Fix',
        satellites: 11,
        hdop: 1.0,
        lat: 23.2700,
        lng: 77.5000,
        altitude: 45,
        groundSpeed: 8
    });
    snap = service.getLatestTelemetry();
    assert.strictEqual(snap.geofence.status, 'outside');
    assert.strictEqual(snap.geofence.isOutside, true);
    assert.ok(snap.geofence.distanceM > 2000, `Unexpected outside dist: ${snap.geofence.distanceM}`);
    assert.strictEqual(snap.geofence.excessM, snap.geofence.distanceM - 1200);
    assert.ok(elems['map-geofence-status'].textContent.includes('OUTSIDE'));
    assert.ok(elems['map-status-banner'].textContent.includes('Outside geofence'));
    assert.ok(elems['gps-geofence-banner'].textContent.includes('Advisory'));
    assert.strictEqual(geoC.opts.color, '#DC2626', 'Circle switches to alert red while outside');
    const breachAlert = snap.alerts.find((a) => a.condKey === 'geofence_outside' && !a.resolved);
    assert.ok(breachAlert, 'Advisory geofence breach alert raised');
    assert.ok(breachAlert.message.includes('Advisory') && breachAlert.message.includes('no flight commands'), 'Alert clarifies advisory ground-station scope');
    assert.strictEqual(stats.sentCommands.length, 0, 'Critical safety: geofence must NEVER issue flight commands');

    // Return inside boundary (~222m from Home) -> warning & alert clear
    service.ingestTelemetryPacket({
        armed: true,
        flightMode: 'RTL',
        gpsFix: '3D Fix',
        satellites: 11,
        hdop: 1.0,
        lat: 23.2520,
        lng: 77.5000,
        altitude: 35,
        groundSpeed: 6
    });
    snap = service.getLatestTelemetry();
    assert.strictEqual(snap.geofence.status, 'inside');
    assert.strictEqual(snap.geofence.isOutside, false);
    assert.strictEqual(elems['gps-geofence-banner'].className, 'hidden', 'Outside warning banner clears on return');
    assert.ok(!elems['map-status-banner'].textContent.includes('Outside geofence'), 'Map status warning clears on return');
    assert.strictEqual(geoC.opts.color, '#2563EB', 'Circle color returns to normal blue');
    assert.ok(!snap.alerts.some((a) => a.condKey === 'geofence_outside' && !a.resolved), 'Outside alert resolved on return');
    console.log('[PASS] Live Geofence inside/outside distance, warning & safety verification');

    // 8. Stale telemetry & No-Fix / Last-Known GPS handling
    // Move outside again first
    service.ingestTelemetryPacket({
        armed: true,
        flightMode: 'AUTO',
        gpsFix: '3D Fix',
        satellites: 11,
        hdop: 1.0,
        lat: 23.2750,
        lng: 77.5000,
        altitude: 40,
        groundSpeed: 8
    });
    assert.strictEqual(service.getLatestTelemetry().geofence.status, 'outside');

    // A) GPS-only stale (gpsAgeMs > 5000ms) while telemetry packet arrives -> must NOT report live outside or distance
    service.ingestTelemetryPacket({
        armed: true,
        flightMode: 'LOITER',
        gpsFix: '3D Fix',
        satellites: 10,
        hdop: 1.1,
        lat: 23.2750,
        lng: 77.5000,
        gpsAgeMs: 7000,
        altitude: 40
    });
    snap = service.getLatestTelemetry();
    assert.strictEqual(snap.isLiveGps, false);
    assert.strictEqual(snap.distToHomeM, null, 'Never expose live home distance from stale GPS');
    assert.strictEqual(snap.distToHomeKm, null);
    assert.strictEqual(snap.geofence.distanceM, null);
    assert.strictEqual(snap.geofence.isOutside, false);
    assert.strictEqual(snap.geofence.status, 'unavailable');
    assert.ok(!snap.alerts.some((a) => a.condKey === 'geofence_outside' && !a.resolved), 'Stale GPS resolves active outside warning');
    assert.ok(elems['map-geofence-status'].textContent.includes('GPS Unavailable'));

    // B) Fresh GPS outside again, then No Fix (lastKnownCoord still outside!) -> must NOT use lastKnownCoord
    service.ingestTelemetryPacket({
        armed: true,
        flightMode: 'AUTO',
        gpsFix: '3D Fix',
        satellites: 11,
        hdop: 1.0,
        lat: 23.2750,
        lng: 77.5000
    });
    assert.strictEqual(service.getLatestTelemetry().geofence.status, 'outside');
    service.ingestTelemetryPacket({
        armed: true,
        flightMode: 'ALT_HOLD',
        gpsFix: 'No Fix',
        satellites: 2,
        hdop: 9.9,
        lat: null,
        lng: null
    });
    snap = service.getLatestTelemetry();
    assert.ok(Array.isArray(snap.lastKnownCoord), 'Last known coord retained for map pin only');
    assert.strictEqual(snap.distToHomeM, null, 'Must never compute live home distance from lastKnownCoord');
    assert.strictEqual(snap.geofence.distanceM, null);
    assert.strictEqual(snap.geofence.status, 'unavailable');
    assert.strictEqual(snap.geofence.isOutside, false);

    // C) Packet staleness timeout (_checkStaleNow > 3.5s) -> clears distance & outside alert
    service.ingestTelemetryPacket({
        armed: true,
        flightMode: 'AUTO',
        gpsFix: '3D Fix',
        satellites: 11,
        hdop: 1.0,
        lat: 23.2750,
        lng: 77.5000
    });
    assert.strictEqual(service.getLatestTelemetry().geofence.status, 'outside');
    service.lastPacketAt = Date.now() - 6000;
    service._checkStaleNow();
    snap = service.getLatestTelemetry();
    assert.strictEqual(snap.isStale, true);
    assert.strictEqual(snap.distToHomeM, null);
    assert.strictEqual(snap.geofence.distanceM, null);
    assert.strictEqual(snap.geofence.status, 'unavailable');
    assert.ok(!snap.alerts.some((a) => a.condKey === 'geofence_outside' && !a.resolved));
    console.log('[PASS] Stale GPS & lastKnownCoord isolation verified');

    // 9. Reload persistence (fresh TelemetryService + MedicopterApp from saved localStorage)
    const appReloaded = bootAppInNodeHarness(sharedStore);
    assert.strictEqual(appReloaded.elems['set-home-name'].value, 'Relocated Pad');
    assert.strictEqual(appReloaded.elems['set-home-lat'].value, 23.25);
    assert.strictEqual(appReloaded.elems['set-home-lng'].value, 77.5);
    assert.strictEqual(appReloaded.elems['set-geofence-m'].value, 1200);
    assert.strictEqual(appReloaded.stats.homeMarkerCreateCount, 1);
    assert.strictEqual(appReloaded.stats.circleCreateCount, 1);
    assert.deepStrictEqual(appReloaded.stats.circlesCreated[0].latlng, [23.25, 77.5]);
    assert.strictEqual(appReloaded.stats.circlesCreated[0].radius, 1200);
    console.log('[PASS] Reload persistence restores saved Home & Geofence circle cleanly');

    // 10. Clearing radius (keeps Home) -> removes geofence circle; clearing Home + Radius -> removes Home marker too
    submitSettings(appReloaded.elems, { homeName: 'Relocated Pad', lat: '23.25', lng: '77.5', radius: '' });
    assert.strictEqual(appReloaded.stats.map.hasLayer(appReloaded.stats.homeMarkersCreated[0]), true, 'Home marker preserved when only radius cleared');
    assert.strictEqual(appReloaded.stats.map.hasLayer(appReloaded.stats.circlesCreated[0]), false, 'Circle removed when radius cleared');
    assert.strictEqual(appReloaded.service.getRouteConfig().geofenceRadiusM, null);

    // Re-add radius, then clear everything
    submitSettings(appReloaded.elems, { homeName: 'Relocated Pad', lat: '23.25', lng: '77.5', radius: '800' });
    assert.strictEqual(appReloaded.stats.circleCreateCount, 2, 'New circle created after prior clear');
    assert.strictEqual(appReloaded.stats.map.hasLayer(appReloaded.stats.circlesCreated[1]), true);
    submitSettings(appReloaded.elems, { homeName: '', lat: '', lng: '', radius: '' });
    assert.strictEqual(appReloaded.stats.map.hasLayer(appReloaded.stats.homeMarkersCreated[0]), false, 'Home marker removed when coords cleared');
    assert.strictEqual(appReloaded.stats.map.hasLayer(appReloaded.stats.circlesCreated[1]), false, 'Circle removed when home cleared');
    assert.strictEqual(appReloaded.service.getHomeCoords(), null);
    assert.strictEqual(appReloaded.service.getRouteConfig().geofenceRadiusM, null);
    console.log('[PASS] Partial & full configuration clear verified');
}

// Optional real Chrome/Edge E2E SVG & DOM verification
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

function getFreePort() {
    return new Promise((resolve, reject) => {
        const srv = net.createServer();
        srv.listen(0, '127.0.0.1', () => {
            const port = srv.address().port;
            srv.close(() => resolve(port));
        });
        srv.on('error', reject);
    });
}

function startStaticServer() {
    const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'application/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.json': 'application/json; charset=utf-8' };
    const base = path.join(ROOT, 'dashboard');
    return new Promise((resolve, reject) => {
        const srv = http.createServer((req, res) => {
            const urlPath = decodeURIComponent((req.url || '/').split('?')[0]);
            const rel = urlPath === '/' ? 'index.html' : urlPath.replace(/^\/+/, '');
            const abs = path.normalize(path.join(base, rel));
            if (!abs.startsWith(base) || !fs.existsSync(abs) || fs.statSync(abs).isDirectory()) {
                res.writeHead(404);
                return res.end('Not found');
            }
            res.writeHead(200, { 'Content-Type': MIME[path.extname(abs).toLowerCase()] || 'application/octet-stream' });
            fs.createReadStream(abs).pipe(res);
        });
        srv.listen(0, '127.0.0.1', () => resolve(srv));
        srv.on('error', reject);
    });
}

class CDPClient {
    constructor(wsUrl) {
        this.ws = new WebSocket(wsUrl);
        this.nextId = 1;
        this.pending = new Map();
        this.events = new Map();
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
            } else if (msg.method) {
                for (const fn of (this.events.get(msg.method) || [])) fn(msg.params || {});
            }
        });
    }
    once(method, fn) {
        const wrap = (p) => {
            this.events.set(method, (this.events.get(method) || []).filter((f) => f !== wrap));
            fn(p);
        };
        if (!this.events.has(method)) this.events.set(method, []);
        this.events.get(method).push(wrap);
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
        if (res.exceptionDetails) throw new Error('Page JS Exception: ' + JSON.stringify(res.exceptionDetails));
        return res.result ? res.result.value : undefined;
    }
    close() { try { this.ws.close(); } catch {} }
}

async function waitFor(fn, timeoutMs = 15000, stepMs = 150, label = 'condition') {
    const start = Date.now();
    let last = null;
    while (Date.now() - start < timeoutMs) {
        last = await fn();
        if (last) return last;
        await new Promise((r) => setTimeout(r, stepMs));
    }
    throw new Error(`Timed out waiting for ${label} (last=${JSON.stringify(last)})`);
}

async function runBrowserE2ETest() {
    const exe = findBrowserExecutable();
    if (!exe || typeof WebSocket !== 'function') {
        console.log('[INFO] Chromium/Edge or global WebSocket unavailable; skipping browser E2E step');
        return;
    }
    const server = await startStaticServer();
    const httpPort = server.address().port;
    const cdpPort = await getFreePort();
    const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'medicopter-geofence-cdp-'));
    const proc = spawn(exe, [
        '--headless=new',
        '--disable-gpu',
        '--no-first-run',
        '--no-default-browser-check',
        `--remote-debugging-port=${cdpPort}`,
        `--user-data-dir=${userDataDir}`,
        `http://127.0.0.1:${httpPort}/index.html`
    ], { stdio: 'ignore' });

    let cdp = null;
    try {
        const targets = await waitFor(async () => {
            try {
                const r = await fetch(`http://127.0.0.1:${cdpPort}/json/list`);
                const list = await r.json();
                return list.find((t) => t.type === 'page' && t.webSocketDebuggerUrl) ? list : null;
            } catch {
                return null;
            }
        });
        cdp = new CDPClient(targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl).webSocketDebuggerUrl);
        await cdp.ready;
        const pageErrors = [];
        await cdp.send('Runtime.enable');
        await cdp.send('Page.enable');
        cdp.once('Runtime.exceptionThrown', (p) => pageErrors.push(p));
        await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
        await waitFor(() => cdp.eval(`document.readyState === 'complete' && Boolean(document.getElementById('geofence-form-feedback') && document.querySelector('#dashboard-map-slot #shared-map-card'))`));

        // Go to Settings and test validation messages inside real browser form
        await cdp.eval(`document.querySelector('[data-route="settings"]').click()`);
        await cdp.eval(`(() => {
            document.getElementById('set-home-lat').value = '23.2105';
            document.getElementById('set-home-lng').value = '';
            document.getElementById('set-geofence-m').value = '500';
            document.getElementById('btn-save-settings').click();
        })()`);
        const errHalf = await cdp.eval(`document.getElementById('geofence-form-feedback').textContent`);
        assert.ok(errHalf.includes('entered together'), `Browser validation failed: ${errHalf}`);

        await cdp.eval(`(() => {
            document.getElementById('set-home-lat').value = '';
            document.getElementById('set-home-lng').value = '';
            document.getElementById('set-geofence-m').value = '500';
            document.getElementById('btn-save-settings').click();
        })()`);
        const errNoHome = await cdp.eval(`document.getElementById('geofence-form-feedback').textContent`);
        assert.ok(errNoHome.includes('without valid Home'), `Browser radius-without-home failed: ${errNoHome}`);

        // Save valid Home + Geofence -> verify real Leaflet SVG path & Home marker render cleanly on Dashboard & GPS Tracking
        await cdp.eval(`(() => {
            document.getElementById('set-home-name').value = 'Anveshna Pad';
            document.getElementById('set-home-lat').value = '23.2105';
            document.getElementById('set-home-lng').value = '77.4564';
            document.getElementById('set-geofence-m').value = '500';
            document.getElementById('btn-save-settings').click();
        })()`);

        await cdp.eval(`document.querySelector('[data-route="dashboard"]').click()`);
        const circleSelector = `(() => [...document.querySelectorAll('#leaflet-map svg path.leaflet-interactive')].filter(p => /a\\d/.test(p.getAttribute('d') || '') && p.getAttribute('stroke') !== '#16A34A'))()`;
        const dashCircle = await waitFor(() => cdp.eval(`(() => {
            const paths = ${circleSelector};
            const homeTxt = document.querySelector('#leaflet-map .leaflet-marker-pane')?.innerText || '';
            if (paths.length !== 1 || !homeTxt.includes('Anveshna Pad')) return null;
            const r = paths[0].getBoundingClientRect();
            if (r.width < 20 || r.height < 20) return null;
            return { count: paths.length, width: r.width, height: r.height, homeTxt };
        })()`));
        assert.strictEqual(dashCircle.count, 1);

        // Navigate to GPS Tracking -> confirm circle & visibility toggle -> confirm zero duplicates
        await cdp.eval(`document.querySelector('[data-route="gps"]').click()`);
        const gpsCircle = await waitFor(() => cdp.eval(`(() => {
            const paths = [...document.querySelectorAll('#gps-map-slot svg path.leaflet-interactive')].filter(p => /a\\d/.test(p.getAttribute('d') || '') && p.getAttribute('stroke') !== '#16A34A');
            return paths.length === 1 ? { count: 1 } : null;
        })()`));
        assert.strictEqual(gpsCircle.count, 1);

        await cdp.eval(`document.getElementById('toggle-layer-corridor').click()`);
        const hiddenCount = await cdp.eval(`[...document.querySelectorAll('#gps-map-slot svg path.leaflet-interactive')].filter(p => /a\\d/.test(p.getAttribute('d') || '') && p.getAttribute('stroke') !== '#16A34A').length`);
        assert.strictEqual(hiddenCount, 0, 'Toggle hides real Leaflet SVG circle');
        await cdp.eval(`document.getElementById('toggle-layer-corridor').click()`);
        const restoredCount = await cdp.eval(`[...document.querySelectorAll('#gps-map-slot svg path.leaflet-interactive')].filter(p => /a\\d/.test(p.getAttribute('d') || '') && p.getAttribute('stroke') !== '#16A34A').length`);
        assert.strictEqual(restoredCount, 1, 'Toggle restores single SVG circle');

        // Update radius to 1500m and verify reload persistence in real browser
        await cdp.eval(`document.querySelector('[data-route="settings"]').click()`);
        await cdp.eval(`(() => {
            document.getElementById('set-geofence-m').value = '1500';
            document.getElementById('btn-save-settings').click();
        })()`);

        const loaded = new Promise((resolve) => cdp.once('Page.loadEventFired', resolve));
        await cdp.send('Page.reload', { ignoreCache: true });
        await loaded;
        await waitFor(() => cdp.eval(`document.readyState === 'complete' && Boolean(document.getElementById('set-geofence-m'))`));
        const savedAfterSettingsReload = await cdp.eval(`document.getElementById('set-geofence-m').value`);
        assert.strictEqual(savedAfterSettingsReload, '1500', 'Settings reload must restore saved 1500m radius');

        // Navigate to Dashboard -> verify restored circle & reload on #/dashboard
        await cdp.eval(`document.querySelector('[data-route="dashboard"]').click()`);
        const afterDashNav = await waitFor(() => cdp.eval(`(() => {
            const paths = ${circleSelector};
            const homeTxt = document.querySelector('#leaflet-map .leaflet-marker-pane')?.innerText || '';
            if (paths.length !== 1 || !homeTxt.includes('Anveshna Pad')) return null;
            const r = paths[0].getBoundingClientRect();
            if (r.width < 20 || r.height < 20) return null;
            return { count: paths.length, width: r.width, height: r.height };
        })()`));
        assert.strictEqual(afterDashNav.count, 1);

        const loadedDash = new Promise((resolve) => cdp.once('Page.loadEventFired', resolve));
        await cdp.send('Page.reload', { ignoreCache: true });
        await loadedDash;
        const afterDashReload = await waitFor(() => cdp.eval(`(() => {
            const paths = ${circleSelector};
            const homeTxt = document.querySelector('#leaflet-map .leaflet-marker-pane')?.innerText || '';
            const savedGeo = document.getElementById('set-geofence-m')?.value;
            if (paths.length !== 1 || !homeTxt.includes('Anveshna Pad') || savedGeo !== '1500') return null;
            const r = paths[0].getBoundingClientRect();
            if (r.width < 20 || r.height < 20) return null;
            return { count: paths.length, width: r.width, savedGeo };
        })()`));
        assert.strictEqual(afterDashReload.count, 1);
        assert.ok(afterDashReload.width > 20);

        // Clear Home + Geofence in UI -> verify both overlays disappear
        await cdp.eval(`document.querySelector('[data-route="settings"]').click()`);
        await cdp.eval(`(() => {
            document.getElementById('set-home-name').value = '';
            document.getElementById('set-home-lat').value = '';
            document.getElementById('set-home-lng').value = '';
            document.getElementById('set-geofence-m').value = '';
            document.getElementById('btn-save-settings').click();
        })()`);
        await cdp.eval(`document.querySelector('[data-route="dashboard"]').click()`);
        await new Promise((r) => setTimeout(r, 200));
        const afterClear = await cdp.eval(`({
            paths: ${circleSelector}.length,
            homeTxt: document.querySelector('#leaflet-map .leaflet-marker-pane')?.innerText || ''
        })`);
        assert.strictEqual(afterClear.paths, 0, 'Cleared geofence leaves zero SVG circles');
        assert.ok(!afterClear.homeTxt.includes('Anveshna Pad'), 'Cleared Home removes marker');
        assert.strictEqual(pageErrors.length, 0, `Browser JS errors: ${JSON.stringify(pageErrors)}`);

        console.log('[PASS] Real Chrome E2E Leaflet SVG geofence rendering, navigation, reload & clear verified');
    } finally {
        if (cdp) cdp.close();
        try { proc.kill(); } catch {}
        if (server.closeAllConnections) server.closeAllConnections();
        server.close();
        try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch {}
    }
}

(async () => {
    await runUnitAndIntegrationTests();
    await runBrowserE2ETest();
    console.log('\n[ALL GEOFENCE TESTS PASSED]');
})().catch((err) => {
    console.error(err);
    process.exit(1);
});
