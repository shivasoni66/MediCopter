'use strict';

const crypto = require('crypto');
const { timingSafeTokenMatch } = require('./device-auth');

function base64UrlEncode(input) {
    return Buffer.from(input)
        .toString('base64')
        .replace(/=/g, '')
        .replace(/\+/g, '-')
        .replace(/\//g, '_');
}

function base64UrlDecode(input) {
    const padded = String(input || '').replace(/-/g, '+').replace(/_/g, '/');
    const padLen = (4 - (padded.length % 4)) % 4;
    return Buffer.from(padded + '='.repeat(padLen), 'base64').toString('utf8');
}

function deriveSigningKey(config) {
    const raw = config.operatorSessionSecret || `medicopter-operator-session:${config.operatorToken}`;
    return crypto.createHash('sha256').update(raw, 'utf8').digest();
}

function issueOperatorSessionToken(config) {
    const nowMs = Date.now();
    const ttlMs = Math.max(60000, Number(config.operatorSessionTtlMs || 12 * 60 * 60 * 1000));
    const payload = {
        sub: 'operator',
        role: 'operator',
        iat: nowMs,
        exp: nowMs + ttlMs,
        jti: crypto.randomBytes(12).toString('hex')
    };
    const encodedPayload = base64UrlEncode(JSON.stringify(payload));
    const sig = base64UrlEncode(crypto.createHmac('sha256', deriveSigningKey(config)).update(encodedPayload).digest());
    return {
        sessionToken: `v1.${encodedPayload}.${sig}`,
        expiresAt: new Date(payload.exp).toISOString(),
        expiresInSec: Math.round(ttlMs / 1000)
    };
}

function verifySignedSessionToken(token, config) {
    if (typeof token !== 'string' || !token.startsWith('v1.')) return { ok: false };
    const parts = token.split('.');
    if (parts.length !== 3) return { ok: false };
    const encodedPayload = parts[1];
    const providedSig = parts[2];
    if (!encodedPayload || !providedSig) return { ok: false };

    const expectedSig = base64UrlEncode(
        crypto.createHmac('sha256', deriveSigningKey(config)).update(encodedPayload).digest()
    );
    if (!timingSafeTokenMatch(expectedSig, providedSig)) {
        return { ok: false };
    }

    try {
        const parsed = JSON.parse(base64UrlDecode(encodedPayload));
        if (!parsed || parsed.role !== 'operator' || typeof parsed.exp !== 'number') {
            return { ok: false };
        }
        if (Date.now() > parsed.exp) {
            return { ok: false, expired: true };
        }
        return { ok: true, payload: parsed };
    } catch (_) {
        return { ok: false };
    }
}

function extractOperatorCredential(req) {
    const headerToken = req.headers && req.headers['x-operator-token'];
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

function extractSocketCredential(socket) {
    const authToken = socket && socket.handshake && socket.handshake.auth && socket.handshake.auth.token;
    if (typeof authToken === 'string' && authToken.trim()) {
        return authToken.trim();
    }
    return extractOperatorCredential((socket && socket.handshake) || {});
}

function verifyOperatorCredential(credential, config) {
    if (!config.operatorToken) {
        return {
            ok: false,
            statusCode: 503,
            code: 'OPERATOR_AUTH_UNCONFIGURED',
            error: 'Server OPERATOR_TOKEN is not configured; protected endpoints are locked.'
        };
    }

    if (!credential) {
        return {
            ok: false,
            statusCode: 401,
            code: 'OPERATOR_AUTH_REQUIRED',
            error: 'Unauthorized: operator authentication required.'
        };
    }

    // Explicitly forbid reusing ESP32 hardware DEVICE_TOKEN or CAMERA_TOKEN as an operator API credential
    if (config.deviceToken && timingSafeTokenMatch(config.deviceToken, credential)) {
        return {
            ok: false,
            statusCode: 401,
            code: 'DEVICE_TOKEN_FORBIDDEN',
            error: 'Unauthorized: hardware DEVICE_TOKEN cannot be used for operator access.'
        };
    }

    if (config.cameraToken && timingSafeTokenMatch(config.cameraToken, credential)) {
        return {
            ok: false,
            statusCode: 401,
            code: 'CAMERA_TOKEN_FORBIDDEN',
            error: 'Unauthorized: hardware CAMERA_TOKEN cannot be used for operator access.'
        };
    }

    if (timingSafeTokenMatch(config.operatorToken, credential)) {
        return { ok: true, method: 'token' };
    }

    const sessionCheck = verifySignedSessionToken(credential, config);
    if (sessionCheck.ok) {
        return { ok: true, method: 'session', session: sessionCheck.payload };
    }

    return {
        ok: false,
        statusCode: 401,
        code: sessionCheck.expired ? 'OPERATOR_SESSION_EXPIRED' : 'OPERATOR_AUTH_INVALID',
        error: sessionCheck.expired
            ? 'Unauthorized: operator session expired; please sign in again.'
            : 'Unauthorized: invalid operator credentials.'
    };
}

function createRequireOperatorAuth(config) {
    return function requireOperatorAuth(req, res, next) {
        const cred = extractOperatorCredential(req);
        const result = verifyOperatorCredential(cred, config);
        if (!result.ok) {
            return res.status(result.statusCode).json({
                ok: false,
                code: result.code,
                error: result.error
            });
        }
        req.operatorAuth = result;
        return next();
    };
}

module.exports = {
    issueOperatorSessionToken,
    verifySignedSessionToken,
    extractOperatorCredential,
    extractSocketCredential,
    verifyOperatorCredential,
    createRequireOperatorAuth
};
