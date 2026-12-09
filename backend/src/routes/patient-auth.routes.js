'use strict';

const express = require('express');

function createPatientAuthRoutes({
    patientAuthController,
    requireDb,
    requirePatientAuth,
    loginLimiter = null,
    registerLimiter = null,
    forgotPasswordLimiter = null,
    refreshLimiter = null
}) {
    const router = express.Router();

    const postRegisterHandlers = registerLimiter
        ? [registerLimiter, requireDb, patientAuthController.register]
        : [requireDb, patientAuthController.register];
    const postLoginHandlers = loginLimiter
        ? [loginLimiter, requireDb, patientAuthController.login]
        : [requireDb, patientAuthController.login];
    const postForgotHandlers = forgotPasswordLimiter
        ? [forgotPasswordLimiter, requireDb, patientAuthController.forgotPassword]
        : [requireDb, patientAuthController.forgotPassword];
    const postResetHandlers = forgotPasswordLimiter
        ? [forgotPasswordLimiter, requireDb, patientAuthController.resetPassword]
        : [requireDb, patientAuthController.resetPassword];
    const postRefreshHandlers = refreshLimiter
        ? [refreshLimiter, requireDb, patientAuthController.refresh]
        : [requireDb, patientAuthController.refresh];

    router.post('/register', ...postRegisterHandlers);
    router.post('/login', ...postLoginHandlers);
    router.get('/password-reset-status', patientAuthController.passwordResetStatus);
    router.post('/forgot-password', ...postForgotHandlers);
    router.post('/reset-password', ...postResetHandlers);
    router.post('/refresh', ...postRefreshHandlers);
    router.post('/logout', requireDb, patientAuthController.logout);
    router.post('/logout-all', requirePatientAuth, requireDb, patientAuthController.logoutAll);
    router.get('/me', requirePatientAuth, patientAuthController.getMe);

    return router;
}

module.exports = {
    createPatientAuthRoutes
};
