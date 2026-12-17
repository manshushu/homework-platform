'use strict';
const assert=require('node:assert/strict'),path=require('node:path'),fs=require('node:fs'),os=require('node:os'),net=require('node:net'),crypto=require('node:crypto');
const {spawn}=require('node:child_process'),{once}=require('node:events'),{performance}=require('node:perf_hooks');
const root=fs.mkdtempSync(path.join(os.tmpdir(),'verify-assignments-'));
process.env.STORAGE_DIR=root;
const db=require('../server/db');
const auth=require('../server/utils/auth');
const password=crypto.randomBytes(16).toString('hex');
auth.updateTeacherPassword(password);
db.setHomeworkCheckConfig({enabled:false,aiEnabled:false,sendPetEntryOnPass:false});
db.saveLessonPreset({allowed_exts:'.txt',name:'六年级｜第1课 测试任务',prompt:'测试用'});
let child,logs='',base;
const api='/api/assignments';
async function json(method,url,body=null,cookie=''){
 const headers=cookie?{Cookie:cookie}:{};
 let payload=body;
 if(body && !(body instanceof FormData)){headers['Content-Type']='application/json';payload=JSON.stringify(body);}
 const res=await fetch(base+url,{method,headers,body:payload??undefined,signal:AbortSignal.timeout(30000)});
 const raw=await res.text(); let result;try{result=JSON.parse(raw)}catch{throw Error(method+' '+url+' HTTP '+res.status);}
 assert(res.ok&&result.success!==false,method+' '+url+' HTTP '+res.status+': '+JSON.stringify(result).slice(0,250));
 return {result,cookie:res.headers.get('set-cookie')?.split(';')[0]};
}
async function ensureDenied(url,cookie){
 const r=await fetch(base+url,{headers:cookie?{Cookie:cookie}:{}});assert([401,403,404,410].includes(r.status),'restricted download must be denied: '+r.status);await r.arrayBuffer();
}
async function main(){
 const listener=net.createServer().listen(0,'127.0.0.1'); await once(listener,'listening');
 const port=listener.address().port;await new Promise(r=>listener.close(r));base='http://127.0.0.1:'+port;
 child=spawn(process.execPath,[path.resolve(__dirname,'../server/index.js')],{windowsHide:true,env:{...process.env,HOST:'127.0.0.1',PORT:String(port)},stdio:['ignore','pipe','pipe']});
 for(const s of [child.stdout,child.stderr])s.on('data',x=>{logs=(logs+x).slice(-3000);});
 for(let i=0;i<100;i++){
  if(child.exitCode!==null)throw Error('test server exited');
  try{if((await fetch(base+'/api/info')).ok)break;}catch{}
  if(i===99)throw Error('server not ready');
  await new Promise(r=>setTimeout(r,100));
 }
 const {cookie}=await json('POST','/api/teacher/login',{password});assert(cookie);
 const {result:{data:{classes}}}=await json('GET',api+'/teacher',null,cookie);assert(classes.length);
 const classEntry=classes.find(c=>String(typeof c==='string'?c:c.name).startsWith('六'))||classes[0];
 const className=typeof classEntry==='string'?classEntry:classEntry.name;
 const created=(await json('POST',api+'/teacher',{className,title:'并发模拟发布',instructions:'隔离测试'},cookie)).result.data;
 const t=api+'/teacher/'+created.id;
 const specimens=new Map();
 const form=new FormData();
 for(const n of [1,8,20]){const bytes=crypto.randomBytes(n*1024*1024);const filename='test-'+n+'.zip';specimens.set(filename,{size:bytes.length,hash:crypto.createHash('sha256').update(bytes).digest('hex'),range:crypto.createHash('sha256').update(bytes.subarray(4000,20400)).digest('hex')});form.append('files',new Blob([bytes]),filename);}
 form.append('files',new Blob(['answer: teacher only']),'answer.txt');
 let task=(await json('POST',t+'/files',form,cookie)).result.data;
 assert.equal(task.files.length,4);
 assert(task.files.every(f=>f.visibility==='teacher'));
 const secretId=task.files.find(f=>f.name==='answer.txt').id;
 for(const file of task.files.filter(f=>f.id!==secretId)){task=(await json('PATCH',t+'/files/'+file.id,{visibility:'students'},cookie)).result.data;}
 task=(await json('PATCH',t,{state:'published'},cookie)).result.data;
 const key=new URLSearchParams(task.studentPath.split('#')[1]).get('task');assert(key);
 const begin=()=>json('POST',api+'/student/session',{task:key});
 const baseline=await begin();
 const student=api+'/student/'+task.id;
 assert(baseline.cookie);
 assert.deepEqual(new Set(baseline.result.data.files.map(f=>f.name)),new Set(specimens.keys()));
 await ensureDenied(student+'/files/'+secretId,baseline.cookie);
 await ensureDenied(student+'/files/'+task.files.find(f=>f.id!==secretId).id);
 const first=baseline.result.data.files[0], rangeUrl=new URL(first.downloadUrl,base);
 assert.equal(rangeUrl.origin,base);
 const resume=await fetch(rangeUrl,{headers:{Cookie:baseline.cookie,Range:'bytes=4000-20399'}});
 assert([200,206].includes(resume.status),'invalid range response');
 const resumeData=Buffer.from(await resume.arrayBuffer());
 if(resume.status===206){
  assert.equal(resume.headers.get('content-range'),'bytes 4000-20399/'+first.size);
  assert.equal(resumeData.length,16400);
  assert.equal(crypto.createHash('sha256').update(resumeData).digest('hex'),specimens.get(first.name).range);
 }else assert.equal(resumeData.length,specimens.get(first.name).size);
 const results=[];
 for(const n of [30,45,60]){
  const clients=await Promise.all(Array.from({length:n},()=>begin()));
  const start=performance.now(), timings=[];let noiseCount=0, noiseError=0, ended=false;
  const noise=(async()=>{while(!ended){try{await json('GET',student,null,baseline.cookie);noiseCount++;}catch{noiseError++;}await new Promise(r=>setTimeout(r,15));}})();
  const slots=db.getClassStudentNos(className);
  const studentNo=slots[[30,45,60].indexOf(n)];
  assert(studentNo);
  const submit=async()=>{
    const draft=new FormData();
    draft.append('class_name',className);
    draft.append('student_no',String(studentNo));
    draft.append('files',new Blob([Buffer.from('local concurrency fixture '.repeat(5000))]),'concurrent.txt');
    await json('POST','/api/submissions',draft);
    const row=db.db.prepare('SELECT assignment_id FROM submissions WHERE class_name=? AND student_no=? ORDER BY id DESC LIMIT 1').get(className,studentNo);
    assert.equal(row?.assignment_id,null,'published files must not take over a normal submission');
  };
  const fileTrials=Promise.allSettled(clients.map(async(c,i)=>{
   const f=c.result.data.files[i%3], exp=specimens.get(f.name);
   const url=new URL(f.downloadUrl,base);assert.equal(url.origin,base);
   const resp=await fetch(url,{headers:{Cookie:c.cookie},signal:AbortSignal.timeout(45000)});
   assert.equal(resp.status,200);
   const hash=crypto.createHash('sha256');let size=0;
   for await(const chunk of resp.body){hash.update(chunk);size+=chunk.byteLength;}
   assert.equal(size,exp.size);assert.equal(hash.digest('hex'),exp.hash);
   timings.push(performance.now()-start);return size;
  }));
  let trials;try{[trials]=await Promise.all([fileTrials,submit()]);}finally{ended=true;await noise;await fileTrials;} timings.sort((a,b)=>a-b);
  const failures=trials.filter(t=>t.status==='rejected');
  results.push({clients:n,success:n-failures.length,failures:failures.length,p95Ms:Math.round(timings[Math.ceil(timings.length*.95)-1]||0),slowestMs:Math.round(timings.at(-1)||0),submittedWhileDownloading:1,metadataPolls:noiseCount,metadataErrors:noiseError,bytes:trials.reduce((r,t)=>r+(t.value||0),0)});
  if(failures.length)console.error(failures.slice(0,3).map(x=>x.reason.message));
 }
 await json('PATCH',t,{state:'closed'},cookie);
 await ensureDenied(student+'/files/'+task.files.find(f=>f.id!==secretId).id,baseline.cookie);
 console.log(JSON.stringify({host:'loopback',mixedMiB:[1,8,20],rangeStatus:resume.status,checks:'teacher-only, unsigned denied, revoked denied, SHA256 and bytes',results}));
 assert(results.every(r=>!r.failures&&!r.metadataErrors),'concurrency test failed');
}
main().catch(e=>{console.error(e.stack,logs);process.exitCode=1;})
.finally(async()=>{if(child&&child.exitCode===null){const done=once(child,'exit');child.kill();await done;}db.db.close();assert.equal(path.dirname(fs.realpathSync(root)),fs.realpathSync(os.tmpdir()));assert(path.basename(root).startsWith('verify-assignments-'));fs.rmSync(root,{recursive:true,force:true,maxRetries:6,retryDelay:100});});
