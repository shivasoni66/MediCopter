'use strict';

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
        const deviceId = String((req.params && req.params.deviceId) || '').trim();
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
