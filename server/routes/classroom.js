'use strict';
const express = require('express');
const router = express.Router();

router.use(require('./classroom/studentFlow'));
router.use(require('./classroom/templates'));
router.use(require('./classroom/batches'));

module.exports = router;
