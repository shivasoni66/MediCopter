'use strict';

const express = require('express');

function createHealthRoutes({ dbManager, telemetryService }) {
    const router = express.Router();

    function buildHealthPayload() {
        const db = dbManager.getStatus();
        const devices = telemetryService.listDevices();
        return { db, devices };
    }

    function handleHealth(req, res) {
        const { db, devices } = buildHealthPayload();
        const strict = req.query.strict === 'true';
        const statusCode = strict && !db.connected ? 503 : 200;

        res.status(statusCode).json({
            ok: !strict || db.connected,
            ready: db.connected,
            status: db.connected ? 'ok' : 'degraded',
            service: 'medicopter-backend',
            uptimeSec: Math.round(process.uptime()),
            timestamp: new Date().toISOString(),
            database: db,
            devicesCount: devices.length,
            devices
        });
    }

    function handleReadiness(req, res) {
        const { db, devices } = buildHealthPayload();
        const statusCode = db.connected ? 200 : 503;

        res.status(statusCode).json({
            ok: db.connected,
            ready: db.connected,
            status: db.connected ? 'ready' : 'unavailable',
            service: 'medicopter-backend',
            timestamp: new Date().toISOString(),
            database: db,
            devicesCount: devices.length
        });
    }

    router.get('/health', handleHealth);
    router.get('/api/health', handleHealth);
    router.get('/health/ready', handleReadiness);
    router.get('/api/health/ready', handleReadiness);

    return router;
}

module.exports = {
    createHealthRoutes
};
