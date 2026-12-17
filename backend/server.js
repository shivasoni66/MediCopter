'use strict';

const http = require('http');
const { EventEmitter } = require('events');
const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');

const { loadConfig, normalizeOrigin } = require('./src/config/environment');
const { createDatabaseManager } = require('./src/config/database');
const { createEmailProvider } = require('./src/services/email-provider.service');
const { createPatientAuthService } = require('./src/services/patient-auth.service');
const { createPatientNotificationService } = require('./src/services/patient-notification.service');
const { createAlertService } = require('./src/services/alert.service');
const { createFlightService } = require('./src/services/flight.service');
const { createTelemetryService } = require('./src/services/telemetry.service');
const { createDeliveryService } = require('./src/services/delivery.service');
const { createMedicineRequestService } = require('./src/services/medicine-request.service');
const { createCameraService } = require('./src/services/camera.service');
const { createDeviceWebSocketServer } = require('./src/websocket/device-websocket');
const { createCameraWebSocketServer } = require('./src/websocket/camera-websocket');
const { createDashboardSocket } = require('./src/websocket/dashboard-socket');
const { createPatientSocket } = require('./src/websocket/patient-socket');
const { createTelemetryController } = require('./src/controllers/telemetry.controller');
const { createMissionController } = require('./src/controllers/mission.controller');
const { createFlightController } = require('./src/controllers/flight.controller');
const { createAlertController } = require('./src/controllers/alert.controller');
const { createPatientAuthController } = require('./src/controllers/patient-auth.controller');
const { createPatientNotificationController } = require('./src/controllers/patient-notification.controller');
const { createPatientDeliveryController } = require('./src/controllers/patient-delivery.controller');
const { createOperatorDeliveryController } = require('./src/controllers/operator-delivery.controller');
const { createPatientMedicineRequestController } = require('./src/controllers/patient-medicine-request.controller');
const { createOperatorMedicineRequestController } = require('./src/controllers/operator-medicine-request.controller');
const { createCameraController } = require('./src/controllers/camera.controller');
const { createHealthRoutes } = require('./src/routes/health.routes');
const { createAuthRoutes } = require('./src/routes/auth.routes');
const { createPatientAuthRoutes } = require('./src/routes/patient-auth.routes');
const { createPatientNotificationsRoutes } = require('./src/routes/patient-notifications.routes');
const { createPatientDeliveriesRoutes } = require('./src/routes/patient-deliveries.routes');
const { createOperatorDeliveriesRoutes } = require('./src/routes/operator-deliveries.routes');
const { createPatientMedicineRequestsRoutes } = require('./src/routes/patient-medicine-requests.routes');
const { createOperatorMedicineRequestsRoutes } = require('./src/routes/operator-medicine-requests.routes');
const { createCamerasRoutes } = require('./src/routes/cameras.routes');
const { createTelemetryRoutes } = require('./src/routes/telemetry.routes');
const { createMissionsRoutes } = require('./src/routes/missions.routes');
const { createFlightsRoutes } = require('./src/routes/flights.routes');
const { createAlertsRoutes } = require('./src/routes/alerts.routes');
const { createRequireOperatorAuth } = require('./src/middleware/operator-auth');
const { createRequirePatientAuth } = require('./src/middleware/patient-auth');
const { requireDatabase, notFoundHandler, errorHandler } = require('./src/middleware/error-handler');
const { createLogger } = require('./src/utils/logger');

const log = createLogger('server');

function createBackendApp(configOverrides = {}, deps = {}) {
    const config = loadConfig(configOverrides);
    const emitter = new EventEmitter();
    emitter.setMaxListeners(50);

    const dbManager = createDatabaseManager(config);
    const emailProvider = createEmailProvider(config, {
        override: deps.emailProvider || null
    });
    const patientNotificationService = createPatientNotificationService({ emitter, dbManager });

    let patientSocketRef = null;
    const patientAuthService = createPatientAuthService({
        config,
        dbManager,
        emailProvider,
        onSessionRevoked: ({ patientId, sessionId }) => {
            if (patientSocketRef && typeof patientSocketRef.disconnectRevokedSession === 'function') {
                patientSocketRef.disconnectRevokedSession({ patientId, sessionId });
            }
        }
    });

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

    const deliveryService = createDeliveryService({
        config,
        telemetryService,
        emitter,
        patientNotificationService
    });

    const medicineRequestService = createMedicineRequestService({
        emitter,
        patientNotificationService
    });
    const cameraService = createCameraService({ config, emitter });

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

    function createJsonRateLimiter({ windowMs, max, error, skipSuccessfulRequests = false, skip }) {
        return rateLimit({
            windowMs,
            max,
            standardHeaders: true,
            legacyHeaders: false,
            skipSuccessfulRequests,
            skip,
            handler: (_req, res) => {
                return res.status(429).json({
                    ok: false,
                    code: 'RATE_LIMITED',
                    error
                });
            }
        });
    }

    const apiLimiter = createJsonRateLimiter({
        windowMs: config.rateLimitWindowMs,
        max: config.rateLimitMax,
        skip: (req) => req.path === '/health' || req.path === '/health/ready',
        error: 'Too many requests; slow down.'
    });
    app.use('/api', apiLimiter);

    const requireDb = requireDatabase(dbManager);
    const requireOperatorAuth = createRequireOperatorAuth(config);
    const requirePatientAuth = createRequirePatientAuth({ config, patientAuthService });
    const telemetryController = createTelemetryController({ config, telemetryService });
    const missionController = createMissionController({ config, emitter, flightService });
    const flightController = createFlightController({ flightService });
    const alertController = createAlertController({ alertService });
    const patientAuthController = createPatientAuthController({ patientAuthService });
    const patientNotificationController = createPatientNotificationController({ patientNotificationService });
    const patientDeliveryController = createPatientDeliveryController({ deliveryService });
    const operatorDeliveryController = createOperatorDeliveryController({ deliveryService });
    const patientMedicineRequestController = createPatientMedicineRequestController({ medicineRequestService });
    const operatorMedicineRequestController = createOperatorMedicineRequestController({ medicineRequestService });
    const cameraController = createCameraController({ cameraService });

    const operatorLoginLimiter = createJsonRateLimiter({
        windowMs: config.operatorLoginWindowMs,
        max: config.operatorLoginMaxAttempts,
        skipSuccessfulRequests: true,
        error: 'Too many failed operator sign-in attempts; please wait before trying again.'
    });

    const authStatusLimiter = createJsonRateLimiter({
        windowMs: config.rateLimitWindowMs,
        max: Math.min(config.rateLimitMax, 30),
        error: 'Too many authentication status checks; slow down.'
    });

    const patientAuthLimiter = createJsonRateLimiter({
        windowMs: config.rateLimitWindowMs,
        max: Math.min(config.rateLimitMax, 60),
        error: 'Too many patient authentication attempts; slow down.'
    });

    const patientLoginLimiter = createJsonRateLimiter({
        windowMs: config.patientLoginWindowMs,
        max: config.patientLoginMaxAttempts,
        error: 'Too many sign-in attempts from this network; please wait before trying again.'
    });

    const patientRegisterLimiter = createJsonRateLimiter({
        windowMs: config.rateLimitWindowMs,
        max: Math.min(config.rateLimitMax, 25),
        error: 'Too many registration requests; please wait briefly before trying again.'
    });

    const forgotPasswordLimiter = createJsonRateLimiter({
        windowMs: config.patientLoginWindowMs,
        max: 15,
        error: 'Too many password reset requests; please wait before trying again.'
    });

    const patientRefreshLimiter = createJsonRateLimiter({
        windowMs: config.rateLimitWindowMs,
        max: Math.min(config.rateLimitMax, 45),
        error: 'Too many token refresh requests; slow down.'
    });

    const patientRequestSubmitLimiter = createJsonRateLimiter({
        windowMs: config.rateLimitWindowMs,
        max: Math.min(config.rateLimitMax, 30),
        error: 'Too many medicine requests submitted; please wait briefly before trying again.'
    });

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
            cameraWebSocket: '/camera',
            dashboardSocketIo: '/socket.io'
        });
    });

    app.use('/', createHealthRoutes({ dbManager, telemetryService }));
    app.use('/api/auth/login', operatorLoginLimiter);
    app.use('/api/auth/status', authStatusLimiter);
    app.use('/api/auth', createAuthRoutes({ config }));
    app.use('/api/patient/auth', patientAuthLimiter, createPatientAuthRoutes({
        patientAuthController,
        requireDb,
        requirePatientAuth,
        loginLimiter: patientLoginLimiter,
        registerLimiter: patientRegisterLimiter,
        forgotPasswordLimiter,
        refreshLimiter: patientRefreshLimiter
    }));
    app.use('/api/patient/notifications', createPatientNotificationsRoutes({
        patientNotificationController,
        requireDb,
        requirePatientAuth
    }));
    app.use('/api/patient/deliveries', createPatientDeliveriesRoutes({ patientDeliveryController, requireDb, requirePatientAuth }));
    app.use('/api/patient/medicine-requests', createPatientMedicineRequestsRoutes({
        patientMedicineRequestController,
        requireDb,
        requirePatientAuth,
        submitLimiter: patientRequestSubmitLimiter
    }));
    app.use('/api/deliveries', createOperatorDeliveriesRoutes({ operatorDeliveryController, requireDb, requireOperatorAuth }));
    app.use('/api/medicine-requests', createOperatorMedicineRequestsRoutes({
        operatorMedicineRequestController,
        requireDb,
        requireOperatorAuth
    }));
    app.use('/api/cameras', createCamerasRoutes({
        cameraController,
        requireOperatorAuth
    }));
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
    const cameraWs = createCameraWebSocketServer({ config, cameraService, emitter });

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
        } else if (pathname === '/camera') {
            cameraWs.handleUpgrade(request, socket, head);
        }
    });

    const dashboardSocket = createDashboardSocket({
        httpServer,
        config,
        telemetryService,
        cameraService,
        emitter
    });

    const patientSocket = createPatientSocket({
        io: dashboardSocket.io,
        config,
        dbManager,
        patientAuthService,
        deliveryService,
        telemetryService,
        emitter
    });
    patientSocketRef = patientSocket;

    const staleIntervalMs = Math.min(
        1000,
        Math.max(100, Math.floor(Math.min(config.staleThresholdMs, config.cameraStaleThresholdMs) / 3))
    );
    const staleTimer = setInterval(() => {
        telemetryService.checkStaleAll().catch((err) => {
            log.warn('Stale check error', { error: err.message });
        });
        cameraService.checkStaleAll();
    }, staleIntervalMs);
    if (staleTimer.unref) staleTimer.unref();

    let isStopping = false;

    async function start() {
        await dbManager.connect();
        if (typeof flightService.restoreActiveMissionSessions === 'function') {
            await flightService.restoreActiveMissionSessions();
        }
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

        httpServer.on('error', (err) => {
            log.error('HTTP server runtime error', { error: err.message, code: err.code });
        });

        const addr = httpServer.address();
        const boundPort = addr && typeof addr === 'object' ? addr.port : config.port;
        log.info('MEDICOPTER backend listening', {
            host: config.host,
            port: boundPort,
            nodeEnv: config.nodeEnv,
            allowedOrigins: config.allowedOrigins,
            dbStatus: dbManager.getStatus().status,
            patientAuthConfigured: patientAuthService.isConfigured()
        });
        if (!patientAuthService.isConfigured()) {
            log.warn(
                'Patient auth routes disabled (503 PATIENT_AUTH_UNCONFIGURED): set PATIENT_JWT_SECRET (>= 16 chars) in server environment.'
            );
        }
        return { port: boundPort, address: addr };
    }

    async function stop() {
        if (isStopping) return;
        isStopping = true;
        clearInterval(staleTimer);
        await deviceWs.closeAll();
        await cameraWs.closeAll();
        await patientSocket.closeAll();
        await dashboardSocket.closeAll();
        await new Promise((resolve) => {
            if (!httpServer.listening) return resolve();
            httpServer.close(() => resolve());
        });
        if (typeof flightService.flushAllMissionCheckpoints === 'function') {
            await flightService.flushAllMissionCheckpoints();
        }
        await dbManager.disconnect();
        log.info('MEDICOPTER backend stopped cleanly');
    }

    return {
        app,
        httpServer,
        config,
        emitter,
        dbManager,
        emailProvider,
        patientAuthService,
        patientNotificationService,
        telemetryService,
        deliveryService,
        cameraService,
        alertService,
        flightService,
        deviceWs,
        cameraWs,
        dashboardSocket,
        patientSocket,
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
