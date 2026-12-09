'use strict';

const { normalizeIdParam } = require('../utils/request-validation');

function createAlertController({ alertService }) {
    async function listAlerts(req, res, next) {
        try {
            const deviceId = typeof req.query.deviceId === 'string' && req.query.deviceId.trim() ? req.query.deviceId.trim() : undefined;
            const level = typeof req.query.level === 'string' ? req.query.level.trim() : undefined;
            const unread = req.query.unread;
            const limit = req.query.limit !== undefined ? Number(req.query.limit) : 100;
            if (!Number.isInteger(limit) || limit < 1 || limit > 200) {
                return res.status(400).json({ ok: false, error: 'limit must be integer 1..200', code: 'VALIDATION_ERROR' });
            }
            const alerts = await alertService.listAlerts({ deviceId, level, unread, limit });
            return res.status(200).json({ ok: true, count: alerts.length, alerts });
        } catch (err) {
            return next(err);
        }
    }

    async function markAlertRead(req, res, next) {
        try {
            const alertId = normalizeIdParam(req.params.id, 64);
            if (!alertId) {
                return res.status(400).json({ ok: false, error: 'Invalid alert identifier.', code: 'VALIDATION_ERROR' });
            }
            const updated = await alertService.markAlertRead(alertId);
            if (!updated) {
                return res.status(404).json({ ok: false, error: 'Alert not found.', code: 'ALERT_NOT_FOUND' });
            }
            return res.status(200).json({ ok: true, alert: updated });
        } catch (err) {
            return next(err);
        }
    }

    return {
        listAlerts,
        markAlertRead
    };
}

module.exports = {
    createAlertController
};
