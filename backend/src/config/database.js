'use strict';

const mongoose = require('mongoose');
const { createLogger } = require('../utils/logger');

const log = createLogger('database');

// Single permanent delegating listeners on the process-wide Mongoose singleton:
// guarantees constant 1 listener per event (never leaks) and prevents Node's
// EventEmitter 'Unhandled error' crash if Mongoose emits async driver errors during teardown.
let singletonListenersAttached = false;
let activeConnectionBinding = null;

function ensureSingletonListeners() {
    if (singletonListenersAttached) return;
    singletonListenersAttached = true;
    mongoose.set('strictQuery', true);
    mongoose.set('bufferCommands', false);

    mongoose.connection.on('connected', () => {
        if (activeConnectionBinding && typeof activeConnectionBinding.onConnected === 'function') {
            activeConnectionBinding.onConnected();
        }
    });

    mongoose.connection.on('disconnected', () => {
        if (activeConnectionBinding && typeof activeConnectionBinding.onDisconnected === 'function') {
            activeConnectionBinding.onDisconnected();
        }
    });

    mongoose.connection.on('error', (err) => {
        if (activeConnectionBinding && typeof activeConnectionBinding.onError === 'function') {
            activeConnectionBinding.onError(err);
        }
    });
}

function releaseBinding(binding) {
    if (binding && activeConnectionBinding === binding) {
        activeConnectionBinding = null;
    }
}

function sanitizeMongoError(err) {
    if (!err) return 'Unknown database error';
    const msg = err.message || String(err);
    return log.redactSensitive(msg);
}

function createDatabaseManager(config) {
    const state = {
        configured: Boolean(config.mongodbUri),
        connected: false,
        status: config.mongodbUri ? 'connecting' : 'unconfigured',
        lastError: config.mongodbUri ? null : 'MONGODB_URI is not configured.',
        updatedAt: new Date().toISOString()
    };

    let ownBinding = null;
    let TelemetrySampleModel = null;
    let reconnectTimer = null;
    let connectPromise = null;
    let isDisconnecting = false;
    let isResettingClient = false;

    const reconnectIntervalMs = Math.max(1000, Number(config.dbReconnectIntervalMs || 15000));
    const canAutoReconnect = config.enableDbReconnect !== undefined
        ? Boolean(config.enableDbReconnect)
        : config.nodeEnv !== 'test';

    function scheduleReconnect(reason) {
        if (isDisconnecting || !config.mongodbUri || !canAutoReconnect) {
            return false;
        }
        if (reconnectTimer) {
            return true;
        }
        log.warn('Scheduling MongoDB background reconnect', {
            delayMs: reconnectIntervalMs,
            reason
        });
        reconnectTimer = setTimeout(() => {
            reconnectTimer = null;
            connect().catch(() => { });
        }, reconnectIntervalMs);
        if (reconnectTimer.unref) reconnectTimer.unref();
        return true;
    }

    function getTelemetrySampleModel() {
        if (TelemetrySampleModel) return TelemetrySampleModel;
        if (mongoose.models.TelemetrySample) {
            TelemetrySampleModel = mongoose.models.TelemetrySample;
            return TelemetrySampleModel;
        }
        const sampleSchema = new mongoose.Schema(
            {
                deviceId: { type: String, required: true, index: true },
                recordedAt: { type: Date, default: Date.now, index: { expires: 86400 } }, // 24h TTL retention
                timestampMs: { type: Number, default: null },
                flightMode: { type: String, default: null },
                armed: { type: Boolean, default: null },
                lat: { type: Number, default: null },
                lng: { type: Number, default: null },
                altitude: { type: Number, default: null },
                agl: { type: Number, default: null },
                groundSpeed: { type: Number, default: null },
                heading: { type: Number, default: null },
                voltage: { type: Number, default: null },
                batteryPct: { type: Number, default: null },
                gpsFix: { type: String, default: 'No Fix' },
                satellites: { type: Number, default: null },
                hdop: { type: Number, default: null },
                wifiRssiDbm: { type: Number, default: null }
            },
            { versionKey: false, collection: 'telemetry_samples' }
        );
        TelemetrySampleModel = mongoose.model('TelemetrySample', sampleSchema);
        return TelemetrySampleModel;
    }

    function bindConnectionEvents() {
        ensureSingletonListeners();
        if (ownBinding && activeConnectionBinding === ownBinding) return;

        const onConnected = () => {
            if (activeConnectionBinding !== ownBinding) return;
            if (reconnectTimer) {
                clearTimeout(reconnectTimer);
                reconnectTimer = null;
            }
            state.connected = true;
            state.status = 'connected';
            state.lastError = null;
            state.updatedAt = new Date().toISOString();
            log.info('MongoDB connected');
        };

        const onDisconnected = () => {
            if (activeConnectionBinding !== ownBinding || isResettingClient) return;
            state.connected = false;
            state.status = isDisconnecting
                ? (state.configured ? 'disconnected' : 'unconfigured')
                : (state.configured ? 'unavailable' : 'unconfigured');
            state.updatedAt = new Date().toISOString();
            log.warn('MongoDB disconnected');
            scheduleReconnect('connection_lost');
        };

        const onError = (err) => {
            if (activeConnectionBinding !== ownBinding || isDisconnecting || isResettingClient) return;
            state.connected = false;
            state.status = 'unavailable';
            state.lastError = sanitizeMongoError(err);
            state.updatedAt = new Date().toISOString();
            log.error('MongoDB connection error', { error: state.lastError });
            if (mongoose.connection.readyState !== 1) {
                scheduleReconnect('connection_error');
            }
        };

        ownBinding = { onConnected, onDisconnected, onError };
        activeConnectionBinding = ownBinding;
    }

    async function connect() {
        bindConnectionEvents();
        if (!config.mongodbUri) {
            state.configured = false;
            state.connected = false;
            state.status = 'unconfigured';
            state.lastError = 'MONGODB_URI is not configured.';
            state.updatedAt = new Date().toISOString();
            log.warn('MongoDB connection skipped: MONGODB_URI missing');
            return false;
        }

        if (connectPromise) {
            return connectPromise;
        }

        isDisconnecting = false;
        if (reconnectTimer) {
            clearTimeout(reconnectTimer);
            reconnectTimer = null;
        }
        state.configured = true;
        state.status = 'connecting';

        connectPromise = (async () => {
            try {
                if (mongoose.connection.readyState === 1) {
                    state.connected = true;
                    state.status = 'connected';
                    state.lastError = null;
                    return true;
                }
                if (mongoose.connection.readyState === 2 || mongoose.connection.readyState === 3) {
                    isResettingClient = true;
                    try {
                        await mongoose.disconnect().catch(() => { });
                    } finally {
                        isResettingClient = false;
                    }
                }
                if (isDisconnecting) return false;
                await mongoose.connect(config.mongodbUri, {
                    serverSelectionTimeoutMS: config.dbConnectTimeoutMs,
                    connectTimeoutMS: config.dbConnectTimeoutMs,
                    socketTimeoutMS: Math.max(config.dbConnectTimeoutMs * 2, 20000),
                    heartbeatFrequencyMS: 10000
                });
                if (isDisconnecting) {
                    await mongoose.disconnect().catch(() => { });
                    return false;
                }
                getTelemetrySampleModel();
                state.connected = true;
                state.status = 'connected';
                state.lastError = null;
                state.updatedAt = new Date().toISOString();
                return true;
            } catch (err) {
                state.connected = false;
                state.status = 'unavailable';
                state.lastError = sanitizeMongoError(err);
                state.updatedAt = new Date().toISOString();
                log.error('Failed to connect to MongoDB Atlas', { error: state.lastError });
                scheduleReconnect('initial_connect_failed');
                return false;
            } finally {
                connectPromise = null;
            }
        })();

        return connectPromise;
    }

    async function disconnect() {
        isDisconnecting = true;
        if (reconnectTimer) {
            clearTimeout(reconnectTimer);
            reconnectTimer = null;
        }
        try {
            if (connectPromise) {
                await connectPromise.catch(() => { });
            }
            if (mongoose.connection.readyState !== 0) {
                await mongoose.disconnect();
            }
        } catch (err) {
            log.warn('Error during MongoDB disconnect', { error: sanitizeMongoError(err) });
        } finally {
            releaseBinding(ownBinding);
            ownBinding = null;
            state.connected = false;
            state.status = state.configured ? 'disconnected' : 'unconfigured';
            state.updatedAt = new Date().toISOString();
        }
    }

    function getStatus() {
        const isLive = mongoose.connection.readyState === 1;
        return {
            configured: state.configured,
            connected: isLive,
            ready: isLive,
            status: isLive ? 'connected' : state.status === 'connecting' ? 'connecting' : state.configured ? 'unavailable' : 'unconfigured',
            reconnectScheduled: Boolean(reconnectTimer),
            connectTimeoutMs: config.dbConnectTimeoutMs,
            reconnectIntervalMs,
            error: isLive ? null : state.lastError,
            updatedAt: state.updatedAt
        };
    }

    return {
        connect,
        disconnect,
        getStatus,
        getTelemetrySampleModel
    };
}

module.exports = {
    createDatabaseManager,
    sanitizeMongoError
};
