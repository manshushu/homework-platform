'use strict';
const fs = require('fs');
const path = require('path');
const { extractFileSummary, tokenizeText } = require('./fileExtractor');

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

function detectBestLessonPreset(submissionSummary, originalName, presets = [], {requireUnique=false} = {}) {
  if (!Array.isArray(presets) || presets.length === 0) {
    return { preset: null, confidence: 0, matchMethod: 'none' };
  }

  const stuFeatures = buildSummaryFeatureSets(submissionSummary);
  const kind = submissionSummary?.kind || 'other';
  let bestCandidate = null, nextScore = 0;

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
      nextScore=Math.max(nextScore,bestCandidate?.combinedScore||0);
      bestCandidate = { entry, filenameScore, contentScore, combinedScore };
    } else nextScore=Math.max(nextScore,combinedScore);
  }

  if (!bestCandidate || (requireUnique && bestCandidate.combinedScore-nextScore<0.08)) {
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
  return sameKindRefs;
}

module.exports = {
  clearPresetRefCache,
  computeSetDice,
  buildSummaryFeatureSets,
  parsePresetNameMeta,
  loadReferenceSummaries,
  getCachedPresetEntry,
  computeFilenamePresetScore,
  computeContentPresetScore,
  detectBestLessonPreset,
  filterSameKindReferences
};
