# MEDICOPTER Standalone ESP32-CAM Streamer

Independent wireless camera firmware for **Board B (AI Thinker ESP32-CAM)** delivering verified TLS WebSocket JPEG frames (`wss://<BACKEND_WS_HOST>:443/camera`) to the **MEDICOPTER** backend relay and top-level **Live Video** (`#/live-video`) view.

> **Board Separation**: Keep this firmware strictly independent from [firmware/esp32_telemetry_bridge](../esp32_telemetry_bridge/README.md) (Board A: ESP32 DevKit V1 + Pixhawk 2.4.8 MAVLink telemetry on `/device`). Do not connect camera UART or frames through Pixhawk or `DEVICE_TOKEN`.

---

## 1. Confirmed Hardware Configuration

- **Board Variant**: AI Thinker ESP32-CAM (`esp32:esp32:esp32cam`)
- **Camera Pinout**: `CAMERA_MODEL_AI_THINKER` (`PWDN=32`, `RESET=-1`, `XCLK=0`, `SIOD=26`, `SIOC=27`, `Y9=35`, `Y8=34`, `Y7=39`, `Y6=36`, `Y5=21`, `Y4=19`, `Y3=18`, `Y2=5`, `VSYNC=25`, `HREF=23`, `PCLK=22`)
- **Camera Sensor**: Detected dynamically at boot via `esp_camera_sensor_get()->id.PID` (`OV2640` standard on AI Thinker boards; also identifies `OV3660` / `OV5640` if fitted). Physical bench serial output still required to confirm the specific unit's sensor PID, flash size (`4 MB` QIO standard), and PSRAM (`psramFound()`).
- **Capture Profile**: `320x240` (`QVGA`) JPEG, quality `14` (auto-throttles up to `32` or `QQVGA` if above `CAMERA_MAX_FRAME_BYTES`), target `4 FPS` (bounded dynamically by backend `maxFps`), 2 PSRAM buffers (`CAMERA_FB_IN_PSRAM`, `CAMERA_GRAB_LATEST`) with safe 1-buffer DRAM fallback if PSRAM is unavailable.

---

## 2. Backend & Environment Variables

Configure on Render (or `backend/.env`):

- `CAMERA_TOKEN`: Strong random hex token (separate from `DEVICE_TOKEN` and `OPERATOR_TOKEN`).
- `ALLOWED_CAMERA_IDS`: Comma-separated IDs (e.g., `MEDICOPTER-01`). Defaults to `ALLOWED_DEVICE_IDS` if omitted when `CAMERA_TOKEN` is set.
- `CAMERA_MAX_FRAME_BYTES`: `65536` (default 64 KB ceiling per JPEG).
- `CAMERA_MAX_FPS`: `5` (server FPS ceiling).
- `CAMERA_STALE_THRESHOLD_MS`: `6000` (marks active stream stale after 6 s without frames).
- `CAMERA_MAX_VIEWERS`: `4` (max concurrent operator Socket.IO subscribers).

---

## 3. On-Demand WebSocket Control Protocol (`/camera`)

All communication happens over verified TLS WebSocket `wss://<BACKEND_WS_HOST>:443/camera` with HTTP upgrade headers:
- `x-camera-token: <CAMERA_TOKEN>`
- `x-camera-id: <CAMERA_ID>`

Secrets are never placed in URL query strings or transmitted to patients.

### Backend → Camera Control JSON
1. On connection:
   `{"ok":true,"event":"camera:connected","deviceId":"MEDICOPTER-01","maxFrameBytes":65536,"maxFps":5,"streamActive":false}`
2. When first operator opens **Live Video** (`viewerCount: 0 -> 1`):
   `{"type":"START_STREAM","deviceId":"MEDICOPTER-01","maxFps":5,"maxFrameBytes":65536}`
3. When last operator leaves **Live Video** or logs out (`viewerCount: 1 -> 0`):
   `{"type":"STOP_STREAM","deviceId":"MEDICOPTER-01"}`

### Camera → Backend Messages
- **Control / Heartbeat JSON** (every `5 s` + state transitions):
  `{"type":"ready|heartbeat|stream_started|stream_stopped|camera_error","deviceId":"MEDICOPTER-01","firmware":"medicopter-esp32-cam-v1.0.0","cameraReady":true,"sensor":"OV2640","resolution":"320x240","psram":true,"wifiRssi":-58,"freeHeap":245120,"avgFrameBytes":9500,"fps":4.0}`
- **JPEG Video Frame**: Raw WebSocket binary frame (`0xFF 0xD8 ... 0xFF 0xD9`), captured only while `streamRequested == true`. Commands from `/camera` (such as drone flight or servo actions) are always rejected (`COMMANDS_NOT_ALLOWED`).

---

## 4. Required Arduino Libraries & Configuration

Install **ESP32 Board Support** (`esp32` by Espressif Systems, v3.x/v4.x) and via **Library Manager**:
1. `WebSockets` by Markus Sattler (`>= 2.7.2`)
2. `ArduinoJson` by Benoit Blanchon (`>= 7.x`)

Create local ignored credentials:
1. Copy `camera_secrets.example.h` -> `camera_secrets.h` (gitignored).
2. Set `WIFI_SSID`, `WIFI_PASSWORD`, `CAMERA_ID`, `CAMERA_TOKEN`, and `BACKEND_WS_HOST` (hostname only, e.g., `medicopter-backend.onrender.com`, `BACKEND_WS_PORT 443`, `BACKEND_WS_PATH "/camera"`, `BACKEND_USE_TLS 1`).

### Root CA Certificate Maintenance
[camera_root_ca.h](./camera_root_ca.h) bundles ISRG Root X1 (valid through 2035) and Google Trust Services Root R1/R4 (valid through 2036). Re-verify Render's certificate chain if TLS hosts change. Never call `setInsecure()`.

---

## 5. Arduino IDE / CLI Flashing Instructions (Requires Physical Board Confirmation)

**Do not flash without confirming the physical COM port and board.**

1. Open `firmware/esp32_cam_stream/esp32_cam_stream.ino` in Arduino IDE.
2. Board settings:
   - **Board**: `AI Thinker ESP32-CAM` (`esp32:esp32:esp32cam`)
   - **Partition Scheme**: `Huge APP (3MB No OTA/1MB SPIFFS)`
   - **Flash Frequency**: `80MHz`
   - **Upload Speed**: `115200` (or `460800` with stable 5V FTDI/ESP32-CAM-MB)
3. Wiring for upload (if not using an ESP32-CAM-MB USB shield):
   - Connect `IO0` to `GND` before power-up/reset to enter bootloader mode.
   - Connect FTDI `TX -> U0R`, `RX -> U0T`, `GND -> GND`, regulated `5V -> 5V`.
4. After flashing finishes, **remove the `IO0 <-> GND` jumper**, press **RST**, and open Serial Monitor at `115200` baud.

Expected Serial Monitor output:
```text
[CAM-HW] Initialized sensor=OV2640 (PID=0x0026), PSRAM=YES, Flash=4MB, Profile=320x240 JPEG q=14 (...)
[WIFI] Connected IP=192.168.x.x RSSI=-58 dBm
[NTP] Time sync epoch=...
[CAM-WSS] Connecting verified TLS wss://your-backend.onrender.com:443/camera (ID=MEDICOPTER-01)
[CAM-WSS] Connected -> your-backend.onrender.com/camera
[CAM-WSS] Authenticated (maxBytes=65536, maxFps=5, streamActive=false)
```

---

## 6. Troubleshooting

- **Brownout detector triggered / Sensor init failed (`0x105` / `0x20001`)**: Use a solid `5V >= 1A` power supply (weak USB cables or 3.3V pins starve AI Thinker ESP32-CAM during Wi-Fi TX + sensor capture). Reseat the FFC camera ribbon latch.
- **Wi-Fi fails to connect**: ESP32-CAM supports **2.4 GHz** Wi-Fi only (switch phone hotspots off 5 GHz-only mode).
- **WSS TLS error**: Confirm NTP time synced cleanly (`epoch > 1700000000`), verify `BACKEND_WS_HOST` has no `https://` prefix, and confirm `CAMERA_TOKEN` & `CAMERA_ID` match Render env vars.
