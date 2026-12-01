'use strict';

const express = require('express');

function createFlightsRoutes({ flightController, requireDb }) {
    const router = express.Router();

    router.use(requireDb);
    router.get('/', flightController.listFlights);
    router.get('/:id', flightController.getFlightById);

    return router;
}

module.exports = {
    createFlightsRoutes
};
