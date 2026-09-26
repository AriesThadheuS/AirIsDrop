const express = require('express');
const router = express.Router();
const { syncUser, syncUserDirect, logoutUser } = require('../controllers/authController');
const { verifyFirebaseToken } = require('../middleware/authMiddleware');

router.post('/sync', syncUser);
router.post('/sync-user', syncUserDirect);
router.post('/logout', verifyFirebaseToken, logoutUser);

module.exports = router;
