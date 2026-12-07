#ifndef CAMERA_NETWORK_H
#define CAMERA_NETWORK_H

#include <WiFi.h>
#include <ArduinoJson.h>
#include <WebSocketsClient.h>
#include <time.h>

#include "camera_config.h"
#include "camera_root_ca.h"
#include "camera_stream.h"

enum CamWifiState {
    CAM_WIFI_CONNECTING = 0,
    CAM_WIFI_CONNECTED,
    CAM_WIFI_BACKOFF
};

static WebSocketsClient g_camWs;
static CameraRuntimeState* g_netStateRef = nullptr;

static CamWifiState g_camWifiState = CAM_WIFI_CONNECTING;
static unsigned long g_camWifiAttemptAtMs = 0;
static unsigned long g_camWifiRetryAtMs = 0;
static uint32_t g_camWifiRetryDelayMs = CAM_WIFI_RETRY_BASE_MS;

static bool g_camNtpStarted = false;
static bool g_camNtpSynced = false;
static unsigned long g_camNtpWaitStartMs = 0;

static bool g_camWsStarted = false;
static uint32_t g_camWsRetryDelayMs = CAM_WS_RETRY_BASE_MS;
static String g_camWsHeaders;
static unsigned long g_camLastHeartbeatMs = 0;

inline bool hasValidCameraCloudConfig() {
    return strlen(WIFI_SSID) > 0 &&
           strcmp(WIFI_SSID, "YOUR_WIFI_SSID") != 0 &&
           strlen(CAMERA_TOKEN) > 0 &&
           strcmp(CAMERA_TOKEN, "REPLACE_WITH_STRONG_CAMERA_TOKEN") != 0 &&
           strlen(BACKEND_WS_HOST) > 0 &&
           strcmp(BACKEND_WS_HOST, "YOUR_BACKEND.onrender.com") != 0;
}

inline void sendCameraControlJson(const char* msgType) {
    if (!g_netStateRef || !g_netStateRef->wsConnected) return;

    JsonDocument doc;
    doc["type"] = msgType;
    doc["deviceId"] = CAMERA_ID;
    doc["firmware"] = CAM_FIRMWARE_VERSION;
    doc["cameraReady"] = g_netStateRef->cameraReady && !g_netStateRef->hardwareError;
    doc["sensor"] = g_netStateRef->sensorName;
    doc["resolution"] = g_netStateRef->resolutionStr;
    doc["psram"] = g_netStateRef->psramAvailable;
    doc["wifiRssi"] = g_netStateRef->wifiConnected ? WiFi.RSSI() : 0;
    doc["freeHeap"] = (uint32_t)ESP.getFreeHeap();
    doc["avgFrameBytes"] = (uint32_t)roundf(g_netStateRef->avgFrameBytes);
    doc["fps"] = roundf(g_netStateRef->measuredFps * 10.0f) / 10.0f;
    if (strcmp(msgType, "camera_error") == 0 && g_netStateRef->lastErrorMsg.length() > 0) {
        doc["error"] = g_netStateRef->lastErrorMsg;
    }

    String out;
    serializeJson(doc, out);
    g_camWs.sendTXT(out);
}

inline bool sendCameraBinaryFrame(const uint8_t* data, size_t len) {
    if (!g_netStateRef || !g_netStateRef->wsConnected || !data || len == 0) {
        return false;
    }
    return g_camWs.sendBIN((uint8_t*)data, len);
}

inline void handleIncomingServerMessage(const uint8_t* payload, size_t length) {
    if (!g_netStateRef || !payload || length == 0) return;

    JsonDocument doc;
    DeserializationError err = deserializeJson(doc, payload, length);
    if (err) {
        Serial.println("[CAM-WSS] Ignoring malformed server JSON frame.");
        return;
    }

    const char* msgType = doc["type"] | "";
    const char* evtName = doc["event"] | "";

    if (strcmp(evtName, "camera:connected") == 0) {
        uint32_t srvMaxBytes = doc["maxFrameBytes"] | CAM_DEFAULT_MAX_FRAME_BYTES;
        uint32_t srvMaxFps = doc["maxFps"] | CAM_DEFAULT_TARGET_FPS;
        g_netStateRef->maxFrameBytes = constrain(srvMaxBytes, 4096UL, 262144UL);
        g_netStateRef->targetFps = min((uint32_t)CAM_DEFAULT_TARGET_FPS, constrain(srvMaxFps, 1UL, (uint32_t)CAM_MAX_FPS_CEILING));
        bool streamActive = doc["streamActive"] | false;
        if (streamActive && g_netStateRef->cameraReady && !g_netStateRef->hardwareError) {
            g_netStateRef->streamRequested = true;
            resetMeasuredStreamRate(*g_netStateRef);
            sendCameraControlJson("stream_started");
        } else {
            g_netStateRef->streamRequested = false;
            sendCameraControlJson(g_netStateRef->hardwareError ? "camera_error" : "ready");
        }
        Serial.printf("[CAM-WSS] Authenticated (maxBytes=%lu, maxFps=%lu, streamActive=%s)\n",
                      (unsigned long)g_netStateRef->maxFrameBytes,
                      (unsigned long)g_netStateRef->targetFps,
                      streamActive ? "true" : "false");
        return;
    }

    if (strcmp(msgType, "START_STREAM") == 0) {
        uint32_t srvMaxBytes = doc["maxFrameBytes"] | g_netStateRef->maxFrameBytes;
        uint32_t srvMaxFps = doc["maxFps"] | CAM_DEFAULT_TARGET_FPS;
        g_netStateRef->maxFrameBytes = constrain(srvMaxBytes, 4096UL, 262144UL);
        g_netStateRef->targetFps = min((uint32_t)CAM_DEFAULT_TARGET_FPS, constrain(srvMaxFps, 1UL, (uint32_t)CAM_MAX_FPS_CEILING));

        if (g_netStateRef->hardwareError || !g_netStateRef->cameraReady) {
            g_netStateRef->streamRequested = false;
            sendCameraControlJson("camera_error");
            return;
        }
        if (!g_netStateRef->streamRequested) {
            g_netStateRef->streamRequested = true;
            resetMeasuredStreamRate(*g_netStateRef);
            Serial.printf("[CAM-WSS] START_STREAM received -> streaming %s at max %lu FPS\n",
                          g_netStateRef->resolutionStr.c_str(),
                          (unsigned long)g_netStateRef->targetFps);
        }
        sendCameraControlJson("stream_started");
        return;
    }

    if (strcmp(msgType, "STOP_STREAM") == 0) {
        if (g_netStateRef->streamRequested) {
            g_netStateRef->streamRequested = false;
            resetMeasuredStreamRate(*g_netStateRef);
            Serial.println("[CAM-WSS] STOP_STREAM received -> stream paused (heartbeat stays active)");
        }
        sendCameraControlJson("stream_stopped");
        return;
    }

    if (doc["ok"].is<bool>() && !(doc["ok"] | true)) {
        const char* code = doc["code"] | "ERROR";
        const char* errText = doc["error"] | "Backend error";
        Serial.printf("[CAM-WSS] Backend warning [%s]: %s\n", code, errText);
    }
}

inline void onCameraWebSocketEvent(WStype_t type, uint8_t* payload, size_t length) {
    if (!g_netStateRef) return;
    switch (type) {
        case WStype_CONNECTED: {
            g_netStateRef->wsConnecting = false;
            g_netStateRef->wsConnected = true;
            g_camWsRetryDelayMs = CAM_WS_RETRY_BASE_MS;
            g_camWs.setReconnectInterval(g_camWsRetryDelayMs);
            g_camLastHeartbeatMs = millis();
            Serial.printf("[CAM-WSS] Connected -> %s%s\n", BACKEND_WS_HOST, BACKEND_WS_PATH);
            sendCameraControlJson(g_netStateRef->hardwareError ? "camera_error" : "ready");
            break;
        }
        case WStype_DISCONNECTED: {
            if (g_netStateRef->wsConnected) {
                Serial.println("[CAM-WSS] Disconnected from backend.");
            }
            g_netStateRef->wsConnected = false;
            g_netStateRef->wsConnecting = false;
            g_netStateRef->streamRequested = false;
            resetMeasuredStreamRate(*g_netStateRef);
            g_netStateRef->wsReconnectCount++;
            g_camWsRetryDelayMs = min((uint32_t)(g_camWsRetryDelayMs * 2), (uint32_t)CAM_WS_RETRY_MAX_MS);
            g_camWs.setReconnectInterval(g_camWsRetryDelayMs);
            break;
        }
        case WStype_ERROR: {
            g_netStateRef->wsConnected = false;
            g_netStateRef->wsConnecting = false;
            g_netStateRef->streamRequested = false;
            Serial.println("[CAM-WSS] TLS/WebSocket error; retrying with backoff.");
            break;
        }
        case WStype_TEXT:
            handleIncomingServerMessage(payload, length);
            break;
        default:
            break;
    }
}

inline void initCameraNetwork(CameraRuntimeState& st) {
    g_netStateRef = &st;
    WiFi.mode(WIFI_STA);
    WiFi.setSleep(false);
    WiFi.setAutoReconnect(true);

    if (strlen(WIFI_SSID) > 0 && strcmp(WIFI_SSID, "YOUR_WIFI_SSID") != 0) {
        g_camWifiState = CAM_WIFI_CONNECTING;
        g_camWifiAttemptAtMs = millis();
        WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
        Serial.printf("[WIFI] Connecting to 2.4 GHz SSID '%s'...\n", WIFI_SSID);
    } else {
        g_camWifiState = CAM_WIFI_BACKOFF;
        g_camWifiRetryAtMs = millis() + 15000UL;
        Serial.println("[WIFI] Configure WIFI_SSID & WIFI_PASSWORD in camera_secrets.h.");
    }
}

inline void handleWifiStateMachine(CameraRuntimeState& st) {
    wl_status_t status = WiFi.status();
    unsigned long nowMs = millis();

    if (status == WL_CONNECTED) {
        if (!st.wifiConnected) {
            st.wifiConnected = true;
            g_camWifiState = CAM_WIFI_CONNECTED;
            g_camWifiRetryDelayMs = CAM_WIFI_RETRY_BASE_MS;
            Serial.printf("[WIFI] Connected IP=%s RSSI=%d dBm\n",
                          WiFi.localIP().toString().c_str(),
                          WiFi.RSSI());
        }
        st.wifiRssi = WiFi.RSSI();
        return;
    }

    if (st.wifiConnected) {
        st.wifiConnected = false;
        st.wifiRssi = 0;
        st.wsConnected = false;
        st.wsConnecting = false;
        st.streamRequested = false;
        resetMeasuredStreamRate(st);
        if (g_camWsStarted) {
            g_camWs.disconnect();
            g_camWsStarted = false;
        }
        Serial.println("[WIFI] Link lost; scheduling reconnect backoff...");
        g_camWifiState = CAM_WIFI_BACKOFF;
        g_camWifiRetryAtMs = nowMs + g_camWifiRetryDelayMs;
        return;
    }

    if (g_camWifiState == CAM_WIFI_CONNECTING && (nowMs - g_camWifiAttemptAtMs) >= CAM_WIFI_CONNECT_TIMEOUT_MS) {
        WiFi.disconnect(false);
        st.wifiReconnectCount++;
        g_camWifiState = CAM_WIFI_BACKOFF;
        g_camWifiRetryAtMs = nowMs + g_camWifiRetryDelayMs;
        g_camWifiRetryDelayMs = min((uint32_t)(g_camWifiRetryDelayMs * 2), (uint32_t)CAM_WIFI_RETRY_MAX_MS);
        Serial.printf("[WIFI] Connect timed out; retrying in %lus\n", (unsigned long)(g_camWifiRetryDelayMs / 1000UL));
    } else if (g_camWifiState == CAM_WIFI_BACKOFF && (long)(nowMs - g_camWifiRetryAtMs) >= 0) {
        if (strlen(WIFI_SSID) > 0 && strcmp(WIFI_SSID, "YOUR_WIFI_SSID") != 0) {
            g_camWifiState = CAM_WIFI_CONNECTING;
            g_camWifiAttemptAtMs = nowMs;
            WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
            Serial.printf("[WIFI] Reconnecting to '%s'...\n", WIFI_SSID);
        } else {
            g_camWifiRetryAtMs = nowMs + 15000UL;
        }
    }
}

inline void startCameraWebSocketIfReady(CameraRuntimeState& st) {
    if (g_camWsStarted || !st.wifiConnected) return;

    if (!hasValidCameraCloudConfig()) {
        static unsigned long s_cfgWarnAt = 0;
        if (millis() - s_cfgWarnAt > 15000UL) {
            s_cfgWarnAt = millis();
            Serial.println("[CAM-WSS] Set CAMERA_TOKEN & BACKEND_WS_HOST in camera_secrets.h to connect.");
        }
        return;
    }

#if BACKEND_USE_TLS
    if (!g_camNtpStarted) {
        g_camNtpStarted = true;
        g_camNtpWaitStartMs = millis();
        configTime(0, 0, "pool.ntp.org", "time.google.com");
        Serial.println("[NTP] Syncing UTC clock for X.509 certificate verification...");
    }
    time_t nowSec = time(nullptr);
    if (nowSec < 1700000000L && (millis() - g_camNtpWaitStartMs) < CAM_NTP_SYNC_TIMEOUT_MS) {
        return;
    }
    if (!g_camNtpSynced) {
        g_camNtpSynced = true;
        Serial.printf("[NTP] Time sync epoch=%ld\n", (long)nowSec);
    }
#endif

    // Auth headers strictly sent in HTTP upgrade request, never in URL query parameters.
    g_camWsHeaders = String("x-camera-token: ") + CAMERA_TOKEN + "\r\nx-camera-id: " + CAMERA_ID;
    g_camWs.setExtraHeaders(g_camWsHeaders.c_str());
    g_camWs.setReconnectInterval(g_camWsRetryDelayMs);
    g_camWs.enableHeartbeat(15000, 4000, 2);
    g_camWs.onEvent(onCameraWebSocketEvent);

#if BACKEND_USE_TLS
    st.wsConnecting = true;
    Serial.printf("[CAM-WSS] Connecting verified TLS wss://%s:%d%s (ID=%s)\n",
                  BACKEND_WS_HOST, BACKEND_WS_PORT, BACKEND_WS_PATH, CAMERA_ID);
    g_camWs.beginSslWithCA(BACKEND_WS_HOST, BACKEND_WS_PORT, BACKEND_WS_PATH, MEDICOPTER_CAMERA_ROOT_CA_PEM, "");
#else
    st.wsConnecting = true;
    Serial.printf("[CAM-WSS] Connecting local ws://%s:%d%s (ID=%s)\n",
                  BACKEND_WS_HOST, BACKEND_WS_PORT, BACKEND_WS_PATH, CAMERA_ID);
    g_camWs.begin(BACKEND_WS_HOST, BACKEND_WS_PORT, BACKEND_WS_PATH, "");
#endif

    g_camWsStarted = true;
}

inline void handleCameraNetworkLoop(CameraRuntimeState& st) {
    handleWifiStateMachine(st);
    startCameraWebSocketIfReady(st);
    if (g_camWsStarted) {
        g_camWs.loop();
    }

    if (st.wsConnected && (millis() - g_camLastHeartbeatMs) >= CAM_HEARTBEAT_INTERVAL_MS) {
        g_camLastHeartbeatMs = millis();
        sendCameraControlJson(st.hardwareError ? "camera_error" : "heartbeat");
    }
}

#endif // CAMERA_NETWORK_H
