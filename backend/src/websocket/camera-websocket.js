'use strict';

const { WebSocketServer } = require('ws');
const { authenticateCameraRequest } = require('../middleware/camera-auth');
const { createWsRateLimiter } = require('../utils/ws-rate-limiter');
const { createLogger } = require('../utils/logger');

const log = createLogger('camera-ws');

const REASON_PHRASES = {
    401: 'Unauthorized',
    403: 'Forbidden',
    404: 'Not Found',
    429: 'Too Many Requests',
    503: 'Service Unavailable'
};

function rejectCameraUpgrade(socket, statusCode, reason, extraHeaders = {}) {
    const phrase = REASON_PHRASES[statusCode] || 'Error';
    const body = JSON.stringify({ ok: false, error: reason });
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

function createCameraWebSocketServer({ config, cameraService, emitter = null }) {
    const maxPayload = Math.max(8192, Number(config.cameraMaxFrameBytes || 65536) + 4096);
    const wss = new WebSocketServer({
        noServer: true,
        maxPayload
    });

    const activeSockets = new Map(); // deviceId -> WebSocket
    const rateLimiter = createWsRateLimiter({
        burstMax: 20,
        refillPerSec: 6,
        maxInvalidPerWindow: 12,
        upgradeMaxPerWindow: config.wsUpgradeMaxPerMin,
        authFailMaxPerWindow: config.wsAuthFailMaxPerMin,
        trustProxy: 1
    });

    function sendJson(ws, payload) {
        if (ws && ws.readyState === 1) {
            try {
                ws.send(JSON.stringify(payload));
            } catch (_) { }
        }
    }

    function sendStreamControl(deviceId, action, opts = {}) {
        const ws = activeSockets.get(deviceId);
        if (!ws || ws.readyState !== 1) return false;
        if (action === 'START_STREAM') {
            sendJson(ws, {
                type: 'START_STREAM',
                deviceId,
                maxFps: opts.maxFps || config.cameraMaxFps,
                maxFrameBytes: opts.maxFrameBytes || config.cameraMaxFrameBytes
            });
            return true;
        }
        if (action === 'STOP_STREAM') {
            sendJson(ws, {
                type: 'STOP_STREAM',
                deviceId
            });
            return true;
        }
        return false;
    }

    const onStreamControl = (evt) => {
        if (!evt || !evt.deviceId || !evt.action) return;
        sendStreamControl(evt.deviceId, evt.action, evt);
    };
    if (emitter && typeof emitter.on === 'function') {
        emitter.on('camera:stream_control', onStreamControl);
    }

    wss.on('connection', (ws, _req, deviceId) => {
        ws.isAlive = true;
        ws.deviceId = deviceId;

        const prevSocket = activeSockets.get(deviceId);
        if (prevSocket && prevSocket !== ws) {
            log.warn('Replacing existing camera connection', { deviceId });
            try {
                prevSocket.terminate();
            } catch (_) { }
        }
        activeSockets.set(deviceId, ws);
        const camStatus = cameraService.markCameraConnected(deviceId);
        const streamActive = Boolean(camStatus && camStatus.viewerCount > 0);

        log.info('Camera client connected on /camera', { deviceId, streamActive });
        sendJson(ws, {
            ok: true,
            event: 'camera:connected',
            deviceId,
            maxFrameBytes: config.cameraMaxFrameBytes,
            maxFps: config.cameraMaxFps,
            streamActive
        });
        if (streamActive) {
            sendStreamControl(deviceId, 'START_STREAM');
        }

        ws.on('pong', () => {
            ws.isAlive = true;
            const rec = cameraService.getCameraStatus(deviceId);
            if (rec && rec.connected) {
                // WS pong confirms transport link is still reachable.
                cameraService.ingestControlMessage(deviceId, { type: 'heartbeat' });
            }
        });

        ws.on('message', (data, isBinary) => {
            ws.isAlive = true;
            if (activeSockets.get(deviceId) !== ws) return;

            if (isBinary) {
                const res = cameraService.ingestFrame(deviceId, data);
                if (!res.ok) {
                    sendJson(ws, { ok: false, code: res.code, error: res.error });
                    if (rateLimiter.recordInvalid(deviceId).exceeded) {
                        try {
                            ws.close(1008, 'Too many invalid camera frames');
                        } catch (_) { }
                    }
                }
                return;
            }

            const ctrlBudget = rateLimiter.consumeMessage(deviceId);
            if (!ctrlBudget.allowed) {
                sendJson(ws, {
                    ok: false,
                    code: 'WS_RATE_LIMITED',
                    error: 'Camera control message rate limit exceeded.'
                });
                if (rateLimiter.recordInvalid(deviceId).exceeded) {
                    try {
                        ws.close(1008, 'Rate limit exceeded');
                    } catch (_) { }
                }
                return;
            }

            let parsed;
            try {
                parsed = JSON.parse(data.toString('utf8'));
            } catch (_) {
                sendJson(ws, { ok: false, code: 'INVALID_JSON', error: 'Malformed JSON camera control frame.' });
                if (rateLimiter.recordInvalid(deviceId).exceeded) {
                    try {
                        ws.close(1008, 'Too many malformed control frames');
                    } catch (_) { }
                }
                return;
            }

            if (parsed && (parsed.command !== undefined || parsed.type === 'command')) {
                sendJson(ws, {
                    ok: false,
                    code: 'COMMANDS_NOT_ALLOWED',
                    error: 'Camera relay does not process drone flight or servo commands.'
                });
                if (rateLimiter.recordInvalid(deviceId).exceeded) {
                    try {
                        ws.close(1008, 'Command messages prohibited');
                    } catch (_) { }
                }
                return;
            }

            const ctrlRes = cameraService.ingestControlMessage(deviceId, parsed);
            if (!ctrlRes.ok) {
                sendJson(ws, { ok: false, code: ctrlRes.code, error: ctrlRes.error });
            }
        });

        ws.on('close', (code) => {
            if (activeSockets.get(deviceId) === ws) {
                activeSockets.delete(deviceId);
                log.info('Camera client disconnected from /camera', { deviceId, code });
                cameraService.markCameraDisconnected(deviceId, `WS closed (${code})`);
            }
        });

        ws.on('error', (err) => {
            log.warn('Camera WebSocket error', { deviceId, error: err && err.message ? err.message : 'WS error' });
            if (activeSockets.get(deviceId) === ws) {
                activeSockets.delete(deviceId);
                cameraService.markCameraDisconnected(deviceId, 'WS error');
            }
        });
    });

    const heartbeatMs = Math.max(3000, Number(config.cameraHeartbeatTimeoutMs || 20000));
    const heartbeatTimer = setInterval(() => {
        for (const [deviceId, ws] of activeSockets.entries()) {
            if (ws.isAlive === false) {
                log.warn('Terminating unresponsive camera WebSocket heartbeat', { deviceId });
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
    }, heartbeatMs);
    if (heartbeatTimer.unref) heartbeatTimer.unref();

    function handleUpgrade(request, socket, head) {
        const upgCheck = rateLimiter.checkUpgrade(request);
        if (!upgCheck.allowed) {
            log.warn('Rate-limited /camera WebSocket upgrade', {
                remoteAddr: upgCheck.ip,
                retryAfterSec: upgCheck.retryAfterSec
            });
            rejectCameraUpgrade(socket, 429, upgCheck.reason, { 'Retry-After': upgCheck.retryAfterSec });
            return;
        }
        const auth = authenticateCameraRequest(request, config);
        if (!auth.ok) {
            if (auth.statusCode === 401 || auth.statusCode === 403) {
                rateLimiter.recordAuthFailure(request);
            }
            log.warn('Rejected unauthorized /camera WebSocket upgrade', {
                statusCode: auth.statusCode
            });
            rejectCameraUpgrade(socket, auth.statusCode, auth.reason);
            return;
        }
        wss.handleUpgrade(request, socket, head, (ws) => {
            wss.emit('connection', ws, request, auth.deviceId);
        });
    }

    async function closeAll() {
        if (emitter && typeof emitter.off === 'function') {
            emitter.off('camera:stream_control', onStreamControl);
        }
        clearInterval(heartbeatTimer);
        rateLimiter.destroy();
        for (const [deviceId, ws] of activeSockets.entries()) {
            cameraService.markCameraDisconnected(deviceId, 'Server shutting down');
            try {
                ws.close(1001, 'Server shutting down');
            } catch (_) { }
        }
        activeSockets.clear();
        await new Promise((resolve) => wss.close(resolve));
    }

    return {
        wss,
        handleUpgrade,
        closeAll,
        getConnectedCount: () => activeSockets.size
    };
}

module.exports = {
    createCameraWebSocketServer
};
