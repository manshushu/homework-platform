const db = require('../db');
const classroomDb = require('../classroomDb');
const { buildStageAttainment } = require('./stageAttainment');
const stageReviewStore = require('./stageReviewStore');

const OFFLINE_THRESHOLD_MS = 20 * 1000;
const IDLE_THRESHOLD_MS = 180 * 1000;

function parseLocalDateTimeMs(str) {
  if (!str) return 0;
  const iso = String(str).trim().replace(' ', 'T');
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : 0;
}

function summarizeEventText(ev) {
  if (!ev) return '';
  const p = ev.payload || {};
  switch (ev.eventType) {
    case 'enter_activity':
      return `进入 ${p.activityTitle || ev.activityId || '活动'}`;
    case 'step_unlocked':
      return `解锁第 ${p.step || ''} 步：${p.activityTitle || ev.activityId || ''}`;
    case 'ambig_case_selected':
      return `切换歧义案例：${p.text || ''}`;
    case 'ambig_cut_changed':
      return p.summary || `调整切分：${(p.words || []).join(' / ')}`;
    case 'ambig_compare_toggled':
      return p.shown ? `查看「${p.sentence || ''}」两种参考切法` : '收起参考切法';
    case 'sentence_selected':
    case 'custom_sentence_run':
      return p.summary || `测试句子「${p.sentence || ''}」`;
    case 'mode_changed':
      return p.summary || `切换为 ${p.mode || ''}`;
    case 'step_moved':
      return `逐步观察（${p.mode === 'BMM' ? '逆向' : '正向'} 第 ${p.stepIndex || 1}/${p.totalSteps || '?'} 步）`;
    case 'run_completed':
      return p.summary || `完成运行：${Array.isArray(p.tokens) ? p.tokens.join(' / ') : ''}`;
    case 'demo_viewed':
      return `自动慢放演示（${p.mode === 'BMM' ? '逆向' : '正向'}）`;
    case 'dict_word_added':
      return `向词典加入新词「${p.word || ''}」`;
    case 'dict_word_removed':
      return `从词典删去「${p.word || ''}」`;
    case 'bpe_case_selected':
      return `选择 Token 短句「${p.label || ''}」`;
    case 'bpe_stage_changed':
      return p.summary || `拖动 Token 到第 ${p.stage || 0} 轮`;
    case 'reset':
      return '重置当前实验';
    case 'hint_requested':
      return p.granted === false ? '请求提示' : '查看本步提示';
    case 'reference_selected':
      return `选用结果卡 ${ev.runId || p.runId || ''}`;
    case 'answer_saved': {
      const snap = p.answerSnapshot;
      if (snap && typeof snap === 'object') {
        if (snap.cells && typeof snap.cells === 'object') {
          const filled = Object.values(snap.cells).filter((v) => String(v || '').trim().length > 0).length;
          return `保存表格作答（已填 ${filled} 格）`;
        }
        const v = String(snap.value ?? snap.text ?? snap.choice ?? '').trim();
        if (v) {
          const shortVal = v.length > 36 ? `${v.slice(0, 36)}…` : v;
          return `保存作答：${shortVal}`;
        }
      }
      return `保存作答（${ev.itemId || ''}）`;
    }
    case 'worksheet_submitted':
      return '提交学习单';
    default:
      return p.summary ? String(p.summary) : ev.eventType;
  }
}

function formatAnswerText(ans) {
  if (!ans || !ans.answer) return '';
  if (ans.answer.cells && typeof ans.answer.cells === 'object') {
    const filled = Object.values(ans.answer.cells).filter((v) => String(v || '').trim().length > 0);
    return filled.length > 0 ? `已填 ${filled.length} 格` : '';
  }
  const val = ans.answer.value ?? ans.answer.text ?? ans.answer.choice ?? '';
  return String(val || '').trim();
}

function buildBatchSnapshot(batchId) {
  const batch = classroomDb.getBatchById(batchId);
  if (!batch) return null;

  const template = classroomDb.getTemplate(batch.templateId, batch.templateVersion);
  const activities = template?.config?.activities || [];
  const activityTitleMap = new Map(activities.map((a) => [a.id, a.title]));

  const allItems = [];
  for (const act of activities) {
    for (const item of (act.items || [])) {
      allItems.push({ ...item, activityId: act.id, activityOrder: act.order, activityTitle: act.title });
    }
  }

  const rosterRows = db.getClassStudents(batch.className);
  const studentNos = db.getClassStudentNos(batch.className);
  const nameByNo = new Map(rosterRows.map((r) => [Number(r.student_no), r.student_name]));

  const attempts = classroomDb.getBatchAttempts(batch.id);
  const events = classroomDb.getBatchEvents(batch.id);
  const answers = classroomDb.getBatchAnswers(batch.id);

  const attemptByNo = new Map(attempts.map((a) => [a.studentNo, a]));
  const eventsByNo = new Map();
  for (const ev of events) {
    if (!eventsByNo.has(ev.studentNo)) eventsByNo.set(ev.studentNo, []);
    eventsByNo.get(ev.studentNo).push(ev);
  }
  const answersByNo = new Map();
  for (const ans of answers) {
    if (!answersByNo.has(ans.studentNo)) answersByNo.set(ans.studentNo, new Map());
    answersByNo.get(ans.studentNo).set(ans.itemId, ans);
  }

  const allNos = Array.from(new Set([
    ...studentNos,
    ...attempts.map((a) => a.studentNo)
  ])).sort((a, b) => a - b);

  const nowMs = Date.now();

  let notEnteredCount = 0;
  let inProgressCount = 0;
  let submittedCount = 0;
  let offlineCount = 0;
  let idleCount = 0;

  const stepProgress = activities.map((act) => ({
    activityId: act.id,
    order: act.order,
    title: act.title,
    reachedCount: 0
  }));

  // Dynamic stumbling block trackers
  const choiceStats = new Map();
  for (const item of allItems) {
    if (item.type === 'single_choice' && item.correctValue) {
      choiceStats.set(item.id, {
        item,
        answeredNos: new Set(),
        wrongNos: new Set(),
        wrongOptionCounts: new Map()
      });
    }
  }
  const unlockedNotFilledNos = new Set();
  const hintUsedNos = new Set();

  const students = allNos.map((no) => {
    const attempt = attemptByNo.get(no) || null;
    const stuEvents = eventsByNo.get(no) || [];
    const stuAnsMap = answersByNo.get(no) || new Map();
    const studentName = attempt?.studentName || nameByNo.get(no) || `${String(no).padStart(2, '0')}号`;

    if (!attempt) {
      notEnteredCount += 1;
      return {
        studentNo: no,
        studentName,
        status: 'not_entered',
        unlockedStep: 0,
        isOffline: false,
        isIdle: false,
        isDelayed: false,
        idleSeconds: 0,
        offlineSeconds: 0,
        currentActivity: '',
        currentActivityTitle: '尚未进入',
        lastActionText: '未进入课堂',
        lastSeenAt: '',
        lastHeartbeatAt: '',
        latestRunSummary: '',
        answeredCount: 0,
        totalItems: allItems.length,
        interactionCount: 0,
        hintCount: 0,
        checkStatus: 'pending',
        checkSource: '',
        checkScore: 0,
        checkFeedback: '',
        checkedAt: '',
        flags: []
      };
    }

    const lastSeenMs = parseLocalDateTimeMs(attempt.lastSeenAt);
    const lastHeartbeatMs = parseLocalDateTimeMs(attempt.lastHeartbeatAt || attempt.lastSeenAt);
    const offlineGapMs = lastHeartbeatMs > 0 ? Math.max(0, nowMs - lastHeartbeatMs) : 0;
    const idleGapMs = lastSeenMs > 0 ? Math.max(0, nowMs - lastSeenMs) : 0;

    const isOffline = attempt.status !== 'submitted'
      && ((lastHeartbeatMs > 0 && offlineGapMs > OFFLINE_THRESHOLD_MS) || (Number(attempt.pendingEventsCount) || 0) > 0);
    const isIdle = attempt.status !== 'submitted'
      && !isOffline
      && lastSeenMs > 0
      && idleGapMs > IDLE_THRESHOLD_MS;

    if (attempt.status === 'submitted') submittedCount += 1;
    else {
      inProgressCount += 1;
      if (isOffline) offlineCount += 1;
      else if (isIdle) idleCount += 1;
    }

    const effectiveStep = batch.control.unlockAllSteps
      ? Math.max(attempt.unlockedStep, activities.length)
      : attempt.unlockedStep;

    for (const sp of stepProgress) {
      if (effectiveStep >= sp.order || stuEvents.some((e) => e.activityId === sp.activityId)) {
        sp.reachedCount += 1;
      }
    }

    const interactionEvents = stuEvents.filter((e) =>
      !['enter_activity', 'step_unlocked', 'answer_saved', 'hint_requested', 'worksheet_submitted'].includes(e.eventType)
    );
    const hints = stuEvents.filter((e) => e.eventType === 'hint_requested' && e.payload?.granted !== false);
    if (hints.length > 0) hintUsedNos.add(no);

    const lastEv = stuEvents[stuEvents.length - 1] || null;
    const lastInteraction = interactionEvents[interactionEvents.length - 1] || null;

    let answeredCount = 0;
    let wrongCount = 0;
    for (const item of allItems) {
      const ans = stuAnsMap.get(item.id);
      const val = formatAnswerText(ans);
      if (val.length > 0) {
        answeredCount += 1;
        const stat = choiceStats.get(item.id);
        if (stat) {
          stat.answeredNos.add(no);
          if (val !== item.correctValue) {
            stat.wrongNos.add(no);
            stat.wrongOptionCounts.set(val, (stat.wrongOptionCounts.get(val) || 0) + 1);
            wrongCount += 1;
          }
        }
      }
    }

    // Check if current unlocked activity has unanswered required items
    const curAct = activities[Math.min(activities.length - 1, Math.max(0, attempt.unlockedStep - 1))];
    if (curAct && attempt.status !== 'submitted') {
      const missingInCurrent = (curAct.items || []).some((it) => it.required !== false && formatAnswerText(stuAnsMap.get(it.id)).length === 0);
      if (missingInCurrent && interactionEvents.length > 0) {
        unlockedNotFilledNos.add(no);
      }
    }

    const flags = [];
    if (wrongCount > 0) flags.push('has_wrong_choice');
    if (unlockedNotFilledNos.has(no)) flags.push('pending_record');
    if (hints.length > 0) flags.push('hint_used');
    if (isOffline) flags.push('offline');
    else if (isIdle) flags.push('idle');

    return {
      studentNo: no,
      studentName,
      status: attempt.status,
      unlockedStep: attempt.unlockedStep,
      isOffline,
      isIdle,
      isDelayed: isOffline,
      idleSeconds: Math.floor(idleGapMs / 1000),
      offlineSeconds: Math.floor(offlineGapMs / 1000),
      currentActivity: attempt.currentActivity || curAct?.id || '',
      currentActivityTitle: activityTitleMap.get(attempt.currentActivity) || curAct?.title || '第 1 步',
      lastActionText: lastEv ? summarizeEventText(lastEv) : '已进入学习单',
      lastSeenAt: attempt.lastSeenAt,
      lastHeartbeatAt: attempt.lastHeartbeatAt || attempt.lastSeenAt,
      submittedAt: attempt.submittedAt || '',
      latestRunSummary: lastInteraction ? summarizeEventText(lastInteraction) : '',
      answeredCount,
      totalItems: allItems.length,
      interactionCount: interactionEvents.length,
      hintCount: hints.length,
      wrongCount,
      checkStatus: attempt.checkStatus || 'pending',
      checkSource: attempt.checkSource || '',
      checkScore: Number(attempt.checkScore) || 0,
      checkFeedback: attempt.checkFeedback || '',
      checkedAt: attempt.checkedAt || '',
      flags
    };
  });

  const blocks = [];

  for (const [, stat] of choiceStats.entries()) {
    const answeredCount = stat.answeredNos.size;
    const wrongCount = stat.wrongNos.size;
    let topWrongOpt = '';
    let topWrongTimes = 0;
    for (const [opt, cnt] of stat.wrongOptionCounts.entries()) {
      if (cnt > topWrongTimes) {
        topWrongTimes = cnt;
        topWrongOpt = opt;
      }
    }
    blocks.push({
      id: `choice_err_${stat.item.id}`,
      title: `易错题：${stat.item.label.slice(0, 24)}${stat.item.label.length > 24 ? '…' : ''}`,
      reachedCount: answeredCount,
      hitCount: wrongCount,
      summary: answeredCount > 0
        ? `已作答 ${answeredCount} 人中，${wrongCount} 人选错${topWrongOpt ? `（误选「${topWrongOpt}」最多，共 ${topWrongTimes} 人）` : ''}`
        : '尚无学生作答此题',
      studentNos: Array.from(stat.wrongNos).sort((a, b) => a - b),
      suggestedAction: wrongCount > 0 ? `参考答案应为「${stat.item.correctValue}」，点击可筛选答错同学进行讲评` : ''
    });
  }

  blocks.push({
    id: 'pending_record',
    title: '已做实验但当前步骤未写完',
    reachedCount: attempts.length,
    hitCount: unlockedNotFilledNos.size,
    summary: attempts.length > 0
      ? `已进入的 ${attempts.length} 人中，${unlockedNotFilledNos.size} 人已操作实验但本步记录未填完`
      : '暂无学生进入',
    studentNos: Array.from(unlockedNotFilledNos).sort((a, b) => a - b),
    suggestedAction: ''
  });

  blocks.push({
    id: 'hint_usage',
    title: '提示使用情况',
    reachedCount: attempts.length,
    hitCount: hintUsedNos.size,
    summary: attempts.length > 0
      ? `已进入的 ${attempts.length} 人中，${hintUsedNos.size} 人展开查看过提示`
      : '暂无提示请求',
    studentNos: Array.from(hintUsedNos).sort((a, b) => a - b),
    suggestedAction: ''
  });

  // Sort blocks so items with errors appear first
  blocks.sort((a, b) => (b.hitCount - a.hitCount));

  return {
    batch,
    template: template ? {
      id: template.id,
      version: template.version,
      title: template.title,
      coreQuestion: template.config?.coreQuestion || '',
      activities: activities.map((a) => ({ id: a.id, order: a.order, title: a.title }))
    } : null,
    overview: {
      totalStudents: allNos.length,
      notEnteredCount,
      inProgressCount,
      submittedCount,
      offlineCount,
      idleCount,
      delayedCount: offlineCount,
      stepProgress
    },
    stageAttainment: buildStageAttainment(
      activities,
      allNos,
      answersByNo,
      eventsByNo,
      attemptByNo,
      stageReviewStore.readBatch(batch.id),
      nameByNo
    ),
    stumblingBlocks: blocks,
    students,
    generatedAt: new Date().toISOString()
  };
}

function buildAttemptDetail(batchId, studentNo) {
  const batch = classroomDb.getBatchById(batchId);
  if (!batch) return null;

  const template = classroomDb.getTemplate(batch.templateId, batch.templateVersion);
  const activities = template?.config?.activities || [];
  const activityTitleMap = new Map(activities.map((a) => [a.id, a.title]));
  const itemMetaMap = new Map();
  for (const act of activities) {
    for (const item of (act.items || [])) {
      itemMetaMap.set(item.id, { ...item, activityId: act.id, activityTitle: act.title });
    }
  }

  const rosterStudent = db.getStudent(batch.className, studentNo);
  const attempt = classroomDb.getAttempt(batch.id, studentNo);
  const studentName = attempt?.studentName || rosterStudent?.student_name || `${String(studentNo).padStart(2, '0')}号`;

  const templateActivities = activities.map((act) => ({
    id: act.id,
    order: act.order,
    title: act.title,
    question: act.question || '',
    items: (act.items || []).map((it) => ({
      id: it.id,
      type: it.type || 'short_text',
      label: it.label || '',
      options: it.options || [],
      correctValue: it.correctValue || '',
      headers: it.headers || null,
      rows: it.rows || null
    }))
  }));

  const templatePayload = template ? {
    id: template.id,
    version: template.version,
    title: template.title,
    updatedAt: template.updatedAt || '',
    config: template.config || {},
    htmlFiles: template.htmlFiles || []
  } : null;

  if (!attempt) {
    return {
      batch,
      template: templatePayload,
      templateActivities,
      student: {
        studentNo: Number(studentNo),
        studentName,
        status: 'not_entered',
        unlockedStep: 0
      },
      runs: [],
      answers: [],
      timeline: []
    };
  }

  const events = classroomDb.getAttemptEvents(attempt.id);
  const runs = classroomDb.getAttemptRuns(attempt.id);
  const runMap = new Map(runs.map((r) => [r.runId, r]));
  const itemReviews = Array.isArray(attempt.checkDetail?.itemReviews) ? attempt.checkDetail.itemReviews : [];
  const reviewMap = new Map(itemReviews.map((r) => [r.itemId, r]));
  const versions=attempt.checkDetail?.checkedAnswerVersions;

  const answers = classroomDb.getAttemptAnswers(attempt.id).map((a) => {
    const meta = itemMetaMap.get(a.itemId);
    const val = formatAnswerText(a);
    const isCorrect = meta?.type==='single_choice' && meta.correctValue ? require('./evidenceGrading').norm(val) === require('./evidenceGrading').norm(meta.correctValue) : null;
    return {
      ...a,
      itemType: meta?.type || 'short_text',
      itemLabel: meta?.label || a.itemId,
      activityTitle: activityTitleMap.get(a.activityId) || a.activityId,
      correctValue: meta?.correctValue || '',
      isCorrect,
      aiReview: versions && Number(versions[a.itemId])!==Number(a.version) ? null : reviewMap.get(a.itemId) || null,
      tableHeaders: meta?.headers || null,
      tableRows: meta?.rows || null,
      referencedRun: a.referencedRunId ? (runMap.get(a.referencedRunId) || null) : null
    };
  });

  let firstTsMs = 0;
  let prevTsMs = 0;
  const timeline = events.map((ev, idx) => {
    const curMs = parseLocalDateTimeMs(ev.serverTs || ev.clientTs);
    if (idx === 0 && curMs > 0) firstTsMs = curMs;
    const gapSec = (idx > 0 && curMs > 0 && prevTsMs > 0) ? Math.max(0, Math.round((curMs - prevTsMs) / 1000)) : 0;
    const elapsedSec = (curMs > 0 && firstTsMs > 0) ? Math.max(0, Math.round((curMs - firstTsMs) / 1000)) : 0;
    if (curMs > 0) prevTsMs = curMs;
    return {
      id: ev.id,
      seq: ev.seq,
      eventType: ev.eventType,
      activityId: ev.activityId,
      activityTitle: activityTitleMap.get(ev.activityId) || ev.activityId,
      itemId: ev.itemId,
      runId: ev.runId,
      summary: summarizeEventText(ev),
      payload: ev.payload,
      clientTs: ev.clientTs,
      serverTs: ev.serverTs,
      gapSec,
      elapsedSec
    };
  });

  return {
    batch,
    template: templatePayload,
    templateActivities,
    student: {
      studentNo: attempt.studentNo,
      studentName,
      status: attempt.status,
      unlockedStep: attempt.unlockedStep,
      currentActivity: attempt.currentActivity,
      currentActivityTitle: activityTitleMap.get(attempt.currentActivity) || attempt.currentActivity,
      startedAt: attempt.startedAt,
      lastSeenAt: attempt.lastSeenAt,
      lastHeartbeatAt: attempt.lastHeartbeatAt || attempt.lastSeenAt,
      submittedAt: attempt.submittedAt,
      submittedSnapshot: attempt.submittedSnapshot,
      checkStatus: attempt.checkStatus || 'pending',
      checkSource: attempt.checkSource || '',
      checkScore: Number(attempt.checkScore) || 0,
      checkFeedback: attempt.checkFeedback || '',
      checkDetail: attempt.checkDetail || null,
      checkedAt: attempt.checkedAt || ''
    },
    runs,
    answers,
    timeline
  };
}

module.exports = {
  buildBatchSnapshot,
  buildAttemptDetail
};
