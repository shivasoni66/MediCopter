'use strict';

const mongoose = require('mongoose');
const Mission = require('../models/Mission');
const Delivery = require('../models/Delivery');
const { ACTIVE_DELIVERY_STATUSES } = require('../models/Delivery');
const { formatTime } = require('../utils/telemetry-validator');
const { normalizeIdParam } = require('../utils/request-validation');

const VALID_PRIORITIES = new Set(['Critical', 'Urgent', 'Routine']);
const VALID_STATUSES = new Set(['Saved Config', 'Pending', 'Active', 'Completed', 'Cancelled']);

function buildMissionFilter(id) {
    return mongoose.Types.ObjectId.isValid(id) ? { $or: [{ _id: id }, { missionId: id }] } : { missionId: id };
}

function parseStrictFinite(v) {
    if (typeof v === 'number') return Number.isFinite(v) ? v : NaN;
    if (typeof v === 'string' && v.trim() !== '') {
        const n = Number(v.trim());
        return Number.isFinite(n) ? n : NaN;
    }
    return NaN;
}

function validateMissionPayload(body, isUpdate = false) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
        return { ok: false, error: 'Request body must be a JSON object.' };
    }
    const errors = [];
    const data = {};

    if (!isUpdate || body.title !== undefined) {
        const title = typeof body.title === 'string' ? body.title.trim() : '';
        if (!title || title.length > 140) errors.push('title is required (1..140 chars)');
        else data.title = title;
    }

    if (!isUpdate || body.destinationName !== undefined) {
        const dest = typeof body.destinationName === 'string' ? body.destinationName.trim() : '';
        if (!dest || dest.length > 140) errors.push('destinationName is required (1..140 chars)');
        else data.destinationName = dest;
    }

    if (!isUpdate || body.lat !== undefined) {
        const lat = parseStrictFinite(body.lat);
        if (!Number.isFinite(lat) || lat < -90 || lat > 90) errors.push('lat must be a finite number between -90 and 90');
        else data.lat = lat;
    }

    if (!isUpdate || body.lng !== undefined) {
        const lng = parseStrictFinite(body.lng);
        if (!Number.isFinite(lng) || lng < -180 || lng > 180) errors.push('lng must be a finite number between -180 and 180');
        else data.lng = lng;
    }

    if (!isUpdate || body.payloadName !== undefined) {
        const payloadName = typeof body.payloadName === 'string' ? body.payloadName.trim() : '';
        if (!payloadName || payloadName.length > 140) errors.push('payloadName is required (1..140 chars)');
        else data.payloadName = payloadName;
    }

    if (body.priority !== undefined) {
        if (!VALID_PRIORITIES.has(body.priority)) errors.push('priority must be Critical, Urgent, or Routine');
        else data.priority = body.priority;
    }

    if (body.status !== undefined) {
        if (!VALID_STATUSES.has(body.status)) errors.push('status must be Saved Config, Pending, Active, Completed, or Cancelled');
        else data.status = body.status;
    }

    if (body.deviceId !== undefined) {
        const dev = typeof body.deviceId === 'string' ? body.deviceId.trim() : '';
        if (!dev || dev.length > 64) errors.push('deviceId must be a non-empty string (<=64 chars)');
        else data.deviceId = dev;
    }

    if (body.waypoints !== undefined) {
        if (!Array.isArray(body.waypoints)) {
            errors.push('waypoints must be an array');
        } else if (body.waypoints.length > 50) {
            errors.push('waypoints cannot exceed 50 items');
        } else {
            const cleanWps = [];
            for (const wp of body.waypoints) {
                const wLat = wp ? parseStrictFinite(wp.lat) : NaN;
                const wLng = wp ? parseStrictFinite(wp.lng) : NaN;
                if (!wp || typeof wp !== 'object' || !Number.isFinite(wLat) || !Number.isFinite(wLng)) {
                    errors.push('each waypoint must include finite numeric lat and lng');
                    break;
                }
                if (wLat < -90 || wLat > 90 || wLng < -180 || wLng > 180) {
                    errors.push('waypoint coordinates out of range');
                    break;
                }
                cleanWps.push({
                    lat: wLat,
                    lng: wLng,
                    label: typeof wp.label === 'string' && wp.label.trim() ? wp.label.trim().slice(0, 120) : 'Waypoint'
                });
            }
            data.waypoints = cleanWps;
        }
    }

    if (isUpdate && errors.length === 0 && Object.keys(data).length === 0) {
        errors.push('update payload must specify at least one modifiable mission field');
    }

    return errors.length > 0 ? { ok: false, error: errors.join('; ') } : { ok: true, data };
}

function createMissionController({ config, emitter, flightService = null }) {
    async function nextMissionId() {
        const docs = await Mission.find({}, { missionId: 1 }).sort({ createdAt: -1 }).limit(500).lean();
        let maxNum = docs.length;
        for (const doc of docs) {
            const m = typeof doc.missionId === 'string' ? doc.missionId.match(/^OP-(\d+)$/) : null;
            if (m) {
                const n = Number(m[1]);
                if (Number.isFinite(n) && n > maxNum) maxNum = n;
            }
        }
        let n = maxNum + 1;
        while (await Mission.exists({ missionId: `OP-${String(n).padStart(3, '0')}` })) {
            n += 1;
        }
        return `OP-${String(n).padStart(3, '0')}`;
    }

    async function stopOtherActiveMissions(deviceId, excludeMissionId) {
        if (!flightService) return;
        const otherActives = await Mission.find({
            deviceId,
            status: 'Active',
            missionId: { $ne: excludeMissionId }
        });
        for (const other of otherActives) {
            await flightService.stopMissionSession(other, {
                markStatusInDb: true,
                nextStatus: 'Completed'
            });
            const refreshed = await Mission.findOne({ missionId: other.missionId }).select('-routePoints');
            if (refreshed) {
                emitter.emit('mission:update', { action: 'updated', mission: refreshed.toApiJson() });
            }
        }
        const memSess = flightService.getActiveMissionSession ? flightService.getActiveMissionSession(deviceId) : null;
        if (memSess && memSess.missionId !== excludeMissionId) {
            await flightService.stopMissionSessionById(deviceId, memSess.missionId, {
                markStatusInDb: true,
                nextStatus: 'Completed'
            });
        }
    }

    async function listMissions(req, res, next) {
        try {
            const query = {};
            if (typeof req.query.deviceId === 'string' && req.query.deviceId.trim()) {
                query.deviceId = req.query.deviceId.trim();
            }
            const docs = await Mission.find(query).select('-routePoints').sort({ createdAt: -1 }).limit(100);
            res.status(200).json({ ok: true, missions: docs.map((d) => d.toApiJson()) });
        } catch (err) {
            next(err);
        }
    }

    async function getMissionById(req, res, next) {
        try {
            const missionParam = normalizeIdParam(req.params.id, 64);
            if (!missionParam) {
                return res.status(400).json({ ok: false, error: 'Invalid mission identifier.', code: 'VALIDATION_ERROR' });
            }
            const doc = await Mission.findOne(buildMissionFilter(missionParam)).select('-routePoints');
            if (!doc) {
                return res.status(404).json({ ok: false, error: 'Mission not found.', code: 'MISSION_NOT_FOUND' });
            }
            return res.status(200).json({ ok: true, mission: doc.toApiJson() });
        } catch (err) {
            return next(err);
        }
    }

    async function getMissionRoute(req, res, next) {
        try {
            const missionParam = normalizeIdParam(req.params.id, 64);
            if (!missionParam) {
                return res.status(400).json({ ok: false, error: 'Invalid mission identifier.', code: 'VALIDATION_ERROR' });
            }
            let route = null;
            if (flightService && typeof flightService.getMissionRoute === 'function') {
                route = await flightService.getMissionRoute(missionParam);
            } else {
                const doc = await Mission.findOne(buildMissionFilter(missionParam));
                route = doc ? doc.toRouteJson() : null;
            }
            if (!route) {
                return res.status(404).json({ ok: false, error: 'Mission not found.', code: 'MISSION_NOT_FOUND' });
            }
            return res.status(200).json({ ok: true, route });
        } catch (err) {
            return next(err);
        }
    }

    async function createMission(req, res, next) {
        try {
            const validation = validateMissionPayload(req.body, false);
            if (!validation.ok) {
                return res.status(400).json({ ok: false, error: validation.error, code: 'VALIDATION_ERROR' });
            }

            const d = validation.data;
            const missionId = await nextMissionId();
            const targetDeviceId = d.deviceId || config.defaultDeviceId;
            const initialStatus = d.status || 'Saved Config';
            const now = new Date();
            const nowStr = formatTime(now);

            if (initialStatus === 'Active') {
                await stopOtherActiveMissions(targetDeviceId, missionId);
            }

            const doc = await Mission.create({
                missionId,
                deviceId: targetDeviceId,
                title: d.title,
                destinationName: d.destinationName,
                lat: d.lat,
                lng: d.lng,
                payloadName: d.payloadName,
                priority: d.priority || 'Urgent',
                status: initialStatus,
                storageType: 'MongoDB Atlas',
                waypoints: d.waypoints && d.waypoints.length ? d.waypoints : [{ lat: d.lat, lng: d.lng, label: d.destinationName }],
                startedAt: initialStatus === 'Active' ? now : null,
                routeStatus: initialStatus === 'Active' ? 'recording' : 'none',
                events: [{ time: nowStr, timestamp: now.toISOString(), stage: 'Config', message: `Mission ${missionId} created (${d.destinationName}).` }]
            });

            if (initialStatus === 'Active' && flightService && typeof flightService.startMissionSession === 'function') {
                await flightService.startMissionSession(doc);
            }

            const json = doc.toApiJson();
            emitter.emit('mission:update', { action: 'created', mission: json });
            return res.status(201).json({ ok: true, mission: json });
        } catch (err) {
            return next(err);
        }
    }

    async function updateMission(req, res, next) {
        try {
            const missionParam = normalizeIdParam(req.params.id, 64);
            if (!missionParam) {
                return res.status(400).json({ ok: false, error: 'Invalid mission identifier.', code: 'VALIDATION_ERROR' });
            }
            const validation = validateMissionPayload(req.body, true);
            if (!validation.ok) {
                return res.status(400).json({ ok: false, error: validation.error, code: 'VALIDATION_ERROR' });
            }
            const existing = await Mission.findOne(buildMissionFilter(missionParam));
            if (!existing) {
                return res.status(404).json({ ok: false, error: 'Mission not found.', code: 'MISSION_NOT_FOUND' });
            }

            const d = validation.data;
            const willDisableMission = d.status === 'Cancelled' || d.status === 'Completed';
            const willChangeDevice = d.deviceId !== undefined && d.deviceId !== existing.deviceId;
            if (willDisableMission || willChangeDevice) {
                const activeDelivery = await Delivery.findOne({
                    missionId: existing.missionId,
                    status: { $in: ACTIVE_DELIVERY_STATUSES }
                }).lean();
                if (activeDelivery) {
                    return res.status(409).json({
                        ok: false,
                        code: 'ACTIVE_DELIVERY_LINKED',
                        error: `Cannot ${willDisableMission ? `mark mission '${existing.missionId}' as ${d.status}` : 'change mission device'} while active delivery '${activeDelivery.deliveryId}' references it.`
                    });
                }
            }

            const prevStatus = existing.status;
            const prevDeviceId = existing.deviceId;
            if (d.deviceId !== undefined) existing.deviceId = d.deviceId;
            if (d.title !== undefined) existing.title = d.title;
            if (d.destinationName !== undefined) existing.destinationName = d.destinationName;
            if (d.lat !== undefined) existing.lat = d.lat;
            if (d.lng !== undefined) existing.lng = d.lng;
            if (d.payloadName !== undefined) existing.payloadName = d.payloadName;
            if (d.priority !== undefined) existing.priority = d.priority;
            if (d.status !== undefined) existing.status = d.status;
            if (d.waypoints !== undefined) {
                existing.waypoints = d.waypoints;
            } else if (d.lat !== undefined || d.lng !== undefined || d.destinationName !== undefined) {
                existing.waypoints = [{ lat: existing.lat, lng: existing.lng, label: existing.destinationName }];
            }

            const updNow = new Date();
            const nextStatus = existing.status;
            const startingActive = nextStatus === 'Active' && prevStatus !== 'Active';
            const activeMemSess = flightService && typeof flightService.getActiveMissionSession === 'function'
                ? flightService.getActiveMissionSession(prevDeviceId)
                : null;
            const isClosingActiveMission =
                (prevStatus === 'Active' && nextStatus !== 'Active') ||
                (activeMemSess && activeMemSess.missionId === existing.missionId && (nextStatus === 'Completed' || nextStatus === 'Cancelled' || nextStatus !== 'Active'));

            if (startingActive) {
                await stopOtherActiveMissions(existing.deviceId, existing.missionId);
                existing.startedAt = existing.startedAt || updNow;
                existing.endedAt = null;
                existing.routeStatus = 'recording';
            }

            existing.events.unshift({
                time: formatTime(updNow),
                timestamp: updNow.toISOString(),
                stage: 'Config',
                message: `Mission ${existing.missionId} updated (status: ${existing.status}).`
            });
            if (existing.events.length > 50) existing.events = existing.events.slice(0, 50);

            await existing.save();

            let finalDoc = existing;
            if (startingActive && flightService && typeof flightService.startMissionSession === 'function') {
                await flightService.startMissionSession(existing);
            } else if (isClosingActiveMission && flightService && typeof flightService.stopMissionSession === 'function') {
                await flightService.stopMissionSession(existing, {
                    markStatusInDb: false,
                    nextStatus,
                    endedAt: updNow
                });
                finalDoc = (await Mission.findOne({ missionId: existing.missionId }).select('-routePoints')) || existing;
            }

            const json = finalDoc.toApiJson();
            emitter.emit('mission:update', { action: 'updated', mission: json });
            return res.status(200).json({ ok: true, mission: json });
        } catch (err) {
            return next(err);
        }
    }

    async function deleteMission(req, res, next) {
        try {
            const missionParam = normalizeIdParam(req.params.id, 64);
            if (!missionParam) {
                return res.status(400).json({ ok: false, error: 'Invalid mission identifier.', code: 'VALIDATION_ERROR' });
            }
            const target = await Mission.findOne(buildMissionFilter(missionParam)).lean();
            if (!target) {
                return res.status(404).json({ ok: false, error: 'Mission not found.', code: 'MISSION_NOT_FOUND' });
            }
            const activeDelivery = await Delivery.findOne({
                missionId: target.missionId,
                status: { $in: ACTIVE_DELIVERY_STATUSES }
            }).lean();
            if (activeDelivery) {
                return res.status(409).json({
                    ok: false,
                    code: 'ACTIVE_DELIVERY_LINKED',
                    error: `Cannot delete mission '${target.missionId}' while active delivery '${activeDelivery.deliveryId}' references it.`
                });
            }
            if (flightService && typeof flightService.stopMissionSessionById === 'function' && target.status === 'Active') {
                await flightService.stopMissionSessionById(target.deviceId || 'MEDICOPTER-01', target.missionId, {
                    markStatusInDb: false,
                    skipCreateFlight: true
                });
            }
            const deleted = await Mission.findOneAndDelete({ missionId: target.missionId });
            if (!deleted) {
                return res.status(404).json({ ok: false, error: 'Mission not found.', code: 'MISSION_NOT_FOUND' });
            }
            const json = deleted.toApiJson();
            emitter.emit('mission:update', { action: 'deleted', mission: json });
            return res.status(200).json({ ok: true, deletedId: json.id });
        } catch (err) {
            return next(err);
        }
    }

    return {
        listMissions,
        getMissionById,
        getMissionRoute,
        createMission,
        updateMission,
        deleteMission
    };
}

module.exports = {
    createMissionController
};
