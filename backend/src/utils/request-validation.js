'use strict';

function normalizeIdParam(rawValue, maxLen = 64) {
    if (typeof rawValue !== 'string') return null;
    const trimmed = rawValue.trim();
    if (!trimmed || trimmed.length > maxLen) return null;
    if (/[\s\x00-\x1f\x7f]/.test(trimmed)) return null;
    return trimmed;
}

module.exports = {
    normalizeIdParam
};
