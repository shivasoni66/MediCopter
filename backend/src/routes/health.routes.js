'use strict';

const express = require('express');

function createHealthRoutes({ dbManager, telemetryService }) {
    const router = express.Router();

    function handleHealth(req, res) {
        const db = dbManager.getStatus();
        const devices = telemetryService.listDevices();
        const strict = req.query.strict === 'true';
        const statusCode = strict && !db.connected ? 503 : 200;

        res.status(statusCode).json({
            ok: !strict || db.connected,
            status: db.connected ? 'ok' : 'degraded',
            service: 'medicopter-backend',
            uptimeSec: Math.round(process.uptime()),
            timestamp: new Date().toISOString(),
            database: db,
            devicesCount: devices.length,
            devices
        });
    }

    router.get('/health', handleHealth);
    router.get('/api/health', handleHealth);

    return router;
}

module.exports = {
    createHealthRoutes
};
