'use strict';

const crypto = require('crypto');
const mongoose = require('mongoose');

const E164_REGEX = /^\+[1-9]\d{6,14}$/;
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

function normalizeEmail(raw) {
    if (typeof raw !== 'string') return null;
    const clean = raw.trim().toLowerCase();
    if (!clean || clean.length > 254 || !EMAIL_REGEX.test(clean)) return null;
    return clean;
}

function generatePatientId(now = new Date()) {
    const y = now.getUTCFullYear();
    const m = String(now.getUTCMonth() + 1).padStart(2, '0');
    const d = String(now.getUTCDate()).padStart(2, '0');
    const rnd = crypto.randomBytes(3).toString('hex').toUpperCase();
    return `PAT-${y}${m}${d}-${rnd}`;
}

function normalizePhoneE164(raw) {
    if (typeof raw !== 'string') return null;
    const trimmed = raw.trim();
    if (!trimmed) return null;
    const compact = trimmed.replace(/[\s\-().]/g, '');
    if (!E164_REGEX.test(compact)) return null;
    return compact;
}

function parsePhoneWithCountryCode(phoneNumber, countryCode = '') {
    const rawPhone = typeof phoneNumber === 'string' ? phoneNumber.trim() : '';
    const rawCode = typeof countryCode === 'string' ? countryCode.trim() : '';
    if (!rawPhone) return null;

    const compactPhone = rawPhone.replace(/[\s\-().]/g, '');
    if (compactPhone.startsWith('+')) {
        const direct = normalizePhoneE164(compactPhone);
        if (!direct) return null;
        if (rawCode) {
            const codeDigits = rawCode.replace(/\D/g, '');
            if (codeDigits && !direct.startsWith(`+${codeDigits}`)) {
                return null;
            }
        }
        return direct;
    }

    const phoneDigits = compactPhone.replace(/\D/g, '').replace(/^0+/, '');
    if (!phoneDigits) return null;

    const codeDigits = rawCode.replace(/\D/g, '');
    if (!codeDigits) {
        return null;
    }

    return normalizePhoneE164(`+${codeDigits}${phoneDigits}`);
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
            trim: true,
            minlength: 1,
            maxlength: 48
        },
        email: {
            type: String,
            default: undefined,
            trim: true,
            lowercase: true,
            maxlength: 254,
            validate: {
                validator: (v) => v === undefined || EMAIL_REGEX.test(String(v || '')),
                message: 'email must be a valid email address.'
            }
        },
        passwordHash: {
            type: String,
            default: undefined,
            select: false
        },
        role: {
            type: String,
            enum: ['patient'],
            default: 'patient',
            immutable: true
        },
        phoneE164: {
            type: String,
            default: undefined,
            trim: true,
            validate: {
                validator: (v) => v === undefined || E164_REGEX.test(String(v || '')),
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

patientSchema.index(
    { email: 1 },
    {
        unique: true,
        partialFilterExpression: { email: { $type: 'string' } },
        name: 'uniq_patient_email'
    }
);

patientSchema.index(
    { phoneE164: 1 },
    {
        unique: true,
        partialFilterExpression: { phoneE164: { $type: 'string' } },
        name: 'uniq_patient_phone_e164'
    }
);

patientSchema.pre('validate', function normalizeFields(next) {
    if (typeof this.email === 'string') {
        const normEmail = normalizeEmail(this.email);
        if (normEmail) this.email = normEmail;
    } else if (this.email === null) {
        this.email = undefined;
    }

    if (typeof this.phoneE164 === 'string') {
        const normPhone = normalizePhoneE164(this.phoneE164);
        if (normPhone) this.phoneE164 = normPhone;
    } else if (this.phoneE164 === null) {
        this.phoneE164 = undefined;
    }

    this.role = 'patient';
    next();
});

patientSchema.methods.toSafeProfileJson = function toSafeProfileJson() {
    return {
        patientId: this.patientId,
        displayName: this.displayName,
        email: this.email || null,
        ...(this.phoneE164 ? { phoneNumberMasked: maskPhoneNumber(this.phoneE164) } : {}),
        role: 'patient',
        languagePref: this.languagePref === 'hi' ? 'hi' : 'en'
    };
};

const Patient = mongoose.models.Patient || mongoose.model('Patient', patientSchema);

module.exports = Patient;
module.exports.EMAIL_REGEX = EMAIL_REGEX;
module.exports.E164_REGEX = E164_REGEX;
module.exports.normalizeEmail = normalizeEmail;
module.exports.generatePatientId = generatePatientId;
module.exports.normalizePhoneE164 = normalizePhoneE164;
module.exports.parsePhoneWithCountryCode = parsePhoneWithCountryCode;
module.exports.maskPhoneNumber = maskPhoneNumber;
