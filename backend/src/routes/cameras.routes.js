'use strict';

const express = require('express');

function createCamerasRoutes({ cameraController, requireOperatorAuth }) {
    const router = express.Router();
    router.use(requireOperatorAuth);

    router.get('/', cameraController.listCameras);
    router.get('/:deviceId/status', cameraController.getCameraStatus);

    return router;
}

module.exports = {
    createCamerasRoutes
};
