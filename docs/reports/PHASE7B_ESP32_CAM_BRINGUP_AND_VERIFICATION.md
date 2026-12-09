# MEDICOPTER — Phase 7B: Physical ESP32-CAM Bring-up & Live Video Integration

> **Date**: `2026-12-09` | **Firmware**: `firmware/esp32_cam_stream/` (`medicopter-esp32-cam-v1.0.0`)
> **Target Deployment**: `wss://medicopter-backend.onrender.com:443/camera` -> `https://medicopter.pages.dev` (`#/live-video`)
> **Evidence Boundary**: Physical ESP32-CAM hardware was **not connected** to this workstation during this session (`COM3`, `COM4`, `COM6`, `COM7` Bluetooth SPP only). All physical camera bring-up items below remain `NOT TESTED` until flashed (with explicit user approval) and powered on a separate regulated `5V >= 1A` supply.

---

## 1. Architecture & Route Verification Summary

1. **Firmware (`firmware/esp32_cam_stream/`)**:
   - Standalone AI Thinker ESP32-CAM (`OV2640` target) sketch [`esp32_cam_stream.ino`](../../firmware/esp32_cam_stream/esp32_cam_stream.ino), [`camera_config.h`](../../firmware/esp32_cam_stream/camera_config.h), [`camera_stream.h`](../../firmware/esp32_cam_stream/camera_stream.h), [`camera_network.h`](../../firmware/esp32_cam_stream/camera_network.h), and TLS Root CA bundle [`camera_root_ca.h`](../../firmware/esp32_cam_stream/camera_root_ca.h) (`ISRG Root X1` + `GTS Root R1/R4`, never `setInsecure()`).
   - Streams `320x240` (`QVGA`) JPEG (`q=14`, auto-throttling quality/size if above `65,536` bytes, `4 FPS` target bounded by backend `maxFps = 5`) strictly on demand via `START_STREAM` / `STOP_STREAM` over outbound TLS WebSocket `wss://medicopter-backend.onrender.com:443/camera`.
2. **Backend Relay (`backend/`)**:
   - [`camera-auth.js`](../../backend/src/middleware/camera-auth.js) verifies `x-camera-token` (`CAMERA_TOKEN`) and `x-camera-id` (`ALLOWED_CAMERA_IDS`) via SHA-256 + `crypto.timingSafeEqual`, independent from `DEVICE_TOKEN` and `OPERATOR_TOKEN`.
   - [`camera-websocket.js`](../../backend/src/websocket/camera-websocket.js) and [`camera.service.js`](../../backend/src/services/camera.service.js) enforce `65,536` B frame limit (`+ 4 KB` WS ceiling), JPEG SOI/EOI validation, `5 FPS` ceiling, `6,000 ms` stale frame expiration, `4` concurrent operator viewer cap, command rejection (`COMMANDS_NOT_ALLOWED`), and zero patient exposure / zero MongoDB frame persistence.
   - Live Render check (`2026-12-09`) confirmed `CAMERA_TOKEN` is active on Render (`wss://medicopter-backend.onrender.com/camera` rejected missing and invalid tokens with `HTTP 401`, and `GET /api/cameras` rejected unauthenticated requests with `HTTP 401 OPERATOR_AUTH_REQUIRED`).
3. **Dashboard Route (`dashboard/`)**:
   - Implemented in [`dashboard/js/telemetry-service.js`](../../dashboard/js/telemetry-service.js) (note: `dashboard/js/services/` does not exist) and [`dashboard/js/pages/live-video-page.js`](../../dashboard/js/pages/live-video-page.js) at the top-level **Live Video** sidebar route (`#/live-video`, immediately below **Mission Control** in [`dashboard/index.html`](../../dashboard/index.html#L108-L121), consolidated in earlier Phase 7 and verified by [`verify_phase7_navigation_and_live_video.js`](../../tests/verify_phase7_navigation_and_live_video.js)).
   - Default HTTPS production source mode is `wss` (`Backend WSS Relay`); plain `http://.../stream` is explicitly blocked on HTTPS pages to obey mixed-content security and avoid hardcoded local IPs.

---

## 2. Configuration Audit & Local Fix Applied

- **Found in local gitignored `firmware/esp32_cam_stream/camera_secrets.h`**:
  - `WIFI_SSID` (`"Shiva"`), `WIFI_PASSWORD` (present), `CAMERA_ID` (`"MEDICOPTER-01"`), and `CAMERA_TOKEN` (`43` chars, non-placeholder) were populated locally, **but `BACKEND_WS_HOST` was still `"YOUR_BACKEND.onrender.com"`**.
  - Because `hasValidCameraCloudConfig()` in [`camera_network.h`](../../firmware/esp32_cam_stream/camera_network.h#L36-L43) skips WSS startup when `BACKEND_WS_HOST == "YOUR_BACKEND.onrender.com"`, the ESP32-CAM would not have attempted connecting to Render until fixed.
- **Fix applied cleanly (gitignored file only, zero secrets logged/committed)**:
  - Updated `#define BACKEND_WS_HOST` inside [`firmware/esp32_cam_stream/camera_secrets.h`](../../firmware/esp32_cam_stream/camera_secrets.h) to `"medicopter-backend.onrender.com"` (`BACKEND_WS_PORT = 443`, `BACKEND_WS_PATH = "/camera"`, `BACKEND_USE_TLS = 1`).
  - Re-compiled [`esp32_cam_stream.ino`](../../firmware/esp32_cam_stream/esp32_cam_stream.ino) with `arduino-cli 1.6.0` (`esp32:esp32:esp32cam:PartitionScheme=huge_app`): `1,283,628` B (`40%`) flash / `63,016` B (`19%`) RAM (`exit 0`).
- **Local `backend/.env` Note**: Local `backend/.env` does not set `CAMERA_TOKEN` / `ALLOWED_CAMERA_IDS` (only needed if running a local backend server; Render production already has `CAMERA_TOKEN` active).

---

## 3. Step-by-Step Physical ESP32-CAM Bring-Up & Flashing Procedure

> **Power & Safety Rules**:
> 1. Remove all 4 drone propellers before any bench work.
> 2. Power the AI Thinker ESP32-CAM from a **dedicated regulated `5V >= 1A` power supply** (bench `5V` BEC or powered USB-UART `5V` adapter with common `GND`). **NEVER** power the ESP32-CAM from the ESP32 DevKit `3.3V` pin or share an unbuffered weak USB port across both boards.
> 3. Flash only after confirming the physical ESP32-CAM COM port and receiving user approval. Never flash over the ESP32 DevKit (`MEDICOPTER-01` telemetry bridge) port by mistake.

### 3.1 Flashing Steps (`AI Thinker ESP32-CAM`)
1. Connect ESP32-CAM to USB-TTL (`ESP32-CAM-MB` shield, or external FTDI: `TX -> U0R`, `RX -> U0T`, `GND -> GND`, regulated `5V -> 5V`, and jumper **`IO0 -> GND`** before reset/power-on).
2. Confirm exact board COM port in Device Manager (e.g. `CH340`/`CP210x`/`FTDI`) and ensure DevKit `COM8` (if attached) is disconnected or excluded.
3. Flash with Arduino IDE or CLI using confirmed settings:
   - Board: **`AI Thinker ESP32-CAM`** (`esp32:esp32:esp32cam`)
   - Partition Scheme: **`Huge APP (3MB No OTA/1MB SPIFFS)`** (`PartitionScheme=huge_app`)
   - Flash Frequency: `80MHz` | Upload Speed: `115200` (or `460800` on `ESP32-CAM-MB`)
   ```powershell
   & "C:\Users\shiva\AppData\Local\Programs\Arduino IDE\resources\app\lib\backend\resources\arduino-cli.exe" upload -p COM<CAM_PORT> --fqbn "esp32:esp32:esp32cam:PartitionScheme=huge_app" c:\Shiva\MORE\Projects\Medicopter\firmware\esp32_cam_stream
   ```
4. **Remove the `IO0 <-> GND` jumper** (if manual FTDI was used), press **RST**, and open Serial Monitor at **`115200` baud**.
5. Before powering flight battery / coexistence test, move ESP32-CAM to its **independent regulated `5V >= 1A` power rail** (`5V` + `GND`), share `GND` cleanly if needed, and verify `ESP32 DevKit V1` (`MEDICOPTER-01`) stays online simultaneously without Wi-Fi/WSS drops.

### 3.2 Expected Physical Telemetry / Serial Verification Fields to Record
- Camera Boot & Sensor Init: `[CAM-HW] Initialized sensor=OV2640 (PID=0x...), PSRAM=YES, Flash=4MB, Profile=320x240 JPEG q=14`
- Wi-Fi Connection: `[WIFI] Connected IP=<dynamic_dhcp_ip> RSSI=<dBm>` (confirm 2.4 GHz SSID, no brownout reset!)
- NTP Sync: `[NTP] Time sync epoch=<unix_gt_1700000000>`
- WSS Handshake & Auth: `[CAM-WSS] Connected -> medicopter-backend.onrender.com/camera` & `[CAM-WSS] Authenticated (maxBytes=65536, maxFps=5, streamActive=...)`
  *(If backend rejects with HTTP `401` or `403`, confirm `CAMERA_TOKEN` & `ALLOWED_CAMERA_IDS=MEDICOPTER-01` in Render Environment Variables match `camera_secrets.h` without logging values.)*
- Stream Demand & Delivery: On opening `https://medicopter.pages.dev/#/live-video` (signed in as operator, Source = `Backend WSS Relay`), verify `[CAM-WSS] START_STREAM received -> streaming 320x240 at max 4 FPS` and `[CAM-DIAG] ... State=CAMERA_STREAMING ... FPS=~4.0`.

---

## 4. Phase 7B Failure & Recovery Verification Matrix (Simulated vs Physical)

| Case | Scenario | Simulated / E2E Evidence | Physical Hardware Status | Notes |
|---|---|---|---|---|
| **1** | Camera starts while backend is online | **PASS** (`camera-relay.test.js` & `verify_phase7_navigation_and_live_video.js`) | **NOT TESTED** | Expect `[CAM-WSS] Authenticated` -> `Camera Online / Ready` -> `LIVE` when viewer opens `#/live-video`. |
| **2** | Camera starts while backend is unavailable | Verified by code inspection (`camera_network.h:170-180` backoff `2s..30s`, non-blocking loop) | **NOT TESTED** | Power ESP32-CAM with unreachable host / stopped local server; verify hardware stays ready & connects on backend recovery. |
| **3** | Wi-Fi disconnects and reconnects | Code inspection (`camera_network.h:208-259` exponential backoff + WSS restart) | **NOT TESTED** | Toggle 2.4 GHz hotspot off/on for `15 s`; verify DHCP re-acquire and WSS auto-recovery without hardcoded IP. |
| **4** | Camera WebSocket disconnects and reconnects | **PASS** (`camera-relay.test.js` `2g`, `verify_phase7` step `9-10` — clears stale frame, reconnects `START_STREAM`) | **NOT TESTED** | Interrupt backend connection cleanly; confirm dashboard clears last frame, marks `Offline`, then auto-resumes `LIVE`. |
| **5** | Invalid authentication is rejected | **PASS** on **live Render** (`Missing token: 401`, `Invalid token: 401`) + `camera-relay.test.js` `401`/`403` | **NOT TESTED** | Confirm live Render accepts real `CAMERA_TOKEN` from `camera_secrets.h` (`0` credential exposure). |
| **6** | Dashboard opens before camera connects | **PASS** (`verify_phase7` offline -> connect -> `START_STREAM` -> `LIVE`) | **NOT TESTED** | Open `#/live-video` first (`Camera Offline`), then power ESP32-CAM; verify automatic transition to `LIVE`. |
| **7** | Dashboard refreshes (`F5`) while camera streaming | **PASS** (Reload on `#/live-video` verified in `verify_phase7`; `subscribe` re-attach traced in `telemetry-service.js:2564`) | **NOT TESTED** | Press `F5` during live physical stream; confirm `STOP_STREAM -> START_STREAM` recovers video with zero duplicate sockets. |
| **8** | Camera stops streaming (`STOP_STREAM` / paused frames) | **PASS** (`camera-relay.test.js` unsub/`STOP_STREAM` & stale `>1100ms`, `verify_phase7` stale `>2100ms` & route leave) | **NOT TESTED** | Leave `#/live-video` or disconnect sensor -> verify `[CAM-WSS] STOP_STREAM` / stale overlay hides old JPEG. |
| **9** | Camera reconnects after temporary outage (+ coexistence) | **PASS** (Simulated WS outage & recovery in `camera-relay.test.js` & `verify_phase7`) | **NOT TESTED** | Run ESP32 DevKit + ESP32-CAM together over `10+` min; confirm DevKit telemetry stays `CONNECTED` without brownout. |
