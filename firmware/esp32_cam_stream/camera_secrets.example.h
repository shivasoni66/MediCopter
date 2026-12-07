#ifndef CAMERA_SECRETS_H
#define CAMERA_SECRETS_H

// Copy this file to camera_secrets.h (gitignored) and enter your real credentials.
// NEVER commit camera_secrets.h or reuse DEVICE_TOKEN / OPERATOR_TOKEN here.

// 1. 2.4 GHz Wi-Fi / Hotspot Credentials
#define WIFI_SSID           "YOUR_WIFI_SSID"
#define WIFI_PASSWORD       "YOUR_WIFI_PASSWORD"

// 2. MEDICOPTER Camera Backend Connection & Standalone Auth
// Must match an ID in ALLOWED_CAMERA_IDS (or DEVICE_ID fallback when configured)
// and CAMERA_TOKEN in Render Environment Variables / backend/.env.
#define CAMERA_ID           "MEDICOPTER-01"
#define CAMERA_TOKEN        ""
#define BACKEND_WS_HOST     "YOUR_BACKEND.onrender.com"
#define BACKEND_WS_PORT     443
#define BACKEND_WS_PATH     "/camera"
#define BACKEND_USE_TLS     1

#endif // CAMERA_SECRETS_H
