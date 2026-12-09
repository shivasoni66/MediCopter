'use strict';

const path = require('path');
const dotenv = require('dotenv');

dotenv.config({ path: path.resolve(__dirname, '../../.env') });

function normalizeOrigin(origin) {
    return String(origin || '').trim().replace(/\/+$/, '');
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

    const nodeEnv = String(overrides.nodeEnv || process.env.NODE_ENV || 'development').trim();
    const isProduction = nodeEnv === 'production';

    const patientJwtSecret = String(
        overrides.patientJwtSecret !== undefined
            ? overrides.patientJwtSecret
            : process.env.PATIENT_JWT_SECRET || ''
    ).trim();

    const patientJwtRefreshSecret = String(
        overrides.patientJwtRefreshSecret !== undefined
            ? overrides.patientJwtRefreshSecret
            : process.env.PATIENT_JWT_REFRESH_SECRET || ''
    ).trim();

    const patientJwtIssuer = String(
        overrides.patientJwtIssuer !== undefined
            ? overrides.patientJwtIssuer
            : process.env.PATIENT_JWT_ISSUER || 'medicopter-backend'
    ).trim() || 'medicopter-backend';

    const patientJwtAudience = String(
        overrides.patientJwtAudience !== undefined
            ? overrides.patientJwtAudience
            : process.env.PATIENT_JWT_AUDIENCE || 'medicopter-patient-app'
    ).trim() || 'medicopter-patient-app';

    const patientAccessTokenTtlSec = parsePositiveInt(
        overrides.patientAccessTokenTtlSec,
        process.env.PATIENT_ACCESS_TOKEN_TTL_SEC,
        900
    );

    const patientRefreshTokenTtlSec = parsePositiveInt(
        overrides.patientRefreshTokenTtlSec,
        process.env.PATIENT_REFRESH_TOKEN_TTL_SEC,
        30 * 24 * 60 * 60
    );

    const bcryptRounds = Math.min(
        14,
        Math.max(8, parsePositiveInt(overrides.bcryptRounds, process.env.BCRYPT_ROUNDS, nodeEnv === 'test' ? 8 : 10))
    );
    const passwordResetTtlSec = Math.min(
        3600,
        Math.max(300, parsePositiveInt(overrides.passwordResetTtlSec, process.env.PASSWORD_RESET_TTL_SEC, 900))
    );
    const patientLoginWindowMs = parsePositiveInt(
        overrides.patientLoginWindowMs,
        process.env.PATIENT_LOGIN_RATE_WINDOW_MS,
        15 * 60 * 1000
    );
    const patientLoginMaxAttempts = parsePositiveInt(
        overrides.patientLoginMaxAttempts,
        process.env.PATIENT_LOGIN_RATE_MAX,
        20
    );

    const emailProvider = String(
        overrides.emailProvider !== undefined ? overrides.emailProvider : process.env.EMAIL_PROVIDER || 'disabled'
    ).trim().toLowerCase();

    const emailFrom = String(
        overrides.emailFrom !== undefined ? overrides.emailFrom : process.env.EMAIL_FROM || ''
    ).trim();
    const emailApiKey = String(
        overrides.emailApiKey !== undefined ? overrides.emailApiKey : process.env.EMAIL_API_KEY || ''
    ).trim();
    const emailWebhookUrl = String(
        overrides.emailWebhookUrl !== undefined ? overrides.emailWebhookUrl : process.env.EMAIL_WEBHOOK_URL || ''
    ).trim();
    const emailWebhookToken = String(
        overrides.emailWebhookToken !== undefined ? overrides.emailWebhookToken : process.env.EMAIL_WEBHOOK_TOKEN || ''
    ).trim();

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

    return {
        nodeEnv,
        isProduction,
        host: '0.0.0.0',
        port: parsedPort,
        mongodbUri,
        deviceToken,
        operatorToken,
        operatorSessionSecret,
        patientJwtSecret,
        patientJwtRefreshSecret,
        patientJwtIssuer,
        patientJwtAudience,
        patientAccessTokenTtlSec,
        patientRefreshTokenTtlSec,
        bcryptRounds,
        passwordResetTtlSec,
        patientLoginWindowMs,
        patientLoginMaxAttempts,
        emailProvider,
        emailFrom,
        emailApiKey,
        emailWebhookUrl,
        emailWebhookToken,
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
    normalizeOrigin
};
