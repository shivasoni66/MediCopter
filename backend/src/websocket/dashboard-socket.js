'use strict';

const { Server } = require('socket.io');
const { normalizeOrigin } = require('../config/environment');
const { extractSocketCredential, verifyOperatorCredential } = require('../middleware/operator-auth');
const { createLogger } = require('../utils/logger');

const log = createLogger('dashboard-socket');

function createDashboardSocket({ httpServer, config, telemetryService, emitter }) {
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
        'alert:resolved'
    ];

    const handlers = new Map();
    for (const evt of events) {
        const fn = (payload) => io.emit(evt, payload);
        handlers.set(evt, fn);
        emitter.on(evt, fn);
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
            const devId =
                reqPayload && typeof reqPayload.deviceId === 'string' && reqPayload.deviceId.trim()
                    ? reqPayload.deviceId.trim()
                    : config.defaultDeviceId;
            const st = telemetryService.getDeviceStatus(devId);
            if (st) socket.emit('device:status', st);
            const s = telemetryService.getLatestSnapshot(devId);
            if (s && s.lastPacketAt !== null) socket.emit('telemetry:update', s);
        });

        // Telemetry-only safety lock: reject any browser command messages
        socket.on('command', (cmdPayload) => {
            const cmd = cmdPayload && typeof cmdPayload.command === 'string' ? cmdPayload.command : 'UNKNOWN';
            socket.emit('command:ack', {
                command: cmd,
                accepted: false,
                message: 'Flight commands are disabled: MEDICOPTER backend & ESP32 v1.0 are strictly telemetry-only.'
            });
        });

        socket.on('disconnect', (reason) => {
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
