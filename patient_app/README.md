# MEDICOPTER Patient App (`patient_app`)

Flutter mobile client for registered **MEDICOPTER** patients to sign in with Firebase Phone OTP, submit medical delivery requests, track live active drone deliveries via Socket.IO `/patient`, and inspect request/delivery history and alerts.

## Configuration

- Default backend endpoint (`AppConfig.defaultApiBaseUrl`): `https://medicopter-backend.onrender.com` (override with `--dart-define=API_BASE_URL=...`; remote `http://` URLs are rejected).
- Place your gitignored Firebase Android config at `patient_app/android/app/google-services.json`.
- For release Android builds, replace the temporary debug `signingConfig` in `patient_app/android/app/build.gradle.kts` with your release keystore / `android/key.properties` and add release SHA-1/SHA-256 fingerprints in Firebase Console.

## Analysis & Tests

```powershell
cd patient_app
flutter pub get
flutter analyze
flutter test
```
