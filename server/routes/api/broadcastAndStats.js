'use strict';
const express = require('express');
const { resolveDateRange, formatTimestampForFilename } = require('../../utils/dateRange');
const auth = require('../../utils/auth');
const { buildStudentSummaryWorkbook } = require('../../utils/summaryExcel');
const db = require('../../db');
const sseHub = require('../../utils/sseHub');
const { notifyPetSwitchClass } = require('../../utils/petSync');
const { sanitizeFilenamePart } = require('./helpers');

const router = express.Router();
const { notifyTeacherClients } = sseHub;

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


module.exports = router;
