# MEDICOPTER – Real-Time Medical Drone Monitoring System

**MEDICOPTER** is an Anveshna medical drone ground control dashboard, cloud backend relay, and wireless ESP32 MAVLink telemetry bridge built for **Pixhawk 2.4.8 (ArduCopter)**.

## Technology Stack

- **Backend (`backend/`)**: Node.js, Express.js, Socket.IO (`/socket.io`), WebSocket (`ws` on `/device`), MongoDB Atlas (`mongoose`), `helmet`, `cors`, `express-rate-limit`, `dotenv` (configured for Render deployment)
- **Frontend (`dashboard/`)**: HTML5, Tailwind CSS (CDN), Vanilla JavaScript, Socket.IO Client v4, Leaflet 1.9.4 (Esri World Imagery & CartoDB Positron)
- **Firmware (`firmware/esp32_telemetry_bridge/`)**: Arduino/ESP32 (`WebSocketsClient` over verified TLS Root CA to `wss://<BACKEND_HOST>:443/device`, FreeRTOS UART2 MAVLink v2/v1 parser, `ArduinoJson`, non-blocking Wi-Fi Station recovery)
- **Tests (`backend/tests/`, `tests/`)**: Automated backend integration tests (`backend.test.js`) and frontend verification suite (`tests/verify_medicopter.js`)

## Folder Structure

```text
MEDICOPTER/
├── backend/                        # Production Node.js / Render cloud backend
│   ├── package.json
│   ├── package-lock.json
│   ├── server.js
│   ├── .env.example
│   ├── contracts/telemetry-websocket.md
│   ├── src/
│   │   ├── config/
│   │   ├── controllers/
│   │   ├── middleware/
│   │   ├── models/
│   │   ├── routes/
│   │   ├── services/
│   │   ├── utils/
│   │   └── websocket/
│   └── tests/backend.test.js
├── dashboard/                      # 8-page SPA consuming Socket.IO + REST API
├── firmware/esp32_telemetry_bridge/# ESP32 Cloud WSS outbound bridge (+ optional local dev mode)
├── docs/                           # Architecture, wiring, protocol & testing guides
├── tests/                          # Frontend verification suite & isolated packet fixtures
└── render.yaml                     # Render blueprint deployment definition
```

## Quick Start (Local Full Stack)

1. Configure and start the backend:
   ```powershell
   cd backend
   cp .env.example .env
   npm install
   npm start
   ```
2. Serve the dashboard from project root:
   ```powershell
   python -m http.server 8787 --directory dashboard
   ```
3. Open `http://localhost:8787/#/settings` and configure your **Backend API Base URL** and **Socket.IO URL** (e.g. `http://localhost:10000` locally or `https://<your-service>.onrender.com` on Render).

## Automated Tests

```powershell
cd backend; npm test
node tests/verify_medicopter.js
```
