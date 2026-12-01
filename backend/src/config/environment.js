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

    const nodeEnv = String(overrides.nodeEnv || process.env.NODE_ENV || 'development').trim();

    return {
        nodeEnv,
        isProduction: nodeEnv === 'production',
        host: '0.0.0.0',
        port: parsedPort,
        mongodbUri,
        deviceToken,
        defaultDeviceId,
        allowedDeviceIds: parseDeviceIds(
            overrides.allowedDeviceIds !== undefined
                ? overrides.allowedDeviceIds
                : process.env.ALLOWED_DEVICE_IDS,
            defaultDeviceId
        ),
        allowedOrigins,
        staleThresholdMs: Number(overrides.staleThresholdMs || process.env.STALE_THRESHOLD_MS || 3500),
        heartbeatStaleMs: Number(overrides.heartbeatStaleMs || process.env.HEARTBEAT_STALE_MS || 5000),
        telemetrySampleMs: Number(overrides.telemetrySampleMs || process.env.TELEMETRY_SAMPLE_MS || 5000),
        telemetryHistoryLimit: Number(overrides.telemetryHistoryLimit || 500),
        dbConnectTimeoutMs: Number(overrides.dbConnectTimeoutMs || 5000),
        requestTimeoutMs: Number(overrides.requestTimeoutMs || 15000),
        rateLimitWindowMs: Number(overrides.rateLimitWindowMs || 60000),
        rateLimitMax: Number(overrides.rateLimitMax || 180)
    };
}

module.exports = {
    loadConfig,
    normalizeOrigin
};
