# MEDICOPTER Telemetry Protocol

All 8 pages in `dashboard/` subscribe to the central store in `dashboard/js/telemetry-service.js`, which connects via **Socket.IO** and **REST API** to the Node.js **Render Backend** (`backend/server.js`), receiving real-time MAVLink telemetry relayed from the **ESP32 DevKit V1** over authenticated outbound **WSS (`/device`)**.

Full wire schema, Socket.IO event catalog, and command safety format are specified in [backend/contracts/telemetry-websocket.md](../backend/contracts/telemetry-websocket.md).

## Key Rules

1. **No Fabricated Data**: Unread or unsupported sensor values (`rpm`, `roll`, `lat`, `currentAmps`, `estMinutes`, etc.) are transmitted as `null`, rejected on out-of-range corruption, and displayed as `N/A`, `Invalid Reading`, or `Unavailable`. Zero (`0`) is preserved as a valid measurement when finite and within range.
2. **Stale Detection**: If no valid telemetry packet arrives for `> 3500 ms`, the backend emits `telemetry:stale` & `device:status`, raises a deduplicated `Telemetry Stale` alert, and preserves any previously acquired coordinate strictly labeled as `LAST KNOWN POSITION`.
3. **Telemetry-Only Safety**: Flight control commands remain locked across browser, backend `/api/commands` & Socket.IO, and ESP32 v1.0; use the FlySky FS-i6S RC transmitter for aircraft control.
