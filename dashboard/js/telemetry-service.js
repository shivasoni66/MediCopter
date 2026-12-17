/**
 * Medicopter Central Hardware Telemetry, Operator Mission, Hardware Status,
 * Confirmed Flight History & Event Alerts Store
 *
 * Single Source of Truth consumed by all 8 application pages.
 * Cloud Production Architecture:
 *   Pixhawk 2.4.8 -> ESP32 Outbound WSS -> Render Backend -> Socket.IO + REST -> TelemetryService -> 8 Pages
 *
 * Zero hardcoded ESP32 private IPs, zero simulated telemetry, zero static fallback data.
 */
(function (global) {
    'use strict';

    const SETTINGS_KEY = 'medicopter_settings_v6';
    const OPERATOR_SESSION_KEY = 'medicopter_operator_session_v1';
    const MISSIONS_KEY = 'medicopter_missions_v1';
    const FLIGHTS_KEY = 'medicopter_flights_v2';
    const STALE_THRESHOLD_MS = 3500;
    const SUBSYSTEM_STALE_MS = 5000;
    const CONNECT_TIMEOUT_MS = 6000;
    const UINT16_MAX = 65535;
    const MIN_GEOFENCE_RADIUS_M = 10;
    const MAX_GEOFENCE_RADIUS_M = 50000;
    const MIN_CELL_VOLTS = 3.0;
    const MAX_CELL_VOLTS = 4.4;
    const MIN_MULTICELL_PLAUSIBLE_BATT_V = 6.0;
    const MIN_PLAUSIBLE_BATT_V = MIN_MULTICELL_PLAUSIBLE_BATT_V;
    const MAX_PLAUSIBLE_BATT_V = 60.0;
    const PWM_VALID_MIN_US = 800;
    const PWM_VALID_MAX_US = 2200;
    const RC_MIN_ACTIVE_CHANNELS = 4;
    const MOTOR_CHANNEL_COUNT = 4;
    const DEFAULT_MOTOR_CHANNEL_INDICES = [0, 1, 2, 3]; // Pixhawk 2.4.8 MAIN OUT 1-4 -> M1-M4
    const COMPASS_16 = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];

    const PROD_CFG = global.MEDICOPTER_CONFIG || {
        PRODUCTION_API_URL: 'https://medicopter-backend.onrender.com',
        PRODUCTION_SOCKET_URL: 'https://medicopter-backend.onrender.com',
        DEFAULT_DEVICE_ID: 'MEDICOPTER-01',
        SETTINGS_SCHEMA_VERSION: 2
    };

    const STAGES = [
        { id: 'standby', label: 'Standby', mode: 'STANDBY' },
        { id: 'takeoff', label: 'Takeoff', mode: 'GUIDED / TAKEOFF' },
        { id: 'en_route', label: 'En Route', mode: 'AUTO' },
        { id: 'drop_zone', label: 'Drop Zone / Hover', mode: 'LOITER' },
        { id: 'delivering', label: 'Delivering Payload', mode: 'LOITER (DROP)' },
        { id: 'returning', label: 'Returning Home', mode: 'RTL' },
        { id: 'landed', label: 'Landed', mode: 'LAND' }
    ];

    const DEFAULT_SETTINGS = {
        configVersion: PROD_CFG.SETTINGS_SCHEMA_VERSION || 2,
        droneName: 'MEDICOPTER',
        droneId: PROD_CFG.DEFAULT_DEVICE_ID || 'MEDICOPTER-01',
        apiBaseUrl: PROD_CFG.PRODUCTION_API_URL,
        socketUrl: PROD_CFG.PRODUCTION_SOCKET_URL,
        wsEndpoint: PROD_CFG.PRODUCTION_SOCKET_URL,
        homeName: '',
        homeLat: null,
        homeLng: null,
        geofenceRadiusM: null,
        batteryCellCount: null,
        units: 'metric',
        mapDefaultLayer: 'satellite',
        followDroneDefault: true,
        notifyLowBattery: true,
        notifyStale: true,
        refreshMs: 500
    };

    const VALID_GPS_FIXES = new Set(['No Fix', '2D Fix', '3D Fix', 'DGPS', 'RTK Float', '3D RTK Fix']);

    function clamp(val, min, max) {
        return Math.min(max, Math.max(min, val));
    }

    function validFiniteNumber(val, min = -Infinity, max = Infinity) {
        if (typeof val !== 'number' || !Number.isFinite(val)) return null;
        if (val < min || val > max) return null;
        return val;
    }

    function formatTime(date) {
        return date.toLocaleTimeString('en-US', {
            hour12: false,
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit'
        });
    }

    function parseHostFromUrl(url) {
        if (!url || !String(url).trim()) return null;
        try {
            const u = new URL(String(url).trim());
            return u.hostname || null;
        } catch (_) {
            return null;
        }
    }

    function normalizeHttpBaseUrl(rawUrl) {
        const clean = String(rawUrl || '').trim().replace(/\/+$/, '');
        if (!clean) return '';
        if (clean.startsWith('wss://')) return 'https://' + clean.slice(6);
        if (clean.startsWith('ws://')) return 'http://' + clean.slice(5);
        return clean;
    }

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

    function bearingToCompass(deg) {
        if (typeof deg !== 'number' || !Number.isFinite(deg)) return 'N/A';
        const norm = ((deg % 360) + 360) % 360;
        return COMPASS_16[Math.round(norm / 22.5) % 16];
    }

    function parseCellVoltagesMv(rawCells) {
        if (!Array.isArray(rawCells) || !rawCells.length) {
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
                return { ok: false, reason: `Reported ${parsedCells.validCellsMv.length} cells does not match ${validCfgCells}S pack` };
            }
            if (fromCells && !parsedCells.allCellsPlausible) {
                return { ok: false, reason: 'Individual cell voltage outside 2.50-4.45 V' };
            }
            if (v < minPackV || v > maxPackV) {
                const label = verifiedCellCount ? `${verifiedCellCount}S (${minPackV.toFixed(1)}-${maxPackV.toFixed(1)} V)` : `multi-cell >= ${minPackV.toFixed(1)} V`;
                return { ok: false, reason: `Reading ${v.toFixed(2)} V outside ${label}` };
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
                : candidateV !== null && candidateV > 0 && candidateV <= MAX_PLAUSIBLE_BATT_V
                    ? 'invalid'
                    : 'unavailable';
        return {
            candidateV,
            candidateVSource,
            voltageStatus,
            isValidVoltage,
            isUnverifiedBattery,
            isImplausibleLowVoltage: voltageStatus === 'invalid',
            verifiedCellCount,
            packConfigured: Boolean(validCfgCells),
            packVerified,
            voltageValidationReason: reason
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

    function safeStorageGet(key, fallback) {
        try {
            if (typeof localStorage === 'undefined') return fallback;
            const raw = localStorage.getItem(key);
            return raw ? JSON.parse(raw) : fallback;
        } catch (_) {
            return fallback;
        }
    }

    function safeStorageSet(key, val) {
        try {
            if (typeof localStorage !== 'undefined') {
                localStorage.setItem(key, JSON.stringify(val));
            }
        } catch (_) { }
    }

    function safeSessionGet(key, fallback) {
        try {
            if (typeof sessionStorage === 'undefined') return fallback;
            const raw = sessionStorage.getItem(key);
            return raw ? JSON.parse(raw) : fallback;
        } catch (_) {
            return fallback;
        }
    }

    function safeSessionSet(key, val) {
        try {
            if (typeof sessionStorage !== 'undefined') {
                if (val === null) sessionStorage.removeItem(key);
                else sessionStorage.setItem(key, JSON.stringify(val));
            }
        } catch (_) { }
    }

    function isOutdatedOrEmptyUrl(url) {
        const clean = String(url || '').trim();
        if (!clean) return true;
        return /^(https?:\/\/|wss?:\/\/)?(localhost|127\.0\.0\.1|0\.0\.0\.0|192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.|your-backend\.onrender\.com|example-backend\.onrender\.com)/i.test(clean);
    }

    function migrateSavedSettings(raw) {
        if (!raw || typeof raw !== 'object') {
            return { migrated: { ...DEFAULT_SETTINGS }, changed: false };
        }
        const out = { ...raw };
        let changed = false;
        const schemaOld = !out.configVersion || Number(out.configVersion) < (PROD_CFG.SETTINGS_SCHEMA_VERSION || 2);
        const curApi = String(out.apiBaseUrl || '').trim();
        const curSock = String(out.socketUrl || out.wsEndpoint || '').trim();

        if (schemaOld || isOutdatedOrEmptyUrl(curApi)) {
            if (curApi !== PROD_CFG.PRODUCTION_API_URL) {
                out.apiBaseUrl = PROD_CFG.PRODUCTION_API_URL;
                changed = true;
            }
        }
        if (schemaOld || isOutdatedOrEmptyUrl(curSock)) {
            if (curSock !== PROD_CFG.PRODUCTION_SOCKET_URL || out.wsEndpoint !== PROD_CFG.PRODUCTION_SOCKET_URL) {
                out.socketUrl = PROD_CFG.PRODUCTION_SOCKET_URL;
                out.wsEndpoint = PROD_CFG.PRODUCTION_SOCKET_URL;
                changed = true;
            }
        }
        if (!String(out.droneId || '').trim()) {
            out.droneId = PROD_CFG.DEFAULT_DEVICE_ID || 'MEDICOPTER-01';
            changed = true;
        }
        if (schemaOld) {
            out.configVersion = PROD_CFG.SETTINGS_SCHEMA_VERSION || 2;
            changed = true;
        }
        return { migrated: out, changed };
    }

    function sanitizeSettings(raw) {
        const input = raw || {};
        const merged = { ...DEFAULT_SETTINGS, ...input };
        const hLat = validFiniteNumber(merged.homeLat === '' || merged.homeLat === null ? null : Number(merged.homeLat), -90, 90);
        const hLng = validFiniteNumber(merged.homeLng === '' || merged.homeLng === null ? null : Number(merged.homeLng), -180, 180);
        const hasValidHome = hLat !== null && hLng !== null;
        const geoR = validFiniteNumber(
            merged.geofenceRadiusM === '' || merged.geofenceRadiusM === null ? null : Number(merged.geofenceRadiusM),
            MIN_GEOFENCE_RADIUS_M,
            MAX_GEOFENCE_RADIUS_M
        );
        const sanitizedGeofenceM = hasValidHome && geoR !== null ? geoR : null;

        const hasOwnApi = Object.prototype.hasOwnProperty.call(input, 'apiBaseUrl');
        const hasOwnSocket = Object.prototype.hasOwnProperty.call(input, 'socketUrl');
        const hasOwnWs = Object.prototype.hasOwnProperty.call(input, 'wsEndpoint');

        let apiBaseUrl = String(hasOwnApi ? input.apiBaseUrl : (merged.apiBaseUrl || '')).trim().replace(/\/+$/, '');
        const rawSocket = hasOwnSocket ? input.socketUrl : (hasOwnWs ? input.wsEndpoint : (merged.socketUrl || merged.wsEndpoint));
        let socketUrl = String(rawSocket || '').trim().replace(/\/+$/, '');

        if (!apiBaseUrl && !socketUrl) {
            apiBaseUrl = PROD_CFG.PRODUCTION_API_URL;
            socketUrl = PROD_CFG.PRODUCTION_SOCKET_URL;
        } else if (!apiBaseUrl) {
            apiBaseUrl = normalizeHttpBaseUrl(socketUrl) || PROD_CFG.PRODUCTION_API_URL;
        } else if (!socketUrl) {
            socketUrl = apiBaseUrl === PROD_CFG.PRODUCTION_API_URL ? PROD_CFG.PRODUCTION_SOCKET_URL : apiBaseUrl;
        }

        if (apiBaseUrl === PROD_CFG.PRODUCTION_API_URL && isOutdatedOrEmptyUrl(socketUrl)) {
            socketUrl = PROD_CFG.PRODUCTION_SOCKET_URL;
        } else if (socketUrl === PROD_CFG.PRODUCTION_SOCKET_URL && isOutdatedOrEmptyUrl(apiBaseUrl)) {
            apiBaseUrl = PROD_CFG.PRODUCTION_API_URL;
        }

        const rawBattCells = merged.batteryCellCount === '' || merged.batteryCellCount === null || merged.batteryCellCount === undefined
            ? null
            : Math.round(Number(merged.batteryCellCount));
        const batteryCellCount = rawBattCells !== null && Number.isInteger(rawBattCells) && rawBattCells >= 1 && rawBattCells <= 12
            ? rawBattCells
            : null;
        return {
            configVersion: PROD_CFG.SETTINGS_SCHEMA_VERSION || 2,
            droneName: String(merged.droneName || 'MEDICOPTER').trim() || 'MEDICOPTER',
            droneId: String(merged.droneId || PROD_CFG.DEFAULT_DEVICE_ID || 'MEDICOPTER-01').trim() || 'MEDICOPTER-01',
            apiBaseUrl,
            socketUrl,
            wsEndpoint: socketUrl || apiBaseUrl,
            homeName: String(merged.homeName || '').trim(),
            homeLat: hasValidHome ? hLat : null,
            homeLng: hasValidHome ? hLng : null,
            geofenceRadiusM: sanitizedGeofenceM,
            batteryCellCount,
            units: merged.units === 'imperial' ? 'imperial' : 'metric',
            mapDefaultLayer: merged.mapDefaultLayer === 'standard' ? 'standard' : 'satellite',
            followDroneDefault: merged.followDroneDefault !== false,
            notifyLowBattery: merged.notifyLowBattery !== false,
            notifyStale: merged.notifyStale !== false,
            refreshMs: clamp(validFiniteNumber(Number(merged.refreshMs), 250, 5000) || 500, 250, 5000)
        };
    }

    class TelemetryService {
        constructor(options = {}) {
            const rawSaved = safeStorageGet(SETTINGS_KEY, null);
            const { migrated: savedSettings, changed: didMigrate } = migrateSavedSettings(rawSaved);
            this.settings = sanitizeSettings({ ...savedSettings, ...(options.settings || {}) });
            if (didMigrate && !options.settings) {
                safeStorageSet(SETTINGS_KEY, sanitizeSettings(savedSettings));
            }
            this._customSocketFactory = typeof options.socketFactory === 'function' ? options.socketFactory : null;
            this._fetch = options.fetch || (typeof global.fetch === 'function' ? global.fetch.bind(global) : null);
            this._pendingIoScript = null;
            this._pendingIoLoadHandler = null;

            this.listeners = new Set();
            this.staleTimer = null;
            this.refreshTimer = null;
            this.socket = null;
            this.connectTimeout = null;
            this.ws = null; // compatibility handle representing active transport state
            this._stopped = true;
            this._restPollInFlight = false;
            this._restPollCount = 0;
            this._lastRestPollAt = 0;
            this._liveTelemetrySeq = 0;
            this._socketEpoch = 0;
            this._hasConnectedOnce = false;
            this._lastServerMeta = null;
            this._markAllAlertsInFlight = false;
            this._markReadInFlightIds = new Set();

            this.backendConnected = false;
            this.socketStatusLabel = 'DISCONNECTED';
            this.deviceWsOpen = false;
            this.connectionState = this._getResolvedSocketUrl() ? 'connecting' : 'disconnected';
            this.databaseStatus = { configured: false, connected: false, status: 'unconfigured', error: null };
            this.medicineRequestPendingCount = 0;
            this.medicineRequestVersion = 0;
            this._lastMedReqSummarySig = null;
            this._lastMedReqFallbackPollAt = 0;
            this.deliveryVersion = 0;
            this.availableDevices = [];
            this.allowedDeviceIds = [];

            const savedOpSession = safeSessionGet(OPERATOR_SESSION_KEY, null);
            const savedExpiryMs = savedOpSession && savedOpSession.expiresAt ? Date.parse(savedOpSession.expiresAt) : NaN;
            const isSavedExpired = Number.isFinite(savedExpiryMs) && savedExpiryMs <= Date.now();
            if (isSavedExpired) {
                safeSessionSet(OPERATOR_SESSION_KEY, null);
            }
            this._operatorToken = options.operatorToken || (!isSavedExpired && savedOpSession && savedOpSession.token) || '';
            this.operatorSessionExpiresAt = (!isSavedExpired && savedOpSession && savedOpSession.expiresAt) || null;
            this.operatorAuthenticated = false;
            this.operatorAuthRequired = false;
            this._operatorExpiryTimer = null;

            this._alertSeq = 1;
            const hasBackend = Boolean(this._getResolvedApiUrl());
            const loadedMissions = hasBackend ? [] : safeStorageGet(MISSIONS_KEY, []);
            this.missions = Array.isArray(loadedMissions)
                ? loadedMissions.filter(
                    (m) =>
                        m &&
                        typeof m.id === 'string' &&
                        validFiniteNumber(m.lat, -90, 90) !== null &&
                        validFiniteNumber(m.lng, -180, 180) !== null
                )
                : [];
            this._missionSeq = this.missions.reduce((max, m) => {
                const n = Number(String(m.id).replace(/\D+/g, ''));
                return Number.isFinite(n) && n > max ? n : max;
            }, 0);
            this.activeMissionId = this.missions.length > 0 ? this.missions[0].id : null;

            const loadedFlights = hasBackend ? [] : safeStorageGet(FLIGHTS_KEY, []);
            this.flightHistory = Array.isArray(loadedFlights) ? loadedFlights : [];

            this.telemetryValid = false;
            this.lastPacketAt = null;
            this.lastHeartbeatAt = null;
            this.lastGpsAt = null;
            this.lastRcAt = null;
            this.lastRcInputAt = null;
            this.lastRssiAt = null;
            this.lastBattVoltAt = null;
            this.lastBattPctAt = null;
            this.lastGlobalPosAt = null;
            this.lastVfrHudAt = null;
            this.lastBaroAt = null;
            this.lastServoAt = null;
            this.lastValidMotorPwmAt = null;
            this.lastEscRpmAt = null;
            this.lastPayloadSensorAt = null;
            this._payloadStaleEmittedAt = null;
            this.packetCount = 0;
            this.lastRawPacket = null;
            this.connectionError = this._getResolvedSocketUrl()
                ? null
                : 'Backend Socket.IO URL not configured. Configure Render Backend URL in Settings.';
            this.commandAck = null;

            this._initTelemetryState();
        }

        _getResolvedSocketUrl() {
            return String(this.settings.socketUrl || this.settings.wsEndpoint || this.settings.apiBaseUrl || '').trim();
        }

        _getResolvedApiUrl() {
            return normalizeHttpBaseUrl(this.settings.apiBaseUrl || this.settings.socketUrl || this.settings.wsEndpoint);
        }

        _initTelemetryState() {
            const home = this.getHomeCoords();
            const activeMission = this._getActiveMission();
            const target = activeMission
                ? { lat: activeMission.lat, lng: activeMission.lng, name: activeMission.destinationName, missionId: activeMission.id, isTemporary: false }
                : null;

            this.state = {
                stageIndex: null,
                routeProgress: null,
                activeFlightSession: null,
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
                verifiedCellCount: this.settings.batteryCellCount ?? null,
                packConfigured: Boolean(this.settings.batteryCellCount),
                packVerified: Boolean(this.settings.batteryCellCount),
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
                target,
                waypoints: activeMission ? (Array.isArray(activeMission.waypoints) && activeMission.waypoints.length ? activeMission.waypoints : this._buildMissionWaypoints(home, target)) : [],
                stageTimestamps: {},
                stageTimestampsMs: {},
                stageCompletedTimestamps: {},
                stageCompletedTimestampsMs: {},
                activeAlertKeys: {},
                prevHwArmed: null,
                prevHwMode: null,
                prevHwGpsFix: null,
                logs: [],
                alerts: []
            };
        }

        _getActiveMission() {
            if (!this.activeMissionId) return null;
            return this.missions.find((m) => m.id === this.activeMissionId) || null;
        }

        _buildMissionWaypoints(home, target) {
            const pts = [];
            if (home) {
                pts.push({ lat: home.lat, lng: home.lng, label: home.name || 'Configured Home' });
            }
            if (target) {
                pts.push({ lat: target.lat, lng: target.lng, label: target.name || 'Delivery Target' });
            }
            return pts;
        }

        _refreshRouteWaypoints() {
            const home = this.getHomeCoords();
            const active = this._getActiveMission();
            if (active) {
                const missionTarget = { lat: active.lat, lng: active.lng, name: active.destinationName, missionId: active.id, isTemporary: false };
                if (!this.state.target || !this.state.target.isTemporary) {
                    this.state.target = missionTarget;
                }
                this.state.waypoints = Array.isArray(active.waypoints) && active.waypoints.length
                    ? active.waypoints.map((w) => ({ ...w }))
                    : this._buildMissionWaypoints(home, missionTarget);
                return;
            }
            if (this.state.target && !this.state.target.isTemporary) {
                this.state.target = null;
            }
            // Temporary pins are drawn as preview route on map only; saved Mission Waypoints stay empty without a mission
            this.state.waypoints = [];
        }

        // Public Getters
        getStages() { return STAGES; }
        getSettings() { return { ...this.settings }; }
        getLatestTelemetry() { return this.getSnapshot(); }
        getHomeCoords() {
            if (this.settings.homeLat === null || this.settings.homeLng === null) return null;
            return {
                lat: this.settings.homeLat,
                lng: this.settings.homeLng,
                name: this.settings.homeName || 'Operator Home'
            };
        }

        getRouteConfig() {
            const home = this.getHomeCoords();
            const target = this.state.target ? { ...this.state.target } : null;
            const routeLinePoints = this.state.waypoints.length >= 2
                ? [...this.state.waypoints]
                : (target ? this._buildMissionWaypoints(home, target) : []);
            return {
                home,
                target,
                geofenceRadiusM: this.settings.geofenceRadiusM,
                waypoints: routeLinePoints
            };
        }

        subscribe(cb) {
            this.listeners.add(cb);
            cb(this.getSnapshot());
            return () => this.listeners.delete(cb);
        }

        unsubscribe(cb) {
            this.listeners.delete(cb);
        }

        _emit() {
            const snap = this.getSnapshot();
            this.listeners.forEach((cb) => {
                try {
                    cb(snap);
                } catch (err) {
                    console.error('[TelemetryService] Listener error:', err);
                }
            });
        }

        _addLog(stageLabel, message) {
            const now = new Date();
            this.state.logs.unshift({
                time: formatTime(now),
                timestampIso: now.toISOString(),
                stage: stageLabel,
                message
            });
            if (this.state.logs.length > 100) this.state.logs.pop();
        }

        _raiseConditionAlert(condKey, level, title, message, relatedHardware = 'Flight System') {
            if (condKey && this.state.activeAlertKeys[condKey]) return;
            const now = new Date();
            const alertObj = {
                id: `LOCAL-${this._alertSeq++}`,
                condKey: condKey || null,
                time: formatTime(now),
                createdAt: now.toISOString(),
                level,
                title,
                message,
                relatedHardware,
                relatedMission: this.activeMissionId || 'None',
                resolved: false,
                resolvedAt: null,
                resolvedDate: null,
                read: false
            };
            this.state.alerts.unshift(alertObj);
            if (condKey) {
                this.state.activeAlertKeys[condKey] = alertObj.id;
            }
            if (this.state.alerts.length > 50) this.state.alerts.pop();
        }

        _resolveConditionAlert(condKey) {
            if (!condKey || !this.state.activeAlertKeys[condKey]) return;
            const alertId = this.state.activeAlertKeys[condKey];
            const a = this.state.alerts.find((item) => item.id === alertId);
            if (a && !a.resolved) {
                const now = new Date();
                a.resolved = true;
                a.resolvedAt = formatTime(now);
                a.resolvedDate = now.toISOString();
                a.read = true;
            }
            delete this.state.activeAlertKeys[condKey];
        }

        _resolveConnectionConnectingAlerts() {
            this._resolveConditionAlert('esp32_connecting');
            this._resolveConditionAlert('esp32_disconnected');
            const nowStr = formatTime(new Date());
            this.state.alerts.forEach((a) => {
                if (
                    !a.resolved &&
                    (a.condKey === 'esp32_connecting' ||
                        a.condKey === 'esp32_disconnected' ||
                        /hardware mode connecting|esp32.*disconnected|esp32 link lost/i.test(a.title || ''))
                ) {
                    a.resolved = true;
                    a.resolvedAt = nowStr;
                    a.read = true;
                    a.level = 'info';
                }
            });
        }

        _upsertRemoteAlert(alertObj) {
            if (!alertObj || !alertObj.id) return;
            const idx = this.state.alerts.findIndex((a) => String(a.id) === String(alertObj.id));
            if (idx >= 0) {
                this.state.alerts[idx] = { ...this.state.alerts[idx], ...alertObj };
            } else {
                this.state.alerts.unshift(alertObj);
                if (this.state.alerts.length > 100) this.state.alerts.pop();
            }
            if (alertObj.condKey) {
                if (alertObj.resolved) delete this.state.activeAlertKeys[alertObj.condKey];
                else this.state.activeAlertKeys[alertObj.condKey] = alertObj.id;
            }
        }

        async markAlertRead(id) {
            const cleanId = String(id || '').trim();
            if (!cleanId) {
                return { ok: false, error: 'Invalid alert ID.' };
            }
            if (this._markReadInFlightIds.has(cleanId) || this._markAllAlertsInFlight) {
                return { ok: false, inFlight: true, error: 'Alert update already in progress.' };
            }

            const existing = this.state.alerts.find((item) => String(item.id) === cleanId);
            if (cleanId.startsWith('LOCAL-')) {
                if (existing && !existing.read) {
                    existing.read = true;
                    existing.readAt = new Date().toISOString();
                    this._emit();
                }
                return { ok: true, alert: existing ? { ...existing } : null, local: true };
            }

            if (!this._getResolvedApiUrl()) {
                return { ok: false, error: 'Backend API URL is not configured.', code: 'API_UNCONFIGURED' };
            }

            this._markReadInFlightIds.add(cleanId);
            this._emit();
            try {
                const res = await this._apiRequest(`/api/alerts/${encodeURIComponent(cleanId)}/read`, {
                    method: 'PATCH'
                });
                if (!res.ok) {
                    return {
                        ok: false,
                        status: res.status,
                        code: res.code,
                        error: res.error || 'Failed to mark alert as read.'
                    };
                }
                const updated = res.data && res.data.alert
                    ? res.data.alert
                    : (existing ? { ...existing, read: true, readAt: new Date().toISOString() } : null);
                if (updated) {
                    this._upsertRemoteAlert(updated);
                }
                return { ok: true, alert: updated };
            } finally {
                this._markReadInFlightIds.delete(cleanId);
                this._emit();
            }
        }

        async markAllAlertsRead() {
            if (this._markAllAlertsInFlight) {
                return {
                    ok: false,
                    inFlight: true,
                    updatedCount: 0,
                    failedCount: 0,
                    total: 0,
                    partialFailure: false,
                    error: 'Mark all alerts read is already in progress.'
                };
            }

            const unreadTargets = this.state.alerts.filter((a) => a && !a.read && !a.resolved);
            if (!unreadTargets.length) {
                return {
                    ok: true,
                    updatedCount: 0,
                    failedCount: 0,
                    total: 0,
                    partialFailure: false,
                    failures: []
                };
            }

            const remoteTargets = unreadTargets.filter((a) => !String(a.id).startsWith('LOCAL-'));
            const localTargets = unreadTargets.filter((a) => String(a.id).startsWith('LOCAL-'));

            if (remoteTargets.length > 0 && !this._getResolvedApiUrl()) {
                return {
                    ok: false,
                    updatedCount: 0,
                    failedCount: remoteTargets.length,
                    total: unreadTargets.length,
                    partialFailure: false,
                    failures: remoteTargets.map((a) => ({ id: a.id, error: 'Backend API URL is not configured.' })),
                    error: 'Backend API URL is not configured.'
                };
            }

            this._markAllAlertsInFlight = true;
            this._emit();

            const succeededIds = [];
            const failedItems = [];
            const batchSize = 5;

            try {
                for (let i = 0; i < remoteTargets.length; i += batchSize) {
                    const batch = remoteTargets.slice(i, i + batchSize);
                    const results = await Promise.all(
                        batch.map(async (alertItem) => {
                            const res = await this._apiRequest(`/api/alerts/${encodeURIComponent(alertItem.id)}/read`, {
                                method: 'PATCH'
                            });
                            return { alertItem, res };
                        })
                    );
                    for (const { alertItem, res } of results) {
                        if (res && res.ok) {
                            const confirmed = res.data && res.data.alert
                                ? res.data.alert
                                : { ...alertItem, read: true, readAt: new Date().toISOString() };
                            this._upsertRemoteAlert(confirmed);
                            succeededIds.push(alertItem.id);
                        } else {
                            failedItems.push({
                                id: alertItem.id,
                                status: res ? res.status : undefined,
                                code: res ? res.code : undefined,
                                error: (res && res.error) || 'Failed to update alert on server.'
                            });
                        }
                    }
                }

                let localUpdatedCount = 0;
                if (failedItems.length === 0) {
                    const nowIso = new Date().toISOString();
                    localTargets.forEach((a) => {
                        a.read = true;
                        a.readAt = a.readAt || nowIso;
                        localUpdatedCount += 1;
                    });
                }

                const updatedCount = succeededIds.length + localUpdatedCount;
                const failedCount = failedItems.length;
                const partialFailure = updatedCount > 0 && failedCount > 0;
                return {
                    ok: failedCount === 0,
                    partialFailure,
                    total: unreadTargets.length,
                    updatedCount,
                    failedCount,
                    failures: failedItems,
                    error: failedCount > 0 ? failedItems[0].error : null
                };
            } finally {
                this._markAllAlertsInFlight = false;
                this._emit();
            }
        }

        clearLogs() {
            this.state.logs = [];
            this._emit();
        }

        // Settings Management (Backend API + Socket.IO + Operator Home Config)
        _evaluateGeofenceStatus(isLiveGps, lat, lng, home, radiusM) {
            if (!home || typeof radiusM !== 'number' || !Number.isFinite(radiusM)) {
                return {
                    configured: false,
                    status: 'unconfigured',
                    homeName: home ? home.name : null,
                    radiusM: null,
                    distanceM: null,
                    excessM: null,
                    isOutside: false,
                    warningMessage: null
                };
            }
            // Never calculate live geofence status or distance from stale or last-known coordinates
            if (!isLiveGps || typeof lat !== 'number' || typeof lng !== 'number') {
                return {
                    configured: true,
                    status: 'unavailable',
                    homeName: home.name,
                    radiusM,
                    distanceM: null,
                    excessM: null,
                    isOutside: false,
                    warningMessage: null
                };
            }
            const distanceM = Math.round(haversineMeters(lat, lng, home.lat, home.lng));
            const isOutside = distanceM > radiusM;
            const excessM = isOutside ? distanceM - radiusM : 0;
            return {
                configured: true,
                status: isOutside ? 'outside' : 'inside',
                homeName: home.name,
                radiusM,
                distanceM,
                excessM,
                isOutside,
                warningMessage: isOutside
                    ? `Advisory: Aircraft ${distanceM} m from ${home.name} (outside ${radiusM} m visual geofence by ${excessM} m). Ground-station alert only.`
                    : null
            };
        }

        _syncGeofenceAlert(nowMs = Date.now()) {
            const s = this.state;
            const home = this.getHomeCoords();
            const radiusM = this.settings.geofenceRadiusM;
            const isStale = this.connectionState === 'stale' || (this.lastPacketAt !== null && nowMs - this.lastPacketAt > STALE_THRESHOLD_MS);
            const isGpsStale = this.lastGpsAt !== null && nowMs - this.lastGpsAt > SUBSYSTEM_STALE_MS;
            const isLiveGps = Boolean(
                this.deviceWsOpen &&
                this.connectionState === 'connected_valid' &&
                !isStale &&
                !isGpsStale &&
                s.lat !== null &&
                s.lng !== null &&
                s.gpsFix !== 'No Fix'
            );
            const geo = this._evaluateGeofenceStatus(isLiveGps, s.lat, s.lng, home, radiusM);
            if (geo.status === 'outside') {
                const msg = `Advisory ground-station warning: ${this.settings.droneId || 'Aircraft'} is ${geo.distanceM} m from ${geo.homeName} (exceeds configured ${geo.radiusM} m visual geofence by ${geo.excessM} m). Ground-station monitoring only; no flight commands sent.`;
                const existingId = this.state.activeAlertKeys['geofence_outside'];
                if (existingId) {
                    const existing = this.state.alerts.find((a) => a.id === existingId);
                    if (existing && !existing.resolved) existing.message = msg;
                } else {
                    this._raiseConditionAlert(
                        'geofence_outside',
                        'warning',
                        'Aircraft Outside Geofence Boundary',
                        msg,
                        'u-blox NEO-M8N GPS + Compass'
                    );
                }
            } else {
                this._resolveConditionAlert('geofence_outside');
            }
        }

        saveSettings(partial) {
            const prevSocket = this._getResolvedSocketUrl();
            const prevApi = this._getResolvedApiUrl();
            const prevDroneId = this.settings.droneId;
            const prevCells = this.settings.batteryCellCount;
            const prevRefreshMs = this.settings.refreshMs;

            const nextInput = { ...this.settings, ...(partial || {}) };
            if (partial && Object.prototype.hasOwnProperty.call(partial, 'socketUrl') && !Object.prototype.hasOwnProperty.call(partial, 'wsEndpoint')) {
                nextInput.wsEndpoint = partial.socketUrl;
            }
            this.settings = sanitizeSettings(nextInput);
            safeStorageSet(SETTINGS_KEY, this.settings);
            this._refreshRouteWaypoints();
            this._syncGeofenceAlert();

            if (this.settings.batteryCellCount !== prevCells && this.lastRawPacket) {
                // Re-evaluate battery verification status immediately under updated pack configuration
                if (this.lastRawPacket.voltage !== undefined || this.lastRawPacket.batteryVoltagesMv !== undefined) {
                    this.state.packConfigured = Boolean(this.settings.batteryCellCount);
                }
            }

            const nextSocket = this._getResolvedSocketUrl();
            const nextApi = this._getResolvedApiUrl();
            if (nextSocket !== prevSocket || nextApi !== prevApi || this.settings.droneId !== prevDroneId) {
                this.reconnect(nextSocket);
            } else {
                if (this.settings.refreshMs !== prevRefreshMs && !this._stopped) {
                    this._startRefreshLoop();
                }
                this._emit();
            }
        }

        resetSettings() {
            const prevSocket = this._getResolvedSocketUrl();
            const prevApi = this._getResolvedApiUrl();
            const prevDroneId = this.settings.droneId;
            const prevRefreshMs = this.settings.refreshMs;
            this.settings = sanitizeSettings(DEFAULT_SETTINGS);
            safeStorageSet(SETTINGS_KEY, this.settings);
            this._refreshRouteWaypoints();
            this._syncGeofenceAlert();
            const nextSocket = this._getResolvedSocketUrl();
            const nextApi = this._getResolvedApiUrl();
            if (nextSocket !== prevSocket || nextApi !== prevApi || prevDroneId !== this.settings.droneId) {
                this.reconnect(nextSocket);
            } else {
                if (this.settings.refreshMs !== prevRefreshMs && !this._stopped) {
                    this._startRefreshLoop();
                }
                this._emit();
            }
        }

        _resolveSocketFactory() {
            if (this._customSocketFactory) return this._customSocketFactory;
            return typeof global.io === 'function' ? global.io : null;
        }

        _getOperatorAuthToken() {
            return String(this._operatorToken || '').trim();
        }

        _clearOperatorSessionTimer() {
            if (this._operatorExpiryTimer) {
                clearTimeout(this._operatorExpiryTimer);
                this._operatorExpiryTimer = null;
            }
        }

        _scheduleOperatorSessionCheck() {
            this._clearOperatorSessionTimer();
            if (!this.operatorAuthenticated || !this.operatorSessionExpiresAt) return;
            const expMs = Date.parse(this.operatorSessionExpiresAt);
            if (!Number.isFinite(expMs)) return;
            const delayMs = Math.max(1000, expMs - Date.now() + 500);
            if (delayMs > 2147483000) return;
            this._operatorExpiryTimer = setTimeout(() => {
                this._operatorExpiryTimer = null;
                this.verifyOperatorSession().catch(() => { });
            }, delayMs);
        }

        _applyAuthStatusPayload(data) {
            if (!data || typeof data !== 'object') return;
            const serverAuthenticated = Boolean(data.authenticated && this._getOperatorAuthToken());
            const authConfigured = Boolean(data.authConfigured);
            if (serverAuthenticated) {
                this.operatorAuthenticated = true;
                this.operatorAuthRequired = false;
                this._scheduleOperatorSessionCheck();
                return;
            }
            if (this._operatorToken || this.operatorAuthenticated) {
                this._operatorToken = '';
                this.operatorSessionExpiresAt = null;
                safeSessionSet(OPERATOR_SESSION_KEY, null);
                this._stopBackendConnection();
                this.backendConnected = false;
                this.deviceWsOpen = false;
                this.telemetryValid = false;
            }
            this.operatorAuthenticated = false;
            this.operatorAuthRequired = authConfigured;
            this._clearOperatorSessionTimer();
        }

        async verifyOperatorSession() {
            const apiUrl = this._getResolvedApiUrl();
            if (!apiUrl || !this._fetch) {
                return { ok: false, unconfigured: true };
            }
            const res = await this._apiRequest('/api/auth/status');
            if (res.ok && res.data) {
                this._applyAuthStatusPayload(res.data);
                this._emit();
            }
            return res;
        }

        async loginOperator(rawToken, apiUrlOverride = '') {
            const tokenInput = String(rawToken || '').trim();
            const apiUrl = normalizeHttpBaseUrl(apiUrlOverride || this._getResolvedApiUrl() || this._getResolvedSocketUrl());
            if (!apiUrl || !this._fetch) {
                return { ok: false, error: 'Configure a valid Backend API Base URL first.' };
            }
            if (!tokenInput) {
                return { ok: false, error: 'Enter an operator access token.' };
            }
            try {
                const res = await this._fetch(`${apiUrl}/api/auth/login`, {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ token: tokenInput })
                });
                const data = await res.json().catch(() => ({}));
                if (!res.ok || !data.sessionToken) {
                    if (res.status === 401 && !this._operatorToken) {
                        this.operatorAuthenticated = false;
                        this.operatorAuthRequired = true;
                        this._emit();
                    }
                    return {
                        ok: false,
                        status: res.status,
                        error: data.error || `Authentication failed (HTTP ${res.status})`
                    };
                }
                this._operatorToken = data.sessionToken;
                this.operatorSessionExpiresAt = data.expiresAt || null;
                this.operatorAuthenticated = true;
                this.operatorAuthRequired = false;
                this.medicineRequestVersion += 1;
                this.deliveryVersion += 1;
                safeSessionSet(OPERATOR_SESSION_KEY, {
                    token: data.sessionToken,
                    expiresAt: data.expiresAt || null
                });
                this._scheduleOperatorSessionCheck();
                this._addLog('Auth', 'Operator session authenticated cleanly.');
                this._emit();
                if (this._getResolvedSocketUrl()) {
                    this._startBackendConnection();
                } else {
                    await this._hydrateFromBackendRest();
                }
                return { ok: true, expiresAt: data.expiresAt || null };
            } catch (err) {
                return { ok: false, error: err.message || 'Network error authenticating operator.' };
            }
        }

        logoutOperator() {
            this._clearOperatorSessionTimer();
            this.availableDevices = [];
            this.allowedDeviceIds = [];
            this.deliveryVersion += 1;
            this._operatorToken = '';
            this.operatorSessionExpiresAt = null;
            this.medicineRequestPendingCount = 0;
            this._lastMedReqSummarySig = null;
            this._lastMedReqFallbackPollAt = 0;
            this.operatorAuthenticated = false;
            this.operatorAuthRequired = Boolean(this._getResolvedApiUrl());
            safeSessionSet(OPERATOR_SESSION_KEY, null);
            this._stopBackendConnection();
            this.backendConnected = false;
            this.deviceWsOpen = false;
            this.telemetryValid = false;
            this.connectionState = 'disconnected';
            this.socketStatusLabel = 'DISCONNECTED';
            this.connectionError = 'Operator signed out. Sign in under Settings to access live telemetry and controls.';
            this._addLog('Auth', 'Operator session signed out.');
            this._emit();
        }

        async _apiRequest(path, options = {}) {
            const apiUrl = this._getResolvedApiUrl();
            if (!apiUrl || !this._fetch) {
                return { ok: false, unconfigured: true, error: 'Backend API Base URL not configured.' };
            }
            const opToken = this._getOperatorAuthToken();
            const headers = {
                'Content-Type': 'application/json',
                ...(opToken ? { Authorization: `Bearer ${opToken}` } : {}),
                ...(options.headers || {})
            };
            let res;
            try {
                res = await this._fetch(`${apiUrl}${path}`, {
                    ...options,
                    headers
                });
            } catch (err) {
                return {
                    ok: false,
                    error: (err && err.message) || 'Network request failed.',
                    code: 'NETWORK_ERROR'
                };
            }
            const data = await res.json().catch(() => ({}));
            if (!res.ok) {
                if (res.status === 401) {
                    const hadSession = Boolean(this._operatorToken || this.operatorAuthenticated || this.backendConnected);
                    this._clearOperatorSessionTimer();
                    this.operatorAuthenticated = false;
                    this.operatorAuthRequired = true;
                    this._operatorToken = '';
                    this.operatorSessionExpiresAt = null;
                    safeSessionSet(OPERATOR_SESSION_KEY, null);
                    this.connectionError = 'Operator sign-in required. Open Settings to sign in.';
                    if (hadSession && this.socket) {
                        this._stopBackendConnection();
                        this.backendConnected = false;
                        this.deviceWsOpen = false;
                        this.telemetryValid = false;
                    }
                    this._emit();
                }
                return {
                    ok: false,
                    status: res.status,
                    error: data.error || `HTTP ${res.status}`,
                    code: data.code || 'HTTP_ERROR'
                };
            }
            return { ok: true, data };
        }

        async _hydrateFromBackendRest(opts = {}) {
            const apiUrl = this._getResolvedApiUrl();
            if (!apiUrl || !this._fetch) return;
            const droneId = encodeURIComponent(this.settings.droneId || 'MEDICOPTER-01');
            const startLiveSeq = this._liveTelemetrySeq;

            const [authRes, healthRes, devRes, devsListRes, latestRes, histRes, misRes, fltRes, altRes, reqSummaryRes] = await Promise.allSettled([
                this._apiRequest('/api/auth/status'),
                this._apiRequest('/api/health'),
                this._apiRequest(`/api/devices/${droneId}/status`),
                this._getOperatorAuthToken() ? this._apiRequest('/api/devices') : Promise.resolve({ ok: false }),
                this._apiRequest(`/api/telemetry/latest?deviceId=${droneId}`),
                this._apiRequest(`/api/telemetry/history?deviceId=${droneId}&limit=40`),
                this._apiRequest(`/api/missions?deviceId=${droneId}`),
                this._apiRequest(`/api/flights?deviceId=${droneId}`),
                this._apiRequest(`/api/alerts?deviceId=${droneId}`),
                (this._getOperatorAuthToken() || !this.operatorAuthRequired)
                    ? this._apiRequest('/api/medicine-requests?limit=1')
                    : Promise.resolve({ ok: false })
            ]);

            if (authRes.status === 'fulfilled' && authRes.value.ok && authRes.value.data) {
                this._applyAuthStatusPayload(authRes.value.data);
            }

            let effectiveReqSummaryRes = reqSummaryRes;
            if (
                (!effectiveReqSummaryRes || effectiveReqSummaryRes.status !== 'fulfilled' || !effectiveReqSummaryRes.value.ok) &&
                !this.operatorAuthRequired &&
                this._fetch
            ) {
                const retrySummary = await this._apiRequest('/api/medicine-requests?limit=1').catch(() => ({ ok: false }));
                effectiveReqSummaryRes = { status: 'fulfilled', value: retrySummary };
            }

            if (healthRes.status === 'fulfilled' && healthRes.value.ok && healthRes.value.data.database) {
                this.databaseStatus = healthRes.value.data.database;
            }
            if (this._liveTelemetrySeq === startLiveSeq) {
                if (devRes.status === 'fulfilled' && devRes.value.ok && devRes.value.data.device) {
                    this._applyDeviceStatus(devRes.value.data.device, false);
                }
                if (latestRes.status === 'fulfilled' && latestRes.value.ok && latestRes.value.data.telemetry) {
                    const t = latestRes.value.data.telemetry;
                    if (t.lastPacketAt !== null || this.deviceWsOpen) {
                        this.applyBackendSnapshot(t, false);
                    }
                }
            }
            if (devsListRes && devsListRes.status === 'fulfilled' && devsListRes.value.ok && devsListRes.value.data) {
                this._applyDevicesListPayload(devsListRes.value.data);
            }
            if (histRes.status === 'fulfilled' && histRes.value.ok && Array.isArray(histRes.value.data.samples)) {
                const ordered = [...histRes.value.data.samples].reverse();
                if (this.state.altHistory.length === 0) {
                    const alts = ordered.map((d) => d.altitude).filter((v) => typeof v === 'number' && Number.isFinite(v));
                    if (alts.length) this.state.altHistory = alts.slice(-40);
                }
                if (this.state.speedHistory.length === 0) {
                    const spds = ordered.map((d) => d.groundSpeed).filter((v) => typeof v === 'number' && Number.isFinite(v));
                    if (spds.length) this.state.speedHistory = spds.slice(-40);
                }
                if (this.state.voltageHistory.length === 0) {
                    const volts = ordered.map((d) => d.voltage).filter((v) => typeof v === 'number' && Number.isFinite(v));
                    if (volts.length) this.state.voltageHistory = volts.slice(-40);
                }
            }
            if (misRes.status === 'fulfilled' && misRes.value.ok && Array.isArray(misRes.value.data.missions)) {
                this.missions = misRes.value.data.missions;
                if (this.missions.length === 0) {
                    this.activeMissionId = null;
                } else if (!this.missions.some((m) => m.id === this.activeMissionId)) {
                    const active = this.missions.find((m) => m.status !== 'Cancelled') || this.missions[0];
                    this.activeMissionId = active ? active.id : null;
                }
                this._refreshRouteWaypoints();
            }
            if (fltRes.status === 'fulfilled' && fltRes.value.ok && Array.isArray(fltRes.value.data.flights)) {
                this.flightHistory = fltRes.value.data.flights;
            }
            if (altRes.status === 'fulfilled' && altRes.value.ok && Array.isArray(altRes.value.data.alerts)) {
                this.state.alerts = altRes.value.data.alerts;
                this.state.activeAlertKeys = {};
                this.state.alerts.forEach((a) => {
                    if (a && !a.resolved && a.condKey) {
                        this.state.activeAlertKeys[a.condKey] = a.id;
                    }
                });
            }
            let bumpedMedReqVersion = false;
            if (
                effectiveReqSummaryRes &&
                effectiveReqSummaryRes.status === 'fulfilled' &&
                effectiveReqSummaryRes.value.ok &&
                effectiveReqSummaryRes.value.data
            ) {
                bumpedMedReqVersion = this._applyMedReqSummaryPayload(effectiveReqSummaryRes.value.data, {
                    bumpOnChange: true,
                    forceBump: Boolean(opts && opts.fromReconnect)
                });
            }
            if (opts && opts.fromReconnect) {
                if (!bumpedMedReqVersion) {
                    this.medicineRequestVersion += 1;
                }
                this.deliveryVersion += 1;
            }
            this._emit();
        }

        async fetchAlerts({ deviceId } = {}) {
            if (!this._getResolvedApiUrl()) {
                return { ok: false, error: 'Backend API URL is not configured.', code: 'API_UNCONFIGURED' };
            }
            const targetId = encodeURIComponent(deviceId || this.settings.droneId || 'MEDICOPTER-01');
            const res = await this._apiRequest(`/api/alerts?deviceId=${targetId}`);
            if (res.ok && res.data && Array.isArray(res.data.alerts)) {
                const localAlerts = this.state.alerts.filter((a) => String(a.id).startsWith('LOCAL-') && !a.resolved);
                const merged = [...res.data.alerts];
                localAlerts.forEach((la) => {
                    if (!merged.some((m) => String(m.id) === String(la.id))) {
                        merged.unshift(la);
                    }
                });
                this.state.alerts = merged;
                this.state.activeAlertKeys = {};
                this.state.alerts.forEach((a) => {
                    if (a && !a.resolved && a.condKey) {
                        this.state.activeAlertKeys[a.condKey] = a.id;
                    }
                });
                this._emit();
            }
            return res;
        }

        getLocalCameraStreamUrl() {
            const cfg = (typeof global !== 'undefined' && global.MEDICOPTER_CONFIG) || {};
            return typeof cfg.LOCAL_CAMERA_STREAM_URL === 'string' ? cfg.LOCAL_CAMERA_STREAM_URL.trim() : '';
        }

        // Operator Mission CRUD (Persists to MongoDB via REST when backend API URL is configured)
        async createMission({ title, destinationName, lat, lng, payloadName, priority }) {
            const cleanLat = validFiniteNumber(Number(lat), -90, 90);
            const cleanLng = validFiniteNumber(Number(lng), -180, 180);
            if (cleanLat === null || cleanLng === null) return { ok: false, error: 'Invalid coordinates.' };

            const target = {
                lat: cleanLat,
                lng: cleanLng,
                name: String(destinationName || '').trim() || `Coordinates (${cleanLat.toFixed(4)}, ${cleanLng.toFixed(4)})`
            };
            const home = this.getHomeCoords();
            const waypoints = this._buildMissionWaypoints(home, target);

            if (this._getResolvedApiUrl()) {
                const res = await this._apiRequest('/api/missions', {
                    method: 'POST',
                    body: JSON.stringify({
                        deviceId: this.settings.droneId,
                        title: String(title || '').trim(),
                        destinationName: target.name,
                        lat: target.lat,
                        lng: target.lng,
                        payloadName: String(payloadName || '').trim(),
                        priority: priority || 'Urgent',
                        waypoints
                    })
                });
                if (!res.ok) {
                    this._addLog('Mission', `Failed to save mission to backend: ${res.error}`);
                    this._emit();
                    return { ok: false, error: res.error };
                }
                const saved = res.data.mission;
                this._upsertMission(saved);
                this.selectMission(saved.id);
                return { ok: true, mission: saved };
            }

            this._missionSeq += 1;
            const id = `OP-${String(this._missionSeq).padStart(3, '0')}`;
            const mission = {
                id,
                title: String(title || '').trim() || `Operator Mission ${id}`,
                destinationName: target.name,
                lat: target.lat,
                lng: target.lng,
                payloadName: String(payloadName || '').trim() || 'Not Specified',
                priority: priority || 'Urgent',
                status: 'Saved Config',
                storageType: 'Local Browser Storage',
                createdAt: formatTime(new Date()),
                waypoints
            };
            this.missions.unshift(mission);
            safeStorageSet(MISSIONS_KEY, this.missions);
            this.selectMission(id);
            return { ok: true, mission };
        }

        async editMission(id, updates) {
            const m = this.missions.find((item) => item.id === id);
            if (!m || (m.status !== 'Saved Config' && m.status !== 'Pending')) return false;

            if (this._getResolvedApiUrl()) {
                const res = await this._apiRequest(`/api/missions/${encodeURIComponent(id)}`, {
                    method: 'PUT',
                    body: JSON.stringify(updates)
                });
                if (!res.ok) {
                    this._addLog('Mission', `Failed updating ${id}: ${res.error}`);
                    this._emit();
                    return false;
                }
                this._upsertMission(res.data.mission);
                this._addLog('Config', `Updated mission configuration ${id} in MongoDB.`);
                this._emit();
                return true;
            }

            if (updates.title) m.title = String(updates.title).trim();
            if (updates.payloadName) m.payloadName = String(updates.payloadName).trim();
            if (updates.priority) m.priority = updates.priority;
            const nextLat = updates.lat !== undefined ? validFiniteNumber(Number(updates.lat), -90, 90) : m.lat;
            const nextLng = updates.lng !== undefined ? validFiniteNumber(Number(updates.lng), -180, 180) : m.lng;
            if (nextLat !== null && nextLng !== null) {
                m.lat = nextLat;
                m.lng = nextLng;
            }
            if (updates.destinationName) m.destinationName = String(updates.destinationName).trim();
            m.waypoints = this._buildMissionWaypoints(this.getHomeCoords(), {
                lat: m.lat,
                lng: m.lng,
                name: m.destinationName
            });
            safeStorageSet(MISSIONS_KEY, this.missions);
            if (id === this.activeMissionId) {
                this.state.target = { lat: m.lat, lng: m.lng, name: m.destinationName };
                this._refreshRouteWaypoints();
            }
            this._addLog('Config', `Updated saved mission configuration ${id}.`);
            this._emit();
            return true;
        }

        async cancelMission(id) {
            const idx = this.missions.findIndex((item) => item.id === id);
            if (idx === -1) return false;

            if (this._getResolvedApiUrl()) {
                const res = await this._apiRequest(`/api/missions/${encodeURIComponent(id)}`, {
                    method: 'DELETE'
                });
                if (!res.ok) {
                    this._addLog('Mission', `Failed deleting ${id}: ${res.error}`);
                    this._emit();
                    return false;
                }
                this._removeMission(id);
                this._addLog('Config', `Deleted mission ${id} from backend.`);
                this._emit();
                return true;
            }

            const m = this.missions[idx];
            if (m.status !== 'Saved Config' && m.status !== 'Pending') return false;
            m.status = 'Cancelled';
            safeStorageSet(MISSIONS_KEY, this.missions);
            this._addLog('Config', `Cancelled saved mission configuration ${id}.`);
            if (id === this.activeMissionId) {
                const next = this.missions.find((item) => item.status === 'Saved Config' || item.status === 'Pending');
                this.activeMissionId = next ? next.id : null;
                this.state.target = next ? { lat: next.lat, lng: next.lng, name: next.destinationName } : null;
                this._refreshRouteWaypoints();
            }
            this._emit();
            return true;
        }

        _applyMedReqSummaryPayload(data, { bumpOnChange = true, forceBump = false } = {}) {
            const summary = data && data.summary && typeof data.summary === 'object' ? data.summary : null;
            if (!summary) return false;
            this.medicineRequestPendingCount = Number(summary.pending_review || 0);
            const sig = [
                Number(summary.total || 0),
                Number(summary.pending_review || 0),
                Number(summary.under_review || 0),
                Number(summary.approved || 0),
                Number(summary.rejected || 0),
                Number(summary.cancelled || 0),
                Number(summary.fulfilled || 0)
            ].join(':');
            const changed = this._lastMedReqSummarySig !== null && this._lastMedReqSummarySig !== sig;
            this._lastMedReqSummarySig = sig;
            if (forceBump || (bumpOnChange && changed)) {
                this.medicineRequestVersion += 1;
                return true;
            }
            return false;
        }

        async fetchMedicineRequests({ status, search, dateFrom, dateTo, sort, page = 1, limit = 20 } = {}) {
            const params = new URLSearchParams();
            params.set('page', String(page));
            params.set('limit', String(limit));
            if (status && status !== 'all') params.set('status', String(status));
            if (search && String(search).trim()) params.set('search', String(search).trim());
            if (sort && sort !== 'newest') params.set('sort', String(sort));
            if (dateFrom) {
                const startIso = new Date(`${dateFrom}T00:00:00.000Z`).toISOString();
                params.set('dateFrom', startIso);
            }
            if (dateTo) {
                const endIso = new Date(`${dateTo}T23:59:59.999Z`).toISOString();
                params.set('dateTo', endIso);
            }
            const res = await this._apiRequest(`/api/medicine-requests?${params.toString()}`);
            if (res.ok) {
                this.operatorAuthRequired = false;
                if (this._getOperatorAuthToken()) this.operatorAuthenticated = true;
                this._applyMedReqSummaryPayload(res.data, { bumpOnChange: false });
                this._emit();
            }
            return res;
        }

        async fetchMedicineRequestById(requestId) {
            return this._apiRequest(`/api/medicine-requests/${encodeURIComponent(String(requestId || '').trim())}`);
        }

        async updateMedicineRequestStatus(requestId, { status, note } = {}) {
            const body = { status };
            if (typeof note === 'string' && note.trim()) body.note = note.trim();
            const res = await this._apiRequest(`/api/medicine-requests/${encodeURIComponent(String(requestId || '').trim())}/status`, {
                method: 'PATCH',
                body: JSON.stringify(body)
            });
            if (res.ok) {
                this.operatorAuthRequired = false;
                if (this._getOperatorAuthToken()) this.operatorAuthenticated = true;
                this.medicineRequestVersion += 1;
                this._emit();
            }
            return res;
        }

        _applyDevicesListPayload(data) {
            if (!data || typeof data !== 'object') return;
            if (Array.isArray(data.devices)) {
                this.availableDevices = data.devices.map((d) => ({ ...d }));
            }
            if (Array.isArray(data.allowedDeviceIds) && data.allowedDeviceIds.length) {
                this.allowedDeviceIds = data.allowedDeviceIds
                    .map((id) => String(id || '').trim())
                    .filter(Boolean);
            } else if (Array.isArray(data.devices) && data.devices.length) {
                this.allowedDeviceIds = data.devices
                    .map((d) => String((d && d.deviceId) || '').trim())
                    .filter(Boolean);
            }
        }

        async fetchDevices() {
            const res = await this._apiRequest('/api/devices');
            if (res.ok && res.data) {
                this._applyDevicesListPayload(res.data);
                this._emit();
            }
            return res;
        }

        async fetchMissions({ deviceId } = {}) {
            const params = new URLSearchParams();
            if (deviceId && String(deviceId).trim()) params.set('deviceId', String(deviceId).trim());
            const q = params.toString();
            return this._apiRequest(q ? `/api/missions?${q}` : '/api/missions');
        }

        async fetchFlightById(flightId) {
            const clean = String(flightId || '').trim();
            if (!clean) return { ok: false, error: 'Invalid flight ID' };
            if (!this._getResolvedApiUrl()) {
                const local = this.flightHistory.find((f) => String(f.flightId) === clean) || null;
                return local ? { ok: true, data: { flight: local } } : { ok: false, status: 404, error: 'Flight record not found.' };
            }
            const res = await this._apiRequest(`/api/flights/${encodeURIComponent(clean)}`);
            if (res.ok && res.data && res.data.flight) {
                const updated = res.data.flight;
                const idx = this.flightHistory.findIndex((f) => String(f.flightId) === String(updated.flightId));
                if (idx >= 0) {
                    this.flightHistory[idx] = { ...this.flightHistory[idx], ...updated };
                } else {
                    this.flightHistory.unshift(updated);
                }
                this._emit();
            }
            return res;
        }

        async fetchMissionRoute(missionId) {
            const clean = String(missionId || '').trim();
            if (!clean) return { ok: false, error: 'Invalid mission ID' };
            if (!this._getResolvedApiUrl()) {
                const localMis = this.missions.find((m) => String(m.id) === clean) || null;
                const localFlt = this.flightHistory.find((f) => String(f.missionCode) === clean) || null;
                if (!localMis && !localFlt) return { ok: false, status: 404, error: 'Mission route not found.' };
                const pts = localFlt && Array.isArray(localFlt.routePoints) ? localFlt.routePoints : [];
                return {
                    ok: true,
                    data: {
                        route: {
                            id: clean,
                            missionId: clean,
                            title: (localMis && localMis.title) || (localFlt && localFlt.missionTitle) || null,
                            destinationName: (localMis && localMis.destinationName) || (localFlt && localFlt.destination) || null,
                            routeStatus: (localFlt && localFlt.routeStatus) || (pts.length ? 'complete' : 'none'),
                            distanceMeters: localFlt ? localFlt.distanceMeters : null,
                            pointCount: pts.length,
                            routePoints: pts
                        }
                    }
                };
            }
            return this._apiRequest(`/api/missions/${encodeURIComponent(clean)}/route`);
        }

        async fetchDeliveries({ status, deviceId, patientId, medicineRequestId, limit = 100 } = {}) {
            const params = new URLSearchParams();
            params.set('limit', String(limit));
            if (status && status !== 'all') params.set('status', String(status));
            if (deviceId && String(deviceId).trim()) params.set('deviceId', String(deviceId).trim());
            if (patientId && String(patientId).trim()) params.set('patientId', String(patientId).trim());
            if (medicineRequestId && String(medicineRequestId).trim()) params.set('medicineRequestId', String(medicineRequestId).trim());
            const res = await this._apiRequest(`/api/deliveries?${params.toString()}`);
            if (res.ok) {
                this.operatorAuthRequired = false;
                if (this._getOperatorAuthToken()) this.operatorAuthenticated = true;
                this._emit();
            }
            return res;
        }

        async fetchDeliveryById(deliveryId) {
            const cleanId = encodeURIComponent(String(deliveryId || '').trim());
            return this._apiRequest(`/api/deliveries/${cleanId}`);
        }

        async createDeliveryAssignment({ medicineRequestId, missionId, deviceId, patientId } = {}) {
            const body = {
                missionId: String(missionId || '').trim()
            };
            if (medicineRequestId !== undefined && medicineRequestId !== null && String(medicineRequestId).trim()) {
                body.medicineRequestId = String(medicineRequestId).trim();
            }
            if (deviceId && String(deviceId).trim()) {
                body.deviceId = String(deviceId).trim();
            }
            if (patientId && String(patientId).trim()) {
                body.patientId = String(patientId).trim();
            }
            const res = await this._apiRequest('/api/deliveries', {
                method: 'POST',
                body: JSON.stringify(body)
            });
            if (res.ok) {
                this.operatorAuthRequired = false;
                if (this._getOperatorAuthToken()) this.operatorAuthenticated = true;
                this.deliveryVersion += 1;
                this.medicineRequestVersion += 1;
                this._emit();
            }
            return res;
        }

        async updateDeliveryStatus(deliveryId, { status, note, reason } = {}) {
            const cleanId = encodeURIComponent(String(deliveryId || '').trim());
            const body = { status };
            if (typeof note === 'string' && note.trim()) body.note = note.trim();
            if (typeof reason === 'string' && reason.trim()) body.reason = reason.trim();
            const res = await this._apiRequest(`/api/deliveries/${cleanId}/status`, {
                method: 'PATCH',
                body: JSON.stringify(body)
            });
            if (res.ok) {
                this.operatorAuthRequired = false;
                if (this._getOperatorAuthToken()) this.operatorAuthenticated = true;
                this.deliveryVersion += 1;
                if (status === 'completed' || status === 'cancelled') {
                    this.medicineRequestVersion += 1;
                }
                this._emit();
            }
            return res;
        }

        async cancelDelivery(deliveryId, { reason, note } = {}) {
            const cleanId = encodeURIComponent(String(deliveryId || '').trim());
            const body = {};
            if (typeof reason === 'string' && reason.trim()) body.reason = reason.trim();
            if (typeof note === 'string' && note.trim()) body.note = note.trim();
            const res = await this._apiRequest(`/api/deliveries/${cleanId}/cancel`, {
                method: 'POST',
                body: JSON.stringify(body)
            });
            if (res.ok) {
                this.operatorAuthRequired = false;
                if (this._getOperatorAuthToken()) this.operatorAuthenticated = true;
                this.deliveryVersion += 1;
                this.medicineRequestVersion += 1;
                this._emit();
            }
            return res;
        }

        _upsertMission(mission) {
            if (!mission || !mission.id) return;
            const idx = this.missions.findIndex((m) => m.id === mission.id);
            if (idx >= 0) this.missions[idx] = mission;
            else this.missions.unshift(mission);
            if (mission.id === this.activeMissionId) {
                this.state.target = { lat: mission.lat, lng: mission.lng, name: mission.destinationName, missionId: mission.id, isTemporary: false };
                this._refreshRouteWaypoints();
            }
        }

        _removeMission(missionId) {
            this.missions = this.missions.filter((m) => m.id !== missionId);
            if (this.activeMissionId === missionId) {
                const next = this.missions.find((m) => m.status !== 'Cancelled');
                this.activeMissionId = next ? next.id : null;
                this.state.target = next ? { lat: next.lat, lng: next.lng, name: next.destinationName, missionId: next.id, isTemporary: false } : null;
                this._refreshRouteWaypoints();
            }
        }

        selectMission(id) {
            const m = this.missions.find((item) => item.id === id);
            if (!m) return false;
            this.activeMissionId = m.id;
            this.state.target = { lat: m.lat, lng: m.lng, name: m.destinationName, missionId: m.id, isTemporary: false };
            this._refreshRouteWaypoints();
            this._addLog('Config', `Selected saved mission ${m.id} (${m.destinationName}).`);
            this._emit();
            return true;
        }

        setTarget(lat, lng, name) {
            const cleanLat = validFiniteNumber(Number(lat), -90, 90);
            const cleanLng = validFiniteNumber(Number(lng), -180, 180);
            if (cleanLat === null || cleanLng === null) return false;

            const target = {
                lat: cleanLat,
                lng: cleanLng,
                name: String(name || '').trim() || `Temp Pin (${cleanLat.toFixed(4)}, ${cleanLng.toFixed(4)})`,
                isTemporary: true
            };
            this.activeMissionId = null;
            this.state.target = target;
            this._refreshRouteWaypoints();
            this._addLog('Map Pin', `Temporary map target pinned (not saved as mission): ${target.name}.`);
            this._emit();
            return true;
        }

        clearTarget() {
            this.state.target = null;
            this.activeMissionId = null;
            this._refreshRouteWaypoints();
            this._emit();
        }

        // Lifecycle & Socket.IO Backend Connection
        start() {
            this._stopped = false;
            this._startRefreshLoop();
            this._startBackendConnection();
            this._emit();
        }

        stop() {
            this._stopped = true;
            this._clearOperatorSessionTimer();
            this._stopBackendConnection();
            this._stopRefreshLoop();
        }

        reconnect(endpointUrl) {
            if (endpointUrl !== undefined && endpointUrl !== null) {
                const clean = String(endpointUrl).trim().replace(/\/+$/, '');
                this.settings.socketUrl = clean;
                this.settings.wsEndpoint = clean || this.settings.apiBaseUrl;
                safeStorageSet(SETTINGS_KEY, this.settings);
            }
            this._stopBackendConnection();
            this._stopRefreshLoop();
            this.backendConnected = false;
            this.socketStatusLabel = 'DISCONNECTED';
            this.deviceWsOpen = false;
            this.connectionError = null;
            this.commandAck = null;
            this.telemetryValid = false;
            this._lastServerMeta = null;
            this._hasConnectedOnce = false;
            this.lastPacketAt = null;
            this.lastHeartbeatAt = null;
            this.lastGpsAt = null;
            this.lastRcAt = null;
            this.lastRcInputAt = null;
            this.lastRssiAt = null;
            this.lastBattVoltAt = null;
            this.lastBattPctAt = null;
            this.lastGlobalPosAt = null;
            this.lastVfrHudAt = null;
            this.lastBaroAt = null;
            this.lastServoAt = null;
            this.lastValidMotorPwmAt = null;
            this.lastEscRpmAt = null;
            this.lastPayloadSensorAt = null;
            this._payloadStaleEmittedAt = null;
            this.packetCount = 0;
            this.lastRawPacket = null;
            this._initTelemetryState();
            this.start();
        }

        _stopRefreshLoop() {
            if (this.refreshTimer) {
                clearInterval(this.refreshTimer);
                this.refreshTimer = null;
            }
            if (this.staleTimer && this.staleTimer !== this.refreshTimer) {
                clearInterval(this.staleTimer);
            }
            this.staleTimer = null;
        }

        _stopBackendConnection() {
            this._socketEpoch += 1;
            if (this._pendingIoScript && this._pendingIoLoadHandler) {
                try {
                    this._pendingIoScript.removeEventListener('load', this._pendingIoLoadHandler);
                } catch (_) { }
            }
            this._pendingIoScript = null;
            this._pendingIoLoadHandler = null;
            if (this.connectTimeout) {
                clearTimeout(this.connectTimeout);
                this.connectTimeout = null;
            }
            if (this.socket) {
                try {
                    if (this.socket.io) {
                        if (typeof this.socket.io.removeAllListeners === 'function') this.socket.io.removeAllListeners();
                        else if (typeof this.socket.io.off === 'function') this.socket.io.off();
                    }
                    if (typeof this.socket.removeAllListeners === 'function') this.socket.removeAllListeners();
                    else if (typeof this.socket.off === 'function') this.socket.off();
                    if (typeof this.socket.disconnect === 'function') this.socket.disconnect();
                    else if (typeof this.socket.close === 'function') this.socket.close();
                } catch (_) { }
                this.socket = null;
            }
            this.ws = null;
        }

        _checkStaleNow(nowMs = Date.now()) {
            const pktStale = this.lastPacketAt !== null && nowMs - this.lastPacketAt > STALE_THRESHOLD_MS;
            const gpsStale = this.lastGpsAt !== null && nowMs - this.lastGpsAt > SUBSYSTEM_STALE_MS;
            const payloadStale = this.lastPayloadSensorAt !== null && nowMs - this.lastPayloadSensorAt > SUBSYSTEM_STALE_MS;
            let changed = false;

            if (pktStale) {
                if (this.connectionState === 'connected_valid' || this.telemetryValid) changed = true;
                this.telemetryValid = false;
                if (this.connectionState === 'connected_valid') {
                    this.connectionState = 'stale';
                }
                if (this.settings.notifyStale && !this.state.activeAlertKeys['telemetry_stale']) {
                    this._raiseConditionAlert(
                        'telemetry_stale',
                        'warning',
                        'Telemetry Stale',
                        `No valid hardware packet received for ${Math.round((nowMs - this.lastPacketAt) / 1000)}s.`,
                        'ESP32 DevKit V1 Telemetry Bridge'
                    );
                    changed = true;
                }
            }
            if ((pktStale || gpsStale) && this.state.activeAlertKeys['geofence_outside']) {
                this._syncGeofenceAlert(nowMs);
                changed = true;
            } else if (gpsStale && this.lastGpsAt !== null && !this._gpsStaleEmittedAt) {
                this._gpsStaleEmittedAt = this.lastGpsAt;
                changed = true;
            }
            if (!gpsStale) {
                this._gpsStaleEmittedAt = null;
            }
            if (payloadStale && this.lastPayloadSensorAt !== null && !this._payloadStaleEmittedAt) {
                this._payloadStaleEmittedAt = this.lastPayloadSensorAt;
                changed = true;
            } else if (!payloadStale) {
                this._payloadStaleEmittedAt = null;
            }
            return changed;
        }

        async _pollFallbackRest() {
            if (this._stopped || this._restPollInFlight) return false;
            if (this.backendConnected && this.socket && this.socket.connected) return false;
            if (this.operatorAuthRequired || !this._fetch) return false;
            const apiUrl = this._getResolvedApiUrl();
            if (!apiUrl) return false;

            const droneId = encodeURIComponent(this.settings.droneId || 'MEDICOPTER-01');
            const startLiveSeq = this._liveTelemetrySeq;
            this._restPollInFlight = true;
            this._restPollCount += 1;
            this._lastRestPollAt = Date.now();

            const nowMs = Date.now();
            const shouldPollMedReq = !this.operatorAuthRequired &&
                (this._lastMedReqFallbackPollAt === 0 || (nowMs - this._lastMedReqFallbackPollAt) >= 3000);
            if (shouldPollMedReq) {
                this._lastMedReqFallbackPollAt = nowMs;
            }

            try {
                const [healthRes, devRes, latestRes, reqSummaryRes] = await Promise.allSettled([
                    this._apiRequest('/api/health'),
                    this._apiRequest(`/api/devices/${droneId}/status`),
                    this._apiRequest(`/api/telemetry/latest?deviceId=${droneId}`),
                    shouldPollMedReq
                        ? this._apiRequest('/api/medicine-requests?limit=1')
                        : Promise.resolve({ ok: false, skipped: true })
                ]);
                if (this._stopped) return false;

                let changed = false;
                if (healthRes.status === 'fulfilled' && healthRes.value.ok && healthRes.value.data && healthRes.value.data.database) {
                    this.databaseStatus = healthRes.value.data.database;
                    changed = true;
                }
                if (this._liveTelemetrySeq === startLiveSeq) {
                    if (devRes.status === 'fulfilled' && devRes.value.ok && devRes.value.data && devRes.value.data.device) {
                        this._applyDeviceStatus(devRes.value.data.device, false);
                        changed = true;
                    }
                    if (latestRes.status === 'fulfilled' && latestRes.value.ok && latestRes.value.data && latestRes.value.data.telemetry) {
                        const t = latestRes.value.data.telemetry;
                        if (t.lastPacketAt !== null || this.deviceWsOpen) {
                            if (this.applyBackendSnapshot(t, false)) changed = true;
                        }
                    }
                }
                if (reqSummaryRes && reqSummaryRes.status === 'fulfilled' && reqSummaryRes.value.ok && reqSummaryRes.value.data) {
                    if (this._applyMedReqSummaryPayload(reqSummaryRes.value.data, { bumpOnChange: true })) {
                        changed = true;
                    }
                }
                if (changed) this._emit();
                return changed;
            } catch (_) {
                return false;
            } finally {
                this._restPollInFlight = false;
            }
        }

        _onRefreshTick() {
            if (this._stopped) return;
            const staleChanged = this._checkStaleNow(Date.now());
            if (staleChanged) {
                this._emit();
            }
            if (!this.backendConnected || !this.socket || !this.socket.connected) {
                this._pollFallbackRest().catch(() => { });
            }
        }

        _startRefreshLoop() {
            this._stopRefreshLoop();
            const intervalMs = clamp(validFiniteNumber(Number(this.settings.refreshMs), 250, 5000) || 500, 250, 5000);
            this._activeRefreshIntervalMs = intervalMs;
            this.refreshTimer = setInterval(() => {
                this._onRefreshTick();
            }, intervalMs);
            this.staleTimer = this.refreshTimer;
        }

        _startStaleMonitor() {
            this._startRefreshLoop();
        }

        getLifecycleDiagnostics() {
            return {
                stopped: Boolean(this._stopped),
                refreshTimerActive: Boolean(this.refreshTimer),
                activeRefreshMs: this.refreshTimer ? (this._activeRefreshIntervalMs || this.settings.refreshMs) : null,
                configuredRefreshMs: this.settings.refreshMs,
                restPollCount: this._restPollCount,
                lastRestPollAt: this._lastRestPollAt || null,
                socketEpoch: this._socketEpoch,
                markAllAlertsInFlight: Boolean(this._markAllAlertsInFlight),
                markReadInFlightCount: this._markReadInFlightIds.size
            };
        }

        async testConnection(socketUrlInput, apiUrlInput) {
            const socketTarget = String(socketUrlInput || this._getResolvedSocketUrl() || '').trim().replace(/\/+$/, '');
            const apiTarget = normalizeHttpBaseUrl(apiUrlInput || this.settings.apiBaseUrl || socketTarget);

            if (!socketTarget && !apiTarget) {
                return { ok: false, message: 'Enter a Backend API or Socket.IO URL first.' };
            }

            let healthSummary = '';
            if (apiTarget && (apiTarget.startsWith('http://') || apiTarget.startsWith('https://')) && this._fetch) {
                const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
                const timer = setTimeout(() => { if (controller) controller.abort(); }, 4000);
                try {
                    const res = await this._fetch(`${apiTarget}/api/health`, {
                        cache: 'no-store',
                        signal: controller ? controller.signal : undefined
                    });
                    clearTimeout(timer);
                    const data = await res.json().catch(() => ({}));
                    if (!res.ok) {
                        return { ok: false, message: `Health check failed: HTTP ${res.status}` };
                    }
                    const dbTxt = data.database ? data.database.status : 'unknown';
                    const devs = Array.isArray(data.devices) ? data.devices.length : 0;
                    healthSummary = `REST OK (DB: ${dbTxt}, devices: ${devs})`;
                } catch (err) {
                    clearTimeout(timer);
                    return { ok: false, message: `Backend REST unreachable (${err.message || 'Network error'})` };
                }
            }

            const socketFactory = this._resolveSocketFactory();
            if (socketTarget && socketFactory) {
                return new Promise((resolve) => {
                    let settled = false;
                    let testSock = null;
                    const done = (result) => {
                        if (settled) return;
                        settled = true;
                        clearTimeout(timer);
                        try {
                            if (testSock) testSock.disconnect();
                        } catch (_) { }
                        resolve(result);
                    };
                    const timer = setTimeout(() => {
                        done({
                            ok: Boolean(healthSummary),
                            message: healthSummary
                                ? `${healthSummary}; Socket.IO handshake timed out at ${socketTarget}`
                                : `Timed out connecting Socket.IO to ${socketTarget}`
                        });
                    }, 4000);

                    try {
                        const opToken = this._getOperatorAuthToken();
                        testSock = socketFactory(socketTarget, {
                            transports: ['websocket', 'polling'],
                            reconnection: false,
                            timeout: 3500,
                            ...(opToken ? { auth: { token: opToken } } : {})
                        });
                        testSock.on('connect', () => {
                            done({
                                ok: true,
                                message: healthSummary
                                    ? `${healthSummary} · Socket.IO Connected (${testSock.id || 'ok'})`
                                    : `Socket.IO Connected to ${socketTarget}`
                            });
                        });
                        testSock.on('connect_error', (err) => {
                            done({
                                ok: false,
                                message: healthSummary
                                    ? `${healthSummary}, but Socket.IO failed: ${err && err.message ? err.message : 'CORS/Connection error'}`
                                    : `Socket.IO error: ${err && err.message ? err.message : 'Connection failed'}`
                            });
                        });
                    } catch (err) {
                        done({ ok: false, message: err.message || 'Invalid Socket.IO URL' });
                    }
                });
            }

            return { ok: false, message: healthSummary ? `${healthSummary}, but Socket.IO client library (window.io) not loaded.` : 'Socket.IO client library (window.io) not loaded.' };
        }

        _startBackendConnection() {
            const socketUrl = this._getResolvedSocketUrl();
            const apiUrl = this._getResolvedApiUrl();
            if (!socketUrl) {
                this._stopBackendConnection();
                this.backendConnected = false;
                this.socketStatusLabel = 'DISCONNECTED';
                this.connectionState = 'disconnected';
                this.telemetryValid = false;
                this.connectionError = 'Backend URL not configured. Set Backend API / Socket.IO URL in Settings.';
                this._emit();
                return;
            }

            if (!/^https?:\/\/|^wss?:\/\//i.test(socketUrl)) {
                this._stopBackendConnection();
                this.connectionState = 'disconnected';
                this.connectionError = 'Invalid backend URL (must start with https:// or http://).';
                this._emit();
                return;
            }

            // Avoid duplicate socket connections if already targeting this URL
            if (this.socket && this.socket.connected && this._activeSocketUrl === socketUrl) {
                return;
            }

            this._stopBackendConnection();
            this._activeSocketUrl = socketUrl;
            this.socketStatusLabel = 'CONNECTING';
            this.connectionState = 'connecting';
            this.connectionError = null;

            if (apiUrl && this._fetch) {
                this._hydrateFromBackendRest().catch(() => { });
            }

            const socketFactory = this._resolveSocketFactory();
            if (!socketFactory) {
                this.socketStatusLabel = 'DISCONNECTED';
                this.connectionState = 'disconnected';
                this.connectionError = 'Socket.IO client library (window.io) not loaded — check backend script tag or network.';
                const sioTag = typeof global.document !== 'undefined' && global.document && typeof global.document.querySelector === 'function'
                    ? global.document.querySelector('script[src*="socket.io"]')
                    : null;
                if (sioTag && typeof sioTag.addEventListener === 'function') {
                    this._pendingIoScript = sioTag;
                    this._pendingIoLoadHandler = () => {
                        this._pendingIoScript = null;
                        this._pendingIoLoadHandler = null;
                        if (typeof global.io === 'function') {
                            this._startBackendConnection();
                        }
                    };
                    sioTag.addEventListener('load', this._pendingIoLoadHandler, { once: true });
                }
                this._emit();
                return;
            }

            try {
                const sockEpoch = ++this._socketEpoch;
                const isCurrentSock = () => this._socketEpoch === sockEpoch && this.socket === sock;
                const opToken = this._getOperatorAuthToken();
                const sock = socketFactory(socketUrl, {
                    transports: ['websocket', 'polling'],
                    reconnection: true,
                    reconnectionDelay: 1500,
                    reconnectionDelayMax: 15000,
                    timeout: CONNECT_TIMEOUT_MS,
                    ...(opToken ? { auth: { token: opToken } } : {})
                });
                this.socket = sock;
                this.ws = {
                    get readyState() { return sock.connected ? 1 : 0; },
                    close() { sock.disconnect(); }
                };

                if (sock.io && typeof sock.io.on === 'function') {
                    sock.io.on('reconnect_attempt', () => {
                        if (!isCurrentSock()) return;
                        this.backendConnected = false;
                        this.socketStatusLabel = 'RECONNECTING';
                        this.deviceWsOpen = false;
                        this.telemetryValid = false;
                        this.connectionState = 'reconnecting';
                        this._emit();
                    });
                    sock.io.on('reconnect_failed', () => {
                        if (!isCurrentSock()) return;
                        this.backendConnected = false;
                        this.socketStatusLabel = 'DISCONNECTED';
                        this.deviceWsOpen = false;
                        this.telemetryValid = false;
                        this.connectionState = 'disconnected';
                        this._emit();
                    });
                }

                sock.on('connect', () => {
                    if (!isCurrentSock()) return;
                    const wasReconnect = Boolean(this._hasConnectedOnce);
                    this._hasConnectedOnce = true;
                    this._lastServerMeta = null;
                    this.backendConnected = true;
                    this.socketStatusLabel = 'CONNECTED';
                    this.connectionError = null;
                    if (this._getOperatorAuthToken()) {
                        this.operatorAuthenticated = true;
                        this.operatorAuthRequired = false;
                        this._scheduleOperatorSessionCheck();
                    }
                    this._addLog('Backend', `Connected to Socket.IO (${socketUrl}).`);
                    sock.emit('device:request_status', { deviceId: this.settings.droneId });
                    this._hydrateFromBackendRest({ fromReconnect: wasReconnect }).catch(() => { });
                    this._emit();
                });

                sock.on('disconnect', (reason) => {
                    if (!isCurrentSock()) return;
                    this.backendConnected = false;
                    const willAutoReconnect = Boolean(sock.active) && reason !== 'io client disconnect' && reason !== 'io server disconnect';
                    this.socketStatusLabel = willAutoReconnect ? 'RECONNECTING' : 'DISCONNECTED';
                    this.deviceWsOpen = false;
                    this.telemetryValid = false;
                    this.connectionState = willAutoReconnect ? 'reconnecting' : 'disconnected';
                    this.connectionError = `Backend disconnected (${reason || 'network'}). Auto-reconnecting...`;
                    this._addLog('Backend', `Socket.IO disconnected (${reason || 'unknown'}).`);
                    this._emit();
                });

                sock.on('connect_error', (err) => {
                    if (!isCurrentSock()) return;
                    this.backendConnected = false;
                    this.socketStatusLabel = 'DISCONNECTED';
                    if (!this.deviceWsOpen) this.connectionState = 'disconnected';
                    this.telemetryValid = false;
                    const errMsg = (err && err.message) || 'Unreachable';
                    if (/unauthorized|authentication required|session expired|operator auth/i.test(errMsg)) {
                        this._clearOperatorSessionTimer();
                        this.operatorAuthenticated = false;
                        this.operatorAuthRequired = true;
                        this._operatorToken = '';
                        this.operatorSessionExpiresAt = null;
                        safeSessionSet(OPERATOR_SESSION_KEY, null);
                        this.connectionError = 'Operator sign-in required. Open Settings to sign in.';
                    } else {
                        this.connectionError = 'Unable to reach backend service right now.';
                    }
                    this._emit();
                });

                sock.on('device:status', (statusPayload) => {
                    if (!isCurrentSock()) return;
                    this._applyDeviceStatus(statusPayload, true);
                });

                sock.on('telemetry:update', (telemetryPayload) => {
                    if (!isCurrentSock()) return;
                    this.applyBackendSnapshot(telemetryPayload, true);
                });

                sock.on('telemetry:stale', (stalePayload) => {
                    if (!isCurrentSock()) return;
                    if (stalePayload && stalePayload.deviceId && stalePayload.deviceId !== this.settings.droneId) return;
                    const staleLastMs = stalePayload && typeof stalePayload.lastTelemetryAt === 'string'
                        ? Date.parse(stalePayload.lastTelemetryAt)
                        : NaN;
                    if (
                        Number.isFinite(staleLastMs) &&
                        this._lastServerMeta &&
                        typeof this._lastServerMeta.lastPacketAt === 'number' &&
                        staleLastMs < this._lastServerMeta.lastPacketAt
                    ) {
                        return;
                    }
                    this.connectionState = 'stale';
                    this.telemetryValid = false;
                    this._syncGeofenceAlert();
                    this._emit();
                });

                sock.on('mission:update', (evt) => {
                    if (!isCurrentSock()) return;
                    if (!evt || !evt.mission) return;
                    if (evt.action === 'deleted') this._removeMission(evt.mission.id);
                    else this._upsertMission(evt.mission);
                    this._emit();
                });

                sock.on('flight:completed', (evt) => {
                    if (!isCurrentSock()) return;
                    const flight = evt && evt.flight ? evt.flight : evt;
                    if (!flight || !flight.flightId) return;
                    const idx = this.flightHistory.findIndex((f) => f.flightId === flight.flightId);
                    if (idx >= 0) {
                        this.flightHistory[idx] = { ...this.flightHistory[idx], ...flight };
                    } else {
                        this.flightHistory.unshift(flight);
                        if (this.flightHistory.length > 100) this.flightHistory.pop();
                    }
                    this._addLog('Flight', `Confirmed flight ${flight.flightId} archived (${flight.durationSec}s).`);
                    this._emit();
                });

                sock.on('alert:new', (evt) => {
                    if (!isCurrentSock()) return;
                    const alert = evt && evt.alert ? evt.alert : evt;
                    this._upsertRemoteAlert(alert);
                    this._emit();
                });

                sock.on('alert:resolved', (evt) => {
                    if (!isCurrentSock()) return;
                    const alert = evt && evt.alert ? evt.alert : evt;
                    this._upsertRemoteAlert(alert);
                    this._emit();
                });

                sock.on('medicine-request:updated', () => {
                    if (!isCurrentSock()) return;
                    this.medicineRequestVersion += 1;
                    if (this._getOperatorAuthToken() || !this.operatorAuthRequired) {
                        this._apiRequest('/api/medicine-requests?limit=1').then((res) => {
                            if (!isCurrentSock()) return;
                            if (res && res.ok && res.data && res.data.summary) {
                                this._applyMedReqSummaryPayload(res.data, { bumpOnChange: false });
                                this._emit();
                            }
                        }).catch(() => { });
                    }
                    this._emit();
                });

                sock.on('delivery:updated', () => {
                    if (!isCurrentSock()) return;
                    this.deliveryVersion += 1;
                    this._emit();
                });

                sock.on('command:ack', (ack) => {
                    if (!isCurrentSock()) return;
                    if (!ack) return;
                    this.commandAck = {
                        status: ack.accepted ? 'ACKNOWLEDGED' : 'REJECTED',
                        command: ack.command || 'UNKNOWN',
                        message: ack.message || 'Telemetry-only safety lock.',
                        time: formatTime(new Date())
                    };
                    this._addLog('Safety', `ACK [${this.commandAck.command}]: ${this.commandAck.message}`);
                    this._emit();
                });
            } catch (err) {
                this.backendConnected = false;
                this.socketStatusLabel = 'DISCONNECTED';
                this.connectionState = 'disconnected';
                this.connectionError = err.message || 'Failed to initialize Socket.IO client.';
                this._emit();
            }
        }

        _applyDeviceStatus(dev, shouldEmit = true) {
            if (!dev || (dev.deviceId && this.settings.droneId && dev.deviceId !== this.settings.droneId)) return;
            const prevWsOpen = this.deviceWsOpen;
            const nextWsOpen = Boolean(dev.wsConnected);
            if (!nextWsOpen || !prevWsOpen || dev.packetCount === 0) {
                this._lastServerMeta = null;
            }
            this.deviceWsOpen = nextWsOpen;
            this.connectionState = dev.connectionState || (this.deviceWsOpen ? 'ws_connected_no_telemetry' : 'disconnected');
            this.telemetryValid = Boolean(dev.telemetryValid && !dev.stale && this.deviceWsOpen);
            if (typeof dev.packetCount === 'number') this.packetCount = dev.packetCount;
            if (dev.lastTelemetryMs) this.lastPacketAt = dev.lastTelemetryMs;
            else if (dev.lastTelemetryAt) {
                const t = Date.parse(dev.lastTelemetryAt);
                if (Number.isFinite(t)) this.lastPacketAt = t;
            }
            if (dev.lastHeartbeatMs) this.lastHeartbeatAt = dev.lastHeartbeatMs;
            else if (dev.lastHeartbeatAt) {
                const hb = Date.parse(dev.lastHeartbeatAt);
                if (Number.isFinite(hb)) this.lastHeartbeatAt = hb;
            }
            if (typeof dev.wifiRssiDbm === 'number') this.state.wifiRssiDbm = dev.wifiRssiDbm;
            if (dev.source) this.state.source = dev.source;
            if (this.deviceWsOpen) this._resolveConnectionConnectingAlerts();
            this._syncGeofenceAlert();
            if (shouldEmit) this._emit();
        }

        applyBackendSnapshot(snapIn, shouldEmit = true) {
            if (!snapIn || typeof snapIn !== 'object') return false;
            if (snapIn.deviceId && this.settings.droneId && snapIn.deviceId !== this.settings.droneId) return false;

            const incomingWsOpen = typeof (snapIn.health && snapIn.health.connection && snapIn.health.connection.wsOpen) === 'boolean'
                ? snapIn.health.connection.wsOpen
                : snapIn.wsStatusLabel === 'OPEN';
            const targetDevId = snapIn.deviceId || this.settings.droneId || 'MEDICOPTER-01';
            const incomingPktCount = typeof snapIn.packetCount === 'number' && Number.isFinite(snapIn.packetCount) ? snapIn.packetCount : null;
            const incomingServerMs = typeof snapIn.serverTimeMs === 'number' && Number.isFinite(snapIn.serverTimeMs) ? snapIn.serverTimeMs : null;
            const incomingLastPktMs = typeof snapIn.lastPacketAt === 'number' && Number.isFinite(snapIn.lastPacketAt) ? snapIn.lastPacketAt : null;

            if (this._lastServerMeta && this._lastServerMeta.deviceId === targetDevId && this._lastServerMeta.wsOpen && incomingWsOpen) {
                const prevPkt = this._lastServerMeta.packetCount;
                const prevSrv = this._lastServerMeta.serverTimeMs;
                const prevLast = this._lastServerMeta.lastPacketAt;
                const serverRestarted = incomingServerMs !== null && prevSrv !== null && incomingServerMs > prevSrv + 3000;
                if (incomingPktCount !== null && prevPkt !== null && incomingPktCount < prevPkt && !serverRestarted) {
                    return false;
                }
                const notHigherPkt = incomingPktCount === null || prevPkt === null || incomingPktCount <= prevPkt;
                if (notHigherPkt && !snapIn.isStale) {
                    if (incomingLastPktMs !== null && prevLast !== null && incomingLastPktMs < prevLast) {
                        return false;
                    }
                    if (incomingServerMs !== null && prevSrv !== null && incomingServerMs < prevSrv) {
                        return false;
                    }
                }
            }

            this._liveTelemetrySeq += 1;
            this._lastServerMeta = {
                deviceId: targetDevId,
                wsOpen: incomingWsOpen,
                packetCount: incomingPktCount,
                serverTimeMs: incomingServerMs,
                lastPacketAt: incomingLastPktMs
            };

            const s = this.state;
            const recvNow = Date.now();
            this.deviceWsOpen = incomingWsOpen;
            this.connectionState = snapIn.connectionState || (this.deviceWsOpen ? 'connected_valid' : 'disconnected');
            this.telemetryValid = Boolean(snapIn.telemetryValid && !snapIn.isStale && this.deviceWsOpen);
            this.packetCount = typeof snapIn.packetCount === 'number' ? snapIn.packetCount : this.packetCount + 1;
            this.lastRawPacket = snapIn;

            const serverAge = typeof snapIn.packetAgeMs === 'number' && Number.isFinite(snapIn.packetAgeMs)
                ? Math.max(0, snapIn.packetAgeMs)
                : (typeof snapIn.serverTimeMs === 'number' && typeof snapIn.lastPacketAt === 'number' ? Math.max(0, snapIn.serverTimeMs - snapIn.lastPacketAt) : null);
            this.lastPacketAt = serverAge !== null
                ? recvNow - serverAge
                : (typeof snapIn.lastPacketAt === 'number' ? snapIn.lastPacketAt : recvNow);

            const hbAge = typeof snapIn.heartbeatAgeMs === 'number' && Number.isFinite(snapIn.heartbeatAgeMs)
                ? Math.max(0, snapIn.heartbeatAgeMs)
                : null;
            if (hbAge !== null) {
                this.lastHeartbeatAt = recvNow - hbAge;
            } else if (snapIn.lastHeartbeatAt) {
                const hb = typeof snapIn.lastHeartbeatAt === 'number' ? snapIn.lastHeartbeatAt : Date.parse(snapIn.lastHeartbeatAt);
                if (Number.isFinite(hb)) this.lastHeartbeatAt = hb;
            }

            s.source = snapIn.source || s.source;
            s.timestampMs = snapIn.timestampMs ?? s.timestampMs;
            s.wifiRssiDbm = snapIn.wifiRssiDbm ?? s.wifiRssiDbm;
            s.armed = typeof snapIn.armed === 'boolean' ? snapIn.armed : s.armed;
            s.flightMode = snapIn.flightMode && snapIn.flightMode !== 'N/A' ? snapIn.flightMode : s.flightMode;
            s.stageIndex = snapIn.stageIndex !== undefined ? snapIn.stageIndex : s.stageIndex;
            if (snapIn.stageTimestampsMs) {
                const localStageTs = {};
                const localStageTsMs = {};
                for (const [k, ms] of Object.entries(snapIn.stageTimestampsMs)) {
                    if (typeof ms === 'number' && Number.isFinite(ms)) {
                        localStageTs[k] = formatTime(new Date(ms));
                        localStageTsMs[k] = ms;
                    }
                }
                s.stageTimestamps = { ...s.stageTimestamps, ...localStageTs };
                s.stageTimestampsMs = { ...s.stageTimestampsMs, ...localStageTsMs };
            } else if (snapIn.stageTimestamps) {
                s.stageTimestamps = { ...snapIn.stageTimestamps };
            }
            if (snapIn.stageCompletedTimestampsMs) {
                const localCompTs = {};
                const localCompTsMs = {};
                for (const [k, ms] of Object.entries(snapIn.stageCompletedTimestampsMs)) {
                    if (typeof ms === 'number' && Number.isFinite(ms)) {
                        localCompTs[k] = formatTime(new Date(ms));
                        localCompTsMs[k] = ms;
                    }
                }
                s.stageCompletedTimestamps = { ...localCompTs };
                s.stageCompletedTimestampsMs = { ...localCompTsMs };
            } else if (snapIn.stageCompletedTimestamps) {
                s.stageCompletedTimestamps = { ...snapIn.stageCompletedTimestamps };
            }

            s.gpsFix = snapIn.gpsFix || 'No Fix';
            s.satellites = snapIn.satellites ?? null;
            s.hdop = snapIn.hdop ?? null;
            s.lat = typeof snapIn.lat === 'number' ? snapIn.lat : null;
            s.lng = typeof snapIn.lng === 'number' ? snapIn.lng : null;
            if (Array.isArray(snapIn.lastKnownCoord)) s.lastKnownCoord = [...snapIn.lastKnownCoord];
            if (typeof snapIn.lastKnownCoordAtMs === 'number' && Number.isFinite(snapIn.lastKnownCoordAtMs)) {
                s.lastKnownCoordAtMs = snapIn.lastKnownCoordAtMs;
                s.lastKnownCoordAt = formatTime(new Date(snapIn.lastKnownCoordAtMs));
            } else if (snapIn.lastKnownCoordAt) {
                s.lastKnownCoordAt = snapIn.lastKnownCoordAt;
            }
            if (typeof snapIn.gpsAgeServerMs === 'number' && Number.isFinite(snapIn.gpsAgeServerMs)) {
                this.lastGpsAt = recvNow - Math.max(0, snapIn.gpsAgeServerMs);
            } else if (s.lat !== null || s.satellites !== null) {
                this.lastGpsAt = this.lastPacketAt;
            }

            s.altitude = snapIn.altitude ?? null;
            s.agl = snapIn.agl ?? null;
            s.altitudeSource = snapIn.altitudeSource || 'N/A';
            if (snapIn.altitudeSources) {
                s.globalPosAltMsl = snapIn.altitudeSources.globalPosMsl ?? null;
                s.globalPosAgl = snapIn.altitudeSources.globalPosRelAgl ?? null;
                s.vfrHudAltMsl = snapIn.altitudeSources.vfrHudMsl ?? null;
                s.gpsRawAltMsl = snapIn.altitudeSources.gpsRawMsl ?? s.gpsRawAltMsl;
                s.baroAlt = snapIn.altitudeSources.baroMsl ?? null;
                if (typeof snapIn.globalPosAgeServerMs === 'number') this.lastGlobalPosAt = recvNow - Math.max(0, snapIn.globalPosAgeServerMs);
                else if (s.globalPosAltMsl !== null || s.globalPosAgl !== null) this.lastGlobalPosAt = this.lastPacketAt;
                if (typeof snapIn.vfrHudAgeServerMs === 'number') this.lastVfrHudAt = recvNow - Math.max(0, snapIn.vfrHudAgeServerMs);
                else if (s.vfrHudAltMsl !== null) this.lastVfrHudAt = this.lastPacketAt;
                if (typeof snapIn.baroAgeServerMs === 'number') this.lastBaroAt = recvNow - Math.max(0, snapIn.baroAgeServerMs);
                else if (s.baroAlt !== null) this.lastBaroAt = this.lastPacketAt;
            }

            s.gpsVelMs = snapIn.gpsVelMs ?? s.gpsVelMs;
            s.groundSpeed = snapIn.groundSpeed ?? null;
            s.verticalSpeed = snapIn.verticalSpeed ?? null;
            s.heading = snapIn.heading ?? null;
            s.roll = snapIn.roll ?? null;
            s.pitch = snapIn.pitch ?? null;
            s.yaw = snapIn.yaw ?? null;

            s.voltage = snapIn.voltage ?? null;
            s.voltageStatus = snapIn.voltageStatus || 'unavailable';
            s.voltageRawRejected = snapIn.voltageRawRejected ?? null;
            s.voltageValidationReason = snapIn.voltageValidationReason ?? null;
            s.verifiedCellCount = snapIn.verifiedCellCount ?? null;
            s.packConfigured = Boolean(snapIn.packConfigured || this.settings.batteryCellCount);
            s.validCellsMv = Array.isArray(snapIn.validCellsMv) ? [...snapIn.validCellsMv] : [];
            s.packVerified = Boolean(s.verifiedCellCount || s.validCellsMv.length >= 2);
            s.voltageSource = snapIn.voltageSource || 'N/A';
            if (typeof snapIn.battVoltAgeServerMs === 'number') this.lastBattVoltAt = recvNow - Math.max(0, snapIn.battVoltAgeServerMs);
            else if (s.voltage !== null || s.voltageStatus === 'invalid') this.lastBattVoltAt = this.lastPacketAt;

            s.batteryPct = snapIn.batteryPct ?? null;
            s.batteryPctSource = snapIn.batteryPctSource || (s.batteryPct !== null ? 'SYS_STATUS.battery_remaining' : 'N/A');
            if (typeof snapIn.battPctAgeServerMs === 'number') this.lastBattPctAt = recvNow - Math.max(0, snapIn.battPctAgeServerMs);
            else if (s.batteryPct !== null) this.lastBattPctAt = this.lastPacketAt;
            s.currentAmps = snapIn.currentAmps ?? null;
            s.currentSource = snapIn.currentSource || (s.currentAmps !== null ? 'SYS_STATUS.current_battery' : 'N/A');
            s.remainingCapacityMah = snapIn.remainingCapacityMah ?? null;
            s.estMinutes = snapIn.estMinutes ?? null;
            s.rssiDbm = snapIn.rssiDbm ?? null;
            s.rcChannelCount = typeof snapIn.rcChannelCount === 'number' ? snapIn.rcChannelCount : null;
            s.rcValidChannelCount = typeof snapIn.rcValidChannelCount === 'number' ? snapIn.rcValidChannelCount : null;
            s.rcChannels = Array.isArray(snapIn.rcChannels) ? [...snapIn.rcChannels] : null;
            s.rcInputValid = typeof snapIn.rcInputValid === 'boolean' ? snapIn.rcInputValid : null;
            s.rcInputLost = Boolean(snapIn.rcInputLost);

            if (typeof snapIn.rcAgeServerMs === 'number') this.lastRcAt = recvNow - Math.max(0, snapIn.rcAgeServerMs);
            else if (s.rcInputValid !== null || s.rcInputLost || s.rssiDbm !== null) this.lastRcAt = this.lastPacketAt;
            else this.lastRcAt = null;

            if (typeof snapIn.rcInputAgeServerMs === 'number') this.lastRcInputAt = recvNow - Math.max(0, snapIn.rcInputAgeServerMs);
            else if (s.rcInputValid === true) this.lastRcInputAt = this.lastPacketAt;
            else this.lastRcInputAt = null;

            if (typeof snapIn.rssiAgeServerMs === 'number') this.lastRssiAt = recvNow - Math.max(0, snapIn.rssiAgeServerMs);
            else if (s.rssiDbm !== null) this.lastRssiAt = this.lastPacketAt;
            else this.lastRssiAt = null;

            s.servoOutputsUs = Array.isArray(snapIn.servoOutputsUs) ? [...snapIn.servoOutputsUs] : null;
            s.motorOutputsUs = Array.isArray(snapIn.motorOutputsUs)
                ? [...snapIn.motorOutputsUs]
                : (Array.isArray(s.servoOutputsUs) && s.servoOutputsUs.length >= MOTOR_CHANNEL_COUNT ? DEFAULT_MOTOR_CHANNEL_INDICES.map((i) => s.servoOutputsUs[i]) : null);
            s.motorOutputsValid = typeof snapIn.motorOutputsValid === 'boolean'
                ? snapIn.motorOutputsValid
                : Boolean(Array.isArray(s.motorOutputsUs) && s.motorOutputsUs.length === MOTOR_CHANNEL_COUNT && s.motorOutputsUs.every((v) => validFiniteNumber(v, PWM_VALID_MIN_US, PWM_VALID_MAX_US) !== null));

            if (typeof snapIn.servoAgeServerMs === 'number') this.lastServoAt = recvNow - Math.max(0, snapIn.servoAgeServerMs);
            else if (Array.isArray(s.servoOutputsUs)) this.lastServoAt = this.lastPacketAt;
            else this.lastServoAt = null;

            if (typeof snapIn.motorPwmAgeServerMs === 'number') this.lastValidMotorPwmAt = recvNow - Math.max(0, snapIn.motorPwmAgeServerMs);
            else if (s.motorOutputsValid) this.lastValidMotorPwmAt = this.lastServoAt || this.lastPacketAt;
            else this.lastValidMotorPwmAt = null;

            s.rpm = Array.isArray(snapIn.rpm) ? [...snapIn.rpm] : null;
            if (typeof snapIn.escRpmAgeServerMs === 'number') this.lastEscRpmAt = recvNow - Math.max(0, snapIn.escRpmAgeServerMs);
            else if (Array.isArray(s.rpm)) this.lastEscRpmAt = this.lastPacketAt;
            else this.lastEscRpmAt = null;
            s.payloadStatus = snapIn.payloadStatus || 'Not Reported';

            if (snapIn.payload && typeof snapIn.payload === 'object') {
                const plIn = snapIn.payload;
                const plConnected = Boolean(plIn.sensorConnected);
                const plValid = Boolean(plConnected && plIn.sensorValid && plIn.medicineStatus !== 'UNKNOWN');
                const plStatus = plValid && (plIn.medicineStatus === 'PRESENT' || plIn.medicineStatus === 'ABSENT')
                    ? plIn.medicineStatus
                    : 'UNKNOWN';
                const updatedMs = typeof plIn.lastUpdatedAtMs === 'number' && Number.isFinite(plIn.lastUpdatedAtMs)
                    ? plIn.lastUpdatedAtMs
                    : (typeof plIn.lastUpdatedAt === 'string' && Number.isFinite(Date.parse(plIn.lastUpdatedAt)) ? Date.parse(plIn.lastUpdatedAt) : null);
                const changedMs = typeof plIn.lastChangedAtMs === 'number' && Number.isFinite(plIn.lastChangedAtMs)
                    ? plIn.lastChangedAtMs
                    : (typeof plIn.lastChangedAt === 'string' && Number.isFinite(Date.parse(plIn.lastChangedAt)) ? Date.parse(plIn.lastChangedAt) : null);

                if (plConnected && plValid && !plIn.isStale) {
                    this.lastPayloadSensorAt = typeof plIn.sampleAgeMs === 'number'
                        ? recvNow - Math.max(0, plIn.sampleAgeMs)
                        : (updatedMs !== null ? updatedMs : this.lastPacketAt);
                    this._payloadStaleEmittedAt = null;
                } else {
                    this.lastPayloadSensorAt = null;
                    this._payloadStaleEmittedAt = null;
                }
                s.payload = {
                    medicineStatus: plStatus,
                    sensorConnected: plConnected,
                    sensorValid: plValid,
                    sensorMode: typeof plIn.sensorMode === 'string' ? plIn.sensorMode : 'unconfigured',
                    isStale: Boolean(plIn.isStale),
                    lastChangedAt: changedMs !== null ? new Date(changedMs).toISOString() : null,
                    lastChangedAtMs: changedMs,
                    lastUpdatedAt: updatedMs !== null ? new Date(updatedMs).toISOString() : null,
                    lastUpdatedAtMs: updatedMs
                };
            }

            if (Array.isArray(snapIn.trail)) s.trail = snapIn.trail.map((pt) => [...pt]);
            if (Array.isArray(snapIn.altHistory)) s.altHistory = [...snapIn.altHistory];
            if (Array.isArray(snapIn.speedHistory)) s.speedHistory = [...snapIn.speedHistory];
            if (Array.isArray(snapIn.voltageHistory)) s.voltageHistory = [...snapIn.voltageHistory];

            if (!snapIn.isStale && this.connectionState === 'connected_valid') {
                this._resolveConditionAlert('telemetry_stale');
                this._resolveConnectionConnectingAlerts();
            }
            this._syncGeofenceAlert(recvNow);

            if (shouldEmit) this._emit();
            return true;
        }

        // Direct packet ingestion helper (shared validation semantics for unit tests / offline diagnostics)
        ingestTelemetryPacket(p) {
            if (!p || typeof p !== 'object' || Array.isArray(p)) {
                this.connectionError = 'Ignored non-object telemetry packet.';
                this._emit();
                return false;
            }

            const now = Date.now();
            const source = typeof p.source === 'string' && p.source.trim() ? p.source.trim() : 'esp32_mavlink_bridge';
            const timestampMs = validFiniteNumber(p.timestampMs, 0);
            const wifiRssiDbm = validFiniteNumber(p.wifiRssiDbm, -120, -1);

            const armed = typeof p.armed === 'boolean' ? p.armed : null;
            const flightMode =
                typeof p.flightMode === 'string' && p.flightMode.trim() && p.flightMode.trim() !== 'UNKNOWN'
                    ? p.flightMode.trim()
                    : null;

            const gpsFixRaw = typeof p.gpsFix === 'string' ? p.gpsFix.trim() : null;
            const gpsFix = gpsFixRaw && VALID_GPS_FIXES.has(gpsFixRaw) ? gpsFixRaw : 'No Fix';
            const satellites = validFiniteNumber(p.satellites, 0, 100);
            const hdop = validFiniteNumber(p.hdop, 0, 99.9);

            const rawLat = validFiniteNumber(p.lat, -90, 90);
            const rawLng = validFiniteNumber(p.lng, -180, 180);
            const isNullIslandWithoutFix = rawLat === 0 && rawLng === 0 && gpsFix === 'No Fix';
            const hasValidGpsFix = rawLat !== null && rawLng !== null && gpsFix !== 'No Fix' && !isNullIslandWithoutFix;
            const lat = hasValidGpsFix ? rawLat : null;
            const lng = hasValidGpsFix ? rawLng : null;

            const altSourceIn = typeof p.altitudeSource === 'string' && p.altitudeSource.trim() ? p.altitudeSource.trim() : null;
            const globalPosAltMsl = validFiniteNumber(
                p.globalPosAltMsl !== undefined ? p.globalPosAltMsl : (altSourceIn === 'GLOBAL_POSITION_INT.alt' || !altSourceIn ? p.altitude : null),
                -500,
                30000
            );
            const agl = validFiniteNumber(p.globalPosAgl !== undefined ? p.globalPosAgl : p.agl, -500, 30000);
            const vfrHudAltMsl = validFiniteNumber(
                p.vfrHudAltMsl !== undefined ? p.vfrHudAltMsl : (altSourceIn === 'VFR_HUD.alt' ? p.altitude : null),
                -500,
                30000
            );
            const baroAlt = validFiniteNumber(p.baroAlt, -500, 30000);
            const gpsRawAltMsl = validFiniteNumber(p.gpsRawAltMsl, -500, 30000);
            const gpsVelMs = validFiniteNumber(p.gpsVelMs, 0, 250);
            const altitude = globalPosAltMsl !== null ? globalPosAltMsl : vfrHudAltMsl !== null ? vfrHudAltMsl : validFiniteNumber(p.altitude, -500, 30000);
            const altitudeSource =
                globalPosAltMsl !== null
                    ? 'GLOBAL_POSITION_INT.alt'
                    : vfrHudAltMsl !== null
                        ? 'VFR_HUD.alt'
                        : baroAlt !== null
                            ? 'Barometric'
                            : altSourceIn || 'N/A';

            const groundSpeed = validFiniteNumber(p.groundSpeed, 0, 200);
            const verticalSpeed = validFiniteNumber(p.verticalSpeed, -100, 100);
            const heading = validFiniteNumber(p.heading, 0, 360);
            const roll = validFiniteNumber(p.roll, -180, 180);
            const pitch = validFiniteNumber(p.pitch, -180, 180);
            const yaw = validFiniteNumber(p.yaw, 0, 360);

            const currentAmps = validFiniteNumber(p.currentAmps, 0, 500);
            const batteryPct = validFiniteNumber(p.batteryPct, 0, 100);
            const remainingCapacityMah = validFiniteNumber(p.remainingCapacityMah, 0, 200000);
            const estMinutes = validFiniteNumber(p.estMinutes, 0.1, 1440);

            const parsedCells = parseCellVoltagesMv(p.voltages || p.batteryVoltagesMv);
            const scalarRawV =
                typeof p.voltage === 'number' && Number.isFinite(p.voltage) && p.voltage !== UINT16_MAX && Math.abs(p.voltage - 65.535) > 0.002
                    ? p.voltage
                    : null;

            const rawSource = typeof p.voltageSource === 'string' && p.voltageSource.trim() ? p.voltageSource.trim() : null;
            const battPctSrcIn = typeof p.batteryPctSource === 'string' && p.batteryPctSource.trim() ? p.batteryPctSource.trim() : null;
            const currSrcIn = typeof p.currentSource === 'string' && p.currentSource.trim() ? p.currentSource.trim() : null;
            const battEval = evaluateBatteryVoltage({
                parsedCells,
                scalarRawV,
                rawVoltageValid: p.voltageValid,
                configuredCellCount: this.settings.batteryCellCount,
                rawSource,
                batteryPct
            });
            const {
                candidateV,
                candidateVSource,
                isValidVoltage,
                isUnverifiedBattery,
                isImplausibleLowVoltage,
                verifiedCellCount,
                packConfigured,
                packVerified,
                voltageValidationReason
            } = battEval;

            const rssiDbm = validFiniteNumber(p.rssiDbm, -120, 0);
            const rssiAgeMs = validFiniteNumber(p.rssiAgeMs, 0, 600000);
            const rcChannelCountRaw = validFiniteNumber(p.rcChannelCount, 0, 18);
            const rcValidChannelCountRaw = validFiniteNumber(p.rcValidChannelCount, 0, 18);
            const rcChannelsRaw =
                Array.isArray(p.rcChannels) &&
                    p.rcChannels.length <= 18 &&
                    p.rcChannels.every((v) => typeof v === 'number' && Number.isFinite(v) && ((v >= 0 && v <= 3000) || v === UINT16_MAX))
                    ? p.rcChannels.map((v) => (v === UINT16_MAX ? 0 : Math.round(v)))
                    : null;
            const rcEval = evaluateRcChannels({
                rcChannelCount: rcChannelCountRaw !== null ? Math.round(rcChannelCountRaw) : null,
                rcValidChannelCount: rcValidChannelCountRaw !== null ? Math.round(rcValidChannelCountRaw) : null,
                rcChannels: rcChannelsRaw,
                rcInputValid: typeof p.rcInputValid === 'boolean' ? p.rcInputValid : null,
                rcInputLost: typeof p.rcInputLost === 'boolean' ? p.rcInputLost : null
            });
            const rcAgeMs = validFiniteNumber(p.rcAgeMs, 0, 600000);
            const rcInputAgeMs = validFiniteNumber(p.rcInputAgeMs, 0, 600000);
            const servoOutputsUs =
                Array.isArray(p.servoOutputsUs) &&
                    p.servoOutputsUs.length <= 16 &&
                    p.servoOutputsUs.every((v) => validFiniteNumber(v, 0, 3000) !== null)
                    ? p.servoOutputsUs.map((v) => Math.round(v))
                    : null;
            const servoAgeMs = validFiniteNumber(p.servoAgeMs, 0, 600000);
            const rpm =
                Array.isArray(p.rpm) &&
                    p.rpm.length === 4 &&
                    p.rpm.every((v) => validFiniteNumber(v, 0, 100000) !== null)
                    ? p.rpm.map((v) => Math.round(v))
                    : null;
            const escRpmAgeMs = validFiniteNumber(p.escRpmAgeMs, 0, 600000);
            const escEval = evaluateEscOutputs({
                servoOutputsUs,
                rpm,
                motorOutputsValid: typeof p.motorOutputsValid === 'boolean' ? p.motorOutputsValid : null
            });
            const hasRcChannelsField = 'rcChannels' in p || 'rcChannelCount' in p || 'rcInputValid' in p || 'rcInputLost' in p;
            const hasRssiField = 'rssiDbm' in p;
            const hasServoField = 'servoOutputsUs' in p;
            const hasRpmField = 'rpm' in p || 'escRpm' in p;
            const hasPayloadField = 'payload' in p && p.payload !== null && p.payload !== undefined;
            let parsedPayload = null;
            if (hasPayloadField) {
                const rawPl = p.payload;
                const forbidden = ['__proto__', 'constructor', 'prototype'];
                const validPlObj =
                    rawPl &&
                    typeof rawPl === 'object' &&
                    !Array.isArray(rawPl) &&
                    !forbidden.some((k) => Object.prototype.hasOwnProperty.call(rawPl, k));
                const rawMed = validPlObj && typeof rawPl.medicineStatus === 'string'
                    ? rawPl.medicineStatus.trim().toUpperCase()
                    : validPlObj && rawPl.medicineStatus === undefined
                        ? 'UNKNOWN'
                        : null;
                const medOk = rawMed === 'PRESENT' || rawMed === 'ABSENT' || rawMed === 'UNKNOWN';
                const connOk = validPlObj && (rawPl.sensorConnected === undefined || typeof rawPl.sensorConnected === 'boolean');
                const validOk = validPlObj && (rawPl.sensorValid === undefined || typeof rawPl.sensorValid === 'boolean');
                const ageOk = validPlObj && (rawPl.sampleAgeMs === undefined || rawPl.sampleAgeMs === null || validFiniteNumber(rawPl.sampleAgeMs, 0, 86400000) !== null);
                if (!validPlObj || !medOk || !connOk || !validOk || !ageOk) {
                    this.connectionError = 'Telemetry packet rejected: invalid payload IR sensor fields.';
                    this._emit();
                    return false;
                }
                const plConn = rawPl.sensorConnected !== undefined ? Boolean(rawPl.sensorConnected) : (rawPl.sensorValid === true);
                const plValid = rawPl.sensorValid !== undefined
                    ? Boolean(rawPl.sensorValid && plConn && rawMed !== 'UNKNOWN')
                    : Boolean(plConn && (rawMed === 'PRESENT' || rawMed === 'ABSENT'));
                parsedPayload = {
                    medicineStatus: plValid ? rawMed : 'UNKNOWN',
                    sensorConnected: plConn,
                    sensorValid: plValid,
                    sensorMode: typeof rawPl.sensorMode === 'string' && rawPl.sensorMode.trim() ? rawPl.sensorMode.trim().slice(0, 32) : 'unconfigured',
                    sampleAgeMs: rawPl.sampleAgeMs !== undefined && rawPl.sampleAgeMs !== null ? Math.round(rawPl.sampleAgeMs) : null,
                    changedAgoMs: validFiniteNumber(rawPl.changedAgoMs, 0, 86400000)
                };
            }

            const hasHeartbeatData = armed !== null || flightMode !== null;
            const hasGpsPacketData = gpsFixRaw !== null || satellites !== null || hasValidGpsFix;
            const hasBatteryData = isValidVoltage || isUnverifiedBattery || batteryPct !== null || currentAmps !== null;
            const hasAttitudeData = roll !== null || pitch !== null || yaw !== null;
            const hasFlightKinematics = altitude !== null || agl !== null || groundSpeed !== null || heading !== null;
            const hasBridgeMeta = timestampMs !== null;

            if (!hasHeartbeatData && !hasGpsPacketData && !hasBatteryData && !isImplausibleLowVoltage && !hasAttitudeData && !hasFlightKinematics && !parsedPayload && !hasBridgeMeta) {
                this.connectionError = 'Telemetry packet rejected: out-of-range or missing valid fields.';
                this._emit();
                return false;
            }

            this._liveTelemetrySeq += 1;
            this.deviceWsOpen = true;
            this.lastPacketAt = now;
            this.packetCount += 1;
            this.lastRawPacket = p;
            this.connectionError = null;
            this._resolveConditionAlert('malformed_json');
            this._resolveConditionAlert('telemetry_stale');

            const hasCorePixhawk = hasHeartbeatData || hasBatteryData || isImplausibleLowVoltage || hasAttitudeData || hasFlightKinematics || hasValidGpsFix;
            if (hasCorePixhawk) {
                this.telemetryValid = true;
                this.connectionState = 'connected_valid';
                this._resolveConnectionConnectingAlerts();
            } else if (this.connectionState !== 'disconnected') {
                this.telemetryValid = false;
                this.connectionState = 'ws_connected_no_telemetry';
            }

            if (hasHeartbeatData) {
                this.lastHeartbeatAt = now;
                this._resolveConditionAlert('pixhawk_heartbeat_lost');
            }
            if (hasGpsPacketData) {
                const gpsAge = validFiniteNumber(p.gpsAgeMs, 0, 600000);
                this.lastGpsAt = gpsAge !== null ? now - gpsAge : now;
            }
            if (globalPosAltMsl !== null || agl !== null) {
                const gposAge = validFiniteNumber(p.globalPosAgeMs, 0, 600000);
                this.lastGlobalPosAt = gposAge !== null ? now - gposAge : now;
            }
            if (vfrHudAltMsl !== null) {
                const hudAge = validFiniteNumber(p.vfrHudAgeMs, 0, 600000);
                this.lastVfrHudAt = hudAge !== null ? now - hudAge : now;
            }
            if (baroAlt !== null) this.lastBaroAt = now;
            if (hasRssiField) {
                if (rssiDbm !== null) {
                    this.lastRssiAt = rssiAgeMs !== null ? now - rssiAgeMs : now;
                    if (!hasRcChannelsField) this.lastRcAt = this.lastRssiAt;
                } else {
                    this.lastRssiAt = null;
                }
            }
            if (hasRcChannelsField) {
                const rcFrameTs = rcAgeMs !== null ? now - rcAgeMs : now;
                this.lastRcAt = rcFrameTs;
                if (rcEval.rcInputValid === true) {
                    this.lastRcInputAt = rcInputAgeMs !== null ? now - rcInputAgeMs : rcFrameTs;
                }
            }
            if (hasServoField) {
                if (Array.isArray(servoOutputsUs)) {
                    const srvTs = servoAgeMs !== null ? now - servoAgeMs : now;
                    this.lastServoAt = srvTs;
                    this.lastValidMotorPwmAt = escEval.hasValidMotorPwm ? srvTs : null;
                } else {
                    this.lastServoAt = null;
                    this.lastValidMotorPwmAt = null;
                }
            }
            if (hasRpmField) {
                if (Array.isArray(rpm)) {
                    this.lastEscRpmAt = escRpmAgeMs !== null ? now - escRpmAgeMs : now;
                } else {
                    this.lastEscRpmAt = null;
                }
            }

            const s = this.state;
            s.source = source;
            s.timestampMs = timestampMs;
            s.wifiRssiDbm = wifiRssiDbm;
            s.armed = armed;
            s.flightMode = flightMode;

            s.gpsFix = gpsFix;
            s.satellites = satellites !== null ? Math.round(satellites) : null;
            s.hdop = hdop;
            s.lat = lat;
            s.lng = lng;
            if (gpsRawAltMsl !== null) s.gpsRawAltMsl = gpsRawAltMsl;
            s.gpsVelMs = gpsVelMs;
            if (hasValidGpsFix) {
                s.lastKnownCoord = [lat, lng];
                s.lastKnownCoordAtMs = now;
                s.lastKnownCoordAt = formatTime(new Date(now));
                this._resolveConditionAlert('gps_fix_lost');
                const lastPt = s.trail[s.trail.length - 1];
                if (!lastPt || haversineMeters(lastPt[0], lastPt[1], lat, lng) > 2) {
                    s.trail.push([lat, lng]);
                    if (s.trail.length > 500) s.trail.shift();
                }
            }

            if (globalPosAltMsl !== null) s.globalPosAltMsl = globalPosAltMsl;
            if (agl !== null) s.globalPosAgl = agl;
            if (vfrHudAltMsl !== null) s.vfrHudAltMsl = vfrHudAltMsl;
            if (baroAlt !== null) s.baroAlt = baroAlt;
            s.altitude = altitude;
            s.agl = agl;
            if (altitude !== null) s.altitudeSource = altitudeSource;

            s.groundSpeed = groundSpeed;
            s.verticalSpeed = verticalSpeed;
            s.heading = heading !== null ? Math.round(heading) : null;
            s.roll = roll;
            s.pitch = pitch;
            s.yaw = yaw !== null ? Math.round(yaw) : null;

            const hasFreshValidVolt = s.voltage !== null && s.voltageStatus === 'valid' && this.lastBattVoltAt !== null && (now - this.lastBattVoltAt <= SUBSYSTEM_STALE_MS);
            s.verifiedCellCount = verifiedCellCount ?? this.settings.batteryCellCount ?? null;
            s.packConfigured = packConfigured || Boolean(this.settings.batteryCellCount);
            s.packVerified = Boolean(packVerified);
            if (isValidVoltage) {
                const voltAge = validFiniteNumber(p.battVoltAgeMs, 0, 600000);
                s.voltage = candidateV;
                s.voltageStatus = 'valid';
                s.voltageRawRejected = null;
                s.voltageValidationReason = null;
                s.voltageSource = candidateVSource || 'MAVLink';
                s.validCellsMv = parsedCells.validCellsMv;
                this.lastBattVoltAt = voltAge !== null ? now - voltAge : now;
                this._resolveConditionAlert('invalid_battery_voltage');
                this._resolveConditionAlert('unverified_battery');
            } else if (isUnverifiedBattery) {
                const voltAge = validFiniteNumber(p.battVoltAgeMs, 0, 600000);
                s.voltage = candidateV;
                s.voltageStatus = 'unverified';
                s.voltageRawRejected = null;
                s.voltageValidationReason = voltageValidationReason;
                s.voltageSource = candidateVSource || 'MAVLink';
                s.validCellsMv = parsedCells.validCellsMv;
                this.lastBattVoltAt = voltAge !== null ? now - voltAge : now;
                this._resolveConditionAlert('invalid_battery_voltage');
                this._raiseConditionAlert(
                    'unverified_battery',
                    'warning',
                    'Battery State Unverified',
                    voltageValidationReason || `Reported ${candidateV.toFixed(2)} V without verified pack configuration.`,
                    'Battery & Power Module'
                );
            } else if (isImplausibleLowVoltage) {
                if (!hasFreshValidVolt) {
                    const voltAge = validFiniteNumber(p.battVoltAgeMs, 0, 600000);
                    s.voltage = null;
                    s.voltageStatus = 'invalid';
                    s.voltageRawRejected = candidateV;
                    s.voltageValidationReason = voltageValidationReason;
                    s.voltageSource = candidateVSource || 'MAVLink';
                    s.validCellsMv = [];
                    this.lastBattVoltAt = voltAge !== null ? now - voltAge : now;
                    this._resolveConditionAlert('unverified_battery');
                    this._raiseConditionAlert(
                        'invalid_battery_voltage',
                        'warning',
                        'Invalid Battery Voltage Reading',
                        `${voltageValidationReason || `Pixhawk reported implausible voltage (${candidateV.toFixed(2)} V)`}. Check power module.`,
                        'Battery & Power Module'
                    );
                } else {
                    s.voltageRawRejected = candidateV;
                    s.voltageValidationReason = voltageValidationReason;
                }
            } else if (!hasFreshValidVolt && ('voltage' in p || 'voltages' in p || 'batteryVoltagesMv' in p)) {
                s.voltage = null;
                s.voltageStatus = 'unavailable';
                s.voltageRawRejected = null;
                s.voltageValidationReason = null;
                s.validCellsMv = [];
            }

            if (batteryPct !== null) {
                const pctAge = validFiniteNumber(p.battPctAgeMs, 0, 600000);
                s.batteryPct = Math.round(batteryPct);
                s.batteryPctSource = battPctSrcIn || 'SYS_STATUS.battery_remaining';
                this.lastBattPctAt = pctAge !== null ? now - pctAge : now;
            } else if ('batteryPct' in p && p.batteryPct === null) {
                s.batteryPct = null;
                s.batteryPctSource = 'N/A';
            }

            s.currentAmps = currentAmps;
            if (currentAmps !== null) s.currentSource = currSrcIn || 'SYS_STATUS.current_battery';
            s.remainingCapacityMah = remainingCapacityMah !== null ? Math.round(remainingCapacityMah) : null;
            s.estMinutes = estMinutes !== null ? Math.round(estMinutes) : null;
            if (hasRssiField) s.rssiDbm = rssiDbm !== null ? Math.round(rssiDbm) : null;
            if (hasRcChannelsField) {
                s.rcChannelCount = rcEval.rcChannelCount;
                s.rcValidChannelCount = rcEval.rcValidChannelCount;
                s.rcChannels = Array.isArray(rcEval.rcChannels) ? [...rcEval.rcChannels] : null;
                s.rcInputValid = rcEval.rcInputValid;
                s.rcInputLost = rcEval.rcInputLost;
            }
            if (hasServoField) {
                s.servoOutputsUs = servoOutputsUs;
                s.motorOutputsUs = Array.isArray(escEval.motorOutputsUs) ? [...escEval.motorOutputsUs] : null;
                s.motorOutputsValid = escEval.hasValidMotorPwm;
            }
            if (hasRpmField) s.rpm = rpm;
            s.payloadStatus = typeof p.payloadStatus === 'string' && p.payloadStatus.trim()
                ? p.payloadStatus.trim()
                : (parsedPayload && parsedPayload.sensorConnected && parsedPayload.sensorValid
                    ? (parsedPayload.medicineStatus === 'PRESENT' ? 'Medicine Present' : parsedPayload.medicineStatus === 'ABSENT' ? 'Medicine Absent' : 'Not Reported')
                    : 'Not Reported');
            if (parsedPayload) {
                if (parsedPayload.sensorConnected && parsedPayload.sensorValid) {
                    const sampleTs = parsedPayload.sampleAgeMs !== null ? Math.max(0, now - parsedPayload.sampleAgeMs) : now;
                    const prevSt = s.payload ? s.payload.medicineStatus : 'UNKNOWN';
                    const changedTs = parsedPayload.changedAgoMs !== null
                        ? Math.max(0, now - parsedPayload.changedAgoMs)
                        : (prevSt !== parsedPayload.medicineStatus || !(s.payload && s.payload.lastChangedAtMs) ? sampleTs : s.payload.lastChangedAtMs);
                    this.lastPayloadSensorAt = sampleTs;
                    this._payloadStaleEmittedAt = null;
                    s.payload = {
                        medicineStatus: parsedPayload.medicineStatus,
                        sensorConnected: true,
                        sensorValid: true,
                        sensorMode: parsedPayload.sensorMode,
                        isStale: false,
                        lastChangedAt: new Date(changedTs).toISOString(),
                        lastChangedAtMs: changedTs,
                        lastUpdatedAt: new Date(sampleTs).toISOString(),
                        lastUpdatedAtMs: sampleTs
                    };
                } else {
                    const prevSt = s.payload ? s.payload.medicineStatus : 'UNKNOWN';
                    const changedNow = prevSt !== 'UNKNOWN';
                    this.lastPayloadSensorAt = null;
                    this._payloadStaleEmittedAt = null;
                    s.payload = {
                        medicineStatus: 'UNKNOWN',
                        sensorConnected: Boolean(parsedPayload.sensorConnected),
                        sensorValid: false,
                        sensorMode: parsedPayload.sensorMode,
                        isStale: Boolean(parsedPayload.sampleAgeMs !== null && parsedPayload.sampleAgeMs > SUBSYSTEM_STALE_MS),
                        lastChangedAt: changedNow ? new Date(now).toISOString() : (s.payload ? s.payload.lastChangedAt : null),
                        lastChangedAtMs: changedNow ? now : (s.payload ? s.payload.lastChangedAtMs : null),
                        lastUpdatedAt: s.payload ? s.payload.lastUpdatedAt : null,
                        lastUpdatedAtMs: s.payload ? s.payload.lastUpdatedAtMs : null
                    };
                }
            }

            if (s.altitude !== null) s.altHistory = [...s.altHistory.slice(-39), s.altitude];
            if (s.groundSpeed !== null) s.speedHistory = [...s.speedHistory.slice(-39), s.groundSpeed];
            if (isValidVoltage || isUnverifiedBattery) s.voltageHistory = [...s.voltageHistory.slice(-39), candidateV];

            const validStageIdx = validFiniteNumber(p.stageIndex, 0, STAGES.length - 1);
            if (hasHeartbeatData) {
                const prevIdx = s.stageIndex;
                const effectiveStageIdx = s.armed === false ? 0 : (validStageIdx !== null ? Math.round(validStageIdx) : 0);
                if (effectiveStageIdx !== prevIdx) {
                    if (prevIdx !== null && (effectiveStageIdx > prevIdx || (prevIdx === STAGES.length - 1 && s.armed === false && effectiveStageIdx === 0))) {
                        const prevId = STAGES[prevIdx].id;
                        s.stageCompletedTimestamps[prevId] = formatTime(new Date(now));
                        s.stageCompletedTimestampsMs[prevId] = now;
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
                    s.stageTimestamps[STAGES[effectiveStageIdx].id] = formatTime(new Date(now));
                    s.stageTimestampsMs[STAGES[effectiveStageIdx].id] = now;
                }
            }

            const isGpsStaleNow = this.lastGpsAt !== null && now - this.lastGpsAt > SUBSYSTEM_STALE_MS;
            const gpsEval = evaluateGpsQuality({
                wsOpen: true,
                isStale: false,
                isGpsStale: isGpsStaleNow,
                hasGpsData: this.lastGpsAt !== null,
                isLiveGps: hasValidGpsFix && !isGpsStaleNow,
                gpsFix,
                satellites: s.satellites,
                hdop: s.hdop
            });
            if (gpsEval.qualityLevel === 'poor') {
                this._raiseConditionAlert(
                    'poor_gps_quality',
                    'warning',
                    'Poor GPS Position Quality',
                    gpsEval.warning,
                    'u-blox NEO-M8N GPS + Compass'
                );
            } else if (gpsEval.qualityLevel === 'moderate' || gpsEval.qualityLevel === 'good') {
                this._resolveConditionAlert('poor_gps_quality');
            }

            if (s.prevHwArmed !== null && s.armed !== null && s.armed !== s.prevHwArmed) {
                this._addLog('Pixhawk', s.armed ? 'Aircraft ARMED (MAVLink HEARTBEAT)' : 'Aircraft DISARMED (MAVLink HEARTBEAT)');
                this._raiseConditionAlert(
                    null,
                    s.armed ? 'warning' : 'info',
                    s.armed ? 'Aircraft Armed' : 'Aircraft Disarmed',
                    `Pixhawk reported ${s.armed ? 'ARMED' : 'DISARMED'} (${s.flightMode || 'N/A'}).`,
                    'Pixhawk 2.4.8 Flight Controller'
                );
            }
            if (s.prevHwMode !== null && s.flightMode !== null && s.flightMode !== s.prevHwMode) {
                this._addLog('Pixhawk', `Flight mode changed: ${s.prevHwMode} -> ${s.flightMode}`);
            }
            if (s.prevHwGpsFix !== null && s.prevHwGpsFix !== 'No Fix' && s.gpsFix === 'No Fix') {
                this._addLog('GPS', `GPS fix lost (${s.satellites ?? 0} sats).`);
                this._raiseConditionAlert(
                    'gps_fix_lost',
                    'warning',
                    'GPS Fix Lost',
                    `GNSS receiver lost valid fix (${s.satellites ?? 0} satellites visible).`,
                    'u-blox NEO-M8N GPS + Compass'
                );
            } else if (s.prevHwGpsFix === 'No Fix' && s.gpsFix !== 'No Fix' && hasValidGpsFix) {
                this._addLog('GPS', `GPS fix acquired: ${s.gpsFix} (${s.satellites ?? 'N/A'} sats).`);
            }

            if (s.batteryPct !== null && s.batteryPct < 20 && this.settings.notifyLowBattery) {
                this._raiseConditionAlert(
                    'low_battery',
                    'critical',
                    'Low Battery (<20%)',
                    `Pixhawk battery telemetry reported ${s.batteryPct}%.`,
                    'Battery & Power Module'
                );
            } else if (s.batteryPct !== null && s.batteryPct >= 22) {
                this._resolveConditionAlert('low_battery');
            }

            if (!this._getResolvedApiUrl()) {
                this._trackConfirmedFlightSession(now);
            }

            s.prevHwArmed = s.armed;
            s.prevHwMode = s.flightMode;
            s.prevHwGpsFix = s.gpsFix;

            this._syncGeofenceAlert(now);
            this._emit();
            return true;
        }

        _appendSessionRoutePoint(sess, nowMs) {
            const s = this.state;
            const validGps =
                typeof s.lat === 'number' &&
                Number.isFinite(s.lat) &&
                s.lat >= -90 &&
                s.lat <= 90 &&
                typeof s.lng === 'number' &&
                Number.isFinite(s.lng) &&
                s.lng >= -180 &&
                s.lng <= 180 &&
                !(s.lat === 0 && s.lng === 0) &&
                s.gpsFix !== 'No Fix';
            if (!validGps) {
                if (sess.routePoints.length >= 1) sess.routeHadGap = true;
                return;
            }
            const tsMs = typeof s.timestampMs === 'number' && Number.isFinite(s.timestampMs) && s.timestampMs >= 1577836800000
                ? Math.round(s.timestampMs)
                : Math.round(nowMs);
            const pt = {
                lat: Number(s.lat.toFixed(7)),
                lng: Number(s.lng.toFixed(7)),
                altitude: typeof s.altitude === 'number' && Number.isFinite(s.altitude)
                    ? Number(s.altitude.toFixed(2))
                    : (typeof s.agl === 'number' && Number.isFinite(s.agl) ? Number(s.agl.toFixed(2)) : null),
                timestamp: new Date(tsMs).toISOString(),
                timestampMs: tsMs,
                groundSpeed: typeof s.groundSpeed === 'number' && Number.isFinite(s.groundSpeed) ? Number(s.groundSpeed.toFixed(2)) : null,
                heading: typeof s.heading === 'number' && Number.isFinite(s.heading) ? Number(s.heading.toFixed(1)) : null
            };
            const prev = sess.routePoints.length ? sess.routePoints[sess.routePoints.length - 1] : null;
            if (prev) {
                if (Math.abs(prev.lat - pt.lat) < 1e-7 && Math.abs(prev.lng - pt.lng) < 1e-7) return;
                const dist = global.MedicopterUIHelpers && typeof global.MedicopterUIHelpers.haversineMeters === 'function'
                    ? global.MedicopterUIHelpers.haversineMeters(prev.lat, prev.lng, pt.lat, pt.lng)
                    : 999;
                const altDiff = prev.altitude !== null && pt.altitude !== null ? Math.abs(pt.altitude - prev.altitude) : 0;
                if (dist < 1.0 && altDiff < 0.5) return;
            }
            if (sess.routePoints.length < 5000) {
                sess.routePoints.push(pt);
            }
        }

        _trackConfirmedFlightSession(nowMs) {
            const s = this.state;
            const isAirborneEvidence =
                s.armed === true &&
                ((s.agl !== null && s.agl > 0.5) ||
                    (s.altitude !== null && s.altitude > 1.0 && s.flightMode !== 'STANDBY') ||
                    (s.groundSpeed !== null && s.groundSpeed > 1.0));

            if (!s.activeFlightSession && isAirborneEvidence) {
                const activeMission = this._getActiveMission();
                s.activeFlightSession = {
                    startMs: nowMs,
                    startTime: formatTime(new Date(nowMs)),
                    maxAltitude: s.altitude !== null ? s.altitude : s.agl !== null ? s.agl : 0,
                    maxSpeed: s.groundSpeed !== null ? s.groundSpeed : 0,
                    minVoltage: s.voltage,
                    missionCode: activeMission ? activeMission.id : 'Unassigned',
                    missionTitle: activeMission ? (activeMission.title || null) : null,
                    destination: activeMission ? activeMission.destinationName : 'None Assigned',
                    routePoints: [],
                    routeHadGap: false
                };
                this._appendSessionRoutePoint(s.activeFlightSession, nowMs);
                this._addLog('Flight', `Observed armed airborne telemetry session started (${s.flightMode || 'UNKNOWN'}).`);
                return;
            }

            if (s.activeFlightSession) {
                const sess = s.activeFlightSession;
                const altSample = s.agl !== null ? s.agl : s.altitude;
                if (altSample !== null) sess.maxAltitude = Math.max(sess.maxAltitude, altSample);
                if (s.groundSpeed !== null) sess.maxSpeed = Math.max(sess.maxSpeed, s.groundSpeed);
                if (s.voltage !== null) {
                    sess.minVoltage = sess.minVoltage === null ? s.voltage : Math.min(sess.minVoltage, s.voltage);
                }
                this._appendSessionRoutePoint(sess, nowMs);

                if (s.armed === false) {
                    const durationSec = Math.max(1, Math.round((nowMs - sess.startMs) / 1000));
                    const pts = Array.isArray(sess.routePoints) ? sess.routePoints : [];
                    const distMeters = global.MedicopterUIHelpers && typeof global.MedicopterUIHelpers.computeRouteDistanceMeters === 'function'
                        ? (pts.length >= 2 ? global.MedicopterUIHelpers.computeRouteDistanceMeters(pts) : (pts.length === 1 ? 0 : null))
                        : null;
                    const routeStatus = pts.length === 0 ? 'none' : (pts.length === 1 || sess.routeHadGap ? 'incomplete' : 'complete');
                    const record = {
                        flightId: `FLT-${nowMs.toString().slice(-6)}`,
                        missionCode: sess.missionCode,
                        missionTitle: sess.missionTitle || null,
                        startTime: sess.startTime,
                        endTime: formatTime(new Date(nowMs)),
                        startedAt: new Date(sess.startMs).toISOString(),
                        endedAt: new Date(nowMs).toISOString(),
                        dateTime: new Date(nowMs).toLocaleString(),
                        durationSec,
                        maxAltitude: +sess.maxAltitude.toFixed(1),
                        maxSpeed: +sess.maxSpeed.toFixed(1),
                        minVoltage: sess.minVoltage !== null ? +sess.minVoltage.toFixed(1) : null,
                        batteryEndPct: s.batteryPct,
                        outcome: s.flightMode === 'RTL' ? 'Confirmed RTL & Disarm' : 'Confirmed Landing / Disarm',
                        storageType: 'Local Browser Storage',
                        destination: sess.destination,
                        waypoints: [...s.waypoints],
                        trailPointsCount: pts.length > 0 ? pts.length : s.trail.length,
                        payloadStatus: s.payloadStatus,
                        routeStatus,
                        distanceMeters: distMeters,
                        routePointsCount: pts.length,
                        routeHadGap: Boolean(sess.routeHadGap),
                        hasRoute: pts.length > 0,
                        startPoint: pts.length ? pts[0] : null,
                        endPoint: pts.length ? pts[pts.length - 1] : null,
                        routePoints: pts
                    };
                    this.flightHistory.unshift(record);
                    if (this.flightHistory.length > 50) this.flightHistory.pop();
                    safeStorageSet(FLIGHTS_KEY, this.flightHistory);
                    s.activeFlightSession = null;
                    this._addLog('Flight', `Flight ${record.flightId} completed (${durationSec}s).`);
                    this._raiseConditionAlert(
                        null,
                        'info',
                        'Flight Session Recorded',
                        `${record.flightId} (${durationSec}s) recorded.`,
                        'Pixhawk 2.4.8 Flight Controller'
                    );
                }
            }
        }

        // Telemetry-only safety: flight commands disabled in browser & cloud backend v1.0
        sendCommand(command) {
            if (this.socket && this.socket.connected) {
                try {
                    this.socket.emit('command', { command: command || 'UNKNOWN' });
                } catch (_) { }
            }
            this.commandAck = {
                status: 'REJECTED',
                command: command || 'UNKNOWN',
                message: 'Flight commands are disabled: MEDICOPTER backend & ESP32 bridge v1.0 are telemetry-only. Use FlySky FS-i6S.',
                time: formatTime(new Date())
            };
            this._addLog('Safety', `Blocked browser command ${command || 'UNKNOWN'} (telemetry-only mode).`);
            this._emit();
            return { ok: false, message: this.commandAck.message };
        }

        _buildHardwareComponents(nowMs, isStale, isGpsStale, gpsQuality, battDiag) {
            const s = this.state;
            const lastStr = this.lastPacketAt ? formatTime(new Date(this.lastPacketAt)) : 'N/A';
            const backendHost = parseHostFromUrl(this._getResolvedSocketUrl() || this._getResolvedApiUrl()) || 'Not Configured';
            const wsOpen = this.deviceWsOpen;
            const bridgeAuthBlocked = Boolean(this.operatorAuthRequired && !this.backendConnected);
            const wsStatusText = bridgeAuthBlocked ? 'Status Unavailable' : (wsOpen ? 'Connected' : 'Disconnected');
            const linkDown = !wsOpen || isStale;
            const waitOrLinkStatus = !wsOpen ? 'Disconnected' : isStale ? 'Stale' : 'Waiting for Data';

            const hasFreshHeartbeat =
                this.lastHeartbeatAt !== null && nowMs - this.lastHeartbeatAt <= SUBSYSTEM_STALE_MS && (s.flightMode !== null || s.armed !== null);
            const heartbeatStatus = !wsOpen
                ? 'Disconnected'
                : this.lastHeartbeatAt === null
                    ? 'Waiting for Data'
                    : !hasFreshHeartbeat || isStale
                        ? 'Stale'
                        : 'Connected';

            const hasGpsFix = s.lat !== null && s.lng !== null && s.gpsFix !== 'No Fix';
            const hasFreshGps = wsOpen && !isStale && !isGpsStale && this.lastGpsAt !== null;
            const gpsStatus = !wsOpen
                ? 'Disconnected'
                : this.lastGpsAt === null
                    ? 'Waiting for Data'
                    : isStale || isGpsStale
                        ? 'Stale'
                        : 'Connected';

            const { effectiveVoltageStatus, batteryValidationMsg, hasValidVolt, isInvalidVolt, isUnverifiedVolt } = battDiag;
            const hasBattPct = s.batteryPct !== null;
            const battStatus = linkDown
                ? waitOrLinkStatus
                : hasValidVolt
                    ? 'Connected'
                    : isUnverifiedVolt
                        ? 'Unverified'
                        : isInvalidVolt
                            ? 'Invalid'
                            : hasBattPct || s.currentAmps !== null
                                ? 'Unavailable'
                                : 'Waiting for Data';

            const isRcStale = this.lastRcAt !== null && nowMs - this.lastRcAt > SUBSYSTEM_STALE_MS;
            const isRssiStale = this.lastRssiAt !== null && nowMs - this.lastRssiAt > SUBSYSTEM_STALE_MS;
            const isServoStale = this.lastValidMotorPwmAt !== null && nowMs - this.lastValidMotorPwmAt > SUBSYSTEM_STALE_MS;
            const isEscRpmStale = this.lastEscRpmAt !== null && nowMs - this.lastEscRpmAt > SUBSYSTEM_STALE_MS;

            const rcLink = evaluateRcLinkState({
                wsOpen,
                isStale,
                isRcStale,
                isRssiStale,
                hasRcFrame: this.lastRcAt !== null || s.rcChannelCount !== null || s.rcChannels !== null,
                rcInputValid: s.rcInputValid,
                rcInputLost: s.rcInputLost,
                rcChannelCount: s.rcChannelCount,
                rcValidChannelCount: s.rcValidChannelCount,
                rssiDbm: s.rssiDbm
            });
            const escMotors = evaluateEscMotorsState({
                wsOpen,
                isStale,
                isServoStale,
                isEscRpmStale,
                motorOutputsUs: s.motorOutputsUs,
                hasValidMotorPwm: s.motorOutputsValid,
                rpm: s.rpm
            });
            const servoHasPwm = wsOpen && !isStale && Array.isArray(s.servoOutputsUs) && s.servoOutputsUs.length > 0 && !(this.lastServoAt !== null && nowMs - this.lastServoAt > SUBSYSTEM_STALE_MS);
            const servoCardStatus = !wsOpen
                ? 'Disconnected'
                : isStale
                    ? 'Stale'
                    : servoHasPwm
                        ? 'Active'
                        : 'Unavailable';

            const irEval = this._evaluatePayloadState(nowMs, wsOpen, isStale);
            const irLiveValid = Boolean(wsOpen && !isStale && !irEval.isStale && irEval.sensorConnected && irEval.sensorValid);
            const irStatus = irLiveValid
                ? 'Active'
                : irEval.isStale
                    ? 'Stale'
                    : !wsOpen
                        ? 'Disconnected'
                        : 'Unavailable';

            const rxStatus = !wsOpen
                ? 'Disconnected'
                : rcLink.status === 'Stale Data'
                    ? 'Stale Data'
                    : rcLink.hasFreshRcInput
                        ? 'Connected'
                        : rcLink.status === 'RC Input Lost'
                            ? 'Disconnected'
                            : 'Unavailable';

            return [
                {
                    id: 'bridge',
                    group: 'flight_controller',
                    icon: 'router',
                    installed: true,
                    name: 'ESP32 DevKit V1 Telemetry Bridge',
                    status: wsStatusText,
                    source: `WSS /device -> Socket.IO (${backendHost})`,
                    connectionState: bridgeAuthBlocked ? 'Status unavailable' : (wsOpen ? 'WebSocket OPEN' : 'WebSocket CLOSED'),
                    telemetryAvailability: this.packetCount > 0 ? `${this.packetCount} packets` : 'Awaiting frames',
                    lastUpdate: lastStr,
                    lastUpdateMs: this.lastPacketAt,
                    diagnostic: bridgeAuthBlocked
                        ? 'Device connection status unavailable'
                        : this._getResolvedSocketUrl()
                            ? `${backendHost}${s.wifiRssiDbm !== null ? ` · Wi-Fi ${s.wifiRssiDbm} dBm` : ' · Wi-Fi RSSI N/A'}`
                            : 'Backend URL not configured',
                    warning: !bridgeAuthBlocked && wsOpen && s.wifiRssiDbm !== null && s.wifiRssiDbm < -80
                        ? `Weak Wi-Fi signal (${s.wifiRssiDbm} dBm)`
                        : null
                },
                {
                    id: 'pixhawk',
                    group: 'flight_controller',
                    icon: 'memory',
                    installed: true,
                    name: 'Pixhawk 2.4.8 Flight Controller',
                    status: heartbeatStatus,
                    source: 'MAVLink HEARTBEAT',
                    connectionState: heartbeatStatus,
                    telemetryAvailability: hasFreshHeartbeat ? 'Heartbeat Active' : 'No fresh HEARTBEAT',
                    lastUpdate: this.lastHeartbeatAt ? formatTime(new Date(this.lastHeartbeatAt)) : 'N/A',
                    lastUpdateMs: this.lastHeartbeatAt,
                    diagnostic:
                        s.flightMode !== null || s.armed !== null
                            ? `${s.flightMode || 'N/A'} · ${s.armed === true ? 'ARMED' : s.armed === false ? 'DISARMED' : 'N/A'}`
                            : 'No MAVLink heartbeat received',
                    warning: heartbeatStatus === 'Stale' ? 'Heartbeat timed out (>5s)' : null
                },
                {
                    id: 'gps',
                    group: 'flight_controller',
                    icon: 'satellite_alt',
                    installed: true,
                    name: 'u-blox NEO-M8N GPS + Compass',
                    status: gpsStatus,
                    source: 'MAVLink GPS',
                    connectionState: gpsStatus,
                    fixStatus: hasFreshGps ? (s.gpsFix || 'No Fix') : gpsStatus,
                    telemetryAvailability: hasGpsFix && !isGpsStale ? `${s.gpsFix} · ${gpsQuality.qualityLabel}` : (hasFreshGps ? 'No Fix' : gpsQuality.moduleStatus),
                    lastUpdate: this.lastGpsAt ? formatTime(new Date(this.lastGpsAt)) : 'N/A',
                    lastUpdateMs: this.lastGpsAt,
                    diagnostic:
                        s.satellites !== null
                            ? `${s.gpsFix || 'No Fix'} · ${s.satellites} sats${s.hdop !== null ? ` · HDOP ${s.hdop.toFixed(2)}` : ''}`
                            : 'No GPS telemetry received',
                    warning: hasFreshGps && (gpsQuality.qualityLevel === 'poor' || gpsQuality.qualityLevel === 'moderate')
                        ? gpsQuality.warning
                        : hasFreshGps && !hasGpsFix
                            ? 'Waiting for 2D/3D GPS fix'
                            : gpsStatus === 'Stale'
                                ? 'GPS updates timed out'
                                : null
                },
                {
                    id: 'battery',
                    group: 'propulsion_system',
                    icon: 'battery_charging_full',
                    installed: true,
                    name: 'Battery & Power Module',
                    status: battStatus,
                    source: `V:${s.voltageSource || 'N/A'}`,
                    connectionState: battStatus,
                    telemetryAvailability: hasValidVolt ? 'Pack Verified' : isUnverifiedVolt ? 'Battery State Unverified' : isInvalidVolt ? 'Invalid' : 'Unavailable',
                    lastUpdate: this.lastBattVoltAt || this.lastBattPctAt ? formatTime(new Date(Math.max(this.lastBattVoltAt || 0, this.lastBattPctAt || 0))) : 'N/A',
                    lastUpdateMs: Math.max(this.lastBattVoltAt || 0, this.lastBattPctAt || 0) || null,
                    diagnostic: hasValidVolt || isUnverifiedVolt || hasBattPct || isInvalidVolt
                        ? `${(hasValidVolt || isUnverifiedVolt) && typeof s.voltage === 'number' ? s.voltage.toFixed(1) + ' V' + (isUnverifiedVolt ? ' (Unverified)' : '') : isInvalidVolt ? 'Invalid (' + s.voltageRawRejected + ' V)' : 'N/A'} · ${hasBattPct ? s.batteryPct + '%' : 'N/A'} · ${s.currentAmps !== null ? s.currentAmps.toFixed(1) + ' A' : 'N/A'}`
                        : 'No battery telemetry reported',
                    warning: isUnverifiedVolt
                        ? batteryValidationMsg || 'Voltage unverified — check pack cell setting'
                        : isInvalidVolt
                            ? `Invalid battery voltage (${s.voltageRawRejected} V)`
                            : s.batteryPct !== null && s.batteryPct < 20
                                ? 'Low battery (<20%)'
                                : null
                },
                {
                    id: 'ir_sensor',
                    group: 'sensors_camera',
                    icon: 'sensors',
                    installed: true,
                    name: 'IR Payload Sensor (GPIO33)',
                    status: irStatus,
                    source: 'GPIO33 (Active-LOW)',
                    connectionState: irStatus,
                    detectionState: irLiveValid ? irEval.medicineStatus : 'UNKNOWN',
                    telemetryAvailability: irLiveValid ? 'Valid sample' : 'Signal unavailable',
                    lastUpdate: irEval.lastUpdatedTimeStr || 'N/A',
                    lastUpdateMs: irEval.lastUpdatedAtMs || null,
                    diagnostic: irLiveValid
                        ? (irEval.medicineStatus === 'PRESENT'
                            ? 'PRESENT (LOW) · Medicine detected'
                            : 'ABSENT (HIGH) · No medicine detected')
                        : irStatus === 'Stale'
                            ? 'Signal stale (GPIO33 active-low)'
                            : !wsOpen
                                ? 'Signal unavailable · Bridge disconnected'
                                : 'Signal unavailable (GPIO33 active-low)',
                    warning: null
                },
                {
                    id: 'camera',
                    group: 'sensors_camera',
                    icon: 'videocam',
                    installed: true,
                    name: 'AI Thinker ESP32-CAM',
                    status: 'Unknown',
                    source: 'Direct Stream (None Configured)',
                    connectionState: 'Unknown',
                    videoAvailability: 'Unavailable',
                    telemetryAvailability: 'Video: Unavailable',
                    lastUpdate: 'N/A',
                    lastUpdateMs: null,
                    diagnostic: 'Video: Unavailable · Connection: Unknown',
                    warning: null
                },
                {
                    id: 'servo',
                    group: 'payload_system',
                    icon: 'settings_input_component',
                    installed: true,
                    name: 'SG90 Payload Release Servo',
                    status: servoCardStatus,
                    source: servoHasPwm ? 'MAVLink SERVO_OUTPUT_RAW' : 'Telemetry-Only Lock',
                    connectionState: servoHasPwm ? 'PWM Reported / No Position Sensor' : 'Output Unavailable',
                    telemetryAvailability: servoHasPwm ? 'PWM output reported' : 'Unavailable',
                    lastUpdate: this.lastServoAt ? formatTime(new Date(this.lastServoAt)) : 'N/A',
                    lastUpdateMs: this.lastServoAt,
                    diagnostic: servoHasPwm
                        ? `PWM reported (${s.servoOutputsUs.slice(0, 8).join('/')} us); Physical position: Not Reported`
                        : 'Output telemetry unavailable (telemetry-only mode)',
                    warning: null
                },
                {
                    id: 'payload_release',
                    group: 'payload_system',
                    icon: 'package_2',
                    installed: true,
                    name: 'Payload Release Mechanism',
                    status: !wsOpen ? 'Disconnected' : 'Unknown',
                    source: 'Manual RC Ch7',
                    connectionState: 'Unknown',
                    telemetryAvailability: 'Feedback unavailable',
                    lastUpdate: 'N/A',
                    lastUpdateMs: null,
                    diagnostic: 'Manual RC Ch7 switch · Release state unknown',
                    warning: null
                },
                {
                    id: 'esc',
                    group: 'propulsion_system',
                    icon: 'bolt',
                    installed: true,
                    name: 'ESC & Motors (M1–M4)',
                    status: escMotors.status,
                    source: escMotors.hasFreshEscRpm
                        ? 'MAVLink ESC_TELEMETRY_1_TO_4'
                        : escMotors.hasFreshMotorPwm
                            ? 'MAVLink SERVO_OUTPUT_RAW (MAIN OUT Ch1–Ch4)'
                            : 'MAVLink ESC / Servo Output',
                    connectionState: escMotors.status,
                    motorPwmStatus: escMotors.motorPwmStatus,
                    escRpmStatus: escMotors.escRpmStatus,
                    motorOutputsUs: escMotors.hasFreshMotorPwm && Array.isArray(s.motorOutputsUs) ? [...s.motorOutputsUs] : null,
                    telemetryAvailability: !wsOpen
                        ? 'Disconnected'
                        : escMotors.status === 'Stale Data'
                            ? 'Stale Data'
                            : escMotors.hasFreshEscRpm
                                ? `${escMotors.hasFreshMotorPwm ? 'Motor PWM Active' : 'Motor PWM Unavailable'} · ESC RPM Available`
                                : escMotors.hasFreshMotorPwm
                                    ? 'Motor PWM Output Detected (Ch1–Ch4) · ESC RPM Unavailable'
                                    : 'Motor PWM Unavailable · ESC RPM Unavailable',
                    lastUpdate: escMotors.hasFreshEscRpm
                        ? (this.lastEscRpmAt ? formatTime(new Date(this.lastEscRpmAt)) : lastStr)
                        : (this.lastValidMotorPwmAt ? formatTime(new Date(this.lastValidMotorPwmAt)) : (this.lastServoAt ? formatTime(new Date(this.lastServoAt)) : 'N/A')),
                    lastUpdateMs: escMotors.hasFreshEscRpm ? this.lastEscRpmAt : (this.lastValidMotorPwmAt || this.lastServoAt),
                    diagnostic: escMotors.hasFreshEscRpm
                        ? `Avg ${Math.round((s.rpm[0] + s.rpm[1] + s.rpm[2] + s.rpm[3]) / 4)} RPM`
                        : escMotors.hasFreshMotorPwm
                            ? `MAIN OUT Ch1–Ch4: ${s.motorOutputsUs.join('/')} us · ESC RPM Unavailable`
                            : escMotors.status === 'Stale Data'
                                ? 'Stale Data — motor output updates timed out'
                                : 'RPM Not Available — ESC Telemetry Not Connected',
                    warning: escMotors.status === 'Stale Data' ? 'ESC / motor output updates paused (>5s)' : null
                },
                {
                    id: 'motors',
                    group: 'propulsion_system',
                    icon: 'cyclone',
                    installed: true,
                    name: 'Brushless Motors (M1–M4)',
                    status: escMotors.hasFreshEscRpm ? 'Active' : (!wsOpen ? 'Disconnected' : escMotors.status === 'Stale Data' ? 'Stale Data' : 'Unavailable'),
                    source: escMotors.hasFreshEscRpm ? 'MAVLink ESC_TELEMETRY' : 'Flight controls locked',
                    connectionState: escMotors.hasFreshEscRpm ? 'Active' : 'Unavailable',
                    telemetryAvailability: escMotors.hasFreshEscRpm ? 'RPM active' : 'No individual RPM telemetry',
                    lastUpdate: escMotors.hasFreshEscRpm && this.lastEscRpmAt ? formatTime(new Date(this.lastEscRpmAt)) : 'N/A',
                    lastUpdateMs: escMotors.hasFreshEscRpm ? this.lastEscRpmAt : null,
                    diagnostic: escMotors.hasFreshEscRpm
                        ? `Avg ${Math.round((s.rpm[0] + s.rpm[1] + s.rpm[2] + s.rpm[3]) / 4)} RPM · Commands disabled`
                        : 'No individual motor RPM telemetry · Flight controls disabled',
                    warning: null
                },
                {
                    id: 'rc',
                    group: 'control_system',
                    icon: 'settings_remote',
                    installed: true,
                    name: 'FlySky FS-i6S Transmitter',
                    status: rcLink.status,
                    source: rcLink.hasFreshRcInput || rcLink.hasRcFrame ? 'MAVLink RC_CHANNELS' : 'MAVLink RC_CHANNELS (Radio RSSI)',
                    connectionState: rcLink.status,
                    rssiStatus: rcLink.rssiStatus,
                    rcChannelCount: rcLink.rcChannelCount,
                    rcValidChannelCount: rcLink.rcValidChannelCount,
                    telemetryAvailability: !wsOpen
                        ? 'Disconnected'
                        : rcLink.status === 'Stale Data'
                            ? 'Stale Data'
                            : rcLink.hasFreshRssi
                                ? `RSSI Available (${s.rssiDbm} dBm)`
                                : 'RSSI Unavailable',
                    lastUpdate: this.lastRcAt ? formatTime(new Date(this.lastRcAt)) : 'N/A',
                    lastUpdateMs: this.lastRcAt,
                    diagnostic: rcLink.hasFreshRcInput
                        ? `RC Input Detected (${rcLink.rcValidChannelCount || rcLink.rcChannelCount || 4} ch${rcLink.hasFreshRssi ? ` · RSSI ${s.rssiDbm} dBm` : ' · RSSI Unavailable'})`
                        : rcLink.status === 'RC Input Lost'
                            ? 'RC Input Lost — no active RC channels / failsafe at Pixhawk'
                            : rcLink.status === 'Stale Data'
                                ? 'Stale Data — RC telemetry updates paused'
                                : rcLink.hasFreshRssi
                                    ? `RC RSSI ${s.rssiDbm} dBm`
                                    : 'Unavailable — no RC channels reported',
                    warning: rcLink.status === 'RC Input Lost'
                        ? 'RC input lost / failsafe'
                        : rcLink.status === 'Stale Data'
                            ? 'RC telemetry paused (>5s)'
                            : rcLink.hasFreshRssi && s.rssiDbm < -80
                                ? 'Weak RF signal'
                                : null
                },
                {
                    id: 'receiver',
                    group: 'control_system',
                    icon: 'wifi_tethering',
                    installed: true,
                    name: 'FlySky RC Receiver',
                    status: rxStatus,
                    source: 'MAVLink RC_CHANNELS',
                    connectionState: rxStatus,
                    telemetryAvailability: rcLink.hasFreshRcInput ? `${rcLink.rcValidChannelCount || rcLink.rcChannelCount || 4} active ch` : 'No RC input',
                    lastUpdate: this.lastRcAt ? formatTime(new Date(this.lastRcAt)) : 'N/A',
                    lastUpdateMs: this.lastRcAt,
                    diagnostic: rcLink.hasFreshRcInput
                        ? `RC input detected (${rcLink.rcValidChannelCount || rcLink.rcChannelCount || 4} ch)`
                        : rxStatus === 'Disconnected'
                            ? (rcLink.status === 'RC Input Lost' ? 'No active RC input (transmitter off)' : 'Bridge offline')
                            : rxStatus === 'Stale Data'
                                ? 'RC input updates timed out'
                                : 'No RC receiver signal reported',
                    warning: null
                }
            ];
        }

        _evaluatePayloadState(nowMs, wsOpen, isStale) {
            const s = this.state;
            const payloadAgeMs = this.lastPayloadSensorAt !== null ? Math.max(0, nowMs - this.lastPayloadSensorAt) : null;
            const isPayloadStale = Boolean(
                (this.lastPayloadSensorAt !== null && payloadAgeMs > SUBSYSTEM_STALE_MS) ||
                (s.payload && s.payload.isStale)
            );
            const rawSensorConnected = Boolean(
                wsOpen &&
                !isStale &&
                !isPayloadStale &&
                s.payload &&
                s.payload.sensorConnected
            );
            const payloadOnline = Boolean(
                rawSensorConnected &&
                s.payload.sensorValid &&
                s.payload.medicineStatus !== 'UNKNOWN'
            );
            return {
                medicineStatus: payloadOnline ? s.payload.medicineStatus : 'UNKNOWN',
                sensorConnected: rawSensorConnected,
                sensorValid: Boolean(payloadOnline),
                sensorMode: !isStale && wsOpen && s.payload ? s.payload.sensorMode : 'unconfigured',
                isStale: Boolean(isStale || isPayloadStale),
                lastChangedAt: s.payload ? s.payload.lastChangedAt : null,
                lastChangedAtMs: s.payload ? s.payload.lastChangedAtMs : null,
                lastUpdatedAt: s.payload ? s.payload.lastUpdatedAt : null,
                lastUpdatedAtMs: s.payload ? s.payload.lastUpdatedAtMs : null,
                lastUpdatedTimeStr: s.payload && s.payload.lastUpdatedAtMs ? formatTime(new Date(s.payload.lastUpdatedAtMs)) : 'N/A',
                sampleAgeMs: payloadAgeMs
            };
        }

        getSnapshot() {
            const nowMs = Date.now();
            const s = this.state;
            const wsOpen = this.deviceWsOpen;
            const isStale = this.connectionState === 'stale' || (this.lastPacketAt !== null && nowMs - this.lastPacketAt > STALE_THRESHOLD_MS);
            const isGpsStale = this.lastGpsAt !== null && nowMs - this.lastGpsAt > SUBSYSTEM_STALE_MS;
            const isRcStale = this.lastRcAt !== null && nowMs - this.lastRcAt > SUBSYSTEM_STALE_MS;
            const isRssiStale = this.lastRssiAt !== null && nowMs - this.lastRssiAt > SUBSYSTEM_STALE_MS;
            const isServoStale = this.lastValidMotorPwmAt !== null && nowMs - this.lastValidMotorPwmAt > SUBSYSTEM_STALE_MS;
            const isEscRpmStale = this.lastEscRpmAt !== null && nowMs - this.lastEscRpmAt > SUBSYSTEM_STALE_MS;
            const effectivePayload = this._evaluatePayloadState(nowMs, wsOpen, isStale);
            const payloadOnline = effectivePayload.sensorConnected && effectivePayload.sensorValid;
            const hasHeartbeat =
                this.lastHeartbeatAt !== null && nowMs - this.lastHeartbeatAt <= SUBSYSTEM_STALE_MS && (s.flightMode !== null || s.armed !== null);

            const wsStatusLabel = wsOpen ? 'OPEN' : 'CLOSED';
            const socketStatusLabel = this.socketStatusLabel || (this.backendConnected ? 'CONNECTED' : 'DISCONNECTED');

            let effectiveConn = this.connectionState;
            if (!this._getResolvedSocketUrl()) effectiveConn = 'disconnected';
            else if (isStale && effectiveConn === 'connected_valid') effectiveConn = 'stale';

            const deviceConnectionStatus = !wsOpen
                ? 'Disconnected'
                : isStale
                    ? 'Stale'
                    : effectiveConn === 'connected_valid'
                        ? 'Connected'
                        : 'Waiting for Telemetry';

            const stage = s.stageIndex !== null && STAGES[s.stageIndex] ? STAGES[s.stageIndex] : null;
            const home = this.getHomeCoords();
            const isLiveGps = s.lat !== null && s.lng !== null && s.gpsFix !== 'No Fix' && !isStale && !isGpsStale && effectiveConn === 'connected_valid';
            const distToTargetM =
                isLiveGps && s.target
                    ? Math.round(haversineMeters(s.lat, s.lng, s.target.lat, s.target.lng))
                    : null;
            const distToHomeM =
                isLiveGps && home
                    ? Math.round(haversineMeters(s.lat, s.lng, home.lat, home.lng))
                    : null;
            const geofence = this._evaluateGeofenceStatus(isLiveGps, s.lat, s.lng, home, this.settings.geofenceRadiusM);
            const gpsQuality = evaluateGpsQuality({
                wsOpen,
                isStale,
                isGpsStale,
                hasGpsData: this.lastGpsAt !== null,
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

            const cfgCells = this.settings.batteryCellCount;
            const hasPerCellVerified = Array.isArray(s.validCellsMv) && s.validCellsMv.length >= 2 && s.packVerified;
            const effectiveCells = cfgCells || s.verifiedCellCount || (hasPerCellVerified ? s.validCellsMv.length : null);
            let effectiveVoltageStatus = isStale ? 'unavailable' : s.voltageStatus;
            let voltageValidationMsg = !isStale ? s.voltageValidationReason : null;
            if (!isStale && s.voltage !== null && (effectiveVoltageStatus === 'valid' || effectiveVoltageStatus === 'unverified')) {
                if (cfgCells && (s.voltage < cfgCells * MIN_CELL_VOLTS || s.voltage > cfgCells * MAX_CELL_VOLTS)) {
                    effectiveVoltageStatus = 'invalid';
                    voltageValidationMsg = `Reading ${s.voltage.toFixed(2)} V outside configured ${cfgCells}S pack (${(cfgCells * MIN_CELL_VOLTS).toFixed(1)}-${(cfgCells * MAX_CELL_VOLTS).toFixed(1)} V)`;
                } else if (!cfgCells && !hasPerCellVerified) {
                    effectiveVoltageStatus = 'unverified';
                    voltageValidationMsg = voltageValidationMsg || `Battery State Unverified: ${s.voltage.toFixed(2)} V reported without confirmed cell count or per-cell voltages`;
                } else if (typeof s.batteryPct === 'number' && effectiveCells) {
                    const perCellV = s.voltage / effectiveCells;
                    if ((s.batteryPct >= 85 && perCellV < 3.72) || (s.batteryPct <= 15 && perCellV > 4.05)) {
                        effectiveVoltageStatus = 'unverified';
                        voltageValidationMsg = `Battery State Unverified: ${s.voltage.toFixed(2)} V (${perCellV.toFixed(2)} V/cell for ${effectiveCells}S) conflicts with ${s.batteryPct}%`;
                    } else if (cfgCells) {
                        effectiveVoltageStatus = 'valid';
                        voltageValidationMsg = null;
                    }
                } else if (cfgCells) {
                    effectiveVoltageStatus = 'valid';
                    voltageValidationMsg = null;
                }
            }
            const hasValidVolt = !isStale && s.voltage !== null && effectiveVoltageStatus === 'valid';
            const isUnverifiedVolt = !isStale && s.voltage !== null && effectiveVoltageStatus === 'unverified';
            const isInvalidVolt = !isStale && effectiveVoltageStatus === 'invalid';
            const batteryReady = hasValidVolt;
            const autonomousReady = Boolean(hasHeartbeat && gpsQuality.autonomousReady && batteryReady);
            const backendHost = parseHostFromUrl(this._getResolvedSocketUrl() || this._getResolvedApiUrl()) || 'Not Configured';
            const rcLink = evaluateRcLinkState({
                wsOpen,
                isStale,
                isRcStale,
                isRssiStale,
                hasRcFrame: this.lastRcAt !== null || s.rcChannelCount !== null || s.rcChannels !== null,
                rcInputValid: s.rcInputValid,
                rcInputLost: s.rcInputLost,
                rcChannelCount: s.rcChannelCount,
                rcValidChannelCount: s.rcValidChannelCount,
                rssiDbm: s.rssiDbm
            });
            const escMotors = evaluateEscMotorsState({
                wsOpen,
                isStale,
                isServoStale,
                isEscRpmStale,
                motorOutputsUs: s.motorOutputsUs,
                hasValidMotorPwm: s.motorOutputsValid,
                rpm: s.rpm
            });

            return {
                settings: { ...this.settings },
                mode: 'cloud',
                backendConnected: this.backendConnected,
                backendHost,
                socketStatusLabel,
                deviceConnectionStatus,
                databaseStatus: { ...this.databaseStatus },
                esp32Ip: wsOpen ? `${this.settings.droneId} (${deviceConnectionStatus})` : backendHost,
                wsStatusLabel,
                connectionState: effectiveConn,
                telemetryValid: this.telemetryValid && !isStale && wsOpen,
                hasHeartbeat,
                isStale,
                isGpsStale,
                isLiveGps,
                gpsQuality,
                flightStageLabel,
                lastPacketAt: this.lastPacketAt,
                lastPacketTimeStr: this.lastPacketAt ? formatTime(new Date(this.lastPacketAt)) : 'N/A',
                battVoltTimeStr: this.lastBattVoltAt ? formatTime(new Date(this.lastBattVoltAt)) : 'N/A',
                battPctTimeStr: this.lastBattPctAt ? formatTime(new Date(this.lastBattPctAt)) : 'N/A',
                globalPosTimeStr: this.lastGlobalPosAt ? formatTime(new Date(this.lastGlobalPosAt)) : 'N/A',
                vfrHudTimeStr: this.lastVfrHudAt ? formatTime(new Date(this.lastVfrHudAt)) : 'N/A',
                gpsTimeStr: this.lastGpsAt ? formatTime(new Date(this.lastGpsAt)) : 'N/A',
                baroTimeStr: this.lastBaroAt ? formatTime(new Date(this.lastBaroAt)) : 'N/A',
                lastBattVoltAt: this.lastBattVoltAt,
                lastBattPctAt: this.lastBattPctAt,
                lastGpsAt: this.lastGpsAt,
                packetCount: this.packetCount,
                lastRawPacket: this.lastRawPacket,
                source: s.source,
                timestampMs: s.timestampMs,
                wifiRssiDbm: s.wifiRssiDbm,
                connectionError: this.connectionError,
                commandAck: this.commandAck,
                stageIndex: hasHeartbeat ? (s.armed === false ? 0 : s.stageIndex) : null,
                stage,
                flightMode: hasHeartbeat ? s.flightMode || 'N/A' : 'N/A',
                armed: hasHeartbeat ? s.armed : null,
                lat: isLiveGps ? s.lat : null,
                lng: isLiveGps ? s.lng : null,
                lastKnownCoord: s.lastKnownCoord ? [...s.lastKnownCoord] : null,
                lastKnownCoordAt: s.lastKnownCoordAtMs ? formatTime(new Date(s.lastKnownCoordAtMs)) : s.lastKnownCoordAt,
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
                    globalPosTimeStr: this.lastGlobalPosAt ? formatTime(new Date(this.lastGlobalPosAt)) : 'N/A',
                    globalPosAtMs: this.lastGlobalPosAt,
                    gpsRawMsl: !isStale && !isGpsStale ? s.gpsRawAltMsl : null,
                    gpsTimeStr: this.lastGpsAt ? formatTime(new Date(this.lastGpsAt)) : 'N/A',
                    gpsAtMs: this.lastGpsAt,
                    vfrHudMsl: !isStale ? s.vfrHudAltMsl : null,
                    vfrHudTimeStr: this.lastVfrHudAt ? formatTime(new Date(this.lastVfrHudAt)) : 'N/A',
                    vfrHudAtMs: this.lastVfrHudAt,
                    baroMsl: !isStale ? s.baroAlt : null,
                    baroTimeStr: this.lastBaroAt ? formatTime(new Date(this.lastBaroAt)) : 'N/A',
                    baroAtMs: this.lastBaroAt
                },
                gpsVelMs: !isStale && !isGpsStale ? s.gpsVelMs : null,
                verticalSpeed: !isStale ? s.verticalSpeed : null,
                groundSpeed: !isStale ? s.groundSpeed : null,
                groundSpeedKmh: !isStale && s.groundSpeed !== null ? +(s.groundSpeed * 3.6).toFixed(1) : null,
                batteryPct: !isStale ? s.batteryPct : null,
                batteryPctSource: !isStale ? s.batteryPctSource : 'N/A',
                voltage: hasValidVolt || isUnverifiedVolt ? s.voltage : null,
                voltageStatus: effectiveVoltageStatus,
                voltageRawRejected: !isStale ? (effectiveVoltageStatus === 'invalid' && s.voltageRawRejected === null ? s.voltage : s.voltageRawRejected) : null,
                voltageValidationReason: voltageValidationMsg,
                verifiedCellCount: !isStale ? (effectiveCells ?? null) : (cfgCells ?? null),
                packConfigured: Boolean(s.packConfigured || cfgCells),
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
                home,
                target: s.target ? { ...s.target } : null,
                waypoints: [...s.waypoints],
                distToTargetKm: distToTargetM !== null ? +(distToTargetM / 1000).toFixed(2) : null,
                distToHomeM,
                distToHomeKm: distToHomeM !== null ? +(distToHomeM / 1000).toFixed(2) : null,
                geofence,
                trail: [...s.trail],
                altHistory: [...s.altHistory],
                speedHistory: [...s.speedHistory],
                voltageHistory: [...s.voltageHistory],
                stageTimestamps: { ...s.stageTimestamps },
                stageTimestampsMs: { ...s.stageTimestampsMs },
                stageCompletedTimestamps: { ...s.stageCompletedTimestamps },
                stageCompletedTimestampsMs: { ...s.stageCompletedTimestampsMs },
                logs: [...s.logs],
                alerts: [...s.alerts],
                unreadAlerts: s.alerts.filter((a) => !a.read && !a.resolved).length,
                markAllAlertsInFlight: Boolean(this._markAllAlertsInFlight),
                markReadInFlightIds: [...this._markReadInFlightIds],
                activeRefreshIntervalMs: this.refreshTimer ? (this._activeRefreshIntervalMs || this.settings.refreshMs) : null,
                health: {
                    connection: {
                        status: effectiveConn,
                        backendConnected: this.backendConnected,
                        socketStatusLabel,
                        wsOpen,
                        wsStatusLabel,
                        wifiRssiDbm: s.wifiRssiDbm,
                        packetCount: this.packetCount
                    },
                    telemetry: {
                        heartbeatFresh: hasHeartbeat,
                        batteryReady,
                        batteryVoltageStatus: effectiveVoltageStatus,
                        gpsModuleConnected: gpsQuality.moduleStatus,
                        gpsPositionQuality: gpsQuality.qualityLabel,
                        gpsFreshness: gpsQuality.freshness,
                        rcStatus: rcLink.status,
                        rcRssiStatus: rcLink.rssiStatus,
                        escStatus: escMotors.status,
                        motorPwmStatus: escMotors.motorPwmStatus,
                        escRpmStatus: escMotors.escRpmStatus,
                        autonomousReady
                    }
                },
                operatorAuthenticated: this.operatorAuthenticated,
                operatorAuthRequired: this.operatorAuthRequired,
                operatorSessionExpiresAt: this.operatorSessionExpiresAt,
                missions: this.missions.map((m) => ({ ...m })),
                activeMissionId: this.activeMissionId,
                activeMission: this._getActiveMission(),
                flightHistory: [...this.flightHistory],
                medicineRequestPendingCount: this.medicineRequestPendingCount,
                medicineRequestVersion: this.medicineRequestVersion,
                deliveryVersion: this.deliveryVersion,
                availableDevices: this.availableDevices.map((d) => ({ ...d })),
                allowedDeviceIds: [...this.allowedDeviceIds],
                camera: {
                    localStreamUrl: this.getLocalCameraStreamUrl()
                },
                hardwareComponents: this._buildHardwareComponents(nowMs, isStale, isGpsStale, gpsQuality, {
                    effectiveVoltageStatus,
                    batteryValidationMsg: voltageValidationMsg,
                    hasValidVolt,
                    isInvalidVolt,
                    isUnverifiedVolt
                })
            };
        }
    }

    global.MedicopterTelemetryService = TelemetryService;
})(window);
