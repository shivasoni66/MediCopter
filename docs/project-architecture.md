# MEDICOPTER Project Architecture

## High-Level Data Flow

```text
Pixhawk 2.4.8 (ArduCopter, TELEM2 @ 57600 8N1)
   │  MAVLink v2/v1 UART
   ▼
Board A: ESP32 DevKit V1 (firmware/esp32_telemetry_bridge)
   │  Outbound WSS: wss://<YOUR_BACKEND>.onrender.com/device (x-device-token)
   ▼
MEDICOPTER Cloud Backend (backend/server.js on Render)
   ├── Authenticated Device WebSocket (/device) + Telemetry Validator
   ├── Authenticated Camera WebSocket (/camera) + On-Demand JPEG Relay
   ├── MongoDB Atlas (Missions, Flights, Alerts, Deliveries, Medicine Requests, 24h TTL Samples)
   ├── Express REST API (/health, /api/devices, /api/telemetry, /api/cameras, /api/missions, /api/flights, /api/alerts, /api/deliveries, /api/medicine-requests, /api/patient/*)
   └── Socket.IO Server (/socket.io for Operator, /patient for Patient App)
   ▼
Consumers
   ├── Operator Dashboard (dashboard/ — 9 routes + Medicine Requests, Cloudflare Pages or local HTTP)
   │     └── Also supports optional Direct Local Camera (mDNS) HTTP MJPEG (`http://medicopter-cam.local:81/stream`) when served over HTTP
   └── Patient App (patient_app/ — Flutter + Firebase Phone Auth + Socket.IO /patient)

Board B: AI Thinker ESP32-CAM (firmware/esp32_cam_stream)
   └── Standalone Wi-Fi -> Outbound WSS: wss://<YOUR_BACKEND>.onrender.com/camera (x-camera-token)
```

## Implemented Components

- **Backend (`backend/`)**: Single shared HTTP server binding `0.0.0.0:$PORT` for Render with Express REST routes, `/device` and `/camera` authenticated WebSocket servers (`ws`), `/socket.io` + `/patient` Socket.IO namespaces, MongoDB Atlas persistence, Firebase Admin patient auth, rate limiting, CORS origin whitelist, stale monitors, and confirmed flight/delivery recording.
- **Dashboard (`dashboard/`)**: Real-data hardware monitoring SPA (9 sidebar routes + Medicine Requests workspace), strict numeric/heartbeat-vs-sensor validation, stale-data detection, `N/A` unpopulated states, zero simulated telemetry, deployed to Cloudflare Pages (`dashboard/` root).
- **Patient App (`patient_app/`)**: Flutter Android patient client using Firebase Phone OTP Auth + Riverpod + GoRouter + Socket.IO `/patient` live delivery & medicine-request tracking.
- **Telemetry Bridge (`firmware/esp32_telemetry_bridge/`)**: FreeRTOS UART2 MAVLink reader, outbound TLS WebSocket client (`BRIDGE_MODE_CLOUD`) with Root CA bundle + backoff recovery, telemetry-only v1.0 safety lock.
- **Standalone Camera (`firmware/esp32_cam_stream/` or local `CameraWebServer`)**: Completely separate board from MAVLink/Pixhawk. Supports `Local Camera (mDNS)` (`http://medicopter-cam.local:81/stream`) on local HTTP dashboards or outbound `WSS /camera` relay with standalone WSS firmware.
