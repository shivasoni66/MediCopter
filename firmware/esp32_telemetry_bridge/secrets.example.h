#ifndef SECRETS_H
#define SECRETS_H

// Copy this file to secrets.h (gitignored) and fill in your real credentials.
// NEVER commit secrets.h or expose DEVICE_TOKEN in source control or frontend code.

// 1. Mobile Hotspot / Wi-Fi Credentials
#define WIFI_SSID           "YOUR_WIFI_SSID"
#define WIFI_PASSWORD       "YOUR_WIFI_PASSWORD"

// 2. Render Cloud Backend Connection & Device Auth
// Generate a strong random token: node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
#ifndef BRIDGE_MODE
#define BRIDGE_MODE         BRIDGE_MODE_CLOUD
#endif
#define DEVICE_ID           "MEDICOPTER-01"
#define DEVICE_TOKEN        "REPLACE_WITH_STRONG_64_CHAR_HEX_TOKEN"
#define BACKEND_WS_HOST     "YOUR_BACKEND.onrender.com"
#define BACKEND_WS_PORT     443
#define BACKEND_WS_PATH     "/device"
#define BACKEND_USE_TLS     1

#endif // SECRETS_H
