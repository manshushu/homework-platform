const fs = require('fs');
const path = require('path');

const DEFAULT_SOURCE_DIR = 'C:\\Users\\mann\\Desktop\\上课\\卫星课备课\\上课资料';

function parseArgs(argv) {
  const args = { source: DEFAULT_SOURCE_DIR, sb3Source: '', stageOnly: '' };
  for (let i = 2; i < argv.length; i++) {
    if (argv[i] === '--source' && argv[i + 1]) {
      args.source = argv[++i];
    } else if (argv[i] === '--sb3-source' && argv[i + 1]) {
      args.sb3Source = argv[++i];
    } else if (argv[i] === '--stage-only' && argv[i + 1]) {
      args.stageOnly = argv[++i];
    }
  }
  if (!args.sb3Source) {
    const silentCandidate = path.join(args.source, '卫星课_无声版');
    args.sb3Source = fs.existsSync(silentCandidate) ? silentCandidate : args.source;
  }
  return args;
}

function getDocxScore(filePath, filename) {
  let version = 0;
  const vMatch = filename.match(/v(\d+)/i);
  if (vMatch) version = Number(vMatch[1]) || 0;

  let tagScore = 0;
  if (filename.includes('无声版')) tagScore += 8;
  if (filename.includes('修订版')) tagScore += 4;
  if (filename.includes('截图版')) tagScore += 2;
  if (filename.includes('配图版')) tagScore += 2;
  if (filename.includes('选择题')) tagScore += 1;

  const mtimeMs = fs.statSync(filePath).mtimeMs || 0;
  return { version, tagScore, mtimeMs };
}

function pickBestDocxFromDir(dirPath) {
  if (!dirPath || !fs.existsSync(dirPath)) return null;
  const directFiles = fs.readdirSync(dirPath, { withFileTypes: true })
    .filter((f) => f.isFile() && !f.name.startsWith('~$') && path.extname(f.name).toLowerCase() === '.docx');
  if (directFiles.length === 0) return null;

  const candidates = directFiles
    .map((f) => {
      const fullPath = path.join(dirPath, f.name);
      return {
        name: f.name,
        fullPath,
        ext: '.docx',
        rank: getDocxScore(fullPath, f.name)
      };
    })
    .sort((a, b) => {
      if (b.rank.tagScore !== a.rank.tagScore) return b.rank.tagScore - a.rank.tagScore;
      if (b.rank.version !== a.rank.version) return b.rank.version - a.rank.version;
      return b.rank.mtimeMs - a.rank.mtimeMs;
    });
  return candidates[0];
}

function discoverSatelliteLessons(sourceDir, sb3SourceDir) {
  const primaryDir = sb3SourceDir && fs.existsSync(sb3SourceDir) ? sb3SourceDir : sourceDir;
  if (!fs.existsSync(primaryDir)) {
    throw new Error(`未找到卫星课资料目录: ${primaryDir}`);
  }

  const stageDirs = fs.readdirSync(primaryDir, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .sort((a, b) => a.name.localeCompare(b.name, 'en'));

  const lessons = [];
  for (const st of stageDirs) {
    let stagePrefix = '';
    if (/^A阶段/i.test(st.name)) stagePrefix = 'A';
    else if (/^B阶段/i.test(st.name)) stagePrefix = 'B';
    else continue;

    const stPath = path.join(primaryDir, st.name);
    const lessonDirs = fs.readdirSync(stPath, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .sort((a, b) => a.name.localeCompare(b.name, 'en'));

    for (const les of lessonDirs) {
      const m = les.name.match(/^(\d+)[_-](.+)$/);
      if (!m) continue;
      const num = m[1].padStart(2, '0');
      const cleanTitle = m[2].trim().replace(/_/g, '-');
      const lessonCode = `${stagePrefix}${num}`;
      const presetName = `${lessonCode}-${cleanTitle}`;
      const lesPath = path.join(stPath, les.name);
      const fallbackLesPath = sourceDir ? path.join(sourceDir, st.name, les.name) : '';

      // Only read files directly inside the lesson folder (skip 历史文件 and temp files)
      const directFiles = fs.readdirSync(lesPath, { withFileTypes: true })
        .filter((f) => f.isFile() && !f.name.startsWith('~$'));

      let sb3Files = directFiles
        .filter((f) => {
          const ext = path.extname(f.name).toLowerCase();
          return ext === '.sb3' || ext === '.mp';
        })
        .map((f) => ({ name: f.name, fullPath: path.join(lesPath, f.name), ext: path.extname(f.name).toLowerCase() }))
        .sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'));

      const nonStarterSb3 = sb3Files.filter((f) => !f.name.includes('起始项目'));
      if (nonStarterSb3.length > 0) {
        sb3Files = nonStarterSb3;
      }

      const silentSb3 = sb3Files.filter((f) => f.name.includes('无声版'));
      if (silentSb3.length > 0) {
        sb3Files = silentSb3;
      }

      const fixedSb3 = sb3Files.filter((f) => f.name.includes('修正版'));
      if (fixedSb3.length > 0) {
        sb3Files = fixedSb3;
      }

      let docxFiles = [];
      if (stagePrefix === 'A') {
        const bestDocx = pickBestDocxFromDir(lesPath) || pickBestDocxFromDir(fallbackLesPath);
        if (bestDocx) {
          docxFiles = [bestDocx];
        }
      }

      lessons.push({
        stageFolder: st.name,
        lessonFolder: les.name,
        stagePrefix,
        lessonCode,
        presetName,
        selectedFiles: [...sb3Files, ...docxFiles]
      });
    }
  }

  return lessons;
}

function buildLessonPrompt(presetName, sb3Details, hasDocx) {
  const parts = [];
  parts.push(
    `卫星课【${presetName}】：请提交学生本人完成的 Mind+ (.mp) 或 Scratch (.sb3) 程序${hasDocx ? '（如本课布置了学习单，可一并提交 .docx 学习单）' : ''}。`
  );

  if (sb3Details.length === 1) {
    const info = sb3Details[0];
    const activeSprites = (info.sprites || [])
      .filter((s) => s.blockCount > 0 || !s.isStage)
      .map((s) => s.name)
      .filter(Boolean);
    const spriteStr = activeSprites.length > 0 ? activeSprites.slice(0, 6).join('、') : '舞台与角色';
    const varStr = info.variables && info.variables.length > 0
      ? `，涉及变量/列表：${info.variables.slice(0, 6).join('、')}`
      : '';
    parts.push(`参考程序包含角色（${spriteStr}），共约 ${info.blockCount || 0} 个积木${varStr}；核心交互与逻辑应符合本课要求，严禁提交空工程或仅含少量积木的未完成文件。`);
  } else if (sb3Details.length > 1) {
    const subDesc = sb3Details
      .map((d) => `${path.basename(d.name, path.extname(d.name))}(约${d.blockCount || 0}积木)`)
      .join('、');
    parts.push(`本课包含 ${sb3Details.length} 个参考子任务：${subDesc}；学生完成对应任务且核心积木逻辑正确即可。`);
  }

  if (hasDocx) {
    parts.push('若提交 .docx 学习单，应完成探究观察与总结填空，内容不得空白或敷衍。');
  }

  return parts.join('\n');
}

function runStageOnly(lessons, stageDir) {
  fs.mkdirSync(stageDir, { recursive: true });
  let fileCount = 0;
  let totalBytes = 0;

  for (const les of lessons) {
    const destLessonDir = path.join(stageDir, les.stageFolder, les.lessonFolder);
    fs.mkdirSync(destLessonDir, { recursive: true });
    for (const f of les.selectedFiles) {
      const dst = path.join(destLessonDir, f.name);
      fs.copyFileSync(f.fullPath, dst);
      fileCount += 1;
      totalBytes += fs.statSync(dst).size;
    }
  }

  console.log(JSON.stringify({
    mode: 'stage-only',
    lessons: lessons.length,
    stagedFiles: fileCount,
    totalMB: Number((totalBytes / 1024 / 1024).toFixed(2)),
    stageDir: path.resolve(stageDir)
  }, null, 2));
}

function runImport(lessons) {
  const db = require('../server/db');
  const homeworkChecker = require('../server/utils/homeworkChecker');

  const satRefDir = path.join(db.referencesDir, 'satellite');
  fs.mkdirSync(satRefDir, { recursive: true });

  const existingSatFiles = fs.readdirSync(satRefDir, { withFileTypes: true })
    .filter((d) => d.isFile())
    .map((d) => d.name);

  let totalSb3 = 0;
  let totalDocx = 0;
  let missingFiles = 0;
  let removedStale = 0;

  for (const les of lessons) {
    const refEntries = [];
    const sb3Details = [];
    let hasDocx = false;
    const prefix = `${les.lessonCode}_`;
    const keepStoredNames = new Set(les.selectedFiles.map((f) => `${prefix}${f.name}`));

    for (const oldName of existingSatFiles) {
      if (oldName.startsWith(prefix) && !keepStoredNames.has(oldName)) {
        const oldPath = path.join(satRefDir, oldName);
        if (fs.existsSync(oldPath)) {
          fs.unlinkSync(oldPath);
          removedStale += 1;
        }
      }
    }

    les.selectedFiles.forEach((f, idx) => {
      const storedBase = `${les.lessonCode}_${f.name}`;
      const destPath = path.join(satRefDir, storedBase);
      if (path.resolve(f.fullPath) !== path.resolve(destPath)) {
        fs.copyFileSync(f.fullPath, destPath);
      }
      const size = fs.statSync(destPath).size;
      const ext = f.ext.toLowerCase();

      refEntries.push({
        id: `ref_${les.lessonCode}_${idx}_${ext.slice(1)}`,
        originalName: f.name,
        storedName: `satellite/${storedBase}`,
        filePath: destPath,
        fileSize: size,
        ext
      });

      if (ext === '.sb3' || ext === '.mp') {
        totalSb3 += 1;
        const summary = homeworkChecker.extractFileSummary(destPath, f.name);
        if (!summary.isValid) {
          throw new Error(`参考程序解析失败: ${les.presetName} -> ${f.name}: ${summary.error}`);
        }
        sb3Details.push({
          name: f.name,
          blockCount: summary.blockCount || 0,
          sprites: summary.sprites || [],
          variables: summary.variables || []
        });
      } else if (ext === '.docx') {
        totalDocx += 1;
        hasDocx = true;
      }
    });

    const prompt = buildLessonPrompt(les.presetName, sb3Details, hasDocx);
    const allowedExts = hasDocx ? '.mp,.sb3,.docx' : '.mp,.sb3';

    const saved = db.saveLessonPreset({
      name: les.presetName,
      prompt,
      allowed_exts: allowedExts,
      min_file_size: 100,
      reference_files: refEntries
    });

    for (const ref of saved.reference_files || []) {
      if (!ref.filePath || !fs.existsSync(ref.filePath)) {
        missingFiles += 1;
      }
    }
  }

  const allPresets = db.getLessonPresets();
  const satPresets = allPresets.filter((p) => /^[AB]\d{2}-/.test(p.name));

  console.log(JSON.stringify({
    mode: 'import',
    lessonsProcessed: lessons.length,
    totalSb3,
    totalDocx,
    removedStale,
    missingFiles,
    satellitePresetsInDb: satPresets.length,
    totalPresetsInDb: allPresets.length,
    firstThree: satPresets.slice(0, 3).map((p) => p.name),
    lastThree: satPresets.slice(-3).map((p) => p.name)
  }, null, 2));

  if (missingFiles > 0) {
    throw new Error(`检测到 ${missingFiles} 个参考文件路径不存在`);
  }
}

function main() {
  const args = parseArgs(process.argv);
  const lessons = discoverSatelliteLessons(args.source, args.sb3Source);
  if (lessons.length === 0) {
    throw new Error(`在目录中未发现 A阶段/B阶段 课程文件夹: ${args.sb3Source || args.source}`);
  }
  if (args.stageOnly) {
    runStageOnly(lessons, args.stageOnly);
  } else {
    runImport(lessons);
  }
}

main();
