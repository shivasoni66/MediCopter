'use strict';

const express = require('express');

function createAlertsRoutes({ alertController, requireDb }) {
    const router = express.Router();

    router.use(requireDb);
    router.get('/', alertController.listAlerts);
    router.patch('/:id/read', alertController.markAlertRead);

    return router;
}

module.exports = {
    createAlertsRoutes
};
