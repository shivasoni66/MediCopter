'use strict';

const express = require('express');

function createPatientAuthRoutes({ patientAuthController, requirePatientAuth }) {
    const router = express.Router();

    router.get('/me', requirePatientAuth, patientAuthController.getMe);

    return router;
}

module.exports = {
    createPatientAuthRoutes
};
