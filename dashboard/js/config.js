/**
 * Central Production Configuration for MEDICOPTER Dashboard Frontend
 *
 * Non-secret backend service endpoints and default aircraft identifier.
 * NEVER store DEVICE_TOKEN, OPERATOR_TOKEN, or session secrets in this file.
 */
(function (global) {
    'use strict';

    global.MEDICOPTER_CONFIG = Object.freeze({
        PRODUCTION_API_URL: 'https://medicopter-backend.onrender.com',
        PRODUCTION_SOCKET_URL: 'https://medicopter-backend.onrender.com',
        LOCAL_CAMERA_STREAM_URL: 'http://medicopter-cam.local:81/stream',
        DEFAULT_DEVICE_ID: 'MEDICOPTER-01',
        SETTINGS_SCHEMA_VERSION: 2
    });
})(window);
