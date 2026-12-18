'use strict';
const express = require('express');
const router = express.Router();

router.use(require('./api/authAndClasses'));
router.use(require('./api/broadcastAndStats'));
router.use(require('./api/materials'));
router.use(require('./api/checkSettingsAndPresets'));
router.use(require('./api/submissions'));

module.exports = router;
