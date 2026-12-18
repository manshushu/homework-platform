const assert = require('assert');
const fs = require('fs');
const http = require('http');
const net = require('net');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { once } = require('events');
const { DatabaseSync } = require('node:sqlite');

let PORT = 0;
let MOCK_AI_PORT = 0;
let MOCK_PET_PORT = 0;
let BASE_URL = '';

async function getFreePort() {
  const s = net.createServer().listen(0, '127.0.0.1');
  await once(s, 'listening');
  const p = s.address().port;
  await new Promise((resolve) => s.close(resolve));
  return p;
}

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

  let invalidReview=false;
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
              itemReviews: invalidReview?[]:[
                { itemId:'item_1_cut1',verdict:'correct',quote:'乒乓球拍',comment:'断句准确符合语义'},
                { itemId:'item_1_cut2',verdict:'correct',quote:'拍卖',comment:'正确'},
                { itemId:'item_2_tbl',verdict:'correct',quote:'研究',comment:'正确'},
                { itemId:'item_3_count',verdict:'correct',quote:'字符',comment:'正确'}
              ]
            })
          }
        }]
      }));
    });
  });

  PORT = await getFreePort();
  BASE_URL = `http://127.0.0.1:${PORT}`;
  await new Promise((r) => mockPetServer.listen(0, '127.0.0.1', r));
  MOCK_PET_PORT = mockPetServer.address().port;
  await new Promise((r) => mockAiServer.listen(0, '127.0.0.1', r));
  MOCK_AI_PORT = mockAiServer.address().port;

  const tmpStorage = fs.mkdtempSync(path.join(os.tmpdir(), 'hw-classroom-v2-'));
  const seedDir = path.join(tmpStorage, 'worksheet_seeds');
  const assetDir = path.join(seedDir, 'g7_l14_seg');
  fs.mkdirSync(assetDir, { recursive: true });
  fs.writeFileSync(path.join(assetDir, 'app.html'), '<!doctype html><html><body><div id="t1"></div><div id="t2"></div></body></html>', 'utf8');
  fs.writeFileSync(path.join(seedDir, 'g7_l14_seg.json'), JSON.stringify({
    id: 'g7_l14_seg',
    version: '1.0.0',
    lessonCode: 'G7-L14',
    title: '第14课 探秘语义分析分词算法',
    moduleType: 'iframe_app',
    activities: [
      {
        id: 'act_1',
        order: 1,
        title: '活动一：歧义侦探',
        iframeFile: 'app.html',
        iframeQuery: '?activity=1&embed=1',
        items: [
          { id: 'item_1_cut1', type: 'short_text', label: '断句1', required: true },
          { id: 'item_1_cut2', type: 'short_text', label: '断句2', required: true },
          { id: 'item_1_choice', type: 'single_choice', label: '判断', options: [{ value: 'A', label: 'A' }, { value: 'B', label: 'B' }], correctValue: 'B', required: true }
        ]
      },
      {
        id: 'act_2',
        order: 2,
        title: '活动二：中文分词实验室',
        iframeFile: 'app.html',
        iframeQuery: '?activity=2&embed=1',
        items: [
          {
            id: 'item_2_tbl',
            type: 'table',
            label: '对比记录表',
            headers: ['测试句子', '正向', '逆向', '结论'],
            rows: [
              [{ type: 'text', text: '研究生命的起源' }, { type: 'text', text: '研究生 / 命 / 的 / 起源' }, { type: 'input' }, { type: 'choice', options: ['正向', '逆向', '都对'] }],
              [{ type: 'text', text: '南京市长江大桥' }, { type: 'input' }, { type: 'input' }, { type: 'choice', options: ['正向', '逆向', '都对'] }],
              [{ type: 'text', text: '花生长在地里' }, { type: 'input' }, { type: 'input' }, { type: 'choice', options: ['正向', '逆向', '都错'] }]
            ],
            required: true
          },
          { id: 'item_2_conclusion', type: 'single_choice', label: '结论思考', options: [{ value: 'A', label: 'A' }, { value: 'B', label: 'B' }], correctValue: 'B', required: true }
        ]
      },
      {
        id: 'act_3',
        order: 3,
        title: '活动三：Token 体验角',
        iframeFile: 'app.html',
        iframeQuery: '?activity=3&embed=1',
        items: [
          { id: 'item_3_count', type: 'short_text', label: '填写观察', required: true },
          { id: 'item_3_choice', type: 'single_choice', label: '规律总结', options: [{ value: 'A', label: 'A' }, { value: 'B', label: 'B' }], correctValue: 'B', required: true }
        ]
      }
    ]
  }), 'utf8');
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

    // A model-supplied overall score is ignored. Provide actual answers for every item.
    for(const token of [tok1,tok2]){
      for(const [activityId,itemId,v] of [
        ['act_1','item_1_cut1','乒乓球拍 / 卖 / 完了'],
        ['act_1','item_1_cut2','乒乓球 / 拍卖 / 完了'],
        ['act_1','item_1_choice','B'],['act_2','item_2_conclusion','B'],
        ['act_2','item_2_tbl',{cells:{'0_2':'研究 / 生命 / 的 / 起源','0_3':'逆向','1_1':'南京市长','1_2':'南京市','1_3':'逆向','2_1':'他','2_2':'他们','2_3':'正向'}}],
        ['act_3','item_3_count','7个字符，3个词元'],['act_3','item_3_choice','B']
      ]){
        if(token===tok1&&itemId==='item_1_cut1')continue;
        const result=await reqJson('/api/classroom/answers',{method:'POST',token,body:{activityId,itemId,answer:typeof v==='string'?{value:v}:v,baseVersion:0}});
        assert.equal(result.status,200);
      }
    }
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
          sendPetEntryOnPass: true,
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
    assert.strictEqual(aiRecheck.json.checkInfo.score, 100);
    assert(petEvents.some((e) => e.studentNo === 1 && e.status === 'excellent'), 'AI 批改优秀后应联动电子宠物');

    // Verify /api/submissions & /api/classroom/batches/:id/students/:no reflect AI result
    const subsAfterAi = await reqJson(`/api/submissions?class_name=${encodeURIComponent('七年级4班')}&scope=today`, { cookie: teacherCookie });
    const crAfterAi = subsAfterAi.json.data.find((x) => x.record_type === 'classroom' && x.student_no === 1);
    assert.strictEqual(crAfterAi.check_status, 'excellent');
    assert.strictEqual(crAfterAi.check_score, 100);

    const detailAfterAi = (await reqJson(`/api/classroom/batches/${batchId}/students/1`, { cookie: teacherCookie })).json.data;
    assert.strictEqual(detailAfterAi.student.checkStatus, 'excellent');
    const ansWithRev = detailAfterAi.answers.find((a) => a.itemId === 'item_1_cut1');
    assert(ansWithRev && ansWithRev.aiReview && ansWithRev.aiReview.verdict === 'correct', '详情答案应挂载逐题 aiReview');

    const statusUrl='/api/submission-status?class_name='+encodeURIComponent('七年级4班')+'&student_no=1';
    const statusAfterGrade=await reqJson(statusUrl);
    assert.equal(statusAfterGrade.json.data.classroomPassed,true);
    assert.equal(statusAfterGrade.json.data.petEntryEnabled,true);
    const publicPolicy=await reqJson('/api/upload-policy');
    assert(!Object.hasOwn(publicPolicy.json.data,'lessonPrompt'),'学生端不得获得老师批改规则');

    // 6c. Teacher manual review (rejected -> pet sync)
    const revRes = await reqJson(`/api/classroom/batches/${batchId}/students/1/review`, {
      method: 'POST',
      cookie: teacherCookie,
      body: { status: 'rejected', feedback: '请补充活动二表格再交' }
    });
    assert.strictEqual(revRes.status, 200);
    assert.strictEqual(revRes.json.data.checkStatus, 'rejected');
    assert.equal((await reqJson(statusUrl)).json.data.classroomPassed,false);
    assert(petEvents.some((e) => e.studentNo === 1 && e.status === 'rejected' && e.source === 'teacher'), '教师打回学习单应联动宠物收回权限');

    const kept=await reqJson(`/api/classroom/batches/${batchId}/students/1/recheck?preserveTeacher=1`,{method:'POST',cookie:teacherCookie});
    assert.equal(kept.status,409);
    assert.equal(kept.json.skipped,true);
    // 6d. Auto-check on student /submit when enabled
    const sub2Res = await reqJson('/api/classroom/submit', { method: 'POST', token: tok2, body: {} });
    assert.strictEqual(sub2Res.status, 200);
    const detail2AfterSubmit = (await reqJson(`/api/classroom/batches/${batchId}/students/2`, { cookie: teacherCookie })).json.data;
    assert.strictEqual(detail2AfterSubmit.student.checkStatus, 'excellent', '开启自动检查后交学习单应自动触发 AI 批改');

    console.log('✅ 6. 课堂学习单 AI 批改、本地降级、人工复核与宠物联动验证通过');

    const usageDenied = await reqJson('/api/check-settings/ai-usage');
    assert([401,403].includes(usageDenied.status));
    const usageAllowed = await reqJson('/api/check-settings/ai-usage', {cookie:teacherCookie});
    assert.equal(usageAllowed.status,200);
    assert(usageAllowed.json.data.some(row=>row.model==='mock-gpt' && row.calls>=2 && row.total===null));
    const trial = await reqJson('/api/check-settings', {method:'PUT',cookie:teacherCookie,body:{checkConfig:{evidenceGrading:true}}});
    assert.equal(trial.status,200);
    const persisted = await reqJson('/api/check-settings',{cookie:teacherCookie});
    assert.equal(persisted.json.data.checkConfig.evidenceGrading,true);
    invalidReview=true;
    const onlineGrade = await reqJson('/api/classroom/batches/'+batchId+'/students/1/recheck',{method:'POST',cookie:teacherCookie});
    assert.equal(onlineGrade.status,200);
    assert.equal(onlineGrade.json.checkInfo.status,'pending','Legacy-format model response must not earn a grade in trial');
    assert.equal(onlineGrade.json.checkInfo.detail.reviewNeeded,true);
    console.log('PASS usage auth, persisted opt-in, invalid AI result held for review via server');

    const ns=sqlite.prepare("INSERT INTO lesson_presets(name,prompt,reference_files) VALUES (?,?,?)");
    const firstPreset=Number(ns.run('试验课甲','第一节课测试标准','[]').lastInsertRowid);
    const pickedPreset=Number(ns.run('试验课乙','第二节课测试标准','[]').lastInsertRowid);
    const cfgPinned=await reqJson('/api/check-settings',{method:'PUT',cookie:teacherCookie,body:{checkConfig:{aiEnabled:false,activePresetId:firstPreset,autoMatchPreset:false}}});
    assert.equal(cfgPinned.status,200);
    const exercise=path.join(tmpStorage,'submissions','trial_file.txt');
    fs.writeFileSync(exercise,'A sufficiently long runnable class exercise with several non-empty lines.\nsecond line\nthird line\n');
    const insert=sqlite.prepare('INSERT INTO submissions(class_name,student_no,original_name,stored_name,file_path,file_size,check_status,check_source,check_score) VALUES(?,?,?,?,?,?,?,?,?)');
    const add=(number,status,source,score)=>Number(insert.run('七年级4班',number,'sample.txt','trial_file.txt',exercise,fs.statSync(exercise).size,status,source,score).lastInsertRowid);
    const f1=add(1,'pending','',0),f2=add(2,'excellent','teacher',91),f3=add(3,'pending','',0);
    const furl=(x)=>'/api/submissions/'+x+'/recheck';
    const req=(x,body)=>reqJson(furl(x),{method:'POST',cookie:teacherCookie,body});
    assert.equal((await reqJson(furl(f1),{method:'POST',body:{presetId:pickedPreset}})).status,401);
    const autoFile=await req(f1,{keepTeacherReview:true});
    assert.equal(autoFile.status,200);
    assert.equal(autoFile.json.checkInfo.detail.reviewReason,'lesson_not_identified');
    assert.equal((await req(f1,{presetId:99999})).status,404);
    assert.equal(sqlite.prepare('SELECT check_status FROM submissions WHERE id=?').get(f1).check_status,'pending');
    const fileA=await req(f1,{presetId:pickedPreset,keepTeacherReview:true});
    assert.equal(fileA.status,200);assert.equal(fileA.json.checkInfo.detail.matchMethod,'pinned');assert.equal(fileA.json.checkInfo.detail.matchedPresetId,pickedPreset);
    const fileB=await req(f3,{presetId:pickedPreset,keepTeacherReview:true});
    assert.equal(fileB.status,200);assert.equal(fileB.json.checkInfo.detail.matchedPresetId,pickedPreset);
    const old=await req(f2,{presetId:pickedPreset,keepTeacherReview:true});
    assert.equal(old.status,409);assert.equal(old.json.skipped,true);
    assert.equal(sqlite.prepare('SELECT check_score FROM submissions WHERE id=?').get(f2).check_score,91);
    const stillGlobal=await reqJson('/api/check-settings',{cookie:teacherCookie});
    assert.equal(stillGlobal.json.data.checkConfig.activePresetId,firstPreset);
    console.log('PASS file grading selected course, invalid ID rejected, teacher grade preserved, settings unchanged');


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
