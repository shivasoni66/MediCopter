/**
 * MEDICOPTER Quadcopter Map Marker Verification Test
 * Verifies dashboard/assets/images/aeron-actual-quadcopter-map-marker.png,
 * dashboard/assets/css/dashboard.css, and dashboard/js/app.js map marker lifecycle.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const http = require('http');
const assert = require('assert');
const { EventEmitter } = require('events');

const ROOT = path.resolve(__dirname, '..');

function readRepoFile(rel) {
    return fs.readFileSync(path.join(ROOT, rel), 'utf8');
}

function makeFakeElement(id = '', tagName = 'div', listenersMap = null) {
    const events = new EventEmitter();
    const classSet = new Set();
    const el = {
        id,
        tagName: tagName.toUpperCase(),
        textContent: '',
        innerHTML: '',
        value: '',
        checked: false,
        disabled: false,
        title: '',
        className: '',
        style: {},
        dataset: {},
        children: [],
        complete: false,
        naturalWidth: 1024,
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
            if (listenersMap) {
                listenersMap[type] = (listenersMap[type] || 0) + 1;
            }
        },
        removeEventListener(type, fn) {
            events.removeListener(type, fn);
            if (listenersMap && listenersMap[type] > 0) {
                listenersMap[type] -= 1;
            }
        },
        dispatchEvent(type) {
            events.emit(type);
        },
        setAttribute(k, v) { this['attr_' + k] = v; },
        getAttribute(k) { return this['attr_' + k]; },
        querySelectorAll() { return []; },
        querySelector() { return null; }
    };
    return el;
}

(async () => {
    // 1. Asset integrity check (PNG header, RGBA alpha channel & size preservation)
    const assetRel = 'dashboard/assets/images/aeron-actual-quadcopter-map-marker.png';
    const assetAbs = path.join(ROOT, assetRel);
    assert.ok(fs.existsSync(assetAbs), `Expected quadcopter image at ${assetRel}`);
    const assetBuf = fs.readFileSync(assetAbs);
    assert.ok(assetBuf.length > 50000, 'Quadcopter image file should be non-trivial');
    assert.strictEqual(assetBuf[0], 0x89, 'PNG signature byte 0');
    assert.strictEqual(assetBuf[1], 0x50, 'PNG signature byte 1');
    assert.strictEqual(assetBuf[2], 0x4e, 'PNG signature byte 2');
    assert.strictEqual(assetBuf[3], 0x47, 'PNG signature byte 3');
    assert.strictEqual(assetBuf[25], 6, 'PNG IHDR colorType must be 6 (RGBA with alpha transparency)');
    console.log(`[PASS] Asset located: ${assetRel} (${assetBuf.length} bytes, valid transparent RGBA PNG)`);

    // 2. CSS PNG-only spec verification (must have NO circular/badge/shadow/border styles)
    const css = readRepoFile('dashboard/assets/css/dashboard.css');
    assert.ok(css.includes('.drone-marker-icon') && css.includes('background: transparent;') && css.includes('box-shadow: none;'), 'Missing transparent shadow-free .drone-marker-icon rule');
    assert.ok(css.includes('.medicopter-drone-img') && css.includes('object-fit: contain;') && css.includes('max-width: none;'), 'Missing crisp non-distorting .medicopter-drone-img rule');
    assert.ok(css.includes('width: 56px;'), 'Missing desktop PNG width');
    assert.ok(css.includes('@media (max-width: 640px)') && css.includes('width: 44px;'), 'Missing responsive smaller mobile size');
    assert.ok(!css.includes('.medicopter-drone-badge'), 'Old circular .medicopter-drone-badge must be completely removed');
    assert.ok(!css.includes('.medicopter-drone-status-dot'), 'Old status dot badge must be completely removed');
    assert.ok(!css.includes('.medicopter-drone-label'), 'Old dark attached badge label must be completely removed');
    assert.ok(!css.includes('border: 2px solid var(--primary-blue)'), 'Blue circular border must be removed');
    assert.ok(!css.includes('background: #FFFFFF;'), 'White circular background must be removed');
    console.log('[PASS] CSS PNG-only transparent marker spec verified (zero circular/badge/shadow rules remaining)');

    // 3. Index cache-buster & JS syntax check
    const html = readRepoFile('dashboard/index.html');
    assert.ok(html.includes('./assets/css/dashboard.css?v=20261204-1'), 'dashboard.css version query updated');
    assert.ok(html.includes('./js/app.js?v=20261204-1'), 'app.js version query updated');
    assert.ok(html.includes('./js/i18n.js?v=20261204-1'), 'i18n.js script loaded cleanly');
    new Function(readRepoFile('dashboard/js/app.js'));

    // 4. Full MedicopterApp + Leaflet L integration test
    const htmlIds = [...html.matchAll(/id="([^"]+)"/g)].map((m) => m[1]);
    const elems = {};
    for (const id of htmlIds) elems[id] = makeFakeElement(id);
    const navItems = ['dashboard', 'gps', 'telemetry', 'missions', 'hardware', 'history', 'alerts', 'settings'].map((r) => {
        const el = makeFakeElement('', 'button');
        el.dataset.route = r;
        el.querySelector = () => makeFakeElement('', 'span');
        return el;
    });

    const imgListenerCounts = {};
    let createdMap = null;
    let mapLayerAdds = [];
    let mapLayerRemoves = [];
    let markerCreateCount = 0;
    let lastMarker = null;

    function buildMarkerElement(iconObj) {
        const root = makeFakeElement('', 'div');
        const hasImg = iconObj && typeof iconObj.html === 'string' && iconObj.html.includes('medicopter-drone-img');
        const imgEl = hasImg ? makeFakeElement('', 'img', imgListenerCounts) : null;
        root.querySelector = (sel) => (sel === '.medicopter-drone-img' ? imgEl : null);
        root._imgEl = imgEl;
        return root;
    }

    class MockLayer extends EventEmitter {
        constructor(kind, urlOrCoords, opts) {
            super();
            this.kind = kind;
            this.urlOrCoords = urlOrCoords;
            this.opts = opts || {};
        }
        addTo(m) {
            m._layers.add(this);
            return this;
        }
        setLatLngs(pts) {
            this.latLngs = pts;
            return this;
        }
        setLatLng(ll) {
            this.urlOrCoords = ll;
            return this;
        }
        setRadius(r) {
            this.radius = r;
            return this;
        }
        setIcon(ic) {
            this.opts.icon = ic;
            return this;
        }
        setStyle(s) { this.styleOpts = s; return this; }
    }

    global.L = {
        map(id, opts) {
            const layers = new Set();
            createdMap = {
                id,
                opts,
                attributionControl: { setPrefix() {} },
                _layers: layers,
                views: [],
                pans: [],
                flies: [],
                fitBoundsCalls: 0,
                zooms: 0,
                invalidateCalls: 0,
                events: new EventEmitter(),
                on(ev, fn) { this.events.on(ev, fn); return this; },
                hasLayer(l) { return layers.has(l); },
                addLayer(l) { layers.add(l); mapLayerAdds.push(l); return this; },
                removeLayer(l) {
                    layers.delete(l);
                    mapLayerRemoves.push(l);
                    if (l && l.events) l.events.emit('remove');
                    return this;
                },
                setView(c, z) { this.views.push({ c, z }); },
                fitBounds() { this.fitBoundsCalls++; },
                panTo(c, o) { this.pans.push({ c, o }); },
                flyTo(c, z, o) { this.flies.push({ c, z, o }); },
                zoomIn() { this.zooms++; },
                zoomOut() { this.zooms--; },
                invalidateSize() { this.invalidateCalls++; }
            };
            return createdMap;
        },
        tileLayer(url, opts) { return new MockLayer('tile', url, opts); },
        polyline(pts, opts) { return new MockLayer('polyline', pts, opts); },
        circle(c, opts) {
            const cObj = new MockLayer('circle', c, opts);
            cObj.getBounds = () => ({ isValid: () => true, pad: () => cObj });
            return cObj;
        },
        divIcon(cfg) { return { kind: 'divIcon', ...cfg }; },
        marker(latlng, opts) {
            const isDrone = opts && opts.zIndexOffset === 500;
            if (isDrone) markerCreateCount++;
            const events = new EventEmitter();
            let currentIcon = opts && opts.icon;
            let currentEl = buildMarkerElement(currentIcon);
            let setIconCount = 0;
            let setLatLngCount = 0;
            const m = {
                latlng,
                opts,
                events,
                popupHtml: '',
                tooltipText: '',
                get setIconCount() { return setIconCount; },
                get setLatLngCount() { return setLatLngCount; },
                getIcon() { return currentIcon; },
                getElement() { return currentEl; },
                on(ev, fn) { events.on(ev, fn); return this; },
                addTo(mp) {
                    mp._layers.add(this);
                    if (!currentEl) currentEl = buildMarkerElement(currentIcon);
                    return this;
                },
                setLatLng(ll) { this.latlng = ll; setLatLngCount++; return this; },
                setIcon(ic) {
                    currentIcon = ic;
                    currentEl = buildMarkerElement(ic);
                    setIconCount++;
                    return this;
                },
                bindPopup(htmlStr) { this.popupHtml = htmlStr; return this; },
                setPopupContent(htmlStr) { this.popupHtml = htmlStr; return this; },
                bindTooltip(txt, cfg) { this.tooltipText = txt; this.tooltipCfg = cfg; return this; },
                setTooltipContent(txt) { this.tooltipText = txt; return this; }
            };
            if (isDrone) lastMarker = m;
            return m;
        }
    };

    const windowEvents = new EventEmitter();
    let currentHash = '#/dashboard';
    const locationMock = {
        get hash() { return currentHash; },
        set hash(val) {
            if (val !== currentHash) {
                currentHash = val;
                windowEvents.emit('hashchange');
            }
        }
    };
    global.window = {
        location: locationMock,
        innerWidth: 1280,
        confirm: () => true,
        addEventListener(t, fn) { windowEvents.on(t, fn); }
    };
    global.location = locationMock;
    global.confirm = global.window.confirm;
    global.document = {
        getElementById(id) { return elems[id] || null; },
        querySelectorAll(sel) {
            if (sel === '.nav-item') return navItems;
            return [];
        },
        querySelector() { return null; },
        addEventListener() {}
    };
    const store = {};
    global.localStorage = {
        getItem(k) { return Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null; },
        setItem(k, v) { store[k] = String(v); },
        removeItem(k) { delete store[k]; }
    };

    let subscribedCb = null;
    let followDefault = true;
    const baseSettings = {
        droneName: 'MEDICOPTER',
        droneId: 'MEDICOPTER-01',
        apiBaseUrl: 'https://medicopter-backend.onrender.com',
        socketUrl: 'https://medicopter-backend.onrender.com',
        homeName: 'AIIMS Bhopal',
        homeLat: 23.2102,
        homeLng: 77.4561,
        geofenceRadiusM: 500,
        units: 'metric',
        mapDefaultLayer: 'satellite',
        followDroneDefault: followDefault,
        notifyLowBattery: true,
        notifyStale: true,
        refreshMs: 500
    };

    global.window.MedicopterTelemetryService = class {
        getSettings() { return { ...baseSettings }; }
        getLatestTelemetry() { return { settings: this.getSettings(), missions: [], hardwareComponents: [], alerts: [], flightHistory: [], logs: [], trail: [] }; }
        getStages() { return []; }
        getHomeCoords() { return { lat: baseSettings.homeLat, lng: baseSettings.homeLng, name: baseSettings.homeName }; }
        getRouteConfig() { return { home: this.getHomeCoords(), geofenceRadiusM: baseSettings.geofenceRadiusM, target: null, waypoints: [] }; }
        subscribe(cb) { subscribedCb = cb; return () => {}; }
        start() {}
        stop() {}
    };
    global.window.MedicopterUIHelpers = {
        escapeHtml(v) { return String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); },
        downloadFile() {}
    };
    global.window.MedicopterChrome = { toggleSidebar() {}, renderHeaderAndChrome() {} };
    global.window.MedicopterPages = {
        renderDashboardPage() {},
        renderGpsStrip() {},
        renderTelemetryPage() {},
        renderMissionsPage() {},
        renderHardwarePage() {},
        renderHistoryPage() {},
        renderAlertsPage() {},
        syncSettingsForm() {},
        renderSettingsDiagnostics() {}
    };

    (0, eval)(readRepoFile('dashboard/js/app.js'));
    global.window.MedicopterApp.init();

    assert.strictEqual(markerCreateCount, 0, 'No drone marker created before valid GPS arrives');
    assert.strictEqual(elems['dashboard-map-slot'].children[0], elems['shared-map-card'], 'Dashboard owns shared map initially');

    // A) Live GPS telemetry packet #1
    const liveSnap1 = {
        settings: { ...baseSettings },
        missions: [],
        alerts: [],
        hardwareComponents: [],
        flightHistory: [],
        logs: [],
        trail: [[23.2105, 77.4564]],
        isLiveGps: true,
        isStale: false,
        wsStatusLabel: 'OPEN',
        health: { connection: { wsOpen: true } },
        connectionState: 'connected_valid',
        lat: 23.2105,
        lng: 77.4564,
        heading: 172,
        headingCompass: 'S',
        gpsFix: '3D Fix',
        satellites: 12,
        lastKnownCoord: [23.2105, 77.4564]
    };
    subscribedCb(liveSnap1);
    assert.strictEqual(markerCreateCount, 1, 'Drone marker created once');
    assert.ok(lastMarker && createdMap.hasLayer(lastMarker), 'Drone marker attached to shared map');
    let iconHtml = lastMarker.getIcon().html;
    assert.strictEqual(lastMarker.getIcon().shadowUrl, undefined, 'Leaflet marker must have no default shadow');
    assert.ok(iconHtml.includes('src="./assets/images/aeron-actual-quadcopter-map-marker.png"'), 'Must render actual quadcopter image asset');
    assert.ok(iconHtml.includes('class="medicopter-drone-img"'), 'Must render image element directly');
    assert.ok(iconHtml.includes('data-marker-mode="image"'), 'Must be in image mode');
    assert.ok(iconHtml.includes('data-telemetry-status="live"'), 'Must mark live telemetry state');
    assert.ok(iconHtml.includes('transform: translate(-50%, -50%) rotate(172deg)'), 'Must center and rotate the PNG image by heading');
    assert.ok(!iconHtml.includes('medicopter-drone-badge'), 'Must NOT contain circular white/blue wrapper');
    assert.ok(!iconHtml.includes('medicopter-drone-status-dot'), 'Must NOT contain attached status dot');
    assert.ok(!iconHtml.includes('medicopter-drone-label'), 'Must NOT contain attached dark label badge');
    assert.ok(lastMarker.tooltipText.includes('172° (S)'), 'Tooltip must preserve heading');
    assert.ok(lastMarker.popupHtml.includes('172° (S)'), 'Popup must preserve heading');
    assert.strictEqual(imgListenerCounts.error, 1, 'Single image error handler attached');

    // Image load completes cleanly -> removes load/error listeners
    lastMarker.getElement()._imgEl.dispatchEvent('load');
    assert.strictEqual(imgListenerCounts.load, 0, 'Load listener cleaned up after image load');
    assert.strictEqual(imgListenerCounts.error, 0, 'Error listener cleaned up after image load');

    // B) Second live GPS packet (changed coords & heading) -> updates position & heading in-place without duplicate marker or DOM rebuild
    const iconsBeforePacket2 = lastMarker.setIconCount;
    subscribedCb({
        ...liveSnap1,
        lat: 23.2112,
        lng: 77.4571,
        heading: 245,
        headingCompass: 'WSW',
        trail: [[23.2105, 77.4564], [23.2112, 77.4571]],
        lastKnownCoord: [23.2112, 77.4571]
    });
    assert.strictEqual(markerCreateCount, 1, 'Must never create duplicate drone markers');
    assert.deepStrictEqual(lastMarker.latlng, [23.2112, 77.4571], 'Marker coordinates must update live');
    assert.strictEqual(lastMarker.setIconCount, iconsBeforePacket2, 'Must NOT rebuild <img> DOM when status/id unchanged');
    assert.strictEqual(lastMarker.getElement()._imgEl.style.transform, 'translate(-50%, -50%) rotate(245deg)', 'Heading rotation must update live on <img> element');
    assert.strictEqual(createdMap.pans.length, 1, 'Follow mode pans smoothly on GPS movement');
    assert.ok(lastMarker.tooltipText.includes('245° (WSW)'), 'Tooltip heading updates live');
    assert.ok(lastMarker.popupHtml.includes('245° (WSW)'), 'Popup heading updates live');

    // C) Layer switching (Satellite <-> Standard + Attribution + OSM Fallback) & GPS Tracking route switching
    assert.strictEqual(createdMap.opts.attributionControl, true, 'Leaflet attributionControl must be enabled');
    elems['toggle-std'].dispatchEvent('click');
    const addedStd = mapLayerAdds[mapLayerAdds.length - 1];
    assert.ok(addedStd && addedStd.urlOrCoords.includes('rastertiles/voyager'), 'Standard layer must use crisp CARTO Voyager');
    assert.strictEqual(mapLayerRemoves.length, 1, 'Esri Satellite layer removed');
    // Simulate 3 tileerror events on CARTO Voyager -> must auto-switch to OpenStreetMap fallback
    addedStd.emit('tileerror');
    addedStd.emit('tileerror');
    addedStd.emit('tileerror');
    const fallbackOsm = mapLayerAdds[mapLayerAdds.length - 1];
    assert.ok(fallbackOsm && fallbackOsm.urlOrCoords.includes('tile.openstreetmap.org'), 'Standard layer must fall back to OSM on repeated tileerror');
    elems['toggle-sat'].dispatchEvent('click');
    assert.ok(createdMap.hasLayer(lastMarker), 'Drone marker survives layer toggling');

    elems['btn-center-drone'].dispatchEvent('click');
    assert.strictEqual(createdMap.flies.length, 1, 'Center button flies map to drone');

    navItems[1].dispatchEvent('click'); // GPS route
    assert.strictEqual(elems['gps-map-slot'].children[0], elems['shared-map-card'], 'Shared map moves to GPS Tracking page');
    assert.strictEqual(elems['map-viewport'].style.height, '540px', 'GPS map height applied');
    assert.ok(createdMap.hasLayer(lastMarker), 'Same drone marker persists on GPS page');

    // D) Stale telemetry -> Keeps clean PNG only (no attached badge), updates popup/tooltip/attribute
    subscribedCb({
        ...liveSnap1,
        isLiveGps: false,
        isStale: true,
        connectionState: 'stale',
        lastKnownCoord: [23.2112, 77.4571]
    });
    iconHtml = lastMarker.getIcon().html;
    assert.ok(iconHtml.includes('data-telemetry-status="stale"'), 'Stale state must mark telemetry-status="stale"');
    assert.ok(!iconHtml.includes('medicopter-drone-badge') && !iconHtml.includes('medicopter-drone-label'), 'Stale marker must stay PNG-only without attached badge');
    assert.ok(lastMarker.tooltipText.includes('LAST KNOWN POSITION'), 'Tooltip must still indicate LAST KNOWN POSITION');

    // E) Disconnected state -> Keeps clean PNG only, status stale/last-known in tooltip/popup
    subscribedCb({
        ...liveSnap1,
        isLiveGps: false,
        isStale: false,
        wsStatusLabel: 'CLOSED',
        health: { connection: { wsOpen: false } },
        connectionState: 'disconnected',
        lastKnownCoord: [23.2112, 77.4571]
    });
    iconHtml = lastMarker.getIcon().html;
    assert.ok(iconHtml.includes('data-telemetry-status="stale"'), 'Disconnected state must mark telemetry-status="stale"');
    assert.ok(!iconHtml.includes('data-telemetry-status="live"'), 'Disconnected state must never mark live');

    // F) Back to Live GPS -> Image load error triggers fallback arrow cleanly & detaches listeners
    subscribedCb(liveSnap1);
    const activeImg = lastMarker.getElement()._imgEl;
    assert.ok(activeImg, 'Live image element present before error simulation');
    activeImg.dispatchEvent('error');
    const fbHtml = lastMarker.getIcon().html;
    assert.ok(fbHtml.includes('data-marker-mode="fallback-arrow"'), 'Image error must switch to arrow fallback');
    assert.ok(fbHtml.includes('navigation'), 'Fallback must use navigation arrow icon');
    assert.ok(fbHtml.includes('rotate(172deg)'), 'Fallback arrow preserves heading rotation');
    assert.strictEqual(imgListenerCounts.load, 0, 'Error cleanup detaches load listener');
    assert.strictEqual(imgListenerCounts.error, 0, 'Error cleanup detaches error listener');

    // G) Removing marker when no GPS & no lastKnownCoord clears layer and handlers cleanly
    subscribedCb({ ...liveSnap1, isLiveGps: false, lastKnownCoord: null });
    assert.ok(!createdMap.hasLayer(lastMarker), 'Marker removed when no position exists');
    console.log('[PASS] Dashboard/GPS map lifecycle, layers, live/stale/disconnected states & image fallback verified');

    // 5. Verify static root HTTP serving of index, CSS, app.js, and quadcopter PNG
    const staticServer = http.createServer((req, res) => {
        const cleanPath = (req.url || '/').split('?')[0];
        const rel = cleanPath === '/' ? 'index.html' : cleanPath.replace(/^\/+/, '');
        const full = path.resolve(ROOT, 'dashboard', rel);
        if (!full.startsWith(path.resolve(ROOT, 'dashboard')) || !fs.existsSync(full) || fs.statSync(full).isDirectory()) {
            res.writeHead(404);
            return res.end('Not found');
        }
        const ct = full.endsWith('.png') ? 'image/png' : full.endsWith('.jpg') ? 'image/jpeg' : full.endsWith('.css') ? 'text/css' : full.endsWith('.js') ? 'application/javascript' : 'text/html';
        res.writeHead(200, { 'Content-Type': ct });
        fs.createReadStream(full).pipe(res);
    });
    await new Promise((resolve) => staticServer.listen(0, '127.0.0.1', resolve));
    try {
        const port = staticServer.address().port;
        for (const p of ['/index.html', '/assets/css/dashboard.css?v=20261204-1', '/js/i18n.js?v=20261204-1', '/js/app.js?v=20261204-1', '/assets/images/aeron-actual-quadcopter-map-marker.png']) {
            const fetched = await new Promise((resolve, reject) => {
                http.get(`http://127.0.0.1:${port}${p}`, (r) => {
                    const chunks = [];
                    r.on('data', (c) => chunks.push(c));
                    r.on('end', () => resolve({ status: r.statusCode, body: Buffer.concat(chunks) }));
                }).on('error', reject);
            });
            assert.strictEqual(fetched.status, 200, `Expected HTTP 200 for ${p}, got ${fetched.status}`);
            if (p.endsWith('.png')) {
                assert.strictEqual(Buffer.compare(fetched.body, assetBuf), 0, 'Served quadcopter image must match saved asset byte-for-byte');
            }
        }
        console.log(`[PASS] Static frontend root HTTP 200 checks passed on http://127.0.0.1:${port}`);
    } finally {
        await new Promise((resolve) => staticServer.close(resolve));
    }

    // 6. Optional check on localhost:8787 if already running
    const httpRes = await new Promise((resolve) => {
        http.get('http://localhost:8787/assets/images/aeron-actual-quadcopter-map-marker.png', (r) => {
            r.resume();
            resolve({ status: r.statusCode, type: r.headers['content-type'] });
        }).on('error', (e) => resolve({ error: e.message }));
    });
    if (!httpRes.error) {
        assert.strictEqual(httpRes.status, 200, `Expected HTTP 200 on port 8787, got ${httpRes.status}`);
        console.log(`[PASS] HTTP 200 check on http://localhost:8787/assets/images/aeron-actual-quadcopter-map-marker.png (${httpRes.type})`);
    } else {
        console.log('[INFO] Persistent port 8787 server not active; ephemeral dashboard root check passed');
    }

    console.log('\n[ALL DRONE MAP MARKER TESTS PASSED]');
})().catch((err) => {
    console.error(err);
    process.exit(1);
});
