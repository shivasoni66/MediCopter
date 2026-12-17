'use strict';

const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const Patient = require('../models/Patient');
const PatientSession = require('../models/PatientSession');
const PatientPasswordResetToken = require('../models/PatientPasswordResetToken');
const { normalizeEmail, generatePatientId } = require('../models/Patient');
const { generateResetId } = require('../models/PatientPasswordResetToken');
const { generateSessionId, generateFamilyId } = require('../models/PatientSession');
const {
    TOKEN_TYPE_ACCESS,
    TOKEN_TYPE_REFRESH,
    timingSafeEqualStr,
    hashTokenSha256,
    issuePatientAccessToken,
    issuePatientRefreshToken,
    verifyPatientJwt
} = require('../utils/patient-jwt');

const DUMMY_PASSWORD_HASH = bcrypt.hashSync('medicopter-timing-guard-placeholder', 8);

function getRefreshSalt(config) {
    return (config && config.patientJwtRefreshSecret) || (config && config.patientJwtSecret) || '';
}

function validatePasswordStrength(password) {
    if (typeof password !== 'string' || !password) {
        return {
            ok: false,
            code: 'PASSWORD_REQUIRED',
            error: 'Please enter a password.'
        };
    }
    if (password.length < 8) {
        return {
            ok: false,
            code: 'WEAK_PASSWORD',
            error: 'Password must be at least 8 characters long.'
        };
    }
    if (password.length > 128) {
        return {
            ok: false,
            code: 'PASSWORD_TOO_LONG',
            error: 'Password must not exceed 128 characters.'
        };
    }
    return { ok: true };
}

function buildAuthResponsePayload(patient, access, refresh) {
    return {
        patient: patient.toSafeProfileJson(),
        tokens: {
            tokenType: 'Bearer',
            accessToken: access.token,
            accessTokenExpiresAt: access.expiresAt,
            expiresInSec: access.expiresInSec,
            refreshToken: refresh.token,
            refreshTokenExpiresAt: refresh.expiresAt,
            refreshExpiresInSec: refresh.expiresInSec
        }
    };
}

function createPatientAuthService({ config, dbManager, emailProvider = null, onSessionRevoked = null }) {
    function notifyRevoked(patientId, sessionId = null) {
        if (typeof onSessionRevoked === 'function') {
            try {
                onSessionRevoked({ patientId, sessionId });
            } catch (_) {
                // Non-fatal socket disconnect callback
            }
        }
    }

    function ensureJwtConfigured() {
        return Boolean(
            config &&
            typeof config.patientJwtSecret === 'string' &&
            config.patientJwtSecret.trim().length >= 16
        );
    }

    function ensureDbReady() {
        if (!dbManager || !dbManager.getStatus().connected) {
            return {
                ok: false,
                statusCode: 503,
                code: 'DB_UNAVAILABLE',
                error: 'Database unavailable. Please try again later.'
            };
        }
        return { ok: true };
    }

    function getEmailRounds() {
        return Math.min(14, Math.max(8, Number((config && config.bcryptRounds) || 10)));
    }

    async function createSessionForPatient(patient, now = new Date()) {
        const sessionId = generateSessionId(now);
        const familyId = generateFamilyId();
        const nowSec = Math.floor(now.getTime() / 1000);
        const access = issuePatientAccessToken({
            patientId: patient.patientId,
            sessionId,
            config,
            nowSec
        });
        const refresh = issuePatientRefreshToken({
            patientId: patient.patientId,
            sessionId,
            familyId,
            config,
            nowSec
        });
        const tokenHash = hashTokenSha256(refresh.token, getRefreshSalt(config));
        const expiresAt = new Date((nowSec + refresh.expiresInSec) * 1000);

        await PatientSession.create({
            sessionId,
            familyId,
            patientId: patient.patientId,
            currentTokenHash: tokenHash,
            usedTokenHashes: [],
            expiresAt,
            lastRefreshedAt: null,
            revokedAt: null,
            revokeReason: null
        });

        patient.lastLoginAt = now;
        await patient.save();

        return buildAuthResponsePayload(patient, access, refresh);
    }

    async function registerPatient({ name, displayName, email, password, languagePref } = {}) {
        if (!ensureJwtConfigured()) {
            return {
                ok: false,
                statusCode: 503,
                code: 'PATIENT_AUTH_UNCONFIGURED',
                error: 'Patient authentication is not configured on the server.'
            };
        }

        const dbCheck = ensureDbReady();
        if (!dbCheck.ok) return dbCheck;

        const rawName = typeof name === 'string' ? name : (typeof displayName === 'string' ? displayName : '');
        const cleanName = rawName.trim().replace(/\s+/g, ' ');
        if (!cleanName || cleanName.length > 120) {
            return {
                ok: false,
                statusCode: 400,
                code: 'NAME_REQUIRED',
                error: 'Please enter your full name (up to 120 characters).'
            };
        }

        if (typeof email !== 'string' || !email.trim()) {
            return {
                ok: false,
                statusCode: 400,
                code: 'EMAIL_REQUIRED',
                error: 'Please enter your email.'
            };
        }
        const normalizedEmail = normalizeEmail(email);
        if (!normalizedEmail) {
            return {
                ok: false,
                statusCode: 400,
                code: 'INVALID_EMAIL',
                error: 'Please enter a valid email address.'
            };
        }

        const pwCheck = validatePasswordStrength(password);
        if (!pwCheck.ok) {
            return {
                ok: false,
                statusCode: 400,
                code: pwCheck.code,
                error: pwCheck.error
            };
        }

        const existing = await Patient.findOne({ email: normalizedEmail }).lean();
        if (existing) {
            return {
                ok: false,
                statusCode: 409,
                code: 'EMAIL_ALREADY_EXISTS',
                error: 'An account with this email already exists.'
            };
        }

        const passwordHash = await bcrypt.hash(password, getEmailRounds());
        const now = new Date();
        const safeLang = languagePref === 'hi' ? 'hi' : 'en';

        let createdPatient = null;
        for (let attempt = 0; attempt < 3; attempt += 1) {
            const patientId = generatePatientId(now);
            try {
                createdPatient = await Patient.create({
                    patientId,
                    email: normalizedEmail,
                    passwordHash,
                    displayName: cleanName,
                    role: 'patient',
                    status: 'active',
                    languagePref: safeLang
                });
                break;
            } catch (err) {
                if (err && err.code === 11000) {
                    const dupKey = (err.keyPattern && Object.keys(err.keyPattern)[0]) || '';
                    if (dupKey === 'email' || String(err.message || '').includes('email')) {
                        return {
                            ok: false,
                            statusCode: 409,
                            code: 'EMAIL_ALREADY_EXISTS',
                            error: 'An account with this email already exists.'
                        };
                    }
                    if (attempt < 2) continue;
                }
                throw err;
            }
        }

        const authPayload = await createSessionForPatient(createdPatient, now);
        return {
            ok: true,
            statusCode: 201,
            data: {
                ok: true,
                ...authPayload
            }
        };
    }

    async function loginPatient({ email, password } = {}) {
        if (!ensureJwtConfigured()) {
            return {
                ok: false,
                statusCode: 503,
                code: 'PATIENT_AUTH_UNCONFIGURED',
                error: 'Patient authentication is not configured on the server.'
            };
        }

        const dbCheck = ensureDbReady();
        if (!dbCheck.ok) return dbCheck;

        if (typeof email !== 'string' || !email.trim()) {
            return {
                ok: false,
                statusCode: 400,
                code: 'EMAIL_REQUIRED',
                error: 'Please enter your email.'
            };
        }
        const normalizedEmail = normalizeEmail(email);
        if (!normalizedEmail) {
            return {
                ok: false,
                statusCode: 400,
                code: 'INVALID_EMAIL',
                error: 'Please enter a valid email address.'
            };
        }

        if (typeof password !== 'string' || !password) {
            return {
                ok: false,
                statusCode: 400,
                code: 'PASSWORD_REQUIRED',
                error: 'Please enter your password.'
            };
        }

        const patient = await Patient.findOne({ email: normalizedEmail }).select('+passwordHash');
        if (!patient || !patient.passwordHash) {
            await bcrypt.compare(password, DUMMY_PASSWORD_HASH);
            return {
                ok: false,
                statusCode: 401,
                code: 'INVALID_CREDENTIALS',
                error: 'Invalid email or password.'
            };
        }

        const matches = await bcrypt.compare(password, patient.passwordHash);
        if (!matches) {
            return {
                ok: false,
                statusCode: 401,
                code: 'INVALID_CREDENTIALS',
                error: 'Invalid email or password.'
            };
        }

        if (patient.status !== 'active') {
            return {
                ok: false,
                statusCode: 403,
                code: 'PATIENT_SUSPENDED',
                error: 'Your patient account is currently suspended.'
            };
        }

        const authPayload = await createSessionForPatient(patient);
        return {
            ok: true,
            statusCode: 200,
            data: {
                ok: true,
                ...authPayload
            }
        };
    }

    function getPasswordResetStatus() {
        const status = emailProvider ? emailProvider.getStatus() : { configured: false, provider: 'disabled' };
        return {
            ok: true,
            statusCode: 200,
            data: {
                ok: true,
                enabled: Boolean(status.configured),
                provider: status.provider || 'disabled'
            }
        };
    }

    async function requestPasswordReset({ email, clientIp = '' } = {}) {
        if (!ensureJwtConfigured()) {
            return {
                ok: false,
                statusCode: 503,
                code: 'PATIENT_AUTH_UNCONFIGURED',
                error: 'Patient authentication is not configured on the server.'
            };
        }

        const emailStatus = emailProvider ? emailProvider.getStatus() : { configured: false, provider: 'disabled' };
        if (!emailStatus.configured) {
            return {
                ok: false,
                statusCode: 503,
                code: 'EMAIL_PROVIDER_UNCONFIGURED',
                error: 'Password reset requires an email delivery provider configured on the server.'
            };
        }

        const dbCheck = ensureDbReady();
        if (!dbCheck.ok) return dbCheck;

        if (typeof email !== 'string' || !email.trim()) {
            return {
                ok: false,
                statusCode: 400,
                code: 'EMAIL_REQUIRED',
                error: 'Please enter your email.'
            };
        }

        const normalizedEmail = normalizeEmail(email);
        if (!normalizedEmail) {
            return {
                ok: false,
                statusCode: 400,
                code: 'INVALID_EMAIL',
                error: 'Please enter a valid email address.'
            };
        }

        const patient = await Patient.findOne({ email: normalizedEmail });
        if (!patient || patient.status !== 'active') {
            return {
                ok: true,
                statusCode: 200,
                data: {
                    ok: true,
                    message: 'If an account with that email exists, password reset instructions have been sent.'
                }
            };
        }

        const now = new Date();
        const ttlSec = Math.max(300, Number((config && config.passwordResetTtlSec) || 900));
        const rawResetToken = crypto.randomBytes(24).toString('hex');
        const tokenHash = hashTokenSha256(rawResetToken, config.patientJwtSecret);
        const resetId = generateResetId(now);

        const record = await PatientPasswordResetToken.create({
            resetId,
            patientId: patient.patientId,
            email: normalizedEmail,
            tokenHash,
            expiresAt: new Date(now.getTime() + ttlSec * 1000),
            usedAt: null,
            requestIpHash: clientIp ? hashTokenSha256(String(clientIp), config.patientJwtSecret) : null
        });

        const sendRes = await emailProvider.sendPasswordReset({
            toEmail: normalizedEmail,
            resetToken: rawResetToken,
            expiresInSec: ttlSec
        });

        if (!sendRes || !sendRes.ok) {
            await PatientPasswordResetToken.deleteOne({ _id: record._id });
            return {
                ok: false,
                statusCode: (sendRes && sendRes.statusCode) || 502,
                code: (sendRes && sendRes.code) || 'EMAIL_DELIVERY_FAILED',
                error: (sendRes && sendRes.error) || 'Unable to send password reset email right now.'
            };
        }

        await PatientPasswordResetToken.updateMany(
            {
                email: normalizedEmail,
                usedAt: null,
                _id: { $ne: record._id }
            },
            { $set: { usedAt: now } }
        );

        return {
            ok: true,
            statusCode: 200,
            data: {
                ok: true,
                message: 'If an account with that email exists, password reset instructions have been sent.',
                expiresInSec: ttlSec
            }
        };
    }

    async function resetPassword({ token, newPassword } = {}) {
        if (!ensureJwtConfigured()) {
            return {
                ok: false,
                statusCode: 503,
                code: 'PATIENT_AUTH_UNCONFIGURED',
                error: 'Patient authentication is not configured on the server.'
            };
        }

        const dbCheck = ensureDbReady();
        if (!dbCheck.ok) return dbCheck;

        const cleanToken = typeof token === 'string' ? token.trim() : '';
        if (!cleanToken) {
            return {
                ok: false,
                statusCode: 400,
                code: 'RESET_TOKEN_REQUIRED',
                error: 'Please enter the reset token from your email.'
            };
        }

        const pwCheck = validatePasswordStrength(newPassword);
        if (!pwCheck.ok) {
            return {
                ok: false,
                statusCode: 400,
                code: pwCheck.code,
                error: pwCheck.error
            };
        }

        const now = new Date();
        const incomingHash = hashTokenSha256(cleanToken, config.patientJwtSecret);
        const consumed = await PatientPasswordResetToken.findOneAndUpdate(
            {
                tokenHash: incomingHash,
                usedAt: null,
                expiresAt: { $gt: now }
            },
            { $set: { usedAt: now } },
            { new: true }
        );

        if (!consumed) {
            return {
                ok: false,
                statusCode: 400,
                code: 'RESET_TOKEN_INVALID_OR_EXPIRED',
                error: 'Reset token is invalid or has expired.'
            };
        }

        const patient = await Patient.findOne({ patientId: consumed.patientId });
        if (!patient) {
            return {
                ok: false,
                statusCode: 404,
                code: 'PATIENT_NOT_REGISTERED',
                error: 'Patient account no longer exists.'
            };
        }
        if (patient.status !== 'active') {
            return {
                ok: false,
                statusCode: 403,
                code: 'PATIENT_SUSPENDED',
                error: 'Your patient account is currently suspended.'
            };
        }

        patient.passwordHash = await bcrypt.hash(newPassword, getEmailRounds());
        await patient.save();

        await PatientSession.updateMany(
            {
                patientId: patient.patientId,
                revokedAt: null
            },
            {
                $set: {
                    revokedAt: now,
                    revokeReason: 'password_reset'
                }
            }
        );
        notifyRevoked(patient.patientId, null);

        return {
            ok: true,
            statusCode: 200,
            data: {
                ok: true,
                message: 'Password has been reset cleanly. Sign in with your new password.'
            }
        };
    }

    async function refreshTokens({ refreshToken } = {}) {
        if (!ensureJwtConfigured()) {
            return {
                ok: false,
                statusCode: 503,
                code: 'PATIENT_AUTH_UNCONFIGURED',
                error: 'Patient authentication is not configured on the server.'
            };
        }

        const dbCheck = ensureDbReady();
        if (!dbCheck.ok) return dbCheck;

        if (typeof refreshToken !== 'string' || !refreshToken.trim()) {
            return {
                ok: false,
                statusCode: 400,
                code: 'REFRESH_TOKEN_REQUIRED',
                error: 'Refresh token is required.'
            };
        }

        const verified = verifyPatientJwt(refreshToken, {
            expectedType: TOKEN_TYPE_REFRESH,
            config
        });
        if (!verified.ok) {
            return {
                ok: false,
                statusCode: verified.statusCode || 401,
                code: verified.code === 'PATIENT_TOKEN_EXPIRED' ? 'REFRESH_TOKEN_EXPIRED' : verified.code,
                error: verified.error
            };
        }

        const { payload } = verified;
        const session = await PatientSession.findOne({
            sessionId: payload.sid,
            patientId: payload.patientId
        });
        if (!session) {
            return {
                ok: false,
                statusCode: 401,
                code: 'SESSION_NOT_FOUND',
                error: 'Session no longer exists. Please sign in again.'
            };
        }

        const now = new Date();
        if (session.revokedAt) {
            return {
                ok: false,
                statusCode: 401,
                code: 'SESSION_REVOKED',
                error: 'Session has been revoked. Please sign in again.'
            };
        }

        if (session.expiresAt.getTime() <= now.getTime()) {
            await PatientSession.updateOne(
                { _id: session._id, revokedAt: null },
                { $set: { revokedAt: now, revokeReason: 'expired' } }
            );
            return {
                ok: false,
                statusCode: 401,
                code: 'REFRESH_TOKEN_EXPIRED',
                error: 'Refresh session expired. Please sign in again.'
            };
        }

        const incomingHash = hashTokenSha256(refreshToken, getRefreshSalt(config));
        const usedHashes = Array.isArray(session.usedTokenHashes) ? session.usedTokenHashes : [];
        const wasReused = usedHashes.some((h) => timingSafeEqualStr(h, incomingHash));

        if (wasReused) {
            await PatientSession.updateMany(
                {
                    patientId: session.patientId,
                    familyId: session.familyId,
                    revokedAt: null
                },
                {
                    $set: {
                        revokedAt: now,
                        revokeReason: 'refresh_token_reuse_detected'
                    }
                }
            );
            notifyRevoked(session.patientId, session.sessionId);
            return {
                ok: false,
                statusCode: 401,
                code: 'REFRESH_TOKEN_REUSED',
                error: 'Session invalidated due to refresh token reuse. Please sign in again.'
            };
        }

        if (!timingSafeEqualStr(session.currentTokenHash, incomingHash)) {
            return {
                ok: false,
                statusCode: 401,
                code: 'REFRESH_TOKEN_INVALID',
                error: 'Invalid refresh token.'
            };
        }

        const patient = await Patient.findOne({ patientId: payload.patientId });
        if (!patient || patient.status !== 'active') {
            await PatientSession.updateOne(
                { _id: session._id, revokedAt: null },
                { $set: { revokedAt: now, revokeReason: 'patient_inactive' } }
            );
            notifyRevoked(payload.patientId, session.sessionId);
            return {
                ok: false,
                statusCode: 403,
                code: 'PATIENT_SUSPENDED',
                error: 'Patient account is not active.'
            };
        }

        const nowSec = Math.floor(now.getTime() / 1000);
        const nextAccess = issuePatientAccessToken({
            patientId: patient.patientId,
            sessionId: session.sessionId,
            config,
            nowSec
        });
        const nextRefresh = issuePatientRefreshToken({
            patientId: patient.patientId,
            sessionId: session.sessionId,
            familyId: session.familyId,
            config,
            nowSec
        });
        const nextHash = hashTokenSha256(nextRefresh.token, getRefreshSalt(config));
        const nextExpiresAt = new Date((nowSec + nextRefresh.expiresInSec) * 1000);

        const rotated = await PatientSession.findOneAndUpdate(
            {
                _id: session._id,
                revokedAt: null,
                currentTokenHash: incomingHash
            },
            {
                $set: {
                    currentTokenHash: nextHash,
                    lastRefreshedAt: now,
                    expiresAt: nextExpiresAt
                },
                $push: {
                    usedTokenHashes: {
                        $each: [incomingHash],
                        $slice: -25
                    }
                }
            },
            { new: true }
        );

        if (!rotated) {
            return {
                ok: false,
                statusCode: 401,
                code: 'REFRESH_TOKEN_CONFLICT',
                error: 'Refresh token was already rotated or revoked. Please sign in again.'
            };
        }

        return {
            ok: true,
            statusCode: 200,
            data: {
                ok: true,
                ...buildAuthResponsePayload(patient, nextAccess, nextRefresh)
            }
        };
    }

    async function logoutSession({ patientId = null, sessionId = null, refreshToken = null } = {}) {
        const dbCheck = ensureDbReady();
        if (!dbCheck.ok) return dbCheck;

        let targetSessionId = sessionId;
        let targetPatientId = patientId;

        if ((!targetSessionId || !targetPatientId) && refreshToken) {
            const verified = verifyPatientJwt(refreshToken, {
                expectedType: TOKEN_TYPE_REFRESH,
                config,
                nowSec: 0
            });
            if (verified.ok) {
                targetSessionId = verified.payload.sid;
                targetPatientId = verified.payload.patientId;
            }
        }

        if (!targetSessionId || !targetPatientId) {
            return {
                ok: false,
                statusCode: 401,
                code: 'PATIENT_AUTH_REQUIRED',
                error: 'Valid patient session or refresh token required to log out.'
            };
        }

        const now = new Date();
        await PatientSession.updateOne(
            {
                sessionId: targetSessionId,
                patientId: targetPatientId,
                revokedAt: null
            },
            {
                $set: {
                    revokedAt: now,
                    revokeReason: 'logout'
                }
            }
        );

        notifyRevoked(targetPatientId, targetSessionId);

        return {
            ok: true,
            statusCode: 200,
            data: {
                ok: true,
                message: 'Logged out cleanly.'
            }
        };
    }

    async function logoutAllSessions({ patientId }) {
        const dbCheck = ensureDbReady();
        if (!dbCheck.ok) return dbCheck;

        const now = new Date();
        const result = await PatientSession.updateMany(
            {
                patientId,
                revokedAt: null
            },
            {
                $set: {
                    revokedAt: now,
                    revokeReason: 'logout_all'
                }
            }
        );

        notifyRevoked(patientId, null);

        return {
            ok: true,
            statusCode: 200,
            data: {
                ok: true,
                revokedCount: Number(result.modifiedCount || 0),
                message: 'All patient sessions have been signed out.'
            }
        };
    }

    async function verifyAccessSession(accessToken) {
        if (!ensureJwtConfigured()) {
            return {
                ok: false,
                statusCode: 503,
                code: 'PATIENT_AUTH_UNCONFIGURED',
                error: 'Patient authentication is not configured on the server.'
            };
        }

        const dbCheck = ensureDbReady();
        if (!dbCheck.ok) return dbCheck;

        const verified = verifyPatientJwt(accessToken, {
            expectedType: TOKEN_TYPE_ACCESS,
            config
        });
        if (!verified.ok) {
            return verified;
        }

        const { payload } = verified;
        const session = await PatientSession.findOne({
            sessionId: payload.sid,
            patientId: payload.patientId
        });
        if (!session || session.revokedAt || session.expiresAt.getTime() <= Date.now()) {
            return {
                ok: false,
                statusCode: 401,
                code: 'SESSION_REVOKED',
                error: 'Unauthorized: patient session is no longer active.'
            };
        }

        const patient = await Patient.findOne({ patientId: payload.patientId });
        if (!patient) {
            return {
                ok: false,
                statusCode: 403,
                code: 'PATIENT_NOT_REGISTERED',
                error: 'Access denied: patient record not found.'
            };
        }
        if (patient.status !== 'active') {
            return {
                ok: false,
                statusCode: 403,
                code: 'PATIENT_SUSPENDED',
                error: 'Access denied: patient account is suspended.'
            };
        }

        return {
            ok: true,
            patient,
            session,
            payload
        };
    }

    return {
        isConfigured: ensureJwtConfigured,
        registerPatient,
        loginPatient,
        getPasswordResetStatus,
        requestPasswordReset,
        resetPassword,
        refreshTokens,
        logoutSession,
        logoutAllSessions,
        verifyAccessSession,
        createSessionForPatient
    };
}

module.exports = {
    createPatientAuthService,
    validatePasswordStrength
};
