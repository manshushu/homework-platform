'use strict';

const express = require('express');
const multer = require('multer');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const db = require('../db');
const auth = require('../utils/auth');

const attachmentsDir = path.join(db.storageDir, 'assignment_attachments');
fs.mkdirSync(attachmentsDir, { recursive: true });

const sql = db.db;

const ALLOWED_ATTACHMENT_EXTS = new Set([
  '.doc', '.docx', '.pdf', '.zip', '.7z', '.sb3', '.mp', '.ppt', '.pptx',
  '.html', '.htm', '.png', '.jpeg', '.jpg', '.gif', '.svg', '.txt', '.json',
  '.css', '.js', '.md', '.xlsx', '.csv', '.wav', '.mp3', '.mp4', '.webm',
  '.py', '.ino', '.cpp'
]);

const MAX_FILE_BYTES = 50 * 1024 * 1024;
const MAX_FILES_PER_UPLOAD = 10;
const MAX_FILES_PER_TASK = 20;
const MAX_TASK_TOTAL_BYTES = 200 * 1024 * 1024;

function parsePositiveInt(value) {
  return /^\d{1,10}$/.test(String(value ?? '')) && Number(value) > 0 ? Number(value) : 0;
}

function getTaskById(id) {
  return sql.prepare('SELECT * FROM homework_assignments WHERE id = ?').get(parsePositiveInt(id) || 0);
}

function getTaskFiles(assignmentId) {
  return sql
    .prepare('SELECT id, name, disk_name, size, visibility FROM homework_assignment_files WHERE assignment_id = ? ORDER BY id')
    .all(assignmentId);
}

function getTaskFile(assignmentId, fileId) {
  return sql
    .prepare('SELECT * FROM homework_assignment_files WHERE assignment_id = ? AND id = ?')
    .get(assignmentId, parsePositiveInt(fileId) || 0);
}

function cookieName(assignmentId) {
  return (process.env.HOMEWORK_PREVIEW === '1' ? 'hp_preview_task_' : 'hp_task_') + assignmentId;
}

function generateAccessKey() {
  return crypto.randomBytes(24).toString('base64url');
}

function decodeFilename(rawName) {
  let name = String(rawName || '');
  const utf8Attempt = Buffer.from(name, 'latin1').toString('utf8');
  if (!/[^\u0000-\u00ff]/.test(name) && !utf8Attempt.includes('\uFFFD')) {
    name = utf8Attempt;
  }
  return (
    path
      .basename(name.replace(/\\/g, '/'))
      .replace(/[\u0000-\u001f\u007f]/g, '')
      .trim()
      .slice(0, 180) || '附件'
  );
}

function sameAccessKey(a, b) {
  if (!/^[A-Za-z0-9_-]{32}$/.test(a || '') || !b || a.length !== b.length) {
    return false;
  }
  return crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
}

function readTaskCookie(req, assignmentId) {
  const prefix = cookieName(assignmentId) + '=';
  return (
    String(req.headers.cookie || '')
      .split(';')
      .map((part) => part.trim())
      .find((part) => part.startsWith(prefix))
      ?.slice(prefix.length) || ''
  );
}

function getAuthorizedStudentTask(req, assignmentId) {
  const task = getTaskById(assignmentId);
  if (task?.state === 'published' && sameAccessKey(readTaskCookie(req, task.id), task.access_key)) {
    return task;
  }
  return null;
}

function serializeFile(file, task, isStudent) {
  const base = { id: file.id, name: file.name, size: file.size };
  if (isStudent) {
    return { ...base, downloadUrl: `/api/assignments/student/${task.id}/files/${file.id}` };
  }
  return { ...base, visibility: file.visibility };
}

function serializeTask(task, isStudent = false) {
  const out = {
    id: task.id,
    title: task.title,
    className: task.class_name,
    instructions: task.instructions
  };
  if (!isStudent) {
    Object.assign(out, {
      state: task.state,
      presetId: task.preset_id,
      studentPath: `/#task=${task.id}.${task.access_key}`,
      updatedAt: task.updated_at
    });
  }
  const visibleFiles = getTaskFiles(task.id)
    .filter((file) => !isStudent || file.visibility === 'students')
    .map((file) => serializeFile(file, task, isStudent));

  return { ...out, files: visibleFiles };
}

function fail(res, status, message) {
  return res.status(status).json({ success: false, message });
}

function ok(res, data) {
  return res.json({ success: true, data });
}

function noCache(req, res, next) {
  res.set({
    'Cache-Control': 'private, no-store',
    'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff'
  });
  next();
}

function writesSameOrigin(req, res, next) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
    return next();
  }
  const origin = req.get('origin');
  const expected = `${req.protocol}://${req.get('host')}`;
  if (req.get('sec-fetch-site') === 'cross-site' || (origin && origin !== expected)) {
    return fail(res, 403, '请在平台页面操作');
  }
  return next();
}

function isValidDiskName(diskName) {
  return /^[0-9a-f]{32}$/.test(diskName || '');
}

function removeUploadedFiles(fileList) {
  for (const file of fileList || []) {
    if (isValidDiskName(file.filename)) {
      try {
        fs.unlinkSync(path.join(attachmentsDir, file.filename));
      } catch {}
    }
  }
}

const upload = multer({
  storage: multer.diskStorage({
    destination: attachmentsDir,
    filename: (req, file, cb) => cb(null, crypto.randomBytes(16).toString('hex'))
  }),
  limits: {
    fileSize: MAX_FILE_BYTES,
    files: MAX_FILES_PER_UPLOAD,
    fields: 3,
    parts: 14
  },
  fileFilter: (req, file, cb) => {
    const cleanName = decodeFilename(file.originalname);
    if (!ALLOWED_ATTACHMENT_EXTS.has(path.extname(cleanName).toLowerCase())) {
      return cb(new Error('该附件格式暂不支持'));
    }
    return cb(null, true);
  }
}).array('files', MAX_FILES_PER_UPLOAD);

function loadTeacherTask(req, res, next) {
  const task = getTaskById(req.params.id);
  if (!task) {
    return fail(res, 404, '没有找到这项任务');
  }
  req.assignment = task;
  return next();
}

function loadStudentTask(req, res, next) {
  const task = getAuthorizedStudentTask(req, req.params.id);
  if (!task) {
    return fail(res, 404, '任务未开放或入口已失效，请用老师给的链接');
  }
  req.assignment = task;
  return next();
}

function sendAttachmentDownload(req, res, next, isStudent) {
  const file = getTaskFile(req.assignment.id, req.params.fid);
  if (!file || !isValidDiskName(file.disk_name) || (isStudent && file.visibility !== 'students')) {
    return fail(res, 404, '没有找到此附件');
  }
  const fullPath = path.join(attachmentsDir, file.disk_name);
  if (!fs.existsSync(fullPath)) {
    return fail(res, 404, '附件文件不存在');
  }
  res.set({
    'Content-Type': 'application/octet-stream',
    'Content-Security-Policy': 'sandbox'
  });
  res.download(
    fullPath,
    file.name,
    { cacheControl: false, lastModified: false, dotfiles: 'deny', acceptRanges: true },
    (err) => {
      if (!err) return;
      if (req.aborted || err.code === 'ECONNABORTED') return;
      if (res.headersSent) return next(err);
      return fail(res, err.status || 500, err.status === 416 ? '下载范围无效' : '未能下载附件');
    }
  );
}

const router = express.Router();
router.use(noCache);
router.use('/teacher', auth.requireTeacherAuth, writesSameOrigin);

router.get('/teacher', (req, res) => {
  const items = sql
    .prepare(
      'SELECT * FROM homework_assignments WHERE preset_id = 0 OR EXISTS (SELECT 1 FROM homework_assignment_files f WHERE f.assignment_id = homework_assignments.id) ORDER BY updated_at DESC, id DESC'
    )
    .all();
  ok(res, {
    tasks: items.map((task) => serializeTask(task)),
    classes: db.getClasses().map((c) => c.name)
  });
});

router.post('/teacher', (req, res) => {
  const body = req.body || {};
  const className = String(body.className || '').trim();
  const title = String(body.title || '').trim() || '课堂资料';
  const instructions = String(body.instructions || '').trim();

  if (body.presetId !== undefined && body.presetId !== null && body.presetId !== '') {
    return fail(res, 400, '这里仅发文件，不再选课。请刷新教师页。');
  }
  if (!className || !db.getClasses().some((c) => c.name === className)) {
    return fail(res, 400, '请选择有效班级');
  }
  if (!title || title.length > 90 || instructions.length > 800) {
    return fail(res, 400, '任务名称限 90 字，说明限 800 字');
  }

  const id = sql
    .prepare(
      'INSERT INTO homework_assignments(class_name, preset_id, preset_name, title, instructions, access_key) VALUES (?, ?, ?, ?, ?, ?)'
    )
    .run(className, 0, '', title, instructions, generateAccessKey()).lastInsertRowid;

  return ok(res, serializeTask(getTaskById(id)));
});

router.patch('/teacher/:id', loadTeacherTask, (req, res) => {
  const task = req.assignment;
  const state = req.body?.state;

  if (!['draft', 'published', 'closed'].includes(state)) {
    return fail(res, 400, '任务状态无效');
  }
  if (state === 'published' && !db.getClasses().some((c) => c.name === task.class_name)) {
    return fail(res, 409, '班级已删除，请重新选择班级');
  }
  if (state === 'published' && !getTaskFiles(task.id).some((f) => f.visibility === 'students')) {
    return fail(res, 400, '请先勾选至少一份学生可看的附件');
  }

  if (task.state !== state) {
    const nextKey = task.state === 'published' && state !== 'published' ? generateAccessKey() : task.access_key;
    sql
      .prepare("UPDATE homework_assignments SET state = ?, access_key = ?, updated_at = datetime('now', 'localtime') WHERE id = ?")
      .run(state, nextKey, task.id);
  }

  return ok(res, serializeTask(getTaskById(task.id)));
});

router.post('/teacher/:id/files', loadTeacherTask, (req, res) => {
  upload(req, res, (err) => {
    const received = req.files || [];
    if (err) {
      removeUploadedFiles(received);
      const message =
        err.code === 'LIMIT_FILE_SIZE'
          ? '单个附件上限 50 MB'
          : err.code?.startsWith('LIMIT')
            ? '一次最多 10 个附件'
            : err.message || '上传失败';
      return fail(res, 400, message);
    }
    if (!received.length) {
      return fail(res, 400, '请选择附件');
    }

    const existing = getTaskFiles(req.assignment.id);
    const totalCount = existing.length + received.length;
    const totalBytes =
      existing.reduce((sum, f) => sum + f.size, 0) +
      received.reduce((sum, f) => sum + f.size, 0);

    if (totalCount > MAX_FILES_PER_TASK || totalBytes > MAX_TASK_TOTAL_BYTES) {
      removeUploadedFiles(received);
      return fail(res, 400, '每项任务最多 20 个附件，总大小不超过 200 MB');
    }

    sql.exec('BEGIN');
    try {
      const insert = sql.prepare(
        'INSERT INTO homework_assignment_files(assignment_id, name, disk_name, size) VALUES (?, ?, ?, ?)'
      );
      for (const file of received) {
        insert.run(req.assignment.id, decodeFilename(file.originalname), file.filename, file.size);
      }
      sql.exec('COMMIT');
    } catch {
      sql.exec('ROLLBACK');
      removeUploadedFiles(received);
      return fail(res, 500, '附件未保存，请重试');
    }

    return ok(res, serializeTask(getTaskById(req.assignment.id)));
  });
});

router.patch('/teacher/:id/files/:fid', loadTeacherTask, (req, res) => {
  const file = getTaskFile(req.assignment.id, req.params.fid);
  const visibility = req.body?.visibility;

  if (!file) {
    return fail(res, 404, '没有找到此附件');
  }
  if (!['teacher', 'students'].includes(visibility)) {
    return fail(res, 400, '可见范围无效');
  }

  sql
    .prepare('UPDATE homework_assignment_files SET visibility = ? WHERE assignment_id = ? AND id = ?')
    .run(visibility, req.assignment.id, file.id);

  return ok(res, serializeTask(getTaskById(req.assignment.id)));
});

router.get('/teacher/:id/files/:fid', loadTeacherTask, (req, res, next) => {
  sendAttachmentDownload(req, res, next, false);
});

router.post('/student/session', writesSameOrigin, (req, res) => {
  const match = String(req.body?.task || '').match(/^([1-9]\d{0,9})\.([A-Za-z0-9_-]{32})$/);
  const task = match && getTaskById(match[1]);

  if (!task || task.state !== 'published' || !sameAccessKey(match[2], task.access_key)) {
    return fail(res, 404, '任务尚未开放或入口已失效，请用老师发的新链接');
  }

  res.cookie(cookieName(task.id), task.access_key, {
    path: '/api',
    httpOnly: true,
    sameSite: 'strict',
    secure: req.secure,
    maxAge: 18 * 60 * 60 * 1000
  });

  return ok(res, serializeTask(task, true));
});

router.get('/student/:id', loadStudentTask, (req, res) => {
  ok(res, serializeTask(req.assignment, true));
});

router.get('/student/:id/files/:fid', loadStudentTask, (req, res, next) => {
  sendAttachmentDownload(req, res, next, true);
});

module.exports = { router };
