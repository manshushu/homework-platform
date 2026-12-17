const AdmZip = require('adm-zip');

function decodeXmlEntities(str) {
  return String(str || '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

function extractParagraphText(pXml) {
  const parts = [];
  const re = /<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|<w:(?:br|tab)\b[^>]*\/>/g;
  let m;
  while ((m = re.exec(pXml)) !== null) {
    parts.push(m[1] === undefined ? ' ' : decodeXmlEntities(m[1]));
  }
  return parts.join('').replace(/\u00a0/g, ' ').trim();
}

function extractTableRows(tblXml) {
  const rows = [];
  const trRe = /<w:tr\b[\s\S]*?<\/w:tr>/g;
  let trMatch;
  while ((trMatch = trRe.exec(tblXml)) !== null) {
    const cells = [];
    const tcRe = /<w:tc\b[\s\S]*?<\/w:tc>/g;
    let tcMatch;
    while ((tcMatch = tcRe.exec(trMatch[0])) !== null) {
      const pRe = /<w:p\b[\s\S]*?<\/w:p>/g;
      const cellLines = [];
      let pMatch;
      while ((pMatch = pRe.exec(tcMatch[0])) !== null) {
        const txt = extractParagraphText(pMatch[0]);
        if (txt) cellLines.push(txt);
      }
      cells.push(cellLines.join(' ').trim());
    }
    if (cells.length > 0) rows.push(cells);
  }
  return rows;
}

function parseSingleChoiceFromText(text) {
  const optRe = /(?:^|\s)([A-F])[.．、]\s*/g;
  const matches = [];
  let m;
  while ((m = optRe.exec(text)) !== null) {
    matches.push({ letter: m[1], index: m.index, fullMatchLen: m[0].length });
  }
  if (matches.length < 2 || matches[0].letter !== 'A') return null;

  const stem = text.slice(0, matches[0].index).trim();
  const options = [];
  for (let i = 0; i < matches.length; i++) {
    const cur = matches[i];
    const nextIdx = i + 1 < matches.length ? matches[i + 1].index : text.length;
    const rawBody = text.slice(cur.index + cur.fullMatchLen, nextIdx).trim();
    options.push({
      value: cur.letter,
      label: `${cur.letter}. ${rawBody}`
    });
  }
  return { stem, options };
}

function classifyTableCell(cellText, colHeader, rowHeader = '') {
  const txt = String(cellText || '').trim();
  if (!txt || /_{3,}/.test(txt) || /^[（(][\s\u3000｜|—\-_]*[）)]$/.test(txt)) {
    return {
      type: 'input',
      text: '',
      placeholder: txt && !/^_{3,}$/.test(txt) ? txt : (/_{3,}/.test(txt) ? txt : '请输入...'),
      options: []
    };
  }
  const headerText = `${colHeader || ''} ${rowHeader || ''}`;
  const headerIsChoice = /圈|选|判断|哪|勾|单选|多选/.test(headerText);
  if (headerIsChoice && /[/／]/.test(txt)) {
    const parts = txt.split(/[/／]/).map((s) => s.trim()).filter(Boolean);
    if (parts.length >= 2 && parts.length <= 6 && parts.every((p) => p.length <= 16 && !/_/.test(p))) {
      const isMulti = /所有符合|多选|多项|可多选|全选/.test(headerText);
      return {
        type: 'choice',
        text: '',
        placeholder: '',
        options: parts,
        ...(isMulti ? { multi: true } : {})
      };
    }
  }
  return {
    type: 'text',
    text: txt,
    placeholder: '',
    options: []
  };
}

function splitMergedTableRows(rows) {
  if (!Array.isArray(rows) || rows.length < 2) return [];
  const groups = [];
  let start = 0;
  for (let i = 1; i < rows.length; i++) {
    if (rows[i].length !== rows[start].length && i - start >= 2 && rows.length - i >= 2) {
      groups.push(rows.slice(start, i));
      start = i;
    }
  }
  groups.push(rows.slice(start));
  return groups;
}

function splitTeacherAnswer(text) {
  const match = text.match(/(^|\s+)(?:【\s*(?:参考答案|正确答案|答案)\s*】\s*[:：]?\s*|(?:参考答案|正确答案|答案)\s*[:：]\s*)(.*)$/u)
    || text.match(/(【\s*(?:参考答案|正确答案|答案)\s*】)\s*[:：]?\s*(.*)$/u)
    || text.match(/(^|\s+)(?:→|->)\s*参考(?:答案)?\s*[:：]\s*(.*)$/u);
  return match ? { text: text.slice(0, match.index).trim(), key: match[2].trim() } : null;
}

function collectTeacherAnswers(blocks) {
  const studentBlocks = [];
  for (const block of blocks) {
    if (block.kind === 'table') {
      studentBlocks.push(block);
      continue;
    }
    const line = block.text;
    // A teacher-only appendix is not part of the student worksheet.
    if (/^(?:【\s*)?(?:教师用参考答案|答案与解析|参考答案|正确答案|答案)(?:\s*】)?\s*[:：]?\s*$/u.test(line)) break;
    if (/^(?:【\s*)?(?:答案解析|教师解析)(?:\s*】)?\s*[:：]/u.test(line)) continue;
    const answer = splitTeacherAnswer(line);
    if (!answer) {
      studentBlocks.push(block);
    } else if (answer.text) {
      studentBlocks.push({ ...block, text: answer.text, keys: [answer.key] });
    } else {
      const previous = studentBlocks.at(-1);
      if (previous?.kind === 'p') (previous.keys ||= []).push(answer.key);
    }
  }
  return studentBlocks;
}

function resolveChoiceAnswer(options, blocks) {
  const raw = blocks.flatMap((b) => b.keys || []);
  if (!raw.length || options.some((o, i) => o.value !== 'ABCDEF'[i] || o.label.length < 4)) return '';
  const letters = raw.map((s) => s.normalize('NFKC').toUpperCase().match(/^([A-F])\s*[.。]?$/u)?.[1]);
  return letters.every((v) => v && v === letters[0]) && options.some((o) => o.value === letters[0])
    ? letters[0] : '';
}

function splitChoiceOptions(blocks, start) {
  const first = blocks[start];
  if (first?.kind !== 'p') return null;
  const whole = parseSingleChoiceFromText(first.text);
  if (whole && !whole.stem) return { options: whole.options, blocks: [first] };
  const lines = [];
  for (let j = start; lines.length < 6; j += 1) {
    const part = blocks[j];
    if (part?.kind !== 'p') break;
    const m = part.text.match(/^([A-F])[.．、]\s*(\S.*)$/u);
    if (!m || m[1] !== 'ABCDEF'[lines.length]) break;
    lines.push(part);
    if (part.keys?.length) break;
  }
  if (lines.length < 2) return null;
  const combined = parseSingleChoiceFromText(lines.map((line) => line.text).join(' '));
  return combined && { options: combined.options, blocks: lines };
}

function parseDocxWorksheet(buffer, { id = '', hasHtml = false, fallbackTitle = '新课堂学习单' } = {}) {
  const zip = new AdmZip(buffer);
  const xml = zip.readAsText('word/document.xml');
  if (!xml) {
    throw new Error('无法读取 Word 文档正文（word/document.xml）');
  }

  const bodyMatch = xml.match(/<w:body>([\s\S]*)<\/w:body>/);
  const body = bodyMatch ? bodyMatch[1] : xml;
  let blocks = [];
  const blockRe = /<w:tbl\b[\s\S]*?<\/w:tbl>|<w:p\b[\s\S]*?<\/w:p>/g;
  let bm;
  while ((bm = blockRe.exec(body)) !== null) {
    const chunk = bm[0];
    if (chunk.startsWith('<w:tbl')) {
      const rows = extractTableRows(chunk);
      for (const subRows of splitMergedTableRows(rows)) {
        blocks.push({ kind: 'table', rows: subRows });
      }
    } else {
      const text = extractParagraphText(chunk);
      if (text) blocks.push({ kind: 'p', text });
    }
  }

  blocks = collectTeacherAnswers(blocks);

  let title = '';
  let coreQuestion = '';
  const activities = [];
  let currentAct = null;
  let pendingTableLabel = '';

  function ensureActivity(customTitle = '') {
    if (currentAct) return currentAct;
    const order = activities.length + 1;
    currentAct = {
      id: `act_${order}`,
      order,
      title: customTitle || `活动${order}`,
      question: '',
      iframeFile: hasHtml ? 'app.html' : '',
      iframeQuery: hasHtml ? `?activity=${order}&embed=1` : '',
      iframeHeight: 560,
      hint: '',
      items: []
    };
    activities.push(currentAct);
    return currentAct;
  }

  const actHeaderRe = /^(?:活动|任务|步骤|探究|关卡)[一二三四五六七八九十\d]+[：:、.\s]|^A\d+\s+/;
  const metaLineRe = /^(?:姓名|班级|学号|座号|小组|本课任务|任务状态|本课任务进度)[：:]?$/i;
  const metaInlineRe = /(姓名|班级|学号|座号)[：:]|^(?:对应文件|配套文件|适用网页|打开网页)[：:]|(?:姓名|班级|学号|座号|小组)\s*(?:[：:]|_{2,})/;
  const isMetaHeaderLine = (line) => {
    if (metaLineRe.test(line) || metaInlineRe.test(line)) return true;
    const metaHits = (line.match(/班级|姓名|学号|座号|小组/g) || []).length;
    return metaHits >= 2;
  };
  const isRepeatedTitleLine = (line, docTitle) => {
    if (!docTitle) return false;
    const normTitle = docTitle.replace(/\s+/g, '').replace(/(?:学习单|参考答案)$/, '');
    const normLine = line.replace(/\s+/g, '');
    if (!normTitle) return false;
    const stripped = normLine.replace(/(?:学习单|参考答案)?\d*$/, '');
    return stripped === normTitle;
  };
  const infoNoteRe = /^(?:边界提示|温馨提示|小贴士|注意事项|注意|说明|提示|教师讲解|老师讲解|老师给出名称|知识卡片|背景知识)[：:]/;
  const tableCaptionRe = /(?:[：:]\s*$|^表[一二三四五六七八九十\d]|下表|表里|每格|对比|记录)/;
  const navChipRe = /^[①②③④⑤⑥⑦⑧⑨⑩]\s*\S{1,12}$/;
  const underlineOnlyRe = /^[_\s—\-~～]+$/;

  for (let i = 0; i < blocks.length; i++) {
    const blk = blocks[i];

    if (blk.kind === 'table') {
      const act = ensureActivity();
      const rawHeaders = blk.rows[0] || [];
      const colCount = Math.max(...blk.rows.map((r) => r.length));
      const headers = Array.from({ length: colCount }, (_, cIdx) => rawHeaders[cIdx] || `列${cIdx + 1}`);
      const rows = blk.rows.slice(1).map((rawRow) => {
        const rowHeader = rawRow[0] || '';
        return Array.from({ length: colCount }, (_, cIdx) => classifyTableCell(rawRow[cIdx] || '', headers[cIdx], rowHeader));
      });
      act.items.push({
        id: `item_${act.order}_tbl_${act.items.length + 1}`,
        type: 'table',
        label: pendingTableLabel || '请直接在下方表格中填写或点选记录：',
        headers,
        rows,
        required: true,
        hint: ''
      });
      pendingTableLabel = '';
      continue;
    }

    const text = blk.text;
    if (underlineOnlyRe.test(text)) continue;
    if (navChipRe.test(text) && activities.length === 0) continue;

    if (!title && activities.length === 0 && !actHeaderRe.test(text)) {
      let cleanTitle = text.replace(/\s*学习单\s*$/, '').replace(/\s{2,}/g, ' ').trim();
      const nextBlk = blocks[i + 1];
      if (cleanTitle.length <= 8 && nextBlk && nextBlk.kind === 'p' && !isMetaHeaderLine(nextBlk.text)) {
        cleanTitle = `${cleanTitle} ${nextBlk.text.trim()}`;
        i += 1;
      }
      title = cleanTitle;
      continue;
    }

    if (isRepeatedTitleLine(text, title)) {
      continue;
    }

    if (isMetaHeaderLine(text) && activities.length === 0) {
      continue;
    }

    if (/^(?:核心问题|问题|今天的任务|本课任务)[：:]/.test(text) && activities.length === 0) {
      coreQuestion = text.replace(/^(?:核心问题|问题|今天的任务|本课任务)[：:]\s*/, '').trim();
      continue;
    }

    if (actHeaderRe.test(text)) {
      currentAct = null;
      pendingTableLabel = '';
      ensureActivity(text);
      continue;
    }

    const act = ensureActivity();

    if (/^(?:操作|任务说明|实验说明|步骤)[：:]/.test(text) && !act.question) {
      act.question = text.replace(/^(?:操作|任务说明|实验说明|步骤)[：:]\s*/, '').trim();
      continue;
    }

    // Check single-choice in current paragraph
    const scSame = parseSingleChoiceFromText(text);
    if (scSame) {
      pendingTableLabel = '';
      act.items.push({
        id: `item_${act.order}_${act.items.length + 1}`,
        type: 'single_choice',
        label: scSame.stem || text,
        options: scSame.options,
        correctValue: resolveChoiceAnswer(scSame.options, [blk]),
        required: true,
        hint: ''
      });
      continue;
    }

    // Check single-choice split across two paragraphs (stem in this p, options A. B. C. in next p)
    const scNext = splitChoiceOptions(blocks, i + 1);
    if (scNext) {
      pendingTableLabel = '';
      act.items.push({
        id: `item_${act.order}_${act.items.length + 1}`,
        type: 'single_choice',
        label: text,
        options: scNext.options,
        correctValue: resolveChoiceAnswer(scNext.options, [blk, ...scNext.blocks]),
        required: true,
        hint: ''
      });
      i += scNext.blocks.length;
      continue;
    }

    // Informational notes / boundary prompts go to activity hint instead of required short_text items
    if (infoNoteRe.test(text) && !/_{2,}/.test(text) && !/[？?]$/.test(text)) {
      act.hint = act.hint ? `${act.hint}\n${text}` : text;
      continue;
    }

    // Table caption immediately preceding a table block becomes that table's label
    if (act.question && blocks[i + 1]?.kind === 'table' && !/_{2,}/.test(text) && !/[？?]$/.test(text) && tableCaptionRe.test(text)) {
      pendingTableLabel = text;
      continue;
    }

    // Treat remaining numbered/question lines as short_text
    if (/^\d+[.、\s]|_{2,}|[？?]$|^(?:思考|总结|观察|发现|结论)/.test(text) || act.question) {
      pendingTableLabel = '';
      act.items.push({
        id: `item_${act.order}_${act.items.length + 1}`,
        type: 'short_text',
        label: text,
        placeholder: '请自己动手输入你的观察或回答...',
        options: [],
        correctValue: '',
        required: true,
        hint: ''
      });
    } else if (!act.question) {
      act.question = text;
    }
  }

  if (activities.length === 0) {
    ensureActivity('活动一：课堂探究');
  }

  const finalId = id || `lesson_${Date.now().toString(36)}`;
  return {
    id: finalId,
    version: '1.0.0',
    lessonCode: '',
    title: title || fallbackTitle,
    subtitle: '',
    moduleType: 'iframe_app',
    appUpdatedAt: Date.now(),
    coreQuestion,
    activities
  };
}

module.exports = {
  parseDocxWorksheet
};
