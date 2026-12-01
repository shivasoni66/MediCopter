'use strict';

const {
    STAGES,
    bearingToCompass,
    formatTime,
    evaluateGpsQuality,
    validateAndNormalizeTelemetry
} = require('../utils/telemetry-validator');
const { createLogger } = require('../utils/logger');

const log = createLogger('telemetry-service');
const SUBSYSTEM_STALE_MS = 5000;

function haversineMeters(lat1, lng1, lat2, lng2) {
    const R = 6371000;
    const toRad = (d) => (d * Math.PI) / 180;
    const dLat = toRad(lat2 - lat1);
    const dLng = toRad(lng2 - lng1);
    const a =
        Math.sin(dLat / 2) ** 2 +
        Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
    return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function createTelemetryService({ config, dbManager, alertService, flightService, emitter }) {
    const devices = new Map();

    function createEmptyDeviceRecord(deviceId) {
        return {
            deviceId,
            connectionState: 'disconnected', // 'disconnected' | 'ws_connected_no_telemetry' | 'connected_valid' | 'stale'
            wsConnected: false,
            telemetryValid: false,
            packetCount: 0,
            lastConnectedAt: null,
            lastDisconnectedAt: null,
            lastPacketAt: null,
            lastHeartbeatAt: null,
            lastGpsAt: null,
            lastRcAt: null,
            lastBattVoltAt: null,
            lastBattPctAt: null,
            lastGlobalPosAt: null,
            lastVfrHudAt: null,
            lastBaroAt: null,
            lastSampleSavedAt: 0,
            state: {
                stageIndex: null,
                stageTimestamps: {},
                source: 'N/A',
                timestampMs: null,
                wifiRssiDbm: null,
                armed: null,
                flightMode: null,
                altitude: null,
                agl: null,
                altitudeSource: 'N/A',
                globalPosAltMsl: null,
                globalPosAgl: null,
                vfrHudAltMsl: null,
                baroAlt: null,
                verticalSpeed: null,
                groundSpeed: null,
                heading: null,
                roll: null,
                pitch: null,
                yaw: null,
                batteryPct: null,
                voltage: null,
                voltageStatus: 'unavailable',
                voltageRawRejected: null,
                voltageValidationReason: null,
                verifiedCellCount: config.batteryCellCount ?? null,
                packConfigured: Boolean(config.batteryCellCount),
                voltageSource: 'N/A',
                validCellsMv: [],
                currentAmps: null,
                remainingCapacityMah: null,
                estMinutes: null,
                rssiDbm: null,
                satellites: null,
                gpsFix: 'No Fix',
                hdop: null,
                payloadStatus: 'Not Reported',
                rpm: null,
                lat: null,
                lng: null,
                lastKnownCoord: null,
                lastKnownCoordAt: null,
                trail: [],
                altHistory: [],
                speedHistory: [],
                voltageHistory: [],
                prevHwArmed: null,
                prevHwMode: null,
                prevHwGpsFix: null
            },
            historyBuffer: []
        };
    }

    function ensureDevice(deviceId = config.defaultDeviceId) {
        const id = deviceId || config.defaultDeviceId;
        if (!devices.has(id)) {
            devices.set(id, createEmptyDeviceRecord(id));
        }
        return devices.get(id);
    }

    // Register configured default aircraft immediately so status API reports disconnected until online
    ensureDevice(config.defaultDeviceId);

    function buildDeviceStatus(rec, nowMs = Date.now()) {
        const isStale = rec.lastPacketAt !== null && nowMs - rec.lastPacketAt > config.staleThresholdMs;
        let effectiveConn = rec.connectionState;
        if (isStale && effectiveConn === 'connected_valid') effectiveConn = 'stale';

        return {
            deviceId: rec.deviceId,
            connectionState: effectiveConn,
            wsConnected: rec.wsConnected,
            wsStatusLabel: rec.wsConnected ? 'OPEN' : 'CLOSED',
            telemetryValid: rec.telemetryValid && !isStale && rec.wsConnected,
            stale: isStale,
            packetCount: rec.packetCount,
            source: rec.state.source,
            wifiRssiDbm: rec.state.wifiRssiDbm,
            serverTimeMs: nowMs,
            lastConnectedAt: rec.lastConnectedAt ? new Date(rec.lastConnectedAt).toISOString() : null,
            lastDisconnectedAt: rec.lastDisconnectedAt ? new Date(rec.lastDisconnectedAt).toISOString() : null,
            lastTelemetryAt: rec.lastPacketAt ? new Date(rec.lastPacketAt).toISOString() : null,
            lastTelemetryMs: rec.lastPacketAt,
            packetAgeMs: rec.lastPacketAt !== null ? Math.max(0, nowMs - rec.lastPacketAt) : null,
            lastHeartbeatAt: rec.lastHeartbeatAt ? new Date(rec.lastHeartbeatAt).toISOString() : null,
            lastHeartbeatMs: rec.lastHeartbeatAt,
            heartbeatAgeMs: rec.lastHeartbeatAt !== null ? Math.max(0, nowMs - rec.lastHeartbeatAt) : null,
            lastPacketTimeStr: rec.lastPacketAt ? formatTime(new Date(rec.lastPacketAt)) : 'N/A'
        };
    }

    function buildSnapshot(rec, nowMs = Date.now()) {
        const s = rec.state;
        const isStale = rec.lastPacketAt !== null && nowMs - rec.lastPacketAt > config.staleThresholdMs;
        const hasHeartbeat =
            rec.lastHeartbeatAt !== null && nowMs - rec.lastHeartbeatAt <= config.heartbeatStaleMs && (s.flightMode !== null || s.armed !== null);

        let effectiveConn = rec.connectionState;
        if (isStale && effectiveConn === 'connected_valid') effectiveConn = 'stale';

        const stage = s.stageIndex !== null && STAGES[s.stageIndex] ? STAGES[s.stageIndex] : null;
        const isLiveGps =
            s.lat !== null &&
            s.lng !== null &&
            s.gpsFix !== 'No Fix' &&
            !isStale &&
            effectiveConn === 'connected_valid';

        const gpsQuality = evaluateGpsQuality({
            wsOpen: rec.wsConnected,
            isStale,
            hasGpsData: rec.lastGpsAt !== null,
            isLiveGps,
            gpsFix: s.gpsFix,
            satellites: s.satellites,
            hdop: s.hdop
        });

        let flightStageLabel = 'Waiting for Pixhawk';
        if (effectiveConn === 'disconnected') flightStageLabel = 'Disconnected';
        else if (isStale) flightStageLabel = 'Stale Telemetry';
        else if (hasHeartbeat) {
            if (s.armed === false) flightStageLabel = 'Grounded / Disarmed';
            else if (s.stageIndex === 0) flightStageLabel = 'Armed / Standby';
            else flightStageLabel = stage ? stage.label : s.flightMode;
        }

        const batteryReady = !isStale && s.voltage !== null && s.voltageStatus === 'valid';
        const autonomousReady = Boolean(hasHeartbeat && gpsQuality.autonomousReady && batteryReady);

        return {
            deviceId: rec.deviceId,
            mode: 'cloud',
            wsStatusLabel: rec.wsConnected ? 'OPEN' : 'CLOSED',
            connectionState: effectiveConn,
            telemetryValid: rec.telemetryValid && !isStale && rec.wsConnected,
            hasHeartbeat,
            isStale,
            isLiveGps,
            gpsQuality,
            flightStageLabel,
            serverTimeMs: nowMs,
            lastPacketAt: rec.lastPacketAt,
            packetAgeMs: rec.lastPacketAt !== null ? Math.max(0, nowMs - rec.lastPacketAt) : null,
            heartbeatAgeMs: rec.lastHeartbeatAt !== null ? Math.max(0, nowMs - rec.lastHeartbeatAt) : null,
            gpsAgeServerMs: rec.lastGpsAt !== null ? Math.max(0, nowMs - rec.lastGpsAt) : null,
            rcAgeServerMs: rec.lastRcAt !== null ? Math.max(0, nowMs - rec.lastRcAt) : null,
            battVoltAgeServerMs: rec.lastBattVoltAt !== null ? Math.max(0, nowMs - rec.lastBattVoltAt) : null,
            battPctAgeServerMs: rec.lastBattPctAt !== null ? Math.max(0, nowMs - rec.lastBattPctAt) : null,
            globalPosAgeServerMs: rec.lastGlobalPosAt !== null ? Math.max(0, nowMs - rec.lastGlobalPosAt) : null,
            vfrHudAgeServerMs: rec.lastVfrHudAt !== null ? Math.max(0, nowMs - rec.lastVfrHudAt) : null,
            baroAgeServerMs: rec.lastBaroAt !== null ? Math.max(0, nowMs - rec.lastBaroAt) : null,
            lastPacketTimeStr: rec.lastPacketAt ? formatTime(new Date(rec.lastPacketAt)) : 'N/A',
            lastTelemetryAt: rec.lastPacketAt ? new Date(rec.lastPacketAt).toISOString() : null,
            lastHeartbeatAt: rec.lastHeartbeatAt ? new Date(rec.lastHeartbeatAt).toISOString() : null,
            battVoltTimeStr: rec.lastBattVoltAt ? formatTime(new Date(rec.lastBattVoltAt)) : 'N/A',
            battPctTimeStr: rec.lastBattPctAt ? formatTime(new Date(rec.lastBattPctAt)) : 'N/A',
            globalPosTimeStr: rec.lastGlobalPosAt ? formatTime(new Date(rec.lastGlobalPosAt)) : 'N/A',
            vfrHudTimeStr: rec.lastVfrHudAt ? formatTime(new Date(rec.lastVfrHudAt)) : 'N/A',
            baroTimeStr: rec.lastBaroAt ? formatTime(new Date(rec.lastBaroAt)) : 'N/A',
            packetCount: rec.packetCount,
            source: s.source,
            timestampMs: s.timestampMs,
            wifiRssiDbm: s.wifiRssiDbm,
            stageIndex: hasHeartbeat ? (s.armed === false ? 0 : s.stageIndex) : null,
            stage,
            flightMode: hasHeartbeat ? s.flightMode || 'N/A' : 'N/A',
            armed: hasHeartbeat ? s.armed : null,
            lat: isLiveGps ? s.lat : null,
            lng: isLiveGps ? s.lng : null,
            lastKnownCoord: s.lastKnownCoord ? [...s.lastKnownCoord] : null,
            lastKnownCoordAt: s.lastKnownCoordAt,
            heading: !isStale && s.heading !== null ? s.heading : null,
            headingCompass: !isStale ? bearingToCompass(s.heading) : 'N/A',
            roll: !isStale ? s.roll : null,
            pitch: !isStale ? s.pitch : null,
            yaw: !isStale ? s.yaw : null,
            altitude: !isStale ? s.altitude : null,
            agl: !isStale ? s.agl : null,
            altitudeSource: !isStale ? s.altitudeSource : 'N/A',
            altitudeSources: {
                globalPosMsl: !isStale ? s.globalPosAltMsl : null,
                globalPosRelAgl: !isStale ? s.globalPosAgl : null,
                globalPosTimeStr: rec.lastGlobalPosAt ? formatTime(new Date(rec.lastGlobalPosAt)) : 'N/A',
                vfrHudMsl: !isStale ? s.vfrHudAltMsl : null,
                vfrHudTimeStr: rec.lastVfrHudAt ? formatTime(new Date(rec.lastVfrHudAt)) : 'N/A',
                baroMsl: !isStale ? s.baroAlt : null,
                baroTimeStr: rec.lastBaroAt ? formatTime(new Date(rec.lastBaroAt)) : 'N/A'
            },
            verticalSpeed: !isStale ? s.verticalSpeed : null,
            groundSpeed: !isStale ? s.groundSpeed : null,
            groundSpeedKmh: !isStale && s.groundSpeed !== null ? +(s.groundSpeed * 3.6).toFixed(1) : null,
            batteryPct: !isStale ? s.batteryPct : null,
            voltage: !isStale && s.voltageStatus === 'valid' ? s.voltage : null,
            voltageStatus: isStale ? 'unavailable' : s.voltageStatus,
            voltageRawRejected: !isStale ? s.voltageRawRejected : null,
            voltageValidationReason: !isStale ? s.voltageValidationReason : null,
            verifiedCellCount: !isStale ? s.verifiedCellCount : (config.batteryCellCount ?? null),
            packConfigured: s.packConfigured,
            voltageSource: !isStale ? s.voltageSource : 'N/A',
            validCellsMv: !isStale ? [...s.validCellsMv] : [],
            currentAmps: !isStale ? s.currentAmps : null,
            remainingCapacityMah: !isStale ? s.remainingCapacityMah : null,
            estMinutes: !isStale ? s.estMinutes : null,
            rssiDbm: !isStale ? s.rssiDbm : null,
            satellites: !isStale ? s.satellites : null,
            gpsFix: isStale ? 'Stale' : effectiveConn === 'disconnected' ? 'No Fix' : s.gpsFix,
            hdop: !isStale ? s.hdop : null,
            payloadStatus: !isStale ? s.payloadStatus : 'Not Reported',
            rpm: !isStale && Array.isArray(s.rpm) ? [...s.rpm] : null,
            trail: [...s.trail],
            altHistory: [...s.altHistory],
            speedHistory: [...s.speedHistory],
            voltageHistory: [...s.voltageHistory],
            stageTimestamps: { ...s.stageTimestamps },
            health: {
                connection: {
                    status: effectiveConn,
                    wsOpen: rec.wsConnected,
                    wsStatusLabel: rec.wsConnected ? 'OPEN' : 'CLOSED',
                    wifiRssiDbm: s.wifiRssiDbm,
                    packetCount: rec.packetCount
                },
                telemetry: {
                    heartbeatFresh: hasHeartbeat,
                    batteryReady,
                    batteryVoltageStatus: isStale ? 'unavailable' : s.voltageStatus,
                    gpsModuleConnected: gpsQuality.moduleStatus,
                    gpsPositionQuality: gpsQuality.qualityLabel,
                    gpsFreshness: gpsQuality.freshness,
                    autonomousReady
                }
            }
        };
    }

    async function markDeviceConnected(deviceId) {
        const rec = ensureDevice(deviceId);
        rec.wsConnected = true;
        rec.lastConnectedAt = Date.now();
        if (rec.connectionState === 'disconnected' || rec.connectionState === 'stale') {
            rec.connectionState = 'ws_connected_no_telemetry';
        }
        if (alertService) {
            await alertService.resolveConnectionAlerts(rec.deviceId);
        }
        const status = buildDeviceStatus(rec);
        emitter.emit('device:status', status);
        return status;
    }

    async function markDeviceDisconnected(deviceId, reason = 'WebSocket closed') {
        const rec = ensureDevice(deviceId);
        const wasActive =
            rec.wsConnected ||
            rec.connectionState === 'connected_valid' ||
            rec.connectionState === 'ws_connected_no_telemetry' ||
            rec.connectionState === 'stale';

        rec.wsConnected = false;
        rec.telemetryValid = false;
        rec.connectionState = 'disconnected';
        rec.lastDisconnectedAt = Date.now();

        if (wasActive && alertService) {
            await alertService.raiseConditionAlert({
                deviceId: rec.deviceId,
                condKey: 'esp32_disconnected',
                level: 'warning',
                title: 'ESP32 WebSocket Disconnected',
                message: `Device ${rec.deviceId} disconnected (${reason}). Waiting for reconnect.`,
                relatedHardware: 'ESP32 DevKit V1 Telemetry Bridge'
            });
        }

        const status = buildDeviceStatus(rec);
        emitter.emit('device:status', status);
        return status;
    }

    async function persistSampleIfDue(rec, n, nowMs) {
        if (nowMs - rec.lastSampleSavedAt < config.telemetrySampleMs) return;
        rec.lastSampleSavedAt = nowMs;

        const sample = {
            deviceId: rec.deviceId,
            recordedAt: new Date(nowMs),
            timestampMs: n.timestampMs,
            flightMode: rec.state.flightMode,
            armed: rec.state.armed,
            lat: rec.state.lat,
            lng: rec.state.lng,
            altitude: rec.state.altitude,
            agl: rec.state.agl,
            groundSpeed: rec.state.groundSpeed,
            heading: rec.state.heading,
            voltage: rec.state.voltageStatus === 'valid' ? rec.state.voltage : null,
            batteryPct: rec.state.batteryPct,
            gpsFix: rec.state.gpsFix,
            satellites: rec.state.satellites,
            hdop: rec.state.hdop,
            wifiRssiDbm: rec.state.wifiRssiDbm
        };

        rec.historyBuffer.unshift({
            ...sample,
            recordedAt: sample.recordedAt.toISOString()
        });
        if (rec.historyBuffer.length > config.telemetryHistoryLimit) {
            rec.historyBuffer.pop();
        }

        if (dbManager.getStatus().connected) {
            try {
                const TelemetrySample = dbManager.getTelemetrySampleModel();
                await TelemetrySample.create(sample);
            } catch (err) {
                log.warn('Telemetry sample persistence failed', { error: err.message });
            }
        }
    }

    async function ingestPacket(authenticatedDeviceId, rawPayload) {
        const validation = validateAndNormalizeTelemetry(rawPayload, authenticatedDeviceId, {
            batteryCellCount: config.batteryCellCount
        });
        if (!validation.ok) {
            return { ok: false, error: validation.error };
        }

        const n = validation.normalized;
        const rec = ensureDevice(authenticatedDeviceId || n.deviceId);
        const nowMs = Date.now();
        const prevConnState = rec.connectionState;

        rec.wsConnected = true;
        rec.lastPacketAt = nowMs;
        rec.packetCount += 1;

        if (alertService) {
            await alertService.resolveConditionAlert(rec.deviceId, 'malformed_json');
            await alertService.resolveConditionAlert(rec.deviceId, 'telemetry_stale');
            await alertService.resolveConnectionAlerts(rec.deviceId);
        }

        const {
            hasHeartbeatData,
            hasGpsPacketData,
            hasBatteryData,
            hasAttitudeData,
            hasFlightKinematics
        } = n.flags;

        const hasCorePixhawk =
            hasHeartbeatData ||
            hasBatteryData ||
            n.isImplausibleLowVoltage ||
            hasAttitudeData ||
            hasFlightKinematics ||
            n.hasValidGpsFix;

        if (hasCorePixhawk) {
            rec.telemetryValid = true;
            rec.connectionState = 'connected_valid';
        } else if (rec.connectionState !== 'disconnected') {
            rec.telemetryValid = false;
            rec.connectionState = 'ws_connected_no_telemetry';
        }

        if (hasHeartbeatData) {
            rec.lastHeartbeatAt = nowMs;
            if (alertService) await alertService.resolveConditionAlert(rec.deviceId, 'pixhawk_heartbeat_lost');
        }
        if (hasGpsPacketData) {
            rec.lastGpsAt = n.gpsAgeMs !== null ? nowMs - n.gpsAgeMs : nowMs;
        }
        if (n.globalPosAltMsl !== null || n.agl !== null) {
            rec.lastGlobalPosAt = n.globalPosAgeMs !== null ? nowMs - n.globalPosAgeMs : nowMs;
        }
        if (n.vfrHudAltMsl !== null) {
            rec.lastVfrHudAt = n.vfrHudAgeMs !== null ? nowMs - n.vfrHudAgeMs : nowMs;
        }
        if (n.baroAlt !== null) rec.lastBaroAt = nowMs;
        if (n.rssiDbm !== null) rec.lastRcAt = nowMs;

        const s = rec.state;
        s.source = n.source;
        s.timestampMs = n.timestampMs;
        s.wifiRssiDbm = n.wifiRssiDbm;
        s.armed = n.armed;
        s.flightMode = n.flightMode;
        s.gpsFix = n.gpsFix;
        s.satellites = n.satellites;
        s.hdop = n.hdop;
        s.lat = n.lat;
        s.lng = n.lng;

        if (n.hasValidGpsFix) {
            s.lastKnownCoord = [n.lat, n.lng];
            s.lastKnownCoordAt = formatTime(new Date(nowMs));
            if (alertService) await alertService.resolveConditionAlert(rec.deviceId, 'gps_fix_lost');
            const lastPt = s.trail[s.trail.length - 1];
            if (!lastPt || haversineMeters(lastPt[0], lastPt[1], n.lat, n.lng) > 2) {
                s.trail.push([n.lat, n.lng]);
                if (s.trail.length > 500) s.trail.shift();
            }
        }

        if (n.globalPosAltMsl !== null) s.globalPosAltMsl = n.globalPosAltMsl;
        if (n.agl !== null) s.globalPosAgl = n.agl;
        if (n.vfrHudAltMsl !== null) s.vfrHudAltMsl = n.vfrHudAltMsl;
        if (n.baroAlt !== null) s.baroAlt = n.baroAlt;
        s.altitude = n.altitude;
        s.agl = n.agl;
        if (n.altitude !== null) s.altitudeSource = n.altitudeSource;

        s.groundSpeed = n.groundSpeed;
        s.verticalSpeed = n.verticalSpeed;
        s.heading = n.heading;
        s.roll = n.roll;
        s.pitch = n.pitch;
        s.yaw = n.yaw;

        // Battery Voltage overwrite protection against noisy 0.1V or UINT16_MAX frames
        const hasFreshValidVolt =
            s.voltage !== null &&
            s.voltageStatus === 'valid' &&
            rec.lastBattVoltAt !== null &&
            nowMs - rec.lastBattVoltAt <= SUBSYSTEM_STALE_MS;

        s.verifiedCellCount = n.verifiedCellCount;
        s.packConfigured = n.packConfigured;

        if (n.isValidVoltage) {
            s.voltage = n.candidateV;
            s.voltageStatus = 'valid';
            s.voltageRawRejected = null;
            s.voltageValidationReason = null;
            s.voltageSource = n.candidateVSource || 'MAVLink';
            s.validCellsMv = n.validCellsMv;
            rec.lastBattVoltAt = n.battVoltAgeMs !== null ? nowMs - n.battVoltAgeMs : nowMs;
            if (alertService) await alertService.resolveConditionAlert(rec.deviceId, 'invalid_battery_voltage');
        } else if (n.isImplausibleLowVoltage) {
            if (!hasFreshValidVolt) {
                s.voltage = null;
                s.voltageStatus = 'invalid';
                s.voltageRawRejected = n.candidateV;
                s.voltageValidationReason = n.voltageValidationReason;
                s.voltageSource = n.candidateVSource || 'MAVLink';
                s.validCellsMv = [];
                rec.lastBattVoltAt = n.battVoltAgeMs !== null ? nowMs - n.battVoltAgeMs : nowMs;
                if (alertService) {
                    const detail = n.voltageValidationReason || `Pixhawk reported implausible voltage (${n.candidateV.toFixed(2)} V).`;
                    await alertService.raiseConditionAlert({
                        deviceId: rec.deviceId,
                        condKey: 'invalid_battery_voltage',
                        level: 'warning',
                        title: 'Invalid Battery Voltage Reading',
                        message: `${detail} Check power module / cell configuration.`,
                        relatedHardware: 'Battery & Power Module'
                    });
                }
            } else {
                s.voltageRawRejected = n.candidateV;
                s.voltageValidationReason = n.voltageValidationReason;
            }
        } else if (!hasFreshValidVolt && n.hasVoltageField) {
            s.voltage = null;
            s.voltageStatus = 'unavailable';
            s.voltageRawRejected = null;
            s.voltageValidationReason = null;
            s.validCellsMv = [];
        }

        if (n.batteryPct !== null) {
            s.batteryPct = n.batteryPct;
            rec.lastBattPctAt = n.battPctAgeMs !== null ? nowMs - n.battPctAgeMs : nowMs;
        } else if (n.hasBatteryPctField) {
            s.batteryPct = null;
        }

        s.currentAmps = n.currentAmps;
        s.remainingCapacityMah = n.remainingCapacityMah;
        s.estMinutes = n.estMinutes;
        s.rssiDbm = n.rssiDbm;
        s.rpm = n.rpm;
        s.payloadStatus = n.payloadStatus;

        if (s.altitude !== null) s.altHistory = [...s.altHistory.slice(-39), s.altitude];
        if (s.groundSpeed !== null) s.speedHistory = [...s.speedHistory.slice(-39), s.groundSpeed];
        if (n.isValidVoltage) s.voltageHistory = [...s.voltageHistory.slice(-39), n.candidateV];

        if (hasHeartbeatData) {
            const effectiveStageIdx = s.armed === false ? 0 : n.stageIndex !== null ? n.stageIndex : 0;
            if (effectiveStageIdx !== s.stageIndex) {
                s.stageIndex = effectiveStageIdx;
                s.stageTimestamps[STAGES[effectiveStageIdx].id] = formatTime(new Date(nowMs));
            }
        }

        const gpsEval = evaluateGpsQuality({
            wsOpen: true,
            isStale: false,
            hasGpsData: rec.lastGpsAt !== null,
            isLiveGps: n.hasValidGpsFix,
            gpsFix: s.gpsFix,
            satellites: s.satellites,
            hdop: s.hdop
        });

        if (alertService) {
            if (gpsEval.qualityLevel === 'poor') {
                await alertService.raiseConditionAlert({
                    deviceId: rec.deviceId,
                    condKey: 'poor_gps_quality',
                    level: 'warning',
                    title: 'Poor GPS Position Quality',
                    message: gpsEval.warning,
                    relatedHardware: 'u-blox NEO-M8N GPS + Compass'
                });
            } else if (gpsEval.qualityLevel === 'moderate' || gpsEval.qualityLevel === 'good') {
                await alertService.resolveConditionAlert(rec.deviceId, 'poor_gps_quality');
            }

            if (s.prevHwArmed !== null && s.armed !== null && s.armed !== s.prevHwArmed) {
                await alertService.raiseConditionAlert({
                    deviceId: rec.deviceId,
                    condKey: null,
                    level: s.armed ? 'warning' : 'info',
                    title: s.armed ? 'Aircraft Armed' : 'Aircraft Disarmed',
                    message: `Pixhawk reported ${s.armed ? 'ARMED' : 'DISARMED'} (${s.flightMode || 'N/A'}).`,
                    relatedHardware: 'Pixhawk 2.4.8 Flight Controller'
                });
            }

            if (s.prevHwGpsFix !== null && s.prevHwGpsFix !== 'No Fix' && s.gpsFix === 'No Fix') {
                await alertService.raiseConditionAlert({
                    deviceId: rec.deviceId,
                    condKey: 'gps_fix_lost',
                    level: 'warning',
                    title: 'GPS Fix Lost',
                    message: `GNSS receiver lost valid fix (${s.satellites ?? 0} satellites visible).`,
                    relatedHardware: 'u-blox NEO-M8N GPS + Compass'
                });
            }

            if (s.batteryPct !== null && s.batteryPct < 20) {
                await alertService.raiseConditionAlert({
                    deviceId: rec.deviceId,
                    condKey: 'low_battery',
                    level: 'critical',
                    title: 'Low Battery (<20%)',
                    message: `Pixhawk battery telemetry reported ${s.batteryPct}%.`,
                    relatedHardware: 'Battery & Power Module'
                });
            } else if (s.batteryPct !== null && s.batteryPct >= 22) {
                await alertService.resolveConditionAlert(rec.deviceId, 'low_battery');
            }
        }

        if (flightService) {
            await flightService.observeTelemetry(rec.deviceId, s);
        }

        s.prevHwArmed = s.armed;
        s.prevHwMode = s.flightMode;
        s.prevHwGpsFix = s.gpsFix;

        await persistSampleIfDue(rec, n, nowMs);

        const snapshot = buildSnapshot(rec, nowMs);
        emitter.emit('telemetry:update', snapshot);
        if (prevConnState !== rec.connectionState) {
            emitter.emit('device:status', buildDeviceStatus(rec, nowMs));
        }

        return { ok: true, snapshot };
    }

    async function checkStaleAll(nowMs = Date.now()) {
        for (const rec of devices.values()) {
            const isStreamStale = rec.lastPacketAt !== null && nowMs - rec.lastPacketAt > config.staleThresholdMs;
            if (isStreamStale && rec.connectionState === 'connected_valid') {
                rec.connectionState = 'stale';
                rec.telemetryValid = false;
                if (alertService) {
                    await alertService.raiseConditionAlert({
                        deviceId: rec.deviceId,
                        condKey: 'telemetry_stale',
                        level: 'warning',
                        title: 'Telemetry Stale',
                        message: `No valid hardware packet received from ${rec.deviceId} for ${Math.round((nowMs - rec.lastPacketAt) / 1000)}s.`,
                        relatedHardware: 'ESP32 DevKit V1 Telemetry Bridge'
                    });
                }
                const status = buildDeviceStatus(rec, nowMs);
                emitter.emit('telemetry:stale', {
                    deviceId: rec.deviceId,
                    staleAt: new Date(nowMs).toISOString(),
                    lastTelemetryAt: status.lastTelemetryAt,
                    silenceMs: nowMs - rec.lastPacketAt
                });
                emitter.emit('device:status', status);
            }

            if (rec.wsConnected && rec.lastHeartbeatAt !== null && nowMs - rec.lastHeartbeatAt > config.heartbeatStaleMs && alertService) {
                await alertService.raiseConditionAlert({
                    deviceId: rec.deviceId,
                    condKey: 'pixhawk_heartbeat_lost',
                    level: 'warning',
                    title: 'Pixhawk Heartbeat Lost',
                    message: `No valid autopilot HEARTBEAT received from ${rec.deviceId} for ${Math.round((nowMs - rec.lastHeartbeatAt) / 1000)}s.`,
                    relatedHardware: 'Pixhawk 2.4.8 Flight Controller'
                });
            }
        }
    }

    function getLatestSnapshot(deviceId = config.defaultDeviceId) {
        const rec = ensureDevice(deviceId);
        return buildSnapshot(rec);
    }

    function getDeviceStatus(deviceId = config.defaultDeviceId) {
        if (!devices.has(deviceId)) return null;
        return buildDeviceStatus(devices.get(deviceId));
    }

    function listDevices() {
        const nowMs = Date.now();
        return Array.from(devices.values()).map((rec) => buildDeviceStatus(rec, nowMs));
    }

    async function getTelemetryHistory({ deviceId = config.defaultDeviceId, limit = 100 } = {}) {
        const safeLimit = Math.min(500, Math.max(1, Number(limit) || 100));
        if (dbManager.getStatus().connected) {
            try {
                const TelemetrySample = dbManager.getTelemetrySampleModel();
                const docs = await TelemetrySample.find({ deviceId }).sort({ recordedAt: -1 }).limit(safeLimit).lean();
                return {
                    source: 'MongoDB Atlas (24h TTL sampled >=5s)',
                    count: docs.length,
                    samples: docs.map((d) => ({
                        ...d,
                        recordedAt: d.recordedAt instanceof Date ? d.recordedAt.toISOString() : d.recordedAt
                    }))
                };
            } catch (err) {
                log.warn('MongoDB telemetry history query failed, falling back to memory buffer', { error: err.message });
            }
        }
        const rec = ensureDevice(deviceId);
        const samples = rec.historyBuffer.slice(0, safeLimit);
        return {
            source: 'Memory Ring Buffer (Sampled >=5s)',
            count: samples.length,
            samples
        };
    }

    return {
        ensureDevice,
        markDeviceConnected,
        markDeviceDisconnected,
        ingestPacket,
        checkStaleAll,
        getLatestSnapshot,
        getDeviceStatus,
        listDevices,
        getTelemetryHistory
    };
}

module.exports = {
    createTelemetryService
};
