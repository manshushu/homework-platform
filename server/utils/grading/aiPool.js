'use strict';
const fs = require('fs');
const aiUsage = require('../aiUsage');
const { IMAGE_EXTS } = require('./fileExtractor');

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

async function callAiModel(promptText, creds, imageInfo = null, purpose = "grading") {
  const started = Date.now();
  let usageResponse = null, outcome = "transport_error";
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), purpose==='worksheet'?30000:20000);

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
      usageResponse = json;
      outcome = resp.ok ? "ok" : "http_error";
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
      usageResponse = json;
      outcome = resp.ok ? "ok" : "http_error";
    if (!resp.ok) {
      const err = new Error(json?.error?.message || `AI HTTP ${resp.status}`);
      err.statusCode = resp.status;
      throw err;
    }
    return json?.choices?.[0]?.message?.content || '';
  } finally {
    clearTimeout(timer);
    aiUsage.record(creds,purpose,outcome,usageResponse,Date.now()-started);
  }
}

async function invokeAiPool(promptText, config = {}, imageInfo = null, options = {}) {
  const slots = normalizeAiChannels(config).filter(s => !options.excludeChannel || (s.channelId !== options.excludeChannel && s.model !== options.excludeModel));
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
    let rotated = [...tierSlots.slice(startIdx), ...tierSlots.slice(0, startIdx)];
    if(options.fixedPriority){
      const positions=new Map(tierSlots.map((s,i)=>[s.channelId,i]).reverse());
      rotated=rotated.sort((a,b)=>positions.get(a.channelId)-positions.get(b.channelId));
    }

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
  const candidates = [...orderedReady, ...allCooling.map((c) => c.slot)].slice(0, Math.min(slots.length, options.fixedPriority ? 3 : 12));

  let lastError = null;
  for (const slot of candidates) {
    try {
      const rawText = await callAiModel(promptText, slot, imageInfo,options.purpose||"legacy");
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
        const reply = await callAiModel('请只回复JSON：{"ok": true, "msg": "连通正常"}', slot, null, 'connection_test');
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


function verifiedModel(config,purpose,imageInfo=null) {
  return (prompt,excluded) => invokeAiPool(prompt,config,imageInfo,{purpose,fixedPriority:true,excludeModel:excluded?.model,excludeChannel:excluded?.channelId});
}

module.exports = {
  scoreToCheckStatus,
  getCheckStatusText,
  resetAiPoolState,
  normalizePriority,
  parseApiKeys,
  maskApiKey,
  normalizeAiChannel,
  normalizeAiChannels,
  classifyAiCooldownMs,
  getAiPoolStatus,
  buildAiEvaluationPrompt,
  sanitizeStudentFeedback,
  defaultScoreForStatus,
  parseAiJsonResponse,
  getImageMime,
  parseFetchJsonSafe,
  callAiModel,
  invokeAiPool,
  runAiReview,
  testAiConnection,
  verifiedModel
};
