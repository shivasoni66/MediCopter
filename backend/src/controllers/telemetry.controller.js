'use strict';

function createTelemetryController({ config, telemetryService }) {
    function listDevices(req, res) {
        const devices = telemetryService.listDevices();
        res.status(200).json({ ok: true, count: devices.length, devices });
    }

    function getDeviceStatus(req, res) {
        const deviceId = String(req.params.deviceId || '').trim();
        const status = telemetryService.getDeviceStatus(deviceId);
        if (!status) {
            return res.status(404).json({
                ok: false,
                error: `Device '${deviceId}' not found.`,
                code: 'DEVICE_NOT_FOUND'
            });
        }
        return res.status(200).json({ ok: true, device: status });
    }

    function getLatestTelemetry(req, res) {
        const deviceId =
            typeof req.query.deviceId === 'string' && req.query.deviceId.trim()
                ? req.query.deviceId.trim()
                : config.defaultDeviceId;
        const snapshot = telemetryService.getLatestSnapshot(deviceId);
        return res.status(200).json({ ok: true, deviceId, telemetry: snapshot });
    }

    async function getTelemetryHistory(req, res, next) {
        try {
            const deviceId =
                typeof req.query.deviceId === 'string' && req.query.deviceId.trim()
                    ? req.query.deviceId.trim()
                    : config.defaultDeviceId;
            const rawLimit = req.query.limit;
            let limit = 100;
            if (rawLimit !== undefined) {
                limit = Number(rawLimit);
                if (!Number.isInteger(limit) || limit < 1 || limit > 500) {
                    return res.status(400).json({
                        ok: false,
                        error: 'Query parameter limit must be an integer between 1 and 500.',
                        code: 'VALIDATION_ERROR'
                    });
                }
            }
            const history = await telemetryService.getTelemetryHistory({ deviceId, limit });
            return res.status(200).json({ ok: true, deviceId, ...history });
        } catch (err) {
            return next(err);
        }
    }

    return {
        listDevices,
        getDeviceStatus,
        getLatestTelemetry,
        getTelemetryHistory
    };
}

module.exports = {
    createTelemetryController
};
