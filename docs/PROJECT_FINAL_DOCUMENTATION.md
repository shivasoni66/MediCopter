# MEDICOPTER — Project Final Documentation

## 1. Project Overview

**MEDICOPTER** is an integrated medical drone monitoring and medicine-delivery management platform linking four components:

1. **Operator Web Dashboard (`dashboard/`)** — Ground control, telemetry inspection, live video feed, medicine request review, delivery operations, flight history, alerts, and system diagnostics.
2. **Cloud & Local Backend Relay (`backend/`)** — Authenticated Node.js/Express REST API, WebSocket relays (`/device` and `/camera`), and Socket.IO servers (`/socket.io` and `/patient`) backed by MongoDB Atlas and Firebase Admin.
3. **Patient Mobile App (`patient_app/`)** — Flutter Android application enabling Firebase phone-OTP sign-in, medicine request submission, linked delivery tracking on live maps, and delivery history/notifications.
4. **Onboard Aircraft Electronics (`firmware/`)** — Pixhawk 2.4.8 MAVLink bridge on ESP32 DevKit V1 (`firmware/esp32_telemetry_bridge/`) and standalone AI Thinker ESP32-CAM video streamer (`firmware/esp32_cam_stream/`).

> **Strict Telemetry-Only Safety Policy (`TELEMETRY_ONLY_LOCK`)**
> MEDICOPTER operates strictly in **telemetry-only** monitoring mode:
> - Backend `POST /api/commands` returns HTTP `403 TELEMETRY_ONLY_LOCK`.
> - Dashboard and patient Socket.IO `command` events return `accepted: false` (`TELEMETRY_ONLY_LOCK`).
> - Dashboard command buttons remain permanently disabled.
> - `/device` and `/camera` WebSockets reject command frames; ESP32 firmware never transmits MAVLink arm, disarm, motor, takeoff, RTL, or mission-upload frames to Pixhawk.
> - Aircraft flight and SG90 payload-release servo control remain physically under the human pilot on the **FlySky FS-i6S** RC transmitter.

---

## 2. Main Features

| Domain | Capabilities Implemented |
|---|---|
| **Live Drone Telemetry** | Real-time 500 ms telemetry cadence over `/device` WSS: flight stage, mode, armed state, MSL/AGL altitude, speed, attitude, GPS fix/satellites/HDOP/quality, geofence distance, pack-aware battery voltage validity, RC RSSI/channels, M1–M4 PWM, and ESC RPM when connected |
| **IR Medicine Payload Status** | Digital active-LOW GPIO33 sensing (`LOW = PRESENT`, `HIGH = ABSENT`, 200 ms debounce, 2 s keepalive); backend separates input connectivity, reading validity, and 5 s staleness so disconnected/invalid/stale states render `UNKNOWN`/`STALE` rather than guessing |
| **Live Video Streaming** | Standalone AI Thinker ESP32-CAM (`OV2640`) streams JPEG frames (`QVGA 320x240`, `q=14`, max `4 FPS`, `65,536 B`) over TLS `WSS /camera` on demand (`START_STREAM` only when an authenticated operator views `#/live-video`; `STOP_STREAM` on exit/disconnect) |
| **Medicine Requests** | Patients submit validated medicine requests (`medicineName`, `strength`, `medicineForm`, `quantity`, `quantityUnit`, `deliveryAddress`, `locality`, 6-digit Indian `pinCode`, optional `landmark`); operators filter, review, approve, reject, or fulfill/cancel unlinked requests |
| **Delivery Operations** | Operators link `approved` medicine requests with saved compatible missions and authorized devices (`MEDICOPTER-01`) after explicit address verification; atomic backend updates prevent concurrent double-booking and synchronize request fulfillment (`completed`) or reassignment eligibility (`cancelled`) |
| **Patient Tracking** | Authenticated patients receive scoped REST and `/patient` Socket.IO room updates showing request timelines and live/stale/offline drone tracking without exposing unowned patient records |
| **Safety, Localization & Audit** | 24-hour TTL `telemetry_samples`, deduplicated condition alerts (server-confirmed Mark Read / Mark All Read), airborne+disarm flight logging, EN/HI bilingual UI, Light/Dark themes, and strict cross-role credential separation |

---

## 3. Technology Stack

| Layer | Technology & Runtime Versions |
|---|---|
| **Backend** | Node.js `v24.11.0`, Express `^4.21.2`, Mongoose `^8.9.5`, `ws` `^8.18.0`, Socket.IO `^4.8.1`, `firebase-admin`, `helmet`, `cors`, `express-rate-limit`, `dotenv` |
| **Database** | MongoDB Atlas (`missions`, `flights`, `alerts`, `patients`, `medicine_requests`, `deliveries`, `telemetry_samples` 24h TTL) |
| **Operator Dashboard** | Vanilla ES6+ JavaScript SPA, HTML5, CSS (`dashboard/assets/css/dashboard.css` design tokens + Tailwind Play CDN), Leaflet `1.9.4` (Esri World Imagery & CartoDB Positron / OSM), Socket.IO client, `Inter` + `JetBrains Mono` + `Material Symbols Outlined` |
| **Patient App** | Flutter `3.50.2` (stable), Dart `3.14.2`, Riverpod `^3.5.0`, GoRouter `^18.1.5`, Dio `^5.11.1`, `socket_io_client` `^3.1.6`, `flutter_map` `^8.4.0`, `firebase_core`, `firebase_auth`, `flutter_secure_storage` |
| **Firmware** | Arduino ESP32 Core `4.0.0`, `MAVLink` `2.0.36`, `ArduinoJson` `7.4.3`, `Links2004/WebSockets` `2.7.2`, native ESP32 `WiFi`, `esp_camera`, `WiFiClientSecure` |
| **Hosting** | Cloud Backend on Render (`https://medicopter-backend.onrender.com`), Operator Dashboard on Cloudflare Pages (`https://medicopter.pages.dev`) |

---

## 4. System Architecture

```text
  +--------------------+        UART2 57600         +------------------------+
  | Pixhawk 2.4.8      | -------------------------> | ESP32 DevKit V1        |
  | (ArduCopter)       |   GPIO16 RX / GPIO17 TX    | Telemetry Bridge       |
  +--------------------+                            | + IR Sensor (GPIO33)   |
                                                    +-----------+------------+
  +--------------------+                                        | wss://<HOST>/device
  | AI Thinker         |                                        |
  | ESP32-CAM (OV2640) | --- wss://<HOST>/camera ---------------+
  +--------------------+   (START_STREAM / STOP_STREAM)         |
                                                                v
  +--------------------+   Firebase Phone Auth      +------------------------+
  | Patient Flutter    | <========================> | Render Backend         |
  | App (Android)      |   REST + Socket.IO         | Express + ws + IO      |
  +--------------------+   (/api/patient + /patient)| + MongoDB Atlas        |
                                                    +-----------+------------+
                                                                ^
                                                                | Operator Session HMAC
                                                                | REST + /socket.io
                                                    +-----------+------------+
                                                    | Cloudflare Dashboard   |
                                                    | 9-Route Operator SPA   |
                                                    +------------------------+
```

---

## 5. Dashboard Architecture (`dashboard/`)

- **Routing & Navigation**: Hash router (`dashboard/js/app.js`) serving nine top-level sidebar routes:
  1. `#/dashboard` — Overview (6 KPI cards including IR `Medicine Payload`: `PRESENT`/`ABSENT`/`UNKNOWN`/`STALE`, shared live Leaflet map, active mission summary, 4 hardware preview rows, top 3 unresolved alerts)
  2. `#/gps` — Live GPS Tracking (7 live metric cards, quality & geofence banners, shared Leaflet map with layer switching, follow/center controls, trail/route/geofence overlays)
  3. `#/telemetry` — Drone Telemetry (altitude MSL/AGL, vertical/ground speeds, attitude roll/pitch/yaw, battery voltage/current/%, ESC M1–M4 RPM, SVG history sparklines)
  4. `#/missions` — Mission Control workspace with **three internal tabs**:
     - `Operations` (Stage Stepper showing `Completed` timestamps / `Current` / `Upcoming`, saved mission presets & CRUD, mission log export, locked command buttons)
     - `Medicine Requests` (`dashboard/js/pages/medicine-requests-page.js`: filters, search, summary counts, pagination, timeline, masked patient phone, review/approve/reject actions)
     - `Delivery Operations` (`dashboard/js/pages/delivery-operations-page.js`: active/historical deliveries table + transition workflow `assigned -> approved -> dispatched -> in_transit -> arrived -> completed | cancelled`, plus New Delivery Assignment form requiring explicit checkbox destination verification)
  5. `#/live-video` — Standalone Live Video page directly beneath Mission Control (`Backend WSS Relay` mode & states `Offline`, `Connecting`, `Connected`, `LIVE`, `Stale`, `Error`, plus optional local-HTTP `mDNS` fallback mode)
  6. `#/hardware` — 8-component hardware monitor (ESP32 Bridge, Pixhawk, GPS, Battery Power Module, FlySky RC, SimonK ESC/Motors, ESP32-CAM, SG90 Payload Servo + IR payload summary)
  7. `#/history` — Flight History (real armed+airborne->disarm flights with slide/detail drawer and Close / `Escape` support)
  8. `#/alerts` — Alerts & Notifications (grouped filters, detail drawer with loading/empty/close states, `Mark Read`, server-confirmed `Mark All as Read` reporting partial failures cleanly)
  9. `#/settings` — Operator sign-in, backend REST/WS URLs, home base & geofence configuration, battery cell count, unit toggle, polling `refreshMs` lifecycle setting (`0` or `1000..60000 ms` with timer cleanup), and live connection diagnostics
- **Design System**: Consistent `.mc-*` CSS classes (`dashboard/assets/css/dashboard.css`) enforcing `12/14/16/20/24/28 px` type hierarchy, `400/500/600` weights, tabular numerals on metrics, zero horizontal overflow across desktop/tablet/mobile, full English/Hindi i18n (`dashboard/js/i18n.js`), and Light/Dark themes.

---

## 6. Backend Architecture (`backend/`)

- **Entry & Middleware (`backend/server.js`)**: `trust proxy = 1`, Helmet security headers, strict CORS allowlist (`ALLOWED_ORIGINS`), `64 kb` JSON limit, tiered `express-rate-limit` protections (global `/api`, stricter `/api/auth/login` failed-attempt limiter, `/api/auth/status`, `/api/patient/auth`, and `POST /api/patient/medicine-requests`), and sanitized global error handler (`error-handler.js`).
- **Authentication**:
  - **Device `/device`** (`device-auth.js`): SHA-256 `timingSafeEqual` check against `DEVICE_TOKEN` + `ALLOWED_DEVICE_IDS`, rejecting HTTP 401/403 before WebSocket upgrade.
  - **Camera `/camera`** (`camera-auth.js`): Independent SHA-256 `timingSafeEqual` check against `CAMERA_TOKEN` + `ALLOWED_CAMERA_IDS` (`MEDICOPTER-01`).
  - **Operator** (`operator-auth.js`): `POST /api/auth/login` exchanges `OPERATOR_TOKEN` for an HMAC-SHA256 signed `v1.<payload>.<sig>` session token (12h TTL); explicitly blocks cross-use of `DEVICE_TOKEN` and `CAMERA_TOKEN` (`401`).
  - **Patient** (`patient-auth.js`): Firebase Admin `verifyIdToken(..., checkRevoked=true)` + verified E.164 phone lookup & atomic first-login UID linking on `patients`, fail-closed when Firebase Admin credentials are absent (`503`).
- **Concurrency & Data Integrity**:
  - `Deliveries` enforce partial unique indexes (`uniq_active_patient_delivery`, `uniq_active_device_delivery`, `uniq_active_request_delivery`) plus atomic claim on `MedicineRequest` (`deliveryId: null`), mission pre/post verification, and rollback cleanup on error.
  - `updateRequestStatus()` uses atomic `findOneAndUpdate` checking expected `status` and `deliveryId` consistency; delivery completion sync matches `{ requestId, status: 'approved', deliveryId }` so stale deliveries cannot alter newer links.
- **WebSocket Protections (`ws-rate-limiter.js`)**: Bounded per-device and per-IP rate limiting tuned for 500 ms telemetry cadence and camera FPS/byte caps with cleanup on close.

---

## 7. Patient App Architecture (`patient_app/`)

- **Routing & State (`lib/`)**: `GoRouter` + Riverpod (`authProvider`, `deliveryProvider`, `medicineRequestsProvider`, `notificationsProvider`).
- **API & Realtime**: `PatientApiService` (`Dio` + automatic single-flight token refresh on `PATIENT_TOKEN_EXPIRED`, 20 s connect/receive timeouts, safe no-retry on medicine request submission timeouts) paired with `SocketIoPatientClient` on namespace `/patient` (automatic token refresh on reconnect, out-of-order monotonic state reconciliation).
- **Security**: `AppConfig.sanitizeBaseUrl()` rejects non-HTTPS or private/loopback URLs in release builds (`kReleaseMode`), Demo mode (`PATIENT_APP_MODE=demo`) is stripped unless `kDebugMode`, `AndroidManifest.xml` disables cleartext HTTP and ADB backup, and Gradle `build.gradle.kts` fails closed if a dedicated Android upload keystore is not configured.

---

## 8. Hardware & Camera Streaming Architecture (`firmware/`)

- **Board A — Telemetry Bridge (`firmware/esp32_telemetry_bridge/`)**:
  - FreeRTOS task pinned on Core 1 reads Pixhawk `TELEM2` UART2 (`GPIO16` RX / `GPIO17` TX @ `57600` baud) cleanly even if Wi-Fi drops.
  - Debounced digital active-LOW IR sampling (`GPIO33`, `200 ms` debounce, `2 s` keepalive) populates `payload` (`medicineStatus`, `sensorConnected`, `sensorValid`, `sensorMode`, `lastUpdatedAt`/`sampleAgeMs`, `lastChangedAt`/`changedAgoMs`).
  - `handleWifiStateMachine()` provides non-blocking Wi-Fi station reconnection with compile-time `secrets.h` credentials and exponential backoff (`1 s` to `30 s`) without blocking Core 1 UART telemetry parsing or forcing MCU reboots.
- **Board B — Standalone Camera (`firmware/esp32_cam_stream/`)**:
  - Firmware `medicopter-esp32-cam-v1.0.0` runs independently on AI Thinker ESP32-CAM (`OV2640`) over HTTPS/WSS (`CAMERA_TOKEN`, Root CA TLS verification).
  - Maintains low-overhead heartbeat when viewer count is `0`, starts camera capture (`QVGA`, `q=14`, `<= 4 FPS`) only when Render sends `START_STREAM`, and pauses capture on `STOP_STREAM`.

---

## 9. Telemetry Data Flow Summary

1. Pixhawk 2.4.8 emits MAVLink frames (`HEARTBEAT`, `SYS_STATUS`, `BATTERY_STATUS`, `GPS_RAW_INT`, `GLOBAL_POSITION_INT`, `VFR_HUD`, `ATTITUDE`, `RC_CHANNELS`, `SERVO_OUTPUT_RAW` MAIN port 0).
2. ESP32 DevKit V1 Core 1 task parses MAVLink + Core 0 samples `GPIO33` -> serializes JSON every `500 ms` (with IR keepalive <= `2 s`) -> sends via TLS `WSS /device`.
3. Render backend (`device-websocket.js` + `telemetry-validator.js` + `telemetry.service.js`) validates bounds/plausibility -> stores 5 s `telemetry_samples` -> updates alert & flight services -> emits `/socket.io` (`telemetry:update`, `device:status`, `telemetry:stale`, `alert:*`) and scoped `/patient` (`delivery:tracking`, `delivery:status`).
4. Dashboard UI compares `lastPacketAt` / `lastGpsAt` / `payload` validity against thresholds (`3.5 s` packet stale, `5 s` subsystem stale) and renders validated live metrics, leaving missing/invalid fields `N/A` / `UNKNOWN` / `STALE`.

> Related existing technical docs preserved in repository: [`docs/project-architecture.md`](project-architecture.md), [`docs/telemetry-protocol.md`](telemetry-protocol.md), [`backend/contracts/telemetry-websocket.md`](../backend/contracts/telemetry-websocket.md).
