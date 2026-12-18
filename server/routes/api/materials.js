'use strict';
const express = require('express');
const path = require('path');
const fs = require('fs');
const multer = require('multer');
const auth = require('../../utils/auth');
const db = require('../../db');
const sseHub = require('../../utils/sseHub');
const { decodeOriginalName, sanitizeFilenamePart, cleanupUploadedFiles } = require('./helpers');

const router = express.Router();
const { notifyTeacherClients } = sseHub;

// Multer storage for teacher materials
const materialStorage = multer.diskStorage({
  destination: function (req, file, cb) {
    cb(null, db.materialsDir);
  },
  filename: function (req, file, cb) {
    const orig = decodeOriginalName(file.originalname);
    const ext = path.extname(orig);
    const base = sanitizeFilenamePart(path.basename(orig, ext));
    const unique = Date.now() + '_' + Math.floor(Math.random() * 1000);
    cb(null, `${base}_${unique}${ext}`);
  }
});
const uploadMaterial = multer({
  storage: materialStorage,
  limits: { fileSize: 300 * 1024 * 1024 } // 300MB
});


// -------------------------------------------------------------
// Materials (Teacher upload & Student download)
// -------------------------------------------------------------
const materialPermissions = require('../../utils/materialPermissions');
router.get('/materials', (req, res) => {
  try {
    const teacher=auth.isTeacherAuthenticated(req);
    res.setHeader("Cache-Control","private, no-store");
    const list=db.getMaterials().flatMap(item=>{const p=materialPermissions.get(item);return teacher||p.scope==="all"?[materialPermissions.dto(item,p,teacher)]:[];});
    res.json({ success: true, data: list });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

const uploadMaterialFields = uploadMaterial.fields([
  { name: 'files', maxCount: 20 },
  { name: 'file', maxCount: 20 }
]);

router.post('/materials', auth.requireTeacherAuth, uploadMaterialFields, (req, res) => {
  const uploadedFiles = [
    ...((req.files && req.files.files) || []),
    ...((req.files && req.files.file) || [])
  ];

  try {
    if (uploadedFiles.length === 0) {
      return res.status(400).json({ success: false, message: '请选择要上传的文件' });
    }
    const permission=materialPermissions.validate(req.body,true);
    if(!permission){cleanupUploadedFiles(uploadedFiles);return res.status(400).json({success:false,message:'请选择有效的可见范围'});}
    const customTitle = (req.body.title || '').trim();
    const items = [];

    for (const file of uploadedFiles) {
      const originalName = decodeOriginalName(file.originalname);
      let title = originalName;
      if (customTitle) {
        title = uploadedFiles.length === 1 ? customTitle : `${customTitle} - ${originalName}`;
      }
      // Store access first: even an interrupted upload can never make a private row public.
      const perFile=permission.scope==='class'?materialPermissions.validate(permission):permission;
      if(perFile.scope!=='all')materialPermissions.put({stored_name:file.filename},perFile);
      const item = db.addMaterial(title, originalName, file.filename, file.path, file.size);
      items.push(materialPermissions.dto(item,perFile,true));
    }

    res.json({
      success: true,
      data: items.length === 1 ? items[0] : items,
      items,
      message: items.length === 1 ? '文件上传成功' : `成功发布 ${items.length} 个文件`
    });
  } catch (err) {
    cleanupUploadedFiles(uploadedFiles);
    console.error('上传资料错误:', err);
    res.status(500).json({ success: false, message: err.message || '上传失败' });
  }
});

router.get('/materials/download/:id', (req, res) => {
  try {
    const item = db.getMaterialById(req.params.id);
    res.setHeader("Cache-Control","private, no-store");
    res.setHeader("Referrer-Policy","no-referrer");
    if (!item || !materialPermissions.allow(req,materialPermissions.get(item),auth.isTeacherAuthenticated(req)) || !fs.existsSync(item.file_path)) {
      return res.status(404).send('文件不存在或已被删除');
    }
    const encodedName = encodeURIComponent(item.original_name);
    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('Content-Disposition', `attachment; filename="${encodedName}"; filename*=UTF-8''${encodedName}`);
    res.sendFile(path.resolve(item.file_path));
  } catch (err) {
    res.status(500).send('下载异常: ' + err.message);
  }
});

router.patch('/materials/:id/permission',auth.requireTeacherAuth,(req,res)=>{
  const item=db.getMaterialById(req.params.id);
  if(!item)return res.status(404).json({success:false,message:'资料不存在'});
  const p=materialPermissions.validate(req.body);
  if(!p)return res.status(400).json({success:false,message:'请选择有效的可见范围'});
  const prior=materialPermissions.get(item);
  if(p.scope==='class'&&prior.scope==='class'&&prior.className===p.className&&prior.token)p.token=prior.token;
  materialPermissions.put(item,p);
  res.setHeader('Cache-Control','private, no-store');
  return res.json({success:true,data:materialPermissions.dto(item,p,true)});
});

router.delete('/materials/:id', auth.requireTeacherAuth, (req, res) => {
  try {
    db.deleteMaterial(req.params.id);
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});


module.exports = router;
