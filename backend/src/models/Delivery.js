'use strict';

const crypto = require('crypto');
const mongoose = require('mongoose');

const ACTIVE_DELIVERY_STATUSES = Object.freeze([
    'assigned',
    'approved',
    'dispatched',
    'in_transit',
    'arrived'
]);

const TERMINAL_DELIVERY_STATUSES = Object.freeze([
    'completed',
    'cancelled'
]);

const ALL_DELIVERY_STATUSES = Object.freeze([
    ...ACTIVE_DELIVERY_STATUSES,
    ...TERMINAL_DELIVERY_STATUSES
]);

const ALLOWED_STATUS_TRANSITIONS = Object.freeze({
    assigned: new Set(['approved', 'dispatched', 'in_transit', 'cancelled']),
    approved: new Set(['dispatched', 'in_transit', 'cancelled']),
    dispatched: new Set(['in_transit', 'arrived', 'completed', 'cancelled']),
    in_transit: new Set(['arrived', 'completed', 'cancelled']),
    arrived: new Set(['completed', 'cancelled']),
    completed: new Set(),
    cancelled: new Set()
});

function generateDeliveryId(now = new Date()) {
    const y = now.getUTCFullYear();
    const m = String(now.getUTCMonth() + 1).padStart(2, '0');
    const d = String(now.getUTCDate()).padStart(2, '0');
    const rand = crypto.randomBytes(3).toString('hex').toUpperCase();
    return `DEL-${y}${m}${d}-${rand}`;
}

const timelineEntrySchema = new mongoose.Schema(
    {
        status: { type: String, enum: ALL_DELIVERY_STATUSES, required: true },
        message: { type: String, trim: true, maxlength: 240, required: true },
        timestamp: { type: Date, required: true, default: Date.now }
    },
    { _id: false }
);

const deliverySchema = new mongoose.Schema(
    {
        deliveryId: {
            type: String,
            required: true,
            unique: true,
            trim: true,
            maxlength: 48
        },
        patientId: {
            type: String,
            required: true,
            trim: true,
            maxlength: 48
        },
        missionId: {
            type: String,
            required: true,
            index: true,
            trim: true,
            maxlength: 40
        },
        medicineRequestId: {
            type: String,
            trim: true,
            maxlength: 48,
            default: null
        },
        deviceId: {
            type: String,
            required: true,
            trim: true,
            maxlength: 64
        },
        title: {
            type: String,
            required: true,
            trim: true,
            minlength: 1,
            maxlength: 140
        },
        payloadSummary: {
            type: String,
            required: true,
            trim: true,
            minlength: 1,
            maxlength: 140
        },
        destinationName: {
            type: String,
            required: true,
            trim: true,
            minlength: 1,
            maxlength: 140
        },
        destinationLat: {
            type: Number,
            required: true,
            min: -90,
            max: 90
        },
        destinationLng: {
            type: Number,
            required: true,
            min: -180,
            max: 180
        },
        status: {
            type: String,
            enum: ALL_DELIVERY_STATUSES,
            default: 'assigned',
            index: true
        },
        assignedAt: {
            type: Date,
            required: true,
            default: Date.now
        },
        dispatchedAt: {
            type: Date,
            default: null
        },
        completedAt: {
            type: Date,
            default: null
        },
        cancelledAt: {
            type: Date,
            default: null
        },
        cancellationReason: {
            type: String,
            trim: true,
            maxlength: 240,
            default: null
        },
        lastKnownLat: {
            type: Number,
            min: -90,
            max: 90,
            default: null
        },
        lastKnownLng: {
            type: Number,
            min: -180,
            max: 180,
            default: null
        },
        lastKnownAt: {
            type: Date,
            default: null
        },
        timeline: {
            type: [timelineEntrySchema],
            default: []
        }
    },
    {
        timestamps: true,
        versionKey: false,
        collection: 'deliveries'
    }
);

// Prevent concurrent/duplicate active assignments for the same patient or physical aircraft
deliverySchema.index(
    { patientId: 1 },
    {
        name: 'uniq_active_patient_delivery',
        unique: true,
        partialFilterExpression: { status: { $in: ACTIVE_DELIVERY_STATUSES } }
    }
);

deliverySchema.index(
    { deviceId: 1 },
    {
        name: 'uniq_active_device_delivery',
        unique: true,
        partialFilterExpression: { status: { $in: ACTIVE_DELIVERY_STATUSES } }
    }
);

deliverySchema.index(
    { medicineRequestId: 1 },
    {
        name: 'uniq_active_request_delivery',
        unique: true,
        partialFilterExpression: {
            medicineRequestId: { $type: 'string' },
            status: { $in: ACTIVE_DELIVERY_STATUSES }
        }
    }
);

deliverySchema.index({ patientId: 1, updatedAt: -1 });
deliverySchema.index({ deviceId: 1, status: 1 });
deliverySchema.index({ updatedAt: -1 });
deliverySchema.index({ medicineRequestId: 1, updatedAt: -1 });

deliverySchema.methods.toOperatorJson = function toOperatorJson() {
    return {
        deliveryId: this.deliveryId,
        patientId: this.patientId,
        missionId: this.missionId,
        medicineRequestId: this.medicineRequestId || null,
        deviceId: this.deviceId,
        title: this.title,
        payloadSummary: this.payloadSummary,
        destination: {
            name: this.destinationName,
            lat: this.destinationLat,
            lng: this.destinationLng
        },
        status: this.status,
        assignedAt: this.assignedAt ? this.assignedAt.toISOString() : null,
        dispatchedAt: this.dispatchedAt ? this.dispatchedAt.toISOString() : null,
        completedAt: this.completedAt ? this.completedAt.toISOString() : null,
        cancelledAt: this.cancelledAt ? this.cancelledAt.toISOString() : null,
        cancellationReason: this.cancellationReason || null,
        timeline: Array.isArray(this.timeline)
            ? this.timeline.map((t) => ({
                status: t.status,
                message: t.message,
                timestamp: t.timestamp ? new Date(t.timestamp).toISOString() : null
            }))
            : [],
        createdAt: this.createdAt ? this.createdAt.toISOString() : null,
        updatedAt: this.updatedAt ? this.updatedAt.toISOString() : null
    };
};

const Delivery = mongoose.models.Delivery || mongoose.model('Delivery', deliverySchema);

module.exports = Delivery;
module.exports.ACTIVE_DELIVERY_STATUSES = ACTIVE_DELIVERY_STATUSES;
module.exports.TERMINAL_DELIVERY_STATUSES = TERMINAL_DELIVERY_STATUSES;
module.exports.ALL_DELIVERY_STATUSES = ALL_DELIVERY_STATUSES;
module.exports.ALLOWED_STATUS_TRANSITIONS = ALLOWED_STATUS_TRANSITIONS;
module.exports.generateDeliveryId = generateDeliveryId;
