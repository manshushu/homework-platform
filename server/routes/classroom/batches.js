'use strict';
const express = require('express');
const db = require('../../db');
const classroomDb = require('../../classroomDb');
const aggregator = require('../../utils/classroomAggregator');
const auth = require('../../utils/auth');
const sseHub = require('../../utils/sseHub');
const { notifyPetHomeworkStatus, notifyPetSwitchClass } = require('../../utils/petSync');
const { resolveDateRange } = require('../../utils/dateRange');
const {
  studentWorksheetTemplate,
  toPetSyncRecord,
  executeClassroomAttemptCheck
} = require('./helpers');

const router = express.Router();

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
    require('../../utils/stageReviewStore').save(attempt.id, activityId, revision, verdict);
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
