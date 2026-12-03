/*  */'use strict';

const express = require('express');

function createTelemetryRoutes({ telemetryController, requireOperatorAuth }) {
    const router = express.Router();

    if (requireOperatorAuth) {
        router.use(['/devices', '/telemetry'], requireOperatorAuth);
    }
    router.get('/devices', telemetryController.listDevices);
    router.get('/devices/:deviceId/status', telemetryController.getDeviceStatus);
    router.get('/telemetry/latest', telemetryController.getLatestTelemetry);
    router.get('/telemetry/history', telemetryController.getTelemetryHistory);

    return router;
}

module.exports = {
    createTelemetryRoutes
};
