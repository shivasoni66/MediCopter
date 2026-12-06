'use strict';

const SENSITIVE_PATTERNS = [
    /(mongodb(?:\+srv)?:\/\/[^:\s]+:)([^@\s]+)(@)/gi,
    /((?:bearer|token|password|secret|device_token|camera_token)\s*[:=]\s*)([^\s,;]+)/gi
];

function redactSensitive(input) {
    if (input === null || input === undefined) return '';
    let text = typeof input === 'string' ? input : JSON.stringify(input);
    for (const pattern of SENSITIVE_PATTERNS) {
        text = text.replace(pattern, (match, prefix, _secret, suffix) => {
            if (suffix !== undefined) return `${prefix}[REDACTED]${suffix}`;
            return `${prefix}[REDACTED]`;
        });
    }
    return text;
}

function createLogger(scope = 'medicopter-backend') {
    const isSilent = () => process.env.LOG_LEVEL === 'silent';

    function write(level, message, meta) {
        if (isSilent() && level !== 'error') return;
        const entry = {
            ts: new Date().toISOString(),
            level,
            scope,
            msg: redactSensitive(message)
        };
        if (meta && typeof meta === 'object') {
            const safeMeta = {};
            for (const [k, v] of Object.entries(meta)) {
                if (/token|password|secret|uri|authorization|cookie|private_?key|credential/i.test(k)) {
                    safeMeta[k] = '[REDACTED]';
                } else {
                    safeMeta[k] = typeof v === 'string' ? redactSensitive(v) : v;
                }
            }
            entry.meta = safeMeta;
        }
        const line = JSON.stringify(entry);
        if (level === 'error') {
            console.error(line);
        } else if (level === 'warn') {
            console.warn(line);
        } else {
            console.log(line);
        }
    }

    return {
        info: (msg, meta) => write('info', msg, meta),
        warn: (msg, meta) => write('warn', msg, meta),
        error: (msg, meta) => write('error', msg, meta),
        debug: (msg, meta) => {
            if (process.env.NODE_ENV !== 'production') write('debug', msg, meta);
        },
        redactSensitive
    };
}

module.exports = {
    createLogger,
    redactSensitive
};
