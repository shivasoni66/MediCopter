# MEDICOPTER Project Architecture

## High-Level Data Flow

```text
Pixhawk 2.4.8 (ArduCopter, TELEM2 @ 57600 8N1)
   │  MAVLink v2/v1 UART
   ▼
ESP32 DevKit V1 (firmware/esp32_telemetry_bridge)
   │  Wi-Fi Station Mode (Mobile Hotspot)
   │  WebSocket Server: ws://<ESP32_IP>:8765/
   ▼
MEDICOPTER Dashboard (dashboard/index.html)
   ├── dashboard/js/telemetry-service.js  (Single validated telemetry store)
   ├── dashboard/js/app.js                (Hash router + shared Leaflet map)
   ├── dashboard/js/components/           (Header, sidebar, UI helpers)
   └── dashboard/js/pages/                (8 page renderers)
```

## Current Implementation Status

- **Dashboard (`dashboard/`)**: Real-data hardware monitoring UI (8 hash-routed pages, operator-configured WebSocket/REST stream, strict numeric validation, 3.5s stale-data detection, `localStorage` persistence for operator configs & confirmed flights, zero simulated operational data).
- **Isolated Test Suite (`tests/`)**: Offline hardware packet fixtures (`tests/fixtures/`) and automated verification (`tests/verify_medicopter.js`), never imported into production `dashboard/`.
- **ESP32 Firmware (`firmware/esp32_telemetry_bridge/`)**: FreeRTOS UART2 MAVLink reader, exponential-backoff Wi-Fi Station recovery, WebSocket server, telemetry-only v1.0 safety lock.
- **Backend (`backend/`)**: Not yet implemented. Planned Node.js/Express/MongoDB/Socket.IO architecture documented in `backend/contracts/`.
- **Camera (`AI Thinker ESP32-CAM`)**: Separate standalone device; shown as `Unavailable` because it is not polled by the MAVLink bridge.
