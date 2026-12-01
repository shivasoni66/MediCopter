# MEDICOPTER – Real-Time Medical Drone Monitoring System

**MEDICOPTER** is an Anveshna medical drone ground control dashboard and wireless ESP32 MAVLink telemetry bridge built for **Pixhawk 2.4.8 (ArduCopter)**.

## Technology Stack

- **Frontend (`dashboard/`)**: HTML5, Tailwind CSS (CDN), Vanilla JavaScript, Inter & JetBrains Mono fonts, Material Symbols Outlined, Leaflet 1.9.4 (Esri World Imagery & CartoDB Positron)
- **Firmware (`firmware/esp32_telemetry_bridge/`)**: Arduino/ESP32 (FreeRTOS UART2 MAVLink v2/v1 parser, `WebSocketsServer`, `ArduinoJson`, non-blocking Wi-Fi Station recovery)
- **Backend (`backend/`)**: Planned Node.js / Express / MongoDB / Socket.IO (protocol contracts documented; server not yet implemented)
- **Tests (`tests/`)**: Isolated hardware packet fixtures and verification script (`tests/verify_medicopter.js`)

## Folder Structure

```text
MEDICOPTER/
├── dashboard/
│   ├── index.html                  # 8-page SPA shell
│   ├── assets/
│   │   ├── css/dashboard.css       # Custom layout & Leaflet styles
│   │   └── images/medicopter-icon.svg
│   └── js/
│       ├── app.js                  # Hash router, shared Leaflet map, event controller
│       ├── telemetry-service.js    # Single validated hardware telemetry store
│       ├── components/             # Shared UI helpers, header & sidebar chrome
│       └── pages/                  # Page renderers for all 8 views
├── backend/
│   ├── README.md                   # Backend status & planned architecture
│   └── contracts/telemetry-websocket.md
├── firmware/
│   └── esp32_telemetry_bridge/
│       ├── esp32_telemetry_bridge.ino
│       ├── bridge_config.h
│       ├── secrets.h               # Local gitignored Wi-Fi credentials
│       ├── README.md
│       └── .gitignore
├── tests/
│   ├── fixtures/hardware-packets.js
│   └── verify_medicopter.js
├── docs/                           # Architecture, wiring, protocol & testing guides
├── README.md
└── .gitignore
```

## Quick Start (Dashboard)

Run the dashboard from the project root:

```powershell
python -m http.server 8787 --directory dashboard
```

Open in your browser:

```text
http://localhost:8787/#/dashboard
```

All telemetry cards start unpopulated (`N/A`, `No Fix`, `Waiting for Pixhawk`, `DISCONNECTED`) until an operator configures a valid `ws://<ESP32_IP>:8765/` endpoint in **Settings** (`#/settings`) and live MAVLink packets arrive.

## Run Automated Verification

```powershell
node tests/verify_medicopter.js
```
