'use strict';

const {
    STAGES,
    bearingToCompass,
    formatTime,
    evaluateGpsQuality,
    evaluateRcLinkState,
    evaluateEscMotorsState,
    evaluatePayloadSensorState,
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
            lastRcInputAt: null,
            lastRssiAt: null,
            lastBattVoltAt: null,
            lastBattPctAt: null,
            lastGlobalPosAt: null,
            lastVfrHudAt: null,
            lastBaroAt: null,
            lastServoAt: null,
            lastValidMotorPwmAt: null,
            lastEscRpmAt: null,
            lastPayloadSensorAt: null,
            lastPayloadInputAt: null,
            payloadStaleEmitted: false,
            lastSampleSavedAt: 0,
            state: {
                stageIndex: null,
                stageTimestamps: {},
                stageTimestampsMs: {},
                stageCompletedTimestamps: {},
                stageCompletedTimestampsMs: {},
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
                gpsRawAltMsl: null,
                gpsVelMs: null,
                baroAlt: null,
                verticalSpeed: null,
                groundSpeed: null,
                heading: null,
                roll: null,
                pitch: null,
                yaw: null,
                batteryPct: null,
                batteryPctSource: 'N/A',
                voltage: null,
                voltageStatus: 'unavailable',
                voltageRawRejected: null,
                voltageValidationReason: null,
                verifiedCellCount: config.batteryCellCount ?? null,
                packConfigured: Boolean(config.batteryCellCount),
                voltageSource: 'N/A',
                validCellsMv: [],
                currentAmps: null,
                currentSource: 'N/A',
                remainingCapacityMah: null,
                estMinutes: null,
                rssiDbm: null,
                rcChannelCount: null,
                rcValidChannelCount: null,
                rcChannels: null,
                rcInputValid: null,
                rcInputLost: false,
                satellites: null,
                gpsFix: 'No Fix',
                hdop: null,
                payloadStatus: 'Not Reported',
                payload: {
                    medicineStatus: 'UNKNOWN',
                    inputAvailable: false,
                    connectionVerified: false,
                    readingValid: false,
                    sensorConnected: false,
                    sensorValid: false,
                    sensorMode: 'unconfigured',
                    lastChangedAt: null,
                    lastChangedAtMs: null,
                    lastUpdatedAt: null,
                    lastUpdatedAtMs: null
                },
                servoOutputsUs: null,
                motorOutputsUs: null,
                motorOutputsValid: false,
                rpm: null,
                lat: null,
                lng: null,
                lastKnownCoord: null,
                lastKnownCoordAt: null,
                lastKnownCoordAtMs: null,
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

    function resolveKnownDevice(deviceId = config.defaultDeviceId) {
        const id = (typeof deviceId === 'string' && deviceId.trim()) ? deviceId.trim() : config.defaultDeviceId;
        if (devices.has(id)) return devices.get(id);
        if (id === config.defaultDeviceId || (Array.isArray(config.allowedDeviceIds) && config.allowedDeviceIds.includes(id))) {
            return ensureDevice(id);
        }
        return null;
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
        const isGpsStale = rec.lastGpsAt !== null && nowMs - rec.lastGpsAt > SUBSYSTEM_STALE_MS;
        const isRcStale = rec.lastRcAt !== null && nowMs - rec.lastRcAt > SUBSYSTEM_STALE_MS;
        const isRssiStale = rec.lastRssiAt !== null && nowMs - rec.lastRssiAt > SUBSYSTEM_STALE_MS;
        const isServoStale = rec.lastValidMotorPwmAt !== null && nowMs - rec.lastValidMotorPwmAt > SUBSYSTEM_STALE_MS;
        const isEscRpmStale = rec.lastEscRpmAt !== null && nowMs - rec.lastEscRpmAt > SUBSYSTEM_STALE_MS;
        const payloadAgeMs = rec.lastPayloadSensorAt !== null ? Math.max(0, nowMs - rec.lastPayloadSensorAt) : null;
        const inputAgeMs = rec.lastPayloadInputAt !== null ? Math.max(0, nowMs - rec.lastPayloadInputAt) : null;
        const isPayloadStale = rec.lastPayloadSensorAt !== null && payloadAgeMs > SUBSYSTEM_STALE_MS;
        const isInputStale = rec.lastPayloadInputAt !== null && inputAgeMs > SUBSYSTEM_STALE_MS;
        const payloadHealth = evaluatePayloadSensorState({
            wsOpen: rec.wsConnected,
            isStale,
            isPayloadStale,
            isInputStale,
            payload: s.payload
        });
        const payloadOnline = payloadHealth.readingValid;
        const effectivePayload = {
            medicineStatus: payloadHealth.medicineStatus,
            inputAvailable: payloadHealth.inputAvailable,
            connectionVerified: payloadHealth.connectionVerified,
            readingValid: payloadHealth.readingValid,
            sensorConnected: Boolean(payloadOnline),
            sensorValid: Boolean(payloadOnline),
            sensorHealthStatus: payloadHealth.status,
            sensorMode: payloadHealth.sensorMode,
            isStale: payloadHealth.stale,
            lastChangedAt: s.payload ? s.payload.lastChangedAt : null,
            lastChangedAtMs: s.payload ? s.payload.lastChangedAtMs : null,
            lastUpdatedAt: s.payload ? s.payload.lastUpdatedAt : null,
            lastUpdatedAtMs: s.payload ? s.payload.lastUpdatedAtMs : null,
            lastUpdatedTimeStr: s.payload && s.payload.lastUpdatedAtMs ? formatTime(new Date(s.payload.lastUpdatedAtMs)) : 'N/A',
            sampleAgeMs: payloadAgeMs !== null ? payloadAgeMs : inputAgeMs
        };

        const rcLink = evaluateRcLinkState({
            wsOpen: rec.wsConnected,
            isStale,
            isRcStale,
            isRssiStale,
            hasRcFrame: rec.lastRcAt !== null || s.rcChannelCount !== null || s.rcChannels !== null,
            rcInputValid: s.rcInputValid,
            rcInputLost: s.rcInputLost,
            rcChannelCount: s.rcChannelCount,
            rcValidChannelCount: s.rcValidChannelCount,
            rssiDbm: s.rssiDbm
        });

        const escMotors = evaluateEscMotorsState({
            wsOpen: rec.wsConnected,
            isStale,
            isServoStale,
            isEscRpmStale,
            motorOutputsUs: s.motorOutputsUs,
            hasValidMotorPwm: s.motorOutputsValid,
            rpm: s.rpm
        });
        const isLiveGps =
            s.lat !== null &&
            s.lng !== null &&
            s.gpsFix !== 'No Fix' &&
            !isStale &&
            !isGpsStale &&
            effectiveConn === 'connected_valid';

        const gpsQuality = evaluateGpsQuality({
            wsOpen: rec.wsConnected,
            isStale,
            isGpsStale,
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
            isGpsStale,
            isLiveGps,
            gpsQuality,
            flightStageLabel,
            serverTimeMs: nowMs,
            lastPacketAt: rec.lastPacketAt,
            packetAgeMs: rec.lastPacketAt !== null ? Math.max(0, nowMs - rec.lastPacketAt) : null,
            heartbeatAgeMs: rec.lastHeartbeatAt !== null ? Math.max(0, nowMs - rec.lastHeartbeatAt) : null,
            gpsAgeServerMs: rec.lastGpsAt !== null ? Math.max(0, nowMs - rec.lastGpsAt) : null,
            rcAgeServerMs: rec.lastRcAt !== null ? Math.max(0, nowMs - rec.lastRcAt) : null,
            rcInputAgeServerMs: rec.lastRcInputAt !== null ? Math.max(0, nowMs - rec.lastRcInputAt) : null,
            rssiAgeServerMs: rec.lastRssiAt !== null ? Math.max(0, nowMs - rec.lastRssiAt) : null,
            servoAgeServerMs: rec.lastServoAt !== null ? Math.max(0, nowMs - rec.lastServoAt) : null,
            motorPwmAgeServerMs: rec.lastValidMotorPwmAt !== null ? Math.max(0, nowMs - rec.lastValidMotorPwmAt) : null,
            escRpmAgeServerMs: rec.lastEscRpmAt !== null ? Math.max(0, nowMs - rec.lastEscRpmAt) : null,
            battVoltAgeServerMs: rec.lastBattVoltAt !== null ? Math.max(0, nowMs - rec.lastBattVoltAt) : null,
            battPctAgeServerMs: rec.lastBattPctAt !== null ? Math.max(0, nowMs - rec.lastBattPctAt) : null,
            globalPosAgeServerMs: rec.lastGlobalPosAt !== null ? Math.max(0, nowMs - rec.lastGlobalPosAt) : null,
            vfrHudAgeServerMs: rec.lastVfrHudAt !== null ? Math.max(0, nowMs - rec.lastVfrHudAt) : null,
            baroAgeServerMs: rec.lastBaroAt !== null ? Math.max(0, nowMs - rec.lastBaroAt) : null,
            lastGpsAt: rec.lastGpsAt,
            lastRcAt: rec.lastRcAt,
            lastRcInputAt: rec.lastRcInputAt,
            lastRssiAt: rec.lastRssiAt,
            lastBattVoltAt: rec.lastBattVoltAt,
            lastBattPctAt: rec.lastBattPctAt,
            lastGlobalPosAt: rec.lastGlobalPosAt,
            lastVfrHudAt: rec.lastVfrHudAt,
            lastBaroAt: rec.lastBaroAt,
            lastServoAt: rec.lastServoAt,
            lastValidMotorPwmAt: rec.lastValidMotorPwmAt,
            lastEscRpmAt: rec.lastEscRpmAt,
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
            lastKnownCoordAtMs: s.lastKnownCoordAtMs,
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
                globalPosAtMs: rec.lastGlobalPosAt,
                gpsRawMsl: !isStale && !isGpsStale ? s.gpsRawAltMsl : null,
                gpsAtMs: rec.lastGpsAt,
                vfrHudMsl: !isStale ? s.vfrHudAltMsl : null,
                vfrHudTimeStr: rec.lastVfrHudAt ? formatTime(new Date(rec.lastVfrHudAt)) : 'N/A',
                vfrHudAtMs: rec.lastVfrHudAt,
                baroMsl: !isStale ? s.baroAlt : null,
                baroTimeStr: rec.lastBaroAt ? formatTime(new Date(rec.lastBaroAt)) : 'N/A',
                baroAtMs: rec.lastBaroAt
            },
            gpsVelMs: !isStale && !isGpsStale ? s.gpsVelMs : null,
            verticalSpeed: !isStale ? s.verticalSpeed : null,
            groundSpeed: !isStale ? s.groundSpeed : null,
            groundSpeedKmh: !isStale && s.groundSpeed !== null ? +(s.groundSpeed * 3.6).toFixed(1) : null,
            batteryPct: !isStale ? s.batteryPct : null,
            batteryPctSource: !isStale ? s.batteryPctSource : 'N/A',
            voltage: !isStale && (s.voltageStatus === 'valid' || s.voltageStatus === 'unverified') ? s.voltage : null,
            voltageStatus: isStale ? 'unavailable' : s.voltageStatus,
            voltageRawRejected: !isStale ? s.voltageRawRejected : null,
            voltageValidationReason: !isStale ? s.voltageValidationReason : null,
            verifiedCellCount: !isStale ? s.verifiedCellCount : (config.batteryCellCount ?? null),
            packConfigured: s.packConfigured,
            voltageSource: !isStale ? s.voltageSource : 'N/A',
            validCellsMv: !isStale ? [...s.validCellsMv] : [],
            currentAmps: !isStale ? s.currentAmps : null,
            currentSource: !isStale ? s.currentSource : 'N/A',
            remainingCapacityMah: !isStale ? s.remainingCapacityMah : null,
            estMinutes: !isStale ? s.estMinutes : null,
            rssiDbm: !isStale && !isRssiStale ? s.rssiDbm : null,
            rcChannelCount: !isStale && !isRcStale ? s.rcChannelCount : null,
            rcValidChannelCount: !isStale && !isRcStale ? s.rcValidChannelCount : null,
            rcChannels: !isStale && !isRcStale && Array.isArray(s.rcChannels) ? [...s.rcChannels] : null,
            rcInputValid: !isStale && !isRcStale ? s.rcInputValid : null,
            rcInputLost: !isStale && !isRcStale ? s.rcInputLost : false,
            rcLink,
            satellites: !isStale && !isGpsStale ? s.satellites : null,
            gpsFix: isStale || isGpsStale ? 'Stale' : effectiveConn === 'disconnected' ? 'No Fix' : s.gpsFix,
            hdop: !isStale && !isGpsStale ? s.hdop : null,
            payloadStatus: !isStale && (payloadOnline || (s.payloadStatus !== 'Medicine Present' && s.payloadStatus !== 'Medicine Absent'))
                ? s.payloadStatus
                : 'Not Reported',
            payload: effectivePayload,
            servoOutputsUs: !isStale && Array.isArray(s.servoOutputsUs) ? [...s.servoOutputsUs] : null,
            motorOutputsUs: !isStale && !isServoStale && Array.isArray(s.motorOutputsUs) ? [...s.motorOutputsUs] : null,
            motorOutputsValid: !isStale && !isServoStale ? Boolean(s.motorOutputsValid) : false,
            rpm: !isStale && !isEscRpmStale && Array.isArray(s.rpm) ? [...s.rpm] : null,
            escMotors,
            trail: [...s.trail],
            altHistory: [...s.altHistory],
            speedHistory: [...s.speedHistory],
            voltageHistory: [...s.voltageHistory],
            stageTimestamps: { ...s.stageTimestamps },
            stageTimestampsMs: { ...s.stageTimestampsMs },
            stageCompletedTimestamps: { ...s.stageCompletedTimestamps },
            stageCompletedTimestampsMs: { ...s.stageCompletedTimestampsMs },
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
                    rcStatus: rcLink.status,
                    rcRssiStatus: rcLink.rssiStatus,
                    escStatus: escMotors.status,
                    motorPwmStatus: escMotors.motorPwmStatus,
                    escRpmStatus: escMotors.escRpmStatus,
                    payloadSensor: payloadHealth,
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
        if (flightService && typeof flightService.observeStale === 'function') {
            await flightService.observeStale(rec.deviceId, Date.now());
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

        if (flightService && typeof flightService.observeStale === 'function') {
            await flightService.observeStale(rec.deviceId, Date.now());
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
            voltage: rec.state.voltageStatus === 'valid' || rec.state.voltageStatus === 'unverified' ? rec.state.voltage : null,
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
        if (n.hasRssiField) {
            if (n.rssiDbm !== null) {
                rec.lastRssiAt = n.rssiAgeMs !== null ? nowMs - n.rssiAgeMs : nowMs;
                if (!n.hasRcChannelsField) rec.lastRcAt = rec.lastRssiAt;
            } else {
                rec.lastRssiAt = null;
            }
        }
        if (n.hasRcChannelsField) {
            const rcFrameTs = n.rcAgeMs !== null ? nowMs - n.rcAgeMs : nowMs;
            rec.lastRcAt = rcFrameTs;
            if (n.rcInputValid === true) {
                rec.lastRcInputAt = n.rcInputAgeMs !== null ? nowMs - n.rcInputAgeMs : rcFrameTs;
            }
        }
        if (n.hasServoField) {
            if (Array.isArray(n.servoOutputsUs)) {
                const srvTs = n.servoAgeMs !== null ? nowMs - n.servoAgeMs : nowMs;
                rec.lastServoAt = srvTs;
                rec.lastValidMotorPwmAt = n.motorOutputsValid ? srvTs : null;
            } else {
                rec.lastServoAt = null;
                rec.lastValidMotorPwmAt = null;
            }
        }
        if (n.hasRpmField) {
            if (Array.isArray(n.rpm)) {
                rec.lastEscRpmAt = n.escRpmAgeMs !== null ? nowMs - n.escRpmAgeMs : nowMs;
            } else {
                rec.lastEscRpmAt = null;
            }
        }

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
        if (n.gpsRawAltMsl !== null) s.gpsRawAltMsl = n.gpsRawAltMsl;
        s.gpsVelMs = n.gpsVelMs;

        if (n.hasValidGpsFix) {
            const gpsTs = rec.lastGpsAt || nowMs;
            s.lastKnownCoord = [n.lat, n.lng];
            s.lastKnownCoordAt = formatTime(new Date(gpsTs));
            s.lastKnownCoordAtMs = gpsTs;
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
            if (alertService) {
                await alertService.resolveConditionAlert(rec.deviceId, 'invalid_battery_voltage');
                await alertService.resolveConditionAlert(rec.deviceId, 'unverified_battery');
            }
        } else if (n.isUnverifiedBattery) {
            s.voltage = n.candidateV;
            s.voltageStatus = 'unverified';
            s.voltageRawRejected = null;
            s.voltageValidationReason = n.voltageValidationReason;
            s.voltageSource = n.candidateVSource || 'MAVLink';
            s.validCellsMv = n.validCellsMv;
            rec.lastBattVoltAt = n.battVoltAgeMs !== null ? nowMs - n.battVoltAgeMs : nowMs;
            if (alertService) {
                await alertService.resolveConditionAlert(rec.deviceId, 'invalid_battery_voltage');
                await alertService.raiseConditionAlert({
                    deviceId: rec.deviceId,
                    condKey: 'unverified_battery',
                    level: 'warning',
                    title: 'Battery State Unverified',
                    message: n.voltageValidationReason || `Reported ${n.candidateV.toFixed(2)} V without verified pack configuration.`,
                    relatedHardware: 'Battery & Power Module'
                });
            }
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
                    await alertService.resolveConditionAlert(rec.deviceId, 'unverified_battery');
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
            s.batteryPctSource = n.batteryPctSource || 'SYS_STATUS.battery_remaining';
            rec.lastBattPctAt = n.battPctAgeMs !== null ? nowMs - n.battPctAgeMs : nowMs;
        } else if (n.hasBatteryPctField) {
            s.batteryPct = null;
            s.batteryPctSource = 'N/A';
        }

        s.currentAmps = n.currentAmps;
        if (n.currentAmps !== null) s.currentSource = n.currentSource || 'SYS_STATUS.current_battery';
        s.remainingCapacityMah = n.remainingCapacityMah;
        s.estMinutes = n.estMinutes;
        if (n.hasRssiField) s.rssiDbm = n.rssiDbm;
        if (n.hasRcChannelsField) {
            s.rcChannelCount = n.rcChannelCount;
            s.rcValidChannelCount = n.rcValidChannelCount;
            s.rcChannels = Array.isArray(n.rcChannels) ? [...n.rcChannels] : null;
            s.rcInputValid = n.rcInputValid;
            s.rcInputLost = n.rcInputLost;
        }
        if (n.hasServoField) {
            s.servoOutputsUs = Array.isArray(n.servoOutputsUs) ? [...n.servoOutputsUs] : null;
            s.motorOutputsUs = Array.isArray(n.motorOutputsUs) ? [...n.motorOutputsUs] : null;
            s.motorOutputsValid = n.motorOutputsValid;
        }
        if (n.hasRpmField) {
            s.rpm = Array.isArray(n.rpm) ? [...n.rpm] : null;
        }
        s.payloadStatus = n.payloadStatus;
        if (n.payload) {
            const sampleTs = n.payload.sampleAgeMs !== null
                ? Math.max(0, nowMs - n.payload.sampleAgeMs)
                : (n.payload.lastUpdatedAtMs !== null ? Math.min(nowMs, n.payload.lastUpdatedAtMs) : nowMs);

            rec.lastPayloadInputAt = n.payload.inputAvailable ? sampleTs : null;

            if (n.payload.sensorConnected && n.payload.sensorValid) {
                const prevMedStatus = s.payload ? s.payload.medicineStatus : 'UNKNOWN';
                const changedTs = n.payload.changedAgoMs !== null
                    ? Math.max(0, nowMs - n.payload.changedAgoMs)
                    : n.payload.lastChangedAtMs !== null
                        ? Math.min(sampleTs, n.payload.lastChangedAtMs)
                        : (prevMedStatus !== n.payload.medicineStatus || !(s.payload && s.payload.lastChangedAtMs)
                            ? sampleTs
                            : s.payload.lastChangedAtMs);

                rec.lastPayloadSensorAt = sampleTs;
                rec.payloadStaleEmitted = false;
                s.payload = {
                    medicineStatus: n.payload.medicineStatus,
                    inputAvailable: n.payload.inputAvailable,
                    connectionVerified: n.payload.connectionVerified,
                    readingValid: true,
                    sensorConnected: true,
                    sensorValid: true,
                    sensorMode: n.payload.sensorMode,
                    lastChangedAt: changedTs !== null ? new Date(changedTs).toISOString() : null,
                    lastChangedAtMs: changedTs,
                    lastUpdatedAt: new Date(sampleTs).toISOString(),
                    lastUpdatedAtMs: sampleTs
                };
            } else {
                const prevStatus = s.payload ? s.payload.medicineStatus : 'UNKNOWN';
                const prevUpdatedAt = s.payload ? s.payload.lastUpdatedAt : null;
                const prevUpdatedAtMs = s.payload ? s.payload.lastUpdatedAtMs : null;
                const prevChangedAt = s.payload ? s.payload.lastChangedAt : null;
                const prevChangedAtMs = s.payload ? s.payload.lastChangedAtMs : null;
                const changedNow = prevStatus !== 'UNKNOWN';

                rec.lastPayloadSensorAt = null;
                rec.payloadStaleEmitted = false;
                s.payload = {
                    medicineStatus: 'UNKNOWN',
                    inputAvailable: Boolean(n.payload.inputAvailable),
                    connectionVerified: false,
                    readingValid: false,
                    sensorConnected: Boolean(n.payload.inputAvailable),
                    sensorValid: false,
                    sensorMode: n.payload.sensorMode,
                    lastChangedAt: changedNow ? new Date(nowMs).toISOString() : prevChangedAt,
                    lastChangedAtMs: changedNow ? nowMs : prevChangedAtMs,
                    lastUpdatedAt: prevUpdatedAt,
                    lastUpdatedAtMs: prevUpdatedAtMs
                };
            }
        }

        if (s.altitude !== null) s.altHistory = [...s.altHistory.slice(-39), s.altitude];
        if (s.groundSpeed !== null) s.speedHistory = [...s.speedHistory.slice(-39), s.groundSpeed];
        if (n.isValidVoltage || n.isUnverifiedBattery) s.voltageHistory = [...s.voltageHistory.slice(-39), n.candidateV];

        if (hasHeartbeatData) {
            const prevIdx = s.stageIndex;
            const effectiveStageIdx = s.armed === false ? 0 : n.stageIndex !== null ? n.stageIndex : 0;
            if (effectiveStageIdx !== prevIdx) {
                if (prevIdx !== null && (effectiveStageIdx > prevIdx || (prevIdx === STAGES.length - 1 && s.armed === false && effectiveStageIdx === 0))) {
                    const prevId = STAGES[prevIdx].id;
                    s.stageCompletedTimestamps[prevId] = formatTime(new Date(nowMs));
                    s.stageCompletedTimestampsMs[prevId] = nowMs;
                }
                if (prevIdx === 0 && effectiveStageIdx === 1) {
                    for (let i = 1; i < STAGES.length; i += 1) {
                        delete s.stageCompletedTimestamps[STAGES[i].id];
                        delete s.stageCompletedTimestampsMs[STAGES[i].id];
                        delete s.stageTimestamps[STAGES[i].id];
                        delete s.stageTimestampsMs[STAGES[i].id];
                    }
                }
                s.stageIndex = effectiveStageIdx;
                s.stageTimestamps[STAGES[effectiveStageIdx].id] = formatTime(new Date(nowMs));
                s.stageTimestampsMs[STAGES[effectiveStageIdx].id] = nowMs;
            }
        }

        const isGpsStaleNow = rec.lastGpsAt !== null && nowMs - rec.lastGpsAt > SUBSYSTEM_STALE_MS;
        const gpsEval = evaluateGpsQuality({
            wsOpen: true,
            isStale: false,
            isGpsStale: isGpsStaleNow,
            hasGpsData: rec.lastGpsAt !== null,
            isLiveGps: n.hasValidGpsFix && !isGpsStaleNow,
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

        const snapshot = buildSnapshot(rec, nowMs);

        if (flightService) {
            await flightService.observeTelemetry(
                rec.deviceId,
                {
                    ...snapshot,
                    trail: s.trail,
                    payloadStatus: s.payload ? s.payload.medicineStatus : 'UNKNOWN'
                },
                {
                    nowMs,
                    gpsUpdated: n.hasValidGpsFix,
                    hasGpsPacketData: n.flags.hasGpsPacketData
                }
            );
        }

        s.prevHwArmed = s.armed;
        s.prevHwMode = s.flightMode;
        s.prevHwGpsFix = s.gpsFix;

        await persistSampleIfDue(rec, n, nowMs);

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
                if (flightService && typeof flightService.observeStale === 'function') {
                    await flightService.observeStale(rec.deviceId, nowMs);
                }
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

            if (rec.lastPayloadSensorAt !== null && !rec.payloadStaleEmitted && nowMs - rec.lastPayloadSensorAt > SUBSYSTEM_STALE_MS) {
                rec.payloadStaleEmitted = true;
                emitter.emit('telemetry:update', buildSnapshot(rec, nowMs));
            }
        }
    }

    function getLatestSnapshot(deviceId = config.defaultDeviceId) {
        const rec = resolveKnownDevice(deviceId);
        return buildSnapshot(rec || createEmptyDeviceRecord(deviceId || config.defaultDeviceId));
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
        const rec = resolveKnownDevice(deviceId);
        const samples = rec ? rec.historyBuffer.slice(0, safeLimit) : [];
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
