# MEDICOPTER Backend Status & Planned Architecture

## Current Status

**Not yet implemented.**  
Currently, the MEDICOPTER dashboard connects directly in **Live Hardware Mode** to an operator-configured **ESP32 DevKit V1 WebSocket Bridge** (`ws://<ESP32_IP>:8765/`). No Node.js backend server or database is running in this repository yet; operator-entered mission configurations, settings, and confirmed flight session records are persisted strictly in browser `localStorage` and labeled accordingly.

## Active Protocol Contract

See [telemetry-websocket.md](./contracts/telemetry-websocket.md) for the JSON telemetry payload schema expected by `dashboard/js/telemetry-service.js` and produced by `firmware/esp32_telemetry_bridge/esp32_telemetry_bridge.ino`.

## Planned Architecture (Future Implementation)

When the backend service is implemented, it is planned to use:

- **Runtime**: Node.js + Express (REST API for mission CRUD, backend flight history archival, and authentication)
- **Database**: MongoDB (persistent mission storage, server-backed flight logs, and alert archives)
- **Real-Time Transport**: Socket.IO / WebSocket relay between the ESP32/MAVLink stream and multi-client GCS dashboards
- **Safety Gate**: Whitelisted MAVLink command validation with explicit Pixhawk `COMMAND_ACK` forwarding
