'use strict';

const { createLogger } = require('../utils/logger');

const log = createLogger('error-handler');

function requireDatabase(dbManager) {
    return (req, res, next) => {
        const db = dbManager.getStatus();
        if (!db.connected) {
            return res.status(503).json({
                ok: false,
                error: 'MongoDB Atlas is unavailable.',
                code: 'DB_UNAVAILABLE',
                database: db
            });
        }
        return next();
    };
}

function notFoundHandler(req, res) {
    const safeMethod = String(req.method || 'GET').replace(/[\r\n\t]/g, '').slice(0, 12);
    const safePath = String(req.path || '/').replace(/[\r\n\t\x00-\x1f\x7f]/g, '').slice(0, 120);
    res.status(404).json({
        ok: false,
        error: `Endpoint not found: ${safeMethod} ${safePath}`,
        code: 'NOT_FOUND'
    });
}

function summarizeValidationError(err) {
    if (!err) return 'Invalid request payload.';
    if (err.name === 'CastError') {
        return 'Invalid identifier or query parameter format.';
    }
    if (err.errors && typeof err.errors === 'object') {
        const parts = Object.values(err.errors)
            .map((e) => (e && typeof e.message === 'string' ? log.redactSensitive(e.message) : ''))
            .filter(Boolean)
            .slice(0, 3);
        if (parts.length > 0) {
            return parts.join('; ').slice(0, 240);
        }
    }
    return 'Request failed schema validation.';
}

function errorHandler(err, req, res, _next) {
    if (res.headersSent) return;

    if (err && err.type === 'entity.parse.failed') {
        return res.status(400).json({
            ok: false,
            error: 'Malformed JSON request body.',
            code: 'INVALID_JSON'
        });
    }

    if (err && err.type === 'entity.too.large') {
        return res.status(413).json({
            ok: false,
            error: 'Request payload exceeds maximum allowed size.',
            code: 'PAYLOAD_TOO_LARGE'
        });
    }

    if (err && err.message && err.message.startsWith('CORS:')) {
        return res.status(403).json({
            ok: false,
            error: 'Origin not permitted by CORS policy.',
            code: 'CORS_FORBIDDEN'
        });
    }

    if (err && (err.name === 'ValidationError' || err.name === 'CastError')) {
        return res.status(400).json({
            ok: false,
            error: summarizeValidationError(err),
            code: 'VALIDATION_ERROR'
        });
    }

    if (err && err.code === 11000) {
        return res.status(409).json({
            ok: false,
            error: 'Duplicate record conflict.',
            code: 'DUPLICATE_KEY'
        });
    }

    if (
        err &&
        (err.name === 'MongoServerSelectionError' ||
            err.name === 'MongooseServerSelectionError' ||
            err.name === 'MongoNetworkError' ||
            err.name === 'MongoNotConnectedError' ||
            /Client must be connected|Topology was destroyed|buffering timed out|MongoDB.*unavailable/i.test(err.message || ''))
    ) {
        return res.status(503).json({
            ok: false,
            error: 'Database operation failed because MongoDB Atlas is unavailable.',
            code: 'DB_UNAVAILABLE'
        });
    }

    const status = Number.isInteger(err && err.statusCode) && err.statusCode >= 400 && err.statusCode < 600
        ? err.statusCode
        : 500;
    const safePath = String(req.path || '/').replace(/[\r\n\t\x00-\x1f\x7f]/g, '').slice(0, 120);
    log.error('Unhandled API error', {
        method: req.method,
        path: safePath,
        status,
        error: log.redactSensitive((err && err.message) || 'Internal error')
    });

    const KNOWN_5XX_CODES = new Set([
        'DB_UNAVAILABLE',
        'OPERATOR_AUTH_UNCONFIGURED',
        'PATIENT_AUTH_UNCONFIGURED',
        'EMAIL_PROVIDER_UNCONFIGURED',
        'EMAIL_DELIVERY_FAILED',
        'SERVICE_UNAVAILABLE'
    ]);
    const rawCode = err && typeof err.code === 'string' ? err.code : '';
    const responseCode = status >= 500
        ? (KNOWN_5XX_CODES.has(rawCode) ? rawCode : 'INTERNAL_ERROR')
        : (rawCode || 'BAD_REQUEST');

    return res.status(status).json({
        ok: false,
        error: status >= 500 ? 'Internal server error.' : log.redactSensitive(err.message),
        code: responseCode
    });
}

module.exports = {
    requireDatabase,
    notFoundHandler,
    errorHandler
};
