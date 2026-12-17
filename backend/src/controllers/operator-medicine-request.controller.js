'use strict';

const { normalizeIdParam } = require('../utils/request-validation');

function createOperatorMedicineRequestController({ medicineRequestService }) {
    async function listRequests(req, res, next) {
        try {
            const status = typeof req.query.status === 'string' && req.query.status.trim()
                ? req.query.status.trim().toLowerCase()
                : undefined;
            const medicineName = typeof req.query.medicineName === 'string' && req.query.medicineName.trim()
                ? req.query.medicineName.trim()
                : undefined;
            const requestId = typeof req.query.requestId === 'string' && req.query.requestId.trim()
                ? req.query.requestId.trim()
                : undefined;
            const search = typeof req.query.search === 'string' && req.query.search.trim()
                ? req.query.search.trim()
                : undefined;
            const dateFrom = typeof req.query.dateFrom === 'string' && req.query.dateFrom.trim()
                ? req.query.dateFrom.trim()
                : undefined;
            const dateTo = typeof req.query.dateTo === 'string' && req.query.dateTo.trim()
                ? req.query.dateTo.trim()
                : undefined;
            const sort = typeof req.query.sort === 'string' && req.query.sort.trim()
                ? req.query.sort.trim().toLowerCase()
                : undefined;

            const page = req.query.page !== undefined ? Number(req.query.page) : 1;
            const limit = req.query.limit !== undefined ? Number(req.query.limit) : 50;

            if (!Number.isInteger(page) || page < 1 || page > 10000) {
                return res.status(400).json({
                    ok: false,
                    code: 'VALIDATION_ERROR',
                    error: 'Query parameter page must be a positive integer.'
                });
            }
            if (!Number.isInteger(limit) || limit < 1 || limit > 200) {
                return res.status(400).json({
                    ok: false,
                    code: 'VALIDATION_ERROR',
                    error: 'Query parameter limit must be an integer between 1 and 200.'
                });
            }
            if (medicineName && medicineName.length > 120) {
                return res.status(400).json({
                    ok: false,
                    code: 'VALIDATION_ERROR',
                    error: 'Query parameter medicineName must not exceed 120 characters.'
                });
            }
            if (search && search.length > 120) {
                return res.status(400).json({
                    ok: false,
                    code: 'VALIDATION_ERROR',
                    error: 'Query parameter search must not exceed 120 characters.'
                });
            }

            const result = await medicineRequestService.listOperatorRequests({
                status,
                medicineName,
                requestId,
                search,
                dateFrom,
                dateTo,
                sort,
                page,
                limit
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
                count: result.requests.length,
                total: result.total,
                page: result.page,
                limit: result.limit,
                summary: result.summary,
                requests: result.requests
            });
        } catch (err) {
            return next(err);
        }
    }

    async function getRequestById(req, res, next) {
        try {
            const requestId = normalizeIdParam(req.params.requestId, 64);
            if (!requestId) {
                return res.status(400).json({
                    ok: false,
                    code: 'VALIDATION_ERROR',
                    error: 'Invalid medicine request identifier.'
                });
            }
            const request = await medicineRequestService.getOperatorRequestById(requestId);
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

    async function updateRequestStatus(req, res, next) {
        try {
            const requestId = normalizeIdParam(req.params.requestId, 64);
            if (!requestId) {
                return res.status(400).json({
                    ok: false,
                    code: 'VALIDATION_ERROR',
                    error: 'Invalid medicine request identifier.'
                });
            }
            const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {};
            const result = await medicineRequestService.updateRequestStatus({
                requestId,
                nextStatus: body.status,
                note: body.note,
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
                request: result.request
            });
        } catch (err) {
            return next(err);
        }
    }

    return {
        listRequests,
        getRequestById,
        updateRequestStatus
    };
}

module.exports = {
    createOperatorMedicineRequestController
};
