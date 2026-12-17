const crypto = require('crypto');
const db = require('../db');

const COOKIE_NAME = process.env.HOMEWORK_PREVIEW==='1' ? 'hp_preview_classroom_attempt' : 'hp_classroom_attempt';
const TOKEN_TTL_MS = 24 * 60 * 60 * 1000;

function getClassroomSecret() {
  let secret = db.getSetting('classroom_student_secret');
  if (!secret) {
    secret = crypto.randomBytes(32).toString('hex');
    db.setSetting('classroom_student_secret', secret);
  }
  return secret;
}

function signPayload(encodedPayload) {
  const secret = getClassroomSecret();
  return crypto.createHmac('sha256', secret).update(encodedPayload).digest('hex');
}

function createAttemptToken({ attemptId, batchId, className, studentNo, deviceId = '' }) {
  const payload = {
    attemptId: Number(attemptId),
    batchId: Number(batchId),
    className: String(className || ''),
    studentNo: Number(studentNo),
    deviceId: String(deviceId || ''),
    exp: Date.now() + TOKEN_TTL_MS
  };
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = signPayload(encoded);
  return `${encoded}.${sig}`;
}

function verifyAttemptToken(token) {
  if (!token || typeof token !== 'string') return null;
  const dotIdx = token.indexOf('.');
  if (dotIdx <= 0) return null;
  const encoded = token.slice(0, dotIdx);
  const sigHex = token.slice(dotIdx + 1);
  if (!encoded || !sigHex) return null;

  const expectedHex = signPayload(encoded);
  const actualBuf = Buffer.from(sigHex, 'hex');
  const expectedBuf = Buffer.from(expectedHex, 'hex');
  if (actualBuf.length !== expectedBuf.length) return null;
  if (!crypto.timingSafeEqual(actualBuf, expectedBuf)) return null;

  try {
    const payload = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
    if (!payload || !Number.isFinite(payload.exp) || payload.exp <= Date.now()) {
      return null;
    }
    if (!payload.attemptId || !payload.batchId || !payload.className || !payload.studentNo) {
      return null;
    }
    return payload;
  } catch (e) {
    return null;
  }
}

function parseCookies(cookieHeader) {
  const cookies = {};
  if (!cookieHeader || typeof cookieHeader !== 'string') return cookies;
  for (const pair of cookieHeader.split(';')) {
    const idx = pair.indexOf('=');
    if (idx <= 0) continue;
    const key = pair.slice(0, idx).trim();
    const rawVal = pair.slice(idx + 1).trim();
    try {
      cookies[key] = decodeURIComponent(rawVal);
    } catch (e) {
      cookies[key] = rawVal;
    }
  }
  return cookies;
}

function extractAttemptToken(req) {
  const headerToken = req.headers['x-classroom-token'];
  if (typeof headerToken === 'string' && headerToken.trim()) {
    return headerToken.trim();
  }
  const cookies = parseCookies(req.headers.cookie);
  return cookies[COOKIE_NAME] || '';
}

function setAttemptCookie(res, token) {
  const maxAgeSec = Math.floor(TOKEN_TTL_MS / 1000);
  res.setHeader(
    'Set-Cookie',
    `${COOKIE_NAME}=${encodeURIComponent(token)}; HttpOnly; Path=/; Max-Age=${maxAgeSec}; SameSite=Lax`
  );
}

function requireStudentAttempt(req, res, next) {
  const token = extractAttemptToken(req);
  const payload = verifyAttemptToken(token);
  if (!payload) {
    return res.status(401).json({
      success: false,
      code: 'ATTEMPT_AUTH_REQUIRED',
      message: '课堂会话已失效，请重新选定班级和学号加入课堂'
    });
  }

  const attempt = db.db.prepare(`
    SELECT id, batch_id, class_name, student_no, student_name, device_id, status, last_ack_seq
    FROM classroom_attempts
    WHERE id = ?
  `).get(Number(payload.attemptId));

  if (
    !attempt ||
    Number(attempt.batch_id) !== Number(payload.batchId) ||
    String(attempt.class_name) !== String(payload.className) ||
    Number(attempt.student_no) !== Number(payload.studentNo)
  ) {
    return res.status(401).json({
      success: false,
      code: 'ATTEMPT_NOT_FOUND',
      message: '未找到对应的课堂作答记录，请重新加入课堂'
    });
  }

  req.classroomAuth = {
    attemptId: Number(attempt.id),
    batchId: Number(attempt.batch_id),
    className: String(attempt.class_name),
    studentNo: Number(attempt.student_no),
    studentName: String(attempt.student_name || ''),
    deviceId: String(payload.deviceId || attempt.device_id || ''),
    attemptStatus: String(attempt.status || 'in_progress')
  };
  return next();
}

module.exports = {
  COOKIE_NAME,
  createAttemptToken,
  verifyAttemptToken,
  extractAttemptToken,
  setAttemptCookie,
  requireStudentAttempt
};
