'use strict';
const db = require('../../db');
const classroomDb = require('../../classroomDb');
const homeworkChecker = require('../../utils/homeworkChecker');
const sseHub = require('../../utils/sseHub');
const { notifyPetHomeworkStatus } = require('../../utils/petSync');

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

module.exports = {
  studentWorksheetTemplate,
  toPetSyncRecord,
  executeClassroomAttemptCheck,
  extractGrantedHints,
  findActivityAndHint
};
