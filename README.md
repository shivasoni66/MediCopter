# MEDICOPTER – Real-Time Medical Drone Monitoring & Delivery Platform

**MEDICOPTER** is a medical drone ground control dashboard, cloud backend relay, Patient mobile app, standalone ESP32-CAM video streamer, and wireless ESP32 MAVLink telemetry bridge built for **Pixhawk 2.4.8 (ArduCopter)**.

## Technology Stack

- **Backend (`backend/`)**: Node.js, Express.js, Socket.IO (`/socket.io` operator & `/patient` patient namespaces), WebSocket (`ws` on `/device` and `/camera`), MongoDB Atlas (`mongoose`), Firebase Admin Phone Auth verification, `helmet`, `cors`, `express-rate-limit`, `dotenv` (configured for Render via `render.yaml`)
- **Operator Dashboard (`dashboard/`)**: HTML5, Tailwind CSS (CDN), Vanilla JavaScript, Socket.IO Client v4, Leaflet 1.9.4 (Esri World Imagery & CartoDB Positron) — deployed cleanly on Cloudflare Pages (`dashboard/` root) or local HTTP
- **Patient App (`patient_app/`)**: Flutter (`Riverpod`, `go_router`, `dio`, `socket_io_client`, `flutter_map`, `firebase_auth`) for patient OTP sign-in, medicine requests, live delivery tracking & notifications
- **Telemetry Firmware (`firmware/esp32_telemetry_bridge/`)**: ESP32 DevKit V1 UART2 MAVLink v2/v1 bridge -> `wss://<BACKEND_HOST>:443/device` (`DEVICE_TOKEN` auth, Root CA TLS)
- **Camera Firmware (`firmware/esp32_cam_stream/`)**: Standalone AI Thinker ESP32-CAM JPEG streamer -> `wss://<BACKEND_HOST>:443/camera` (`CAMERA_TOKEN` auth, Root CA TLS, on-demand `START_STREAM`/`STOP_STREAM`), alongside optional local HTTP `CameraWebServer` (`http://medicopter-cam.local:81/stream`)
- **Tests (`backend/tests/`, `tests/`, `patient_app/test/`)**: Backend API/WS/camera/patient suites, dashboard Node/Chrome E2E tests, and Flutter widget/unit suites

## Folder Structure

```text
MEDICOPTER/
├── backend/                          # Production Node.js / Render cloud backend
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
│   └── tests/                        # backend, patient-auth, patient-delivery, medicine-requests, camera-relay
├── dashboard/                        # 9-route Operator SPA + Medicine Requests workspace
├── patient_app/                      # Flutter Patient Mobile Application (Android + unit/widget tests)
├── firmware/
│   ├── esp32_telemetry_bridge/       # Board A: ESP32 DevKit V1 MAVLink -> WSS /device bridge
│   └── esp32_cam_stream/             # Board B: AI Thinker ESP32-CAM -> WSS /camera streamer
│   ├── docs/                             # Complete Final, Hardware, Deployment, Test & User Documentation
│   ├── README.md                         # Project overview and quick start
│   └── ...
├── tests/                            # Dashboard & Chrome E2E verification scripts
└── render.yaml                       # Render blueprint deployment definition
```

## Quick Start (Local Full Stack)

1. Configure and start the backend:
   ```powershell
   cd backend
   cp .env.example .env
   npm ci
   npm start
   ```
2. Serve the dashboard locally over HTTP (required when viewing local `http://medicopter-cam.local:81/stream` mDNS video without HTTPS mixed-content blocking):
   ```powershell
   python -m http.server 8787 --directory dashboard
   ```
3. Open `http://localhost:8787/#/settings`, sign in with your `OPERATOR_TOKEN` (defaults point to `https://medicopter-backend.onrender.com`, or override for local backend), click **Test**, and click **Save Settings**.

## Documentation

- [`docs/PROJECT_FINAL_DOCUMENTATION.md`](docs/PROJECT_FINAL_DOCUMENTATION.md) — System overview, tech stack, backend/dashboard/patient/firmware architecture
- [`docs/HARDWARE_SETUP_AND_CONNECTIONS.md`](docs/HARDWARE_SETUP_AND_CONNECTIONS.md) — Hardware inventory, Pixhawk/IR/ESP32-CAM/servo wiring, power & limits
- [`docs/PRODUCTION_DEPLOYMENT_GUIDE.md`](docs/PRODUCTION_DEPLOYMENT_GUIDE.md) — Render, Cloudflare Pages, Firebase, firmware flashing & APK signing
- [`docs/FINAL_TEST_AND_ACCEPTANCE_REPORT.md`](docs/FINAL_TEST_AND_ACCEPTANCE_REPORT.md) — Complete test results, hardware evidence & release blockers
- [`docs/MEDICOPTER_USER_GUIDE.md`](docs/MEDICOPTER_USER_GUIDE.md) — Plain-English Patient and Operator workflows

## Automated Tests

```powershell
cd backend; npm run test:all
cd ..\patient_app; flutter test test/api_and_auth_test.dart test/demo_mode_test.dart test/models_and_formatters_test.dart test/patient_journey_widget_test.dart test/phase5_realtime_test.dart test/phase5_release_readiness_test.dart test/phase6_medicine_request_test.dart
cd ..
node tests/verify_medicopter.js
node tests/verify_drone_map_marker.js
node tests/verify_geofence.js
node tests/verify_hardware_status.js
node tests/verify_medicine_requests_dashboard.js
node tests/verify_delivery_operations.js
node tests/verify_phase3_dashboard_reliability.js
node tests/verify_phase7_navigation_and_live_video.js
```
