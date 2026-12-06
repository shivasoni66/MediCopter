'use strict';

const express = require('express');

function createOperatorMedicineRequestsRoutes({
    operatorMedicineRequestController,
    requireDb,
    requireOperatorAuth
}) {
    const router = express.Router();

    if (requireOperatorAuth) router.use(requireOperatorAuth);
    router.use(requireDb);
    router.get('/', operatorMedicineRequestController.listRequests);
    router.get('/:requestId', operatorMedicineRequestController.getRequestById);
    router.patch('/:requestId/status', operatorMedicineRequestController.updateRequestStatus);

    return router;
}

module.exports = {
    createOperatorMedicineRequestsRoutes
};
