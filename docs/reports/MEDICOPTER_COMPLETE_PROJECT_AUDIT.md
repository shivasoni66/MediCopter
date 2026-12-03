# MEDICOPTER — Complete Project Audit & Production Readiness Report

- **Audit Date**: 2026-12-03
- **Repository**: `https://github.com/shivasoni66/MediCopter` (`main` branch)
- **Production Backend**: `https://medicopter-backend.onrender.com`
- **Aircraft Device ID**: `MEDICOPTER-01`
- **Scope**: Full source, asset, UI/UX event-handler, API, WebSocket/Socket.IO, MongoDB database, ESP32 Cloud/Local firmware, security, documentation, test suites, live Render verification, and Git/GitHub readiness audit.

---

## A. Project Overview

### Architecture
MEDICOPTER is an eight-page medical emergency quadcopter ground-control station operating under a **strict telemetry-only v1.0 safety architecture**:

`Pixhawk 2.4.8 (TELEM2 UART2 @ 57600) -> ESP32 DevKit V1 (FreeRTOS MAVLink v2/v1 Parser) -> Wi-Fi STA -> Verified TLS WebSocket (wss://.../device) -> Node.js / Express + ws + Socket.IO Backend (Render) -> MongoDB Atlas (Mongoose) & Browser SPA (dashboard/)`

Flight-control transmission (`Mission Start`, `Pause/Hold`, `Return to Launch`, `Emergency Stop`, `Payload Release`) is intentionally locked at the firmware, backend REST/Socket.IO, and frontend UI layers; pilot control remains physically on the **FlySky FS-i6S** RC transmitter.

### Technology Stack
- **Frontend (`dashboard/`)**: Vanilla ES6+ modular JavaScript SPA (`index.html`, `config.js`, `telemetry-service.js`, `app.js`, 2 UI chrome components, 8 page renderers), Tailwind Play CDN + custom CSS (`dashboard.css`), Leaflet `1.9.4` (Esri World Imagery + CartoDB Positron), inline SVG telemetry charts, and Socket.IO client served from `https://medicopter-backend.onrender.com/socket.io/socket.io.js`.
- **Backend (`backend/`)**: Node.js `>=18`, Express `4.21.2`, `ws` `8.18.0` (`/device` WebSocket server), `socket.io` `4.8.1` (`/socket.io`), Mongoose `8.9.5`, `helmet` `8.0.0`, `cors` `2.8.5`, `express-rate-limit` `7.5.0`, `dotenv` `16.4.7`.
- **Database (`MongoDB Atlas`)**: Mongoose collections `missions`, `flights`, `alerts`, and `telemetry_samples` (24-hour TTL index at `86400` seconds, sampled at `>= 5000 ms`).
- **Firmware (`firmware/esp32_telemetry_bridge/`)**: Arduino ESP32 C++ (`esp32:esp32` v3.3.12), `MAVLink` v2 (`c_library_v2`), `ArduinoJson` v7.4.3, `Links2004/arduinoWebSockets` v2.7.2, `esp_task_wdt` (15 s hardware watchdog), mbedTLS Root CA verification (`ISRG Root X1`, `GTS Root R1`, `GTS Root R4`).
- **Automated Tests (`tests/`, `backend/tests/`)**: Node assert suites backed by ephemeral local `mongod` instances, WebSocket/Socket.IO clients, and mock DOM/Leaflet harnesses (`backend.test.js`, `verify_medicopter.js`, `verify_drone_map_marker.js`).

### Folder Structure
- `dashboard/` — `index.html`, `assets/css/dashboard.css`, `assets/images/{aeron-actual-quadcopter-map-marker.png, medicopter-icon.svg}`, `js/{config.js, telemetry-service.js, app.js}`, `js/components/{header-sidebar.js, ui-helpers.js}`, `js/pages/{dashboard,gps,telemetry,missions,hardware,history,alerts,settings}-page.js`
- `backend/` — `server.js`, `package.json`, `contracts/telemetry-websocket.md`, `src/config/{environment,database}.js`, `src/models/{Mission,Flight,Alert}.js`, `src/middleware/{device-auth,operator-auth,error-handler}.js`, `src/controllers/{telemetry,mission,flight,alert}.controller.js`, `src/routes/{auth,health,telemetry,missions,flights,alerts}.routes.js`, `src/services/{telemetry,alert,flight}.service.js`, `src/utils/{logger,telemetry-validator}.js`, `src/websocket/{device-websocket,dashboard-socket}.js`, `tests/backend.test.js`
- `firmware/esp32_telemetry_bridge/` — `esp32_telemetry_bridge.ino`, `bridge_config.h`, `root_ca.h`, `secrets.example.h`, `README.md`, `.gitignore` (`secrets.h` locally gitignored)
- `docs/` — `project-architecture.md`, `hardware-wiring.md`, `telemetry-protocol.md`, `testing-guide.md`, `reports/MEDICOPTER_COMPLETE_PROJECT_AUDIT.md`
- `tests/` — `fixtures/hardware-packets.js`, `verify_medicopter.js`, `verify_drone_map_marker.js`
- Root — `README.md`, `render.yaml`, `.gitignore`

### Deployment Architecture
- **Backend**: Deployed on Render (`render.yaml`, `rootDir: backend`, `plan: free`, health probe `/health`, auto-deployed when connected to GitHub `main` pushes).
- **Frontend**: Static dashboard (`dashboard/`), preconfigured in `dashboard/js/config.js` to target `https://medicopter-backend.onrender.com` and `MEDICOPTER-01`.

---

## B. Feature-by-Feature Audit (All Eight Dashboard Pages)

| Feature | Implementation | Test Result | Status | Notes |
|---|---|---|---|---|
| **Global Chrome & Navigation** | Hash router (`#/dashboard`–`#/settings`), responsive mobile sidebar, top status badge, unread counters, auth banner | Passed (`verify_medicopter.js`) | Implemented & Verified | Fixed `logoutOperator()` failing to clear `deviceWsOpen`/`connectionState` |
| **1. Overview: Live Hardware / SIO / Dev Indicators** | `renderHeaderAndChrome()` in `header-sidebar.js` & `getSnapshot()` in `telemetry-service.js` | Passed (`verify_medicopter.js`) | Implemented & Verified | Clock-skew immunity restored (`serverTimeMs`, `packetAgeMs`, `heartbeatAgeMs`) |
| **1. Overview: Flight Stage & Armed/Disarmed** | `#dash-stage`, `#dash-mode` gated on `hasHeartbeat && !isStale` | Passed (`verify_medicopter.js`) | Implemented & Verified | Shows `Grounded / Disarmed`, `Armed / Standby`, `Waiting for Pixhawk`, or `Disconnected` |
| **1. Overview: Battery % & Voltage** | Strict separation of `%` (`SYS_STATUS`) vs voltage (`valid`/`unverified`/`invalid`/`unavailable`) | Passed (`backend.test.js`, `verify_medicopter.js`) | Implemented & Verified | Bench `0.1V`/`3.01V` rejected as Invalid; `7.3V` unconfigured pack labeled `Battery State Unverified` |
| **1. Overview: Altitude MSL / AGL & Ground Speed** | `#dash-alt` (MSL) + source subtitle + AGL; `#dash-spd` (`fmtAlt`/`fmtSpeed`) | Passed (`verify_medicopter.js`) | Implemented & Verified | Respects metric/imperial toggle |
| **1. Overview: GPS Position, Quality & Sats** | `#dash-coords` blanks to `N/A` unless `isLiveGps === true`; classifies `Good`/`Moderate`/`Poor` | Passed (`verify_medicopter.js`) | Implemented & Verified | Null-island `(0,0)` with `No Fix` suppressed |
| **1. Overview: Live Drone Image Map Marker** | Leaflet `divIcon` using `aeron-actual-quadcopter-map-marker.png` inside `52px` white/blue frame + fallback | Passed (`verify_drone_map_marker.js`) | Implemented & Verified | Fixed `isFreshLiveHardwareTelemetry` checking nonexistent `snap.deviceWsOpen` instead of `wsStatusLabel`/`wsOpen` |
| **1. Overview: Mission, Hardware Preview & Recent Alerts** | Active mission card, first 4 of 8 hardware items, top 3 unresolved alerts | Passed (`verify_medicopter.js`) | Implemented & Verified | Fixed `Invalid` badge rendering amber instead of red and blocker text mislabeling |
| **2. Live GPS: Fix, Sats, HDOP, Quality & Freshness** | `#gps-quality-banner`, 7 live cards (`#gps-val-*`), independent `SUBSYSTEM_STALE_MS` (5 s) | Passed (`verify_medicopter.js`) | Implemented & Verified | `lat`/`lng`/`gpsRawAltMsl`/`gpsVelMs` gated on `!isGpsStale` |
| **2. Live GPS: Alt, Heading & Speed** | `#gps-val-alt`, `#gps-val-agl`, `#gps-val-hdg`, `#gps-val-spd`, `#gps-val-kmh` | Passed (`verify_medicopter.js`) | Partial (Minor) | `#gps-val-kmh` secondary box stays in `km/h` when imperial is active |
| **2. Live GPS: Map Layers, Follow, Center, Target, Overlays** | Esri Satellite / CartoDB Positron, `#btn-follow-drone`, `#btn-center-drone`, `#btn-set-target`, Route/Trail/Geofence | Passed (`verify_drone_map_marker.js`, `verify_medicopter.js`) | Implemented & Verified | Fixed Trail toggle missing buffered trail points and `setTarget` not clearing `activeMissionId` |
| **2. Live GPS: Sync with Mission Control** | Shared `#shared-map-card` reparented into `#gps-map-slot`; synced `#map-mission-select` | Passed (`verify_drone_map_marker.js`) | Implemented & Verified | Consistent state across both routes |
| **3. Telemetry: Altitude MSL/AGL, Speeds, Heading, Mode, Attitude** | `#tel-agl`, `#tel-msl`, `#tel-gspd`, `#tel-vspd`, `#tel-hdg`, `#tel-mode`, roll/pitch/yaw, source timestamps | Passed (`verify_medicopter.js`) | Implemented & Verified | Fixed `#tel-vspd` hardcoded `m/s` and added `*AtMs` timestamps to `altitudeSources` |
| **3. Telemetry: Battery Voltage, %, Current, Capacity & ETA** | Independent source + local timestamps; `remainingCapacityMah` & `estMinutes` remain `N/A` if absent | Passed (`verify_medicopter.js`) | Implemented & Verified | Zero fabricated ETA or battery percentage |
| **3. Telemetry: Motor RPM & History Charts** | 4-bar ESC RPM grid + 3 inline SVG sparklines (`#chart-alt`, `#chart-spd`, `#chart-volt`) | Passed (`verify_medicopter.js`) | Implemented & Verified | Displays `"RPM Not Available — ESC Telemetry Not Connected"` without ESC telemetry |
| **4. Mission Control: CRUD, Persistence & Selection** | MongoDB REST (`GET`/`POST`/`PUT`/`DELETE /api/missions`) + Socket.IO `mission:update` sync + queue UI | Passed (`backend.test.js`) | Implemented & Verified | Fixed `lat/lng = null/""` coercion to `0`, `PUT` `deviceId` drop, delete-during-edit stale form, and `_apiRequest` uncaught errors |
| **4. Mission Control: Dest Coords, Waypoints, Payload, Sequence** | Home + Dest waypoints auto-built, 7-step stage list, payload display, `#cmd-ack-banner` readiness | Passed (`verify_medicopter.js`) | Partial | Prior completed stages display `"Waiting"`; no multi-waypoint editor beyond Home + Destination |
| **4. Mission Control: Timeline, Exports & Safety Lock** | CSV/JSON log downloads, Clear log, 6 command buttons permanently disabled (`TELEMETRY_ONLY_LOCK`) | Passed (`backend.test.js`, `verify_medicopter.js`) | Implemented & Verified | Confirmed physically & via REST/Socket.IO lock |
| **5. Hardware Status: 1. ESP32 DevKit V1** | Gated on `/device` `wsOpen`, backend `Socket.IO` status, RSSI threshold | Passed (`verify_medicopter.js`) | Implemented & Verified | Verified against live Render device stream |
| **5. Hardware Status: 2. Pixhawk 2.4.8** | Gated on fresh MAVLink `HEARTBEAT` (`<= 5000 ms`) & `flightMode`/`armed` | Passed (`verify_medicopter.js`) | Implemented & Verified | Transitions to `Stale` / `Waiting for Data` accurately |
| **5. Hardware Status: 3. u-blox NEO-M8N GPS** | Gated on `lastGpsAt` (`<= 5000 ms`), `lat/lng !== null`, `gpsFix !== 'No Fix'` | Passed (`verify_medicopter.js`) | Implemented & Verified | Reports quality & HDOP/sat warnings |
| **5. Hardware Status: 4. Battery & Power Module** | Gated on pack verification (`valid`/`unverified`/`invalid`/`unavailable`) | Passed (`verify_medicopter.js`) | Implemented & Verified | Fixed red badge rendering for `Invalid` voltage |
| **5. Hardware Status: 5. FlySky FS-i6S** | Gated strictly on fresh `RC_CHANNELS.rssi` (`<= 5000 ms`) | Passed (`verify_medicopter.js`) | Implemented & Verified | Explicitly refuses Wi-Fi RSSI substitution |
| **5. Hardware Status: 6. ESC & Motors M1–M4** | Gated strictly on 4-element `ESC_TELEMETRY_1_TO_4.rpm` array | Passed (`backend.test.js`, `verify_medicopter.js`) | Implemented & Verified | Shows `Unavailable` when ESC telemetry absent |
| **5. Hardware Status: 7. AI Thinker ESP32-CAM** | Hardcoded standalone status (`Camera Not Connected`) | Passed (`verify_medicopter.js`) | Not Integrated (Honest Status) | Separate Wi-Fi camera not bridged in v1.0 |
| **5. Hardware Status: 8. SG90 Payload Servo** | Shows `SERVO_OUTPUT_RAW` PWM (`servoOutputsUs`) while keeping physical status `Not Reported` | Passed (`verify_medicopter.js`) | Implemented & Verified | Fixed gating so physical status honors `wsOpen && !isStale` |
| **6. Flight History: Session Creation, Persistence, Filters, Export** | Armed + climb/speed takeoff -> disarm persistence to MongoDB `flights`; local time table & filtered CSV | Passed (`backend.test.js`) | Implemented & Verified | Fixed false bench flight at 547m MSL, unique `flightId`, unit formatting, filtered & local-time CSV export |
| **7. Alerts: Generation, Dedup, Persistence, Resolution, Read** | MongoDB `alerts`, `condKey` + `inFlightRaises` dedup, Socket.IO `alert:new`/`alert:resolved`, `PATCH /read` | Passed (`backend.test.js`) | Implemented & Verified | Fixed local `telemetry_stale` alerts staying unresolved after live recovery |
| **8. Settings: Defaults, Auth, Expiry, Overrides, Diagnostics, Reset** | `MEDICOPTER_CONFIG` prod defaults, `POST /api/auth/login`, `sessionStorage` session, battery cells, home/geofence, Test, Reset | Passed (`verify_medicopter.js`) | Partial (Fixed Key Bugs) | Fixed expired token reload check, dead token clear on WS auth error, logout reset, Follow reset; `#set-refresh-ms` & `#set-map-layer` live swap remain minor gaps |

---

## C. Important Functions & Methods Inventory

### Backend (`backend/src/` & `backend/server.js`)
- **`createBackendApp(overrides)`** (`backend/server.js`): Wires Express, Helmet, CORS allowlist, `/api` rate limiter (`express-rate-limit`), HTTP upgrade router for `/device`, Socket.IO server, Mongoose manager, stale monitor interval, and graceful shutdown (`stop`).
- **`loadConfig(overrides)`** (`backend/src/config/environment.js`): Parses and validates environment variables (`PORT`, `MONGODB_URI`, `DEVICE_TOKEN`, `OPERATOR_TOKEN`, `OPERATOR_SESSION_SECRET`, `BATTERY_CELL_COUNT`, `ALLOWED_DEVICE_IDS`, `ALLOWED_ORIGINS`, intervals).
- **`createDatabaseManager(config)`** (`backend/src/config/database.js`): Connects Mongoose with `bufferCommands: false`, registers `TelemetrySample` inline with 24h TTL index (`86400s`), exposes non-overlapping `scheduleReconnect()` backoff timer, and sanitizes Mongoose errors (`sanitizeMongoError`).
- **`authenticateDeviceRequest(req, config)`** (`backend/src/middleware/device-auth.js`): Pre-upgrade validation checking `DEVICE_TOKEN` (timing-safe SHA-256 + `crypto.timingSafeEqual`) and `x-device-id` against `allowedDeviceIds`.
- **`issueOperatorSessionToken` / `verifyOperatorCredential` / `createRequireOperatorAuth`** (`backend/src/middleware/operator-auth.js`): Issues `v1.<payload>.<hmac>` HMAC-SHA256 operator tokens, blocks cross-use of `DEVICE_TOKEN` (`401 DEVICE_TOKEN_FORBIDDEN`), and gates protected `/api/*` and Socket.IO connections.
- **`validateAndNormalizeTelemetry(rawInput, options)`** (`backend/src/utils/telemetry-validator.js`): Rejects prototype-pollution keys, invalid numeric bounds, `null-island` no-fix coordinates, invalid RPM shapes, and evaluates pack-aware battery validity (`valid`/`unverified`/`invalid`/`unavailable`) + GNSS quality.
- **`createTelemetryService(...)`** (`backend/src/services/telemetry.service.js`): Tracks per-device state, timestamps, `devices` Map (`resolveKnownDevice` prevents arbitrary query pollution), overwrite protection for battery/GPS, 5-second `TelemetrySample` persistence, clock-skew-immune snapshots (`serverTimeMs`, `packetAgeMs`, `heartbeatAgeMs`, `*AgeServerMs`), and stale/heartbeat alerts.
- **`createAlertService(...)`** (`backend/src/services/alert.service.js`): Deduplicates condition alerts via `activeKeysByDevice` + `inFlightRaises` + MongoDB `findOne`, emits `alert:new`/`alert:resolved`, and updates MongoDB `alerts`.
- **`createFlightService(...)`** (`backend/src/services/flight.service.js`): Tracks confirmed armed airborne flights (`agl > 0.5` or `groundSpeed > 1.5`), completes on disarm, persists to MongoDB `flights`, and emits `flight:completed`.
- **`createMissionController(...)`** (`backend/src/controllers/mission.controller.js`): Enforces strict numeric validation (`parseStrictFinite`), unique sequential `OP-xxx` mission IDs, MongoDB CRUD, and `mission:update` broadcasts.
- **`createDeviceWebSocketServer` & `createDashboardSocket`** (`backend/src/websocket/`): Handles `/device` 20s ping/pong keepalive, sequential per-socket ingestion queue, duplicate connection replacement, `/socket.io` operator auth, and `TELEMETRY_ONLY_LOCK` command rejection.

### Frontend (`dashboard/js/`)
- **`MEDICOPTER_CONFIG`** (`dashboard/js/config.js`): Frozen default production endpoints (`https://medicopter-backend.onrender.com`) and `MEDICOPTER-01`.
- **`MedicopterUIHelpers`** (`dashboard/js/components/ui-helpers.js`): `escapeHtml`, `downloadFile`, `formatLocalTime`, `fmtAlt`, `fmtSpeed`, `renderSvgChart`.
- **`MedicopterChrome`** (`dashboard/js/components/header-sidebar.js`): `toggleSidebar`, `renderHeaderAndChrome`.
- **`MedicopterTelemetryService`** (`dashboard/js/telemetry-service.js`): Manages settings migration/sanitization, `sessionStorage` operator session lifecycle, `loginOperator`/`logoutOperator`/`_apiRequest`, Socket.IO subscriptions, `_applyDeviceStatus`, `applyBackendSnapshot`, mission REST/local CRUD, `testConnection`, 1s stale watchdog, `_buildHardwareComponents` (8 components), `getSnapshot`.
- **`MedicopterApp.init()`** (`dashboard/js/app.js`): Initializes Leaflet map, custom PNG drone marker (`createDroneIcon`, `attachDroneMarkerImageListeners`, `isFreshLiveHardwareTelemetry`), hash router, and DOM event listeners for all 8 pages.
- **8 Page Renderers** (`dashboard/js/pages/*-page.js`): `renderDashboardPage`, `renderGpsStrip`/`renderGpsPage`, `renderTelemetryPage`, `renderMissionsPage`, `renderHardwarePage`, `getFilteredFlights`/`renderHistoryPage`, `renderAlertsPage`, `syncSettingsForm`/`renderSettingsDiagnostics`.

### Firmware (`firmware/esp32_telemetry_bridge/esp32_telemetry_bridge.ino`)
- **`uartMavlinkTask(void* pvParameters)`**: Pinned FreeRTOS task on Core 1 reading Pixhawk UART2 (`57600` baud) cleanly even if Wi-Fi/WSS drops.
- **`handleMavlinkMessage(const mavlink_message_t& msg)`**: Decodes `HEARTBEAT`, `SYS_STATUS`, `BATTERY_STATUS`, `GPS_RAW_INT`, `GLOBAL_POSITION_INT`, `VFR_HUD`, `ATTITUDE`, `RC_CHANNELS`, `SERVO_OUTPUT_RAW`, `ESC_TELEMETRY_1_TO_4`.
- **`buildTelemetryJson()`**: Thread-safe `ArduinoJson` serialization enforcing null-on-missing and `BATTERY_CELL_COUNT` / `[6.0, 60.0]V` plausibility flagging.
- **`onCloudWebSocketEvent` / `startCloudWebSocketIfReady` & `onLocalWebSocketEvent` / `handleWiFiStateMachine`**: Dual Cloud WSS (SNTP sync + Root CA pinning + `x-device-token`/`x-device-id`) and Local WS (`8765`) transport handlers plus non-blocking exponential Wi-Fi/WS backoff.

---

## D. API & Transport Audit

| Endpoint / Channel | Method | Auth | Request Validation | Live Render Result (`2026-12-03`) | Local Test Result |
|---|---|---|---|---|---|
| `GET /` | `GET` | None | None | Not probed separately | Verified (`backend.test.js` codebase inspection) |
| `GET /health` | `GET` | None | `?strict=true` | `200` (`ok:true, ready:true, database.connected:true, MEDICOPTER-01 OPEN`) | `200` (`degraded` if DB down; `503` if `strict=true`) |
| `GET /health/ready` | `GET` | None | None | `200` (`ready:true, status:"ready"`) | `200` DB live / `503` DB down |
| `GET /api/health` | `GET` | None | `?strict=true` | `200` (`ok:true, ready:true`) | `200` |
| `GET /api/health/ready` | `GET` | None | None | `200` (`ok:true, ready:true`) | Verified via `health.routes.js` |
| `GET /api/auth/status` | `GET` | Optional | Parses header/Bearer | Not probed | Code verified (unused by frontend) |
| `POST /api/auth/login` | `POST` | Public (`apiLimiter`) | `token` / `password`; blocks `DEVICE_TOKEN` | Not invoked cleanly (requires secret) | `200` (`v1.` token) / `401` (`DEVICE_TOKEN_FORBIDDEN`) |
| `GET /api/devices` | `GET` | `requireOperatorAuth` | None | Unauth `401 OPERATOR_AUTH_REQUIRED` | `200` / `401` |
| `GET /api/devices/:deviceId/status` | `GET` | `requireOperatorAuth` | Checks known map | Blocked `401` unauth | `200` / `404 DEVICE_NOT_FOUND` |
| `GET /api/telemetry/latest` | `GET` | `requireOperatorAuth` | `query.deviceId` | Blocked `401` unauth | `200` (no map pollution for unknown IDs) |
| `GET /api/telemetry/history` | `GET` | `requireOperatorAuth` | `limit` int `1..500` | Blocked `401` unauth | `200` (MongoDB TTL or memory buffer) / `400` |
| `GET/POST/PUT/DELETE /api/missions` (`/:id`) | `GET/POST/PUT/DELETE` | `requireOperatorAuth` + `requireDb` | `validateMissionPayload` strict coords + enums | Unauth `GET` -> `401` | `201`, `200`, `400`, `404`, `503` (DB down) |
| `GET /api/flights` (`/:id`) | `GET` | `requireOperatorAuth` + `requireDb` | `limit` int `1..200` | Unauth `GET` -> `401` | `200`, `400`, `404`, `503` (DB down) |
| `GET /api/alerts`, `PATCH /api/alerts/:id/read` | `GET/PATCH` | `requireOperatorAuth` + `requireDb` | `limit` `1..200`, ID/ObjectId filter | Unauth `GET` -> `401` | `200`, `400`, `404`, `503` (DB down) |
| `POST /api/commands` | `POST` | `apiLimiter` | Rejects unconditionally | `403 TELEMETRY_ONLY_LOCK` | `403 TELEMETRY_ONLY_LOCK` |
| `GET /socket.io/socket.io.js` | `GET` | CORS | N/A | `200` (`153,518` bytes) | Verified |
| `WS /device` | Upgrade | `x-device-token` / `Bearer` + `x-device-id` | 16 KB limit, JSON schema, command lock | Live ESP32 `MEDICOPTER-01` OPEN (`7,287+` pkts) | `401` bad token, `403` bad `deviceId`, valid ingest & reconnect |
| `Socket.IO /socket.io` | WebSocket / Polling | `io.use` operator auth | Rejects `DEVICE_TOKEN` & `command` | Protected handshake live | Authenticated live stream, `command:ack` `REJECTED`, reconnect |

CORS check on `https://medicopter-backend.onrender.com/api/health` with disallowed `Origin: https://evil-example.invalid` returned `403 CORS_FORBIDDEN`.

---

## E. Hardware Integration Report (Eight Components)

| Component | Expected Telemetry | Actual Observed Telemetry | Status | Missing Info / Hardware Gaps | Physical Verification Required |
|---|---|---|---|---|---|
| **1. ESP32 DevKit V1** | `/device` WSS keepalive, Wi-Fi RSSI, `timestampMs` | Live `OPEN` on Render (`MEDICOPTER-01`), `RSSI: -29 to -35 dBm`, `7,287+` pkts | **Connected (Physical)** | Battery/flight endurance on BEC during high RF load | Verify voltage regulator thermal stability under prolonged telemetry + motor current draw |
| **2. Pixhawk 2.4.8** | `HEARTBEAT`, `ATTITUDE`, `VFR_HUD`, `GLOBAL_POSITION_INT` | Fresh `HEARTBEAT`, `STABILIZE`/`ALT_HOLD`, `DISARMED`, `547.0 m` MSL (`22:06:46` screenshot & `39–141 ms` Render `packetAgeMs`) | **Connected (Physical)** | Full-rate flight log (`GPS_RAW_INT` vs `GLOBAL_POSITION_INT`) under flight vibration | Confirm TELEM2 `SERIAL2_*` rates & EKF compass alignment outdoors away from magnetic interference |
| **3. u-blox NEO-M8N GPS** | `GPS_RAW_INT` (`fix_type`, sats, HDOP, `vel`, `alt`), `GLOBAL_POSITION_INT` | `DGPS (10 sats · Good Quality)` (`23.18303, 77.30136`, HDOP `1.11`, heading `193° SSW` in live screenshot) | **Connected (Physical)** | Compass declination / yaw accuracy check vs physical heading | Outdoors figure-eight compass calibration (`CompassMot`) & HDOP verification at hover |
| **4. Battery & Power Module** | `SYS_STATUS` &/or `BATTERY_STATUS` voltage, cell voltages `mV[]`, current, `%` | Earlier bench showed `0.1 V` (`invalid`) & `7.3 V` + `98–99%` (`unverified` / uncalibrated vs pack) | **Needs Calibration / Pack Config** | `BATTERY_CELL_COUNT` confirmation and calibrated power module divider; `remainingCapacityMah` / `estMinutes` null | Measure actual LiPo pack with a calibrated multimeter; configure ArduPilot `BATT_VOLT_MULT` / `BATT_AMP_PERVLT` and set `BATTERY_CELL_COUNT` |
| **5. FlySky FS-i6S Transmitter** | `RC_CHANNELS.rssi` (explicitly never Wi-Fi RSSI) | Pixhawk reported `rssi == 255` (unavailable -> `rssiDbm: null`, status `Unavailable`) | **Unavailable in Telemetry** | FS-i6S / RX RSSI channel forwarding (`RC_CHANNELS.rssi` not fed by iBUS/PPM wiring or RX config) | Physically verify RC stick calibration, failsafe RTL switch, and RSSI channel mapping in Mission Planner |
| **6. ESC & Motors (M1–M4)** | `ESC_TELEMETRY_1_TO_4` per-motor RPM | Standard PWM ESCs without BLHeli/DShot bi-directional telemetry (`rpm: null`) | **Unavailable (Hardware Absence)** | No digital ESC telemetry line to Pixhawk | Physical props-off motor spin direction, ESC endpoint calibration, and thrust bench test |
| **7. AI Thinker ESP32-CAM** | Dedicated RTSP/MJPEG stream or camera heartbeat | No camera integration (`Camera Not Connected`) | **Not Connected / Not Integrated** | Separate hardware IP/stream endpoint not bridged in v1.0 | Standalone power, Wi-Fi bandwidth coexistence test with ESP32 bridge, and UI viewer if added later |
| **8. SG90 Payload Servo** | `SERVO_OUTPUT_RAW` (`ch1..8` PWM) + separate physical switch feedback | Receives PWM (`servoOutputsUs`), physical confirmation strictly `'Not Reported'` | **PWM Only (No Physical Feedback)** | Limit switch or optical confirmation sensor on release latch | Bench verify servo travel endpoints via RC aux channel and add feedback microswitch if physical confirmation is required |

---

## F. Database Report (`MongoDB Atlas` + Mongoose)

- **Models & Collections**:
  1. `Mission` (`backend/src/models/Mission.js` -> `missions`): `missionId` (unique index), `deviceId` (indexed), `title`, `destinationName`, `lat` (`-90..90`), `lng` (`-180..180`), `payloadName`, `priority`, `status` enum, `waypoints[]`, `events[]`, timestamps.
  2. `Flight` (`backend/src/models/Flight.js` -> `flights`): `flightId` (unique index), `deviceId` (indexed), `missionCode`, `destination`, `startedAt`/`endedAt`, `durationSec >= 1`, `maxAltitude`, `maxSpeed`, `minVoltage`, `batteryEndPct`, `outcome`, `trailPointsCount`, `waypoints[]`, `payloadStatus`, timestamps.
  3. `Alert` (`backend/src/models/Alert.js` -> `alerts`): `alertId` (unique index), `deviceId` (indexed), `condKey` (indexed), `resolved` (indexed), `read` (indexed), `level` (`info|warning|critical`), `title`, `message`, `resolvedAt`, `resolvedDate`, `readAt`, `relatedHardware`, `relatedMission`, timestamps.
  4. `TelemetrySample` (`backend/src/config/database.js:73-103` -> `telemetry_samples`): `deviceId` (indexed), `recordedAt` (`index: { expires: 86400 }` -> **24-hour TTL retention**), kinematics, battery, GPS, Wi-Fi RSSI. Sampling gated in `telemetry.service.js:350` at `TELEMETRY_SAMPLE_MS` (`5000 ms` default).
- **Persistence & Reconnection Verification**:
  - Live Render Atlas status: `database.configured: true`, `connected: true`, `ready: true`, `status: "connected"`, `error: null`.
  - Ephemeral `mongod` test (`backend.test.js`): Verified `503 DB_UNAVAILABLE` fail-fast (`bufferCommands: false`), reconnect scheduler timer behavior, Mission CRUD persistence/404 delete check, confirmed Flight creation only on real climb/speed + disarm (bench arming at `547 m` MSL blocked cleanly), Alert persistence & resolution, `PATCH /read`, and `TelemetrySample` creation/query.
- **Database Schema Note**: `TelemetrySample` works identically at runtime via `dbManager.getTelemetrySampleModel()`, though its schema is defined inside `database.js` rather than `backend/src/models/TelemetrySample.js`. Also, high-volume queries would benefit later from compound indexes (`{ deviceId: 1, recordedAt: -1 }`, `{ deviceId: 1, createdAt: -1 }`).

---

## G. Security Report

- **Credential Separation & Storage**:
  - `DEVICE_TOKEN`: Used exclusively by `/device` WebSocket upgrades; rejected (`401 DEVICE_TOKEN_FORBIDDEN`) if submitted to operator login or `/api/*` endpoints.
  - `OPERATOR_TOKEN`: Never stored in `dashboard/` code; entered at runtime in Settings `#set-operator-token` (`password` input) and exchanged for HMAC-SHA256 `v1.` session tokens (`12h` default TTL) kept solely in browser `sessionStorage`.
  - `timingSafeTokenMatch`: Normalizes token lengths with SHA-256 and uses `crypto.timingSafeEqual`.
- **Transport, Origin & Abuse Controls**:
  - ESP32 Cloud mode verifies Render's TLS certificate against `root_ca.h` (`ISRG Root X1`, `GTS Root R1`, `GTS Root R4`) using NTP UTC sync (`configTime`), with **zero** `setInsecure()` fallbacks.
  - `helmet` security headers, explicit `ALLOWED_ORIGINS` CORS enforcement (`403 CORS_FORBIDDEN` verified live on Render), `64kb` JSON limit, `16KB` WS payload limit, prototype-pollution key rejection, and `180 req / 60s` API rate limiting (`express-rate-limit`).
- **Gitignore & Secret Scan Verification**:
  - Verified via `git check-ignore -v`: `backend/.env` (`backend/.gitignore:2`), `firmware/esp32_telemetry_bridge/secrets.h` (`firmware/esp32_telemetry_bridge/.gitignore:2`). Root `.gitignore` hardened with `!.env.example`, `secrets.local.h`, `*.pem`, `*.key`, `*.p12`, `npm-debug.log*`.
  - Sanitized secret scan across all `66` tracked and candidate untracked repository files found **0 exposed credentials** and **0 conflict markers**. Test suites use synthetic tokens only and reset `batteryCellCount: null` cleanly.
- **Security Warnings Remaining**:
  1. `/health` and `/api/health` are unauthenticated (required by Render `healthCheckPath`) and expose connected `deviceId`s, `wifiRssiDbm`, packet count, and sanitized `database.error` strings.
  2. `POST /api/auth/login` shares the global 180 req/min rate limit rather than a stricter per-IP login brute-force cap, and accepts an active `v1.` session token to renew a session without re-entering `OPERATOR_TOKEN`.
  3. `/device` WebSocket lacks per-second message rate throttling beyond `16 KB` max payload + sequential queueing.
  4. If `OPERATOR_SESSION_SECRET` is omitted in deployment, `deriveSigningKey` falls back to hashing `OPERATOR_TOKEN` without warning; ensure `OPERATOR_SESSION_SECRET` is explicitly set in Render (`render.yaml` marks `sync: false`).

---

## H. Testing Report

| Check / Command | Outcome | Exit Code | Notes |
|---|---|---|---|
| `cd backend && npm test` | **PASSED** (`[ALL BACKEND TESTS PASSED]`, cases `0`–`11` + Phase 8 regression tests) | `0` | Ran post-final-edit against ephemeral `mongod` + offline `failServer` |
| `node tests/verify_medicopter.js` | **PASSED** (`13` JS files, `2` inline scripts, `170` DOM IDs, all 8 pages, Cloud/CORS/Auth/E2E) | `0` | Ran post-final-edit; `17/17 OK` HTTP checks on `localhost:8787` |
| `node tests/verify_drone_map_marker.js` | **PASSED** (`[ALL DRONE MAP MARKER TESTS PASSED]`) | `0` | Verified `607,803`-byte PNG signature, CSS badge rules, mock Leaflet lifecycle, `HTTP 200` on `:8787` |
| JS Syntax Check (`node --check` on all `.js` files) | **PASSED** | `0` | Zero syntax errors across `backend/` + `dashboard/` + `tests/` |
| `arduino-cli.exe compile --fqbn esp32:esp32:esp32doit-devkit-v1` (Cloud Mode) | **PASSED** (`905,203` B flash `69%`, `47,760` B RAM `14%`) | `0` | Compiled post-final-edit with `secrets.example.h` (`BRIDGE_MODE_CLOUD`) |
| `arduino-cli.exe compile --fqbn esp32:esp32:esp32doit-devkit-v1` (Local Mode) | **PASSED** (`940,355` B flash `71%`, `49,976` B RAM `15%`) | `0` | Compiled post-final-edit with `BRIDGE_MODE_LOCAL` |
| Live Render Endpoint Verification (`https://medicopter-backend.onrender.com`) | **PASSED** (`/health`, `/health/ready`, `/api/health`, `/api/health/ready`, `/socket.io/socket.io.js` -> `200`; protected APIs -> `401`; `/api/commands` -> `403`; bad Origin -> `403`) | `0` | Non-destructive read-only HTTPS verification against live Render + Atlas |
| `git diff --check` | **PASSED** | `0` | Zero trailing whitespace / conflict markers |
| Sanitized Secret & Conflict Scan (`66` files) | **PASSED** (`0` findings) | `0` | Excluded secrets files verified ignored |
| Live Interactive Chrome DevTools DOM Check (`browser` subagent) | **NOT RUN (DevTools Unavailable)** | N/A | Earlier check reported missing `DevToolsActivePort`; verified visually instead via user's live `22:06:46` Render+ESP32 screenshot + unit/E2E DOM harness |

---

## I. Problems Found and Fixed

1. **Missing `serverTimeMs` / `packetAgeMs` / `heartbeatAgeMs` / `*AgeServerMs` Regression in Backend Telemetry**:
   - *Root Cause*: Earlier local edits replaced server-relative age fields in `buildDeviceStatus`/`buildSnapshot`, re-exposing browser-to-Render clock skew.
   - *Files*: `backend/src/services/telemetry.service.js`, `backend/tests/backend.test.js`.
   - *Fix & Verification*: Restored all server-age fields while retaining new hardware source metadata; verified in `backend.test.js` (`5e`) and `verify_medicopter.js` (`Regression 1`).
2. **False Airborne Flight Sessions When Bench-Armed at 547m MSL**:
   - *Root Cause*: `isAirborneEvidence` checked raw MSL `s.altitude > 1.0`, which is always true at Bhopal elevation (~544–547 m).
   - *Files*: `backend/src/services/flight.service.js`, `backend/tests/backend.test.js`.
   - *Fix & Verification*: Restricted takeoff detection to `agl > 0.5` or `groundSpeed > 1.5`, made `flightId` collision-safe, and verified 0 flights recorded on `547.0 m` MSL bench arm/disarm cycle (`backend.test.js` `9`).
3. **Unknown `deviceId` Query Polluting `devices` Map**:
   - *Root Cause*: `getLatestSnapshot(deviceId)` and offline `getTelemetryHistory` called `ensureDevice(deviceId)` unconditionally.
   - *Files*: `backend/src/services/telemetry.service.js`, `backend/tests/backend.test.js`.
   - *Fix & Verification*: Added `resolveKnownDevice()` checking `devices` / `allowedDeviceIds`; verified `/api/telemetry/latest?deviceId=ghost-probe-device` does not add to `/api/devices`.
4. **Mission `lat`/`lng` `null`/`""` Coercion & Dropped `deviceId` on `PUT`**:
   - *Root Cause*: `Number(null)` and `Number("")` evaluate to `0`; `updateMission` omitted `d.deviceId`.
   - *Files*: `backend/src/controllers/mission.controller.js`, `backend/tests/backend.test.js`.
   - *Fix & Verification*: Added `parseStrictFinite()` and `d.deviceId` copy; verified `{ lat: null, lng: '' }` returns `400`.
5. **Over-Voltage `> 60V` Falling Through as `Unavailable` & Baro Source Misattribution**:
   - *Root Cause*: `voltageStatus` checked `<= MAX_PLAUSIBLE_BATT_V`, and `altitudeSource` could report `'Barometric'` without using `baroAlt`.
   - *Files*: `backend/src/utils/telemetry-validator.js`.
   - *Fix & Verification*: Classified all candidate voltages `> 0` failing plausibility as `'invalid'`, and aligned `altitude` fallback with `altitudeSource`; verified by `backend.test.js`.
6. **Live Map Marker Misclassified as `(LAST KNOWN POSITION)` & PNG Wiring**:
   - *Root Cause*: `isFreshLiveHardwareTelemetry()` checked nonexistent `snap.deviceWsOpen` instead of `snap.wsStatusLabel === 'OPEN'` / `snap.health.connection.wsOpen`, and browser screenshot (`22:06:46`) predated `.png` + cache-buster update.
   - *Files*: `dashboard/js/app.js`, `dashboard/index.html`, `dashboard/assets/css/dashboard.css`, `tests/verify_drone_map_marker.js`.
   - *Fix & Verification*: Updated `wsOpen` check, wired `./assets/images/aeron-actual-quadcopter-map-marker.png`, bumped assets to `?v=20261203-3`; verified by `verify_drone_map_marker.js`.
7. **Frontend Session, State Sync, Stale Alert & UI Rendering Bugs**:
   - *Root Cause*: Constructor accepted expired `sessionStorage` sessions; Socket.IO auth error retained dead token; `logoutOperator()` kept `LIVE HARDWARE` briefly; `_apiRequest()` lacked `try/catch`; `setTarget()` kept `activeMissionId`; `applyBackendSnapshot()` computed `packVerified` before updating `validCellsMv` and failed to clear `LOCAL-*` `telemetry_stale` alerts; Servo card ignored `wsOpen && !isStale`; `Invalid` battery badge rendered amber instead of red; Telemetry vertical speed & Flight History ignored imperial units; History CSV ignored filters and exported UTC; Trail toggle didn't sync buffered points; Mission edit state survived deleting the edited mission; Reset didn't reset `followDrone`; `altitudeSources` omitted `*AtMs`.
   - *Files*: `dashboard/js/telemetry-service.js`, `dashboard/js/app.js`, `dashboard/js/pages/{dashboard,hardware,telemetry,history}-page.js`, `dashboard/js/config.js`, `tests/verify_medicopter.js`.
   - *Fix & Verification*: All fixed cleanly and covered by `verify_medicopter.js`.
8. **Firmware Placeholder Token / Stale RC RSSI, Docs, `.gitignore` & Test Isolation**:
   - *Root Cause*: Firmware kept stale `hasRssi` when `RC_CHANNELS.rssi == 255` and didn't ignore `REPLACE_WITH_STRONG_64_CHAR_HEX_TOKEN`; `verify_medicopter.js` lacked `HEAD` Request 6–7 checks and `.env` isolation (`batteryCellCount: null`); docs omitted active `/device` fields & `secrets.h` mode override note; root `.gitignore` lacked `!.env.example`; `config.js` had trailing EOF newline.
   - *Files*: `firmware/esp32_telemetry_bridge/esp32_telemetry_bridge.ino`, `firmware/esp32_telemetry_bridge/README.md`, `backend/contracts/telemetry-websocket.md`, `docs/testing-guide.md`, `.gitignore`, `tests/verify_medicopter.js`, `backend/tests/backend.test.js`.
   - *Fix & Verification*: Fixed cleanly, re-compiled both ESP32 modes via `arduino-cli` (`exit 0`), and passed all test suites + secret/whitespace scans.

---

## J. Remaining Limitations

### Software Technical Debt (Non-Blocking for v1.0 Telemetry)
- **Local Firmware Mode Incompatibility with Frontend**: `BRIDGE_MODE_LOCAL` (`ws://<ESP32_IP>:8765`) compiles cleanly for diagnostics, but `dashboard/` only connects via Socket.IO to `backend/` (no raw browser WS mode).
- **Firmware Subsystem Timeout Aging**: Other fields besides RC RSSI (`hasHeartbeat`, `hasEscRpm`, `hasServoRaw`, `hasGpsRawAlt`, `hdop`) are not timed out independently inside `.ino` if a single MAVLink message stops while others continue; additionally `.ino` is slightly ahead of what is currently flashed on the bench ESP32 until re-flashed.
- **Dashboard Minor UI/UX Gaps**: `#set-refresh-ms` setting is unused; `#set-map-layer` doesn't swap live Leaflet tile layers until reload; completed Mission stage rows show `"Waiting"`; Flight History / Alert detail panels lack close buttons; `markAllAlertsRead` fires parallel `PATCH` calls; `dashboard/assets/images/aeron-actual-quadcopter-map-marker.png` (`607.8 KB`) could be downscaled later for faster mobile load.
- **Backend Structural Enhancements**: Inline `TelemetrySample` schema in `database.js` could move to `src/models/TelemetrySample.js`; missing compound MongoDB indexes (`{ deviceId: 1, recordedAt: -1 }`, `{ deviceId: 1, createdAt: -1 }`); `/api/auth/login` lacks a tighter per-route rate limit; `/device` WS lacks per-second message rate capping; partial `editMission()` in `dashboard/js/telemetry-service.js` omits `waypoints`, dropping the Home waypoint on destination edits until multi-waypoint editing is added.

### Physical Calibration & Hardware Integration Required
- Power-module calibration (`BATT_VOLT_MULT` / `BATT_AMP_PERVLT`) + multimeter check + `BATTERY_CELL_COUNT` configuration to transition from `Battery State Unverified` (`7.3 V` / `98%`) to `Verified`.
- RC RSSI wiring/parameter setup for **FlySky FS-i6S**, digital ESC telemetry hardware if motor RPM is desired, physical latch feedback switch if **SG90** physical confirmation is required, and separate integration if **ESP32-CAM** live video is desired later.
- Outdoor flight-line range/failsafe/compass verification (`CompassMot`, props-off motor spin check).

---

## K. Final Readiness Assessment

| Subsystem | Readiness | Basis |
|---|---|---|
| **Frontend (`dashboard/`)** | **Ready for Live Telemetry Monitoring (Pending Deployed/Refreshed Browser Session)** | All 8 pages verified against DOM/CSS/JS specs and live/E2E data; PNG marker & Socket.IO auth verified locally; minor settings UX debt remains |
| **Backend (`backend/`)** | **Production-Ready for Telemetry-Only v1.0** | Live on Render (`200` health/readiness), strict operator/device token isolation (`401`/`403`), CORS/Helmet/rate-limiting active, telemetry-only command lock enforced |
| **Database (`MongoDB Atlas`)** | **Connected & Verified** | Live Render connection `connected: true, ready: true`; all 4 collections operational (`24h` TTL active on `telemetry_samples`); CRUD & flight persistence tested on ephemeral `mongod` |
| **Firmware (`esp32_telemetry_bridge`)** | **Code Complete & Verified via Dual Compilation** | Both Cloud (`905,203 B`) and Local (`940,355 B`) modes compile cleanly (`exit 0`); physical ESP32 currently running an earlier build online on Render |
| **Live Telemetry Pipeline** | **Operational End-to-End** | Confirmed real Pixhawk -> ESP32 -> Render `wss://.../device` (`7,287+` packets, `39–141 ms` age) -> Socket.IO -> Dashboard (`23.18303, 77.30136`, DGPS 10 sats) |
| **Physical Flight Readiness** | **Not Flight-Ready Without Bench/Field Checks** | Battery/power module requires calibration (`Unverified` pack), RC RSSI & ESC telemetry are unavailable, and telemetry-only control leaves full flight control on FlySky FS-i6S |
| **Security** | **Hardened for v1.0 (Zero Leaked Secrets)** | `0` credentials in tracked/candidate files; `.env` & `secrets.h` verified gitignored; TLS Root CA pinned; HMAC operator sessions |
| **Overall Production Deployment** | **Ready to Publish Software Improvements to `main`** | All automated backend, E2E, marker, syntax, dual firmware, and security preflight tests pass; pushing `main` will deploy backend updates if Render auto-deploy is linked |
