'use strict';

const MedicineRequest = require('../models/MedicineRequest');
const {
    MEDICINE_FORM_OPTIONS,
    QUANTITY_UNIT_OPTIONS,
    MEDICINE_REQUEST_STATUSES,
    REQUEST_ALLOWED_TRANSITIONS,
    INDIAN_PIN_CODE_REGEX,
    generateRequestId
} = require('../models/MedicineRequest');
const Patient = require('../models/Patient');
const { maskPhoneNumber } = require('../models/Patient');
const Delivery = require('../models/Delivery');
const { ACTIVE_DELIVERY_STATUSES } = require('../models/Delivery');
const { createLogger } = require('../utils/logger');

const log = createLogger('medicine-request-service');
const SORT_OPTIONS = Object.freeze(['newest', 'oldest', 'status']);

const REQUEST_FIELD_LIMITS = Object.freeze({
    medicineNameMin: 2,
    medicineNameMax: 120,
    strengthMax: 60,
    instructionsMax: 400,
    deliveryAddressMin: 5,
    deliveryAddressMax: 240,
    localityMin: 2,
    localityMax: 100,
    landmarkMax: 120,
    quantityMin: 1,
    quantityMax: 1000,
    operatorNoteMax: 240
});

const DEFAULT_STATUS_MESSAGES = Object.freeze({
    under_review: 'Medicine request is under review by operations.',
    approved: 'Medicine request has been approved for pharmacy preparation.',
    rejected: 'Medicine request could not be approved.',
    cancelled: 'Medicine request has been cancelled.',
    fulfilled: 'Medicine request has been marked as fulfilled.'
});

function sanitizeSingleLine(value) {
    if (typeof value !== 'string') return '';
    return value.replace(/\s+/g, ' ').trim();
}

function sanitizeOptionalText(value) {
    if (value === undefined || value === null) return null;
    if (typeof value !== 'string') return undefined;
    const trimmed = value.replace(/\r\n/g, '\n').trim();
    return trimmed.length > 0 ? trimmed : null;
}

function escapeRegExp(text) {
    return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function deriveOperatorActorLabel(operatorAuth) {
    if (!operatorAuth || !operatorAuth.ok) return 'Operator';
    if (operatorAuth.method === 'session' && operatorAuth.session && operatorAuth.session.sub) {
        const sub = String(operatorAuth.session.sub).trim().slice(0, 32);
        return `Operator (${sub})`;
    }
    return operatorAuth.method === 'token' ? 'Operator (Token)' : 'Operator';
}

function validateCreateRequestPayload(rawBody) {
    if (!rawBody || typeof rawBody !== 'object' || Array.isArray(rawBody)) {
        return { ok: false, statusCode: 400, code: 'VALIDATION_ERROR', error: 'Request body must be a JSON object.' };
    }

    const medicineName = sanitizeSingleLine(rawBody.medicineName);
    if (!medicineName) {
        return { ok: false, statusCode: 400, code: 'VALIDATION_ERROR', error: 'medicineName is required.' };
    }
    if (medicineName.length < REQUEST_FIELD_LIMITS.medicineNameMin || medicineName.length > REQUEST_FIELD_LIMITS.medicineNameMax) {
        return {
            ok: false,
            statusCode: 400,
            code: 'VALIDATION_ERROR',
            error: `medicineName must be between ${REQUEST_FIELD_LIMITS.medicineNameMin} and ${REQUEST_FIELD_LIMITS.medicineNameMax} characters.`
        };
    }

    const strength = sanitizeOptionalText(rawBody.strength);
    if (strength === undefined) {
        return { ok: false, statusCode: 400, code: 'VALIDATION_ERROR', error: 'strength must be a string when provided.' };
    }
    if (strength && strength.length > REQUEST_FIELD_LIMITS.strengthMax) {
        return {
            ok: false,
            statusCode: 400,
            code: 'VALIDATION_ERROR',
            error: `strength must not exceed ${REQUEST_FIELD_LIMITS.strengthMax} characters.`
        };
    }

    const medicineForm = typeof rawBody.medicineForm === 'string'
        ? rawBody.medicineForm.trim().toLowerCase()
        : '';
    if (!MEDICINE_FORM_OPTIONS.includes(medicineForm)) {
        return {
            ok: false,
            statusCode: 400,
            code: 'VALIDATION_ERROR',
            error: `medicineForm must be one of: ${MEDICINE_FORM_OPTIONS.join(', ')}.`
        };
    }

    const rawQty = rawBody.quantity;
    if (
        typeof rawQty === 'boolean' ||
        rawQty === null ||
        rawQty === undefined ||
        Array.isArray(rawQty) ||
        (typeof rawQty === 'object') ||
        rawQty === ''
    ) {
        return { ok: false, statusCode: 400, code: 'VALIDATION_ERROR', error: 'quantity is required.' };
    }
    const quantity = typeof rawQty === 'number' ? rawQty : Number(String(rawQty).trim());
    if (
        !Number.isFinite(quantity) ||
        !Number.isInteger(quantity) ||
        quantity < REQUEST_FIELD_LIMITS.quantityMin ||
        quantity > REQUEST_FIELD_LIMITS.quantityMax
    ) {
        return {
            ok: false,
            statusCode: 400,
            code: 'VALIDATION_ERROR',
            error: `quantity must be a whole number between ${REQUEST_FIELD_LIMITS.quantityMin} and ${REQUEST_FIELD_LIMITS.quantityMax}.`
        };
    }

    const quantityUnit = typeof rawBody.quantityUnit === 'string'
        ? rawBody.quantityUnit.trim().toLowerCase()
        : '';
    if (!QUANTITY_UNIT_OPTIONS.includes(quantityUnit)) {
        return {
            ok: false,
            statusCode: 400,
            code: 'VALIDATION_ERROR',
            error: `quantityUnit must be one of: ${QUANTITY_UNIT_OPTIONS.join(', ')}.`
        };
    }

    const instructions = sanitizeOptionalText(rawBody.instructions);
    if (instructions === undefined) {
        return { ok: false, statusCode: 400, code: 'VALIDATION_ERROR', error: 'instructions must be a string when provided.' };
    }
    if (instructions && instructions.length > REQUEST_FIELD_LIMITS.instructionsMax) {
        return {
            ok: false,
            statusCode: 400,
            code: 'VALIDATION_ERROR',
            error: `instructions must not exceed ${REQUEST_FIELD_LIMITS.instructionsMax} characters.`
        };
    }

    const deliveryAddress = sanitizeSingleLine(rawBody.deliveryAddress);
    if (!deliveryAddress) {
        return { ok: false, statusCode: 400, code: 'VALIDATION_ERROR', error: 'deliveryAddress is required.' };
    }
    if (
        deliveryAddress.length < REQUEST_FIELD_LIMITS.deliveryAddressMin ||
        deliveryAddress.length > REQUEST_FIELD_LIMITS.deliveryAddressMax
    ) {
        return {
            ok: false,
            statusCode: 400,
            code: 'VALIDATION_ERROR',
            error: `deliveryAddress must be between ${REQUEST_FIELD_LIMITS.deliveryAddressMin} and ${REQUEST_FIELD_LIMITS.deliveryAddressMax} characters.`
        };
    }

    const locality = sanitizeSingleLine(rawBody.locality);
    if (!locality) {
        return { ok: false, statusCode: 400, code: 'VALIDATION_ERROR', error: 'locality is required.' };
    }
    if (locality.length < REQUEST_FIELD_LIMITS.localityMin || locality.length > REQUEST_FIELD_LIMITS.localityMax) {
        return {
            ok: false,
            statusCode: 400,
            code: 'VALIDATION_ERROR',
            error: `locality must be between ${REQUEST_FIELD_LIMITS.localityMin} and ${REQUEST_FIELD_LIMITS.localityMax} characters.`
        };
    }

    const pinCode = typeof rawBody.pinCode === 'string' ? rawBody.pinCode.trim() : '';
    if (!INDIAN_PIN_CODE_REGEX.test(pinCode)) {
        return {
            ok: false,
            statusCode: 400,
            code: 'VALIDATION_ERROR',
            error: 'pinCode must be a valid 6-digit Indian PIN code.'
        };
    }

    const landmark = sanitizeOptionalText(rawBody.landmark);
    if (landmark === undefined) {
        return { ok: false, statusCode: 400, code: 'VALIDATION_ERROR', error: 'landmark must be a string when provided.' };
    }
    if (landmark && landmark.length > REQUEST_FIELD_LIMITS.landmarkMax) {
        return {
            ok: false,
            statusCode: 400,
            code: 'VALIDATION_ERROR',
            error: `landmark must not exceed ${REQUEST_FIELD_LIMITS.landmarkMax} characters.`
        };
    }

    return {
        ok: true,
        data: {
            medicineName,
            strength,
            medicineForm,
            quantity,
            quantityUnit,
            instructions,
            deliveryAddress,
            locality,
            pinCode,
            landmark
        }
    };
}

async function loadSafePatientSummaryMap(patientIds) {
    const cleanIds = [...new Set((patientIds || []).filter((id) => typeof id === 'string' && id.trim()))];
    if (!cleanIds.length) return new Map();

    const patients = await Patient.find(
        { patientId: { $in: cleanIds } },
        { patientId: 1, displayName: 1, phoneE164: 1, _id: 0 }
    ).lean();

    const map = new Map();
    for (const p of patients) {
        map.set(p.patientId, {
            displayName: p.displayName || null,
            phoneMasked: p.phoneE164 ? maskPhoneNumber(p.phoneE164) : null
        });
    }
    return map;
}

async function computeOperatorSummary() {
    const agg = await MedicineRequest.aggregate([
        { $group: { _id: '$status', count: { $sum: 1 } } }
    ]);
    const summary = {
        total: 0,
        pending_review: 0,
        under_review: 0,
        approved: 0,
        rejected: 0,
        cancelled: 0,
        fulfilled: 0
    };
    for (const row of agg) {
        if (row && typeof row._id === 'string' && Object.prototype.hasOwnProperty.call(summary, row._id)) {
            summary[row._id] = row.count;
        }
        if (row && typeof row.count === 'number') {
            summary.total += row.count;
        }
    }
    return summary;
}

function createMedicineRequestService({ idGenerator = generateRequestId, emitter = null, patientNotificationService = null } = {}) {
    async function createPatientRequest(patientId, rawBody) {
        const cleanPatientId = typeof patientId === 'string' ? patientId.trim() : '';
        if (!cleanPatientId) {
            return {
                ok: false,
                statusCode: 401,
                code: 'PATIENT_AUTH_REQUIRED',
                error: 'Patient authentication is required.'
            };
        }

        const validated = validateCreateRequestPayload(rawBody);
        if (!validated.ok) return validated;

        const now = new Date();
        for (let attempt = 0; attempt < 3; attempt += 1) {
            const requestId = idGenerator(now);
            try {
                const created = await MedicineRequest.create({
                    requestId,
                    patientId: cleanPatientId,
                    ...validated.data,
                    status: 'pending_review',
                    timeline: [
                        {
                            status: 'pending_review',
                            message: 'Medicine request submitted and awaiting review.',
                            timestamp: now
                        }
                    ]
                });
                log.info('Medicine request persisted', {
                    requestId: created.requestId,
                    patientId: created.patientId,
                    status: created.status
                });
                const patientJson = created.toPatientJson();
                if (emitter) {
                    try {
                        const summaryMap = await loadSafePatientSummaryMap([cleanPatientId]);
                        emitter.emit('medicine-request:updated', {
                            request: created.toOperatorJson(summaryMap.get(cleanPatientId) || null)
                        });
                    } catch (emitErr) {
                        log.warn('Non-fatal operator notification emit failure after saving medicine request', {
                            requestId: created.requestId,
                            error: emitErr && emitErr.message ? emitErr.message : String(emitErr)
                        });
                    }
                }
                if (patientNotificationService) {
                    try {
                        await patientNotificationService.notifyMedicineRequestEvent(created);
                    } catch (notifyErr) {
                        log.warn('Non-fatal patient notification failure after saving medicine request', {
                            requestId: created.requestId,
                            error: notifyErr && notifyErr.message ? notifyErr.message : String(notifyErr)
                        });
                    }
                }
                return { ok: true, request: patientJson };
            } catch (err) {
                const isDupRequestId =
                    err &&
                    err.code === 11000 &&
                    ((err.keyPattern && err.keyPattern.requestId) ||
                        String(err.message || '').includes('requestId'));
                if (isDupRequestId && attempt < 2) {
                    continue;
                }
                if (isDupRequestId) {
                    return {
                        ok: false,
                        statusCode: 409,
                        code: 'DUPLICATE_REQUEST_ID',
                        error: 'Could not allocate a unique request ID. Please try again.'
                    };
                }
                throw err;
            }
        }
    }

    async function listPatientRequests(patientId, { page = 1, limit = 20 } = {}) {
        const safePage = Math.max(1, Math.trunc(page));
        const safeLimit = Math.min(50, Math.max(1, Math.trunc(limit)));
        const skip = (safePage - 1) * safeLimit;
        const filter = { patientId };

        const [docs, total] = await Promise.all([
            MedicineRequest.find(filter)
                .sort({ createdAt: -1, requestId: -1 })
                .skip(skip)
                .limit(safeLimit),
            MedicineRequest.countDocuments(filter)
        ]);

        return {
            requests: docs.map((d) => d.toPatientJson()),
            total,
            page: safePage,
            limit: safeLimit
        };
    }

    async function getPatientRequestById(patientId, requestId) {
        const cleanReqId = typeof requestId === 'string' ? requestId.trim() : '';
        if (!cleanReqId) return null;
        const doc = await MedicineRequest.findOne({ requestId: cleanReqId, patientId });
        return doc ? doc.toPatientJson() : null;
    }

    async function listOperatorRequests({
        status,
        medicineName,
        requestId,
        search,
        dateFrom,
        dateTo,
        sort = 'newest',
        page = 1,
        limit = 50
    } = {}) {
        const cleanSort = typeof sort === 'string' && sort.trim() ? sort.trim().toLowerCase() : 'newest';
        if (!SORT_OPTIONS.includes(cleanSort)) {
            return {
                ok: false,
                statusCode: 400,
                code: 'VALIDATION_ERROR',
                error: `sort must be one of: ${SORT_OPTIONS.join(', ')}.`
            };
        }
        const sortSpec = cleanSort === 'oldest'
            ? { createdAt: 1, requestId: 1 }
            : cleanSort === 'status'
                ? { status: 1, createdAt: -1, requestId: -1 }
                : { createdAt: -1, requestId: -1 };
        const filter = {};
        if (status !== undefined) {
            if (!MEDICINE_REQUEST_STATUSES.includes(status)) {
                return {
                    ok: false,
                    statusCode: 400,
                    code: 'VALIDATION_ERROR',
                    error: `status must be one of: ${MEDICINE_REQUEST_STATUSES.join(', ')}.`
                };
            }
            filter.status = status;
        }
        if (requestId) {
            filter.requestId = requestId.trim();
        }
        if (medicineName) {
            const safeSearch = escapeRegExp(medicineName.trim());
            if (safeSearch) {
                filter.medicineName = { $regex: safeSearch, $options: 'i' };
            }
        }
        if (search) {
            const safeQuery = escapeRegExp(search.trim());
            if (safeQuery) {
                filter.$or = [
                    { requestId: { $regex: safeQuery, $options: 'i' } },
                    { medicineName: { $regex: safeQuery, $options: 'i' } }
                ];
            }
        }
        if (dateFrom !== undefined || dateTo !== undefined) {
            const createdFilter = {};
            if (dateFrom !== undefined) {
                const start = new Date(dateFrom);
                if (Number.isNaN(start.getTime())) {
                    return { ok: false, statusCode: 400, code: 'VALIDATION_ERROR', error: 'dateFrom must be a valid ISO date.' };
                }
                createdFilter.$gte = start;
            }
            if (dateTo !== undefined) {
                const end = new Date(dateTo);
                if (Number.isNaN(end.getTime())) {
                    return { ok: false, statusCode: 400, code: 'VALIDATION_ERROR', error: 'dateTo must be a valid ISO date.' };
                }
                createdFilter.$lte = end;
            }
            if (Object.keys(createdFilter).length) {
                filter.createdAt = createdFilter;
            }
        }

        const safePage = Math.max(1, Math.trunc(page));
        const safeLimit = Math.min(200, Math.max(1, Math.trunc(limit)));
        const skip = (safePage - 1) * safeLimit;

        const [docs, total, summary] = await Promise.all([
            MedicineRequest.find(filter)
                .sort(sortSpec)
                .skip(skip)
                .limit(safeLimit),
            MedicineRequest.countDocuments(filter),
            computeOperatorSummary()
        ]);

        const patientMap = await loadSafePatientSummaryMap(docs.map((d) => d.patientId));

        return {
            ok: true,
            requests: docs.map((d) => d.toOperatorJson(patientMap.get(d.patientId) || null)),
            total,
            page: safePage,
            limit: safeLimit,
            summary
        };
    }

    async function getOperatorRequestById(requestId) {
        const cleanReqId = typeof requestId === 'string' ? requestId.trim() : '';
        if (!cleanReqId) return null;
        const doc = await MedicineRequest.findOne({ requestId: cleanReqId });
        if (!doc) return null;
        const patientMap = await loadSafePatientSummaryMap([doc.patientId]);
        return doc.toOperatorJson(patientMap.get(doc.patientId) || null);
    }

    async function updateRequestStatus({ requestId, nextStatus, note, operatorAuth }) {
        const cleanReqId = typeof requestId === 'string' ? requestId.trim() : '';
        if (!cleanReqId) {
            return {
                ok: false,
                statusCode: 400,
                code: 'VALIDATION_ERROR',
                error: 'requestId is required.'
            };
        }

        const normalizedNext = typeof nextStatus === 'string' ? nextStatus.trim().toLowerCase() : '';
        if (!MEDICINE_REQUEST_STATUSES.includes(normalizedNext)) {
            return {
                ok: false,
                statusCode: 400,
                code: 'VALIDATION_ERROR',
                error: `status must be one of: ${MEDICINE_REQUEST_STATUSES.join(', ')}.`
            };
        }

        let cleanNote = null;
        if (note !== undefined && note !== null) {
            if (typeof note !== 'string') {
                return {
                    ok: false,
                    statusCode: 400,
                    code: 'VALIDATION_ERROR',
                    error: 'note must be a string when provided.'
                };
            }
            const trimmed = note.replace(/\r\n/g, '\n').trim();
            if (trimmed.length > REQUEST_FIELD_LIMITS.operatorNoteMax) {
                return {
                    ok: false,
                    statusCode: 400,
                    code: 'VALIDATION_ERROR',
                    error: `note must not exceed ${REQUEST_FIELD_LIMITS.operatorNoteMax} characters.`
                };
            }
            cleanNote = trimmed.length > 0 ? trimmed : null;
        }

        const doc = await MedicineRequest.findOne({ requestId: cleanReqId });
        if (!doc) {
            return {
                ok: false,
                statusCode: 404,
                code: 'MEDICINE_REQUEST_NOT_FOUND',
                error: 'Medicine request not found.'
            };
        }

        const allowed = REQUEST_ALLOWED_TRANSITIONS[doc.status];
        if (!allowed || !allowed.has(normalizedNext)) {
            return {
                ok: false,
                statusCode: 400,
                code: 'INVALID_STATUS_TRANSITION',
                error: `Cannot transition medicine request from '${doc.status}' to '${normalizedNext}'.`
            };
        }

        if (normalizedNext === 'fulfilled' || normalizedNext === 'cancelled') {
            const activeQuery = doc.deliveryId
                ? {
                    $or: [{ deliveryId: doc.deliveryId }, { medicineRequestId: doc.requestId }],
                    status: { $in: ACTIVE_DELIVERY_STATUSES }
                }
                : {
                    medicineRequestId: doc.requestId,
                    status: { $in: ACTIVE_DELIVERY_STATUSES }
                };
            const activeDelivery = await Delivery.findOne(activeQuery).lean();
            if (activeDelivery) {
                return {
                    ok: false,
                    statusCode: 409,
                    code: 'ACTIVE_DELIVERY_LINKED',
                    error: `Cannot manually mark medicine request '${doc.requestId}' as ${normalizedNext} while linked delivery '${activeDelivery.deliveryId}' is active (${activeDelivery.status}).`
                };
            }
        }

        const now = new Date();
        const message = cleanNote || DEFAULT_STATUS_MESSAGES[normalizedNext] || `Status updated to ${normalizedNext}.`;
        const actorLabel = deriveOperatorActorLabel(operatorAuth);

        const deliveryMatchClause = doc.deliveryId
            ? { deliveryId: doc.deliveryId }
            : { $or: [{ deliveryId: null }, { deliveryId: { $exists: false } }] };

        const updatedDoc = await MedicineRequest.findOneAndUpdate(
            {
                requestId: cleanReqId,
                status: doc.status,
                ...deliveryMatchClause
            },
            {
                $set: { status: normalizedNext },
                $push: {
                    timeline: {
                        status: normalizedNext,
                        message,
                        actor: actorLabel,
                        timestamp: now
                    }
                }
            },
            { new: true, runValidators: true }
        );

        if (!updatedDoc) {
            const latest = await MedicineRequest.findOne({ requestId: cleanReqId }).lean();
            if (!latest) {
                return {
                    ok: false,
                    statusCode: 404,
                    code: 'MEDICINE_REQUEST_NOT_FOUND',
                    error: 'Medicine request not found.'
                };
            }
            if ((normalizedNext === 'fulfilled' || normalizedNext === 'cancelled') && latest.deliveryId) {
                const activeDelivery = await Delivery.findOne({
                    deliveryId: latest.deliveryId,
                    status: { $in: ACTIVE_DELIVERY_STATUSES }
                }).lean();
                if (activeDelivery) {
                    return {
                        ok: false,
                        statusCode: 409,
                        code: 'ACTIVE_DELIVERY_LINKED',
                        error: `Cannot manually mark medicine request '${latest.requestId}' as ${normalizedNext} while linked delivery '${latest.deliveryId}' is active (${activeDelivery.status}).`
                    };
                }
            }
            return {
                ok: false,
                statusCode: 409,
                code: 'REQUEST_CONFLICT',
                error: `Medicine request '${cleanReqId}' changed concurrently (current status: '${latest.status}'); please refresh and retry.`
            };
        }

        const patientMap = await loadSafePatientSummaryMap([updatedDoc.patientId]);
        const operatorDto = updatedDoc.toOperatorJson(patientMap.get(updatedDoc.patientId) || null);
        const patientDto = updatedDoc.toPatientJson();

        if (emitter) {
            try {
                emitter.emit('medicine-request:patient_update', {
                    patientId: updatedDoc.patientId,
                    request: patientDto
                });
                emitter.emit('medicine-request:updated', {
                    request: operatorDto
                });
            } catch (emitErr) {
                log.warn('Non-fatal Socket.IO emit failure after medicine request status update', {
                    requestId: updatedDoc.requestId,
                    error: emitErr && emitErr.message ? emitErr.message : String(emitErr)
                });
            }
        }
        if (patientNotificationService) {
            try {
                await patientNotificationService.notifyMedicineRequestEvent(updatedDoc);
            } catch (notifyErr) {
                log.warn('Non-fatal patient notification failure after medicine request status update', {
                    requestId: updatedDoc.requestId,
                    error: notifyErr && notifyErr.message ? notifyErr.message : String(notifyErr)
                });
            }
        }

        return { ok: true, request: operatorDto };
    }

    return {
        createPatientRequest,
        listPatientRequests,
        getPatientRequestById,
        listOperatorRequests,
        getOperatorRequestById,
        updateRequestStatus
    };
}

module.exports = {
    REQUEST_FIELD_LIMITS,
    validateCreateRequestPayload,
    deriveOperatorActorLabel,
    loadSafePatientSummaryMap,
    createMedicineRequestService
};
