'use strict';

const mongoose = require('mongoose');
const Alert = require('../models/Alert');
const { formatTime } = require('../utils/telemetry-validator');
const { createLogger } = require('../utils/logger');

const log = createLogger('alert-service');

function createAlertService({ dbManager, onAlertNew, onAlertResolved }) {
    const activeKeysByDevice = new Map(); // deviceId -> Map(condKey -> alertJson)
    const inFlightRaises = new Map(); // `${deviceId}:${condKey}` -> Promise<alertJson>
    const cleanKeys = new Set(); // `${deviceId}:${condKey}` confirmed resolved/absent in DB
    const memoryAlerts = []; // bounded recent alert view when DB is offline or pre-DB
    let seq = 1;

    function nextAlertId() {
        const ts = Date.now().toString(36).toUpperCase();
        seq = (seq % 10000) + 1;
        return `ALT-${ts}-${String(seq).padStart(4, '0')}`;
    }

    function getActiveMap(deviceId) {
        if (!activeKeysByDevice.has(deviceId)) {
            activeKeysByDevice.set(deviceId, new Map());
        }
        return activeKeysByDevice.get(deviceId);
    }

    function markKeyClean(dedupKey) {
        if (!dedupKey) return;
        if (cleanKeys.size >= 500) {
            cleanKeys.clear();
        }
        cleanKeys.add(dedupKey);
    }

    function pushMemoryAlert(alertObj) {
        const idx = memoryAlerts.findIndex((a) => a.id === alertObj.id);
        if (idx >= 0) memoryAlerts[idx] = alertObj;
        else {
            memoryAlerts.unshift(alertObj);
            if (memoryAlerts.length > 100) memoryAlerts.pop();
        }
    }

    async function raiseConditionAlert({
        deviceId = 'MEDICOPTER-01',
        condKey = null,
        level = 'info',
        title,
        message,
        relatedHardware = 'Flight System',
        relatedMission = 'None'
    }) {
        const activeMap = getActiveMap(deviceId);
        if (condKey && activeMap.has(condKey)) {
            return activeMap.get(condKey);
        }

        const dedupKey = condKey ? `${deviceId}:${condKey}` : null;
        if (dedupKey && inFlightRaises.has(dedupKey)) {
            return inFlightRaises.get(dedupKey);
        }

        const execRaise = async () => {
            if (condKey) {
                cleanKeys.delete(dedupKey);
                if (activeMap.has(condKey)) {
                    return activeMap.get(condKey);
                }
                if (dbManager.getStatus().connected) {
                    try {
                        const openInDb = await Alert.findOne({ deviceId, condKey, resolved: false }).sort({ createdAt: -1 });
                        if (openInDb) {
                            const existingJson = openInDb.toApiJson();
                            activeMap.set(condKey, existingJson);
                            pushMemoryAlert(existingJson);
                            return existingJson;
                        }
                    } catch (err) {
                        log.warn('Alert lookup in MongoDB skipped/failed', { error: err.message });
                    }
                }
            }

            const now = new Date();
            const docData = {
                alertId: nextAlertId(),
                deviceId,
                condKey,
                level,
                title,
                message,
                relatedHardware,
                relatedMission,
                time: formatTime(now),
                resolved: false,
                resolvedAt: null,
                resolvedDate: null,
                read: false
            };

            let out = {
                id: docData.alertId,
                mongoId: null,
                deviceId: docData.deviceId,
                condKey: docData.condKey,
                level: docData.level,
                title: docData.title,
                message: docData.message,
                relatedHardware: docData.relatedHardware,
                relatedMission: docData.relatedMission,
                time: docData.time,
                resolved: false,
                resolvedAt: null,
                resolvedDate: null,
                read: false,
                readAt: null,
                createdAt: now.toISOString()
            };

            if (dbManager.getStatus().connected) {
                try {
                    const created = await Alert.create(docData);
                    out = created.toApiJson();
                } catch (err) {
                    log.warn('Alert MongoDB persistence skipped/failed', { error: err.message });
                }
            }

            if (condKey) {
                activeMap.set(condKey, out);
            }
            pushMemoryAlert(out);
            if (typeof onAlertNew === 'function') onAlertNew(out);
            return out;
        };

        if (!dedupKey) {
            return execRaise();
        }
        const promise = execRaise().finally(() => {
            inFlightRaises.delete(dedupKey);
        });
        inFlightRaises.set(dedupKey, promise);
        return promise;
    }

    async function resolveConditionAlert(deviceId = 'MEDICOPTER-01', condKey) {
        if (!condKey) return null;
        const dedupKey = `${deviceId}:${condKey}`;
        if (inFlightRaises.has(dedupKey)) {
            await inFlightRaises.get(dedupKey).catch(() => {});
        }
        const activeMap = getActiveMap(deviceId);
        let existing = activeMap.get(condKey);
        const now = new Date();
        const resolvedAt = formatTime(now);

        if (!existing) {
            if (cleanKeys.has(dedupKey) || !dbManager.getStatus().connected) {
                return null;
            }
            try {
                const openInDb = await Alert.findOne({ deviceId, condKey, resolved: false }).sort({ createdAt: -1 });
                if (!openInDb) {
                    markKeyClean(dedupKey);
                    return null;
                }
                existing = openInDb.toApiJson();
            } catch (err) {
                log.warn('Failed to query open alert in MongoDB', { error: err.message });
                return null;
            }
        }

        activeMap.delete(condKey);
        markKeyClean(dedupKey);
        existing.resolved = true;
        existing.resolvedAt = resolvedAt;
        existing.resolvedDate = now.toISOString();
        existing.read = true;
        pushMemoryAlert(existing);

        if (dbManager.getStatus().connected) {
            try {
                await Alert.updateMany(
                    { deviceId, condKey, resolved: false },
                    { $set: { resolved: true, resolvedAt, resolvedDate: now, read: true, readAt: now } }
                );
            } catch (err) {
                log.warn('Failed to update resolved alert in MongoDB', { error: err.message });
            }
        }

        if (typeof onAlertResolved === 'function') onAlertResolved(existing);
        return existing;
    }

    async function resolveConnectionAlerts(deviceId = 'MEDICOPTER-01') {
        const a = await resolveConditionAlert(deviceId, 'esp32_connecting');
        const b = await resolveConditionAlert(deviceId, 'esp32_disconnected');
        return [a, b].filter(Boolean);
    }

    async function listAlerts({ deviceId, level, unread, limit = 100 } = {}) {
        const safeLimit = Math.min(200, Math.max(1, Number(limit) || 100));
        if (!dbManager.getStatus().connected) {
            throw Object.assign(new Error('MongoDB Atlas is unavailable.'), { code: 'DB_UNAVAILABLE', statusCode: 503 });
        }
        const query = {};
        if (deviceId) query.deviceId = deviceId;
        if (level && ['info', 'warning', 'critical'].includes(level)) query.level = level;
        if (unread === 'true' || unread === true) {
            query.read = false;
            query.resolved = false;
        }
        const docs = await Alert.find(query).sort({ createdAt: -1 }).limit(safeLimit);
        return docs.map((d) => d.toApiJson());
    }

    async function markAlertRead(id) {
        if (!dbManager.getStatus().connected) {
            throw Object.assign(new Error('MongoDB Atlas is unavailable.'), { code: 'DB_UNAVAILABLE', statusCode: 503 });
        }
        const filter = mongoose.Types.ObjectId.isValid(id) ? { $or: [{ _id: id }, { alertId: id }] } : { alertId: id };
        const updated = await Alert.findOneAndUpdate(
            filter,
            { $set: { read: true, readAt: new Date() } },
            { new: true }
        );
        if (!updated) return null;
        const json = updated.toApiJson();
        pushMemoryAlert(json);
        return json;
    }

    function getRecentMemoryAlerts(deviceId) {
        return deviceId ? memoryAlerts.filter((a) => a.deviceId === deviceId) : [...memoryAlerts];
    }

    return {
        raiseConditionAlert,
        resolveConditionAlert,
        resolveConnectionAlerts,
        listAlerts,
        markAlertRead,
        getRecentMemoryAlerts
    };
}

module.exports = {
    createAlertService
};
