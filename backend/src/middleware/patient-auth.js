'use strict';

const { timingSafeTokenMatch } = require('./device-auth');
const { verifySignedSessionToken } = require('./operator-auth');
const { createLogger } = require('../utils/logger');

const log = createLogger('patient-auth');

function extractBearerToken(req) {
    const authHeader = req && req.headers && req.headers.authorization;
    if (typeof authHeader !== 'string') return '';
    if (!authHeader.toLowerCase().startsWith('bearer ')) return '';
    return authHeader.slice(7).trim();
}

function rejectIfNonPatientHeaderToken(req, config, providedBearer) {
    const devHeader = req && req.headers && typeof req.headers['x-device-token'] === 'string'
        ? req.headers['x-device-token'].trim()
        : '';
    const opHeader = req && req.headers && typeof req.headers['x-operator-token'] === 'string'
        ? req.headers['x-operator-token'].trim()
        : '';
    const camHeader = req && req.headers && typeof req.headers['x-camera-token'] === 'string'
        ? req.headers['x-camera-token'].trim()
        : '';

    const candidates = [providedBearer, devHeader, opHeader, camHeader].filter(Boolean);
    if (candidates.length === 0) return null;

    for (const candidate of candidates) {
        if (config.deviceToken && timingSafeTokenMatch(config.deviceToken, candidate)) {
            return {
                statusCode: 401,
                code: 'DEVICE_TOKEN_FORBIDDEN',
                error: 'Unauthorized: hardware DEVICE_TOKEN cannot be used for patient access.'
            };
        }

        if (config.cameraToken && timingSafeTokenMatch(config.cameraToken, candidate)) {
            return {
                statusCode: 401,
                code: 'CAMERA_TOKEN_FORBIDDEN',
                error: 'Unauthorized: hardware CAMERA_TOKEN cannot be used for patient access.'
            };
        }

        if (
            (config.operatorToken && timingSafeTokenMatch(config.operatorToken, candidate)) ||
            verifySignedSessionToken(candidate, config).ok
        ) {
            return {
                statusCode: 401,
                code: 'OPERATOR_TOKEN_FORBIDDEN',
                error: 'Unauthorized: operator credentials cannot be used for patient access.'
            };
        }
    }

    return null;
}

function createRequirePatientAuth({ config, patientAuthService }) {
    return async function requirePatientAuth(req, res, next) {
        const bearerToken = extractBearerToken(req);
        const nonPatientErr = rejectIfNonPatientHeaderToken(req, config, bearerToken);
        if (nonPatientErr) {
            return res.status(nonPatientErr.statusCode).json({
                ok: false,
                code: nonPatientErr.code,
                error: nonPatientErr.error
            });
        }

        if (!bearerToken) {
            return res.status(401).json({
                ok: false,
                code: 'PATIENT_AUTH_REQUIRED',
                error: 'Unauthorized: Patient Bearer JWT required.'
            });
        }

        try {
            const verification = await patientAuthService.verifyAccessSession(bearerToken);
            if (!verification.ok) {
                log.warn('Rejected patient access token', { code: verification.code });
                return res.status(verification.statusCode || 401).json({
                    ok: false,
                    code: verification.code || 'PATIENT_AUTH_INVALID',
                    error: verification.error || 'Unauthorized: invalid patient access token.'
                });
            }

            req.patient = verification.patient;
            req.patientSession = verification.session;
            req.patientAuth = {
                patientId: verification.patient.patientId,
                sessionId: verification.session.sessionId
            };
            return next();
        } catch (err) {
            return next(err);
        }
    };
}

module.exports = {
    extractBearerToken,
    rejectIfNonPatientHeaderToken,
    createRequirePatientAuth
};
