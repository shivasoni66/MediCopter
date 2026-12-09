'use strict';

const mongoose = require('mongoose');
const {
    createRoutePointSchema,
    serializeRoutePoint,
    summarizeRoutePoints
} = require('../utils/flight-route');

const flightWaypointSchema = new mongoose.Schema(
    {
        lat: { type: Number, required: true, min: -90, max: 90 },
        lng: { type: Number, required: true, min: -180, max: 180 },
        label: { type: String, trim: true, maxlength: 120 }
    },
    { _id: false }
);

const flightSchema = new mongoose.Schema(
    {
        flightId: { type: String, required: true, unique: true, trim: true, maxlength: 48 },
        deviceId: { type: String, required: true, trim: true, maxlength: 64 },
        missionCode: { type: String, trim: true, maxlength: 64, default: 'Unassigned' },
        destination: { type: String, trim: true, maxlength: 140, default: 'None Assigned' },
        startTime: { type: String, required: true },
        endTime: { type: String, required: true },
        dateTime: { type: String, required: true },
        startedAt: { type: Date, required: true },
        endedAt: { type: Date, required: true },
        durationSec: { type: Number, required: true, min: 1 },
        maxAltitude: { type: Number, default: 0 },
        maxSpeed: { type: Number, default: 0 },
        minVoltage: { type: Number, default: null },
        batteryEndPct: { type: Number, default: null, min: 0, max: 100 },
        outcome: { type: String, required: true, trim: true, maxlength: 120 },
        storageType: { type: String, default: 'MongoDB Atlas' },
        waypoints: { type: [flightWaypointSchema], default: [] },
        trailPointsCount: { type: Number, default: 0, min: 0 },
        payloadStatus: { type: String, default: 'Not Reported', maxlength: 64 },
        missionTitle: { type: String, trim: true, maxlength: 140, default: null },
        routeStatus: {
            type: String,
            enum: ['none', 'complete', 'incomplete'],
            default: 'none'
        },
        distanceMeters: { type: Number, default: null },
        routePointsCount: { type: Number, default: 0, min: 0 },
        routeHadGap: { type: Boolean, default: false },
        routePoints: { type: [createRoutePointSchema(mongoose)], default: [] }
    },
    {
        timestamps: true,
        versionKey: false
    }
);

flightSchema.index({ deviceId: 1, endedAt: -1 });
flightSchema.index({ endedAt: -1 });
flightSchema.index({ missionCode: 1, endedAt: -1 });

flightSchema.methods.toApiJson = function toApiJson({ includeRoutePoints = false } = {}) {
    const rawPoints = Array.isArray(this.routePoints) ? this.routePoints : [];
    const serializedPoints = includeRoutePoints
        ? rawPoints.map(serializeRoutePoint).filter(Boolean)
        : null;
    const pointCount =
        typeof this.routePointsCount === 'number' && this.routePointsCount > 0
            ? this.routePointsCount
            : rawPoints.length;
    const summary = rawPoints.length > 0
        ? summarizeRoutePoints(rawPoints, { hadGpsGap: Boolean(this.routeHadGap) })
        : null;
    const distanceMeters =
        typeof this.distanceMeters === 'number'
            ? this.distanceMeters
            : (summary ? summary.distanceMeters : null);
    const routeStatus =
        this.routeStatus && this.routeStatus !== 'none'
            ? this.routeStatus
            : pointCount === 0
                ? 'none'
                : pointCount === 1 || this.routeHadGap
                    ? 'incomplete'
                    : 'complete';

    const out = {
        flightId: this.flightId,
        mongoId: String(this._id),
        deviceId: this.deviceId,
        missionCode: this.missionCode,
        missionTitle: this.missionTitle || null,
        destination: this.destination,
        startTime: this.startTime,
        endTime: this.endTime,
        dateTime: this.dateTime,
        startedAt: this.startedAt ? this.startedAt.toISOString() : null,
        endedAt: this.endedAt ? this.endedAt.toISOString() : null,
        durationSec: this.durationSec,
        maxAltitude: this.maxAltitude,
        maxSpeed: this.maxSpeed,
        minVoltage: this.minVoltage,
        batteryEndPct: this.batteryEndPct,
        outcome: this.outcome,
        storageType: this.storageType,
        waypoints: Array.isArray(this.waypoints) ? this.waypoints : [],
        trailPointsCount: this.trailPointsCount,
        payloadStatus: this.payloadStatus,
        routeStatus,
        distanceMeters,
        routePointsCount: pointCount,
        routeHadGap: Boolean(this.routeHadGap),
        hasRoute: pointCount > 0,
        startPoint: summary ? summary.startPoint : null,
        endPoint: summary ? summary.endPoint : null
    };
    if (includeRoutePoints) {
        out.routePoints = serializedPoints || [];
    }
    return out;
};

module.exports = mongoose.models.Flight || mongoose.model('Flight', flightSchema);
