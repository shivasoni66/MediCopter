'use strict';

const MIN_VALID_EPOCH_MS = 1577836800000; // 2020-01-01T00:00:00.000Z
const MAX_FUTURE_SKEW_MS = 86400000; // 24 hours
const DEFAULT_MIN_HORIZONTAL_STEP_M = 1.0;
const DEFAULT_MIN_ALTITUDE_STEP_M = 0.5;
const DEFAULT_MAX_ROUTE_POINTS = 5000;

function haversineMeters(lat1, lng1, lat2, lng2) {
    const R = 6371000;
    const toRad = (deg) => (deg * Math.PI) / 180;
    const dLat = toRad(lat2 - lat1);
    const dLng = toRad(lng2 - lng1);
    const a =
        Math.sin(dLat / 2) ** 2 +
        Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
    return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function isValidRouteCoordinate(lat, lng, gpsFix = null) {
    if (typeof lat !== 'number' || typeof lng !== 'number') return false;
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return false;
    if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return false;
    if (lat === 0 && lng === 0) return false;
    if (gpsFix === 'No Fix') return false;
    return true;
}

function toFiniteOrNull(val, decimals = 2) {
    if (typeof val !== 'number' || !Number.isFinite(val)) return null;
    return Number(val.toFixed(decimals));
}

function extractRouteTimestampMs(telemetryState, fallbackNowMs = Date.now()) {
    const maxEpoch = Date.now() + MAX_FUTURE_SKEW_MS;
    const candidates = [
        telemetryState && telemetryState.gpsTimestampMs,
        telemetryState && telemetryState.timestampMs,
        telemetryState && telemetryState.lastGpsAt
    ];
    for (const raw of candidates) {
        if (typeof raw === 'number' && Number.isFinite(raw) && raw >= MIN_VALID_EPOCH_MS && raw <= maxEpoch) {
            return Math.round(raw);
        }
        if (typeof raw === 'string' && raw.trim()) {
            const parsed = Date.parse(raw);
            if (Number.isFinite(parsed) && parsed >= MIN_VALID_EPOCH_MS && parsed <= maxEpoch) {
                return Math.round(parsed);
            }
        }
    }
    if (telemetryState && typeof telemetryState.gpsTimestamp === 'string') {
        const parsed = Date.parse(telemetryState.gpsTimestamp);
        if (Number.isFinite(parsed) && parsed >= MIN_VALID_EPOCH_MS && parsed <= maxEpoch) {
            return Math.round(parsed);
        }
    }
    return Math.round(fallbackNowMs);
}

function buildRoutePoint(telemetryState, fallbackNowMs = Date.now()) {
    if (!telemetryState) return null;
    const lat = telemetryState.lat;
    const lng = telemetryState.lng;
    const gpsFix = telemetryState.gpsFix || (telemetryState.gpsQuality && telemetryState.gpsQuality.fixStatus) || null;
    if (!isValidRouteCoordinate(lat, lng, gpsFix)) return null;
    if (telemetryState.isStale === true || telemetryState.isGpsStale === true) return null;
    if (telemetryState.isLiveGps === false) return null;

    const tsMs = extractRouteTimestampMs(telemetryState, fallbackNowMs);
    const altitude = telemetryState.altitude !== undefined && telemetryState.altitude !== null
        ? toFiniteOrNull(telemetryState.altitude, 2)
        : toFiniteOrNull(telemetryState.agl, 2);

    return {
        lat: Number(lat.toFixed(7)),
        lng: Number(lng.toFixed(7)),
        altitude,
        timestamp: new Date(tsMs),
        timestampMs: tsMs,
        groundSpeed: toFiniteOrNull(telemetryState.groundSpeed, 2),
        heading: toFiniteOrNull(telemetryState.heading, 1)
    };
}

function shouldSkipDuplicateRoutePoint(prevPoint, nextPoint, {
    minHorizontalStepM = DEFAULT_MIN_HORIZONTAL_STEP_M,
    minAltitudeStepM = DEFAULT_MIN_ALTITUDE_STEP_M
} = {}) {
    if (!prevPoint || !nextPoint) return false;
    if (
        Math.abs(prevPoint.lat - nextPoint.lat) < 1e-7 &&
        Math.abs(prevPoint.lng - nextPoint.lng) < 1e-7
    ) {
        return true;
    }
    const dist = haversineMeters(prevPoint.lat, prevPoint.lng, nextPoint.lat, nextPoint.lng);
    const altDiff =
        prevPoint.altitude !== null &&
        prevPoint.altitude !== undefined &&
        nextPoint.altitude !== null &&
        nextPoint.altitude !== undefined
            ? Math.abs(nextPoint.altitude - prevPoint.altitude)
            : 0;
    return dist < minHorizontalStepM && altDiff < minAltitudeStepM;
}

function serializeRoutePoint(point) {
    if (!point) return null;
    const tsMs =
        typeof point.timestampMs === 'number' && Number.isFinite(point.timestampMs)
            ? point.timestampMs
            : point.timestamp instanceof Date
                ? point.timestamp.getTime()
                : typeof point.timestamp === 'string' && Number.isFinite(Date.parse(point.timestamp))
                    ? Date.parse(point.timestamp)
                    : null;
    const tsIso = point.timestamp instanceof Date
        ? point.timestamp.toISOString()
        : typeof point.timestamp === 'string'
            ? point.timestamp
            : tsMs !== null
                ? new Date(tsMs).toISOString()
                : null;
    return {
        lat: point.lat,
        lng: point.lng,
        altitude: typeof point.altitude === 'number' && Number.isFinite(point.altitude) ? point.altitude : null,
        timestamp: tsIso,
        timestampMs: tsMs,
        groundSpeed: typeof point.groundSpeed === 'number' && Number.isFinite(point.groundSpeed) ? point.groundSpeed : null,
        heading: typeof point.heading === 'number' && Number.isFinite(point.heading) ? point.heading : null
    };
}

function computeRouteDistanceMeters(points) {
    if (!Array.isArray(points) || points.length < 2) return 0;
    let total = 0;
    for (let i = 1; i < points.length; i += 1) {
        const a = points[i - 1];
        const b = points[i];
        if (!a || !b) continue;
        if (!isValidRouteCoordinate(a.lat, a.lng) || !isValidRouteCoordinate(b.lat, b.lng)) continue;
        total += haversineMeters(a.lat, a.lng, b.lat, b.lng);
    }
    return Number(total.toFixed(2));
}

function summarizeRoutePoints(points, { hadGpsGap = false, existingRouteStatus = null } = {}) {
    const cleanPoints = Array.isArray(points)
        ? points.filter((p) => p && isValidRouteCoordinate(p.lat, p.lng))
        : [];
    const pointCount = cleanPoints.length;
    const distanceMeters = pointCount >= 2 ? computeRouteDistanceMeters(cleanPoints) : (pointCount === 1 ? 0 : null);
    const startPoint = pointCount > 0 ? serializeRoutePoint(cleanPoints[0]) : null;
    const endPoint = pointCount > 0 ? serializeRoutePoint(cleanPoints[pointCount - 1]) : null;

    let maxAltitude = null;
    let maxSpeed = null;
    for (const pt of cleanPoints) {
        if (typeof pt.altitude === 'number' && Number.isFinite(pt.altitude)) {
            maxAltitude = maxAltitude === null ? pt.altitude : Math.max(maxAltitude, pt.altitude);
        }
        if (typeof pt.groundSpeed === 'number' && Number.isFinite(pt.groundSpeed)) {
            maxSpeed = maxSpeed === null ? pt.groundSpeed : Math.max(maxSpeed, pt.groundSpeed);
        }
    }

    let routeStatus = 'none';
    if (existingRouteStatus === 'recording') {
        routeStatus = 'recording';
    } else if (pointCount === 0) {
        routeStatus = 'none';
    } else if (pointCount === 1 || hadGpsGap) {
        routeStatus = 'incomplete';
    } else {
        routeStatus = 'complete';
    }

    return {
        pointCount,
        distanceMeters,
        startPoint,
        endPoint,
        maxAltitude: maxAltitude !== null ? Number(maxAltitude.toFixed(2)) : null,
        maxSpeed: maxSpeed !== null ? Number(maxSpeed.toFixed(2)) : null,
        routeStatus
    };
}

function createRoutePointSchema(mongoose) {
    return new mongoose.Schema(
        {
            lat: { type: Number, required: true, min: -90, max: 90 },
            lng: { type: Number, required: true, min: -180, max: 180 },
            altitude: { type: Number, default: null },
            timestamp: { type: Date, required: true },
            timestampMs: { type: Number, required: true },
            groundSpeed: { type: Number, default: null },
            heading: { type: Number, default: null }
        },
        { _id: false }
    );
}

module.exports = {
    DEFAULT_MAX_ROUTE_POINTS,
    haversineMeters,
    isValidRouteCoordinate,
    extractRouteTimestampMs,
    buildRoutePoint,
    shouldSkipDuplicateRoutePoint,
    serializeRoutePoint,
    computeRouteDistanceMeters,
    summarizeRoutePoints,
    createRoutePointSchema
};
