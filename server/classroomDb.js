const fs = require('fs');
const path = require('path');
const { db, worksheetsDir } = require('./db');
const { formatLocalDateTime } = require('./utils/dateRange');

function initClassroomSchema() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS worksheet_templates (
      id TEXT NOT NULL,
      version TEXT NOT NULL,
      lesson_code TEXT DEFAULT '',
      title TEXT NOT NULL,
      module_type TEXT DEFAULT '',
      config_json TEXT NOT NULL,
      created_at TEXT DEFAULT (datetime('now', 'localtime')),
      updated_at TEXT DEFAULT (datetime('now', 'localtime')),
      PRIMARY KEY (id, version)
    );

    CREATE TABLE IF NOT EXISTS classroom_batches (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      class_name TEXT NOT NULL,
      template_id TEXT NOT NULL,
      template_version TEXT NOT NULL,
      title TEXT DEFAULT '',
      status TEXT NOT NULL DEFAULT 'active',
      join_open INTEGER NOT NULL DEFAULT 1,
      submit_open INTEGER NOT NULL DEFAULT 1,
      control_json TEXT NOT NULL DEFAULT '{}',
      started_at TEXT NOT NULL,
      ended_at TEXT DEFAULT ''
    );

    CREATE INDEX IF NOT EXISTS idx_classroom_batches_class ON classroom_batches(class_name, status);

    CREATE TABLE IF NOT EXISTS classroom_attempts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      batch_id INTEGER NOT NULL,
      class_name TEXT NOT NULL,
      student_no INTEGER NOT NULL,
      student_name TEXT DEFAULT '',
      device_id TEXT DEFAULT '',
      current_activity TEXT DEFAULT '',
      unlocked_step INTEGER NOT NULL DEFAULT 1,
      status TEXT NOT NULL DEFAULT 'in_progress',
      last_ack_seq INTEGER NOT NULL DEFAULT 0,
      started_at TEXT NOT NULL,
      last_seen_at TEXT NOT NULL,
      submitted_at TEXT DEFAULT '',
      submitted_snapshot_json TEXT DEFAULT '',
      UNIQUE(batch_id, student_no)
    );

    CREATE INDEX IF NOT EXISTS idx_classroom_attempts_batch ON classroom_attempts(batch_id, status);

    CREATE TABLE IF NOT EXISTS classroom_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      attempt_id INTEGER NOT NULL,
      batch_id INTEGER NOT NULL,
      student_no INTEGER NOT NULL,
      event_id TEXT NOT NULL,
      seq INTEGER NOT NULL DEFAULT 0,
      activity_id TEXT DEFAULT '',
      item_id TEXT DEFAULT '',
      run_id TEXT DEFAULT '',
      event_type TEXT NOT NULL,
      payload_json TEXT NOT NULL DEFAULT '{}',
      client_ts TEXT DEFAULT '',
      server_ts TEXT NOT NULL,
      UNIQUE(attempt_id, event_id)
    );

    CREATE INDEX IF NOT EXISTS idx_classroom_events_batch ON classroom_events(batch_id, student_no, id);
    CREATE INDEX IF NOT EXISTS idx_classroom_events_attempt ON classroom_events(attempt_id, id);

    CREATE TABLE IF NOT EXISTS classroom_answers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      attempt_id INTEGER NOT NULL,
      batch_id INTEGER NOT NULL,
      student_no INTEGER NOT NULL,
      activity_id TEXT DEFAULT '',
      item_id TEXT NOT NULL,
      answer_json TEXT NOT NULL DEFAULT '{}',
      referenced_run_id TEXT DEFAULT '',
      version INTEGER NOT NULL DEFAULT 1,
      updated_at TEXT NOT NULL,
      UNIQUE(attempt_id, item_id)
    );

    CREATE INDEX IF NOT EXISTS idx_classroom_answers_batch ON classroom_answers(batch_id, student_no);
  `);

  // Idempotent migration for unlocked_step, last_heartbeat_at, pending_events_count & check fields
  const cols = db.prepare('PRAGMA table_info(classroom_attempts)').all().map((c) => c.name);
  if (!cols.includes('unlocked_step')) {
    db.exec('ALTER TABLE classroom_attempts ADD COLUMN unlocked_step INTEGER NOT NULL DEFAULT 1');
  }
  if (!cols.includes('last_heartbeat_at')) {
    db.exec("ALTER TABLE classroom_attempts ADD COLUMN last_heartbeat_at TEXT DEFAULT ''");
    db.exec("UPDATE classroom_attempts SET last_heartbeat_at = last_seen_at WHERE last_heartbeat_at = ''");
  }
  if (!cols.includes('pending_events_count')) {
    db.exec('ALTER TABLE classroom_attempts ADD COLUMN pending_events_count INTEGER NOT NULL DEFAULT 0');
  }
  const checkCols = [
    ['check_status', "TEXT DEFAULT 'pending'"],
    ['check_source', "TEXT DEFAULT ''"],
    ['check_score', 'INTEGER DEFAULT 0'],
    ['check_feedback', "TEXT DEFAULT ''"],
    ['check_detail', "TEXT DEFAULT ''"],
    ['checked_at', "TEXT DEFAULT ''"]
  ];
  for (const [colName, colDef] of checkCols) {
    if (!cols.includes(colName)) {
      db.exec(`ALTER TABLE classroom_attempts ADD COLUMN ${colName} ${colDef}`);
    }
  }

  syncBuiltinTemplates();
}

function syncBuiltinTemplates() {
  const dir = path.join(__dirname, 'data', 'worksheets');
  if (!fs.existsSync(dir)) return;

  // Clean up legacy sample template if no batches reference it
  db.prepare(`
    DELETE FROM worksheet_templates
    WHERE id = 'seg_max_match_v1'
      AND NOT EXISTS (SELECT 1 FROM classroom_batches WHERE template_id = 'seg_max_match_v1')
  `).run();

  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.json'));
  const now = formatLocalDateTime(new Date());

  const upsert = db.prepare(`
    INSERT INTO worksheet_templates (id, version, lesson_code, title, module_type, config_json, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id, version) DO UPDATE SET
      lesson_code = excluded.lesson_code,
      title = excluded.title,
      module_type = excluded.module_type,
      config_json = excluded.config_json,
      updated_at = excluded.updated_at
  `);

  for (const file of files) {
    try {
      const raw = fs.readFileSync(path.join(dir, file), 'utf8');
      const parsed = JSON.parse(raw);
      if (!parsed || !parsed.id || !parsed.version || !parsed.title) continue;

      const tplId = String(parsed.id);
      const existing = db.prepare('SELECT config_json FROM worksheet_templates WHERE id = ? AND version = ?').get(tplId, String(parsed.version));
      const needsUpgradeTable = existing && tplId === 'g7_l14_seg' && !String(existing.config_json || '').includes('"type":"table"');
      if (!existing || needsUpgradeTable) {
        upsert.run(
          tplId,
          String(parsed.version),
          String(parsed.lessonCode || ''),
          String(parsed.title),
          String(parsed.moduleType || 'iframe_app'),
          JSON.stringify(parsed),
          now,
          now
        );
      }

      // Copy builtin HTML assets if target directory doesn't have them yet
      const srcAssetDir = path.join(dir, tplId);
      if (fs.existsSync(srcAssetDir) && fs.statSync(srcAssetDir).isDirectory()) {
        const dstAssetDir = path.join(worksheetsDir, tplId);
        if (!fs.existsSync(dstAssetDir)) {
          fs.mkdirSync(dstAssetDir, { recursive: true });
        }
        for (const assetName of fs.readdirSync(srcAssetDir)) {
          const srcFile = path.join(srcAssetDir, assetName);
          const dstFile = path.join(dstAssetDir, assetName);
          if (fs.statSync(srcFile).isFile() && !fs.existsSync(dstFile)) {
            fs.copyFileSync(srcFile, dstFile);
          }
        }
      }
    } catch (err) {
      console.error(`同步学习单模板失败 (${file}):`, err);
    }
  }
}

initClassroomSchema();

function safeJsonParse(str, fallback) {
  if (!str || typeof str !== 'string') return fallback;
  try {
    return JSON.parse(str);
  } catch (e) {
    return fallback;
  }
}

function sanitizeTemplateId(id) {
  return String(id || '').trim().replace(/[^a-zA-Z0-9_-]/g, '_');
}

function listTemplateHtmlFiles(templateId) {
  const safeId = sanitizeTemplateId(templateId);
  if (!safeId) return [];
  const dir = path.join(worksheetsDir, safeId);
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir)
    .filter((f) => /\.(html|htm)$/i.test(f))
    .map((f) => {
      const stat = fs.statSync(path.join(dir, f));
      return {
        filename: f,
        size: stat.size,
        updatedAt: formatLocalDateTime(stat.mtime),
        url: `/classroom-apps/${safeId}/${encodeURIComponent(f)}`
      };
    });
}

function parseVersionTuple(ver) {
  return String(ver || '0')
    .split(/[^0-9]+/)
    .filter(Boolean)
    .map((n) => Number(n) || 0);
}

function compareVersionDesc(a, b) {
  const ta = parseVersionTuple(a);
  const tb = parseVersionTuple(b);
  const len = Math.max(ta.length, tb.length);
  for (let i = 0; i < len; i++) {
    const va = ta[i] || 0;
    const vb = tb[i] || 0;
    if (va !== vb) return vb - va;
  }
  return 0;
}

function chineseNumToInt(str) {
  const s = String(str || '').trim();
  if (!s) return NaN;
  if (/^\d+$/.test(s)) return Number(s);
  const map = { '零': 0, '一': 1, '二': 2, '两': 2, '三': 3, '四': 4, '五': 5, '六': 6, '七': 7, '八': 8, '九': 9 };
  if (s === '十') return 10;
  if (s.startsWith('十')) {
    const ones = map[s.slice(1)] || 0;
    return 10 + ones;
  }
  const tenIdx = s.indexOf('十');
  if (tenIdx > 0) {
    const tens = map[s.slice(0, tenIdx)];
    const ones = tenIdx === s.length - 1 ? 0 : map[s.slice(tenIdx + 1)];
    if (tens !== undefined && ones !== undefined) return tens * 10 + ones;
  }
  return map[s] !== undefined ? map[s] : NaN;
}

function extractLessonSortKey(tpl) {
  const code = String(tpl?.lessonCode || tpl?.lesson_code || '').trim();
  const title = String(tpl?.title || '').trim();

  let grade = 7;
  let lesson = Number.POSITIVE_INFINITY;
  let subLesson = 0;
  let hasLesson = false;

  const gradeFromTitle = title.match(/(?:^|\s|第)([六七八九])年级/);
  if (gradeFromTitle) {
    const gMap = { '六': 6, '七': 7, '八': 8, '九': 9 };
    if (gMap[gradeFromTitle[1]]) grade = gMap[gradeFromTitle[1]];
  }

  const codeMatch = code.match(/^(?:G(\d+)[-_]?)?L(\d+)(?:[-_.](\d+))?/i);
  if (codeMatch) {
    if (codeMatch[1]) grade = Number(codeMatch[1]);
    lesson = Number(codeMatch[2]);
    subLesson = codeMatch[3] ? Number(codeMatch[3]) : 0;
    hasLesson = Number.isFinite(lesson);
  }

  if (!hasLesson) {
    const zhMatch = title.match(/第\s*([0-9]+|[一二三四五六七八九十两]+)\s*[课节讲]/);
    if (zhMatch) {
      const parsed = chineseNumToInt(zhMatch[1]);
      if (Number.isFinite(parsed) && parsed > 0) {
        lesson = parsed;
        hasLesson = true;
      }
    }
  }

  if (!hasLesson) {
    const dotMatch = title.match(/^\s*(\d+)\.(\d+)(?:\.(\d+))?/);
    if (dotMatch) {
      lesson = Number(dotMatch[2]);
      subLesson = dotMatch[3] ? Number(dotMatch[3]) : 0;
      hasLesson = Number.isFinite(lesson);
    }
  }

  const label = hasLesson ? `第${lesson}课` : '';
  return { hasLesson, grade, lesson, subLesson, label };
}

function normalizeTitleForMatch(title) {
  return String(title || '')
    .trim()
    .toLowerCase()
    .replace(/\(\s*v?\d+(?:\.\d+)*\s*\)$/i, '')
    .replace(/[\s\-_—–·:：,，.。!！?？()（）【】[\]「」《》"'`]+/g, '');
}

function formatTemplateRow(row, includeConfig = true) {
  if (!row) return null;
  const sortInfo = extractLessonSortKey(row);
  const out = {
    id: row.id,
    version: row.version,
    lessonCode: row.lesson_code || '',
    lessonLabel: sortInfo.label,
    title: row.title,
    moduleType: row.module_type || 'iframe_app',
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    htmlFiles: listTemplateHtmlFiles(row.id)
  };
  if (includeConfig) {
    out.config = safeJsonParse(row.config_json, {});
  }
  return out;
}

function formatBatchRow(row) {
  if (!row) return null;
  const rawControl = safeJsonParse(row.control_json, {});
  const out = {
    id: Number(row.id),
    className: row.class_name,
    templateId: row.template_id,
    templateVersion: row.template_version,
    title: row.title || '',
    status: row.status,
    joinOpen: true,
    submitOpen: true,
    control: {
      unlockAllSteps: Boolean(rawControl.unlockAllSteps)
    },
    startedAt: row.started_at,
    endedAt: row.ended_at || ''
  };
  if (row.entered_count !== undefined) {
    out.enteredCount = Number(row.entered_count) || 0;
  }
  if (row.submitted_count !== undefined) {
    out.submittedCount = Number(row.submitted_count) || 0;
  }
  if (row.total_students !== undefined) {
    out.totalStudents = Number(row.total_students) || 0;
  }
  return out;
}

function formatAttemptRow(row) {
  if (!row) return null;
  return {
    id: Number(row.id),
    batchId: Number(row.batch_id),
    className: row.class_name,
    studentNo: Number(row.student_no),
    studentName: row.student_name || '',
    deviceId: row.device_id || '',
    currentActivity: row.current_activity || '',
    unlockedStep: Math.max(1, Number(row.unlocked_step) || 1),
    status: row.status,
    lastAckSeq: Number(row.last_ack_seq) || 0,
    startedAt: row.started_at,
    lastSeenAt: row.last_seen_at,
    lastHeartbeatAt: row.last_heartbeat_at || row.last_seen_at || '',
    pendingEventsCount: Number(row.pending_events_count) || 0,
    submittedAt: row.submitted_at || '',
    submittedSnapshot: row.submitted_snapshot_json ? safeJsonParse(row.submitted_snapshot_json, null) : null,
    checkStatus: row.check_status || 'pending',
    checkSource: row.check_source || '',
    checkScore: Number(row.check_score) || 0,
    checkFeedback: row.check_feedback || '',
    checkDetail: row.check_detail ? safeJsonParse(row.check_detail, null) : null,
    checkedAt: row.checked_at || ''
  };
}

function formatEventRow(row) {
  if (!row) return null;
  return {
    id: Number(row.id),
    attemptId: Number(row.attempt_id),
    batchId: Number(row.batch_id),
    studentNo: Number(row.student_no),
    eventId: row.event_id,
    seq: Number(row.seq) || 0,
    activityId: row.activity_id || '',
    itemId: row.item_id || '',
    runId: row.run_id || '',
    eventType: row.event_type,
    payload: safeJsonParse(row.payload_json, {}),
    clientTs: row.client_ts || '',
    serverTs: row.server_ts
  };
}

function formatAnswerRow(row) {
  if (!row) return null;
  return {
    id: Number(row.id),
    attemptId: Number(row.attempt_id),
    batchId: Number(row.batch_id),
    studentNo: Number(row.student_no),
    activityId: row.activity_id || '',
    itemId: row.item_id,
    answer: safeJsonParse(row.answer_json, {}),
    referencedRunId: row.referenced_run_id || '',
    version: Number(row.version) || 1,
    updatedAt: row.updated_at
  };
}

const classroomDb = {
  sanitizeTemplateId,
  listTemplateHtmlFiles,

  getTemplates(options = {}) {
    const dedupeLatest = options.dedupeLatest !== false;
    const rows = db.prepare(`
      SELECT id, version, lesson_code, title, module_type, config_json, created_at, updated_at
      FROM worksheet_templates
    `).all();

    let selectedRows = rows;
    if (dedupeLatest) {
      const latestById = new Map();
      for (const r of rows) {
        const prev = latestById.get(r.id);
        if (!prev) {
          latestById.set(r.id, r);
          continue;
        }
        const updCmp = String(r.updated_at || '').localeCompare(String(prev.updated_at || ''));
        if (updCmp > 0 || (updCmp === 0 && compareVersionDesc(r.version, prev.version) < 0)) {
          latestById.set(r.id, r);
        }
      }
      selectedRows = Array.from(latestById.values());
    }

    const list = selectedRows.map((r) => formatTemplateRow(r, true));
    list.sort((a, b) => {
      const ka = extractLessonSortKey(a);
      const kb = extractLessonSortKey(b);
      if (ka.hasLesson !== kb.hasLesson) return ka.hasLesson ? -1 : 1;
      if (ka.hasLesson && kb.hasLesson) {
        if (ka.grade !== kb.grade) return ka.grade - kb.grade;
        if (ka.lesson !== kb.lesson) return ka.lesson - kb.lesson;
        if (ka.subLesson !== kb.subLesson) return ka.subLesson - kb.subLesson;
        return String(a.title || '').localeCompare(String(b.title || ''), 'zh-CN');
      }
      const updCmp = String(b.updatedAt || '').localeCompare(String(a.updatedAt || ''));
      if (updCmp !== 0) return updCmp;
      return String(a.id || '').localeCompare(String(b.id || ''));
    });
    return list;
  },

  findDuplicateTemplate({ title = '', lessonCode = '', excludeId = '' } = {}) {
    const cleanCode = String(lessonCode || '').trim().toLowerCase();
    const normTitle = normalizeTitleForMatch(title);
    const cleanExclude = sanitizeTemplateId(excludeId);
    const list = this.getTemplates({ dedupeLatest: true });
    for (const tpl of list) {
      if (cleanExclude && tpl.id === cleanExclude) continue;
      if (cleanCode && String(tpl.lessonCode || '').trim().toLowerCase() === cleanCode) {
        return tpl;
      }
      if (normTitle && normalizeTitleForMatch(tpl.title) === normTitle) {
        return tpl;
      }
    }
    return null;
  },

  getTemplate(id, version = '') {
    if (!id) return null;
    const row = version
      ? db.prepare('SELECT * FROM worksheet_templates WHERE id = ? AND version = ?').get(String(id), String(version))
      : db.prepare('SELECT * FROM worksheet_templates WHERE id = ? ORDER BY updated_at DESC LIMIT 1').get(String(id));
    return formatTemplateRow(row, true);
  },

  saveTemplate(configObj) {
    if (!configObj || typeof configObj !== 'object') {
      throw new Error('学习单配置格式不正确');
    }
    const cleanId = sanitizeTemplateId(configObj.id);
    if (!cleanId || cleanId.length < 2) {
      throw new Error('课程 ID 至少需要 2 个字母、数字或下划线');
    }
    const cleanTitle = String(configObj.title || '').trim();
    if (!cleanTitle) {
      throw new Error('课程标题不能为空');
    }
    const version = String(configObj.version || '1.0.0').trim() || '1.0.0';
    const activities = Array.isArray(configObj.activities) ? configObj.activities : [];
    if (activities.length === 0) {
      throw new Error('至少需要包含 1 个课堂活动');
    }

    const normalizedActivities = activities.map((act, idx) => ({
      id: String(act.id || `act_${idx + 1}`).trim(),
      order: idx + 1,
      title: String(act.title || `活动 ${idx + 1}`).trim(),
      question: String(act.question || '').trim(),
      iframeFile: String(act.iframeFile ?? 'app.html').trim(),
      iframeQuery: String(act.iframeQuery || '').trim(),
      iframeHeight: Math.max(260, Math.min(1200, Number(act.iframeHeight) || 540)),
      hint: String(act.hint || '').trim(),
      items: (Array.isArray(act.items) ? act.items : []).map((it, iIdx) => {
        const baseItem = {
          id: String(it.id || `item_${idx + 1}_${iIdx + 1}`).trim(),
          type: it.type === 'single_choice' ? 'single_choice' : (it.type === 'table' ? 'table' : 'short_text'),
          label: String(it.label || `问题 ${iIdx + 1}`).trim(),
          placeholder: String(it.placeholder || '').trim(),
          options: Array.isArray(it.options)
            ? it.options.map((op) => ({
                value: String(op.value ?? op.label ?? '').trim(),
                label: String(op.label ?? op.value ?? '').trim()
              }))
            : [],
          correctValue: String(it.correctValue || '').trim(),
          required: it.required !== false,
          hint: String(it.hint || '').trim()
        };
        if (baseItem.type === 'table') {
          baseItem.headers = Array.isArray(it.headers) ? it.headers.map((h) => String(h || '').trim()) : ['项目', '记录'];
          baseItem.rows = Array.isArray(it.rows)
            ? it.rows.map((row) => (Array.isArray(row) ? row : []).map((cell) => ({
                type: cell?.type === 'choice' ? 'choice' : (cell?.type === 'input' ? 'input' : 'text'),
                text: String(cell?.text || '').trim(),
                placeholder: String(cell?.placeholder || '').trim(),
                options: Array.isArray(cell?.options) ? cell.options.map((o) => String(o || '').trim()).filter(Boolean) : [],
                ...(cell?.multi ? { multi: true } : {}),
                ...(cell?.correctValue !== undefined && String(cell.correctValue).trim() !== ''
                  ? { correctValue: String(cell.correctValue).trim() }
                  : {})
              })))
            : [];
        }
        return baseItem;
      })
    }));

    const normalized = {
      id: cleanId,
      version,
      lessonCode: String(configObj.lessonCode || '').trim(),
      title: cleanTitle,
      subtitle: String(configObj.subtitle || '').trim(),
      moduleType: String(configObj.moduleType || 'iframe_app').trim(),
      appUpdatedAt: Number(configObj.appUpdatedAt) || Date.now(),
      coreQuestion: String(configObj.coreQuestion || '').trim(),
      activities: normalizedActivities
    };

    const now = formatLocalDateTime(new Date());
    db.prepare(`
      INSERT INTO worksheet_templates (id, version, lesson_code, title, module_type, config_json, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id, version) DO UPDATE SET
        lesson_code = excluded.lesson_code,
        title = excluded.title,
        module_type = excluded.module_type,
        config_json = excluded.config_json,
        updated_at = excluded.updated_at
    `).run(
      normalized.id,
      normalized.version,
      normalized.lessonCode,
      normalized.title,
      normalized.moduleType,
      JSON.stringify(normalized),
      now,
      now
    );

    return this.getTemplate(normalized.id, normalized.version);
  },

  deleteTemplate(id) {
    const cleanId = sanitizeTemplateId(id);
    if (!cleanId) return false;
    const res = db.prepare('DELETE FROM worksheet_templates WHERE id = ?').run(cleanId);
    return res.changes > 0;
  },

  touchTemplateHtmlAsset(templateId, { activityId = '', filename = 'app.html' } = {}) {
    const tpl = this.getTemplate(templateId);
    if (!tpl) return null;
    const nextCfg = { ...tpl.config, appUpdatedAt: Date.now() };
    if (activityId) {
      nextCfg.activities = (nextCfg.activities || []).map((act) => {
        if (act.id !== activityId) return act;
        const wasSharedQuery = act.iframeFile === 'app.html' && /^\?activity=/.test(act.iframeQuery || '');
        return {
          ...act,
          iframeFile: filename,
          iframeQuery: wasSharedQuery ? '' : (act.iframeQuery || '')
        };
      });
    }
    return this.saveTemplate(nextCfg);
  },

  createBatch({ className, templateId, templateVersion = '', title = '' }) {
    const tpl = this.getTemplate(templateId, templateVersion);
    if (!tpl) {
      throw new Error('未找到对应的学习单模板');
    }
    const cleanClass = String(className || '').trim();
    if (!cleanClass) {
      throw new Error('请选择开课班级');
    }
    const now = formatLocalDateTime(new Date());
    const finalTitle = String(title || '').trim() || tpl.title;
    const initialControl = {
      unlockAllSteps: false
    };

    const res = db.prepare(`
      INSERT INTO classroom_batches (
        class_name, template_id, template_version, title,
        status, join_open, submit_open, control_json, started_at, ended_at
      )
      VALUES (?, ?, ?, ?, 'active', 1, 1, ?, ?, '')
    `).run(cleanClass, tpl.id, tpl.version, finalTitle, JSON.stringify(initialControl), now);

    return this.getBatchById(res.lastInsertRowid);
  },

  getBatchById(batchId) {
    const row = db.prepare('SELECT * FROM classroom_batches WHERE id = ?').get(Number(batchId));
    return formatBatchRow(row);
  },

  listBatches({ className = '', templateId = '', status = '', dateRange = null, limit = 200 } = {}) {
    const cleanClass = String(className || '').trim();
    const cleanTemplate = String(templateId || '').trim();
    const cleanStatus = String(status || '').trim();
    const maxRows = Math.max(1, Math.min(500, Number(limit) || 200));

    const conditions = [];
    const params = [];
    if (cleanClass) {
      conditions.push('b.class_name = ?');
      params.push(cleanClass);
    }
    if (cleanTemplate) {
      conditions.push('b.template_id = ?');
      params.push(cleanTemplate);
    }
    if (cleanStatus === 'active' || cleanStatus === 'ended') {
      conditions.push('b.status = ?');
      params.push(cleanStatus);
    }
    if (dateRange && dateRange.startDate && dateRange.endDate) {
      conditions.push('b.started_at >= ? AND b.started_at <= ?');
      params.push(`${dateRange.startDate} 00:00:00`, `${dateRange.endDate} 23:59:59`);
    }

    const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const rows = db.prepare(`
      SELECT
        b.*,
        COALESCE(att.entered_count, 0) AS entered_count,
        COALESCE(att.submitted_count, 0) AS submitted_count,
        CASE
          WHEN COALESCE(st.roster_count, 0) > 0 THEN st.roster_count
          ELSE COALESCE(cls.max_student_no, 0)
        END AS total_students
      FROM classroom_batches b
      LEFT JOIN (
        SELECT
          batch_id,
          COUNT(*) AS entered_count,
          SUM(CASE WHEN status = 'submitted' THEN 1 ELSE 0 END) AS submitted_count
        FROM classroom_attempts
        GROUP BY batch_id
      ) att ON att.batch_id = b.id
      LEFT JOIN (
        SELECT class_name, COUNT(*) AS roster_count
        FROM students
        GROUP BY class_name
      ) st ON st.class_name = b.class_name
      LEFT JOIN classes cls ON cls.name = b.class_name
      ${whereClause}
      ORDER BY b.id DESC
      LIMIT ?
    `).all(...params, maxRows);
    return rows.map(formatBatchRow);
  },

  getActiveBatchForClass(className) {
    const cleanClass = String(className || '').trim();
    if (!cleanClass) return null;
    const row = db.prepare(`
      SELECT * FROM classroom_batches
      WHERE class_name = ? AND status = 'active'
      ORDER BY id DESC
      LIMIT 1
    `).get(cleanClass);
    return formatBatchRow(row);
  },

  updateBatchControl(batchId, patch = {}) {
    const batch = this.getBatchById(batchId);
    if (!batch) return null;

    const nextStatus = patch.status === 'ended' || patch.status === 'active' ? patch.status : batch.status;
    const nextControl = {
      ...batch.control,
      ...(typeof patch.unlockAllSteps === 'boolean' ? { unlockAllSteps: patch.unlockAllSteps } : {})
    };
    const nextEndedAt = nextStatus === 'ended'
      ? (batch.endedAt || formatLocalDateTime(new Date()))
      : '';

    db.prepare(`
      UPDATE classroom_batches
      SET status = ?, join_open = 1, submit_open = 1, control_json = ?, ended_at = ?
      WHERE id = ?
    `).run(nextStatus, JSON.stringify(nextControl), nextEndedAt, batch.id);

    return this.getBatchById(batch.id);
  },

  getAttempt(batchId, studentNo) {
    const row = db.prepare(`
      SELECT * FROM classroom_attempts WHERE batch_id = ? AND student_no = ?
    `).get(Number(batchId), Number(studentNo));
    return formatAttemptRow(row);
  },

  getAttemptById(attemptId) {
    const row = db.prepare('SELECT * FROM classroom_attempts WHERE id = ?').get(Number(attemptId));
    return formatAttemptRow(row);
  },

  getOrCreateAttempt({ batchId, className, studentNo, studentName = '', deviceId = '', initialActivity = '' }) {
    const existing = this.getAttempt(batchId, studentNo);
    const now = formatLocalDateTime(new Date());
    if (existing) {
      db.prepare(`
        UPDATE classroom_attempts
        SET last_seen_at = ?,
            last_heartbeat_at = ?,
            device_id = CASE WHEN ? != '' THEN ? ELSE device_id END,
            student_name = CASE WHEN ? != '' THEN ? ELSE student_name END
        WHERE id = ?
      `).run(now, now, String(deviceId || ''), String(deviceId || ''), String(studentName || ''), String(studentName || ''), existing.id);
      return { attempt: this.getAttemptById(existing.id), created: false };
    }

    const res = db.prepare(`
      INSERT INTO classroom_attempts (
        batch_id, class_name, student_no, student_name, device_id,
        current_activity, unlocked_step, status, last_ack_seq, started_at, last_seen_at, last_heartbeat_at, pending_events_count
      )
      VALUES (?, ?, ?, ?, ?, ?, 1, 'in_progress', 0, ?, ?, ?, 0)
    `).run(
      Number(batchId),
      String(className),
      Number(studentNo),
      String(studentName || ''),
      String(deviceId || ''),
      String(initialActivity || ''),
      now,
      now,
      now
    );
    return { attempt: this.getAttemptById(res.lastInsertRowid), created: true };
  },

  touchAttemptHeartbeat(attemptId, pendingCount = 0) {
    const now = formatLocalDateTime(new Date());
    const cleanPending = Math.max(0, Number(pendingCount) || 0);
    db.prepare(`
      UPDATE classroom_attempts
      SET last_heartbeat_at = ?,
          pending_events_count = ?
      WHERE id = ?
    `).run(now, cleanPending, Number(attemptId));
  },

  updateAttemptUnlockedStep(attemptId, step, activityId = '') {
    const nextStep = Math.max(1, Number(step) || 1);
    const now = formatLocalDateTime(new Date());
    db.prepare(`
      UPDATE classroom_attempts
      SET unlocked_step = MAX(unlocked_step, ?),
          current_activity = CASE WHEN ? != '' THEN ? ELSE current_activity END,
          last_seen_at = ?,
          last_heartbeat_at = ?
      WHERE id = ?
    `).run(nextStep, String(activityId || ''), String(activityId || ''), now, now, Number(attemptId));
    return this.getAttemptById(attemptId);
  },

  recordEventsBatch({ attemptId, batchId, studentNo, events }) {
    const list = Array.isArray(events) ? events : [];
    const now = formatLocalDateTime(new Date());
    const ackEventIds = [];
    let insertedCount = 0;
    let maxSeq = 0;
    let latestActivity = '';

    const insertStmt = db.prepare(`
      INSERT OR IGNORE INTO classroom_events (
        attempt_id, batch_id, student_no, event_id, seq,
        activity_id, item_id, run_id, event_type, payload_json, client_ts, server_ts
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    db.exec('BEGIN');
    try {
      for (const ev of list) {
        if (!ev || !ev.eventId || !ev.eventType) continue;
        const seq = Math.max(0, Number(ev.seq) || 0);
        const activityId = String(ev.activityId || '');
        const res = insertStmt.run(
          Number(attemptId),
          Number(batchId),
          Number(studentNo),
          String(ev.eventId),
          seq,
          activityId,
          String(ev.itemId || ''),
          String(ev.runId || ''),
          String(ev.eventType),
          JSON.stringify(ev.payload && typeof ev.payload === 'object' ? ev.payload : {}),
          String(ev.clientTs || ''),
          now
        );
        ackEventIds.push(String(ev.eventId));
        if (res.changes > 0) insertedCount += 1;
        if (seq > maxSeq) maxSeq = seq;
        if (activityId) latestActivity = activityId;
      }

      db.prepare(`
        UPDATE classroom_attempts
        SET last_ack_seq = MAX(last_ack_seq, ?),
            last_seen_at = ?,
            last_heartbeat_at = ?,
            pending_events_count = 0,
            current_activity = CASE WHEN ? != '' THEN ? ELSE current_activity END
        WHERE id = ?
      `).run(maxSeq, now, now, latestActivity, latestActivity, Number(attemptId));

      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }

    const updatedAttempt = this.getAttemptById(attemptId);
    return {
      ackEventIds,
      insertedCount,
      lastAckSeq: updatedAttempt ? updatedAttempt.lastAckSeq : maxSeq
    };
  },

  saveAnswerWithVersion({ attemptId, batchId, studentNo, activityId = '', itemId, answer, referencedRunId = '', baseVersion = 0 }) {
    const cleanItemId = String(itemId || '').trim();
    if (!cleanItemId) throw new Error('缺少题目编号 itemId');

    const now = formatLocalDateTime(new Date());
    const cleanAnswer = answer && typeof answer === 'object' ? answer : { value: String(answer ?? '') };
    const cleanRefRunId = String(referencedRunId || '').trim();

    db.exec('BEGIN');
    try {
      const existing = db.prepare(`
        SELECT * FROM classroom_answers WHERE attempt_id = ? AND item_id = ?
      `).get(Number(attemptId), cleanItemId);

      if (!existing) {
        db.prepare(`
          INSERT INTO classroom_answers (
            attempt_id, batch_id, student_no, activity_id, item_id,
            answer_json, referenced_run_id, version, updated_at
          )
          VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)
        `).run(
          Number(attemptId),
          Number(batchId),
          Number(studentNo),
          String(activityId || ''),
          cleanItemId,
          JSON.stringify(cleanAnswer),
          cleanRefRunId,
          now
        );
      } else {
        const expected = Number(baseVersion) || 0;
        if (expected !== Number(existing.version)) {
          db.exec('COMMIT');
          return {
            conflict: true,
            latestAnswer: formatAnswerRow(existing)
          };
        }
        db.prepare(`
          UPDATE classroom_answers
          SET activity_id = CASE WHEN ? != '' THEN ? ELSE activity_id END,
              answer_json = ?,
              referenced_run_id = ?,
              version = version + 1,
              updated_at = ?
          WHERE id = ?
        `).run(
          String(activityId || ''),
          String(activityId || ''),
          JSON.stringify(cleanAnswer),
          cleanRefRunId,
          now,
          existing.id
        );
      }

      db.prepare(`
        UPDATE classroom_attempts
        SET last_seen_at = ?,
            last_heartbeat_at = ?,
            current_activity = CASE WHEN ? != '' THEN ? ELSE current_activity END
        WHERE id = ?
      `).run(now, now, String(activityId || ''), String(activityId || ''), Number(attemptId));

      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }

    const saved = db.prepare('SELECT * FROM classroom_answers WHERE attempt_id = ? AND item_id = ?').get(Number(attemptId), cleanItemId);
    return {
      conflict: false,
      answer: formatAnswerRow(saved)
    };
  },

  getAttemptEvents(attemptId) {
    const rows = db.prepare(`
      SELECT * FROM classroom_events WHERE attempt_id = ? ORDER BY id ASC
    `).all(Number(attemptId));
    return rows.map(formatEventRow);
  },

  getAttemptAnswers(attemptId) {
    const rows = db.prepare(`
      SELECT * FROM classroom_answers WHERE attempt_id = ? ORDER BY id ASC
    `).all(Number(attemptId));
    return rows.map(formatAnswerRow);
  },

  getAttemptRuns(attemptId) {
    const rows = db.prepare(`
      SELECT * FROM classroom_events
      WHERE attempt_id = ? AND event_type IN ('run_completed', 'ambig_cut_changed', 'bpe_stage_changed')
      ORDER BY id ASC
    `).all(Number(attemptId));
    return rows.map((r) => {
      const ev = formatEventRow(r);
      return {
        runId: ev.runId || ev.payload?.runId || ev.eventId,
        activityId: ev.activityId,
        eventType: ev.eventType,
        serverTs: ev.serverTs,
        clientTs: ev.clientTs,
        ...ev.payload
      };
    });
  },

  submitAttempt(attemptId) {
    const attempt = this.getAttemptById(attemptId);
    if (!attempt) return null;
    if (attempt.status === 'submitted' && attempt.submittedSnapshot) {
      return { attempt, alreadySubmitted: true };
    }

    const now = formatLocalDateTime(new Date());
    const answers = this.getAttemptAnswers(attemptId);
    const runs = this.getAttemptRuns(attemptId);
    const runMap = new Map(runs.map((r) => [r.runId, r]));

    const snapshot = {
      submittedAt: now,
      batchId: attempt.batchId,
      studentNo: attempt.studentNo,
      studentName: attempt.studentName,
      items: answers.map((a) => ({
        activityId: a.activityId,
        itemId: a.itemId,
        answer: a.answer,
        version: a.version,
        updatedAt: a.updatedAt,
        referencedRunId: a.referencedRunId,
        referencedRun: a.referencedRunId ? (runMap.get(a.referencedRunId) || null) : null
      }))
    };

    db.prepare(`
      UPDATE classroom_attempts
      SET status = 'submitted',
          submitted_at = ?,
          last_seen_at = ?,
          last_heartbeat_at = ?,
          pending_events_count = 0,
          submitted_snapshot_json = ?
      WHERE id = ?
    `).run(now, now, now, JSON.stringify(snapshot), attempt.id);

    return {
      attempt: this.getAttemptById(attempt.id),
      alreadySubmitted: false
    };
  },

  updateAttemptCheck(attemptId, { checkStatus, checkSource = '', checkScore = 0, checkFeedback = '', checkDetail = null }) {
    const now = formatLocalDateTime(new Date());
    const detailStr = checkDetail && typeof checkDetail === 'object' ? JSON.stringify(checkDetail) : String(checkDetail || '');
    db.prepare(`
      UPDATE classroom_attempts
      SET check_status = ?,
          check_source = ?,
          check_score = ?,
          check_feedback = ?,
          check_detail = ?,
          checked_at = ?
      WHERE id = ?
    `).run(
      String(checkStatus || 'pending'),
      String(checkSource || ''),
      Math.max(0, Math.min(100, Math.round(Number(checkScore) || 0))),
      String(checkFeedback || ''),
      detailStr,
      now,
      Number(attemptId)
    );
    return this.getAttemptById(attemptId);
  },

  getBatchAttempts(batchId) {
    const rows = db.prepare('SELECT * FROM classroom_attempts WHERE batch_id = ? ORDER BY student_no ASC').all(Number(batchId));
    return rows.map(formatAttemptRow);
  },

  getBatchEvents(batchId) {
    const rows = db.prepare('SELECT * FROM classroom_events WHERE batch_id = ? ORDER BY student_no ASC, id ASC').all(Number(batchId));
    return rows.map(formatEventRow);
  },

  getBatchAnswers(batchId) {
    const rows = db.prepare('SELECT * FROM classroom_answers WHERE batch_id = ? ORDER BY student_no ASC, id ASC').all(Number(batchId));
    return rows.map(formatAnswerRow);
  },

  deleteBatch(batchId) {
    const id = Number(batchId);
    const existing = this.getBatchById(id);
    if (!existing) return false;
    db.exec('BEGIN');
    try {
      db.prepare('DELETE FROM classroom_answers WHERE batch_id = ?').run(id);
      db.prepare('DELETE FROM classroom_events WHERE batch_id = ?').run(id);
      db.prepare('DELETE FROM classroom_attempts WHERE batch_id = ?').run(id);
      db.prepare('DELETE FROM classroom_batches WHERE id = ?').run(id);
      db.exec('COMMIT');
      return true;
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  },

  deleteStudentAttempt(batchId, studentNo) {
    const bId = Number(batchId);
    const no = Number(studentNo);
    const existing = this.getAttempt(bId, no);
    if (!existing) return false;
    db.exec('BEGIN');
    try {
      db.prepare('DELETE FROM classroom_answers WHERE batch_id = ? AND student_no = ?').run(bId, no);
      db.prepare('DELETE FROM classroom_events WHERE batch_id = ? AND student_no = ?').run(bId, no);
      db.prepare('DELETE FROM classroom_attempts WHERE batch_id = ? AND student_no = ?').run(bId, no);
      db.exec('COMMIT');
      return true;
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }
};

module.exports = classroomDb;
