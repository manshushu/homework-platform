'use strict';
const vm=require('node:vm'), fs=require('node:fs'),assert=require('node:assert/strict'),path=require('node:path');
const source=fs.readFileSync(path.join(__dirname,'../public/js/app.js'),'utf8');
const ids={classSelect:{value:'六年级5班'},studentNoSelect:{value:'12'},myStatusBox:{style:{},innerHTML:''},materialsList:{innerHTML:''}};
let requests=[], ticks=[], events={};
const doc={visibilityState:'visible',getElementById:id=>ids[id],addEventListener:(k,cb)=>{events[k]=cb;}};
const ctx={document:doc,window:{location:{hostname:'localhost'},addEventListener:(k,cb)=>{events[k]=cb;}},console,AbortController,URLSearchParams,
 setInterval:(fn,ms)=>ticks.push({fn,ms}),setTimeout,clearTimeout,
 fetch:(url,opt)=>new Promise(resolve=>requests.push({url,opt,finish:x=>resolve({json:async()=>({success:true,data:x})})}))};
vm.createContext(ctx);vm.runInContext(source,ctx);
function row(check,extra={}){return {submitted:true,latestCheckStatus:check,fileCount:1,updatedAt:'2026-12-16 10:00:00',fileSize:50,originalName:'学习单.docx',petEntryEnabled:true,...extra};}
const p=()=>new Promise(r=>setImmediate(r));
(async()=>{
 ctx.startStudentStatusRefresh(); assert.equal(ticks[0].ms,4000);
 ticks[0].fn(); requests[0].finish(row('pending')); await p();
 assert(!ids.materialsList.innerHTML.includes('电子宠物入口.html'));
 ticks[0].fn(); ticks[0].fn(); assert.equal(requests.length,2);
 requests[1].finish(row('passed')); await p();assert(ids.materialsList.innerHTML.includes('电子宠物入口.html'));
 ticks[0].fn(); const late=requests[2]; ids.classSelect.value='七年级2班';ids.studentNoSelect.value='12';
 const switched=ctx.checkMySubmissionStatus();assert.equal(late.opt.signal.aborted,true);assert(!ids.materialsList.innerHTML.includes('电子宠物入口.html'));
 requests[3].finish({submitted:false,classroomSubmitted:true,classroomPassed:false,petEntryEnabled:true});await switched;
 late.finish(row('excellent'));await p();assert(!ids.materialsList.innerHTML.includes('电子宠物入口.html'));
 assert(ids.myStatusBox.innerHTML.includes('在线学习单已提交'));
 doc.visibilityState='hidden';ticks[0].fn();assert.equal(requests.length,4);
 doc.visibilityState='visible';events.visibilitychange();
 requests[4].finish({submitted:false,classroomSubmitted:true,classroomPassed:true,petEntryEnabled:true});await p();
 assert(ids.materialsList.innerHTML.includes('电子宠物入口.html'));
 events.focus();requests[5].finish({submitted:false,classroomSubmitted:true,classroomPassed:true,petEntryEnabled:false});await p();
 assert(!ids.materialsList.innerHTML.includes('电子宠物入口.html'));
 console.log('PASS delayed grade, campus shared browser race, online worksheet eligibility, network visibility and policy toggle');
})().catch(e=>{console.error(e);process.exitCode=1;});

