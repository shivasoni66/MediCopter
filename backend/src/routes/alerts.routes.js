'use strict';

const express = require('express');

function createAlertsRoutes({ alertController, requireDb, requireOperatorAuth }) {
    const router = express.Router();

    if (requireOperatorAuth) router.use(requireOperatorAuth);
    router.use(requireDb);
    router.get('/', alertController.listAlerts);
    router.patch('/:id/read', alertController.markAlertRead);

    return router;
}

module.exports = {
    createAlertsRoutes
};
