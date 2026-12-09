'use strict';

const crypto = require('crypto');
const mongoose = require('mongoose');

const MEDICINE_FORM_OPTIONS = Object.freeze([
    'tablet',
    'capsule',
    'syrup',
    'injection',
    'drops',
    'cream',
    'other'
]);

const QUANTITY_UNIT_OPTIONS = Object.freeze([
    'tablets',
    'capsules',
    'strips',
    'bottles',
    'packs',
    'units',
    'other'
]);

const MEDICINE_REQUEST_STATUSES = Object.freeze([
    'pending_review',
    'under_review',
    'approved',
    'rejected',
    'cancelled',
    'fulfilled'
]);

const REQUEST_ALLOWED_TRANSITIONS = Object.freeze({
    pending_review: new Set(['under_review', 'approved', 'rejected', 'cancelled']),
    under_review: new Set(['approved', 'rejected', 'cancelled']),
    approved: new Set(['fulfilled', 'cancelled']),
    rejected: new Set(),
    cancelled: new Set(),
    fulfilled: new Set()
});

const INDIAN_PIN_CODE_REGEX = /^[1-9]\d{5}$/;

function generateRequestId(now = new Date()) {
    const y = now.getUTCFullYear();
    const m = String(now.getUTCMonth() + 1).padStart(2, '0');
    const d = String(now.getUTCDate()).padStart(2, '0');
    const rand = crypto.randomBytes(3).toString('hex').toUpperCase();
    return `REQ-${y}${m}${d}-${rand}`;
}

const requestTimelineEntrySchema = new mongoose.Schema(
    {
        status: {
            type: String,
            enum: MEDICINE_REQUEST_STATUSES,
            required: true
        },
        message: {
            type: String,
            trim: true,
            maxlength: 240,
            required: true
        },
        actor: {
            type: String,
            trim: true,
            maxlength: 64,
            default: null
        },
        timestamp: {
            type: Date,
            required: true,
            default: Date.now
        }
    },
    { _id: false }
);

const medicineRequestSchema = new mongoose.Schema(
    {
        requestId: {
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
        medicineName: {
            type: String,
            required: true,
            trim: true,
            minlength: 2,
            maxlength: 120
        },
        strength: {
            type: String,
            trim: true,
            maxlength: 60,
            default: null
        },
        medicineForm: {
            type: String,
            enum: MEDICINE_FORM_OPTIONS,
            required: true
        },
        quantity: {
            type: Number,
            required: true,
            min: 1,
            max: 1000,
            validate: {
                validator: Number.isInteger,
                message: 'quantity must be a whole number.'
            }
        },
        quantityUnit: {
            type: String,
            enum: QUANTITY_UNIT_OPTIONS,
            required: true
        },
        instructions: {
            type: String,
            trim: true,
            maxlength: 400,
            default: null
        },
        deliveryAddress: {
            type: String,
            required: true,
            trim: true,
            minlength: 5,
            maxlength: 240
        },
        locality: {
            type: String,
            required: true,
            trim: true,
            minlength: 2,
            maxlength: 100
        },
        pinCode: {
            type: String,
            required: true,
            trim: true,
            validate: {
                validator: (v) => INDIAN_PIN_CODE_REGEX.test(String(v || '')),
                message: 'pinCode must be a valid 6-digit Indian PIN code.'
            }
        },
        landmark: {
            type: String,
            trim: true,
            maxlength: 120,
            default: null
        },
        status: {
            type: String,
            enum: MEDICINE_REQUEST_STATUSES,
            default: 'pending_review'
        },
        deliveryId: {
            type: String,
            trim: true,
            maxlength: 48,
            default: null,
            index: true
        },
        timeline: {
            type: [requestTimelineEntrySchema],
            default: []
        }
    },
    {
        timestamps: true,
        versionKey: false,
        collection: 'medicine_requests'
    }
);

medicineRequestSchema.index({ patientId: 1, createdAt: -1 });
medicineRequestSchema.index({ status: 1, createdAt: -1 });
medicineRequestSchema.index({ createdAt: -1, requestId: -1 });
medicineRequestSchema.index({ medicineName: 1, createdAt: -1 });

medicineRequestSchema.methods.toPatientJson = function toPatientJson() {
    return {
        requestId: this.requestId,
        medicineName: this.medicineName,
        strength: this.strength || null,
        medicineForm: this.medicineForm,
        quantity: this.quantity,
        quantityUnit: this.quantityUnit,
        instructions: this.instructions || null,
        deliveryAddress: this.deliveryAddress,
        locality: this.locality,
        pinCode: this.pinCode,
        landmark: this.landmark || null,
        status: this.status,
        deliveryId: this.deliveryId || null,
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

medicineRequestSchema.methods.toOperatorJson = function toOperatorJson(patientSummary = null) {
    return {
        requestId: this.requestId,
        patientId: this.patientId,
        patientDisplayName: patientSummary && patientSummary.displayName ? patientSummary.displayName : null,
        patientPhoneMasked: patientSummary && patientSummary.phoneMasked ? patientSummary.phoneMasked : null,
        medicineName: this.medicineName,
        strength: this.strength || null,
        medicineForm: this.medicineForm,
        quantity: this.quantity,
        quantityUnit: this.quantityUnit,
        instructions: this.instructions || null,
        deliveryAddress: this.deliveryAddress,
        locality: this.locality,
        pinCode: this.pinCode,
        landmark: this.landmark || null,
        status: this.status,
        deliveryId: this.deliveryId || null,
        timeline: Array.isArray(this.timeline)
            ? this.timeline.map((t) => ({
                status: t.status,
                message: t.message,
                actor: t.actor || null,
                timestamp: t.timestamp ? new Date(t.timestamp).toISOString() : null
            }))
            : [],
        createdAt: this.createdAt ? this.createdAt.toISOString() : null,
        updatedAt: this.updatedAt ? this.updatedAt.toISOString() : null
    };
};

const MedicineRequest =
    mongoose.models.MedicineRequest ||
    mongoose.model('MedicineRequest', medicineRequestSchema);

module.exports = MedicineRequest;
module.exports.MEDICINE_FORM_OPTIONS = MEDICINE_FORM_OPTIONS;
module.exports.QUANTITY_UNIT_OPTIONS = QUANTITY_UNIT_OPTIONS;
module.exports.MEDICINE_REQUEST_STATUSES = MEDICINE_REQUEST_STATUSES;
module.exports.REQUEST_ALLOWED_TRANSITIONS = REQUEST_ALLOWED_TRANSITIONS;
module.exports.INDIAN_PIN_CODE_REGEX = INDIAN_PIN_CODE_REGEX;
module.exports.generateRequestId = generateRequestId;
