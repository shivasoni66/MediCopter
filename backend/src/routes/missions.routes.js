'use strict';

const express = require('express');

function createMissionsRoutes({ missionController, requireDb }) {
    const router = express.Router();

    router.use(requireDb);
    router.get('/', missionController.listMissions);
    router.post('/', missionController.createMission);
    router.get('/:id', missionController.getMissionById);
    router.put('/:id', missionController.updateMission);
    router.delete('/:id', missionController.deleteMission);

    return router;
}

module.exports = {
    createMissionsRoutes
};
