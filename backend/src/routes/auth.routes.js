'use strict';

const express = require('express');
const {
    extractOperatorCredential,
    verifyOperatorCredential,
    issueOperatorSessionToken
} = require('../middleware/operator-auth');

function createAuthRoutes({ config }) {
    const router = express.Router();

    router.get('/status', (req, res) => {
        const cred = extractOperatorCredential(req);
        const result = cred ? verifyOperatorCredential(cred, config) : { ok: false };
        res.status(200).json({
            ok: true,
            authConfigured: Boolean(config.operatorToken),
            authenticated: Boolean(result.ok),
            authMethod: result.ok ? result.method : null
        });
    });

    router.post('/login', (req, res) => {
        if (!config.operatorToken) {
            return res.status(503).json({
                ok: false,
                code: 'OPERATOR_AUTH_UNCONFIGURED',
                error: 'Server OPERATOR_TOKEN is not configured; operator sign-in unavailable.'
            });
        }

        const bodyToken =
            req.body && typeof req.body.token === 'string'
                ? req.body.token.trim()
                : req.body && typeof req.body.password === 'string'
                ? req.body.password.trim()
                : '';
        const candidate = bodyToken || extractOperatorCredential(req);
        const result = verifyOperatorCredential(candidate, config);
        if (!result.ok || result.method !== 'token') {
            return res.status(result.ok ? 401 : result.statusCode).json({
                ok: false,
                code: result.ok ? 'OPERATOR_AUTH_INVALID' : result.code,
                error: result.ok ? 'Unauthorized: sign in requires raw OPERATOR_TOKEN.' : result.error
            });
        }

        const issued = issueOperatorSessionToken(config);
        return res.status(200).json({
            ok: true,
            authenticated: true,
            tokenType: 'Bearer',
            sessionToken: issued.sessionToken,
            expiresAt: issued.expiresAt,
            expiresInSec: issued.expiresInSec
        });
    });

    return router;
}

module.exports = {
    createAuthRoutes
};
