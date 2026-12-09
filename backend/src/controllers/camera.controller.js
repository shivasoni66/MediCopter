'use strict';

const { normalizeIdParam } = require('../utils/request-validation');

function createCameraController({ cameraService }) {
    function listCameras(_req, res) {
        const list = cameraService.getCameraList();
        return res.status(200).json({
            ok: true,
            cameraConfigured: list.cameraConfigured,
            viewerLimits: list.viewerLimits,
            cameras: list.cameras
        });
    }

    function getCameraStatus(req, res) {
        const deviceId = normalizeIdParam(req.params && req.params.deviceId, 64);
        if (!deviceId) {
            return res.status(400).json({
                ok: false,
                code: 'VALIDATION_ERROR',
                error: 'Invalid deviceId parameter.'
            });
        }
        const status = cameraService.getCameraStatus(deviceId);
        if (!status) {
            return res.status(404).json({
                ok: false,
                code: 'CAMERA_NOT_FOUND',
                error: `Camera '${deviceId}' is not registered.`
            });
        }
        return res.status(200).json({
            ok: true,
            camera: status
        });
    }

    return {
        listCameras,
        getCameraStatus
    };
}

module.exports = {
    createCameraController
};
