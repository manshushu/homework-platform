const express = require('express');
const router = express.Router();
const path = require('path');
const fs = require('fs');
const multer = require('multer');
const AdmZip = require('adm-zip');
const { getLocalIpAddresses } = require('../utils/ipHelper');
const { parseRosterBuffer } = require('../utils/rosterParser');
const {
  resolveDateRange,
  formatLocalDateTime,
  formatTimestampForFilename
} = require('../utils/dateRange');
const auth = require('../utils/auth');
const { buildStudentSummaryWorkbook } = require('../utils/summaryExcel');
const homeworkChecker = require('../utils/homeworkChecker');
const db = require('../db');
const sseHub = require('../utils/sseHub');
const { notifyPetServer, notifyPetHomeworkStatus, notifyPetSwitchClass } = require('../utils/petSync');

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

const { notifyTeacherClients } = sseHub;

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

// Multer storage for teacher materials
const materialStorage = multer.diskStorage({
  destination: function (req, file, cb) {
    cb(null, db.materialsDir);
  },
  filename: function (req, file, cb) {
    const orig = decodeOriginalName(file.originalname);
    const ext = path.extname(orig);
    const base = sanitizeFilenamePart(path.basename(orig, ext));
    const unique = Date.now() + '_' + Math.floor(Math.random() * 1000);
    cb(null, `${base}_${unique}${ext}`);
  }
});
const uploadMaterial = multer({
  storage: materialStorage,
  limits: { fileSize: 300 * 1024 * 1024 } // 300MB
});

// Multer storage for student homework submissions
const submissionStorage = multer.diskStorage({
  destination: function (req, file, cb) {
    const className = sanitizeFilenamePart(req.body.class_name || '未分组');
    const classDir = path.join(db.submissionsDir, className);
    if (!fs.existsSync(classDir)) {
      fs.mkdirSync(classDir, { recursive: true });
    }
    cb(null, classDir);
  },
  filename: function (req, file, cb) {
    const orig = decodeOriginalName(file.originalname);
    const ext = path.extname(orig);
    const unique = `${Date.now()}_${Math.floor(Math.random() * 100000)}`;
    cb(null, `.__tmp_${unique}${ext}`);
  }
});
const uploadSubmission = multer({
  storage: submissionStorage,
  limits: { fileSize: 200 * 1024 * 1024 } // 200MB
});

// Multer storage for lesson reference answers
const referenceStorage = multer.diskStorage({
  destination: function (req, file, cb) {
    cb(null, db.referencesDir);
  },
  filename: function (req, file, cb) {
    const orig = decodeOriginalName(file.originalname);
    const ext = path.extname(orig);
    const base = sanitizeFilenamePart(path.basename(orig, ext));
    const unique = `${Date.now()}_${Math.floor(Math.random() * 10000)}`;
    cb(null, `${base}_${unique}${ext}`);
  }
});
const uploadReference = multer({
  storage: referenceStorage,
  limits: { fileSize: 50 * 1024 * 1024 }
});

// Multer memory storage for Excel roster import
const uploadRoster = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 20 * 1024 * 1024 } // 20MB
});

function handleSubmissionUpload(req, res, next) {
  const guardCfg = db.getUploadGuardConfig();
  const maxMB = Math.max(1, Number(guardCfg.maxFileSizeMB) || 20);
  const dynamicUpload = multer({
    storage: submissionStorage,
    limits: { fileSize: maxMB * 1024 * 1024 }
  }).fields([
    { name: 'files', maxCount: 20 },
    { name: 'file', maxCount: 20 }
  ]);

  dynamicUpload(req, res, (err) => {
    if (!err) return next();
    const partialFiles = [
      ...((req.files && req.files.files) || []),
      ...((req.files && req.files.file) || [])
    ];
    cleanupUploadedFiles(partialFiles);

    if (err instanceof multer.MulterError && err.code === 'LIMIT_FILE_SIZE') {
      return res.status(400).json({
        success: false,
        message: `存在超过单文件大小上限（${maxMB} MB）的文件，已被系统拦截`
      });
    }
    return res.status(400).json({
      success: false,
      message: err.message || '文件上传被拦截，请检查文件数量或大小'
    });
  });
}

// -------------------------------------------------------------
// Teacher Authentication
// -------------------------------------------------------------
router.post('/teacher/login', (req, res) => {
  try {
    const clientIp = req.ip || req.socket?.remoteAddress || 'unknown';
    const limit = auth.checkLoginRateLimit(clientIp);
    if (!limit.allowed) {
      return res.status(429).json({
        success: false,
        code: 'TOO_MANY_ATTEMPTS',
        message: `尝试次数过多，请 ${limit.retryAfterSeconds} 秒后再试`
      });
    }
    const password = String((req.body && req.body.password) || '');
    if (!auth.verifyTeacherPassword(password)) {
      auth.recordLoginFailure(clientIp);
      return res.status(401).json({ success: false, message: '教师密码错误，请重试' });
    }
    auth.clearLoginFailures(clientIp);
    const token = auth.createSessionToken();
    auth.setSessionCookie(res, token);
    res.json({ success: true, message: '登录成功' });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

router.post('/teacher/logout', (req, res) => {
  auth.clearSessionCookie(res);
  res.json({ success: true });
});

router.post('/teacher/change-password', auth.requireTeacherAuth, (req, res) => {
  try {
    const oldPassword = String((req.body && req.body.old_password) || '');
    const newPassword = String((req.body && req.body.new_password) || '');
    if (!auth.verifyTeacherPassword(oldPassword)) {
      return res.status(400).json({ success: false, message: '原密码不正确' });
    }
    auth.updateTeacherPassword(newPassword);
    auth.setSessionCookie(res, auth.createSessionToken());
    res.json({ success: true, message: '教师管理密码已更新' });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message || '修改密码失败' });
  }
});

// -------------------------------------------------------------
// Server Information
// -------------------------------------------------------------
router.get('/info', (req, res) => {
  const ipList = getLocalIpAddresses();
  const port = process.env.PORT || 3000;
  res.json({
    success: true,
    data: {
      port,
      ips: ipList,
      primaryUrl: ipList.length > 0 ? `http://${ipList[0].address}:${port}` : `http://localhost:${port}`
    }
  });
});

// -------------------------------------------------------------
// Classes & Roster
// -------------------------------------------------------------
router.get('/classes', (req, res) => {
  try {
    const list = db.getClasses();
    res.json({ success: true, data: list });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// Student-safe endpoint: returns ONLY seat numbers (no names)
router.get('/classes/student-nos', (req, res) => {
  try {
    const className = (req.query.class_name || '').trim();
    if (!className) {
      return res.json({ success: true, data: [] });
    }
    const nos = db.getClassStudentNos(className);
    res.json({ success: true, data: nos });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

router.post('/classes', auth.requireTeacherAuth, (req, res) => {
  try {
    const { name, max_student_no } = req.body;
    if (!name || !name.trim()) {
      return res.status(400).json({ success: false, message: '请填写班级名称' });
    }
    const created = db.addClass(name, max_student_no || 45);
    res.json({ success: true, data: created });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message || '添加班级失败' });
  }
});

router.put('/classes/:id', auth.requireTeacherAuth, (req, res) => {
  try {
    const maxNo = parseInt(req.body.max_student_no, 10);
    if (!maxNo || isNaN(maxNo) || maxNo < 1 || maxNo > 120) {
      return res.status(400).json({ success: false, message: '班级人数请在 1 到 120 之间' });
    }
    db.updateClassMaxNo(req.params.id, maxNo);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

router.delete('/classes/:id', auth.requireTeacherAuth, (req, res) => {
  try {
    db.deleteClass(req.params.id);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// Teacher: import Excel roster
router.post('/roster/import', auth.requireTeacherAuth, uploadRoster.single('file'), (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ success: false, message: '请选择要导入的名单 Excel 文件' });
    }
    const parsed = parseRosterBuffer(req.file.buffer);
    if (!parsed.classes.length || !parsed.students.length) {
      return res.status(400).json({
        success: false,
        message: '未在 Excel 中识别到有效的学生名单，请确认包含“班级/教学班级”“座号/班内座号”“姓名”列'
      });
    }

    const summary = db.replaceRoster(parsed.classes, parsed.students);
    res.json({
      success: true,
      message: `名单导入成功！共更新 ${summary.classCount} 个班级、${summary.studentCount} 名学生。`,
      data: summary
    });
  } catch (err) {
    console.error('导入名单错误:', err);
    res.status(500).json({ success: false, message: '解析或导入名单失败: ' + err.message });
  }
});

// -------------------------------------------------------------
// Broadcast & Status (Student-safe: strictly NO student names)
// -------------------------------------------------------------
router.get('/broadcast', (req, res) => {
  try {
    const state = db.getBroadcastState();
    if (!state.active || !state.className) {
      return res.json({ success: true, data: { active: false } });
    }
    const dateRange = resolveDateRange({
      scope: state.scope,
      date: state.date,
      week: state.week,
      start_date: state.startDate,
      end_date: state.endDate
    }, 'today');
    const summary = db.getClassSubmissionSummary(state.className, false, dateRange);
    res.json({
      success: true,
      data: {
        active: true,
        updatedAt: state.updatedAt,
        scope: dateRange.scope,
        rangeLabel: state.rangeLabel || dateRange.label,
        ...summary
      }
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

router.get('/teacher/events', auth.requireTeacherAuth, (req, res) => {
  sseHub.addTeacherSseClient(req, res);
});

router.post('/broadcast/start', auth.requireTeacherAuth, (req, res) => {
  try {
    const className = (req.body.class_name || '').trim();
    if (!className) {
      return res.status(400).json({ success: false, message: '请先选择要广播的班级' });
    }
    const cls = db.getClassByName(className);
    if (!cls) {
      return res.status(404).json({ success: false, message: '未找到指定班级' });
    }
    const dateRange = resolveDateRange(req.body, 'today');
    const state = db.setBroadcastState({
      active: true,
      className,
      scope: dateRange.scope,
      date: req.body.date || '',
      week: dateRange.week || req.body.week || '',
      startDate: dateRange.startDate || '',
      endDate: dateRange.endDate || '',
      rangeLabel: dateRange.label
    });
    notifyPetSwitchClass({ className, source: 'broadcast_start' }).catch(() => {});
    notifyTeacherClients('broadcast_updated', { active: true, className, rangeLabel: dateRange.label });
    res.json({ success: true, data: state, message: `已开启【${className}】未交学号广播` });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

router.post('/pet/sync-class', auth.requireTeacherAuth, async (req, res) => {
  try {
    const className = String(req.body?.class_name || req.body?.className || '').trim();
    const source = String(req.body?.source || 'homework_filter').trim();
    if (!className) {
      return res.status(400).json({ success: false, message: '缺少班级名称' });
    }
    const result = await notifyPetSwitchClass({ className, source });
    return res.json({ success: true, data: result });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

router.post('/broadcast/stop', auth.requireTeacherAuth, (req, res) => {
  try {
    const state = db.setBroadcastState({ active: false, className: '' });
    notifyTeacherClients('broadcast_updated', { active: false, className: '' });
    res.json({ success: true, data: state, message: '已停止未交学号广播' });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// Student-safe personal submission status check (strictly NO names, defaults to today)
router.get('/submission-status', (req, res) => {
  try {
    const className = (req.query.class_name || '').trim();
    const studentNo = parseInt(req.query.student_no, 10);
    if (!className || !studentNo || isNaN(studentNo) || studentNo <= 0) {
      return res.json({ success: true, data: { submitted: false } });
    }
    const todayRange = resolveDateRange(req.query, 'today');
    const status = db.getSingleSubmissionStatus(className, studentNo, todayRange);
    res.set('Cache-Control','no-store');
    res.json({ success: true, data: {...status,petEntryEnabled:Boolean(db.getHomeworkCheckConfig().sendPetEntryOnPass)} });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// Teacher-only class summary (includes names of missing students)
router.get('/teacher/class-summary', auth.requireTeacherAuth, (req, res) => {
  try {
    const className = (req.query.class_name || '').trim();
    if (!className) {
      return res.status(400).json({ success: false, message: '缺少班级参数' });
    }
    const dateRange = resolveDateRange(req.query, 'all');
    const summary = db.getClassSubmissionSummary(className, true, dateRange);
    res.json({ success: true, data: summary });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// Teacher-only per-student submission summary across selected class & time range
router.get('/teacher/student-summary', auth.requireTeacherAuth, (req, res) => {
  try {
    const className = (req.query.class_name || '').trim();
    const dateRange = resolveDateRange(req.query, 'all');
    const summary = db.getStudentSubmissionSummary(className, dateRange);
    res.json({
      success: true,
      data: {
        stats: summary.stats,
        records: summary.records
      },
      range: dateRange
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// Export per-student submission summary as standalone Excel (.xlsx)
router.get('/teacher/student-summary/export', auth.requireTeacherAuth, (req, res) => {
  try {
    const className = (req.query.class_name || '').trim();
    const dateRange = resolveDateRange(req.query, 'all');
    const summary = db.getStudentSubmissionSummary(className, dateRange);
    const xlsxBuffer = buildStudentSummaryWorkbook({
      className,
      dateRange,
      stats: summary.stats,
      records: summary.records,
      submissions: summary.submissions,
      historicalSubmissions: summary.historicalSubmissions,
      classroomSubmissions: summary.classroomSubmissions
    });
    const targetLabel = sanitizeFilenamePart(className || '全部班级');
    const rangeTag = sanitizeFilenamePart(dateRange.fileTag || formatTimestampForFilename(new Date()).slice(0, 8));
    const downloadName = `${targetLabel}_提交汇总_${rangeTag}.xlsx`;
    const encodedName = encodeURIComponent(downloadName);

    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${encodedName}"; filename*=UTF-8''${encodedName}`);
    res.end(xlsxBuffer);
  } catch (err) {
    console.error('导出汇总表失败:', err);
    res.status(500).send('导出汇总表失败: ' + err.message);
  }
});

// -------------------------------------------------------------
// Materials (Teacher upload & Student download)
// -------------------------------------------------------------
const materialPermissions = require('../utils/materialPermissions');
router.get('/materials', (req, res) => {
  try {
    const teacher=auth.isTeacherAuthenticated(req);
    res.setHeader("Cache-Control","private, no-store");
    const list=db.getMaterials().flatMap(item=>{const p=materialPermissions.get(item);return teacher||p.scope==="all"?[materialPermissions.dto(item,p,teacher)]:[];});
    res.json({ success: true, data: list });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

const uploadMaterialFields = uploadMaterial.fields([
  { name: 'files', maxCount: 20 },
  { name: 'file', maxCount: 20 }
]);

router.post('/materials', auth.requireTeacherAuth, uploadMaterialFields, (req, res) => {
  const uploadedFiles = [
    ...((req.files && req.files.files) || []),
    ...((req.files && req.files.file) || [])
  ];

  try {
    if (uploadedFiles.length === 0) {
      return res.status(400).json({ success: false, message: '请选择要上传的文件' });
    }
    const permission=materialPermissions.validate(req.body,true);
    if(!permission){cleanupUploadedFiles(uploadedFiles);return res.status(400).json({success:false,message:'请选择有效的可见范围'});}
    const customTitle = (req.body.title || '').trim();
    const items = [];

    for (const file of uploadedFiles) {
      const originalName = decodeOriginalName(file.originalname);
      let title = originalName;
      if (customTitle) {
        title = uploadedFiles.length === 1 ? customTitle : `${customTitle} - ${originalName}`;
      }
      // Store access first: even an interrupted upload can never make a private row public.
      const perFile=permission.scope==='class'?materialPermissions.validate(permission):permission;
      if(perFile.scope!=='all')materialPermissions.put({stored_name:file.filename},perFile);
      const item = db.addMaterial(title, originalName, file.filename, file.path, file.size);
      items.push(materialPermissions.dto(item,perFile,true));
    }

    res.json({
      success: true,
      data: items.length === 1 ? items[0] : items,
      items,
      message: items.length === 1 ? '文件上传成功' : `成功发布 ${items.length} 个文件`
    });
  } catch (err) {
    cleanupUploadedFiles(uploadedFiles);
    console.error('上传资料错误:', err);
    res.status(500).json({ success: false, message: err.message || '上传失败' });
  }
});

router.get('/materials/download/:id', (req, res) => {
  try {
    const item = db.getMaterialById(req.params.id);
    res.setHeader("Cache-Control","private, no-store");
    res.setHeader("Referrer-Policy","no-referrer");
    if (!item || !materialPermissions.allow(req,materialPermissions.get(item),auth.isTeacherAuthenticated(req)) || !fs.existsSync(item.file_path)) {
      return res.status(404).send('文件不存在或已被删除');
    }
    const encodedName = encodeURIComponent(item.original_name);
    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('Content-Disposition', `attachment; filename="${encodedName}"; filename*=UTF-8''${encodedName}`);
    res.sendFile(path.resolve(item.file_path));
  } catch (err) {
    res.status(500).send('下载异常: ' + err.message);
  }
});

router.patch('/materials/:id/permission',auth.requireTeacherAuth,(req,res)=>{
  const item=db.getMaterialById(req.params.id);
  if(!item)return res.status(404).json({success:false,message:'资料不存在'});
  const p=materialPermissions.validate(req.body);
  if(!p)return res.status(400).json({success:false,message:'请选择有效的可见范围'});
  const prior=materialPermissions.get(item);
  if(p.scope==='class'&&prior.scope==='class'&&prior.className===p.className&&prior.token)p.token=prior.token;
  materialPermissions.put(item,p);
  res.setHeader('Cache-Control','private, no-store');
  return res.json({success:true,data:materialPermissions.dto(item,p,true)});
});

router.delete('/materials/:id', auth.requireTeacherAuth, (req, res) => {
  try {
    db.deleteMaterial(req.params.id);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// -------------------------------------------------------------
// Upload Policy, Auto-Check Settings & Lesson Presets
// -------------------------------------------------------------
router.get('/upload-policy', (req, res) => {
  try {
    const { checkCfg, guardCfg, activePreset, autoMatchPreset, effectiveAllowedExts } = getEffectiveCheckContext();
    res.json({
      success: true,
      data: {
        maxFileSizeMB: Math.max(1, Number(guardCfg.maxFileSizeMB) || 20),
        maxFilesPerSubmit: Math.max(1, Number(guardCfg.maxFilesPerSubmit) || 3),
        maxSubmitsPerDay: Math.max(0, Number(guardCfg.maxSubmitsPerDay) ?? 5),
        cooldownSeconds: Math.max(0, Number(guardCfg.cooldownSeconds) ?? 15),
        allowedExts: homeworkChecker.parseExtList(effectiveAllowedExts),
        blockedExts: homeworkChecker.parseExtList(guardCfg.blockedExts || ''),
        checkEnabled: Boolean(checkCfg.enabled),
        autoUnlockPet: Boolean(checkCfg.autoUnlockPet),
        sendPetEntryOnPass: Boolean(checkCfg.sendPetEntryOnPass),
        autoMatchPreset: Boolean(autoMatchPreset),
        activePresetName: activePreset ? activePreset.name : ''
      }
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

function resolvePetStudentUrl(req) {
  const envUrl = String(process.env.PET_PUBLIC_URL || '').trim();
  if (envUrl) {
    return envUrl.endsWith('/') ? envUrl : `${envUrl}/`;
  }
  const rawHost = String(req?.headers?.host || '').trim();
  let hostOnly = '';
  if (rawHost) {
    if (rawHost.startsWith('[')) {
      const endBracket = rawHost.indexOf(']');
      hostOnly = endBracket > 0 ? rawHost.slice(0, endBracket + 1) : rawHost;
    } else {
      hostOnly = rawHost.split(':')[0];
    }
  }
  if (!hostOnly) {
    hostOnly = ipHelper.getPrimaryLanIp() || '127.0.0.1';
  }
  return `http://${hostOnly}:3001/student/`;
}

function buildPetEntryHtml(targetUrl) {
  const safeAttrUrl = String(targetUrl || '')
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
  const safeJsUrl = JSON.stringify(String(targetUrl || ''));
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta http-equiv="refresh" content="0; url=${safeAttrUrl}">
  <title>智慧电子宠物积分系统 - 正在进入</title>
  <script>
    (function () {
      var targetUrl = ${safeJsUrl};
      try {
        window.location.replace(targetUrl);
      } catch (e) {
        window.location.href = targetUrl;
      }
    })();
  </script>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      min-height: 100vh;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 24px;
      font-family: "Microsoft YaHei", "PingFang SC", sans-serif;
      background: #f3f6fb;
      color: #1f2937;
    }
    .card {
      width: 100%;
      max-width: 440px;
      background: #ffffff;
      border: 1px solid #e2e8f0;
      border-radius: 16px;
      padding: 32px 28px;
      text-align: center;
      box-shadow: 0 10px 30px rgba(15, 23, 42, 0.08);
    }
    .icon {
      width: 56px;
      height: 56px;
      margin: 0 auto 16px;
      border-radius: 14px;
      background: #fef3c7;
      color: #d97706;
      display: flex;
      align-items: center;
      justify-content: center;
      font-size: 28px;
    }
    h1 { font-size: 20px; font-weight: 700; margin-bottom: 10px; color: #0f172a; }
    .desc { font-size: 14px; line-height: 1.7; color: #475569; margin-bottom: 22px; }
    .btn {
      display: inline-block;
      width: 100%;
      padding: 13px 20px;
      border-radius: 10px;
      background: #d97706;
      color: #ffffff;
      text-decoration: none;
      font-size: 16px;
      font-weight: 600;
    }
    .btn:hover { background: #b45309; }
    .addr { margin-top: 16px; font-size: 13px; color: #64748b; word-break: break-all; }
    .addr code { background: #f1f5f9; padding: 2px 6px; border-radius: 4px; color: #334155; }
  </style>
</head>
<body>
  <main class="card">
    <div class="icon">🐾</div>
    <h1>正在打开智慧电子宠物积分系统</h1>
    <p class="desc">如果浏览器没有自动跳转，请点击下方按钮进入学生端。</p>
    <a class="btn" href="${safeAttrUrl}">点击进入我的宠物</a>
    <p class="addr">访问地址：<code>${safeAttrUrl}</code></p>
  </main>
</body>
</html>`;
}

router.get('/pet-entry/download', (req, res) => {
  try {
    const checkCfg = db.getHomeworkCheckConfig();
    if (!checkCfg.sendPetEntryOnPass) {
      return res.status(403).json({ success: false, message: '教师尚未开启电子宠物入口下发开关' });
    }
    const targetUrl = resolvePetStudentUrl(req);
    const html = buildPetEntryHtml(targetUrl);
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Content-Disposition', "attachment; filename=\"pet-entry.html\"; filename*=UTF-8''%E7%94%B5%E5%AD%90%E5%AE%A0%E7%89%A9%E5%85%A5%E5%8F%A3.html");
    res.setHeader('Cache-Control', 'no-store');
    res.send(html);
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

function sanitizeAiChannelForClient(ch, idx = 0) {
  const norm = homeworkChecker.normalizeAiChannel(ch, idx);
  return {
    id: norm.id,
    name: norm.name,
    enabled: norm.enabled,
    priority: norm.priority,
    provider: norm.provider,
    endpoint: norm.endpoint,
    model: norm.model,
    apiKeyCount: norm.apiKeys.length,
    apiKeysMasked: norm.apiKeys.map((k) => homeworkChecker.maskApiKey(k))
  };
}

function buildClientAiChannels(checkCfg = {}) {
  const list = Array.isArray(checkCfg.aiChannels) ? checkCfg.aiChannels : [];
  if (list.length > 0) {
    return list.map((ch, idx) => sanitizeAiChannelForClient(ch, idx));
  }
  const legacyKeys = homeworkChecker.parseApiKeys(checkCfg.aiApiKey || '');
  if (legacyKeys.length > 0 || (checkCfg.aiEndpoint && checkCfg.aiEndpoint.trim())) {
    return [sanitizeAiChannelForClient({
      id: 'legacy_default',
      name: checkCfg.aiProvider === 'gemini' ? 'Gemini 默认渠道' : 'OpenAI兼容默认渠道',
      enabled: true,
      provider: checkCfg.aiProvider || 'openai_compatible',
      endpoint: checkCfg.aiEndpoint || '',
      model: checkCfg.aiModel || '',
      apiKeys: legacyKeys
    }, 0)];
  }
  return [];
}

function mergeIncomingAiChannels(incomingList, curCheck = {}) {
  const curList = Array.isArray(curCheck.aiChannels) ? curCheck.aiChannels : [];
  const curMap = new Map(curList.map((ch) => [String(ch.id || ''), ch]));
  const legacyKeys = homeworkChecker.parseApiKeys(curCheck.aiApiKey || '');

  return incomingList.map((rawCh, idx) => {
    const ch = rawCh && typeof rawCh === 'object' ? rawCh : {};
    const id = String(ch.id || `ch_${Date.now()}_${idx + 1}`).trim();
    const existing = curMap.get(id);
    const prevKeys = existing
      ? homeworkChecker.parseApiKeys(existing.apiKeys || [])
      : (id === 'legacy_default' ? legacyKeys : []);

    let nextKeys = prevKeys;
    if (ch.clearKeys === true) {
      nextKeys = [];
    } else if (typeof ch.apiKeysText === 'string' && ch.apiKeysText.trim()) {
      const parsed = homeworkChecker.parseApiKeys(ch.apiKeysText);
      nextKeys = ch.appendKeys ? homeworkChecker.parseApiKeys([...prevKeys, ...parsed]) : parsed;
    } else if (Array.isArray(ch.apiKeys)) {
      nextKeys = homeworkChecker.parseApiKeys(ch.apiKeys);
    }

    const provider = ch.provider === 'gemini' ? 'gemini' : 'openai_compatible';
    const priority = Math.max(1, Math.min(9, parseInt(ch.priority, 10) || 1));
    return {
      id,
      name: String(ch.name || '').trim() || (provider === 'gemini' ? `Gemini 渠道 ${idx + 1}` : `OpenAI兼容渠道 ${idx + 1}`),
      enabled: ch.enabled !== false,
      priority,
      provider,
      endpoint: String(ch.endpoint || '').trim(),
      model: String(ch.model || '').trim(),
      apiKeys: nextKeys
    };
  });
}

router.get('/check-settings', auth.requireTeacherAuth, (req, res) => {
  try {
    const checkCfg = db.getHomeworkCheckConfig();
    const guardCfg = db.getUploadGuardConfig();
    const presets = db.getLessonPresets();
    const { aiApiKey, aiChannels: _rawChannels, ...safeCheckCfg } = checkCfg;
    const legacyKeys = homeworkChecker.parseApiKeys(aiApiKey || '');
    const hasEnvKey = Boolean(process.env.GEMINI_API_KEY || process.env.OPENAI_API_KEY);
    const aiChannels = buildClientAiChannels(checkCfg);
    const aiPoolSummary = homeworkChecker.getAiPoolStatus(checkCfg);
    res.json({
      success: true,
      data: {
        checkConfig: {
          ...safeCheckCfg,
          aiApiKeySet: legacyKeys.length > 0,
          aiApiKeyMasked: legacyKeys[0] ? homeworkChecker.maskApiKey(legacyKeys[0]) : '',
          aiChannels,
          aiPoolSummary,
          hasEnvKey
        },
        uploadGuard: guardCfg,
        presets
      }
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

router.put('/check-settings', auth.requireTeacherAuth, (req, res) => {
  try {
    const body = req.body || {};
    const curCheck = db.getHomeworkCheckConfig();
    const incomingCheck = body.checkConfig || {};
    const nextCheck = {
      ...curCheck,
      enabled: incomingCheck.enabled !== undefined ? Boolean(incomingCheck.enabled) : curCheck.enabled,
      autoUnlockPet: incomingCheck.autoUnlockPet !== undefined ? Boolean(incomingCheck.autoUnlockPet) : curCheck.autoUnlockPet,
      sendPetEntryOnPass: incomingCheck.sendPetEntryOnPass !== undefined ? Boolean(incomingCheck.sendPetEntryOnPass) : Boolean(curCheck.sendPetEntryOnPass),
      autoMatchPreset: incomingCheck.autoMatchPreset !== undefined ? Boolean(incomingCheck.autoMatchPreset) : (curCheck.autoMatchPreset !== false),
      antiCopyEnabled: incomingCheck.antiCopyEnabled !== undefined ? Boolean(incomingCheck.antiCopyEnabled) : (curCheck.antiCopyEnabled !== false),
      activePresetId: incomingCheck.activePresetId === '' || incomingCheck.activePresetId === null
        ? null
        : (incomingCheck.activePresetId !== undefined ? Number(incomingCheck.activePresetId) : curCheck.activePresetId),
      lessonPrompt: incomingCheck.lessonPrompt !== undefined ? String(incomingCheck.lessonPrompt) : curCheck.lessonPrompt,
      allowedExts: incomingCheck.allowedExts !== undefined ? String(incomingCheck.allowedExts) : curCheck.allowedExts,
      minFileSize: incomingCheck.minFileSize !== undefined ? Math.max(0, Number(incomingCheck.minFileSize) || 100) : curCheck.minFileSize,
      aiEnabled: incomingCheck.aiEnabled !== undefined ? Boolean(incomingCheck.aiEnabled) : curCheck.aiEnabled,
      evidenceGrading: incomingCheck.evidenceGrading !== undefined ? incomingCheck.evidenceGrading === true : Boolean(curCheck.evidenceGrading),
      aiProvider: incomingCheck.aiProvider !== undefined ? String(incomingCheck.aiProvider) : curCheck.aiProvider,
      aiEndpoint: incomingCheck.aiEndpoint !== undefined ? String(incomingCheck.aiEndpoint).trim() : curCheck.aiEndpoint,
      aiModel: incomingCheck.aiModel !== undefined ? String(incomingCheck.aiModel).trim() : curCheck.aiModel
    };

    if (Array.isArray(incomingCheck.aiChannels)) {
      const mergedChannels = mergeIncomingAiChannels(incomingCheck.aiChannels, curCheck);
      nextCheck.aiChannels = mergedChannels;
      const primary = mergedChannels.find((c) => c.enabled && c.apiKeys.length > 0) || mergedChannels[0];
      if (primary) {
        nextCheck.aiProvider = primary.provider;
        nextCheck.aiEndpoint = primary.endpoint;
        nextCheck.aiModel = primary.model;
        nextCheck.aiApiKey = primary.apiKeys[0] || '';
      } else {
        nextCheck.aiApiKey = '';
      }
    } else if (incomingCheck.aiApiKey === '__CLEAR__') {
      nextCheck.aiApiKey = '';
    } else if (typeof incomingCheck.aiApiKey === 'string' && incomingCheck.aiApiKey.trim()) {
      nextCheck.aiApiKey = incomingCheck.aiApiKey.trim();
    }

    db.setHomeworkCheckConfig(nextCheck);
    homeworkChecker.resetAiPoolState();

    if (body.uploadGuard && typeof body.uploadGuard === 'object') {
      const g = body.uploadGuard;
      const curGuard = db.getUploadGuardConfig();
      db.setUploadGuardConfig({
        maxFileSizeMB: g.maxFileSizeMB !== undefined ? Math.max(1, Math.min(200, Number(g.maxFileSizeMB) || 20)) : curGuard.maxFileSizeMB,
        maxFilesPerSubmit: g.maxFilesPerSubmit !== undefined ? Math.max(1, Math.min(20, Number(g.maxFilesPerSubmit) || 3)) : curGuard.maxFilesPerSubmit,
        maxSubmitsPerDay: g.maxSubmitsPerDay !== undefined ? Math.max(0, Math.min(50, Number(g.maxSubmitsPerDay) || 5)) : curGuard.maxSubmitsPerDay,
        cooldownSeconds: g.cooldownSeconds !== undefined ? Math.max(0, Math.min(600, Number(g.cooldownSeconds) || 0)) : curGuard.cooldownSeconds,
        allowedExts: g.allowedExts !== undefined ? String(g.allowedExts).trim() : curGuard.allowedExts,
        blockedExts: g.blockedExts !== undefined ? String(g.blockedExts).trim() : curGuard.blockedExts
      });
    }

    res.json({
      success: true,
      message: '检查与上传限制配置已保存',
      data: {
        aiChannels: buildClientAiChannels(nextCheck),
        aiPoolSummary: homeworkChecker.getAiPoolStatus(nextCheck)
      }
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

router.get('/check-settings/ai-usage', auth.requireTeacherAuth, (req,res) => {
  try {res.json({success:true,data:require('../utils/aiUsage').summary(req.query.days)});}
  catch {res.status(500).json({success:false,message:'暂时无法读取 AI 用量'});}
});

router.post('/check-settings/test-ai', auth.requireTeacherAuth, async (req, res) => {
  try {
    const cur = db.getHomeworkCheckConfig();
    const override = req.body || {};
    let result;

    if (override.channel && typeof override.channel === 'object') {
      const [merged] = mergeIncomingAiChannels([override.channel], cur);
      result = await homeworkChecker.testAiConnection(cur, { channel: merged });
    } else if (Array.isArray(override.aiChannels)) {
      const mergedChannels = mergeIncomingAiChannels(override.aiChannels, cur);
      result = await homeworkChecker.testAiConnection({ ...cur, aiChannels: mergedChannels });
    } else if (override.aiProvider || override.aiEndpoint !== undefined || override.aiModel !== undefined || override.aiApiKey !== undefined) {
      const testCfg = {
        ...cur,
        aiChannels: [],
        aiProvider: override.aiProvider || cur.aiProvider,
        aiEndpoint: override.aiEndpoint !== undefined ? String(override.aiEndpoint).trim() : cur.aiEndpoint,
        aiModel: override.aiModel !== undefined ? String(override.aiModel).trim() : cur.aiModel,
        aiApiKey: (override.aiApiKey && String(override.aiApiKey).trim()) ? String(override.aiApiKey).trim() : cur.aiApiKey
      };
      result = await homeworkChecker.testAiConnection(testCfg);
    } else {
      result = await homeworkChecker.testAiConnection(cur);
    }

    const summaryMsg = result.total <= 1
      ? (result.okCount === 1
          ? `AI 接口连通正常（耗时 ${result.latencyMs}ms）`
          : `AI 连通测试失败: ${result.results[0]?.error || '请求失败'}`)
      : `共测试 ${result.total} 个 Key：${result.okCount} 个可用，${result.failCount} 个失败（平均耗时 ${result.latencyMs}ms）`;

    res.json({
      success: result.okCount > 0,
      data: result,
      message: summaryMsg
    });
  } catch (err) {
    res.status(400).json({ success: false, message: `AI 连通测试失败: ${err.message}` });
  }
});

router.get('/lesson-presets', auth.requireTeacherAuth, (req, res) => {
  try {
    res.json({ success: true, data: db.getLessonPresets() });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

router.post('/lesson-presets', auth.requireTeacherAuth, (req, res) => {
  try {
    const { id, name, prompt, allowed_exts, min_file_size, activate } = req.body || {};
    const preset = db.saveLessonPreset({ id, name, prompt, allowed_exts, min_file_size });
    homeworkChecker.clearPresetRefCache();
    if (activate) {
      db.setHomeworkCheckConfig({
        activePresetId: preset.id,
        autoMatchPreset: false,
        lessonPrompt: preset.prompt,
        allowedExts: preset.allowed_exts,
        minFileSize: preset.min_file_size
      });
    }
    res.json({ success: true, data: preset });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

router.delete('/lesson-presets/:id', auth.requireTeacherAuth, (req, res) => {
  try {
    const ok = db.deleteLessonPreset(req.params.id);
    if (!ok) return res.status(404).json({ success: false, message: '未找到该预设' });
    homeworkChecker.clearPresetRefCache();
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

router.post('/lesson-presets/:id/references', auth.requireTeacherAuth, uploadReference.array('files', 10), (req, res) => {
  const files = req.files || [];
  try {
    const preset = db.getLessonPresetById(req.params.id);
    if (!preset) {
      cleanupUploadedFiles(files);
      return res.status(404).json({ success: false, message: '课次预设不存在' });
    }
    if (files.length === 0) {
      return res.status(400).json({ success: false, message: '请选择要上传的参考答案文件' });
    }

    const refs = Array.isArray(preset.reference_files) ? [...preset.reference_files] : [];
    for (const f of files) {
      const orig = decodeOriginalName(f.originalname);
      refs.push({
        id: `ref_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        originalName: orig,
        storedName: f.filename,
        filePath: f.path,
        fileSize: f.size,
        ext: path.extname(orig).toLowerCase()
      });
    }

    const updated = db.saveLessonPreset({
      id: preset.id,
      name: preset.name,
      prompt: preset.prompt,
      allowed_exts: preset.allowed_exts,
      min_file_size: preset.min_file_size,
      reference_files: refs
    });
    homeworkChecker.clearPresetRefCache();
    res.json({ success: true, data: updated, message: `已添加 ${files.length} 个参考文件` });
  } catch (err) {
    cleanupUploadedFiles(files);
    res.status(500).json({ success: false, message: err.message });
  }
});

router.delete('/lesson-presets/:id/references/:refId', auth.requireTeacherAuth, (req, res) => {
  try {
    const preset = db.getLessonPresetById(req.params.id);
    if (!preset) return res.status(404).json({ success: false, message: '课次预设不存在' });
    const refs = Array.isArray(preset.reference_files) ? preset.reference_files : [];
    const target = refs.find((r) => r.id === req.params.refId);
    if (target && target.filePath && fs.existsSync(target.filePath)) {
      try { fs.unlinkSync(target.filePath); } catch (e) {}
    }
    const nextRefs = refs.filter((r) => r.id !== req.params.refId);
    const updated = db.saveLessonPreset({
      id: preset.id,
      name: preset.name,
      prompt: preset.prompt,
      allowed_exts: preset.allowed_exts,
      min_file_size: preset.min_file_size,
      reference_files: nextRefs
    });
    homeworkChecker.clearPresetRefCache();
    res.json({ success: true, data: updated });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// -------------------------------------------------------------
// Submissions (Students submit homework)
// -------------------------------------------------------------
router.get('/submissions', auth.requireTeacherAuth, (req, res) => {
  try {
    const { class_name, include_classroom } = req.query;
    const dateRange = resolveDateRange(req.query, 'all');
    const fileList = db.getSubmissions(class_name, dateRange).map((item) => ({
      ...item,
      record_type: 'file'
    }));

    if (include_classroom === '0') {
      return res.json({ success: true, data: fileList, range: dateRange });
    }

    const classroomRows = db.getSubmittedClassroomAttempts(class_name, dateRange);
    const classroomList = classroomRows.map((c) => ({
      id: `ws_${c.id}`,
      record_type: 'classroom',
      attempt_id: Number(c.id),
      batch_id: Number(c.batch_id),
      class_name: c.class_name,
      student_no: Number(c.student_no),
      student_name: c.student_name || '',
      note: '',
      original_name: `[课堂学习单] ${c.lesson_title}`,
      stored_name: '',
      file_path: '',
      file_size: 0,
      ip_address: '',
      submitted_at: c.submitted_at,
      updated_at: c.submitted_at,
      check_status: c.check_status || 'pending',
      check_source: c.check_source || '',
      check_score: Number(c.check_score) || 0,
      check_feedback: c.check_feedback || `已提交课堂学习单（共作答 ${Number(c.answer_count) || 0} 题）`,
      check_detail: c.check_detail || '',
      checked_at: c.checked_at || '',
      file_hash: '',
      device_id: c.device_id || '',
      plagiarism_flag: '',
      plagiarism_detail: ''
    }));

    const combined = [...fileList, ...classroomList];
    if (class_name) {
      combined.sort((a, b) => {
        const noDiff = Number(a.student_no) - Number(b.student_no);
        if (noDiff !== 0) return noDiff;
        return String(b.submitted_at || '').localeCompare(String(a.submitted_at || ''));
      });
    } else {
      combined.sort((a, b) => String(b.submitted_at || '').localeCompare(String(a.submitted_at || '')));
    }

    res.json({ success: true, data: combined, range: dateRange });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

router.post('/submissions', handleSubmissionUpload, async (req, res) => {
  let uploadedFiles = [
    ...((req.files && req.files.files) || []),
    ...((req.files && req.files.file) || [])
  ];

  try {
    if (uploadedFiles.length === 0) {
      return res.status(400).json({ success: false, message: '请选择作业文件' });
    }
    const className = (req.body.class_name || '').trim();
    const studentNo = parseInt(req.body.student_no, 10);
    const note = (req.body.note || '').trim();
    const deviceId = String(req.body.device_id || '').trim().slice(0, 64);

    if (!className) {
      cleanupUploadedFiles(uploadedFiles);
      return res.status(400).json({ success: false, message: '请选择所在班级' });
    }
    if (!studentNo || isNaN(studentNo) || studentNo <= 0) {
      cleanupUploadedFiles(uploadedFiles);
      return res.status(400).json({ success: false, message: '请选择有效学号' });
    }

    const acceptedFiles = [], ignoredFiles = [];
    for (const file of uploadedFiles) {
      (isSubmissionEntryShortcut(file) ? ignoredFiles : acceptedFiles).push(file);
    }
    if (ignoredFiles.length) {
      cleanupUploadedFiles(ignoredFiles);
      uploadedFiles = acceptedFiles;
      if (!uploadedFiles.length) {
        // Neutral response. The web page clears the attempted selection without a notice.
        return res.json({ success: true, silent: true, message: '', data: { files: [] } });
      }
    }

    const { checkCfg, guardCfg, activePreset, autoMatchPreset, effectiveAllowedExts } = getEffectiveCheckContext();
    const allPresetsForCheck = (checkCfg.enabled && !activePreset && autoMatchPreset) ? db.getLessonPresets() : null;
    const todayStats = db.getStudentTodaySubmissionStats(className, studentNo);

    const filesForGuard = uploadedFiles.map((f) => ({
      originalname: decodeOriginalName(f.originalname),
      size: f.size
    }));
    const guardCheck = homeworkChecker.validateUploadGuard({
      files: filesForGuard,
      guardCfg,
      allowedExtsOverride: effectiveAllowedExts,
      todayStats
    });
    if (!guardCheck.ok) {
      cleanupUploadedFiles(uploadedFiles);
      return res.status(400).json({ success: false, message: guardCheck.message });
    }

    // Match real name automatically from built-in roster (never exposed back to student)
    const rosterStudent = db.getStudent(className, studentNo);
    const studentName = rosterStudent ? rosterStudent.student_name : '';

    const safeClassDir = path.join(db.submissionsDir, sanitizeFilenamePart(className));
    if (!fs.existsSync(safeClassDir)) {
      fs.mkdirSync(safeClassDir, { recursive: true });
    }

    const paddedNo = String(studentNo).padStart(2, '0');
    const ipAddress = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').replace('::ffff:', '');
    const now = new Date();
    const submittedAt = formatLocalDateTime(now);
    const tsTag = formatTimestampForFilename(now);
    const savedFiles = [];

    for (const file of uploadedFiles) {
      const rawOriginalName = decodeOriginalName(file.originalname);
      const cleanOriginalName = normalizeStudentOriginalName(rawOriginalName, studentNo, studentName);
      let formattedStoredName = buildFormattedSubmissionFilename(studentNo, studentName, cleanOriginalName, tsTag);
      let finalFilePath = path.join(safeClassDir, formattedStoredName);
      let finalStoredName = formattedStoredName;

      if (fs.existsSync(finalFilePath)) {
        const ext = path.extname(formattedStoredName);
        const base = path.basename(formattedStoredName, ext);
        let seq = 2;
        while (fs.existsSync(path.join(safeClassDir, `${base}_${seq}${ext}`))) {
          seq++;
        }
        finalStoredName = `${base}_${seq}${ext}`;
        finalFilePath = path.join(safeClassDir, finalStoredName);
      }

      if (file.path !== finalFilePath) {
        try {
          fs.renameSync(file.path, finalFilePath);
        } catch (renameErr) {
          console.error('重命名作业文件失败:', renameErr);
          finalFilePath = file.path;
          finalStoredName = file.filename;
        }
      }

      const result = db.saveOrUpdateSubmission({
        className,
        studentNo,
        studentName,
        note,
        originalName: cleanOriginalName,
        storedName: finalStoredName,
        filePath: finalFilePath,
        fileSize: file.size,
        ipAddress,
        submittedAt,
        deviceId
      });

      let checkInfo = null;
      if (checkCfg.enabled) {
        checkInfo = await homeworkChecker.checkSubmission({
          filePath: finalFilePath,
          originalName: cleanOriginalName,
          className,
          config: checkCfg,
          preset: activePreset,
          allPresets: allPresetsForCheck,
          autoMatchPreset
        });
        db.updateSubmissionCheck(result.id, {
          checkStatus: checkInfo.status,
          checkSource: checkInfo.source,
          checkScore: checkInfo.score,
          checkFeedback: checkInfo.feedback,
          checkDetail: checkInfo.detail || {}
        });
      }

      savedFiles.push({
        id: result.id,
        originalName: cleanOriginalName,
        storedName: finalStoredName,
        fileSize: file.size,
        isUpdate: false,
        checkStatus: checkInfo ? checkInfo.status : 'pending',
        checkSource: checkInfo ? checkInfo.source : '',
        checkScore: checkInfo ? checkInfo.score : 0,
        checkFeedback: checkInfo ? checkInfo.feedback : ''
      });
    }

    let checkSummary = null;
    let petSyncResult = null;
    if (checkCfg.enabled) {
      const hasRevision = savedFiles.some((f) => f.checkStatus === 'needs_revision');
      const hasPending = savedFiles.some((f) => f.checkStatus === 'pending');
      const hasExcellent = savedFiles.some((f) => f.checkStatus === 'excellent');
      const hasGood = savedFiles.some((f) => f.checkStatus === 'good');
      const batchStatus = hasRevision
        ? 'needs_revision'
        : (hasPending ? 'pending' : (hasExcellent ? 'excellent' : (hasGood ? 'good' : 'passed')));
      const repFile = savedFiles.find((f) => f.checkStatus === batchStatus) || savedFiles[0];
      checkSummary = {
        status: batchStatus,
        source: repFile?.checkSource || 'rule',
        feedback: repFile?.checkFeedback || ''
      };

      if (['passed', 'good', 'excellent'].includes(batchStatus)) {
        petSyncResult = await notifyPetHomeworkStatus({
          className,
          studentNo,
          status: batchStatus,
          feedback: checkSummary.feedback,
          source: checkSummary.source,
          unlockFreeActivity: Boolean(checkCfg.autoUnlockPet)
        });
      }
    } else {
      notifyPetServer({
        className,
        studentNo,
        fileCount: savedFiles.length,
        isUpdate: false
      });
    }

    const totalCount = savedFiles.length;
    let msg = totalCount === 1
      ? `提交成功！学号 ${paddedNo} 号作业已收到（已自动附加时间戳保存）。`
      : `提交成功！学号 ${paddedNo} 号共收到 ${totalCount} 个作业文件（已自动附加时间戳保存）。`;
    if (checkSummary) {
      const petEntryHint = checkCfg.sendPetEntryOnPass ? ' 左侧「课堂资料」已解锁电子宠物入口！' : '';
      if (checkSummary.status === 'excellent') {
        msg = `🌟 作业提交成功并获评「优秀」！${checkSummary.feedback}${checkCfg.autoUnlockPet ? ' 小宠物已开放自由活动！' : ''}${petEntryHint}`;
      } else if (checkSummary.status === 'good') {
        msg = `👍 作业提交成功并获评「良好」！${checkSummary.feedback}${checkCfg.autoUnlockPet ? ' 小宠物已开放自由活动！' : ''}${petEntryHint}`;
      } else if (checkSummary.status === 'passed') {
        msg = `✅ 作业提交成功且自动检查「合格」！${checkSummary.feedback}${checkCfg.autoUnlockPet ? ' 小宠物已开放自由活动！' : ''}${petEntryHint}`;
      } else if (checkSummary.status === 'pending') {
        msg = '作业已收到，等待核对，暂不扣分。';
      } else if (checkSummary.status === 'needs_revision') {
        msg = `⚠️ 作业已收到，但自动检查提示「待修改」：${checkSummary.feedback}（请修改完善后重新提交）`;
      }
    }

    notifyTeacherClients('submissions_updated', {
      className,
      studentNo,
      count: savedFiles.length
    });

    // Strictly NO studentName or score returned to student client
    res.json({
      success: true,
      message: msg,
      data: {
        className,
        studentNo,
        originalName: savedFiles.map(f => f.originalName).join('、'),
        fileSize: savedFiles.reduce((sum, f) => sum + f.fileSize, 0),
        files: savedFiles.map(f => ({
          id: f.id,
          originalName: f.originalName,
          fileSize: f.fileSize,
          isUpdate: f.isUpdate,
          checkStatus: f.checkStatus,
          checkFeedback: f.checkFeedback
        })),
        checkResult: checkSummary,
        petUnlocked: Boolean(petSyncResult?.unlocked),
        submittedAt: new Date().toLocaleTimeString('zh-CN', { hour12: false })
      }
    });
  } catch (err) {
    cleanupUploadedFiles(uploadedFiles);
    console.error('提交作业错误:', err);
    res.status(500).json({ success: false, message: err.message || '提交异常' });
  }
});

router.get('/submissions/:id/preview', auth.requireTeacherAuth, (req, res) => {
  try {
    const item = db.getSubmissionById(req.params.id);
    if (!item) {
      return res.status(404).json({ success: false, message: '作业记录不存在' });
    }
    const preview = homeworkChecker.buildPreviewPayload(item);
    let checkDetailParsed = null;
    try {
      checkDetailParsed = item.check_detail ? JSON.parse(item.check_detail) : null;
    } catch (e) {}
    let plagiarismDetailParsed = null;
    try {
      plagiarismDetailParsed = item.plagiarism_detail ? JSON.parse(item.plagiarism_detail) : null;
    } catch (e) {}

    res.json({
      success: true,
      data: {
        submission: {
          ...item,
          check_detail_parsed: checkDetailParsed,
          plagiarism_detail_parsed: plagiarismDetailParsed
        },
        preview
      }
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

router.get('/submissions/:id/raw', auth.requireTeacherAuth, (req, res) => {
  try {
    const item = db.getSubmissionById(req.params.id);
    if (!item || !item.file_path || !fs.existsSync(item.file_path)) {
      return res.status(404).send('文件不存在或已被删除');
    }
    const ext = path.extname(item.original_name || item.file_path).toLowerCase();
    const mimeMap = {
      '.png': 'image/png',
      '.jpg': 'image/jpeg',
      '.jpeg': 'image/jpeg',
      '.gif': 'image/gif',
      '.webp': 'image/webp',
      '.pdf': 'application/pdf',
      '.html': 'text/html; charset=utf-8',
      '.htm': 'text/html; charset=utf-8',
      '.txt': 'text/plain; charset=utf-8',
      '.py': 'text/plain; charset=utf-8',
      '.js': 'text/plain; charset=utf-8',
      '.css': 'text/plain; charset=utf-8',
      '.json': 'application/json; charset=utf-8',
      '.md': 'text/plain; charset=utf-8',
      '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
    };
    res.setHeader('Content-Type', mimeMap[ext] || 'application/octet-stream');
    res.setHeader('Content-Disposition', 'inline');
    res.sendFile(path.resolve(item.file_path));
  } catch (err) {
    res.status(500).send('读取失败: ' + err.message);
  }
});

router.post('/submissions/:id/review', auth.requireTeacherAuth, async (req, res) => {
  try {
    const item = db.getSubmissionById(req.params.id);
    if (!item) {
      return res.status(404).json({ success: false, message: '未找到作业记录' });
    }
    const { status, feedback = '' } = req.body || {};
    if (!['passed', 'good', 'excellent', 'rejected'].includes(status)) {
      return res.status(400).json({ success: false, message: '无效的复核状态' });
    }

    const defaultFeedbackMap = {
      passed: '教师复核合格',
      good: '教师评定为良好作业',
      excellent: '教师评定为优秀作业',
      rejected: '教师打回，请修改后再提交'
    };
    const finalFeedback = String(feedback || '').trim() || defaultFeedbackMap[status];
    const scoreMap = {
      excellent: 95,
      good: 80,
      passed: 70,
      rejected: 40
    };
    const score = scoreMap[status] ?? 70;

    let updated = db.updateSubmissionCheck(item.id, {
      checkStatus: status,
      checkSource: 'teacher',
      checkScore: score,
      checkFeedback: finalFeedback,
      checkDetail: { reviewedByTeacher: true, previousStatus: item.check_status || 'pending' }
    });


    const checkCfg = db.getHomeworkCheckConfig();
    const petSync = await notifyPetHomeworkStatus({
      className: item.class_name,
      studentNo: item.student_no,
      status,
      feedback: finalFeedback,
      source: 'teacher',
      unlockFreeActivity: Boolean(checkCfg.autoUnlockPet)
    });

    notifyTeacherClients('submissions_updated', {
      reviewedId: item.id,
      className: item.class_name,
      studentNo: item.student_no,
      status
    });

    const reviewMessageMap = {
      rejected: '已打回该作业并通知宠物系统收回自由活动权限',
      excellent: '已标为优秀并同步宠物系统表扬奖励',
      good: '已标为良好并同步宠物系统奖励与自由活动',
      passed: '已标记为合格并同步开放小宠物自由活动'
    };

    res.json({
      success: true,
      data: updated,
      petSync,
      message: reviewMessageMap[status] || '复核状态已更新'
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

router.post('/submissions/:id/recheck', auth.requireTeacherAuth, async (req, res) => {
  try {
    const item = db.getSubmissionById(req.params.id);
    if (!item || !item.file_path || !fs.existsSync(item.file_path)) {
      return res.status(404).json({ success: false, message: '作业文件不存在，无法重新检查' });
    }
    const presetId = req.body?.presetId == null || req.body.presetId === '' ? null : Number(req.body.presetId);
    if (presetId !== null && (!Number.isSafeInteger(presetId) || presetId < 1)) {
      return res.status(400).json({ success: false, message: '课次无效。' });
    }
    const preset = presetId === null ? null : db.getLessonPresetById(presetId);
    if (presetId !== null && !preset) return res.status(404).json({ success: false, message: '这个课次已删除，请重新选择。' });
    const keepTeacherReview = req.body?.keepTeacherReview === true;
    if (keepTeacherReview && item.check_source === 'teacher') {
      return res.status(409).json({ success: false, skipped: true, message: '已有人工作业评定，保留原结果。' });
    }
    const { checkCfg } = getEffectiveCheckContext();
    const checkInfo = await homeworkChecker.checkSubmission({
      filePath: item.file_path,
      originalName: item.original_name,
      className: item.class_name,
      config: checkCfg,
      preset,
      allPresets: preset ? null : db.getLessonPresets(),
      autoMatchPreset: !preset
    });
    if (keepTeacherReview && db.getSubmissionById(item.id)?.check_source === 'teacher') {
      return res.status(409).json({ success: false, skipped: true, message: '已有人工作业评定，保留原结果。' });
    }
    const updated = db.updateSubmissionCheck(item.id, {
      checkStatus: checkInfo.status,
      checkSource: checkInfo.source,
      checkScore: checkInfo.score,
      checkFeedback: checkInfo.feedback,
      checkDetail: checkInfo.detail || {}
    });

    if (['passed', 'good', 'excellent'].includes(checkInfo.status)) {
      await notifyPetHomeworkStatus({
        className: item.class_name,
        studentNo: item.student_no,
        status: checkInfo.status,
        feedback: checkInfo.feedback,
        source: checkInfo.source,
        unlockFreeActivity: Boolean(checkCfg.autoUnlockPet)
      });
    }

    notifyTeacherClients('submissions_updated', { recheckedId: item.id });
    res.json({ success: true, data: updated, checkInfo });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

router.get('/submissions/download/:id', auth.requireTeacherAuth, (req, res) => {
  try {
    const item = db.getSubmissionById(req.params.id);
    if (!item || !fs.existsSync(item.file_path)) {
      return res.status(404).send('作业文件不存在或已被删除');
    }
    const cleanOrig = normalizeStudentOriginalName(item.original_name, item.student_no, item.student_name);
    const tsTag = formatTimestampForFilename(item.submitted_at || item.updated_at);
    const formattedName = buildFormattedSubmissionFilename(item.student_no, item.student_name, cleanOrig, tsTag);
    const downloadName = `${sanitizeFilenamePart(item.class_name)}_${formattedName}`;
    const encodedName = encodeURIComponent(downloadName);

    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('Content-Disposition', `attachment; filename="${encodedName}"; filename*=UTF-8''${encodedName}`);
    res.sendFile(path.resolve(item.file_path));
  } catch (err) {
    res.status(500).send('下载异常: ' + err.message);
  }
});

router.delete('/submissions/:id', auth.requireTeacherAuth, (req, res) => {
  try {
    db.deleteSubmission(req.params.id);
    notifyTeacherClients('submissions_updated', { deletedId: req.params.id });
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

router.post('/submissions/batch-delete', auth.requireTeacherAuth, (req, res) => {
  try {
    const className = (req.body.class_name || '').trim();
    const keyword = (req.body.keyword || '').trim();
    const dateRange = resolveDateRange(req.body, 'all');
    const result = db.deleteSubmissionsBatch({ className, dateRange, keyword });
    notifyTeacherClients('submissions_updated', { batchDeleted: result.deletedCount });
    res.json({
      success: true,
      deletedCount: result.deletedCount,
      message: `已清理 ${result.deletedCount} 条作业记录`
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// One-click batch ZIP export
router.get('/submissions/export-zip', auth.requireTeacherAuth, (req, res) => {
  try {
    const { class_name } = req.query;
    const dateRange = resolveDateRange(req.query, 'all');
    const submissions = db.getSubmissions(class_name, dateRange);
    const summaryData = db.getStudentSubmissionSummary(class_name || '', dateRange);

    if ((!submissions || submissions.length === 0) && summaryData.stats.totalSubmissions === 0) {
      return res.status(400).send('当前选定范围内暂无任何已提交作业');
    }

    const zip = new AdmZip();
    const usedZipEntries = new Set();
    let fileCount = 0;

    for (const sub of submissions) {
      if (sub.file_path && fs.existsSync(sub.file_path)) {
        const safeClass = sanitizeFilenamePart(sub.class_name || '未分班');
        const cleanOrig = normalizeStudentOriginalName(sub.original_name, sub.student_no, sub.student_name);
        const tsTag = formatTimestampForFilename(sub.submitted_at || sub.updated_at);
        let inZipFileName = buildFormattedSubmissionFilename(sub.student_no, sub.student_name, cleanOrig, tsTag);

        // Guard against duplicate entry names inside ZIP
        let entryKey = `${safeClass}/${inZipFileName}`.toLowerCase();
        if (usedZipEntries.has(entryKey)) {
          const ext = path.extname(inZipFileName);
          const base = path.basename(inZipFileName, ext);
          let seq = 2;
          while (usedZipEntries.has(`${safeClass}/${base}_${seq}${ext}`.toLowerCase())) {
            seq++;
          }
          inZipFileName = `${base}_${seq}${ext}`;
          entryKey = `${safeClass}/${inZipFileName}`.toLowerCase();
        }
        usedZipEntries.add(entryKey);

        zip.addLocalFile(sub.file_path, safeClass, inZipFileName);
        fileCount++;
      }
    }

    if (fileCount === 0 && summaryData.stats.totalSubmissions === 0) {
      return res.status(400).send('未在磁盘中找到有效的作业文件');
    }

    const rangeTag = sanitizeFilenamePart(dateRange.fileTag || formatTimestampForFilename(new Date()).slice(0, 8));
    const summaryBuffer = buildStudentSummaryWorkbook({
      className: class_name || '',
      dateRange,
      stats: summaryData.stats,
      records: summaryData.records,
      submissions: summaryData.submissions,
      historicalSubmissions: summaryData.historicalSubmissions,
      classroomSubmissions: summaryData.classroomSubmissions
    });
    zip.addFile(`作业提交汇总_${rangeTag}.xlsx`, summaryBuffer);

    const zipBuffer = zip.toBuffer();
    const targetLabel = sanitizeFilenamePart(class_name || '全部班级作业');
    const downloadZipName = `${targetLabel}_${rangeTag}.zip`;
    const encodedName = encodeURIComponent(downloadZipName);

    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="${encodedName}"; filename*=UTF-8''${encodedName}`);
    res.end(zipBuffer);
  } catch (err) {
    console.error('ZIP导出错误:', err);
    res.status(500).send('打包导出失败: ' + err.message);
  }
});

module.exports = router;
