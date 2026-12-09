'use strict';

const crypto = require('crypto');
const mongoose = require('mongoose');

function generateResetId(now = new Date()) {
    const y = now.getUTCFullYear();
    const m = String(now.getUTCMonth() + 1).padStart(2, '0');
    const d = String(now.getUTCDate()).padStart(2, '0');
    const rnd = crypto.randomBytes(4).toString('hex').toUpperCase();
    return `RST-${y}${m}${d}-${rnd}`;
}

const patientPasswordResetTokenSchema = new mongoose.Schema(
    {
        resetId: {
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
            index: true,
            maxlength: 48
        },
        email: {
            type: String,
            required: true,
            trim: true,
            lowercase: true,
            index: true,
            maxlength: 254
        },
        tokenHash: {
            type: String,
            required: true,
            unique: true,
            maxlength: 128
        },
        expiresAt: {
            type: Date,
            required: true
        },
        usedAt: {
            type: Date,
            default: null
        },
        requestIpHash: {
            type: String,
            default: null,
            maxlength: 128
        }
    },
    {
        timestamps: true,
        versionKey: false,
        collection: 'patient_password_reset_tokens'
    }
);

patientPasswordResetTokenSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
patientPasswordResetTokenSchema.index({ email: 1, usedAt: 1, createdAt: -1 });

const PatientPasswordResetToken =
    mongoose.models.PatientPasswordResetToken ||
    mongoose.model('PatientPasswordResetToken', patientPasswordResetTokenSchema);

module.exports = PatientPasswordResetToken;
module.exports.generateResetId = generateResetId;
