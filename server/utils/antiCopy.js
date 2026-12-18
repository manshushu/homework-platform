const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const homeworkChecker = require('./homeworkChecker');

const materialHashCache = new Map();
const summaryCache = new Map();
const MAX_MATERIAL_HASH_CACHE = 400;
const MAX_SUMMARY_CACHE = 400;

function computeFileSha256(filePath) {
  if (!filePath || !fs.existsSync(filePath)) return '';
  try {
    const buf = fs.readFileSync(filePath);
    return crypto.createHash('sha256').update(buf).digest('hex');
  } catch (err) {
    return '';
  }
}

function getCachedFileSummary(filePath, originalName = '') {
  if (!filePath || !fs.existsSync(filePath)) return null;
  try {
    const stat = fs.statSync(filePath);
    const key = `${filePath}:${stat.size}:${Math.floor(stat.mtimeMs)}`;
    if (summaryCache.has(key)) {
      return summaryCache.get(key);
    }
    const summary = homeworkChecker.extractFileSummary(filePath, originalName || path.basename(filePath));
    if (summaryCache.size >= MAX_SUMMARY_CACHE) {
      const firstKey = summaryCache.keys().next().value;
      summaryCache.delete(firstKey);
    }
    summaryCache.set(key, summary);
    return summary;
  } catch (err) {
    return null;
  }
}

function getMaterialHashMap(materials = []) {
  const hashMap = new Map();
  for (const mat of materials) {
    if (!mat?.file_path || !fs.existsSync(mat.file_path)) continue;
    try {
      const stat = fs.statSync(mat.file_path);
      const cacheKey = `${mat.file_path}:${stat.size}:${Math.floor(stat.mtimeMs)}`;
      let hash = materialHashCache.get(cacheKey);
      if (!hash) {
        hash = computeFileSha256(mat.file_path);
        if (hash) {
          if (materialHashCache.size >= MAX_MATERIAL_HASH_CACHE) {
            const firstKey = materialHashCache.keys().next().value;
            materialHashCache.delete(firstKey);
          }
          materialHashCache.set(cacheKey, hash);
        }
      }
      if (hash && !hashMap.has(hash)) {
        hashMap.set(hash, {
          id: mat.id,
          title: mat.title || mat.original_name || path.basename(mat.file_path),
          originalName: mat.original_name || path.basename(mat.file_path)
        });
      }
    } catch (err) {
      // ignore unreadable material files
    }
  }
  return hashMap;
}

function tokenizeForDice(text) {
  const clean = String(text || '').toLowerCase().replace(/[^\u4e00-\u9fa5a-z0-9]+/g, ' ').trim();
  if (!clean) return new Set();
  const tokens = new Set();
  for (const part of clean.split(/\s+/)) {
    if (!part) continue;
    if (/^[a-z0-9]+$/.test(part)) {
      if (part.length >= 2) tokens.add(part);
    } else if (part.length <= 2) {
      tokens.add(part);
    } else {
      for (let i = 0; i <= part.length - 2; i++) {
        tokens.add(part.slice(i, i + 2));
      }
    }
  }
  return tokens;
}

function computeTextDice(textA, textB) {
  const setA = tokenizeForDice(textA);
  const setB = tokenizeForDice(textB);
  if (setA.size === 0 || setB.size === 0) return 0;
  const [small, large] = setA.size <= setB.size ? [setA, setB] : [setB, setA];
  let matched = 0;
  for (const t of small) {
    if (large.has(t)) matched += 1;
  }
  return (2 * matched) / (setA.size + setB.size);
}

function stripIdentityHeaders(plainText, studentName = '', studentNo = '') {
  const rawLines = String(plainText || '').split(/\r?\n/);
  const cleanLines = [];
  const cleanName = String(studentName || '').trim();
  const numStr = studentNo ? String(Number(studentNo)) : '';
  const paddedNo = numStr ? numStr.padStart(2, '0') : '';

  for (const raw of rawLines) {
    let line = raw.trim().replace(/\s+/g, ' ');
    if (!line) continue;

    // Strip inline student identity fields such as "姓名：张三 班级：七年级4班 学号：08"
    line = line
      .replace(/(?:姓名|班级|学号|座号|本组号|组号|日期|作品文件名)\s*[:：]\s*[^\s|]*/g, '')
      .replace(/[_＿]{2,}/g, '')
      .trim();

    if (cleanName && cleanName.length >= 2) {
      line = line.split(cleanName).join('').trim();
    }
    if (paddedNo && line === paddedNo) continue;
    if (numStr && line === numStr) continue;

    if (line && line.replace(/[\s|｜\-:：]+/g, '').length > 0) {
      cleanLines.push(line);
    }
  }

  return {
    lines: cleanLines,
    cleanText: cleanLines.join('\n')
  };
}

function formatPeerLabel(peer) {
  const no = String(peer.student_no).padStart(2, '0');
  const name = peer.student_name ? peer.student_name : '';
  return `${no}号${name}`;
}

function computeMinutesBetween(tsEarlier, tsLater) {
  if (!tsEarlier || !tsLater) return null;
  const t1 = Date.parse(String(tsEarlier).trim().replace(' ', 'T'));
  const t2 = Date.parse(String(tsLater).trim().replace(' ', 'T'));
  if (Number.isNaN(t1) || Number.isNaN(t2)) return null;
  return Math.max(0, Math.round((t2 - t1) / 60000));
}

function computeMindPlusSimilarity(stuSummary, peerSummary) {
  const opsA = stuSummary.opcodeCounts || {};
  const opsB = peerSummary.opcodeCounts || {};
  const allOps = new Set([...Object.keys(opsA), ...Object.keys(opsB)]);
  let diffSum = 0;
  let totalSum = 0;
  for (const op of allOps) {
    const a = Number(opsA[op]) || 0;
    const b = Number(opsB[op]) || 0;
    diffSum += Math.abs(a - b);
    totalSum += a + b;
  }
  const opcodeL1 = totalSum > 0 ? 1 - diffSum / totalSum : 0;

  const buildMetaSet = (sum) => {
    const set = new Set();
    for (const sp of sum.sprites || []) {
      const n = String(sp?.name || '').trim().toLowerCase();
      if (n && n !== 'stage' && n !== '舞台') set.add(`sp:${n}`);
    }
    for (const v of sum.variables || []) {
      const vn = String(v || '').trim().toLowerCase();
      if (vn && vn !== '我的变量' && vn !== 'my variable') set.add(`var:${vn}`);
    }
    for (const lit of sum.stringLiterals || []) {
      const ln = String(lit || '').trim().toLowerCase();
      if (ln.length >= 2 && !/^-?\d+(\.\d+)?$/.test(ln)) set.add(`lit:${ln}`);
    }
    return set;
  };

  const setA = buildMetaSet(stuSummary);
  const setB = buildMetaSet(peerSummary);
  let metaDice = 0;
  if (setA.size > 0 && setB.size > 0) {
    const [small, large] = setA.size <= setB.size ? [setA, setB] : [setB, setA];
    let matched = 0;
    for (const item of small) {
      if (large.has(item)) matched += 1;
    }
    metaDice = (2 * matched) / (setA.size + setB.size);
  }

  return {
    opcodeL1,
    metaDice,
    hasMeta: setA.size > 0 && setB.size > 0
  };
}

function findNearDuplicatePeer(submission, otherPeers) {
  const stuSum = getCachedFileSummary(submission.file_path, submission.original_name);
  if (!stuSum || stuSum.isValid === false) return null;

  if (stuSum.kind === 'docx') {
    const stuStripped = stripIdentityHeaders(stuSum.plainText, submission.student_name, submission.student_no);
    const stuChars = stuStripped.cleanText.replace(/\s+/g, '').length;
    if (stuChars < 25) return null;

    const docxPeers = [];
    for (const peer of otherPeers) {
      const pExt = path.extname(peer.original_name || peer.file_path || '').toLowerCase();
      if (pExt !== '.docx') continue;
      const pSum = getCachedFileSummary(peer.file_path, peer.original_name);
      if (!pSum || !pSum.isValid || pSum.kind !== 'docx') continue;
      const pStripped = stripIdentityHeaders(pSum.plainText, peer.student_name, peer.student_no);
      docxPeers.push({ peer, stripped: pStripped });
    }
    if (docxPeers.length === 0) return null;

    // When 3+ worksheets exist in the same class today, subtract shared template lines
    if (docxPeers.length >= 2) {
      const allDocs = [stuStripped, ...docxPeers.map((d) => d.stripped)];
      const lineFreq = new Map();
      for (const doc of allDocs) {
        const uniqLines = new Set(doc.lines);
        for (const line of uniqLines) {
          lineFreq.set(line, (lineFreq.get(line) || 0) + 1);
        }
      }
      const templateThreshold = Math.ceil(allDocs.length * 0.6);
      const templateLines = new Set();
      for (const [line, cnt] of lineFreq.entries()) {
        if (cnt >= templateThreshold) templateLines.add(line);
      }

      const stuAuthored = stuStripped.lines.filter((l) => !templateLines.has(l)).join('\n');
      const stuAuthoredChars = stuAuthored.replace(/\s+/g, '').length;
      if (stuAuthoredChars >= 25) {
        let bestMatch = null;
        for (const item of docxPeers) {
          const peerAuthored = item.stripped.lines.filter((l) => !templateLines.has(l)).join('\n');
          const peerAuthoredChars = peerAuthored.replace(/\s+/g, '').length;
          if (peerAuthoredChars < 25) continue;
          const sim = computeTextDice(stuAuthored, peerAuthored);
          if (sim >= 0.92 && (!bestMatch || sim > bestMatch.similarity)) {
            bestMatch = { peer: item.peer, similarity: sim };
          }
        }
        if (bestMatch) {
          return {
            peer: bestMatch.peer,
            similarityPct: Math.round(bestMatch.similarity * 100),
            method: 'docx_authored'
          };
        }
        return null;
      }
    }

    // Fallback when fewer than 2 docx peers exist (or authored lines didn't isolate): strict full stripped check
    if (stuChars < 120) return null;
    let bestFull = null;
    for (const item of docxPeers) {
      const peerChars = item.stripped.cleanText.replace(/\s+/g, '').length;
      if (peerChars < 120) continue;
      const maxLenDiff = Math.max(4, stuChars * 0.02);
      if (Math.abs(stuChars - peerChars) > maxLenDiff) continue;
      const sim = computeTextDice(stuStripped.cleanText, item.stripped.cleanText);
      if (sim >= 0.985 && (!bestFull || sim > bestFull.similarity)) {
        bestFull = { peer: item.peer, similarity: sim };
      }
    }
    if (bestFull) {
      return {
        peer: bestFull.peer,
        similarityPct: Math.round(bestFull.similarity * 100),
        method: 'docx_full'
      };
    }
    return null;
  }

  if (stuSum.kind === 'mindplus') {
    if (stuSum.blockCount < 10) return null;
    let bestMp = null;
    for (const peer of otherPeers) {
      const pExt = path.extname(peer.original_name || peer.file_path || '').toLowerCase();
      if (pExt !== '.mp' && pExt !== '.sb3') continue;
      const pSum = getCachedFileSummary(peer.file_path, peer.original_name);
      if (!pSum || !pSum.isValid || pSum.kind !== 'mindplus' || pSum.blockCount < 10) continue;
      const { opcodeL1, metaDice, hasMeta } = computeMindPlusSimilarity(stuSum, pSum);
      const isNear = opcodeL1 >= 0.98 && (hasMeta ? metaDice >= 0.96 : opcodeL1 >= 0.99);
      if (isNear) {
        const combined = hasMeta ? (opcodeL1 * 0.6 + metaDice * 0.4) : opcodeL1;
        if (!bestMp || combined > bestMp.similarity) {
          bestMp = { peer, similarity: combined };
        }
      }
    }
    if (bestMp) {
      return {
        peer: bestMp.peer,
        similarityPct: Math.round(bestMp.similarity * 100),
        method: 'mindplus_structure'
      };
    }
    return null;
  }

  if (stuSum.kind === 'code' || stuSum.kind === 'html') {
    if (stuSum.nonEmptyLines < 6) return null;
    const normStu = String(stuSum.codeText || '').replace(/\s+/g, '');
    if (normStu.length < 80) return null;
    let bestCode = null;
    for (const peer of otherPeers) {
      const pSum = getCachedFileSummary(peer.file_path, peer.original_name);
      if (!pSum || !pSum.isValid || (pSum.kind !== 'code' && pSum.kind !== 'html') || pSum.nonEmptyLines < 6) continue;
      const sim = computeTextDice(stuSum.codeText, pSum.codeText);
      if (sim >= 0.96 && (!bestCode || sim > bestCode.similarity)) {
        bestCode = { peer, similarity: sim };
      }
    }
    if (bestCode) {
      return {
        peer: bestCode.peer,
        similarityPct: Math.round(bestCode.similarity * 100),
        method: 'code_similarity'
      };
    }
    return null;
  }

  return null;
}

function evaluateAntiCopyTier(flags = [], plagiarismFlag = '') {
  const flagList = Array.isArray(flags) && flags.length > 0
    ? flags
    : (plagiarismFlag ? [plagiarismFlag] : []);
  if (!plagiarismFlag && flagList.length === 0) {
    return { shouldHoldPet: false, severity: 'none' };
  }
  const isHighSuspicion = flagList.includes('untouched_template')
    || flagList.includes('exact_file')
    || (flagList.includes('same_device') && flagList.includes('near_duplicate'));
  return {
    shouldHoldPet: false,
    severity: isHighSuspicion ? 'high' : 'warn'
  };
}

function shouldHoldPetForRecord() {
  return false;
}

function checkSubmissionAntiCopy({ submission, peers = [], materials = [] }) {
  const fileHash = submission.file_hash || computeFileSha256(submission.file_path);
  const deviceId = String(submission.device_id || '').trim();
  const otherPeers = peers.filter(
    (p) => Number(p.student_no) !== Number(submission.student_no) && Number(p.id) !== Number(submission.id)
  );

  const flags = [];
  const summaryParts = [];
  const detail = {
    flags,
    deviceId,
    fileHash
  };

  // Check 0: Untouched teacher material template
  const matHashMap = getMaterialHashMap(materials);
  const matchedMaterial = fileHash ? matHashMap.get(fileHash) : null;
  if (matchedMaterial) {
    flags.push('untouched_template');
    detail.untouchedMaterial = matchedMaterial;
    summaryParts.push(`与下发原模板「${matchedMaterial.title}」完全一致（疑似未作答直接提交）`);
  }

  // Check 1: Same browser/device used by multiple students in the same class today
  if (deviceId.length >= 6) {
    const devicePeerMap = new Map();
    for (const peer of otherPeers) {
      if (peer.device_id && peer.device_id === deviceId) {
        const key = Number(peer.student_no);
        if (!devicePeerMap.has(key)) {
          devicePeerMap.set(key, {
            studentNo: key,
            studentName: peer.student_name || '',
            submittedAt: peer.submitted_at || peer.updated_at || ''
          });
        }
      }
    }
    if (devicePeerMap.size > 0) {
      const sameDevicePeers = Array.from(devicePeerMap.values());
      flags.push('same_device');
      detail.sameDevicePeers = sameDevicePeers;
      const labels = sameDevicePeers.map((p) => `${String(p.studentNo).padStart(2, '0')}号${p.studentName}`).join('、');
      summaryParts.push(`同台电脑今日已为 ${labels} 交过作业`);
    }
  }

  // Check 2 & 3: Exact file copy or near-duplicate content (skip if already identified as blank teacher material)
  if (!matchedMaterial && fileHash && otherPeers.length > 0) {
    let exactPeer = null;
    for (const peer of otherPeers) {
      let peerHash = peer.file_hash;
      if (!peerHash && Number(peer.file_size) === Number(submission.file_size) && peer.file_path && fs.existsSync(peer.file_path)) {
        peerHash = computeFileSha256(peer.file_path);
      }
      if (peerHash && peerHash === fileHash) {
        exactPeer = peer;
        break;
      }
    }

    if (exactPeer) {
      flags.push('exact_file');
      const minutesEarlier = computeMinutesBetween(exactPeer.submitted_at || exactPeer.updated_at, submission.submitted_at);
      detail.matchedPeer = {
        id: exactPeer.id,
        studentNo: Number(exactPeer.student_no),
        studentName: exactPeer.student_name || '',
        originalName: exactPeer.original_name || '',
        submittedAt: exactPeer.submitted_at || exactPeer.updated_at || '',
        minutesEarlier
      };
      const timeHint = minutesEarlier !== null ? `（早交 ${minutesEarlier} 分钟）` : '';
      summaryParts.push(`文件内容与 ${formatPeerLabel(exactPeer)} 提交的完全一致${timeHint}`);
    } else {
      const nearMatch = findNearDuplicatePeer(submission, otherPeers);
      if (nearMatch) {
        flags.push('near_duplicate');
        const peer = nearMatch.peer;
        const minutesEarlier = computeMinutesBetween(peer.submitted_at || peer.updated_at, submission.submitted_at);
        detail.matchedPeer = {
          id: peer.id,
          studentNo: Number(peer.student_no),
          studentName: peer.student_name || '',
          originalName: peer.original_name || '',
          submittedAt: peer.submitted_at || peer.updated_at || '',
          similarityPct: nearMatch.similarityPct,
          method: nearMatch.method,
          minutesEarlier
        };
        const timeHint = minutesEarlier !== null ? `（早交 ${minutesEarlier} 分钟）` : '';
        summaryParts.push(`作答/结构与 ${formatPeerLabel(peer)} 高度雷同（${nearMatch.similarityPct}%）${timeHint}`);
      }
    }
  }

  const priority = ['untouched_template', 'exact_file', 'near_duplicate', 'same_device'];
  const plagiarismFlag = priority.find((f) => flags.includes(f)) || '';
  const { shouldHoldPet, severity } = evaluateAntiCopyTier(flags, plagiarismFlag);
  detail.summary = summaryParts.join('；');
  detail.severity = severity;
  detail.holdPet = shouldHoldPet;

  return {
    flagged: Boolean(plagiarismFlag),
    plagiarismFlag,
    severity,
    shouldHoldPet,
    plagiarismDetail: detail
  };
}

module.exports = {
  computeFileSha256,
  stripIdentityHeaders,
  computeTextDice,
  evaluateAntiCopyTier,
  shouldHoldPetForRecord,
  checkSubmissionAntiCopy
};
