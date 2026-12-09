'use strict';

const { normalizeIdParam } = require('../utils/request-validation');

function createOperatorDeliveryController({ deliveryService }) {
    async function listDeliveries(req, res, next) {
        try {
            const status = typeof req.query.status === 'string' && req.query.status.trim() ? req.query.status.trim() : undefined;
            const deviceId = typeof req.query.deviceId === 'string' && req.query.deviceId.trim() ? req.query.deviceId.trim() : undefined;
            const patientId = typeof req.query.patientId === 'string' && req.query.patientId.trim() ? req.query.patientId.trim() : undefined;
            const medicineRequestId = typeof req.query.medicineRequestId === 'string' && req.query.medicineRequestId.trim() ? req.query.medicineRequestId.trim() : undefined;
            const limit = req.query.limit !== undefined ? Number(req.query.limit) : 100;
            if (!Number.isInteger(limit) || limit < 1 || limit > 200) {
                return res.status(400).json({
                    ok: false,
                    code: 'VALIDATION_ERROR',
                    error: 'Query parameter limit must be an integer between 1 and 200.'
                });
            }
            const deliveries = await deliveryService.listOperatorDeliveries({ status, deviceId, patientId, medicineRequestId, limit });
            return res.status(200).json({ ok: true, count: deliveries.length, deliveries });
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
            const delivery = await deliveryService.getOperatorDeliveryById(deliveryId);
            if (!delivery) {
                return res.status(404).json({ ok: false, code: 'DELIVERY_NOT_FOUND', error: 'Delivery not found.' });
            }
            return res.status(200).json({ ok: true, delivery });
        } catch (err) {
            return next(err);
        }
    }

    async function createDelivery(req, res, next) {
        try {
            const result = await deliveryService.createAssignment(req.body, {
                operatorAuth: req.operatorAuth
            });
            if (!result.ok) {
                return res.status(result.statusCode).json({
                    ok: false,
                    code: result.code,
                    error: result.error
                });
            }
            return res.status(201).json({
                ok: true,
                delivery: result.delivery.toOperatorJson()
            });
        } catch (err) {
            return next(err);
        }
    }

    async function updateDeliveryStatus(req, res, next) {
        try {
            const deliveryId = normalizeIdParam(req.params.deliveryId, 64);
            if (!deliveryId) {
                return res.status(400).json({ ok: false, code: 'VALIDATION_ERROR', error: 'Invalid delivery identifier.' });
            }
            const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
            const result = await deliveryService.updateStatus({
                deliveryId,
                nextStatus: body.status,
                note: body.note,
                reason: body.reason,
                operatorAuth: req.operatorAuth
            });
            if (!result.ok) {
                return res.status(result.statusCode).json({
                    ok: false,
                    code: result.code,
                    error: result.error
                });
            }
            return res.status(200).json({
                ok: true,
                delivery: result.delivery.toOperatorJson()
            });
        } catch (err) {
            return next(err);
        }
    }

    async function cancelDelivery(req, res, next) {
        try {
            const deliveryId = normalizeIdParam(req.params.deliveryId, 64);
            if (!deliveryId) {
                return res.status(400).json({ ok: false, code: 'VALIDATION_ERROR', error: 'Invalid delivery identifier.' });
            }
            const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
            const result = await deliveryService.updateStatus({
                deliveryId,
                nextStatus: 'cancelled',
                note: body.note,
                reason: body.reason,
                operatorAuth: req.operatorAuth
            });
            if (!result.ok) {
                return res.status(result.statusCode).json({
                    ok: false,
                    code: result.code,
                    error: result.error
                });
            }
            return res.status(200).json({
                ok: true,
                delivery: result.delivery.toOperatorJson()
            });
        } catch (err) {
            return next(err);
        }
    }

    return {
        listDeliveries,
        getDeliveryById,
        createDelivery,
        updateDeliveryStatus,
        cancelDelivery
    };
}

module.exports = {
    createOperatorDeliveryController
};
