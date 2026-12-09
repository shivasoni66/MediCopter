'use strict';

const express = require('express');

function createMissionsRoutes({ missionController, requireDb, requireOperatorAuth }) {
    const router = express.Router();

    if (requireOperatorAuth) router.use(requireOperatorAuth);
    router.use(requireDb);
    router.get('/', missionController.listMissions);
    router.post('/', missionController.createMission);
    router.get('/:id/route', missionController.getMissionRoute);
    router.get('/:id', missionController.getMissionById);
    router.put('/:id', missionController.updateMission);
    router.delete('/:id', missionController.deleteMission);

    return router;
}

module.exports = {
    createMissionsRoutes
};
