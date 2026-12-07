# MEDICOPTER Telemetry WebSocket, Socket.IO & Cloud Contract

This contract defines the wire protocol between **ESP32 DevKit V1** (`firmware/esp32_telemetry_bridge/`), **MEDICOPTER Cloud Backend** (`backend/`), and the **8-page Web Dashboard** (`dashboard/`).

## 1. Device WebSocket Endpoint (`/device`)

- **Cloud Transport (Production)**: ESP32 connects outbound as a WebSocket client over verified TLS (`wss://<BACKEND_HOST>:443/device`) using Root CA certificates in `root_ca.h`.
- **Authentication Headers (verified before HTTP 101 Upgrade)**:
  - `x-device-token: <DEVICE_TOKEN>` (or `Authorization: Bearer <DEVICE_TOKEN>`)
  - `x-device-id: <DEVICE_ID>` (e.g. `MEDICOPTER-01`)
- Missing, unavailable, or invalid sensor values MUST be transmitted as `null` (rendered as `N/A`, `Invalid Reading`, or `Unavailable`—never fabricated).

```json
{
  "deviceId": "MEDICOPTER-01",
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
  "gpsRawAltMsl": "<float_msl_m | null>",
  "baroAlt": "<float_baro_m | null>",
  "groundSpeed": "<float_mps | null>",
  "verticalSpeed": "<float_mps | null>",
  "heading": "<int_deg_0_360 | null>",
  "roll": "<float_deg | null>",
  "pitch": "<float_deg | null>",
  "yaw": "<int_deg_0_360 | null>",
  "batteryPct": "<int_0_100 | null>",
  "batteryPctSource": "BATTERY_STATUS.battery_remaining | SYS_STATUS.battery_remaining | null",
  "battPctAgeMs": "<uint32_ms | null>",
  "voltage": "<float_volts | null>",
  "voltageValid": "<boolean>",
  "voltageSource": "BATTERY_STATUS.voltages[] | SYS_STATUS.voltage_battery | null",
  "voltages": "<[cell_mv...] | null>",
  "battVoltAgeMs": "<uint32_ms | null>",
  "currentAmps": "<float_amps | null>",
  "currentSource": "BATTERY_STATUS.current_battery | SYS_STATUS.current_battery | null",
  "remainingCapacityMah": "<int_mah | null>",
  "estMinutes": "<int_minutes | null>",
  "rssiDbm": "<int_dbm | null>",
  "rssiAgeMs": "<uint32_ms | null>",
  "rcChannelCount": "<int_0_18 | null>",
  "rcValidChannelCount": "<int_0_18 | null>",
  "rcChannels": "<[ch1_us..chN_us] | null>",
  "rcInputValid": "<boolean | null>",
  "rcInputLost": "<boolean>",
  "rcAgeMs": "<uint32_ms | null>",
  "rcInputAgeMs": "<uint32_ms | null>",
  "satellites": "<int_count | null>",
  "gpsFix": "No Fix | 2D Fix | 3D Fix | DGPS | RTK Float | 3D RTK Fix | Unknown",
  "gpsAgeMs": "<uint32_ms | null>",
  "hdop": "<float | null>",
  "gpsVelMs": "<float_mps | null>",
  "servoOutputsUs": "<[ch1_us..ch8_us] | null>",
  "servoAgeMs": "<uint32_ms | null>",
  "motorOutputsValid": "<boolean | null>",
  "rpm": "<[m1, m2, m3, m4] | null>",
  "escRpmAgeMs": "<uint32_ms | null>",
  "armed": "<boolean | null>",
  "flightMode": "<string | null>",
  "stageIndex": "<int_0_6 | null>",
  "payload": {
    "medicineStatus": "PRESENT | ABSENT | UNKNOWN",
    "sensorConnected": "<boolean>",
    "sensorValid": "<boolean>",
    "sensorMode": "disabled | digital_with_sense | analog_window | digital_explicit | unconfigured",
    "sampleAgeMs": "<uint32_ms | null>",
    "changedAgoMs": "<uint32_ms | null>"
  }
}
```

## 2. Dashboard Real-Time Socket.IO Events (`/socket.io`)

- **Authentication**: Operator session token or `OPERATOR_TOKEN` required in `handshake.auth.token`, `x-operator-token`, or `Authorization: Bearer` (reuses `io.use(...)`; `DEVICE_TOKEN` is rejected).
- `device:status` — `{ deviceId, connectionState, wsConnected, wsStatusLabel, telemetryValid, stale, packetCount, source, wifiRssiDbm, serverTimeMs, lastConnectedAt, lastDisconnectedAt, lastTelemetryAt, lastTelemetryMs, packetAgeMs, lastHeartbeatAt, lastHeartbeatMs, heartbeatAgeMs, lastPacketTimeStr }`
- `telemetry:update` — Validated telemetry snapshot for all 8 dashboard pages (includes `serverTimeMs`, `packetAgeMs`, `heartbeatAgeMs`, `*AgeServerMs`, and independent `last*At` timestamps)
- `telemetry:stale` — Emitted when `> 3500 ms` elapse without a valid telemetry frame
- `mission:update` — `{ action: "created" | "updated" | "deleted", mission }`
- `flight:completed` — `{ flight }` persisted to MongoDB Atlas after confirmed armed airborne flight + disarm
- `alert:new` / `alert:resolved` — `{ alert }` deduplicated hardware, battery, GPS, or link status alerts
- `command:ack` — `{ command, accepted: false, status: "REJECTED", mode: "telemetry_only", code: "TELEMETRY_ONLY_LOCK", message }`

## 3. Command Safety Lock

`backend/` and `firmware/esp32_telemetry_bridge/` v1.0 are strictly **telemetry-only**: any command request over `/api/commands`, Socket.IO `command`, or `/device` returns `accepted: false` (`TELEMETRY_ONLY_LOCK`) and is never forwarded to Pixhawk.
