const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const net = require('net');
const { spawn } = require('child_process');
const { once } = require('events');

let PORT = 0;
let BASE_URL = '';

async function getFreePort() {
  const s = net.createServer().listen(0, '127.0.0.1');
  await once(s, 'listening');
  const p = s.address().port;
  await new Promise((resolve) => s.close(resolve));
  return p;
}

const L14_DOCX = 'C:/Users/mann/Desktop/上课/01_七年级人工智能/第二单元_智能语音技术/第14课_探秘语义分析分词算法/分词算法_学习单_v01.docx';
const L14_HTML = 'C:/Users/mann/Desktop/上课/01_七年级人工智能/第二单元_智能语音技术/第14课_探秘语义分析分词算法/分词算法_学生网页_v01.html';
const L15_DOCX = 'C:/Users/mann/Desktop/上课/01_七年级人工智能/第二单元_智能语音技术/第15课_探秘语义分析技术/语义分析_学习单_v01.docx';
const L15_HTML = 'C:/Users/mann/Desktop/上课/01_七年级人工智能/第二单元_智能语音技术/第15课_探秘语义分析技术/语义分析_学生网页_v01.html';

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

function connectTeacherSse(cookie) {
  return new Promise((resolve, reject) => {
    const events = [];
    const req = http.request(`${BASE_URL}/api/teacher/events`, {
      method: 'GET',
      headers: { Cookie: cookie }
    }, (res) => {
      res.setEncoding('utf8');
      let buf = '';
      res.on('data', (chunk) => {
        buf += chunk;
        const parts = buf.split('\n\n');
        buf = parts.pop() || '';
        for (const block of parts) {
          const evMatch = block.match(/^event:\s*(.+)$/m);
          const dataMatch = block.match(/^data:\s*(.+)$/m);
          if (evMatch && dataMatch) {
            try {
              events.push({ event: evMatch[1].trim(), data: JSON.parse(dataMatch[1].trim()) });
            } catch (e) {}
          }
        }
      });
      resolve({
        events,
        close: () => {
          try { req.destroy(); } catch (e) {}
        }
      });
    });
    req.on('error', reject);
    req.end();
  });
}

async function uploadLessonFiles(teacherCookie, docxPath, htmlPath) {
  const fd = new FormData();
  fd.append('duplicateAction', 'create_new');
  fd.append('docx', new Blob([fs.readFileSync(docxPath)]), path.basename(docxPath));
  fd.append('html', new Blob([fs.readFileSync(htmlPath)], { type: 'text/html' }), path.basename(htmlPath));
  const res = await fetch(`${BASE_URL}/api/classroom/templates/from-files`, {
    method: 'POST',
    headers: { Cookie: teacherCookie },
    body: fd
  });
  const json = await res.json();
  return { status: res.status, json };
}

function seedTestWorksheet(storageDir) {
  const seedDir = path.join(storageDir, 'worksheet_seeds');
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
}

async function run() {
  PORT = await getFreePort();
  BASE_URL = `http://127.0.0.1:${PORT}`;
  const tmpStorage = fs.mkdtempSync(path.join(os.tmpdir(), 'hw-classroom-exp-'));
  seedTestWorksheet(tmpStorage);
  const serverProc = spawn(process.execPath, [path.join(__dirname, '..', 'server', 'index.js')], {
    cwd: path.join(__dirname, '..'),
    env: {
      ...process.env,
      PORT: String(PORT),
      STORAGE_DIR: tmpStorage
    },
    stdio: ['ignore', 'pipe', 'pipe']
  });

  let stderrBuf = '';
  serverProc.stderr.on('data', (d) => { stderrBuf += d.toString(); });

  let sseClient = null;
  try {
    await waitForServer(BASE_URL);
    console.log(`✅ 1. 独立试验实例已启动 (${BASE_URL}, STORAGE_DIR=${tmpStorage})`);

    const loginRes = await reqJson('/api/teacher/login', {
      method: 'POST',
      body: { password: process.env.TEACHER_TEST_PASSWORD || '888888' }
    });
    assert.strictEqual(loginRes.status, 200);
    const teacherCookie = (loginRes.headers.get('set-cookie') || '').split(';')[0];

    sseClient = await connectTeacherSse(teacherCookie);
    await sleep(150);
    assert(sseClient.events.some((e) => e.event === 'connected'));

    // Test uploading REAL L14 Word + Offline HTML
    if (fs.existsSync(L14_DOCX) && fs.existsSync(L14_HTML)) {
      const up14 = await uploadLessonFiles(teacherCookie, L14_DOCX, L14_HTML);
      assert.strictEqual(up14.status, 200, `第14课上传解析失败: ${JSON.stringify(up14.json)}`);
      const tpl14 = up14.json.data;
      assert.strictEqual(tpl14.config.activities.length, 3, '第14课应解析出 3 个活动');
      const tbl14 = tpl14.config.activities[1].items.find((i) => i.type === 'table');
      assert(tbl14, '第14课活动二应解析出交互式表格');
      assert.strictEqual(tbl14.headers.length, 4);
      assert.strictEqual(tbl14.rows[0][1].type, 'text', '第1行第2列示例应为固定文字');
      assert.strictEqual(tbl14.rows[0][2].type, 'input', '第1行第3列留空应为输入框');
      assert.strictEqual(tbl14.rows[0][3].type, 'choice', '第1行第4列圈选应为点选按钮');

      const html14 = await fetch(`${BASE_URL}/classroom-apps/${tpl14.id}/app.html?activity=2&embed=1`);
      assert.strictEqual(html14.status, 200);
      assert.strictEqual(html14.headers.get('cache-control'), 'no-store');
      const html14Text = await html14.text();
      assert(html14Text.includes('__cr_embed_style__') && html14Text.includes('__cr_auto_adapter__'), '原版离线HTML应自动注入适配脚本');
      console.log(`✅ 2. 真实《第14课》Word+离线HTML 一键解析通过 (${tpl14.config.activities.length}个活动, 活动二含${tbl14.rows.length}行交互表格)`);
    }

    // Test uploading REAL L15 Word + Offline HTML + Real-time Edit
    if (fs.existsSync(L15_DOCX) && fs.existsSync(L15_HTML)) {
      const up15 = await uploadLessonFiles(teacherCookie, L15_DOCX, L15_HTML);
      assert.strictEqual(up15.status, 200, `第15课上传解析失败: ${JSON.stringify(up15.json)}`);
      const tpl15 = up15.json.data;
      assert.strictEqual(tpl15.config.activities.length, 3, '第15课应解析出 3 个活动');
      const tbl15_1 = tpl15.config.activities[0].items.find((i) => i.type === 'table');
      const tbl15_2 = tpl15.config.activities[1].items.find((i) => i.type === 'table');
      assert(tbl15_1 && tbl15_1.rows[0][3].type === 'choice', '第15课活动一表格应识别出 近/远 圈选');
      assert(tbl15_2 && tbl15_2.rows[0][1].type === 'input', '第15课活动二表格应识别出 _____% / _____% 填空');

      const html15 = await fetch(`${BASE_URL}/classroom-apps/${tpl15.id}/app.html?activity=2&embed=1`);
      assert.strictEqual(html15.status, 200);
      const html15Text = await html15.text();
      assert(html15Text.includes('句意相似度实验室') && html15Text.includes('__cr_auto_adapter__'));

      // Test Live Edit takes effect immediately for active batch without losing student answers
      const b15 = (await reqJson('/api/classroom/batches', {
        method: 'POST',
        cookie: teacherCookie,
        body: { className: '七年级5班', templateId: tpl15.id, templateVersion: tpl15.version }
      })).json.data;

      const j15 = await reqJson('/api/classroom/join', {
        method: 'POST',
        body: { batchId: b15.id, className: '七年级5班', studentNo: 1, deviceId: 'dev_15_01' }
      });
      const tok15 = j15.json.data.token;
      await reqJson('/api/classroom/answers', {
        method: 'POST',
        token: tok15,
        body: {
          activityId: 'act_1',
          itemId: tbl15_1.id,
          answer: { cells: { '0_1': '都是水果', '0_2': '0.18', '0_3': '近' } },
          baseVersion: 0
        }
      });

      const editedCfg = JSON.parse(JSON.stringify(tpl15.config));
      editedCfg.title = '第15课 探秘语义分析技术（现场微调版）';
      const saveEdit = await reqJson('/api/classroom/templates', {
        method: 'POST',
        cookie: teacherCookie,
        body: editedCfg
      });
      assert.strictEqual(saveEdit.status, 200);

      const state15 = await reqJson('/api/classroom/attempt/state', { token: tok15 });
      assert.strictEqual(state15.json.data.template.title, '第15课 探秘语义分析技术（现场微调版）', '修改后正在上课的班级应实时收到新版');
      assert.strictEqual(state15.json.data.answers[0].answer.cells['0_3'], '近', '修改后学生已填表格答案必须保留');
      console.log('✅ 3. 真实《第15课》Word+离线HTML 一键解析 & 课中可见式修改实时生效验证通过');
    }

    // Full-class 46-student test on builtin g7_l14_seg (with interactive table)
    const tplRes = await reqJson('/api/classroom/templates', { cookie: teacherCookie });
    const l14 = tplRes.json.data.find((t) => t.id === 'g7_l14_seg');
    assert(l14, '未找到预置第14课模板 g7_l14_seg');
    assert(l14.config.activities[1].items.some((i) => i.type === 'table'), '预置第14课活动二应包含交互式表格');

    const batch1 = (await reqJson('/api/classroom/batches', {
      method: 'POST',
      cookie: teacherCookie,
      body: { className: '七年级4班', templateId: 'g7_l14_seg', templateVersion: l14.version }
    })).json.data;

    const t0 = Date.now();
    await Promise.all(
      Array.from({ length: 46 }, (_, idx) => idx + 1).map(async (no) => {
        const j = await reqJson('/api/classroom/join', {
          method: 'POST',
          body: { batchId: batch1.id, className: '七年级4班', studentNo: no, deviceId: `dev_${no}` }
        });
        assert.strictEqual(j.status, 200);
        const tok = j.json.data.token;

        await reqJson('/api/classroom/answers', {
          method: 'POST',
          token: tok,
          body: { activityId: 'act_1', itemId: 'item_1_choice', answer: { value: no <= 5 ? 'A' : 'B' }, baseVersion: 0 }
        });

        if (no <= 38) {
          await reqJson('/api/classroom/attempt/unlock-next', { method: 'POST', token: tok, body: { step: 2 } });
          await reqJson('/api/classroom/answers', {
            method: 'POST',
            token: tok,
            body: {
              activityId: 'act_2',
              itemId: 'item_2_tbl',
              answer: {
                cells: {
                  '0_2': '研究 / 生命 / 的 / 起源',
                  '0_3': no <= 10 ? '正向' : '逆向',
                  '1_1': '南京市 / 长江大桥',
                  '1_2': '南京市 / 长江大桥',
                  '1_3': '都对',
                  '2_1': '花生 / 长 / 在 / 地里',
                  '2_2': '花 / 生长 / 在 / 地里',
                  '2_3': no <= 16 ? '逆向' : '正向'
                }
              },
              baseVersion: 0
            }
          });
          await reqJson('/api/classroom/answers', {
            method: 'POST',
            token: tok,
            body: { activityId: 'act_2', itemId: 'item_2_conclusion', answer: { value: no <= 12 ? 'A' : 'B' }, baseVersion: 0 }
          });
        }

        if (no <= 20) {
          await reqJson('/api/classroom/attempt/unlock-next', { method: 'POST', token: tok, body: { step: 3 } });
          await reqJson('/api/classroom/answers', {
            method: 'POST',
            token: tok,
            body: { activityId: 'act_3', itemId: 'item_3_choice', answer: { value: 'B' }, baseVersion: 0 }
          });
          await reqJson('/api/classroom/submit', { method: 'POST', token: tok, body: {} });
        }
      })
    );
    const elapsedMs = Date.now() - t0;

    const snap = (await reqJson(`/api/classroom/batches/${batch1.id}/snapshot`, { cookie: teacherCookie })).json.data;
    assert.strictEqual(snap.overview.totalStudents, 46);
    assert.strictEqual(snap.overview.submittedCount, 20);

    const d2 = (await reqJson(`/api/classroom/batches/${batch1.id}/students/2`, { cookie: teacherCookie })).json.data;
    const tblAns = d2.answers.find((a) => a.itemType === 'table');
    assert(tblAns && tblAns.answer.cells['0_3'] === '正向', '个人过程明细应包含表格单元格作答');

    // Verify linkage with /api/teacher/student-summary and Excel export
    const sumRes = await reqJson(`/api/teacher/student-summary?class_name=${encodeURIComponent('七年级4班')}&scope=today`, { cookie: teacherCookie });
    assert.strictEqual(sumRes.status, 200);
    assert.strictEqual(sumRes.json.data.stats.submittedStudents, 20, '提交汇总应联动计入 20 名已交学习单的学生');
    const stu1Sum = sumRes.json.data.records.find((r) => r.student_no === 1);
    assert(stu1Sum && stu1Sum.files.some((f) => f.original_name.includes('[课堂学习单]')), '学生提交明细应包含 [课堂学习单]');

    const xlsxResp = await fetch(`${BASE_URL}/api/teacher/student-summary/export?class_name=${encodeURIComponent('七年级4班')}&scope=today`, {
      headers: { Cookie: teacherCookie }
    });
    assert.strictEqual(xlsxResp.status, 200);
    const xlsxBuf = await xlsxResp.arrayBuffer();
    assert(xlsxBuf.byteLength > 1000, '导出的汇总 Excel 应包含有效内容');
    console.log('✅ 5. 课堂学习单与「提交汇总」及 Excel 导出联动验证通过');

    // Verify deleting single student attempt & deleting entire batch
    const delStuRes = await reqJson(`/api/classroom/batches/${batch1.id}/students/1`, { method: 'DELETE', cookie: teacherCookie });
    assert.strictEqual(delStuRes.status, 200);
    const sumAfterDel = await reqJson(`/api/teacher/student-summary?class_name=${encodeURIComponent('七年级4班')}&scope=today`, { cookie: teacherCookie });
    assert.strictEqual(sumAfterDel.json.data.stats.submittedStudents, 19, '删除1人记录后提交汇总人数应同步减 1');

    const delBatchRes = await reqJson(`/api/classroom/batches/${batch1.id}`, { method: 'DELETE', cookie: teacherCookie });
    assert.strictEqual(delBatchRes.status, 200);
    const snapAfterDel = await reqJson(`/api/classroom/batches/${batch1.id}/snapshot`, { cookie: teacherCookie });
    assert.strictEqual(snapAfterDel.status, 404, '删除批次后快照应返回 404');
    console.log('✅ 6. 删除个人答题记录与删除整个批次验证通过');

    console.log(`✅ 4. 七年级4班 46人并发（含交互式表格作答）通过 (耗时 ${elapsedMs}ms)`);
    console.log('\n================ 第14课看板实测摘要 ================');
    console.log(`全班概览：总 ${snap.overview.totalStudents} | 进行中 ${snap.overview.inProgressCount} | 已提交 ${snap.overview.submittedCount}`);
    for (const sp of snap.overview.stepProgress) {
      console.log(`  第 ${sp.order} 步 [${sp.title}]：${sp.reachedCount} 人到达`);
    }
    for (const blk of snap.stumblingBlocks.slice(0, 4)) {
      console.log(`  - [${blk.title}] ${blk.hitCount}/${blk.reachedCount}：${blk.summary}`);
    }
    console.log('====================================================\n');
  } finally {
    if (sseClient) sseClient.close();
    try { serverProc.kill('SIGTERM'); } catch (e) {}
    await sleep(300);
    try { fs.rmSync(tmpStorage, { recursive: true, force: true }); } catch (e) {}
    if (stderrBuf.trim()) {
      console.error('Server stderr:', stderrBuf);
    }
  }
}

run().catch((err) => {
  console.error('❌ 课堂联测失败:', err);
  process.exit(1);
});
