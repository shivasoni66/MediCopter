'use strict';

const http = require('http');
const { EventEmitter } = require('events');
const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');

const { loadConfig, normalizeOrigin } = require('./src/config/environment');
const { createDatabaseManager } = require('./src/config/database');
const { createAlertService } = require('./src/services/alert.service');
const { createFlightService } = require('./src/services/flight.service');
const { createTelemetryService } = require('./src/services/telemetry.service');
const { createDeviceWebSocketServer } = require('./src/websocket/device-websocket');
const { createDashboardSocket } = require('./src/websocket/dashboard-socket');
const { createTelemetryController } = require('./src/controllers/telemetry.controller');
const { createMissionController } = require('./src/controllers/mission.controller');
const { createFlightController } = require('./src/controllers/flight.controller');
const { createAlertController } = require('./src/controllers/alert.controller');
const { createHealthRoutes } = require('./src/routes/health.routes');
const { createAuthRoutes } = require('./src/routes/auth.routes');
const { createTelemetryRoutes } = require('./src/routes/telemetry.routes');
const { createMissionsRoutes } = require('./src/routes/missions.routes');
const { createFlightsRoutes } = require('./src/routes/flights.routes');
const { createAlertsRoutes } = require('./src/routes/alerts.routes');
const { createRequireOperatorAuth } = require('./src/middleware/operator-auth');
const { requireDatabase, notFoundHandler, errorHandler } = require('./src/middleware/error-handler');
const { createLogger } = require('./src/utils/logger');

const log = createLogger('server');

function createBackendApp(configOverrides = {}) {
    const config = loadConfig(configOverrides);
    const emitter = new EventEmitter();
    emitter.setMaxListeners(50);

    const dbManager = createDatabaseManager(config);

    const alertService = createAlertService({
        dbManager,
        onAlertNew: (alert) => emitter.emit('alert:new', { alert }),
        onAlertResolved: (alert) => emitter.emit('alert:resolved', { alert })
    });

    const flightService = createFlightService({
        dbManager,
        alertService,
        onFlightCompleted: (flight) => emitter.emit('flight:completed', { flight })
    });

    const telemetryService = createTelemetryService({
        config,
        dbManager,
        alertService,
        flightService,
        emitter
    });

    const app = express();
    app.disable('x-powered-by');
    app.set('trust proxy', 1);

    app.use(
        helmet({
            crossOriginResourcePolicy: { policy: 'cross-origin' }
        })
    );

    app.use(
        cors({
            origin: (origin, callback) => {
                if (!origin) return callback(null, true);
                const clean = normalizeOrigin(origin);
                if (config.allowedOrigins.includes(clean)) {
                    return callback(null, true);
                }
                return callback(new Error(`CORS: Origin '${clean}' not allowed`));
            },
            methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
            allowedHeaders: ['Content-Type', 'Authorization', 'X-Requested-With', 'x-operator-token'],
            maxAge: 600
        })
    );

    app.use(express.json({ limit: '64kb' }));

    const apiLimiter = rateLimit({
        windowMs: config.rateLimitWindowMs,
        max: config.rateLimitMax,
        standardHeaders: true,
        legacyHeaders: false,
        skip: (req) => req.path === '/health',
        message: { ok: false, error: 'Too many requests; slow down.', code: 'RATE_LIMITED' }
    });
    app.use('/api', apiLimiter);

    const requireDb = requireDatabase(dbManager);
    const requireOperatorAuth = createRequireOperatorAuth(config);
    const telemetryController = createTelemetryController({ config, telemetryService });
    const missionController = createMissionController({ config, emitter });
    const flightController = createFlightController({ flightService });
    const alertController = createAlertController({ alertService });

    app.get('/', (req, res) => {
        res.status(200).json({
            ok: true,
            service: 'medicopter-backend',
            version: '1.0.0',
            health: '/health',
            apiHealth: '/api/health',
            readiness: '/health/ready',
            authStatus: '/api/auth/status',
            deviceWebSocket: '/device',
            dashboardSocketIo: '/socket.io'
        });
    });

    app.use('/', createHealthRoutes({ dbManager, telemetryService }));
    app.use('/api/auth', createAuthRoutes({ config }));
    app.use('/api', createTelemetryRoutes({ telemetryController, requireOperatorAuth }));
    app.use('/api/missions', createMissionsRoutes({ missionController, requireDb, requireOperatorAuth }));
    app.use('/api/flights', createFlightsRoutes({ flightController, requireDb, requireOperatorAuth }));
    app.use('/api/alerts', createAlertsRoutes({ alertController, requireDb, requireOperatorAuth }));

    // Telemetry-only safety policy: block command submission routes explicitly
    app.post('/api/commands', (_req, res) => {
        res.status(403).json({
            ok: false,
            accepted: false,
            code: 'TELEMETRY_ONLY_LOCK',
            error: 'Flight command forwarding is disabled: MEDICOPTER backend & ESP32 bridge v1.0 are strictly telemetry-only.'
        });
    });

    app.use(notFoundHandler);
    app.use(errorHandler);

    const httpServer = http.createServer(app);
    httpServer.requestTimeout = config.requestTimeoutMs;
    httpServer.headersTimeout = config.requestTimeoutMs + 5000;
    httpServer.keepAliveTimeout = 65000;

    const deviceWs = createDeviceWebSocketServer({ config, telemetryService, alertService });

    httpServer.on('upgrade', (request, socket, head) => {
        let pathname = '/';
        try {
            pathname = new URL(request.url || '/', 'http://localhost').pathname;
        } catch (_) {
            socket.destroy();
            return;
        }
        if (pathname === '/device') {
            deviceWs.handleUpgrade(request, socket, head);
        }
    });

    const dashboardSocket = createDashboardSocket({
        httpServer,
        config,
        telemetryService,
        emitter
    });

    const staleIntervalMs = Math.min(1000, Math.max(100, Math.floor(config.staleThresholdMs / 3)));
    let staleCheckInFlight = false;
    let isStopping = false;

    const staleTimer = setInterval(() => {
        if (staleCheckInFlight || isStopping) return;
        staleCheckInFlight = true;
        telemetryService.checkStaleAll()
            .catch((err) => {
                log.warn('Stale check error', { error: err.message });
            })
            .finally(() => {
                staleCheckInFlight = false;
            });
    }, staleIntervalMs);
    if (staleTimer.unref) staleTimer.unref();

    const onRuntimeServerError = (err) => {
        log.error('HTTP server runtime error', { error: err.message, code: err.code });
    };

    async function start() {
        await dbManager.connect();
        await new Promise((resolve, reject) => {
            const onError = (err) => {
                httpServer.off('listening', onListen);
                reject(err);
            };
            const onListen = () => {
                httpServer.off('error', onError);
                resolve();
            };
            httpServer.once('error', onError);
            httpServer.once('listening', onListen);
            httpServer.listen(config.port, config.host);
        });

        httpServer.off('error', onRuntimeServerError);
        httpServer.on('error', onRuntimeServerError);

        const addr = httpServer.address();
        const boundPort = addr && typeof addr === 'object' ? addr.port : config.port;
        log.info('MEDICOPTER backend listening', {
            host: config.host,
            port: boundPort,
            nodeEnv: config.nodeEnv,
            allowedOrigins: config.allowedOrigins,
            dbStatus: dbManager.getStatus().status
        });
        return { port: boundPort, address: addr };
    }

    async function stop() {
        if (isStopping) return;
        isStopping = true;
        clearInterval(staleTimer);
        httpServer.off('error', onRuntimeServerError);
        if (apiLimiter && apiLimiter.store && typeof apiLimiter.store.shutdown === 'function') {
            try {
                apiLimiter.store.shutdown();
            } catch (_) {}
        }
        await deviceWs.closeAll();
        await dashboardSocket.closeAll();
        await new Promise((resolve) => {
            if (!httpServer.listening) return resolve();
            httpServer.close(() => resolve());
        });
        await dbManager.disconnect();
        log.info('MEDICOPTER backend stopped cleanly');
    }

    return {
        app,
        httpServer,
        config,
        emitter,
        dbManager,
        telemetryService,
        alertService,
        flightService,
        deviceWs,
        dashboardSocket,
        start,
        stop
    };
}

if (require.main === module) {
    const instance = createBackendApp();

    const shutdown = async (signal) => {
        log.info(`Received ${signal}; shutting down gracefully...`);
        const forceExitTimer = setTimeout(() => {
            log.error('Forced exit after shutdown timeout');
            process.exit(1);
        }, 10000);
        if (forceExitTimer.unref) forceExitTimer.unref();
        try {
            await instance.stop();
            process.exit(0);
        } catch (err) {
            log.error('Error during shutdown', { error: err.message });
            process.exit(1);
        }
    };

    process.on('SIGTERM', () => shutdown('SIGTERM'));
    process.on('SIGINT', () => shutdown('SIGINT'));

    instance.start().catch((err) => {
        log.error('Failed to start MEDICOPTER backend', { error: err.message });
        process.exit(1);
    });
}

module.exports = {
    createBackendApp
};
