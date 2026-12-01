'use strict';

const express = require('express');

function createFlightsRoutes({ flightController, requireDb, requireOperatorAuth }) {
    const router = express.Router();

    if (requireOperatorAuth) router.use(requireOperatorAuth);
    router.use(requireDb);
    router.get('/', flightController.listFlights);
    router.get('/:id', flightController.getFlightById);

    return router;
}

module.exports = {
    createFlightsRoutes
};
