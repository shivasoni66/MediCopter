# MEDICOPTER Testing Guide

## 1. Backend Integration Tests (`backend/tests/`)

Run all 5 backend verification suites (`backend.test.js`, `patient-auth.test.js`, `patient-delivery.test.js`, `medicine-requests.test.js`, `camera-relay.test.js`):

```powershell
cd backend
npm test
```

## 2. Dashboard & Chrome E2E Suites (`tests/`)

Run the frontend and headless Chrome verification suites:

```powershell
node tests/verify_medicopter.js
node tests/verify_drone_map_marker.js
node tests/verify_geofence.js
node tests/verify_hardware_status.js
node tests/verify_medicine_requests_dashboard.js
node tests/verify_phase7_navigation_and_live_video.js
```

## 3. Patient Flutter App (`patient_app/`)

```powershell
cd patient_app
flutter analyze
flutter test
```

## 4. Manual Browser & Hardware Verification

1. Start the backend (`cd backend; npm start`) or point Settings to `https://medicopter-backend.onrender.com`, and serve the dashboard over local HTTP (`python -m http.server 8787 --directory dashboard`).
2. Open `http://localhost:8787/#/settings`, sign in with `OPERATOR_TOKEN`, click **Test**, and click **Save Settings**.
3. Open **Live Video** (`#/live-video`) and choose `Backend WSS Relay` (requires standalone `firmware/esp32_cam_stream/` flashed on ESP32-CAM) or `Local Camera (mDNS)` (`http://medicopter-cam.local:81/stream` over local HTTP with `CameraWebServer`).
