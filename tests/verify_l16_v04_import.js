'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawn } = require('node:child_process');
const { parseDocxWorksheet } = require('../server/utils/docxWorksheetParser');
const { planLessonBinding } = require('../server/utils/worksheetHtmlBinding');

const L16_DIR = process.env.L16_SOURCE || '';
const requiredFiles = ['语音合成_学习单_v04.docx', '语音合成_学习单_参考答案_v04.docx', '语音合成_学生网页_v04.html'];
if (!L16_DIR || !requiredFiles.every((name) => fs.existsSync(path.join(L16_DIR, name)))) {
  console.log('SKIP: set L16_SOURCE with v04 fixtures to run L16 v04 import test');
  process.exit(0);
}
const docxBuf = fs.readFileSync(path.join(L16_DIR, '语音合成_学习单_v04.docx'));
const ansDocxBuf = fs.readFileSync(path.join(L16_DIR, '语音合成_学习单_参考答案_v04.docx'));
const htmlStr = fs.readFileSync(path.join(L16_DIR, '语音合成_学生网页_v04.html'), 'utf8');

function assertV04Config(cfg, attachments, warnings) {
  assert.equal(warnings.length, 0, 'expected 0 binding warnings, got: ' + JSON.stringify(warnings));
  assert.equal(cfg.activities.length, 4, 'expected exactly 4 activities');
  assert.deepEqual(
    cfg.activities.map((a) => a.iframeQuery),
    ['?activity=1&embed=1', '?activity=2&embed=1', '?activity=3&embed=1', '?activity=4&embed=1']
  );
  if (attachments) {
    assert.deepEqual(attachments.map((a) => a.page), [1, 2, 3, 4]);
  }

  // Activity 1
  const a1 = cfg.activities[0];
  assert(a1.title.startsWith('活动一'));
  assert(a1.question.includes('听差异'));
  assert.equal(a1.items.length, 3);
  assert.equal(a1.items[0].type, 'table');
  assert.equal(a1.items[0].rows.length, 3);
  for (const row of a1.items[0].rows) {
    assert.equal(row[0].type, 'text');
    assert.equal(row[1].type, 'choice');
    assert(!row[1].multi);
    assert.equal(row[2].type, 'choice');
    assert.equal(row[2].multi, true);
  }
  assert.equal(a1.items[1].type, 'short_text');
  assert.equal(a1.items[2].type, 'single_choice');
  assert.equal(a1.items[2].options.length, 3);

  // Activity 2
  const a2 = cfg.activities[1];
  assert(a2.title.startsWith('活动二'));
  assert(a2.question.includes('换片段与平滑'));
  assert(a2.hint.includes('边界提示：'));
  assert.equal(a2.items.length, 2);
  assert.equal(a2.items[0].type, 'table');
  assert.equal(a2.items[0].rows[0][0].type, 'input');
  assert.equal(a2.items[0].rows[0][1].type, 'choice');
  assert.equal(a2.items[0].rows[0][2].type, 'choice');
  assert.equal(a2.items[0].rows[0][3].type, 'choice');
  assert.equal(a2.items[1].type, 'single_choice');
  assert.equal(a2.items[1].options.length, 2);

  // Activity 3
  const a3 = cfg.activities[2];
  assert(a3.title.startsWith('活动三'));
  assert(a3.question.includes('试参数'));
  assert(a3.hint.includes('边界提示：'));
  assert.equal(a3.items.length, 2);
  assert.equal(a3.items[0].type, 'table');
  assert.equal(a3.items[1].type, 'table');
  assert.equal(a3.items[1].label, '两种语音合成方法对比（每格圈一项）：');
  for (const row of a3.items[0].rows) {
    assert.equal(row[0].type, 'text');
    assert.equal(row[1].type, 'choice');
    assert.equal(row[2].type, 'choice');
  }
  for (const row of a3.items[1].rows) {
    assert.equal(row[0].type, 'text');
    assert.equal(row[1].type, 'choice');
    assert.equal(row[2].type, 'choice');
  }

  // Activity 4
  const a4 = cfg.activities[3];
  assert(a4.title.startsWith('活动四'));
  assert(a4.question.includes('选方案'));
  assert(a4.hint.includes('边界提示：'));
  assert.equal(a4.items.length, 3);
  assert.equal(a4.items[0].type, 'table');
  assert.equal(a4.items[0].headers.length, 4);
  assert.equal(a4.items[0].rows[0][1].type, 'choice');
  assert.equal(a4.items[0].rows[0][3].type, 'choice');
  assert.equal(a4.items[1].type, 'table');
  assert.equal(a4.items[1].headers.length, 5);
  assert.equal(a4.items[1].rows[0][0].type, 'choice');
  assert.equal(a4.items[1].rows[0][1].type, 'choice');
  assert.equal(a4.items[1].rows[0][2].type, 'input');
  assert.equal(a4.items[1].rows[0][3].type, 'choice');
  assert.equal(a4.items[1].rows[0][4].type, 'input');
  assert.equal(a4.items[2].type, 'short_text');
}

// 1. Direct unit check on student v04
const parsed = parseDocxWorksheet(docxBuf, { id: 'l16_v04', hasHtml: true });
const bound = planLessonBinding(parsed.activities, htmlStr);
assertV04Config({ ...parsed, activities: bound.activities }, bound.attachments, bound.warnings);

// 2. Direct unit check on reference answer v04 (answer extraction & 4 activities)
const ansParsed = parseDocxWorksheet(ansDocxBuf, { id: 'l16_v04_ans', hasHtml: true });
assert.equal(ansParsed.activities.length, 4);
const ansChoices = ansParsed.activities.flatMap((a) => a.items).filter((i) => i.type === 'single_choice');
assert.deepEqual(ansChoices.map((c) => c.correctValue), ['B', 'A']);

// 3. Live multipart /api/classroom/templates/from-files check using temp STORAGE_DIR
const net = require('node:net');
const { once } = require('node:events');
let base = '';
const root = path.join(__dirname, '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hw-l16-v04-'));
let cp;
let err = '';

async function getFreePort() {
  const s = net.createServer().listen(0, '127.0.0.1');
  await once(s, 'listening');
  const p = s.address().port;
  await new Promise((resolve) => s.close(resolve));
  return p;
}

async function waitReady() {
  for (let i = 0; i < 45; i++) {
    const r = await fetch(`${base}/api/info`).catch(() => null);
    if (r?.ok) return;
    await new Promise((r) => setTimeout(r, 125));
  }
  throw new Error('test server unavailable');
}

(async () => {
  const port = await getFreePort();
  base = `http://127.0.0.1:${port}`;
  cp = spawn(process.execPath, [path.join(root, 'server/index.js')], {
    cwd: root,
    env: { ...process.env, PORT: String(port), STORAGE_DIR: tmp },
    stdio: ['ignore', 'ignore', 'pipe']
  });
  cp.stderr.on('data', (x) => { err += x.toString(); });
  await waitReady();
  const login = await fetch(`${base}/api/teacher/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password: process.env.TEACHER_TEST_PASSWORD || '888888' })
  });
  assert.equal(login.status, 200);
  const cookie = login.headers.get('set-cookie').split(';')[0];

  const form = new FormData();
  form.set('duplicateAction', 'create_new');
  form.set('docx', new Blob([docxBuf]), '语音合成_学习单_v04.docx');
  form.set('html', new Blob([htmlStr]), '语音合成_学生网页_v04.html');

  const res = await fetch(`${base}/api/classroom/templates/from-files`, {
    method: 'POST',
    headers: { Cookie: cookie },
    body: form
  });
  const out = await res.json();
  assert.equal(res.status, 200);
  assert(out.success, out.message);
  assertV04Config(out.data.config, out.importBindingSummary?.attachments, out.importBindingSummary?.warnings || []);
  console.log('PASS L16 v04 docx + html one-click import, table split, multi-select choice, and binding');
})().catch((e) => {
  console.error(e.message, err);
  process.exitCode = 1;
}).finally(() => {
  if (cp) {
    cp.once('exit', () => {
      try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
    });
    cp.kill();
  }
});
