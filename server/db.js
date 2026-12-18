const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');
const { formatLocalDateTime } = require('./utils/dateRange');

const storageDir = process.env.STORAGE_DIR
  ? path.resolve(process.env.STORAGE_DIR)
  : path.join(__dirname, '..', 'storage');
if (!fs.existsSync(storageDir)) {
  fs.mkdirSync(storageDir, { recursive: true });
}

const materialsDir = path.join(storageDir, 'materials');
if (!fs.existsSync(materialsDir)) {
  fs.mkdirSync(materialsDir, { recursive: true });
}

const submissionsDir = path.join(storageDir, 'submissions');
if (!fs.existsSync(submissionsDir)) {
  fs.mkdirSync(submissionsDir, { recursive: true });
}

const referencesDir = path.join(storageDir, 'references');
if (!fs.existsSync(referencesDir)) {
  fs.mkdirSync(referencesDir, { recursive: true });
}

const worksheetsDir = path.join(storageDir, 'worksheets');
if (!fs.existsSync(worksheetsDir)) {
  fs.mkdirSync(worksheetsDir, { recursive: true });
}

const DEFAULT_HOMEWORK_CHECK_CONFIG = {
  enabled: false,
  autoUnlockPet: true,
  sendPetEntryOnPass: false,
  autoMatchPreset: true,
  antiCopyEnabled: true,
  activePresetId: null,
  lessonPrompt: '',
  allowedExts: '',
  minFileSize: 100,
  aiEnabled: false,
  aiProvider: 'openai_compatible',
  aiEndpoint: '',
  aiApiKey: '',
  aiModel: '',
  aiChannels: []
};

const DEFAULT_UPLOAD_GUARD_CONFIG = {
  maxFileSizeMB: 20,
  maxFilesPerSubmit: 3,
  maxSubmitsPerDay: 5,
  cooldownSeconds: 15,
  allowedExts: '.mp,.docx,.doc,.pptx,.ppt,.xlsx,.xls,.csv,.pdf,.png,.jpg,.jpeg,.gif,.webp,.py,.html,.htm,.css,.js,.txt,.md,.sb3,.json',
  blockedExts: '.exe,.bat,.cmd,.msi,.dll,.com,.scr,.vbs,.ps1,.sh,.iso,.img,.mp4,.avi,.mkv,.mov,.wmv,.flv,.rar,.7z,.tar,.gz'
};

const dbPath = path.join(storageDir, 'homework_platform.db');
const db = new DatabaseSync(dbPath);

// Enable WAL mode & busy timeout
db.exec('PRAGMA journal_mode = WAL;');
db.exec('PRAGMA busy_timeout = 5000;');
db.exec('PRAGMA foreign_keys = ON;');

function seedRosterIfEmpty() {
  const studentCountRow = db.prepare('SELECT COUNT(*) AS count FROM students').get();
  if (studentCountRow.count > 0) return;

  const rosterFile = path.join(__dirname, 'data', 'roster.json');
  if (!fs.existsSync(rosterFile)) return;

  let roster;
  try {
    roster = JSON.parse(fs.readFileSync(rosterFile, 'utf8'));
  } catch (err) {
    console.error('读取内置名单失败:', err);
    return;
  }

  const classes = Array.isArray(roster.classes) ? roster.classes : [];
  const students = Array.isArray(roster.students) ? roster.students : [];
  if (classes.length === 0 || students.length === 0) return;

  const existingClasses = db.prepare('SELECT id, name, max_student_no FROM classes').all();
  const subCount = db.prepare('SELECT COUNT(*) AS count FROM submissions').get().count;
  const looksLikeOldDefault66 =
    existingClasses.length === 66 &&
    existingClasses.every((c) => c.max_student_no === 55 && /^(六|七|八)年级\d+班$/.test(c.name));

  db.exec('BEGIN');
  try {
    if (existingClasses.length === 0 || (subCount === 0 && looksLikeOldDefault66)) {
      db.exec('DELETE FROM classes');
      const insertClass = db.prepare('INSERT INTO classes (name, max_student_no) VALUES (?, ?)');
      for (const cls of classes) {
        insertClass.run(cls.name, Number(cls.max_student_no) || 45);
      }
    } else {
      const upsertClass = db.prepare(`
        INSERT INTO classes (name, max_student_no) VALUES (?, ?)
        ON CONFLICT(name) DO UPDATE SET max_student_no = excluded.max_student_no
      `);
      for (const cls of classes) {
        upsertClass.run(cls.name, Number(cls.max_student_no) || 45);
      }
    }

    const insertStudent = db.prepare(`
      INSERT OR REPLACE INTO students (class_name, student_no, student_name, student_code)
      VALUES (?, ?, ?, ?)
    `);
    for (const st of students) {
      insertStudent.run(st.class_name, Number(st.student_no), st.student_name, st.student_code || '');
    }

    db.exec('COMMIT');
    console.log(`已初始化内置名单: ${classes.length} 个班级，${students.length} 名学生`);
  } catch (err) {
    db.exec('ROLLBACK');
    console.error('初始化内置名单失败:', err);
  }
}

function initSchema() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS classes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT UNIQUE NOT NULL,
      max_student_no INTEGER DEFAULT 55,
      created_at TEXT DEFAULT (datetime('now', 'localtime'))
    );

    CREATE TABLE IF NOT EXISTS students (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      class_name TEXT NOT NULL,
      student_no INTEGER NOT NULL,
      student_name TEXT NOT NULL,
      student_code TEXT DEFAULT '',
      created_at TEXT DEFAULT (datetime('now', 'localtime')),
      UNIQUE(class_name, student_no)
    );

    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT DEFAULT ''
    );

    CREATE TABLE IF NOT EXISTS materials (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL,
      original_name TEXT NOT NULL,
      stored_name TEXT NOT NULL,
      file_path TEXT NOT NULL,
      file_size INTEGER NOT NULL,
      created_at TEXT DEFAULT (datetime('now', 'localtime'))
    );

    CREATE TABLE IF NOT EXISTS submissions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      class_name TEXT NOT NULL,
      student_no INTEGER NOT NULL,
      student_name TEXT DEFAULT '',
      note TEXT DEFAULT '',
      original_name TEXT NOT NULL,
      stored_name TEXT NOT NULL,
      file_path TEXT NOT NULL,
      file_size INTEGER NOT NULL,
      ip_address TEXT DEFAULT '',
      submitted_at TEXT DEFAULT (datetime('now', 'localtime')),
      updated_at TEXT DEFAULT (datetime('now', 'localtime'))
    );

    CREATE INDEX IF NOT EXISTS idx_students_class ON students(class_name);
    CREATE INDEX IF NOT EXISTS idx_submissions_class ON submissions(class_name);
    CREATE INDEX IF NOT EXISTS idx_submissions_student ON submissions(class_name, student_no);
    CREATE INDEX IF NOT EXISTS idx_submissions_submitted_at ON submissions(submitted_at);

    CREATE TABLE IF NOT EXISTS historical_submissions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      class_name TEXT NOT NULL,
      student_no INTEGER NOT NULL,
      student_name TEXT DEFAULT '',
      lesson_title TEXT NOT NULL,
      status_text TEXT DEFAULT '',
      score REAL,
      detail TEXT DEFAULT '',
      submitted_at TEXT NOT NULL,
      source_file TEXT DEFAULT '',
      created_at TEXT DEFAULT (datetime('now', 'localtime'))
    );

    CREATE INDEX IF NOT EXISTS idx_hist_class ON historical_submissions(class_name);
    CREATE INDEX IF NOT EXISTS idx_hist_student ON historical_submissions(class_name, student_no);
    CREATE INDEX IF NOT EXISTS idx_hist_submitted_at ON historical_submissions(submitted_at);

    CREATE TABLE IF NOT EXISTS lesson_presets (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT UNIQUE NOT NULL,
      prompt TEXT DEFAULT '',
      allowed_exts TEXT DEFAULT '',
      min_file_size INTEGER DEFAULT 100,
      reference_files TEXT DEFAULT '[]',
      created_at TEXT DEFAULT (datetime('now', 'localtime')),
      updated_at TEXT DEFAULT (datetime('now', 'localtime'))
    );

    CREATE TABLE IF NOT EXISTS homework_assignments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      class_name TEXT NOT NULL,
      preset_id INTEGER NOT NULL,
      preset_name TEXT NOT NULL,
      title TEXT NOT NULL,
      instructions TEXT NOT NULL DEFAULT '',
      state TEXT NOT NULL DEFAULT 'draft',
      access_key TEXT NOT NULL,
      updated_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime'))
    );

    CREATE TABLE IF NOT EXISTS homework_assignment_files (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      assignment_id INTEGER NOT NULL,
      name TEXT NOT NULL,
      disk_name TEXT NOT NULL UNIQUE,
      size INTEGER NOT NULL,
      visibility TEXT NOT NULL DEFAULT 'teacher',
      FOREIGN KEY(assignment_id) REFERENCES homework_assignments(id)
    );

    CREATE INDEX IF NOT EXISTS idx_hw_assignment_files_task ON homework_assignment_files(assignment_id, id);
  `);

  // Idempotent migration for submission check fields
  const subCols = db.prepare('PRAGMA table_info(submissions)').all().map((c) => c.name);
  const missingCols = [
    ['check_status', "TEXT DEFAULT 'pending'"],
    ['check_source', "TEXT DEFAULT ''"],
    ['check_score', 'INTEGER DEFAULT 0'],
    ['check_feedback', "TEXT DEFAULT ''"],
    ['check_detail', "TEXT DEFAULT ''"],
    ['checked_at', "TEXT DEFAULT ''"],
    ['file_hash', "TEXT DEFAULT ''"],
    ['device_id', "TEXT DEFAULT ''"],
    ['plagiarism_flag', "TEXT DEFAULT ''"],
    ['plagiarism_detail', "TEXT DEFAULT ''"],
    ['assignment_id', 'INTEGER DEFAULT NULL'],
    ['assignment_preset_id', 'INTEGER DEFAULT NULL'],
    ['assignment_title', "TEXT DEFAULT ''"]
  ];
  for (const [colName, colDef] of missingCols) {
    if (!subCols.includes(colName)) {
      db.exec(`ALTER TABLE submissions ADD COLUMN ${colName} ${colDef}`);
    }
  }

  // Migrate legacy submissions table that enforced UNIQUE constraints
  const tableRow = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='submissions'").get();
  if (tableRow && tableRow.sql && /UNIQUE\s*\(/i.test(tableRow.sql)) {
    db.exec(`
      BEGIN TRANSACTION;
      CREATE TABLE submissions_new (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        class_name TEXT NOT NULL,
        student_no INTEGER NOT NULL,
        student_name TEXT DEFAULT '',
        note TEXT DEFAULT '',
        original_name TEXT NOT NULL,
        stored_name TEXT NOT NULL,
        file_path TEXT NOT NULL,
        file_size INTEGER NOT NULL,
        ip_address TEXT DEFAULT '',
        submitted_at TEXT DEFAULT (datetime('now', 'localtime')),
        updated_at TEXT DEFAULT (datetime('now', 'localtime'))
      );
      INSERT INTO submissions_new (id, class_name, student_no, student_name, note, original_name, stored_name, file_path, file_size, ip_address, submitted_at, updated_at)
      SELECT id, class_name, student_no, student_name, note, original_name, stored_name, file_path, file_size, ip_address, submitted_at, updated_at FROM submissions;
      DROP TABLE submissions;
      ALTER TABLE submissions_new RENAME TO submissions;
      CREATE INDEX IF NOT EXISTS idx_submissions_class ON submissions(class_name);
      CREATE INDEX IF NOT EXISTS idx_submissions_student ON submissions(class_name, student_no);
      CREATE INDEX IF NOT EXISTS idx_submissions_submitted_at ON submissions(submitted_at);
      COMMIT;
    `);
  }

  if(process.env.HOMEWORK_PREVIEW!=='1')seedRosterIfEmpty();
}

initSchema();

// Database operations
const dbOperations = {
  // Classes
  getClasses() {
    return db.prepare(`
      SELECT
        c.id,
        c.name,
        c.max_student_no,
        c.created_at,
        COALESCE(s.roster_count, 0) AS roster_count
      FROM classes c
      LEFT JOIN (
        SELECT class_name, COUNT(*) AS roster_count
        FROM students
        GROUP BY class_name
      ) s ON s.class_name = c.name
      ORDER BY c.id ASC
    `).all();
  },
  getClassByName(name) {
    return db.prepare('SELECT id, name, max_student_no, created_at FROM classes WHERE name = ?').get(name);
  },
  addClass(name, maxStudentNo = 45) {
    const trimmed = (name || '').trim();
    if (!trimmed) throw new Error('班级名称不能为空');
    const maxNo = parseInt(maxStudentNo, 10) || 45;
    const stmt = db.prepare('INSERT INTO classes (name, max_student_no) VALUES (?, ?)');
    const res = stmt.run(trimmed, maxNo);
    return { id: res.lastInsertRowid, name: trimmed, max_student_no: maxNo };
  },
  deleteClass(id) {
    const cls = db.prepare('SELECT name FROM classes WHERE id = ?').get(Number(id));
    if (cls) {
      db.prepare('DELETE FROM students WHERE class_name = ?').run(cls.name);
    }
    return db.prepare('DELETE FROM classes WHERE id = ?').run(Number(id));
  },
  updateClassMaxNo(id, maxNo) {
    return db.prepare('UPDATE classes SET max_student_no = ? WHERE id = ?').run(Number(maxNo), Number(id));
  },

  // Students Roster (Teacher & internal lookup only)
  getStudent(className, studentNo) {
    if (!className || !studentNo) return null;
    return db.prepare(`
      SELECT id, class_name, student_no, student_name, student_code
      FROM students
      WHERE class_name = ? AND student_no = ?
    `).get(String(className).trim(), Number(studentNo));
  },
  getClassStudents(className) {
    return db.prepare(`
      SELECT student_no, student_name, student_code
      FROM students
      WHERE class_name = ?
      ORDER BY student_no ASC
    `).all(String(className || '').trim());
  },
  getClassStudentNos(className) {
    const name = String(className || '').trim();
    if (!name) return [];
    const rows = db.prepare('SELECT student_no FROM students WHERE class_name = ? ORDER BY student_no ASC').all(name);
    if (rows.length > 0) {
      return rows.map((r) => Number(r.student_no));
    }
    const cls = this.getClassByName(name);
    const maxNo = cls ? (Number(cls.max_student_no) || 45) : 0;
    const list = [];
    for (let i = 1; i <= maxNo; i++) list.push(i);
    return list;
  },
  replaceRoster(classes, students) {
    db.exec('BEGIN');
    try {
      db.exec('DELETE FROM students');
      db.exec('DELETE FROM classes');

      const insertClass = db.prepare('INSERT INTO classes (name, max_student_no) VALUES (?, ?)');
      for (const cls of classes) {
        insertClass.run(cls.name, Number(cls.max_student_no) || 45);
      }

      const insertStudent = db.prepare(`
        INSERT OR REPLACE INTO students (class_name, student_no, student_name, student_code)
        VALUES (?, ?, ?, ?)
      `);
      for (const st of students) {
        insertStudent.run(st.class_name, Number(st.student_no), st.student_name, st.student_code || '');
      }

      db.exec('COMMIT');
      return { classCount: classes.length, studentCount: students.length };
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  },

  // Key-Value Settings
  getSetting(key, defaultValue = '') {
    const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(String(key));
    return row && typeof row.value === 'string' ? row.value : defaultValue;
  },
  setSetting(key, value) {
    db.prepare(`
      INSERT INTO settings (key, value) VALUES (?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value
    `).run(String(key), String(value ?? ''));
  },
  getJsonSetting(key, fallback = {}) {
    const raw = this.getSetting(key, '');
    if (!raw) return { ...fallback };
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return { ...fallback, ...parsed };
      }
      return { ...fallback };
    } catch (e) {
      return { ...fallback };
    }
  },
  setJsonSetting(key, obj) {
    this.setSetting(key, JSON.stringify(obj || {}));
    return obj;
  },
  getHomeworkCheckConfig() {
    return this.getJsonSetting('homework_check_config', DEFAULT_HOMEWORK_CHECK_CONFIG);
  },
  setHomeworkCheckConfig(partial = {}) {
    const current = this.getHomeworkCheckConfig();
    const next = { ...current, ...partial };
    this.setJsonSetting('homework_check_config', next);
    return next;
  },
  getUploadGuardConfig() {
    return this.getJsonSetting('upload_guard_config', DEFAULT_UPLOAD_GUARD_CONFIG);
  },
  setUploadGuardConfig(partial = {}) {
    const current = this.getUploadGuardConfig();
    const next = { ...current, ...partial };
    this.setJsonSetting('upload_guard_config', next);
    return next;
  },

  // Lesson Presets & Reference Files
  _parsePresetRow(row) {
    if (!row) return null;
    let refs = [];
    try {
      refs = JSON.parse(row.reference_files || '[]');
      if (!Array.isArray(refs)) refs = [];
    } catch (e) {
      refs = [];
    }
    return {
      id: Number(row.id),
      name: row.name,
      prompt: row.prompt || '',
      allowed_exts: row.allowed_exts || '',
      min_file_size: Number(row.min_file_size) || 100,
      reference_files: refs,
      created_at: row.created_at,
      updated_at: row.updated_at
    };
  },
  getLessonPresets() {
    const rows = db.prepare('SELECT * FROM lesson_presets ORDER BY name ASC, id ASC').all();
    return rows.map((r) => this._parsePresetRow(r));
  },
  getLessonPresetById(id) {
    if (!id) return null;
    const row = db.prepare('SELECT * FROM lesson_presets WHERE id = ?').get(Number(id));
    return this._parsePresetRow(row);
  },
  saveLessonPreset({ id = null, name, prompt = '', allowed_exts = '', min_file_size = 100, reference_files = null }) {
    const cleanName = String(name || '').trim();
    if (!cleanName) throw new Error('课次预设名称不能为空');
    const now = formatLocalDateTime(new Date());
    const minSize = Math.max(0, Number(min_file_size) || 100);

    if (id) {
      const existing = this.getLessonPresetById(id);
      if (!existing) throw new Error('未找到对应的课次预设');
      const nextRefs = Array.isArray(reference_files) ? reference_files : existing.reference_files;
      db.prepare(`
        UPDATE lesson_presets
        SET name = ?, prompt = ?, allowed_exts = ?, min_file_size = ?, reference_files = ?, updated_at = ?
        WHERE id = ?
      `).run(cleanName, String(prompt || ''), String(allowed_exts || ''), minSize, JSON.stringify(nextRefs), now, Number(id));
      return this.getLessonPresetById(id);
    }

    const existingByName = db.prepare('SELECT id FROM lesson_presets WHERE name = ?').get(cleanName);
    if (existingByName) {
      const existing = this.getLessonPresetById(existingByName.id);
      const nextRefs = Array.isArray(reference_files) ? reference_files : existing.reference_files;
      db.prepare(`
        UPDATE lesson_presets
        SET prompt = ?, allowed_exts = ?, min_file_size = ?, reference_files = ?, updated_at = ?
        WHERE id = ?
      `).run(String(prompt || ''), String(allowed_exts || ''), minSize, JSON.stringify(nextRefs), now, existingByName.id);
      return this.getLessonPresetById(existingByName.id);
    }

    const refs = Array.isArray(reference_files) ? reference_files : [];
    const res = db.prepare(`
      INSERT INTO lesson_presets (name, prompt, allowed_exts, min_file_size, reference_files, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(cleanName, String(prompt || ''), String(allowed_exts || ''), minSize, JSON.stringify(refs), now, now);
    return this.getLessonPresetById(res.lastInsertRowid);
  },
  deleteLessonPreset(id) {
    const existing = this.getLessonPresetById(id);
    if (!existing) return false;
    for (const ref of existing.reference_files || []) {
      if (ref.filePath && fs.existsSync(ref.filePath)) {
        try {
          fs.unlinkSync(ref.filePath);
        } catch (e) {
          console.error('删除参考答案文件失败:', e);
        }
      }
    }
    db.prepare('DELETE FROM lesson_presets WHERE id = ?').run(Number(id));
    const checkCfg = this.getHomeworkCheckConfig();
    if (Number(checkCfg.activePresetId) === Number(id)) {
      this.setHomeworkCheckConfig({ activePresetId: null });
    }
    return true;
  },

  // Broadcast Settings
  getBroadcastState() {
    const row = db.prepare("SELECT value FROM settings WHERE key = 'broadcast_state'").get();
    if (!row || !row.value) {
      return {
        active: false,
        className: '',
        scope: 'today',
        date: '',
        week: '',
        startDate: '',
        endDate: '',
        rangeLabel: '',
        updatedAt: ''
      };
    }
    try {
      const parsed = JSON.parse(row.value);
      return {
        active: Boolean(parsed.active),
        className: String(parsed.className || ''),
        scope: String(parsed.scope || 'today'),
        date: String(parsed.date || ''),
        week: String(parsed.week || ''),
        startDate: String(parsed.startDate || ''),
        endDate: String(parsed.endDate || ''),
        rangeLabel: String(parsed.rangeLabel || ''),
        updatedAt: String(parsed.updatedAt || '')
      };
    } catch (e) {
      return {
        active: false,
        className: '',
        scope: 'today',
        date: '',
        week: '',
        startDate: '',
        endDate: '',
        rangeLabel: '',
        updatedAt: ''
      };
    }
  },
  setBroadcastState({ active, className, scope, date, week, startDate, endDate, rangeLabel }) {
    const nowStr = new Date().toLocaleTimeString('zh-CN', { hour12: false });
    const isActive = Boolean(active);
    const state = {
      active: isActive,
      className: isActive ? String(className || '').trim() : '',
      scope: isActive ? String(scope || 'today') : 'today',
      date: isActive ? String(date || '') : '',
      week: isActive ? String(week || '') : '',
      startDate: isActive ? String(startDate || '') : '',
      endDate: isActive ? String(endDate || '') : '',
      rangeLabel: isActive ? String(rangeLabel || '') : '',
      updatedAt: nowStr
    };
    db.prepare(`
      INSERT INTO settings (key, value) VALUES ('broadcast_state', ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value
    `).run(JSON.stringify(state));
    return state;
  },
  getClassSubmissionSummary(className, includeNames = false, dateRange = null) {
    const name = String(className || '').trim();
    const validNos = this.getClassStudentNos(name);
    let sql = 'SELECT student_no, updated_at FROM submissions WHERE class_name = ?';
    const params = [name];
    if (dateRange && dateRange.startDate && dateRange.endDate) {
      sql += ' AND submitted_at >= ? AND submitted_at <= ?';
      params.push(`${dateRange.startDate} 00:00:00`, `${dateRange.endDate} 23:59:59`);
    }
    const subs = db.prepare(sql).all(...params);
    const submittedSet = new Set(subs.map((s) => Number(s.student_no)));

    // Sync submitted classroom worksheet attempts into class submission summary (student_no only, never names)
    const classroomSubs = this.getSubmittedClassroomAttempts(name, dateRange);
    for (const c of classroomSubs) {
      submittedSet.add(Number(c.student_no));
    }

    const submittedNos = validNos.filter((no) => submittedSet.has(no));
    const missingNos = validNos.filter((no) => !submittedSet.has(no));

    const summary = {
      className: name,
      totalCount: validNos.length,
      submittedCount: submittedNos.length,
      missingCount: missingNos.length,
      allNos: validNos,
      submittedNos,
      missingNos
    };

    if (includeNames) {
      const rosterRows = this.getClassStudents(name);
      const nameMap = new Map(rosterRows.map((r) => [Number(r.student_no), r.student_name]));
      summary.missingDetails = missingNos.map((no) => ({
        student_no: no,
        student_name: nameMap.get(no) || ''
      }));
    }

    return summary;
  },
  replaceHistoricalSubmissions(records = []) {
    db.exec('BEGIN');
    try {
      db.exec('DELETE FROM historical_submissions');
      const stmt = db.prepare(`
        INSERT INTO historical_submissions
          (class_name, student_no, student_name, lesson_title, status_text, score, detail, submitted_at, source_file)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const r of records) {
        stmt.run(
          String(r.class_name || '').trim(),
          Number(r.student_no),
          String(r.student_name || '').trim(),
          String(r.lesson_title || '').trim(),
          String(r.status_text || '').trim(),
          r.score === null || r.score === undefined || r.score === '' ? null : Number(r.score),
          String(r.detail || '').trim(),
          String(r.submitted_at || '').trim(),
          String(r.source_file || '').trim()
        );
      }
      db.exec('COMMIT');
      return records.length;
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  },
  getHistoricalSubmissions(className = '', dateRange = null) {
    const conditions = [];
    const params = [];
    if (className) {
      conditions.push('class_name = ?');
      params.push(className);
    }
    if (dateRange && dateRange.startDate && dateRange.endDate) {
      conditions.push('submitted_at >= ? AND submitted_at <= ?');
      params.push(`${dateRange.startDate} 00:00:00`, `${dateRange.endDate} 23:59:59`);
    }
    const whereClause = conditions.length > 0 ? ` WHERE ${conditions.join(' AND ')}` : '';
    return db.prepare(`
      SELECT id, class_name, student_no, student_name, lesson_title, status_text, score, detail, submitted_at, source_file
      FROM historical_submissions
      ${whereClause}
      ORDER BY submitted_at DESC, class_name ASC, student_no ASC, id ASC
    `).all(...params);
  },
  getSubmittedClassroomAttempts(className = '', dateRange = null) {
    const hasTable = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='classroom_attempts'").get();
    if (!hasTable) return [];

    const conditions = ["a.status = 'submitted'", "a.submitted_at != ''"];
    const params = [];
    if (className) {
      conditions.push('a.class_name = ?');
      params.push(className);
    }
    if (dateRange && dateRange.startDate && dateRange.endDate) {
      conditions.push('a.submitted_at >= ? AND a.submitted_at <= ?');
      params.push(`${dateRange.startDate} 00:00:00`, `${dateRange.endDate} 23:59:59`);
    }
    const whereClause = `WHERE ${conditions.join(' AND ')}`;
    return db.prepare(`
      SELECT
        a.id,
        a.batch_id,
        a.class_name,
        a.student_no,
        CASE WHEN TRIM(a.student_name) <> '' THEN a.student_name ELSE COALESCE(st.student_name, '') END AS student_name,
        COALESCE(b.title, '课堂学习单') AS lesson_title,
        b.template_id,
        b.started_at AS batch_started_at,
        a.device_id,
        a.unlocked_step,
        COALESCE(a.check_status, 'pending') AS check_status,
        COALESCE(a.check_source, '') AS check_source,
        COALESCE(a.check_score, 0) AS check_score,
        COALESCE(a.check_feedback, '') AS check_feedback,
        COALESCE(a.check_detail, '') AS check_detail,
        COALESCE(a.checked_at, '') AS checked_at,
        (SELECT COUNT(*) FROM classroom_answers ca WHERE ca.attempt_id = a.id) AS answer_count,
        a.submitted_at
      FROM classroom_attempts a
      LEFT JOIN classroom_batches b ON b.id = a.batch_id
      LEFT JOIN students st ON st.class_name = a.class_name AND st.student_no = a.student_no
      ${whereClause}
      ORDER BY a.submitted_at DESC, a.class_name ASC, a.student_no ASC, a.id ASC
    `).all(...params);
  },
  getStudentSubmissionSummary(className = '', dateRange = null) {
    const cleanClass = String(className || '').trim();
    const submissions = this.getSubmissions(cleanClass, dateRange);
    const historicalSubmissions = this.getHistoricalSubmissions(cleanClass, dateRange);
    const classroomSubmissions = this.getSubmittedClassroomAttempts(cleanClass, dateRange);

    const subMap = new Map();
    const extraClasses = new Set();

    const ensureEntry = (cls, no, fallbackName) => {
      if (cls) extraClasses.add(cls);
      const key = `${cls}::${no}`;
      if (!subMap.has(key)) {
        subMap.set(key, {
          student_name: fallbackName || '',
          submission_count: 0,
          days: new Set(),
          latest_submitted_at: '',
          files: []
        });
      }
      const entry = subMap.get(key);
      if (!entry.student_name && fallbackName) {
        entry.student_name = fallbackName;
      }
      return entry;
    };

    for (const sub of submissions) {
      const cls = String(sub.class_name || '').trim();
      const no = Number(sub.student_no);
      const entry = ensureEntry(cls, no, sub.student_name);
      entry.submission_count += 1;
      const ts = String(sub.submitted_at || sub.updated_at || '');
      if (ts.length >= 10) entry.days.add(ts.slice(0, 10));
      if (ts && (!entry.latest_submitted_at || ts > entry.latest_submitted_at)) {
        entry.latest_submitted_at = ts;
      }
      entry.files.push({
        id: sub.id,
        original_name: sub.original_name,
        submitted_at: ts,
        file_size: Number(sub.file_size) || 0,
        is_historical: false
      });
    }

    for (const h of historicalSubmissions) {
      const cls = String(h.class_name || '').trim();
      const no = Number(h.student_no);
      const entry = ensureEntry(cls, no, h.student_name);
      entry.submission_count += 1;
      const ts = String(h.submitted_at || '');
      if (ts.length >= 10) entry.days.add(ts.slice(0, 10));
      if (ts && (!entry.latest_submitted_at || ts > entry.latest_submitted_at)) {
        entry.latest_submitted_at = ts;
      }
      const scorePart = h.score !== null && h.score !== undefined && !isNaN(Number(h.score))
        ? ` · ${h.score}分`
        : '';
      const statusPart = h.status_text ? ` (${h.status_text}${scorePart})` : '';
      entry.files.push({
        id: h.id,
        original_name: `[历史补录] ${h.lesson_title}${statusPart}`,
        submitted_at: ts,
        file_size: 0,
        is_historical: true
      });
    }

    const gradeMap = {
      excellent: '优秀',
      good: '良好',
      passed: '合格',
      needs_revision: '待修改',
      rejected: '已打回'
    };

    for (const c of classroomSubmissions) {
      const cls = String(c.class_name || '').trim();
      const no = Number(c.student_no);
      const entry = ensureEntry(cls, no, c.student_name);
      entry.submission_count += 1;
      const ts = String(c.submitted_at || '');
      if (ts.length >= 10) entry.days.add(ts.slice(0, 10));
      if (ts && (!entry.latest_submitted_at || ts > entry.latest_submitted_at)) {
        entry.latest_submitted_at = ts;
      }
      const st = c.check_status || 'pending';
      const gradeText = gradeMap[st] || '';
      const scoreText = Number(c.check_score) > 0 ? ` ${c.check_score}分` : '';
      const gradeLabel = gradeText ? `${gradeText}${scoreText}` : '';
      entry.files.push({
        id: `ws_${c.id}`,
        original_name: `[课堂学习单] ${c.lesson_title}`,
        submitted_at: ts,
        file_size: 0,
        is_classroom: true,
        batch_id: Number(c.batch_id),
        attempt_id: Number(c.id),
        student_no: no,
        check_status: st,
        check_score: Number(c.check_score) || 0,
        grade_label: gradeLabel
      });
    }

    let targetClasses = [];
    if (cleanClass) {
      targetClasses = [cleanClass];
    } else {
      const classNames = this.getClasses().map((c) => c.name);
      const seen = new Set(classNames);
      for (const extra of extraClasses) {
        if (!seen.has(extra)) {
          classNames.push(extra);
          seen.add(extra);
        }
      }
      targetClasses = classNames;
    }

    const records = [];
    for (const clsName of targetClasses) {
      const validNos = this.getClassStudentNos(clsName);
      const rosterRows = this.getClassStudents(clsName);
      const nameMap = new Map(rosterRows.map((r) => [Number(r.student_no), r.student_name]));
      const noSet = new Set(validNos);

      for (const sub of submissions) {
        if (String(sub.class_name || '').trim() === clsName) {
          noSet.add(Number(sub.student_no));
        }
      }
      for (const h of historicalSubmissions) {
        if (String(h.class_name || '').trim() === clsName) {
          noSet.add(Number(h.student_no));
        }
      }
      for (const c of classroomSubmissions) {
        if (String(c.class_name || '').trim() === clsName) {
          noSet.add(Number(c.student_no));
        }
      }

      const sortedNos = Array.from(noSet).sort((a, b) => a - b);
      for (const no of sortedNos) {
        const key = `${clsName}::${no}`;
        const info = subMap.get(key);
        const count = info ? info.submission_count : 0;
        records.push({
          class_name: clsName,
          student_no: no,
          student_name: nameMap.get(no) || (info ? info.student_name : '') || '',
          submitted: count > 0,
          submission_count: count,
          submitted_days: info ? info.days.size : 0,
          latest_submitted_at: info ? info.latest_submitted_at : '',
          files: info ? info.files : []
        });
      }
    }

    const submittedStudents = records.filter((r) => r.submitted).length;
    const stats = {
      totalStudents: records.length,
      submittedStudents,
      unsubmittedStudents: records.length - submittedStudents,
      totalSubmissions: submissions.length + historicalSubmissions.length + classroomSubmissions.length
    };

    return { stats, records, submissions, historicalSubmissions, classroomSubmissions };
  },

  // Materials (Teacher uploads)
  getMaterials() {
    return db.prepare('SELECT id, title, original_name, stored_name, file_size, created_at FROM materials ORDER BY id DESC').all();
  },
  getMaterialsWithPaths() {
    return db.prepare('SELECT id, title, original_name, file_path FROM materials ORDER BY id DESC').all();
  },
  getMaterialById(id) {
    return db.prepare('SELECT * FROM materials WHERE id = ?').get(Number(id));
  },
  addMaterial(title, originalName, storedName, filePath, fileSize) {
    const stmt = db.prepare(`
      INSERT INTO materials (title, original_name, stored_name, file_path, file_size)
      VALUES (?, ?, ?, ?, ?)
    `);
    const res = stmt.run(title, originalName, storedName, filePath, Number(fileSize) || 0);
    return { id: res.lastInsertRowid, title, original_name: originalName, file_size: fileSize };
  },
  deleteMaterial(id) {
    const item = this.getMaterialById(id);
    if (item && item.file_path && fs.existsSync(item.file_path)) {
      try {
        fs.unlinkSync(item.file_path);
      } catch (e) {
        console.error('删除原文件失败:', e);
      }
    }
    return db.prepare('DELETE FROM materials WHERE id = ?').run(Number(id));
  },

  // Submissions (Student homework)
  getSubmissions(className = '', dateRange = null) {
    const sqlBase = `
      SELECT
        sub.id,
        sub.class_name,
        sub.student_no,
        CASE WHEN TRIM(sub.student_name) <> '' THEN sub.student_name ELSE COALESCE(st.student_name, '') END AS student_name,
        sub.note,
        sub.original_name,
        sub.stored_name,
        sub.file_path,
        sub.file_size,
        sub.ip_address,
        sub.submitted_at,
        sub.updated_at,
        COALESCE(sub.check_status, 'pending') AS check_status,
        COALESCE(sub.check_source, '') AS check_source,
        COALESCE(sub.check_score, 0) AS check_score,
        COALESCE(sub.check_feedback, '') AS check_feedback,
        COALESCE(sub.check_detail, '') AS check_detail,
        COALESCE(sub.checked_at, '') AS checked_at,
        COALESCE(sub.file_hash, '') AS file_hash,
        COALESCE(sub.device_id, '') AS device_id,
        COALESCE(sub.plagiarism_flag, '') AS plagiarism_flag,
        COALESCE(sub.plagiarism_detail, '') AS plagiarism_detail,
        sub.assignment_id, sub.assignment_preset_id, COALESCE(sub.assignment_title, '') AS assignment_title
      FROM submissions sub
      LEFT JOIN students st ON st.class_name = sub.class_name AND st.student_no = sub.student_no
    `;
    const conditions = [];
    const params = [];
    if (className) {
      conditions.push('sub.class_name = ?');
      params.push(className);
    }
    if (dateRange && dateRange.startDate && dateRange.endDate) {
      conditions.push('sub.submitted_at >= ? AND sub.submitted_at <= ?');
      params.push(`${dateRange.startDate} 00:00:00`, `${dateRange.endDate} 23:59:59`);
    }
    const whereClause = conditions.length > 0 ? ` WHERE ${conditions.join(' AND ')}` : '';
    const orderClause = className
      ? ' ORDER BY sub.student_no ASC, sub.id DESC'
      : ' ORDER BY sub.submitted_at DESC, sub.class_name ASC, sub.student_no ASC, sub.id DESC';
    return db.prepare(`${sqlBase}${whereClause}${orderClause}`).all(...params);
  },
  getSubmissionById(id) {
    return db.prepare(`
      SELECT
        sub.*,
        CASE WHEN TRIM(sub.student_name) <> '' THEN sub.student_name ELSE COALESCE(st.student_name, '') END AS student_name
      FROM submissions sub
      LEFT JOIN students st ON st.class_name = sub.class_name AND st.student_no = sub.student_no
      WHERE sub.id = ?
    `).get(Number(id));
  },
  getSingleSubmissionStatus(className, studentNo, dateRange = null) {
    const cleanClass = String(className || '').trim();
    const numNo = Number(studentNo);

    let classroomSubmitted = false;
    let classroomPassed = false;
    const hasClassroomTable = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='classroom_attempts'").get();
    if (hasClassroomTable) {
      let cSql = `
        SELECT COALESCE(check_status, 'pending') AS check_status
        FROM classroom_attempts
        WHERE class_name = ? AND student_no = ? AND status = 'submitted' AND submitted_at != ''
      `;
      const cParams = [cleanClass, numNo];
      if (dateRange && dateRange.startDate && dateRange.endDate) {
        cSql += ' AND submitted_at >= ? AND submitted_at <= ?';
        cParams.push(`${dateRange.startDate} 00:00:00`, `${dateRange.endDate} 23:59:59`);
      }
      const cRows = db.prepare(cSql).all(...cParams);
      classroomSubmitted = cRows.length > 0;
      classroomPassed = cRows.some((r) => ['passed', 'good', 'excellent'].includes(r.check_status));
    }

    let sql = `
      SELECT id, class_name, student_no, original_name, file_size, submitted_at, updated_at,
             COALESCE(check_status, 'pending') AS check_status,
             COALESCE(check_source, '') AS check_source,
             COALESCE(check_score, 0) AS check_score,
             COALESCE(check_feedback, '') AS check_feedback,
             COALESCE(checked_at, '') AS checked_at
      FROM submissions
      WHERE class_name = ? AND student_no = ?
    `;
    const params = [cleanClass, numNo];
    if (dateRange && dateRange.startDate && dateRange.endDate) {
      sql += ' AND submitted_at >= ? AND submitted_at <= ?';
      params.push(`${dateRange.startDate} 00:00:00`, `${dateRange.endDate} 23:59:59`);
    }
    sql += ' ORDER BY id ASC';
    const rows = db.prepare(sql).all(...params);
    if (!rows || rows.length === 0) {
      return {
        submitted: false,
        className: cleanClass,
        studentNo: numNo,
        fileCount: 0,
        files: [],
        classroomSubmitted,
        classroomPassed
      };
    }
    const totalSize = rows.reduce((sum, r) => sum + (Number(r.file_size) || 0), 0);
    const latestRow = rows.reduce((latest, r) => {
      const curTime = r.updated_at || r.submitted_at || '';
      const bestTime = latest.updated_at || latest.submitted_at || '';
      if (curTime > bestTime) return r;
      if (curTime === bestTime && Number(r.id) >= Number(latest.id)) return r;
      return latest;
    }, rows[0]);
    return {
      submitted: true,
      className: rows[0].class_name,
      studentNo: Number(rows[0].student_no),
      fileCount: rows.length,
      originalName: rows.map(r => r.original_name).join('、'),
      fileSize: totalSize,
      updatedAt: latestRow.updated_at || latestRow.submitted_at,
      latestCheckStatus: latestRow.check_status || 'pending',
      latestCheckSource: latestRow.check_source || '',
      latestCheckFeedback: latestRow.check_feedback || '',
      classroomSubmitted,
      classroomPassed,
      files: rows.map(r => ({
        originalName: r.original_name,
        fileSize: Number(r.file_size) || 0,
        updatedAt: r.updated_at || r.submitted_at,
        checkStatus: r.check_status || 'pending',
        checkFeedback: r.check_feedback || ''
      }))
    };
  },
  getStudentTodaySubmissionStats(className, studentNo) {
    const cleanClass = String(className || '').trim();
    const numNo = Number(studentNo);
    const todayPrefix = formatLocalDateTime(new Date()).slice(0, 10);
    const rows = db.prepare(`
      SELECT id, submitted_at, COALESCE(check_status, 'pending') AS check_status
      FROM submissions
      WHERE class_name = ? AND student_no = ? AND submitted_at >= ?
      ORDER BY id DESC
    `).all(cleanClass, numNo, `${todayPrefix} 00:00:00`);

    const distinctBatches = new Set(rows.map((r) => String(r.submitted_at || r.id)));
    return {
      countToday: distinctBatches.size,
      fileCountToday: rows.length,
      lastSubmittedAt: rows[0]?.submitted_at || '',
      latestStatus: rows[0]?.check_status || ''
    };
  },
  updateSubmissionCheck(id, { checkStatus, checkSource = 'rule', checkScore = 0, checkFeedback = '', checkDetail = '', checkedAt = '' }) {
    const ts = checkedAt || formatLocalDateTime(new Date());
    const detailStr = typeof checkDetail === 'string' ? checkDetail : JSON.stringify(checkDetail || {});
    db.prepare(`
      UPDATE submissions
      SET check_status = ?, check_source = ?, check_score = ?, check_feedback = ?, check_detail = ?, checked_at = ?
      WHERE id = ?
    `).run(
      String(checkStatus || 'pending'),
      String(checkSource || 'rule'),
      Number(checkScore) || 0,
      String(checkFeedback || ''),
      detailStr,
      ts,
      Number(id)
    );
    return this.getSubmissionById(id);
  },
  updateSubmissionPlagiarism(id, { plagiarismFlag = '', plagiarismDetail = '' }) {
    const detailStr = typeof plagiarismDetail === 'string' ? plagiarismDetail : JSON.stringify(plagiarismDetail || {});
    db.prepare(`
      UPDATE submissions
      SET plagiarism_flag = ?, plagiarism_detail = ?
      WHERE id = ?
    `).run(String(plagiarismFlag || ''), detailStr, Number(id));
    return this.getSubmissionById(id);
  },
  getSameClassTodaySubmissionsForAntiCopy(className, todayPrefix) {
    const cleanClass = String(className || '').trim();
    const day = String(todayPrefix || formatLocalDateTime(new Date()).slice(0, 10)).slice(0, 10);
    return db.prepare(`
      SELECT
        sub.id,
        sub.student_no,
        CASE WHEN TRIM(sub.student_name) <> '' THEN sub.student_name ELSE COALESCE(st.student_name, '') END AS student_name,
        sub.original_name,
        sub.file_path,
        sub.file_size,
        COALESCE(sub.file_hash, '') AS file_hash,
        COALESCE(sub.device_id, '') AS device_id,
        sub.submitted_at,
        sub.updated_at,
        COALESCE(sub.check_status, 'pending') AS check_status
      FROM submissions sub
      LEFT JOIN students st ON st.class_name = sub.class_name AND st.student_no = sub.student_no
      WHERE sub.class_name = ? AND sub.submitted_at >= ? AND sub.submitted_at <= ?
      ORDER BY sub.id ASC
    `).all(cleanClass, `${day} 00:00:00`, `${day} 23:59:59`);
  },
  saveOrUpdateSubmission({ className, studentNo, studentName, note, originalName, storedName, filePath, fileSize, ipAddress, submittedAt, fileHash = '', deviceId = '', assignmentId = null, assignmentPresetId = null, assignmentTitle = '' }) {
    const ts = submittedAt || formatLocalDateTime(new Date());
    const insertStmt = db.prepare(`
      INSERT INTO submissions (class_name, student_no, student_name, note, original_name, stored_name, file_path, file_size, ip_address, submitted_at, updated_at, file_hash, device_id, assignment_id, assignment_preset_id, assignment_title)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const res = insertStmt.run(
      className,
      studentNo,
      studentName || '',
      note || '',
      originalName,
      storedName,
      filePath,
      fileSize,
      ipAddress || '',
      ts,
      ts,
      String(fileHash || ''),
      String(deviceId || ''),
      assignmentId, assignmentPresetId, String(assignmentTitle || '')
    );
    return { id: res.lastInsertRowid, isUpdate: false, submittedAt: ts };
  },
  deleteSubmission(id) {
    const item = this.getSubmissionById(id);
    if (item && item.file_path && fs.existsSync(item.file_path)) {
      try {
        fs.unlinkSync(item.file_path);
      } catch (e) {
        console.error('删除作业物理文件失败:', e);
      }
    }
    return db.prepare('DELETE FROM submissions WHERE id = ?').run(Number(id));
  },
  deleteSubmissionsBatch({ className = '', dateRange = null, keyword = '' } = {}) {
    let items = this.getSubmissions(className, dateRange);
    const kw = String(keyword || '').trim().toLowerCase();
    if (kw) {
      items = items.filter(item => {
        const noMatch = String(item.student_no).includes(kw);
        const nameMatch = (item.student_name || '').toLowerCase().includes(kw);
        const fileMatch = (item.original_name || '').toLowerCase().includes(kw);
        return noMatch || nameMatch || fileMatch;
      });
    }
    if (items.length === 0) {
      return { deletedCount: 0 };
    }

    for (const item of items) {
      if (item.file_path && fs.existsSync(item.file_path)) {
        try {
          fs.unlinkSync(item.file_path);
        } catch (e) {
          console.error('批量删除作业物理文件失败:', e);
        }
      }
    }

    const delStmt = db.prepare('DELETE FROM submissions WHERE id = ?');
    db.exec('BEGIN');
    try {
      for (const item of items) {
        delStmt.run(item.id);
      }
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }

    return { deletedCount: items.length };
  }
};

module.exports = {
  db,
  storageDir,
  materialsDir,
  submissionsDir,
  referencesDir,
  worksheetsDir,
  DEFAULT_HOMEWORK_CHECK_CONFIG,
  DEFAULT_UPLOAD_GUARD_CONFIG,
  ...dbOperations
};
