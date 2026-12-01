/**
 * Medicopter Central Hardware Telemetry, Operator Mission, Hardware Status,
 * Confirmed Flight History & Event Alerts Store
 *
 * Single Source of Truth consumed by all 8 application pages.
 * Operational Architecture:
 *   Pixhawk 2.4.8 -> ESP32 UART2 -> Wi-Fi -> WebSocket -> TelemetryService -> 8 Pages
 *
 * Zero hardcoded coordinates, zero demo simulators, zero fabricated sensor values.
 */
(function (global) {
    'use strict';

    const SETTINGS_KEY = 'medicopter_settings_v5';
    const MISSIONS_KEY = 'medicopter_missions_v1';
    const FLIGHTS_KEY = 'medicopter_flights_v2';
    const STALE_THRESHOLD_MS = 3500;
    const SUBSYSTEM_STALE_MS = 5000;
    const WS_CONNECT_TIMEOUT_MS = 6000;
    const UINT16_MAX = 65535;
    const MIN_PLAUSIBLE_BATT_V = 3.0;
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
        wsEndpoint: '',
        homeName: '',
        homeLat: null,
        homeLng: null,
        geofenceRadiusM: null,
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
            return { cellSumV: null, validCellsMv: [], hasUnavailableCells: false };
        }
        let sumMv = 0;
        const validCellsMv = [];
        let hasUnavailableCells = false;
        for (const raw of rawCells) {
            if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0 || raw >= UINT16_MAX) {
                hasUnavailableCells = true;
                continue;
            }
            sumMv += raw;
            validCellsMv.push(Math.round(raw));
        }
        return {
            cellSumV: validCellsMv.length > 0 ? +(sumMv / 1000).toFixed(2) : null,
            validCellsMv,
            hasUnavailableCells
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

    function sanitizeSettings(raw) {
        const merged = { ...DEFAULT_SETTINGS, ...(raw || {}) };
        const hLat = validFiniteNumber(merged.homeLat === '' || merged.homeLat === null ? null : Number(merged.homeLat), -90, 90);
        const hLng = validFiniteNumber(merged.homeLng === '' || merged.homeLng === null ? null : Number(merged.homeLng), -180, 180);
        const geoR = validFiniteNumber(merged.geofenceRadiusM === '' || merged.geofenceRadiusM === null ? null : Number(merged.geofenceRadiusM), 10, 50000);
        return {
            droneName: String(merged.droneName || 'MEDICOPTER').trim() || 'MEDICOPTER',
            droneId: String(merged.droneId || 'MEDICOPTER-01').trim() || 'MEDICOPTER-01',
            apiBaseUrl: String(merged.apiBaseUrl || '').trim(),
            wsEndpoint: String(merged.wsEndpoint || '').trim(),
            homeName: String(merged.homeName || '').trim(),
            homeLat: hLat !== null && hLng !== null ? hLat : null,
            homeLng: hLat !== null && hLng !== null ? hLng : null,
            geofenceRadiusM: geoR,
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
            this.listeners = new Set();
            this.staleTimer = null;
            this.ws = null;
            this.wsConnectTimeout = null;
            this.reconnectTimer = null;
            this.restTimer = null;

            this._alertSeq = 1;
            const loadedMissions = safeStorageGet(MISSIONS_KEY, []);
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

            const loadedFlights = safeStorageGet(FLIGHTS_KEY, []);
            this.flightHistory = Array.isArray(loadedFlights) ? loadedFlights : [];

            this.connectionState = this.settings.wsEndpoint ? 'connecting' : 'disconnected';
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
            this.connectionError = this.settings.wsEndpoint ? null : 'ESP32 WebSocket URL not configured.';
            this.commandAck = null;

            this._initTelemetryState();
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
                voltageStatus: 'unavailable', // 'valid' | 'invalid' | 'unavailable'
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
                id: this._alertSeq++,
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

        markAlertRead(id) {
            const a = this.state.alerts.find((item) => item.id === id);
            if (a) {
                a.read = true;
                this._emit();
            }
        }

        markAllAlertsRead() {
            this.state.alerts.forEach((a) => { a.read = true; });
            this._emit();
        }

        clearLogs() {
            this.state.logs = [];
            this._emit();
        }

        // Settings Management (Real Operator Configuration)
        saveSettings(partial) {
            const prevWs = this.settings.wsEndpoint;
            const prevRefresh = this.settings.refreshMs;

            this.settings = sanitizeSettings({ ...this.settings, ...partial });
            safeStorageSet(SETTINGS_KEY, this.settings);
            this._refreshRouteWaypoints();

            if (this.settings.wsEndpoint !== prevWs || this.settings.refreshMs !== prevRefresh) {
                this.reconnect(this.settings.wsEndpoint);
            } else {
                this._emit();
            }
        }

        resetSettings() {
            this.settings = sanitizeSettings(DEFAULT_SETTINGS);
            safeStorageSet(SETTINGS_KEY, this.settings);
            this._refreshRouteWaypoints();
            this.reconnect(this.settings.wsEndpoint);
        }

        // Operator-Created Mission CRUD (Saved Configuration Only — Does Not Execute Flight)
        createMission({ title, destinationName, lat, lng, payloadName, priority }) {
            const cleanLat = validFiniteNumber(Number(lat), -90, 90);
            const cleanLng = validFiniteNumber(Number(lng), -180, 180);
            if (cleanLat === null || cleanLng === null) return null;

            this._missionSeq += 1;
            const id = `OP-${String(this._missionSeq).padStart(3, '0')}`;
            const target = {
                lat: cleanLat,
                lng: cleanLng,
                name: String(destinationName || '').trim() || `Coordinates (${cleanLat.toFixed(4)}, ${cleanLng.toFixed(4)})`
            };
            const home = this.getHomeCoords();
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
                waypoints: this._buildMissionWaypoints(home, target)
            };
            this.missions.unshift(mission);
            safeStorageSet(MISSIONS_KEY, this.missions);
            this.selectMission(id);
            return mission;
        }

        editMission(id, updates) {
            const m = this.missions.find((item) => item.id === id);
            if (!m || (m.status !== 'Saved Config' && m.status !== 'Pending')) return false;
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

        cancelMission(id) {
            const idx = this.missions.findIndex((item) => item.id === id);
            if (idx === -1) return false;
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

        selectMission(id) {
            const m = this.missions.find((item) => item.id === id);
            if (!m) return false;
            this.activeMissionId = m.id;
            this.state.target = { lat: m.lat, lng: m.lng, name: m.destinationName };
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
                name: String(name || '').trim() || `Operator Pin (${cleanLat.toFixed(4)}, ${cleanLng.toFixed(4)})`
            };
            this.state.target = target;
            const active = this._getActiveMission();
            if (active && (active.status === 'Saved Config' || active.status === 'Pending')) {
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

        // Lifecycle & Hardware Connection
        start() {
            this._startStaleMonitor();
            this._startHardware();
            this._emit();
        }

        stop() {
            this._stopHardware();
            if (this.staleTimer) {
                clearInterval(this.staleTimer);
                this.staleTimer = null;
            }
        }

        reconnect(endpointUrl) {
            if (endpointUrl !== undefined && endpointUrl !== null) {
                this.settings.wsEndpoint = String(endpointUrl).trim();
                safeStorageSet(SETTINGS_KEY, this.settings);
            }
            this._stopHardware();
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

        _stopHardware() {
            if (this.wsConnectTimeout) {
                clearTimeout(this.wsConnectTimeout);
                this.wsConnectTimeout = null;
            }
            if (this.reconnectTimer) {
                clearTimeout(this.reconnectTimer);
                this.reconnectTimer = null;
            }
            if (this.ws) {
                try {
                    this.ws.onopen = null;
                    this.ws.onmessage = null;
                    this.ws.onerror = null;
                    this.ws.onclose = null;
                    this.ws.close();
                } catch (_) {}
                this.ws = null;
            }
            if (this.restTimer) {
                clearInterval(this.restTimer);
                this.restTimer = null;
            }
        }

        _checkStaleNow(nowMs = Date.now()) {
            const staleEvents = [];
            if (this.lastPacketAt !== null && nowMs - this.lastPacketAt > STALE_THRESHOLD_MS) {
                this.telemetryValid = false;
                if (this.connectionState === 'connected_valid') {
                    this.connectionState = 'stale';
                    staleEvents.push('stream');
                }
                if (this.settings.notifyStale) {
                    this._raiseConditionAlert(
                        'telemetry_stale',
                        'warning',
                        'Telemetry Stale',
                        `No valid hardware packet received for ${Math.round((nowMs - this.lastPacketAt) / 1000)}s.`,
                        'ESP32 DevKit V1 Telemetry Bridge'
                    );
                }
            }
            if (this.lastHeartbeatAt !== null && nowMs - this.lastHeartbeatAt > SUBSYSTEM_STALE_MS) {
                if (!this.state.activeAlertKeys['pixhawk_heartbeat_lost']) {
                    this._raiseConditionAlert(
                        'pixhawk_heartbeat_lost',
                        'warning',
                        'Pixhawk Heartbeat Lost',
                        `No valid autopilot HEARTBEAT received for ${Math.round((nowMs - this.lastHeartbeatAt) / 1000)}s.`,
                        'Pixhawk 2.4.8 Flight Controller'
                    );
                    staleEvents.push('heartbeat');
                }
            }
            return staleEvents.length > 0;
        }

        _startStaleMonitor() {
            if (this.staleTimer) return;
            this.staleTimer = setInterval(() => {
                if (this._checkStaleNow(Date.now())) {
                    this._emit();
                }
            }, 1000);
        }

        testConnection(endpointUrl) {
            const url = String(endpointUrl || this.settings.wsEndpoint || '').trim();
            if (!url) {
                return Promise.resolve({ ok: false, message: 'Enter an ESP32 WebSocket or REST URL first.' });
            }
            if (url.startsWith('ws://') || url.startsWith('wss://')) {
                return new Promise((resolve) => {
                    let settled = false;
                    let testWs;
                    const timer = setTimeout(() => {
                        if (settled) return;
                        settled = true;
                        try { if (testWs) testWs.close(); } catch (_) {}
                        resolve({ ok: false, message: `Timed out connecting to ${url}` });
                    }, 3000);
                    try {
                        testWs = new WebSocket(url);
                        testWs.onopen = () => {
                            setTimeout(() => {
                                if (settled) return;
                                settled = true;
                                clearTimeout(timer);
                                try { testWs.close(); } catch (_) {}
                                resolve({ ok: true, message: `WebSocket handshake succeeded at ${url} (awaiting telemetry packet)` });
                            }, 800);
                        };
                        testWs.onmessage = (evt) => {
                            if (settled) return;
                            settled = true;
                            clearTimeout(timer);
                            try { testWs.close(); } catch (_) {}
                            try {
                                const parsed = JSON.parse(evt.data);
                                resolve({
                                    ok: true,
                                    message: `Connected & received JSON frame (${parsed.source || 'ESP32'}, mode=${parsed.flightMode || 'N/A'})`
                                });
                            } catch (_) {
                                resolve({ ok: true, message: `Connected at ${url} (received non-JSON frame)` });
                            }
                        };
                        testWs.onerror = () => {
                            if (settled) return;
                            settled = true;
                            clearTimeout(timer);
                            resolve({ ok: false, message: `Connection refused at ${url}` });
                        };
                    } catch (err) {
                        clearTimeout(timer);
                        resolve({ ok: false, message: err.message || 'Invalid WebSocket URL' });
                    }
                });
            }
            if (url.startsWith('http://') || url.startsWith('https://')) {
                const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
                const timer = setTimeout(() => { if (controller) controller.abort(); }, 3000);
                return fetch(url, { cache: 'no-store', signal: controller ? controller.signal : undefined })
                    .then((res) => {
                        clearTimeout(timer);
                        return res.ok
                            ? { ok: true, message: `REST endpoint reachable (${res.status} OK)` }
                            : { ok: false, message: `HTTP ${res.status} from ${url}` };
                    })
                    .catch((err) => {
                        clearTimeout(timer);
                        return { ok: false, message: `Unreachable: ${err.message || 'Network error'}` };
                    });
            }
            return Promise.resolve({ ok: false, message: 'URL must start with ws://, wss://, http://, or https://' });
        }

        _startHardware() {
            if (this.ws && (this.ws.readyState === 0 || this.ws.readyState === 1)) {
                return;
            }
            this._stopHardware();
            const url = (this.settings.wsEndpoint || '').trim();
            if (!url) {
                this.connectionState = 'disconnected';
                this.telemetryValid = false;
                this.connectionError = 'ESP32 WebSocket URL not configured. Enter ws://<ESP32_IP>:8765/ in Settings.';
                this._emit();
                return;
            }

            if (url.startsWith('ws://') || url.startsWith('wss://')) {
                try {
                    this.connectionState = 'connecting';
                    this.ws = new WebSocket(url);

                    this.wsConnectTimeout = setTimeout(() => {
                        if (this.ws && this.ws.readyState === 0) {
                            this.connectionError = `WebSocket connection timeout (${WS_CONNECT_TIMEOUT_MS / 1000}s) to ${url}`;
                            try { this.ws.close(); } catch (_) {}
                        }
                    }, WS_CONNECT_TIMEOUT_MS);

                    this.ws.onopen = () => {
                        if (this.wsConnectTimeout) {
                            clearTimeout(this.wsConnectTimeout);
                            this.wsConnectTimeout = null;
                        }
                        this.connectionState = 'ws_connected_no_telemetry';
                        this.connectionError = null;
                        this._resolveConnectionConnectingAlerts();
                        this._addLog('Hardware', `WebSocket open at ${url}. Waiting for Pixhawk telemetry...`);
                        this._emit();
                    };

                    this.ws.onmessage = (evt) => {
                        try {
                            const packet = JSON.parse(evt.data);
                            if (packet && packet.ack) {
                                this.commandAck = {
                                    status: packet.ack.accepted ? 'ACKNOWLEDGED' : 'REJECTED',
                                    command: packet.ack.command || 'UNKNOWN',
                                    message: packet.ack.message || (packet.ack.accepted ? 'Command accepted.' : 'Command rejected by telemetry-only bridge.'),
                                    time: formatTime(new Date())
                                };
                                this._addLog('Hardware', `ACK [${this.commandAck.command}]: ${this.commandAck.message}`);
                                this._emit();
                                return;
                            }
                            this.ingestTelemetryPacket(packet);
                        } catch (_) {
                            this.connectionError = 'Malformed JSON telemetry packet received.';
                            this._raiseConditionAlert(
                                'malformed_json',
                                'warning',
                                'Invalid Telemetry Packet',
                                'Received malformed non-JSON frame from ESP32 endpoint.',
                                'ESP32 DevKit V1 Telemetry Bridge'
                            );
                            this._emit();
                        }
                    };

                    this.ws.onerror = () => {
                        this.connectionState = 'disconnected';
                        this.telemetryValid = false;
                        this.connectionError = `Unable to reach ${url}. Verify Wi-Fi connection, ESP32 IP, and port.`;
                        this._emit();
                    };

                    this.ws.onclose = () => {
                        if (this.wsConnectTimeout) {
                            clearTimeout(this.wsConnectTimeout);
                            this.wsConnectTimeout = null;
                        }
                        const wasActive = this.connectionState === 'connected_valid' || this.connectionState === 'ws_connected_no_telemetry' || this.connectionState === 'stale';
                        this.connectionState = 'disconnected';
                        this.telemetryValid = false;
                        this.connectionError = `WebSocket disconnected (${url}). Reconnecting in 3s...`;
                        if (wasActive) {
                            this._addLog('Hardware', `WebSocket disconnected from ${url}. Attempting reconnect in 3s...`);
                            this._raiseConditionAlert(
                                'esp32_disconnected',
                                'warning',
                                'ESP32 WebSocket Disconnected',
                                `Disconnected from ${url}. Reconnecting...`,
                                'ESP32 DevKit V1 Telemetry Bridge'
                            );
                        }
                        this._emit();
                        this.reconnectTimer = setTimeout(() => {
                            this._startHardware();
                        }, 3000);
                    };
                } catch (err) {
                    this.connectionState = 'disconnected';
                    this.connectionError = err.message || 'WebSocket initialization error.';
                    this._emit();
                }
            } else if (url.startsWith('http://') || url.startsWith('https://')) {
                const poll = async () => {
                    try {
                        const res = await fetch(url, { cache: 'no-store' });
                        if (!res.ok) throw new Error(`HTTP ${res.status}`);
                        const packet = await res.json();
                        this.ingestTelemetryPacket(packet);
                    } catch (err) {
                        this.connectionState = 'disconnected';
                        this.telemetryValid = false;
                        this.connectionError = `REST poll failed: ${err.message}`;
                        this._emit();
                    }
                };
                poll();
                this.restTimer = setInterval(poll, this.settings.refreshMs);
            } else {
                this.connectionState = 'disconnected';
                this.connectionError = 'Invalid endpoint URL scheme (use ws://, wss://, http://, or https://).';
                this._emit();
            }
        }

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

            // Independent altitude sources & timestamps (GLOBAL_POSITION_INT vs VFR_HUD vs BARO)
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

            // Battery voltage: inspect BATTERY_STATUS.voltages[] cells & scalar voltage independently of batteryPct
            const parsedCells = parseCellVoltagesMv(p.voltages || p.batteryVoltagesMv);
            const scalarRawV =
                typeof p.voltage === 'number' && Number.isFinite(p.voltage) && p.voltage !== UINT16_MAX && Math.abs(p.voltage - 65.535) > 0.002
                    ? p.voltage
                    : null;

            let candidateV = null;
            let candidateVSource = typeof p.voltageSource === 'string' && p.voltageSource.trim() ? p.voltageSource.trim() : null;
            if (parsedCells.cellSumV !== null && parsedCells.cellSumV >= MIN_PLAUSIBLE_BATT_V && parsedCells.cellSumV <= MAX_PLAUSIBLE_BATT_V) {
                candidateV = parsedCells.cellSumV;
                candidateVSource = candidateVSource || 'BATTERY_STATUS.voltages[]';
            } else if (scalarRawV !== null && scalarRawV >= MIN_PLAUSIBLE_BATT_V && scalarRawV <= MAX_PLAUSIBLE_BATT_V && p.voltageValid !== false) {
                candidateV = +scalarRawV.toFixed(2);
                candidateVSource = candidateVSource || 'SYS_STATUS.voltage_battery';
            } else if (parsedCells.cellSumV !== null && parsedCells.cellSumV > 0) {
                candidateV = parsedCells.cellSumV;
                candidateVSource = candidateVSource || 'BATTERY_STATUS.voltages[]';
            } else if (scalarRawV !== null && scalarRawV > 0) {
                candidateV = +scalarRawV.toFixed(2);
                candidateVSource = candidateVSource || 'SYS_STATUS.voltage_battery';
            }

            const isValidVoltage = candidateV !== null && candidateV >= MIN_PLAUSIBLE_BATT_V && candidateV <= MAX_PLAUSIBLE_BATT_V && p.voltageValid !== false;
            const isImplausibleLowVoltage = candidateV !== null && !isValidVoltage && candidateV > 0 && candidateV < MAX_PLAUSIBLE_BATT_V;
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

            this.lastPacketAt = now;
            this.packetCount += 1;
            this.lastRawPacket = p;
            this.connectionError = null;
            this._resolveConditionAlert('malformed_json');
            this._resolveConditionAlert('telemetry_stale');

            const hasCorePixhawk = hasHeartbeatData || hasBatteryData || isImplausibleLowVoltage || hasAttitudeData || hasFlightKinematics || hasValidGpsFix;
            if (hasCorePixhawk) {
                const wasValid = this.telemetryValid;
                this.telemetryValid = true;
                this.connectionState = 'connected_valid';
                this._resolveConnectionConnectingAlerts();
                if (!wasValid) {
                    this._addLog('Hardware', `Receiving Pixhawk MAVLink telemetry (${flightMode || 'No Heartbeat'}, GPS: ${gpsFix}).`);
                }
            } else {
                this.telemetryValid = false;
                if (this.connectionState !== 'disconnected') {
                    this.connectionState = 'ws_connected_no_telemetry';
                }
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
            if (baroAlt !== null) {
                this.lastBaroAt = now;
            }
            if (rssiDbm !== null) {
                this.lastRcAt = now;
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

            // Battery Voltage & Percentage handled independently without overwriting valid voltage with invalid frame
            const hasFreshValidVolt = s.voltage !== null && s.voltageStatus === 'valid' && this.lastBattVoltAt !== null && (now - this.lastBattVoltAt <= SUBSYSTEM_STALE_MS);
            if (isValidVoltage) {
                const voltAge = validFiniteNumber(p.battVoltAgeMs, 0, 600000);
                s.voltage = candidateV;
                s.voltageStatus = 'valid';
                s.voltageRawRejected = null;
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
                    s.voltageSource = candidateVSource || 'MAVLink';
                    s.validCellsMv = [];
                    this.lastBattVoltAt = voltAge !== null ? now - voltAge : now;
                    this._raiseConditionAlert(
                        'invalid_battery_voltage',
                        'warning',
                        'Invalid Battery Voltage Reading',
                        `Pixhawk reported implausible voltage (${candidateV.toFixed(1)} V). Check power module.`,
                        'Battery & Power Module'
                    );
                } else {
                    // Protect active valid voltage reading against invalid/noisy frame
                    s.voltageRawRejected = candidateV;
                }
            } else if (!hasFreshValidVolt && ('voltage' in p || 'voltages' in p || 'batteryVoltagesMv' in p)) {
                s.voltage = null;
                s.voltageStatus = 'unavailable';
                s.voltageRawRejected = null;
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

            // GPS position quality evaluation & deduplicated warning alerts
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

            // Genuine event transitions & alerts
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

            // Real flight session observation & confirmed recording
            this._trackConfirmedFlightSession(now);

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

                // End confirmed ONLY when Pixhawk reports disarmed after observed flight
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
                    this._addLog('Flight', `Flight ${record.flightId} completed & persisted to Local Browser Storage (${durationSec}s).`);
                    this._raiseConditionAlert(
                        null,
                        'info',
                        'Flight Session Recorded',
                        `${record.flightId} (${durationSec}s) saved to Local Browser Storage.`,
                        'Pixhawk 2.4.8 Flight Controller'
                    );
                }
            }
        }

        // Telemetry-only safety: flight commands disabled in browser v1.0
        sendCommand(command) {
            this.commandAck = {
                status: 'REJECTED',
                command: command || 'UNKNOWN',
                message: 'Flight commands are disabled: ESP32 bridge v1.0 is telemetry-only. Use the FlySky FS-i6S RC transmitter.',
                time: formatTime(new Date())
            };
            this._addLog('Safety', `Blocked browser command ${command || 'UNKNOWN'} (telemetry-only mode).`);
            this._emit();
            return { ok: false, message: this.commandAck.message };
        }

        _buildHardwareComponents(nowMs, isStale, gpsQuality) {
            const s = this.state;
            const lastStr = this.lastPacketAt ? formatTime(new Date(this.lastPacketAt)) : 'N/A';

            const wsOpen = Boolean(this.ws && this.ws.readyState === 1);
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
                    diagnostic: !this.settings.wsEndpoint
                        ? 'WebSocket endpoint not configured'
                        : `${this.settings.wsEndpoint}${s.wifiRssiDbm !== null ? ` · Wi-Fi ${s.wifiRssiDbm} dBm` : ''}`,
                    warning: !wsOpen ? this.connectionError || null : null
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
            const wsOpen = Boolean(this.ws && this.ws.readyState === 1);
            const isStale = this.lastPacketAt !== null && nowMs - this.lastPacketAt > STALE_THRESHOLD_MS;
            const hasHeartbeat =
                this.lastHeartbeatAt !== null && nowMs - this.lastHeartbeatAt <= SUBSYSTEM_STALE_MS && (s.flightMode !== null || s.armed !== null);

            let wsStatusLabel = 'CLOSED';
            if (this.ws) {
                if (this.ws.readyState === 0) wsStatusLabel = 'CONNECTING';
                else if (this.ws.readyState === 1) wsStatusLabel = 'OPEN';
            }

            let effectiveConn = this.connectionState;
            if (isStale && effectiveConn === 'connected_valid') effectiveConn = 'stale';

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

            const batteryReady = !isStale && s.voltage !== null && s.voltageStatus === 'valid';
            const autonomousReady = Boolean(hasHeartbeat && gpsQuality.autonomousReady && batteryReady);

            return {
                settings: { ...this.settings },
                mode: 'hardware',
                esp32Ip: parseHostFromUrl(this.settings.wsEndpoint) || 'Not Configured',
                wsStatusLabel,
                connectionState: effectiveConn,
                telemetryValid: this.telemetryValid && !isStale,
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
                voltage: !isStale && s.voltageStatus === 'valid' ? s.voltage : null,
                voltageStatus: isStale ? 'unavailable' : s.voltageStatus,
                voltageRawRejected: !isStale ? s.voltageRawRejected : null,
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
                        wsOpen,
                        wsStatusLabel,
                        wifiRssiDbm: s.wifiRssiDbm,
                        packetCount: this.packetCount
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
                },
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
