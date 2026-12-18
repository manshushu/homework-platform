'use strict';
const express = require('express');
const db = require('../../db');
const classroomDb = require('../../classroomDb');
const classroomAuth = require('../../utils/classroomAuth');
const sseHub = require('../../utils/sseHub');
const { formatLocalDateTime } = require('../../utils/dateRange');
const {
  studentWorksheetTemplate,
  executeClassroomAttemptCheck,
  extractGrantedHints,
  findActivityAndHint
} = require('./helpers');

const router = express.Router();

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
    if (targetStep>1) require('../../utils/stageLive').schedule(attemptId,activities[targetStep-2]?.id);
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

    require('../../utils/stageLive').schedule(attemptId,activityId, true);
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

module.exports = router;
