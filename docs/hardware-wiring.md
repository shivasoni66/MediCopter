# MEDICOPTER Hardware Wiring & Pinout

## Hardware Inventory

- **Flight Controller**: Pixhawk 2.4.8 running ArduPilot / ArduCopter
- **GPS + Compass**: u-blox NEO-M8N
- **Telemetry Bridge**: ESP32 DevKit V1
- **RC Transmitter**: FlySky FS-i6S
- **ESCs & Motors**: 4x SimonK 30A one-way PWM ESCs + brushless motors (M1–M4)
- **Camera**: AI Thinker ESP32-CAM (separate device)
- **Payload Mechanism**: SG90 servo release

## Motor & RC Signal Mapping (Pixhawk 2.4.8)

- **Motors M1–M4 (`SERVO_OUTPUT_RAW`)**: Under standard ArduCopter quadcopter configuration (`SERVOn_FUNCTION = 33..36`), **MAIN OUT 1–4** (`servo1_raw..servo4_raw` on MAVLink `SERVO_OUTPUT_RAW` `port == 0`) drive the four **SimonK 30A** ESCs.
- **No SimonK ESC RPM Feedback (`ESC_TELEMETRY_1_TO_4`)**: SimonK 30A ESCs use one-way PWM signaling only and do not provide bi-directional BLHeli/KISS/DShot serial RPM telemetry to Pixhawk (`rpm: null`). `SERVO_OUTPUT_RAW` shows Pixhawk commanded motor PWM outputs only—never inferred RPM or confirmed motor spin.
- **FlySky FS-i6S RC Link (`RC_CHANNELS` & `SYS_STATUS`)**: Pixhawk reports active RC stick/switch channels via `RC_CHANNELS.chancount` and `chan1_raw..chan18_raw` independently from `RC_CHANNELS.rssi` (`255` = signal strength unavailable). ESP32 Wi-Fi RSSI (`wifiRssiDbm`) is never substituted for FlySky RX RSSI.

## Pixhawk 2.4.8 TELEM2 → ESP32 DevKit V1

| Pixhawk TELEM2 | ESP32 DevKit V1 | Signal / Setting |
|---|---|---|
| Pin 2 (`TX`) | **GPIO16 (`RX2`)** | UART2 RX @ `57600` baud, `8N1` |
| Pin 3 (`RX`) | **GPIO17 (`TX2`)** | UART2 TX @ `57600` baud, `8N1` |
| Pin 6 (`GND`) | **GND** | Common ground |

> **Power Warning**: Do not connect Pixhawk TELEM2 `5V` directly to ESP32 `3.3V`. Power the ESP32 via USB or a regulated `5V` BEC to `VIN` / `5V`.

## Required ArduPilot Parameters (`TELEM2`)

Configured in `bridge_config.h` (`PIXHAWK_UART_BAUD = 57600`, `USB_DEBUG_BAUD = 115200`). On Pixhawk, verify:

- `SERIAL2_PROTOCOL = 2` (MAVLink 2)
- `SERIAL2_BAUD = 57` (`57600` baud)
- `SR2_EXTRA1 = 4` (`ATTITUDE`)
- `SR2_EXTRA2 = 4` (`VFR_HUD`)
- `SR2_EXTRA3 = 2` (`SYS_STATUS` / `BATTERY_STATUS`)
- `SR2_POSITION = 4` (`GLOBAL_POSITION_INT`)
- `SR2_EXT_STAT = 2` (`GPS_RAW_INT`)
- `SR2_RC_CHAN = 2` (`RC_CHANNELS`)

## Board B: AI Thinker ESP32-CAM (`firmware/esp32_cam_stream/`)

Completely independent from Pixhawk / Board A (Wi-Fi 2.4 GHz + `5V >= 1A` power only; no UART wire to Pixhawk or DevKit). Pin map (`CAMERA_MODEL_AI_THINKER`):

- `PWDN=32`, `RESET=-1`, `XCLK=0`, `SIOD=26`, `SIOC=27`
- `Y9/D7=35`, `Y8/D6=34`, `Y7/D5=39`, `Y6/D4=36`, `Y5/D3=21`, `Y4/D2=19`, `Y3/D1=18`, `Y2/D0=5`
- `VSYNC=25`, `HREF=23`, `PCLK=22`, `FLASH=4`

## Medicine IR Presence Sensor (Board A: ESP32 DevKit V1)

Configured in `firmware/esp32_telemetry_bridge/bridge_config.h` with `IR_SENSOR_ENABLED = 1`, `IR_SENSOR_MODE = IR_MODE_DIGITAL_EXPLICIT`, and `IR_DEBOUNCE_MS = 200`. Polarity (`IR_ACTIVE_LOW`) starts at `IR_POLARITY_UNVERIFIED` (`-1`, reporting `UNKNOWN` / `sensorValid = false` to cloud while streaming raw `GPIO33` levels on USB serial `[IR-DIAG]`) until confirmed by Test A (medicine present) and Test B (medicine absent).

| Signal | ESP32 DevKit V1 Pin | Notes / Protection |
|---|---|---|
| IR Sensor `VCC` | **3.3V** | Powers IR module from ESP32 regulated 3.3V rail so `OUT` stays 3.3V logic-safe. |
| IR Sensor `GND` | **GND** | Mandatory common ground with ESP32 and Pixhawk TELEM2 Pin 6. |
| IR Sensor `OUT` | **GPIO33 (`ADC1_CH5`)** | Non-strapping digital input (`digital_explicit` mode). |
| Presence / Connector Sense | **Not connected (`GPIO25` unused)** | `GPIO25` is left disconnected in `IR_MODE_DIGITAL_EXPLICIT`. |

> Never alter `GPIO16` (`RX2`) or `GPIO17` (`TX2`) used by Pixhawk `TELEM2`, and avoid boot strapping pins (`GPIO0`, `GPIO2`, `GPIO5`, `GPIO12`, `GPIO15`).
