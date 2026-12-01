'use strict';

const crypto = require('crypto');

function sha256Buffer(value) {
    return crypto.createHash('sha256').update(String(value || ''), 'utf8').digest();
}

function timingSafeTokenMatch(expectedToken, providedToken) {
    if (!expectedToken || !providedToken) return false;
    const a = sha256Buffer(expectedToken);
    const b = sha256Buffer(providedToken);
    return crypto.timingSafeEqual(a, b);
}

function extractDeviceToken(req) {
    const headerToken = req.headers['x-device-token'];
    if (typeof headerToken === 'string' && headerToken.trim()) {
        return headerToken.trim();
    }
    const authHeader = req.headers.authorization;
    if (typeof authHeader === 'string' && authHeader.toLowerCase().startsWith('bearer ')) {
        const bearer = authHeader.slice(7).trim();
        if (bearer) return bearer;
    }
    return '';
}

function authenticateDeviceRequest(req, config) {
    if (!config.deviceToken) {
        return {
            ok: false,
            statusCode: 503,
            reason: 'Server DEVICE_TOKEN is not configured; device connections disabled.'
        };
    }

    const token = extractDeviceToken(req);
    if (!timingSafeTokenMatch(config.deviceToken, token)) {
        return {
            ok: false,
            statusCode: 401,
            reason: 'Unauthorized: invalid or missing device authentication token.'
        };
    }

    const requestedId =
        typeof req.headers['x-device-id'] === 'string' && req.headers['x-device-id'].trim()
            ? req.headers['x-device-id'].trim()
            : config.defaultDeviceId;

    if (!config.allowedDeviceIds.includes(requestedId)) {
        return {
            ok: false,
            statusCode: 403,
            reason: `Forbidden: device '${requestedId}' is not authorized.`
        };
    }

    return {
        ok: true,
        deviceId: requestedId
    };
}

module.exports = {
    authenticateDeviceRequest,
    extractDeviceToken,
    timingSafeTokenMatch
};
