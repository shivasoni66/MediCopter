'use strict';

const express = require('express');

function createPatientNotificationsRoutes({
    patientNotificationController,
    requireDb,
    requirePatientAuth
}) {
    const router = express.Router();

    router.use(requirePatientAuth);
    router.use(requireDb);

    router.get('/', patientNotificationController.listMyNotifications);
    router.patch('/read-all', patientNotificationController.markAllRead);
    router.patch('/:notificationId/read', patientNotificationController.markRead);

    return router;
}

module.exports = {
    createPatientNotificationsRoutes
};
