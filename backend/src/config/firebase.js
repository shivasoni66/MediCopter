'use strict';

const admin = require('firebase-admin');
const { createLogger } = require('../utils/logger');

const log = createLogger('firebase-admin');
let appSeq = 0;

function createFirebaseManager(config, { firebaseAuthOverride = null } = {}) {
    let firebaseApp = null;
    let firebaseAuth = null;
    let status = 'unconfigured';
    let lastError = null;

    if (firebaseAuthOverride && typeof firebaseAuthOverride.verifyIdToken === 'function') {
        firebaseAuth = firebaseAuthOverride;
        status = 'ready';
        return {
            getStatus: () => ({ configured: true, ready: true, status, error: null }),
            verifyIdToken: (idToken, checkRevoked = true) => firebaseAuth.verifyIdToken(idToken, checkRevoked),
            close: async () => { }
        };
    }

    const hasAllCreds = Boolean(
        config.firebaseProjectId &&
        config.firebaseClientEmail &&
        config.firebasePrivateKey
    );

    if (!hasAllCreds) {
        status = 'unconfigured';
        lastError = 'Firebase Admin credentials are not configured; patient authentication is locked.';
        log.warn('Firebase Admin not configured; patient authentication disabled (fail-closed)');
    } else {
        try {
            appSeq += 1;
            const appName = `medicopter-patient-${appSeq}`;
            firebaseApp = admin.initializeApp(
                {
                    credential: admin.credential.cert({
                        projectId: config.firebaseProjectId,
                        clientEmail: config.firebaseClientEmail,
                        privateKey: config.firebasePrivateKey
                    })
                },
                appName
            );
            firebaseAuth = firebaseApp.auth();
            status = 'ready';
            log.info('Firebase Admin initialized for patient authentication', {
                projectId: config.firebaseProjectId
            });
        } catch (err) {
            firebaseApp = null;
            firebaseAuth = null;
            status = 'error';
            lastError = log.redactSensitive(err && err.message ? err.message : 'Firebase initialization error');
            log.error('Failed to initialize Firebase Admin; patient authentication disabled (fail-closed)', {
                error: lastError
            });
        }
    }

    async function verifyIdToken(idToken, checkRevoked = true) {
        if (!firebaseAuth || status !== 'ready') {
            const err = new Error('Patient authentication service is not configured.');
            err.code = 'PATIENT_AUTH_UNCONFIGURED';
            throw err;
        }
        return firebaseAuth.verifyIdToken(idToken, checkRevoked);
    }

    async function close() {
        if (firebaseApp) {
            const appToClose = firebaseApp;
            firebaseApp = null;
            firebaseAuth = null;
            status = 'closed';
            try {
                await appToClose.delete();
            } catch (_) { }
        }
    }

    return {
        getStatus: () => ({
            configured: hasAllCreds,
            ready: status === 'ready' && Boolean(firebaseAuth),
            status,
            error: status === 'ready' ? null : lastError
        }),
        verifyIdToken,
        close
    };
}

module.exports = {
    createFirebaseManager
};
