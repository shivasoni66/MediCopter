# MEDICOPTER Project Architecture

## High-Level Data Flow

```text
Pixhawk 2.4.8 (ArduCopter, TELEM2 @ 57600 8N1)
   │  MAVLink v2/v1 UART
   ▼
ESP32 DevKit V1 (firmware/esp32_telemetry_bridge)
   │  Wi-Fi Station Mode + NTP + Root CA TLS Verification
   │  Outbound WSS: wss://<YOUR_BACKEND>.onrender.com/device (x-device-token)
   ▼
MEDICOPTER Cloud Backend (backend/server.js on Render)
   ├── Authenticated Device WebSocket (/device) + Telemetry Validator
   ├── MongoDB Atlas (Missions, Confirmed Flights, Alerts, 24h TTL Sampled History)
   ├── Express REST API (/health, /api/devices, /api/telemetry, /api/missions, /api/flights, /api/alerts)
   └── Dashboard Socket.IO Server (/socket.io)
   ▼
MEDICOPTER Web Dashboard (dashboard/index.html)
   ├── dashboard/js/telemetry-service.js  (Socket.IO + REST client & validated state store)
   ├── dashboard/js/app.js                (Hash router + shared Leaflet map)
   ├── dashboard/js/components/           (Header, sidebar, UI helpers)
   └── dashboard/js/pages/                (8 page renderers)
```

## Implemented Components

- **Backend (`backend/`)**: Single shared HTTP server binding `0.0.0.0:$PORT` for Render with Express REST routes, `/device` authenticated WebSocket server (`ws`), `/socket.io` dashboard broadcaster, MongoDB Atlas persistence, rate limiting, CORS origin whitelist, stale telemetry monitor, and confirmed flight session recorder.
- **Dashboard (`dashboard/`)**: Real-data hardware monitoring UI (8 hash-routed pages, backend Socket.IO + REST configuration, strict numeric validation, 3.5s stale-data detection, `N/A` unpopulated states, zero simulated telemetry).
- **ESP32 Firmware (`firmware/esp32_telemetry_bridge/`)**: FreeRTOS UART2 MAVLink reader, outbound TLS WebSocket client (`BRIDGE_MODE_CLOUD`) with Root CA bundle (`root_ca.h`) + exponential backoff recovery, telemetry-only v1.0 safety lock, and optional local dev WS server (`BRIDGE_MODE_LOCAL`).
- **Camera (`AI Thinker ESP32-CAM`)**: Separate standalone device; shown as `Unavailable` because it is not polled by the MAVLink bridge.
