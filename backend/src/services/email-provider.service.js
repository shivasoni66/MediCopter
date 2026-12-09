'use strict';

const { createLogger } = require('../utils/logger');

const log = createLogger('email-provider');

function createEmailProvider(config = {}, { override = null } = {}) {
    if (override && typeof override.sendPasswordReset === 'function') {
        return {
            getStatus() {
                if (typeof override.getStatus === 'function') {
                    return override.getStatus();
                }
                return { configured: true, provider: override.providerName || 'custom_override' };
            },
            sendPasswordReset: override.sendPasswordReset
        };
    }

    const rawProvider = String(config.emailProvider || 'disabled').trim().toLowerCase();

    function getStatus() {
        if (!rawProvider || rawProvider === 'disabled' || rawProvider === 'none') {
            return { configured: false, provider: 'disabled' };
        }
        if (rawProvider === 'dev_console') {
            if (config.isProduction) {
                return { configured: false, provider: 'disabled_in_prod' };
            }
            return { configured: true, provider: 'dev_console' };
        }
        if (rawProvider === 'resend') {
            const configured = Boolean(config.emailApiKey && config.emailFrom);
            return { configured, provider: 'resend' };
        }
        if (rawProvider === 'sendgrid') {
            const configured = Boolean(config.emailApiKey && config.emailFrom);
            return { configured, provider: 'sendgrid' };
        }
        if (rawProvider === 'webhook') {
            const configured = Boolean(config.emailWebhookUrl);
            return { configured, provider: 'webhook' };
        }
        return { configured: false, provider: rawProvider };
    }

    async function sendPasswordReset({ toEmail, resetToken, expiresInSec = 900 }) {
        const status = getStatus();
        if (!status.configured) {
            return {
                ok: false,
                statusCode: 503,
                code: 'EMAIL_PROVIDER_UNCONFIGURED',
                error: 'Password reset requires an email delivery provider configured on the server.'
            };
        }

        const minutes = Math.max(1, Math.round(expiresInSec / 60));
        const subject = 'MEDICOPTER Patient Account — Password Reset Code';
        const textBody =
            `You requested a password reset for your MEDICOPTER patient account.\n\n` +
            `Reset token: ${resetToken}\n` +
            `This token expires in ${minutes} minute(s) and can only be used once.\n\n` +
            `If you did not request this reset, you can safely ignore this message.`;

        if (status.provider === 'dev_console') {
            log.info('DEV-ONLY password reset email dispatched (never for production)', {
                toDomain: String(toEmail).split('@')[1] || 'unknown',
                expiresInSec
            });
            return { ok: true, provider: 'dev_console' };
        }

        try {
            if (status.provider === 'resend') {
                const res = await fetch('https://api.resend.com/emails', {
                    method: 'POST',
                    headers: {
                        Authorization: `Bearer ${config.emailApiKey}`,
                        'Content-Type': 'application/json'
                    },
                    body: JSON.stringify({
                        from: config.emailFrom,
                        to: [toEmail],
                        subject,
                        text: textBody
                    })
                });
                if (!res.ok) {
                    const errTxt = await res.text().catch(() => '');
                    log.error('Resend email dispatch failed', { status: res.status, detail: log.redactSensitive(errTxt.slice(0, 180)) });
                    return { ok: false, statusCode: 502, code: 'EMAIL_DELIVERY_FAILED', error: 'Unable to send password reset email right now.' };
                }
                return { ok: true, provider: 'resend' };
            }

            if (status.provider === 'sendgrid') {
                const res = await fetch('https://api.sendgrid.com/v3/mail/send', {
                    method: 'POST',
                    headers: {
                        Authorization: `Bearer ${config.emailApiKey}`,
                        'Content-Type': 'application/json'
                    },
                    body: JSON.stringify({
                        personalizations: [{ to: [{ email: toEmail }] }],
                        from: { email: config.emailFrom },
                        subject,
                        content: [{ type: 'text/plain', value: textBody }]
                    })
                });
                if (!res.ok) {
                    log.error('SendGrid email dispatch failed', { status: res.status });
                    return { ok: false, statusCode: 502, code: 'EMAIL_DELIVERY_FAILED', error: 'Unable to send password reset email right now.' };
                }
                return { ok: true, provider: 'sendgrid' };
            }

            if (status.provider === 'webhook') {
                const headers = { 'Content-Type': 'application/json' };
                if (config.emailWebhookToken) {
                    headers.Authorization = `Bearer ${config.emailWebhookToken}`;
                }
                const res = await fetch(config.emailWebhookUrl, {
                    method: 'POST',
                    headers,
                    body: JSON.stringify({
                        to: toEmail,
                        from: config.emailFrom || undefined,
                        subject,
                        text: textBody,
                        resetToken,
                        expiresInSec
                    })
                });
                if (!res.ok) {
                    log.error('Webhook email dispatch failed', { status: res.status });
                    return { ok: false, statusCode: 502, code: 'EMAIL_DELIVERY_FAILED', error: 'Unable to send password reset email right now.' };
                }
                return { ok: true, provider: 'webhook' };
            }
        } catch (err) {
            log.error('Email provider network error', { provider: status.provider, error: log.redactSensitive(err.message) });
            return {
                ok: false,
                statusCode: 502,
                code: 'EMAIL_DELIVERY_FAILED',
                error: 'Unable to reach email delivery gateway right now.'
            };
        }

        return {
            ok: false,
            statusCode: 503,
            code: 'EMAIL_PROVIDER_UNCONFIGURED',
            error: 'Unsupported email delivery provider configuration.'
        };
    }

    return {
        getStatus,
        sendPasswordReset
    };
}

module.exports = {
    createEmailProvider
};
