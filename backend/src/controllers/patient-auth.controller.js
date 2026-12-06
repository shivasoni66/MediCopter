'use strict';

function createPatientAuthController() {
    function getMe(req, res) {
        const patient = req.patient;
        return res.status(200).json({
            ok: true,
            patient: patient.toSafeProfileJson()
        });
    }

    return {
        getMe
    };
}

module.exports = {
    createPatientAuthController
};
