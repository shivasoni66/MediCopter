'use strict';

const express = require('express');

function createOperatorDeliveriesRoutes({ operatorDeliveryController, requireDb, requireOperatorAuth }) {
    const router = express.Router();

    if (requireOperatorAuth) router.use(requireOperatorAuth);
    router.use(requireDb);
    router.get('/', operatorDeliveryController.listDeliveries);
    router.post('/', operatorDeliveryController.createDelivery);
    router.get('/:deliveryId', operatorDeliveryController.getDeliveryById);
    router.patch('/:deliveryId/status', operatorDeliveryController.updateDeliveryStatus);
    router.post('/:deliveryId/cancel', operatorDeliveryController.cancelDelivery);

    return router;
}

module.exports = {
    createOperatorDeliveriesRoutes
};
