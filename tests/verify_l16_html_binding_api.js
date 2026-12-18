'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),net=require('node:net'),path=require('node:path'),os=require('node:os');
const {spawn}=require('node:child_process'),{once}=require('node:events');
const {DatabaseSync}=require('node:sqlite');
const source=process.env.L16_SOURCE;
const requiredFiles=['v01','v02'].flatMap(v=>[`语音合成_学习单_参考答案_${v}.docx`,`语音合成_学生网页_${v}.html`]);
if(!source||!requiredFiles.every(name=>fs.existsSync(path.join(source,name)))){
 console.log('SKIP: set L16_SOURCE with v01/v02 fixtures to run L16 html binding API test');
 process.exit(0);
}
const root=path.join(__dirname,'..');
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'hw-l16-pairing-'));
let cp,base='';
async function getFreePort(){const s=net.createServer().listen(0,'127.0.0.1');await once(s,'listening');const p=s.address().port;await new Promise(r=>s.close(r));return p;}
let err='';
async function wait(){for(let i=0;i<45;i++){const r=await fetch(base+'/api/info').catch(()=>null);if(r?.ok)return;await new Promise(r=>setTimeout(r,125));}throw Error('test server unavailable');}
const queries=['','?activity=1&embed=1','?activity=2&embed=1','?activity=3&embed=1'];
const upload=async(cookie,v)=>{const form=new FormData();form.set('duplicateAction','create_new');
 form.set('docx',new Blob([fs.readFileSync(path.join(source,'语音合成_学习单_参考答案_'+v+'.docx'))]),'worksheet.docx');
 form.set('html',new Blob([fs.readFileSync(path.join(source,'语音合成_学生网页_'+v+'.html'))]),'app.html');
 const r=await fetch(base+'/api/classroom/templates/from-files',{method:'POST',headers:{Cookie:cookie},body:form});
 const out=await r.json();assert.equal(r.status,200);assert(out.success,out.message);
 assert.deepEqual(out.data.config.activities.map(x=>x.iframeQuery),queries);assert.deepEqual(out.importBindingSummary.attachments.map(x=>x.page),[null,1,2,3]);assert.equal(out.importBindingSummary.warnings.length,0);
 return out.data;
};
(async()=>{
 const port=await getFreePort();
 base='http://127.0.0.1:'+port;
 cp=spawn(process.execPath,[path.join(root,'server/index.js')],{cwd:root,env:{...process.env,HOST:'127.0.0.1',PORT:String(port),STORAGE_DIR:tmp},stdio:['ignore','ignore','pipe']});
 cp.stderr.on('data',x=>{err+=x.toString()});
 await wait();
 const login=await fetch(base+'/api/teacher/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({password:process.env.TEACHER_TEST_PASSWORD||'888888'})});
 assert.equal(login.status,200);const cookie=login.headers.get('set-cookie').split(';')[0];
 const current=await upload(cookie,'v02');await new Promise(r=>setTimeout(r,25));await upload(cookie,'v01');
 const r=await fetch(base+'/classroom-apps/'+current.id+'/app.html?activity=2&embed=1');
 assert.equal(r.status,200);const h=await r.text();assert(h.includes('var targetTab = 2;'));assert(h.includes('id="t2"'));
 const f=new FormData();f.append('activityId','wrong_activity');f.append('file',new Blob(['<p>test</p>']),'app.html');
 const no=await fetch(base+'/api/classroom/templates/'+current.id+'/upload-html',{method:'POST',body:f,headers:{Cookie:cookie}});
 assert.equal(no.status,400);
 assert(!fs.existsSync(path.join(tmp,'worksheets',current.id,'act_wrong_activity.html')));
 const d=new DatabaseSync(path.join(tmp,'homework_platform.db'),{readOnly:true});
 assert.equal(d.prepare('select count(*) n from classroom_attempts').get().n,0);d.close();
 console.log('PASS local multipart import L16 v01/v02 and adapter tab query, unknown activity upload refused, no attempts created');
})().catch(e=>{console.error(e.message,err);process.exitCode=1;}).finally(async()=>{if(cp&&cp.exitCode===null){const done=once(cp,'exit');cp.kill();await done;}fs.rmSync(tmp,{recursive:true,force:true,maxRetries:6,retryDelay:100});});
