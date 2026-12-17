const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const AdmZip = require('adm-zip');

const db = require('../server/db');
const homeworkChecker = require('../server/utils/homeworkChecker');

function createTempDocx(filePath, paragraphs) {
  const zip = new AdmZip();
  const bodyXml = paragraphs
    .map((p) => `<w:p><w:r><w:t>${String(p).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}</w:t></w:r></w:p>`)
    .join('');
  const docXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>${bodyXml}</w:body>
</w:document>`;
  zip.addFile('[Content_Types].xml', Buffer.from(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`));
  zip.addFile('word/document.xml', Buffer.from(docXml, 'utf8'));
  zip.writeZip(filePath);
}

async function run() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hw-detect-test-'));
  try {
    // 1. Verify default configuration
    assert.strictEqual(db.DEFAULT_HOMEWORK_CHECK_CONFIG.enabled, false, 'Default auto-check should be disabled');
    assert.strictEqual(db.DEFAULT_HOMEWORK_CHECK_CONFIG.aiEnabled, false, 'Default AI check should be disabled');
    assert.strictEqual(db.DEFAULT_HOMEWORK_CHECK_CONFIG.autoMatchPreset, true, 'Default autoMatchPreset should be true');

    const activeCfg = db.getHomeworkCheckConfig();
    assert.strictEqual(activeCfg.enabled, false, 'Live DB checkConfig.enabled should default to false');
    assert.strictEqual(activeCfg.autoMatchPreset, true, 'Live DB checkConfig.autoMatchPreset should default to true');
    console.log('✅ 1. 默认配置检查通过 (自动检查=关, AI=关, 自动识别课次=开)');

    // 2. Load all presets and verify real .sb3 / .docx detection WITH and WITHOUT filename hints
    const allPresets = db.getLessonPresets();
    assert(allPresets.length >= 60, `Expected >= 60 presets, got ${allPresets.length}`);

    const sb3PresetNames = [
      'A01-海底世界',
      'A08-迷宫游戏',
      'B01-打蝙蝠',
      'B09-猜数字',
      'B21-鸡兔同笼'
    ];

    for (const presetName of sb3PresetNames) {
      const preset = allPresets.find((p) => p.name === presetName);
      assert(preset, `Missing preset: ${presetName}`);
      const ref = (preset.reference_files || []).find((r) => r.ext === '.sb3' || r.ext === '.mp');
      assert(ref && fs.existsSync(ref.filePath), `Missing .sb3/.mp ref file for ${presetName}`);
      const fp = ref.filePath;

      // Without filename hints (simulates student submitting "05_张三.sb3")
      const resContent = await homeworkChecker.checkSubmission({
        filePath: fp,
        originalName: '05_张三.sb3',
        config: { enabled: true, aiEnabled: false },
        allPresets,
        autoMatchPreset: true
      });
      assert.strictEqual(
        resContent.detail?.matchedPresetName,
        presetName,
        `Content-only .sb3 match failed for ${ref.originalName}: got ${resContent.detail?.matchedPresetName}`
      );
      assert(
        resContent.status === 'excellent' || resContent.status === 'good' || resContent.status === 'passed',
        `Expected passed/good/excellent for ${ref.originalName}, got ${resContent.status}`
      );

      // With filename hint
      const shortHint = presetName.split('-')[1];
      const resNamed = await homeworkChecker.checkSubmission({
        filePath: fp,
        originalName: `05_张三_${shortHint}.sb3`,
        config: { enabled: true, aiEnabled: false },
        allPresets,
        autoMatchPreset: true
      });
      assert.strictEqual(resNamed.detail?.matchedPresetName, presetName, `Filename+content match failed for ${ref.originalName}`);
    }
    console.log('✅ 2. .sb3 文件（含无课名重命名场景与有课名场景）全部准确匹配');

    const docxPresetNames = [
      'A02-恐龙乐园',
      'A05-鲨鱼特效',
      'A07-保卫小鸡'
    ];

    for (const presetName of docxPresetNames) {
      const preset = allPresets.find((p) => p.name === presetName);
      assert(preset, `Missing preset: ${presetName}`);
      const ref = (preset.reference_files || []).find((r) => r.ext === '.docx');
      assert(ref && fs.existsSync(ref.filePath), `Missing .docx ref file for ${presetName}`);
      const fp = ref.filePath;

      const resContent = await homeworkChecker.checkSubmission({
        filePath: fp,
        originalName: '12_李四.docx',
        config: { enabled: true, aiEnabled: false },
        allPresets,
        autoMatchPreset: true
      });
      assert.strictEqual(
        resContent.detail?.matchedPresetName,
        presetName,
        `Content-only .docx match failed for ${ref.originalName}: got ${resContent.detail?.matchedPresetName}`
      );
      assert(
        resContent.status === 'excellent' || resContent.status === 'good' || resContent.status === 'passed',
        `Expected passed/good/excellent for ${ref.originalName}, got ${resContent.status}`
      );
    }
    console.log('✅ 3. .docx 学习单（无课名仅学号姓名）全部准确匹配');

    // 3. Synthetic Grade 7/8 worksheet (not in presets) should NOT match any Grade 6 preset and should pass generic check
    const grade7Docx = path.join(tmpDir, '08_王五.docx');
    createTempDocx(grade7Docx, [
      '七年级信息科技 第4课 互联网数据传输协议 学习单',
      '班级：七年级4班  学号：08',
      '探究任务一：请对比 TCP 与 UDP 协议在传输视频直播和网页文件时的不同特点。',
      '我的回答：网页文件要求数据完整无误，适合使用可靠传输的 TCP；在线视频通话对实时性要求高，常采用 UDP。',
      '探究任务二：在路由器转发数据包的过程中，IP 地址和 MAC 地址各自承担什么作用？',
      '我的回答：IP 地址负责在跨网络间定位目标主机，MAC 地址负责局域网相邻设备之间的物理寻址。'
    ]);

    const resGrade7 = await homeworkChecker.checkSubmission({
      filePath: grade7Docx,
      originalName: '08_王五.docx',
      config: { enabled: true, aiEnabled: false },
      allPresets,
      autoMatchPreset: true
    });
    assert.strictEqual(resGrade7.detail?.matchMethod, 'none', `Grade 7 worksheet should not match Grade 6 preset, matched: ${resGrade7.detail?.matchedPresetName}`);
    assert.strictEqual(resGrade7.detail?.matchedPresetName, '', 'matchedPresetName should be empty for unmatched Grade 7/8 file');
    assert.strictEqual(resGrade7.status, 'pending', `Unmatched Grade 7/8 worksheet should be held for teacher review, got ${resGrade7.status}`);
    assert.strictEqual(resGrade7.detail?.reviewReason, 'lesson_not_identified');
    console.log('✅ 4. 七八年级未入库学习单不误套六年级预设，无法识别课次，转教师复核');

    // 4. Empty docx should still fail with needs_revision
    const emptyDocx = path.join(tmpDir, '09_赵六.docx');
    createTempDocx(emptyDocx, ['空白']);
    const resEmpty = await homeworkChecker.checkSubmission({
      filePath: emptyDocx,
      originalName: '09_赵六.docx',
      config: { enabled: true, aiEnabled: false },
      allPresets,
      autoMatchPreset: true
    });
    assert.strictEqual(resEmpty.status, 'pending', `Unidentified empty docx should be held for review, got ${resEmpty.status}`);
    console.log('✅ 5. 无法识别课次的空白文档同样转教师复核 (pending)');

    // 5. Verify 4-tier score mapping, AI JSON consistency enforcement, prompt rules, and hidden student score
    assert.strictEqual(homeworkChecker.scoreToCheckStatus(100), 'excellent');
    assert.strictEqual(homeworkChecker.scoreToCheckStatus(85), 'excellent');
    assert.strictEqual(homeworkChecker.scoreToCheckStatus(84), 'good');
    assert.strictEqual(homeworkChecker.scoreToCheckStatus(75), 'good');
    assert.strictEqual(homeworkChecker.scoreToCheckStatus(74), 'passed');
    assert.strictEqual(homeworkChecker.scoreToCheckStatus(60), 'passed');
    assert.strictEqual(homeworkChecker.scoreToCheckStatus(59), 'needs_revision');
    assert.strictEqual(homeworkChecker.scoreToCheckStatus(0), 'needs_revision');

    const { buildAiEvaluationPrompt, parseAiJsonResponse } = homeworkChecker._internal;
    const parsedMismatch1 = parseAiJsonResponse('{"status":"excellent","score":82,"feedback":"功能完整，但缺乏自主拓展（82分）"}');
    assert.strictEqual(parsedMismatch1.status, 'good', 'Score 82 must force status to good');
    assert.strictEqual(parsedMismatch1.score, 82);
    assert(!/\d+\s*分/.test(parsedMismatch1.feedback), `Student feedback should strip numeric score, got: ${parsedMismatch1.feedback}`);

    const parsedMismatch2 = parseAiJsonResponse('{"status":"passed","score":88,"feedback":"得分88分，认真完成全部题目"}');
    assert.strictEqual(parsedMismatch2.status, 'excellent', 'Score 88 must force status to excellent');
    assert(!/\d+\s*分/.test(parsedMismatch2.feedback), `Student feedback should strip numeric score, got: ${parsedMismatch2.feedback}`);

    const promptSample = buildAiEvaluationPrompt(
      { kind: 'mindplus', fileSize: 2048, previewText: '角色: 小猫, 总积木数: 12' },
      [],
      { lessonPrompt: '完成基础移动并尝试拓展交互' },
      '05_张三.sb3'
    );
    assert(promptSample.includes('85-100') && promptSample.includes('75-84') && promptSample.includes('60-74') && promptSample.includes('0-59'), 'Prompt must define 4-tier score bands');
    assert(promptSample.includes('编程作品') && promptSample.includes('学习单与文档作品'), 'Prompt must distinguish coding vs worksheet criteria');
    assert(promptSample.includes('严禁在 feedback 中出现任何具体数字分数'), 'Prompt must forbid numeric scores in feedback');

    const stuStatusSample = db.getSingleSubmissionStatus('__nonexistent_class__', 99);
    assert(!Object.prototype.hasOwnProperty.call(stuStatusSample, 'latestCheckScore'), 'Student status payload must not expose latestCheckScore');
    console.log('✅ 6. 四档分数线、AI 一致性校正、分类型提示词与学生端隐藏分数校验通过');

    console.log('\n🎉 全部自动化验证通过！');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error('❌ 验证失败:', err);
  process.exit(1);
});
