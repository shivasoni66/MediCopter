# MEDICOPTER — Hardware Setup and Connections

> **Mandatory Bench & Flight Safety Rules**
> - **Remove all four propellers** before indoor electrical, telemetry, IR sensor, servo, or camera testing.
> - **Disconnect LiPo / USB power before modifying any wire.**
> - **Never power AI Thinker ESP32-CAM from ESP32 DevKit V1 `3.3V` or Pixhawk low-current accessory rails.** Provide an independent regulated `5V` supply rated at least `1A`.
> - **Keep `TELEMETRY_ONLY_LOCK` enabled.** Flight control remains exclusively manual via **FlySky FS-i6S**.
> - Inspect LiPo cells before energizing; keep high-current ESC leads away from UART and I2C lines.

---

## 1. Component Inventory

| Component | Model / Variant | Role in System | Power Source |
|---|---|---|---|
| **Flight Controller** | Pixhawk 2.4.8 (ArduCopter) | Attitude stabilization, GPS nav, RC/servo control, MAVLink stream | Pixhawk 5V Power Module (from 3S LiPo) |
| **Telemetry Bridge MCU** | ESP32 DevKit V1 (30-pin) | Parses Pixhawk UART2 MAVLink, reads IR payload sensor, maintains non-blocking Wi-Fi STA link, pushes WSS JSON to Render | Regulated 5V (VIN/USB-to-UART CP210x on bench) |
| **Camera Board** | AI Thinker ESP32-CAM (`OV2640`) | Independent JPEG video streamer over TLS `WSS /camera` (`medicopter-esp32-cam-v1.0.0`) | Dedicated regulated `5V >= 1A` supply (common GND where required on bench serial adapter) |
| **GNSS + Compass** | u-blox NEO-M8N GPS/Compass | Outdoor 3D GPS fix & compass heading to Pixhawk GPS & I2C ports | Pixhawk GPS port 5V |
| **Payload Sensor** | Digital IR Obstacle Sensor Module | Detects medicine box presence (`GPIO33`, active-LOW) | ESP32 DevKit `3.3V` & `GND` |
| **Payload Release Actuator** | SG90 Micro Servo | Physical delivery hook actuation via FlySky FS-i6S Channel 7 (`SWA` switch) | Dedicated regulated 5V BEC / Pixhawk servo rail (external 5V rail powered) |
| **RC Transmitter & Receiver** | FlySky FS-i6S (+ compatible receiver) | Manual flight control & Channel 7 payload switch | 5V receiver rail / TX battery |
| **Propulsion** | 4x SimonK 30A ESCs + Brushless Motors | Quadcopter lift & attitude thrust | 3S LiPo Battery |
| **Main Battery** | 3S LiPo Battery Pack | Aircraft main DC bus | Direct battery XT60 -> Power Module + ESC PDB |

---

## 2. Verified Wiring & Pin Assignments

### 2.1 Pixhawk 2.4.8 `TELEM2` <-> ESP32 DevKit V1 (`UART2`)

| Pixhawk `TELEM2` Pin | Signal | ESP32 DevKit V1 Pin | Firmware Constant (`bridge_config.h`) | Notes |
|---|---|---|---|---|
| Pin 2 (`TX`) | MAVLink TX from Pixhawk | `GPIO16` (`RX2`) | `PIXHAWK_RX_PIN = 16` | Cross-wired TX -> RX (`3.3V` CMOS compatible on Pixhawk TELEM2 UART TX) |
| Pin 3 (`RX`) | MAVLink RX to Pixhawk | `GPIO17` (`TX2`) | `PIXHAWK_TX_PIN = 17` | Present physically; telemetry-only firmware never transmits flight commands |
| Pin 6 (`GND`) | Signal Ground | `GND` | Common reference | Required common reference ground |

- **UART Baud Rate**: `57600` (`PIXHAWK_UART_BAUD = 57600`) matching ArduPilot `SERIAL2_PROTOCOL = 2` (MAVLink2) and `SERIAL2_BAUD = 57`.
- **Restriction**: Do **not** reassign `GPIO16`, `GPIO17`, or ESP32 strapping pins (`GPIO0`, `GPIO2`, `GPIO5`, `GPIO12`, `GPIO15`) for peripherals.

### 2.2 IR Payload Sensor <-> ESP32 DevKit V1

| IR Sensor Pin | ESP32 DevKit V1 Pin | Signal / Configuration |
|---|---|---|
| `VCC` | `3.3V` | `3.3V` logic-safe rail |
| `GND` | `GND` | Common ground |
| `OUT` | `GPIO33` | `IR_SENSOR_PIN = 33`, `IR_SENSOR_MODE = IR_MODE_DIGITAL_EXPLICIT`, `IR_ACTIVE_LOW = IR_POLARITY_ACTIVE_LOW` (`1`) |
| *(Sense pin)* | `GPIO25` (Unconnected) | Unused (`IR_MODE_DIGITAL_EXPLICIT` does not sample a separate cable-sense pin) |

**Active-LOW Verified Truth Table (`IR_ACTIVE_LOW = 1`)**:

| Physical Condition | `GPIO33` Level | `medicineStatus` | Dashboard KPI Card (`#dash-payload-*`) |
|---|---|---|---|
| Object / Medicine in detection zone | `LOW` (`0`) | `PRESENT` | **PRESENT** (`Medicine detected`) — Green |
| No Object / Medicine removed | `HIGH` (`1`) | `ABSENT` | **ABSENT** (`Medicine not detected`) — Red |
| Stale > 5s / `sensorValid=false` / Offline | Invalid / Timeout | `UNKNOWN` | **UNKNOWN** / **STALE** — Amber |

### 2.3 SG90 Payload Servo & FlySky RC Channel 7

- Physical servo control is configured on **Pixhawk `AUX OUT 2`** (channel 10, `SERVO10_FUNCTION = 28` / RC pass-through controlled by FlySky FS-i6S Channel 7 / `SWA`).
- Recommended mechanical rotation for hook release (~120–150 deg safe end-stops) must be bench-verified on the physical rig without binding.
- **Important Firmware Limitation (`esp32_telemetry_bridge.ino`)**: When decoding MAVLink `SERVO_OUTPUT_RAW`, the firmware intentionally filters `port == MOTOR_SERVO_PORT` (`0` = `MAIN OUT 1..8`). Because `AUX OUT 2` (`SERVO10`) arrives on MAVLink `port == 1`, `servoOutputsUs` carries MAIN motor PWM channels only, so **Hardware Status** honestly reports `SG90 Payload Servo: Not Reported` rather than inventing physical servo position feedback.

### 2.4 AI Thinker ESP32-CAM Pinout (`camera_config.h`)

- `CAMERA_MODEL_AI_THINKER` built-in OV2640 parallel DVP mapping (`PWDN=32`, `RESET=-1`, `XCLK=0`, `SIOD=26`, `SIOC=27`, `Y2..Y9 = 5,18,19,21,36,39,34,35`, `VSYNC=25`, `HREF=23`, `PCLK=22`).
- Completely separate PCB from Board A; shares **only** Wi-Fi network access to Render backend (`/camera`).
- **Flashing Note**: Ground `IO0` to `GND` via programming jumper/adapter while uploading via FTDI USB-to-TTL (`3.3V` RX/TX, `5V` power), then remove `IO0-GND` jumper and press `RST` for normal boot.

### 2.5 u-blox NEO-M8N GPS & Compass

- Connects exclusively to Pixhawk **`GPS`** UART connector and **`I2C`** compass header (or combined Pixhawk GPS+I2C harness).
- Never connect the GPS cable to Pixhawk `CAN` / `ADC` ports.

---

## 3. ESP32 DevKit Telemetry Bridge Configuration (`bridge_config.h`)

| Setting | Configured Value | Purpose |
|---|---|---|
| `DEVICE_ID` (`secrets.h`) | `"MEDICOPTER-01"` | Matches `ALLOWED_DEVICE_IDS` on backend |
| `TELEMETRY_INTERVAL_MS` | `500` ms | Telemetry JSON cadence (2 Hz) |
| `IR_SENSOR_ENABLED` | `1` | Enables IR payload module |
| `IR_DEBOUNCE_MS` | `200` ms | Rejects mechanical chatter on GPIO33 |
| `IR_KEEPALIVE_MS` | `2000` ms | Keeps IR payload fresh within backend 5 s stale window |
| `BATTERY_CELL_COUNT` | `0` | Unconfirmed cell count: voltage > `6.0V` reports `Battery State Unverified` unless calibrated (`3` for 3S) |
| `WIFI_RETRY_BASE_MS` / `WIFI_RETRY_MAX_MS` | `1000` ms / `30000` ms | Non-blocking exponential Wi-Fi STA reconnection backoff without resetting ESP32 |
| `WS_RETRY_BASE_MS` / `WS_RETRY_MAX_MS` | `2000` ms / `30000` ms | Non-blocking Cloud WSS reconnection backoff |

### USB Serial Diagnostic Logs (`115200 baud`)

- Logs `[WIFI]` connection/IP/RSSI transitions, `[NTP]` clock sync status, `[CLOUD-WS]` TLS/WebSocket state, `[IR-DIAG]` GPIO33 transitions, and periodic `[DIAG]` summaries (`SERIAL_DIAG_INTERVAL_MS = 5000` ms).

---

## 4. ESP32-CAM Configuration (`camera_config.h`)

| Constant | Value | Purpose |
|---|---|---|
| `CAMERA_FIRMWARE_VERSION` | `"medicopter-esp32-cam-v1.0.0"` | Firmware identifier sent in heartbeat/metadata |
| `CAM_FRAME_SIZE` | `FRAMESIZE_QVGA` (`320x240`) | Reliable low-latency frame geometry |
| `CAM_JPEG_QUALITY` | `14` | Balanced bandwidth/clarity compression |
| `CAM_DEFAULT_MAX_FPS` | `4` | Caps upstream traffic under Render 5 FPS limit |
| `CAM_MAX_FRAME_BYTES` | `65536` | Rejects oversized frames client-side & server-side |
| `CAM_WS_PORT` / `CAM_WS_PATH` | `443` / `"/camera"` | Outbound TLS WebSocket (`camera_secrets.h`) |

---

## 5. Known Hardware Limitations & Precautions

1. **GPIO33 Wire Disconnect Ambiguity (`digital_explicit`)**: Because `GPIO25` sense is unconnected, a broken signal wire on `GPIO33` leaves the pin floating and cannot be programmatically distinguished from `HIGH`/`LOW` (`ABSENT`/`PRESENT`). Periodically inspect the 3-pin JST/Dupont harness visually before flight.
2. **ESP32 Bridge Flash Usage**: The Cloud Bridge sketch uses `1,193,254 B` (**91%**) of the `1,310,720 B` app partition with verified TLS (`WiFiClientSecure`) and `ArduinoJson` v7. Keep OTA/partition choices conservative unless repartitioning to `huge_app` / `min_spiffs`.
3. **Indoor GPS Behavior**: u-blox NEO-M8N routinely reports `No Fix` or degraded `HDOP` indoors; move outdoors under clear sky before evaluating 3D Fix and geofence accuracy.
4. **Power Brownouts**: ESP32-CAM peak TX current (~300–500 mA spikes) triggers Wi-Fi brownouts if fed from weak USB cables or shared 3.3V regulators. Use a short, thick USB/power lead and dedicated `>= 1A` 5V regulator.
5. **Local `CAMERA_TOKEN` Auth**: Only the Render cloud environment (or your local `.env` when testing locally) holds `CAMERA_TOKEN` and `DEVICE_TOKEN`; ensure `camera_secrets.h` matches the target server's `CAMERA_TOKEN`.

> See also [`docs/hardware-wiring.md`](hardware-wiring.md) for concise pin summary and [`docs/telemetry-protocol.md`](telemetry-protocol.md) for wire fields.
