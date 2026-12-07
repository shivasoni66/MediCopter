#ifndef CAMERA_STREAM_H
#define CAMERA_STREAM_H

#include "camera_config.h"

typedef bool (*CameraBinarySendFn)(const uint8_t* data, size_t len);

inline const char* identifyCameraSensorName(uint16_t pid) {
    switch (pid) {
        case OV2640_PID: return "OV2640";
#ifdef OV3660_PID
        case OV3660_PID: return "OV3660";
#endif
#ifdef OV5640_PID
        case OV5640_PID: return "OV5640";
#endif
#ifdef OV7670_PID
        case OV7670_PID: return "OV7670";
#endif
#ifdef OV7725_PID
        case OV7725_PID: return "OV7725";
#endif
        default: return "OTHER";
    }
}

inline const char* frameSizeLabel(framesize_t fs) {
    switch (fs) {
        case FRAMESIZE_QQVGA: return "160x120";
        case FRAMESIZE_QVGA:  return "320x240";
        case FRAMESIZE_CIF:   return "400x296";
        case FRAMESIZE_VGA:   return "640x480";
        default:              return "320x240";
    }
}

inline bool initCameraHardware(CameraRuntimeState& st) {
    st.psramAvailable = psramFound();
    st.flashSizeBytes = ESP.getFlashChipSize();

    camera_config_t config;
    memset(&config, 0, sizeof(config));
    config.ledc_channel = LEDC_CHANNEL_0;
    config.ledc_timer = LEDC_TIMER_0;
    config.pin_d0 = CAM_PIN_D0;
    config.pin_d1 = CAM_PIN_D1;
    config.pin_d2 = CAM_PIN_D2;
    config.pin_d3 = CAM_PIN_D3;
    config.pin_d4 = CAM_PIN_D4;
    config.pin_d5 = CAM_PIN_D5;
    config.pin_d6 = CAM_PIN_D6;
    config.pin_d7 = CAM_PIN_D7;
    config.pin_xclk = CAM_PIN_XCLK;
    config.pin_pclk = CAM_PIN_PCLK;
    config.pin_vsync = CAM_PIN_VSYNC;
    config.pin_href = CAM_PIN_HREF;
    config.pin_sccb_sda = CAM_PIN_SIOD;
    config.pin_sccb_scl = CAM_PIN_SIOC;
    config.pin_pwdn = CAM_PIN_PWDN;
    config.pin_reset = CAM_PIN_RESET;
    config.xclk_freq_hz = CAM_XCLK_HZ;
    config.pixel_format = PIXFORMAT_JPEG;
    config.frame_size = st.currentFrameSize;
    config.jpeg_quality = st.currentJpegQuality;

    if (st.psramAvailable) {
        config.fb_count = 2;
        config.fb_location = CAMERA_FB_IN_PSRAM;
        config.grab_mode = CAMERA_GRAB_LATEST;
    } else {
        config.fb_count = 1;
        config.fb_location = CAMERA_FB_IN_DRAM;
        config.grab_mode = CAMERA_GRAB_WHEN_EMPTY;
    }

    esp_err_t err = esp_camera_init(&config);
    if (err != ESP_OK) {
        st.cameraReady = false;
        st.hardwareError = true;
        st.lastErrorMsg = String("Camera sensor initialization failed (0x") + String((uint32_t)err, HEX) + ")";
        Serial.printf("[CAM-HW] ERROR: %s\n", st.lastErrorMsg.c_str());
        return false;
    }

    sensor_t* sensor = esp_camera_sensor_get();
    if (!sensor) {
        st.cameraReady = false;
        st.hardwareError = true;
        st.lastErrorMsg = "Camera sensor handle unavailable after init.";
        Serial.printf("[CAM-HW] ERROR: %s\n", st.lastErrorMsg.c_str());
        return false;
    }

    st.sensorPid = sensor->id.PID;
    st.sensorName = identifyCameraSensorName(sensor->id.PID);
    st.resolutionStr = frameSizeLabel(st.currentFrameSize);

#ifdef OV3660_PID
    if (sensor->id.PID == OV3660_PID) {
        sensor->set_vflip(sensor, 1);
        sensor->set_brightness(sensor, 1);
        sensor->set_saturation(sensor, -2);
    }
#endif

    // Warm up one test capture to measure actual hardware readiness without sending over idle WS.
    camera_fb_t* warmupFb = esp_camera_fb_get();
    if (!warmupFb) {
        st.cameraReady = false;
        st.hardwareError = true;
        st.lastErrorMsg = "Initial JPEG frame capture check failed.";
        Serial.printf("[CAM-HW] ERROR: %s\n", st.lastErrorMsg.c_str());
        return false;
    }

    size_t warmupLen = warmupFb->len;
    uint16_t w = warmupFb->width;
    uint16_t h = warmupFb->height;
    esp_camera_fb_return(warmupFb);

    if (w > 0 && h > 0) {
        st.resolutionStr = String(w) + "x" + String(h);
    }
    st.avgFrameBytes = (float)warmupLen;
    st.cameraReady = true;
    st.hardwareError = false;
    st.lastErrorMsg = "";
    st.fpsWindowStartMs = millis();

    Serial.printf("[CAM-HW] Initialized sensor=%s (PID=0x%04X), PSRAM=%s, Flash=%luMB, Profile=%s JPEG q=%d (%u bytes warmup)\n",
                  st.sensorName.c_str(),
                  (unsigned)st.sensorPid,
                  st.psramAvailable ? "YES" : "NO",
                  (unsigned long)(st.flashSizeBytes / (1024UL * 1024UL)),
                  st.resolutionStr.c_str(),
                  st.currentJpegQuality,
                  (unsigned)warmupLen);
    return true;
}

inline void resetMeasuredStreamRate(CameraRuntimeState& st) {
    st.fpsWindowCount = 0;
    st.fpsWindowStartMs = millis();
    st.measuredFps = 0.0f;
}

inline bool captureAndDeliverFrame(CameraRuntimeState& st, CameraBinarySendFn sendFn) {
    if (!st.cameraReady || st.hardwareError || !st.streamRequested || !sendFn) {
        return false;
    }

    camera_fb_t* fb = esp_camera_fb_get();
    if (!fb) {
        st.captureFailures++;
        if (st.captureFailures >= 10) {
            st.hardwareError = true;
            st.cameraReady = false;
            st.lastErrorMsg = "Repeated camera frame capture failure.";
        }
        return false;
    }
    st.captureFailures = 0;

    // Validate genuine JPEG SOI/EOI markers before touching network buffer.
    bool validJpeg = (fb->buf != nullptr && fb->len >= 4 &&
                      fb->buf[0] == 0xFF && fb->buf[1] == 0xD8 &&
                      fb->buf[fb->len - 2] == 0xFF && fb->buf[fb->len - 1] == 0xD9);
    if (!validJpeg) {
        esp_camera_fb_return(fb);
        st.captureFailures++;
        if (st.captureFailures >= 10) {
            st.hardwareError = true;
            st.cameraReady = false;
            st.lastErrorMsg = "Repeated invalid JPEG camera frames.";
        }
        return false;
    }

    // Never bypass backend CAMERA_MAX_FRAME_BYTES: adjust JPEG compression or drop down cleanly.
    if (fb->len > st.maxFrameBytes) {
        size_t oversizedLen = fb->len;
        esp_camera_fb_return(fb);
        st.framesDroppedOversized++;

        sensor_t* sensor = esp_camera_sensor_get();
        if (sensor) {
            if (st.currentJpegQuality < CAM_MAX_JPEG_QUALITY) {
                st.currentJpegQuality = min((int)CAM_MAX_JPEG_QUALITY, st.currentJpegQuality + 4);
                sensor->set_quality(sensor, st.currentJpegQuality);
            } else if (st.currentFrameSize != FRAMESIZE_QQVGA) {
                st.currentFrameSize = FRAMESIZE_QQVGA;
                sensor->set_framesize(sensor, FRAMESIZE_QQVGA);
                st.resolutionStr = frameSizeLabel(st.currentFrameSize);
            }
        }
        Serial.printf("[CAM-STREAM] Dropped oversized frame (%u > max %lu bytes); adjusted q=%d res=%s\n",
                      (unsigned)oversizedLen,
                      (unsigned long)st.maxFrameBytes,
                      st.currentJpegQuality,
                      st.resolutionStr.c_str());
        return false;
    }

    if (fb->width > 0 && fb->height > 0) {
        st.resolutionStr = String(fb->width) + "x" + String(fb->height);
    }

    size_t sentLen = fb->len;
    const uint8_t* ptr = fb->buf;
    bool sent = sendFn(ptr, sentLen);
    esp_camera_fb_return(fb); // Always return DMA/PSRAM buffer immediately after send

    if (!sent) {
        return false;
    }

    st.framesSent++;
    st.lastFrameBytes = sentLen;
    st.avgFrameBytes = st.avgFrameBytes <= 0.0f
        ? (float)sentLen
        : (st.avgFrameBytes * 0.8f + (float)sentLen * 0.2f);

    unsigned long nowMs = millis();
    st.fpsWindowCount++;
    unsigned long elapsedMs = nowMs - st.fpsWindowStartMs;
    if (elapsedMs >= 2000UL) {
        st.measuredFps = ((float)st.fpsWindowCount * 1000.0f) / (float)elapsedMs;
        st.fpsWindowCount = 0;
        st.fpsWindowStartMs = nowMs;
    }
    return true;
}

#endif // CAMERA_STREAM_H
