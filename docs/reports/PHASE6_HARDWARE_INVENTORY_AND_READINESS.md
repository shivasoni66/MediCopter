# MEDICOPTER — Phase 6: Hardware Inventory, Bench Verification & Regulatory Readiness

> **Document Scope**: Read-only baseline hardware/firmware audit, safety protocols, controlled bench/outdoor verification procedures, and regulatory readiness checklist prepared at `2026-12-09` (`git HEAD: 730ccc4`).
> **Verification Boundary**: During this session, no physical drone hardware (`Pixhawk 2.4.8`, `ESP32 DevKit V1`, `ESP32-CAM`, `LiPo battery`, `SG90` servo, `FlySky FS-i6S`) or physical Android device was attached to the workstation (host COM scan showed only Bluetooth SPP links `COM3`/`COM4`/`COM6`/`COM7`; `adb devices` showed none; live Render `/health` confirmed `MEDICOPTER-01` `disconnected`). All unexecuted physical checks remain marked `NOT TESTED` or `BLOCKED` in [PHASE6_HARDWARE_ACCEPTANCE_MATRIX.md](./PHASE6_HARDWARE_ACCEPTANCE_MATRIX.md).

---

## 1. Hardware Inventory & Configuration Baseline

### 1.1 Physical Components & Confirmed Wiring Map (From Repo Inspection & User Spec)

| Component | Expected Model / Spec | Interface / Pin Mapping | Power Source | Verification Status |
|---|---|---|---|---|
| **Flight Controller** | Pixhawk 2.4.8 running ArduPilot / ArduCopter | `TELEM2`: Pin 2 (`TX`) -> ESP32 `GPIO16` (`RX2`), Pin 3 (`RX`) -> ESP32 `GPIO17` (`TX2`), Pin 6 (`GND`) -> `GND` @ `57600` baud `8N1` | Pixhawk Power Module (`5V` regulated BEC) | Firmware/Docs Inspected; Physical Port/Params `NOT TESTED` |
| **Telemetry Bridge (Board A)** | ESP32 DevKit V1 (`esp32:esp32:esp32doit-devkit-v1`) | `UART2` (`GPIO16`/`GPIO17`), `IR OUT` (`GPIO33`), USB Debug `115200` baud, Outbound `WSS /device` | Regulated `5V` BEC to `VIN` / `5V` or USB (never Pixhawk `5V` -> `3.3V`) | Compiled Read-Only; Physical Hardware `NOT TESTED` |
| **GPS + Compass** | u-blox NEO-M8N | Dedicated Pixhawk GPS + I2C compass port (must NOT use CAN port) | Pixhawk GPS port `5V` | Docs Inspected; Connector/Fix/Compass `NOT TESTED` |
| **Medicine IR Sensor** | Digital IR obstacle/presence module | `VCC -> 3.3V`, `GND -> GND`, `OUT -> GPIO33` (`digital_explicit`, active-low: `LOW=PRESENT`, `HIGH=ABSENT`, `GPIO25` unconnected) | ESP32 `3.3V` output | Firmware/Backend Verified; Physical Bench `NOT TESTED` |
| **Payload Release Servo** | SG90 micro servo | Previously configured on Pixhawk `AUX OUT 2` (`SERVO10_FUNCTION=28`), controlled by FlySky FS-i6S Channel 7 / `SWA` | Separate regulated `5V` servo rail | **Wiring/Params Unverified & Telemetry Gap Found** (`NOT TESTED`) |
| **Camera (Board B)** | AI Thinker ESP32-CAM + `OV2640` (`esp32:esp32:esp32cam`) | Standalone board; camera sensor pins `PWDN=32`, `XCLK=0`, `SIOD=26`, `SIOC=27`, `D0..D7`, `VSYNC=25`, `HREF=23`, `PCLK=22` | Dedicated regulated `5V >= 1A` supply (NEVER ESP32 DevKit `3.3V`) | Compiled Read-Only; Physical Hardware `NOT TESTED` |
| **RC Link** | FlySky FS-i6S transmitter + receiver | Receiver `PPM/iBUS` -> Pixhawk `RCIN`; manual flight control remains on FS-i6S (`CH7/SWA` aux) | Receiver from Pixhawk RC rail | Telemetry Contract Audited; Physical Link `NOT TESTED` |
| **ESCs & Motors** | 4x SimonK 30A one-way PWM ESCs + brushless motors (`M1..M4`) | Pixhawk `MAIN OUT 1..4` (`servo1_raw..servo4_raw`, `SERVO_OUTPUT_RAW` `port=0`) | `3S LiPo` pack directly to ESCs | Contract Audited (`rpm=null`); Bench Spin `NOT TESTED` |
| **Battery Pack** | 3S LiPo battery + Pixhawk power module | Power module XT60 inline + `PM` 6-pin cable to Pixhawk `POWER` | Primary flight battery | Multimeter & `BATT_VOLT_MULT` Calibration `NOT TESTED` |

### 1.2 Firmware Source Inventory & Checksums (Read-Only)

Captured at Git `HEAD` `730ccc4` (`firmware/` completely unmodified):

| File | Size (Bytes) | SHA-256 Digest | Notes |
|---|---|---|---|
| `firmware/esp32_telemetry_bridge/esp32_telemetry_bridge.ino` | `53,460` | `9E7E1C1E76519C1E35C0F12DA45003A1287CA828E8EFD5DFF3E38A88C3C953C4` | Cloud WSS compile (`arduino-cli 1.6.0`): `1,193,254 B` (`91%`) flash, `52,632 B` (`16%`) RAM |
| `firmware/esp32_telemetry_bridge/bridge_config.h` | `4,816` | `42C0228AE5672E1844E44ED437BA1E94302B192E22333A7F4C0F6C002535DB3C` | `TELEMETRY_INTERVAL_MS=500` (2 Hz), `IR_ACTIVE_LOW=1`, `IR_KEEPALIVE_MS=2000`, `BATTERY_CELL_COUNT=0` |
| `firmware/esp32_telemetry_bridge/root_ca.h` | `5,722` | `87012AD7992B11C0901377D9FA461A019CC380CF416AF69D3496CB4C6F7EB95A` | ISRG Root X1 + GTS Root R1/R4 for TLS verification |
| `firmware/esp32_telemetry_bridge/secrets.example.h` | `860` | `98A3CBD23A52A2F9A2A86D8CC4AE99DE3FC34699D9CDE486A45206F05720DC2` | Placeholder template (live `secrets.h` gitignored & unread) |
| `firmware/esp32_cam_stream/esp32_cam_stream.ino` | `3,213` | `834B8DE0F0A443A264D7BB1FB40D19AEFF80BBB3272AE3BD852627772472F014` | Standalone `/camera` WSS relay streamer (`medicopter-esp32-cam-v1.0.0`) |
| `firmware/esp32_cam_stream/camera_config.h` | `5,026` | `39DB8126260512A0689CEAA3824055DF27931F3BC446F5BE60FF85BC88C40AD9` | `QVGA` `320x240` JPEG `q=14`, `4 FPS` default, `64 KB` ceiling |
| `firmware/esp32_cam_stream/camera_network.h` | `12,755` | `C3EB45B7AD540BF0CF5BAFEEBB2C2FC0A16B0C9E038DC2BA5FC6ED1A53E437E3` | Non-blocking Wi-Fi + NTP + WSS backoff + `START_STREAM`/`STOP_STREAM` |
| `firmware/esp32_cam_stream/camera_stream.h` | `7,869` | `5ED47846517DB5B8366AD0294ADF2208620820D801F7F691B0218D762BB7F1A9` | JPEG SOI/EOI check, adaptive quality/resolution downscale |
| `firmware/esp32_cam_stream/camera_root_ca.h` | `5,924` | `BBB31A122F9BC1CC2CF2D45ADA1A460FE2BAAF035628E880D568A5702C2D2067` | TLS Root CA bundle for `wss://<host>/camera` |

---

## 2. Critical Findings From Code & Protocol Audit

1. **SG90 `AUX OUT 2` (`SERVO10`) PWM Filtered Out by Bridge Firmware**:
   - *Evidence*: [`bridge_config.h`](../../firmware/esp32_telemetry_bridge/bridge_config.h#L27-L32) defines `MOTOR_SERVO_PORT = 0`; [`esp32_telemetry_bridge.ino`](../../firmware/esp32_telemetry_bridge/esp32_telemetry_bridge.ino#L1017-L1018) filters `if (srv.port == MOTOR_SERVO_PORT)` (`MAIN OUT 1–8` only).
   - *Impact*: When Pixhawk emits `SERVO_OUTPUT_RAW` for `AUX OUT` (`port = 1`, channels `9–16`), `SERVO10` (SG90 on `AUX OUT 2`) is discarded by the bridge and never appears in `servoOutputsUs[0..7]`. Only FlySky `RC_CHANNELS` Channel 7 input (`rcChannels[6]`) reaches telemetry unless a separate/additive AUX field is proposed in a future firmware revision (not modified here per Phase 6 read-only rule).
2. **IR Sensor `digital_explicit` Cable Disconnect Limitation**:
   - *Evidence*: [`esp32_telemetry_bridge.ino`](../../firmware/esp32_telemetry_bridge/esp32_telemetry_bridge.ino#L391-L395) sets `outConnected = true` unconditionally when `IR_SENSOR_MODE == IR_MODE_DIGITAL_EXPLICIT`, and [`bridge_config.h`](../../firmware/esp32_telemetry_bridge/bridge_config.h#L95) sets `IR_USE_INTERNAL_PULLUP = 0`.
   - *Impact*: An unplugged or broken signal wire on `GPIO33` leaves the CMOS pin floating and can still report `sensorConnected: true, sensorValid: true` with bogus `PRESENT`/`ABSENT`. [`telemetry-validator.js`](../../backend/src/utils/telemetry-validator.js#L118-L120) correctly reflects `connectionVerified = false` for `digital_explicit` (`true` only for `digital_with_sense` / `analog_window`).
3. **3S Battery Cell Count & Power Calibration Unconfigured (`BATTERY_CELL_COUNT = 0`)**:
   - *Evidence*: [`bridge_config.h`](../../firmware/esp32_telemetry_bridge/bridge_config.h#L23-L24) sets `BATTERY_CELL_COUNT = 0`, and backend [`environment.js`](../../backend/src/config/environment.js#L47-L57) leaves `batteryCellCount = null` unless `BATTERY_CELL_COUNT` is set in Render/env.
   - *Impact*: Scalar `SYS_STATUS.voltage_battery` triggers `"Battery State Unverified"` in [`telemetry-validator.js`](../../backend/src/utils/telemetry-validator.js#L258-L260) unless Pixhawk sends multi-cell `BATTERY_STATUS.voltages[]` OR `BATTERY_CELL_COUNT=3` is explicitly configured after multimeter calibration of `BATT_VOLT_MULT` / `BATT_AMP_PERVLT`.
4. **Individual MAVLink Stream Expiry Relies on Backend `SUBSYSTEM_STALE_MS` (5 s)**:
   - *Evidence*: In [`esp32_telemetry_bridge.ino`](../../firmware/esp32_telemetry_bridge/esp32_telemetry_bridge.ino#L538-L545), `GPS_RAW_INT` with `fix_type < 2` clears `lat`/`lng` to `null`. However, if `GPS_RAW_INT` stops completely while other MAVLink messages keep arriving, `.ino` continues forwarding stale `gpsAgeMs`, letting [`telemetry.service.js`](../../backend/src/services/telemetry.service.js#L201-L209) enforce `SUBSYSTEM_STALE_MS = 5000 ms` (`isGpsStale`, `isRcStale`, `isRssiStale`, `isServoStale`, `isPayloadStale`).
5. **ESP32 Bridge Flash Budget Near Default Partition Limit (`91%`)**:
   - `esp32_telemetry_bridge` Cloud build uses `1,193,254 / 1,310,720` bytes (`91%`). Any future firmware feature should evaluate moving to a larger app partition scheme (e.g., `Huge APP` or `min_spiffs`) before flashing.
6. **Camera Dual Architecture (`WSS /camera` vs Local HTTP `:81/stream`)**:
   - Production HTTPS dashboard (`https://medicopter.pages.dev`) cannot load plain `http://<ESP32_CAM_IP>:81/stream` due to browser mixed-content rules (explicitly guarded in [`live-video-page.js`](../../dashboard/js/pages/live-video-page.js#L197-L201)). For production HTTPS dashboard live video without hardcoding IPs, AI Thinker ESP32-CAM should run `firmware/esp32_cam_stream/` connecting outbound over `wss://<backend>/camera` with dedicated `CAMERA_TOKEN` and a separate `5V >= 1A` supply.

---

## 3. Mandatory Bench & Hardware Verification Procedures (Props Removed)

### 3.1 Pre-Power Electrical & Wiring Inspection Checklist
- [ ] **All 4 propellers removed physically** before any indoor/bench power-on.
- [ ] Inspect 3S LiPo battery for swelling, punctured wrap, frayed leads, or warm cells; measure resting cell voltages and total pack voltage using a calibrated multimeter before connecting.
- [ ] Verify Pixhawk 2.4.8 GPS module is plugged **only** into the Pixhawk `GPS` + `I2C` ports (confirm connector keying — **never** `CAN` port).
- [ ] Verify Pixhawk `TELEM2` wiring continuity and TX/RX crossover: Pin 2 (`TX`) -> ESP32 `GPIO16` (`RX2`), Pin 3 (`RX`) -> ESP32 `GPIO17` (`TX2`), Pin 6 (`GND`) -> `GND`.
- [ ] Verify ESP32 `VIN/5V` power isolation: confirm `5V` from USB/BEC is never connected to the `3.3V` pin, and ESP32-CAM has its **own regulated `5V >= 1A`** supply sharing common `GND` only (never draw ESP32-CAM power from ESP32 DevKit `3.3V` or Pixhawk `5V` logic rail).
- [ ] Verify IR sensor `VCC -> 3.3V`, `GND -> GND`, `OUT -> GPIO33` (confirm no `5V` logic reaches any ESP32 GPIO).
- [ ] Verify `SG90` servo power rail (`5V` regulated BEC) and signal lead on Pixhawk `AUX OUT 2` (`SERVO10`) before powering RC receiver.

### 3.2 Bench & Field Execution Steps

1. **Pixhawk Parameters Readout (Mission Planner — Read Only First)**:
   - Record current values of: `SERIAL2_PROTOCOL` (expect `2`), `SERIAL2_BAUD` (expect `57`), `SR2_EXTRA1` (`4`), `SR2_EXTRA2` (`4`), `SR2_EXTRA3` (`2`), `SR2_POSITION` (`4`), `SR2_EXT_STAT` (`2`), `SR2_RC_CHAN` (`2`), `BATT_VOLT_MULT`, `BATT_AMP_PERVLT`, `BATT_MONITOR`, `SERVO10_FUNCTION` (`28`), `SERVO10_MIN`, `SERVO10_MAX`, `SERVO10_TRIM`, `COMPASS_USE`, `COMPASS_OFS_*`.
2. **Pixhawk <-> ESP32 <-> Backend <-> Dashboard Verification**:
   - Power Pixhawk + ESP32 DevKit with props off; open ESP32 USB Serial (`115200` baud) and confirm `[UART2]`, `[WIFI]`, `[NTP]`, `[CLOUD-WS] Connected -> ...`, `[DIAG] ... MAV_OK=... Fresh=YES`.
   - Compare Mission Planner vs USB Serial vs Backend `/api/telemetry/latest` vs Dashboard for: mode, armed/disarmed, roll/pitch/yaw, battery V/%, GPS fix/sats/HDOP, `RC_CHANNELS`, `SERVO_OUTPUT_RAW`.
   - Test disconnect faults: remove `TELEM2` RX briefly (power off first or disable `SERIAL2`), disconnect hotspot, confirm `telemetry:stale` within `> 3.5 s` and `isGpsStale` within `> 5 s` without fake live coordinates, then restore and verify single-listener recovery.
3. **Open-Sky GPS & Compass Check**:
   - Take props-off or secured rig outdoors under open sky away from metal structures; wait for `3D Fix` / `DGPS`; record satellite count, `HDOP`, Mission Planner vs Dashboard coordinates, compass heading alignment vs handheld/phone compass, and disconnect behavior (`No Fix` / stale label).
4. **IR Sensor Bench Truth Table (`GPIO33` Active-Low)**:
   - With `IR_ACTIVE_LOW = 1`: capture serial `[IR-DIAG]` + `[IR-TX]`, backend `payload`, and Dashboard card under:
     - Clear sensor -> expect `GPIO33=1 (HIGH)`, `medicineStatus=ABSENT` (card `ABSENT`, red).
     - Object/medicine package in intended mount -> expect `GPIO33=0 (LOW)`, `medicineStatus=PRESENT` (card `PRESENT`, green).
     - Power off / unplug bridge USB / stop stream -> expect `STALE` / `UNKNOWN` (`> 5 s` timeout).
5. **ESP32-CAM Independent + Coexistence Benchmark**:
   - Step A: Power ESP32-CAM alone on regulated `5V >= 1A`; confirm `OV2640` PID, PSRAM, RSSI, heap, and `320x240` JPEG frames cleanly over USB serial (`[CAM-DIAG]`) and `/camera` relay (`START_STREAM` / `STOP_STREAM` viewer gating).
   - Step B: Power ESP32 DevKit + ESP32-CAM simultaneously on separate regulated `5V` rails sharing the same 2.4 GHz hotspot; measure brownout count (`ESP.getResetReason()`), RSSI stability, and DevKit WSS packet continuity over `10+` minutes.
6. **SG90 Servo & Mechanical Payload Retention (Dummy Weight Ground Test)**:
   - Measure actual PWM on `CH7` (`rcChannels[6]`) for FlySky `SWA` LOW vs HIGH positions and measure unloaded horn travel angle (avoid binding/stalling against mechanical stops).
   - Inspect load-bearing hook/latch geometry with a `500 g`–`1 kg` non-hazardous dummy weight while gently shaking the frame on the ground: verify the mechanical frame/latch carries the vertical load rather than torsional force on the SG90 spline. Check servo current/temperature for signs of stall.
7. **Battery & Power Supply Multimeter Audit**:
   - Measure 3S LiPo total + per-cell voltage at idle and during camera + servo bench actuation; compare directly against Pixhawk reported voltage and Dashboard reading; record voltage calibration error (`BATT_VOLT_MULT`) before modifying any parameter.

---

## 4. Indian Regulatory & Site-Readiness Checklist (DGCA / MoCA / DigitalSky)

Summarized from official Government of India Drone Rules, 2021 and Drone (Amendment) Rules 2022 & 2023 (MoCA / DGCA / PIB / DigitalSky):

| Regulatory Area | Rule / Threshold | Medicopter Status & Required Action |
|---|---|---|
| **Weight Classification** | `Nano`: `<= 250 g`; `Micro`: `> 250 g to <= 2 kg`; `Small`: `> 2 kg to <= 25 kg` (**Maximum All-Up Weight including battery + camera + 500 g–1 kg payload**) | **BLOCKED (AUW unweighed)** — Weigh bare frame + `3S LiPo` + electronics AND with `500 g–1 kg` dummy payload on calibrated scale. A quadcopter carrying `0.5–1 kg` payload will typically fall into **Small** (`> 2 kg`) or upper **Micro** (`<= 2 kg`). |
| **Type Certificate & UIN (`DigitalSky` / `eGCA`)** | Required for civil drones (`Micro` / `Small`+) via `eGCA` / `DigitalSky`. **Part VIII R&D Exemption**: prototype R&D drones operated by recognized R&D institutions, startups (DPIIT), GSTIN manufacturers, or govt entities are exempt from Type Certificate & UIN **only** inside their own/rented premises located in a **Green Zone**. | Check whether your operating entity qualifies under Part VIII R&D exemption or requires UIN registration / Type Certificate. |
| **Remote Pilot Certificate (RPC)** | Issued by DGCA-authorized RPTO via `eGCA` (Drone Amendment Rules 2022/2023 accept government photo ID/address proofs). Exempt only for **Nano** or **Micro used strictly non-commercially** (or Part VIII R&D exemption on private Green Zone premises). | Confirm category (`Micro` vs `Small` with payload). Any `> 2 kg` (`Small`) outdoor flight outside Part VIII R&D exemption requires a valid **RPC** holder on controls. |
| **Third-Party Liability Insurance (Part X)** | Mandatory under Part X (applying Motor Vehicles Act principles via IRDAI-compliant policy) for all drones **above `250 g`** (`Micro`, `Small`, `Medium`, `Large`). | Obtain active third-party drone liability insurance before outdoor flight testing. |
| **Airspace Zone (`DigitalSky` Map)** | **Green Zone** (up to `400 ft / 120 m` AGL, non-restricted): no prior flight permission; **Yellow Zone**: prior ATC permission required; **Red Zone**: Central Govt permission required. | Check exact GPS coordinates of the test site on `digitalsky.dgca.gov.in` immediately before outdoor testing. |
| **Operating Mode & Payload Rules** | Standard operations require daylight **Visual Line of Sight (VLOS)**; carriage/dropping of goods or medical payloads beyond exempted VLOS trials requires explicit regulatory approval. | Initial field readiness tests **must be manual VLOS only, disarmed/zero-payload first**, over open unpopulated ground (`>= 50–100 m` clear of people, buildings, vehicles, power lines). |

### 4.1 Outdoor Pre-Flight Human Pilot Checklist
- [ ] Written landowner / campus authority permission obtained; test perimeter clear of uninvolved people, animals, vehicles, and buildings.
- [ ] DigitalSky zone verified **Green** (or valid Yellow/Red ATC/Central authorization in hand).
- [ ] Calibrated AUW scale check + mandatory Part X third-party insurance verified.
- [ ] Clear daylight visibility, low wind, zero precipitation; GPS `>= 3D Fix` (`HDOP <= 2.0`), compass calibrated away from steel/power lines.
- [ ] Frame bolts, motor bells, XT60/JST connectors, ESC shrink wrap, and balanced propellers inspected tight.
- [ ] FlySky FS-i6S pre-flight range test & **RC Failsafe (RTL/Land)** test verified cleanly.
- [ ] Qualified human pilot on FlySky sticks; telemetry dashboard used strictly for passive monitoring (`TELEMETRY_ONLY_LOCK` preserved).
