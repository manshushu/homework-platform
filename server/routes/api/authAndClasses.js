'use strict';
const express = require('express');
const multer = require('multer');
const { getLocalIpAddresses } = require('../../utils/ipHelper');
const { parseRosterBuffer } = require('../../utils/rosterParser');
const auth = require('../../utils/auth');
const db = require('../../db');

const router = express.Router();

// Multer memory storage for Excel roster import
const uploadRoster = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 20 * 1024 * 1024 } // 20MB
});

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


module.exports = router;
