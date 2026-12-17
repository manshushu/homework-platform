const policy=require('./worksheetPolicy');
const {norm}=require('./evidenceGrading');
const { createHash } = require('node:crypto');

const clean = (v) => (typeof v === 'string' || typeof v === 'number' ? String(v).trim() : '');
const states = ['met', 'retry', 'review', 'incomplete', 'noEvidence', 'notStarted', 'unconfigured'];

function parseLocalDateTimeMs(str) {
  if (!str) return 0;
  const iso = String(str).trim().replace(' ', 'T');
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : 0;
}

function buildCellLabel(item, row, rIdx, cIdx) {
  const rowText = (row || []).find((cell) => cell && cell.type === 'text' && clean(cell.text));
  const headerText = clean(item.headers?.[cIdx]);
  const parts = [];
  if (rowText) parts.push(clean(rowText.text));
  if (headerText) parts.push(headerText);
  return parts.length ? parts.join(' - ') : `第${rIdx + 1}行第${cIdx + 1}列`;
}

function spec(item) {
  if (item.type === 'table') {
    const cells = (item.rows || []).flatMap((row, r) =>
      (row || []).flatMap((c, i) => {
        if (!c || !['input', 'choice'].includes(c.type)) return [];
        const options = c.type === 'choice' ? (c.options || []).map(clean).filter(Boolean) : null;
        const correct = clean(c.correctValue);
        const objective = Boolean(correct && (!options || options.some(v=>norm(v)===norm(correct))));
        return [{
          key: `${r}_${i}`,
          options, letters:c.letters,recordOnly:c.recordOnly,
          correct,
          objective,
          cellLabel: buildCellLabel(item, row, r, i)
        }];
      })
    );
    return cells.length
      ? { item, cells, objective: cells.every((c) => c.objective||c.recordOnly), hasObjective: cells.some((c) => c.objective) }
      : null;
  }
  if (item.type === 'single_choice') {
    const options = new Map(
      (item.options || [])
        .map((o) => [clean(o.value), clean(o.label) || clean(o.value)])
        .filter(([k]) => k)
    );
    const correct = clean(item.correctValue);
    const objective = Boolean(correct && options.size > 1 && [...options.keys()].some(v=>norm(v)===norm(correct)));
    return { item, options, correct, objective, hasObjective: objective };
  }
  return { item, objective: false, hasObjective: false };
}

function examine(s, saved) {
  const a = saved?.answer;
  if (s.cells) {
    let filled = 0;
    const wrongEntries = [];
    for (const c of s.cells) {
      const v = clean(a?.cells?.[c.key]);
      const valid = Boolean(v && (!c.letters||/^[A-D]$/.test(norm(v))) && (!c.options || c.options.some(o=>norm(o)===norm(v))));
      if (valid) {
        filled += 1;
        if (c.objective && norm(v) !== norm(c.correct)) {
          wrongEntries.push({
            wrongKey: `${s.item.id}:${c.key}`,
            label: `${s.item.label}（${c.cellLabel}）`,
            optionValue: v,
            optionLabel: v
          });
        }
      }
    }
    return {
      any: filled > 0,
      full: filled === s.cells.length,
      wrong: wrongEntries.length > 0,
      wrongEntries
    };
  }
  const raw = clean(a?.value ?? a?.text ?? a?.choice);
  const value = s.options ? [...s.options.keys()].find(v=>norm(v)===norm(raw))||raw : raw;
  const valid = Boolean(value && (!s.options?.size || s.options.has(value)));
  const wrong = valid && s.objective && norm(value) !== norm(s.correct);
  const wrongEntries = wrong
    ? [{
        wrongKey: s.item.id,
        label: s.item.label,
        optionValue: value,
        optionLabel: s.options.get(value) || value
      }]
    : [];
  return { any: valid, full: valid, wrong, value, wrongEntries };
}

function resolveAiStageVerdict(checks, answers, attempt) {
  if (!['ai','rule','teacher'].includes(attempt?.checkSource) || !Array.isArray(attempt?.checkDetail?.itemReviews)) {
    return '';
  }

  const checkedVersions = attempt.checkDetail?.checkedAnswerVersions;
  if (checkedVersions && typeof checkedVersions === 'object') {
    for (const s of checks) {
      const savedAns = answers?.get(s.item.id);
      if (!savedAns || Number(checkedVersions[s.item.id]) !== Number(savedAns.version)) {
        return '';
      }
    }
  } else if (attempt.checkedAt) {
    const checkedMs = parseLocalDateTimeMs(attempt.checkedAt);
    if (!checkedMs) return '';
    for (const s of checks) {
      const savedAns = answers?.get(s.item.id);
      if (parseLocalDateTimeMs(savedAns?.updatedAt) > checkedMs) {
        return '';
      }
    }
  } else {
    return '';
  }

  const reviewMap = new Map(
    attempt.checkDetail.itemReviews
      .filter((r) => r && r.itemId)
      .map((r) => [String(r.itemId), r])
  );

  const openChecks = checks.filter((s) => !s.objective);
  for (const s of openChecks) {
    const rev = reviewMap.get(String(s.item.id));
    if (!rev || !['correct','wrong','partial'].includes(rev.verdict)) return '';
  }

  return openChecks.every((s) => reviewMap.get(String(s.item.id))?.verdict === 'correct') ? 'met' : 'retry';
}

function buildStageAttainment(
  activities,
  studentNos,
  answersByNo,
  eventsByNo,
  attemptByNo,
  reviews = new Map(),
  nameByNo = new Map()
) {
  return activities.map((act, idx) => {
    const required = (act.items || []).filter(i=>i.required!==false).map(policy.prepare).map(spec).filter(Boolean);
    const checks=required.filter(s=>s.item.type!=='single_choice'||s.objective);
    const completed=[];

    const unkeyedChoiceCount = required.filter((s) => s.item.type === 'single_choice' && !s.objective).length;
    const buckets = Object.fromEntries(states.map((s) => [s, []]));
    const missed = new Map();
    const wrong = new Map();
    const reviewers = [];

    for (const no of studentNos) {
      const answers = answersByNo.get(no);
      const attempt = attemptByNo.get(no);
      const observed = checks.map((s) => examine(s, answers?.get(s.item.id)));
      const allObserved=required.map(s=>examine(s,answers?.get(s.item.id)));
      if(allObserved.length&&allObserved.every(r=>r.full))completed.push(no);
      const touched = allObserved.some((r) => r.any)
        || (eventsByNo.get(no) || []).some((e) => e.activityId === act.id && !['step_unlocked', 'hint_requested'].includes(e.eventType))
        || attempt?.currentActivity === act.id;

      if (!touched) {
        buckets.notStarted.push(no);
        continue;
      }
      if (!checks.length) {
        buckets.unconfigured.push(no);
        continue;
      }

      for (const [i, e] of observed.entries()) {
        if (!e.full) missed.set(i, (missed.get(i) || 0) + 1);
        for (const entry of (e.wrongEntries || [])) {
          if (!wrong.has(entry.wrongKey)) {
            wrong.set(entry.wrongKey, { label: entry.label, options: new Map() });
          }
          const totals = wrong.get(entry.wrongKey).options;
          totals.set(entry.optionLabel, (totals.get(entry.optionLabel) || 0) + 1);
        }
      }

      if (!observed.some((r) => r.any)) {
        buckets.noEvidence.push(no);
      } else if (!observed.every((r) => r.full)) {
        buckets.incomplete.push(no);
      } else if (observed.some((r) => r.wrong)) {
        buckets.retry.push(no);
      } else if (checks.some((s) => !s.objective)) {
        const revision = createHash('sha256')
          .update(JSON.stringify(checks.map((s) => [
            s.item,
            answers?.get(s.item.id)?.version,
            answers?.get(s.item.id)?.answer
          ])))
          .digest('hex');
        const saved = reviews.get(JSON.stringify([act.id, no]));
        const manualVerdict = saved?.revision === revision ? saved.verdict : '';
        const live = attempt?.status==='submitted' ? '' : require('./stageLive').read(attempt?.id,act,answers);
        const aiVerdict = resolveAiStageVerdict(checks, answers, attempt) || live;
        const verdict = manualVerdict || aiVerdict || '';
        const source = manualVerdict ? 'teacher' : (aiVerdict ? 'ai' : '');
        const studentName = attempt?.studentName || nameByNo.get(no) || `${String(no).padStart(2, '0')}号`;
        reviewers.push({
          studentNo: no,
          studentName,
          revision,
          verdict,
          source,
          manualVerdict,
          aiVerdict
        });
        buckets[verdict || 'review'].push(no);
      } else {
        buckets.met.push(no);
      }
    }

    const counts = Object.fromEntries(states.map((s) => [s, buckets[s].length]));
    const judged = counts.met + counts.retry;
    const dominantWrong = [...wrong.values()]
      .map((entry) => {
        const sortedOpts = [...entry.options.entries()].sort((a, b) => b[1] - a[1]);
        return {
          label: entry.label,
          count: [...entry.options.values()].reduce((a, b) => a + b, 0),
          topOption: sortedOpts[0]?.[0] || ''
        };
      })
      .sort((a, b) => b.count - a.count)[0] || null;
    const missing = [...missed].sort((a, b) => b[1] - a[1])[0];
    const aiJudgedCount = reviewers.filter((r) => r.source === 'ai').length;
    const teacherJudgedCount = reviewers.filter((r) => r.source === 'teacher').length;
    const pendingReviewCount = reviewers.filter((r) => !r.verdict).length;

    return {
      id: act.id,
      order: act.order || idx + 1,
      title: act.title,
      total: studentNos.length,
      counts, completedCount:completed.length,
      evidenceCount: checks.length,
      unkeyedChoiceCount,
      objectiveCount: checks.filter((s) => s.objective).length,
      reviewers,
      judged,
      aiJudgedCount,
      teacherJudgedCount,
      pendingReviewCount,
      rate: judged ? Math.round((100 * counts.met) / judged) : null,
      dominantWrong,
      missing: missing ? { label: checks[missing[0]].item.label, count: missing[1] } : null,
      filters: [{id:`attain_${idx}_completed`,status:"completed",studentNos:completed}].concat(states.map((k) => ({ id: `attain_${idx}_${k}`, status: k, studentNos: buckets[k] })))
    };
  });
}

module.exports = { buildStageAttainment, spec, examine };
