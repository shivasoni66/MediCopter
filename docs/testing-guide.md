# MEDICOPTER Testing Guide

## 1. Automated Verification Suite (Tests A–I)

Run the offline verification suite against the isolated hardware fixtures in `tests/fixtures/`:

```powershell
node tests/verify_medicopter.js
```

This tests empty states across all 8 pages, ESP32 disconnect/reconnect, Pixhawk heartbeat without GPS fix (`No Fix` & `(0,0)` guard), valid 3D GPS updates, battery updates, partial telemetry fields (`null`/`NaN`/`Infinity`/out-of-range), `>3.5s` stale detection & automatic alert resolution, operator mission persistence, confirmed hardware flight recording, and HTTP 200 asset checks.

## 2. Manual Browser & Hardware Verification

1. Start the static server from the repository root:
   ```powershell
   python -m http.server 8787 --directory dashboard
   ```
2. Open `http://localhost:8787/#/dashboard` and confirm zero fake coordinates, empty mission/flight/alert states, and `DISCONNECTED` header status before configuration.
3. Configure `ws://<ESP32_IP>:8765/` on **Settings** (`#/settings`), click **Test**, and **Save Settings**.
4. Verify live hardware packets on **GPS Tracking**, **Telemetry**, and **Hardware Status** as the ESP32 and Pixhawk report real MAVLink frames.
5. Toggle Wi-Fi or TELEM2 TX off briefly: confirm transition to `STALE DATA` after 3.5s, `LAST KNOWN POSITION` labeling on the map overlay, and automatic recovery upon reconnection.
