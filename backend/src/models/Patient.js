'use strict';

const mongoose = require('mongoose');

const E164_REGEX = /^\+[1-9]\d{6,14}$/;

function normalizePhoneE164(raw) {
    if (typeof raw !== 'string') return null;
    const trimmed = raw.trim();
    if (!trimmed) return null;
    const compact = trimmed.replace(/[\s\-().]/g, '');
    if (!E164_REGEX.test(compact)) return null;
    return compact;
}

function maskPhoneNumber(phoneE164) {
    const normalized = normalizePhoneE164(phoneE164);
    if (!normalized) return 'Unavailable';
    if (normalized.length <= 7) {
        return `${normalized[0]}${'*'.repeat(Math.max(3, normalized.length - 3))}${normalized.slice(-2)}`;
    }
    const prefix = normalized.slice(0, 3);
    const suffix = normalized.slice(-4);
    const maskLen = Math.max(4, normalized.length - prefix.length - suffix.length);
    return `${prefix}${'*'.repeat(maskLen)}${suffix}`;
}

const patientSchema = new mongoose.Schema(
    {
        patientId: {
            type: String,
            required: true,
            unique: true,
            index: true,
            trim: true,
            minlength: 1,
            maxlength: 48
        },
        firebaseUid: {
            type: String,
            default: null,
            trim: true,
            maxlength: 128
        },
        phoneE164: {
            type: String,
            required: true,
            unique: true,
            index: true,
            trim: true,
            validate: {
                validator: (v) => E164_REGEX.test(String(v || '')),
                message: 'phoneE164 must be a valid E.164 international phone number.'
            }
        },
        displayName: {
            type: String,
            required: true,
            trim: true,
            minlength: 1,
            maxlength: 120
        },
        languagePref: {
            type: String,
            enum: ['en', 'hi'],
            default: 'en'
        },
        status: {
            type: String,
            enum: ['active', 'suspended'],
            default: 'active',
            index: true
        },
        lastLoginAt: {
            type: Date,
            default: null
        }
    },
    {
        timestamps: true,
        versionKey: false,
        collection: 'patients'
    }
);

// Partial unique index enforces 1:1 UID uniqueness while permitting multiple pre-created patients with firebaseUid: null
patientSchema.index(
    { firebaseUid: 1 },
    {
        unique: true,
        partialFilterExpression: { firebaseUid: { $type: 'string' } }
    }
);

patientSchema.pre('validate', function normalizeFields(next) {
    if (typeof this.phoneE164 === 'string') {
        const norm = normalizePhoneE164(this.phoneE164);
        if (norm) this.phoneE164 = norm;
    }
    if (this.firebaseUid === '') {
        this.firebaseUid = null;
    }
    next();
});

patientSchema.methods.toSafeProfileJson = function toSafeProfileJson() {
    return {
        patientId: this.patientId,
        displayName: this.displayName,
        phoneNumberMasked: maskPhoneNumber(this.phoneE164),
        languagePref: this.languagePref === 'hi' ? 'hi' : 'en'
    };
};

const Patient = mongoose.models.Patient || mongoose.model('Patient', patientSchema);

module.exports = Patient;
module.exports.E164_REGEX = E164_REGEX;
module.exports.normalizePhoneE164 = normalizePhoneE164;
module.exports.maskPhoneNumber = maskPhoneNumber;
