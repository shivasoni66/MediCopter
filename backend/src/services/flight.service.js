'use strict';

const mongoose = require('mongoose');
const Flight = require('../models/Flight');
const Mission = require('../models/Mission');
const { formatTime } = require('../utils/telemetry-validator');
const { createLogger } = require('../utils/logger');

const log = createLogger('flight-service');

function createFlightService({ dbManager, alertService, onFlightCompleted }) {
    const activeSessions = new Map(); // deviceId -> session object

    function isAirborneEvidence(s) {
        return Boolean(
            s.armed === true &&
                ((typeof s.agl === 'number' && s.agl > 0.5) ||
                    (typeof s.altitude === 'number' && s.altitude > 1.0 && s.flightMode !== 'STANDBY') ||
                    (typeof s.groundSpeed === 'number' && s.groundSpeed > 1.0))
        );
    }

    async function lookupActiveMissionMeta(deviceId) {
        if (!dbManager.getStatus().connected) return null;
        try {
            const m = await Mission.findOne({
                deviceId,
                status: { $in: ['Active', 'Saved Config', 'Pending'] }
            }).sort({ updatedAt: -1 });
            return m ? m.toApiJson() : null;
        } catch (_) {
            return null;
        }
    }

    async function observeTelemetry(deviceId, telemetryState) {
        const now = new Date();
        const nowMs = now.getTime();
        const existing = activeSessions.get(deviceId);

        if (!existing && isAirborneEvidence(telemetryState)) {
            const mission = await lookupActiveMissionMeta(deviceId);
            activeSessions.set(deviceId, {
                startMs: nowMs,
                startedAt: now,
                startTime: formatTime(now),
                maxAltitude: typeof telemetryState.agl === 'number' ? telemetryState.agl : typeof telemetryState.altitude === 'number' ? telemetryState.altitude : 0,
                maxSpeed: typeof telemetryState.groundSpeed === 'number' ? telemetryState.groundSpeed : 0,
                minVoltage: typeof telemetryState.voltage === 'number' ? telemetryState.voltage : null,
                missionCode: mission ? mission.id : 'Unassigned',
                destination: mission ? mission.destinationName : 'None Assigned',
                waypoints: mission ? mission.waypoints : [],
                payloadStatus: telemetryState.payloadStatus || 'Not Reported'
            });
            log.info('Observed armed airborne flight session start', { deviceId, flightMode: telemetryState.flightMode });
            return null;
        }

        if (!existing) return null;

        const altSample = typeof telemetryState.agl === 'number' ? telemetryState.agl : telemetryState.altitude;
        if (typeof altSample === 'number') {
            existing.maxAltitude = Math.max(existing.maxAltitude, altSample);
        }
        if (typeof telemetryState.groundSpeed === 'number') {
            existing.maxSpeed = Math.max(existing.maxSpeed, telemetryState.groundSpeed);
        }
        if (typeof telemetryState.voltage === 'number') {
            existing.minVoltage = existing.minVoltage === null ? telemetryState.voltage : Math.min(existing.minVoltage, telemetryState.voltage);
        }
        if (telemetryState.payloadStatus && telemetryState.payloadStatus !== 'Not Reported') {
            existing.payloadStatus = telemetryState.payloadStatus;
        }

        // Complete ONLY when Pixhawk transitions back to disarmed
        if (telemetryState.armed === false) {
            activeSessions.delete(deviceId);
            const durationSec = Math.max(1, Math.round((nowMs - existing.startMs) / 1000));
            const flightRecord = {
                flightId: `FLT-${nowMs.toString().slice(-8)}`,
                deviceId,
                missionCode: existing.missionCode,
                destination: existing.destination,
                startTime: existing.startTime,
                endTime: formatTime(now),
                dateTime: now.toLocaleString('en-US'),
                startedAt: existing.startedAt,
                endedAt: now,
                durationSec,
                maxAltitude: +existing.maxAltitude.toFixed(1),
                maxSpeed: +existing.maxSpeed.toFixed(1),
                minVoltage: existing.minVoltage !== null ? +existing.minVoltage.toFixed(1) : null,
                batteryEndPct: telemetryState.batteryPct,
                outcome: telemetryState.flightMode === 'RTL' ? 'Confirmed RTL & Disarm' : 'Confirmed Landing / Disarm',
                storageType: dbManager.getStatus().connected ? 'MongoDB Atlas' : 'Memory Buffer (DB Offline)',
                waypoints: existing.waypoints,
                trailPointsCount: Array.isArray(telemetryState.trail) ? telemetryState.trail.length : 0,
                payloadStatus: existing.payloadStatus
            };

            let savedJson = {
                ...flightRecord,
                startedAt: existing.startedAt.toISOString(),
                endedAt: now.toISOString(),
                mongoId: null
            };

            if (dbManager.getStatus().connected) {
                try {
                    const created = await Flight.create(flightRecord);
                    savedJson = created.toApiJson();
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
        const docs = await Flight.find(query).sort({ endedAt: -1 }).limit(safeLimit);
        return docs.map((d) => d.toApiJson());
    }

    async function getFlightById(id) {
        if (!dbManager.getStatus().connected) {
            throw Object.assign(new Error('MongoDB Atlas is unavailable.'), { code: 'DB_UNAVAILABLE', statusCode: 503 });
        }
        const filter = mongoose.Types.ObjectId.isValid(id) ? { $or: [{ _id: id }, { flightId: id }] } : { flightId: id };
        const doc = await Flight.findOne(filter);
        return doc ? doc.toApiJson() : null;
    }

    function getActiveSession(deviceId) {
        return activeSessions.get(deviceId) || null;
    }

    return {
        observeTelemetry,
        listFlights,
        getFlightById,
        getActiveSession
    };
}

module.exports = {
    createFlightService
};
