'use strict';
const fs = require('fs');
const path = require('path');
const { IMAGE_EXTS, CODE_EXTS, extractFileSummary } = require('./fileExtractor');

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


module.exports = {
  buildPreviewPayload,
  parseExtList,
  parseLocalDateTimeMs,
  validateUploadGuard
};
