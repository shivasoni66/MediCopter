'use strict';

const Patient = require('../models/Patient');
const { normalizePhoneE164 } = require('../models/Patient');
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

function mapFirebaseVerifyError(err) {
    const code = err && typeof err.code === 'string' ? err.code : '';
    if (code === 'PATIENT_AUTH_UNCONFIGURED') {
        return {
            statusCode: 503,
            code: 'PATIENT_AUTH_UNCONFIGURED',
            error: 'Patient authentication is unavailable: Firebase Admin is not configured.'
        };
    }
    if (code === 'auth/id-token-expired') {
        return {
            statusCode: 401,
            code: 'PATIENT_TOKEN_EXPIRED',
            error: 'Unauthorized: Firebase session expired; please sign in again.'
        };
    }
    if (code === 'auth/id-token-revoked') {
        return {
            statusCode: 401,
            code: 'PATIENT_TOKEN_REVOKED',
            error: 'Unauthorized: Firebase session has been revoked; please sign in again.'
        };
    }
    return {
        statusCode: 401,
        code: 'PATIENT_AUTH_INVALID',
        error: 'Unauthorized: invalid Firebase patient token.'
    };
}

async function resolveAndLinkPatient({ verifiedUid, normalizedPhone }) {
    const now = new Date();
    const uidConflict = await Patient.exists({
        firebaseUid: verifiedUid,
        phoneE164: { $ne: normalizedPhone }
    });
    if (uidConflict) {
        return {
            ok: false,
            statusCode: 403,
            code: 'PATIENT_UID_CONFLICT',
            error: 'Forbidden: this Firebase identity is already linked to another patient account.'
        };
    }

    try {
        const linked = await Patient.findOneAndUpdate(
            {
                phoneE164: normalizedPhone,
                status: 'active',
                $or: [
                    { firebaseUid: null },
                    { firebaseUid: { $exists: false } },
                    { firebaseUid: verifiedUid }
                ]
            },
            {
                $set: {
                    firebaseUid: verifiedUid,
                    lastLoginAt: now
                }
            },
            { new: true }
        );

        if (linked) {
            return { ok: true, patient: linked };
        }
    } catch (err) {
        if (err && err.code === 11000) {
            return {
                ok: false,
                statusCode: 403,
                code: 'PATIENT_UID_CONFLICT',
                error: 'Forbidden: this Firebase identity is already linked to another patient account.'
            };
        }
        throw err;
    }

    const existing = await Patient.findOne({ phoneE164: normalizedPhone });
    if (!existing) {
        return {
            ok: false,
            statusCode: 403,
            code: 'PATIENT_NOT_ENROLLED',
            error: 'Forbidden: no enrolled patient account matches this phone number.'
        };
    }

    if (existing.status === 'suspended') {
        return {
            ok: false,
            statusCode: 403,
            code: 'PATIENT_SUSPENDED',
            error: 'Forbidden: patient account is suspended.'
        };
    }

    if (existing.firebaseUid && existing.firebaseUid !== verifiedUid) {
        return {
            ok: false,
            statusCode: 403,
            code: 'PATIENT_UID_MISMATCH',
            error: 'Forbidden: patient account is already linked to another Firebase identity.'
        };
    }

    return {
        ok: false,
        statusCode: 403,
        code: 'PATIENT_ACCESS_DENIED',
        error: 'Forbidden: patient account access denied.'
    };
}

function createRequirePatientAuth({ config, dbManager, firebaseManager }) {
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
                error: 'Unauthorized: Firebase Bearer token required.'
            });
        }

        const fbStatus = firebaseManager ? firebaseManager.getStatus() : { ready: false };
        if (!fbStatus.ready) {
            return res.status(503).json({
                ok: false,
                code: 'PATIENT_AUTH_UNCONFIGURED',
                error: 'Patient authentication is unavailable: Firebase Admin is not configured.'
            });
        }

        let decoded;
        try {
            decoded = await firebaseManager.verifyIdToken(bearerToken, true);
        } catch (err) {
            const mapped = mapFirebaseVerifyError(err);
            log.warn('Rejected patient Firebase token', { code: mapped.code });
            return res.status(mapped.statusCode).json({
                ok: false,
                code: mapped.code,
                error: mapped.error
            });
        }

        const verifiedUid = decoded && typeof decoded.uid === 'string' && decoded.uid.trim()
            ? decoded.uid.trim()
            : '';
        if (!verifiedUid) {
            return res.status(401).json({
                ok: false,
                code: 'PATIENT_AUTH_INVALID',
                error: 'Unauthorized: invalid Firebase token subject.'
            });
        }

        const normalizedPhone = normalizePhoneE164(decoded && decoded.phone_number);
        if (!normalizedPhone) {
            return res.status(401).json({
                ok: false,
                code: 'PATIENT_PHONE_UNVERIFIED',
                error: 'Unauthorized: verified phone number claim is required.'
            });
        }

        if (!dbManager || !dbManager.getStatus().connected) {
            return res.status(503).json({
                ok: false,
                code: 'DB_UNAVAILABLE',
                error: 'MongoDB Atlas is unavailable.'
            });
        }

        try {
            const resolution = await resolveAndLinkPatient({ verifiedUid, normalizedPhone });
            if (!resolution.ok) {
                log.warn('Denied patient authentication', {
                    code: resolution.code,
                    uid: verifiedUid
                });
                return res.status(resolution.statusCode).json({
                    ok: false,
                    code: resolution.code,
                    error: resolution.error
                });
            }

            req.patient = resolution.patient;
            req.patientAuth = {
                uid: verifiedUid,
                phoneE164: normalizedPhone,
                patientId: resolution.patient.patientId
            };
            return next();
        } catch (err) {
            return next(err);
        }
    };
}

module.exports = {
    extractBearerToken,
    createRequirePatientAuth,
    resolveAndLinkPatient
};
