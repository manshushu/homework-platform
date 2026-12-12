const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const AdmZip = require('adm-zip');

const db = require('../server/db');
const antiCopy = require('../server/utils/antiCopy');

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

function createModifiedSb3(srcPath, dstPath, modifyFn) {
  const zip = new AdmZip(srcPath);
  const entry = zip.getEntry('project.json');
  const data = JSON.parse(entry.getData().toString('utf8'));
  modifyFn(data);
  zip.updateFile('project.json', Buffer.from(JSON.stringify(data), 'utf8'));
  zip.writeZip(dstPath);
}

async function run() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hw-anticopy-test-'));
  try {
    // 1. Default config & DB columns
    assert.strictEqual(db.DEFAULT_HOMEWORK_CHECK_CONFIG.antiCopyEnabled, true, 'antiCopyEnabled should default to true');
    assert.strictEqual(db.DEFAULT_HOMEWORK_CHECK_CONFIG.sendPetEntryOnPass, false, 'sendPetEntryOnPass should default to false');
    const cols = db.db.prepare('PRAGMA table_info(submissions)').all().map((c) => c.name);
    for (const c of ['file_hash', 'device_id', 'plagiarism_flag', 'plagiarism_detail']) {
      assert(cols.includes(c), `submissions table missing column ${c}`);
    }
    console.log('✅ 1. 默认开关与数据库新字段校验通过');

    const sharedTemplateLines = [
      '七年级人工智能 第3课 训练机器之眼 学习单',
      '活动一：请收集两类图片样本并训练图像分类模型。',
      '思考问题1：当样本数量很少且背景单一时，测试新图片会出现什么问题？',
      '思考问题2：如何改进训练集让模型识别更准确？请写出具体方法。'
    ];

    // Teacher raw template
    const teacherTemplate = path.join(tmpDir, 'teacher_template.docx');
    createTempDocx(teacherTemplate, ['班级：______ 姓名：______ 学号：____', ...sharedTemplateLines]);
    const matList = [{ id: 1, title: '第3课学习单模板', original_name: '第3课学习单.docx', file_path: teacherTemplate }];

    // Student 1 honest submission
    const stu1File = path.join(tmpDir, '01_stu1.docx');
    createTempDocx(stu1File, [
      '班级：七年级4班 姓名：张三 学号：01',
      ...sharedTemplateLines,
      '我的回答1：当训练样本太少、背景过于单一的时候，换一个角度或换个光线背景测试模型就很容易认错物体。',
      '我的回答2：需要补充不同光照、不同角度和不同背景的图片样本，把每类样本扩充到三十张以上再重新训练。'
    ]);

    // Student 2 honest submission (different answers on same template)
    const stu2File = path.join(tmpDir, '02_stu2.docx');
    createTempDocx(stu2File, [
      '班级：七年级4班 姓名：李四 学号：02',
      ...sharedTemplateLines,
      '我的回答1：样本少会导致模型死记硬背原来的背景颜色，遇到陌生照片准确率大幅下降，出现误判。',
      '我的回答2：多拍几种外观变化大的照片放进训练集，减少干扰物，增加验证对比次数提升鲁棒性。'
    ]);

    // Student 3 exact byte-for-byte copy of Student 1
    const stu3Exact = path.join(tmpDir, '03_stu3_exact.docx');
    fs.copyFileSync(stu1File, stu3Exact);

    // Student 4 copied Student 1's docx and only changed 姓名/学号
    const stu4RenameOnly = path.join(tmpDir, '04_stu4_copy.docx');
    createTempDocx(stu4RenameOnly, [
      '班级：七年级4班 姓名：王五 学号：04',
      ...sharedTemplateLines,
      '我的回答1：当训练样本太少、背景过于单一的时候，换一个角度或换个光线背景测试模型就很容易认错物体。',
      '我的回答2：需要补充不同光照、不同角度和不同背景的图片样本，把每类样本扩充到三十张以上再重新训练。'
    ]);

    // Student 5 uploaded untouched teacher template
    const stu5Untouched = path.join(tmpDir, '05_stu5_blank.docx');
    fs.copyFileSync(teacherTemplate, stu5Untouched);

    const peers = [
      {
        id: 101,
        student_no: 1,
        student_name: '张三',
        original_name: '第3课.docx',
        file_path: stu1File,
        file_size: fs.statSync(stu1File).size,
        file_hash: antiCopy.computeFileSha256(stu1File),
        device_id: 'device_pc_01',
        submitted_at: '2026-11-24 14:00:00'
      },
      {
        id: 102,
        student_no: 2,
        student_name: '李四',
        original_name: '第3课.docx',
        file_path: stu2File,
        file_size: fs.statSync(stu2File).size,
        file_hash: antiCopy.computeFileSha256(stu2File),
        device_id: 'device_pc_02',
        submitted_at: '2026-11-24 14:03:00'
      }
    ];

    // 2. Honest student 2 vs student 1 -> NOT flagged
    const resHonest = antiCopy.checkSubmissionAntiCopy({
      submission: {
        id: 102,
        student_no: 2,
        student_name: '李四',
        original_name: '第3课.docx',
        file_path: stu2File,
        file_size: fs.statSync(stu2File).size,
        file_hash: antiCopy.computeFileSha256(stu2File),
        device_id: 'device_pc_02',
        submitted_at: '2026-11-24 14:03:00'
      },
      peers: [peers[0]],
      materials: matList
    });
    assert.strictEqual(resHonest.flagged, false, `Honest student should not be flagged, got ${resHonest.plagiarismFlag}: ${resHonest.plagiarismDetail?.summary}`);
    assert.strictEqual(resHonest.shouldHoldPet, false);
    assert.strictEqual(resHonest.severity, 'none');
    console.log('✅ 2. 同模板不同作答的诚实学生零误报通过');

    // 3. Student 1 re-submitting on their own PC -> NOT flagged
    const resSelfResubmit = antiCopy.checkSubmissionAntiCopy({
      submission: {
        id: 109,
        student_no: 1,
        student_name: '张三',
        original_name: '第3课_修改.docx',
        file_path: stu1File,
        file_size: fs.statSync(stu1File).size,
        file_hash: antiCopy.computeFileSha256(stu1File),
        device_id: 'device_pc_01',
        submitted_at: '2026-11-24 14:05:00'
      },
      peers,
      materials: matList
    });
    assert.strictEqual(resSelfResubmit.flagged, false, 'Same student re-submitting on own PC should not be flagged');
    assert.strictEqual(resSelfResubmit.shouldHoldPet, false);
    assert.strictEqual(resSelfResubmit.severity, 'none');
    console.log('✅ 3. 本人在同一台电脑修改重交不误报通过');

    // 4. Exact file copy -> flagged 'exact_file' (high suspicion, record-only: shouldHoldPet = false)
    const resExact = antiCopy.checkSubmissionAntiCopy({
      submission: {
        id: 103,
        student_no: 3,
        student_name: '赵六',
        original_name: '03_赵六.docx',
        file_path: stu3Exact,
        file_size: fs.statSync(stu3Exact).size,
        file_hash: antiCopy.computeFileSha256(stu3Exact),
        device_id: 'device_pc_03',
        submitted_at: '2026-11-24 14:10:00'
      },
      peers,
      materials: matList
    });
    assert.strictEqual(resExact.flagged, true);
    assert.strictEqual(resExact.plagiarismFlag, 'exact_file');
    assert.strictEqual(resExact.shouldHoldPet, false);
    assert.strictEqual(resExact.severity, 'high');
    assert.strictEqual(resExact.plagiarismDetail.holdPet, false);
    assert.strictEqual(resExact.plagiarismDetail.matchedPeer.studentNo, 1);
    console.log('✅ 4. 完全相同文件抄袭精准检出（强嫌疑仅记录不扣宠物）(exact_file)');

    // 5. Rename-only docx copy (changed 姓名/学号 inside Word) -> flagged 'near_duplicate' (warn, pet unlocked)
    const resNearDocx = antiCopy.checkSubmissionAntiCopy({
      submission: {
        id: 104,
        student_no: 4,
        student_name: '王五',
        original_name: '04_王五.docx',
        file_path: stu4RenameOnly,
        file_size: fs.statSync(stu4RenameOnly).size,
        file_hash: antiCopy.computeFileSha256(stu4RenameOnly),
        device_id: 'device_pc_04',
        submitted_at: '2026-11-24 14:12:00'
      },
      peers,
      materials: matList
    });
    assert.strictEqual(resNearDocx.flagged, true, 'Rename-only docx copy should be flagged');
    assert.strictEqual(resNearDocx.plagiarismFlag, 'near_duplicate');
    assert.strictEqual(resNearDocx.shouldHoldPet, false, 'Pure near_duplicate should warn teacher without holding pet');
    assert.strictEqual(resNearDocx.severity, 'warn');
    assert.strictEqual(resNearDocx.plagiarismDetail.holdPet, false);
    assert.strictEqual(resNearDocx.plagiarismDetail.matchedPeer.studentNo, 1);
    console.log('✅ 5. 单纯高度雷同仅标提醒、不拦宠物 (near_duplicate)');

    // 6. Same-PC proxy submission (completely different file, same device_id as Student 1) -> flagged 'same_device' (warn, pet unlocked)
    const stu6OwnFile = path.join(tmpDir, '06_stu6_own.docx');
    createTempDocx(stu6OwnFile, [
      '班级：七年级4班 姓名：孙七 学号：06',
      ...sharedTemplateLines,
      '我的回答1：这是完全不一样的一段测试回答，讨论光线暗淡以及摄像头角度倾斜造成的识别准确率下降。',
      '我的回答2：应当清理无效图片并做数据增强，在多种真实课堂场景下采集图片然后再跑一轮模型训练。'
    ]);
    const resSameDevice = antiCopy.checkSubmissionAntiCopy({
      submission: {
        id: 106,
        student_no: 6,
        student_name: '孙七',
        original_name: '06_孙七.docx',
        file_path: stu6OwnFile,
        file_size: fs.statSync(stu6OwnFile).size,
        file_hash: antiCopy.computeFileSha256(stu6OwnFile),
        device_id: 'device_pc_01',
        submitted_at: '2026-11-24 14:15:00'
      },
      peers,
      materials: matList
    });
    assert.strictEqual(resSameDevice.flagged, true);
    assert.strictEqual(resSameDevice.plagiarismFlag, 'same_device');
    assert.strictEqual(resSameDevice.shouldHoldPet, false, 'Pure same_device should warn teacher without holding pet');
    assert.strictEqual(resSameDevice.severity, 'warn');
    assert.strictEqual(resSameDevice.plagiarismDetail.holdPet, false);
    assert.strictEqual(resSameDevice.plagiarismDetail.sameDevicePeers[0].studentNo, 1);
    console.log('✅ 6. 单纯同机代交仅标提醒、不拦宠物 (same_device)');

    // 7. Untouched teacher material -> flagged 'untouched_template' (high suspicion, record-only)
    const resUntouched = antiCopy.checkSubmissionAntiCopy({
      submission: {
        id: 105,
        student_no: 5,
        student_name: '周八',
        original_name: '05_周八.docx',
        file_path: stu5Untouched,
        file_size: fs.statSync(stu5Untouched).size,
        file_hash: antiCopy.computeFileSha256(stu5Untouched),
        device_id: 'device_pc_05',
        submitted_at: '2026-11-24 14:18:00'
      },
      peers,
      materials: matList
    });
    assert.strictEqual(resUntouched.flagged, true);
    assert.strictEqual(resUntouched.plagiarismFlag, 'untouched_template');
    assert.strictEqual(resUntouched.shouldHoldPet, false);
    assert.strictEqual(resUntouched.severity, 'high');
    assert.strictEqual(resUntouched.plagiarismDetail.holdPet, false);
    console.log('✅ 7. 未作答直接交空白原模板精准识别（强嫌疑仅记录不扣宠物）(untouched_template)');

    // 8. .sb3 near-duplicate vs distinct .sb3 project
    const refA08 = path.join(__dirname, '..', 'storage', 'references', 'satellite', 'A08_08-迷宫游戏.sb3');
    const refB01 = path.join(__dirname, '..', 'storage', 'references', 'satellite', 'B01_01-打蝙蝠.sb3');
    if (fs.existsSync(refA08) && fs.existsSync(refB01)) {
      const sb3Resaved = path.join(tmpDir, 'stu_a08_tweaked.sb3');
      createModifiedSb3(refA08, sb3Resaved, (d) => {
        if (d.targets && d.targets[0]) d.targets[0].volume = 99;
      });
      const mpPeers = [{
        id: 201,
        student_no: 11,
        student_name: '甲',
        original_name: '迷宫.sb3',
        file_path: refA08,
        file_size: fs.statSync(refA08).size,
        file_hash: antiCopy.computeFileSha256(refA08),
        device_id: 'pc_11',
        submitted_at: '2026-11-24 14:00:00'
      }];
      const resSb3Copy = antiCopy.checkSubmissionAntiCopy({
        submission: {
          id: 202,
          student_no: 12,
          student_name: '乙',
          original_name: '迷宫_改.sb3',
          file_path: sb3Resaved,
          file_size: fs.statSync(sb3Resaved).size,
          file_hash: antiCopy.computeFileSha256(sb3Resaved),
          device_id: 'pc_12',
          submitted_at: '2026-11-24 14:06:00'
        },
        peers: mpPeers,
        materials: []
      });
      assert.strictEqual(resSb3Copy.flagged, true);
      assert.strictEqual(resSb3Copy.plagiarismFlag, 'near_duplicate');
      assert.strictEqual(resSb3Copy.shouldHoldPet, false);
      assert.strictEqual(resSb3Copy.severity, 'warn');

      const resSb3Diff = antiCopy.checkSubmissionAntiCopy({
        submission: {
          id: 203,
          student_no: 13,
          student_name: '丙',
          original_name: '打蝙蝠.sb3',
          file_path: refB01,
          file_size: fs.statSync(refB01).size,
          file_hash: antiCopy.computeFileSha256(refB01),
          device_id: 'pc_13',
          submitted_at: '2026-11-24 14:08:00'
        },
        peers: mpPeers,
        materials: []
      });
      assert.strictEqual(resSb3Diff.flagged, false, 'Different .sb3 project should not be flagged');
      console.log('✅ 8. Scratch/Mind+ 工程结构查重与非雷同区分通过');
    }

    // 9. Combined same_device + near_duplicate -> high suspicion, record-only (shouldHoldPet = false)
    const resCombo = antiCopy.checkSubmissionAntiCopy({
      submission: {
        id: 107,
        student_no: 7,
        student_name: '钱九',
        original_name: '07_钱九.docx',
        file_path: stu4RenameOnly,
        file_size: fs.statSync(stu4RenameOnly).size,
        file_hash: antiCopy.computeFileSha256(stu4RenameOnly),
        device_id: 'device_pc_01',
        submitted_at: '2026-11-24 14:20:00'
      },
      peers,
      materials: matList
    });
    assert.strictEqual(resCombo.flagged, true);
    assert.strictEqual(resCombo.plagiarismFlag, 'near_duplicate');
    assert(resCombo.plagiarismDetail.flags.includes('same_device'));
    assert(resCombo.plagiarismDetail.flags.includes('near_duplicate'));
    assert.strictEqual(resCombo.shouldHoldPet, false, 'Record-only mode should never hold pet');
    assert.strictEqual(resCombo.severity, 'high');
    assert.strictEqual(resCombo.plagiarismDetail.holdPet, false);

    // 10. shouldHoldPetForRecord always returns false in record-only mode
    assert.strictEqual(antiCopy.shouldHoldPetForRecord({ plagiarism_flag: '' }), false);
    assert.strictEqual(antiCopy.shouldHoldPetForRecord({
      plagiarism_flag: 'near_duplicate',
      plagiarism_detail: JSON.stringify({ flags: ['near_duplicate'], holdPet: false })
    }), false);
    assert.strictEqual(antiCopy.shouldHoldPetForRecord({
      plagiarism_flag: 'near_duplicate',
      plagiarism_detail: JSON.stringify({ flags: ['same_device', 'near_duplicate'] })
    }), false);
    assert.strictEqual(antiCopy.shouldHoldPetForRecord({
      plagiarism_flag: 'exact_file',
      plagiarism_detail: null
    }), false);
    console.log('✅ 9. 同机+雷同组合强嫌疑与全记录不扣宠物模式校验通过');

    console.log('\n🎉 防抄袭仅记录不扣宠物全部自动化测试通过！');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

run().catch((err) => {
  console.error('❌ 测试失败:', err);
  process.exit(1);
});
