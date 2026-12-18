'use strict';
const express = require('express');
const fs = require('fs');
const path = require('path');
const multer = require('multer');
const db = require('../../db');
const classroomDb = require('../../classroomDb');
const auth = require('../../utils/auth');
const { parseDocxWorksheet } = require('../../utils/docxWorksheetParser');
const { planLessonBinding } = require('../../utils/worksheetHtmlBinding');
const { studentWorksheetTemplate } = require('./helpers');

const router = express.Router();

const uploadHtml = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 }
});


/* ==================== Teacher Routes ==================== */

router.get('/templates', auth.requireTeacherAuth, (req, res) => {
  try {
    const list = classroomDb.getTemplates();
    return res.json({ success: true, data: list });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

router.post('/templates', auth.requireTeacherAuth, (req, res) => {
  try {
    const saved = classroomDb.saveTemplate(req.body);
    return res.json({ success: true, data: saved, message: `已保存课程模板「${saved.title}」` });
  } catch (err) {
    return res.status(400).json({ success: false, message: err.message });
  }
});

router.post('/templates/import', auth.requireTeacherAuth, (req, res) => {
  try {
    const configObj = req.body && req.body.config ? req.body.config : req.body;
    const saved = classroomDb.saveTemplate(configObj);
    return res.json({ success: true, data: saved, message: `已导入课程模板「${saved.title}」` });
  } catch (err) {
    return res.status(400).json({ success: false, message: err.message });
  }
});

// One-click create/update template from Word (.docx) and/or offline HTML (.html)
router.post('/templates/from-files', auth.requireTeacherAuth, uploadHtml.fields([
  { name: 'docx', maxCount: 1 },
  { name: 'html', maxCount: 1 }
]), (req, res) => {
  try {
    const docxFile = req.files?.docx?.[0] || null;
    const htmlFile = req.files?.html?.[0] || null;
    const existingId = classroomDb.sanitizeTemplateId(req.body.templateId || '');
    const duplicateAction = String(req.body.duplicateAction || '').trim(); // '' | 'overwrite' | 'create_new'
    const targetTemplateId = classroomDb.sanitizeTemplateId(req.body.targetTemplateId || '');

    let existingTpl = existingId ? classroomDb.getTemplate(existingId) : null;
    if (!existingTpl && duplicateAction === 'overwrite' && targetTemplateId) {
      existingTpl = classroomDb.getTemplate(targetTemplateId);
    }

    if (!docxFile && !htmlFile) {
      return res.status(400).json({ success: false, message: '请至少上传一个 Word 学习单 (.docx) 或互动网页 (.html)' });
    }

    if (htmlFile) {
      const origHtmlName = Buffer.from(htmlFile.originalname || 'app.html', 'latin1').toString('utf8');
      const ext = path.extname(origHtmlName).toLowerCase();
      if (ext !== '.html' && ext !== '.htm') {
        return res.status(400).json({ success: false, message: '互动网页仅支持 .html 或 .htm 格式' });
      }
    }

    if (docxFile) {
      const origDocxName = Buffer.from(docxFile.originalname || '学习单.docx', 'latin1').toString('utf8');
      if (path.extname(origDocxName).toLowerCase() !== '.docx') {
        return res.status(400).json({ success: false, message: '学习单文档仅支持 .docx 格式' });
      }
    }

    const targetId = existingTpl ? existingTpl.id : `lesson_${Date.now().toString(36)}`;
    const hasHtml = Boolean(htmlFile) || Boolean(existingTpl?.htmlFiles?.length);

    let configObj;
    if (docxFile) {
      const origDocxName = Buffer.from(docxFile.originalname || '学习单.docx', 'latin1').toString('utf8');
      const fallbackTitle = path.basename(origDocxName, path.extname(origDocxName));
      configObj = parseDocxWorksheet(docxFile.buffer, {
        id: targetId,
        hasHtml: false,
        fallbackTitle
      });
      if (existingTpl) {
        configObj.version = existingTpl.version || configObj.version || '1.0.0';
        if (!configObj.lessonCode && existingTpl.lessonCode) {
          configObj.lessonCode = existingTpl.lessonCode;
        }
      }
    } else if (existingTpl) {
      configObj = { ...existingTpl.config, appUpdatedAt: Date.now() };
    } else {
      const origHtmlName = Buffer.from(htmlFile.originalname || '新课程', 'latin1').toString('utf8');
      const baseTitle = path.basename(origHtmlName, path.extname(origHtmlName));
      configObj = {
        id: targetId,
        version: '1.0.0',
        title: baseTitle || '新课堂学习单',
        coreQuestion: '',
        appUpdatedAt: Date.now(),
        activities: [
          {
            id: 'act_1',
            order: 1,
            title: '活动一：动手探究',
            question: '请操作上方互动网页，在下方记录你的观察与结论。',
            iframeFile: 'app.html',
            iframeQuery: '?activity=1&embed=1',
            iframeHeight: 560,
            hint: '',
            items: [
              {
                id: 'item_1_1',
                type: 'short_text',
                label: '1. 写下你的观察与发现：',
                placeholder: '请自己动手输入...',
                required: true
              }
            ]
          }
        ]
      };
    }

    let importBindingSummary = null;
    if (hasHtml && (docxFile || htmlFile)) {
      const sharedPath = path.join(db.worksheetsDir, targetId, 'app.html');
      let sharedHtml = htmlFile ? htmlFile.buffer.toString('utf8') : '';
      if (!htmlFile && fs.existsSync(sharedPath)) sharedHtml = fs.readFileSync(sharedPath, 'utf8');
      const previous = existingTpl?.config?.activities || [];
      if (sharedHtml) {
        const binding = planLessonBinding(configObj.activities, sharedHtml, previous);
        configObj.activities = binding.activities;
        importBindingSummary = { attachments: binding.attachments, warnings: binding.warnings };
      } else if (previous.length) {
        configObj.activities = configObj.activities.map(act => {
          const old = previous.find(x => x.id === act.id && x.title === act.title && x.iframeFile && x.iframeFile !== 'app.html');
          return old ? { ...act, iframeFile: old.iframeFile, iframeQuery: old.iframeQuery } : act;
        });
      }
    }

    if (!existingId && !duplicateAction) {
      const matched = classroomDb.findDuplicateTemplate({
        title: configObj.title,
        lessonCode: configObj.lessonCode
      });
      if (matched) {
        return res.json({
          success: false,
          conflict: true,
          message: `检测到已有同名或同课号的学习单「${matched.title}」`,
          data: {
            parsedTitle: configObj.title,
            matchedTemplate: {
              id: matched.id,
              version: matched.version,
              lessonCode: matched.lessonCode,
              lessonLabel: matched.lessonLabel || '',
              title: matched.title,
              updatedAt: matched.updatedAt
            }
          }
        });
      }
    }

    if (htmlFile) {
      const targetDir = path.join(db.worksheetsDir, targetId);
      if (!fs.existsSync(targetDir)) fs.mkdirSync(targetDir, { recursive: true });
      fs.writeFileSync(path.join(targetDir, 'app.html'), htmlFile.buffer);
    }

    const saved = classroomDb.saveTemplate(configObj);
    const choices = docxFile ? saved.config.activities.flatMap((act) => act.items).filter((item) => item.type === 'single_choice') : [];
    const importAnswerSummary = docxFile ? {
      imported: choices.filter((item) => Boolean(item.correctValue)).length,
      pending: choices.filter((item) => !item.correctValue).length
    } : null;
    return res.json({
      success: true,
      data: saved,
      importAnswerSummary,
      importBindingSummary,
      message: `${existingTpl ? '已覆盖更新' : '已生成并保存'}「${saved.title}」（共 ${saved.config.activities.length} 个活动）`
    });
  } catch (err) {
    return res.status(400).json({ success: false, message: err.message });
  }
});

router.get('/templates/:id/export', auth.requireTeacherAuth, (req, res) => {
  try {
    const tpl = classroomDb.getTemplate(req.params.id);
    if (!tpl) {
      return res.status(404).json({ success: false, message: '未找到学习单模板' });
    }
    const filename = encodeURIComponent(`${tpl.id}_v${tpl.version}.json`);
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${filename}`);
    return res.send(JSON.stringify(tpl.config, null, 2));
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

router.delete('/templates/:id', auth.requireTeacherAuth, (req, res) => {
  try {
    const ok = classroomDb.deleteTemplate(req.params.id);
    if (!ok) {
      return res.status(404).json({ success: false, message: '未找到学习单模板' });
    }
    return res.json({ success: true, message: '模板已删除' });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

router.post('/templates/:id/upload-html', auth.requireTeacherAuth, uploadHtml.single('file'), (req, res) => {
  try {
    const tpl = classroomDb.getTemplate(req.params.id);
    if (!tpl) {
      return res.status(404).json({ success: false, message: '请先保存课程模板，再上传互动网页' });
    }
    if (!req.file) {
      return res.status(400).json({ success: false, message: '请选择要上传的 .html 文件' });
    }

    const origName = Buffer.from(req.file.originalname || 'app.html', 'latin1').toString('utf8');
    const ext = path.extname(origName).toLowerCase();
    if (ext !== '.html' && ext !== '.htm') {
      return res.status(400).json({ success: false, message: '仅支持上传 .html 或 .htm 互动网页文件' });
    }

    const activityId = String(req.body.activityId || '').trim();
    if (activityId && !(tpl.config.activities || []).some(x => x.id === activityId)) {
      return res.status(400).json({ success: false, message: '所选活动不存在，请刷新后再上传。' });
    }
    const safeId = classroomDb.sanitizeTemplateId(tpl.id);
    const targetDir = path.join(db.worksheetsDir, safeId);
    if (!fs.existsSync(targetDir)) {
      fs.mkdirSync(targetDir, { recursive: true });
    }

    const filename = activityId
      ? `act_${classroomDb.sanitizeTemplateId(activityId)}.html`
      : 'app.html';
    const destPath = path.join(targetDir, filename);
    fs.writeFileSync(destPath, req.file.buffer);

    const updated = classroomDb.touchTemplateHtmlAsset(tpl.id, { activityId, filename });
    return res.json({
      success: true,
      data: {
        template: updated,
        filename,
        url: `/classroom-apps/${safeId}/${encodeURIComponent(filename)}`
      },
      message: activityId
        ? `已为活动上传互动网页 ${filename}`
        : `已上传并覆盖本课互动网页 ${filename}`
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
});

// Teacher-only read-only demo template loader (never writes to classroom_attempts)
router.get('/demo/template', auth.requireTeacherAuth, (req, res) => {
  try {
    const batchId = Number(req.query.batchId) || 0;
    let templateId = String(req.query.templateId || '').trim();
    let templateVersion = String(req.query.version || '').trim();
    let batchTitle = '';

    if (batchId > 0) {
      const batch = classroomDb.getBatchById(batchId);
      if (!batch) {
        return res.status(404).json({ success: false, message: '未找到指定课堂批次' });
      }
      templateId = batch.templateId;
      templateVersion = batch.templateVersion;
      batchTitle = batch.title;
    }

    if (!templateId) {
      const list = classroomDb.getTemplates();
      if (list.length === 0) {
        return res.status(404).json({ success: false, message: '暂无可用的学习单模板' });
      }
      templateId = list[0].id;
      templateVersion = list[0].version;
    }

    const tpl = classroomDb.getTemplate(templateId, templateVersion);
    if (!tpl) {
      return res.status(404).json({ success: false, message: '未找到对应的学习单模板' });
    }

    return res.json({
      success: true,
      data: {
        template: tpl,
        batch: {
          id: 0,
          className: '教师演示',
          templateId: tpl.id,
          templateVersion: tpl.version,
          title: batchTitle || tpl.title,
          status: 'active',
          control: { unlockAllSteps: true }
        }
      }
    });
  } catch (err) {
    return res.status(500).json({ success: false, message: err.message });
  }
});


module.exports = router;
