const assert = require('node:assert/strict');
const os = require('node:os');
const fs = require('node:fs');
const path = require('node:path');
const http = require('node:http');
const { spawn } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'class-board-'));
process.env.STORAGE_DIR = dir;

const studentClass = '看板测试班';
const db = require('../server/db');
if (!db.getClassByName(studentClass)) db.addClass(studentClass, 6);

const cfg = {
  id: 'fan_board_adapted',
  title: '风扇控制｜达成看板测试',
  version: '1.0.0',
  activities: [
    {
      id: 'flow',
      order: 1,
      title: '理解控制规则',
      items: [
        {
          id: 'rule',
          type: 'single_choice',
          label: '高于设定温度时，风扇应该怎样？',
          options: [{ value: 'on', label: '打开' }, { value: 'off', label: '关闭' }],
          correctValue: 'on'
        }
      ]
    },
    {
      id: 'observe',
      order: 2,
      title: '记录实测并解释',
      items: [
        {
          id: 'records',
          type: 'table',
          label: '三次温度与开关记录',
          headers: ['轮次', '温度', '开关'],
          rows: [
            [{ type: 'text', text: '不高于' }, { type: 'input' }, { type: 'choice', options: ['开', '关'], correctValue: '关' }],
            [{ type: 'text', text: '高于' }, { type: 'input' }, { type: 'choice', options: ['开', '关'], correctValue: '开' }],
            [{ type: 'text', text: '回到不高于' }, { type: 'input' }, { type: 'choice', options: ['开', '关'], correctValue: '关' }]
          ]
        },
        {
          id: 'reason',
          type: 'short_text',
          label: '用一条记录解释风扇为什么开或关'
        }
      ]
    },
    {
      id: 'transfer',
      order: 3,
      title: '换个温度再判断',
      items: [
        {
          id: 'transferChoice',
          type: 'single_choice',
          label: '实测温度恰好等于设定温度，按本课规则风扇怎样？',
          options: [{ value: 'on', label: '打开' }, { value: 'off', label: '关闭' }],
          correctValue: 'off'
        }
      ]
    }
  ]
};

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function freePort() {
  const n = http.createServer();
  await new Promise((resolve) => n.listen(0, '127.0.0.1', resolve));
  const p = n.address().port;
  await new Promise((resolve) => n.close(resolve));
  return p;
}

async function main() {
  const port = await freePort();
  const aiPort = await freePort();
  const base = `http://127.0.0.1:${port}`;

  let aiMode = 'student2_met';
  const mockAiServer = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c.toString(); });
    req.on('end', () => {
      let itemReviews;
      if (aiMode === 'student2_met') {
        itemReviews = [
          { itemId: 'records', quote:'22.6', verdict: 'correct', comment: '记录完整' },
          { itemId: 'reason', quote:'25.6', verdict: 'correct', comment: '解释清楚' }
        ];
      } else {
        itemReviews = [
          { itemId: 'records', quote:'22.6', verdict: 'correct', comment: '记录完整' },
          { itemId: 'reason', quote:'25.6', verdict: 'partial', comment: '解释不够具体' }
        ];
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        choices: [{
          message: {
            content: JSON.stringify({
              status: aiMode === 'student2_met' ? 'excellent' : 'passed',
              score: aiMode === 'student2_met' ? 92 : 75,
              feedback: '模拟AI批改完成',
              itemReviews
            })
          }
        }]
      }));
    });
  });
  await new Promise((r) => mockAiServer.listen(aiPort, '127.0.0.1', r));

  const child = spawn(process.execPath, ['server/index.js'], {
    cwd: root,
    env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', STORAGE_DIR: dir, PET_SERVER_URL: 'http://127.0.0.1:1' },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let childLog = '';
  child.stdout.on('data', (d) => { childLog += d; });
  child.stderr.on('data', (d) => { childLog += d; });

  let cookie = '';
  async function api(p, body, token = null, expected = 200, method = null) {
    const h = token !== null ? { 'X-Classroom-Token': token } : (cookie ? { Cookie: cookie } : {});
    if (body !== undefined) h['Content-Type'] = 'application/json';
    const r = await fetch(base + p, {
      method: method || (body === undefined ? 'GET' : 'POST'),
      headers: h,
      body: body === undefined ? undefined : JSON.stringify(body)
    });
    const j = await r.json();
    assert.equal(r.status, expected, `${p}: ${JSON.stringify(j)}`);
    if (p === '/api/teacher/login') cookie = r.headers.get('set-cookie').split(';')[0];
    return j.data;
  }

  try {
    for (let i = 0; i < 60; i++) {
      if (child.exitCode !== null) throw Error('试验服务未能启动');
      try { if ((await fetch(`${base}/api/info`)).ok) break; } catch (e) {}
      if (i === 59) throw Error('启动超时');
      await wait(150);
    }

    await api('/api/teacher/login', { password: process.env.TEACHER_TEST_PASSWORD || '888888' });
    await api('/api/classroom/templates', cfg);
    const batch = await api('/api/classroom/batches', {
      className: studentClass,
      templateId: cfg.id,
      templateVersion: cfg.version,
      title: '风扇控制｜测试批次'
    });
    const route = `/api/classroom/batches/${batch.id}`;
    const tokens = {};
    for (let no = 1; no <= 5; no++) {
      const joined = await api('/api/classroom/join', { batchId: batch.id, className: studentClass, studentNo: no });
      assert.doesNotMatch(JSON.stringify(joined.template), /correctValue/);
      tokens[no] = joined.token;
    }

    const put = (no, activityId, itemId, answer, baseVersion = 0) =>
      api('/api/classroom/answers', { activityId, itemId, answer, baseVersion }, tokens[no]);
    const snap = () => api(`${route}/snapshot`);

    // Stage 1: pure single_choice (4 right, 1 wrong)
    for (let n = 1; n <= 4; n++) await put(n, 'flow', 'rule', { value: 'on' });
    await put(5, 'flow', 'rule', { value: 'off' });

    // Stage 2: table with objective choice cells + short_text
    const goodTable = { '0_1': '22.6', '0_2': '关', '1_1': '25.6', '1_2': '开', '2_1': '24.9', '2_2': '关' };
    // Student 1: incomplete table
    await put(1, 'observe', 'records', { cells: { '0_1': '22.6', '0_2': '关' } });
    // Student 2 & 4: valid table choice cells + short_text -> wait for review/AI
    for (const n of [2, 4]) {
      await put(n, 'observe', 'records', { cells: goodTable });
      await put(n, 'observe', 'reason', { value: '25.6 高于设定温度，所以风扇开。' });
    }
    // Student 3: wrong objective choice cell in table ('1_2': '关' instead of '开') -> immediate retry!
    await put(3, 'observe', 'records', { cells: { ...goodTable, '1_2': '关' } });
    await put(3, 'observe', 'reason', { value: '高温时我记录到关，需要再试一次。' });

    // Stage 3: 1 right, 1 wrong
    await put(2, 'transfer', 'transferChoice', { value: 'off' });
    await put(3, 'transfer', 'transferChoice', { value: 'on' });

    let s = await snap();
    // Stage 1: 4/5 = 80%, dominantWrong = 关闭
    assert.equal(s.stageAttainment[0].rate, 80);
    assert.equal(s.stageAttainment[0].dominantWrong.topOption, '关闭');
    // Stage 2: student 1 incomplete, student 3 retry (table objective choice cell wrong), students 2 & 4 review
    assert.equal(s.stageAttainment[1].counts.incomplete, 1);
    assert.deepEqual(s.stageAttainment[1].filters.find((x) => x.status === 'incomplete').studentNos, [1]);
    assert.equal(s.stageAttainment[1].counts.retry, 1);
    assert.equal(s.stageAttainment[1].counts.review, 2);
    assert.equal(s.stageAttainment[1].rate, 0); // 0 met / (0 met + 1 retry)
    assert.equal(s.stageAttainment[1].dominantWrong.topOption, '关');
    // Stage 3: 1/2 = 50%, 4 notStarted
    assert.equal(s.stageAttainment[2].rate, 50);
    assert.equal(s.stageAttainment[2].counts.notStarted, 4);

    // Offline local recheck must NOT auto-judge stage 2 open items
    await api(`${route}/students/2/recheck`, {});
    s = await snap();
    assert.equal(s.stageAttainment[1].aiJudgedCount, 0);
    assert.equal(s.stageAttainment[1].counts.review, 2);

    // Enable AI and recheck student 2 (correct -> met) and student 4 (partial -> retry)
    await api('/api/check-settings', {
      checkConfig: {
        enabled: true,
        aiEnabled: true,
        autoUnlockPet: false,
        aiChannels: [{
          id: 'mock_ai',
          name: 'MockAI',
          provider: 'openai_compatible',
          endpoint: `http://127.0.0.1:${aiPort}/v1`,
          model: 'mock-gpt',
          priority: 1,
          enabled: true,
          apiKeys: ['sk-mock-123']
        }]
      }
    }, null, 200, 'PUT');

    aiMode = 'student2_met';
    await api(`${route}/students/2/recheck`, {});
    aiMode = 'student4_partial';
    await api(`${route}/students/4/recheck`, {});

    s = await snap();
    assert.equal(s.stageAttainment[1].counts.met, 1); // student 2 via AI
    assert.equal(s.stageAttainment[1].counts.retry, 2); // student 3 table wrong + student 4 AI partial
    assert.equal(s.stageAttainment[1].counts.review, 0);
    assert.equal(s.stageAttainment[1].aiJudgedCount, 2);
    assert.equal(s.stageAttainment[1].rate, 33); // 1 / 3
    const rev2 = s.stageAttainment[1].reviewers.find((r) => r.studentNo === 2);
    const rev4 = s.stageAttainment[1].reviewers.find((r) => r.studentNo === 4);
    assert.equal(rev2.source, 'ai');
    assert.equal(rev2.verdict, 'met');
    assert.equal(rev4.source, 'ai');
    assert.equal(rev4.verdict, 'retry');

    // Teacher manual override on student 4 (AI partial -> teacher met), check isolation from checkStatus
    const previousGrade = s.students.find(x=>x.studentNo===4).checkStatus;assert.equal(previousGrade,'passed');
    const reviewEndpoint = `${route}/stage-review`;
    await api(reviewEndpoint, { activityId: 'observe', studentNo: 4, revision: rev4.revision, verdict: 'met' });
    s = await snap();
    assert.equal(s.stageAttainment[1].counts.met, 2);
    assert.equal(s.stageAttainment[1].counts.retry, 1);
    assert.equal(s.stageAttainment[1].teacherJudgedCount, 1);
    assert.equal(s.stageAttainment[1].aiJudgedCount, 1);
    assert.equal(s.students.find((x) => x.studentNo === 4).checkStatus, previousGrade); // untouched by stage-review

    // Reset teacher review on student 4 -> falls back cleanly to AI verdict ('retry')
    await api(reviewEndpoint, { activityId: 'observe', studentNo: 4, revision: rev4.revision, verdict: 'reset' });
    s = await snap();
    assert.equal(s.stageAttainment[1].counts.met, 1);
    assert.equal(s.stageAttainment[1].counts.retry, 2);
    assert.equal(s.stageAttainment[1].reviewers.find((r) => r.studentNo === 4).source, 'ai');

    // Teacher manually confirms student 2, then student 2 modifies answer -> invalidates BOTH teacher review and AI verdict!
    await api(reviewEndpoint, { activityId: 'observe', studentNo: 2, revision: rev2.revision, verdict: 'met' });
    const oldAns2 = (await api(`${route}/students/2`)).answers.find((a) => a.itemId === 'reason');
    await put(2, 'observe', 'reason', { value: '换了一条证据：降回 24.9 时风扇关闭。' }, oldAns2.version);
    s = await snap();
    const rev2AfterEdit = s.stageAttainment[1].reviewers.find((r) => r.studentNo === 2);
    assert.equal(rev2AfterEdit.verdict, '');
    assert.equal(rev2AfterEdit.source, '');
    assert.equal(s.stageAttainment[1].counts.review, 1);
    assert.equal(s.stageAttainment[1].counts.met, 0);

    // Stale revision returns 409
    await api(reviewEndpoint, { activityId: 'observe', studentNo: 2, revision: rev2.revision, verdict: 'met' }, null, 409);

    // Unauthenticated access returns 401
    const unauthSnap = await fetch(`${base}${route}/snapshot`);
    assert.equal(unauthSnap.status, 401);
    const unauthRev = await fetch(`${base}${reviewEndpoint}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ activityId: 'observe', studentNo: 2, revision: 'x', verdict: 'met' })
    });
    assert.equal(unauthRev.status, 401);

    // Real multipart import, with explicit keys separated from the student worksheet.
    const zip = new (require('adm-zip'))();
    const paragraphs = [
      '门铃消息｜导入测试',
      '活动一：辨认传递的内容',
      '1. 传给另一端的是什么？ A. 铃声 B. 消息',
      '参考答案：Ｂ。',
      '活动二：另一道题',
      '1. 通知发往哪里？', 'A. 接收端', 'B. 发声部件', '答案：C',
      '活动三：确认冲突时不会猜',
      '1. 事件由谁触发？ A. 按钮 B. 接收端 【答案】A', '正确答案：B',
      '答案与解析', '不应显示给学生的附录'
    ];
    zip.addFile('word/document.xml', Buffer.from('<w:document><w:body>' +
      paragraphs.map((p) => '<w:p><w:r><w:t>' + p + '</w:t></w:r></w:p>').join('') +
      '</w:body></w:document>'));
    const form = new FormData();
    form.append('docx', new Blob([zip.toBuffer()]), 'doorbell.docx');
    form.append('html', new Blob(['<!doctype html><title>验证网页</title><button data-tab="a">实验</button><section id="a" data-worksheet-activity="1">对应学习单 活动一</section>']), 'app.html');
    const upload = await fetch(base + '/api/classroom/templates/from-files', { method: 'POST', headers: { Cookie: cookie }, body: form });
    const docxResult = await upload.json();
    assert.equal(upload.status, 200, JSON.stringify(docxResult));
    assert.deepEqual(docxResult.importAnswerSummary, { imported: 1, pending: 2 });
    const imported = docxResult.data;
    assert.deepEqual(imported.config.activities.map((a) => a.items.map((it) => it.correctValue)), [['B'], [''], ['']]);
    assert.equal(imported.config.activities[0].iframeFile, 'app.html');
    assert.deepEqual(imported.config.activities.map(a => a.iframeQuery), ['?activity=1&embed=1', '', '']);
    assert.doesNotMatch(JSON.stringify(imported.config), /参考答案|正确答案|附录|【答案】/);
    const newBatch = await api('/api/classroom/batches', {
      className: studentClass, templateId: imported.id, templateVersion: imported.version, title: 'Word答案导入测试批次'
    });
    const first = await api('/api/classroom/join', { batchId: newBatch.id, className: studentClass, studentNo: 1 });
    const second = await api('/api/classroom/join', { batchId: newBatch.id, className: studentClass, studentNo: 2 });
    assert.doesNotMatch(JSON.stringify(first.template), /correctValue|参考答案|附录/);
    const reloaded = await api('/api/classroom/attempt/state', undefined, first.token);
    assert.doesNotMatch(JSON.stringify(reloaded.template), /correctValue|参考答案|附录/);
    for (const [i, client] of [first, second].entries()) {
      const [firstAct, missingAct] = imported.config.activities;
      await api('/api/classroom/answers', {
        activityId: firstAct.id, itemId: firstAct.items[0].id, answer: { value: i === 0 ? 'B' : 'A' }
      }, client.token);
      await api('/api/classroom/answers', {
        activityId: missingAct.id, itemId: missingAct.items[0].id, answer: { value: 'A' }
      }, client.token);
    }
    const newSnapshot = await api('/api/classroom/batches/' + newBatch.id + '/snapshot');
    const [keyed, unkeyed] = newSnapshot.stageAttainment;
    assert.equal(keyed.rate, 50);
    assert.equal(keyed.counts.met, 1);
    assert.equal(keyed.counts.retry, 1);
    assert.equal(unkeyed.rate, null);
    assert.equal(unkeyed.unkeyedChoiceCount, 1);
    assert.equal(unkeyed.counts.unconfigured, 2);
    assert.equal(unkeyed.reviewers.length, 0);
    console.log('PASS: Word and HTML import, valid/invalid/conflicting answer keys, student redaction, 50% scored and missing key not scored');

    console.log('PASS: stage attainment objective choices, table choice cells, AI preliminary verdict, teacher override/reset, answer-edit invalidation, grade isolation, auth');
  } catch (e) {
    console.error(childLog);
    throw e;
  } finally {
    if (child.exitCode === null) child.kill();
    mockAiServer.close();
    await wait(250);
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) {}
  }
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});

