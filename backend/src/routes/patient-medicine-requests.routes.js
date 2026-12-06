'use strict';

const express = require('express');

function createPatientMedicineRequestsRoutes({
    patientMedicineRequestController,
    requireDb,
    requirePatientAuth,
    submitLimiter
}) {
    const router = express.Router();

    router.use(requirePatientAuth);
    router.use(requireDb);

    if (submitLimiter) {
        router.post('/', submitLimiter, patientMedicineRequestController.createRequest);
    } else {
        router.post('/', patientMedicineRequestController.createRequest);
    }
    router.get('/', patientMedicineRequestController.listMyRequests);
    router.get('/:requestId', patientMedicineRequestController.getMyRequestById);

    return router;
}

module.exports = {
    createPatientMedicineRequestsRoutes
};
