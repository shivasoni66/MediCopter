'use strict';

const { normalizeIdParam } = require('../utils/request-validation');

function createFlightController({ flightService }) {
    async function listFlights(req, res, next) {
        try {
            const deviceId = typeof req.query.deviceId === 'string' && req.query.deviceId.trim() ? req.query.deviceId.trim() : undefined;
            const limit = req.query.limit !== undefined ? Number(req.query.limit) : 100;
            if (!Number.isInteger(limit) || limit < 1 || limit > 200) {
                return res.status(400).json({ ok: false, error: 'limit must be integer 1..200', code: 'VALIDATION_ERROR' });
            }
            const flights = await flightService.listFlights({ deviceId, limit });
            return res.status(200).json({ ok: true, count: flights.length, flights });
        } catch (err) {
            return next(err);
        }
    }

    async function getFlightById(req, res, next) {
        try {
            const flightId = normalizeIdParam(req.params.id, 64);
            if (!flightId) {
                return res.status(400).json({ ok: false, error: 'Invalid flight identifier.', code: 'VALIDATION_ERROR' });
            }
            const flight = await flightService.getFlightById(flightId);
            if (!flight) {
                return res.status(404).json({ ok: false, error: 'Flight record not found.', code: 'FLIGHT_NOT_FOUND' });
            }
            return res.status(200).json({ ok: true, flight });
        } catch (err) {
            return next(err);
        }
    }

    return {
        listFlights,
        getFlightById
    };
}

module.exports = {
    createFlightController
};
