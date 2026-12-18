'use strict';
const fs = require('fs');
const path = require('path');
const AdmZip = require('adm-zip');
const XLSX = require('xlsx');
const anchors = require('../functionalEvidence');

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
    stringLiterals: Array.from(new Set(stringLiterals)).slice(0, 60),
    functionalGraph: anchors.describeProject(projectData)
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
        functionalGraph: parsed.functionalGraph,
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

module.exports = {
  IMAGE_EXTS,
  CODE_EXTS,
  decodeXmlEntities,
  stripXmlTags,
  tokenizeText,
  parseProjectJson,
  extractMindPlusSummary,
  extractDocxSummary,
  extractPptxSummary,
  extractExcelSummary,
  extractFileSummary
};
