'use strict';

const { normalizePhoneE164 } = require('../models/Patient');
const { timingSafeTokenMatch } = require('../middleware/device-auth');
const { verifySignedSessionToken } = require('../middleware/operator-auth');
const { resolveAndLinkPatient } = require('../middleware/patient-auth');
const { createLogger } = require('../utils/logger');

const log = createLogger('patient-socket');

function patientRoomName(patientId) {
    return `patient:${patientId}`;
}

function extractPatientSocketToken(socket) {
    const authToken = socket && socket.handshake && socket.handshake.auth && socket.handshake.auth.token;
    if (typeof authToken === 'string' && authToken.trim()) {
        return authToken.trim();
    }
    const authHeader = socket && socket.handshake && socket.handshake.headers && socket.handshake.headers.authorization;
    if (typeof authHeader === 'string' && authHeader.toLowerCase().startsWith('bearer ')) {
        return authHeader.slice(7).trim();
    }
    return '';
}

function createPatientSocket({ io, config, dbManager, firebaseManager, deliveryService, telemetryService, emitter }) {
    const patientNsp = io.of('/patient');

    patientNsp.use(async (socket, next) => {
        const token = extractPatientSocketToken(socket);
        if (!token) {
            return next(new Error('Unauthorized: Firebase Bearer token required.'));
        }

        if (config.deviceToken && timingSafeTokenMatch(config.deviceToken, token)) {
            return next(new Error('Unauthorized: hardware DEVICE_TOKEN cannot be used for patient access.'));
        }

        if (config.cameraToken && timingSafeTokenMatch(config.cameraToken, token)) {
            return next(new Error('Unauthorized: hardware CAMERA_TOKEN cannot be used for patient access.'));
        }

        if (
            (config.operatorToken && timingSafeTokenMatch(config.operatorToken, token)) ||
            verifySignedSessionToken(token, config).ok
        ) {
            return next(new Error('Unauthorized: operator credentials cannot be used for patient access.'));
        }

        const fbStatus = firebaseManager ? firebaseManager.getStatus() : { ready: false };
        if (!fbStatus.ready) {
            return next(new Error('Patient authentication is unavailable: Firebase Admin is not configured.'));
        }

        if (!dbManager || !dbManager.getStatus().connected) {
            return next(new Error('Service unavailable: database is disconnected.'));
        }

        let decoded;
        try {
            decoded = await firebaseManager.verifyIdToken(token, true);
        } catch (err) {
            const code = err && typeof err.code === 'string' ? err.code : '';
            log.warn('Rejected patient Socket.IO handshake', { socketId: socket.id, code });
            return next(new Error('Unauthorized: invalid or expired Firebase token.'));
        }

        const verifiedUid = decoded && typeof decoded.uid === 'string' && decoded.uid.trim() ? decoded.uid.trim() : '';
        const normalizedPhone = normalizePhoneE164(decoded && decoded.phone_number);
        if (!verifiedUid || !normalizedPhone) {
            return next(new Error('Unauthorized: verified Firebase phone number claim required.'));
        }

        try {
            const resolution = await resolveAndLinkPatient({ verifiedUid, normalizedPhone });
            if (!resolution.ok) {
                log.warn('Denied patient Socket.IO connection', { socketId: socket.id, code: resolution.code });
                return next(new Error(resolution.error));
            }
            socket.data.patient = {
                patientId: resolution.patient.patientId,
                uid: verifiedUid
            };
            return next();
        } catch (err) {
            return next(new Error('Internal error verifying patient access.'));
        }
    });

    patientNsp.on('connection', async (socket) => {
        const patientId = socket.data.patient.patientId;
        const room = patientRoomName(patientId);
        await socket.join(room);

        log.info('Patient Socket.IO client connected', { socketId: socket.id, patientId });

        try {
            const current = await deliveryService.getPatientCurrentDelivery(patientId);
            socket.emit('delivery:current', {
                hasActiveDelivery: Boolean(current),
                delivery: current
            });
        } catch (err) {
            log.warn('Failed to push initial patient delivery snapshot', { patientId, error: err.message });
        }

        socket.on('delivery:request_current', async (_payload, ack) => {
            try {
                const current = await deliveryService.getPatientCurrentDelivery(patientId);
                const msg = { hasActiveDelivery: Boolean(current), delivery: current };
                socket.emit('delivery:current', msg);
                if (typeof ack === 'function') ack({ ok: true, ...msg });
            } catch (_) {
                if (typeof ack === 'function') ack({ ok: false, code: 'INTERNAL_ERROR' });
            }
        });

        socket.on('delivery:subscribe', async (payload, ack) => {
            const deliveryId = payload && typeof payload.deliveryId === 'string' ? payload.deliveryId.trim() : '';
            if (!deliveryId) {
                if (typeof ack === 'function') ack({ ok: false, code: 'VALIDATION_ERROR' });
                return;
            }
            try {
                // Always scope strictly by server-verified patientId; never subscribe to arbitrary rooms/patients
                const owned = await deliveryService.getPatientDeliveryById(patientId, deliveryId);
                if (!owned) {
                    if (typeof ack === 'function') ack({ ok: false, code: 'DELIVERY_NOT_FOUND' });
                    return;
                }
                if (typeof ack === 'function') ack({ ok: true, delivery: owned });
            } catch (_) {
                if (typeof ack === 'function') ack({ ok: false, code: 'INTERNAL_ERROR' });
            }
        });

        socket.on('command', (cmdPayload) => {
            const cmd = cmdPayload && typeof cmdPayload.command === 'string' ? cmdPayload.command : 'UNKNOWN';
            socket.emit('command:ack', {
                command: cmd,
                accepted: false,
                code: 'TELEMETRY_ONLY_LOCK',
                message: 'Commands are disabled: patient tracking is strictly read-only.'
            });
        });

        socket.on('disconnect', (reason) => {
            log.debug('Patient Socket.IO client disconnected', { socketId: socket.id, patientId, reason });
        });
    });

    const deviceQueues = new Map();
    const pendingDeviceSync = new Map();

    function enqueueDeviceSync(deviceId) {
        if (!deviceId || patientNsp.sockets.size === 0 || !dbManager.getStatus().connected) {
            return;
        }
        if (pendingDeviceSync.has(deviceId)) return;
        pendingDeviceSync.set(deviceId, true);
        const prev = deviceQueues.get(deviceId) || Promise.resolve();
        const next = prev
            .then(async () => {
                pendingDeviceSync.delete(deviceId);
                if (patientNsp.sockets.size === 0 || !dbManager.getStatus().connected) return;
                const activeDocs = await deliveryService.findActiveDeliveriesForDevice(deviceId);
                for (const doc of activeDocs) {
                    const room = patientRoomName(doc.patientId);
                    const dto = deliveryService.toPatientDeliveryJson(doc, telemetryService);
                    patientNsp.to(room).emit('delivery:tracking', { delivery: dto });
                }
            })
            .catch((err) => {
                pendingDeviceSync.delete(deviceId);
                log.warn('Patient delivery tracking broadcast failed', { deviceId, error: err.message });
            });
        deviceQueues.set(deviceId, next);
    }

    const onDeliveryPatientUpdate = (evt) => {
        if (!evt || !evt.patientId || !evt.delivery) return;
        patientNsp.to(patientRoomName(evt.patientId)).emit('delivery:status', {
            delivery: evt.delivery
        });
    };

    const onMedicineRequestPatientUpdate = (evt) => {
        if (!evt || !evt.patientId || !evt.request) return;
        patientNsp.to(patientRoomName(evt.patientId)).emit('medicine-request:updated', {
            request: evt.request
        });
    };

    const onTelemetryTrigger = (payload) => {
        const deviceId =
            payload && typeof payload.deviceId === 'string' && payload.deviceId.trim()
                ? payload.deviceId.trim()
                : config.defaultDeviceId;
        if (payload && payload.isLiveGps === true && typeof deliveryService.persistLastKnownTracking === 'function') {
            deliveryService.persistLastKnownTracking(deviceId, payload).catch(() => {});
        }
        enqueueDeviceSync(deviceId);
    };

    emitter.on('delivery:patient_update', onDeliveryPatientUpdate);
    emitter.on('medicine-request:patient_update', onMedicineRequestPatientUpdate);
    emitter.on('telemetry:update', onTelemetryTrigger);
    emitter.on('telemetry:stale', onTelemetryTrigger);
    emitter.on('device:status', onTelemetryTrigger);

    async function closeAll() {
        emitter.off('delivery:patient_update', onDeliveryPatientUpdate);
        emitter.off('medicine-request:patient_update', onMedicineRequestPatientUpdate);
        emitter.off('telemetry:update', onTelemetryTrigger);
        emitter.off('telemetry:stale', onTelemetryTrigger);
        emitter.off('device:status', onTelemetryTrigger);
        deviceQueues.clear();
        patientNsp.disconnectSockets(true);
    }

    return {
        namespace: patientNsp,
        closeAll
    };
}

module.exports = {
    createPatientSocket,
    patientRoomName
};
