const { db } = require('../db');

db.exec(`CREATE TABLE IF NOT EXISTS classroom_stage_review (
  attempt_id INTEGER NOT NULL REFERENCES classroom_attempts(id) ON DELETE CASCADE,
  activity_id TEXT NOT NULL,
  revision TEXT NOT NULL,
  verdict TEXT NOT NULL CHECK (verdict IN ('met', 'retry')),
  PRIMARY KEY (attempt_id, activity_id)
)`);

function readBatch(batchId) {
  const rows = db.prepare(`SELECT r.*, a.student_no FROM classroom_stage_review r
    JOIN classroom_attempts a ON a.id = r.attempt_id WHERE a.batch_id = ?`).all(Number(batchId));
  return new Map(rows.map((r) => [JSON.stringify([r.activity_id, Number(r.student_no)]), r]));
}

function save(attemptId, activityId, revision, verdict) {
  if (verdict === 'reset') {
    db.prepare('DELETE FROM classroom_stage_review WHERE attempt_id = ? AND activity_id = ?').run(attemptId, activityId);
    return;
  }
  db.prepare(`INSERT INTO classroom_stage_review(attempt_id, activity_id, revision, verdict)
    VALUES (?, ?, ?, ?) ON CONFLICT(attempt_id, activity_id) DO UPDATE SET revision = excluded.revision, verdict = excluded.verdict`)
    .run(attemptId, activityId, revision, verdict);
}

module.exports = { readBatch, save };
