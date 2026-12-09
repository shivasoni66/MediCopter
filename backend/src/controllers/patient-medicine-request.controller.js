'use strict';

const { normalizeIdParam } = require('../utils/request-validation');

function createPatientMedicineRequestController({ medicineRequestService }) {
    async function createRequest(req, res, next) {
        try {
            const result = await medicineRequestService.createPatientRequest(
                req.patient.patientId,
                req.body
            );
            if (!result.ok) {
                return res.status(result.statusCode).json({
                    ok: false,
                    code: result.code,
                    error: result.error
                });
            }
            return res.status(201).json({
                ok: true,
                request: result.request
            });
        } catch (err) {
            return next(err);
        }
    }

    async function listMyRequests(req, res, next) {
        try {
            const page = req.query.page !== undefined ? Number(req.query.page) : 1;
            const limit = req.query.limit !== undefined ? Number(req.query.limit) : 20;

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

            const result = await medicineRequestService.listPatientRequests(
                req.patient.patientId,
                { page, limit }
            );
            return res.status(200).json({
                ok: true,
                count: result.requests.length,
                total: result.total,
                page: result.page,
                limit: result.limit,
                requests: result.requests
            });
        } catch (err) {
            return next(err);
        }
    }

    async function getMyRequestById(req, res, next) {
        try {
            const requestId = normalizeIdParam(req.params.requestId, 64);
            if (!requestId) {
                return res.status(400).json({
                    ok: false,
                    code: 'VALIDATION_ERROR',
                    error: 'Invalid medicine request identifier.'
                });
            }
            const request = await medicineRequestService.getPatientRequestById(
                req.patient.patientId,
                requestId
            );
            if (!request) {
                return res.status(404).json({
                    ok: false,
                    code: 'MEDICINE_REQUEST_NOT_FOUND',
                    error: 'Medicine request not found.'
                });
            }
            return res.status(200).json({
                ok: true,
                request
            });
        } catch (err) {
            return next(err);
        }
    }

    return {
        createRequest,
        listMyRequests,
        getMyRequestById
    };
}

module.exports = {
    createPatientMedicineRequestController
};
