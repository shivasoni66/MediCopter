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

    return {
        nodeEnv,
        isProduction: nodeEnv === 'production',
        host: '0.0.0.0',
        port: parsedPort,
        mongodbUri,
        deviceToken,
        operatorToken,
        operatorSessionSecret,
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
        rateLimitMax: Number(overrides.rateLimitMax || 180)
    };
}

module.exports = {
    loadConfig,
    normalizeOrigin
};
