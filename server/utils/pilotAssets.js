'use strict';

const fs = require('node:fs');
const path = require('node:path');
const db = require('../db');

function getPilotAssetsDir() {
  if (process.env.PILOT_ASSETS_DIR) {
    return path.resolve(process.env.PILOT_ASSETS_DIR);
  }
  return path.join(db.referencesDir, 'pilot');
}

function resolvePilotAsset(filename) {
  const safeName = path.basename(String(filename || ''));
  if (!safeName) return null;
  const baseDir = getPilotAssetsDir();
  const fullPath = path.resolve(baseDir, safeName);
  if (!fullPath.startsWith(baseDir + path.sep) || !fs.existsSync(fullPath)) {
    return null;
  }
  return fullPath;
}

module.exports = {
  getPilotAssetsDir,
  resolvePilotAsset
};
