'use strict';

function extractWsClientIp(request, trustProxy = 1) {
    const remoteIp =
        (request && request.socket && request.socket.remoteAddress) ||
        'unknown';
    if (!trustProxy || !request || !request.headers) {
        return remoteIp;
    }
    const xff = request.headers['x-forwarded-for'];
    if (typeof xff !== 'string' || !xff.trim()) {
        return remoteIp;
    }
    const hops = xff
        .split(',')
        .map((part) => part.trim())
        .filter(Boolean);
    if (hops.length === 0) return remoteIp;
    // Match Express `trust proxy = 1`: take only the last proxy-appended hop
    const idx = Math.max(0, hops.length - (Number.isInteger(trustProxy) ? trustProxy : 1));
    return hops[idx] || remoteIp;
}

function createWsRateLimiter(options = {}) {
    const burstMax = Math.max(2, Number(options.burstMax || 25));
    const refillPerSec = Math.max(1, Number(options.refillPerSec || 10));
    const invalidWindowMs = Math.max(1000, Number(options.invalidWindowMs || 10000));
    const maxInvalidPerWindow = Math.max(2, Number(options.maxInvalidPerWindow || 6));
    const upgradeWindowMs = Math.max(1000, Number(options.upgradeWindowMs || 60000));
    const upgradeMaxPerWindow = Math.max(5, Number(options.upgradeMaxPerWindow || 60));
    const authFailMaxPerWindow = Math.max(3, Number(options.authFailMaxPerWindow || 20));
    const staleTtlMs = Math.max(60000, Number(options.staleTtlMs || 10 * 60 * 1000));
    const maxTrackedKeys = Math.max(100, Number(options.maxTrackedKeys || 5000));
    const trustProxy = options.trustProxy !== undefined ? options.trustProxy : 1;

    const deviceBuckets = new Map(); // deviceId -> { tokens, lastRefillMs, invalidWindowStartMs, invalidCount, lastSeenMs }
    const ipWindows = new Map(); // ip -> { windowStartMs, upgradeCount, authFailCount, lastSeenMs }

    function ensureDeviceEntry(key, nowMs) {
        let entry = deviceBuckets.get(key);
        if (!entry) {
            if (deviceBuckets.size >= maxTrackedKeys) {
                prune(nowMs);
                if (deviceBuckets.size >= maxTrackedKeys) {
                    const oldestKey = deviceBuckets.keys().next().value;
                    if (oldestKey !== undefined) deviceBuckets.delete(oldestKey);
                }
            }
            entry = {
                tokens: burstMax,
                lastRefillMs: nowMs,
                invalidWindowStartMs: nowMs,
                invalidCount: 0,
                lastSeenMs: nowMs
            };
            deviceBuckets.set(key, entry);
        }
        return entry;
    }

    function ensureIpEntry(ip, nowMs) {
        const cleanIp = String(ip || 'unknown').trim() || 'unknown';
        let entry = ipWindows.get(cleanIp);
        if (!entry || nowMs - entry.windowStartMs >= upgradeWindowMs) {
            if (!entry && ipWindows.size >= maxTrackedKeys) {
                prune(nowMs);
                if (ipWindows.size >= maxTrackedKeys) {
                    const oldestKey = ipWindows.keys().next().value;
                    if (oldestKey !== undefined) ipWindows.delete(oldestKey);
                }
            }
            entry = {
                windowStartMs: nowMs,
                upgradeCount: 0,
                authFailCount: 0,
                lastSeenMs: nowMs
            };
            ipWindows.set(cleanIp, entry);
        }
        return entry;
    }

    function checkUpgrade(request, nowMs = Date.now()) {
        const ip = extractWsClientIp(request, trustProxy);
        const entry = ensureIpEntry(ip, nowMs);
        entry.lastSeenMs = nowMs;
        if (entry.authFailCount >= authFailMaxPerWindow) {
            const retryAfterSec = Math.max(1, Math.ceil((entry.windowStartMs + upgradeWindowMs - nowMs) / 1000));
            return { allowed: false, ip, retryAfterSec, reason: 'Too many failed WebSocket authentication attempts.' };
        }
        if (entry.upgradeCount >= upgradeMaxPerWindow) {
            const retryAfterSec = Math.max(1, Math.ceil((entry.windowStartMs + upgradeWindowMs - nowMs) / 1000));
            return { allowed: false, ip, retryAfterSec, reason: 'Too many WebSocket upgrade attempts; slow down.' };
        }
        entry.upgradeCount += 1;
        return { allowed: true, ip };
    }

    function recordAuthFailure(request, nowMs = Date.now()) {
        const ip = extractWsClientIp(request, trustProxy);
        const entry = ensureIpEntry(ip, nowMs);
        entry.lastSeenMs = nowMs;
        entry.authFailCount += 1;
        return entry.authFailCount;
    }

    function consumeMessage(key, nowMs = Date.now()) {
        const cleanKey = String(key || '').trim();
        if (!cleanKey) return { allowed: false, retryAfterMs: 1000, remaining: 0 };

        const entry = ensureDeviceEntry(cleanKey, nowMs);
        const elapsedMs = Math.max(0, nowMs - entry.lastRefillMs);
        if (elapsedMs > 0) {
            entry.tokens = Math.min(burstMax, entry.tokens + (elapsedMs / 1000) * refillPerSec);
            entry.lastRefillMs = nowMs;
        }
        entry.lastSeenMs = nowMs;

        if (entry.tokens >= 1) {
            entry.tokens -= 1;
            return { allowed: true, remaining: Math.floor(entry.tokens) };
        }

        const deficit = 1 - entry.tokens;
        const retryAfterMs = Math.max(50, Math.ceil((deficit / refillPerSec) * 1000));
        return { allowed: false, retryAfterMs, remaining: 0 };
    }

    function recordInvalid(key, nowMs = Date.now()) {
        const cleanKey = String(key || '').trim();
        if (!cleanKey) return { exceeded: true, count: maxInvalidPerWindow, limit: maxInvalidPerWindow };

        const entry = ensureDeviceEntry(cleanKey, nowMs);
        if (nowMs - entry.invalidWindowStartMs >= invalidWindowMs) {
            entry.invalidWindowStartMs = nowMs;
            entry.invalidCount = 0;
        }
        entry.invalidCount += 1;
        entry.lastSeenMs = nowMs;

        return {
            exceeded: entry.invalidCount >= maxInvalidPerWindow,
            count: entry.invalidCount,
            limit: maxInvalidPerWindow
        };
    }

    function prune(nowMs = Date.now()) {
        for (const [key, entry] of deviceBuckets.entries()) {
            if (nowMs - entry.lastSeenMs > staleTtlMs) {
                deviceBuckets.delete(key);
            }
        }
        for (const [ip, entry] of ipWindows.entries()) {
            if (nowMs - entry.lastSeenMs > upgradeWindowMs * 2) {
                ipWindows.delete(ip);
            }
        }
    }

    const sweepTimer = setInterval(() => prune(), 60000);
    if (sweepTimer.unref) sweepTimer.unref();

    function destroy() {
        clearInterval(sweepTimer);
        deviceBuckets.clear();
        ipWindows.clear();
    }

    return {
        checkUpgrade,
        recordAuthFailure,
        consumeMessage,
        recordInvalid,
        prune,
        destroy
    };
}

module.exports = {
    createWsRateLimiter,
    extractWsClientIp
};
