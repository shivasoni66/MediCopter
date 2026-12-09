'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const assert = require('assert');
const { spawn } = require('child_process');
const WebSocket = require('ws');
const { createBackendApp } = require('../server');
const Mission = require('../src/models/Mission');
const Flight = require('../src/models/Flight');
const {
    haversineMeters,
    computeRouteDistanceMeters,
    buildRoutePoint,
    shouldSkipDuplicateRoutePoint,
    summarizeRoutePoints
} = require('../src/utils/flight-route');

const TEST_DEVICE_TOKEN = 'test-route-device-token-0123456789abcdef0123456789';
const TEST_OPERATOR_TOKEN = 'test-route-operator-token-0123456789abcdef012345';
const TEST_OP_SESSION_SECRET = 'test-route-session-secret-0123456789abcdef01234';
const TEST_DEVICE_ID = 'MEDICOPTER-01';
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
    return candidates.find((c) => c === 'mongod' || fs.existsSync(c)) || null;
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
        return { uri: process.env.TEST_MONGODB_URI, stop: async () => { } };
    }
    const bin = findMongodBinary();
    if (!bin) throw new Error('mongod binary not found and TEST_MONGODB_URI not set');
    const port = await getFreePort();
    const dbDir = fs.mkdtempSync(path.join(os.tmpdir(), 'medicopter-route-db-'));
    const proc = spawn(bin, ['--dbpath', dbDir, '--port', String(port), '--bind_ip', '127.0.0.1'], {
        stdio: 'ignore',
        windowsHide: true
    });
    try {
        await waitForPortOpen(port);
    } catch (err) {
        try { proc.kill('SIGKILL'); } catch (_) { }
        throw err;
    }
    return {
        uri: `mongodb://127.0.0.1:${port}/medicopter_route_test`,
        stop: async () => {
            await new Promise((resolve) => {
                proc.once('exit', resolve);
                try { proc.kill('SIGTERM'); } catch (_) { resolve(); }
                setTimeout(resolve, 2500);
            });
            try { fs.rmSync(dbDir, { recursive: true, force: true }); } catch (_) { }
        }
    };
}

async function connectDeviceWs(port) {
    return new Promise((resolve, reject) => {
        const ws = new WebSocket(`ws://127.0.0.1:${port}/device?deviceId=${TEST_DEVICE_ID}`, {
            headers: {
                Authorization: `Bearer ${TEST_DEVICE_TOKEN}`
            }
        });
        ws.once('open', () => resolve(ws));
        ws.once('unexpected-response', (_req, res) => {
            reject(new Error(`Unexpected server response: ${res.statusCode}`));
        });
        ws.once('error', reject);
    });
}

function sendPacket(ws, payload) {
    ws.send(JSON.stringify({
        deviceId: TEST_DEVICE_ID,
        source: 'Pixhawk 2.4.8',
        voltage: 12.1,
        batteryPct: 82,
        armed: false,
        flightMode: 'LOITER',
        ...payload
    }));
}

async function run() {
    // 1. Pure unit tests for validation, deduplication, cumulative Haversine, incomplete detection
    assert.strictEqual(buildRoutePoint({ lat: 0, lng: 0, gpsFix: '3D Fix', isLiveGps: true }), null, 'Must reject Null Island (0,0)');
    assert.strictEqual(buildRoutePoint({ lat: 95, lng: 77, gpsFix: '3D Fix', isLiveGps: true }), null, 'Must reject out-of-range lat');
    assert.strictEqual(buildRoutePoint({ lat: 23.25, lng: 77.41, gpsFix: 'No Fix', isLiveGps: true }), null, 'Must reject No Fix');
    assert.strictEqual(buildRoutePoint({ lat: 23.25, lng: 77.41, gpsFix: '3D Fix', isLiveGps: true, isStale: true }), null, 'Must reject stale point');
    assert.strictEqual(buildRoutePoint({ lat: 23.25, lng: 77.41, gpsFix: '3D Fix', isLiveGps: true, isGpsStale: true }), null, 'Must reject GPS-stale point');

    const baseTs = Date.now() - 10000;
    const u0 = buildRoutePoint({ lat: 23.2500, lng: 77.4100, altitude: 15, groundSpeed: 6, heading: 90, gpsFix: '3D Fix', isLiveGps: true, timestampMs: baseTs });
    const uDup = buildRoutePoint({ lat: 23.2500001, lng: 77.4100001, altitude: 15.1, groundSpeed: 6, heading: 90, gpsFix: '3D Fix', isLiveGps: true, timestampMs: baseTs + 500 });
    assert.strictEqual(shouldSkipDuplicateRoutePoint(u0, uDup), true, 'Near-identical stationary duplicate must be skipped');

    const u1 = buildRoutePoint({ lat: 23.2510, lng: 77.4100, altitude: 28, groundSpeed: 10, heading: 0, gpsFix: '3D Fix', isLiveGps: true, timestampMs: baseTs + 2000 });
    const u2 = buildRoutePoint({ lat: 23.2510, lng: 77.4120, altitude: 32, groundSpeed: 12, heading: 90, gpsFix: '3D Fix', isLiveGps: true, timestampMs: baseTs + 4000 });
    assert.strictEqual(shouldSkipDuplicateRoutePoint(u0, u1), false);
    const segDist = computeRouteDistanceMeters([u0, u1, u2]);
    const expectedSeg = Number((haversineMeters(u0.lat, u0.lng, u1.lat, u1.lng) + haversineMeters(u1.lat, u1.lng, u2.lat, u2.lng)).toFixed(2));
    const straightLine = haversineMeters(u0.lat, u0.lng, u2.lat, u2.lng);
    assert.strictEqual(segDist, expectedSeg, 'Route distance must sum consecutive Haversine segments');
    assert.ok(segDist > straightLine + 40, 'Consecutive L-path distance must exceed straight start->end line');

    assert.strictEqual(summarizeRoutePoints([]).routeStatus, 'none');
    assert.strictEqual(summarizeRoutePoints([u0]).routeStatus, 'incomplete');
    assert.strictEqual(summarizeRoutePoints([u0, u1], { hadGpsGap: true }).routeStatus, 'incomplete');
    assert.strictEqual(summarizeRoutePoints([u0, u1, u2], { hadGpsGap: false }).routeStatus, 'complete');
    console.log('[PASS] 1. Route point validation, dedup, cumulative Haversine & status summary unit checks');

    // 2. End-to-end backend + MongoDB integration
    const mongo = await startEphemeralMongod();
    let app1 = null;
    let app2 = null;
    let ws1 = null;
    let ws2 = null;

    const makeBackend = async (port) => createBackendApp({
        port,
        host: '127.0.0.1',
        nodeEnv: 'test',
        mongodbUri: mongo.uri,
        deviceToken: TEST_DEVICE_TOKEN,
        operatorToken: TEST_OPERATOR_TOKEN,
        operatorSessionSecret: TEST_OP_SESSION_SECRET,
        allowedDeviceIds: [TEST_DEVICE_ID],
        allowedOrigins: [TEST_ORIGIN],
        staleThresholdMs: 3000,
        heartbeatStaleMs: 3000,
        rateLimitMax: 1000
    });

    try {
        const port1 = await getFreePort();
        app1 = await makeBackend(port1);
        await app1.start();

        const baseUrl1 = `http://127.0.0.1:${port1}`;
        const opHeaders = { 'Content-Type': 'application/json', Authorization: `Bearer ${TEST_OPERATOR_TOKEN}` };

        ws1 = await connectDeviceWs(port1);
        await delay(80);

        // Create Mission A, mark Active, stream zigzag A -> B -> C + duplicate + stale
        const misARes = await fetch(`${baseUrl1}/api/missions`, {
            method: 'POST',
            headers: opHeaders,
            body: JSON.stringify({
                title: 'Mission Alpha Cold Chain',
                destinationName: 'North Clinic',
                lat: 23.2550,
                lng: 77.4120,
                payloadName: 'Insulin Kit A',
                priority: 'Critical'
            })
        });
        assert.strictEqual(misARes.status, 201);
        const missionA = (await misARes.json()).mission;

        const actARes = await fetch(`${baseUrl1}/api/missions/${missionA.id}`, {
            method: 'PUT',
            headers: opHeaders,
            body: JSON.stringify({ status: 'Active' })
        });
        assert.strictEqual(actARes.status, 200);

        const t0 = Date.now() - 12000;
        const ptsA = [
            { lat: 23.2500, lng: 77.4100, altitude: 14, groundSpeed: 5.0, heading: 0, timestampMs: t0 },
            { lat: 23.2500001, lng: 77.4100001, altitude: 14.1, groundSpeed: 5.1, heading: 2, timestampMs: t0 + 300 }, // duplicate jitter
            { lat: 23.2512, lng: 77.4100, altitude: 26, groundSpeed: 10.5, heading: 5, timestampMs: t0 + 2500 },
            { lat: 23.2512, lng: 77.4125, altitude: 34, groundSpeed: 12.2, heading: 90, timestampMs: t0 + 5000 }
        ];
        for (const pt of ptsA) {
            sendPacket(ws1, { ...pt, gpsFix: '3D Fix', satellites: 11, hdop: 0.9, agl: pt.altitude });
            await delay(40);
        }
        // Stale coordinate explicitly reported with gpsAgeMs > 5000 -> rejected! Note: keep GPS-packet absent from an out-of-range invalid packet test on WS
        ws1.send(JSON.stringify({ deviceId: TEST_DEVICE_ID, lat: 95, lng: 77.41, gpsFix: '3D Fix', timestampMs: t0 + 6000 }));
        await delay(40);

        const compARes = await fetch(`${baseUrl1}/api/missions/${missionA.id}`, {
            method: 'PUT',
            headers: opHeaders,
            body: JSON.stringify({ status: 'Completed' })
        });
        assert.strictEqual(compARes.status, 200);
        const compAMission = (await compARes.json()).mission;
        assert.strictEqual(compAMission.routeStatus, 'complete');
        assert.strictEqual(compAMission.routePointCount, 3, 'Duplicate stationary point must not be stored');
        assert.ok(compAMission.flightId, 'Completed Active mission must create & link a Flight record');

        // Mission B: Completely separate coordinates so routes never mix
        const misBRes = await fetch(`${baseUrl1}/api/missions`, {
            method: 'POST',
            headers: opHeaders,
            body: JSON.stringify({
                title: 'Mission Beta Trauma',
                destinationName: 'South Hospital',
                lat: 23.2150,
                lng: 77.4450,
                payloadName: 'Plasma Unit B',
                priority: 'Urgent',
                status: 'Active'
            })
        });
        assert.strictEqual(misBRes.status, 201);
        const missionB = (await misBRes.json()).mission;

        const ptsB = [
            { lat: 23.2100, lng: 77.4400, altitude: 20, groundSpeed: 8.0, heading: 180, timestampMs: t0 + 7000 },
            { lat: 23.2130, lng: 77.4420, altitude: 24, groundSpeed: 9.2, heading: 150, timestampMs: t0 + 9000 }
        ];
        for (const pt of ptsB) {
            sendPacket(ws1, { ...pt, gpsFix: '3D Fix', satellites: 10, hdop: 1.0, agl: pt.altitude });
            await delay(40);
        }
        const compBRes = await fetch(`${baseUrl1}/api/missions/${missionB.id}`, {
            method: 'PUT',
            headers: opHeaders,
            body: JSON.stringify({ status: 'Completed' })
        });
        assert.strictEqual(compBRes.status, 200);
        const compBMission = (await compBRes.json()).mission;
        assert.strictEqual(compBMission.routeStatus, 'complete');
        assert.strictEqual(compBMission.routePointCount, 2);

        // Mission C: GPS dropout / No Fix & stale GPS mid-mission -> Incomplete route, invalid coords rejected
        const misCRes = await fetch(`${baseUrl1}/api/missions`, {
            method: 'POST',
            headers: opHeaders,
            body: JSON.stringify({
                title: 'Mission Gamma Dropout',
                destinationName: 'East Outpost',
                lat: 23.2700,
                lng: 77.4300,
                payloadName: 'Vaccine Box C',
                status: 'Active'
            })
        });
        const missionC = (await misCRes.json()).mission;
        sendPacket(ws1, { lat: 23.2680, lng: 77.4280, altitude: 18, groundSpeed: 7, gpsFix: '3D Fix', timestampMs: Date.now() });
        await delay(40);
        // Simulate No Fix & stale packet
        sendPacket(ws1, { lat: 0, lng: 0, gpsFix: 'No Fix', satellites: 0 });
        await delay(40);
        sendPacket(ws1, { lat: 23.2695, lng: 77.4295, altitude: 22, groundSpeed: 6, gpsFix: '3D Fix', gpsAgeMs: 12000, timestampMs: Date.now() });
        await delay(40);
        sendPacket(ws1, { lat: 23.2710, lng: 77.4310, altitude: 25, groundSpeed: 8, gpsFix: '3D Fix', timestampMs: Date.now() });
        await delay(40);
        const compCRes = await fetch(`${baseUrl1}/api/missions/${missionC.id}`, {
            method: 'PUT',
            headers: opHeaders,
            body: JSON.stringify({ status: 'Completed' })
        });
        const compCMission = (await compCRes.json()).mission;
        assert.strictEqual(compCMission.routeStatus, 'incomplete');
        assert.strictEqual(compCMission.routePointCount, 2, 'Stale and No Fix coords must not enter routePoints');

        // Mission D: Active -> Completed with zero GPS fixes -> routeStatus === 'none'
        const misDRes = await fetch(`${baseUrl1}/api/missions`, {
            method: 'POST',
            headers: opHeaders,
            body: JSON.stringify({
                title: 'Mission Delta NoRoute',
                destinationName: 'West Clinic',
                lat: 23.2400,
                lng: 77.3900,
                payloadName: 'Bandages',
                status: 'Active'
            })
        });
        const missionD = (await misDRes.json()).mission;
        const compDRes = await fetch(`${baseUrl1}/api/missions/${missionD.id}`, {
            method: 'PUT',
            headers: opHeaders,
            body: JSON.stringify({ status: 'Completed' })
        });
        const compDMission = (await compDRes.json()).mission;
        assert.strictEqual(compDMission.routeStatus, 'none');
        assert.strictEqual(compDMission.routePointCount, 0);

        // Mission E: Start Active, record E1 & E2, restart backend mid-mission, record E3, complete!
        const misERes = await fetch(`${baseUrl1}/api/missions`, {
            method: 'POST',
            headers: opHeaders,
            body: JSON.stringify({
                title: 'Mission Echo Restart Survival',
                destinationName: 'Central Hub',
                lat: 23.2800,
                lng: 77.4600,
                payloadName: 'Oxy Cylinder',
                status: 'Active'
            })
        });
        const missionE = (await misERes.json()).mission;
        sendPacket(ws1, { lat: 23.2750, lng: 77.4550, altitude: 16, groundSpeed: 5, gpsFix: '3D Fix', timestampMs: Date.now() - 4000 });
        await delay(40);
        sendPacket(ws1, { lat: 23.2765, lng: 77.4565, altitude: 22, groundSpeed: 7, gpsFix: '3D Fix', timestampMs: Date.now() - 2000 });
        await delay(80);

        // Verify routes for A and B before restart
        const routeARes1 = await (await fetch(`${baseUrl1}/api/missions/${missionA.id}/route`, { headers: opHeaders })).json();
        const routeBRes1 = await (await fetch(`${baseUrl1}/api/missions/${missionB.id}/route`, { headers: opHeaders })).json();
        assert.strictEqual(routeARes1.route.routePoints.length, 3);
        assert.strictEqual(routeARes1.route.routePoints[0].lat, 23.25);
        assert.strictEqual(routeBRes1.route.routePoints.length, 2);
        assert.strictEqual(routeBRes1.route.routePoints[0].lat, 23.21);
        assert.ok(routeARes1.route.routePoints.every((p) => p.lat >= 23.249 && p.lat <= 23.253), 'Mission A must not contain Mission B points');
        assert.ok(routeBRes1.route.routePoints.every((p) => p.lat >= 23.209 && p.lat <= 23.215), 'Mission B must not contain Mission A points');

        console.log('[PASS] 2. Independent Mission A/B routes, invalid/stale rejection & incomplete flag verified');

        // Restart backend completely against the same MongoDB database
        ws1.close();
        await app1.stop();
        app1 = null;

        const port2 = await getFreePort();
        app2 = await makeBackend(port2);
        await app2.start();
        const baseUrl2 = `http://127.0.0.1:${port2}`;

        const fltList2 = await (await fetch(`${baseUrl2}/api/flights`, { headers: opHeaders })).json();
        assert.ok(fltList2.flights.length >= 4, 'Flights persisted across backend restart');

        const fltA2 = await (await fetch(`${baseUrl2}/api/flights/${compAMission.flightId}`, { headers: opHeaders })).json();
        assert.strictEqual(fltA2.flight.routePoints.length, 3);
        assert.strictEqual(fltA2.flight.missionCode, missionA.id);
        assert.strictEqual(fltA2.flight.missionTitle, 'Mission Alpha Cold Chain');
        assert.strictEqual(fltA2.flight.distanceMeters, routeARes1.route.distanceMeters);

        const routeC2 = await (await fetch(`${baseUrl2}/api/missions/${missionC.id}/route`, { headers: opHeaders })).json();
        assert.strictEqual(routeC2.route.routeStatus, 'incomplete');
        assert.strictEqual(routeC2.route.routePoints.length, 2);
        assert.ok(routeC2.route.routePoints.every((p) => p.lat !== 0 && p.lat !== 23.2695));

        // Append E3 after restart onto active Mission E and complete
        ws2 = await connectDeviceWs(port2);
        await delay(80);
        sendPacket(ws2, { lat: 23.2780, lng: 77.4580, altitude: 28, groundSpeed: 9, gpsFix: '3D Fix', timestampMs: Date.now() });
        await delay(50);
        const compERes = await fetch(`${baseUrl2}/api/missions/${missionE.id}`, {
            method: 'PUT',
            headers: opHeaders,
            body: JSON.stringify({ status: 'Completed' })
        });
        const compEMission = (await compERes.json()).mission;
        assert.strictEqual(compEMission.routePointCount, 3, 'Mid-mission restart must preserve pre-restart points and append new points');

        console.log('[PASS] 3. Backend restart survival (completed + mid-mission active routes) verified');
        console.log('\n[ALL BACKEND FLIGHT ROUTE TESTS PASSED]');
    } finally {
        try { if (ws1) ws1.close(); } catch (_) { }
        try { if (ws2) ws2.close(); } catch (_) { }
        try { if (app1) await app1.stop(); } catch (_) { }
        try { if (app2) await app2.stop(); } catch (_) { }
        await mongo.stop();
    }
}

run().catch((err) => {
    console.error('[FAIL] Backend flight route tests failed:', err);
    process.exit(1);
});
