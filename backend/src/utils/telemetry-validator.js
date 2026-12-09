'use strict';

const UINT16_MAX = 65535;
const MIN_CELL_VOLTS = 3.0;
const MAX_CELL_VOLTS = 4.4;
const MIN_MULTICELL_PLAUSIBLE_BATT_V = 6.0; // Minimum 2S dead floor (rejects USB/bench 3.01V-5.99V noise)
const MIN_PLAUSIBLE_BATT_V = MIN_MULTICELL_PLAUSIBLE_BATT_V;
const MAX_PLAUSIBLE_BATT_V = 60.0;
const PWM_VALID_MIN_US = 800;
const PWM_VALID_MAX_US = 2200;
const RC_MIN_ACTIVE_CHANNELS = 4;
const MOTOR_CHANNEL_COUNT = 4;
const DEFAULT_MOTOR_CHANNEL_INDICES = [0, 1, 2, 3]; // Pixhawk 2.4.8 MAIN OUT 1-4 -> M1-M4
const COMPASS_16 = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];
const VALID_GPS_FIXES = new Set(['No Fix', '2D Fix', '3D Fix', 'DGPS', 'RTK Float', '3D RTK Fix']);
const VALID_MEDICINE_STATUSES = new Set(['PRESENT', 'ABSENT', 'UNKNOWN']);

const STAGES = [
    { id: 'standby', label: 'Standby', mode: 'STANDBY' },
    { id: 'takeoff', label: 'Takeoff', mode: 'GUIDED / TAKEOFF' },
    { id: 'en_route', label: 'En Route', mode: 'AUTO' },
    { id: 'drop_zone', label: 'Drop Zone / Hover', mode: 'LOITER' },
    { id: 'delivering', label: 'Delivering Payload', mode: 'LOITER (DROP)' },
    { id: 'returning', label: 'Returning Home', mode: 'RTL' },
    { id: 'landed', label: 'Landed', mode: 'LAND' }
];

function validFiniteNumber(val, min = -Infinity, max = Infinity) {
    if (typeof val !== 'number' || !Number.isFinite(val)) return null;
    if (val < min || val > max) return null;
    return val;
}

function checkRangeIfPresent(val, fieldName, min, max, errors) {
    if (val === undefined || val === null) return null;
    if (typeof val !== 'number' || !Number.isFinite(val)) {
        errors.push(`${fieldName} must be a finite number`);
        return null;
    }
    if (val < min || val > max) {
        errors.push(`${fieldName} (${val}) out of range [${min}, ${max}]`);
        return null;
    }
    return val;
}

function checkTimestampIfPresent(val, fieldName, errors) {
    if (val === undefined || val === null) return null;
    if (typeof val === 'number') {
        if (!Number.isFinite(val) || val < 0 || val > Number.MAX_SAFE_INTEGER) {
            errors.push(`${fieldName} must be a valid epoch timestamp`);
            return null;
        }
        return Math.round(val);
    }
    if (typeof val === 'string' && val.trim()) {
        const parsedMs = Date.parse(val.trim());
        if (!Number.isFinite(parsedMs) || parsedMs < 0) {
            errors.push(`${fieldName} must be a valid ISO timestamp`);
            return null;
        }
        return Math.round(parsedMs);
    }
    errors.push(`${fieldName} must be a valid timestamp or null`);
    return null;
}

function validatePayloadSensor(rawPayload, errors) {
    if (rawPayload === undefined || rawPayload === null) {
        return null;
    }
    if (typeof rawPayload !== 'object' || Array.isArray(rawPayload)) {
        errors.push('payload must be a plain object');
        return null;
    }
    if (['__proto__', 'constructor', 'prototype'].some((k) => Object.prototype.hasOwnProperty.call(rawPayload, k))) {
        errors.push('Invalid keys in telemetry payload sensor object');
        return null;
    }

    let rawStatus = rawPayload.medicineStatus;
    if (rawStatus !== undefined && rawStatus !== null) {
        if (typeof rawStatus !== 'string') {
            errors.push('payload.medicineStatus must be a string');
            return null;
        }
        rawStatus = rawStatus.trim().toUpperCase();
        if (!VALID_MEDICINE_STATUSES.has(rawStatus)) {
            errors.push(`payload.medicineStatus '${rawStatus}' must be PRESENT, ABSENT, or UNKNOWN`);
            return null;
        }
    } else {
        rawStatus = 'UNKNOWN';
    }

    if (rawPayload.sensorConnected !== undefined && rawPayload.sensorConnected !== null && typeof rawPayload.sensorConnected !== 'boolean') {
        errors.push('payload.sensorConnected must be boolean');
        return null;
    }
    if (rawPayload.sensorValid !== undefined && rawPayload.sensorValid !== null && typeof rawPayload.sensorValid !== 'boolean') {
        errors.push('payload.sensorValid must be boolean');
        return null;
    }

    const sensorMode =
        typeof rawPayload.sensorMode === 'string' && rawPayload.sensorMode.trim()
            ? rawPayload.sensorMode.trim().slice(0, 32)
            : 'unconfigured';

    const sampleAgeMs = checkRangeIfPresent(rawPayload.sampleAgeMs, 'payload.sampleAgeMs', 0, 86400000, errors);
    const changedAgoMs = checkRangeIfPresent(rawPayload.changedAgoMs, 'payload.changedAgoMs', 0, 86400000, errors);
    const lastUpdatedAtMs = checkTimestampIfPresent(rawPayload.lastUpdatedAt, 'payload.lastUpdatedAt', errors);
    const lastChangedAtMs = checkTimestampIfPresent(rawPayload.lastChangedAt, 'payload.lastChangedAt', errors);

    // Concept A: Input availability (configured/readable GPIO or sensor channel, never claimed when disabled or unstated).
    const inputAvailable = Boolean(rawPayload.sensorConnected === true && sensorMode !== 'disabled');
    // GPIO33 digital_explicit cannot electrically detect an unplugged sensor cable; only dedicated sense/ADC-window modes can.
    const connectionVerified = Boolean(
        inputAvailable && (sensorMode === 'digital_with_sense' || sensorMode === 'analog_window')
    );

    // Concept B: Reading validity requires explicit sensorValid:true and recognized state (never infer PRESENT/ABSENT from missing sensorValid).
    const readingValid = Boolean(
        inputAvailable &&
        rawPayload.sensorValid === true &&
        (rawStatus === 'PRESENT' || rawStatus === 'ABSENT')
    );

    // Concept C: Sensor state degrades safely to UNKNOWN unless both input availability and reading validity hold.
    const medicineStatus = readingValid ? rawStatus : 'UNKNOWN';

    return {
        medicineStatus,
        inputAvailable,
        connectionVerified,
        readingValid,
        sensorConnected: inputAvailable,
        sensorValid: readingValid,
        sensorMode,
        sampleAgeMs: sampleAgeMs !== null ? Math.round(sampleAgeMs) : null,
        changedAgoMs: changedAgoMs !== null ? Math.round(changedAgoMs) : null,
        lastUpdatedAtMs,
        lastChangedAtMs
    };
}

function bearingToCompass(deg) {
    if (typeof deg !== 'number' || !Number.isFinite(deg)) return 'N/A';
    const norm = ((deg % 360) + 360) % 360;
    return COMPASS_16[Math.round(norm / 22.5) % 16];
}

function formatTime(date = new Date()) {
    return date.toLocaleTimeString('en-US', {
        hour12: false,
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit'
    });
}

function parseCellVoltagesMv(rawCells) {
    if (!Array.isArray(rawCells) || rawCells.length === 0) {
        return { cellSumV: null, validCellsMv: [], hasUnavailableCells: false, allCellsPlausible: false };
    }
    let sumMv = 0;
    const validCellsMv = [];
    let hasUnavailableCells = false;
    let allCellsPlausible = true;
    for (const raw of rawCells) {
        if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0 || raw >= UINT16_MAX) {
            hasUnavailableCells = true;
            continue;
        }
        const mv = Math.round(raw);
        if (mv < 2500 || mv > 4450) {
            allCellsPlausible = false;
        }
        sumMv += mv;
        validCellsMv.push(mv);
    }
    return {
        cellSumV: validCellsMv.length > 0 ? +(sumMv / 1000).toFixed(2) : null,
        validCellsMv,
        hasUnavailableCells,
        allCellsPlausible: validCellsMv.length > 0 && allCellsPlausible
    };
}

function evaluateBatteryVoltage({ parsedCells, scalarRawV, rawVoltageValid, configuredCellCount, rawSource, batteryPct }) {
    const validCfgCells =
        Number.isInteger(configuredCellCount) && configuredCellCount >= 1 && configuredCellCount <= 12
            ? configuredCellCount
            : null;
    const hasCellArray = parsedCells.cellSumV !== null && parsedCells.validCellsMv.length > 0;
    const cellArrayPlausible = hasCellArray && parsedCells.validCellsMv.length >= 2 && parsedCells.allCellsPlausible;
    const verifiedCellCount = validCfgCells || (cellArrayPlausible ? parsedCells.validCellsMv.length : null);
    const packVerified = Boolean(
        (validCfgCells && (!hasCellArray || parsedCells.validCellsMv.length === validCfgCells)) ||
        cellArrayPlausible
    );

    const minPackV = verifiedCellCount
        ? +(Math.max(verifiedCellCount === 1 ? MIN_CELL_VOLTS : MIN_MULTICELL_PLAUSIBLE_BATT_V, verifiedCellCount * MIN_CELL_VOLTS)).toFixed(2)
        : MIN_MULTICELL_PLAUSIBLE_BATT_V;
    const maxPackV = verifiedCellCount
        ? +(Math.min(MAX_PLAUSIBLE_BATT_V, verifiedCellCount * MAX_CELL_VOLTS)).toFixed(2)
        : MAX_PLAUSIBLE_BATT_V;

    function isPlausibleCandidate(v, fromCells) {
        if (v === null || !Number.isFinite(v)) return { ok: false, reason: 'Voltage missing or non-finite' };
        if (fromCells && validCfgCells && parsedCells.validCellsMv.length !== validCfgCells) {
            return {
                ok: false,
                reason: `Reported ${parsedCells.validCellsMv.length} cells does not match configured ${validCfgCells}S pack`
            };
        }
        if (fromCells && !parsedCells.allCellsPlausible) {
            return { ok: false, reason: 'Individual cell voltage outside 2.50-4.45 V range' };
        }
        if (v < minPackV || v > maxPackV) {
            const label = verifiedCellCount ? `${verifiedCellCount}S pack range (${minPackV.toFixed(1)}-${maxPackV.toFixed(1)} V)` : `multi-cell threshold (>= ${minPackV.toFixed(1)} V)`;
            return { ok: false, reason: `Reading ${v.toFixed(2)} V outside expected ${label}` };
        }
        return { ok: true, reason: null };
    }

    let candidateV = null;
    let candidateVSource = rawSource || null;
    let selectedFromCells = false;

    if (hasCellArray && isPlausibleCandidate(parsedCells.cellSumV, true).ok) {
        candidateV = parsedCells.cellSumV;
        candidateVSource = candidateVSource || 'BATTERY_STATUS.voltages[]';
        selectedFromCells = true;
    } else if (scalarRawV !== null && rawVoltageValid !== false && isPlausibleCandidate(scalarRawV, false).ok) {
        candidateV = +scalarRawV.toFixed(2);
        candidateVSource = candidateVSource || 'SYS_STATUS.voltage_battery';
    } else if (hasCellArray && parsedCells.cellSumV > 0) {
        candidateV = parsedCells.cellSumV;
        candidateVSource = candidateVSource || 'BATTERY_STATUS.voltages[]';
        selectedFromCells = true;
    } else if (scalarRawV !== null && scalarRawV > 0) {
        candidateV = +scalarRawV.toFixed(2);
        candidateVSource = candidateVSource || 'SYS_STATUS.voltage_battery';
    }

    let isValidVoltage = false;
    let isUnverifiedBattery = false;
    let reason = null;
    if (candidateV !== null) {
        if (rawVoltageValid === false) {
            reason = `Bridge flagged voltage reading (${candidateV.toFixed(2)} V) implausible`;
        } else {
            const check = isPlausibleCandidate(candidateV, selectedFromCells);
            if (!check.ok) {
                reason = check.reason;
            } else if (!packVerified) {
                isUnverifiedBattery = true;
                reason = `Battery State Unverified: ${candidateV.toFixed(2)} V reported without confirmed cell count or per-cell telemetry; verify pack with a multimeter & calibrate power module`;
            } else if (typeof batteryPct === 'number' && Number.isFinite(batteryPct) && verifiedCellCount) {
                const perCellV = candidateV / verifiedCellCount;
                if ((batteryPct >= 85 && perCellV < 3.72) || (batteryPct <= 15 && perCellV > 4.05)) {
                    isUnverifiedBattery = true;
                    reason = `Battery State Unverified: ${candidateV.toFixed(2)} V (${perCellV.toFixed(2)} V/cell for ${verifiedCellCount}S) conflicts with reported ${Math.round(batteryPct)}% remaining`;
                } else {
                    isValidVoltage = true;
                }
            } else {
                isValidVoltage = true;
            }
        }
    }

    const voltageStatus = isValidVoltage
        ? 'valid'
        : isUnverifiedBattery
            ? 'unverified'
            : candidateV !== null && candidateV > 0
                ? 'invalid'
                : 'unavailable';
    const isImplausibleLowVoltage = voltageStatus === 'invalid';
    return {
        candidateV,
        candidateVSource,
        voltageStatus,
        isValidVoltage,
        isUnverifiedBattery,
        isImplausibleLowVoltage,
        verifiedCellCount,
        packConfigured: Boolean(validCfgCells),
        packVerified,
        voltageValidationReason: reason
    };
}

function evaluateGpsQuality({ wsOpen, isStale, isGpsStale = false, hasGpsData, isLiveGps, gpsFix, satellites, hdop }) {
    const gpsTimeout = Boolean(isStale || isGpsStale);
    const moduleStatus = !wsOpen
        ? 'Disconnected'
        : !hasGpsData
            ? 'Waiting for Data'
            : gpsTimeout
                ? 'Stale'
                : 'Connected';

    const freshness = !wsOpen ? 'Offline' : gpsTimeout ? 'Stale' : hasGpsData ? 'Fresh' : 'Waiting';
    const fixAcquired = isLiveGps && gpsFix !== 'No Fix';

    if (!wsOpen || gpsTimeout || !fixAcquired) {
        return {
            moduleStatus,
            fixStatus: gpsTimeout ? 'Stale' : !wsOpen ? 'No Fix' : gpsFix || 'No Fix',
            qualityLevel: 'unavailable',
            qualityLabel: !fixAcquired && hasGpsData && !gpsTimeout ? 'No Valid Fix' : 'Unavailable',
            freshness,
            autonomousReady: false,
            warning: !wsOpen
                ? 'Hardware disconnected'
                : gpsTimeout
                    ? 'GPS telemetry stale (>5s)'
                    : 'Waiting for 2D/3D GPS fix'
        };
    }

    const satsLow = typeof satellites === 'number' && satellites < 6;
    const satsModerate = typeof satellites === 'number' && satellites >= 6 && satellites < 8;
    const hdopPoor = typeof hdop === 'number' && hdop > 2.5;
    const hdopModerate = typeof hdop === 'number' && hdop > 1.5 && hdop <= 2.5;

    if (satsLow || hdopPoor || satellites === null) {
        return {
            moduleStatus,
            fixStatus: gpsFix,
            qualityLevel: 'poor',
            qualityLabel: 'Poor Quality',
            freshness,
            autonomousReady: false,
            warning: `Poor GPS position quality (${satellites ?? 'N/A'} sats${typeof hdop === 'number' ? `, HDOP ${hdop.toFixed(2)}` : ''}) — move outdoors with clear sky view; autonomous flight blocked`
        };
    }

    if (satsModerate || hdopModerate) {
        return {
            moduleStatus,
            fixStatus: gpsFix,
            qualityLevel: 'moderate',
            qualityLabel: 'Moderate Quality',
            freshness,
            autonomousReady: false,
            warning: `Marginal GPS precision (${satellites} sats${typeof hdop === 'number' ? `, HDOP ${hdop.toFixed(2)}` : ''}) — improve satellite reception & lower HDOP <= 1.50`
        };
    }

    return {
        moduleStatus,
        fixStatus: gpsFix,
        qualityLevel: 'good',
        qualityLabel: 'Good Quality',
        freshness,
        autonomousReady: true,
        warning: null
    };
}

function validateAndNormalizeTelemetry(rawInput, authenticatedDeviceId, options = {}) {
    if (!rawInput || typeof rawInput !== 'object' || Array.isArray(rawInput)) {
        return { ok: false, error: 'Telemetry payload must be a JSON object.' };
    }
    if (
        ['__proto__', 'constructor', 'prototype'].some((k) => Object.prototype.hasOwnProperty.call(rawInput, k))
    ) {
        return { ok: false, error: 'Invalid keys in telemetry payload.' };
    }

    const errors = [];

    const hasForbiddenKey = (obj) =>
        obj &&
        typeof obj === 'object' &&
        ['__proto__', 'constructor', 'prototype'].some((k) => Object.prototype.hasOwnProperty.call(obj, k));

    // Normalize optional nested sections alongside flat canonical schema
    const gpsObj = rawInput.gps && typeof rawInput.gps === 'object' ? rawInput.gps : {};
    const battObj = rawInput.battery && typeof rawInput.battery === 'object' ? rawInput.battery : {};
    const attObj = rawInput.attitude && typeof rawInput.attitude === 'object' ? rawInput.attitude : {};
    const speedObj = rawInput.speed && typeof rawInput.speed === 'object' ? rawInput.speed : {};
    const altObj = rawInput.altitude && typeof rawInput.altitude === 'object' ? rawInput.altitude : {};
    if ([gpsObj, battObj, attObj, speedObj, altObj].some(hasForbiddenKey)) {
        return { ok: false, error: 'Invalid keys in telemetry payload.' };
    }

    const payloadDeviceId = typeof rawInput.deviceId === 'string' && rawInput.deviceId.trim() ? rawInput.deviceId.trim() : authenticatedDeviceId;
    if (authenticatedDeviceId && payloadDeviceId && payloadDeviceId !== authenticatedDeviceId) {
        return {
            ok: false,
            error: `Device ID mismatch: authenticated as '${authenticatedDeviceId}', packet sent '${payloadDeviceId}'.`
        };
    }

    const source = typeof rawInput.source === 'string' && rawInput.source.trim() ? rawInput.source.trim().slice(0, 64) : 'esp32_mavlink_bridge';
    const timestampMs = checkRangeIfPresent(
        rawInput.timestampMs !== undefined ? rawInput.timestampMs : rawInput.timestamp,
        'timestampMs',
        0,
        Number.MAX_SAFE_INTEGER,
        errors
    );
    const rawWifiRssi = rawInput.wifiRssiDbm === 0 ? null : rawInput.wifiRssiDbm;
    const wifiRssiDbm = checkRangeIfPresent(rawWifiRssi, 'wifiRssiDbm', -120, -1, errors);

    const armedRaw = rawInput.armed;
    let armed = null;
    if (armedRaw !== undefined && armedRaw !== null) {
        if (typeof armedRaw !== 'boolean') errors.push('armed must be boolean or null');
        else armed = armedRaw;
    }

    const flightMode =
        typeof rawInput.flightMode === 'string' && rawInput.flightMode.trim() && rawInput.flightMode.trim() !== 'UNKNOWN'
            ? rawInput.flightMode.trim().slice(0, 32)
            : null;

    const gpsFixRaw =
        typeof rawInput.gpsFix === 'string'
            ? rawInput.gpsFix.trim()
            : typeof gpsObj.fix === 'string'
                ? gpsObj.fix.trim()
                : null;
    if (gpsFixRaw !== null && !VALID_GPS_FIXES.has(gpsFixRaw) && gpsFixRaw !== 'Unknown') {
        errors.push(`gpsFix '${gpsFixRaw}' is not a valid fix type`);
    }
    const gpsFix = gpsFixRaw && VALID_GPS_FIXES.has(gpsFixRaw) ? gpsFixRaw : 'No Fix';

    const rawLat = checkRangeIfPresent(rawInput.lat !== undefined ? rawInput.lat : gpsObj.lat, 'lat', -90, 90, errors);
    const rawLng = checkRangeIfPresent(rawInput.lng !== undefined ? rawInput.lng : gpsObj.lng, 'lng', -180, 180, errors);
    const satellites = checkRangeIfPresent(
        rawInput.satellites !== undefined ? rawInput.satellites : gpsObj.satellites,
        'satellites',
        0,
        100,
        errors
    );
    const hdopRaw = rawInput.hdop !== undefined ? rawInput.hdop : gpsObj.hdop;
    const hdopNormalized =
        typeof hdopRaw === 'number' && Number.isFinite(hdopRaw) && hdopRaw >= 99.9 && hdopRaw <= 100 && gpsFix === 'No Fix'
            ? null
            : hdopRaw;
    const hdop = checkRangeIfPresent(hdopNormalized, 'hdop', 0, 99.9, errors);

    const altMslInput = typeof rawInput.altitude === 'number' || rawInput.altitude === null ? rawInput.altitude : altObj.msl;
    const altAglInput = rawInput.agl !== undefined ? rawInput.agl : altObj.agl;

    const altSourceIn = typeof rawInput.altitudeSource === 'string' && rawInput.altitudeSource.trim() ? rawInput.altitudeSource.trim().slice(0, 64) : null;
    const globalPosAltMsl = checkRangeIfPresent(
        rawInput.globalPosAltMsl !== undefined ? rawInput.globalPosAltMsl : (altSourceIn === 'GLOBAL_POSITION_INT.alt' || !altSourceIn ? altMslInput : null),
        'globalPosAltMsl',
        -500,
        30000,
        errors
    );
    const agl = checkRangeIfPresent(
        rawInput.globalPosAgl !== undefined ? rawInput.globalPosAgl : altAglInput,
        'agl',
        -500,
        30000,
        errors
    );
    const vfrHudAltMsl = checkRangeIfPresent(
        rawInput.vfrHudAltMsl !== undefined ? rawInput.vfrHudAltMsl : (altSourceIn === 'VFR_HUD.alt' ? altMslInput : null),
        'vfrHudAltMsl',
        -500,
        30000,
        errors
    );
    const baroAlt = checkRangeIfPresent(rawInput.baroAlt, 'baroAlt', -500, 30000, errors);
    const gpsRawAltMsl = checkRangeIfPresent(rawInput.gpsRawAltMsl, 'gpsRawAltMsl', -500, 30000, errors);
    const gpsVelMs = checkRangeIfPresent(rawInput.gpsVelMs, 'gpsVelMs', 0, 250, errors);
    const fallbackAlt = checkRangeIfPresent(altMslInput, 'altitude', -500, 30000, errors);

    const groundSpeed = checkRangeIfPresent(
        rawInput.groundSpeed !== undefined ? rawInput.groundSpeed : speedObj.groundSpeed,
        'groundSpeed',
        0,
        250,
        errors
    );
    const verticalSpeed = checkRangeIfPresent(
        rawInput.verticalSpeed !== undefined ? rawInput.verticalSpeed : speedObj.verticalSpeed,
        'verticalSpeed',
        -150,
        150,
        errors
    );
    const heading = checkRangeIfPresent(rawInput.heading, 'heading', 0, 360, errors);
    const roll = checkRangeIfPresent(rawInput.roll !== undefined ? rawInput.roll : attObj.roll, 'roll', -180, 180, errors);
    const pitch = checkRangeIfPresent(rawInput.pitch !== undefined ? rawInput.pitch : attObj.pitch, 'pitch', -180, 180, errors);
    const yaw = checkRangeIfPresent(rawInput.yaw !== undefined ? rawInput.yaw : attObj.yaw, 'yaw', 0, 360, errors);

    const batteryPct = checkRangeIfPresent(
        rawInput.batteryPct !== undefined ? rawInput.batteryPct : battObj.pct,
        'batteryPct',
        0,
        100,
        errors
    );
    const currentAmps = checkRangeIfPresent(
        rawInput.currentAmps !== undefined ? rawInput.currentAmps : battObj.currentAmps,
        'currentAmps',
        0,
        500,
        errors
    );
    const remainingCapacityMah = checkRangeIfPresent(rawInput.remainingCapacityMah, 'remainingCapacityMah', 0, 200000, errors);
    const estMinutes = checkRangeIfPresent(rawInput.estMinutes, 'estMinutes', 0.1, 1440, errors);
    const rssiDbm = checkRangeIfPresent(rawInput.rssiDbm, 'rssiDbm', -120, 0, errors);
    const rcChannelCountRaw = checkRangeIfPresent(rawInput.rcChannelCount, 'rcChannelCount', 0, 18, errors);
    const rcValidChannelCountRaw = checkRangeIfPresent(rawInput.rcValidChannelCount, 'rcValidChannelCount', 0, 18, errors);

    if (rawInput.rcInputValid !== undefined && rawInput.rcInputValid !== null && typeof rawInput.rcInputValid !== 'boolean') {
        errors.push('rcInputValid must be a boolean or null');
    }
    if (rawInput.rcInputLost !== undefined && rawInput.rcInputLost !== null && typeof rawInput.rcInputLost !== 'boolean') {
        errors.push('rcInputLost must be a boolean or null');
    }
    if (rawInput.motorOutputsValid !== undefined && rawInput.motorOutputsValid !== null && typeof rawInput.motorOutputsValid !== 'boolean') {
        errors.push('motorOutputsValid must be a boolean or null');
    }

    let rcChannels = null;
    if (rawInput.rcChannels !== undefined && rawInput.rcChannels !== null) {
        if (
            !Array.isArray(rawInput.rcChannels) ||
            rawInput.rcChannels.length > 18 ||
            !rawInput.rcChannels.every((v) => typeof v === 'number' && Number.isFinite(v) && ((v >= 0 && v <= 3000) || v === UINT16_MAX))
        ) {
            errors.push('rcChannels must be null or array of finite RC PWM values [0..3000]');
        } else {
            rcChannels = rawInput.rcChannels.map((v) => (v === UINT16_MAX ? 0 : Math.round(v)));
        }
    }

    // Raw battery voltage may be missing, UINT16_MAX sentinel (65.535V), or implausible low (0.1V)
    const rawCellsInput = rawInput.voltages !== undefined ? rawInput.voltages : rawInput.batteryVoltagesMv !== undefined ? rawInput.batteryVoltagesMv : battObj.voltages;
    if (rawCellsInput !== undefined && rawCellsInput !== null && !Array.isArray(rawCellsInput)) {
        errors.push('voltages must be an array of millivolts or null');
    }
    const rawVoltInput = rawInput.voltage !== undefined ? rawInput.voltage : battObj.voltage;
    let scalarRawV = null;
    if (rawVoltInput !== undefined && rawVoltInput !== null) {
        if (typeof rawVoltInput !== 'number' || !Number.isFinite(rawVoltInput) || rawVoltInput < 0 || rawVoltInput > 200) {
            errors.push(`voltage (${rawVoltInput}) must be a valid finite number in [0, 200]`);
        } else if (rawVoltInput !== UINT16_MAX && Math.abs(rawVoltInput - 65.535) > 0.002) {
            scalarRawV = rawVoltInput;
        }
    }

    // RPM: strictly null OR 4 valid finite integers 0..100000
    const rpmInput = rawInput.rpm !== undefined ? rawInput.rpm : rawInput.escRpm;
    let rpm = null;
    if (rpmInput !== undefined && rpmInput !== null) {
        if (!Array.isArray(rpmInput) || rpmInput.length !== 4 || !rpmInput.every((v) => validFiniteNumber(v, 0, 100000) !== null)) {
            errors.push('rpm must be null or a 4-element array of finite RPM values [0..100000]');
        } else {
            rpm = rpmInput.map((v) => Math.round(v));
        }
    }

    const rawServoInput = rawInput.servoOutputsUs;
    let servoOutputsUs = null;
    if (rawServoInput !== undefined && rawServoInput !== null) {
        if (!Array.isArray(rawServoInput) || rawServoInput.length > 16 || !rawServoInput.every((v) => validFiniteNumber(v, 0, 3000) !== null)) {
            errors.push('servoOutputsUs must be null or array of finite PWM values [0..3000]');
        } else {
            servoOutputsUs = rawServoInput.map((v) => Math.round(v));
        }
    }

    const stageIndex = checkRangeIfPresent(rawInput.stageIndex, 'stageIndex', 0, STAGES.length - 1, errors);
    const payloadEval = validatePayloadSensor(rawInput.payload, errors);

    if (errors.length > 0) {
        return { ok: false, error: errors.join('; ') };
    }

    const parsedCells = parseCellVoltagesMv(rawCellsInput);
    const rawSource = typeof rawInput.voltageSource === 'string' && rawInput.voltageSource.trim() ? rawInput.voltageSource.trim() : null;
    const batteryPctSource = typeof rawInput.batteryPctSource === 'string' && rawInput.batteryPctSource.trim() ? rawInput.batteryPctSource.trim() : null;
    const currentSource = typeof rawInput.currentSource === 'string' && rawInput.currentSource.trim() ? rawInput.currentSource.trim() : null;
    const batteryEval = evaluateBatteryVoltage({
        parsedCells,
        scalarRawV,
        rawVoltageValid: rawInput.voltageValid,
        configuredCellCount: options.batteryCellCount ?? null,
        rawSource,
        batteryPct
    });
    const {
        candidateV,
        candidateVSource,
        voltageStatus,
        isValidVoltage,
        isUnverifiedBattery,
        isImplausibleLowVoltage,
        verifiedCellCount,
        packConfigured,
        packVerified,
        voltageValidationReason
    } = batteryEval;

    const isNullIslandWithoutFix = rawLat === 0 && rawLng === 0 && gpsFix === 'No Fix';
    const hasValidGpsFix = rawLat !== null && rawLng !== null && gpsFix !== 'No Fix' && !isNullIslandWithoutFix;
    const lat = hasValidGpsFix ? rawLat : null;
    const lng = hasValidGpsFix ? rawLng : null;

    const altitude = globalPosAltMsl !== null ? globalPosAltMsl : vfrHudAltMsl !== null ? vfrHudAltMsl : fallbackAlt !== null ? fallbackAlt : baroAlt;
    const altitudeSource =
        altitude === null
            ? 'N/A'
            : globalPosAltMsl !== null
                ? 'GLOBAL_POSITION_INT.alt'
                : vfrHudAltMsl !== null
                    ? 'VFR_HUD.alt'
                    : fallbackAlt !== null
                        ? altSourceIn || 'MAVLink'
                        : 'Barometric';

    const hasHeartbeatData = armed !== null || flightMode !== null;
    const hasGpsPacketData = gpsFixRaw !== null || satellites !== null || hasValidGpsFix;
    const hasBatteryData = isValidVoltage || isUnverifiedBattery || batteryPct !== null || currentAmps !== null;
    const hasAttitudeData = roll !== null || pitch !== null || yaw !== null;
    const hasFlightKinematics = altitude !== null || agl !== null || groundSpeed !== null || heading !== null;
    const hasRcChannelData =
        rcChannels !== null ||
        rcChannelCountRaw !== null ||
        rcValidChannelCountRaw !== null ||
        typeof rawInput.rcInputValid === 'boolean' ||
        typeof rawInput.rcInputLost === 'boolean';
    const hasRcPacketData = hasRcChannelData || rssiDbm !== null;
    const hasServoPacketData = Array.isArray(servoOutputsUs);
    const hasPayloadSensorData = Boolean(payloadEval);
    const hasBridgeMeta = timestampMs !== null;

    if (!hasHeartbeatData && !hasGpsPacketData && !hasBatteryData && !isImplausibleLowVoltage && !hasAttitudeData && !hasFlightKinematics && !hasPayloadSensorData && !hasBridgeMeta) {
        return { ok: false, error: 'Telemetry packet rejected: missing valid timestampMs and MAVLink sensor fields.' };
    }

    const rcEval = evaluateRcChannels({
        rcChannelCount: rcChannelCountRaw,
        rcValidChannelCount: rcValidChannelCountRaw,
        rcChannels,
        rcInputValid: typeof rawInput.rcInputValid === 'boolean' ? rawInput.rcInputValid : null,
        rcInputLost: typeof rawInput.rcInputLost === 'boolean' ? rawInput.rcInputLost : null
    });
    const escEval = evaluateEscOutputs({
        servoOutputsUs,
        rpm,
        motorOutputsValid: typeof rawInput.motorOutputsValid === 'boolean' ? rawInput.motorOutputsValid : null,
        motorChannelIndices: Array.isArray(options.motorChannelIndices) ? options.motorChannelIndices : DEFAULT_MOTOR_CHANNEL_INDICES
    });

    const explicitPayloadStatus =
        typeof rawInput.payloadStatus === 'string' && rawInput.payloadStatus.trim()
            ? rawInput.payloadStatus.trim().slice(0, 64)
            : null;
    const isUnsafeClaimedPayloadText =
        explicitPayloadStatus &&
        (explicitPayloadStatus === 'Medicine Present' || explicitPayloadStatus === 'Medicine Absent');
    const derivedPayloadStatus =
        payloadEval && payloadEval.sensorConnected && payloadEval.sensorValid
            ? (payloadEval.medicineStatus === 'PRESENT'
                ? 'Medicine Present'
                : payloadEval.medicineStatus === 'ABSENT'
                    ? 'Medicine Absent'
                    : 'Not Reported')
            : (explicitPayloadStatus && !isUnsafeClaimedPayloadText && !hasPayloadSensorData
                ? explicitPayloadStatus
                : 'Not Reported');

    return {
        ok: true,
        normalized: {
            deviceId: payloadDeviceId || 'MEDICOPTER-01',
            source,
            timestampMs,
            wifiRssiDbm,
            armed,
            flightMode,
            stageIndex: stageIndex !== null ? Math.round(stageIndex) : null,
            gpsFix,
            hasValidGpsFix,
            lat,
            lng,
            satellites: satellites !== null ? Math.round(satellites) : null,
            hdop,
            gpsAgeMs: validFiniteNumber(rawInput.gpsAgeMs, 0, 86400000),
            gpsRawAltMsl,
            gpsVelMs,
            altitude,
            agl,
            altitudeSource,
            globalPosAltMsl,
            globalPosAgeMs: validFiniteNumber(rawInput.globalPosAgeMs, 0, 86400000),
            vfrHudAltMsl,
            vfrHudAgeMs: validFiniteNumber(rawInput.vfrHudAgeMs, 0, 86400000),
            baroAlt,
            groundSpeed,
            verticalSpeed,
            heading: heading !== null ? Math.round(heading) : null,
            roll,
            pitch,
            yaw: yaw !== null ? Math.round(yaw) : null,
            candidateV,
            candidateVSource,
            voltageStatus,
            isValidVoltage,
            isUnverifiedBattery,
            isImplausibleLowVoltage,
            verifiedCellCount,
            packConfigured,
            packVerified,
            voltageValidationReason,
            hasVoltageField: rawVoltInput !== undefined || rawCellsInput !== undefined,
            validCellsMv: parsedCells.validCellsMv,
            battVoltAgeMs: validFiniteNumber(rawInput.battVoltAgeMs, 0, 86400000),
            batteryPct: batteryPct !== null ? Math.round(batteryPct) : null,
            batteryPctSource: batteryPctSource || (batteryPct !== null ? 'SYS_STATUS.battery_remaining' : 'N/A'),
            hasBatteryPctField: rawInput.batteryPct !== undefined || battObj.pct !== undefined,
            battPctAgeMs: validFiniteNumber(rawInput.battPctAgeMs, 0, 86400000),
            currentAmps,
            currentSource: currentSource || (currentAmps !== null ? 'SYS_STATUS.current_battery' : 'N/A'),
            remainingCapacityMah: remainingCapacityMah !== null ? Math.round(remainingCapacityMah) : null,
            estMinutes: estMinutes !== null ? Math.round(estMinutes) : null,
            rssiDbm: rssiDbm !== null ? Math.round(rssiDbm) : null,
            hasRssiField: rawInput.rssiDbm !== undefined,
            rssiAgeMs: validFiniteNumber(rawInput.rssiAgeMs, 0, 86400000),
            rcChannelCount: rcEval.rcChannelCount,
            rcValidChannelCount: rcEval.rcValidChannelCount,
            rcChannels: rcEval.rcChannels,
            rcInputValid: rcEval.rcInputValid,
            rcInputLost: rcEval.rcInputLost,
            hasRcChannelsField: rawInput.rcChannels !== undefined || rawInput.rcChannelCount !== undefined || rawInput.rcInputValid !== undefined || rawInput.rcInputLost !== undefined,
            rcAgeMs: validFiniteNumber(rawInput.rcAgeMs, 0, 86400000),
            rcInputAgeMs: validFiniteNumber(rawInput.rcInputAgeMs, 0, 86400000),
            rpm,
            hasRpmField: rawInput.rpm !== undefined || rawInput.escRpm !== undefined,
            escRpmAgeMs: validFiniteNumber(rawInput.escRpmAgeMs, 0, 86400000),
            servoOutputsUs,
            motorOutputsUs: escEval.motorOutputsUs,
            motorOutputsValid: escEval.hasValidMotorPwm,
            hasServoField: rawInput.servoOutputsUs !== undefined,
            servoAgeMs: validFiniteNumber(rawInput.servoAgeMs, 0, 86400000),
            payloadStatus: derivedPayloadStatus,
            payload: payloadEval,
            flags: {
                hasHeartbeatData,
                hasGpsPacketData,
                hasBatteryData,
                hasAttitudeData,
                hasFlightKinematics,
                hasRcChannelData,
                hasRcPacketData,
                hasServoPacketData,
                hasPayloadSensorData,
                hasBridgeMeta
            }
        }
    };
}

function evaluateRcChannels({ rcChannelCount, rcValidChannelCount, rcChannels, rcInputValid, rcInputLost }) {
    const channels = Array.isArray(rcChannels) ? rcChannels : null;
    const count = rcChannelCount !== null && rcChannelCount !== undefined
        ? Math.round(rcChannelCount)
        : (channels ? channels.length : null);

    let validCount = null;
    let primaryValidCount = 0;

    if (channels !== null) {
        const limit = count !== null ? Math.min(count, channels.length) : channels.length;
        validCount = 0;
        for (let i = 0; i < limit; i++) {
            const val = channels[i];
            if (typeof val === 'number' && val >= PWM_VALID_MIN_US && val <= PWM_VALID_MAX_US) {
                validCount += 1;
                if (i < RC_MIN_ACTIVE_CHANNELS) primaryValidCount += 1;
            }
        }
    } else if (rcValidChannelCount !== null && rcValidChannelCount !== undefined) {
        validCount = Math.round(rcValidChannelCount);
        primaryValidCount = Math.min(validCount, RC_MIN_ACTIVE_CHANNELS);
    } else if (rcInputValid === true) {
        validCount = count !== null ? count : RC_MIN_ACTIVE_CHANNELS;
        primaryValidCount = validCount >= RC_MIN_ACTIVE_CHANNELS ? RC_MIN_ACTIVE_CHANNELS : validCount;
    }

    const explicitLost =
        rcInputLost === true ||
        rcInputValid === false ||
        count === 0 ||
        (channels !== null && channels.length > 0 && validCount === 0);

    const hasValidChannels =
        !explicitLost &&
        validCount !== null &&
        validCount >= RC_MIN_ACTIVE_CHANNELS &&
        primaryValidCount >= RC_MIN_ACTIVE_CHANNELS &&
        (count === null || count >= RC_MIN_ACTIVE_CHANNELS);

    const hasAnyRcSignalInfo = count !== null || channels !== null || rcInputValid !== null || rcInputLost !== null;

    return {
        rcChannelCount: count,
        rcValidChannelCount: validCount,
        rcChannels: channels,
        rcInputValid: hasValidChannels ? true : (hasAnyRcSignalInfo ? false : null),
        rcInputLost: explicitLost
    };
}

function evaluateRcLinkState({ wsOpen, isStale, isRcStale, isRssiStale, hasRcFrame, rcInputValid, rcInputLost, rcChannelCount, rcValidChannelCount, rssiDbm }) {
    const hasFreshRcInput = Boolean(wsOpen && !isStale && !isRcStale && rcInputValid === true && !rcInputLost);
    const hasFreshRssi = Boolean(wsOpen && !isStale && !isRssiStale && typeof rssiDbm === 'number' && Number.isFinite(rssiDbm));
    const rssiStatus = !wsOpen
        ? 'Unavailable'
        : isStale || (isRssiStale && rssiDbm !== null)
            ? 'Unavailable'
            : hasFreshRssi
                ? 'RSSI Available'
                : 'RSSI Unavailable';

    let status = 'Unavailable';
    if (!wsOpen) status = 'Disconnected';
    else if (isStale || isRcStale) status = 'Stale Data';
    else if (hasFreshRcInput) status = 'RC Input Detected';
    else if (rcInputLost) status = 'RC Input Lost';
    else if (hasFreshRssi) status = 'Connected';

    return {
        status,
        hasFreshRcInput,
        hasFreshRssi,
        rssiStatus,
        rcChannelCount: rcChannelCount ?? null,
        rcValidChannelCount: rcValidChannelCount ?? null,
        hasRcFrame: Boolean(hasRcFrame)
    };
}

function evaluateEscOutputs({ servoOutputsUs, rpm, motorOutputsValid, motorChannelIndices = DEFAULT_MOTOR_CHANNEL_INDICES }) {
    const canSliceMotors =
        Array.isArray(servoOutputsUs) &&
        motorChannelIndices.every((idx) => Number.isInteger(idx) && idx >= 0 && idx < servoOutputsUs.length);
    const motorOutputsUs = canSliceMotors ? motorChannelIndices.map((idx) => servoOutputsUs[idx]) : null;
    const hasValidMotorPwm = Boolean(
        motorOutputsUs &&
        motorOutputsUs.every((v) => validFiniteNumber(v, PWM_VALID_MIN_US, PWM_VALID_MAX_US) !== null) &&
        motorOutputsValid !== false
    );
    const hasValidEscRpm = Boolean(
        Array.isArray(rpm) &&
        rpm.length === MOTOR_CHANNEL_COUNT &&
        rpm.every((v) => validFiniteNumber(v, 0, 100000) !== null)
    );
    return {
        motorOutputsUs,
        hasValidMotorPwm,
        hasValidEscRpm
    };
}

function evaluateEscMotorsState({ wsOpen, isStale, isServoStale, isEscRpmStale, motorOutputsUs, hasValidMotorPwm, rpm }) {
    const hasFreshMotorPwm = Boolean(wsOpen && !isStale && !isServoStale && hasValidMotorPwm && Array.isArray(motorOutputsUs));
    const hasFreshEscRpm = Boolean(wsOpen && !isStale && !isEscRpmStale && Array.isArray(rpm) && rpm.length === MOTOR_CHANNEL_COUNT);

    const motorPwmStatus = !wsOpen
        ? 'Unavailable'
        : isStale || isServoStale
            ? 'Stale Data'
            : hasFreshMotorPwm
                ? 'Motor PWM Output Detected'
                : 'Motor PWM Output Unavailable';

    const escRpmStatus = !wsOpen
        ? 'Unavailable'
        : isStale || isEscRpmStale
            ? 'Stale Data'
            : hasFreshEscRpm
                ? 'ESC RPM Telemetry Available'
                : 'ESC RPM Telemetry Unavailable';

    let status = 'Unavailable';
    if (!wsOpen) status = 'Disconnected';
    else if (isStale || ((isServoStale && !hasFreshEscRpm) || (isEscRpmStale && !hasFreshMotorPwm))) status = 'Stale Data';
    else if (hasFreshEscRpm) status = 'Connected';
    else if (hasFreshMotorPwm) status = 'PWM Output Detected';

    return {
        status,
        hasFreshMotorPwm,
        hasFreshEscRpm,
        motorPwmStatus,
        escRpmStatus
    };
}

function evaluatePayloadSensorState({
    wsOpen,
    isStale,
    isPayloadStale = false,
    isInputStale = false,
    payload
}) {
    const mode = payload && typeof payload.sensorMode === 'string' ? payload.sensorMode : 'unconfigured';
    const rawInputAvailable = Boolean(payload && (payload.inputAvailable !== undefined ? payload.inputAvailable : payload.sensorConnected));
    const inputAvailable = Boolean(
        wsOpen &&
        !isStale &&
        !isInputStale &&
        rawInputAvailable &&
        mode !== 'disabled' &&
        mode !== 'unconfigured'
    );
    const readingValid = Boolean(
        wsOpen &&
        !isStale &&
        !isPayloadStale &&
        payload &&
        payload.sensorConnected &&
        payload.sensorValid &&
        (payload.medicineStatus === 'PRESENT' || payload.medicineStatus === 'ABSENT')
    );
    const connectionVerified = Boolean(
        readingValid && (mode === 'digital_with_sense' || mode === 'analog_window')
    );
    const medicineStatus = readingValid ? payload.medicineStatus : 'UNKNOWN';

    let status = 'Unavailable';
    if (!wsOpen) status = 'Disconnected';
    else if (isStale || isPayloadStale) status = 'Stale';
    else if (mode === 'disabled') status = 'Disabled';
    else if (!rawInputAvailable || mode === 'unconfigured') status = 'Unavailable';
    else if (readingValid) status = 'Valid';
    else status = 'Unverified';

    return {
        status,
        healthy: readingValid,
        inputAvailable,
        connectionVerified,
        readingValid,
        medicineStatus,
        sensorMode: wsOpen && !isStale && payload ? mode : 'unconfigured',
        stale: Boolean(isStale || isPayloadStale)
    };
}

module.exports = {
    STAGES,
    UINT16_MAX,
    MIN_CELL_VOLTS,
    MAX_CELL_VOLTS,
    MIN_MULTICELL_PLAUSIBLE_BATT_V,
    MIN_PLAUSIBLE_BATT_V,
    MAX_PLAUSIBLE_BATT_V,
    PWM_VALID_MIN_US,
    PWM_VALID_MAX_US,
    RC_MIN_ACTIVE_CHANNELS,
    MOTOR_CHANNEL_COUNT,
    DEFAULT_MOTOR_CHANNEL_INDICES,
    VALID_MEDICINE_STATUSES,
    validFiniteNumber,
    bearingToCompass,
    formatTime,
    parseCellVoltagesMv,
    evaluateBatteryVoltage,
    evaluateGpsQuality,
    evaluateRcChannels,
    evaluateRcLinkState,
    evaluateEscOutputs,
    evaluateEscMotorsState,
    evaluatePayloadSensorState,
    validatePayloadSensor,
    validateAndNormalizeTelemetry
};
