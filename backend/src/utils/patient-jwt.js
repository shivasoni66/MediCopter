'use strict';

const crypto = require('crypto');

const TOKEN_TYPE_ACCESS = 'patient_access';
const TOKEN_TYPE_REFRESH = 'patient_refresh';

function base64UrlEncode(input) {
    return Buffer.from(input)
        .toString('base64')
        .replace(/=/g, '')
        .replace(/\+/g, '-')
        .replace(/\//g, '_');
}

function base64UrlDecodeToString(input) {
    const str = String(input || '');
    if (!/^[A-Za-z0-9\-_]+$/.test(str)) {
        throw new Error('Invalid base64url segment');
    }
    const padded = str.replace(/-/g, '+').replace(/_/g, '/');
    const padLen = (4 - (padded.length % 4)) % 4;
    return Buffer.from(padded + '='.repeat(padLen), 'base64').toString('utf8');
}

function timingSafeEqualStr(a, b) {
    if (typeof a !== 'string' || typeof b !== 'string' || !a || !b) return false;
    const bufA = Buffer.from(a, 'utf8');
    const bufB = Buffer.from(b, 'utf8');
    if (bufA.length !== bufB.length) return false;
    return crypto.timingSafeEqual(bufA, bufB);
}

function deriveTokenKey(secret, domainTag) {
    if (typeof secret !== 'string' || !secret.trim()) {
        return null;
    }
    return crypto
        .createHmac('sha256', secret.trim())
        .update(`medicopter:${domainTag}:v1`)
        .digest();
}

function getAccessSigningKey(config) {
    return deriveTokenKey(config && config.patientJwtSecret, 'patient-access-jwt');
}

function getRefreshSigningKey(config) {
    const raw = (config && config.patientJwtRefreshSecret) || (config && config.patientJwtSecret);
    return deriveTokenKey(raw, 'patient-refresh-jwt');
}

function hashTokenSha256(token, secretSalt = '') {
    const hmac = secretSalt
        ? crypto.createHmac('sha256', String(secretSalt))
        : crypto.createHash('sha256');
    return hmac.update(String(token || ''), 'utf8').digest('hex');
}

function signJwt(payload, signingKey) {
    if (!signingKey) {
        throw Object.assign(new Error('Patient JWT signing key is not configured.'), {
            code: 'PATIENT_AUTH_UNCONFIGURED'
        });
    }
    const header = { alg: 'HS256', typ: 'JWT' };
    const headerSeg = base64UrlEncode(JSON.stringify(header));
    const payloadSeg = base64UrlEncode(JSON.stringify(payload));
    const signingInput = `${headerSeg}.${payloadSeg}`;
    const sig = base64UrlEncode(crypto.createHmac('sha256', signingKey).update(signingInput).digest());
    return `${signingInput}.${sig}`;
}

function issuePatientAccessToken({ patientId, sessionId, config, nowSec = Math.floor(Date.now() / 1000) }) {
    const key = getAccessSigningKey(config);
    const ttlSec = Math.max(30, Number((config && config.patientAccessTokenTtlSec) || 900));
    const jti = crypto.randomUUID ? crypto.randomUUID() : crypto.randomBytes(16).toString('hex');
    const payload = {
        iss: (config && config.patientJwtIssuer) || 'medicopter-backend',
        aud: (config && config.patientJwtAudience) || 'medicopter-patient-app',
        sub: patientId,
        patientId,
        role: 'patient',
        sid: sessionId,
        type: TOKEN_TYPE_ACCESS,
        iat: nowSec,
        exp: nowSec + ttlSec,
        jti
    };
    const token = signJwt(payload, key);
    return {
        token,
        expiresAt: new Date(payload.exp * 1000).toISOString(),
        expiresInSec: ttlSec,
        payload
    };
}

function issuePatientRefreshToken({ patientId, sessionId, familyId, config, nowSec = Math.floor(Date.now() / 1000) }) {
    const key = getRefreshSigningKey(config);
    const ttlSec = Math.max(60, Number((config && config.patientRefreshTokenTtlSec) || 2592000));
    const jti = crypto.randomUUID ? crypto.randomUUID() : crypto.randomBytes(16).toString('hex');
    const payload = {
        iss: (config && config.patientJwtIssuer) || 'medicopter-backend',
        aud: (config && config.patientJwtAudience) || 'medicopter-patient-app',
        sub: patientId,
        patientId,
        sid: sessionId,
        familyId,
        type: TOKEN_TYPE_REFRESH,
        iat: nowSec,
        exp: nowSec + ttlSec,
        jti
    };
    const token = signJwt(payload, key);
    return {
        token,
        expiresAt: new Date(payload.exp * 1000).toISOString(),
        expiresInSec: ttlSec,
        payload
    };
}

function verifyPatientJwt(token, { expectedType, config, nowSec = Math.floor(Date.now() / 1000) }) {
    const signingKey = expectedType === TOKEN_TYPE_REFRESH
        ? getRefreshSigningKey(config)
        : getAccessSigningKey(config);
    if (!signingKey) {
        return {
            ok: false,
            statusCode: 503,
            code: 'PATIENT_AUTH_UNCONFIGURED',
            error: 'Patient JWT authentication is not configured.'
        };
    }

    if (typeof token !== 'string' || !token.trim()) {
        return {
            ok: false,
            statusCode: 401,
            code: 'PATIENT_AUTH_REQUIRED',
            error: 'Unauthorized: Bearer token required.'
        };
    }

    const parts = token.trim().split('.');
    if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) {
        return {
            ok: false,
            statusCode: 401,
            code: 'PATIENT_AUTH_INVALID',
            error: 'Unauthorized: malformed authentication token.'
        };
    }

    const [headerSeg, payloadSeg, sigSeg] = parts;
    let header;
    let payload;
    try {
        header = JSON.parse(base64UrlDecodeToString(headerSeg));
        payload = JSON.parse(base64UrlDecodeToString(payloadSeg));
    } catch (_) {
        return {
            ok: false,
            statusCode: 401,
            code: 'PATIENT_AUTH_INVALID',
            error: 'Unauthorized: malformed JWT token encoding.'
        };
    }

    if (!header || header.alg !== 'HS256' || header.typ !== 'JWT') {
        return {
            ok: false,
            statusCode: 401,
            code: 'PATIENT_AUTH_INVALID',
            error: 'Unauthorized: unsupported token header.'
        };
    }

    const signingInput = `${headerSeg}.${payloadSeg}`;
    const expectedSig = base64UrlEncode(crypto.createHmac('sha256', signingKey).update(signingInput).digest());
    if (!timingSafeEqualStr(expectedSig, sigSeg)) {
        return {
            ok: false,
            statusCode: 401,
            code: 'PATIENT_AUTH_INVALID',
            error: 'Unauthorized: invalid token signature.'
        };
    }

    const expectedIssuer = (config && config.patientJwtIssuer) || 'medicopter-backend';
    const expectedAudience = (config && config.patientJwtAudience) || 'medicopter-patient-app';

    if (
        !payload ||
        typeof payload !== 'object' ||
        payload.iss !== expectedIssuer ||
        payload.aud !== expectedAudience ||
        payload.type !== expectedType ||
        typeof payload.sub !== 'string' ||
        !payload.sub.trim() ||
        typeof payload.patientId !== 'string' ||
        payload.patientId !== payload.sub ||
        typeof payload.sid !== 'string' ||
        !payload.sid.trim() ||
        (expectedType === TOKEN_TYPE_ACCESS && payload.role !== undefined && payload.role !== 'patient') ||
        typeof payload.iat !== 'number' ||
        !Number.isFinite(payload.iat) ||
        typeof payload.exp !== 'number' ||
        !Number.isFinite(payload.exp)
    ) {
        return {
            ok: false,
            statusCode: 401,
            code: 'PATIENT_AUTH_INVALID',
            error: 'Unauthorized: invalid patient token claims.'
        };
    }

    // Reject tokens issued more than 60s in the future (clock skew tolerance)
    if (payload.iat > nowSec + 60) {
        return {
            ok: false,
            statusCode: 401,
            code: 'PATIENT_AUTH_INVALID',
            error: 'Unauthorized: invalid token issued-at timestamp.'
        };
    }

    if (nowSec >= payload.exp) {
        return {
            ok: false,
            statusCode: 401,
            code: 'PATIENT_TOKEN_EXPIRED',
            expired: true,
            error: 'Unauthorized: patient session expired; refresh or sign in again.'
        };
    }

    return { ok: true, payload };
}

module.exports = {
    TOKEN_TYPE_ACCESS,
    TOKEN_TYPE_REFRESH,
    timingSafeEqualStr,
    hashTokenSha256,
    issuePatientAccessToken,
    issuePatientRefreshToken,
    verifyPatientJwt
};
