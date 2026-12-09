'use strict';

const { normalizeIdParam } = require('../utils/request-validation');

function createPatientDeliveryController({ deliveryService }) {
    async function getCurrentDelivery(req, res, next) {
        try {
            const patientId = req.patient.patientId;
            const delivery = await deliveryService.getPatientCurrentDelivery(patientId);
            return res.status(200).json({
                ok: true,
                hasActiveDelivery: Boolean(delivery),
                delivery
            });
        } catch (err) {
            return next(err);
        }
    }

    async function getDeliveryHistory(req, res, next) {
        try {
            const rawPage = req.query.page;
            const rawLimit = req.query.limit;
            const page = rawPage !== undefined ? Number(rawPage) : 1;
            const limit = rawLimit !== undefined ? Number(rawLimit) : 20;

            if (!Number.isInteger(page) || page < 1 || page > 10000) {
                return res.status(400).json({
                    ok: false,
                    code: 'VALIDATION_ERROR',
                    error: 'Query parameter page must be a positive integer.'
                });
            }
            if (!Number.isInteger(limit) || limit < 1 || limit > 50) {
                return res.status(400).json({
                    ok: false,
                    code: 'VALIDATION_ERROR',
                    error: 'Query parameter limit must be an integer between 1 and 50.'
                });
            }

            const result = await deliveryService.getPatientDeliveryHistory(req.patient.patientId, { page, limit });
            return res.status(200).json({
                ok: true,
                count: result.deliveries.length,
                total: result.total,
                page: result.page,
                limit: result.limit,
                deliveries: result.deliveries
            });
        } catch (err) {
            return next(err);
        }
    }

    async function getDeliveryById(req, res, next) {
        try {
            const deliveryId = normalizeIdParam(req.params.deliveryId, 64);
            if (!deliveryId) {
                return res.status(400).json({ ok: false, code: 'VALIDATION_ERROR', error: 'Invalid delivery identifier.' });
            }
            const delivery = await deliveryService.getPatientDeliveryById(req.patient.patientId, deliveryId);
            if (!delivery) {
                return res.status(404).json({
                    ok: false,
                    code: 'DELIVERY_NOT_FOUND',
                    error: 'Delivery not found.'
                });
            }
            return res.status(200).json({
                ok: true,
                delivery
            });
        } catch (err) {
            return next(err);
        }
    }

    return {
        getCurrentDelivery,
        getDeliveryHistory,
        getDeliveryById
    };
}

module.exports = {
    createPatientDeliveryController
};
