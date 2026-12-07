'use strict';

function extractJpegDimensions(buf) {
    if (!Buffer.isBuffer(buf) || buf.length < 4) return { width: null, height: null };
    if (buf[0] !== 0xff || buf[1] !== 0xd8) return { width: null, height: null };

    let offset = 2;
    while (offset + 3 < buf.length) {
        if (buf[offset] !== 0xff) break;
        while (offset < buf.length && buf[offset] === 0xff) offset += 1;
        if (offset >= buf.length) break;

        const marker = buf[offset];
        offset += 1;
        if (marker === 0xd9 || marker === 0xda) break; // EOI or SOS
        if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;

        if (offset + 1 >= buf.length) break;
        const segmentLen = buf.readUInt16BE(offset);
        if (segmentLen < 2 || offset + segmentLen > buf.length) break;

        // SOF0..SOF3, SOF5..SOF7, SOF9..SOF11, SOF13..SOF15 contain width & height
        const isSof =
            (marker >= 0xc0 && marker <= 0xc3) ||
            (marker >= 0xc5 && marker <= 0xc7) ||
            (marker >= 0xc9 && marker <= 0xcb) ||
            (marker >= 0xcd && marker <= 0xcf);
        if (isSof && segmentLen >= 7 && offset + 6 < buf.length) {
            const height = buf.readUInt16BE(offset + 3);
            const width = buf.readUInt16BE(offset + 5);
            if (width > 0 && height > 0) {
                return { width, height };
            }
            break;
        }
        offset += segmentLen;
    }
    return { width: null, height: null };
}

function isValidJpegBuffer(buf) {
    return (
        Buffer.isBuffer(buf) &&
        buf.length >= 4 &&
        buf[0] === 0xff &&
        buf[1] === 0xd8 &&
        buf[buf.length - 2] === 0xff &&
        buf[buf.length - 1] === 0xd9
    );
}

function createCameraService({ config, emitter }) {
    const registeredIds = Array.isArray(config.allowedCameraIds) ? [...config.allowedCameraIds] : [];
    const cameraConfigured = Boolean(config.cameraToken && registeredIds.length > 0);
    const maxFrameBytes = Number(config.cameraMaxFrameBytes || 65536);
    const maxFps = Number(config.cameraMaxFps || 5);
    const minFrameIntervalMs = Math.max(10, Math.floor(1000 / maxFps));
    const staleThresholdMs = Number(config.cameraStaleThresholdMs || 6000);
    const maxViewers = Number(config.cameraMaxViewers || 4);

    const cameras = new Map();

    const ALLOWED_CONTROL_TYPES = new Set([
        'heartbeat',
        'ready',
        'hello',
        'stream_started',
        'stream_stopped',
        'camera_error'
    ]);

    function createRecord(deviceId) {
        return {
            deviceId,
            label: `${deviceId} Camera`,
            configured: cameraConfigured,
            connected: false,
            cameraReady: false,
            streamDesired: false,
            state: cameraConfigured ? 'offline' : 'no_camera_configured',
            lastConnectedAt: null,
            lastDisconnectedAt: null,
            lastHeartbeatAt: null,
            lastStreamRequestAt: null,
            lastFrameAt: null,
            lastAcceptedFrameMs: 0,
            frameSeq: 0,
            frameBytes: 0,
            avgFrameBytes: null,
            width: null,
            height: null,
            resolution: null,
            firmware: null,
            sensor: null,
            psram: null,
            wifiRssi: null,
            reportedFps: null,
            isTestStream: false,
            lastError: null,
            dropCount: 0,
            rejectedFrameCount: 0,
            viewerCount: 0,
            recentFrameTimesMs: [],
            latestFrame: null,
            latestMeta: null
        };
    }

    for (const id of registeredIds) {
        cameras.set(id, createRecord(id));
    }

    function computeMeasuredFps(rec, nowMs) {
        rec.recentFrameTimesMs = rec.recentFrameTimesMs.filter((ts) => nowMs - ts <= 2000);
        if (!rec.connected || rec.state !== 'live' || rec.recentFrameTimesMs.length === 0) {
            return 0;
        }
        return Number((rec.recentFrameTimesMs.length / 2).toFixed(1));
    }

    function toPublicStatus(rec, nowMs = Date.now()) {
        const lastFrameAgeMs = rec.lastFrameAt ? Math.max(0, nowMs - rec.lastFrameAt) : null;
        const measuredFps = computeMeasuredFps(rec, nowMs);
        return {
            deviceId: rec.deviceId,
            label: rec.label,
            configured: Boolean(cameraConfigured),
            connected: Boolean(rec.connected),
            cameraReady: Boolean(rec.cameraReady),
            streamDesired: Boolean(rec.streamDesired),
            streaming: Boolean(rec.connected && rec.state === 'live'),
            state: cameraConfigured ? rec.state : 'no_camera_configured',
            lastConnectedAt: rec.lastConnectedAt ? new Date(rec.lastConnectedAt).toISOString() : null,
            lastDisconnectedAt: rec.lastDisconnectedAt ? new Date(rec.lastDisconnectedAt).toISOString() : null,
            lastHeartbeatAt: rec.lastHeartbeatAt ? new Date(rec.lastHeartbeatAt).toISOString() : null,
            lastFrameAt: rec.lastFrameAt ? new Date(rec.lastFrameAt).toISOString() : null,
            lastFrameAgeMs,
            frameSeq: rec.frameSeq,
            frameBytes: rec.frameBytes,
            avgFrameBytes: rec.avgFrameBytes,
            width: rec.width,
            height: rec.height,
            resolution: rec.resolution || (rec.width && rec.height ? `${rec.width}x${rec.height}` : null),
            firmware: rec.firmware,
            sensor: rec.sensor,
            psram: rec.psram,
            wifiRssi: rec.wifiRssi,
            measuredFps,
            isTestStream: Boolean(rec.isTestStream),
            error: rec.lastError || null,
            dropCount: rec.dropCount,
            rejectedFrameCount: rec.rejectedFrameCount,
            viewerCount: rec.viewerCount,
            maxViewers,
            staleThresholdMs
        };
    }

    function emitStatus(rec, nowMs = Date.now()) {
        if (!emitter) return;
        emitter.emit('camera:status', {
            cameraConfigured,
            camera: toPublicStatus(rec, nowMs)
        });
    }

    function emitStreamControl(deviceId, action) {
        if (!emitter) return;
        emitter.emit('camera:stream_control', {
            deviceId,
            action,
            maxFps,
            maxFrameBytes
        });
    }

    function syncRecFreshness(rec, nowMs = Date.now()) {
        if (!rec || !rec.connected) return false;
        // Idle authenticated cameras without active viewers remain in READY/CONNECTING state rather than false STALE.
        if (rec.state === 'ready' || rec.state === 'error' || (!rec.streamDesired && rec.state !== 'live')) {
            return false;
        }
        const referenceAt = Math.max(rec.lastFrameAt || 0, rec.lastStreamRequestAt || 0, rec.lastConnectedAt || 0);
        if (!referenceAt) return false;
        if (nowMs - referenceAt > staleThresholdMs && rec.state !== 'stale') {
            rec.state = 'stale';
            rec.latestFrame = null;
            rec.latestMeta = null;
            rec.recentFrameTimesMs = [];
            return true;
        }
        return false;
    }

    function getCameraList() {
        const nowMs = Date.now();
        for (const rec of cameras.values()) {
            if (syncRecFreshness(rec, nowMs)) emitStatus(rec, nowMs);
        }
        return {
            cameraConfigured,
            viewerLimits: {
                maxFps,
                maxFrameBytes,
                staleThresholdMs,
                maxViewers
            },
            cameras: [...cameras.values()].map((rec) => toPublicStatus(rec, nowMs))
        };
    }

    function getCameraStatus(deviceId) {
        const rec = cameras.get(String(deviceId || '').trim());
        if (!rec) return null;
        const nowMs = Date.now();
        if (syncRecFreshness(rec, nowMs)) emitStatus(rec, nowMs);
        return toPublicStatus(rec, nowMs);
    }

    function getLatestFrame(deviceId) {
        const rec = cameras.get(String(deviceId || '').trim());
        if (!rec) return null;
        const nowMs = Date.now();
        if (syncRecFreshness(rec, nowMs)) emitStatus(rec, nowMs);
        if (!rec.connected || rec.state !== 'live' || !rec.latestFrame || !rec.latestMeta) {
            return null;
        }
        return {
            meta: rec.latestMeta,
            frame: rec.latestFrame
        };
    }

    function markCameraConnected(deviceId) {
        const rec = cameras.get(deviceId);
        if (!rec) return null;
        const nowMs = Date.now();
        rec.connected = true;
        rec.cameraReady = false;
        rec.streamDesired = rec.viewerCount > 0;
        rec.state = 'connecting';
        rec.lastConnectedAt = nowMs;
        rec.lastHeartbeatAt = nowMs;
        rec.lastStreamRequestAt = rec.streamDesired ? nowMs : null;
        rec.lastError = null;
        // Clear any leftover frame from prior sessions so an old frame is never displayed as live.
        rec.latestFrame = null;
        rec.latestMeta = null;
        rec.recentFrameTimesMs = [];
        rec.isTestStream = false;
        emitStatus(rec, nowMs);
        if (rec.streamDesired) {
            emitStreamControl(deviceId, 'START_STREAM');
        }
        return toPublicStatus(rec, nowMs);
    }

    function markCameraDisconnected(deviceId, _reason = '') {
        const rec = cameras.get(deviceId);
        if (!rec) return null;
        const nowMs = Date.now();
        rec.connected = false;
        rec.cameraReady = false;
        rec.state = cameraConfigured ? 'offline' : 'no_camera_configured';
        rec.lastDisconnectedAt = nowMs;
        rec.lastStreamRequestAt = null;
        rec.latestFrame = null;
        rec.latestMeta = null;
        rec.recentFrameTimesMs = [];
        emitStatus(rec, nowMs);
        return toPublicStatus(rec, nowMs);
    }

    function ingestControlMessage(deviceId, payload) {
        const rec = cameras.get(deviceId);
        if (!rec || !rec.connected) {
            return { ok: false, code: 'CAMERA_NOT_CONNECTED', error: 'Camera is not connected.' };
        }
        if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
            return { ok: false, code: 'INVALID_CONTROL_FRAME', error: 'Control message must be a JSON object.' };
        }
        const msgType = typeof payload.type === 'string' ? payload.type.trim().toLowerCase() : 'heartbeat';
        if (payload.type !== undefined && (!msgType || !ALLOWED_CONTROL_TYPES.has(msgType))) {
            return { ok: false, code: 'UNSUPPORTED_CONTROL_TYPE', error: 'Unsupported camera control message type.' };
        }
        const nowMs = Date.now();
        rec.lastHeartbeatAt = nowMs;

        if (typeof payload.resolution === 'string' && /^\d{2,4}x\d{2,4}$/.test(payload.resolution.trim())) {
            rec.resolution = payload.resolution.trim();
        }
        if (typeof payload.firmware === 'string' && payload.firmware.trim()) {
            rec.firmware = payload.firmware.trim().slice(0, 64);
        }
        if (typeof payload.sensor === 'string' && payload.sensor.trim()) {
            rec.sensor = payload.sensor.trim().slice(0, 32);
        }
        if (typeof payload.psram === 'boolean') {
            rec.psram = payload.psram;
        }
        if (typeof payload.wifiRssi === 'number' && Number.isFinite(payload.wifiRssi) && payload.wifiRssi <= 0 && payload.wifiRssi >= -120) {
            rec.wifiRssi = Math.round(payload.wifiRssi);
        }
        if (typeof payload.avgFrameBytes === 'number' && Number.isFinite(payload.avgFrameBytes) && payload.avgFrameBytes >= 0) {
            rec.avgFrameBytes = Math.round(payload.avgFrameBytes);
        }
        if (typeof payload.fps === 'number' && Number.isFinite(payload.fps) && payload.fps >= 0) {
            rec.reportedFps = Number(payload.fps.toFixed(1));
        }
        if (typeof payload.isTestStream === 'boolean') {
            rec.isTestStream = payload.isTestStream;
        }

        if (msgType === 'camera_error') {
            rec.cameraReady = false;
            rec.state = 'error';
            rec.lastError = typeof payload.error === 'string' && payload.error.trim()
                ? payload.error.trim().slice(0, 160)
                : 'Camera hardware reported an error.';
            rec.latestFrame = null;
            rec.latestMeta = null;
            rec.recentFrameTimesMs = [];
            emitStatus(rec, nowMs);
            return { ok: true, camera: toPublicStatus(rec, nowMs) };
        }

        const explicitReady = payload.cameraReady === true || msgType === 'ready' || msgType === 'stream_stopped';
        if (explicitReady) {
            rec.cameraReady = true;
            rec.lastError = null;
        } else if (payload.cameraReady === false) {
            rec.cameraReady = false;
        }

        if (msgType === 'stream_stopped') {
            rec.latestFrame = null;
            rec.latestMeta = null;
            rec.recentFrameTimesMs = [];
            rec.state = rec.streamDesired ? 'starting' : (rec.cameraReady ? 'ready' : 'connecting');
        } else if (msgType === 'stream_started') {
            rec.cameraReady = true;
            rec.lastError = null;
            if (rec.state !== 'live') {
                rec.state = 'starting';
                rec.lastStreamRequestAt = rec.lastStreamRequestAt || nowMs;
            }
        } else if (rec.state !== 'live') {
            if (rec.streamDesired) {
                rec.state = rec.cameraReady ? 'starting' : 'connecting';
            } else if (rec.cameraReady || explicitReady) {
                rec.state = 'ready';
            }
        }

        emitStatus(rec, nowMs);
        return { ok: true, camera: toPublicStatus(rec, nowMs) };
    }

    function ingestFrame(deviceId, rawBuffer) {
        const rec = cameras.get(deviceId);
        if (!rec || !rec.connected) {
            return { ok: false, code: 'CAMERA_NOT_CONNECTED', error: 'Camera is not connected.' };
        }

        const buf = Buffer.isBuffer(rawBuffer) ? rawBuffer : Buffer.from(rawBuffer || '');
        if (buf.length > maxFrameBytes) {
            rec.rejectedFrameCount += 1;
            return {
                ok: false,
                code: 'FRAME_TOO_LARGE',
                error: `Frame size ${buf.length} bytes exceeds CAMERA_MAX_FRAME_BYTES (${maxFrameBytes}).`
            };
        }

        if (!isValidJpegBuffer(buf)) {
            rec.rejectedFrameCount += 1;
            return {
                ok: false,
                code: 'INVALID_JPEG_FRAME',
                error: 'Binary camera frame must be a valid JPEG payload (FF D8 ... FF D9).'
            };
        }

        const nowMs = Date.now();
        rec.lastHeartbeatAt = nowMs;

        if (!rec.streamDesired) {
            rec.dropCount += 1;
            return {
                ok: true,
                dropped: true,
                code: 'NO_ACTIVE_VIEWERS',
                reason: 'Ignored camera frame while zero viewers are subscribed.'
            };
        }

        if (rec.lastAcceptedFrameMs && nowMs - rec.lastAcceptedFrameMs < minFrameIntervalMs) {
            rec.dropCount += 1;
            return {
                ok: true,
                dropped: true,
                code: 'FPS_LIMIT_DROPPED',
                reason: `Dropped excess frame to enforce ${maxFps} FPS relay ceiling.`
            };
        }

        const dims = extractJpegDimensions(buf);
        const prevState = rec.state;
        rec.state = 'live';
        rec.lastFrameAt = nowMs;
        rec.lastAcceptedFrameMs = nowMs;
        rec.frameSeq += 1;
        rec.frameBytes = buf.length;
        if (dims.width && dims.height) {
            rec.width = dims.width;
            rec.height = dims.height;
            rec.resolution = `${dims.width}x${dims.height}`;
        }
        rec.recentFrameTimesMs.push(nowMs);
        const fps = computeMeasuredFps(rec, nowMs);

        // Overwrite latest slot cleanly without retaining historical frame buffers.
        rec.latestFrame = buf;
        rec.latestMeta = {
            deviceId: rec.deviceId,
            seq: rec.frameSeq,
            timestampMs: nowMs,
            mimeType: 'image/jpeg',
            byteLength: buf.length,
            width: rec.width,
            height: rec.height,
            resolution: rec.resolution,
            fps,
            isTestFrame: Boolean(rec.isTestStream)
        };

        if (prevState !== 'live' || rec.frameSeq % Math.max(1, maxFps) === 1) {
            emitStatus(rec, nowMs);
        }

        if (emitter) {
            emitter.emit('camera:frame', {
                deviceId: rec.deviceId,
                meta: rec.latestMeta,
                frame: rec.latestFrame
            });
        }

        return { ok: true, dropped: false, meta: rec.latestMeta };
    }

    function checkStaleAll(nowMs = Date.now()) {
        for (const rec of cameras.values()) {
            if (syncRecFreshness(rec, nowMs)) {
                emitStatus(rec, nowMs);
            }
        }
    }

    function setViewerCount(deviceId, count) {
        const rec = cameras.get(deviceId);
        if (!rec) return;
        const clean = Math.max(0, Number(count) || 0);
        const nowMs = Date.now();
        const prevDesired = Boolean(rec.streamDesired);
        const nextDesired = clean > 0;
        const changedCount = rec.viewerCount !== clean;
        rec.viewerCount = clean;
        rec.streamDesired = nextDesired;

        if (!prevDesired && nextDesired) {
            rec.lastStreamRequestAt = nowMs;
            if (rec.connected && (rec.state === 'ready' || rec.state === 'stale')) {
                rec.state = 'starting';
            }
            emitStatus(rec, nowMs);
            if (rec.connected) emitStreamControl(deviceId, 'START_STREAM');
            return;
        }

        if (prevDesired && !nextDesired) {
            rec.lastStreamRequestAt = null;
            rec.latestFrame = null;
            rec.latestMeta = null;
            rec.recentFrameTimesMs = [];
            if (rec.connected && rec.state !== 'error') {
                rec.state = rec.cameraReady ? 'ready' : 'connecting';
            }
            emitStatus(rec, nowMs);
            if (rec.connected) emitStreamControl(deviceId, 'STOP_STREAM');
            return;
        }

        if (changedCount) {
            emitStatus(rec, nowMs);
        }
    }

    return {
        cameraConfigured,
        maxViewers,
        hasCamera: (deviceId) => cameras.has(String(deviceId || '').trim()),
        getCameraList,
        getCameraStatus,
        getLatestFrame,
        markCameraConnected,
        markCameraDisconnected,
        ingestControlMessage,
        ingestFrame,
        checkStaleAll,
        setViewerCount
    };
}

module.exports = {
    createCameraService,
    extractJpegDimensions,
    isValidJpegBuffer
};
