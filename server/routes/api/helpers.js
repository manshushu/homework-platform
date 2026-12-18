'use strict';
const path = require('path');
const fs = require('fs');
const { formatLocalDateTime } = require('../../utils/dateRange');
const homeworkChecker = require('../../utils/homeworkChecker');
const db = require('../../db');

// Helper to decode Chinese filenames properly from multer
function decodeOriginalName(originalname) {
  try {
    const decoded = Buffer.from(originalname, 'latin1').toString('utf8');
    if (decoded && !/[ÃÂ]/.test(decoded)) {
      return decoded;
    }
    return originalname;
  } catch (e) {
    return originalname;
  }
}

function getEffectiveCheckContext() {
  const checkCfg = db.getHomeworkCheckConfig();
  const guardCfg = db.getUploadGuardConfig();
  const activePreset = checkCfg.activePresetId ? db.getLessonPresetById(checkCfg.activePresetId) : null;
  const autoMatchPreset = !activePreset && (checkCfg.autoMatchPreset !== false);
  const effectiveAllowedExts = (activePreset?.allowed_exts || checkCfg.allowedExts || guardCfg.allowedExts || '').trim();
  return { checkCfg, guardCfg, activePreset, autoMatchPreset, effectiveAllowedExts };
}

function sanitizeFilenamePart(str) {
  return String(str || '').trim().replace(/[\\/:*?"<>|]/g, '_');
}

function escapeRegExp(str) {
  return String(str || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Strip redundant student number, student name, and timestamp suffixes from original filename
function normalizeStudentOriginalName(rawOriginalName, studentNo, studentName) {
  const safeOrig = sanitizeFilenamePart(rawOriginalName || '作业');
  const ext = path.extname(safeOrig);
  let base = path.basename(safeOrig, ext).trim();

  // Remove trailing long timestamp / random numeric suffixes such as _1794533562239 or _1794533562239_123
  base = base.replace(/(?:[_\-\s]+\d{10,13}(?:_\d{1,5})?)+$/g, '');

  const noNum = parseInt(studentNo, 10);
  const noPatterns = [];
  if (!isNaN(noNum) && noNum > 0) {
    const paddedNo = String(noNum).padStart(2, '0');
    const rawNo = String(noNum);
    noPatterns.push(paddedNo, rawNo);
  }
  const cleanStudentName = sanitizeFilenamePart(studentName || '');

  // Iteratively strip leading duplicated studentNo / studentName prefixes
  let changed = true;
  while (changed && base) {
    changed = false;
    base = base.replace(/^[\s_\-—.]+/, '');

    if (cleanStudentName) {
      const nameRe = new RegExp(`^${escapeRegExp(cleanStudentName)}(?:[\\s_\\-—.]+|$)`);
      if (nameRe.test(base)) {
        base = base.replace(nameRe, '');
        changed = true;
        continue;
      }
    }

    for (const noStr of noPatterns) {
      const noRe = new RegExp(`^${escapeRegExp(noStr)}号?(?:[\\s_\\-—.]+|$)`);
      if (noRe.test(base)) {
        base = base.replace(noRe, '');
        changed = true;
        break;
      }
    }
  }

  base = base.replace(/[\s_\-—.]+$/g, '').replace(/_{2,}/g, '_');
  if (!base) {
    base = '作业';
  }
  return `${base}${ext}`;
}

function buildFormattedSubmissionFilename(studentNo, studentName, cleanOriginalName, timestampStr = '') {
  const paddedNo = String(studentNo).padStart(2, '0');
  const safeName = sanitizeFilenamePart(studentName || '');
  const namePart = safeName ? `_${safeName}` : '';
  const ext = path.extname(cleanOriginalName);
  const base = path.basename(cleanOriginalName, ext);
  const tsPart = timestampStr ? `_${timestampStr}` : '';
  return `${paddedNo}号${namePart}_${base}${tsPart}${ext}`;
}

function cleanupUploadedFiles(files) {
  for (const f of files) {
    if (f && f.path && fs.existsSync(f.path)) {
      try {
        fs.unlinkSync(f.path);
      } catch (e) {
        console.error('清理无效上传文件失败:', e);
      }
    }
  }
}


// The classroom launch shortcut is not homework. Do not run grading or rewards for it.
function isSubmissionEntryShortcut(file) {
  const name = path.win32.basename(decodeOriginalName(file.originalname)).normalize('NFKC').trim();
  if (/^(?:\d{1,3}(?:号)?[_. -]+)?交作业入口(?:\s*\(\d+\))?\.html?$/iu.test(name)) return true;
  // Also catch byte-for-byte copies of the known shortcut if it was renamed.
  if (file.size !== 2569 || !/\.html?$/iu.test(name)) return false;
  return require('node:crypto').createHash('sha256').update(fs.readFileSync(file.path)).digest('hex') ===
    'c1ed406584eb09905855c45051062025b04f1bf88f84f7a31e09e88ea7623da9';
}


module.exports = {
  decodeOriginalName,
  getEffectiveCheckContext,
  sanitizeFilenamePart,
  escapeRegExp,
  normalizeStudentOriginalName,
  buildFormattedSubmissionFilename,
  cleanupUploadedFiles,
  isSubmissionEntryShortcut
};
