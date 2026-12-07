'use strict';

const mongoose = require('mongoose');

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
        missionId: { type: String, required: true, unique: true, index: true, trim: true, maxlength: 40 },
        deviceId: { type: String, trim: true, maxlength: 64, default: 'MEDICOPTER-01', index: true },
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
        events: { type: [missionEventSchema], default: [] }
    },
    {
        timestamps: true,
        versionKey: false
    }
);

missionSchema.index({ deviceId: 1, createdAt: -1 });
missionSchema.index({ createdAt: -1 });

missionSchema.methods.toApiJson = function toApiJson() {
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
        createdAt: this.createdAt ? this.createdAt.toISOString() : null,
        updatedAt: this.updatedAt ? this.updatedAt.toISOString() : null
    };
};

module.exports = mongoose.models.Mission || mongoose.model('Mission', missionSchema);
