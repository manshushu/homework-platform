'use strict';
const express=require('express');
const multer=require('multer');
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const db=require('../db');
const auth=require('../utils/auth');
const root=path.join(db.storageDir,'assignment_attachments');
fs.mkdirSync(root,{recursive:true});
const sql=db.db;
sql.exec("CREATE TABLE IF NOT EXISTS homework_assignments (id INTEGER PRIMARY KEY AUTOINCREMENT,class_name TEXT NOT NULL,preset_id INTEGER NOT NULL,preset_name TEXT NOT NULL,title TEXT NOT NULL,instructions TEXT NOT NULL DEFAULT '',state TEXT NOT NULL DEFAULT 'draft',access_key TEXT NOT NULL,updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))); CREATE TABLE IF NOT EXISTS homework_assignment_files (id INTEGER PRIMARY KEY AUTOINCREMENT,assignment_id INTEGER NOT NULL,name TEXT NOT NULL,disk_name TEXT NOT NULL UNIQUE,size INTEGER NOT NULL,visibility TEXT NOT NULL DEFAULT 'teacher',FOREIGN KEY(assignment_id) REFERENCES homework_assignments(id)); CREATE INDEX IF NOT EXISTS idx_hw_assignment_files_task ON homework_assignment_files(assignment_id,id);");
const task=id=>sql.prepare('SELECT * FROM homework_assignments WHERE id=?').get(int(id)||0);
const files=id=>sql.prepare('SELECT id,name,disk_name,size,visibility FROM homework_assignment_files WHERE assignment_id=? ORDER BY id').all(id);
const getFile=(id,fid)=>sql.prepare('SELECT * FROM homework_assignment_files WHERE assignment_id=? AND id=?').get(id,int(fid)||0);
const kinds=new Set(['.doc','.docx','.pdf','.zip','.7z','.sb3','.mp','.ppt','.pptx','.html','.htm','.png','.jpeg','.jpg','.gif','.svg','.txt','.json','.css','.js','.md','.xlsx','.csv','.wav','.mp3','.mp4','.webm','.py','.ino','.cpp']);
const cookieName=id=>(process.env.HOMEWORK_PREVIEW==='1'?'hp_preview_task_':'hp_task_')+id;
const key=()=>crypto.randomBytes(24).toString('base64url');
function int(x){return /^\d{1,10}$/.test(String(x??''))&&Number(x)>0?Number(x):0;}
function decoded(x){
 let s=String(x||'');
 const y=Buffer.from(s,'latin1').toString('utf8');
 if(!/[^\u0000-\u00ff]/.test(s)&&!y.includes('\uFFFD'))s=y;
 return path.basename(s.replace(/\\/g,'/')).replace(/[\u0000-\u001f\u007f]/g,'').trim().slice(0,180) || '附件';
}
function sameKey(a,b){
 if(!/^[A-Za-z0-9_-]{32}$/.test(a||'')||!b||a.length!==b.length)return false;
 return crypto.timingSafeEqual(Buffer.from(a),Buffer.from(b));
}
function cookie(req,id){
 const prefix=cookieName(id)+'=';
 return String(req.headers.cookie||'').split(';').map(x=>x.trim()).find(x=>x.startsWith(prefix))?.slice(prefix.length)||'';
}
function accessed(req,id){
 const a=task(id);
 return a?.state==='published'&&sameKey(cookie(req,a.id),a.access_key)?a:null;
}
function fileDTO(f,a,student){
 return {id:f.id,name:f.name,size:f.size,...(student?{downloadUrl:'/api/assignments/student/'+a.id+'/files/'+f.id}:{visibility:f.visibility})};
}
function serialize(a,student=false){
 const out={id:a.id,title:a.title,className:a.class_name,instructions:a.instructions};
 if(!student)Object.assign(out,{state:a.state,presetId:a.preset_id,studentPath:'/#task='+a.id+'.'+a.access_key,updatedAt:a.updated_at});
 return {...out,files:files(a.id).filter(f=>!student||f.visibility==='students').map(f=>fileDTO(f,a,student))};
}
const bad=(res,status,message)=>res.status(status).json({success:false,message});
const ok=(res,data)=>res.json({success:true,data});
const noCache=(req,res,next)=>{res.set({'Cache-Control':'private, no-store','Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff'});next();};
function writesSameOrigin(req,res,next){
 if(['GET','HEAD','OPTIONS'].includes(req.method))return next();
 const origin=req.get('origin'), expected=req.protocol+'://'+req.get('host');
 if(req.get('sec-fetch-site')==='cross-site'||(origin&&origin!==expected))return bad(res,403,'请在平台页面操作');
 next();
}
function validDisk(n){return /^[0-9a-f]{32}$/.test(n||'');}
function removeUploaded(list){
 for(const f of list||[])if(validDisk(f.filename))try{fs.unlinkSync(path.join(root,f.filename));}catch{}
}
const upload=multer({storage:multer.diskStorage({destination:root,filename:(req,file,cb)=>cb(null,crypto.randomBytes(16).toString('hex'))}),limits:{fileSize:50*1024*1024,files:10,fields:3,parts:14},fileFilter:(req,file,cb)=>{const n=decoded(file.originalname);if(!kinds.has(path.extname(n).toLowerCase()))return cb(new Error('该附件格式暂不支持'));cb(null,true);}}).array('files',10);
function teacherTarget(req,res,next){const a=task(req.params.id);if(!a)return bad(res,404,'没有找到这项任务');req.assignment=a;next();}
function studentTarget(req,res,next){const a=accessed(req,req.params.id);if(!a)return bad(res,404,'任务未开放或入口已失效，请用老师给的链接');req.assignment=a;next();}
function download(req,res,next,isStudent){
 const f=getFile(req.assignment.id,req.params.fid);
 if(!f||!validDisk(f.disk_name)||(isStudent&&f.visibility!=='students'))return bad(res,404,'没有找到此附件');
 const full=path.join(root,f.disk_name);
 if(!fs.existsSync(full))return bad(res,404,'附件文件不存在');
 res.set({'Content-Type':'application/octet-stream','Content-Security-Policy':'sandbox'});
 res.download(full,f.name,{cacheControl:false,lastModified:false,dotfiles:'deny',acceptRanges:true},e=>{
   if(!e)return;if(req.aborted||e.code==='ECONNABORTED')return;
   if(res.headersSent)return next(e);
   bad(res,e.status||500,e.status===416?'下载范围无效':'未能下载附件');
 });
}
const router=express.Router();
router.use(noCache);
router.use('/teacher',auth.requireTeacherAuth,writesSameOrigin);
router.get('/teacher',(req,res)=>{
 const items=sql.prepare('SELECT * FROM homework_assignments WHERE preset_id=0 OR EXISTS (SELECT 1 FROM homework_assignment_files f WHERE f.assignment_id=homework_assignments.id) ORDER BY updated_at DESC,id DESC').all();
 ok(res,{tasks:items.map(a=>serialize(a)),classes:db.getClasses().map(c=>c.name)});
});
router.post('/teacher',(req,res)=>{
 const b=req.body||{};const className=String(b.className||'').trim(),title=String(b.title||'').trim()||'课堂资料',instructions=String(b.instructions||'').trim();
 if(b.presetId!==undefined&&b.presetId!==null&&b.presetId!=='')return bad(res,400,'这里仅发文件，不再选课。请刷新教师页。');
 if(!className||!db.getClasses().some(c=>c.name===className))return bad(res,400,'请选择有效班级');
 if(!title||title.length>90||instructions.length>800)return bad(res,400,'任务名称限 90 字，说明限 800 字');
 const id=sql.prepare('INSERT INTO homework_assignments(class_name,preset_id,preset_name,title,instructions,access_key) VALUES (?,?,?,?,?,?)').run(className,0,'',title,instructions,key()).lastInsertRowid;
 ok(res,serialize(task(id)));
});
router.patch('/teacher/:id',teacherTarget,(req,res)=>{
 const a=req.assignment,state=req.body?.state;
 if(!['draft','published','closed'].includes(state))return bad(res,400,'任务状态无效');
 if(state==='published'&&!db.getClasses().some(c=>c.name===a.class_name))return bad(res,409,'班级已删除，请重新选择班级');
 if(state==='published'&&!files(a.id).some(f=>f.visibility==='students'))return bad(res,400,'请先勾选至少一份学生可看的附件');
 if(a.state!==state){
  const accessKey=a.state==='published'&&state!=='published'?key():a.access_key;
  sql.prepare("UPDATE homework_assignments SET state=?,access_key=?,updated_at=datetime('now','localtime') WHERE id=?").run(state,accessKey,a.id);
 }
 ok(res,serialize(task(a.id)));
});
router.post('/teacher/:id/files',teacherTarget,(req,res)=>{
 upload(req,res,err=>{
  const received=req.files||[];
  if(err){removeUploaded(received);return bad(res,400,err.code==='LIMIT_FILE_SIZE'?'单个附件上限 50 MB':err.code?.startsWith('LIMIT')?'一次最多 10 个附件':err.message||'上传失败');}
  if(!received.length)return bad(res,400,'请选择附件');
  const have=files(req.assignment.id);
  if(have.length+received.length>20||have.reduce((s,f)=>s+f.size,0)+received.reduce((s,f)=>s+f.size,0)>200*1024*1024){removeUploaded(received);return bad(res,400,'每项任务最多 20 个附件，总大小不超过 200 MB');}
  sql.exec('BEGIN');
  try{
   const insert=sql.prepare('INSERT INTO homework_assignment_files(assignment_id,name,disk_name,size) VALUES (?,?,?,?)');
   for(const f of received)insert.run(req.assignment.id,decoded(f.originalname),f.filename,f.size);
   sql.exec('COMMIT');
  }catch(e){sql.exec('ROLLBACK');removeUploaded(received);return bad(res,500,'附件未保存，请重试');}
  ok(res,serialize(task(req.assignment.id)));
 });
});
router.patch('/teacher/:id/files/:fid',teacherTarget,(req,res)=>{
 const f=getFile(req.assignment.id,req.params.fid),visibility=req.body?.visibility;
 if(!f)return bad(res,404,'没有找到此附件');
 if(!['teacher','students'].includes(visibility))return bad(res,400,'可见范围无效');
 sql.prepare('UPDATE homework_assignment_files SET visibility=? WHERE assignment_id=? AND id=?').run(visibility,req.assignment.id,f.id);
 ok(res,serialize(task(req.assignment.id)));
});
router.get('/teacher/:id/files/:fid',teacherTarget,(req,res,next)=>download(req,res,next,false));
router.post('/student/session',writesSameOrigin,(req,res)=>{
 const m=String(req.body?.task||'').match(/^([1-9]\d{0,9})\.([A-Za-z0-9_-]{32})$/);
 const a=m&&task(m[1]);
 if(!a||a.state!=='published'||!sameKey(m[2],a.access_key))return bad(res,404,'任务尚未开放或入口已失效，请用老师发的新链接');
 res.cookie(cookieName(a.id),a.access_key,{path:'/api',httpOnly:true,sameSite:'strict',secure:req.secure,maxAge:18*60*60*1000});
 ok(res,serialize(a,true));
});
router.get('/student/:id',studentTarget,(req,res)=>ok(res,serialize(req.assignment,true)));
router.get('/student/:id/files/:fid',studentTarget,(req,res,next)=>download(req,res,next,true));
module.exports={router};