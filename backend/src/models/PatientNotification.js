'use strict';

const crypto = require('crypto');
const mongoose = require('mongoose');

const NOTIFICATION_SEVERITY_OPTIONS = Object.freeze(['info', 'success', 'warning', 'alert']);

function generateNotificationId(now = new Date()) {
    const y = now.getUTCFullYear();
    const m = String(now.getUTCMonth() + 1).padStart(2, '0');
    const d = String(now.getUTCDate()).padStart(2, '0');
    const rand = crypto.randomBytes(4).toString('hex').toUpperCase();
    return `NTF-${y}${m}${d}-${rand}`;
}

const patientNotificationSchema = new mongoose.Schema(
    {
        notificationId: {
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
            maxlength: 48,
            index: true
        },
        dedupKey: {
            type: String,
            trim: true,
            maxlength: 120,
            default: null
        },
        title: {
            type: String,
            required: true,
            trim: true,
            maxlength: 140
        },
        message: {
            type: String,
            required: true,
            trim: true,
            maxlength: 400
        },
        severity: {
            type: String,
            enum: NOTIFICATION_SEVERITY_OPTIONS,
            default: 'info'
        },
        deliveryId: {
            type: String,
            trim: true,
            maxlength: 48,
            default: null
        },
        requestId: {
            type: String,
            trim: true,
            maxlength: 48,
            default: null
        },
        isRead: {
            type: Boolean,
            default: false
        },
        readAt: {
            type: Date,
            default: null
        }
    },
    {
        timestamps: true,
        versionKey: false,
        collection: 'patient_notifications'
    }
);

patientNotificationSchema.index({ patientId: 1, createdAt: -1 });
patientNotificationSchema.index({ patientId: 1, isRead: 1 });
patientNotificationSchema.index(
    { patientId: 1, dedupKey: 1 },
    {
        unique: true,
        partialFilterExpression: { dedupKey: { $type: 'string' } }
    }
);

patientNotificationSchema.methods.toPatientJson = function toPatientJson() {
    return {
        notificationId: this.notificationId,
        title: this.title,
        message: this.message,
        severity: this.severity || 'info',
        deliveryId: this.deliveryId || null,
        requestId: this.requestId || null,
        isRead: Boolean(this.isRead),
        readAt: this.readAt ? this.readAt.toISOString() : null,
        timestamp: this.createdAt ? this.createdAt.toISOString() : new Date().toISOString()
    };
};

const PatientNotification =
    mongoose.models.PatientNotification ||
    mongoose.model('PatientNotification', patientNotificationSchema);

module.exports = PatientNotification;
module.exports.NOTIFICATION_SEVERITY_OPTIONS = NOTIFICATION_SEVERITY_OPTIONS;
module.exports.generateNotificationId = generateNotificationId;
