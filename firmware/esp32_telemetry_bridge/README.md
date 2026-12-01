# MEDICOPTER ESP32 DevKit V1 Telemetry Bridge

Wireless MAVLink-to-WebSocket bridge connecting **Pixhawk 2.4.8 (TELEM2)** to the **MEDICOPTER** web application over your Wi-Fi hotspot.

## 1. Wiring (Pixhawk 2.4.8 TELEM2 → ESP32 DevKit V1)

| Pixhawk TELEM2 Pin | ESP32 DevKit V1 Pin | Notes |
|---|---|---|
| TX (Pin 2) | **GPIO16** (`RX2`) | UART2 Receive @ 57600 8N1 |
| RX (Pin 3) | **GPIO17** (`TX2`) | UART2 Transmit @ 57600 8N1 |
| GND (Pin 6) | **GND** | Common ground required |

> Do **not** connect Pixhawk 5V to ESP32 3.3V. Power the ESP32 via USB or a regulated 5V BEC to `VIN`/`5V`.
> Keep the separate **AI Thinker ESP32-CAM** independent from this bridge.

## 2. Required Arduino IDE Libraries

Install **ESP32 Board Support** (`esp32` by Espressif Systems, v3.x) in Arduino IDE Board Manager, then install these libraries via **Library Manager**:
1. **WebSockets** by Markus Sattler (`Links2004/arduinoWebSockets`)
2. **ArduinoJson** by Benoit Blanchon (v7.x)
3. **MAVLink** (Arduino `c_library_v2` / `MAVLink` by Oleg Kalachev)

## 3. Configuration & Wi-Fi Credentials

1. Review pinout, baud rates, and WebSocket port in `bridge_config.h`.
2. Ensure your local credentials are configured in `firmware/esp32_telemetry_bridge/secrets.h` (`WIFI_SSID` and `WIFI_PASSWORD`).
3. `secrets.h` is excluded by `.gitignore` so private Wi-Fi credentials are never committed to version control.

## 4. ArduPilot / Pixhawk 2.4.8 Parameters (TELEM2)

Verify these parameters in Mission Planner / QGroundControl before flying:

- `SERIAL2_PROTOCOL = 2` (MAVLink 2)
- `SERIAL2_BAUD = 57` (57600 baud)
- `SR2_EXTRA1 = 4` (`ATTITUDE`)
- `SR2_EXTRA2 = 4` (`VFR_HUD`)
- `SR2_EXTRA3 = 2` (`SYS_STATUS` / `BATTERY_STATUS`)
- `SR2_POSITION = 4` (`GLOBAL_POSITION_INT`)
- `SR2_EXT_STAT = 2` (`GPS_RAW_INT`)
- `SR2_RC_CHAN = 2` (`RC_CHANNELS`)

## 5. Upload & Connect

1. Open `firmware/esp32_telemetry_bridge/esp32_telemetry_bridge.ino` in Arduino IDE.
2. Select Board: **DOIT ESP32 DEVKIT V1** (or **ESP32 Dev Module**), Upload Speed: `921600`.
3. Click **Upload**, then open **Serial Monitor** at `115200` baud.
4. Note the printed WebSocket URL (`ws://<ESP32_IP>:8765/`).
5. In the MEDICOPTER Dashboard (`http://localhost:8787/#/settings`), enter your **WebSocket Telemetry URL** (`ws://<ESP32_IP>:8765/`), click **Test**, and click **Save Settings**.
