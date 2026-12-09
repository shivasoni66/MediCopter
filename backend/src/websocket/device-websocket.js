'use strict';

const { WebSocketServer } = require('ws');
const { authenticateDeviceRequest } = require('../middleware/device-auth');
const { createWsRateLimiter } = require('../utils/ws-rate-limiter');
const { createLogger } = require('../utils/logger');

const log = createLogger('device-ws');

const REASON_PHRASES = {
    401: 'Unauthorized',
    403: 'Forbidden',
    404: 'Not Found',
    429: 'Too Many Requests',
    503: 'Service Unavailable'
};

function rejectUpgrade(socket, statusCode, reason, extraHeaders = {}) {
    const phrase = REASON_PHRASES[statusCode] || 'Error';
    const body = JSON.stringify({
        ok: false,
        code: statusCode === 429 ? 'RATE_LIMITED' : statusCode === 403 ? 'FORBIDDEN' : statusCode === 401 ? 'UNAUTHORIZED' : 'WS_REJECTED',
        error: reason
    });
    const extraLines = Object.entries(extraHeaders)
        .map(([k, v]) => `${k}: ${v}\r\n`)
        .join('');
    try {
        socket.write(
            `HTTP/1.1 ${statusCode} ${phrase}\r\n` +
            'Content-Type: application/json\r\n' +
            `Content-Length: ${Buffer.byteLength(body)}\r\n` +
            extraLines +
            'Connection: close\r\n\r\n' +
            body
        );
    } catch (_) { }
    try {
        socket.destroy();
    } catch (_) { }
}

function createDeviceWebSocketServer({ config, telemetryService, alertService }) {
    const wss = new WebSocketServer({
        noServer: true,
        maxPayload: 16 * 1024
    });

    const activeSockets = new Map(); // deviceId -> WebSocket
    const connStates = new Map(); // WebSocket -> per-connection transient state (cleaned on close/error)
    const rateLimiter = createWsRateLimiter({
        burstMax: config.deviceWsBurstMax,
        refillPerSec: config.deviceWsRatePerSec,
        maxInvalidPerWindow: config.deviceWsMaxInvalidPerWindow,
        upgradeMaxPerWindow: config.wsUpgradeMaxPerMin,
        authFailMaxPerWindow: config.wsAuthFailMaxPerMin,
        trustProxy: 1
    });

    function cleanupConnection(ws, deviceId) {
        connStates.delete(ws);
        if (activeSockets.get(deviceId) === ws) {
            activeSockets.delete(deviceId);
            return true;
        }
        return false;
    }

    function sendJson(ws, payload) {
        if (ws && ws.readyState === 1) {
            try {
                ws.send(JSON.stringify(payload));
            } catch (_) { }
        }
    }

    function recordPolicyViolation(ws, deviceId, reasonCode, reasonMsg) {
        const invalidRes = rateLimiter.recordInvalid(deviceId);
        if (invalidRes.exceeded) {
            sendJson(ws, {
                ack: {
                    accepted: false,
                    code: 'WS_POLICY_VIOLATION',
                    error: `Closing device WebSocket (${reasonCode}): ${reasonMsg}`
                }
            });
            try {
                ws.close(1008, reasonMsg.slice(0, 120));
            } catch (_) { }
            return true;
        }
        return false;
    }

    wss.on('connection', async (ws, req, deviceId) => {
        ws.isAlive = true;
        ws.deviceId = deviceId;

        const prevSocket = activeSockets.get(deviceId);
        if (prevSocket && prevSocket !== ws) {
            log.warn('Replacing existing connection for device', { deviceId });
            cleanupConnection(prevSocket, deviceId);
            try {
                prevSocket.terminate();
            } catch (_) { }
        }
        activeSockets.set(deviceId, ws);
        connStates.set(ws, {
            deviceId,
            connectedAtMs: Date.now(),
            rateViolations: 0,
            closingForPolicy: false
        });

        log.info('ESP32 device connected on /device', {
            deviceId,
            remoteAddr: req.socket ? req.socket.remoteAddress : 'unknown'
        });

        // Register WS handlers synchronously before awaiting MongoDB alert initialization,
        // and serialize per-socket message handling so early frames never drop or race.
        let socketQueue = Promise.resolve(telemetryService.markDeviceConnected(deviceId)).catch((err) => {
            log.warn('Failed during device connect initialization', { deviceId, error: err.message });
        });

        ws.on('pong', () => {
            ws.isAlive = true;
        });

        ws.on('message', (data, isBinary) => {
            socketQueue = socketQueue.then(async () => {
                if (activeSockets.get(deviceId) !== ws) return;
                const state = connStates.get(ws);
                if (!state || state.closingForPolicy) return;

                const budget = rateLimiter.consumeMessage(deviceId);
                if (!budget.allowed) {
                    state.rateViolations += 1;
                    const overLimit = rateLimiter.recordInvalid(deviceId);
                    log.warn('Rate-limited /device telemetry message', {
                        deviceId,
                        retryAfterMs: budget.retryAfterMs,
                        violations: state.rateViolations
                    });
                    sendJson(ws, {
                        ack: {
                            accepted: false,
                            code: 'WS_RATE_LIMITED',
                            error: 'Telemetry message rate limit exceeded; slow down.',
                            retryAfterMs: budget.retryAfterMs
                        }
                    });
                    if (state.rateViolations >= 2 || overLimit.exceeded) {
                        state.closingForPolicy = true;
                        try {
                            ws.close(1008, 'Rate limit exceeded');
                        } catch (_) { }
                    }
                    return;
                }

                if (isBinary) {
                    sendJson(ws, { ack: { accepted: false, code: 'BINARY_NOT_SUPPORTED', error: 'Binary frames are not supported; send JSON text frames.' } });
                    if (recordPolicyViolation(ws, deviceId, 'BINARY_NOT_SUPPORTED', 'Too many unsupported binary frames')) {
                        state.closingForPolicy = true;
                    }
                    return;
                }
                const rawText = Buffer.isBuffer(data) ? data.toString('utf8') : String(data || '');
                let parsed;
                try {
                    parsed = JSON.parse(rawText);
                } catch (_) {
                    sendJson(ws, { ack: { accepted: false, code: 'INVALID_JSON', error: 'Malformed JSON telemetry packet.' } });
                    if (alertService) {
                        await alertService.raiseConditionAlert({
                            deviceId,
                            condKey: 'malformed_json',
                            level: 'warning',
                            title: 'Invalid Telemetry Packet',
                            message: `Received malformed non-JSON frame from ${deviceId}.`,
                            relatedHardware: 'ESP32 DevKit V1 Telemetry Bridge'
                        });
                    }
                    if (recordPolicyViolation(ws, deviceId, 'INVALID_JSON', 'Too many malformed JSON frames')) {
                        state.closingForPolicy = true;
                    }
                    return;
                }

                // Telemetry-only v1.0 safety gate
                if (parsed && typeof parsed === 'object' && (parsed.command !== undefined || parsed.type === 'command')) {
                    const cmdName = typeof parsed.command === 'string' ? parsed.command.slice(0, 32) : 'UNKNOWN';
                    log.warn('Blocked disallowed command message on /device WebSocket', { deviceId, cmdName });
                    sendJson(ws, {
                        ack: {
                            command: cmdName,
                            accepted: false,
                            code: 'TELEMETRY_ONLY_LOCK',
                            message: 'Command rejected: MEDICOPTER backend & ESP32 v1.0 are strictly telemetry-only.'
                        }
                    });
                    if (recordPolicyViolation(ws, deviceId, 'TELEMETRY_ONLY_LOCK', 'Command messages prohibited')) {
                        state.closingForPolicy = true;
                    }
                    return;
                }

                if (parsed && typeof parsed === 'object' && !Array.isArray(parsed) && parsed.type !== undefined) {
                    const msgType = typeof parsed.type === 'string' ? parsed.type.trim().toLowerCase() : '';
                    if (msgType !== 'telemetry') {
                        sendJson(ws, {
                            ack: {
                                accepted: false,
                                code: 'UNSUPPORTED_MESSAGE_TYPE',
                                error: `Unsupported /device message type '${msgType || typeof parsed.type}'.`
                            }
                        });
                        if (recordPolicyViolation(ws, deviceId, 'UNSUPPORTED_MESSAGE_TYPE', 'Too many unsupported message types')) {
                            state.closingForPolicy = true;
                        }
                        return;
                    }
                }

                const result = await telemetryService.ingestPacket(deviceId, parsed);
                if (!result.ok) {
                    log.warn('Rejected invalid telemetry packet', { deviceId, reason: result.error });
                    sendJson(ws, { ack: { accepted: false, code: 'INVALID_TELEMETRY', error: result.error } });
                    if (recordPolicyViolation(ws, deviceId, 'INVALID_TELEMETRY', 'Too many invalid telemetry packets')) {
                        state.closingForPolicy = true;
                    }
                }
            }).catch((err) => {
                log.warn('Device message processing error', { deviceId, error: err.message });
            });
        });

        ws.on('close', (code) => {
            socketQueue = socketQueue.then(async () => {
                if (cleanupConnection(ws, deviceId)) {
                    log.info('ESP32 device disconnected from /device', { deviceId, code });
                    await telemetryService.markDeviceDisconnected(deviceId, `WS closed (${code})`);
                }
            }).catch((err) => {
                log.warn('Device close cleanup error', { deviceId, error: err.message });
            });
        });

        ws.on('error', (err) => {
            log.warn('Device WebSocket error', { deviceId, error: err.message });
            socketQueue = socketQueue.then(async () => {
                if (cleanupConnection(ws, deviceId)) {
                    await telemetryService.markDeviceDisconnected(deviceId, `WS error: ${err.message}`);
                }
            }).catch((qErr) => {
                log.warn('Device error cleanup failed', { deviceId, error: qErr.message });
            });
        });

        await socketQueue;
    });

    const heartbeatTimer = setInterval(() => {
        for (const [deviceId, ws] of activeSockets.entries()) {
            if (ws.isAlive === false) {
                log.warn('Terminating unresponsive device WebSocket heartbeat', { deviceId });
                try {
                    ws.terminate();
                } catch (_) { }
                continue;
            }
            ws.isAlive = false;
            try {
                ws.ping();
            } catch (_) { }
        }
    }, 20000);
    if (heartbeatTimer.unref) heartbeatTimer.unref();

    function handleUpgrade(request, socket, head) {
        const upgCheck = rateLimiter.checkUpgrade(request);
        if (!upgCheck.allowed) {
            log.warn('Rate-limited /device WebSocket upgrade', {
                remoteAddr: upgCheck.ip,
                retryAfterSec: upgCheck.retryAfterSec
            });
            rejectUpgrade(socket, 429, upgCheck.reason, { 'Retry-After': upgCheck.retryAfterSec });
            return;
        }
        const auth = authenticateDeviceRequest(request, config);
        if (!auth.ok) {
            if (auth.statusCode === 401 || auth.statusCode === 403) {
                rateLimiter.recordAuthFailure(request);
            }
            log.warn('Rejected unauthorized /device WebSocket upgrade', {
                statusCode: auth.statusCode,
                remoteAddr: upgCheck.ip
            });
            rejectUpgrade(socket, auth.statusCode, auth.reason);
            return;
        }
        wss.handleUpgrade(request, socket, head, (ws) => {
            wss.emit('connection', ws, request, auth.deviceId);
        });
    }

    async function closeAll() {
        clearInterval(heartbeatTimer);
        rateLimiter.destroy();
        for (const ws of activeSockets.values()) {
            connStates.delete(ws);
            try {
                ws.close(1001, 'Server shutting down');
            } catch (_) { }
        }
        activeSockets.clear();
        connStates.clear();
        await new Promise((resolve) => wss.close(resolve));
    }

    return {
        wss,
        handleUpgrade,
        closeAll,
        getConnectedCount: () => activeSockets.size,
        getConnectionStateCount: () => connStates.size
    };
}

module.exports = {
    createDeviceWebSocketServer
};
