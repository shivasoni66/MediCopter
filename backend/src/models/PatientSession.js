'use strict';

const crypto = require('crypto');
const mongoose = require('mongoose');

function generateSessionId(now = new Date()) {
    const y = now.getUTCFullYear();
    const m = String(now.getUTCMonth() + 1).padStart(2, '0');
    const d = String(now.getUTCDate()).padStart(2, '0');
    const rand = crypto.randomBytes(6).toString('hex').toUpperCase();
    return `SES-${y}${m}${d}-${rand}`;
}

function generateFamilyId() {
    return `FAM-${crypto.randomBytes(8).toString('hex').toUpperCase()}`;
}

const patientSessionSchema = new mongoose.Schema(
    {
        sessionId: {
            type: String,
            required: true,
            unique: true,
            trim: true,
            maxlength: 64
        },
        familyId: {
            type: String,
            required: true,
            trim: true,
            maxlength: 64,
            index: true
        },
        patientId: {
            type: String,
            required: true,
            trim: true,
            maxlength: 48,
            index: true
        },
        currentTokenHash: {
            type: String,
            required: true,
            trim: true,
            maxlength: 128
        },
        usedTokenHashes: {
            type: [String],
            default: []
        },
        expiresAt: {
            type: Date,
            required: true
        },
        lastRefreshedAt: {
            type: Date,
            default: null
        },
        revokedAt: {
            type: Date,
            default: null,
            index: true
        },
        revokeReason: {
            type: String,
            trim: true,
            maxlength: 64,
            default: null
        }
    },
    {
        timestamps: true,
        versionKey: false,
        collection: 'patient_sessions'
    }
);

patientSessionSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 604800 });
patientSessionSchema.index({ patientId: 1, revokedAt: 1, expiresAt: -1 });

const PatientSession =
    mongoose.models.PatientSession ||
    mongoose.model('PatientSession', patientSessionSchema);

module.exports = PatientSession;
module.exports.generateSessionId = generateSessionId;
module.exports.generateFamilyId = generateFamilyId;
