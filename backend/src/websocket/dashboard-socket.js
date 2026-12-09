'use strict';

const { Server } = require('socket.io');
const { normalizeOrigin } = require('../config/environment');
const { extractSocketCredential, verifyOperatorCredential } = require('../middleware/operator-auth');
const { createLogger } = require('../utils/logger');

const log = createLogger('dashboard-socket');

function cameraRoomName(deviceId) {
    return `camera:${deviceId}`;
}

function createDashboardSocket({ httpServer, config, telemetryService, cameraService = null, emitter }) {
    const io = new Server(httpServer, {
        path: '/socket.io',
        cors: {
            origin: (origin, callback) => {
                if (!origin) return callback(null, true);
                const clean = normalizeOrigin(origin);
                if (config.allowedOrigins.includes(clean)) {
                    return callback(null, true);
                }
                log.warn('Rejected Socket.IO connection from disallowed origin', { origin: clean });
                return callback(new Error('CORS: Origin not allowed'), false);
            },
            methods: ['GET', 'POST']
        },
        pingTimeout: 20000,
        pingInterval: 25000
    });

    io.use((socket, next) => {
        const cred = extractSocketCredential(socket);
        const result = verifyOperatorCredential(cred, config);
        if (!result.ok) {
            log.warn('Rejected unauthenticated dashboard Socket.IO handshake', {
                socketId: socket.id,
                code: result.code
            });
            return next(new Error(result.error));
        }
        socket.data.operatorAuth = result;
        return next();
    });

    const events = [
        'device:status',
        'telemetry:update',
        'telemetry:stale',
        'mission:update',
        'flight:completed',
        'alert:new',
        'alert:resolved',
        'medicine-request:updated',
        'delivery:updated'
    ];

    const handlers = new Map();
    for (const evt of events) {
        const fn = (payload) => io.emit(evt, payload);
        handlers.set(evt, fn);
        emitter.on(evt, fn);
    }

    const cameraStatusHandler = (payload) => io.emit('camera:status', payload);
    const cameraFrameHandler = (payload) => {
        if (!payload || !payload.deviceId || !payload.frame) return;
        const room = cameraRoomName(payload.deviceId);
        const roomSet = io.sockets && io.sockets.adapter && io.sockets.adapter.rooms
            ? io.sockets.adapter.rooms.get(room)
            : null;
        if (!roomSet || roomSet.size === 0) return;
        io.to(room).emit('camera:frame', {
            ...(payload.meta || {}),
            deviceId: payload.deviceId,
            frame: payload.frame
        });
    };
    handlers.set('camera:status', cameraStatusHandler);
    emitter.on('camera:status', cameraStatusHandler);
    handlers.set('camera:frame', cameraFrameHandler);
    emitter.on('camera:frame', cameraFrameHandler);

    function countActiveCameraViewers() {
        let total = 0;
        for (const s of io.sockets.sockets.values()) {
            if (s.data && s.data.subscribedCameraId) total += 1;
        }
        return total;
    }

    function countCameraViewersForDevice(deviceId) {
        let count = 0;
        for (const s of io.sockets.sockets.values()) {
            if (s.data && s.data.subscribedCameraId === deviceId) count += 1;
        }
        return count;
    }

    function unsubscribeSocketCamera(socket) {
        if (!cameraService || !socket.data || !socket.data.subscribedCameraId) return;
        const prevId = socket.data.subscribedCameraId;
        socket.data.subscribedCameraId = null;
        socket.leave(cameraRoomName(prevId));
        cameraService.setViewerCount(prevId, countCameraViewersForDevice(prevId));
    }

    function isSocketSessionExpired(socket) {
        const auth = socket && socket.data && socket.data.operatorAuth;
        if (!auth || auth.method !== 'session' || !auth.session || typeof auth.session.exp !== 'number') {
            return false;
        }
        return Date.now() > auth.session.exp;
    }

    function rejectIfSessionExpired(socket) {
        if (!isSocketSessionExpired(socket)) return false;
        socket.emit('auth_error', {
            code: 'OPERATOR_SESSION_EXPIRED',
            error: 'Unauthorized: operator session expired; please sign in again.'
        });
        unsubscribeSocketCamera(socket);
        socket.disconnect(true);
        return true;
    }

    io.on('connection', (socket) => {
        log.info('Dashboard client connected', { socketId: socket.id });

        const deviceStatus = telemetryService.getDeviceStatus(config.defaultDeviceId);
        if (deviceStatus) {
            socket.emit('device:status', deviceStatus);
        }
        const snap = telemetryService.getLatestSnapshot(config.defaultDeviceId);
        if (snap && snap.lastPacketAt !== null) {
            socket.emit('telemetry:update', snap);
        }

        socket.on('device:request_status', (reqPayload) => {
            if (rejectIfSessionExpired(socket)) return;
            const devId =
                reqPayload && typeof reqPayload.deviceId === 'string' && reqPayload.deviceId.trim()
                    ? reqPayload.deviceId.trim()
                    : config.defaultDeviceId;
            if (
                Array.isArray(config.allowedDeviceIds) &&
                config.allowedDeviceIds.length > 0 &&
                !config.allowedDeviceIds.includes(devId)
            ) {
                return;
            }
            const st = telemetryService.getDeviceStatus(devId);
            if (st) socket.emit('device:status', st);
            const s = telemetryService.getLatestSnapshot(devId);
            if (s && s.lastPacketAt !== null) socket.emit('telemetry:update', s);
        });

        // Telemetry-only safety lock: reject any browser command messages
        socket.on('command', (cmdPayload) => {
            if (rejectIfSessionExpired(socket)) return;
            const cmd = cmdPayload && typeof cmdPayload.command === 'string' ? cmdPayload.command : 'UNKNOWN';
            socket.emit('command:ack', {
                command: cmd,
                accepted: false,
                status: 'REJECTED',
                mode: 'telemetry_only',
                code: 'TELEMETRY_ONLY_LOCK',
                message: 'Flight commands are disabled: MEDICOPTER backend & ESP32 v1.0 are strictly telemetry-only.'
            });
        });

        socket.on('camera:request_list', () => {
            if (rejectIfSessionExpired(socket)) return;
            if (!cameraService) {
                socket.emit('camera:list', { cameraConfigured: false, cameras: [] });
                return;
            }
            socket.emit('camera:list', cameraService.getCameraList());
        });

        socket.on('camera:subscribe', (reqPayload) => {
            if (rejectIfSessionExpired(socket)) return;
            if (!cameraService) {
                socket.emit('camera:error', { code: 'CAMERA_UNAVAILABLE', error: 'Camera service is unavailable.' });
                return;
            }
            const deviceId =
                reqPayload && typeof reqPayload.deviceId === 'string' && reqPayload.deviceId.trim()
                    ? reqPayload.deviceId.trim()
                    : config.defaultDeviceId;

            if (!cameraService.hasCamera(deviceId)) {
                socket.emit('camera:error', {
                    code: 'CAMERA_NOT_FOUND',
                    deviceId,
                    error: `Camera '${deviceId}' is not registered or configured.`
                });
                return;
            }

            if (socket.data.subscribedCameraId === deviceId) {
                const st = cameraService.getCameraStatus(deviceId);
                if (st) socket.emit('camera:status', { cameraConfigured: cameraService.cameraConfigured, camera: st });
                const latest = cameraService.getLatestFrame(deviceId);
                if (latest) {
                    socket.emit('camera:frame', {
                        ...latest.meta,
                        deviceId,
                        frame: latest.frame
                    });
                }
                return;
            }

            const alreadySubscribedHere = Boolean(socket.data.subscribedCameraId);
            const activeTotal = countActiveCameraViewers() - (alreadySubscribedHere ? 1 : 0);
            if (activeTotal >= cameraService.maxViewers) {
                socket.emit('camera:error', {
                    code: 'VIEWER_CAPACITY_REACHED',
                    deviceId,
                    error: `Viewer limit reached (${cameraService.maxViewers} concurrent operator streams max).`
                });
                return;
            }

            unsubscribeSocketCamera(socket);
            socket.data.subscribedCameraId = deviceId;
            socket.join(cameraRoomName(deviceId));
            cameraService.setViewerCount(deviceId, countCameraViewersForDevice(deviceId));

            const status = cameraService.getCameraStatus(deviceId);
            if (status) {
                socket.emit('camera:status', {
                    cameraConfigured: cameraService.cameraConfigured,
                    camera: status
                });
            }
            const latest = cameraService.getLatestFrame(deviceId);
            if (latest) {
                socket.emit('camera:frame', {
                    ...latest.meta,
                    deviceId,
                    frame: latest.frame
                });
            }
        });

        socket.on('camera:unsubscribe', () => {
            unsubscribeSocketCamera(socket);
        });

        socket.on('disconnect', (reason) => {
            unsubscribeSocketCamera(socket);
            log.debug('Dashboard client disconnected', { socketId: socket.id, reason });
        });
    });

    async function closeAll() {
        for (const [evt, fn] of handlers.entries()) {
            emitter.off(evt, fn);
        }
        handlers.clear();
        await new Promise((resolve) => io.close(() => resolve()));
    }

    return {
        io,
        closeAll
    };
}

module.exports = {
    createDashboardSocket
};
