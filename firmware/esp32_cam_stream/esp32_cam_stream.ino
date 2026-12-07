/**
 * MEDICOPTER - Standalone ESP32-CAM Camera Streamer
 *
 * Completely independent from firmware/esp32_telemetry_bridge (ESP32 DevKit V1 + Pixhawk).
 * Connects directly over Wi-Fi Station -> verified TLS WebSocket wss://<host>/camera
 * using dedicated CAMERA_TOKEN authentication and on-demand START_STREAM / STOP_STREAM.
 */

#include <esp_task_wdt.h>
#include "camera_config.h"
#include "camera_stream.h"
#include "camera_network.h"

static CameraRuntimeState g_camState;
static unsigned long g_lastFrameCaptureAtMs = 0;
static unsigned long g_lastDiagLogAtMs = 0;

void setup() {
    Serial.begin(USB_DEBUG_BAUD);
    delay(250);
    Serial.println();
    Serial.println("==========================================================");
    Serial.println("  MEDICOPTER Standalone ESP32-CAM Streamer (" CAM_FIRMWARE_VERSION ")");
    Serial.println("  Target Board: AI Thinker ESP32-CAM");
    Serial.println("==========================================================");

#if !CAM_HAS_LOCAL_SECRETS
    Serial.println("[CONFIG] WARNING: camera_secrets.h not found; using camera_secrets.example.h placeholder values.");
#endif

    initCameraHardware(g_camState);
    initCameraNetwork(g_camState);

    esp_task_wdt_config_t wdtCfg = {
        .timeout_ms = 15000,
        .idle_core_mask = 0,
        .trigger_panic = true
    };
    if (esp_task_wdt_reconfigure(&wdtCfg) == ESP_OK) {
        esp_task_wdt_add(NULL);
    } else if (esp_task_wdt_init(&wdtCfg) == ESP_OK) {
        esp_task_wdt_add(NULL);
    }
}

void loop() {
    esp_task_wdt_reset();
    handleCameraNetworkLoop(g_camState);

    unsigned long nowMs = millis();
    if (g_camState.cameraReady &&
        !g_camState.hardwareError &&
        g_camState.wsConnected &&
        g_camState.streamRequested) {
        uint32_t fps = constrain(g_camState.targetFps, 1UL, (uint32_t)CAM_MAX_FPS_CEILING);
        unsigned long intervalMs = 1000UL / fps;
        if ((nowMs - g_lastFrameCaptureAtMs) >= intervalMs) {
            g_lastFrameCaptureAtMs = nowMs;
            captureAndDeliverFrame(g_camState, sendCameraBinaryFrame);
        }
    }

    if ((nowMs - g_lastDiagLogAtMs) >= CAM_DIAG_INTERVAL_MS) {
        g_lastDiagLogAtMs = nowMs;
        float bitrateKbps = (g_camState.avgFrameBytes * g_camState.measuredFps * 8.0f) / 1000.0f;
        Serial.printf("[CAM-DIAG] State=%s WiFi=%s(%d dBm) WSS=%s Stream=%s Sensor=%s Res=%s FPS=%.1f AvgBytes=%lu Bitrate=%.1f kbps FreeHeap=%lu PSRAM=%s\n",
                      cameraAppStateName(g_camState),
                      g_camState.wifiConnected ? "UP" : "DOWN",
                      (int)g_camState.wifiRssi,
                      g_camState.wsConnected ? "UP" : (g_camState.wsConnecting ? "CONNECTING" : "DOWN"),
                      g_camState.streamRequested ? "ON" : "IDLE",
                      g_camState.sensorName.c_str(),
                      g_camState.resolutionStr.c_str(),
                      g_camState.measuredFps,
                      (unsigned long)roundf(g_camState.avgFrameBytes),
                      bitrateKbps,
                      (unsigned long)ESP.getFreeHeap(),
                      g_camState.psramAvailable ? "YES" : "NO");
    }

    delay(2);
}
