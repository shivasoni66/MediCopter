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

- `GET /health` and `GET /api/health`
- `GET /api/devices`
- `GET /api/devices/:deviceId/status`
- `GET /api/telemetry/latest`
- `GET /api/telemetry/history`
- `GET /api/missions`, `POST /api/missions`, `GET /api/missions/:id`, `PUT /api/missions/:id`, `DELETE /api/missions/:id`
- `GET /api/flights`, `GET /api/flights/:id`
- `GET /api/alerts`, `PATCH /api/alerts/:id/read`
- **Device WebSocket**: `WSS /device` (authenticated via `x-device-token` or `Authorization: Bearer <DEVICE_TOKEN>`, plus `x-device-id`)
- **Dashboard Socket.IO**: `/socket.io` (`device:status`, `telemetry:update`, `telemetry:stale`, `mission:update`, `flight:completed`, `alert:new`, `alert:resolved`)

## Environment Variables

See [.env.example](./.env.example):

```env
NODE_ENV=development
PORT=10000
MONGODB_URI=
DEVICE_TOKEN=
DEVICE_ID=MEDICOPTER-01
ALLOWED_ORIGINS=http://localhost:8787
```

Generate a strong 256-bit `DEVICE_TOKEN`:

```bash
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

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
- Set `NODE_ENV=production`, `MONGODB_URI`, `DEVICE_TOKEN`, `DEVICE_ID`, and `ALLOWED_ORIGINS` in Render Environment Variables.
