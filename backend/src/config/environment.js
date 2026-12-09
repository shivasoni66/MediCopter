'use strict';

const path = require('path');
const dotenv = require('dotenv');

dotenv.config({ path: path.resolve(__dirname, '../../.env') });

function normalizeOrigin(origin) {
    return String(origin || '').trim().replace(/\/+$/, '');
}

function normalizePrivateKey(rawValue) {
    let key = String(rawValue || '').trim();
    if (!key) return '';
    if ((key.startsWith('"') && key.endsWith('"')) || (key.startsWith("'") && key.endsWith("'"))) {
        key = key.slice(1, -1);
    }
    return key.replace(/\\n/g, '\n').trim();
}

function parseOrigins(rawOrigins) {
    return String(rawOrigins || '')
        .split(',')
        .map(normalizeOrigin)
        .filter((o) => Boolean(o) && o !== '*');
}

function parseDeviceIds(rawIds, defaultId) {
    const list = String(rawIds || '')
        .split(',')
        .map((id) => id.trim())
        .filter(Boolean);
    if (defaultId && !list.includes(defaultId)) {
        list.unshift(defaultId);
    }
    return list;
}

function parsePositiveInt(overrideVal, envVal, fallback) {
    const raw = overrideVal !== undefined ? overrideVal : envVal;
    if (raw === undefined || raw === null || raw === '') return fallback;
    const parsed = Number(raw);
    if (!Number.isFinite(parsed) || parsed <= 0) return fallback;
    return Math.round(parsed);
}

function parseOptionalCellCount(overrideVal, envVal) {
    const raw = overrideVal !== undefined ? overrideVal : envVal;
    if (raw === undefined || raw === null || String(raw).trim() === '') {
        return null;
    }
    const parsed = Number(raw);
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > 12) {
        throw new Error(`Invalid BATTERY_CELL_COUNT configuration: ${raw} (must be integer 1..12 or unset)`);
    }
    return parsed;
}

function loadConfig(overrides = {}) {
    const rawPort = overrides.port !== undefined ? overrides.port : process.env.PORT;
    const parsedPort = rawPort === undefined || rawPort === '' ? 10000 : Number(rawPort);
    if (!Number.isInteger(parsedPort) || parsedPort < 0 || parsedPort > 65535) {
        throw new Error(`Invalid PORT environment configuration: ${rawPort}`);
    }

    const defaultDeviceId = String(
        overrides.defaultDeviceId !== undefined
            ? overrides.defaultDeviceId
            : process.env.DEVICE_ID || 'MEDICOPTER-01'
    ).trim();

    const allowedOriginsRaw =
        overrides.allowedOrigins !== undefined
            ? overrides.allowedOrigins
            : process.env.ALLOWED_ORIGINS || 'http://localhost:8787';

    const allowedOrigins = Array.isArray(allowedOriginsRaw)
        ? allowedOriginsRaw.map(normalizeOrigin).filter((o) => Boolean(o) && o !== '*')
        : parseOrigins(allowedOriginsRaw);

    const mongodbUri = String(
        overrides.mongodbUri !== undefined ? overrides.mongodbUri : process.env.MONGODB_URI || ''
    ).trim();

    const deviceToken = String(
        overrides.deviceToken !== undefined ? overrides.deviceToken : process.env.DEVICE_TOKEN || ''
    ).trim();

    const operatorToken = String(
        overrides.operatorToken !== undefined ? overrides.operatorToken : process.env.OPERATOR_TOKEN || ''
    ).trim();

    const operatorSessionSecret = String(
        overrides.operatorSessionSecret !== undefined
            ? overrides.operatorSessionSecret
            : process.env.OPERATOR_SESSION_SECRET || ''
    ).trim();

    const firebaseProjectId = String(
        overrides.firebaseProjectId !== undefined
            ? overrides.firebaseProjectId
            : process.env.FIREBASE_PROJECT_ID || ''
    ).trim();

    const firebaseClientEmail = String(
        overrides.firebaseClientEmail !== undefined
            ? overrides.firebaseClientEmail
            : process.env.FIREBASE_CLIENT_EMAIL || ''
    ).trim();

    const firebasePrivateKey = normalizePrivateKey(
        overrides.firebasePrivateKey !== undefined
            ? overrides.firebasePrivateKey
            : process.env.FIREBASE_PRIVATE_KEY || ''
    );

    const cameraToken = String(
        overrides.cameraToken !== undefined ? overrides.cameraToken : process.env.CAMERA_TOKEN || ''
    ).trim();

    const defaultAllowedDevices = parseDeviceIds(
        overrides.allowedDeviceIds !== undefined
            ? overrides.allowedDeviceIds
            : process.env.ALLOWED_DEVICE_IDS,
        defaultDeviceId
    );

    const allowedCameraIds = overrides.allowedCameraIds !== undefined
        ? (Array.isArray(overrides.allowedCameraIds)
            ? overrides.allowedCameraIds.map((id) => String(id || '').trim()).filter(Boolean)
            : String(overrides.allowedCameraIds || '').split(',').map((id) => id.trim()).filter(Boolean))
        : (process.env.ALLOWED_CAMERA_IDS !== undefined
            ? String(process.env.ALLOWED_CAMERA_IDS || '').split(',').map((id) => id.trim()).filter(Boolean)
            : (cameraToken ? [...defaultAllowedDevices] : []));

    const cameraMaxFrameBytes = Math.min(
        262144,
        Math.max(4096, parsePositiveInt(overrides.cameraMaxFrameBytes, process.env.CAMERA_MAX_FRAME_BYTES, 65536))
    );
    const cameraMaxFps = Math.min(
        15,
        Math.max(1, parsePositiveInt(overrides.cameraMaxFps, process.env.CAMERA_MAX_FPS, 5))
    );
    const cameraStaleThresholdMs = Math.max(
        1000,
        parsePositiveInt(overrides.cameraStaleThresholdMs, process.env.CAMERA_STALE_THRESHOLD_MS, 6000)
    );
    const cameraHeartbeatTimeoutMs = Math.max(
        3000,
        parsePositiveInt(overrides.cameraHeartbeatTimeoutMs, process.env.CAMERA_HEARTBEAT_TIMEOUT_MS, 20000)
    );
    const cameraMaxViewers = Math.min(
        20,
        Math.max(1, parsePositiveInt(overrides.cameraMaxViewers, process.env.CAMERA_MAX_VIEWERS, 4))
    );

    const nodeEnv = String(overrides.nodeEnv || process.env.NODE_ENV || 'development').trim();

    return {
        nodeEnv,
        isProduction: nodeEnv === 'production',
        host: '0.0.0.0',
        port: parsedPort,
        mongodbUri,
        deviceToken,
        operatorToken,
        operatorSessionSecret,
        firebaseProjectId,
        firebaseClientEmail,
        firebasePrivateKey,
        cameraToken,
        allowedCameraIds,
        cameraMaxFrameBytes,
        cameraMaxFps,
        cameraStaleThresholdMs,
        cameraHeartbeatTimeoutMs,
        cameraMaxViewers,
        operatorSessionTtlMs: parsePositiveInt(
            overrides.operatorSessionTtlMs,
            process.env.OPERATOR_SESSION_TTL_MS,
            12 * 60 * 60 * 1000
        ),
        batteryCellCount: parseOptionalCellCount(overrides.batteryCellCount, process.env.BATTERY_CELL_COUNT),
        defaultDeviceId,
        allowedDeviceIds: parseDeviceIds(
            overrides.allowedDeviceIds !== undefined
                ? overrides.allowedDeviceIds
                : process.env.ALLOWED_DEVICE_IDS,
            defaultDeviceId
        ),
        allowedOrigins,
        staleThresholdMs: parsePositiveInt(overrides.staleThresholdMs, process.env.STALE_THRESHOLD_MS, 3500),
        heartbeatStaleMs: parsePositiveInt(overrides.heartbeatStaleMs, process.env.HEARTBEAT_STALE_MS, 5000),
        telemetrySampleMs: parsePositiveInt(overrides.telemetrySampleMs, process.env.TELEMETRY_SAMPLE_MS, 5000),
        telemetryHistoryLimit: Number(overrides.telemetryHistoryLimit || 500),
        dbConnectTimeoutMs: parsePositiveInt(overrides.dbConnectTimeoutMs, process.env.DB_CONNECT_TIMEOUT_MS, 15000),
        dbReconnectIntervalMs: parsePositiveInt(
            overrides.dbReconnectIntervalMs,
            process.env.DB_RECONNECT_INTERVAL_MS,
            15000
        ),
        enableDbReconnect: overrides.enableDbReconnect !== undefined ? Boolean(overrides.enableDbReconnect) : nodeEnv !== 'test',
        requestTimeoutMs: Number(overrides.requestTimeoutMs || 15000),
        rateLimitWindowMs: Number(overrides.rateLimitWindowMs || 60000),
        rateLimitMax: Number(overrides.rateLimitMax || 180),
        operatorLoginWindowMs: parsePositiveInt(
            overrides.operatorLoginWindowMs,
            process.env.OPERATOR_LOGIN_WINDOW_MS,
            15 * 60 * 1000
        ),
        operatorLoginMaxAttempts: parsePositiveInt(
            overrides.operatorLoginMaxAttempts,
            process.env.OPERATOR_LOGIN_MAX_ATTEMPTS,
            10
        ),
        deviceWsBurstMax: parsePositiveInt(
            overrides.deviceWsBurstMax,
            process.env.DEVICE_WS_BURST_MAX,
            25
        ),
        deviceWsRatePerSec: parsePositiveInt(
            overrides.deviceWsRatePerSec,
            process.env.DEVICE_WS_RATE_PER_SEC,
            10
        ),
        deviceWsMaxInvalidPerWindow: parsePositiveInt(
            overrides.deviceWsMaxInvalidPerWindow,
            process.env.DEVICE_WS_MAX_INVALID_PER_WINDOW,
            6
        ),
        wsUpgradeMaxPerMin: parsePositiveInt(
            overrides.wsUpgradeMaxPerMin,
            process.env.WS_UPGRADE_MAX_PER_MIN,
            60
        ),
        wsAuthFailMaxPerMin: parsePositiveInt(
            overrides.wsAuthFailMaxPerMin,
            process.env.WS_AUTH_FAIL_MAX_PER_MIN,
            20
        )
    };
}

module.exports = {
    loadConfig,
    normalizeOrigin,
    normalizePrivateKey
};
