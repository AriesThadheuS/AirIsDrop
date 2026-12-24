const express = require('express');
const router = express.Router();
const verifyToken = require('../middleware/verifyToken');
const { createAuditLog, getAuditLogs } = require('../controllers/auditController');

router.post('/', verifyToken, createAuditLog);
router.get('/', verifyToken, getAuditLogs);

module.exports = router;
