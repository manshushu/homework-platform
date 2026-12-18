'use strict';
const express = require('express');
const path = require('path');
const fs = require('fs');
const multer = require('multer');
const auth = require('../../utils/auth');
const homeworkChecker = require('../../utils/homeworkChecker');
const db = require('../../db');
const { decodeOriginalName, getEffectiveCheckContext, sanitizeFilenamePart, cleanupUploadedFiles } = require('./helpers');

const router = express.Router();

// Multer storage for lesson reference answers
const referenceStorage = multer.diskStorage({
  destination: function (req, file, cb) {
    cb(null, db.referencesDir);
  },
  filename: function (req, file, cb) {
    const orig = decodeOriginalName(file.originalname);
    const ext = path.extname(orig);
    const base = sanitizeFilenamePart(path.basename(orig, ext));
    const unique = `${Date.now()}_${Math.floor(Math.random() * 10000)}`;
    cb(null, `${base}_${unique}${ext}`);
  }
});
const uploadReference = multer({
  storage: referenceStorage,
  limits: { fileSize: 50 * 1024 * 1024 }
});

// -------------------------------------------------------------
// Upload Policy, Auto-Check Settings & Lesson Presets
// -------------------------------------------------------------
router.get('/upload-policy', (req, res) => {
  try {
    const { checkCfg, guardCfg, activePreset, autoMatchPreset, effectiveAllowedExts } = getEffectiveCheckContext();
    res.json({
      success: true,
      data: {
        maxFileSizeMB: Math.max(1, Number(guardCfg.maxFileSizeMB) || 20),
        maxFilesPerSubmit: Math.max(1, Number(guardCfg.maxFilesPerSubmit) || 3),
        maxSubmitsPerDay: Math.max(0, Number(guardCfg.maxSubmitsPerDay) ?? 5),
        cooldownSeconds: Math.max(0, Number(guardCfg.cooldownSeconds) ?? 15),
        allowedExts: homeworkChecker.parseExtList(effectiveAllowedExts),
        blockedExts: homeworkChecker.parseExtList(guardCfg.blockedExts || ''),
        checkEnabled: Boolean(checkCfg.enabled),
        autoUnlockPet: Boolean(checkCfg.autoUnlockPet),
        sendPetEntryOnPass: Boolean(checkCfg.sendPetEntryOnPass),
        autoMatchPreset: Boolean(autoMatchPreset),
        activePresetName: activePreset ? activePreset.name : ''
      }
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

function resolvePetStudentUrl(req) {
  const envUrl = String(process.env.PET_PUBLIC_URL || '').trim();
  if (envUrl) {
    return envUrl.endsWith('/') ? envUrl : `${envUrl}/`;
  }
  const rawHost = String(req?.headers?.host || '').trim();
  let hostOnly = '';
  if (rawHost) {
    if (rawHost.startsWith('[')) {
      const endBracket = rawHost.indexOf(']');
      hostOnly = endBracket > 0 ? rawHost.slice(0, endBracket + 1) : rawHost;
    } else {
      hostOnly = rawHost.split(':')[0];
    }
  }
  if (!hostOnly) {
    hostOnly = ipHelper.getPrimaryLanIp() || '127.0.0.1';
  }
  return `http://${hostOnly}:3001/student/`;
}

function buildPetEntryHtml(targetUrl) {
  const safeAttrUrl = String(targetUrl || '')
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
  const safeJsUrl = JSON.stringify(String(targetUrl || ''));
  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta http-equiv="refresh" content="0; url=${safeAttrUrl}">
  <title>智慧电子宠物积分系统 - 正在进入</title>
  <script>
    (function () {
      var targetUrl = ${safeJsUrl};
      try {
        window.location.replace(targetUrl);
      } catch (e) {
        window.location.href = targetUrl;
      }
    })();
  </script>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      min-height: 100vh;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 24px;
      font-family: "Microsoft YaHei", "PingFang SC", sans-serif;
      background: #f3f6fb;
      color: #1f2937;
    }
    .card {
      width: 100%;
      max-width: 440px;
      background: #ffffff;
      border: 1px solid #e2e8f0;
      border-radius: 16px;
      padding: 32px 28px;
      text-align: center;
      box-shadow: 0 10px 30px rgba(15, 23, 42, 0.08);
    }
    .icon {
      width: 56px;
      height: 56px;
      margin: 0 auto 16px;
      border-radius: 14px;
      background: #fef3c7;
      color: #d97706;
      display: flex;
      align-items: center;
      justify-content: center;
      font-size: 28px;
    }
    h1 { font-size: 20px; font-weight: 700; margin-bottom: 10px; color: #0f172a; }
    .desc { font-size: 14px; line-height: 1.7; color: #475569; margin-bottom: 22px; }
    .btn {
      display: inline-block;
      width: 100%;
      padding: 13px 20px;
      border-radius: 10px;
      background: #d97706;
      color: #ffffff;
      text-decoration: none;
      font-size: 16px;
      font-weight: 600;
    }
    .btn:hover { background: #b45309; }
    .addr { margin-top: 16px; font-size: 13px; color: #64748b; word-break: break-all; }
    .addr code { background: #f1f5f9; padding: 2px 6px; border-radius: 4px; color: #334155; }
  </style>
</head>
<body>
  <main class="card">
    <div class="icon">🐾</div>
    <h1>正在打开智慧电子宠物积分系统</h1>
    <p class="desc">如果浏览器没有自动跳转，请点击下方按钮进入学生端。</p>
    <a class="btn" href="${safeAttrUrl}">点击进入我的宠物</a>
    <p class="addr">访问地址：<code>${safeAttrUrl}</code></p>
  </main>
</body>
</html>`;
}

router.get('/pet-entry/download', (req, res) => {
  try {
    const checkCfg = db.getHomeworkCheckConfig();
    if (!checkCfg.sendPetEntryOnPass) {
      return res.status(403).json({ success: false, message: '教师尚未开启电子宠物入口下发开关' });
    }
    const targetUrl = resolvePetStudentUrl(req);
    const html = buildPetEntryHtml(targetUrl);
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Content-Disposition', "attachment; filename=\"pet-entry.html\"; filename*=UTF-8''%E7%94%B5%E5%AD%90%E5%AE%A0%E7%89%A9%E5%85%A5%E5%8F%A3.html");
    res.setHeader('Cache-Control', 'no-store');
    res.send(html);
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

function sanitizeAiChannelForClient(ch, idx = 0) {
  const norm = homeworkChecker.normalizeAiChannel(ch, idx);
  return {
    id: norm.id,
    name: norm.name,
    enabled: norm.enabled,
    priority: norm.priority,
    provider: norm.provider,
    endpoint: norm.endpoint,
    model: norm.model,
    apiKeyCount: norm.apiKeys.length,
    apiKeysMasked: norm.apiKeys.map((k) => homeworkChecker.maskApiKey(k))
  };
}

function buildClientAiChannels(checkCfg = {}) {
  const list = Array.isArray(checkCfg.aiChannels) ? checkCfg.aiChannels : [];
  if (list.length > 0) {
    return list.map((ch, idx) => sanitizeAiChannelForClient(ch, idx));
  }
  const legacyKeys = homeworkChecker.parseApiKeys(checkCfg.aiApiKey || '');
  if (legacyKeys.length > 0 || (checkCfg.aiEndpoint && checkCfg.aiEndpoint.trim())) {
    return [sanitizeAiChannelForClient({
      id: 'legacy_default',
      name: checkCfg.aiProvider === 'gemini' ? 'Gemini 默认渠道' : 'OpenAI兼容默认渠道',
      enabled: true,
      provider: checkCfg.aiProvider || 'openai_compatible',
      endpoint: checkCfg.aiEndpoint || '',
      model: checkCfg.aiModel || '',
      apiKeys: legacyKeys
    }, 0)];
  }
  return [];
}

function mergeIncomingAiChannels(incomingList, curCheck = {}) {
  const curList = Array.isArray(curCheck.aiChannels) ? curCheck.aiChannels : [];
  const curMap = new Map(curList.map((ch) => [String(ch.id || ''), ch]));
  const legacyKeys = homeworkChecker.parseApiKeys(curCheck.aiApiKey || '');

  return incomingList.map((rawCh, idx) => {
    const ch = rawCh && typeof rawCh === 'object' ? rawCh : {};
    const id = String(ch.id || `ch_${Date.now()}_${idx + 1}`).trim();
    const existing = curMap.get(id);
    const prevKeys = existing
      ? homeworkChecker.parseApiKeys(existing.apiKeys || [])
      : (id === 'legacy_default' ? legacyKeys : []);

    let nextKeys = prevKeys;
    if (ch.clearKeys === true) {
      nextKeys = [];
    } else if (typeof ch.apiKeysText === 'string' && ch.apiKeysText.trim()) {
      const parsed = homeworkChecker.parseApiKeys(ch.apiKeysText);
      nextKeys = ch.appendKeys ? homeworkChecker.parseApiKeys([...prevKeys, ...parsed]) : parsed;
    } else if (Array.isArray(ch.apiKeys)) {
      nextKeys = homeworkChecker.parseApiKeys(ch.apiKeys);
    }

    const provider = ch.provider === 'gemini' ? 'gemini' : 'openai_compatible';
    const priority = Math.max(1, Math.min(9, parseInt(ch.priority, 10) || 1));
    return {
      id,
      name: String(ch.name || '').trim() || (provider === 'gemini' ? `Gemini 渠道 ${idx + 1}` : `OpenAI兼容渠道 ${idx + 1}`),
      enabled: ch.enabled !== false,
      priority,
      provider,
      endpoint: String(ch.endpoint || '').trim(),
      model: String(ch.model || '').trim(),
      apiKeys: nextKeys
    };
  });
}

router.get('/check-settings', auth.requireTeacherAuth, (req, res) => {
  try {
    const checkCfg = db.getHomeworkCheckConfig();
    const guardCfg = db.getUploadGuardConfig();
    const presets = db.getLessonPresets();
    const { aiApiKey, aiChannels: _rawChannels, ...safeCheckCfg } = checkCfg;
    const legacyKeys = homeworkChecker.parseApiKeys(aiApiKey || '');
    const hasEnvKey = Boolean(process.env.GEMINI_API_KEY || process.env.OPENAI_API_KEY);
    const aiChannels = buildClientAiChannels(checkCfg);
    const aiPoolSummary = homeworkChecker.getAiPoolStatus(checkCfg);
    res.json({
      success: true,
      data: {
        checkConfig: {
          ...safeCheckCfg,
          aiApiKeySet: legacyKeys.length > 0,
          aiApiKeyMasked: legacyKeys[0] ? homeworkChecker.maskApiKey(legacyKeys[0]) : '',
          aiChannels,
          aiPoolSummary,
          hasEnvKey
        },
        uploadGuard: guardCfg,
        presets
      }
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

router.put('/check-settings', auth.requireTeacherAuth, (req, res) => {
  try {
    const body = req.body || {};
    const curCheck = db.getHomeworkCheckConfig();
    const incomingCheck = body.checkConfig || {};
    const nextCheck = {
      ...curCheck,
      enabled: incomingCheck.enabled !== undefined ? Boolean(incomingCheck.enabled) : curCheck.enabled,
      autoUnlockPet: incomingCheck.autoUnlockPet !== undefined ? Boolean(incomingCheck.autoUnlockPet) : curCheck.autoUnlockPet,
      sendPetEntryOnPass: incomingCheck.sendPetEntryOnPass !== undefined ? Boolean(incomingCheck.sendPetEntryOnPass) : Boolean(curCheck.sendPetEntryOnPass),
      autoMatchPreset: incomingCheck.autoMatchPreset !== undefined ? Boolean(incomingCheck.autoMatchPreset) : (curCheck.autoMatchPreset !== false),
      antiCopyEnabled: incomingCheck.antiCopyEnabled !== undefined ? Boolean(incomingCheck.antiCopyEnabled) : (curCheck.antiCopyEnabled !== false),
      activePresetId: incomingCheck.activePresetId === '' || incomingCheck.activePresetId === null
        ? null
        : (incomingCheck.activePresetId !== undefined ? Number(incomingCheck.activePresetId) : curCheck.activePresetId),
      lessonPrompt: incomingCheck.lessonPrompt !== undefined ? String(incomingCheck.lessonPrompt) : curCheck.lessonPrompt,
      allowedExts: incomingCheck.allowedExts !== undefined ? String(incomingCheck.allowedExts) : curCheck.allowedExts,
      minFileSize: incomingCheck.minFileSize !== undefined ? Math.max(0, Number(incomingCheck.minFileSize) || 100) : curCheck.minFileSize,
      aiEnabled: incomingCheck.aiEnabled !== undefined ? Boolean(incomingCheck.aiEnabled) : curCheck.aiEnabled,
      evidenceGrading: incomingCheck.evidenceGrading !== undefined ? incomingCheck.evidenceGrading === true : Boolean(curCheck.evidenceGrading),
      aiProvider: incomingCheck.aiProvider !== undefined ? String(incomingCheck.aiProvider) : curCheck.aiProvider,
      aiEndpoint: incomingCheck.aiEndpoint !== undefined ? String(incomingCheck.aiEndpoint).trim() : curCheck.aiEndpoint,
      aiModel: incomingCheck.aiModel !== undefined ? String(incomingCheck.aiModel).trim() : curCheck.aiModel
    };

    if (Array.isArray(incomingCheck.aiChannels)) {
      const mergedChannels = mergeIncomingAiChannels(incomingCheck.aiChannels, curCheck);
      nextCheck.aiChannels = mergedChannels;
      const primary = mergedChannels.find((c) => c.enabled && c.apiKeys.length > 0) || mergedChannels[0];
      if (primary) {
        nextCheck.aiProvider = primary.provider;
        nextCheck.aiEndpoint = primary.endpoint;
        nextCheck.aiModel = primary.model;
        nextCheck.aiApiKey = primary.apiKeys[0] || '';
      } else {
        nextCheck.aiApiKey = '';
      }
    } else if (incomingCheck.aiApiKey === '__CLEAR__') {
      nextCheck.aiApiKey = '';
    } else if (typeof incomingCheck.aiApiKey === 'string' && incomingCheck.aiApiKey.trim()) {
      nextCheck.aiApiKey = incomingCheck.aiApiKey.trim();
    }

    db.setHomeworkCheckConfig(nextCheck);
    homeworkChecker.resetAiPoolState();

    if (body.uploadGuard && typeof body.uploadGuard === 'object') {
      const g = body.uploadGuard;
      const curGuard = db.getUploadGuardConfig();
      db.setUploadGuardConfig({
        maxFileSizeMB: g.maxFileSizeMB !== undefined ? Math.max(1, Math.min(200, Number(g.maxFileSizeMB) || 20)) : curGuard.maxFileSizeMB,
        maxFilesPerSubmit: g.maxFilesPerSubmit !== undefined ? Math.max(1, Math.min(20, Number(g.maxFilesPerSubmit) || 3)) : curGuard.maxFilesPerSubmit,
        maxSubmitsPerDay: g.maxSubmitsPerDay !== undefined ? Math.max(0, Math.min(50, Number(g.maxSubmitsPerDay) || 5)) : curGuard.maxSubmitsPerDay,
        cooldownSeconds: g.cooldownSeconds !== undefined ? Math.max(0, Math.min(600, Number(g.cooldownSeconds) || 0)) : curGuard.cooldownSeconds,
        allowedExts: g.allowedExts !== undefined ? String(g.allowedExts).trim() : curGuard.allowedExts,
        blockedExts: g.blockedExts !== undefined ? String(g.blockedExts).trim() : curGuard.blockedExts
      });
    }

    res.json({
      success: true,
      message: '检查与上传限制配置已保存',
      data: {
        aiChannels: buildClientAiChannels(nextCheck),
        aiPoolSummary: homeworkChecker.getAiPoolStatus(nextCheck)
      }
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

router.get('/check-settings/ai-usage', auth.requireTeacherAuth, (req,res) => {
  try {res.json({success:true,data:require('../../utils/aiUsage').summary(req.query.days)});}
  catch {res.status(500).json({success:false,message:'暂时无法读取 AI 用量'});}
});

router.post('/check-settings/test-ai', auth.requireTeacherAuth, async (req, res) => {
  try {
    const cur = db.getHomeworkCheckConfig();
    const override = req.body || {};
    let result;

    if (override.channel && typeof override.channel === 'object') {
      const [merged] = mergeIncomingAiChannels([override.channel], cur);
      result = await homeworkChecker.testAiConnection(cur, { channel: merged });
    } else if (Array.isArray(override.aiChannels)) {
      const mergedChannels = mergeIncomingAiChannels(override.aiChannels, cur);
      result = await homeworkChecker.testAiConnection({ ...cur, aiChannels: mergedChannels });
    } else if (override.aiProvider || override.aiEndpoint !== undefined || override.aiModel !== undefined || override.aiApiKey !== undefined) {
      const testCfg = {
        ...cur,
        aiChannels: [],
        aiProvider: override.aiProvider || cur.aiProvider,
        aiEndpoint: override.aiEndpoint !== undefined ? String(override.aiEndpoint).trim() : cur.aiEndpoint,
        aiModel: override.aiModel !== undefined ? String(override.aiModel).trim() : cur.aiModel,
        aiApiKey: (override.aiApiKey && String(override.aiApiKey).trim()) ? String(override.aiApiKey).trim() : cur.aiApiKey
      };
      result = await homeworkChecker.testAiConnection(testCfg);
    } else {
      result = await homeworkChecker.testAiConnection(cur);
    }

    const summaryMsg = result.total <= 1
      ? (result.okCount === 1
          ? `AI 接口连通正常（耗时 ${result.latencyMs}ms）`
          : `AI 连通测试失败: ${result.results[0]?.error || '请求失败'}`)
      : `共测试 ${result.total} 个 Key：${result.okCount} 个可用，${result.failCount} 个失败（平均耗时 ${result.latencyMs}ms）`;

    res.json({
      success: result.okCount > 0,
      data: result,
      message: summaryMsg
    });
  } catch (err) {
    res.status(400).json({ success: false, message: `AI 连通测试失败: ${err.message}` });
  }
});

router.get('/lesson-presets', auth.requireTeacherAuth, (req, res) => {
  try {
    res.json({ success: true, data: db.getLessonPresets() });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

router.post('/lesson-presets', auth.requireTeacherAuth, (req, res) => {
  try {
    const { id, name, prompt, allowed_exts, min_file_size, activate } = req.body || {};
    const preset = db.saveLessonPreset({ id, name, prompt, allowed_exts, min_file_size });
    homeworkChecker.clearPresetRefCache();
    if (activate) {
      db.setHomeworkCheckConfig({
        activePresetId: preset.id,
        autoMatchPreset: false,
        lessonPrompt: preset.prompt,
        allowedExts: preset.allowed_exts,
        minFileSize: preset.min_file_size
      });
    }
    res.json({ success: true, data: preset });
  } catch (err) {
    res.status(400).json({ success: false, message: err.message });
  }
});

router.delete('/lesson-presets/:id', auth.requireTeacherAuth, (req, res) => {
  try {
    const ok = db.deleteLessonPreset(req.params.id);
    if (!ok) return res.status(404).json({ success: false, message: '未找到该预设' });
    homeworkChecker.clearPresetRefCache();
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

router.post('/lesson-presets/:id/references', auth.requireTeacherAuth, uploadReference.array('files', 10), (req, res) => {
  const files = req.files || [];
  try {
    const preset = db.getLessonPresetById(req.params.id);
    if (!preset) {
      cleanupUploadedFiles(files);
      return res.status(404).json({ success: false, message: '课次预设不存在' });
    }
    if (files.length === 0) {
      return res.status(400).json({ success: false, message: '请选择要上传的参考答案文件' });
    }

    const refs = Array.isArray(preset.reference_files) ? [...preset.reference_files] : [];
    for (const f of files) {
      const orig = decodeOriginalName(f.originalname);
      refs.push({
        id: `ref_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        originalName: orig,
        storedName: f.filename,
        filePath: f.path,
        fileSize: f.size,
        ext: path.extname(orig).toLowerCase()
      });
    }

    const updated = db.saveLessonPreset({
      id: preset.id,
      name: preset.name,
      prompt: preset.prompt,
      allowed_exts: preset.allowed_exts,
      min_file_size: preset.min_file_size,
      reference_files: refs
    });
    homeworkChecker.clearPresetRefCache();
    res.json({ success: true, data: updated, message: `已添加 ${files.length} 个参考文件` });
  } catch (err) {
    cleanupUploadedFiles(files);
    res.status(500).json({ success: false, message: err.message });
  }
});

router.delete('/lesson-presets/:id/references/:refId', auth.requireTeacherAuth, (req, res) => {
  try {
    const preset = db.getLessonPresetById(req.params.id);
    if (!preset) return res.status(404).json({ success: false, message: '课次预设不存在' });
    const refs = Array.isArray(preset.reference_files) ? preset.reference_files : [];
    const target = refs.find((r) => r.id === req.params.refId);
    if (target && target.filePath && fs.existsSync(target.filePath)) {
      try { fs.unlinkSync(target.filePath); } catch (e) {}
    }
    const nextRefs = refs.filter((r) => r.id !== req.params.refId);
    const updated = db.saveLessonPreset({
      id: preset.id,
      name: preset.name,
      prompt: preset.prompt,
      allowed_exts: preset.allowed_exts,
      min_file_size: preset.min_file_size,
      reference_files: nextRefs
    });
    homeworkChecker.clearPresetRefCache();
    res.json({ success: true, data: updated });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});


module.exports = router;
