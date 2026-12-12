const assert = require('assert');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { DatabaseSync } = require('node:sqlite');

const PORT = 3198;
const MOCK_AI_PORT = 3298;
const MOCK_PET_PORT = 3299;
const BASE_URL = `http://127.0.0.1:${PORT}`;

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function waitForServer(url, timeoutMs = 15000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(`${url}/api/info`);
      if (res.ok) return;
    } catch (e) {}
    await sleep(250);
  }
  throw new Error('试验服务启动超时');
}

async function reqJson(urlPath, { method = 'GET', body = null, cookie = '', token = '' } = {}) {
  const headers = {};
  if (cookie) headers.Cookie = cookie;
  if (token) headers['X-Classroom-Token'] = token;
  if (body !== null) headers['Content-Type'] = 'application/json';
  const res = await fetch(`${BASE_URL}${urlPath}`, {
    method,
    headers,
    body: body !== null ? JSON.stringify(body) : undefined
  });
  const json = await res.json().catch(() => ({}));
  return { status: res.status, headers: res.headers, json };
}

function formatPastLocal(offsetMs) {
  const d = new Date(Date.now() - offsetMs);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

async function run() {
  const petEvents = [];
  const mockPetServer = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c.toString(); });
    req.on('end', () => {
      try { petEvents.push(JSON.parse(body || '{}')); } catch (e) {}
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: true }));
    });
  });

  const mockAiServer = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c.toString(); });
    req.on('end', () => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        choices: [{
          message: {
            content: JSON.stringify({
              status: 'excellent',
              score: 91,
              feedback: '结合分词实验观察清晰，结论准确',
              itemReviews: [
                { itemId: 'item_1_cut1', verdict: 'correct', comment: '断句准确符合语义' }
              ]
            })
          }
        }]
      }));
    });
  });

  await new Promise((r) => mockPetServer.listen(MOCK_PET_PORT, '127.0.0.1', r));
  await new Promise((r) => mockAiServer.listen(MOCK_AI_PORT, '127.0.0.1', r));

  const tmpStorage = fs.mkdtempSync(path.join(os.tmpdir(), 'hw-classroom-v2-'));
  const serverProc = spawn(process.execPath, [path.join(__dirname, '..', 'server', 'index.js')], {
    cwd: path.join(__dirname, '..'),
    env: {
      ...process.env,
      PORT: String(PORT),
      STORAGE_DIR: tmpStorage,
      PET_SERVER_URL: `http://127.0.0.1:${MOCK_PET_PORT}`
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });

  let stderrBuf = '';
  serverProc.stderr.on('data', (d) => { stderrBuf += d.toString(); });

  try {
    await waitForServer(BASE_URL);

    // 1. Teacher Auth & Demo Mode Check
    const demoUnauth = await reqJson('/api/classroom/demo/template?templateId=g7_l14_seg');
    assert.strictEqual(demoUnauth.status, 401, '未登录教师端访问演示接口应返回 401');

    const loginRes = await reqJson('/api/teacher/login', {
      method: 'POST',
      body: { password: process.env.TEACHER_TEST_PASSWORD || '888888' }
    });
    assert.strictEqual(loginRes.status, 200);
    const teacherCookie = (loginRes.headers.get('set-cookie') || '').split(';')[0];

    const demoAuth = await reqJson('/api/classroom/demo/template?templateId=g7_l14_seg', { cookie: teacherCookie });
    assert.strictEqual(demoAuth.status, 200);
    assert.strictEqual(demoAuth.json.data.template.id, 'g7_l14_seg');
    assert.strictEqual(demoAuth.json.data.batch.control.unlockAllSteps, true);

    const dbFile = path.join(tmpStorage, 'homework_platform.db');
    const sqlite = new DatabaseSync(dbFile);
    const attemptCountBefore = sqlite.prepare('SELECT COUNT(*) AS c FROM classroom_attempts').get().c;
    assert.strictEqual(attemptCountBefore, 0, '演示模式不应写入 classroom_attempts');
    console.log('✅ 1. 教师演示只读接口与鉴权验证通过');

    // 2. Start batch & test heartbeat vs idle vs offline separation
    const batchRes = await reqJson('/api/classroom/batches', {
      method: 'POST',
      cookie: teacherCookie,
      body: { className: '七年级4班', templateId: 'g7_l14_seg', templateVersion: demoAuth.json.data.template.version }
    });
    assert.strictEqual(batchRes.status, 200);
    const batchId = batchRes.json.data.id;

    // Student 1: active online; Student 2: online (recent heartbeat) but idle (>3m no action); Student 3: offline (>20s no heartbeat)
    const j1 = await reqJson('/api/classroom/join', { method: 'POST', body: { batchId, className: '七年级4班', studentNo: 1 } });
    const j2 = await reqJson('/api/classroom/join', { method: 'POST', body: { batchId, className: '七年级4班', studentNo: 2 } });
    const j3 = await reqJson('/api/classroom/join', { method: 'POST', body: { batchId, className: '七年级4班', studentNo: 3 } });
    const tok1 = j1.json.data.token;
    const tok2 = j2.json.data.token;

    // Backdate last_seen_at for student 2 (200s ago) and keep heartbeat fresh via /attempt/state
    const past200s = formatPastLocal(200 * 1000);
    const past30s = formatPastLocal(30 * 1000);
    sqlite.prepare('UPDATE classroom_attempts SET last_seen_at = ? WHERE batch_id = ? AND student_no = 2').run(past200s, batchId);
    sqlite.prepare('UPDATE classroom_attempts SET last_seen_at = ?, last_heartbeat_at = ? WHERE batch_id = ? AND student_no = 3').run(past30s, past30s, batchId);

    const hb2 = await reqJson('/api/classroom/attempt/state?pending=0', { token: tok2 });
    assert.strictEqual(hb2.status, 200);
    const s2AfterPoll = sqlite.prepare('SELECT last_seen_at, last_heartbeat_at FROM classroom_attempts WHERE batch_id = ? AND student_no = 2').get(batchId);
    assert.strictEqual(s2AfterPoll.last_seen_at, past200s, '轮询心跳不应覆盖 last_seen_at');
    assert.notStrictEqual(s2AfterPoll.last_heartbeat_at, past200s, '轮询心跳应更新 last_heartbeat_at');

    const snap = (await reqJson(`/api/classroom/batches/${batchId}/snapshot`, { cookie: teacherCookie })).json.data;
    const st1 = snap.students.find((s) => s.studentNo === 1);
    const st2 = snap.students.find((s) => s.studentNo === 2);
    const st3 = snap.students.find((s) => s.studentNo === 3);
    assert.strictEqual(st1.isOffline, false);
    assert.strictEqual(st1.isIdle, false);
    assert.strictEqual(st2.isOffline, false, '有心跳的停顿学生不应标为离线');
    assert.strictEqual(st2.isIdle, true, '在线但超过 3 分钟无操作应标为停顿较久');
    assert.strictEqual(st3.isOffline, true, '超过 20 秒无心跳应标为离线');
    console.log('✅ 2. 心跳/停顿/离线状态分离验证通过');

    // 3. Multi-version answer snapshots & replay timeline fields
    const a1 = await reqJson('/api/classroom/answers', {
      method: 'POST',
      token: tok1,
      body: { activityId: 'act_1', itemId: 'item_1_cut1', answer: { value: '乒乓 / 球拍卖完了' }, baseVersion: 0 }
    });
    assert.strictEqual(a1.status, 200);
    await sleep(1100);
    const a2 = await reqJson('/api/classroom/answers', {
      method: 'POST',
      token: tok1,
      body: { activityId: 'act_1', itemId: 'item_1_cut1', answer: { value: '乒乓球拍 / 卖 / 完了' }, baseVersion: a1.json.data.answer.version }
    });
    assert.strictEqual(a2.status, 200);

    const detail1 = (await reqJson(`/api/classroom/batches/${batchId}/students/1`, { cookie: teacherCookie })).json.data;
    assert(Array.isArray(detail1.templateActivities) && detail1.templateActivities.length === 3, '详情应返回 templateActivities 供复盘使用');
    const ansEvents = detail1.timeline.filter((ev) => ev.eventType === 'answer_saved' && ev.itemId === 'item_1_cut1');
    assert.strictEqual(ansEvents.length, 2);
    assert.strictEqual(ansEvents[0].payload.answerSnapshot.value, '乒乓 / 球拍卖完了');
    assert.strictEqual(ansEvents[1].payload.answerSnapshot.value, '乒乓球拍 / 卖 / 完了');
    assert(ansEvents[1].gapSec >= 1, '复盘事件应包含停顿间隔 gapSec');
    console.log('✅ 3. 逐版答案快照与复盘时间轴数据验证通过');

    // 4. Classroom submit syncs to /api/submissions and /api/broadcast (without leaking names)
    const subRes = await reqJson('/api/classroom/submit', { method: 'POST', token: tok1, body: {} });
    assert.strictEqual(subRes.status, 200);

    const subsListRes = await reqJson(`/api/submissions?class_name=${encodeURIComponent('七年级4班')}&scope=today`, { cookie: teacherCookie });
    assert.strictEqual(subsListRes.status, 200);
    const crItem = subsListRes.json.data.find((x) => x.record_type === 'classroom' && x.student_no === 1);
    assert(crItem, '已提交的课堂学习单应直接出现在 /api/submissions 中');
    assert.strictEqual(crItem.batch_id, batchId);

    const bStart = await reqJson('/api/broadcast/start', {
      method: 'POST',
      cookie: teacherCookie,
      body: { class_name: '七年级4班', scope: 'today' }
    });
    assert.strictEqual(bStart.status, 200);
    const bGet = await reqJson('/api/broadcast');
    assert.strictEqual(bGet.status, 200);
    assert(bGet.json.data.submittedNos.includes(1), '学生端未交广播应计入已交课堂学习单的学号');
    assert(!('missingDetails' in bGet.json.data), '公开广播接口严禁返回学生姓名');
    console.log('✅ 4. 课堂学习单同步到作业收取与未交广播验证通过');

    // 5. Batch history filtering & embed compact CSS
    const batchesFiltered = await reqJson(`/api/classroom/batches?class_name=${encodeURIComponent('七年级4班')}&template_id=g7_l14_seg&status=active&scope=today`, { cookie: teacherCookie });
    assert.strictEqual(batchesFiltered.status, 200);
    assert.strictEqual(batchesFiltered.json.data.length, 1);
    assert.strictEqual(batchesFiltered.json.data[0].submittedCount, 1);
    assert.strictEqual(batchesFiltered.json.data[0].enteredCount, 3);

    const embedResp = await fetch(`${BASE_URL}/classroom-apps/g7_l14_seg/app.html?activity=1&embed=1`);
    const embedHtml = await embedResp.text();
    assert(embedHtml.includes('__cr_embed_style__') && embedHtml.includes('font-size: 15px'), '内嵌网页应注入紧凑排版样式');
    console.log('✅ 5. 批次筛选统计与内嵌紧凑样式验证通过');

    // 6. Classroom AI Grading + Rule Fallback + Teacher Review + Pet Sync + Submissions/Excel Sync
    // 6a. Rule fallback check first (AI disabled)
    const ruleRecheck = await reqJson(`/api/classroom/batches/${batchId}/students/1/recheck`, {
      method: 'POST',
      cookie: teacherCookie
    });
    assert.strictEqual(ruleRecheck.status, 200);
    assert.strictEqual(ruleRecheck.json.checkInfo.source, 'rule');
    assert(Array.isArray(ruleRecheck.json.checkInfo.detail.itemReviews), '本地规则兜底应生成逐题 itemReviews');

    // 6b. Enable AI channel pointing to mockAiServer and recheck
    const cfgSave = await reqJson('/api/check-settings', {
      method: 'PUT',
      cookie: teacherCookie,
      body: {
        checkConfig: {
          enabled: true,
          aiEnabled: true,
          autoUnlockPet: true,
          aiChannels: [{
            id: 'mock_ch',
            name: 'MockAI',
            provider: 'openai_compatible',
            endpoint: `http://127.0.0.1:${MOCK_AI_PORT}/v1`,
            model: 'mock-gpt',
            priority: 1,
            enabled: true,
            apiKeys: ['sk-mock-123456']
          }]
        }
      }
    });
    assert.strictEqual(cfgSave.status, 200);

    const aiRecheck = await reqJson(`/api/classroom/batches/${batchId}/students/1/recheck`, {
      method: 'POST',
      cookie: teacherCookie
    });
    assert.strictEqual(aiRecheck.status, 200);
    assert.strictEqual(aiRecheck.json.checkInfo.source, 'ai');
    assert.strictEqual(aiRecheck.json.checkInfo.status, 'excellent');
    assert.strictEqual(aiRecheck.json.checkInfo.score, 91);
    assert(petEvents.some((e) => e.studentNo === 1 && e.status === 'excellent'), 'AI 批改优秀后应联动电子宠物');

    // Verify /api/submissions & /api/classroom/batches/:id/students/:no reflect AI result
    const subsAfterAi = await reqJson(`/api/submissions?class_name=${encodeURIComponent('七年级4班')}&scope=today`, { cookie: teacherCookie });
    const crAfterAi = subsAfterAi.json.data.find((x) => x.record_type === 'classroom' && x.student_no === 1);
    assert.strictEqual(crAfterAi.check_status, 'excellent');
    assert.strictEqual(crAfterAi.check_score, 91);

    const detailAfterAi = (await reqJson(`/api/classroom/batches/${batchId}/students/1`, { cookie: teacherCookie })).json.data;
    assert.strictEqual(detailAfterAi.student.checkStatus, 'excellent');
    const ansWithRev = detailAfterAi.answers.find((a) => a.itemId === 'item_1_cut1');
    assert(ansWithRev && ansWithRev.aiReview && ansWithRev.aiReview.verdict === 'correct', '详情答案应挂载逐题 aiReview');

    // 6c. Teacher manual review (rejected -> pet sync)
    const revRes = await reqJson(`/api/classroom/batches/${batchId}/students/1/review`, {
      method: 'POST',
      cookie: teacherCookie,
      body: { status: 'rejected', feedback: '请补充活动二表格再交' }
    });
    assert.strictEqual(revRes.status, 200);
    assert.strictEqual(revRes.json.data.checkStatus, 'rejected');
    assert(petEvents.some((e) => e.studentNo === 1 && e.status === 'rejected' && e.source === 'teacher'), '教师打回学习单应联动宠物收回权限');

    // 6d. Auto-check on student /submit when enabled
    const sub2Res = await reqJson('/api/classroom/submit', { method: 'POST', token: tok2, body: {} });
    assert.strictEqual(sub2Res.status, 200);
    const detail2AfterSubmit = (await reqJson(`/api/classroom/batches/${batchId}/students/2`, { cookie: teacherCookie })).json.data;
    assert.strictEqual(detail2AfterSubmit.student.checkStatus, 'excellent', '开启自动检查后交学习单应自动触发 AI 批改');

    console.log('✅ 6. 课堂学习单 AI 批改、本地降级、人工复核与宠物联动验证通过');

    sqlite.close();
  } finally {
    try { serverProc.kill('SIGTERM'); } catch (e) {}
    try { mockPetServer.close(); } catch (e) {}
    try { mockAiServer.close(); } catch (e) {}
    await sleep(300);
    try { fs.rmSync(tmpStorage, { recursive: true, force: true }); } catch (e) {}
    if (stderrBuf.trim()) {
      console.error('Server stderr:', stderrBuf);
    }
  }
}

run().catch((err) => {
  console.error('❌ v2 联测失败:', err);
  process.exit(1);
});
