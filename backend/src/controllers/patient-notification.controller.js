'use strict';

function createPatientNotificationController({ patientNotificationService }) {
    async function listMyNotifications(req, res, next) {
        try {
            const result = await patientNotificationService.listPatientNotifications(req.patient.patientId, {
                limit: req.query.limit
            });
            return res.status(200).json({
                ok: true,
                ...result
            });
        } catch (err) {
            return next(err);
        }
    }

    async function markRead(req, res, next) {
        try {
            const result = await patientNotificationService.markNotificationRead(
                req.patient.patientId,
                req.params.notificationId
            );
            if (!result.ok) {
                return res.status(result.statusCode).json({
                    ok: false,
                    code: result.code,
                    error: result.error
                });
            }
            return res.status(200).json({
                ok: true,
                notification: result.notification,
                unreadCount: result.unreadCount
            });
        } catch (err) {
            return next(err);
        }
    }

    async function markAllRead(req, res, next) {
        try {
            const result = await patientNotificationService.markAllNotificationsRead(req.patient.patientId);
            return res.status(200).json(result);
        } catch (err) {
            return next(err);
        }
    }

    return {
        listMyNotifications,
        markRead,
        markAllRead
    };
}

module.exports = {
    createPatientNotificationController
};
