# MEDICOPTER Patient App (`patient_app`)

Flutter mobile client for **MEDICOPTER** patients to create an account or sign in with email and password and rotating JWT access/refresh tokens (`flutter_secure_storage`), submit medical delivery requests, track live active drone deliveries via Socket.IO `/patient`, receive persistent delivery notifications, and inspect request/delivery history.

## Configuration

- Default backend endpoint (`AppConfig.defaultApiBaseUrl`): `https://medicopter-backend.onrender.com` (override with `--dart-define=API_BASE_URL=...`; remote `http://` URLs are rejected).
- Release Android builds require a dedicated upload keystore configured via `patient_app/android/key.properties` or `MEDICOPTER_UPLOAD_*` environment variables (see `patient_app/android/app/build.gradle.kts`). Never commit keystores or `key.properties`.

## Analysis & Tests

```powershell
cd patient_app
flutter pub get
flutter analyze
flutter test
```
