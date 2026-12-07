'use strict';

const { WebSocketServer } = require('ws');
const { authenticateDeviceRequest } = require('../middleware/device-auth');
const { createLogger } = require('../utils/logger');

const log = createLogger('device-ws');

const REASON_PHRASES = {
    401: 'Unauthorized',
    403: 'Forbidden',
    404: 'Not Found',
    503: 'Service Unavailable'
};

function rejectUpgrade(socket, statusCode, reason) {
    const phrase = REASON_PHRASES[statusCode] || 'Error';
    const body = JSON.stringify({ ok: false, error: reason });
    try {
        socket.write(
            `HTTP/1.1 ${statusCode} ${phrase}\r\n` +
            'Content-Type: application/json\r\n' +
            `Content-Length: ${Buffer.byteLength(body)}\r\n` +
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

    function sendJson(ws, payload) {
        if (ws && ws.readyState === 1) {
            try {
                ws.send(JSON.stringify(payload));
            } catch (_) { }
        }
    }

    wss.on('connection', async (ws, req, deviceId) => {
        ws.isAlive = true;
        ws.deviceId = deviceId;

        const prevSocket = activeSockets.get(deviceId);
        if (prevSocket && prevSocket !== ws) {
            log.warn('Replacing existing connection for device', { deviceId });
            try {
                prevSocket.terminate();
            } catch (_) { }
        }
        activeSockets.set(deviceId, ws);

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
                if (isBinary) {
                    sendJson(ws, { ack: { accepted: false, error: 'Binary frames are not supported; send JSON text frames.' } });
                    return;
                }
                const rawText = data.toString('utf8');
                let parsed;
                try {
                    parsed = JSON.parse(rawText);
                } catch (_) {
                    sendJson(ws, { ack: { accepted: false, error: 'Malformed JSON telemetry packet.' } });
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
                    return;
                }

                // Telemetry-only v1.0 safety gate
                if (parsed && typeof parsed === 'object' && (parsed.command !== undefined || parsed.type === 'command')) {
                    const cmdName = typeof parsed.command === 'string' ? parsed.command : 'UNKNOWN';
                    sendJson(ws, {
                        ack: {
                            command: cmdName,
                            accepted: false,
                            message: 'Command rejected: MEDICOPTER backend & ESP32 v1.0 are strictly telemetry-only.'
                        }
                    });
                    return;
                }

                const result = await telemetryService.ingestPacket(deviceId, parsed);
                if (!result.ok) {
                    log.warn('Rejected invalid telemetry packet', { deviceId, reason: result.error });
                    sendJson(ws, { ack: { accepted: false, error: result.error } });
                }
            }).catch((err) => {
                log.warn('Device message processing error', { deviceId, error: err.message });
            });
        });

        ws.on('close', (code) => {
            socketQueue = socketQueue.then(async () => {
                if (activeSockets.get(deviceId) === ws) {
                    activeSockets.delete(deviceId);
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
                if (activeSockets.get(deviceId) === ws) {
                    activeSockets.delete(deviceId);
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
        const auth = authenticateDeviceRequest(request, config);
        if (!auth.ok) {
            log.warn('Rejected unauthorized /device WebSocket upgrade', {
                statusCode: auth.statusCode,
                remoteAddr: socket.remoteAddress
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
        for (const ws of activeSockets.values()) {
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
    createDeviceWebSocketServer
};
