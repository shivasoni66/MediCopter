# MEDICOPTER — Production Deployment Guide

> **Security Reminder**: Never commit real tokens, `.env`, `secrets.h`, `camera_secrets.h`, `google-services.json`, `key.properties`, Firebase private keys, or `.jks`/`.keystore` files to Git. Only **environment variable names** are documented below.

---

## 1. Backend Deployment on Render (`render.yaml`)

- **Service Type**: Node.js Web Service (`rootDir: backend`, `buildCommand: npm ci`, `startCommand: npm start`)
- **Health Check Path**: `/health` (returns HTTP 200 `{ ok: true, ready: <dbConnected> }`; `/health/ready` returns `503` until MongoDB Atlas connects)
- **Proxy Configuration**: Express uses `app.set('trust proxy', 1)` so `express-rate-limit` reads client IPs reliably behind Render's TLS reverse proxy without trusting arbitrary multi-hop spoofing.
- **Note on Rate Limiting**: Default `express-rate-limit` and WebSocket rate limiters (`ws-rate-limiter.js`) store counters in process memory (effective for single-instance Render plans; multi-instance scaling would require shared external storage such as Redis).

### Required Render Environment Variables (Names Only)

| Variable Name | Required | Purpose / Guidance |
|---|---|---|
| `NODE_ENV` | Yes | Set to `production` |
| `PORT` | Render sets | HTTP/WebSocket bind port (default fallback `10000`) |
| `MONGODB_URI` | Yes | MongoDB Atlas SRV connection string with dedicated least-privilege DB user |
| `DB_CONNECT_TIMEOUT_MS` | Recommended | `15000` |
| `DB_RECONNECT_INTERVAL_MS` | Recommended | `15000` |
| `DEVICE_ID` | Yes | Default aircraft ID (`MEDICOPTER-01`) |
| `ALLOWED_DEVICE_IDS` | Yes | Comma-separated authorized telemetry IDs (e.g. `MEDICOPTER-01`) |
| `DEVICE_TOKEN` | Yes | High-entropy random secret (`>= 64 hex chars`) shared ONLY with ESP32 Bridge `secrets.h` |
| `OPERATOR_TOKEN` | Yes | High-entropy operator sign-in credential for Dashboard `#/settings` |
| `OPERATOR_SESSION_SECRET` | Yes | Dedicated `>= 64 hex chars` HMAC secret for `v1.` operator session tokens |
| `BATTERY_CELL_COUNT` | Optional | Leave blank until pack count is confirmed; set `3` for calibrated 3S LiPo percentage/bounds |
| `ALLOWED_ORIGINS` | Yes | Comma-separated exact HTTPS dashboard origin(s), e.g. `https://medicopter.pages.dev` |
| `FIREBASE_PROJECT_ID` | Yes (Patient App) | Firebase project ID (e.g. `medicopter-36257`) |
| `FIREBASE_CLIENT_EMAIL` | Yes (Patient App) | Firebase Admin service-account client email |
| `FIREBASE_PRIVATE_KEY` | Yes (Patient App) | Firebase Admin service-account RSA private key (`\n` escapes preserved) |
| `CAMERA_TOKEN` | Yes (ESP32-CAM) | High-entropy random secret distinct from `DEVICE_TOKEN` & `OPERATOR_TOKEN` |
| `ALLOWED_CAMERA_IDS` | Yes (ESP32-CAM) | Comma-separated camera IDs (e.g. `MEDICOPTER-01`) |
| `CAMERA_MAX_FRAME_BYTES` | Optional | Default `65536` |
| `CAMERA_MAX_FPS` | Optional | Default `5` |
| `CAMERA_STALE_THRESHOLD_MS` | Optional | Default `6000` |
| `CAMERA_HEARTBEAT_TIMEOUT_MS` | Optional | Default `20000` |
| `CAMERA_MAX_VIEWERS` | Optional | Default `4` |

### Generating Strong Tokens Locally (Without Logging Into Files)
```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

---

## 2. Dashboard Deployment on Cloudflare Pages (`dashboard/`)

- **Build Output / Root Directory**: `dashboard` (no build step required; static HTML/CSS/JS)
- **Production Endpoint Configuration**: Verified in `dashboard/js/config.js`:
  - `PRODUCTION_API_URL`: `'https://medicopter-backend.onrender.com'`
  - `PRODUCTION_SOCKET_URL`: `'https://medicopter-backend.onrender.com'`
  - `DEFAULT_DEVICE_ID`: `'MEDICOPTER-01'`
- **Post-Deploy Checks**:
  1. Load `https://medicopter.pages.dev` cleanly over HTTPS and verify zero console errors or mixed-content blocks.
  2. Ensure Render `ALLOWED_ORIGINS` includes `https://medicopter.pages.dev` with exact scheme and zero trailing slash.
  3. Open **Settings** (`#/settings`), authenticate with `OPERATOR_TOKEN`, click **Test**, and verify REST + Socket.IO + MongoDB Atlas report connected.
  4.Note: The local mDNS HTTP fallback stream (`http://medicopter-cam.local:81/stream`) cannot load inside HTTPS `https://medicopter.pages.dev` due to browser mixed-content security; always use **Backend WSS Relay** in production HTTPS deployments.

---

## 3. Firebase Setup (Patient Phone OTP & Backend Verification)

1. **Firebase Project**: `medicopter-36257` with **Phone** sign-in provider enabled in Firebase Console -> Authentication -> Sign-in method.
2. **Android App Package Name**: Must match `applicationId = "com.medicopter.patient_app"` in `patient_app/android/app/build.gradle.kts`.
3. **Register App Signing Fingerprints (Required Before Real-Phone OTP Works)**:
   - Obtain debug SHA-1/SHA-256 (for USB debug builds):
     ```powershell
     keytool -list -v -keystore "$env:USERPROFILE\.android\debug.keystore" -alias androiddebugkey -storepass android -keypass android
     ```
   - Obtain release upload keystore SHA-1/SHA-256 (from your dedicated release keystore):
     ```powershell
     keytool -list -v -keystore android/app/upload-keystore.jks -alias upload
     ```
   - If using **Google Play App Signing**, also register Google Play's **App signing key certificate** SHA-1 & SHA-256 in Firebase Console.
4. **Update `google-services.json`**: After adding SHA-1 and SHA-256 fingerprints in Firebase Console, re-download `google-services.json` and save locally (gitignored) at `patient_app/android/app/google-services.json` (verify `oauth_client` entries are populated rather than empty).
5. **Enrolling Patients in MongoDB**: Patient accounts require an active record in MongoDB `patients` matching the verified E.164 phone number (`phoneE164`); unknown numbers receive `403 PATIENT_NOT_ENROLLED`.

---

## 4. Camera & Bridge Firmware Provisioning (`firmware/`)

### 4.1 ESP32 DevKit V1 Telemetry Bridge (`firmware/esp32_telemetry_bridge/`)
1. Copy `secrets.example.h` -> `secrets.h` (gitignored) and populate `WIFI_SSID`, `WIFI_PASSWORD`, `DEVICE_ID = "MEDICOPTER-01"`, `DEVICE_TOKEN`, `BACKEND_WS_HOST = "medicopter-backend.onrender.com"`, `BACKEND_WS_PORT = 443`, `BACKEND_WS_PATH = "/device"`, `BACKEND_USE_TLS = 1`.
2. Compile with Arduino CLI:
   ```powershell
   & "C:\Users\shiva\AppData\Local\Programs\Arduino IDE\resources\app\lib\backend\resources\arduino-cli.exe" compile --fqbn esp32:esp32:esp32doit-devkit-v1 firmware/esp32_telemetry_bridge/esp32_telemetry_bridge.ino
   ```
3. Flash to COM port (e.g. `COM8` Silicon Labs CP210x) only when propellers are removed and battery disconnected (or USB only):
   ```powershell
   & "...\arduino-cli.exe" upload -p COM8 --fqbn esp32:esp32:esp32doit-devkit-v1 firmware/esp32_telemetry_bridge/esp32_telemetry_bridge.ino
   ```

### 4.2 AI Thinker ESP32-CAM (`firmware/esp32_cam_stream/`)
1. Copy `camera_secrets.example.h` -> `camera_secrets.h` (gitignored) and populate `WIFI_SSID`, `WIFI_PASSWORD`, `CAMERA_ID = "MEDICOPTER-01"`, `CAMERA_TOKEN` (must match Render `CAMERA_TOKEN`!), `BACKEND_WS_HOST = "medicopter-backend.onrender.com"`, `BACKEND_WS_PORT = 443`, `BACKEND_WS_PATH = "/camera"`, `BACKEND_USE_TLS = 1`.
2. Compile with `huge_app` partition scheme:
   ```powershell
   & "...\arduino-cli.exe" compile --fqbn "esp32:esp32:esp32cam:PartitionScheme=huge_app" firmware/esp32_cam_stream/esp32_cam_stream.ino
   ```
3. Connect FTDI programmer (`IO0` tied to `GND`), supply clean 5V, upload on assigned COM port, disconnect `IO0-GND`, and reboot on dedicated `5V >= 1A` power.

---

## 5. Android Patient App Release Build Steps (`patient_app/`)

1. **Create Dedicated Upload Keystore ONCE** (store securely outside Git + back up safely):
   ```powershell
   cd patient_app
   keytool -genkeypair -v -keystore android/app/upload-keystore.jks -storetype PKCS12 -keyalg RSA -keysize 2048 -validity 10000 -alias upload
   ```
2. **Configure Release Signing Locally**: Copy `android/key.properties.example` to `android/key.properties` (gitignored) and fill `storeFile=app/upload-keystore.jks`, `keyAlias=upload`, `storePassword`, `keyPassword` (or set `MEDICOPTER_UPLOAD_*` environment variables).
3. **Build Release Bundle / APK**:
   ```powershell
   flutter build appbundle --release
   flutter build apk --release
   ```
   *(Gradle automatically fails closed with an explicit error if signing credentials are missing or point to `debug.keystore`.)*
4. **Verify Signing Certificate**:
   ```powershell
   & "$env:LOCALAPPDATA\Android\Sdk\build-tools\<version>\apksigner.bat" verify --print-certs build\app\outputs\flutter-apk\app-release.apk
   ```

---

## 6. Production Troubleshooting

| Symptom | Likely Cause | Action |
|---|---|---|
| `GET /health/ready` returns `503` | `MONGODB_URI` missing, credentials invalid, or Atlas Network Access IP allowlist blocks Render egress | Verify `MONGODB_URI` and permit Render outbound access / `0.0.0.0/0` in Atlas with strong credentials |
| Dashboard login fails `403 CORS_FORBIDDEN` | Origin mismatch on `ALLOWED_ORIGINS` | Check exact HTTPS URL in Render `ALLOWED_ORIGINS` (`https://medicopter.pages.dev`) |
| `401 DEVICE_TOKEN_FORBIDDEN` on Dashboard | Hardware `DEVICE_TOKEN` entered in Operator Settings | Sign in with `OPERATOR_TOKEN`, never `DEVICE_TOKEN` or `CAMERA_TOKEN` |
| Camera shows `Offline` / `Connected - Ready` only | `Live Video` viewer count is `0`, `CAMERA_TOKEN` mismatch, or camera `5V` brownout | Open `#/live-video` to trigger `START_STREAM`; check Render `CAMERA_TOKEN` & ESP32-CAM 115200 baud serial monitor |
| Phone OTP fails on physical Android device | Release/debug SHA-1/SHA-256 missing in Firebase Console or `google-services.json` stale | Add SHA-1 & SHA-256 in Firebase Console, re-download `google-services.json`, rebuild APK/AAB |
