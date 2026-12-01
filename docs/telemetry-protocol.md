# MEDICOPTER Telemetry Protocol

All 8 pages in `dashboard/` subscribe solely to the central validated state in `dashboard/js/telemetry-service.js`, which connects to an operator-configured `ws://<ESP32_IP>:8765/` endpoint (or `http://` REST endpoint).

Full wire schema and acknowledgement format are specified in [backend/contracts/telemetry-websocket.md](../backend/contracts/telemetry-websocket.md).

## Key Rules

1. **No Fabricated Data**: Unread or unsupported sensor values (`rpm`, `roll`, `lat`, `currentAmps`, `estMinutes`, etc.) are sent as `null`, rejected if `NaN`/`Infinity`/out-of-range, and displayed as `N/A` or `Not Reported`. Zero (`0`) is preserved as a valid sensor measurement when finite and within range.
2. **Stale Detection**: If no valid telemetry packet arrives for `> 3500 ms`, `connectionState` transitions to `stale` and a deduplicated warning alert is raised while preserving any previously acquired coordinate strictly labeled as `LAST KNOWN POSITION`.
3. **Telemetry-Only Safety**: Flight control commands remain locked in browser v1.0; use the FlySky FS-i6S RC transmitter for aircraft control.
