'use strict';

const { extractBearerToken } = require('../middleware/patient-auth');

function createPatientAuthController({ patientAuthService }) {
    async function register(req, res, next) {
        try {
            const body = req.body && typeof req.body === 'object' ? req.body : {};
            const result = await patientAuthService.registerPatient({
                name: body.name,
                displayName: body.displayName,
                email: body.email,
                password: body.password,
                languagePref: body.languagePref
            });

            if (!result.ok) {
                return res.status(result.statusCode || 400).json({
                    ok: false,
                    code: result.code,
                    error: result.error
                });
            }

            return res.status(result.statusCode || 201).json(result.data);
        } catch (err) {
            return next(err);
        }
    }

    async function login(req, res, next) {
        try {
            const body = req.body && typeof req.body === 'object' ? req.body : {};
            const result = await patientAuthService.loginPatient({
                email: body.email,
                password: body.password
            });

            if (!result.ok) {
                return res.status(result.statusCode || 401).json({
                    ok: false,
                    code: result.code,
                    error: result.error
                });
            }

            return res.status(result.statusCode || 200).json(result.data);
        } catch (err) {
            return next(err);
        }
    }

    function passwordResetStatus(req, res) {
        const result = patientAuthService.getPasswordResetStatus();
        return res.status(result.statusCode || 200).json(result.data);
    }

    async function forgotPassword(req, res, next) {
        try {
            const body = req.body && typeof req.body === 'object' ? req.body : {};
            const result = await patientAuthService.requestPasswordReset({
                email: body.email,
                clientIp: req.ip || ''
            });

            if (!result.ok) {
                return res.status(result.statusCode || 503).json({
                    ok: false,
                    code: result.code,
                    error: result.error
                });
            }

            return res.status(result.statusCode || 200).json(result.data);
        } catch (err) {
            return next(err);
        }
    }

    async function resetPassword(req, res, next) {
        try {
            const body = req.body && typeof req.body === 'object' ? req.body : {};
            const result = await patientAuthService.resetPassword({
                token: body.token,
                newPassword: body.newPassword !== undefined ? body.newPassword : body.password
            });

            if (!result.ok) {
                return res.status(result.statusCode || 400).json({
                    ok: false,
                    code: result.code,
                    error: result.error
                });
            }

            return res.status(result.statusCode || 200).json(result.data);
        } catch (err) {
            return next(err);
        }
    }

    async function refresh(req, res, next) {
        try {
            const body = req.body && typeof req.body === 'object' ? req.body : {};
            const result = await patientAuthService.refreshTokens({
                refreshToken: typeof body.refreshToken === 'string' ? body.refreshToken : ''
            });

            if (!result.ok) {
                return res.status(result.statusCode || 401).json({
                    ok: false,
                    code: result.code,
                    error: result.error
                });
            }

            return res.status(result.statusCode || 200).json(result.data);
        } catch (err) {
            return next(err);
        }
    }

    async function logout(req, res, next) {
        try {
            const body = req.body && typeof req.body === 'object' ? req.body : {};
            const bearerToken = extractBearerToken(req);

            let patientId = null;
            let sessionId = null;
            if (bearerToken) {
                const verified = await patientAuthService.verifyAccessSession(bearerToken);
                if (verified.ok) {
                    patientId = verified.patient.patientId;
                    sessionId = verified.session.sessionId;
                }
            }

            const result = await patientAuthService.logoutSession({
                patientId,
                sessionId,
                refreshToken: typeof body.refreshToken === 'string' ? body.refreshToken : ''
            });

            if (!result.ok) {
                return res.status(result.statusCode || 401).json({
                    ok: false,
                    code: result.code,
                    error: result.error
                });
            }

            return res.status(result.statusCode || 200).json(result.data);
        } catch (err) {
            return next(err);
        }
    }

    async function logoutAll(req, res, next) {
        try {
            const result = await patientAuthService.logoutAllSessions({
                patientId: req.patient.patientId
            });
            if (!result.ok) {
                return res.status(result.statusCode || 500).json({
                    ok: false,
                    code: result.code,
                    error: result.error
                });
            }
            return res.status(result.statusCode || 200).json(result.data);
        } catch (err) {
            return next(err);
        }
    }

    function getMe(req, res) {
        return res.status(200).json({
            ok: true,
            patient: req.patient.toSafeProfileJson()
        });
    }

    return {
        register,
        login,
        passwordResetStatus,
        forgotPassword,
        resetPassword,
        refresh,
        logout,
        logoutAll,
        getMe
    };
}

module.exports = {
    createPatientAuthController
};
