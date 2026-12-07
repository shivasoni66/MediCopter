# MEDICOPTER ESP32 DevKit V1 Telemetry Bridge

Wireless MAVLink-to-WebSocket bridge connecting **Pixhawk 2.4.8 (TELEM2)** to the **MEDICOPTER** Render Cloud Backend (`wss://<YOUR_BACKEND>.onrender.com/device`) or optional Local Dev Server (`ws://<ESP32_IP>:8765/`).

## 1. Wiring (Pixhawk 2.4.8 TELEM2 → ESP32 DevKit V1)

| Pixhawk TELEM2 Pin | ESP32 DevKit V1 Pin | Notes |
|---|---|---|
| TX (Pin 2) | **GPIO16** (`RX2`) | UART2 Receive @ 57600 8N1 |
| RX (Pin 3) | **GPIO17** (`TX2`) | UART2 Transmit @ 57600 8N1 |
| GND (Pin 6) | **GND** | Common ground required |

> Do **not** connect Pixhawk 5V to ESP32 3.3V. Power the ESP32 via USB or a regulated 5V BEC to `VIN`/`5V`.
> Keep the separate **AI Thinker ESP32-CAM** independent from this bridge.

### Optional IR Medicine Presence Sensor (Stage 1)

| IR Signal | ESP32 DevKit V1 Pin | Notes |
|---|---|---|
| Sensor Output (`DO` or `AO`) | **GPIO33 (`ADC1_CH5`)** | Safe non-strapping pin (works with Wi-Fi active); `3.3V` max input (`10kΩ/20kΩ` divider if `5V` output) |
| Connector / Power Sense | **GPIO25** | Used in `IR_MODE_DIGITAL_WITH_SENSE` with external pull-down so unplugged sensor reads `UNKNOWN` |
| Sensor Ground | **GND** | Common ground required |

Set `IR_SENSOR_ENABLED` to `1` in `bridge_config.h` (or `secrets.h`) only after physically wiring and verifying sensor voltage and polarity (`IR_ACTIVE_LOW`). Until enabled, `payload.medicineStatus` remains `"UNKNOWN"`.

## 2. Required Arduino IDE Libraries

Install **ESP32 Board Support** (`esp32` by Espressif Systems, v3.x) in Arduino IDE Board Manager, then install these libraries via **Library Manager**:
1. **WebSockets** by Markus Sattler (`Links2004/arduinoWebSockets` v2.7.x)
2. **ArduinoJson** by Benoit Blanchon (v7.x)
3. **MAVLink** (Arduino `c_library_v2` / `MAVLink` by Oleg Kalachev)

## 3. Configuration & Secrets (Cloud WSS Mode)

1. Copy [secrets.example.h](./secrets.example.h) to `secrets.h` (gitignored).
2. Configure your Wi-Fi credentials and Render backend endpoint:
   - `WIFI_SSID` and `WIFI_PASSWORD`
   - `DEVICE_ID` (`"MEDICOPTER-01"`)
   - `DEVICE_TOKEN` (must match `DEVICE_TOKEN` in Render Environment Variables / `backend/.env`)
   - `BACKEND_WS_HOST` (`"<your-service>.onrender.com"`, without `https://` or `wss://`)
   - `BACKEND_WS_PORT` (`443`)
   - `BACKEND_WS_PATH` (`"/device"`)
   - `BACKEND_USE_TLS` (`1` for verified TLS using `root_ca.h` ISRG Root X1 + GTS Root R1/R4; never `setInsecure()`)
3. Optional local dev mode: set `#define BRIDGE_MODE BRIDGE_MODE_LOCAL` in `secrets.h` (or pass `-DBRIDGE_MODE=2`) to serve a raw local WebSocket server on port `8765` (for diagnostics; the production `dashboard/` SPA connects via Socket.IO to `backend/`).

## 4. ArduPilot / Pixhawk 2.4.8 Parameters (TELEM2)

- `SERIAL2_PROTOCOL = 2` (MAVLink 2)
- `SERIAL2_BAUD = 57` (57600 baud)
- `SR2_EXTRA1 = 4` (`ATTITUDE`)
- `SR2_EXTRA2 = 4` (`VFR_HUD`)
- `SR2_EXTRA3 = 2` (`SYS_STATUS` / `BATTERY_STATUS`)
- `SR2_POSITION = 4` (`GLOBAL_POSITION_INT`)
- `SR2_EXT_STAT = 2` (`GPS_RAW_INT`)
- `SR2_RC_CHAN = 2` (`RC_CHANNELS`)

## 5. Upload & Verify

1. Open `firmware/esp32_telemetry_bridge/esp32_telemetry_bridge.ino` in Arduino IDE.
2. Select Board: **DOIT ESP32 DEVKIT V1** (or **ESP32 Dev Module**), Upload Speed: `921600`.
3. Click **Upload** and open **Serial Monitor** at `115200` baud.
4. Confirm `[NTP]`, `[CLOUD-WS] Connecting TLS (verified Root CA) ...`, `[CLOUD-WS] Connected -> ...`, and `[DIAG] ... CloudWSS=UP`.
