'use strict';

const mongoose = require('mongoose');
const Delivery = require('../models/Delivery');
const {
    ACTIVE_DELIVERY_STATUSES,
    TERMINAL_DELIVERY_STATUSES,
    ALL_DELIVERY_STATUSES,
    ALLOWED_STATUS_TRANSITIONS,
    generateDeliveryId
} = require('../models/Delivery');
const Patient = require('../models/Patient');
const Mission = require('../models/Mission');
const { validFiniteNumber } = require('../utils/telemetry-validator');
const { createLogger } = require('../utils/logger');

const log = createLogger('delivery-service');

function isValidCoordinatePair(lat, lng) {
    const vLat = validFiniteNumber(lat, -90, 90);
    const vLng = validFiniteNumber(lng, -180, 180);
    if (vLat === null || vLng === null) return false;
    if (vLat === 0 && vLng === 0) return false;
    return true;
}

function buildSanitizedTracking(delivery, telemetryService) {
    const isActiveDelivery = ACTIVE_DELIVERY_STATUSES.includes(delivery.status);
    if (!isActiveDelivery || !telemetryService) {
        return {
            available: false,
            state: 'OFFLINE',
            lat: null,
            lng: null,
            heading: null,
            updatedAt: null
        };
    }

    const snap = telemetryService.getLatestSnapshot(delivery.deviceId);
    if (!snap) {
        return {
            available: false,
            state: 'OFFLINE',
            lat: null,
            lng: null,
            heading: null,
            updatedAt: null
        };
    }

    const wsOpen = snap.wsStatusLabel === 'OPEN' && snap.connectionState !== 'disconnected';
    const liveCoordValid = snap.isLiveGps === true && isValidCoordinatePair(snap.lat, snap.lng);

    if (wsOpen && liveCoordValid) {
        const updateMs = typeof snap.lastGpsAt === 'number'
            ? snap.lastGpsAt
            : typeof snap.lastPacketAt === 'number'
                ? snap.lastPacketAt
                : Date.now();
        const heading = validFiniteNumber(snap.heading, 0, 360);
        return {
            available: true,
            state: 'LIVE',
            lat: snap.lat,
            lng: snap.lng,
            heading: heading !== null ? Math.round(heading) : null,
            updatedAt: new Date(updateMs).toISOString()
        };
    }

    const lastCoord = Array.isArray(snap.lastKnownCoord) && snap.lastKnownCoord.length === 2
        ? snap.lastKnownCoord
        : null;
    const assignedAtMs = delivery.assignedAt instanceof Date ? delivery.assignedAt.getTime() : 0;
    const hasMemoryCoordForDelivery =
        lastCoord &&
        isValidCoordinatePair(lastCoord[0], lastCoord[1]) &&
        typeof snap.lastKnownCoordAtMs === 'number' &&
        snap.lastKnownCoordAtMs >= assignedAtMs;

    const persistedAtMs = delivery.lastKnownAt instanceof Date ? delivery.lastKnownAt.getTime() : null;
    const hasPersistedCoordForDelivery =
        !hasMemoryCoordForDelivery &&
        isValidCoordinatePair(delivery.lastKnownLat, delivery.lastKnownLng) &&
        typeof persistedAtMs === 'number' &&
        persistedAtMs >= assignedAtMs;

    const hasRecentCoordForDelivery = hasMemoryCoordForDelivery || hasPersistedCoordForDelivery;
    const fallbackLat = hasMemoryCoordForDelivery
        ? lastCoord[0]
        : hasPersistedCoordForDelivery
            ? delivery.lastKnownLat
            : null;
    const fallbackLng = hasMemoryCoordForDelivery
        ? lastCoord[1]
        : hasPersistedCoordForDelivery
            ? delivery.lastKnownLng
            : null;
    const lastKnownIso = hasMemoryCoordForDelivery
        ? new Date(snap.lastKnownCoordAtMs).toISOString()
        : hasPersistedCoordForDelivery
            ? new Date(persistedAtMs).toISOString()
            : null;

    if (!wsOpen) {
        return {
            available: false,
            state: 'OFFLINE',
            lat: fallbackLat,
            lng: fallbackLng,
            heading: null,
            updatedAt: lastKnownIso
        };
    }

    // WS is open, telemetry or GPS is stale or has No Fix
    const trackingState = (snap.isStale || snap.isGpsStale || hasRecentCoordForDelivery) ? 'STALE' : 'OFFLINE';
    return {
        available: false,
        state: trackingState,
        lat: fallbackLat,
        lng: fallbackLng,
        heading: null,
        updatedAt: lastKnownIso
    };
}

function toPatientDeliveryJson(delivery, telemetryService) {
    return {
        deliveryId: delivery.deliveryId,
        status: delivery.status,
        title: delivery.title,
        payloadSummary: delivery.payloadSummary,
        destination: {
            name: delivery.destinationName,
            lat: delivery.destinationLat,
            lng: delivery.destinationLng
        },
        assignedAt: delivery.assignedAt ? delivery.assignedAt.toISOString() : null,
        dispatchedAt: delivery.dispatchedAt ? delivery.dispatchedAt.toISOString() : null,
        completedAt: delivery.completedAt ? delivery.completedAt.toISOString() : null,
        cancelledAt: delivery.cancelledAt ? delivery.cancelledAt.toISOString() : null,
        updatedAt: delivery.updatedAt ? delivery.updatedAt.toISOString() : null,
        tracking: buildSanitizedTracking(delivery, telemetryService),
        timeline: Array.isArray(delivery.timeline)
            ? delivery.timeline.map((t) => ({
                status: t.status,
                message: t.message,
                timestamp: t.timestamp ? new Date(t.timestamp).toISOString() : null
            }))
            : []
    };
}

function defaultStatusMessage(status) {
    switch (status) {
        case 'assigned':
            return 'Medical delivery assigned.';
        case 'approved':
            return 'Delivery approved for dispatch.';
        case 'dispatched':
            return 'MEDICOPTER dispatched for delivery.';
        case 'in_transit':
            return 'MEDICOPTER is en route to destination.';
        case 'arrived':
            return 'MEDICOPTER arrived at destination.';
        case 'completed':
            return 'Medical delivery completed.';
        case 'cancelled':
            return 'Medical delivery cancelled.';
        default:
            return 'Delivery status updated.';
    }
}

function createDeliveryService({ config, telemetryService, emitter }) {
    let indexesReadyPromise = null;
    function ensureDeliveryIndexes() {
        if (!indexesReadyPromise) {
            indexesReadyPromise = Delivery.init().catch((err) => {
                indexesReadyPromise = null;
                throw err;
            });
        }
        return indexesReadyPromise;
    }

    function emitPatientDeliveryUpdate(deliveryDoc) {
        if (!emitter || !deliveryDoc) return;
        emitter.emit('delivery:patient_update', {
            patientId: deliveryDoc.patientId,
            delivery: toPatientDeliveryJson(deliveryDoc, telemetryService)
        });
    }

    async function createAssignment(input) {
        await ensureDeliveryIndexes();
        if (!input || typeof input !== 'object' || Array.isArray(input)) {
            return { ok: false, statusCode: 400, code: 'VALIDATION_ERROR', error: 'Request body must be a JSON object.' };
        }

        const patientId = typeof input.patientId === 'string' ? input.patientId.trim() : '';
        const missionIdInput = typeof input.missionId === 'string' ? input.missionId.trim() : '';
        const explicitDeviceId = typeof input.deviceId === 'string' ? input.deviceId.trim() : '';
        const initialStatus = input.status !== undefined ? String(input.status).trim() : 'assigned';

        if (!patientId || patientId.length > 48) {
            return { ok: false, statusCode: 400, code: 'VALIDATION_ERROR', error: 'patientId is required (1..48 chars).' };
        }
        if (!missionIdInput || missionIdInput.length > 40) {
            return { ok: false, statusCode: 400, code: 'VALIDATION_ERROR', error: 'missionId is required (1..40 chars).' };
        }
        if (!['assigned', 'approved', 'dispatched'].includes(initialStatus)) {
            return {
                ok: false,
                statusCode: 400,
                code: 'VALIDATION_ERROR',
                error: 'Initial delivery status must be assigned, approved, or dispatched.'
            };
        }

        const patient = await Patient.findOne({ patientId });
        if (!patient) {
            return { ok: false, statusCode: 404, code: 'PATIENT_NOT_FOUND', error: `Patient '${patientId}' not found.` };
        }
        if (patient.status !== 'active') {
            return { ok: false, statusCode: 409, code: 'PATIENT_SUSPENDED', error: `Patient '${patientId}' is suspended.` };
        }

        const missionFilter = mongoose.Types.ObjectId.isValid(missionIdInput)
            ? { $or: [{ _id: missionIdInput }, { missionId: missionIdInput }] }
            : { missionId: missionIdInput };
        const mission = await Mission.findOne(missionFilter);
        if (!mission) {
            return { ok: false, statusCode: 404, code: 'MISSION_NOT_FOUND', error: `Mission '${missionIdInput}' not found.` };
        }
        if (mission.status === 'Cancelled' || mission.status === 'Completed') {
            return {
                ok: false,
                statusCode: 409,
                code: 'MISSION_UNAVAILABLE',
                error: `Mission '${mission.missionId}' is ${mission.status} and cannot be assigned.`
            };
        }

        const resolvedDeviceId = explicitDeviceId || mission.deviceId || config.defaultDeviceId;
        if (!Array.isArray(config.allowedDeviceIds) || !config.allowedDeviceIds.includes(resolvedDeviceId)) {
            return {
                ok: false,
                statusCode: 400,
                code: 'INVALID_DEVICE_ID',
                error: `Device '${resolvedDeviceId}' is not authorized in system configuration.`
            };
        }

        const title = typeof input.title === 'string' && input.title.trim()
            ? input.title.trim().slice(0, 140)
            : mission.title;
        const payloadSummary = typeof input.payloadSummary === 'string' && input.payloadSummary.trim()
            ? input.payloadSummary.trim().slice(0, 140)
            : mission.payloadName;

        const [existingForPatient, existingForDevice] = await Promise.all([
            Delivery.findOne({ patientId: patient.patientId, status: { $in: ACTIVE_DELIVERY_STATUSES } }),
            Delivery.findOne({ deviceId: resolvedDeviceId, status: { $in: ACTIVE_DELIVERY_STATUSES } })
        ]);
        if (existingForPatient) {
            return {
                ok: false,
                statusCode: 409,
                code: 'PATIENT_HAS_ACTIVE_DELIVERY',
                error: `Patient '${patient.patientId}' already has an active delivery assignment.`
            };
        }
        if (existingForDevice) {
            return {
                ok: false,
                statusCode: 409,
                code: 'DEVICE_HAS_ACTIVE_DELIVERY',
                error: `Device '${resolvedDeviceId}' is already assigned to an active delivery.`
            };
        }

        const now = new Date();
        let deliveryId = generateDeliveryId(now);
        while (await Delivery.exists({ deliveryId })) {
            deliveryId = generateDeliveryId(now);
        }

        try {
            const created = await Delivery.create({
                deliveryId,
                patientId: patient.patientId,
                missionId: mission.missionId,
                deviceId: resolvedDeviceId,
                title,
                payloadSummary,
                destinationName: mission.destinationName,
                destinationLat: mission.lat,
                destinationLng: mission.lng,
                status: initialStatus,
                assignedAt: now,
                dispatchedAt: initialStatus === 'dispatched' ? now : null,
                timeline: [
                    {
                        status: initialStatus,
                        message: defaultStatusMessage(initialStatus),
                        timestamp: now
                    }
                ]
            });

            log.info('Operator assigned delivery to patient', {
                deliveryId: created.deliveryId,
                patientId: created.patientId,
                missionId: created.missionId,
                deviceId: created.deviceId,
                status: created.status
            });
            emitPatientDeliveryUpdate(created);
            return { ok: true, delivery: created };
        } catch (err) {
            if (err && err.code === 11000) {
                return {
                    ok: false,
                    statusCode: 409,
                    code: 'DELIVERY_CONFLICT',
                    error: 'Concurrent delivery conflict: patient or device already has an active assignment.'
                };
            }
            throw err;
        }
    }

    async function updateStatus({ deliveryId, nextStatus, note, reason }) {
        const targetStatus = typeof nextStatus === 'string' ? nextStatus.trim() : '';
        if (!ALL_DELIVERY_STATUSES.includes(targetStatus)) {
            return { ok: false, statusCode: 400, code: 'VALIDATION_ERROR', error: 'Invalid delivery status.' };
        }

        const existing = await Delivery.findOne({ deliveryId });
        if (!existing) {
            return { ok: false, statusCode: 404, code: 'DELIVERY_NOT_FOUND', error: 'Delivery not found.' };
        }

        const allowedNext = ALLOWED_STATUS_TRANSITIONS[existing.status];
        if (!allowedNext || !allowedNext.has(targetStatus)) {
            return {
                ok: false,
                statusCode: 409,
                code: 'INVALID_STATUS_TRANSITION',
                error: `Cannot transition delivery from '${existing.status}' to '${targetStatus}'.`
            };
        }

        const now = new Date();
        existing.status = targetStatus;
        if ((targetStatus === 'dispatched' || targetStatus === 'in_transit') && !existing.dispatchedAt) {
            existing.dispatchedAt = now;
        }
        if (targetStatus === 'completed') {
            existing.completedAt = now;
        }
        if (targetStatus === 'cancelled') {
            existing.cancelledAt = now;
            if (typeof reason === 'string' && reason.trim()) {
                existing.cancellationReason = reason.trim().slice(0, 240);
            }
        }

        const message = typeof note === 'string' && note.trim()
            ? note.trim().slice(0, 240)
            : targetStatus === 'cancelled' && existing.cancellationReason
                ? `Delivery cancelled: ${existing.cancellationReason}`
                : defaultStatusMessage(targetStatus);

        existing.timeline.unshift({
            status: targetStatus,
            message,
            timestamp: now
        });
        if (existing.timeline.length > 50) {
            existing.timeline = existing.timeline.slice(0, 50);
        }

        await existing.save();
        log.info('Delivery status updated', {
            deliveryId: existing.deliveryId,
            status: existing.status
        });
        emitPatientDeliveryUpdate(existing);
        return { ok: true, delivery: existing };
    }

    async function getPatientCurrentDelivery(patientId) {
        const doc = await Delivery.findOne({
            patientId,
            status: { $in: ACTIVE_DELIVERY_STATUSES }
        }).sort({ assignedAt: -1 });
        if (!doc) return null;
        return toPatientDeliveryJson(doc, telemetryService);
    }

    async function getPatientDeliveryById(patientId, deliveryId) {
        const cleanId = typeof deliveryId === 'string' ? deliveryId.trim() : '';
        if (!cleanId) return null;
        // Strict server-side ownership query: never expose unowned records
        const doc = await Delivery.findOne({ deliveryId: cleanId, patientId });
        if (!doc) return null;
        return toPatientDeliveryJson(doc, telemetryService);
    }

    async function getPatientDeliveryHistory(patientId, { page = 1, limit = 20 } = {}) {
        const safePage = Math.max(1, Number(page) || 1);
        const safeLimit = Math.min(50, Math.max(1, Number(limit) || 20));
        const query = {
            patientId,
            status: { $in: TERMINAL_DELIVERY_STATUSES }
        };
        const [total, docs] = await Promise.all([
            Delivery.countDocuments(query),
            Delivery.find(query)
                .sort({ updatedAt: -1 })
                .skip((safePage - 1) * safeLimit)
                .limit(safeLimit)
        ]);
        return {
            total,
            page: safePage,
            limit: safeLimit,
            deliveries: docs.map((d) => toPatientDeliveryJson(d, telemetryService))
        };
    }

    async function listOperatorDeliveries({ status, deviceId, patientId, limit = 100 } = {}) {
        const safeLimit = Math.min(200, Math.max(1, Number(limit) || 100));
        const query = {};
        if (status && ALL_DELIVERY_STATUSES.includes(status)) query.status = status;
        if (deviceId) query.deviceId = deviceId;
        if (patientId) query.patientId = patientId;
        const docs = await Delivery.find(query).sort({ updatedAt: -1 }).limit(safeLimit);
        return docs.map((d) => d.toOperatorJson());
    }

    async function getOperatorDeliveryById(deliveryId) {
        const doc = await Delivery.findOne({ deliveryId });
        return doc ? doc.toOperatorJson() : null;
    }

    async function findActiveDeliveriesForDevice(deviceId) {
        if (!deviceId) return [];
        return Delivery.find({
            deviceId,
            status: { $in: ACTIVE_DELIVERY_STATUSES }
        });
    }

    const lastPersistByDevice = new Map();

    async function persistLastKnownTracking(deviceId, snap) {
        if (!deviceId || !snap || snap.isLiveGps !== true || !isValidCoordinatePair(snap.lat, snap.lng)) {
            return;
        }
        if (mongoose.connection.readyState !== 1) return;

        const nowMs = Date.now();
        const prev = lastPersistByDevice.get(deviceId);
        if (prev && nowMs - prev.savedAtMs < 5000) {
            return;
        }

        const gpsAtMs = typeof snap.lastGpsAt === 'number'
            ? snap.lastGpsAt
            : typeof snap.lastKnownCoordAtMs === 'number'
                ? snap.lastKnownCoordAtMs
                : nowMs;

        lastPersistByDevice.set(deviceId, { savedAtMs: nowMs, lat: snap.lat, lng: snap.lng });
        try {
            await Delivery.updateMany(
                { deviceId, status: { $in: ACTIVE_DELIVERY_STATUSES } },
                {
                    $set: {
                        lastKnownLat: snap.lat,
                        lastKnownLng: snap.lng,
                        lastKnownAt: new Date(gpsAtMs)
                    }
                }
            );
        } catch (err) {
            log.warn('Failed persisting last known delivery tracking', { deviceId, error: err.message });
        }
    }

    return {
        createAssignment,
        updateStatus,
        getPatientCurrentDelivery,
        getPatientDeliveryById,
        getPatientDeliveryHistory,
        listOperatorDeliveries,
        getOperatorDeliveryById,
        findActiveDeliveriesForDevice,
        persistLastKnownTracking,
        toPatientDeliveryJson
    };
}

module.exports = {
    createDeliveryService,
    isValidCoordinatePair,
    buildSanitizedTracking
};
