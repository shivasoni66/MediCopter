'use strict';

const { normalizeIdParam } = require('../utils/request-validation');

function createTelemetryController({ config, telemetryService }) {
    function listDevices(req, res) {
        const devices = telemetryService.listDevices();
        const allowedDeviceIds = Array.isArray(config.allowedDeviceIds) && config.allowedDeviceIds.length
            ? [...config.allowedDeviceIds]
            : [config.defaultDeviceId];
        res.status(200).json({
            ok: true,
            count: devices.length,
            devices,
            defaultDeviceId: config.defaultDeviceId,
            allowedDeviceIds
        });
    }

    function getDeviceStatus(req, res) {
        const deviceId = normalizeIdParam(req.params.deviceId, 64);
        if (!deviceId) {
            return res.status(400).json({
                ok: false,
                error: 'Invalid deviceId parameter.',
                code: 'VALIDATION_ERROR'
            });
        }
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
        const rawDeviceId = req.query.deviceId;
        let deviceId = config.defaultDeviceId;
        if (rawDeviceId !== undefined) {
            const cleanId = normalizeIdParam(String(rawDeviceId), 64);
            if (!cleanId) {
                return res.status(400).json({
                    ok: false,
                    error: 'Query parameter deviceId must be a valid non-empty identifier (<=64 chars).',
                    code: 'VALIDATION_ERROR'
                });
            }
            deviceId = cleanId;
        }
        const snapshot = telemetryService.getLatestSnapshot(deviceId);
        return res.status(200).json({ ok: true, deviceId, telemetry: snapshot });
    }

    async function getTelemetryHistory(req, res, next) {
        try {
            const rawDeviceId = req.query.deviceId;
            let deviceId = config.defaultDeviceId;
            if (rawDeviceId !== undefined) {
                const cleanId = normalizeIdParam(String(rawDeviceId), 64);
                if (!cleanId) {
                    return res.status(400).json({
                        ok: false,
                        error: 'Query parameter deviceId must be a valid non-empty identifier (<=64 chars).',
                        code: 'VALIDATION_ERROR'
                    });
                }
                deviceId = cleanId;
            }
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
