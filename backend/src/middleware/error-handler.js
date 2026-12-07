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
    res.status(404).json({
        ok: false,
        error: `Endpoint not found: ${req.method} ${req.originalUrl}`,
        code: 'NOT_FOUND'
    });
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
            error: log.redactSensitive(err.message),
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

    const status = Number.isInteger(err && err.statusCode) ? err.statusCode : 500;
    log.error('Unhandled API error', {
        method: req.method,
        path: req.originalUrl,
        status,
        error: log.redactSensitive((err && err.message) || 'Internal error')
    });

    return res.status(status).json({
        ok: false,
        error: status >= 500 ? 'Internal server error.' : log.redactSensitive(err.message),
        code: (err && err.code) || 'INTERNAL_ERROR'
    });
}

module.exports = {
    requireDatabase,
    notFoundHandler,
    errorHandler
};
