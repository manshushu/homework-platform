'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const storageDir=process.env.STORAGE_DIR;
const dbFile=storageDir?path.join(storageDir,'homework_platform.db'):'';
if(!dbFile||!fs.existsSync(dbFile)){console.log('SKIP: set STORAGE_DIR with homework_platform.db to run grade course routing test');process.exit(0);}
const d=new(require('node:sqlite').DatabaseSync)(dbFile,{readOnly:true});
const {resolve,describe}=require('../server/utils/gradingCourseRouting');
const p=d.prepare("select id,name,prompt from lesson_presets").all();
let n=0, prog=0, unknown=0;
for(const x of p){
 const m=describe(x);if(!m){unknown++;continue}
 const className={6:'六',7:'七',8:'八'}[m.grade]+'年级5班';
 assert(x.prompt?.trim(), x.name+' missing basis');
 const heading=m.code?'第'+m.n+'课 '+m.title+'学习单':'第'+m.n+'课 '+m.title;
 const r=resolve({kind:'docx',paragraphs:[heading]},m.title+'_学习单.docx',className,p);
 assert.equal(r?.name,x.name,'word '+x.name);
 n++;
 if(m.code||m.basis?.program){
   const r=resolve({kind:'mindplus',previewText:'角色/设备：'+m.title},(m.code||m.title)+'_成果.mp',className,p);
   assert.equal(r?.name,x.name,'program '+x.name);prog++;
 }
}
const uses=(g,kind,header,filename)=>resolve({kind,paragraphs:[header],previewText:header},filename,g+'年级5班',p)?.name;
assert.match(uses('六','docx','第13课 飞天小猫学习单','本课作业.docx'),/^A13/);
assert.match(uses('六','mindplus','角色：飞天小猫','项目.mp'),/^A13/);
assert.match(uses('七','docx','第三课 寻找识别线索','学习单.docx'),/^七年级.*训练机器之眼/);
assert.match(uses('七','docx','第10课 手写数字识别与优化','学习单.docx'),/^七年级.*模型训练参数/);
assert.equal(uses('八','docx','第12课 刷卡开锁易实现','第13课 门铃通知即时到.docx'),undefined);
assert.equal(uses('七','docx','第12课 刷卡开锁易实现','学习单.docx'),undefined);
assert.equal(uses('六','docx','未注明课次的上传','学习单.docx'),undefined);
console.log(JSON.stringify({knownLessonWordRoutes:n,programRoutes:prog,uncategorizedPresets:unknown,regression:'pass'}));

