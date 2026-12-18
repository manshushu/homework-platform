'use strict';
const express = require('express');
const path = require('path');
const fs = require('fs');
const multer = require('multer');
const AdmZip = require('adm-zip');
const { resolveDateRange, formatLocalDateTime, formatTimestampForFilename } = require('../../utils/dateRange');
const auth = require('../../utils/auth');
const { buildStudentSummaryWorkbook } = require('../../utils/summaryExcel');
const homeworkChecker = require('../../utils/homeworkChecker');
const db = require('../../db');
const sseHub = require('../../utils/sseHub');
const { notifyPetServer, notifyPetHomeworkStatus } = require('../../utils/petSync');
const {
  decodeOriginalName,
  getEffectiveCheckContext,
  sanitizeFilenamePart,
  normalizeStudentOriginalName,
  buildFormattedSubmissionFilename,
  cleanupUploadedFiles,
  isSubmissionEntryShortcut
} = require('./helpers');

const router = express.Router();
const { notifyTeacherClients } = sseHub;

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
