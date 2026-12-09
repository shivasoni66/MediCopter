'use strict';

const mongoose = require('mongoose');

const alertSchema = new mongoose.Schema(
    {
        alertId: { type: String, required: true, unique: true, trim: true, maxlength: 48 },
        deviceId: { type: String, required: true, trim: true, maxlength: 64 },
        condKey: { type: String, default: null, trim: true, maxlength: 80 },
        level: { type: String, enum: ['info', 'warning', 'critical'], required: true, default: 'info' },
        title: { type: String, required: true, trim: true, maxlength: 140 },
        message: { type: String, required: true, trim: true, maxlength: 500 },
        relatedHardware: { type: String, trim: true, maxlength: 120, default: 'Flight System' },
        relatedMission: { type: String, trim: true, maxlength: 64, default: 'None' },
        time: { type: String, required: true },
        resolved: { type: Boolean, default: false },
        resolvedAt: { type: String, default: null },
        resolvedDate: { type: Date, default: null },
        read: { type: Boolean, default: false },
        readAt: { type: Date, default: null }
    },
    {
        timestamps: true,
        versionKey: false
    }
);

alertSchema.index({ createdAt: -1 });
alertSchema.index({ resolved: 1, read: 1, createdAt: -1 });
alertSchema.index({ deviceId: 1, createdAt: -1 });
alertSchema.index({ deviceId: 1, condKey: 1, resolved: 1 });

alertSchema.methods.toApiJson = function toApiJson() {
    return {
        id: this.alertId,
        mongoId: String(this._id),
        deviceId: this.deviceId,
        condKey: this.condKey,
        level: this.level,
        title: this.title,
        message: this.message,
        relatedHardware: this.relatedHardware,
        relatedMission: this.relatedMission,
        time: this.time,
        resolved: this.resolved,
        resolvedAt: this.resolvedAt,
        resolvedDate: this.resolvedDate ? this.resolvedDate.toISOString() : null,
        read: this.read,
        readAt: this.readAt ? this.readAt.toISOString() : null,
        createdAt: this.createdAt ? this.createdAt.toISOString() : null
    };
};

module.exports = mongoose.models.Alert || mongoose.model('Alert', alertSchema);
