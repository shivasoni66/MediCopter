/**
 * MEDICOPTER - ESP32 DevKit V1 Wireless Telemetry Bridge
 *
 * Bridges Pixhawk 2.4.8 (TELEM2, MAVLink @ 57600 baud) over Wi-Fi Station Mode:
 * - BRIDGE_MODE_CLOUD (Default / Production): Outbound TLS WebSocket client
 *   -> wss://<BACKEND_WS_HOST>:443/device with X-Device-Token auth & Root CA TLS verification.
 * - BRIDGE_MODE_LOCAL (Optional Dev Mode): Local WebSocket Server on port 8765.
 *
 * Architecture:
 * - FreeRTOS Task (Core 1): Non-blocking UART2 MAVLink v2/v1 parser. Continues
 *   reading Pixhawk telemetry even if Wi-Fi or cloud WebSocket disconnects.
 * - Main Loop (Core 0/1): Non-blocking Wi-Fi Station state machine with backoff,
 *   NTP time sync for TLS certificate verification, WebSocket client/server loop,
 *   and throttled 2 Hz JSON telemetry emission.
 * - Safety: Telemetry-only v1.0. Incoming command requests are rejected.
 */

#include <Arduino.h>
#include <WiFi.h>
#include <ArduinoJson.h>
#include <esp_task_wdt.h>
#include <sys/time.h>
#include <time.h>
#include <MAVLink.h>

// Preserve explicit compiler -DBRIDGE_MODE=... override cleanly across secrets.h / bridge_config.h
#ifndef BRIDGE_MODE_CLOUD
#define BRIDGE_MODE_CLOUD       1
#endif
#ifndef BRIDGE_MODE_LOCAL
#define BRIDGE_MODE_LOCAL       2
#endif

#ifdef BRIDGE_MODE
#define _CLI_BRIDGE_MODE_OVERRIDE BRIDGE_MODE
#undef BRIDGE_MODE
#endif

#include "secrets.h"

#ifdef _CLI_BRIDGE_MODE_OVERRIDE
#undef BRIDGE_MODE
#define BRIDGE_MODE _CLI_BRIDGE_MODE_OVERRIDE
#undef _CLI_BRIDGE_MODE_OVERRIDE
#endif

#include "bridge_config.h"

#if BRIDGE_MODE == BRIDGE_MODE_CLOUD
#include <WebSocketsClient.h>
#include "root_ca.h"
#else
#include <WebSocketsServer.h>
#endif

// ----------------------------------------------------------------------------
// Shared Telemetry State (Protected by stateMutex)
// ----------------------------------------------------------------------------
struct TelemetryState {
    // Validity flags (never invent missing sensor data)
    bool hasHeartbeat = false;
    bool hasGps = false;
    bool hasGlobalPos = false;
    bool hasAttitude = false;
    bool hasVfrHud = false;
    bool hasBattery = false;
    bool hasRssi = false;
    bool hasRcFrame = false;
    bool hasRcInput = false;
    bool everHadRcInput = false;
    bool rcInputLost = false;
    bool hasRcSysStatus = false;
    bool rcSysPresent = false;
    bool rcSysEnabled = false;
    bool rcSysHealthy = true;
    bool hasEscRpm = false;

    // Flight & Mode
    bool armed = false;
    uint32_t customMode = 0;
    uint8_t mavType = 0;
    const char* flightMode = "UNKNOWN";
    int8_t stageIndex = -1; // -1 => null in JSON

    // GPS
    double lat = 0.0;
    double lng = 0.0;
    uint8_t fixType = 0;
    int satellites = 0;
    float hdop = -1.0f;

    // Altitude & Speed
    float altitudeMsl = 0.0f;
    float agl = 0.0f;
    float globalPosAltMsl = 0.0f;
    float globalPosAgl = 0.0f;
    float vfrHudAltMsl = 0.0f;
    float gpsRawAltMsl = 0.0f;
    bool hasGpsRawAlt = false;
    float gpsVelMs = 0.0f;
    bool hasGpsVel = false;
    unsigned long lastGlobalPosMs = 0;
    unsigned long lastVfrHudMs = 0;
    unsigned long lastGpsMs = 0;
    float groundSpeed = 0.0f;
    float verticalSpeed = 0.0f;
    int heading = 0;

    // Attitude (degrees)
    float rollDeg = 0.0f;
    float pitchDeg = 0.0f;
    float yawDeg = 0.0f;

    // Battery (track voltage, current & percentage sources independently; parse SYS_STATUS & BATTERY_STATUS.voltages[])
    bool hasBattVoltage = false;
    bool hasBattPct = false;
    bool hasBattCurrent = false;
    float sysVoltageV = -1.0f;
    float cellVoltageSumV = -1.0f;
    uint16_t battCellsMv[10] = {UINT16_MAX, UINT16_MAX, UINT16_MAX, UINT16_MAX, UINT16_MAX, UINT16_MAX, UINT16_MAX, UINT16_MAX, UINT16_MAX, UINT16_MAX};
    uint8_t battCellCount = 0;
    const char* voltageSource = "None";
    const char* batteryPctSource = "None";
    const char* currentSource = "None";
    unsigned long lastBattVoltMs = 0;
    unsigned long lastBattPctMs = 0;
    float currentAmps = -1.0f;
    int batteryPct = -1;
    int remainingCapacityMah = -1;

    // Link & ESC
    int rssiDbm = 0;
    unsigned long lastRssiMs = 0;
    uint8_t rcChannelCount = 0;
    uint8_t rcValidChannelCount = 0;
    uint16_t rcChannels[18] = {0};
    unsigned long lastRcFrameMs = 0;
    unsigned long lastRcInputMs = 0;
    int rpm[4] = {0, 0, 0, 0};
    unsigned long lastEscRpmMs = 0;
    uint16_t servoRaw[8] = {0, 0, 0, 0, 0, 0, 0, 0};
    uint8_t servoPort = 0;
    bool hasServoRaw = false;
    bool hasMotorPwm = false;
    unsigned long lastServoRawMs = 0;

    // Diagnostics
    uint32_t uartBytesRx = 0;
    uint32_t mavPacketsValid = 0;
    uint32_t mavPacketsInvalid = 0;
    unsigned long lastValidMavMs = 0;

    // Payload IR Presence Sensor State
    IrMedicineStatus irStatus = IR_STATUS_UNKNOWN;
    int irRawLevel = -1;
    bool irSensorConnected = false;
    bool irSensorValid = false;
    bool irHasChanged = false;
    unsigned long irLastSampledMs = 0;
    unsigned long irLastChangedMs = 0;
    unsigned long irLastTransmittedMs = 0;

    bool dirty = false;
};

static TelemetryState g_state;
static SemaphoreHandle_t g_stateMutex = nullptr;

#if BRIDGE_MODE == BRIDGE_MODE_CLOUD
static WebSocketsClient g_wsClient;
static bool g_wsStarted = false;
static bool g_wsConnected = false;
static bool g_ntpStarted = false;
static bool g_ntpSynced = false;
static unsigned long g_ntpWaitStartMs = 0;
static uint32_t g_wsRetryDelayMs = WS_RETRY_BASE_MS;
static uint32_t g_wsReconnectCount = 0;
static String g_wsExtraHeaders;
#else
static WebSocketsServer g_ws(WS_SERVER_PORT);
#endif

// Wi-Fi State Machine
enum WifiConnState {
    WIFI_STATE_CONNECTING = 0,
    WIFI_STATE_CONNECTED,
    WIFI_STATE_BACKOFF_WAIT
};

static WifiConnState g_wifiState = WIFI_STATE_CONNECTING;
static unsigned long g_wifiActionAtMs = 0;
static uint32_t g_wifiRetryDelayMs = WIFI_RETRY_BASE_MS;
static uint32_t g_wifiReconnectCount = 0;
static IPAddress g_lastIp(0, 0, 0, 0);
static unsigned long g_lastBroadcastMs = 0;
static unsigned long g_lastDiagMs = 0;

// ----------------------------------------------------------------------------
// Helpers
// ----------------------------------------------------------------------------
static const char* mapArduCopterMode(uint32_t mode) {
    switch (mode) {
        case 0:  return "STABILIZE";
        case 2:  return "ALT_HOLD";
        case 3:  return "AUTO";
        case 4:  return "GUIDED";
        case 5:  return "LOITER";
        case 6:  return "RTL";
        case 9:  return "LAND";
        case 17: return "BRAKE";
        default: return "OTHER";
    }
}

static int8_t mapModeToStageIndex(bool armed, uint32_t mode, float relAlt) {
    if (!armed) return 0; // Standby
    if (mode == 6) return 5; // Returning Home (RTL)
    if (mode == 9) return 6; // Landed / Landing
    if (mode == 3) return 2; // En Route (AUTO)
    if (mode == 5 || mode == 17) return 3; // Drop Zone / Hover (LOITER/BRAKE)
    if (mode == 4 && relAlt < 10.0f) return 1; // Takeoff (GUIDED)
    return 2;
}

static const char* mapGpsFix(uint8_t fix) {
    switch (fix) {
        case 0:
        case 1: return "No Fix";
        case 2: return "2D Fix";
        case 3: return "3D Fix";
        case 4: return "DGPS";
        case 5: return "RTK Float";
        case 6: return "3D RTK Fix";
        default: return "Unknown";
    }
}

static const char* rssiQualityLabel(int rssi) {
    if (rssi >= -55) return "Excellent";
    if (rssi >= -67) return "Good";
    if (rssi >= -78) return "Fair";
    return "Weak";
}

static const char* irStatusToString(IrMedicineStatus st) {
    switch (st) {
        case IR_STATUS_PRESENT: return "PRESENT";
        case IR_STATUS_ABSENT:  return "ABSENT";
        default:                return "UNKNOWN";
    }
}

static const char* irModeToString() {
#if !IR_SENSOR_ENABLED || IR_SENSOR_MODE == IR_MODE_DISABLED
    return "disabled";
#elif IR_SENSOR_MODE == IR_MODE_DIGITAL_WITH_SENSE
    return "digital_with_sense";
#elif IR_SENSOR_MODE == IR_MODE_ANALOG_WINDOW
    return "analog_window";
#elif IR_SENSOR_MODE == IR_MODE_DIGITAL_EXPLICIT
    return "digital_explicit";
#else
    return "disabled";
#endif
}

static const char* irPolarityToString() {
#if IR_ACTIVE_LOW == IR_POLARITY_UNVERIFIED
    return "UNVERIFIED";
#elif IR_ACTIVE_LOW == IR_POLARITY_ACTIVE_LOW
    return "ACTIVE_LOW";
#else
    return "ACTIVE_HIGH";
#endif
}

struct IrDebouncerState {
    bool initialized = false;
    bool initializedCandidate = false;
    IrMedicineStatus candidateStatus = IR_STATUS_UNKNOWN;
    int candidateRawLevel = -1;
    bool candidateConnected = false;
    bool candidateValid = false;
    unsigned long candidateSinceMs = 0;
    unsigned long lastSampleAtMs = 0;
    int lastAnalogPresentMv = -1;
};

static IrDebouncerState g_irDebouncer;
static bool g_irLogNextPayloadTx = true;

static void logIrDiagnostics(const char* tag, unsigned long nowMs, const TelemetryState& snap) {
    const char* rawName = (snap.irRawLevel == HIGH) ? "HIGH" : (snap.irRawLevel == LOW ? "LOW" : "N/A");
    Serial.printf(
        "%s T=%lu.%03lus | GPIO%d=%d (%s) | Mode=%s | Polarity=%s | Status=%s | Connected=%s | Valid=%s | SampleMs=%lu | ChangedMs=%lu | TxMs=%lu\n",
        tag,
        nowMs / 1000UL,
        nowMs % 1000UL,
        IR_SENSOR_PIN,
        snap.irRawLevel,
        rawName,
        irModeToString(),
        irPolarityToString(),
        irStatusToString(snap.irStatus),
        snap.irSensorConnected ? "true" : "false",
        snap.irSensorValid ? "true" : "false",
        snap.irLastSampledMs,
        snap.irLastChangedMs,
        snap.irLastTransmittedMs
    );
}

static void initIrPayloadSensor() {
#if !IR_SENSOR_ENABLED || IR_SENSOR_MODE == IR_MODE_DISABLED
    Serial.println("[IR] Payload sensor disabled (IR_SENSOR_ENABLED=0) -> medicineStatus=UNKNOWN");
#else
#if IR_SENSOR_MODE == IR_MODE_DIGITAL_WITH_SENSE
    pinMode(IR_SENSE_PIN, IR_SENSE_ACTIVE_LOW ? INPUT_PULLUP : INPUT_PULLDOWN);
#endif
#if IR_SENSOR_MODE == IR_MODE_ANALOG_WINDOW
    analogReadResolution(12);
    analogSetPinAttenuation(IR_SENSOR_PIN, ADC_11db);
    Serial.printf("[IR] Initialized analog_window on GPIO%d (valid %d..%d mV, polarity=%s (%d))\n",
                  IR_SENSOR_PIN, IR_ADC_VALID_MIN_MV, IR_ADC_VALID_MAX_MV, irPolarityToString(), IR_ACTIVE_LOW);
#elif IR_SENSOR_MODE == IR_MODE_DIGITAL_EXPLICIT
    pinMode(IR_SENSOR_PIN, IR_USE_INTERNAL_PULLUP ? INPUT_PULLUP : INPUT);
    Serial.printf("[IR] Initialized digital_explicit on GPIO%d (polarity=%s (%d), debounce=%dms, GPIO25=unconnected)\n",
                  IR_SENSOR_PIN, irPolarityToString(), IR_ACTIVE_LOW, IR_DEBOUNCE_MS);
#else
    pinMode(IR_SENSOR_PIN, IR_USE_INTERNAL_PULLUP ? INPUT_PULLUP : INPUT);
    Serial.printf("[IR] Initialized %s on GPIO%d (sense=%d, polarity=%s (%d), debounce=%dms)\n",
                  irModeToString(), IR_SENSOR_PIN, IR_SENSE_PIN, irPolarityToString(), IR_ACTIVE_LOW, IR_DEBOUNCE_MS);
#endif
#endif
}

static void sampleRawIrSensor(IrMedicineStatus& outStatus, bool& outConnected, bool& outValid, int& outRawLevel) {
    outRawLevel = -1;
#if !IR_SENSOR_ENABLED || IR_SENSOR_MODE == IR_MODE_DISABLED
    outStatus = IR_STATUS_UNKNOWN;
    outConnected = false;
    outValid = false;
#elif IR_SENSOR_MODE == IR_MODE_DIGITAL_WITH_SENSE
    const int senseLevel = digitalRead(IR_SENSE_PIN);
    const bool plugged = IR_SENSE_ACTIVE_LOW ? (senseLevel == LOW) : (senseLevel == HIGH);
    if (!plugged) {
        outStatus = IR_STATUS_UNKNOWN;
        outConnected = false;
        outValid = false;
        return;
    }
    const int rawLevel = digitalRead(IR_SENSOR_PIN);
    outRawLevel = rawLevel;
    outConnected = true;
#if IR_ACTIVE_LOW == IR_POLARITY_UNVERIFIED
    outValid = false;
    outStatus = IR_STATUS_UNKNOWN;
#else
    const bool detected = (IR_ACTIVE_LOW == IR_POLARITY_ACTIVE_LOW) ? (rawLevel == LOW) : (rawLevel == HIGH);
    outValid = true;
    outStatus = detected ? IR_STATUS_PRESENT : IR_STATUS_ABSENT;
#endif
#elif IR_SENSOR_MODE == IR_MODE_ANALOG_WINDOW
    const uint32_t mv = analogReadMilliVolts(IR_SENSOR_PIN);
    outRawLevel = (int)mv;
    if (mv < IR_ADC_VALID_MIN_MV || mv > IR_ADC_VALID_MAX_MV) {
        outStatus = IR_STATUS_UNKNOWN;
        outConnected = false;
        outValid = false;
        return;
    }
    outConnected = true;
#if IR_ACTIVE_LOW == IR_POLARITY_UNVERIFIED
    outValid = false;
    outStatus = IR_STATUS_UNKNOWN;
#else
    outValid = true;
    const int lowThresh = IR_ADC_PRESENT_MV - (IR_ADC_HYSTERESIS_MV / 2);
    const int highThresh = IR_ADC_PRESENT_MV + (IR_ADC_HYSTERESIS_MV / 2);
    bool detected = false;
    if (IR_ACTIVE_LOW == IR_POLARITY_ACTIVE_LOW) {
        if (g_irDebouncer.lastAnalogPresentMv == 1) detected = ((int)mv <= highThresh);
        else detected = ((int)mv <= lowThresh);
    } else {
        if (g_irDebouncer.lastAnalogPresentMv == 1) detected = ((int)mv >= lowThresh);
        else detected = ((int)mv >= highThresh);
    }
    g_irDebouncer.lastAnalogPresentMv = detected ? 1 : 0;
    outStatus = detected ? IR_STATUS_PRESENT : IR_STATUS_ABSENT;
#endif
#elif IR_SENSOR_MODE == IR_MODE_DIGITAL_EXPLICIT
    const int rawLevel = digitalRead(IR_SENSOR_PIN);
    outRawLevel = rawLevel;
    outConnected = true;
#if IR_ACTIVE_LOW == IR_POLARITY_UNVERIFIED
    outValid = false;
    outStatus = IR_STATUS_UNKNOWN;
#else
    const bool detected = (IR_ACTIVE_LOW == IR_POLARITY_ACTIVE_LOW) ? (rawLevel == LOW) : (rawLevel == HIGH);
    outValid = true;
    outStatus = detected ? IR_STATUS_PRESENT : IR_STATUS_ABSENT;
#endif
#else
    outStatus = IR_STATUS_UNKNOWN;
    outConnected = false;
    outValid = false;
#endif
}

static void updateIrPayloadSensor(unsigned long nowMs) {
    if (!g_stateMutex) return;
    if (g_irDebouncer.initialized && (nowMs - g_irDebouncer.lastSampleAtMs < IR_SAMPLE_INTERVAL_MS)) {
        return;
    }
    g_irDebouncer.lastSampleAtMs = nowMs;

    IrMedicineStatus rawStatus = IR_STATUS_UNKNOWN;
    int rawLevel = -1;
    bool rawConnected = false;
    bool rawValid = false;
    sampleRawIrSensor(rawStatus, rawConnected, rawValid, rawLevel);

    if (!g_irDebouncer.initializedCandidate ||
        rawStatus != g_irDebouncer.candidateStatus ||
        rawLevel != g_irDebouncer.candidateRawLevel ||
        rawConnected != g_irDebouncer.candidateConnected ||
        rawValid != g_irDebouncer.candidateValid) {
        g_irDebouncer.initializedCandidate = true;
        g_irDebouncer.candidateStatus = rawStatus;
        g_irDebouncer.candidateRawLevel = rawLevel;
        g_irDebouncer.candidateConnected = rawConnected;
        g_irDebouncer.candidateValid = rawValid;
        g_irDebouncer.candidateSinceMs = nowMs;
    }

    if (xSemaphoreTake(g_stateMutex, pdMS_TO_TICKS(10)) != pdTRUE) return;

    if (!IR_SENSOR_ENABLED || IR_SENSOR_MODE == IR_MODE_DISABLED) {
        g_state.irStatus = IR_STATUS_UNKNOWN;
        g_state.irRawLevel = -1;
        g_state.irSensorConnected = false;
        g_state.irSensorValid = false;
        g_irDebouncer.initialized = true;
        xSemaphoreGive(g_stateMutex);
        return;
    }

    if (rawConnected) {
        g_state.irLastSampledMs = nowMs;
    }

    bool shouldLogChange = false;
    TelemetryState diagSnap;

    if (nowMs - g_irDebouncer.candidateSinceMs >= IR_DEBOUNCE_MS || !g_irDebouncer.initialized) {
        const bool firstInit = !g_irDebouncer.initialized;
        g_irDebouncer.initialized = true;
        const bool stateChanged =
            (g_state.irStatus != g_irDebouncer.candidateStatus) ||
            (g_state.irRawLevel != g_irDebouncer.candidateRawLevel) ||
            (g_state.irSensorConnected != g_irDebouncer.candidateConnected) ||
            (g_state.irSensorValid != g_irDebouncer.candidateValid);

        if (stateChanged || (firstInit && g_irDebouncer.candidateConnected)) {
            g_state.irStatus = g_irDebouncer.candidateStatus;
            g_state.irRawLevel = g_irDebouncer.candidateRawLevel;
            g_state.irSensorConnected = g_irDebouncer.candidateConnected;
            g_state.irSensorValid = g_irDebouncer.candidateValid;
            g_state.irHasChanged = true;
            g_state.irLastChangedMs = nowMs;
            g_state.dirty = true;
            diagSnap = g_state;
            shouldLogChange = true;
        }
    }

    if (g_state.irSensorConnected &&
        (nowMs - g_state.irLastTransmittedMs >= IR_KEEPALIVE_MS)) {
        g_state.dirty = true;
    }

    xSemaphoreGive(g_stateMutex);

    if (shouldLogChange) {
        g_irLogNextPayloadTx = true;
        logIrDiagnostics("[IR-DIAG][CHG]", nowMs, diagSnap);
    }
}

static bool formatIsoUtcFromMonoMs(unsigned long eventMs, unsigned long nowMs, char* outBuf, size_t outLen) {
    if (!outBuf || outLen < 25 || eventMs == 0 || nowMs < eventMs) return false;
    time_t nowSec = time(nullptr);
    if (nowSec < 1700000000L) return false;
    struct timeval tv;
    gettimeofday(&tv, nullptr);
    uint64_t epochMs = ((uint64_t)tv.tv_sec * 1000ULL) + (uint64_t)(tv.tv_usec / 1000L);
    uint64_t ageMs = (uint64_t)(nowMs - eventMs);
    if (epochMs <= ageMs) return false;
    uint64_t targetMs = epochMs - ageMs;
    time_t targetSec = (time_t)(targetMs / 1000ULL);
    unsigned int targetSubMs = (unsigned int)(targetMs % 1000ULL);
    struct tm tmUtc;
    if (!gmtime_r(&targetSec, &tmUtc)) return false;
    snprintf(outBuf, outLen, "%04d-%02d-%02dT%02d:%02d:%02d.%03uZ",
             tmUtc.tm_year + 1900,
             tmUtc.tm_mon + 1,
             tmUtc.tm_mday,
             tmUtc.tm_hour,
             tmUtc.tm_min,
             tmUtc.tm_sec,
             targetSubMs);
    return true;
}

// Build JSON matching backend/contracts/telemetry-websocket.md and Render /device WS API
static String buildTelemetryJson() {
    TelemetryState snap;
    unsigned long nowMs = millis();
    if (xSemaphoreTake(g_stateMutex, pdMS_TO_TICKS(20)) == pdTRUE) {
        g_state.irLastTransmittedMs = nowMs;
        snap = g_state;
        g_state.dirty = false;
        xSemaphoreGive(g_stateMutex);
    } else {
        return String();
    }

    JsonDocument doc;
    doc["deviceId"] = DEVICE_ID;
    doc["source"] = "esp32_mavlink_bridge";
    doc["timestampMs"] = nowMs;
    if (WiFi.status() == WL_CONNECTED) {
        doc["wifiRssiDbm"] = WiFi.RSSI();
    } else {
        doc["wifiRssiDbm"] = nullptr;
    }

    if ((snap.hasGlobalPos || snap.hasGps) && snap.fixType >= 2) {
        doc["lat"] = snap.lat;
        doc["lng"] = snap.lng;
    } else {
        doc["lat"] = nullptr;
        doc["lng"] = nullptr;
    }

    if (snap.hasGlobalPos) {
        doc["altitude"] = roundf(snap.globalPosAltMsl * 10.0f) / 10.0f;
        doc["agl"] = roundf(snap.globalPosAgl * 10.0f) / 10.0f;
        doc["altitudeSource"] = "GLOBAL_POSITION_INT.alt";
        doc["globalPosAltMsl"] = roundf(snap.globalPosAltMsl * 10.0f) / 10.0f;
        doc["globalPosAgl"] = roundf(snap.globalPosAgl * 10.0f) / 10.0f;
        doc["globalPosAgeMs"] = nowMs - snap.lastGlobalPosMs;
    } else if (snap.hasVfrHud) {
        doc["altitude"] = roundf(snap.vfrHudAltMsl * 10.0f) / 10.0f;
        doc["agl"] = nullptr;
        doc["altitudeSource"] = "VFR_HUD.alt";
        doc["globalPosAltMsl"] = nullptr;
        doc["globalPosAgl"] = nullptr;
        doc["globalPosAgeMs"] = nullptr;
    } else {
        doc["altitude"] = nullptr;
        doc["agl"] = nullptr;
        doc["altitudeSource"] = nullptr;
        doc["globalPosAltMsl"] = nullptr;
        doc["globalPosAgl"] = nullptr;
        doc["globalPosAgeMs"] = nullptr;
    }

    if (snap.hasVfrHud) {
        doc["vfrHudAltMsl"] = roundf(snap.vfrHudAltMsl * 10.0f) / 10.0f;
        doc["vfrHudAgeMs"] = nowMs - snap.lastVfrHudMs;
    } else {
        doc["vfrHudAltMsl"] = nullptr;
        doc["vfrHudAgeMs"] = nullptr;
    }
    if (snap.hasGpsRawAlt) {
        doc["gpsRawAltMsl"] = roundf(snap.gpsRawAltMsl * 10.0f) / 10.0f;
    } else {
        doc["gpsRawAltMsl"] = nullptr;
    }
    doc["baroAlt"] = nullptr;

    if (snap.hasVfrHud) {
        doc["groundSpeed"] = roundf(snap.groundSpeed * 10.0f) / 10.0f;
        doc["verticalSpeed"] = roundf(snap.verticalSpeed * 10.0f) / 10.0f;
        doc["heading"] = snap.heading;
    } else {
        doc["groundSpeed"] = nullptr;
        doc["verticalSpeed"] = nullptr;
        doc["heading"] = nullptr;
    }

    if (snap.hasAttitude) {
        doc["roll"] = roundf(snap.rollDeg * 10.0f) / 10.0f;
        doc["pitch"] = roundf(snap.pitchDeg * 10.0f) / 10.0f;
        doc["yaw"] = roundf(snap.yawDeg);
    } else {
        doc["roll"] = nullptr;
        doc["pitch"] = nullptr;
        doc["yaw"] = nullptr;
    }

    // Battery Voltage: Pack-aware plausibility (>=6.0V unconfigured multi-cell, or N*3.0..N*4.4V when BATTERY_CELL_COUNT > 0).
    // Forward raw implausible voltage with voltageValid=false so backend/dashboard flags it properly.
    const int cfgCells = BATTERY_CELL_COUNT;
    const float minBattV = (cfgCells > 0) ? (cfgCells == 1 ? 3.0f : cfgCells * 3.0f) : 6.0f;
    const float maxBattV = (cfgCells > 0) ? (cfgCells * 4.4f) : 60.0f;
    float chosenVoltageV = -1.0f;
    const char* chosenSource = "None";
    if (snap.cellVoltageSumV >= minBattV && snap.cellVoltageSumV <= maxBattV && (cfgCells <= 0 || snap.battCellCount == cfgCells)) {
        chosenVoltageV = snap.cellVoltageSumV;
        chosenSource = "BATTERY_STATUS.voltages[]";
    } else if (snap.sysVoltageV >= minBattV && snap.sysVoltageV <= maxBattV) {
        chosenVoltageV = snap.sysVoltageV;
        chosenSource = "SYS_STATUS.voltage_battery";
    } else if (snap.cellVoltageSumV > 0.0f) {
        chosenVoltageV = snap.cellVoltageSumV;
        chosenSource = "BATTERY_STATUS.voltages[]";
    } else if (snap.sysVoltageV > 0.0f) {
        chosenVoltageV = snap.sysVoltageV;
        chosenSource = "SYS_STATUS.voltage_battery";
    }

    if (snap.hasBattVoltage && chosenVoltageV > 0.0f) {
        bool plausible = (chosenVoltageV >= minBattV && chosenVoltageV <= maxBattV);
        if (strcmp(chosenSource, "BATTERY_STATUS.voltages[]") == 0 && cfgCells > 0 && snap.battCellCount != cfgCells) {
            plausible = false;
        }
        doc["voltage"] = roundf(chosenVoltageV * 100.0f) / 100.0f;
        doc["voltageValid"] = plausible;
        doc["voltageSource"] = chosenSource;
        doc["battVoltAgeMs"] = nowMs - snap.lastBattVoltMs;
    } else {
        doc["voltage"] = nullptr;
        doc["voltageValid"] = false;
        doc["voltageSource"] = nullptr;
        doc["battVoltAgeMs"] = nullptr;
    }

    if (snap.battCellCount > 0) {
        JsonArray cells = doc["voltages"].to<JsonArray>();
        for (int i = 0; i < 10; i++) {
            if (snap.battCellsMv[i] != UINT16_MAX) cells.add(snap.battCellsMv[i]);
        }
    } else {
        doc["voltages"] = nullptr;
    }

    if (snap.hasBattCurrent && snap.currentAmps >= 0.0f) {
        doc["currentAmps"] = roundf(snap.currentAmps * 10.0f) / 10.0f;
        doc["currentSource"] = snap.currentSource;
    } else {
        doc["currentAmps"] = nullptr;
        doc["currentSource"] = nullptr;
    }

    if (snap.hasBattPct && snap.batteryPct >= 0 && snap.batteryPct <= 100) {
        doc["batteryPct"] = snap.batteryPct;
        doc["batteryPctSource"] = snap.batteryPctSource;
        doc["battPctAgeMs"] = nowMs - snap.lastBattPctMs;
    } else {
        doc["batteryPct"] = nullptr;
        doc["batteryPctSource"] = nullptr;
        doc["battPctAgeMs"] = nullptr;
    }

    if (snap.hasBattery && snap.remainingCapacityMah >= 0) {
        doc["remainingCapacityMah"] = snap.remainingCapacityMah;
    } else {
        doc["remainingCapacityMah"] = nullptr;
    }

    doc["estMinutes"] = nullptr;

    if (snap.hasGps) {
        doc["satellites"] = snap.satellites;
        doc["gpsFix"] = mapGpsFix(snap.fixType);
        doc["gpsAgeMs"] = nowMs - snap.lastGpsMs;
        if (snap.hdop >= 0.0f) doc["hdop"] = roundf(snap.hdop * 100.0f) / 100.0f;
        else doc["hdop"] = nullptr;
        if (snap.hasGpsVel) doc["gpsVelMs"] = roundf(snap.gpsVelMs * 10.0f) / 10.0f;
        else doc["gpsVelMs"] = nullptr;
    } else {
        doc["satellites"] = nullptr;
        doc["gpsFix"] = "No Fix";
        doc["gpsAgeMs"] = nullptr;
        doc["hdop"] = nullptr;
        doc["gpsVelMs"] = nullptr;
    }

    // Never substitute ESP32 Wi-Fi RSSI for FlySky RX RSSI
    if (snap.hasRssi) {
        doc["rssiDbm"] = snap.rssiDbm;
        doc["rssiAgeMs"] = snap.lastRssiMs > 0 ? (nowMs - snap.lastRssiMs) : 0;
    } else {
        doc["rssiDbm"] = nullptr;
        doc["rssiAgeMs"] = nullptr;
    }

    if (snap.hasRcFrame) {
        doc["rcChannelCount"] = snap.rcChannelCount;
        doc["rcValidChannelCount"] = snap.rcValidChannelCount;
        doc["rcInputValid"] = snap.hasRcInput;
        doc["rcInputLost"] = snap.rcInputLost;
        doc["rcAgeMs"] = nowMs - snap.lastRcFrameMs;
        if (snap.lastRcInputMs > 0) {
            doc["rcInputAgeMs"] = nowMs - snap.lastRcInputMs;
        } else {
            doc["rcInputAgeMs"] = nullptr;
        }
        uint8_t emitCh = snap.rcChannelCount <= 18 ? snap.rcChannelCount : 18;
        JsonArray rcArr = doc["rcChannels"].to<JsonArray>();
        for (int i = 0; i < emitCh; i++) {
            rcArr.add(snap.rcChannels[i]);
        }
    } else {
        doc["rcChannelCount"] = nullptr;
        doc["rcValidChannelCount"] = nullptr;
        doc["rcInputValid"] = nullptr;
        doc["rcInputLost"] = snap.rcInputLost ? true : false;
        doc["rcAgeMs"] = nullptr;
        doc["rcInputAgeMs"] = nullptr;
        doc["rcChannels"] = nullptr;
    }

    // Never fabricate motor RPM from servo outputs
    if (snap.hasEscRpm) {
        JsonArray rpmArr = doc["rpm"].to<JsonArray>();
        for (int i = 0; i < 4; i++) rpmArr.add(snap.rpm[i]);
        doc["escRpmAgeMs"] = snap.lastEscRpmMs > 0 ? (nowMs - snap.lastEscRpmMs) : 0;
    } else {
        doc["rpm"] = nullptr;
        doc["escRpmAgeMs"] = nullptr;
    }

    if (snap.hasServoRaw) {
        JsonArray srvArr = doc["servoOutputsUs"].to<JsonArray>();
        for (int i = 0; i < 8; i++) srvArr.add(snap.servoRaw[i]);
        doc["servoAgeMs"] = snap.lastServoRawMs > 0 ? (nowMs - snap.lastServoRawMs) : 0;
        doc["motorOutputsValid"] = snap.hasMotorPwm;
    } else {
        doc["servoOutputsUs"] = nullptr;
        doc["servoAgeMs"] = nullptr;
        doc["motorOutputsValid"] = nullptr;
    }

    if (snap.hasHeartbeat) {
        doc["armed"] = snap.armed;
        doc["flightMode"] = snap.flightMode;
        if (snap.stageIndex >= 0) doc["stageIndex"] = snap.stageIndex;
        else doc["stageIndex"] = nullptr;
    } else {
        doc["armed"] = nullptr;
        doc["flightMode"] = nullptr;
        doc["stageIndex"] = nullptr;
    }

    JsonObject pl = doc["payload"].to<JsonObject>();
    pl["medicineStatus"] = irStatusToString(snap.irStatus);
    pl["sensorConnected"] = snap.irSensorConnected;
    pl["sensorValid"] = snap.irSensorValid;
    pl["sensorMode"] = irModeToString();
    char isoBuf[32];
    if (snap.irLastSampledMs > 0 && nowMs >= snap.irLastSampledMs) {
        const unsigned long sampleAge = nowMs - snap.irLastSampledMs;
        if (sampleAge <= 86400000UL) pl["sampleAgeMs"] = sampleAge;
        else pl["sampleAgeMs"] = nullptr;
        if (snap.irSensorConnected && snap.irSensorValid && formatIsoUtcFromMonoMs(snap.irLastSampledMs, nowMs, isoBuf, sizeof(isoBuf))) {
            pl["lastUpdatedAt"] = String(isoBuf);
        } else {
            pl["lastUpdatedAt"] = nullptr;
        }
    } else {
        pl["sampleAgeMs"] = nullptr;
        pl["lastUpdatedAt"] = nullptr;
    }
    if (snap.irHasChanged && snap.irLastChangedMs > 0 && nowMs >= snap.irLastChangedMs) {
        const unsigned long changedAgo = nowMs - snap.irLastChangedMs;
        if (changedAgo <= 86400000UL) pl["changedAgoMs"] = changedAgo;
        else pl["changedAgoMs"] = nullptr;
        if (snap.irSensorConnected && snap.irSensorValid && formatIsoUtcFromMonoMs(snap.irLastChangedMs, nowMs, isoBuf, sizeof(isoBuf))) {
            pl["lastChangedAt"] = String(isoBuf);
        } else {
            pl["lastChangedAt"] = nullptr;
        }
    } else {
        pl["changedAgoMs"] = nullptr;
        pl["lastChangedAt"] = nullptr;
    }
    if (snap.irSensorConnected && snap.irSensorValid) {
        if (snap.irStatus == IR_STATUS_PRESENT) doc["payloadStatus"] = "Medicine Present";
        else if (snap.irStatus == IR_STATUS_ABSENT) doc["payloadStatus"] = "Medicine Absent";
    }

    if (g_irLogNextPayloadTx) {
        g_irLogNextPayloadTx = false;
        String plOut;
        serializeJson(pl, plOut);
        Serial.printf("[IR-TX] payload=%s\n", plOut.c_str());
    }

    String out;
    serializeJson(doc, out);
    return out;
}

// ----------------------------------------------------------------------------
// MAVLink Message Handler
// ----------------------------------------------------------------------------
static void handleMavlinkMessage(const mavlink_message_t& msg) {
    if (xSemaphoreTake(g_stateMutex, pdMS_TO_TICKS(15)) != pdTRUE) return;

    g_state.mavPacketsValid++;
    g_state.lastValidMavMs = millis();
    g_state.dirty = true;

    switch (msg.msgid) {
        case MAVLINK_MSG_ID_HEARTBEAT: {
            mavlink_heartbeat_t hb;
            mavlink_msg_heartbeat_decode(&msg, &hb);
            if (hb.autopilot != MAV_AUTOPILOT_INVALID) {
                g_state.hasHeartbeat = true;
                g_state.armed = (hb.base_mode & MAV_MODE_FLAG_SAFETY_ARMED) != 0;
                g_state.customMode = hb.custom_mode;
                g_state.flightMode = mapArduCopterMode(hb.custom_mode);
                g_state.stageIndex = mapModeToStageIndex(g_state.armed, hb.custom_mode, g_state.agl);
            }
            break;
        }
        case MAVLINK_MSG_ID_SYS_STATUS: {
            mavlink_sys_status_t sys;
            mavlink_msg_sys_status_decode(&msg, &sys);
            g_state.hasBattery = true;
            if (sys.voltage_battery != UINT16_MAX && sys.voltage_battery > 0) {
                float candidateV = sys.voltage_battery / 1000.0f;
                if (candidateV >= 3.0f || g_state.sysVoltageV < 3.0f) {
                    g_state.sysVoltageV = candidateV;
                    g_state.hasBattVoltage = true;
                    g_state.lastBattVoltMs = millis();
                }
            }
            if (sys.current_battery >= 0) {
                g_state.hasBattCurrent = true;
                g_state.currentAmps = sys.current_battery / 100.0f;
                g_state.currentSource = "SYS_STATUS.current_battery";
            }
            if (sys.battery_remaining >= 0 && sys.battery_remaining <= 100) {
                g_state.hasBattPct = true;
                g_state.batteryPct = sys.battery_remaining;
                g_state.batteryPctSource = "SYS_STATUS.battery_remaining";
                g_state.lastBattPctMs = millis();
            }
            // Bit 16 (0x10000): MAV_SYS_STATUS_SENSOR_RC_RECEIVER (conservative failsafe / RC receiver health)
            g_state.hasRcSysStatus = true;
            g_state.rcSysPresent = (sys.onboard_control_sensors_present & 0x10000UL) != 0;
            g_state.rcSysEnabled = (sys.onboard_control_sensors_enabled & 0x10000UL) != 0;
            g_state.rcSysHealthy = (sys.onboard_control_sensors_health & 0x10000UL) != 0;
            if (g_state.rcSysPresent && g_state.rcSysEnabled && !g_state.rcSysHealthy) {
                g_state.hasRcInput = false;
                g_state.rcInputLost = true;
            }
            break;
        }
        case MAVLINK_MSG_ID_BATTERY_STATUS: {
            mavlink_battery_status_t bat;
            mavlink_msg_battery_status_decode(&msg, &bat);
            g_state.hasBattery = true;

            uint32_t cellSumMv = 0;
            uint8_t validCells = 0;
            for (int i = 0; i < 10; i++) {
                g_state.battCellsMv[i] = bat.voltages[i];
                if (bat.voltages[i] != UINT16_MAX && bat.voltages[i] > 0) {
                    cellSumMv += bat.voltages[i];
                    validCells++;
                }
            }
            g_state.battCellCount = validCells;
            if (validCells > 0) {
                float cellTotalV = cellSumMv / 1000.0f;
                if (cellTotalV >= 3.0f || g_state.cellVoltageSumV < 3.0f) {
                    g_state.cellVoltageSumV = cellTotalV;
                    g_state.hasBattVoltage = true;
                    g_state.lastBattVoltMs = millis();
                }
            }

            if (bat.current_battery >= 0) {
                g_state.hasBattCurrent = true;
                g_state.currentAmps = bat.current_battery / 100.0f;
                g_state.currentSource = "BATTERY_STATUS.current_battery";
            }
            if (bat.battery_remaining >= 0 && bat.battery_remaining <= 100) {
                g_state.hasBattPct = true;
                g_state.batteryPct = bat.battery_remaining;
                g_state.batteryPctSource = "BATTERY_STATUS.battery_remaining";
                g_state.lastBattPctMs = millis();
            }
            break;
        }
        case MAVLINK_MSG_ID_GPS_RAW_INT: {
            mavlink_gps_raw_int_t gps;
            mavlink_msg_gps_raw_int_decode(&msg, &gps);
            g_state.hasGps = true;
            g_state.lastGpsMs = millis();
            g_state.fixType = gps.fix_type;
            g_state.satellites = (gps.satellites_visible != UINT8_MAX) ? gps.satellites_visible : 0;
            if (gps.eph != UINT16_MAX) {
                g_state.hdop = gps.eph / 100.0f;
            }
            if (gps.vel != UINT16_MAX) {
                g_state.hasGpsVel = true;
                g_state.gpsVelMs = gps.vel / 100.0f;
            }
            if (gps.fix_type >= 2) {
                g_state.lat = gps.lat / 1e7;
                g_state.lng = gps.lon / 1e7;
                g_state.hasGpsRawAlt = true;
                g_state.gpsRawAltMsl = gps.alt / 1000.0f;
            }
            break;
        }
        case MAVLINK_MSG_ID_GLOBAL_POSITION_INT: {
            mavlink_global_position_int_t pos;
            mavlink_msg_global_position_int_decode(&msg, &pos);
            g_state.hasGlobalPos = true;
            g_state.lastGlobalPosMs = millis();
            if (g_state.fixType >= 2 && (pos.lat != 0 || pos.lon != 0)) {
                g_state.lat = pos.lat / 1e7;
                g_state.lng = pos.lon / 1e7;
            }
            g_state.globalPosAltMsl = pos.alt / 1000.0f;
            g_state.globalPosAgl = pos.relative_alt / 1000.0f;
            g_state.altitudeMsl = g_state.globalPosAltMsl;
            g_state.agl = g_state.globalPosAgl;
            break;
        }
        case MAVLINK_MSG_ID_VFR_HUD: {
            mavlink_vfr_hud_t hud;
            mavlink_msg_vfr_hud_decode(&msg, &hud);
            g_state.hasVfrHud = true;
            g_state.lastVfrHudMs = millis();
            g_state.groundSpeed = hud.groundspeed;
            g_state.verticalSpeed = hud.climb;
            g_state.heading = hud.heading;
            g_state.vfrHudAltMsl = hud.alt;
            if (!g_state.hasGlobalPos) {
                g_state.altitudeMsl = hud.alt;
            }
            break;
        }
        case MAVLINK_MSG_ID_ATTITUDE: {
            mavlink_attitude_t att;
            mavlink_msg_attitude_decode(&msg, &att);
            g_state.hasAttitude = true;
            g_state.rollDeg = att.roll * 57.2957795f;
            g_state.pitchDeg = att.pitch * 57.2957795f;
            float yaw = att.yaw * 57.2957795f;
            if (yaw < 0.0f) yaw += 360.0f;
            g_state.yawDeg = yaw;
            break;
        }
        case MAVLINK_MSG_ID_RC_CHANNELS: {
            mavlink_rc_channels_t rc;
            mavlink_msg_rc_channels_decode(&msg, &rc);
            unsigned long nowMs = millis();
            g_state.hasRcFrame = true;
            g_state.lastRcFrameMs = nowMs;
            g_state.rcChannelCount = rc.chancount;

            const uint16_t rawCh[18] = {
                rc.chan1_raw, rc.chan2_raw, rc.chan3_raw, rc.chan4_raw,
                rc.chan5_raw, rc.chan6_raw, rc.chan7_raw, rc.chan8_raw,
                rc.chan9_raw, rc.chan10_raw, rc.chan11_raw, rc.chan12_raw,
                rc.chan13_raw, rc.chan14_raw, rc.chan15_raw, rc.chan16_raw,
                rc.chan17_raw, rc.chan18_raw
            };
            uint8_t validCount = 0;
            uint8_t primaryValidCount = 0;
            uint8_t limit = rc.chancount <= 18 ? rc.chancount : 18;
            for (int i = 0; i < 18; i++) {
                uint16_t val = rawCh[i];
                g_state.rcChannels[i] = (val == UINT16_MAX) ? 0 : val;
                if (i < limit && val >= RC_PWM_MIN_US && val <= RC_PWM_MAX_US) {
                    validCount++;
                    if (i < RC_MIN_ACTIVE_CHANNELS) {
                        primaryValidCount++;
                    }
                }
            }
            g_state.rcValidChannelCount = validCount;

            bool sysReportsFailsafe = g_state.hasRcSysStatus && g_state.rcSysPresent && g_state.rcSysEnabled && !g_state.rcSysHealthy;
            bool rcFrameValid = (rc.chancount >= RC_MIN_ACTIVE_CHANNELS) && (primaryValidCount >= RC_MIN_ACTIVE_CHANNELS) && !sysReportsFailsafe;
            if (rcFrameValid) {
                g_state.hasRcInput = true;
                g_state.everHadRcInput = true;
                g_state.rcInputLost = false;
                g_state.lastRcInputMs = nowMs;
            } else {
                g_state.hasRcInput = false;
                g_state.rcInputLost = (rc.chancount == 0) || (validCount == 0) || g_state.everHadRcInput || sysReportsFailsafe;
            }

            if (rc.rssi != 255) {
                g_state.hasRssi = true;
                g_state.rssiDbm = -95 + (int)((rc.rssi / 254.0f) * 50.0f);
                g_state.lastRssiMs = nowMs;
            } else {
                g_state.hasRssi = false;
            }
            break;
        }
        case MAVLINK_MSG_ID_SERVO_OUTPUT_RAW: {
            mavlink_servo_output_raw_t srv;
            mavlink_msg_servo_output_raw_decode(&msg, &srv);
            // Filter strictly by MAIN OUT port (port == 0) so AUX outputs do not overwrite M1-M4
            if (srv.port == MOTOR_SERVO_PORT) {
                g_state.hasServoRaw = true;
                g_state.servoPort = srv.port;
                g_state.lastServoRawMs = millis();
                g_state.servoRaw[0] = srv.servo1_raw;
                g_state.servoRaw[1] = srv.servo2_raw;
                g_state.servoRaw[2] = srv.servo3_raw;
                g_state.servoRaw[3] = srv.servo4_raw;
                g_state.servoRaw[4] = srv.servo5_raw;
                g_state.servoRaw[5] = srv.servo6_raw;
                g_state.servoRaw[6] = srv.servo7_raw;
                g_state.servoRaw[7] = srv.servo8_raw;

                uint8_t validMotors = 0;
                for (int i = 0; i < MOTOR_CHANNEL_COUNT; i++) {
                    if (g_state.servoRaw[i] >= PWM_VALID_MIN_US && g_state.servoRaw[i] <= PWM_VALID_MAX_US) {
                        validMotors++;
                    }
                }
                g_state.hasMotorPwm = (validMotors == MOTOR_CHANNEL_COUNT);
            }
            break;
        }
#ifdef MAVLINK_MSG_ID_ESC_TELEMETRY_1_TO_4
        case MAVLINK_MSG_ID_ESC_TELEMETRY_1_TO_4: {
            mavlink_esc_telemetry_1_to_4_t esc;
            mavlink_msg_esc_telemetry_1_to_4_decode(&msg, &esc);
            g_state.hasEscRpm = true;
            g_state.lastEscRpmMs = millis();
            for (int i = 0; i < 4; i++) g_state.rpm[i] = esc.rpm[i];
            break;
        }
#endif
        default:
            break;
    }

    xSemaphoreGive(g_stateMutex);
}

// ----------------------------------------------------------------------------
// FreeRTOS Task: Non-Blocking Pixhawk UART2 Reader (Independent of Network)
// ----------------------------------------------------------------------------
static void uartMavlinkTask(void* param) {
    (void)param;
    mavlink_message_t msg;
    mavlink_status_t status;
    memset(&msg, 0, sizeof(msg));
    memset(&status, 0, sizeof(status));

    for (;;) {
        while (Serial2.available() > 0) {
            uint8_t c = (uint8_t)Serial2.read();
            if (g_stateMutex && xSemaphoreTake(g_stateMutex, pdMS_TO_TICKS(5)) == pdTRUE) {
                g_state.uartBytesRx++;
                xSemaphoreGive(g_stateMutex);
            }
            if (mavlink_parse_char(MAVLINK_COMM_CHANNEL, c, &msg, &status)) {
                handleMavlinkMessage(msg);
            }
            if (status.packet_rx_drop_count > 0) {
                if (g_stateMutex && xSemaphoreTake(g_stateMutex, pdMS_TO_TICKS(5)) == pdTRUE) {
                    g_state.mavPacketsInvalid += status.packet_rx_drop_count;
                    xSemaphoreGive(g_stateMutex);
                }
            }
        }
        vTaskDelay(pdMS_TO_TICKS(5));
    }
}

// ----------------------------------------------------------------------------
// Transport Implementations (Cloud WSS Client vs Optional Local WS Server)
// ----------------------------------------------------------------------------
#if BRIDGE_MODE == BRIDGE_MODE_CLOUD

static bool hasValidCloudConfig() {
    return strlen(DEVICE_TOKEN) > 0 &&
           strcmp(DEVICE_TOKEN, "REPLACE_WITH_STRONG_64_CHAR_HEX_TOKEN") != 0 &&
           strlen(BACKEND_WS_HOST) > 0 &&
           strcmp(BACKEND_WS_HOST, "YOUR_BACKEND.onrender.com") != 0;
}

static void onCloudWebSocketEvent(WStype_t type, uint8_t* payload, size_t length) {
    switch (type) {
        case WStype_CONNECTED: {
            g_wsConnected = true;
            g_wsRetryDelayMs = WS_RETRY_BASE_MS;
            g_wsClient.setReconnectInterval(g_wsRetryDelayMs);
            Serial.printf("[CLOUD-WS] Connected -> %s%s\n", BACKEND_WS_HOST, BACKEND_WS_PATH);
            String snap = buildTelemetryJson();
            if (snap.length() > 0) {
                g_wsClient.sendTXT(snap);
            }
            break;
        }
        case WStype_DISCONNECTED: {
            if (g_wsConnected) {
                Serial.println("[CLOUD-WS] Disconnected from backend.");
            }
            g_wsConnected = false;
            g_wsReconnectCount++;
            g_wsRetryDelayMs = min((uint32_t)(g_wsRetryDelayMs * 2), (uint32_t)WS_RETRY_MAX_MS);
            g_wsClient.setReconnectInterval(g_wsRetryDelayMs);
            break;
        }
        case WStype_ERROR: {
            g_wsConnected = false;
            Serial.println("[CLOUD-WS] WebSocket/TLS error (will retry with backoff).");
            break;
        }
        case WStype_TEXT: {
            JsonDocument res;
            DeserializationError err = deserializeJson(res, payload, length);
            if (!err && res["ack"].is<JsonObject>()) {
                bool accepted = res["ack"]["accepted"] | false;
                const char* errMsg = res["ack"]["error"] | res["ack"]["message"] | "ACK";
                if (!accepted) {
                    Serial.printf("[CLOUD-WS] Backend notice: %s\n", errMsg);
                }
            }
            break;
        }
        default:
            break;
    }
}

static void startCloudWebSocketIfReady() {
    if (g_wsStarted || WiFi.status() != WL_CONNECTED) return;

    if (!hasValidCloudConfig()) {
        static unsigned long s_warnAt = 0;
        if (millis() - s_warnAt > 15000) {
            s_warnAt = millis();
            Serial.println("[CLOUD-WS] Configure BACKEND_WS_HOST and DEVICE_TOKEN in secrets.h to connect.");
        }
        return;
    }

    // Ensure SNTP wall-clock sync before mbedTLS certificate expiry check
    if (!g_ntpStarted) {
        g_ntpStarted = true;
        g_ntpWaitStartMs = millis();
        configTime(0, 0, "pool.ntp.org", "time.nist.gov");
        Serial.println("[NTP] Syncing UTC time for TLS certificate verification...");
    }

    time_t nowSec = time(nullptr);
    if (nowSec < 1700000000L && (millis() - g_ntpWaitStartMs) < 8000) {
        return;
    }
    if (!g_ntpSynced) {
        g_ntpSynced = true;
        Serial.printf("[NTP] Time status: epoch=%ld\n", (long)nowSec);
    }

    g_wsExtraHeaders = String("x-device-token: ") + DEVICE_TOKEN + "\r\nx-device-id: " + DEVICE_ID;
    g_wsClient.setExtraHeaders(g_wsExtraHeaders.c_str());
    g_wsClient.setReconnectInterval(g_wsRetryDelayMs);
    g_wsClient.enableHeartbeat(15000, 4000, 2);
    g_wsClient.onEvent(onCloudWebSocketEvent);

#if BACKEND_USE_TLS
    Serial.printf("[CLOUD-WS] Connecting TLS (verified Root CA) to wss://%s:%d%s\n",
                  BACKEND_WS_HOST, BACKEND_WS_PORT, BACKEND_WS_PATH);
    g_wsClient.beginSslWithCA(BACKEND_WS_HOST, BACKEND_WS_PORT, BACKEND_WS_PATH, MEDICOPTER_ROOT_CA_PEM, "");
#else
    Serial.printf("[CLOUD-WS] Connecting local dev ws://%s:%d%s\n",
                  BACKEND_WS_HOST, BACKEND_WS_PORT, BACKEND_WS_PATH);
    g_wsClient.begin(BACKEND_WS_HOST, BACKEND_WS_PORT, BACKEND_WS_PATH, "");
#endif

    g_wsStarted = true;
}

#else

static void onLocalWebSocketEvent(uint8_t num, WStype_t type, uint8_t* payload, size_t length) {
    switch (type) {
        case WStype_CONNECTED: {
            IPAddress ip = g_ws.remoteIP(num);
            Serial.printf("[LOCAL-WS] Client #%u connected from %s\n", num, ip.toString().c_str());
            String snap = buildTelemetryJson();
            if (snap.length() > 0) g_ws.sendTXT(num, snap);
            break;
        }
        case WStype_DISCONNECTED:
            Serial.printf("[LOCAL-WS] Client #%u disconnected\n", num);
            break;
        case WStype_TEXT: {
            JsonDocument req;
            DeserializationError err = deserializeJson(req, payload, length);
            const char* cmd = (!err && req["command"].is<const char*>()) ? req["command"].as<const char*>() : "UNKNOWN";
            JsonDocument ackDoc;
            JsonObject ack = ackDoc["ack"].to<JsonObject>();
            ack["command"] = cmd;
            ack["accepted"] = false;
            ack["message"] = "Command rejected: ESP32 bridge v1.0 is telemetry-only (flight command forwarding disabled).";
            String out;
            serializeJson(ackDoc, out);
            g_ws.sendTXT(num, out);
            break;
        }
        default:
            break;
    }
}

#endif

// ----------------------------------------------------------------------------
// Non-Blocking Wi-Fi Station State Machine
// ----------------------------------------------------------------------------
static void handleWifiStateMachine() {
    unsigned long now = millis();
    wl_status_t st = WiFi.status();

    if (st == WL_CONNECTED) {
        IPAddress curIp = WiFi.localIP();
        if (g_wifiState != WIFI_STATE_CONNECTED) {
            g_wifiState = WIFI_STATE_CONNECTED;
            g_wifiRetryDelayMs = WIFI_RETRY_BASE_MS;
            g_lastIp = curIp;
            Serial.printf("[WIFI] Connected! SSID=%s IP=%s RSSI=%d dBm (%s)\n",
                          WIFI_SSID, curIp.toString().c_str(), WiFi.RSSI(), rssiQualityLabel(WiFi.RSSI()));
        } else if (curIp != g_lastIp) {
            g_lastIp = curIp;
            Serial.printf("[WIFI] IP changed -> %s\n", curIp.toString().c_str());
        }
        return;
    }

    // Wi-Fi is NOT connected
    if (g_wifiState == WIFI_STATE_CONNECTED) {
        g_wifiState = WIFI_STATE_BACKOFF_WAIT;
        g_wifiActionAtMs = now + g_wifiRetryDelayMs;
        g_wifiReconnectCount++;
#if BRIDGE_MODE == BRIDGE_MODE_CLOUD
        g_wsClient.disconnect();
        g_wsConnected = false;
#endif
        Serial.printf("[WIFI] Disconnected! Retry #%lu in %lu ms (UART continues reading)\n",
                      (unsigned long)g_wifiReconnectCount, (unsigned long)g_wifiRetryDelayMs);
    } else if (g_wifiState == WIFI_STATE_CONNECTING && (long)(now - g_wifiActionAtMs) >= 0) {
        g_wifiState = WIFI_STATE_BACKOFF_WAIT;
        g_wifiActionAtMs = now + g_wifiRetryDelayMs;
        g_wifiReconnectCount++;
        g_wifiRetryDelayMs = min((uint32_t)(g_wifiRetryDelayMs * 2), (uint32_t)WIFI_RETRY_MAX_MS);
        Serial.printf("[WIFI] Connect timeout. Backoff #%lu -> %lu ms\n",
                      (unsigned long)g_wifiReconnectCount, (unsigned long)g_wifiRetryDelayMs);
    } else if (g_wifiState == WIFI_STATE_BACKOFF_WAIT && (long)(now - g_wifiActionAtMs) >= 0) {
        g_wifiState = WIFI_STATE_CONNECTING;
        g_wifiActionAtMs = now + 8000;
        WiFi.disconnect(false);
        WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
        Serial.printf("[WIFI] Reconnecting to %s (attempt #%lu)...\n",
                      WIFI_SSID, (unsigned long)g_wifiReconnectCount);
    }
}

// ----------------------------------------------------------------------------
// Setup & Main Loop
// ----------------------------------------------------------------------------
void setup() {
    Serial.begin(USB_DEBUG_BAUD);
    delay(200);
    Serial.println("\n=== MEDICOPTER ESP32 DevKit V1 Telemetry Bridge ===");
#if BRIDGE_MODE == BRIDGE_MODE_CLOUD
    Serial.println("[MODE] CLOUD OUTBOUND WSS CLIENT (/device)");
#else
    Serial.printf("[MODE] LOCAL DEV WS SERVER (:%d)\n", WS_SERVER_PORT);
#endif

    g_stateMutex = xSemaphoreCreateMutex();

    // Pixhawk TELEM2 UART2
    Serial2.begin(PIXHAWK_UART_BAUD, SERIAL_8N1, PIXHAWK_RX_PIN, PIXHAWK_TX_PIN);
    Serial.printf("[UART2] Initialized on RX=GPIO%d TX=GPIO%d @ %d baud (8N1)\n",
                  PIXHAWK_RX_PIN, PIXHAWK_TX_PIN, PIXHAWK_UART_BAUD);

    initIrPayloadSensor();

    // Wi-Fi Station Mode
    WiFi.mode(WIFI_STA);
    WiFi.setAutoReconnect(false);
    WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
    g_wifiState = WIFI_STATE_CONNECTING;
    g_wifiActionAtMs = millis() + 8000;
    Serial.printf("[WIFI] Connecting to SSID: %s\n", WIFI_SSID);

#if BRIDGE_MODE == BRIDGE_MODE_LOCAL
    g_ws.begin();
    g_ws.onEvent(onLocalWebSocketEvent);
#endif

    // Hardware Watchdog (reconfigure already-initialized TWDT on Arduino-ESP32 3.x)
    esp_task_wdt_config_t wdtCfg = {
        .timeout_ms = WDT_TIMEOUT_SEC * 1000,
        .idle_core_mask = 0,
        .trigger_panic = true
    };
    if (esp_task_wdt_reconfigure(&wdtCfg) == ESP_ERR_INVALID_STATE) {
        esp_task_wdt_init(&wdtCfg);
    }
    if (esp_task_wdt_status(NULL) != ESP_OK) {
        esp_task_wdt_add(NULL);
    }

    // Start independent UART MAVLink reader task on Core 1
    xTaskCreatePinnedToCore(uartMavlinkTask, "uart_mavlink", 4096, NULL, 2, NULL, 1);
}

void loop() {
    esp_task_wdt_reset();

    updateIrPayloadSensor(millis());
    handleWifiStateMachine();

#if BRIDGE_MODE == BRIDGE_MODE_CLOUD
    startCloudWebSocketIfReady();
    if (g_wsStarted && WiFi.status() == WL_CONNECTED) {
        g_wsClient.loop();
    }
#else
    g_ws.loop();
#endif

    unsigned long now = millis();

    // Throttled JSON broadcast when connected & new MAVLink data arrived
    if (WiFi.status() == WL_CONNECTED && (now - g_lastBroadcastMs >= TELEMETRY_INTERVAL_MS)) {
        g_lastBroadcastMs = now;
        bool shouldSend = false;
        if (xSemaphoreTake(g_stateMutex, pdMS_TO_TICKS(10)) == pdTRUE) {
#if BRIDGE_MODE == BRIDGE_MODE_CLOUD
            shouldSend = g_state.dirty && g_wsConnected;
#else
            shouldSend = g_state.dirty && (g_ws.connectedClients() > 0);
#endif
            xSemaphoreGive(g_stateMutex);
        }
        if (shouldSend) {
            String json = buildTelemetryJson();
            if (json.length() > 0) {
#if BRIDGE_MODE == BRIDGE_MODE_CLOUD
                g_wsClient.sendTXT(json);
#else
                g_ws.broadcastTXT(json);
#endif
            }
        }
    }

    // Periodic USB Serial Diagnostics
    if (now - g_lastDiagMs >= SERIAL_DIAG_INTERVAL_MS) {
        g_lastDiagMs = now;
        TelemetryState snap;
        if (xSemaphoreTake(g_stateMutex, pdMS_TO_TICKS(10)) == pdTRUE) {
            snap = g_state;
            xSemaphoreGive(g_stateMutex);
        }
        bool mavFresh = snap.lastValidMavMs > 0 && (now - snap.lastValidMavMs) <= STALE_MAVLINK_MS;
        Serial.printf(
#if BRIDGE_MODE == BRIDGE_MODE_CLOUD
            "[DIAG] Up=%lus | WiFi=%s IP=%s RSSI=%ddBm | CloudWSS=%s Reconn=%lu | UART_B=%lu | MAV_OK=%lu MAV_ERR=%lu Fresh=%s\n",
            now / 1000,
            WiFi.status() == WL_CONNECTED ? "OK" : "DOWN",
            WiFi.status() == WL_CONNECTED ? WiFi.localIP().toString().c_str() : "0.0.0.0",
            WiFi.status() == WL_CONNECTED ? WiFi.RSSI() : 0,
            g_wsConnected ? "UP" : "DOWN",
            (unsigned long)g_wsReconnectCount,
#else
            "[DIAG] Up=%lus | WiFi=%s IP=%s RSSI=%ddBm | Reconn=%lu | WSClients=%u | UART_B=%lu | MAV_OK=%lu MAV_ERR=%lu Fresh=%s\n",
            now / 1000,
            WiFi.status() == WL_CONNECTED ? "OK" : "DOWN",
            WiFi.status() == WL_CONNECTED ? WiFi.localIP().toString().c_str() : "0.0.0.0",
            WiFi.status() == WL_CONNECTED ? WiFi.RSSI() : 0,
            (unsigned long)g_wifiReconnectCount,
            g_ws.connectedClients(),
#endif
            (unsigned long)snap.uartBytesRx,
            (unsigned long)snap.mavPacketsValid,
            (unsigned long)snap.mavPacketsInvalid,
            mavFresh ? "YES" : "NO"
        );
        logIrDiagnostics("[IR-DIAG]", now, snap);
        g_irLogNextPayloadTx = true;
    }
}
