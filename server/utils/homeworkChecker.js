const fs = require('fs');
const path = require('path');
const AdmZip = require('adm-zip');
const XLSX = require('xlsx');

const IMAGE_EXTS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp']);
const CODE_EXTS = new Set(['.py', '.html', '.htm', '.css', '.js', '.txt', '.md', '.json', '.xml', '.c', '.cpp', '.ino']);

function decodeXmlEntities(str) {
  return String(str || '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/&#(\d+);/g, (_, num) => String.fromCharCode(Number(num)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
}

function stripXmlTags(xml) {
  return decodeXmlEntities(String(xml || '').replace(/<[^>]+>/g, ''));
}

function parseProjectJson(projectData) {
  const targets = [];
  if (Array.isArray(projectData?.targets)) {
    targets.push(...projectData.targets);
  }
  if (projectData && typeof projectData === 'object') {
    for (const key of Object.keys(projectData)) {
      if (/^page\d+$/i.test(key) && Array.isArray(projectData[key]?.targets)) {
        targets.push(...projectData[key].targets);
      }
    }
  }

  const sprites = [];
  const opcodeCounts = {};
  const variables = [];
  const stringLiterals = [];
  let blockCount = 0;

  for (const target of targets) {
    const blocks = target?.blocks && typeof target.blocks === 'object' ? target.blocks : {};
    const blockKeys = Object.keys(blocks);
    let targetBlockCount = 0;

    for (const key of blockKeys) {
      const blk = blocks[key];
      if (!blk || typeof blk !== 'object') continue;
      if (blk.opcode) {
        blockCount += 1;
        targetBlockCount += 1;
        opcodeCounts[blk.opcode] = (opcodeCounts[blk.opcode] || 0) + 1;
      }
      if (blk.fields && typeof blk.fields === 'object') {
        for (const fieldVal of Object.values(blk.fields)) {
          if (Array.isArray(fieldVal) && fieldVal[0] !== undefined && fieldVal[0] !== null) {
            const textVal = String(fieldVal[0]).trim();
            if (textVal && textVal.length <= 80) stringLiterals.push(textVal);
          }
        }
      }
      if (blk.inputs && typeof blk.inputs === 'object') {
        for (const inputVal of Object.values(blk.inputs)) {
          if (Array.isArray(inputVal) && Array.isArray(inputVal[1]) && inputVal[1][1] !== undefined) {
            const lit = String(inputVal[1][1]).trim();
            if (lit && lit.length <= 80) stringLiterals.push(lit);
          }
        }
      }
    }

    if (target?.variables && typeof target.variables === 'object') {
      for (const v of Object.values(target.variables)) {
        if (Array.isArray(v) && v[0]) variables.push(String(v[0]));
      }
    }
    if (target?.lists && typeof target.lists === 'object') {
      for (const l of Object.values(target.lists)) {
        if (Array.isArray(l) && l[0]) variables.push(`[列表]${String(l[0])}`);
      }
    }

    sprites.push({
      name: target?.name || (target?.isStage ? '舞台' : '角色'),
      isStage: Boolean(target?.isStage),
      blockCount: targetBlockCount
    });
  }

  return {
    sprites,
    blockCount,
    opcodeCounts,
    opcodes: Object.keys(opcodeCounts),
    variables: Array.from(new Set(variables)),
    stringLiterals: Array.from(new Set(stringLiterals)).slice(0, 60)
  };
}

function extractMindPlusSummary(filePath, fileSize) {
  const buf = fs.readFileSync(filePath);
  const isZipHeader = buf.length >= 4 && buf[0] === 0x50 && buf[1] === 0x4b;

  if (isZipHeader) {
    try {
      const zip = new AdmZip(filePath);
      const entries = zip.getEntries();
      const entryNames = entries.map((e) => e.entryName);
      const codeSnippets = [];
      let projectParsed = null;

      for (const entry of entries) {
        if (entry.isDirectory) continue;
        const lower = entry.entryName.toLowerCase();
        if (lower === 'project.json' || lower.endsWith('/project.json')) {
          try {
            const jsonText = entry.getData().toString('utf8');
            const parsed = JSON.parse(jsonText);
            projectParsed = parseProjectJson(parsed);
          } catch (e) {
            // ignore malformed project.json and continue checking code files
          }
        } else if (/\.(py|cpp|c|ino|js|ts|txt|json)$/i.test(lower) && entry.header.size < 256 * 1024) {
          if (lower.endsWith('.json') && !/(code|python|arduino|mindplus|config)/i.test(lower)) continue;
          const text = entry.getData().toString('utf8').replace(/^\uFEFF/, '').trim();
          if (text) {
            codeSnippets.push({
              filename: entry.entryName,
              content: text.slice(0, 8000),
              lines: text.split(/\r?\n/).filter((l) => l.trim()).length
            });
          }
        }
      }

      const parsed = projectParsed || {
        sprites: [],
        blockCount: 0,
        opcodeCounts: {},
        opcodes: [],
        variables: [],
        stringLiterals: []
      };
      const codeLines = codeSnippets.reduce((sum, s) => sum + s.lines, 0);
      const topOpcodes = Object.entries(parsed.opcodeCounts)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 25)
        .map(([op, count]) => `${op}(${count})`);

      const previewParts = [];
      if (parsed.sprites.length > 0) {
        previewParts.push(`角色/设备: ${parsed.sprites.map((s) => `${s.name}(${s.blockCount}积木)`).join(', ')}`);
      }
      previewParts.push(`总积木数: ${parsed.blockCount}, 积木种类: ${parsed.opcodes.length}`);
      if (parsed.variables.length > 0) {
        previewParts.push(`变量/列表: ${parsed.variables.join(', ')}`);
      }
      if (topOpcodes.length > 0) {
        previewParts.push(`主要积木: ${topOpcodes.join(', ')}`);
      }
      if (codeSnippets.length > 0) {
        previewParts.push(`内嵌代码:\n${codeSnippets.map((c) => `--- ${c.filename} ---\n${c.content.slice(0, 2000)}`).join('\n')}`);
      }

      return {
        kind: 'mindplus',
        isValid: Boolean(projectParsed || codeSnippets.length > 0 || entryNames.length > 0),
        fileSize,
        entries: entryNames.slice(0, 40),
        sprites: parsed.sprites,
        blockCount: parsed.blockCount,
        opcodes: parsed.opcodes,
        opcodeCounts: parsed.opcodeCounts,
        variables: parsed.variables,
        stringLiterals: parsed.stringLiterals,
        codeSnippets,
        codeLines,
        previewText: previewParts.join('\n')
      };
    } catch (err) {
      return {
        kind: 'mindplus',
        isValid: false,
        error: 'Mind+ (.mp) 压缩包损坏，无法解析',
        fileSize,
        blockCount: 0,
        opcodes: [],
        opcodeCounts: {},
        codeSnippets: [],
        codeLines: 0,
        previewText: ''
      };
    }
  }

  // Fallback: direct JSON or XML project format
  const rawText = buf.toString('utf8').replace(/^\uFEFF/, '').trim();
  if (rawText.startsWith('{')) {
    try {
      const parsedJson = JSON.parse(rawText);
      const parsed = parseProjectJson(parsedJson);
      return {
        kind: 'mindplus',
        isValid: true,
        fileSize,
        entries: ['project.json'],
        ...parsed,
        codeSnippets: [],
        codeLines: 0,
        previewText: `总积木数: ${parsed.blockCount}, 积木种类: ${parsed.opcodes.join(', ')}`
      };
    } catch (e) {
      // fall through
    }
  }

  const xmlOpcodes = Array.from(rawText.matchAll(/<block[^>]+type=["']([^"']+)["']/gi)).map((m) => m[1]);
  if (xmlOpcodes.length > 0) {
    const opcodeCounts = {};
    xmlOpcodes.forEach((op) => { opcodeCounts[op] = (opcodeCounts[op] || 0) + 1; });
    return {
      kind: 'mindplus',
      isValid: true,
      fileSize,
      entries: ['xml'],
      sprites: [],
      blockCount: xmlOpcodes.length,
      opcodes: Object.keys(opcodeCounts),
      opcodeCounts,
      variables: [],
      stringLiterals: [],
      codeSnippets: [{ filename: 'raw.xml', content: rawText.slice(0, 4000), lines: rawText.split(/\r?\n/).length }],
      codeLines: rawText.split(/\r?\n/).length,
      previewText: `XML积木数: ${xmlOpcodes.length}, 积木类型: ${Object.keys(opcodeCounts).join(', ')}`
    };
  }

  return {
    kind: 'mindplus',
    isValid: false,
    error: '不是有效的 Mind+ (.mp) 工程文件',
    fileSize,
    blockCount: 0,
    opcodes: [],
    opcodeCounts: {},
    codeSnippets: [],
    codeLines: 0,
    previewText: ''
  };
}

function extractDocxSummary(filePath, fileSize) {
  try {
    const zip = new AdmZip(filePath);
    const docEntry = zip.getEntry('word/document.xml');
    if (!docEntry) {
      return {
        kind: 'docx',
        isValid: false,
        error: '无效的 Word (.docx) 文件：缺少正文结构',
        fileSize,
        paragraphs: [],
        tables: [],
        mediaCount: 0,
        charCount: 0,
        plainText: ''
      };
    }

    const xml = docEntry.getData().toString('utf8');
    const mediaCount = zip.getEntries().filter((e) => !e.isDirectory && /^word\/media\//i.test(e.entryName)).length;

    const tables = [];
    const tableMatches = xml.match(/<w:tbl[\s\S]*?<\/w:tbl>/g) || [];
    for (const tblXml of tableMatches) {
      const rows = [];
      const rowMatches = tblXml.match(/<w:tr[\s\S]*?<\/w:tr>/g) || [];
      for (const rowXml of rowMatches.slice(0, 40)) {
        const cells = [];
        const cellMatches = rowXml.match(/<w:tc[\s\S]*?<\/w:tc>/g) || [];
        for (const cellXml of cellMatches.slice(0, 15)) {
          const text = stripXmlTags(cellXml.replace(/<\/w:p>/g, '\n')).trim();
          cells.push(text);
        }
        if (cells.length > 0) rows.push(cells);
      }
      if (rows.length > 0) tables.push(rows);
    }

    const xmlWithoutTables = xml.replace(/<w:tbl[\s\S]*?<\/w:tbl>/g, '');
    const paragraphs = [];
    const pMatches = xmlWithoutTables.match(/<w:p[\s>][\s\S]*?<\/w:p>/g) || [];
    for (const pXml of pMatches) {
      const text = stripXmlTags(pXml.replace(/<w:tab\/>/g, '  ').replace(/<w:br\/>/g, '\n')).replace(/\s+/g, ' ').trim();
      if (text) paragraphs.push(text);
    }

    const tableText = tables.map((rows) => rows.map((r) => r.join(' | ')).join('\n')).join('\n');
    const plainText = [paragraphs.join('\n'), tableText].filter(Boolean).join('\n').trim();
    const charCount = plainText.replace(/\s+/g, '').length;

    return {
      kind: 'docx',
      isValid: true,
      fileSize,
      paragraphs: paragraphs.slice(0, 200),
      tables: tables.slice(0, 10),
      tableCount: tables.length,
      mediaCount,
      charCount,
      plainText: plainText.slice(0, 16000),
      previewText: plainText.slice(0, 6000)
    };
  } catch (err) {
    return {
      kind: 'docx',
      isValid: false,
      error: 'Word (.docx) 文件损坏或为旧版加密格式',
      fileSize,
      paragraphs: [],
      tables: [],
      mediaCount: 0,
      charCount: 0,
      plainText: ''
    };
  }
}

function extractPptxSummary(filePath, fileSize) {
  try {
    const zip = new AdmZip(filePath);
    const slideEntries = zip.getEntries()
      .filter((e) => !e.isDirectory && /^ppt\/slides\/slide\d+\.xml$/i.test(e.entryName))
      .sort((a, b) => {
        const na = parseInt(a.entryName.match(/slide(\d+)\.xml/i)?.[1] || '0', 10);
        const nb = parseInt(b.entryName.match(/slide(\d+)\.xml/i)?.[1] || '0', 10);
        return na - nb;
      });
    const mediaCount = zip.getEntries().filter((e) => !e.isDirectory && /^ppt\/media\//i.test(e.entryName)).length;

    const slides = slideEntries.slice(0, 40).map((entry, idx) => {
      const xml = entry.getData().toString('utf8');
      const texts = Array.from(xml.matchAll(/<a:t[^>]*>([\s\S]*?)<\/a:t>/g))
        .map((m) => decodeXmlEntities(m[1]).trim())
        .filter(Boolean);
      return {
        index: idx + 1,
        texts
      };
    });

    const plainText = slides.map((s) => `第${s.index}页: ${s.texts.join(' ')}`).join('\n');
    return {
      kind: 'pptx',
      isValid: slideEntries.length > 0,
      error: slideEntries.length > 0 ? '' : '未检测到幻灯片页面',
      fileSize,
      slideCount: slideEntries.length,
      mediaCount,
      slides,
      charCount: plainText.replace(/\s+/g, '').length,
      plainText: plainText.slice(0, 12000),
      previewText: plainText.slice(0, 6000)
    };
  } catch (err) {
    return {
      kind: 'pptx',
      isValid: false,
      error: 'PPT (.pptx) 文件损坏或无法读取',
      fileSize,
      slideCount: 0,
      mediaCount: 0,
      slides: [],
      charCount: 0,
      plainText: ''
    };
  }
}

function extractExcelSummary(filePath, fileSize) {
  try {
    const wb = XLSX.readFile(filePath, { cellDates: true });
    const sheetNames = wb.SheetNames || [];
    const sheets = [];
    let nonEmptyCells = 0;

    for (const name of sheetNames.slice(0, 3)) {
      const ws = wb.Sheets[name];
      const rows = XLSX.utils.sheet_to_json(ws, { header: 1, defval: '' });
      const trimmedRows = rows.slice(0, 40).map((r) => (Array.isArray(r) ? r.slice(0, 15).map((v) => String(v ?? '')) : []));
      for (const row of rows) {
        if (!Array.isArray(row)) continue;
        for (const cell of row) {
          if (String(cell ?? '').trim()) nonEmptyCells += 1;
        }
      }
      sheets.push({
        name,
        totalRows: rows.length,
        rows: trimmedRows
      });
    }

    const previewText = sheets
      .map((s) => `[${s.name}]\n` + s.rows.slice(0, 15).map((r) => r.join(' | ')).join('\n'))
      .join('\n\n');

    return {
      kind: 'xlsx',
      isValid: sheetNames.length > 0,
      fileSize,
      sheetNames,
      sheets,
      nonEmptyCells,
      previewText: previewText.slice(0, 8000)
    };
  } catch (err) {
    return {
      kind: 'xlsx',
      isValid: false,
      error: '表格文件读取失败',
      fileSize,
      sheetNames: [],
      sheets: [],
      nonEmptyCells: 0,
      previewText: ''
    };
  }
}

function extractFileSummary(filePath, originalName = '') {
  const ext = path.extname(originalName || filePath || '').toLowerCase();
  if (!filePath || !fs.existsSync(filePath)) {
    return { kind: 'missing', ext, isValid: false, error: '文件不存在', fileSize: 0, previewText: '' };
  }
  const stat = fs.statSync(filePath);
  const fileSize = Number(stat.size) || 0;

  if (ext === '.mp' || ext === '.sb3') {
    return { ...extractMindPlusSummary(filePath, fileSize), ext };
  }
  if (ext === '.docx') {
    return { ...extractDocxSummary(filePath, fileSize), ext };
  }
  if (ext === '.pptx') {
    return { ...extractPptxSummary(filePath, fileSize), ext };
  }
  if (ext === '.xlsx' || ext === '.xls' || ext === '.csv') {
    return { ...extractExcelSummary(filePath, fileSize), ext };
  }
  if (IMAGE_EXTS.has(ext)) {
    return {
      kind: 'image',
      ext,
      isValid: fileSize >= 64,
      fileSize,
      previewText: `图片文件 (${ext}, ${fileSize} 字节)`
    };
  }
  if (ext === '.pdf') {
    const header = fs.readFileSync(filePath, { length: 8 }).toString('utf8', 0, 5);
    return {
      kind: 'pdf',
      ext,
      isValid: fileSize >= 100 && header.startsWith('%PDF'),
      error: header.startsWith('%PDF') ? '' : 'PDF 文件头无效',
      fileSize,
      previewText: `PDF 文档 (${fileSize} 字节)`
    };
  }
  if (CODE_EXTS.has(ext)) {
    const raw = fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '');
    const lines = raw.split(/\r?\n/);
    const nonEmptyLines = lines.filter((l) => l.trim()).length;
    return {
      kind: ext === '.html' || ext === '.htm' ? 'html' : 'code',
      ext,
      isValid: true,
      fileSize,
      lineCount: lines.length,
      nonEmptyLines,
      codeText: raw.slice(0, 64000),
      previewText: raw.slice(0, 8000)
    };
  }

  return {
    kind: 'other',
    ext,
    isValid: fileSize > 0,
    fileSize,
    previewText: `${originalName || path.basename(filePath)} (${fileSize} 字节)`
  };
}

function tokenizeText(text) {
  const clean = String(text || '').toLowerCase().replace(/[^\u4e00-\u9fa5a-z0-9]+/g, ' ').trim();
  if (!clean) return [];
  const tokens = new Set();
  for (const part of clean.split(/\s+/)) {
    if (!part) continue;
    if (/^[a-z0-9]+$/.test(part)) {
      if (part.length >= 2) tokens.add(part);
    } else {
      // Chinese 2-char shingles for robust overlap without external tokenizer
      if (part.length <= 2) {
        tokens.add(part);
      } else {
        for (let i = 0; i <= part.length - 2; i++) {
          tokens.add(part.slice(i, i + 2));
        }
      }
    }
  }
  return Array.from(tokens);
}

function computeTokenOverlap(studentText, refText) {
  const refTokens = tokenizeText(refText);
  if (refTokens.length === 0) return 1;
  const stuSet = new Set(tokenizeText(studentText));
  let matched = 0;
  for (const t of refTokens) {
    if (stuSet.has(t)) matched += 1;
  }
  return matched / refTokens.length;
}

function scoreToCheckStatus(score) {
  const n = Math.max(0, Math.min(100, Math.round(Number(score) || 0)));
  if (n >= 85) return 'excellent';
  if (n >= 75) return 'good';
  if (n >= 60) return 'passed';
  return 'needs_revision';
}

function getCheckStatusText(status) {
  if (status === 'excellent') return '优秀';
  if (status === 'good') return '良好';
  if (status === 'passed') return '合格';
  return '待修改';
}

function runLocalRuleCheck(submissionSummary, refSummaries = [], config = {}) {
  const minFileSize = Math.max(0, Number(config.minFileSize) || 100);
  if (!submissionSummary || submissionSummary.fileSize < minFileSize) {
    return {
      status: 'needs_revision',
      source: 'rule',
      score: 20,
      feedback: `文件过小（不足 ${minFileSize} 字节），疑似空文件，请重新保存后再交`,
      detail: { reason: 'file_too_small', fileSize: submissionSummary?.fileSize || 0 }
    };
  }

  if (submissionSummary.isValid === false) {
    return {
      status: 'needs_revision',
      source: 'rule',
      score: 15,
      feedback: submissionSummary.error || '文件格式异常或已损坏，请检查后再提交',
      detail: { reason: 'invalid_format' }
    };
  }

  const kind = submissionSummary.kind;

  if (kind === 'mindplus') {
    const mpRefs = refSummaries.filter((r) => r.kind === 'mindplus' && r.isValid);
    const hasContent = submissionSummary.blockCount >= 2 || submissionSummary.codeLines >= 2;
    if (!hasContent) {
      return {
        status: 'needs_revision',
        source: 'rule',
        score: 25,
        feedback: '未检测到有效积木或代码，请完成编程后再提交',
        detail: { blockCount: submissionSummary.blockCount, codeLines: submissionSummary.codeLines }
      };
    }

    if (mpRefs.length > 0) {
      let bestCoverage = 0;
      let bestRef = mpRefs[0];
      let matchedOps = [];
      let missingOps = [];

      for (const ref of mpRefs) {
        let opCov = 0;
        if (ref.opcodes.length > 0) {
          const stuSet = new Set(submissionSummary.opcodes);
          const matched = ref.opcodes.filter((op) => stuSet.has(op));
          const missing = ref.opcodes.filter((op) => !stuSet.has(op));
          opCov = matched.length / ref.opcodes.length;
          if (opCov >= bestCoverage) {
            bestCoverage = opCov;
            bestRef = ref;
            matchedOps = matched;
            missingOps = missing;
          }
        }
        if (ref.codeSnippets?.length > 0 && submissionSummary.codeSnippets?.length > 0) {
          const refCode = ref.codeSnippets.map((c) => c.content).join('\n');
          const stuCode = submissionSummary.codeSnippets.map((c) => c.content).join('\n');
          const codeCov = computeTokenOverlap(stuCode, refCode);
          if (codeCov > bestCoverage) {
            bestCoverage = codeCov;
            bestRef = ref;
          }
        }
      }

      const pct = Math.round(bestCoverage * 100);
      if (bestCoverage < 0.35) {
        return {
          status: 'needs_revision',
          source: 'rule',
          score: Math.max(30, Math.round(30 + bestCoverage * 50)),
          feedback: `核心积木匹配度仅 ${pct}%（共 ${submissionSummary.blockCount} 个积木），与参考程序差异较大`,
          detail: {
            coveragePct: pct,
            blockCount: submissionSummary.blockCount,
            refBlockCount: bestRef.blockCount,
            matchedCount: matchedOps.length,
            missingOpcodes: missingOps.slice(0, 8)
          }
        };
      }

      const healthyBlockCount = submissionSummary.blockCount >= Math.max(2, Math.floor((bestRef.blockCount || 4) * 0.6));
      let score = 68;
      if (bestCoverage >= 0.85 && healthyBlockCount) {
        score = Math.min(95, Math.round(85 + (bestCoverage - 0.85) * 66));
      } else if (bestCoverage >= 0.65 && healthyBlockCount) {
        score = Math.min(84, Math.round(75 + (bestCoverage - 0.65) * 45));
      } else {
        score = Math.min(74, Math.max(62, Math.round(62 + (bestCoverage - 0.35) * 24)));
      }
      const status = scoreToCheckStatus(score);

      return {
        status,
        source: 'rule',
        score,
        feedback: `积木与结构匹配度 ${pct}%（共 ${submissionSummary.blockCount} 个积木），完成度${getCheckStatusText(status)}`,
        detail: {
          coveragePct: pct,
          blockCount: submissionSummary.blockCount,
          refBlockCount: bestRef.blockCount,
          matchedCount: matchedOps.length,
          missingOpcodes: missingOps.slice(0, 6)
        }
      };
    }

    return {
      status: 'passed',
      source: 'rule',
      score: 72,
      feedback: `检测到 ${submissionSummary.blockCount} 个积木${submissionSummary.codeLines ? `、${submissionSummary.codeLines} 行代码` : ''}，基础检查合格`,
      detail: { blockCount: submissionSummary.blockCount, opcodeCount: submissionSummary.opcodes.length }
    };
  }

  if (kind === 'docx') {
    const hasMeaningfulContent = submissionSummary.charCount >= 8 || submissionSummary.mediaCount >= 1;
    if (!hasMeaningfulContent) {
      return {
        status: 'needs_revision',
        source: 'rule',
        score: 25,
        feedback: 'Word 文档内容几乎为空，请完成作答后再提交',
        detail: { charCount: submissionSummary.charCount, mediaCount: submissionSummary.mediaCount }
      };
    }

    const docRefs = refSummaries.filter((r) => r.kind === 'docx' && r.isValid && r.plainText);
    if (docRefs.length > 0) {
      let bestOverlap = 0;
      let bestRef = docRefs[0];
      for (const ref of docRefs) {
        const ov = computeTokenOverlap(submissionSummary.plainText, ref.plainText);
        if (ov >= bestOverlap) {
          bestOverlap = ov;
          bestRef = ref;
        }
      }
      const pct = Math.round(bestOverlap * 100);
      if (bestRef.charCount > 20 && bestOverlap < 0.12 && submissionSummary.charCount < bestRef.charCount * 0.25 && submissionSummary.mediaCount === 0) {
        return {
          status: 'needs_revision',
          source: 'rule',
          score: Math.max(35, Math.round(35 + bestOverlap * 80)),
          feedback: `答题内容过少（${submissionSummary.charCount} 字）或要点匹配度偏低（${pct}%），请完善后再交`,
          detail: { overlapPct: pct, charCount: submissionSummary.charCount, refCharCount: bestRef.charCount }
        };
      }
      const enoughLength = submissionSummary.charCount >= Math.max(20, Math.floor((bestRef.charCount || 0) * 0.6));
      let score = 68;
      if (bestOverlap >= 0.75 && enoughLength) {
        score = Math.min(95, Math.round(85 + (bestOverlap - 0.75) * 40));
      } else if (bestOverlap >= 0.45 && (enoughLength || submissionSummary.charCount >= 16)) {
        score = Math.min(84, Math.round(75 + (bestOverlap - 0.45) * 30));
      } else {
        score = Math.min(74, Math.max(64, Math.round(64 + bestOverlap * 22)));
      }
      const status = scoreToCheckStatus(score);
      return {
        status,
        source: 'rule',
        score,
        feedback: `已作答 ${submissionSummary.charCount} 字，与参考要点匹配度 ${pct}%，完成度${getCheckStatusText(status)}`,
        detail: { overlapPct: pct, charCount: submissionSummary.charCount, mediaCount: submissionSummary.mediaCount }
      };
    }

    return {
      status: 'passed',
      source: 'rule',
      score: 72,
      feedback: `Word 文档内容完整（${submissionSummary.charCount} 字${submissionSummary.mediaCount ? `，含 ${submissionSummary.mediaCount} 张图片` : ''}），检查合格`,
      detail: { charCount: submissionSummary.charCount, mediaCount: submissionSummary.mediaCount }
    };
  }

  if (kind === 'pptx') {
    const ok = submissionSummary.slideCount >= 1 && (submissionSummary.charCount >= 8 || submissionSummary.mediaCount >= 1);
    return ok
      ? { status: 'passed', source: 'rule', score: 72, feedback: `PPT 共 ${submissionSummary.slideCount} 页，内容非空，检查合格`, detail: { slideCount: submissionSummary.slideCount } }
      : { status: 'needs_revision', source: 'rule', score: 25, feedback: 'PPT 幻灯片缺少文字或图片内容，请完善后再交', detail: { slideCount: submissionSummary.slideCount } };
  }

  if (kind === 'xlsx') {
    const ok = submissionSummary.nonEmptyCells >= 2;
    return ok
      ? { status: 'passed', source: 'rule', score: 72, feedback: `表格共检测到 ${submissionSummary.nonEmptyCells} 个有效单元格，检查合格`, detail: { nonEmptyCells: submissionSummary.nonEmptyCells } }
      : { status: 'needs_revision', source: 'rule', score: 25, feedback: '表格中有效数据过少，请填好后再提交', detail: { nonEmptyCells: submissionSummary.nonEmptyCells } };
  }

  if (kind === 'code' || kind === 'html') {
    const ok = submissionSummary.nonEmptyLines >= 2;
    if (!ok) {
      return { status: 'needs_revision', source: 'rule', score: 25, feedback: '代码/网页有效行数不足 2 行，请完成后再提交', detail: { nonEmptyLines: submissionSummary.nonEmptyLines } };
    }
    const codeRefs = refSummaries.filter((r) => (r.kind === 'code' || r.kind === 'html') && r.codeText);
    if (codeRefs.length > 0) {
      const ov = Math.max(...codeRefs.map((r) => computeTokenOverlap(submissionSummary.codeText, r.codeText)));
      const pct = Math.round(ov * 100);
      if (ov < 0.15 && submissionSummary.nonEmptyLines < 4) {
        return { status: 'needs_revision', source: 'rule', score: 45, feedback: `代码内容过少且与参考要点差异较大（${pct}%）`, detail: { overlapPct: pct } };
      }
      let score = 68;
      if (ov >= 0.85 && submissionSummary.nonEmptyLines >= 4) {
        score = Math.min(95, Math.round(85 + (ov - 0.85) * 66));
      } else if (ov >= 0.6 && submissionSummary.nonEmptyLines >= 3) {
        score = Math.min(84, Math.round(75 + (ov - 0.6) * 36));
      } else {
        score = Math.min(74, Math.max(64, Math.round(64 + ov * 16)));
      }
      const status = scoreToCheckStatus(score);
      return { status, source: 'rule', score, feedback: `代码共 ${submissionSummary.nonEmptyLines} 行，完成度${getCheckStatusText(status)}`, detail: { overlapPct: pct } };
    }
    return { status: 'passed', source: 'rule', score: 72, feedback: `代码共 ${submissionSummary.nonEmptyLines} 行，基础检查合格`, detail: { nonEmptyLines: submissionSummary.nonEmptyLines } };
  }

  return {
    status: 'passed',
    source: 'rule',
    score: 72,
    feedback: '文件格式与大小检查合格',
    detail: { fileSize: submissionSummary.fileSize }
  };
}

const GEMINI_DEFAULT_ENDPOINT = 'https://generativelanguage.googleapis.com/v1beta';
const GEMINI_DEFAULT_MODEL = 'gemini-2.5-flash';
const OPENAI_DEFAULT_MODEL = 'gpt-4o-mini';

const aiPoolCursors = new Map();
const aiSlotCooldowns = new Map();

function resetAiPoolState() {
  aiPoolCursors.clear();
  aiSlotCooldowns.clear();
}

function normalizePriority(val) {
  const n = parseInt(val, 10);
  if (!Number.isFinite(n) || n < 1) return 1;
  return Math.min(9, n);
}

function parseApiKeys(raw) {
  const list = Array.isArray(raw)
    ? raw
    : String(raw || '').split(/[\r\n,;，；]+/);
  const seen = new Set();
  const keys = [];
  for (const item of list) {
    const k = String(item || '').trim();
    if (!k || seen.has(k)) continue;
    seen.add(k);
    keys.push(k);
  }
  return keys;
}

function maskApiKey(key) {
  const s = String(key || '').trim();
  if (!s) return '';
  if (s.length <= 8) return `${s.slice(0, 2)}****`;
  return `${s.slice(0, 4)}****${s.slice(-4)}`;
}

function normalizeAiChannel(ch = {}, idx = 0) {
  const provider = ch.provider === 'gemini' ? 'gemini' : 'openai_compatible';
  const endpoint = String(ch.endpoint || '').trim() || (provider === 'gemini' ? GEMINI_DEFAULT_ENDPOINT : '');
  const model = String(ch.model || '').trim() || (provider === 'gemini' ? GEMINI_DEFAULT_MODEL : OPENAI_DEFAULT_MODEL);
  const apiKeys = parseApiKeys(ch.apiKeys !== undefined ? ch.apiKeys : ch.apiKeysText);
  const id = String(ch.id || `ch_${idx + 1}`).trim();
  const name = String(ch.name || '').trim() || (provider === 'gemini' ? `Gemini 渠道 ${idx + 1}` : `OpenAI兼容渠道 ${idx + 1}`);
  const enabled = ch.enabled !== false;
  const priority = normalizePriority(ch.priority);
  return { id, name, enabled, priority, provider, endpoint, model, apiKeys };
}

function normalizeAiChannels(config = {}, opts = {}) {
  const includeDisabled = Boolean(opts.includeDisabled);
  const channels = [];

  if (Array.isArray(config.aiChannels) && config.aiChannels.length > 0) {
    config.aiChannels.forEach((ch, idx) => {
      channels.push(normalizeAiChannel(ch, idx));
    });
  } else {
    const provider = config.aiProvider === 'gemini' ? 'gemini' : 'openai_compatible';
    const rawKeys = parseApiKeys(config.aiApiKey || '');
    const envKey = provider === 'gemini'
      ? (process.env.GEMINI_API_KEY || '')
      : (process.env.OPENAI_API_KEY || process.env.GEMINI_API_KEY || '');
    const apiKeys = rawKeys.length > 0 ? rawKeys : parseApiKeys(envKey);
    const endpoint = String(config.aiEndpoint || '').trim() || (provider === 'gemini' ? GEMINI_DEFAULT_ENDPOINT : '');
    const model = String(config.aiModel || '').trim() || (provider === 'gemini' ? GEMINI_DEFAULT_MODEL : OPENAI_DEFAULT_MODEL);
    if (apiKeys.length > 0 || endpoint) {
      channels.push({
        id: 'legacy_default',
        name: provider === 'gemini' ? 'Gemini 默认渠道' : 'OpenAI兼容默认渠道',
        enabled: true,
        priority: 1,
        provider,
        endpoint,
        model,
        apiKeys
      });
    }
  }

  const slots = [];
  for (const ch of channels) {
    if (!includeDisabled && !ch.enabled) continue;
    if (!ch.endpoint || ch.apiKeys.length === 0) continue;
    ch.apiKeys.forEach((apiKey, kIdx) => {
      slots.push({
        slotId: `${ch.id}#${kIdx}`,
        channelId: ch.id,
        channelName: ch.name,
        priority: ch.priority,
        provider: ch.provider,
        endpoint: ch.endpoint,
        model: ch.model,
        apiKey,
        keyIndex: kIdx,
        keyMasked: maskApiKey(apiKey)
      });
    });
  }
  return slots;
}

function classifyAiCooldownMs(err) {
  const status = Number(err?.statusCode) || 0;
  const msg = String(err?.message || '').toLowerCase();
  if (status === 429 || /429|rate.?limit|quota|resource_exhausted|too many requests|rpm|tpm|rpd/.test(msg)) {
    return /daily|day|per day|rpd|exhausted/.test(msg) ? 180000 : 60000;
  }
  if (status === 401 || status === 403 || /401|403|invalid.?api.?key|api.?key.?not.?valid|unauthorized|permission|insufficient|balance|arrears|billing/.test(msg)) {
    return 600000;
  }
  return 25000;
}

function getAiPoolStatus(config = {}) {
  const now = Date.now();
  const slots = normalizeAiChannels(config);
  const enabledChannelIds = new Set(slots.map((s) => s.channelId));
  let coolingDownCount = 0;
  for (const s of slots) {
    const cd = aiSlotCooldowns.get(s.slotId);
    if (cd && cd.until > now) {
      coolingDownCount += 1;
    }
  }
  return {
    enabledChannels: enabledChannelIds.size,
    totalKeys: slots.length,
    coolingDownCount
  };
}

function buildAiEvaluationPrompt(submissionSummary, refSummaries = [], config = {}, originalName = '') {
  const parts = [];
  const hasPrompt = Boolean(config.lessonPrompt && config.lessonPrompt.trim());
  const hasRefs = refSummaries.length > 0;
  parts.push('你是中小学信息技术/人工智能课堂的自动作业检查助手。请依据本课要求和参考材料，对学生作业进行客观评定。');
  if (hasPrompt) {
    parts.push(`【本课作业要求与评分标准】\n${config.lessonPrompt.trim()}`);
  }
  if (hasRefs) {
    const refText = refSummaries.map((r, idx) => {
      return `参考材料 ${idx + 1} (${r.originalName || r.kind}):\n${(r.previewText || '').slice(0, 3000)}`;
    }).join('\n\n');
    parts.push(`【教师参考答案/参考程序】\n${refText}`);
  }
  if (!hasPrompt && !hasRefs) {
    parts.push('【评定说明】\n当前未指定或未匹配到特定课次参考答案，请直接依据学生提交文件自身的内容完整性、作答认真度与逻辑清晰度做通用评定，不要因为缺乏参考材料而扣分或打回。');
  }
  parts.push(`【学生提交文件】\n文件名: ${originalName}\n类型: ${submissionSummary.kind}, 大小: ${submissionSummary.fileSize} 字节\n提取内容:\n${(submissionSummary.previewText || '（见附带图片）').slice(0, 4500)}`);
  parts.push(`【输出格式与四档评定尺度】
注意：
1. 学生一次通常只提交一个文件（例如仅提交程序，或仅提交学习单），请仅针对本次提交的文件内容与对应参考材料评定，不要因为未同时包含其他格式文件而判低分或打回。
2. 评语（feedback）会直接展示给学生，严禁在 feedback 中出现任何具体数字分数或“XX分”字样，只写具体的优点或需要修改的地方（40字以内）。
3. 只返回一段 JSON，不要包含 Markdown 代码块或其他解释：
{"status": "excellent" | "good" | "passed" | "needs_revision", "score": 0到100整数, "feedback": "给学生和老师看的简短具体评语（40字以内，不含具体分数）"}

四档分数线与按文件类型评判尺度（请严格区分编程作品与学习单/文档）：
一、编程作品（.sb3 / .mp / 代码 / 网页等）：
- excellent (85-100): 完整实现本课全部核心要求，且逻辑严谨、细节完整，或有自主拓展、创意优化与个性化表达；
- good (75-84): 照着本课要求完整做出功能，无明显缺漏或错误（但无额外拓展或细节优化）；
- passed (60-74): 完成核心主干功能，但存在次要细节缺失、逻辑略粗糙或少量小瑕疵；
- needs_revision (0-59): 内容为空、明显跑题、核心积木/代码严重缺失或胡乱提交。

二、学习单与文档作品（.docx / .pptx / .xlsx / 图片等）：
- excellent (85-100): 认真填完所有主要题目/空位，要点准确、表达清晰即可获优秀；
- good (75-84): 大部分内容已完成且方向正确，但有个别空缺、疏漏或回答略简略；
- passed (60-74): 仅完成约一半核心内容或作答较敷衍；
- needs_revision (0-59): 几乎空白、明显跑题或胡乱填写。`);
  return parts.join('\n\n');
}

function sanitizeStudentFeedback(rawFeedback) {
  let text = String(rawFeedback || '').trim();
  if (!text) return '';
  text = text
    .replace(/[（(]\s*(?:得分|评分|分数|约|共)?\s*\d{1,3}\s*分\s*[)）]/g, '')
    .replace(/(?:综合|本次|最终)?(?:得分|评分|分数)[为是:：\s]*\d{1,3}\s*分?[，,。；;]?\s*/g, '')
    .replace(/\d{1,3}\s*分(?=[，,。；;！!\s]|$)/g, '')
    .replace(/\s{2,}/g, ' ')
    .replace(/^[，,。；;：:\s]+/, '')
    .trim();
  return text.slice(0, 120);
}

function defaultScoreForStatus(status) {
  if (status === 'excellent') return 92;
  if (status === 'good') return 80;
  if (status === 'passed') return 68;
  return 45;
}

function parseAiJsonResponse(rawText) {
  const cleaned = String(rawText || '').replace(/```json\s*/gi, '').replace(/```/g, '').trim();
  const valid = ['excellent', 'good', 'passed', 'needs_revision'];
  const match = cleaned.match(/\{[\s\S]*\}/);
  if (match) {
    try {
      const parsed = JSON.parse(match[0]);
      const rawStatus = valid.includes(parsed.status) ? parsed.status : 'passed';
      const rawScoreNum = Number(parsed.score);
      const score = Number.isFinite(rawScoreNum) && parsed.score !== '' && parsed.score !== null && parsed.score !== undefined
        ? Math.max(0, Math.min(100, Math.round(rawScoreNum)))
        : defaultScoreForStatus(rawStatus);
      const status = scoreToCheckStatus(score);
      const feedback = sanitizeStudentFeedback(parsed.feedback) || 'AI 检查完成';
      return { status, score, feedback };
    } catch (e) {
      // fall through to partial extraction if JSON was truncated
    }
  }

  const stMatch = cleaned.match(/"status"\s*:\s*"(excellent|good|passed|needs_revision)"/);
  const scMatch = cleaned.match(/"score"\s*:\s*(\d{1,3})/);
  if (stMatch || scMatch) {
    const rawStatus = stMatch ? stMatch[1] : 'passed';
    const score = scMatch
      ? Math.max(0, Math.min(100, Number(scMatch[1])))
      : defaultScoreForStatus(rawStatus);
    const status = scoreToCheckStatus(score);
    const fbMatch = cleaned.match(/"feedback"\s*:\s*"([^"]*)/);
    const feedback = sanitizeStudentFeedback(fbMatch && fbMatch[1] ? fbMatch[1] : '') || 'AI 检查完成';
    return { status, score, feedback };
  }

  throw new Error('AI 未返回有效 JSON');
}

function getImageMime(ext) {
  const map = {
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.gif': 'image/gif',
    '.webp': 'image/webp'
  };
  return map[ext] || 'image/png';
}

async function parseFetchJsonSafe(resp) {
  const rawText = await resp.text();
  try {
    return JSON.parse(rawText);
  } catch (e) {
    return { _rawText: rawText };
  }
}

async function callAiModel(promptText, creds, imageInfo = null) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20000);

  try {
    if (creds.provider === 'gemini') {
      const base = creds.endpoint.replace(/\/+$/, '');
      const url = `${base}/models/${encodeURIComponent(creds.model)}:generateContent?key=${encodeURIComponent(creds.apiKey)}`;
      const parts = [{ text: promptText }];
      if (imageInfo) {
        parts.push({
          inline_data: {
            mime_type: imageInfo.mimeType,
            data: imageInfo.base64
          }
        });
      }
      const resp = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ parts }],
          generationConfig: {
            temperature: 0.2,
            maxOutputTokens: 2048,
            responseMimeType: 'application/json'
          }
        }),
        signal: controller.signal
      });
      const json = await parseFetchJsonSafe(resp);
      if (!resp.ok) {
        const err = new Error(json?.error?.message || `Gemini HTTP ${resp.status}`);
        err.statusCode = resp.status;
        throw err;
      }
      const text = json?.candidates?.[0]?.content?.parts?.map((p) => p.text || '').join('') || '';
      return text;
    }

    // OpenAI-compatible (/chat/completions)
    let url = creds.endpoint.replace(/\/+$/, '');
    if (!/\/chat\/completions$/i.test(url)) {
      url = `${url}/chat/completions`;
    }
    const userContent = imageInfo
      ? [
          { type: 'text', text: promptText },
          { type: 'image_url', image_url: { url: `data:${imageInfo.mimeType};base64,${imageInfo.base64}` } }
        ]
      : promptText;

    const resp = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${creds.apiKey}`
      },
      body: JSON.stringify({
        model: creds.model,
        messages: [
          { role: 'user', content: userContent }
        ],
        temperature: 0.2,
        max_tokens: 1500
      }),
      signal: controller.signal
    });
    const json = await parseFetchJsonSafe(resp);
    if (!resp.ok) {
      const err = new Error(json?.error?.message || `AI HTTP ${resp.status}`);
      err.statusCode = resp.status;
      throw err;
    }
    return json?.choices?.[0]?.message?.content || '';
  } finally {
    clearTimeout(timer);
  }
}

async function invokeAiPool(promptText, config = {}, imageInfo = null) {
  const slots = normalizeAiChannels(config);
  if (!config.aiEnabled || slots.length === 0) {
    return null;
  }

  const tierMap = new Map();
  for (const s of slots) {
    const p = normalizePriority(s.priority);
    if (!tierMap.has(p)) tierMap.set(p, []);
    tierMap.get(p).push(s);
  }
  const priorities = Array.from(tierMap.keys()).sort((a, b) => a - b);

  const now = Date.now();
  const orderedReady = [];
  const allCooling = [];

  for (const prio of priorities) {
    const tierSlots = tierMap.get(prio);
    const cur = aiPoolCursors.get(prio) || 0;
    const startIdx = cur % tierSlots.length;
    aiPoolCursors.set(prio, (startIdx + 1) % tierSlots.length);
    const rotated = [...tierSlots.slice(startIdx), ...tierSlots.slice(0, startIdx)];

    for (const s of rotated) {
      const cd = aiSlotCooldowns.get(s.slotId);
      if (cd && cd.until > now) {
        allCooling.push({ slot: s, until: cd.until, priority: prio });
      } else {
        orderedReady.push(s);
      }
    }
  }

  allCooling.sort((a, b) => (a.until - b.until) || (a.priority - b.priority));
  const candidates = [...orderedReady, ...allCooling.map((c) => c.slot)].slice(0, Math.min(slots.length, 12));

  let lastError = null;
  for (const slot of candidates) {
    try {
      const rawText = await callAiModel(promptText, slot, imageInfo);
      aiSlotCooldowns.delete(slot.slotId);
      return { rawText, slot };
    } catch (err) {
      lastError = err;
      const cooldownMs = classifyAiCooldownMs(err);
      aiSlotCooldowns.set(slot.slotId, {
        until: Date.now() + cooldownMs,
        reason: String(err?.message || '请求失败').slice(0, 120)
      });
      console.warn(`[AI Pool] P${slot.priority} ${slot.channelName}(${slot.keyMasked}) 失败，切换下一个: ${err.message}`);
    }
  }

  throw lastError || new Error('所有 AI 渠道均不可用');
}

async function runAiReview(submissionSummary, refSummaries = [], config = {}, filePath = '', originalName = '') {
  const slots = normalizeAiChannels(config);
  if (!config.aiEnabled || slots.length === 0) {
    return null;
  }

  let imageInfo = null;
  if (submissionSummary.kind === 'image' && filePath && fs.existsSync(filePath) && submissionSummary.fileSize <= 4 * 1024 * 1024) {
    imageInfo = {
      mimeType: getImageMime(submissionSummary.ext),
      base64: fs.readFileSync(filePath).toString('base64')
    };
  }

  const promptText = buildAiEvaluationPrompt(submissionSummary, refSummaries, config, originalName);
  const res = await invokeAiPool(promptText, config, imageInfo);
  if (!res) return null;
  const parsed = parseAiJsonResponse(res.rawText);
  return {
    ...parsed,
    source: 'ai',
    detail: {
      model: res.slot.model,
      provider: res.slot.provider,
      channelName: res.slot.channelName,
      priority: res.slot.priority,
      keyMasked: res.slot.keyMasked
    }
  };
}

async function testAiConnection(config = {}, opts = {}) {
  const targetConfig = opts.channel
    ? { ...config, aiChannels: [{ ...opts.channel, enabled: true }] }
    : config;
  const slots = normalizeAiChannels(targetConfig).sort((a, b) => a.priority - b.priority);
  if (slots.length === 0) {
    throw new Error('请至少启用一个已填写接口地址与 API Key 的 AI 渠道');
  }

  const slotsToTest = slots.slice(0, 16);
  const results = [];
  const batchSize = 3;

  for (let i = 0; i < slotsToTest.length; i += batchSize) {
    const batch = slotsToTest.slice(i, i + batchSize);
    const batchResults = await Promise.all(batch.map(async (slot) => {
      const start = Date.now();
      try {
        const reply = await callAiModel('请只回复JSON：{"ok": true, "msg": "连通正常"}', slot, null);
        aiSlotCooldowns.delete(slot.slotId);
        return {
          channelId: slot.channelId,
          channelName: slot.channelName,
          priority: slot.priority,
          provider: slot.provider,
          model: slot.model,
          keyMasked: slot.keyMasked,
          ok: true,
          latencyMs: Date.now() - start,
          reply: String(reply || '').slice(0, 100)
        };
      } catch (err) {
        return {
          channelId: slot.channelId,
          channelName: slot.channelName,
          priority: slot.priority,
          provider: slot.provider,
          model: slot.model,
          keyMasked: slot.keyMasked,
          ok: false,
          latencyMs: Date.now() - start,
          error: String(err?.message || '连接失败').slice(0, 160)
        };
      }
    }));
    results.push(...batchResults);
  }

  const okList = results.filter((r) => r.ok);
  const avgLatency = okList.length > 0
    ? Math.round(okList.reduce((sum, r) => sum + r.latencyMs, 0) / okList.length)
    : (results[0]?.latencyMs || 0);

  return {
    total: results.length,
    okCount: okList.length,
    failCount: results.length - okList.length,
    latencyMs: avgLatency,
    results
  };
}

const presetRefCache = new Map();

const GENERIC_SPRITE_NAMES = new Set([
  'stage', '舞台', 'sprite1', 'sprite2', 'sprite3', '角色1', '角色2', '角色3',
  'cat', 'cat1', 'cat2', '小猫', 'backdrop1'
]);

const GENERIC_VAR_NAMES = new Set([
  '我的变量', 'my variable'
]);

const GENERIC_SCRATCH_LITERALS = new Set([
  '_edge_', '_random_', '_mouse_', '_myself_', 'left-right', "don't rotate",
  'all around', 'right arrow', 'left arrow', 'up arrow', 'down arrow', 'space',
  'any', 'next backdrop', 'previous backdrop', 'random backdrop'
]);

function clearPresetRefCache() {
  presetRefCache.clear();
}

function computeSetDice(setA, setB) {
  if (!setA || !setB || setA.size === 0 || setB.size === 0) return 0;
  const [small, large] = setA.size <= setB.size ? [setA, setB] : [setB, setA];
  let matched = 0;
  for (const item of small) {
    if (large.has(item)) matched += 1;
  }
  return (2 * matched) / (setA.size + setB.size);
}

function buildSummaryFeatureSets(summary) {
  if (!summary || summary.isValid === false) return null;
  if (summary.kind === 'mindplus') {
    const opcodeSet = new Set(summary.opcodes || []);
    const distinctSpriteSet = new Set();
    for (const sp of summary.sprites || []) {
      const n = String(sp?.name || '').trim().toLowerCase();
      if (n && !GENERIC_SPRITE_NAMES.has(n)) {
        distinctSpriteSet.add(n);
      }
    }
    const distinctVarSet = new Set();
    for (const v of summary.variables || []) {
      const clean = String(v || '').replace(/^\[列表\]/, '').trim().toLowerCase();
      if (clean && !GENERIC_VAR_NAMES.has(clean)) {
        distinctVarSet.add(clean);
      }
    }
    const distinctLiteralSet = new Set();
    for (const lit of summary.stringLiterals || []) {
      const s = String(lit || '').trim();
      const lower = s.toLowerCase();
      if (!s || s.length < 2) continue;
      if (/^-?\d+(\.\d+)?$/.test(s)) continue;
      if (/^#[0-9a-f]{3,8}$/i.test(s)) continue;
      if (GENERIC_SCRATCH_LITERALS.has(lower)) continue;
      distinctLiteralSet.add(lower);
    }
    const codeText = (summary.codeSnippets || []).map((c) => c.content).join('\n');
    const codeTokenSet = codeText ? new Set(tokenizeText(codeText)) : null;
    return { kind: 'mindplus', opcodeSet, distinctSpriteSet, distinctVarSet, distinctLiteralSet, codeTokenSet };
  }
  if (summary.kind === 'docx') {
    return {
      kind: 'docx',
      charCount: summary.charCount || 0,
      tokenSet: new Set(tokenizeText(summary.plainText || ''))
    };
  }
  if (summary.kind === 'code' || summary.kind === 'html') {
    return {
      kind: summary.kind,
      nonEmptyLines: summary.nonEmptyLines || 0,
      tokenSet: new Set(tokenizeText(summary.codeText || ''))
    };
  }
  return { kind: summary.kind };
}

function parsePresetNameMeta(name) {
  const raw = String(name || '').trim();
  const codeMatch = raw.match(/^([a-z])0*(\d{1,2})\s*[-_：\s]*/i);
  const series = codeMatch ? codeMatch[1].toLowerCase() : '';
  const num = codeMatch ? parseInt(codeMatch[2], 10) : null;
  const code = codeMatch ? `${series}${String(num).padStart(2, '0')}` : '';
  const cleanTitle = codeMatch ? raw.slice(codeMatch[0].length).trim() : raw;
  const cleanTitleCompact = cleanTitle.toLowerCase().replace(/[\s_\-()（）【】[\]]+/g, '');
  const subTitles = cleanTitle
    .split(/[与和、/]+/)
    .map((part) => part.trim())
    .map((part) => ({
      raw: part,
      compact: part.toLowerCase().replace(/[\s_\-()（）【】[\]]+/g, '')
    }))
    .filter((p) => p.compact.length >= 2 && p.compact !== cleanTitleCompact);
  const titleTokens = tokenizeText(cleanTitle);
  return { raw, series, num, code, cleanTitle, cleanTitleCompact, subTitles, titleTokens };
}

function loadReferenceSummaries(preset) {
  if (!preset || !Array.isArray(preset.reference_files)) return [];
  const list = [];
  for (const ref of preset.reference_files) {
    if (!ref?.filePath || !fs.existsSync(ref.filePath)) continue;
    const sum = extractFileSummary(ref.filePath, ref.originalName || path.basename(ref.filePath));
    list.push({
      ...sum,
      originalName: ref.originalName || path.basename(ref.filePath)
    });
  }
  return list;
}

function getCachedPresetEntry(preset) {
  if (!preset) return null;
  const refLen = Array.isArray(preset.reference_files) ? preset.reference_files.length : 0;
  const cacheKey = `${preset.id || preset.name}:${preset.updated_at || ''}:${refLen}`;
  if (presetRefCache.has(cacheKey)) {
    return presetRefCache.get(cacheKey);
  }
  const refSummaries = loadReferenceSummaries(preset);
  const refsWithFeatures = refSummaries.map((r) => ({
    summary: r,
    features: buildSummaryFeatureSets(r)
  }));
  const entry = {
    preset,
    meta: parsePresetNameMeta(preset.name),
    refSummaries,
    refsWithFeatures
  };
  if (preset.id) {
    presetRefCache.set(cacheKey, entry);
  }
  return entry;
}

function computeFilenamePresetScore(originalName, meta) {
  const stem = path.basename(String(originalName || ''), path.extname(String(originalName || '')));
  if (!stem) return 0;
  const lower = stem.toLowerCase();
  const compact = lower.replace(/[\s_\-()（）【】[\]]+/g, '');

  let score = 0;
  if (meta.cleanTitleCompact.length >= 2 && compact.includes(meta.cleanTitleCompact)) {
    score = Math.max(score, 0.95);
  }

  if (meta.code && meta.series && meta.num !== null) {
    const padded = String(meta.num).padStart(2, '0');
    const unpadded = String(meta.num);
    const codeRegex = new RegExp(`(?:^|[^a-z0-9])${meta.series}0*${unpadded}(?:[^0-9]|$)`, 'i');
    const stageRegex = new RegExp(`${meta.series}\\s*阶段\\s*0*${unpadded}\\s*课?`, 'i');
    if (codeRegex.test(lower) || stageRegex.test(lower) || compact.includes(`${meta.series}${padded}`)) {
      score = Math.max(score, 0.90);
    }
  }

  for (const sub of meta.subTitles) {
    if (sub.compact.length >= 3 && compact.includes(sub.compact)) {
      score = Math.max(score, sub.compact.length >= 4 ? 0.85 : 0.72);
    }
  }

  if (meta.titleTokens.length >= 2) {
    const stemTokens = new Set(tokenizeText(lower));
    let matched = 0;
    for (const t of meta.titleTokens) {
      if (stemTokens.has(t)) matched += 1;
    }
    const overlap = matched / meta.titleTokens.length;
    if (overlap >= 0.5) {
      score = Math.max(score, overlap * 0.72);
    }
  }

  return score;
}

function computeContentPresetScore(submissionSummary, stuFeatures, entry) {
  if (!submissionSummary || submissionSummary.isValid === false || !stuFeatures) return 0;
  const kind = submissionSummary.kind;

  if (kind === 'mindplus') {
    const hasEnoughStudentContent = submissionSummary.blockCount >= 2 || submissionSummary.codeLines >= 2;
    if (!hasEnoughStudentContent) return 0;

    let best = 0;
    for (const refItem of entry.refsWithFeatures) {
      const refSum = refItem.summary;
      const rf = refItem.features;
      if (!refSum.isValid || refSum.kind !== 'mindplus' || !rf) continue;

      if (submissionSummary.blockCount >= 2 && refSum.blockCount >= 2) {
        const opSim = computeSetDice(stuFeatures.opcodeSet, rf.opcodeSet);
        const spriteSim = computeSetDice(stuFeatures.distinctSpriteSet, rf.distinctSpriteSet);
        const varSim = computeSetDice(stuFeatures.distinctVarSet, rf.distinctVarSet);
        const litSim = computeSetDice(stuFeatures.distinctLiteralSet, rf.distinctLiteralSet);

        let weightedSum = opSim * 0.45;
        let totalWeight = 0.45;
        if (rf.distinctSpriteSet.size > 0) {
          weightedSum += spriteSim * 0.25;
          totalWeight += 0.25;
        }
        if (rf.distinctVarSet.size > 0) {
          weightedSum += varSim * 0.15;
          totalWeight += 0.15;
        }
        if (rf.distinctLiteralSet.size > 0) {
          weightedSum += litSim * 0.15;
          totalWeight += 0.15;
        }
        const sim = totalWeight > 0 ? weightedSum / totalWeight : 0;
        if (sim > best) best = sim;
      }

      if (stuFeatures.codeTokenSet && rf.codeTokenSet) {
        const codeSim = computeSetDice(stuFeatures.codeTokenSet, rf.codeTokenSet);
        if (codeSim > best) best = codeSim;
      }
    }
    return best;
  }

  if (kind === 'docx') {
    if (submissionSummary.charCount < 8) return 0;
    let best = 0;
    for (const refItem of entry.refsWithFeatures) {
      const refSum = refItem.summary;
      const rf = refItem.features;
      if (!refSum.isValid || refSum.kind !== 'docx' || !rf || refSum.charCount < 15) continue;
      const sim = computeSetDice(stuFeatures.tokenSet, rf.tokenSet);
      if (sim > best) best = sim;
    }
    return best;
  }

  if (kind === 'code' || kind === 'html') {
    if (submissionSummary.nonEmptyLines < 2) return 0;
    let best = 0;
    for (const refItem of entry.refsWithFeatures) {
      const refSum = refItem.summary;
      const rf = refItem.features;
      if (!refSum.isValid || (refSum.kind !== 'code' && refSum.kind !== 'html') || !rf || refSum.nonEmptyLines < 2) continue;
      const sim = computeSetDice(stuFeatures.tokenSet, rf.tokenSet);
      if (sim > best) best = sim;
    }
    return best;
  }

  return 0;
}

function detectBestLessonPreset(submissionSummary, originalName, presets = []) {
  if (!Array.isArray(presets) || presets.length === 0) {
    return { preset: null, confidence: 0, matchMethod: 'none' };
  }

  const stuFeatures = buildSummaryFeatureSets(submissionSummary);
  const kind = submissionSummary?.kind || 'other';
  let bestCandidate = null;

  for (const preset of presets) {
    const entry = getCachedPresetEntry(preset);
    if (!entry) continue;

    const filenameScore = computeFilenamePresetScore(originalName, entry.meta);
    const contentScore = computeContentPresetScore(submissionSummary, stuFeatures, entry);
    const combinedScore = filenameScore > 0 && contentScore > 0
      ? Math.max(filenameScore, contentScore, Math.min(1, filenameScore * 0.55 + contentScore * 0.65))
      : Math.max(filenameScore, contentScore);

    let qualified = false;
    if (filenameScore >= 0.65) {
      qualified = true;
    } else if (kind === 'mindplus' && (contentScore >= 0.52 || (contentScore >= 0.42 && filenameScore >= 0.25))) {
      qualified = true;
    } else if (kind === 'docx' && (contentScore >= 0.35 || (contentScore >= 0.25 && filenameScore >= 0.25))) {
      qualified = true;
    } else if ((kind === 'code' || kind === 'html') && contentScore >= 0.38) {
      qualified = true;
    }

    if (!qualified) continue;
    if (!bestCandidate || combinedScore > bestCandidate.combinedScore) {
      bestCandidate = { entry, filenameScore, contentScore, combinedScore };
    }
  }

  if (!bestCandidate) {
    return { preset: null, confidence: 0, matchMethod: 'none' };
  }

  const filenameMatched = bestCandidate.filenameScore >= 0.65 || bestCandidate.filenameScore >= 0.25;
  const contentMatched = bestCandidate.contentScore >= 0.35;
  const matchMethod = filenameMatched && contentMatched
    ? 'auto_both'
    : (bestCandidate.filenameScore >= 0.65 ? 'auto_filename' : 'auto_content');

  return {
    preset: bestCandidate.entry.preset,
    confidence: Math.round(bestCandidate.combinedScore * 100),
    matchMethod
  };
}

function filterSameKindReferences(allRefSummaries, submissionKind) {
  const sameKindRefs = allRefSummaries.filter((r) => {
    if (submissionKind === 'code' || submissionKind === 'html') {
      return r.kind === 'code' || r.kind === 'html';
    }
    return r.kind === submissionKind;
  });
  return sameKindRefs.length > 0 ? sameKindRefs : allRefSummaries;
}

async function checkSubmission({ filePath, originalName, config = {}, preset = null, allPresets = null, autoMatchPreset = false }) {
  const submissionSummary = extractFileSummary(filePath, originalName);

  let resolvedPreset = preset;
  let matchMethod = preset ? 'pinned' : 'none';
  let matchConfidence = preset ? 100 : 0;

  if (!resolvedPreset && autoMatchPreset && Array.isArray(allPresets) && allPresets.length > 0) {
    const detected = detectBestLessonPreset(submissionSummary, originalName, allPresets);
    if (detected.preset) {
      resolvedPreset = detected.preset;
      matchMethod = detected.matchMethod;
      matchConfidence = detected.confidence;
    }
  }

  const effectiveConfig = {
    ...config,
    lessonPrompt: (resolvedPreset?.prompt || config.lessonPrompt || '').trim(),
    minFileSize: resolvedPreset?.min_file_size || config.minFileSize || 100
  };

  const cachedEntry = resolvedPreset ? getCachedPresetEntry(resolvedPreset) : null;
  const allRefSummaries = cachedEntry ? cachedEntry.refSummaries : [];
  const refSummaries = filterSameKindReferences(allRefSummaries, submissionSummary.kind);

  const matchMeta = {
    matchMethod,
    matchedPresetId: resolvedPreset ? resolvedPreset.id : null,
    matchedPresetName: resolvedPreset ? resolvedPreset.name : '',
    matchConfidence
  };

  const localResult = runLocalRuleCheck(submissionSummary, refSummaries, effectiveConfig);

  // If local check clearly failed (empty/corrupted/low structural match), don't waste an AI call unless image/other
  if (localResult.status === 'needs_revision') {
    return {
      ...localResult,
      detail: {
        ...(localResult.detail || {}),
        ...matchMeta
      },
      summary: {
        kind: submissionSummary.kind,
        fileSize: submissionSummary.fileSize,
        blockCount: submissionSummary.blockCount,
        charCount: submissionSummary.charCount
      }
    };
  }

  if (effectiveConfig.aiEnabled) {
    try {
      const aiResult = await runAiReview(submissionSummary, refSummaries, effectiveConfig, filePath, originalName);
      if (aiResult) {
        return {
          ...aiResult,
          detail: {
            ...(aiResult.detail || {}),
            ...matchMeta,
            localRule: localResult.detail
          }
        };
      }
    } catch (err) {
      console.warn('[HomeworkChecker] AI 评定失败，自动降级为本地规则结果:', err.message);
      return {
        ...localResult,
        feedback: `${localResult.feedback}（AI 暂不可用已自动降级）`,
        detail: {
          ...(localResult.detail || {}),
          ...matchMeta,
          aiFallbackError: err.message
        }
      };
    }
  }

  return {
    ...localResult,
    detail: {
      ...(localResult.detail || {}),
      ...matchMeta
    }
  };
}

function buildPreviewPayload(submission) {
  if (!submission) {
    return { previewType: 'unsupported', error: '记录不存在' };
  }
  const filePath = submission.file_path;
  const originalName = submission.original_name || submission.stored_name || '';
  const rawUrl = `/api/submissions/${submission.id}/raw`;
  const downloadUrl = `/api/submissions/download/${submission.id}`;

  if (!filePath || !fs.existsSync(filePath)) {
    return { previewType: 'unsupported', rawUrl, downloadUrl, error: '磁盘文件不存在或已被清理' };
  }

  const summary = extractFileSummary(filePath, originalName);
  if (summary.kind === 'image') {
    return { previewType: 'image', rawUrl, downloadUrl, fileSize: summary.fileSize };
  }
  if (summary.kind === 'pdf') {
    return { previewType: 'pdf', rawUrl, downloadUrl, fileSize: summary.fileSize };
  }
  if (summary.kind === 'html') {
    return { previewType: 'html', rawUrl, downloadUrl, codeText: summary.codeText, lineCount: summary.lineCount };
  }
  if (summary.kind === 'code') {
    return { previewType: 'code', rawUrl, downloadUrl, ext: summary.ext, codeText: summary.codeText, lineCount: summary.lineCount };
  }
  if (summary.kind === 'docx') {
    return {
      previewType: 'docx',
      rawUrl,
      downloadUrl,
      isValid: summary.isValid,
      error: summary.error || '',
      paragraphs: summary.paragraphs || [],
      tables: summary.tables || [],
      mediaCount: summary.mediaCount || 0,
      charCount: summary.charCount || 0
    };
  }
  if (summary.kind === 'pptx') {
    return {
      previewType: 'pptx',
      rawUrl,
      downloadUrl,
      isValid: summary.isValid,
      error: summary.error || '',
      slideCount: summary.slideCount || 0,
      mediaCount: summary.mediaCount || 0,
      slides: summary.slides || []
    };
  }
  if (summary.kind === 'xlsx') {
    return {
      previewType: 'xlsx',
      rawUrl,
      downloadUrl,
      isValid: summary.isValid,
      error: summary.error || '',
      sheets: summary.sheets || [],
      nonEmptyCells: summary.nonEmptyCells || 0
    };
  }
  if (summary.kind === 'mindplus') {
    const topOpcodes = Object.entries(summary.opcodeCounts || {})
      .sort((a, b) => b[1] - a[1])
      .map(([opcode, count]) => ({ opcode, count }));
    return {
      previewType: 'mindplus',
      rawUrl,
      downloadUrl,
      isValid: summary.isValid,
      error: summary.error || '',
      sprites: summary.sprites || [],
      blockCount: summary.blockCount || 0,
      topOpcodes,
      variables: summary.variables || [],
      stringLiterals: summary.stringLiterals || [],
      codeSnippets: summary.codeSnippets || [],
      entries: summary.entries || []
    };
  }

  return {
    previewType: 'unsupported',
    rawUrl,
    downloadUrl,
    error: `暂不支持在线预览 ${summary.ext || '该类型'} 文件，请点击下载后查看`
  };
}

function parseExtList(rawStr) {
  if (!rawStr) return [];
  const parts = String(rawStr)
    .split(/[\s,，;；]+/)
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean)
    .map((s) => (s.startsWith('.') ? s : `.${s}`));
  return Array.from(new Set(parts));
}

function parseLocalDateTimeMs(tsStr) {
  if (!tsStr) return 0;
  const isoLike = String(tsStr).trim().replace(' ', 'T');
  const ms = Date.parse(isoLike);
  return Number.isNaN(ms) ? 0 : ms;
}

function validateUploadGuard({
  files = [],
  guardCfg = {},
  allowedExtsOverride = '',
  todayStats = null,
  nowMs = Date.now()
}) {
  const maxFilesPerSubmit = Math.max(1, Number(guardCfg.maxFilesPerSubmit) || 3);
  const maxFileSizeMB = Math.max(1, Number(guardCfg.maxFileSizeMB) || 20);
  const maxSubmitsPerDay = Math.max(0, Number(guardCfg.maxSubmitsPerDay) ?? 5);
  const cooldownSeconds = Math.max(0, Number(guardCfg.cooldownSeconds) ?? 15);

  if (!Array.isArray(files) || files.length === 0) {
    return { ok: false, message: '请选择作业文件' };
  }
  if (files.length > maxFilesPerSubmit) {
    return {
      ok: false,
      message: `单次最多同时提交 ${maxFilesPerSubmit} 个文件（当前选择了 ${files.length} 个），请精简后再交`
    };
  }

  const allowedList = parseExtList(allowedExtsOverride || guardCfg.allowedExts || '');
  const allowedSet = new Set(allowedList);
  const blockedSet = new Set(parseExtList(guardCfg.blockedExts || ''));
  const maxBytes = maxFileSizeMB * 1024 * 1024;

  for (const f of files) {
    const name = f.originalname || f.name || '文件';
    const size = Number(f.size) || 0;
    const ext = path.extname(name).toLowerCase();

    if (size > maxBytes) {
      return {
        ok: false,
        message: `文件「${name}」大小超过限制（上限 ${maxFileSizeMB} MB），请压缩或确认后提交`
      };
    }
    if (ext && blockedSet.has(ext)) {
      return {
        ok: false,
        message: `系统禁止提交 ${ext} 类型文件（${name}），请提交正确的作业文件`
      };
    }
    if (allowedSet.size > 0 && (!ext || !allowedSet.has(ext))) {
      return {
        ok: false,
        message: `不支持「${name}」的文件格式（${ext || '无后缀'}），允许格式：${allowedList.join(' ')}`
      };
    }
  }

  if (todayStats) {
    const isRejectedRetry = todayStats.latestStatus === 'rejected' || todayStats.latestStatus === 'needs_revision';
    if (cooldownSeconds > 0 && todayStats.lastSubmittedAt) {
      const lastMs = parseLocalDateTimeMs(todayStats.lastSubmittedAt);
      if (lastMs > 0) {
        const elapsedSec = (nowMs - lastMs) / 1000;
        if (elapsedSec >= 0 && elapsedSec < cooldownSeconds) {
          const waitSec = Math.max(1, Math.ceil(cooldownSeconds - elapsedSec));
          return {
            ok: false,
            message: `提交太频繁啦，请等待 ${waitSec} 秒后再提交`
          };
        }
      }
    }
    if (!isRejectedRetry && maxSubmitsPerDay > 0 && todayStats.countToday >= maxSubmitsPerDay) {
      return {
        ok: false,
        message: `今天已提交 ${todayStats.countToday} 次（已达每日上限 ${maxSubmitsPerDay} 次），如需修改重交请联系老师`
      };
    }
  }

  return { ok: true };
}

function isLikelyNonsenseText(text) {
  const s = String(text || '').trim();
  if (!s) return true;
  if (/^(.)\1{2,}$/.test(s)) return true;
  if (/^[0-9a-zA-Z]{1}$/.test(s)) return true;
  if (/^(asdf|qwer|zxcv|1234|111|000|aaa|不知道|随便|无|略)+$/i.test(s)) return true;
  return false;
}

function formatTableAnswerForCheck(item, ansObj) {
  const cells = ansObj?.cells || {};
  const headers = Array.isArray(item.headers) ? item.headers : [];
  const rows = Array.isArray(item.rows) ? item.rows : [];
  let totalEditable = 0;
  let filledEditable = 0;
  let nonsenseCount = 0;
  const rowLines = [];

  rows.forEach((row, rIdx) => {
    const colTexts = [];
    (row || []).forEach((cell, cIdx) => {
      if (cell?.type === 'input' || cell?.type === 'choice') {
        totalEditable += 1;
        const val = String(cells[`${rIdx}_${cIdx}`] || '').trim();
        if (val) {
          filledEditable += 1;
          if (cell.type === 'input' && isLikelyNonsenseText(val)) nonsenseCount += 1;
        }
        colTexts.push(`${headers[cIdx] || `列${cIdx + 1}`}: ${val || '（未填）'}`);
      } else {
        colTexts.push(`${headers[cIdx] || `列${cIdx + 1}`}: ${cell?.text || ''}`);
      }
    });
    rowLines.push(`  第${rIdx + 1}行 -> ${colTexts.join(' | ')}`);
  });

  return {
    totalEditable,
    filledEditable,
    nonsenseCount,
    readableText: rowLines.join('\n')
  };
}

function runLocalClassroomCheck({ template, answers = [], events = [] }) {
  const activities = template?.config?.activities || [];
  const ansMap = new Map((answers || []).map((a) => [a.itemId, a.answer || {}]));
  const interactionEvents = (events || []).filter((e) =>
    !['enter_activity', 'step_unlocked', 'answer_saved', 'hint_requested', 'worksheet_submitted'].includes(e.eventType)
  );
  const interactionCount = interactionEvents.length;

  const itemReviews = [];
  let earnedPoints = 0;
  let totalPoints = 0;
  let answeredCount = 0;
  let totalItems = 0;

  for (const act of activities) {
    for (const item of (act.items || [])) {
      totalItems += 1;
      totalPoints += 1;
      const ansObj = ansMap.get(item.id) || {};

      if (item.type === 'single_choice') {
        const val = String(ansObj.value ?? '').trim();
        if (!val) {
          itemReviews.push({ itemId: item.id, verdict: 'missing', comment: '未作答此单选题' });
        } else {
          answeredCount += 1;
          if (item.correctValue && val === item.correctValue) {
            earnedPoints += 1;
            itemReviews.push({ itemId: item.id, verdict: 'correct', comment: `选 ${val}，回答正确` });
          } else if (item.correctValue) {
            itemReviews.push({ itemId: item.id, verdict: 'wrong', comment: `选 ${val}，与参考答案 ${item.correctValue} 不符` });
          } else {
            earnedPoints += 0.85;
            itemReviews.push({ itemId: item.id, verdict: 'correct', comment: `已选择 ${val}` });
          }
        }
      } else if (item.type === 'table') {
        const tbl = formatTableAnswerForCheck(item, ansObj);
        if (tbl.filledEditable === 0) {
          itemReviews.push({ itemId: item.id, verdict: 'missing', comment: '表格尚未填写' });
        } else {
          answeredCount += 1;
          const ratio = tbl.totalEditable > 0 ? tbl.filledEditable / tbl.totalEditable : 1;
          const validRatio = tbl.totalEditable > 0 ? Math.max(0, tbl.filledEditable - tbl.nonsenseCount) / tbl.totalEditable : 1;
          if (validRatio >= 0.85) {
            earnedPoints += 0.92;
            itemReviews.push({ itemId: item.id, verdict: 'correct', comment: `表格已完成 ${tbl.filledEditable}/${tbl.totalEditable} 格` });
          } else if (ratio >= 0.5 && validRatio > 0.3) {
            earnedPoints += 0.65;
            itemReviews.push({ itemId: item.id, verdict: 'partial', comment: `表格完成 ${tbl.filledEditable}/${tbl.totalEditable} 格，部分待补充` });
          } else {
            earnedPoints += 0.25;
            itemReviews.push({ itemId: item.id, verdict: 'wrong', comment: '表格填写不完整或内容过于敷衍' });
          }
        }
      } else {
        const val = String(ansObj.value ?? '').trim();
        if (!val) {
          itemReviews.push({ itemId: item.id, verdict: 'missing', comment: '尚未填写内容' });
        } else {
          answeredCount += 1;
          if (isLikelyNonsenseText(val)) {
            earnedPoints += 0.2;
            itemReviews.push({ itemId: item.id, verdict: 'wrong', comment: '作答过于简短或疑似乱填' });
          } else if (val.length >= 6) {
            earnedPoints += 0.9;
            itemReviews.push({ itemId: item.id, verdict: 'correct', comment: '已完成作答，表达较完整' });
          } else {
            earnedPoints += 0.7;
            itemReviews.push({ itemId: item.id, verdict: 'partial', comment: '已填写简短答案，可再补充依据' });
          }
        }
      }
    }
  }

  let score = totalPoints > 0 ? Math.round((earnedPoints / totalPoints) * 92) : 75;
  if (interactionCount >= 2 && answeredCount > 0) {
    score = Math.min(96, score + 5);
  } else if (interactionCount === 0 && totalItems > 0 && answeredCount > 0) {
    score = Math.min(score, 74);
  }
  if (answeredCount === 0) {
    score = 20;
  }

  const status = scoreToCheckStatus(score);
  const wrongCnt = itemReviews.filter((r) => r.verdict === 'wrong' || r.verdict === 'missing').length;
  const feedback = answeredCount === 0
    ? '学习单尚未作答，请先完成实验与记录后再提交'
    : `已完成 ${answeredCount}/${totalItems} 题${interactionCount > 0 ? `，参与实验 ${interactionCount} 次` : '（未检测到网页实验操作）'}${wrongCnt > 0 ? `，其中 ${wrongCnt} 题待改进` : '，整体完成情况良好'}`;

  return {
    status,
    source: 'rule',
    score,
    feedback,
    detail: {
      itemReviews,
      interactionCount,
      answeredCount,
      totalItems
    }
  };
}

function buildClassroomAiPrompt({ template, answers = [], events = [], localResult }) {
  const cfg = template?.config || {};
  const activities = cfg.activities || [];
  const ansMap = new Map((answers || []).map((a) => [a.itemId, a.answer || {}]));
  const interactionEvents = (events || []).filter((e) =>
    !['enter_activity', 'step_unlocked', 'answer_saved', 'hint_requested', 'worksheet_submitted'].includes(e.eventType)
  );
  const hintCount = (events || []).filter((e) => e.eventType === 'hint_requested').length;

  const itemBlocks = [];
  for (const act of activities) {
    itemBlocks.push(`## ${act.title}\n活动说明：${act.question || ''}${act.hint ? `\n参考提示：${act.hint}` : ''}`);
    for (const item of (act.items || [])) {
      const ansObj = ansMap.get(item.id) || {};
      let stuText = '（未作答）';
      if (item.type === 'table') {
        stuText = formatTableAnswerForCheck(item, ansObj).readableText;
      } else {
        stuText = String(ansObj.value ?? '').trim() || '（未作答）';
      }
      const refPart = item.correctValue ? `\n参考答案：${item.correctValue}` : '';
      const hintPart = item.hint ? `\n题目提示：${item.hint}` : '';
      itemBlocks.push(`- itemId: ${item.id} (${item.type})\n  题干：${item.label}${refPart}${hintPart}\n  学生作答：\n  ${stuText}`);
    }
  }

  const recentOps = interactionEvents.slice(-8).map((e) => e.payload?.summary || e.eventType).join('；');

  return `你是中小学人工智能与信息技术课堂的作业批改助手。请结合本课核心问题、参考答案要点、学生各题作答内容以及学生在互动实验网页中的操作参与情况，对这份课堂学习单进行综合评定与逐题简评。

【课程信息】
课程名称：${template?.title || ''}
核心问题：${cfg.coreQuestion || ''}

【实验参与情况】
互动实验操作次数：${interactionEvents.length} 次${recentOps ? `（最近操作：${recentOps}）` : '（未检测到互动操作）'}
查看提示次数：${hintCount} 次

【题目与学生作答】
${itemBlocks.join('\n\n')}

【评定要求与返回格式】
1. 严格区分认真探究与敷衍乱填（如单字重复、明显胡乱凑字或完全未做实验却只填结论需酌情扣分）。
2. 四档标准：
   - excellent (85-100): 全部或绝大部分题目作答认真且要点准确，能结合实验现象得出合理结论；
   - good (75-84): 大部分题目完成较好，个别表达略简略或有一处小偏差；
   - passed (60-74): 完成基本框架，但存在多处简略、漏填或概念偏差；
   - needs_revision (0-59): 空白过多、明显乱填敷衍或核心概念严重错误。
3. 只返回一段 JSON（不要 Markdown 代码块）：
{
  "status": "excellent" | "good" | "passed" | "needs_revision",
  "score": 0到100整数,
  "feedback": "40字以内总评（不含具体数字分数）",
  "itemReviews": [
    { "itemId": "题目itemId", "verdict": "correct" | "partial" | "wrong" | "missing", "comment": "20字以内简评" }
  ]
}`;
}

function parseClassroomAiJson(rawText, fallbackReviews = []) {
  const cleaned = String(rawText || '').replace(/```json\s*/gi, '').replace(/```/g, '').trim();
  const match = cleaned.match(/\{[\s\S]*\}/);
  if (!match) throw new Error('AI 未返回有效 JSON');
  const parsed = JSON.parse(match[0]);
  const validStatuses = ['excellent', 'good', 'passed', 'needs_revision'];
  const rawStatus = validStatuses.includes(parsed.status) ? parsed.status : 'passed';
  const rawScore = Number(parsed.score);
  const score = Number.isFinite(rawScore) && parsed.score !== '' && parsed.score !== null
    ? Math.max(0, Math.min(100, Math.round(rawScore)))
    : defaultScoreForStatus(rawStatus);
  const status = scoreToCheckStatus(score);
  const feedback = sanitizeStudentFeedback(parsed.feedback) || 'AI 批改完成';

  const aiRevMap = new Map();
  if (Array.isArray(parsed.itemReviews)) {
    for (const r of parsed.itemReviews) {
      if (r && r.itemId) {
        const v = ['correct', 'partial', 'wrong', 'missing'].includes(r.verdict) ? r.verdict : 'partial';
        aiRevMap.set(String(r.itemId), {
          itemId: String(r.itemId),
          verdict: v,
          comment: String(r.comment || '').trim().slice(0, 80) || '已评阅'
        });
      }
    }
  }

  const mergedReviews = fallbackReviews.map((fb) => aiRevMap.get(fb.itemId) || fb);
  return { status, score, feedback, itemReviews: mergedReviews };
}

async function checkClassroomAttempt({ template, answers = [], events = [], config = {} }) {
  const localResult = runLocalClassroomCheck({ template, answers, events });
  if (!config.aiEnabled) {
    return localResult;
  }

  const promptText = buildClassroomAiPrompt({ template, answers, events, localResult });
  try {
    const res = await invokeAiPool(promptText, config, null);
    if (!res) return localResult;
    const parsed = parseClassroomAiJson(res.rawText, localResult.detail.itemReviews);
    return {
      status: parsed.status,
      source: 'ai',
      score: parsed.score,
      feedback: parsed.feedback,
      detail: {
        itemReviews: parsed.itemReviews,
        interactionCount: localResult.detail.interactionCount,
        answeredCount: localResult.detail.answeredCount,
        totalItems: localResult.detail.totalItems,
        model: res.slot.model,
        provider: res.slot.provider,
        channelName: res.slot.channelName,
        priority: res.slot.priority,
        keyMasked: res.slot.keyMasked
      }
    };
  } catch (err) {
    console.warn('[ClassroomChecker] AI 批改失败，自动降级为本地规则:', err.message);
    return {
      ...localResult,
      feedback: `${localResult.feedback}（AI 暂不可用已自动降级）`,
      detail: {
        ...localResult.detail,
        aiFallbackError: err.message
      }
    };
  }
}

module.exports = {
  extractFileSummary,
  scoreToCheckStatus,
  runLocalRuleCheck,
  checkSubmission,
  checkClassroomAttempt,
  runLocalClassroomCheck,
  detectBestLessonPreset,
  clearPresetRefCache,
  testAiConnection,
  buildPreviewPayload,
  loadReferenceSummaries,
  parseExtList,
  validateUploadGuard,
  parseApiKeys,
  maskApiKey,
  normalizeAiChannel,
  normalizeAiChannels,
  getAiPoolStatus,
  resetAiPoolState,
  _internal: {
    buildAiEvaluationPrompt,
    parseAiJsonResponse,
    sanitizeStudentFeedback
  }
};
