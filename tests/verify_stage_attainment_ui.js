const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

const hooks = new Map();
const filter = { dataset: { crAttainment: 'attain_0_retry' }, addEventListener: (k, fn) => hooks.set('filter', fn) };
const mark = { dataset: { activity: 's1', student: '2', revision: 'rev', crStageReview: 'met' }, addEventListener: (k, fn) => hooks.set('mark', fn) };
const detail = { dataset: { crStudent: '2' }, addEventListener: (k, fn) => hooks.set('detail', fn) };
const mount = {
  querySelectorAll(q) {
    return {
      '[data-cr-attainment]': [filter],
      '[data-cr-stage-review]': [mark],
      '[data-cr-student]': [detail]
    }[q] || [];
  },
  querySelector() { return null; },
  innerHTML: ''
};
const doc = {
  addEventListener() {},
  activeElement: null,
  getElementById(id) { return id === 'crSnapshotRoot' ? mount : null; },
  querySelectorAll() { return []; }
};
const calls = [];
const ctx = {
  window: {},
  document: doc,
  FormData,
  fetch: async (p, o) => {
    calls.push([p, o]);
    return { json: async () => ({ success: true }) };
  },
  alert(s) { throw Error(s); }
};

const src = fs.readFileSync(path.join(__dirname, '../public/js/teacher-classroom.js'), 'utf8');
const marker = '  window.TeacherClassroom = {';
assert.ok(src.includes(marker));
vm.runInNewContext(src.replace(marker, '  globalThis.unit={state, renderSnapshot, filteredStudents};\n' + marker), ctx);

const u = ctx.unit;
u.state.currentBatchId = 11;
const students = [
  { studentNo: 1, studentName: '张三', status: 'in_progress' },
  { studentNo: 2, studentName: '李四', status: 'in_progress' }
];
const stats = {
  rate: 50,
  id: 's1',
  title: '<实验>',
  order: 1,
  judged: 2,
  total: 2,
  aiJudgedCount: 1,
  teacherJudgedCount: 0,
  pendingReviewCount: 0,
  evidenceCount: 1,
  reviewers: [{ studentNo: 2, studentName: '李四', revision: 'rev', verdict: 'met', source: 'ai' }],
  filters: [{ id: 'attain_0_retry', status: 'retry', studentNos: [2] }]
};

u.state.snapshot = {
  overview: { totalStudents: 2, stepProgress: [{ order: 1, title: '<实验>', reachedCount: 2 }] },
  template: { activities: [] },
  stumblingBlocks: [
    { id: 'choice_err_q1', title: '易错题：测试', reachedCount: 2, hitCount: 1, summary: '1人选错' },
    { id: 'pending_record', title: '已做实验但当前步骤未写完', reachedCount: 2, hitCount: 1, summary: '1人未写完' },
    { id: 'hint_usage', title: '提示使用情况', reachedCount: 2, hitCount: 0, summary: '0人' }
  ],
  students,
  stageAttainment: [stats]
};

u.renderSnapshot();
assert.match(mount.innerHTML, /环节达成与卡点/);
assert.match(mount.innerHTML, /&lt;实验&gt;/);
assert.match(mount.innerHTML, /50%/);
assert.match(mount.innerHTML, /<table class="cr-attain-table">/);
assert.match(mount.innerHTML, /已判人数/);
assert.match(mount.innerHTML, /2 \/ 2/);
assert.match(mount.innerHTML, /达成率含 AI 初判/);
assert.match(mount.innerHTML, /crAttainDetail-0" hidden/);
assert.match(mount.innerHTML, /aria-expanded="false" aria-label="第 1 环节详情"/);
u.state.attainmentDetailOpen.add('s1');
u.renderSnapshot();
assert.doesNotMatch(mount.innerHTML, /crAttainDetail-0" hidden/);
assert.match(mount.innerHTML, /aria-expanded="true" aria-label="第 1 环节详情"/);
assert.match(mount.innerHTML, /教师核对开放题/);
assert.match(mount.innerHTML, /李四/);
assert.match(mount.innerHTML, /AI初判：已达成/);
assert.match(mount.innerHTML, /cr-process-strip/);
assert.doesNotMatch(mount.innerHTML, /cr-step-strip/);
assert.doesNotMatch(mount.innerHTML, /choice_err_q1/);
assert.equal(typeof hooks.get('detail'), 'function');

hooks.get('filter')();
assert.equal(u.filteredStudents().length, 1);
assert.equal(u.filteredStudents()[0].studentNo, 2);

u.state.snapshot.stageAttainment = [{ ...stats, rate: null, judged: 0, unkeyedChoiceCount: 1, reviewers: [] }];
u.renderSnapshot();
assert.match(mount.innerHTML, /只记录 · 1 题/);
assert.match(mount.innerHTML, /其他评价题仍正常计算/);
assert.doesNotMatch(mount.innerHTML, /50%/);
u.state.snapshot.stageAttainment = [stats];
u.renderSnapshot();

u.state.boardFullscreen = true;
u.renderSnapshot();
assert.match(mount.innerHTML, /cr-board-fullscreen[\s\S]*cr-attain-table/);
assert.doesNotMatch(mount.innerHTML, /cr-process-strip/);
u.state.boardFullscreen = false;

(async () => {
  await hooks.get('mark')();
  assert.equal(calls[0][0], '/api/classroom/batches/11/stage-review');
  assert.deepEqual(JSON.parse(calls[0][1].body), { activityId: 's1', studentNo: 2, revision: 'rev', verdict: 'met' });
  console.log('PASS: teacher panel HTML, AI source tag, process strip, fullscreen rates, click-to-filter, detail binding and review request');
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
