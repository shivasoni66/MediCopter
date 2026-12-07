#ifndef CAMERA_CONFIG_H
#define CAMERA_CONFIG_H

#include <Arduino.h>
#include <esp_camera.h>

// ============================================================================
// MEDICOPTER Standalone ESP32-CAM Configuration & Confirmed Board Pinout
// ============================================================================
// Hardware documented in docs/hardware-wiring.md & Arduino CameraWebServer:
// - Board Variant: AI Thinker ESP32-CAM (`esp32:esp32:esp32cam`)
// - Independent from ESP32 DevKit V1 + Pixhawk MAVLink telemetry bridge (/device)
// ============================================================================

#define CAM_FIRMWARE_VERSION        "medicopter-esp32-cam-v1.0.0"
#define USB_DEBUG_BAUD              115200

// Load ignored local camera_secrets.h when present; fall back safely to template.
#if defined(__has_include)
#  if __has_include("camera_secrets.h")
#    include "camera_secrets.h"
#    define CAM_HAS_LOCAL_SECRETS 1
#  else
#    include "camera_secrets.example.h"
#    define CAM_HAS_LOCAL_SECRETS 0
#  endif
#else
#  include "camera_secrets.h"
#  define CAM_HAS_LOCAL_SECRETS 1
#endif

// Defaults / Fallbacks
#ifndef CAMERA_ID
#define CAMERA_ID                   "MEDICOPTER-01"
#endif
#ifndef CAMERA_TOKEN
#define CAMERA_TOKEN                ""
#endif
#ifndef BACKEND_WS_HOST
#define BACKEND_WS_HOST             "YOUR_BACKEND.onrender.com"
#endif
#ifndef BACKEND_WS_PORT
#define BACKEND_WS_PORT             443
#endif
#ifndef BACKEND_WS_PATH
#define BACKEND_WS_PATH             "/camera"
#endif
#ifndef BACKEND_USE_TLS
#define BACKEND_USE_TLS             1
#endif

// Confirmed AI Thinker ESP32-CAM Pin Mapping (docs/hardware-wiring.md)
#ifndef CAMERA_MODEL_AI_THINKER
#define CAMERA_MODEL_AI_THINKER
#endif

#if defined(CAMERA_MODEL_AI_THINKER)
#define CAM_PIN_PWDN    32
#define CAM_PIN_RESET   -1
#define CAM_PIN_XCLK     0
#define CAM_PIN_SIOD    26
#define CAM_PIN_SIOC    27
#define CAM_PIN_D7      35
#define CAM_PIN_D6      34
#define CAM_PIN_D5      39
#define CAM_PIN_D4      36
#define CAM_PIN_D3      21
#define CAM_PIN_D2      19
#define CAM_PIN_D1      18
#define CAM_PIN_D0       5
#define CAM_PIN_VSYNC   25
#define CAM_PIN_HREF    23
#define CAM_PIN_PCLK    22
#define CAM_FLASH_LED    4
#endif

// Conservative Starting Capture Profile (measured & bounded against backend limits)
#define CAM_DEFAULT_FRAMESIZE       FRAMESIZE_QVGA  // 320x240 JPEG
#define CAM_DEFAULT_JPEG_QUALITY    14              // 10..32 (higher number = smaller bytes)
#define CAM_MIN_JPEG_QUALITY        12
#define CAM_MAX_JPEG_QUALITY        32
#define CAM_DEFAULT_TARGET_FPS      4               // Strictly <= backend maxFps (default 5)
#define CAM_MAX_FPS_CEILING         15
#define CAM_DEFAULT_MAX_FRAME_BYTES 65536           // Updated from camera:connected / START_STREAM
#define CAM_XCLK_HZ                 20000000

// Network, Heartbeat & Diagnostic Timings (milliseconds)
#define CAM_WIFI_CONNECT_TIMEOUT_MS 15000
#define CAM_WIFI_RETRY_BASE_MS      1000
#define CAM_WIFI_RETRY_MAX_MS       30000
#define CAM_NTP_SYNC_TIMEOUT_MS     10000
#define CAM_WS_RETRY_BASE_MS        2000
#define CAM_WS_RETRY_MAX_MS         30000
#define CAM_HEARTBEAT_INTERVAL_MS   5000
#define CAM_DIAG_INTERVAL_MS        5000

enum CameraAppState {
    CAM_STATE_WIFI_DISCONNECTED = 0,
    CAM_STATE_WIFI_CONNECTED,
    CAM_STATE_BACKEND_CONNECTING,
    CAM_STATE_BACKEND_CONNECTED,
    CAM_STATE_STREAMING,
    CAM_STATE_ERROR
};

struct CameraRuntimeState {
    bool cameraReady = false;
    bool hardwareError = false;
    bool psramAvailable = false;
    uint32_t flashSizeBytes = 0;
    uint16_t sensorPid = 0;
    String sensorName = "UNKNOWN";
    framesize_t currentFrameSize = CAM_DEFAULT_FRAMESIZE;
    int currentJpegQuality = CAM_DEFAULT_JPEG_QUALITY;
    String resolutionStr = "320x240";
    String lastErrorMsg = "";

    bool wifiConnected = false;
    int32_t wifiRssi = 0;
    uint32_t wifiReconnectCount = 0;

    bool wsConnecting = false;
    bool wsConnected = false;
    uint32_t wsReconnectCount = 0;

    // On-demand streaming controlled by backend START_STREAM / STOP_STREAM
    bool streamRequested = false;
    uint32_t targetFps = CAM_DEFAULT_TARGET_FPS;
    uint32_t maxFrameBytes = CAM_DEFAULT_MAX_FRAME_BYTES;

    // Live capture & bandwidth metrics
    uint32_t framesSent = 0;
    uint32_t framesDroppedOversized = 0;
    uint32_t captureFailures = 0;
    uint32_t fpsWindowCount = 0;
    unsigned long fpsWindowStartMs = 0;
    float measuredFps = 0.0f;
    float avgFrameBytes = 0.0f;
    size_t lastFrameBytes = 0;
};

inline const char* cameraAppStateName(const CameraRuntimeState& st) {
    if (st.hardwareError) return "CAMERA_STREAM_ERROR";
    if (!st.wifiConnected) return "WIFI_DISCONNECTED";
    if (st.wsConnected && st.streamRequested && st.cameraReady) return "CAMERA_STREAMING";
    if (st.wsConnected) return "BACKEND_CONNECTED";
    if (st.wsConnecting) return "BACKEND_CONNECTING";
    return "WIFI_CONNECTED";
}

#endif // CAMERA_CONFIG_H
