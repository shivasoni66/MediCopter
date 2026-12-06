'use strict';

const express = require('express');

function createPatientDeliveriesRoutes({ patientDeliveryController, requireDb, requirePatientAuth }) {
    const router = express.Router();

    router.use(requirePatientAuth);
    router.use(requireDb);
    router.get('/current', patientDeliveryController.getCurrentDelivery);
    router.get('/history', patientDeliveryController.getDeliveryHistory);
    router.get('/:deliveryId', patientDeliveryController.getDeliveryById);

    return router;
}

module.exports = {
    createPatientDeliveriesRoutes
};
