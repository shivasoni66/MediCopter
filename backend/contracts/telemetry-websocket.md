# MEDICOPTER Telemetry WebSocket & Command Contract

This contract defines the JSON schema consumed by `dashboard/js/telemetry-service.js` and produced by `firmware/esp32_telemetry_bridge/esp32_telemetry_bridge.ino` (and any future backend server).

## 1. WebSocket Telemetry Stream (`ws://` or `wss://`)

Operator-configured endpoint: `ws://<ESP32_IP>:8765/` (1–5 Hz).  
Missing, unavailable, or invalid sensor values MUST be transmitted as `null` (rendered as `N/A`, `Invalid Reading`, or `Unavailable` in the dashboard—never fabricated).

```json
{
  "source": "esp32_mavlink_bridge",
  "timestampMs": "<uint32_ms>",
  "wifiRssiDbm": "<int_dbm | null>",
  "lat": "<float_deg | null>",
  "lng": "<float_deg | null>",
  "altitude": "<float_msl_m | null>",
  "agl": "<float_agl_m | null>",
  "altitudeSource": "GLOBAL_POSITION_INT.alt | VFR_HUD.alt | null",
  "globalPosAltMsl": "<float_msl_m | null>",
  "globalPosAgl": "<float_agl_m | null>",
  "globalPosAgeMs": "<uint32_ms | null>",
  "vfrHudAltMsl": "<float_msl_m | null>",
  "vfrHudAgeMs": "<uint32_ms | null>",
  "baroAlt": "<float_baro_m | null>",
  "groundSpeed": "<float_mps | null>",
  "verticalSpeed": "<float_mps | null>",
  "heading": "<int_deg_0_360 | null>",
  "roll": "<float_deg | null>",
  "pitch": "<float_deg | null>",
  "yaw": "<int_deg_0_360 | null>",
  "batteryPct": "<int_0_100 | null>",
  "battPctAgeMs": "<uint32_ms | null>",
  "voltage": "<float_volts | null>",
  "voltageValid": "<boolean>",
  "voltageSource": "BATTERY_STATUS.voltages[] | SYS_STATUS.voltage_battery | null",
  "voltages": "<[cell_mv...] | null>",
  "battVoltAgeMs": "<uint32_ms | null>",
  "currentAmps": "<float_amps | null>",
  "remainingCapacityMah": "<int_mah | null>",
  "estMinutes": "<int_minutes | null>",
  "rssiDbm": "<int_dbm | null>",
  "satellites": "<int_count | null>",
  "gpsFix": "No Fix | 2D Fix | 3D Fix | DGPS | RTK Float | 3D RTK Fix",
  "gpsAgeMs": "<uint32_ms | null>",
  "hdop": "<float | null>",
  "payloadStatus": "<string | Not Reported>",
  "rpm": "<[m1, m2, m3, m4] | null>",
  "armed": "<boolean | null>",
  "flightMode": "<string | null>",
  "stageIndex": "<int_0_6 | null>"
}
```

## 2. Command Safety Status

`firmware/esp32_telemetry_bridge` v1.0 is strictly **telemetry-only**: browser flight execution commands are disabled in the dashboard and rejected with `accepted: false` on the bridge.

```json
{
  "ack": {
    "command": "<COMMAND_NAME>",
    "accepted": false,
    "message": "Command rejected: ESP32 bridge v1.0 is telemetry-only (flight command forwarding disabled)."
  }
}
```
