# MEDICOPTER Hardware Wiring & Pinout

## Hardware Inventory

- **Flight Controller**: Pixhawk 2.4.8 running ArduPilot / ArduCopter
- **GPS + Compass**: u-blox NEO-M8N
- **Telemetry Bridge**: ESP32 DevKit V1
- **RC Transmitter**: FlySky FS-i6S
- **Camera**: AI Thinker ESP32-CAM (separate device)
- **Payload Mechanism**: SG90 servo release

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
