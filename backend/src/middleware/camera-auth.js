'use strict';

const { timingSafeTokenMatch } = require('./device-auth');

function extractCameraToken(req) {
    const headerToken = req.headers && req.headers['x-camera-token'];
    if (typeof headerToken === 'string' && headerToken.trim()) {
        return headerToken.trim();
    }
    const authHeader = req.headers && req.headers.authorization;
    if (typeof authHeader === 'string' && authHeader.toLowerCase().startsWith('bearer ')) {
        const bearer = authHeader.slice(7).trim();
        if (bearer) return bearer;
    }
    return '';
}

function authenticateCameraRequest(req, config) {
    if (!config.cameraToken) {
        return {
            ok: false,
            statusCode: 503,
            reason: 'Server CAMERA_TOKEN is not configured; camera connections disabled.'
        };
    }

    const token = extractCameraToken(req);
    if (!timingSafeTokenMatch(config.cameraToken, token)) {
        return {
            ok: false,
            statusCode: 401,
            reason: 'Unauthorized: invalid or missing camera authentication token.'
        };
    }

    const rawCameraId =
        req.headers && typeof req.headers['x-camera-id'] === 'string' && req.headers['x-camera-id'].trim()
            ? req.headers['x-camera-id'].trim()
            : req.headers && typeof req.headers['x-device-id'] === 'string' && req.headers['x-device-id'].trim()
                ? req.headers['x-device-id'].trim()
                : '';

    const registeredIds = Array.isArray(config.allowedCameraIds) ? config.allowedCameraIds : [];
    const requestedId = rawCameraId || config.defaultDeviceId;

    if (!requestedId || !registeredIds.includes(requestedId)) {
        return {
            ok: false,
            statusCode: 403,
            reason: `Forbidden: camera '${requestedId || 'unknown'}' is not registered.`
        };
    }

    return {
        ok: true,
        deviceId: requestedId
    };
}

module.exports = {
    authenticateCameraRequest,
    extractCameraToken
};
