const express = require('express');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const multer = require('multer');
const router = express.Router();
const db = require('../db');
const classroomDb = require('../classroomDb');
const classroomAuth = require('../utils/classroomAuth');
const aggregator = require('../utils/classroomAggregator');
const auth = require('../utils/auth');
const sseHub = require('../utils/sseHub');
const homeworkChecker = require('../utils/homeworkChecker');
const { notifyPetHomeworkStatus, notifyPetSwitchClass } = require('../utils/petSync');
const { parseDocxWorksheet } = require('../utils/docxWorksheetParser');
const { planLessonBinding } = require('../utils/worksheetHtmlBinding');
const { formatLocalDateTime, resolveDateRange } = require('../utils/dateRange');

function studentWorksheetTemplate(template) {
  if (!template?.config) return template;
  return {
    ...template,
    config: {
      ...template.config,
      activities: (template.config.activities || []).map((act) => ({
        ...act,
        items: (act.items || []).map(({ correctValue: _answer, ...item }) => ({
          ...item,
          ...(Array.isArray(item.rows) ? {
            rows: item.rows.map((row) => row.map(({ correctValue: _cellAnswer, ...cell }) => cell))
          } : {})
        }))
      }))
    }
  };
}

function toPetSyncRecord(petSync) {
  if (!petSync || typeof petSync !== 'object') return null;
  return {
    success: Boolean(petSync.success),
    applied: Boolean(petSync.applied),
    unlocked: Boolean(petSync.unlocked),
    reason: petSync.reason || '',
    summary: petSync.summary || '',
    currentClassName: petSync.currentClassName || '',
    syncedAt: petSync.syncedAt || ''
  };
}

async function executeClassroomAttemptCheck(attemptId) {
  const attempt = classroomDb.getAttemptById(attemptId);
  if (!attempt) return null;
  const batch = classroomDb.getBatchById(attempt.batchId);
  const template = batch ? classroomDb.getTemplate(batch.templateId, batch.templateVersion) : null;
  if (!template) return null;

  const frozen=attempt.status==='submitted' && Array.isArray(attempt.submittedSnapshot?.items);
  const answers = frozen ? attempt.submittedSnapshot.items : classroomDb.getAttemptAnswers(attempt.id);
  const events = classroomDb.getAttemptEvents(attempt.id);
  const checkCfg = db.getHomeworkCheckConfig();

  const checkInfo = await homeworkChecker.checkClassroomAttempt({
    template,
    answers,
    events,
    config: checkCfg
  });

  function checkCurrent(){
    const current=classroomDb.getAttemptById(attempt.id);
    if(!current || (current.checkSource==='teacher' && (attempt.checkSource!=='teacher'||current.checkedAt!==attempt.checkedAt))){
      throw new Error('教师已经复核，未覆盖');
    }
    if(frozen&&current.status==='submitted'&&current.submittedAt===attempt.submittedAt)return;
    const latest=classroomDb.getAttemptAnswers(attempt.id);
    if(latest.length!==answers.length || answers.some(a=>!latest.some(b=>a.itemId===b.itemId&&a.version===b.version))){
      throw new Error('作答已更新，请重新批改');
    }
  }
  checkCurrent();
  let petSync = null;
  if (['passed', 'good', 'excellent'].includes(checkInfo.status)) {
    petSync = await notifyPetHomeworkStatus({
      className: attempt.className,
      studentNo: attempt.studentNo,
      status: checkInfo.status,
      feedback: checkInfo.feedback,
      source: checkInfo.source || 'ai',
      unlockFreeActivity: Boolean(checkCfg.autoUnlockPet)
    });
  }

  checkCurrent();
  const petSyncRecord = toPetSyncRecord(petSync);
  const baseDetail = checkInfo.detail && typeof checkInfo.detail === 'object' ? checkInfo.detail : {};
  const checkedAnswerVersions = Object.fromEntries((answers || []).map((a) => [a.itemId, a.version]));
  const detailWithVersions = { ...baseDetail, checkedAnswerVersions };
  const updated = classroomDb.updateAttemptCheck(attempt.id, {
    checkStatus: checkInfo.status,
    checkSource: checkInfo.source,
    checkScore: checkInfo.score,
    checkFeedback: checkInfo.feedback,
    checkDetail: petSyncRecord ? { ...detailWithVersions, petSync: petSyncRecord } : detailWithVersions
  });

  sseHub.notifyTeacherClients('classroom_updated', {
    batchId: attempt.batchId,
    studentNo: attempt.studentNo,
    reason: 'checked'
  });
  sseHub.notifyTeacherClients('submissions_updated', {
    source: 'classroom',
    batchId: attempt.batchId,
    studentNo: attempt.studentNo
  });

  return { attempt: updated, checkInfo, petSync };
}

const uploadHtml = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 }
});

function extractGrantedHints(events = []) {
  const map = {};
  for (const ev of events) {
    if (ev.eventType !== 'hint_requested') continue;
    const p = ev.payload || {};
    if (p.granted === false) continue;
    const key = ev.itemId || ev.activityId || 'default';
    if (!map[key]) map[key] = [];
    if (!map[key].some((h) => h.level === p.level)) {
      map[key].push({
        level: Number(p.level) || 1,
        text: String(p.text || ''),
        ts: ev.serverTs
      });
    }
  }
  return map;
}

function findActivityAndHint(template, activityId, itemId) {
  const activities = template?.config?.activities || [];
  let foundAct = null;
  let foundItem = null;
  for (const act of activities) {
    if (activityId && act.id !== activityId) continue;
    foundAct = act;
    for (const item of (act.items || [])) {
      if (item.id === itemId) {
        foundItem = item;
        break;
      }
    }
    if (foundItem) break;
  }
  if (!foundAct && itemId) {
    for (const act of activities) {
      for (const item of (act.items || [])) {
        if (item.id === itemId) {
          foundAct = act;
          foundItem = item;
          break;
        }
      }
      if (foundItem) break;
    }
  }
  return { activity: foundAct, item: foundItem };
}

/* ==================== Student Routes ==================== */

router.get('/active', (req, res) => {
  try {
    const className = String(req.query.class_name || '').trim();
    if (!className) {
      return res.json({ success: true, data: { active: false, batch: null } });
    }
    const batch = classroomDb.getActiveBatchForClass(className);
    if (!batch) {
      return res.json({ success: true, data: { active: false, batch: null } });
    }
    const tpl = classroomDb.getTemplate(batch.templateId, batch.templateVersion);
    return res.json({
      success: true,
      data: {
        active: true,
        batch: {
          id: batch.id,
          className: batch.className,
          templateId: batch.templateId,
          templateVersion: batch.templateVersion,
          title: batch.title,
          status: batch.status,
          control: batch.control,
          startedAt: batch.startedAt
        },
        templateSummary: tpl ? {
          id: tpl.id,
          version: tpl.version,
          title: tpl.title,
          subtitle: tpl.config?.subtitle || '',
          coreQuestion: tpl.config?.coreQuestion || ''
        } : null
      }
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

// Always allow joining/resuming while batch is active
router.post('/join', (req, res) => {
  try {
    const rawBatchId = req.body.batchId;
    const className = String(req.body.className || '').trim();
    const studentNo = parseInt(req.body.studentNo, 10);
    const deviceId = String(req.body.deviceId || '').trim().slice(0, 64);

    if (!className || !studentNo || isNaN(studentNo) || studentNo <= 0) {
      return res.status(400).json({ success: false, message: '请选择有效的班级和学号' });
    }

    const batch = rawBatchId
      ? classroomDb.getBatchById(rawBatchId)
      : classroomDb.getActiveBatchForClass(className);

    if (!batch) {
      return res.status(404).json({ success: false, message: '当前班级尚未开启课堂学习单' });
    }
    if (batch.className !== className) {
      return res.status(400).json({ success: false, message: '所选班级与课堂批次不一致' });
    }

    const validNos = db.getClassStudentNos(className);
    if (!validNos.includes(studentNo)) {
      return res.status(400).json({ success: false, message: '学号不在本班名单范围内' });
    }

    const existing = classroomDb.getAttempt(batch.id, studentNo);
    if (!existing && batch.status !== 'active') {
      return res.status(403).json({
        success: false,
        code: 'BATCH_ENDED',
        message: '本堂学习单已结束'
      });
    }

    const tpl = classroomDb.getTemplate(batch.templateId, batch.templateVersion);
    if (!tpl) {
      return res.status(500).json({ success: false, message: '学习单模板配置缺失' });
    }

    const rosterStudent = db.getStudent(className, studentNo);
    const initialActivity = tpl.config?.activities?.[0]?.id || '';
    const { attempt, created } = classroomDb.getOrCreateAttempt({
      batchId: batch.id,
      className,
      studentNo,
      studentName: rosterStudent?.student_name || '',
      deviceId,
      initialActivity
    });

    if (created) {
      classroomDb.recordEventsBatch({
        attemptId: attempt.id,
        batchId: batch.id,
        studentNo,
        events: [{
          eventId: `join_${attempt.id}_${Date.now()}`,
          seq: 1,
          activityId: initialActivity,
          eventType: 'enter_activity',
          payload: { activityTitle: tpl.config?.activities?.[0]?.title || '' },
          clientTs: formatLocalDateTime(new Date())
        }]
      });
      sseHub.notifyTeacherClients('classroom_updated', {
        batchId: batch.id,
        studentNo,
        reason: 'student_joined'
      });
    }

    const token = classroomAuth.createAttemptToken({
      attemptId: attempt.id,
      batchId: batch.id,
      className,
      studentNo,
      deviceId
    });
    classroomAuth.setAttemptCookie(res, token);

    const events = classroomDb.getAttemptEvents(attempt.id);
    const runs = classroomDb.getAttemptRuns(attempt.id);
    const answers = classroomDb.getAttemptAnswers(attempt.id);
    const grantedHints = extractGrantedHints(events);

    return res.json({
      success: true,
      data: {
        token,
        batch,
        template: studentWorksheetTemplate(tpl),
        attempt: classroomDb.getAttemptById(attempt.id),
        runs,
        answers,
        grantedHints
      }
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

router.get('/attempt/state', classroomAuth.requireStudentAttempt, (req, res) => {
  try {
    const { attemptId, batchId } = req.classroomAuth;
    const pendingCount = Number(req.query.pending) || 0;
    classroomDb.touchAttemptHeartbeat(attemptId, pendingCount);

    const batch = classroomDb.getBatchById(batchId);
    const tpl = batch ? classroomDb.getTemplate(batch.templateId, batch.templateVersion) : null;
    const attempt = classroomDb.getAttemptById(attemptId);
    const events = classroomDb.getAttemptEvents(attemptId);
    const runs = classroomDb.getAttemptRuns(attemptId);
    const answers = classroomDb.getAttemptAnswers(attemptId);
    const grantedHints = extractGrantedHints(events);

    return res.json({
      success: true,
      data: {
        batch,
        template: studentWorksheetTemplate(tpl),
        attempt,
        runs,
        answers,
        grantedHints
      }
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

// Unlock next step after finishing current activity
router.post('/attempt/unlock-next', classroomAuth.requireStudentAttempt, (req, res) => {
  try {
    const { attemptId, batchId, studentNo } = req.classroomAuth;
    const batch = classroomDb.getBatchById(batchId);
    if (!batch) {
      return res.status(404).json({ success: false, message: '课堂批次不存在' });
    }
    if (batch.status !== 'active') {
      return res.status(403).json({ success: false, code: 'BATCH_ENDED', message: '本批次已结束' });
    }

    const tpl = classroomDb.getTemplate(batch.templateId, batch.templateVersion);
    const activities = tpl?.config?.activities || [];
    const maxStep = Math.max(1, activities.length);
    const targetStep = Math.max(1, Math.min(maxStep, Number(req.body.step) || 1));
    const targetAct = activities[targetStep - 1] || null;

    const updated = classroomDb.updateAttemptUnlockedStep(attemptId, targetStep, targetAct?.id || '');
    if (targetStep>1) require('../utils/stageLive').schedule(attemptId,activities[targetStep-2]?.id);
    const evId = `unlock_step_${targetStep}_${attemptId}`;
    classroomDb.recordEventsBatch({
      attemptId,
      batchId,
      studentNo,
      events: [{
        eventId: evId,
        seq: Math.max(Number(req.body.seq) || 0, (updated?.lastAckSeq || 0) + 1),
        activityId: targetAct?.id || '',
        eventType: 'step_unlocked',
        payload: { step: targetStep, activityTitle: targetAct?.title || '' },
        clientTs: formatLocalDateTime(new Date())
      }]
    });

    sseHub.notifyTeacherClients('classroom_updated', {
      batchId,
      studentNo,
      reason: 'step_unlocked'
    });

    return res.json({
      success: true,
      data: { attempt: classroomDb.getAttemptById(attemptId) }
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

router.post('/events', classroomAuth.requireStudentAttempt, (req, res) => {
  try {
    const { attemptId, batchId, studentNo } = req.classroomAuth;
    const batch = classroomDb.getBatchById(batchId);
    if (!batch) {
      return res.status(404).json({ success: false, message: '课堂批次不存在' });
    }

    const isFlush = req.body.flush === true;
    if (batch.status !== 'active' && !isFlush) {
      return res.status(403).json({
        success: false,
        code: 'BATCH_ENDED',
        message: '本批次已结束'
      });
    }

    const events = Array.isArray(req.body.events) ? req.body.events : [];
    if (events.length === 0) {
      return res.json({
        success: true,
        data: { ackEventIds: [], insertedCount: 0, lastAckSeq: 0, batch }
      });
    }

    const result = classroomDb.recordEventsBatch({
      attemptId,
      batchId,
      studentNo,
      events
    });

    if (result.insertedCount > 0) {
      sseHub.notifyTeacherClients('classroom_updated', {
        batchId,
        studentNo,
        reason: 'events'
      });
    }

    return res.json({
      success: true,
      data: {
        ...result,
        batch
      }
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

router.post('/answers', classroomAuth.requireStudentAttempt, (req, res) => {
  try {
    const { attemptId, batchId, studentNo } = req.classroomAuth;
    const batch = classroomDb.getBatchById(batchId);
    if (!batch) {
      return res.status(404).json({ success: false, message: '课堂批次不存在' });
    }
    if (batch.status !== 'active') {
      return res.status(403).json({
        success: false,
        code: 'BATCH_ENDED',
        message: '本批次已结束，当前内容为只读状态'
      });
    }

    const { activityId = '', itemId, answer, referencedRunId = '', baseVersion = 0 } = req.body;
    if (!itemId) {
      return res.status(400).json({ success: false, message: '缺少题目编号' });
    }

    if(classroomDb.getAttemptById(attemptId)?.status==='submitted'){
      return res.status(409).json({success:false,code:'ALREADY_SUBMITTED',message:'学习单已提交，答案已锁定'});
    }
    const saveRes = classroomDb.saveAnswerWithVersion({
      attemptId,
      batchId,
      studentNo,
      activityId,
      itemId,
      answer,
      referencedRunId,
      baseVersion
    });

    if (saveRes.conflict) {
      return res.status(409).json({
        success: false,
        code: 'VERSION_CONFLICT',
        message: '检测到更新的已保存版本，已同步服务端最新作答',
        data: {
          latestAnswer: saveRes.latestAnswer
        }
      });
    }

    const attemptRow = classroomDb.getAttemptById(attemptId);
    const nextSeq = Math.max(Number(req.body.seq) || 0, (attemptRow?.lastAckSeq || 0) + 1);
    const evId = `ans_${itemId}_v${saveRes.answer.version}_${Date.now()}`;
    classroomDb.recordEventsBatch({
      attemptId,
      batchId,
      studentNo,
      events: [{
        eventId: evId,
        seq: nextSeq,
        activityId,
        itemId,
        runId: referencedRunId,
        eventType: 'answer_saved',
        payload: {
          version: saveRes.answer.version,
          referencedRunId,
          answerSnapshot: saveRes.answer.answer
        },
        clientTs: formatLocalDateTime(new Date())
      }]
    });

    require('../utils/stageLive').schedule(attemptId,activityId, true);
    sseHub.notifyTeacherClients('classroom_updated', {
      batchId,
      studentNo,
      reason: 'answer_saved'
    });

    return res.json({
      success: true,
      data: {
        answer: saveRes.answer,
        batch
      }
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

// Hints are always open by default
router.post('/hint', classroomAuth.requireStudentAttempt, (req, res) => {
  try {
    const { attemptId, batchId, studentNo } = req.classroomAuth;
    const batch = classroomDb.getBatchById(batchId);
    if (!batch) {
      return res.status(404).json({ success: false, message: '课堂批次不存在' });
    }
    const tpl = classroomDb.getTemplate(batch.templateId, batch.templateVersion);
    const activityId = String(req.body.activityId || '').trim();
    const itemId = String(req.body.itemId || '').trim();
    const { activity, item } = findActivityAndHint(tpl, activityId, itemId);

    const hintText = String(item?.hint || activity?.hint || '').trim();
    if (!hintText) {
      return res.json({
        success: true,
        data: { granted: false, reason: '本题暂未设置提示', level: 0, text: '' }
      });
    }

    const attemptRow = classroomDb.getAttemptById(attemptId);
    const nextSeq = Math.max(Number(req.body.seq) || 0, (attemptRow?.lastAckSeq || 0) + 1);
    const evId = req.body.eventId || `hint_${activityId || itemId}_${crypto.randomUUID().slice(0, 8)}`;
    classroomDb.recordEventsBatch({
      attemptId,
      batchId,
      studentNo,
      events: [{
        eventId: evId,
        seq: nextSeq,
        activityId: activity?.id || activityId,
        itemId,
        eventType: 'hint_requested',
        payload: {
          granted: true,
          level: 1,
          text: hintText
        },
        clientTs: formatLocalDateTime(new Date())
      }]
    });

    sseHub.notifyTeacherClients('classroom_updated', {
      batchId,
      studentNo,
      reason: 'hint_requested'
    });

    return res.json({
      success: true,
      data: {
        granted: true,
        level: 1,
        text: hintText
      }
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

router.post('/submit', classroomAuth.requireStudentAttempt, async (req, res) => {
  try {
    const { attemptId, batchId, studentNo } = req.classroomAuth;
    const batch = classroomDb.getBatchById(batchId);
    if (!batch) {
      return res.status(404).json({ success: false, message: '课堂批次不存在' });
    }
    const existing = classroomDb.getAttemptById(attemptId);
    if (existing?.status === 'submitted' && existing.submittedSnapshot) {
      return res.json({
        success: true,
        data: { attempt: existing, alreadySubmitted: true }
      });
    }

    if (batch.status !== 'active') {
      return res.status(403).json({
        success: false,
        code: 'BATCH_ENDED',
        message: '本批次已结束'
      });
    }

    classroomDb.recordEventsBatch({
      attemptId,
      batchId,
      studentNo,
      events: [{
        eventId: req.body.eventId || `submit_${attemptId}`,
        seq: Math.max(Number(req.body.seq) || 0, (existing?.lastAckSeq || 0) + 1),
        activityId: req.body.activityId || '',
        eventType: 'worksheet_submitted',
        payload: { submittedAt: formatLocalDateTime(new Date()) },
        clientTs: formatLocalDateTime(new Date())
      }]
    });

    const result = classroomDb.submitAttempt(attemptId);

    // Follow global auto-check switch; errors never block student submission
    try {
      const checkCfg = db.getHomeworkCheckConfig();
      if (checkCfg.enabled) {
        await executeClassroomAttemptCheck(attemptId);
      }
    } catch (checkErr) {
      console.warn('[ClassroomSubmit] 自动批改异常（已忽略以免影响学生交单）:', checkErr.message);
    }

    sseHub.notifyTeacherClients('classroom_updated', {
      batchId,
      studentNo,
      reason: 'submitted'
    });
    sseHub.notifyTeacherClients('submissions_updated', {
      source: 'classroom',
      batchId,
      studentNo
    });

    return res.json({
      success: true,
      data: result
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

/* ==================== Teacher Routes ==================== */

router.get('/templates', auth.requireTeacherAuth, (req, res) => {
  try {
    const list = classroomDb.getTemplates();
    return res.json({ success: true, data: list });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

router.post('/templates', auth.requireTeacherAuth, (req, res) => {
  try {
    const saved = classroomDb.saveTemplate(req.body);
    return res.json({ success: true, data: saved, message: `已保存课程模板「${saved.title}」` });
  } catch (err) {
    return res.status(400).json({ success: false, message: err.message });
  }
});

router.post('/templates/import', auth.requireTeacherAuth, (req, res) => {
  try {
    const configObj = req.body && req.body.config ? req.body.config : req.body;
    const saved = classroomDb.saveTemplate(configObj);
    return res.json({ success: true, data: saved, message: `已导入课程模板「${saved.title}」` });
  } catch (err) {
    return res.status(400).json({ success: false, message: err.message });
  }
});

// One-click create/update template from Word (.docx) and/or offline HTML (.html)
router.post('/templates/from-files', auth.requireTeacherAuth, uploadHtml.fields([
  { name: 'docx', maxCount: 1 },
  { name: 'html', maxCount: 1 }
]), (req, res) => {
  try {
    const docxFile = req.files?.docx?.[0] || null;
    const htmlFile = req.files?.html?.[0] || null;
    const existingId = classroomDb.sanitizeTemplateId(req.body.templateId || '');
    const duplicateAction = String(req.body.duplicateAction || '').trim(); // '' | 'overwrite' | 'create_new'
    const targetTemplateId = classroomDb.sanitizeTemplateId(req.body.targetTemplateId || '');

    let existingTpl = existingId ? classroomDb.getTemplate(existingId) : null;
    if (!existingTpl && duplicateAction === 'overwrite' && targetTemplateId) {
      existingTpl = classroomDb.getTemplate(targetTemplateId);
    }

    if (!docxFile && !htmlFile) {
      return res.status(400).json({ success: false, message: '请至少上传一个 Word 学习单 (.docx) 或互动网页 (.html)' });
    }

    if (htmlFile) {
      const origHtmlName = Buffer.from(htmlFile.originalname || 'app.html', 'latin1').toString('utf8');
      const ext = path.extname(origHtmlName).toLowerCase();
      if (ext !== '.html' && ext !== '.htm') {
        return res.status(400).json({ success: false, message: '互动网页仅支持 .html 或 .htm 格式' });
      }
    }

    if (docxFile) {
      const origDocxName = Buffer.from(docxFile.originalname || '学习单.docx', 'latin1').toString('utf8');
      if (path.extname(origDocxName).toLowerCase() !== '.docx') {
        return res.status(400).json({ success: false, message: '学习单文档仅支持 .docx 格式' });
      }
    }

    const targetId = existingTpl ? existingTpl.id : `lesson_${Date.now().toString(36)}`;
    const hasHtml = Boolean(htmlFile) || Boolean(existingTpl?.htmlFiles?.length);

    let configObj;
    if (docxFile) {
      const origDocxName = Buffer.from(docxFile.originalname || '学习单.docx', 'latin1').toString('utf8');
      const fallbackTitle = path.basename(origDocxName, path.extname(origDocxName));
      configObj = parseDocxWorksheet(docxFile.buffer, {
        id: targetId,
        hasHtml: false,
        fallbackTitle
      });
      if (existingTpl) {
        configObj.version = existingTpl.version || configObj.version || '1.0.0';
        if (!configObj.lessonCode && existingTpl.lessonCode) {
          configObj.lessonCode = existingTpl.lessonCode;
        }
      }
    } else if (existingTpl) {
      configObj = { ...existingTpl.config, appUpdatedAt: Date.now() };
    } else {
      const origHtmlName = Buffer.from(htmlFile.originalname || '新课程', 'latin1').toString('utf8');
      const baseTitle = path.basename(origHtmlName, path.extname(origHtmlName));
      configObj = {
        id: targetId,
        version: '1.0.0',
        title: baseTitle || '新课堂学习单',
        coreQuestion: '',
        appUpdatedAt: Date.now(),
        activities: [
          {
            id: 'act_1',
            order: 1,
            title: '活动一：动手探究',
            question: '请操作上方互动网页，在下方记录你的观察与结论。',
            iframeFile: 'app.html',
            iframeQuery: '?activity=1&embed=1',
            iframeHeight: 560,
            hint: '',
            items: [
              {
                id: 'item_1_1',
                type: 'short_text',
                label: '1. 写下你的观察与发现：',
                placeholder: '请自己动手输入...',
                required: true
              }
            ]
          }
        ]
      };
    }

    let importBindingSummary = null;
    if (hasHtml && (docxFile || htmlFile)) {
      const sharedPath = path.join(db.worksheetsDir, targetId, 'app.html');
      let sharedHtml = htmlFile ? htmlFile.buffer.toString('utf8') : '';
      if (!htmlFile && fs.existsSync(sharedPath)) sharedHtml = fs.readFileSync(sharedPath, 'utf8');
      const previous = existingTpl?.config?.activities || [];
      if (sharedHtml) {
        const binding = planLessonBinding(configObj.activities, sharedHtml, previous);
        configObj.activities = binding.activities;
        importBindingSummary = { attachments: binding.attachments, warnings: binding.warnings };
      } else if (previous.length) {
        configObj.activities = configObj.activities.map(act => {
          const old = previous.find(x => x.id === act.id && x.title === act.title && x.iframeFile && x.iframeFile !== 'app.html');
          return old ? { ...act, iframeFile: old.iframeFile, iframeQuery: old.iframeQuery } : act;
        });
      }
    }

    if (!existingId && !duplicateAction) {
      const matched = classroomDb.findDuplicateTemplate({
        title: configObj.title,
        lessonCode: configObj.lessonCode
      });
      if (matched) {
        return res.json({
          success: false,
          conflict: true,
          message: `检测到已有同名或同课号的学习单「${matched.title}」`,
          data: {
            parsedTitle: configObj.title,
            matchedTemplate: {
              id: matched.id,
              version: matched.version,
              lessonCode: matched.lessonCode,
              lessonLabel: matched.lessonLabel || '',
              title: matched.title,
              updatedAt: matched.updatedAt
            }
          }
        });
      }
    }

    if (htmlFile) {
      const targetDir = path.join(db.worksheetsDir, targetId);
      if (!fs.existsSync(targetDir)) fs.mkdirSync(targetDir, { recursive: true });
      fs.writeFileSync(path.join(targetDir, 'app.html'), htmlFile.buffer);
    }

    const saved = classroomDb.saveTemplate(configObj);
    const choices = docxFile ? saved.config.activities.flatMap((act) => act.items).filter((item) => item.type === 'single_choice') : [];
    const importAnswerSummary = docxFile ? {
      imported: choices.filter((item) => Boolean(item.correctValue)).length,
      pending: choices.filter((item) => !item.correctValue).length
    } : null;
    return res.json({
      success: true,
      data: saved,
      importAnswerSummary,
      importBindingSummary,
      message: `${existingTpl ? '已覆盖更新' : '已生成并保存'}「${saved.title}」（共 ${saved.config.activities.length} 个活动）`
    });
  } catch (err) {
    return res.status(400).json({ success: false, message: err.message });
  }
});

router.get('/templates/:id/export', auth.requireTeacherAuth, (req, res) => {
  try {
    const tpl = classroomDb.getTemplate(req.params.id);
    if (!tpl) {
      return res.status(404).json({ success: false, message: '未找到学习单模板' });
    }
    const filename = encodeURIComponent(`${tpl.id}_v${tpl.version}.json`);
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${filename}`);
    return res.send(JSON.stringify(tpl.config, null, 2));
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

router.delete('/templates/:id', auth.requireTeacherAuth, (req, res) => {
  try {
    const ok = classroomDb.deleteTemplate(req.params.id);
    if (!ok) {
      return res.status(404).json({ success: false, message: '未找到学习单模板' });
    }
    return res.json({ success: true, message: '模板已删除' });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

router.post('/templates/:id/upload-html', auth.requireTeacherAuth, uploadHtml.single('file'), (req, res) => {
  try {
    const tpl = classroomDb.getTemplate(req.params.id);
    if (!tpl) {
      return res.status(404).json({ success: false, message: '请先保存课程模板，再上传互动网页' });
    }
    if (!req.file) {
      return res.status(400).json({ success: false, message: '请选择要上传的 .html 文件' });
    }

    const origName = Buffer.from(req.file.originalname || 'app.html', 'latin1').toString('utf8');
    const ext = path.extname(origName).toLowerCase();
    if (ext !== '.html' && ext !== '.htm') {
      return res.status(400).json({ success: false, message: '仅支持上传 .html 或 .htm 互动网页文件' });
    }

    const activityId = String(req.body.activityId || '').trim();
    if (activityId && !(tpl.config.activities || []).some(x => x.id === activityId)) {
      return res.status(400).json({ success: false, message: '所选活动不存在，请刷新后再上传。' });
    }
    const safeId = classroomDb.sanitizeTemplateId(tpl.id);
    const targetDir = path.join(db.worksheetsDir, safeId);
    if (!fs.existsSync(targetDir)) {
      fs.mkdirSync(targetDir, { recursive: true });
    }

    const filename = activityId
      ? `act_${classroomDb.sanitizeTemplateId(activityId)}.html`
      : 'app.html';
    const destPath = path.join(targetDir, filename);
    fs.writeFileSync(destPath, req.file.buffer);

    const updated = classroomDb.touchTemplateHtmlAsset(tpl.id, { activityId, filename });
    return res.json({
      success: true,
      data: {
        template: updated,
        filename,
        url: `/classroom-apps/${safeId}/${encodeURIComponent(filename)}`
      },
      message: activityId
        ? `已为活动上传互动网页 ${filename}`
        : `已上传并覆盖本课互动网页 ${filename}`
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

// Teacher-only read-only demo template loader (never writes to classroom_attempts)
router.get('/demo/template', auth.requireTeacherAuth, (req, res) => {
  try {
    const batchId = Number(req.query.batchId) || 0;
    let templateId = String(req.query.templateId || '').trim();
    let templateVersion = String(req.query.version || '').trim();
    let batchTitle = '';

    if (batchId > 0) {
      const batch = classroomDb.getBatchById(batchId);
      if (!batch) {
        return res.status(404).json({ success: false, message: '未找到指定课堂批次' });
      }
      templateId = batch.templateId;
      templateVersion = batch.templateVersion;
      batchTitle = batch.title;
    }

    if (!templateId) {
      const list = classroomDb.getTemplates();
      if (list.length === 0) {
        return res.status(404).json({ success: false, message: '暂无可用的学习单模板' });
      }
      templateId = list[0].id;
      templateVersion = list[0].version;
    }

    const tpl = classroomDb.getTemplate(templateId, templateVersion);
    if (!tpl) {
      return res.status(404).json({ success: false, message: '未找到对应的学习单模板' });
    }

    return res.json({
      success: true,
      data: {
        template: tpl,
        batch: {
          id: 0,
          className: '教师演示',
          templateId: tpl.id,
          templateVersion: tpl.version,
          title: batchTitle || tpl.title,
          status: 'active',
          control: { unlockAllSteps: true }
        }
      }
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

router.get('/batches', auth.requireTeacherAuth, (req, res) => {
  try {
    const className = String(req.query.class_name || '').trim();
    const templateId = String(req.query.template_id || '').trim();
    const status = String(req.query.status || '').trim();
    const dateRange = resolveDateRange(req.query, 'all');
    const list = classroomDb.listBatches({
      className,
      templateId,
      status,
      dateRange,
      limit: req.query.limit || 200
    });
    return res.json({ success: true, data: list, range: dateRange });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

router.post('/batches', auth.requireTeacherAuth, (req, res) => {
  try {
    const className = String(req.body.className || '').trim();
    const templateId = String(req.body.templateId || '').trim();
    const templateVersion = String(req.body.templateVersion || '').trim();
    const title = String(req.body.title || '').trim();

    if (!className) {
      return res.status(400).json({ success: false, message: '请先选择开课班级' });
    }
    const cls = db.getClassByName(className);
    if (!cls) {
      return res.status(404).json({ success: false, message: '未找到指定班级' });
    }

    const batch = classroomDb.createBatch({
      className,
      templateId,
      templateVersion,
      title
    });
    notifyPetSwitchClass({ className, source: 'classroom_batch_start' }).catch(() => {});
    sseHub.notifyTeacherClients('classroom_updated', {
      batchId: batch.id,
      reason: 'batch_started'
    });

    return res.json({
      success: true,
      data: batch,
      message: `已为【${className}】开启新课堂批次 #${batch.id}`
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

router.patch('/batches/:id/control', auth.requireTeacherAuth, (req, res) => {
  try {
    const updated = classroomDb.updateBatchControl(req.params.id, {
      unlockAllSteps: typeof req.body.unlockAllSteps === 'boolean' ? req.body.unlockAllSteps : undefined,
      status: req.body.status
    });
    if (!updated) {
      return res.status(404).json({ success: false, message: '未找到课堂批次' });
    }
    sseHub.notifyTeacherClients('classroom_updated', {
      batchId: updated.id,
      reason: 'batch_control_updated'
    });
    return res.json({ success: true, data: updated });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

router.get('/batches/:id/snapshot', auth.requireTeacherAuth, (req, res) => {
  try {
    const snapshot = aggregator.buildBatchSnapshot(req.params.id);
    if (!snapshot) {
      return res.status(404).json({ success: false, message: '未找到课堂批次' });
    }
    return res.json({ success: true, data: snapshot });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

router.post('/batches/:id/stage-review', auth.requireTeacherAuth, (req, res) => {
  const { activityId, studentNo, revision, verdict } = req.body || {};
  if (typeof activityId !== 'string' || typeof revision !== 'string' || !['met', 'retry', 'reset'].includes(verdict) || !Number.isInteger(studentNo)) {
    return res.status(400).json({ success: false, message: '核对参数不正确' });
  }
  try {
    const snapshot = aggregator.buildBatchSnapshot(req.params.id);
    const review = snapshot?.stageAttainment?.find((r) => r.id === activityId)?.reviewers?.find((r) => r.studentNo === studentNo);
    const attempt = classroomDb.getAttempt(req.params.id, studentNo);
    if (!review || !attempt || review.revision !== revision) {
      return res.status(409).json({ success: false, message: '作答已更新或证据未齐，请刷新后再核对。' });
    }
    require('../utils/stageReviewStore').save(attempt.id, activityId, revision, verdict);
    sseHub.notifyTeacherClients('classroom_updated', { batchId: Number(req.params.id), studentNo, reason: 'stage_review' });
    return res.json({ success: true });
  } catch (err) {
    return res.status(500).json({ success: false, message: '保存环节核对失败' });
  }
});

router.get('/batches/:id/students/:studentNo', auth.requireTeacherAuth, (req, res) => {
  try {
    const studentNo = parseInt(req.params.studentNo, 10);
    if (!studentNo || isNaN(studentNo)) {
      return res.status(400).json({ success: false, message: '无效学号' });
    }
    const detail = aggregator.buildAttemptDetail(req.params.id, studentNo);
    if (!detail) {
      return res.status(404).json({ success: false, message: '未找到课堂批次' });
    }
    return res.json({ success: true, data: detail });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

router.delete('/batches/:id', auth.requireTeacherAuth, (req, res) => {
  try {
    const ok = classroomDb.deleteBatch(req.params.id);
    if (!ok) {
      return res.status(404).json({ success: false, message: '未找到课堂批次' });
    }
    sseHub.notifyTeacherClients('classroom_updated', {
      batchId: Number(req.params.id),
      reason: 'batch_deleted'
    });
    sseHub.notifyTeacherClients('submissions_updated', {
      source: 'classroom',
      batchId: Number(req.params.id)
    });
    return res.json({ success: true, message: '课堂批次已删除' });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

router.delete('/batches/:id/students/:studentNo', auth.requireTeacherAuth, (req, res) => {
  try {
    const studentNo = parseInt(req.params.studentNo, 10);
    if (!studentNo || isNaN(studentNo)) {
      return res.status(400).json({ success: false, message: '无效学号' });
    }
    const ok = classroomDb.deleteStudentAttempt(req.params.id, studentNo);
    if (!ok) {
      return res.status(404).json({ success: false, message: '未找到该生的答题记录' });
    }
    sseHub.notifyTeacherClients('classroom_updated', {
      batchId: Number(req.params.id),
      studentNo,
      reason: 'attempt_deleted'
    });
    sseHub.notifyTeacherClients('submissions_updated', {
      source: 'classroom',
      batchId: Number(req.params.id),
      studentNo
    });
    return res.json({ success: true, message: '已删除该生答题记录' });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

router.post('/batches/:id/students/:studentNo/recheck', auth.requireTeacherAuth, async (req, res) => {
  try {
    const batchId = Number(req.params.id);
    const studentNo = parseInt(req.params.studentNo, 10);
    if (!batchId || !studentNo || isNaN(studentNo)) {
      return res.status(400).json({ success: false, message: '无效批次或学号' });
    }
    const attempt = classroomDb.getAttempt(batchId, studentNo);
    if (!attempt) {
      return res.status(404).json({ success: false, message: '未找到该生的学习单记录' });
    }
    if(req.query.preserveTeacher==='1' && attempt.checkSource==='teacher'){
      return res.status(409).json({success:false,skipped:true,message:'已保留教师复核'});
    }
    const checked = await executeClassroomAttemptCheck(attempt.id);
    if (!checked) {
      return res.status(500).json({ success: false, message: '学习单模板缺失，无法批改' });
    }
    return res.json({
      success: true,
      data: checked.attempt,
      checkInfo: checked.checkInfo,
      petSync: checked.petSync,
      message: '课堂学习单批改完成'
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

router.post('/batches/:id/students/:studentNo/review', auth.requireTeacherAuth, async (req, res) => {
  try {
    const batchId = Number(req.params.id);
    const studentNo = parseInt(req.params.studentNo, 10);
    if (!batchId || !studentNo || isNaN(studentNo)) {
      return res.status(400).json({ success: false, message: '无效批次或学号' });
    }
    const attempt = classroomDb.getAttempt(batchId, studentNo);
    if (!attempt) {
      return res.status(404).json({ success: false, message: '未找到该生的学习单记录' });
    }

    const { status, feedback = '' } = req.body || {};
    if (!['passed', 'good', 'excellent', 'rejected'].includes(status)) {
      return res.status(400).json({ success: false, message: '无效的复核状态' });
    }

    const defaultFeedbackMap = {
      passed: '教师复核合格',
      good: '教师评定为良好',
      excellent: '教师评定为优秀',
      rejected: '教师打回，请修改完善'
    };
    const finalFeedback = String(feedback || '').trim() || defaultFeedbackMap[status];
    const scoreMap = { excellent: 95, good: 80, passed: 70, rejected: 40 };
    const score = scoreMap[status] ?? 70;

    const checkCfg = db.getHomeworkCheckConfig();
    const petSync = await notifyPetHomeworkStatus({
      className: attempt.className,
      studentNo: attempt.studentNo,
      status,
      feedback: finalFeedback,
      source: 'teacher',
      unlockFreeActivity: Boolean(checkCfg.autoUnlockPet)
    });

    const petSyncRecord = toPetSyncRecord(petSync);
    const prevDetail = attempt.checkDetail && typeof attempt.checkDetail === 'object' ? attempt.checkDetail : {};
    const updated = classroomDb.updateAttemptCheck(attempt.id, {
      checkStatus: status,
      checkSource: 'teacher',
      checkScore: score,
      checkFeedback: finalFeedback,
      checkDetail: {
        ...prevDetail,
        reviewedByTeacher: true,
        previousStatus: attempt.checkStatus || 'pending',
        ...(petSyncRecord ? { petSync: petSyncRecord } : {})
      }
    });

    sseHub.notifyTeacherClients('classroom_updated', {
      batchId,
      studentNo,
      reason: 'reviewed'
    });
    sseHub.notifyTeacherClients('submissions_updated', {
      source: 'classroom',
      batchId,
      studentNo
    });

    return res.json({
      success: true,
      data: updated,
      petSync,
      message: '已更新课堂学习单评定并同步宠物系统'
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

module.exports = router;
