# MEDICOPTER Testing Guide

## 1. Backend Integration Tests (`backend/tests/backend.test.js`)

Run the automated backend verification suite (tests Express `/health`, MongoDB connection failure `503` behavior, authenticated `/device` WS, invalid/missing device token rejection `401`, telemetry validation & missing fields, stale detection & reconnect, Socket.IO broadcasts & CORS, Mission CRUD, Flight history & Alert persistence against real `mongod`):

```powershell
cd backend
npm test
```

## 2. Frontend & End-to-End Integration Suite (`tests/verify_medicopter.js`)

Run the frontend verification suite across all 8 pages + live backend Socket.IO/WS/REST integration:

```powershell
node tests/verify_medicopter.js
```

## 3. Manual Browser & Hardware Verification

1. Start the backend (`cd backend; npm start`) and dashboard static server (`python -m http.server 8787 --directory dashboard`).
2. Open `http://localhost:8787/#/settings`, enter your Backend API & Socket.IO URL (e.g., `http://localhost:10000` or your Render `https://*.onrender.com` URL), click **Test**, and click **Save Settings**.
3. Flash `firmware/esp32_telemetry_bridge/esp32_telemetry_bridge.ino` with `WIFI_SSID`, `WIFI_PASSWORD`, `DEVICE_TOKEN`, and `BACKEND_WS_HOST` set in gitignored `secrets.h`.
4. Confirm live telemetry updates across all 8 pages via Render/local backend.
