'use strict';

const mongoose = require('mongoose');
const Flight = require('../models/Flight');
const Mission = require('../models/Mission');
const { formatTime } = require('../utils/telemetry-validator');
const {
    DEFAULT_MAX_ROUTE_POINTS,
    isValidRouteCoordinate,
    buildRoutePoint,
    shouldSkipDuplicateRoutePoint,
    serializeRoutePoint,
    summarizeRoutePoints
} = require('../utils/flight-route');
const { createLogger } = require('../utils/logger');

const log = createLogger('flight-service');
const CHECKPOINT_INTERVAL_MS = 1000;
const IMMEDIATE_CHECKPOINT_THRESHOLD = 10;

function createFlightService({ dbManager, alertService, onFlightCompleted }) {
    const activeSessions = new Map(); // deviceId -> armed airborne session object
    const activeMissionSessions = new Map(); // deviceId -> explicit active mission route session
    const missionFlushQueues = new Map(); // missionId -> Promise

    function isAirborneEvidence(s) {
        return Boolean(
            s.armed === true &&
                ((typeof s.agl === 'number' && s.agl > 0.5) ||
                    (typeof s.groundSpeed === 'number' && s.groundSpeed > 1.5))
        );
    }

    async function lookupActiveMissionMeta(deviceId) {
        const activeRec = activeMissionSessions.get(deviceId);
        if (activeRec) {
            return {
                id: activeRec.missionId,
                title: activeRec.missionTitle || null,
                destinationName: activeRec.destinationName || 'None Assigned',
                waypoints: Array.isArray(activeRec.waypoints) ? activeRec.waypoints : [],
                status: 'Active'
            };
        }
        if (!dbManager.getStatus().connected) return null;
        try {
            const active = await Mission.findOne({
                deviceId,
                status: 'Active'
            }).sort({ updatedAt: -1 });
            if (active) return active.toApiJson();

            const fallback = await Mission.findOne({
                deviceId,
                status: { $in: ['Saved Config', 'Pending'] }
            }).sort({ updatedAt: -1 });
            return fallback ? fallback.toApiJson() : null;
        } catch (_) {
            return null;
        }
    }

    function updateSessionKinematics(session, telemetryState) {
        const altSample = typeof telemetryState.agl === 'number' ? telemetryState.agl : telemetryState.altitude;
        if (typeof altSample === 'number' && Number.isFinite(altSample)) {
            session.maxAltitude = session.maxAltitude === null ? altSample : Math.max(session.maxAltitude, altSample);
        }
        if (typeof telemetryState.groundSpeed === 'number' && Number.isFinite(telemetryState.groundSpeed)) {
            session.maxSpeed = session.maxSpeed === null ? telemetryState.groundSpeed : Math.max(session.maxSpeed, telemetryState.groundSpeed);
        }
        if (typeof telemetryState.voltage === 'number' && Number.isFinite(telemetryState.voltage)) {
            session.minVoltage = session.minVoltage === null ? telemetryState.voltage : Math.min(session.minVoltage, telemetryState.voltage);
        }
        if (typeof telemetryState.batteryPct === 'number' && Number.isFinite(telemetryState.batteryPct)) {
            session.lastBatteryPct = telemetryState.batteryPct;
        }
        if (telemetryState.payloadStatus && telemetryState.payloadStatus !== 'Not Reported') {
            session.payloadStatus = telemetryState.payloadStatus;
        }
    }

    function recordGpsIntoSession(session, telemetryState, nowMs, { gpsUpdated, hasGpsPacketData } = {}) {
        if (!session) return { added: false, gapDetected: false };
        if (gpsUpdated) {
            const pt = buildRoutePoint(telemetryState, nowMs);
            if (pt) {
                const points = session.routePoints;
                const prev = points.length > 0 ? points[points.length - 1] : null;
                if (points.length < DEFAULT_MAX_ROUTE_POINTS && !shouldSkipDuplicateRoutePoint(prev, pt)) {
                    points.push(pt);
                    return { added: true, gapDetected: false };
                }
                return { added: false, gapDetected: false };
            }
        }
        if (
            session.routePoints.length >= 1 &&
            ((hasGpsPacketData && !gpsUpdated) ||
                telemetryState.isStale === true ||
                telemetryState.isGpsStale === true ||
                (hasGpsPacketData && telemetryState.isLiveGps === false))
        ) {
            if (!session.routeHadGap) {
                session.routeHadGap = true;
                return { added: false, gapDetected: true };
            }
        }
        return { added: false, gapDetected: false };
    }

    function queueMissionPersistence(missionId, taskFn) {
        const prev = missionFlushQueues.get(missionId) || Promise.resolve();
        const next = prev.then(taskFn, taskFn).catch((err) => {
            log.warn('Mission route checkpoint failed', { missionId, error: err.message });
        });
        missionFlushQueues.set(missionId, next);
        return next;
    }

    async function flushMissionCheckpoint(session, force = false) {
        if (!session || session.stopped || !dbManager.getStatus().connected) return;
        const nowMs = Date.now();
        if (!force && session.flushTimer) return;
        const shouldDelay =
            !force &&
            session.routePoints.length > IMMEDIATE_CHECKPOINT_THRESHOLD &&
            nowMs - session.lastFlushedAtMs < CHECKPOINT_INTERVAL_MS;
        if (shouldDelay) {
            session.flushTimer = setTimeout(() => {
                session.flushTimer = null;
                flushMissionCheckpoint(session, true);
            }, CHECKPOINT_INTERVAL_MS);
            if (session.flushTimer.unref) session.flushTimer.unref();
            return;
        }
        session.lastFlushedAtMs = nowMs;
        const pointsSnapshot = session.routePoints.map((p) => ({ ...p }));
        const summary = summarizeRoutePoints(pointsSnapshot, {
            hadGpsGap: session.routeHadGap,
            existingRouteStatus: 'recording'
        });
        const hadGap = session.routeHadGap;
        const flightId = session.flightId || null;
        await queueMissionPersistence(session.missionId, async () => {
            if (session.stopped) return;
            await Mission.updateOne(
                { missionId: session.missionId, status: 'Active' },
                {
                    $set: {
                        startedAt: session.startedAt,
                        routeStatus: 'recording',
                        routeDistanceMeters: summary.distanceMeters,
                        routePointCount: summary.pointCount,
                        routeMaxAltitude: summary.maxAltitude,
                        routeMaxSpeed: summary.maxSpeed,
                        routeHadGap: hadGap,
                        routePoints: pointsSnapshot,
                        flightId
                    }
                }
            );
        });
    }

    async function startMissionSession(missionDoc) {
        if (!missionDoc || !missionDoc.missionId) return null;
        const deviceId = missionDoc.deviceId || 'MEDICOPTER-01';
        const existingActive = activeMissionSessions.get(deviceId);
        if (existingActive && existingActive.missionId !== missionDoc.missionId) {
            await stopMissionSessionById(deviceId, existingActive.missionId, {
                markStatusInDb: true,
                nextStatus: 'Completed',
                skipCreateFlight: false
            });
        }

        const now = new Date();
        const existingPoints = Array.isArray(missionDoc.routePoints)
            ? missionDoc.routePoints.map(serializeRoutePoint).filter(Boolean).map((p) => ({
                ...p,
                timestamp: new Date(p.timestampMs || Date.now())
            }))
            : [];

        const session = {
            missionId: missionDoc.missionId,
            missionTitle: missionDoc.title || null,
            destinationName: missionDoc.destinationName || 'None Assigned',
            waypoints: Array.isArray(missionDoc.waypoints) ? missionDoc.waypoints.map((w) => ({ ...w })) : [],
            deviceId,
            startedAt: missionDoc.startedAt ? new Date(missionDoc.startedAt) : now,
            startMs: missionDoc.startedAt ? new Date(missionDoc.startedAt).getTime() : now.getTime(),
            startTime: formatTime(missionDoc.startedAt ? new Date(missionDoc.startedAt) : now),
            maxAltitude: typeof missionDoc.routeMaxAltitude === 'number' ? missionDoc.routeMaxAltitude : null,
            maxSpeed: typeof missionDoc.routeMaxSpeed === 'number' ? missionDoc.routeMaxSpeed : null,
            minVoltage: null,
            lastBatteryPct: null,
            payloadStatus: 'Not Reported',
            flightId: missionDoc.flightId || null,
            routeHadGap: Boolean(missionDoc.routeHadGap),
            routePoints: existingPoints,
            lastFlushedAtMs: 0,
            flushTimer: null,
            stopped: false
        };
        activeMissionSessions.set(deviceId, session);
        log.info('Started GPS route recording for active mission', {
            missionId: session.missionId,
            deviceId,
            restoredPoints: existingPoints.length
        });
        return session;
    }

    async function stopMissionSessionById(deviceId, missionId, { markStatusInDb = false, nextStatus = 'Completed', skipCreateFlight = false, endedAt = null } = {}) {
        const mem = activeMissionSessions.get(deviceId);
        const session = mem && (!missionId || mem.missionId === missionId) ? mem : null;
        if (session) {
            if (session.flushTimer) {
                clearTimeout(session.flushTimer);
                session.flushTimer = null;
            }
            session.stopped = true;
            activeMissionSessions.delete(deviceId);
            await (missionFlushQueues.get(session.missionId) || Promise.resolve());
        }

        const targetMissionId = missionId || (session && session.missionId);
        if (!targetMissionId || !dbManager.getStatus().connected) {
            return session ? summarizeRoutePoints(session.routePoints, { hadGpsGap: session.routeHadGap }) : null;
        }

        const endDate = endedAt ? new Date(endedAt) : new Date();
        const missionDoc = await Mission.findOne({ missionId: targetMissionId });
        const dbPoints = missionDoc && Array.isArray(missionDoc.routePoints) ? missionDoc.routePoints : [];
        const finalPoints = session && session.routePoints.length >= dbPoints.length
            ? session.routePoints
            : dbPoints.map(serializeRoutePoint).filter(Boolean).map((p) => ({
                ...p,
                timestamp: new Date(p.timestampMs || Date.now())
            }));
        const finalHadGap = Boolean((session && session.routeHadGap) || (missionDoc && missionDoc.routeHadGap));
        const summary = summarizeRoutePoints(finalPoints, { hadGpsGap: finalHadGap });

        const startDate = session
            ? session.startedAt
            : (missionDoc && missionDoc.startedAt ? new Date(missionDoc.startedAt) : endDate);
        const durationSec = Math.max(1, Math.round((endDate.getTime() - startDate.getTime()) / 1000));
        const randSuffix = Math.floor(Math.random() * 1000).toString().padStart(3, '0');
        let linkedFlightId = (session && session.flightId) || (missionDoc && missionDoc.flightId) || null;
        let completedFlightJson = null;

        const maxAltVal =
            summary.maxAltitude !== null
                ? +summary.maxAltitude.toFixed(1)
                : (session && session.maxAltitude !== null ? +session.maxAltitude.toFixed(1) : 0);
        const maxSpdVal =
            summary.maxSpeed !== null
                ? +summary.maxSpeed.toFixed(1)
                : (session && session.maxSpeed !== null ? +session.maxSpeed.toFixed(1) : 0);

        if (!skipCreateFlight) {
            if (linkedFlightId) {
                const updatedFlight = await Flight.findOneAndUpdate(
                    { flightId: linkedFlightId },
                    {
                        $set: {
                            missionTitle: (missionDoc && missionDoc.title) || (session && session.missionTitle) || null,
                            routeStatus: summary.routeStatus === 'recording' ? 'incomplete' : summary.routeStatus,
                            distanceMeters: summary.distanceMeters,
                            routePointsCount: summary.pointCount,
                            trailPointsCount: summary.pointCount,
                            routeHadGap: finalHadGap,
                            routePoints: finalPoints
                        }
                    },
                    { new: true }
                );
                if (updatedFlight) {
                    completedFlightJson = updatedFlight.toApiJson();
                }
            } else if (session) {
                const flightRecord = {
                    flightId: `FLT-${endDate.getTime()}-${randSuffix}`,
                    deviceId,
                    missionCode: targetMissionId,
                    missionTitle: (missionDoc && missionDoc.title) || session.missionTitle || null,
                    destination: (missionDoc && missionDoc.destinationName) || session.destinationName || 'None Assigned',
                    startTime: session.startTime || formatTime(startDate),
                    endTime: formatTime(endDate),
                    dateTime: endDate.toLocaleString('en-US'),
                    startedAt: startDate,
                    endedAt: endDate,
                    durationSec,
                    maxAltitude: maxAltVal,
                    maxSpeed: maxSpdVal,
                    minVoltage: session.minVoltage !== null ? +session.minVoltage.toFixed(1) : null,
                    batteryEndPct: session.lastBatteryPct,
                    outcome: nextStatus === 'Cancelled' ? 'Mission Cancelled' : 'Mission Completed',
                    storageType: 'MongoDB Atlas',
                    waypoints: (missionDoc && Array.isArray(missionDoc.waypoints) && missionDoc.waypoints.length ? missionDoc.waypoints : session.waypoints) || [],
                    trailPointsCount: summary.pointCount,
                    payloadStatus: session.payloadStatus || 'Not Reported',
                    routeStatus: summary.routeStatus === 'recording' ? 'incomplete' : summary.routeStatus,
                    distanceMeters: summary.distanceMeters,
                    routePointsCount: summary.pointCount,
                    routeHadGap: finalHadGap,
                    routePoints: finalPoints
                };
                try {
                    const created = await Flight.create(flightRecord);
                    linkedFlightId = created.flightId;
                    completedFlightJson = created.toApiJson();
                } catch (err) {
                    log.error('Failed to persist mission flight record to MongoDB', { missionId: targetMissionId, error: err.message });
                }
            }
        }

        const missionUpdate = {
            startedAt: startDate,
            endedAt: endDate,
            flightId: linkedFlightId,
            routeStatus: summary.routeStatus === 'recording' ? 'incomplete' : summary.routeStatus,
            routeDistanceMeters: summary.distanceMeters,
            routePointCount: summary.pointCount,
            routeMaxAltitude: summary.maxAltitude,
            routeMaxSpeed: summary.maxSpeed,
            routeHadGap: finalHadGap,
            routePoints: finalPoints
        };
        if (markStatusInDb) {
            missionUpdate.status = nextStatus;
        }
        await Mission.updateOne({ missionId: targetMissionId }, { $set: missionUpdate });

        if (completedFlightJson && typeof onFlightCompleted === 'function') {
            onFlightCompleted(completedFlightJson);
        }

        return {
            summary,
            flightId: linkedFlightId,
            routePoints: finalPoints,
            routeHadGap: finalHadGap,
            startedAt: startDate,
            endedAt: endDate
        };
    }

    async function stopMissionSession(missionDoc, opts = {}) {
        if (!missionDoc || !missionDoc.missionId) return null;
        return stopMissionSessionById(missionDoc.deviceId || 'MEDICOPTER-01', missionDoc.missionId, opts);
    }

    async function restoreActiveMissionSessions() {
        if (!dbManager.getStatus().connected) return 0;
        try {
            const actives = await Mission.find({ status: 'Active' }).sort({ updatedAt: -1 });
            let count = 0;
            for (const doc of actives) {
                const dev = doc.deviceId || 'MEDICOPTER-01';
                if (!activeMissionSessions.has(dev)) {
                    await startMissionSession(doc);
                    count += 1;
                }
            }
            return count;
        } catch (err) {
            log.warn('Failed to restore active mission sessions', { error: err.message });
            return 0;
        }
    }

    async function observeStale(deviceId) {
        const missionSess = activeMissionSessions.get(deviceId);
        if (missionSess && missionSess.routePoints.length >= 1 && !missionSess.routeHadGap) {
            missionSess.routeHadGap = true;
            await flushMissionCheckpoint(missionSess, true);
        }
        const airborneSess = activeSessions.get(deviceId);
        if (airborneSess && airborneSess.routePoints.length >= 1) {
            airborneSess.routeHadGap = true;
        }
    }

    async function observeTelemetry(deviceId, telemetryState, meta = {}) {
        const nowMs = typeof meta.nowMs === 'number' ? meta.nowMs : Date.now();
        const now = new Date(nowMs);
        const gpsUpdated = meta.gpsUpdated !== undefined
            ? Boolean(meta.gpsUpdated)
            : isValidRouteCoordinate(telemetryState.lat, telemetryState.lng, telemetryState.gpsFix);
        const hasGpsPacketData = meta.hasGpsPacketData !== undefined
            ? Boolean(meta.hasGpsPacketData)
            : (telemetryState.gpsFix !== undefined || telemetryState.lat !== undefined || telemetryState.lng !== undefined);

        // 1. Update explicit Active Mission route session (independent of arming)
        const missionSess = activeMissionSessions.get(deviceId);
        if (missionSess && !missionSess.stopped) {
            updateSessionKinematics(missionSess, telemetryState);
            const recRes = recordGpsIntoSession(missionSess, telemetryState, nowMs, { gpsUpdated, hasGpsPacketData });
            if (recRes.added || recRes.gapDetected) {
                await flushMissionCheckpoint(missionSess, recRes.gapDetected);
            }
        }

        // 2. Update airborne armed Flight session
        let existing = activeSessions.get(deviceId);

        if (!existing && isAirborneEvidence(telemetryState)) {
            const mission = await lookupActiveMissionMeta(deviceId);
            existing = {
                startMs: nowMs,
                startedAt: now,
                startTime: formatTime(now),
                maxAltitude: typeof telemetryState.agl === 'number' ? telemetryState.agl : typeof telemetryState.altitude === 'number' ? telemetryState.altitude : 0,
                maxSpeed: typeof telemetryState.groundSpeed === 'number' ? telemetryState.groundSpeed : 0,
                minVoltage: typeof telemetryState.voltage === 'number' ? telemetryState.voltage : null,
                missionCode: mission ? mission.id : 'Unassigned',
                missionTitle: mission ? (mission.title || null) : null,
                destination: mission ? mission.destinationName : 'None Assigned',
                waypoints: mission ? mission.waypoints : [],
                payloadStatus: telemetryState.payloadStatus || 'Not Reported',
                routeHadGap: false,
                routePoints: []
            };
            recordGpsIntoSession(existing, telemetryState, nowMs, { gpsUpdated, hasGpsPacketData });
            activeSessions.set(deviceId, existing);
            log.info('Observed armed airborne flight session start', { deviceId, flightMode: telemetryState.flightMode });
            return null;
        }

        if (!existing) return null;

        updateSessionKinematics(existing, telemetryState);
        recordGpsIntoSession(existing, telemetryState, nowMs, { gpsUpdated, hasGpsPacketData });

        // Complete ONLY when Pixhawk transitions back to disarmed
        if (telemetryState.armed === false) {
            activeSessions.delete(deviceId);
            const linkedActiveMission =
                missionSess && missionSess.missionId === existing.missionCode ? missionSess : null;
            const mergedPoints =
                linkedActiveMission && linkedActiveMission.routePoints.length >= existing.routePoints.length
                    ? linkedActiveMission.routePoints
                    : existing.routePoints;
            const mergedGap = Boolean(existing.routeHadGap || (linkedActiveMission && linkedActiveMission.routeHadGap));
            const routeSummary = summarizeRoutePoints(mergedPoints, { hadGpsGap: mergedGap });
            const durationSec = Math.max(1, Math.round((nowMs - existing.startMs) / 1000));
            const randSuffix = Math.floor(Math.random() * 1000).toString().padStart(3, '0');
            const flightRecord = {
                flightId: `FLT-${nowMs}-${randSuffix}`,
                deviceId,
                missionCode: existing.missionCode,
                missionTitle: existing.missionTitle || null,
                destination: existing.destination,
                startTime: existing.startTime,
                endTime: formatTime(now),
                dateTime: now.toLocaleString('en-US'),
                startedAt: existing.startedAt,
                endedAt: now,
                durationSec,
                maxAltitude: +(existing.maxAltitude || 0).toFixed(1),
                maxSpeed: +(existing.maxSpeed || 0).toFixed(1),
                minVoltage: existing.minVoltage !== null ? +existing.minVoltage.toFixed(1) : null,
                batteryEndPct: telemetryState.batteryPct ?? null,
                outcome: telemetryState.flightMode === 'RTL' ? 'Confirmed RTL & Disarm' : 'Confirmed Landing / Disarm',
                storageType: dbManager.getStatus().connected ? 'MongoDB Atlas' : 'Memory Buffer (DB Offline)',
                waypoints: existing.waypoints,
                trailPointsCount: routeSummary.pointCount > 0 ? routeSummary.pointCount : (Array.isArray(telemetryState.trail) ? telemetryState.trail.length : 0),
                payloadStatus: existing.payloadStatus,
                routeStatus: routeSummary.routeStatus,
                distanceMeters: routeSummary.distanceMeters,
                routePointsCount: routeSummary.pointCount,
                routeHadGap: mergedGap,
                routePoints: mergedPoints
            };

            let savedJson = {
                ...flightRecord,
                routePointsCount: routeSummary.pointCount,
                hasRoute: routeSummary.pointCount > 0,
                startPoint: routeSummary.startPoint,
                endPoint: routeSummary.endPoint,
                startedAt: existing.startedAt.toISOString(),
                endedAt: now.toISOString(),
                mongoId: null
            };
            delete savedJson.routePoints;

            if (dbManager.getStatus().connected) {
                try {
                    const created = await Flight.create(flightRecord);
                    savedJson = created.toApiJson({ includeRoutePoints: false });
                    if (linkedActiveMission) {
                        linkedActiveMission.flightId = created.flightId;
                        await flushMissionCheckpoint(linkedActiveMission, true);
                    }
                } catch (err) {
                    log.error('Failed to persist completed flight record to MongoDB', { error: err.message });
                }
            }

            if (alertService) {
                await alertService.raiseConditionAlert({
                    deviceId,
                    condKey: null,
                    level: 'info',
                    title: 'Flight Session Recorded',
                    message: `${savedJson.flightId} (${durationSec}s) saved (${savedJson.storageType}).`,
                    relatedHardware: 'Pixhawk 2.4.8 Flight Controller',
                    relatedMission: savedJson.missionCode
                });
            }

            if (typeof onFlightCompleted === 'function') {
                onFlightCompleted(savedJson);
            }
            return savedJson;
        }

        return null;
    }

    async function listFlights({ deviceId, limit = 100 } = {}) {
        if (!dbManager.getStatus().connected) {
            throw Object.assign(new Error('MongoDB Atlas is unavailable.'), { code: 'DB_UNAVAILABLE', statusCode: 503 });
        }
        const safeLimit = Math.min(200, Math.max(1, Number(limit) || 100));
        const query = deviceId ? { deviceId } : {};
        const docs = await Flight.find(query).select('-routePoints').sort({ endedAt: -1 }).limit(safeLimit);
        return docs.map((d) => d.toApiJson({ includeRoutePoints: false }));
    }

    async function getFlightById(id) {
        if (!dbManager.getStatus().connected) {
            throw Object.assign(new Error('MongoDB Atlas is unavailable.'), { code: 'DB_UNAVAILABLE', statusCode: 503 });
        }
        const filter = mongoose.Types.ObjectId.isValid(id) ? { $or: [{ _id: id }, { flightId: id }] } : { flightId: id };
        const doc = await Flight.findOne(filter);
        if (!doc) return null;
        const json = doc.toApiJson({ includeRoutePoints: true });
        if ((!json.routePoints || json.routePoints.length === 0) && json.missionCode && json.missionCode !== 'Unassigned') {
            const memMission = Array.from(activeMissionSessions.values()).find((s) => s.missionId === json.missionCode);
            if (memMission && memMission.routePoints.length > 0) {
                const serialized = memMission.routePoints.map(serializeRoutePoint).filter(Boolean);
                const summary = summarizeRoutePoints(serialized, { hadGpsGap: memMission.routeHadGap });
                return {
                    ...json,
                    missionTitle: json.missionTitle || memMission.missionTitle || null,
                    routeStatus: summary.routeStatus,
                    distanceMeters: summary.distanceMeters,
                    routePointsCount: summary.pointCount,
                    routeHadGap: memMission.routeHadGap,
                    hasRoute: summary.pointCount > 0,
                    startPoint: summary.startPoint,
                    endPoint: summary.endPoint,
                    routePoints: serialized
                };
            }
            const misDoc = await Mission.findOne({ missionId: json.missionCode });
            if (misDoc && Array.isArray(misDoc.routePoints) && misDoc.routePoints.length > 0) {
                const misRoute = misDoc.toRouteJson();
                return {
                    ...json,
                    missionTitle: json.missionTitle || misRoute.title || null,
                    routeStatus: misRoute.routeStatus,
                    distanceMeters: misRoute.distanceMeters,
                    routePointsCount: misRoute.pointCount,
                    routeHadGap: misRoute.routeHadGap,
                    hasRoute: misRoute.pointCount > 0,
                    startPoint: misRoute.startPoint,
                    endPoint: misRoute.endPoint,
                    routePoints: misRoute.routePoints
                };
            }
        }
        return json;
    }

    async function getMissionRoute(missionIdOrObjId) {
        if (!dbManager.getStatus().connected) {
            throw Object.assign(new Error('MongoDB Atlas is unavailable.'), { code: 'DB_UNAVAILABLE', statusCode: 503 });
        }
        const filter = mongoose.Types.ObjectId.isValid(missionIdOrObjId)
            ? { $or: [{ _id: missionIdOrObjId }, { missionId: missionIdOrObjId }] }
            : { missionId: missionIdOrObjId };
        const doc = await Mission.findOne(filter);
        if (!doc) return null;
        const baseRoute = doc.toRouteJson();
        const liveMem = activeMissionSessions.get(doc.deviceId);
        if (liveMem && liveMem.missionId === doc.missionId && !liveMem.stopped) {
            const livePoints = liveMem.routePoints.map(serializeRoutePoint).filter(Boolean);
            if (livePoints.length >= baseRoute.pointCount) {
                const summary = summarizeRoutePoints(livePoints, {
                    hadGpsGap: liveMem.routeHadGap,
                    existingRouteStatus: 'recording'
                });
                return {
                    ...baseRoute,
                    routeStatus: summary.routeStatus,
                    routeHadGap: liveMem.routeHadGap,
                    distanceMeters: summary.distanceMeters,
                    pointCount: summary.pointCount,
                    maxAltitude: summary.maxAltitude !== null ? summary.maxAltitude : baseRoute.maxAltitude,
                    maxSpeed: summary.maxSpeed !== null ? summary.maxSpeed : baseRoute.maxSpeed,
                    startPoint: summary.startPoint,
                    endPoint: summary.endPoint,
                    routePoints: livePoints
                };
            }
        }
        if (baseRoute.pointCount === 0) {
            const fallbackFlight = await Flight.findOne({
                missionCode: doc.missionId,
                routePointsCount: { $gt: 0 }
            }).sort({ endedAt: -1 });
            if (fallbackFlight) {
                const fj = fallbackFlight.toApiJson({ includeRoutePoints: true });
                return {
                    ...baseRoute,
                    flightId: fj.flightId,
                    startedAt: fj.startedAt || baseRoute.startedAt,
                    endedAt: fj.endedAt || baseRoute.endedAt,
                    durationSec: fj.durationSec,
                    routeStatus: fj.routeStatus,
                    routeHadGap: fj.routeHadGap,
                    distanceMeters: fj.distanceMeters,
                    pointCount: fj.routePointsCount,
                    maxAltitude: fj.maxAltitude,
                    maxSpeed: fj.maxSpeed,
                    startPoint: fj.startPoint,
                    endPoint: fj.endPoint,
                    routePoints: fj.routePoints
                };
            }
        }
        return baseRoute;
    }

    function getActiveSession(deviceId) {
        return activeSessions.get(deviceId) || null;
    }

    function getActiveMissionSession(deviceId) {
        return activeMissionSessions.get(deviceId) || null;
    }

    async function flushAllMissionCheckpoints() {
        const entries = Array.from(activeMissionSessions.values());
        for (const sess of entries) {
            if (sess.flushTimer) {
                clearTimeout(sess.flushTimer);
                sess.flushTimer = null;
            }
            await flushMissionCheckpoint(sess, true);
        }
        await Promise.all(Array.from(missionFlushQueues.values()));
    }

    return {
        observeTelemetry,
        observeStale,
        startMissionSession,
        stopMissionSession,
        stopMissionSessionById,
        restoreActiveMissionSessions,
        flushAllMissionCheckpoints,
        listFlights,
        getFlightById,
        getMissionRoute,
        getActiveSession,
        getActiveMissionSession
    };
}

module.exports = {
    createFlightService
};
