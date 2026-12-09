'use strict';

const PatientNotification = require('../models/PatientNotification');
const { generateNotificationId, NOTIFICATION_SEVERITY_OPTIONS } = require('../models/PatientNotification');
const { createLogger } = require('../utils/logger');

const log = createLogger('patient-notifications');

function createPatientNotificationService({ emitter = null, dbManager = null } = {}) {
    async function createNotification({
        patientId,
        dedupKey = null,
        title,
        message,
        severity = 'info',
        deliveryId = null,
        requestId = null
    }) {
        if (!patientId || !title || !message) return null;
        if (dbManager && !dbManager.getStatus().connected) return null;

        const cleanSeverity = NOTIFICATION_SEVERITY_OPTIONS.includes(severity) ? severity : 'info';
        const notificationId = generateNotificationId();
        try {
            const doc = await PatientNotification.create({
                notificationId,
                patientId: String(patientId).trim(),
                dedupKey: dedupKey ? String(dedupKey).trim().slice(0, 120) : null,
                title: String(title).trim().slice(0, 140),
                message: String(message).trim().slice(0, 400),
                severity: cleanSeverity,
                deliveryId: deliveryId ? String(deliveryId).trim() : null,
                requestId: requestId ? String(requestId).trim() : null,
                isRead: false,
                readAt: null
            });

            const dto = doc.toPatientJson();
            if (emitter) {
                emitter.emit('patient-notification:created', {
                    patientId: doc.patientId,
                    notification: dto
                });
            }
            return dto;
        } catch (err) {
            // Duplicate dedupKey means this milestone notification was already persisted for the patient
            if (err && err.code === 11000) {
                return null;
            }
            log.warn('Failed creating patient notification', {
                patientId,
                dedupKey,
                error: err.message
            });
            return null;
        }
    }

    async function notifyMedicineRequestEvent(requestDoc, statusOverride = null) {
        if (!requestDoc || !requestDoc.patientId || !requestDoc.requestId) return null;
        const status = statusOverride || requestDoc.status;
        const medicineName = requestDoc.medicineName || 'medicine';
        const requestId = requestDoc.requestId;

        let title = 'Medicine request updated';
        let message = `Your request (${requestId}) for ${medicineName} status changed to ${status}.`;
        let severity = 'info';

        switch (status) {
            case 'pending_review':
                title = 'Request submitted';
                message = `Your request (${requestId}) for ${medicineName} was submitted for medical review.`;
                severity = 'info';
                break;
            case 'under_review':
                title = 'Request under review';
                message = `Your request (${requestId}) for ${medicineName} is currently under review.`;
                severity = 'info';
                break;
            case 'approved':
                title = 'Request approved';
                message = `Your request (${requestId}) for ${medicineName} has been approved for delivery assignment.`;
                severity = 'success';
                break;
            case 'rejected': {
                const reasonText = requestDoc.rejectionReason ? `: ${requestDoc.rejectionReason}` : '.';
                title = 'Request declined';
                message = `Your request (${requestId}) for ${medicineName} could not be approved${reasonText}`;
                severity = 'alert';
                break;
            }
            case 'cancelled':
                title = 'Request cancelled';
                message = `Your request (${requestId}) for ${medicineName} was cancelled.`;
                severity = 'warning';
                break;
            case 'fulfilled':
                title = 'Request fulfilled';
                message = `Your medicine request (${requestId}) for ${medicineName} has been fulfilled.`;
                severity = 'success';
                break;
            default:
                break;
        }

        return createNotification({
            patientId: requestDoc.patientId,
            dedupKey: `req:${requestId}:${status}`,
            title,
            message,
            severity,
            deliveryId: requestDoc.deliveryId || null,
            requestId
        });
    }

    async function notifyDeliveryEvent(deliveryDoc, statusOverride = null) {
        if (!deliveryDoc || !deliveryDoc.patientId || !deliveryDoc.deliveryId) return null;
        const status = statusOverride || deliveryDoc.status;
        const deliveryId = deliveryDoc.deliveryId;
        const payload = deliveryDoc.payloadName || 'medicine payload';

        let title = 'Delivery update';
        let message = `Delivery ${deliveryId} updated to ${status}.`;
        let severity = 'info';

        switch (status) {
            case 'assigned':
                title = 'Delivery scheduled';
                message = `Delivery ${deliveryId} (${payload}) is scheduled and awaiting dispatch.`;
                severity = 'info';
                break;
            case 'approved':
                title = 'Dispatch cleared';
                message = `Delivery ${deliveryId} (${payload}) passed pre-flight safety verification.`;
                severity = 'info';
                break;
            case 'dispatched':
                title = 'Drone dispatched';
                message = `Delivery ${deliveryId} has been dispatched toward your delivery point.`;
                severity = 'info';
                break;
            case 'in_transit':
                title = 'Delivery in transit';
                message = `Delivery ${deliveryId} is actively in transit. Track live drone position on the map.`;
                severity = 'info';
                break;
            case 'arrived':
                title = 'Delivery arriving';
                message = `Delivery ${deliveryId} has reached the drop zone. Please stand clear during release.`;
                severity = 'success';
                break;
            case 'completed':
                title = 'Delivery completed';
                message = `Delivery ${deliveryId} (${payload}) has been completed.`;
                severity = 'success';
                break;
            case 'cancelled': {
                const reasonText = deliveryDoc.cancellationReason ? ` (${deliveryDoc.cancellationReason})` : '';
                title = 'Delivery cancelled';
                message = `Delivery ${deliveryId} was cancelled${reasonText}.`;
                severity = 'warning';
                break;
            }
            default:
                break;
        }

        return createNotification({
            patientId: deliveryDoc.patientId,
            dedupKey: `del:${deliveryId}:${status}`,
            title,
            message,
            severity,
            deliveryId,
            requestId: deliveryDoc.medicineRequestId || null
        });
    }

    async function listPatientNotifications(patientId, { limit = 50 } = {}) {
        const cleanLimit = Math.min(100, Math.max(1, Math.trunc(Number(limit) || 50)));
        const [docs, unreadCount] = await Promise.all([
            PatientNotification.find({ patientId })
                .sort({ createdAt: -1 })
                .limit(cleanLimit),
            PatientNotification.countDocuments({ patientId, isRead: false })
        ]);
        return {
            notifications: docs.map((d) => d.toPatientJson()),
            unreadCount
        };
    }

    async function markNotificationRead(patientId, notificationId) {
        const cleanId = typeof notificationId === 'string' ? notificationId.trim() : '';
        if (!cleanId) {
            return {
                ok: false,
                statusCode: 400,
                code: 'VALIDATION_ERROR',
                error: 'notificationId is required.'
            };
        }

        const now = new Date();
        const existing = await PatientNotification.findOne({
            notificationId: cleanId,
            patientId
        });
        if (!existing) {
            return {
                ok: false,
                statusCode: 404,
                code: 'NOTIFICATION_NOT_FOUND',
                error: 'Notification not found.'
            };
        }

        if (!existing.isRead) {
            existing.isRead = true;
            existing.readAt = now;
            await existing.save();
        }

        const unreadCount = await PatientNotification.countDocuments({ patientId, isRead: false });
        return {
            ok: true,
            notification: existing.toPatientJson(),
            unreadCount
        };
    }

    async function markAllNotificationsRead(patientId) {
        const now = new Date();
        const result = await PatientNotification.updateMany(
            { patientId, isRead: false },
            { $set: { isRead: true, readAt: now } }
        );
        return {
            ok: true,
            updatedCount: Number(result.modifiedCount || 0),
            unreadCount: 0
        };
    }

    return {
        createNotification,
        notifyMedicineRequestEvent,
        notifyDeliveryEvent,
        listPatientNotifications,
        markNotificationRead,
        markAllNotificationsRead
    };
}

module.exports = {
    createPatientNotificationService
};
