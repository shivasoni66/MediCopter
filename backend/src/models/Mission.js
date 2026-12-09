'use strict';

const mongoose = require('mongoose');
const {
    createRoutePointSchema,
    serializeRoutePoint,
    summarizeRoutePoints
} = require('../utils/flight-route');

const waypointSchema = new mongoose.Schema(
    {
        lat: { type: Number, required: true, min: -90, max: 90 },
        lng: { type: Number, required: true, min: -180, max: 180 },
        label: { type: String, trim: true, maxlength: 120, default: 'Waypoint' }
    },
    { _id: false }
);

const missionEventSchema = new mongoose.Schema(
    {
        time: { type: String, required: true },
        timestamp: { type: String, default: null },
        stage: { type: String, trim: true, maxlength: 60, default: 'Config' },
        message: { type: String, trim: true, maxlength: 500, required: true }
    },
    { _id: false }
);

const missionSchema = new mongoose.Schema(
    {
        missionId: { type: String, required: true, unique: true, trim: true, maxlength: 40 },
        deviceId: { type: String, trim: true, maxlength: 64, default: 'MEDICOPTER-01' },
        title: { type: String, required: true, trim: true, minlength: 1, maxlength: 140 },
        destinationName: { type: String, required: true, trim: true, minlength: 1, maxlength: 140 },
        lat: { type: Number, required: true, min: -90, max: 90 },
        lng: { type: Number, required: true, min: -180, max: 180 },
        payloadName: { type: String, required: true, trim: true, minlength: 1, maxlength: 140 },
        priority: { type: String, enum: ['Critical', 'Urgent', 'Routine'], default: 'Urgent' },
        status: {
            type: String,
            enum: ['Saved Config', 'Pending', 'Active', 'Completed', 'Cancelled'],
            default: 'Saved Config'
        },
        storageType: { type: String, default: 'MongoDB Atlas' },
        waypoints: { type: [waypointSchema], default: [] },
        events: { type: [missionEventSchema], default: [] },
        startedAt: { type: Date, default: null },
        endedAt: { type: Date, default: null },
        flightId: { type: String, trim: true, maxlength: 48, default: null },
        routeStatus: {
            type: String,
            enum: ['none', 'recording', 'complete', 'incomplete'],
            default: 'none'
        },
        routeDistanceMeters: { type: Number, default: null },
        routePointCount: { type: Number, default: 0, min: 0 },
        routeMaxAltitude: { type: Number, default: null },
        routeMaxSpeed: { type: Number, default: null },
        routeHadGap: { type: Boolean, default: false },
        routePoints: { type: [createRoutePointSchema(mongoose)], default: [] }
    },
    {
        timestamps: true,
        versionKey: false
    }
);

missionSchema.index({ deviceId: 1, createdAt: -1 });
missionSchema.index({ createdAt: -1 });

missionSchema.methods.toApiJson = function toApiJson() {
    const rawPointsCount = Array.isArray(this.routePoints) ? this.routePoints.length : 0;
    const pointCount = typeof this.routePointCount === 'number' && this.routePointCount > 0 ? this.routePointCount : rawPointsCount;
    return {
        id: this.missionId,
        mongoId: String(this._id),
        deviceId: this.deviceId,
        title: this.title,
        destinationName: this.destinationName,
        lat: this.lat,
        lng: this.lng,
        payloadName: this.payloadName,
        priority: this.priority,
        status: this.status,
        storageType: this.storageType,
        waypoints: Array.isArray(this.waypoints) ? this.waypoints : [],
        events: Array.isArray(this.events) ? this.events : [],
        startedAt: this.startedAt ? this.startedAt.toISOString() : null,
        endedAt: this.endedAt ? this.endedAt.toISOString() : null,
        flightId: this.flightId || null,
        routeStatus: this.routeStatus || (pointCount > 0 ? 'complete' : 'none'),
        routeDistanceMeters: typeof this.routeDistanceMeters === 'number' ? this.routeDistanceMeters : null,
        routePointCount: pointCount,
        routeMaxAltitude: typeof this.routeMaxAltitude === 'number' ? this.routeMaxAltitude : null,
        routeMaxSpeed: typeof this.routeMaxSpeed === 'number' ? this.routeMaxSpeed : null,
        hasRoute: pointCount > 0,
        createdAt: this.createdAt ? this.createdAt.toISOString() : null,
        updatedAt: this.updatedAt ? this.updatedAt.toISOString() : null
    };
};

missionSchema.methods.toRouteJson = function toRouteJson() {
    const points = Array.isArray(this.routePoints) ? this.routePoints.map(serializeRoutePoint).filter(Boolean) : [];
    const summary = summarizeRoutePoints(points, {
        hadGpsGap: Boolean(this.routeHadGap),
        existingRouteStatus: this.routeStatus === 'recording' ? 'recording' : null
    });
    const durationSec =
        this.startedAt && this.endedAt
            ? Math.max(1, Math.round((this.endedAt.getTime() - this.startedAt.getTime()) / 1000))
            : null;
    return {
        id: this.missionId,
        missionId: this.missionId,
        flightId: this.flightId || null,
        deviceId: this.deviceId,
        title: this.title,
        destinationName: this.destinationName,
        status: this.status,
        createdAt: this.createdAt ? this.createdAt.toISOString() : null,
        startedAt: this.startedAt ? this.startedAt.toISOString() : null,
        endedAt: this.endedAt ? this.endedAt.toISOString() : null,
        durationSec,
        routeStatus: summary.routeStatus,
        routeHadGap: Boolean(this.routeHadGap),
        distanceMeters: summary.distanceMeters,
        pointCount: summary.pointCount,
        maxAltitude: summary.maxAltitude !== null ? summary.maxAltitude : (typeof this.routeMaxAltitude === 'number' ? this.routeMaxAltitude : null),
        maxSpeed: summary.maxSpeed !== null ? summary.maxSpeed : (typeof this.routeMaxSpeed === 'number' ? this.routeMaxSpeed : null),
        startPoint: summary.startPoint,
        endPoint: summary.endPoint,
        routePoints: points
    };
};

module.exports = mongoose.models.Mission || mongoose.model('Mission', missionSchema);
