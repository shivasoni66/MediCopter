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
    const MIN_CELL_VOLTS = 3.0;
    const MAX_CELL_VOLTS = 4.4;
    const MIN_MULTICELL_PLAUSIBLE_BATT_V = 6.0;
    const MIN_PLAUSIBLE_BATT_V = MIN_MULTICELL_PLAUSIBLE_BATT_V;
    const MAX_PLAUSIBLE_BATT_V = 60.0;
    const COMPASS_16 = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW'];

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
        droneName: 'MEDICOPTER',
        droneId: 'MEDICOPTER-01',
        apiBaseUrl: '',
        socketUrl: '',
        wsEndpoint: '',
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

    function evaluateBatteryVoltage({ parsedCells, scalarRawV, rawVoltageValid, configuredCellCount, rawSource }) {
        const validCfgCells =
            Number.isInteger(configuredCellCount) && configuredCellCount >= 1 && configuredCellCount <= 12
                ? configuredCellCount
                : null;
        const hasCellArray = parsedCells.cellSumV !== null && parsedCells.validCellsMv.length > 0;
        const verifiedCellCount =
            validCfgCells || (parsedCells.validCellsMv.length >= 2 && parsedCells.allCellsPlausible ? parsedCells.validCellsMv.length : null);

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
        let reason = null;
        if (candidateV !== null) {
            if (rawVoltageValid === false) {
                reason = `Bridge flagged voltage reading (${candidateV.toFixed(2)} V) implausible`;
            } else {
                const check = isPlausibleCandidate(candidateV, selectedFromCells);
                isValidVoltage = check.ok;
                reason = check.reason;
            }
        }

        return {
            candidateV,
            candidateVSource,
            isValidVoltage,
            isImplausibleLowVoltage: candidateV !== null && !isValidVoltage && candidateV > 0 && candidateV <= MAX_PLAUSIBLE_BATT_V,
            verifiedCellCount,
            packConfigured: Boolean(validCfgCells),
            voltageValidationReason: reason
        };
    }

    function evaluateGpsQuality({ wsOpen, isStale, hasGpsData, isLiveGps, gpsFix, satellites, hdop }) {
        const moduleStatus = !wsOpen
            ? 'Disconnected'
            : !hasGpsData
            ? 'Waiting for Data'
            : isStale
            ? 'Stale'
            : 'Connected';

        const freshness = !wsOpen ? 'Offline' : isStale ? 'Stale' : hasGpsData ? 'Fresh' : 'Waiting';
        const fixAcquired = isLiveGps && gpsFix !== 'No Fix';

        if (!wsOpen || isStale || !fixAcquired) {
            return {
                moduleStatus,
                fixStatus: isStale ? 'Stale' : !wsOpen ? 'No Fix' : gpsFix || 'No Fix',
                qualityLevel: 'unavailable',
                qualityLabel: !fixAcquired && hasGpsData ? 'No Valid Fix' : 'Unavailable',
                freshness,
                autonomousReady: false,
                warning: !wsOpen
                    ? 'Hardware disconnected'
                    : isStale
                    ? 'GPS telemetry stale (>3.5s)'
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
                warning: `Poor GPS position quality (${satellites ?? 'N/A'} sats${typeof hdop === 'number' ? `, HDOP ${hdop.toFixed(2)}` : ''}) — autonomous flight not ready`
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
                warning: `Marginal GPS precision (${satellites} sats${typeof hdop === 'number' ? `, HDOP ${hdop.toFixed(2)}` : ''}) — recommend >=8 sats & HDOP <=1.5`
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
        } catch (_) {}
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
        } catch (_) {}
    }

    function sanitizeSettings(raw) {
        const merged = { ...DEFAULT_SETTINGS, ...(raw || {}) };
        const hLat = validFiniteNumber(merged.homeLat === '' || merged.homeLat === null ? null : Number(merged.homeLat), -90, 90);
        const hLng = validFiniteNumber(merged.homeLng === '' || merged.homeLng === null ? null : Number(merged.homeLng), -180, 180);
        const geoR = validFiniteNumber(merged.geofenceRadiusM === '' || merged.geofenceRadiusM === null ? null : Number(merged.geofenceRadiusM), 10, 50000);
        const apiBaseUrl = String(merged.apiBaseUrl || '').trim().replace(/\/+$/, '');
        const socketUrl = String(merged.socketUrl || merged.wsEndpoint || '').trim().replace(/\/+$/, '');
        const rawBattCells = merged.batteryCellCount === '' || merged.batteryCellCount === null || merged.batteryCellCount === undefined
            ? null
            : Math.round(Number(merged.batteryCellCount));
        const batteryCellCount = rawBattCells !== null && Number.isInteger(rawBattCells) && rawBattCells >= 1 && rawBattCells <= 12
            ? rawBattCells
            : null;
        return {
            droneName: String(merged.droneName || 'MEDICOPTER').trim() || 'MEDICOPTER',
            droneId: String(merged.droneId || 'MEDICOPTER-01').trim() || 'MEDICOPTER-01',
            apiBaseUrl,
            socketUrl,
            wsEndpoint: socketUrl || apiBaseUrl,
            homeName: String(merged.homeName || '').trim(),
            homeLat: hLat !== null && hLng !== null ? hLat : null,
            homeLng: hLat !== null && hLng !== null ? hLng : null,
            geofenceRadiusM: geoR,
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
            const savedSettings = safeStorageGet(SETTINGS_KEY, {});
            this.settings = sanitizeSettings({ ...savedSettings, ...(options.settings || {}) });
            this._socketFactory = options.socketFactory || (typeof global.io === 'function' ? global.io : null);
            this._fetch = options.fetch || (typeof global.fetch === 'function' ? global.fetch.bind(global) : null);

            this.listeners = new Set();
            this.staleTimer = null;
            this.socket = null;
            this.connectTimeout = null;
            this.ws = null; // compatibility handle representing active transport state

            this.backendConnected = false;
            this.socketStatusLabel = 'DISCONNECTED';
            this.deviceWsOpen = false;
            this.connectionState = this._getResolvedSocketUrl() ? 'connecting' : 'disconnected';
            this.databaseStatus = { configured: false, connected: false, status: 'unconfigured', error: null };

            const savedOpSession = safeSessionGet(OPERATOR_SESSION_KEY, null);
            this._operatorToken = options.operatorToken || (savedOpSession && savedOpSession.token) || '';
            this.operatorSessionExpiresAt = (savedOpSession && savedOpSession.expiresAt) || null;
            this.operatorAuthenticated = Boolean(this._operatorToken);
            this.operatorAuthRequired = false;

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
            this.lastBattVoltAt = null;
            this.lastBattPctAt = null;
            this.lastGlobalPosAt = null;
            this.lastVfrHudAt = null;
            this.lastBaroAt = null;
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
                ? { lat: activeMission.lat, lng: activeMission.lng, name: activeMission.destinationName }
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
                target,
                waypoints: this._buildMissionWaypoints(home, target),
                stageTimestamps: {},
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
            const target = this.state.target || (active ? { lat: active.lat, lng: active.lng, name: active.destinationName } : null);
            this.state.target = target;
            this.state.waypoints = this._buildMissionWaypoints(home, target);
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
            return {
                home: this.getHomeCoords(),
                target: this.state.target ? { ...this.state.target } : null,
                geofenceRadiusM: this.settings.geofenceRadiusM,
                waypoints: [...this.state.waypoints]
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
            this.state.logs.unshift({
                time: formatTime(new Date()),
                stage: stageLabel,
                message
            });
            if (this.state.logs.length > 100) this.state.logs.pop();
        }

        _raiseConditionAlert(condKey, level, title, message, relatedHardware = 'Flight System') {
            if (condKey && this.state.activeAlertKeys[condKey]) return;
            const alertObj = {
                id: `LOCAL-${this._alertSeq++}`,
                condKey: condKey || null,
                time: formatTime(new Date()),
                level,
                title,
                message,
                relatedHardware,
                relatedMission: this.activeMissionId || 'None',
                resolved: false,
                resolvedAt: null,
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
                a.resolved = true;
                a.resolvedAt = formatTime(new Date());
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
            const a = this.state.alerts.find((item) => String(item.id) === String(id));
            if (a) {
                a.read = true;
                this._emit();
            }
            if (!String(id).startsWith('LOCAL-')) {
                const res = await this._apiRequest(`/api/alerts/${encodeURIComponent(id)}/read`, {
                    method: 'PATCH'
                });
                if (res.ok && res.data && res.data.alert) {
                    this._upsertRemoteAlert(res.data.alert);
                    this._emit();
                }
            }
        }

        markAllAlertsRead() {
            const unreadRemote = this.state.alerts.filter((a) => !a.read && !String(a.id).startsWith('LOCAL-'));
            this.state.alerts.forEach((a) => { a.read = true; });
            this._emit();
            unreadRemote.forEach((a) => {
                this._apiRequest(`/api/alerts/${encodeURIComponent(a.id)}/read`, { method: 'PATCH' }).catch(() => {});
            });
        }

        clearLogs() {
            this.state.logs = [];
            this._emit();
        }

        // Settings Management (Backend API + Socket.IO + Operator Home Config)
        saveSettings(partial) {
            const prevSocket = this._getResolvedSocketUrl();
            const prevApi = this._getResolvedApiUrl();
            const prevDroneId = this.settings.droneId;

            this.settings = sanitizeSettings({ ...this.settings, ...partial });
            safeStorageSet(SETTINGS_KEY, this.settings);
            this._refreshRouteWaypoints();

            const nextSocket = this._getResolvedSocketUrl();
            const nextApi = this._getResolvedApiUrl();
            if (nextSocket !== prevSocket || nextApi !== prevApi || this.settings.droneId !== prevDroneId) {
                this.reconnect(nextSocket);
            } else {
                this._emit();
            }
        }

        resetSettings() {
            this.settings = sanitizeSettings(DEFAULT_SETTINGS);
            safeStorageSet(SETTINGS_KEY, this.settings);
            this._refreshRouteWaypoints();
            this.reconnect('');
        }

        _getOperatorAuthToken() {
            return String(this._operatorToken || '').trim();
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
                safeSessionSet(OPERATOR_SESSION_KEY, {
                    token: data.sessionToken,
                    expiresAt: data.expiresAt || null
                });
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
            this._operatorToken = '';
            this.operatorSessionExpiresAt = null;
            this.operatorAuthenticated = false;
            this.operatorAuthRequired = Boolean(this._getResolvedApiUrl());
            safeSessionSet(OPERATOR_SESSION_KEY, null);
            this._stopBackendConnection();
            this.backendConnected = false;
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
            const res = await this._fetch(`${apiUrl}${path}`, {
                ...options,
                headers
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok) {
                if (res.status === 401) {
                    this.operatorAuthenticated = false;
                    this.operatorAuthRequired = true;
                    this.connectionError = data.error || 'Operator authentication required — sign in under Settings.';
                    if (data.code === 'OPERATOR_SESSION_EXPIRED' || data.code === 'OPERATOR_AUTH_INVALID') {
                        this._operatorToken = '';
                        this.operatorSessionExpiresAt = null;
                        safeSessionSet(OPERATOR_SESSION_KEY, null);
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

        async _hydrateFromBackendRest() {
            const apiUrl = this._getResolvedApiUrl();
            if (!apiUrl || !this._fetch) return;
            const droneId = encodeURIComponent(this.settings.droneId || 'MEDICOPTER-01');

            const [healthRes, authRes, devRes, latestRes, misRes, fltRes, altRes] = await Promise.allSettled([
                this._apiRequest('/api/health'),
                this._apiRequest('/api/auth/status'),
                this._apiRequest(`/api/devices/${droneId}/status`),
                this._apiRequest(`/api/telemetry/latest?deviceId=${droneId}`),
                this._apiRequest(`/api/missions?deviceId=${droneId}`),
                this._apiRequest(`/api/flights?deviceId=${droneId}`),
                this._apiRequest(`/api/alerts?deviceId=${droneId}`)
            ]);

            if (healthRes.status === 'fulfilled' && healthRes.value.ok && healthRes.value.data.database) {
                this.databaseStatus = healthRes.value.data.database;
            }
            if (authRes.status === 'fulfilled' && authRes.value.ok && authRes.value.data) {
                if (authRes.value.data.authConfigured && !authRes.value.data.authenticated) {
                    this.operatorAuthenticated = false;
                    this.operatorAuthRequired = true;
                } else if (authRes.value.data.authenticated) {
                    this.operatorAuthenticated = true;
                    this.operatorAuthRequired = false;
                }
            }
            if (devRes.status === 'fulfilled' && devRes.value.ok && devRes.value.data.device) {
                this._applyDeviceStatus(devRes.value.data.device, false);
            }
            if (latestRes.status === 'fulfilled' && latestRes.value.ok && latestRes.value.data.telemetry) {
                const t = latestRes.value.data.telemetry;
                if (t.lastPacketAt !== null || this.deviceWsOpen) {
                    this.applyBackendSnapshot(t, false);
                }
            }
            if (misRes.status === 'fulfilled' && misRes.value.ok && Array.isArray(misRes.value.data.missions)) {
                this.missions = misRes.value.data.missions;
                if (this.missions.length > 0 && !this.missions.some((m) => m.id === this.activeMissionId)) {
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
            }
            this._emit();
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

        _upsertMission(mission) {
            if (!mission || !mission.id) return;
            const idx = this.missions.findIndex((m) => m.id === mission.id);
            if (idx >= 0) this.missions[idx] = mission;
            else this.missions.unshift(mission);
            if (mission.id === this.activeMissionId) {
                this.state.target = { lat: mission.lat, lng: mission.lng, name: mission.destinationName };
                this._refreshRouteWaypoints();
            }
        }

        _removeMission(missionId) {
            this.missions = this.missions.filter((m) => m.id !== missionId);
            if (this.activeMissionId === missionId) {
                const next = this.missions.find((m) => m.status !== 'Cancelled');
                this.activeMissionId = next ? next.id : null;
                this.state.target = next ? { lat: next.lat, lng: next.lng, name: next.destinationName } : null;
                this._refreshRouteWaypoints();
            }
        }

        selectMission(id) {
            const m = this.missions.find((item) => item.id === id);
            if (!m) return false;
            this.activeMissionId = m.id;
            this.state.target = { lat: m.lat, lng: m.lng, name: m.destinationName };
            this._refreshRouteWaypoints();
            this._addLog('Config', `Selected mission ${m.id} (${m.destinationName}).`);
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
                name: String(name || '').trim() || `Operator Pin (${cleanLat.toFixed(4)}, ${cleanLng.toFixed(4)})`
            };
            this.state.target = target;
            const active = this._getActiveMission();
            if (active && (active.status === 'Saved Config' || active.status === 'Pending') && !this._getResolvedApiUrl()) {
                active.destinationName = target.name;
                active.lat = target.lat;
                active.lng = target.lng;
                active.waypoints = this._buildMissionWaypoints(this.getHomeCoords(), target);
                safeStorageSet(MISSIONS_KEY, this.missions);
            }
            this._refreshRouteWaypoints();
            this._addLog('Config', `Operator delivery target set -> ${target.name}.`);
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
            this._startStaleMonitor();
            this._startBackendConnection();
            this._emit();
        }

        stop() {
            this._stopBackendConnection();
            if (this.staleTimer) {
                clearInterval(this.staleTimer);
                this.staleTimer = null;
            }
        }

        reconnect(endpointUrl) {
            if (endpointUrl !== undefined && endpointUrl !== null) {
                const clean = String(endpointUrl).trim().replace(/\/+$/, '');
                this.settings.socketUrl = clean;
                this.settings.wsEndpoint = clean || this.settings.apiBaseUrl;
                safeStorageSet(SETTINGS_KEY, this.settings);
            }
            this._stopBackendConnection();
            this.backendConnected = false;
            this.socketStatusLabel = 'DISCONNECTED';
            this.deviceWsOpen = false;
            this.connectionError = null;
            this.commandAck = null;
            this.telemetryValid = false;
            this.lastPacketAt = null;
            this.lastHeartbeatAt = null;
            this.lastGpsAt = null;
            this.lastRcAt = null;
            this.lastBattVoltAt = null;
            this.lastBattPctAt = null;
            this.lastGlobalPosAt = null;
            this.lastVfrHudAt = null;
            this.lastBaroAt = null;
            this.packetCount = 0;
            this.lastRawPacket = null;
            this._initTelemetryState();
            this.start();
        }

        _stopBackendConnection() {
            if (this.connectTimeout) {
                clearTimeout(this.connectTimeout);
                this.connectTimeout = null;
            }
            if (this.socket) {
                try {
                    if (typeof this.socket.removeAllListeners === 'function') this.socket.removeAllListeners();
                    else if (typeof this.socket.off === 'function') this.socket.off();
                    if (typeof this.socket.disconnect === 'function') this.socket.disconnect();
                    else if (typeof this.socket.close === 'function') this.socket.close();
                } catch (_) {}
                this.socket = null;
            }
            this.ws = null;
        }

        _checkStaleNow(nowMs = Date.now()) {
            if (this.lastPacketAt !== null && nowMs - this.lastPacketAt > STALE_THRESHOLD_MS) {
                const changed = this.connectionState === 'connected_valid' || this.telemetryValid;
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
                    return true;
                }
                return changed;
            }
            return false;
        }

        _startStaleMonitor() {
            if (this.staleTimer) return;
            this.staleTimer = setInterval(() => {
                if (this._checkStaleNow(Date.now())) {
                    this._emit();
                }
            }, 1000);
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

            if (socketTarget && this._socketFactory) {
                return new Promise((resolve) => {
                    let settled = false;
                    let testSock = null;
                    const done = (result) => {
                        if (settled) return;
                        settled = true;
                        clearTimeout(timer);
                        try {
                            if (testSock) testSock.disconnect();
                        } catch (_) {}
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
                        testSock = this._socketFactory(socketTarget, {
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

            return { ok: Boolean(healthSummary), message: healthSummary || 'Socket.IO client unavailable.' };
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
                this._hydrateFromBackendRest().catch(() => {});
            }

            if (!this._socketFactory) {
                this.socketStatusLabel = 'DISCONNECTED';
                this.connectionState = 'disconnected';
                this.connectionError = 'Socket.IO client library not loaded.';
                this._emit();
                return;
            }

            try {
                const opToken = this._getOperatorAuthToken();
                const sock = this._socketFactory(socketUrl, {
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

                sock.on('connect', () => {
                    this.backendConnected = true;
                    this.socketStatusLabel = 'CONNECTED';
                    this.connectionError = null;
                    if (opToken) {
                        this.operatorAuthenticated = true;
                        this.operatorAuthRequired = false;
                    }
                    this._addLog('Backend', `Connected to Socket.IO (${socketUrl}).`);
                    sock.emit('device:request_status', { deviceId: this.settings.droneId });
                    this._hydrateFromBackendRest().catch(() => {});
                    this._emit();
                });

                sock.on('disconnect', (reason) => {
                    this.backendConnected = false;
                    this.socketStatusLabel = 'DISCONNECTED';
                    this.deviceWsOpen = false;
                    this.telemetryValid = false;
                    this.connectionState = 'disconnected';
                    this.connectionError = `Backend disconnected (${reason || 'network'}). Auto-reconnecting...`;
                    this._addLog('Backend', `Socket.IO disconnected (${reason || 'unknown'}).`);
                    this._emit();
                });

                sock.on('connect_error', (err) => {
                    const msg = (err && err.message) || 'Unreachable';
                    const isAuthErr = /unauthorized|operator.*auth|session.*expired|invalid operator|device_token/i.test(msg);
                    this.backendConnected = false;
                    this.socketStatusLabel = 'DISCONNECTED';
                    if (!this.deviceWsOpen) this.connectionState = 'disconnected';
                    this.telemetryValid = false;
                    if (isAuthErr) {
                        this.operatorAuthRequired = true;
                        this.operatorAuthenticated = false;
                        if (!this._getOperatorAuthToken() || /expired|invalid/i.test(msg)) {
                            this._operatorToken = '';
                            this.operatorSessionExpiresAt = null;
                            safeSessionSet(OPERATOR_SESSION_KEY, null);
                            if (sock && sock.io && typeof sock.io.reconnection === 'function') {
                                sock.io.reconnection(false);
                            }
                        }
                        this.connectionError = 'Operator authentication required — sign in under Settings with OPERATOR_TOKEN.';
                    } else {
                        this.connectionError = `Backend connection error: ${msg}`;
                    }
                    this._emit();
                });

                sock.on('device:status', (statusPayload) => {
                    this._applyDeviceStatus(statusPayload, true);
                });

                sock.on('telemetry:update', (telemetryPayload) => {
                    this.applyBackendSnapshot(telemetryPayload, true);
                });

                sock.on('telemetry:stale', (stalePayload) => {
                    if (stalePayload && stalePayload.deviceId && stalePayload.deviceId !== this.settings.droneId) return;
                    this.connectionState = 'stale';
                    this.telemetryValid = false;
                    this._emit();
                });

                sock.on('mission:update', (evt) => {
                    if (!evt || !evt.mission) return;
                    if (evt.action === 'deleted') this._removeMission(evt.mission.id);
                    else this._upsertMission(evt.mission);
                    this._emit();
                });

                sock.on('flight:completed', (evt) => {
                    const flight = evt && evt.flight ? evt.flight : evt;
                    if (!flight || !flight.flightId) return;
                    if (!this.flightHistory.some((f) => f.flightId === flight.flightId)) {
                        this.flightHistory.unshift(flight);
                        if (this.flightHistory.length > 100) this.flightHistory.pop();
                    }
                    this._addLog('Flight', `Confirmed flight ${flight.flightId} archived (${flight.durationSec}s).`);
                    this._emit();
                });

                sock.on('alert:new', (evt) => {
                    const alert = evt && evt.alert ? evt.alert : evt;
                    this._upsertRemoteAlert(alert);
                    this._emit();
                });

                sock.on('alert:resolved', (evt) => {
                    const alert = evt && evt.alert ? evt.alert : evt;
                    this._upsertRemoteAlert(alert);
                    this._emit();
                });

                sock.on('command:ack', (ack) => {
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

        _anchorServerTimestamp(ageMs, rawTimestampMs, serverTimeMs, nowLocalMs, serverReportedStale = null) {
            if (typeof ageMs === 'number' && Number.isFinite(ageMs)) {
                return nowLocalMs - Math.max(0, ageMs);
            }
            if (typeof serverTimeMs === 'number' && Number.isFinite(serverTimeMs) && typeof rawTimestampMs === 'number' && Number.isFinite(rawTimestampMs)) {
                return nowLocalMs - Math.max(0, serverTimeMs - rawTimestampMs);
            }
            // Fallback for older server snapshots lacking serverTimeMs/packetAgeMs: avoid PC clock skew false-stales
            if (serverReportedStale === true) {
                return nowLocalMs - (STALE_THRESHOLD_MS + 100);
            }
            if (serverReportedStale === false && typeof rawTimestampMs === 'number' && Number.isFinite(rawTimestampMs)) {
                return nowLocalMs;
            }
            if (typeof rawTimestampMs === 'number' && Number.isFinite(rawTimestampMs)) {
                return rawTimestampMs;
            }
            return null;
        }

        _applyDeviceStatus(dev, shouldEmit = true) {
            if (!dev || (dev.deviceId && this.settings.droneId && dev.deviceId !== this.settings.droneId)) return;
            const nowLocalMs = Date.now();
            this.deviceWsOpen = Boolean(dev.wsConnected);
            this.connectionState = dev.connectionState || (this.deviceWsOpen ? 'ws_connected_no_telemetry' : 'disconnected');
            this.telemetryValid = Boolean(dev.telemetryValid && !dev.stale && this.deviceWsOpen);
            if (typeof dev.packetCount === 'number') this.packetCount = dev.packetCount;

            const rawPktMs = typeof dev.lastTelemetryMs === 'number'
                ? dev.lastTelemetryMs
                : (dev.lastTelemetryAt ? Date.parse(dev.lastTelemetryAt) : null);
            const anchoredPkt = this._anchorServerTimestamp(
                dev.packetAgeMs,
                rawPktMs,
                dev.serverTimeMs,
                nowLocalMs,
                typeof dev.stale === 'boolean' ? dev.stale : null
            );
            if (anchoredPkt !== null) this.lastPacketAt = anchoredPkt;

            const rawHbMs = typeof dev.lastHeartbeatMs === 'number'
                ? dev.lastHeartbeatMs
                : (dev.lastHeartbeatAt ? Date.parse(dev.lastHeartbeatAt) : null);
            const anchoredHb = this._anchorServerTimestamp(
                dev.heartbeatAgeMs,
                rawHbMs,
                dev.serverTimeMs,
                nowLocalMs,
                typeof dev.stale === 'boolean' ? dev.stale : null
            );
            if (anchoredHb !== null) this.lastHeartbeatAt = anchoredHb;

            if (typeof dev.wifiRssiDbm === 'number') this.state.wifiRssiDbm = dev.wifiRssiDbm;
            if (dev.source) this.state.source = dev.source;
            if (this.deviceWsOpen) this._resolveConnectionConnectingAlerts();
            if (this.telemetryValid && !dev.stale) this._resolveConditionAlert('telemetry_stale');
            if (shouldEmit) this._emit();
        }

        applyBackendSnapshot(snapIn, shouldEmit = true) {
            if (!snapIn || typeof snapIn !== 'object') return false;
            if (snapIn.deviceId && this.settings.droneId && snapIn.deviceId !== this.settings.droneId) return false;

            const nowLocalMs = Date.now();
            const s = this.state;
            this.deviceWsOpen = Boolean(
                snapIn.wsStatusLabel === 'OPEN' ||
                (snapIn.health && snapIn.health.connection && snapIn.health.connection.wsOpen)
            );
            this.connectionState = snapIn.connectionState || 'connected_valid';
            this.telemetryValid = Boolean(snapIn.telemetryValid);
            this.packetCount = typeof snapIn.packetCount === 'number' ? snapIn.packetCount : this.packetCount + 1;
            this.lastRawPacket = snapIn;

            const anchoredPkt = this._anchorServerTimestamp(
                snapIn.packetAgeMs,
                typeof snapIn.lastPacketAt === 'number' ? snapIn.lastPacketAt : null,
                snapIn.serverTimeMs,
                nowLocalMs,
                typeof snapIn.isStale === 'boolean' ? snapIn.isStale : null
            );
            this.lastPacketAt = anchoredPkt !== null ? anchoredPkt : nowLocalMs;

            const rawHbMs = snapIn.lastHeartbeatAt
                ? (typeof snapIn.lastHeartbeatAt === 'number' ? snapIn.lastHeartbeatAt : Date.parse(snapIn.lastHeartbeatAt))
                : null;
            const anchoredHb = this._anchorServerTimestamp(
                snapIn.heartbeatAgeMs,
                rawHbMs,
                snapIn.serverTimeMs,
                nowLocalMs,
                snapIn.hasHeartbeat === true ? false : (snapIn.isStale === true ? true : null)
            );
            if (anchoredHb !== null) {
                this.lastHeartbeatAt = anchoredHb;
            } else if (snapIn.hasHeartbeat === false) {
                this.lastHeartbeatAt = null;
            }

            if (this.deviceWsOpen) {
                this._resolveConnectionConnectingAlerts();
            }
            if (this.telemetryValid && !snapIn.isStale) {
                this._resolveConditionAlert('telemetry_stale');
            }

            s.source = snapIn.source || s.source;
            s.timestampMs = snapIn.timestampMs ?? s.timestampMs;
            s.wifiRssiDbm = snapIn.wifiRssiDbm ?? s.wifiRssiDbm;
            if (snapIn.hasHeartbeat === false) {
                s.armed = null;
                s.flightMode = null;
                s.stageIndex = null;
            } else {
                s.armed = typeof snapIn.armed === 'boolean' ? snapIn.armed : null;
                s.flightMode = snapIn.flightMode && snapIn.flightMode !== 'N/A' ? snapIn.flightMode : null;
                s.stageIndex = snapIn.stageIndex !== undefined ? snapIn.stageIndex : s.stageIndex;
            }
            if (snapIn.stageTimestamps) s.stageTimestamps = { ...snapIn.stageTimestamps };

            s.gpsFix = snapIn.gpsFix || 'No Fix';
            s.satellites = snapIn.satellites ?? null;
            s.hdop = snapIn.hdop ?? null;
            s.lat = typeof snapIn.lat === 'number' ? snapIn.lat : null;
            s.lng = typeof snapIn.lng === 'number' ? snapIn.lng : null;
            if (Array.isArray(snapIn.lastKnownCoord)) s.lastKnownCoord = [...snapIn.lastKnownCoord];
            if (snapIn.lastKnownCoordAt) s.lastKnownCoordAt = snapIn.lastKnownCoordAt;
            const anchoredGps = this._anchorServerTimestamp(snapIn.gpsAgeServerMs, null, snapIn.serverTimeMs, nowLocalMs);
            if (anchoredGps !== null) this.lastGpsAt = anchoredGps;
            else if (s.lat !== null || s.satellites !== null) this.lastGpsAt = this.lastPacketAt;

            s.altitude = snapIn.altitude ?? null;
            s.agl = snapIn.agl ?? null;
            s.altitudeSource = snapIn.altitudeSource || 'N/A';
            if (snapIn.altitudeSources) {
                s.globalPosAltMsl = snapIn.altitudeSources.globalPosMsl ?? null;
                s.globalPosAgl = snapIn.altitudeSources.globalPosRelAgl ?? null;
                s.vfrHudAltMsl = snapIn.altitudeSources.vfrHudMsl ?? null;
                s.baroAlt = snapIn.altitudeSources.baroMsl ?? null;
                const anchoredGp = this._anchorServerTimestamp(snapIn.globalPosAgeServerMs, null, snapIn.serverTimeMs, nowLocalMs);
                const anchoredVh = this._anchorServerTimestamp(snapIn.vfrHudAgeServerMs, null, snapIn.serverTimeMs, nowLocalMs);
                const anchoredBa = this._anchorServerTimestamp(snapIn.baroAgeServerMs, null, snapIn.serverTimeMs, nowLocalMs);
                if (anchoredGp !== null) this.lastGlobalPosAt = anchoredGp;
                else if (s.globalPosAltMsl !== null || s.globalPosAgl !== null) this.lastGlobalPosAt = this.lastPacketAt;
                if (anchoredVh !== null) this.lastVfrHudAt = anchoredVh;
                else if (s.vfrHudAltMsl !== null) this.lastVfrHudAt = this.lastPacketAt;
                if (anchoredBa !== null) this.lastBaroAt = anchoredBa;
                else if (s.baroAlt !== null) this.lastBaroAt = this.lastPacketAt;
            }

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
            s.packConfigured = Boolean(snapIn.packConfigured);
            s.voltageSource = snapIn.voltageSource || 'N/A';
            s.validCellsMv = Array.isArray(snapIn.validCellsMv) ? [...snapIn.validCellsMv] : [];
            const anchoredBv = this._anchorServerTimestamp(snapIn.battVoltAgeServerMs, null, snapIn.serverTimeMs, nowLocalMs);
            if (anchoredBv !== null) this.lastBattVoltAt = anchoredBv;
            else if (s.voltage !== null || s.voltageStatus === 'invalid') this.lastBattVoltAt = this.lastPacketAt;

            s.batteryPct = snapIn.batteryPct ?? null;
            const anchoredBp = this._anchorServerTimestamp(snapIn.battPctAgeServerMs, null, snapIn.serverTimeMs, nowLocalMs);
            if (anchoredBp !== null) this.lastBattPctAt = anchoredBp;
            else if (s.batteryPct !== null) this.lastBattPctAt = this.lastPacketAt;

            s.currentAmps = snapIn.currentAmps ?? null;
            s.remainingCapacityMah = snapIn.remainingCapacityMah ?? null;
            s.estMinutes = snapIn.estMinutes ?? null;
            s.rssiDbm = snapIn.rssiDbm ?? null;
            const anchoredRc = this._anchorServerTimestamp(snapIn.rcAgeServerMs, null, snapIn.serverTimeMs, nowLocalMs);
            if (anchoredRc !== null) this.lastRcAt = anchoredRc;
            else if (s.rssiDbm !== null) this.lastRcAt = this.lastPacketAt;
            s.rpm = Array.isArray(snapIn.rpm) ? [...snapIn.rpm] : null;
            s.payloadStatus = snapIn.payloadStatus || 'Not Reported';

            if (Array.isArray(snapIn.trail)) s.trail = snapIn.trail.map((pt) => [...pt]);
            if (Array.isArray(snapIn.altHistory)) s.altHistory = [...snapIn.altHistory];
            if (Array.isArray(snapIn.speedHistory)) s.speedHistory = [...snapIn.speedHistory];
            if (Array.isArray(snapIn.voltageHistory)) s.voltageHistory = [...snapIn.voltageHistory];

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

            const parsedCells = parseCellVoltagesMv(p.voltages || p.batteryVoltagesMv);
            const scalarRawV =
                typeof p.voltage === 'number' && Number.isFinite(p.voltage) && p.voltage !== UINT16_MAX && Math.abs(p.voltage - 65.535) > 0.002
                    ? p.voltage
                    : null;

            const rawSource = typeof p.voltageSource === 'string' && p.voltageSource.trim() ? p.voltageSource.trim() : null;
            const battEval = evaluateBatteryVoltage({
                parsedCells,
                scalarRawV,
                rawVoltageValid: p.voltageValid,
                configuredCellCount: this.settings.batteryCellCount,
                rawSource
            });
            const {
                candidateV,
                candidateVSource,
                isValidVoltage,
                isImplausibleLowVoltage,
                verifiedCellCount,
                packConfigured,
                voltageValidationReason
            } = battEval;
            const currentAmps = validFiniteNumber(p.currentAmps, 0, 500);
            const batteryPct = validFiniteNumber(p.batteryPct, 0, 100);
            const remainingCapacityMah = validFiniteNumber(p.remainingCapacityMah, 0, 200000);
            const estMinutes = validFiniteNumber(p.estMinutes, 0.1, 1440);

            const rssiDbm = validFiniteNumber(p.rssiDbm, -120, 0);
            const rpm =
                Array.isArray(p.rpm) &&
                p.rpm.length === 4 &&
                p.rpm.every((v) => validFiniteNumber(v, 0, 100000) !== null)
                    ? p.rpm.map((v) => Math.round(v))
                    : null;

            const hasHeartbeatData = armed !== null || flightMode !== null;
            const hasGpsPacketData = gpsFixRaw !== null || satellites !== null || hasValidGpsFix;
            const hasBatteryData = isValidVoltage || batteryPct !== null || currentAmps !== null;
            const hasAttitudeData = roll !== null || pitch !== null || yaw !== null;
            const hasFlightKinematics = altitude !== null || agl !== null || groundSpeed !== null || heading !== null;
            const hasBridgeMeta = timestampMs !== null;

            if (!hasHeartbeatData && !hasGpsPacketData && !hasBatteryData && !isImplausibleLowVoltage && !hasAttitudeData && !hasFlightKinematics && !hasBridgeMeta) {
                this.connectionError = 'Telemetry packet rejected: out-of-range or missing valid fields.';
                this._emit();
                return false;
            }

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
            if (rssiDbm !== null) this.lastRcAt = now;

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
            if (hasValidGpsFix) {
                s.lastKnownCoord = [lat, lng];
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
                this.lastBattPctAt = pctAge !== null ? now - pctAge : now;
            } else if ('batteryPct' in p && p.batteryPct === null) {
                s.batteryPct = null;
            }

            s.currentAmps = currentAmps;
            s.remainingCapacityMah = remainingCapacityMah !== null ? Math.round(remainingCapacityMah) : null;
            s.estMinutes = estMinutes !== null ? Math.round(estMinutes) : null;
            s.rssiDbm = rssiDbm !== null ? Math.round(rssiDbm) : null;
            s.rpm = rpm;
            s.payloadStatus = typeof p.payloadStatus === 'string' && p.payloadStatus.trim() ? p.payloadStatus.trim() : 'Not Reported';

            if (s.altitude !== null) s.altHistory = [...s.altHistory.slice(-39), s.altitude];
            if (s.groundSpeed !== null) s.speedHistory = [...s.speedHistory.slice(-39), s.groundSpeed];
            if (isValidVoltage) s.voltageHistory = [...s.voltageHistory.slice(-39), candidateV];

            const validStageIdx = validFiniteNumber(p.stageIndex, 0, STAGES.length - 1);
            if (hasHeartbeatData) {
                const effectiveStageIdx = s.armed === false ? 0 : (validStageIdx !== null ? Math.round(validStageIdx) : 0);
                if (effectiveStageIdx !== s.stageIndex) {
                    s.stageIndex = effectiveStageIdx;
                    s.stageTimestamps[STAGES[effectiveStageIdx].id] = formatTime(new Date(now));
                }
            }

            const gpsEval = evaluateGpsQuality({
                wsOpen: true,
                isStale: false,
                hasGpsData: this.lastGpsAt !== null,
                isLiveGps: hasValidGpsFix,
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

            this._emit();
            return true;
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
                    destination: activeMission ? activeMission.destinationName : 'None Assigned'
                };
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

                if (s.armed === false) {
                    const durationSec = Math.max(1, Math.round((nowMs - sess.startMs) / 1000));
                    const record = {
                        flightId: `FLT-${nowMs.toString().slice(-6)}`,
                        missionCode: sess.missionCode,
                        startTime: sess.startTime,
                        endTime: formatTime(new Date(nowMs)),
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
                        trailPointsCount: s.trail.length,
                        payloadStatus: s.payloadStatus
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
                } catch (_) {}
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

        _buildHardwareComponents(nowMs, isStale, gpsQuality) {
            const s = this.state;
            const lastStr = this.lastPacketAt ? formatTime(new Date(this.lastPacketAt)) : 'N/A';
            const backendHost = parseHostFromUrl(this._getResolvedSocketUrl() || this._getResolvedApiUrl()) || 'Not Configured';
            const wsOpen = this.deviceWsOpen;
            const wsStatusText = wsOpen ? 'Connected' : 'Disconnected';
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
            const gpsStatus = !wsOpen
                ? 'Disconnected'
                : this.lastGpsAt === null
                ? 'Waiting for Data'
                : isStale
                ? 'Stale'
                : hasGpsFix
                ? 'Connected'
                : 'No Fix';

            const hasValidVolt = s.voltage !== null && s.voltageStatus === 'valid';
            const isInvalidVolt = s.voltageStatus === 'invalid';
            const hasBattPct = s.batteryPct !== null;
            const battStatus = linkDown
                ? waitOrLinkStatus
                : hasValidVolt
                ? 'Connected'
                : isInvalidVolt
                ? 'Unavailable'
                : hasBattPct || s.currentAmps !== null
                ? 'Unavailable'
                : 'Waiting for Data';

            const hasFreshRc = this.lastRcAt !== null && s.rssiDbm !== null && nowMs - this.lastRcAt <= SUBSYSTEM_STALE_MS;
            const rcStatus = !wsOpen ? 'Disconnected' : isStale ? 'Stale' : hasFreshRc ? 'Connected' : 'Unavailable';
            const escStatus = !wsOpen ? 'Disconnected' : isStale ? 'Stale' : Array.isArray(s.rpm) ? 'Connected' : 'Unavailable';

            return [
                {
                    id: 'bridge',
                    name: 'ESP32 DevKit V1 Telemetry Bridge',
                    status: wsStatusText,
                    lastUpdate: lastStr,
                    diagnostic: this._getResolvedSocketUrl()
                        ? `Cloud WSS via ${backendHost}${s.wifiRssiDbm !== null ? ` · Wi-Fi ${s.wifiRssiDbm} dBm` : ''}`
                        : 'Backend URL not configured',
                    warning: !this.backendConnected && this._getResolvedSocketUrl()
                        ? this.connectionError || 'Backend Socket.IO disconnected'
                        : !wsOpen
                        ? 'ESP32 device offline on /device WebSocket'
                        : null
                },
                {
                    id: 'pixhawk',
                    name: 'Pixhawk 2.4.8 Flight Controller',
                    status: heartbeatStatus,
                    lastUpdate: this.lastHeartbeatAt ? formatTime(new Date(this.lastHeartbeatAt)) : 'N/A',
                    diagnostic:
                        s.flightMode !== null || s.armed !== null
                            ? `ArduCopter · ${s.flightMode || 'N/A'} · ${s.armed === true ? 'ARMED' : s.armed === false ? 'DISARMED' : 'N/A'}`
                            : 'No MAVLink HEARTBEAT received',
                    warning: heartbeatStatus === 'Stale' ? 'Pixhawk HEARTBEAT timed out' : null
                },
                {
                    id: 'gps',
                    name: 'u-blox NEO-M8N GPS + Compass',
                    status: gpsStatus,
                    lastUpdate: this.lastGpsAt ? formatTime(new Date(this.lastGpsAt)) : 'N/A',
                    diagnostic:
                        s.satellites !== null
                            ? `${s.gpsFix} · ${gpsQuality.qualityLabel} · ${s.satellites} Sats${s.hdop !== null ? ` · HDOP ${s.hdop.toFixed(2)}` : ''}`
                            : 'No GNSS telemetry received',
                    warning: gpsQuality.qualityLevel === 'poor' ? gpsQuality.warning : gpsStatus === 'No Fix' ? 'Waiting for 2D/3D GNSS fix' : null
                },
                {
                    id: 'battery',
                    name: 'Battery & Power Module',
                    status: battStatus,
                    lastUpdate: this.lastBattVoltAt || this.lastBattPctAt ? formatTime(new Date(Math.max(this.lastBattVoltAt || 0, this.lastBattPctAt || 0))) : 'N/A',
                    diagnostic: hasValidVolt || hasBattPct || isInvalidVolt
                        ? `Volt: ${hasValidVolt ? s.voltage.toFixed(1) + ' V' : isInvalidVolt ? 'Invalid Reading (' + s.voltageRawRejected + ' V)' : 'N/A'} · ${hasBattPct ? s.batteryPct + '%' : 'N/A'} · ${s.currentAmps !== null ? s.currentAmps.toFixed(1) + ' A' : 'N/A'}`
                        : 'No battery telemetry reported',
                    warning: isInvalidVolt
                        ? `Implausible battery voltage (${s.voltageRawRejected} V) — cannot confirm battery readiness`
                        : s.batteryPct !== null && s.batteryPct < 20
                        ? 'Low battery warning (<20%)'
                        : null
                },
                {
                    id: 'rc',
                    name: 'FlySky FS-i6S Transmitter',
                    status: rcStatus,
                    lastUpdate: this.lastRcAt ? formatTime(new Date(this.lastRcAt)) : 'N/A',
                    diagnostic: hasFreshRc ? `RC RSSI ${s.rssiDbm} dBm` : 'Unavailable until verified RC telemetry is received',
                    warning: hasFreshRc && s.rssiDbm < -80 ? 'Weak RF signal' : null
                },
                {
                    id: 'esc',
                    name: 'ESC & Motors (M1–M4)',
                    status: escStatus,
                    lastUpdate: Array.isArray(s.rpm) ? lastStr : 'N/A',
                    diagnostic: Array.isArray(s.rpm)
                        ? `Avg ${Math.round((s.rpm[0] + s.rpm[1] + s.rpm[2] + s.rpm[3]) / 4)} RPM`
                        : 'Unavailable (no ESC RPM telemetry; never inferred from servo PWM)',
                    warning: null
                },
                {
                    id: 'camera',
                    name: 'AI Thinker ESP32-CAM',
                    status: 'Unavailable',
                    lastUpdate: 'N/A',
                    diagnostic: 'Separate standalone camera device (not wired to MAVLink bridge)',
                    warning: null
                },
                {
                    id: 'servo',
                    name: 'SG90 Payload Release Servo',
                    status: s.payloadStatus !== 'Not Reported' ? 'Connected' : 'Not Reported',
                    lastUpdate: s.payloadStatus !== 'Not Reported' ? lastStr : 'N/A',
                    diagnostic:
                        s.payloadStatus !== 'Not Reported'
                            ? `Payload state: ${s.payloadStatus}`
                            : 'Servo state not reported (telemetry-only bridge v1.0)',
                    warning: null
                }
            ];
        }

        getSnapshot() {
            const nowMs = Date.now();
            const s = this.state;
            const wsOpen = this.deviceWsOpen;
            const isStale = this.lastPacketAt !== null && nowMs - this.lastPacketAt > STALE_THRESHOLD_MS;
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
            const distToTargetM =
                s.lat !== null && s.lng !== null && s.target
                    ? Math.round(haversineMeters(s.lat, s.lng, s.target.lat, s.target.lng))
                    : null;
            const distToHomeM =
                s.lat !== null && s.lng !== null && home
                    ? Math.round(haversineMeters(s.lat, s.lng, home.lat, home.lng))
                    : null;

            const isLiveGps = s.lat !== null && s.lng !== null && s.gpsFix !== 'No Fix' && !isStale && effectiveConn === 'connected_valid';
            const gpsQuality = evaluateGpsQuality({
                wsOpen,
                isStale,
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
            const snapVoltageValid =
                !isStale &&
                s.voltage !== null &&
                s.voltageStatus === 'valid' &&
                (!cfgCells || (s.voltage >= cfgCells * MIN_CELL_VOLTS && s.voltage <= cfgCells * MAX_CELL_VOLTS));
            const effectiveVoltageStatus = isStale
                ? 'unavailable'
                : s.voltageStatus === 'valid' && !snapVoltageValid
                ? 'invalid'
                : s.voltageStatus;
            const batteryReady = !isStale && snapVoltageValid && effectiveVoltageStatus === 'valid';
            const autonomousReady = Boolean(hasHeartbeat && gpsQuality.autonomousReady && batteryReady);
            const backendHost = parseHostFromUrl(this._getResolvedSocketUrl() || this._getResolvedApiUrl()) || 'Not Configured';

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
                isLiveGps,
                gpsQuality,
                flightStageLabel,
                lastPacketAt: this.lastPacketAt,
                lastPacketTimeStr: this.lastPacketAt ? formatTime(new Date(this.lastPacketAt)) : 'N/A',
                battVoltTimeStr: this.lastBattVoltAt ? formatTime(new Date(this.lastBattVoltAt)) : 'N/A',
                battPctTimeStr: this.lastBattPctAt ? formatTime(new Date(this.lastBattPctAt)) : 'N/A',
                globalPosTimeStr: this.lastGlobalPosAt ? formatTime(new Date(this.lastGlobalPosAt)) : 'N/A',
                vfrHudTimeStr: this.lastVfrHudAt ? formatTime(new Date(this.lastVfrHudAt)) : 'N/A',
                baroTimeStr: this.lastBaroAt ? formatTime(new Date(this.lastBaroAt)) : 'N/A',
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
                    globalPosTimeStr: this.lastGlobalPosAt ? formatTime(new Date(this.lastGlobalPosAt)) : 'N/A',
                    vfrHudMsl: !isStale ? s.vfrHudAltMsl : null,
                    vfrHudTimeStr: this.lastVfrHudAt ? formatTime(new Date(this.lastVfrHudAt)) : 'N/A',
                    baroMsl: !isStale ? s.baroAlt : null,
                    baroTimeStr: this.lastBaroAt ? formatTime(new Date(this.lastBaroAt)) : 'N/A'
                },
                verticalSpeed: !isStale ? s.verticalSpeed : null,
                groundSpeed: !isStale ? s.groundSpeed : null,
                groundSpeedKmh: !isStale && s.groundSpeed !== null ? +(s.groundSpeed * 3.6).toFixed(1) : null,
                batteryPct: !isStale ? s.batteryPct : null,
                voltage: batteryReady ? s.voltage : null,
                voltageStatus: effectiveVoltageStatus,
                voltageRawRejected: !isStale ? (effectiveVoltageStatus === 'invalid' && s.voltageRawRejected === null ? s.voltage : s.voltageRawRejected) : null,
                voltageValidationReason: !isStale ? s.voltageValidationReason : null,
                verifiedCellCount: !isStale ? (s.verifiedCellCount ?? cfgCells ?? null) : (cfgCells ?? null),
                packConfigured: Boolean(s.packConfigured || cfgCells),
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
                home,
                target: s.target ? { ...s.target } : null,
                waypoints: [...s.waypoints],
                distToTargetKm: distToTargetM !== null ? +(distToTargetM / 1000).toFixed(2) : null,
                distToHomeKm: distToHomeM !== null ? +(distToHomeM / 1000).toFixed(2) : null,
                trail: [...s.trail],
                altHistory: [...s.altHistory],
                speedHistory: [...s.speedHistory],
                voltageHistory: [...s.voltageHistory],
                stageTimestamps: { ...s.stageTimestamps },
                logs: [...s.logs],
                alerts: [...s.alerts],
                unreadAlerts: s.alerts.filter((a) => !a.read && !a.resolved).length,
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
                hardwareComponents: this._buildHardwareComponents(nowMs, isStale, gpsQuality)
            };
        }
    }

    global.MedicopterTelemetryService = TelemetryService;
})(window);
