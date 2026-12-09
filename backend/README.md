# MEDICOPTER Production Backend

Production Node.js backend service for **MEDICOPTER** designed for **Render** deployment, providing:
- Authenticated **ESP32 WebSocket (`/device`)** ingestion (`wss://<service>.onrender.com/device` over TLS)
- Real-time **Dashboard Socket.IO (`/socket.io`)** telemetry, status, mission, flight, and alert broadcasting
- **Express REST API (`/api/*`)** & health probes (`/health`, `/api/health`)
- **MongoDB Atlas** persistent storage for Missions, Confirmed Flights, Genuine Alerts, and 24-hour TTL sampled telemetry history

## Directory Layout

```text
backend/
├── package.json
├── package-lock.json
├── server.js
├── .env.example
├── .gitignore
├── src/
│   ├── config/
│   │   ├── database.js           # MongoDB Atlas connection & TelemetrySample 24h TTL model
│   │   └── environment.js        # Env parsing, CORS origin whitelist, runtime thresholds
│   ├── controllers/
│   │   ├── telemetry.controller.js
│   │   ├── mission.controller.js
│   │   ├── flight.controller.js
│   │   └── alert.controller.js
│   ├── middleware/
│   │   ├── device-auth.js        # Constant-time x-device-token / Bearer token upgrade auth
│   │   └── error-handler.js      # DB availability guard (503) & sanitized error responses
│   ├── models/
│   │   ├── Mission.js
│   │   ├── Flight.js
│   │   └── Alert.js
│   ├── routes/
│   │   ├── health.routes.js
│   │   ├── telemetry.routes.js
│   │   ├── missions.routes.js
│   │   ├── flights.routes.js
│   │   └── alerts.routes.js
│   ├── services/
│   │   ├── telemetry.service.js  # Per-device state, stale detection, sampled history
│   │   ├── flight.service.js     # Armed airborne -> disarmed confirmed flight recorder
│   │   └── alert.service.js      # Deduplicated hardware/battery/GPS/link alert lifecycle
│   ├── utils/
│   │   ├── logger.js             # Secret-redacting JSON logger
│   │   └── telemetry-validator.js
│   └── websocket/
│       ├── device-websocket.js   # Authenticated /device WebSocket server (ws)
│       └── dashboard-socket.js   # Origin-restricted Socket.IO dashboard relay
└── tests/
    └── backend.test.js
```

## REST API & Real-Time Endpoints

- `GET /health` and `GET /api/health` (public health probe; `?strict=true` returns `503` if DB disconnected)
- `GET /health/ready` and `GET /api/health/ready` (returns `200` when MongoDB Atlas is connected, `503` otherwise)
- `GET /api/auth/status`, `POST /api/auth/login` (operator authentication; issues signed HMAC Bearer session token)
- `GET /api/devices`, `GET /api/devices/:deviceId/status` (operator auth required)
- `GET /api/telemetry/latest`, `GET /api/telemetry/history` (operator auth required)
- `GET /api/missions`, `POST /api/missions`, `GET /api/missions/:id`, `PUT /api/missions/:id`, `DELETE /api/missions/:id` (operator auth required)
- `GET /api/flights`, `GET /api/flights/:id` (operator auth required)
- `GET /api/alerts`, `PATCH /api/alerts/:id/read` (operator auth required)
- **Device WebSocket**: `WSS /device` (authenticated via `x-device-token` or `Authorization: Bearer <DEVICE_TOKEN>`, plus `x-device-id`)
- **Camera WebSocket**: `WSS /camera` (authenticated via `x-camera-token` or `Authorization: Bearer <CAMERA_TOKEN>`, plus `x-camera-id`; on-demand JPEG relay via `GET /api/cameras`, `GET /api/cameras/:deviceId/status`)
- **Dashboard Socket.IO**: `/socket.io` (`device:status`, `telemetry:update`, `telemetry:stale`, `mission:update`, `flight:completed`, `alert:new`, `alert:resolved`, `medicine-request:updated`, `camera:list`, `camera:status`, `camera:frame`, `camera:error`; enforces operator auth)
- **Patient Auth & Delivery / Request APIs**: Email + password registration/login & rotating JWT access/refresh session authentication (`/api/patient/auth/register`, `/login`, `/refresh`, `/logout`, `/logout-all`, `/me`, `/forgot-password`, `/reset-password` with bcrypt password hashing and optional transactional email reset), patient medicine requests (`/api/patient/medicine-requests/*`), patient live delivery tracking (`/api/patient/deliveries/*`, Socket.IO `/patient`), persistent patient notifications (`/api/patient/notifications/*`), and operator dispatch/review (`/api/deliveries/*`, `/api/medicine-requests/*`)

## Environment Variables

See [.env.example](./.env.example):

```env
NODE_ENV=development
PORT=10000
MONGODB_URI=mongodb+srv://<username>:<password>@<cluster-host>/medicopter?retryWrites=true&w=majority&appName=medicopter
DB_CONNECT_TIMEOUT_MS=15000
DB_RECONNECT_INTERVAL_MS=15000
DEVICE_TOKEN=REPLACE_WITH_STRONG_64_CHAR_HEX_TOKEN
OPERATOR_TOKEN=REPLACE_WITH_STRONG_OPERATOR_ACCESS_TOKEN
OPERATOR_SESSION_SECRET=REPLACE_WITH_STRONG_64_CHAR_HEX_SESSION_SECRET
DEVICE_ID=MEDICOPTER-01
BATTERY_CELL_COUNT=
ALLOWED_ORIGINS=http://localhost:8787
```

Generate strong 256-bit secrets separately for `DEVICE_TOKEN`, `OPERATOR_TOKEN`, and `OPERATOR_SESSION_SECRET`:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

## MongoDB Atlas & Render Outbound Network Access

1. In the **Render Dashboard**, open your `medicopter-backend` Web Service -> click **Connect** -> select the **Outbound** tab.
2. Copy every static regional outbound IP/CIDR block listed for your service's Render region (or Dedicated Outbound IP if enabled). Do not hardcode IP blocks from another Render region.
3. In **MongoDB Atlas -> Security -> Network Access -> Add IP Address**, add each copied Render outbound CIDR (and your local dev IP if running locally). Avoid `0.0.0.0/0` in production unless explicitly accepted as temporary fallback.
4. Verify your `MONGODB_URI` includes TLS (`mongodb+srv://...`), URL-encoded username/password, cluster host, target database name (`/medicopter`), and `?retryWrites=true&w=majority`.
5. Wait up to 60 seconds for Atlas firewall propagation and verify `GET /health/ready` returns HTTP `200` (`"database": { "connected": true, "ready": true }`).

## Local Development & Testing

```bash
cd backend
npm install
npm test
```

## Render Deployment Settings

- **Root Directory**: `backend`
- **Runtime**: `Node`
- **Build Command**: `npm ci`
- **Start Command**: `npm start`
- **Health Check Path**: `/health`
- Set `NODE_ENV=production`, `MONGODB_URI`, `DEVICE_TOKEN`, `OPERATOR_TOKEN`, `OPERATOR_SESSION_SECRET`, `DEVICE_ID`, `ALLOWED_DEVICE_IDS`, `ALLOWED_ORIGINS`, `CAMERA_TOKEN`, `ALLOWED_CAMERA_IDS`, `PATIENT_JWT_SECRET`, `PATIENT_JWT_REFRESH_SECRET`, and (optional for Forgot Password) email provider credentials (`EMAIL_PROVIDER` + `EMAIL_FROM` + `EMAIL_API_KEY` or `EMAIL_WEBHOOK_URL`) in Render Environment Variables.
