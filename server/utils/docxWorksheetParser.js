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
  const re = /<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>/g;
  let m;
  while ((m = re.exec(pXml)) !== null) {
    parts.push(decodeXmlEntities(m[1]));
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
  if (!txt || /_{3,}/.test(txt)) {
    return {
      type: 'input',
      text: '',
      placeholder: /_{3,}/.test(txt) ? txt : '请输入...',
      options: []
    };
  }
  const headerIsChoice = /圈选|判断|选择|哪/.test(`${colHeader || ''} ${rowHeader || ''}`);
  if (headerIsChoice && txt.includes('/')) {
    const parts = txt.split('/').map((s) => s.trim()).filter(Boolean);
    if (parts.length >= 2 && parts.length <= 5 && parts.every((p) => p.length <= 10 && !/_/.test(p))) {
      return {
        type: 'choice',
        text: '',
        placeholder: '',
        options: parts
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

function parseDocxWorksheet(buffer, { id = '', hasHtml = false, fallbackTitle = '新课堂学习单' } = {}) {
  const zip = new AdmZip(buffer);
  const xml = zip.readAsText('word/document.xml');
  if (!xml) {
    throw new Error('无法读取 Word 文档正文（word/document.xml）');
  }

  const bodyMatch = xml.match(/<w:body>([\s\S]*)<\/w:body>/);
  const body = bodyMatch ? bodyMatch[1] : xml;
  const blocks = [];
  const blockRe = /<w:tbl\b[\s\S]*?<\/w:tbl>|<w:p\b[\s\S]*?<\/w:p>/g;
  let bm;
  while ((bm = blockRe.exec(body)) !== null) {
    const chunk = bm[0];
    if (chunk.startsWith('<w:tbl')) {
      const rows = extractTableRows(chunk);
      if (rows.length >= 2) blocks.push({ kind: 'table', rows });
    } else {
      const text = extractParagraphText(chunk);
      if (text) blocks.push({ kind: 'p', text });
    }
  }

  let title = '';
  let coreQuestion = '';
  const activities = [];
  let currentAct = null;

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
  const metaInlineRe = /(姓名|班级|学号|座号)[：:]/;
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
        label: '请直接在下方表格中填写或点选记录：',
        headers,
        rows,
        required: true,
        hint: ''
      });
      continue;
    }

    const text = blk.text;
    if (underlineOnlyRe.test(text)) continue;
    if (navChipRe.test(text) && activities.length === 0) continue;

    if (!title && activities.length === 0 && !actHeaderRe.test(text)) {
      let cleanTitle = text.replace(/\s*学习单\s*$/, '').replace(/\s{2,}/g, ' ').trim();
      const nextBlk = blocks[i + 1];
      if (cleanTitle.length <= 8 && nextBlk && nextBlk.kind === 'p' && !metaLineRe.test(nextBlk.text) && !metaInlineRe.test(nextBlk.text)) {
        cleanTitle = `${cleanTitle} ${nextBlk.text.trim()}`;
        i += 1;
      }
      title = cleanTitle;
      continue;
    }

    if ((metaLineRe.test(text) || metaInlineRe.test(text)) && activities.length === 0) {
      continue;
    }

    if (/^(?:核心问题|问题|今天的任务|本课任务)[：:]/.test(text) && activities.length === 0) {
      coreQuestion = text.replace(/^(?:核心问题|问题|今天的任务|本课任务)[：:]\s*/, '').trim();
      continue;
    }

    if (actHeaderRe.test(text)) {
      currentAct = null;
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
      act.items.push({
        id: `item_${act.order}_${act.items.length + 1}`,
        type: 'single_choice',
        label: scSame.stem || text,
        options: scSame.options,
        correctValue: '',
        required: true,
        hint: ''
      });
      continue;
    }

    // Check single-choice split across two paragraphs (stem in this p, options A. B. C. in next p)
    const nextBlk = blocks[i + 1];
    if (nextBlk && nextBlk.kind === 'p') {
      const scNext = parseSingleChoiceFromText(nextBlk.text);
      if (scNext && !scNext.stem) {
        act.items.push({
          id: `item_${act.order}_${act.items.length + 1}`,
          type: 'single_choice',
          label: text,
          options: scNext.options,
          correctValue: '',
          required: true,
          hint: ''
        });
        i += 1;
        continue;
      }
    }

    // Treat remaining numbered/question lines as short_text
    if (/^\d+[.、\s]|_{2,}|[？?]$|^(?:思考|总结|观察|发现|结论)/.test(text) || act.question) {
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
