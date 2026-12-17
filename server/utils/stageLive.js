'use strict';
// Live feedback is transient, keyed to the exact task and answer versions.
// No course score, submission, or pet action is written here.
const {createHash}=require('node:crypto');
const policy=require('./worksheetPolicy');
const timers=new Map(),queue=new Map(),cache=new Map(),running=new Set();
function signature(act,answers){
  return createHash('sha256').update(JSON.stringify([act,act.items.map(q=>{
    const a=answers?.get(q.id);return [a?.version,a?.answer];
  })])).digest('hex');
}
function read(id,act,answers){
  const hit=cache.get(id+':'+act.id);
  return hit && hit.sig===signature(act,answers)?hit.verdict:'';
}
function schedule(id,aid,edited=false){
  if(!aid)return;
  const k=id+':'+aid;
  clearTimeout(timers.get(k));
  const timer=setTimeout(()=>{
    timers.delete(k);
    queue.set(k,{id,aid});
    pump();
  },edited?4500:100);
  timer.unref();timers.set(k,timer);
}
function pump(){
  for(const [key,task] of queue){
    if(running.size>=3)return;
    if(running.has(key))continue;
    queue.delete(key);running.add(key);
    assess(key,task).catch(()=>console.warn('[worksheet] live review unavailable')).finally(()=>{
      running.delete(key);pump();
    });
  }
}
async function assess(key,{id,aid}){
  const db=require('../classroomDb'),cfg=require('../db').getHomeworkCheckConfig();
  if(!cfg.enabled||!cfg.aiEnabled)return;
  const attempt=db.getAttemptById(id);
  if(!attempt||attempt.status==='submitted')return;
  const batch=db.getBatchById(attempt.batchId);
  if(batch?.status!=='active')return;
  const tpl=db.getTemplate(batch.templateId,batch.templateVersion);
  const acts=tpl.config.activities,idx=acts.findIndex(a=>a.id===aid);
  if(idx<0||idx+1>attempt.unlockedStep)return;
  // Only fully answered activities are assessed after the input debounce.
  const act=acts[idx],answers=db.getAttemptAnswers(id),map=new Map(answers.map(a=>[a.itemId,a]));
  const {spec,examine}=require('./stageAttainment');
  const checks=act.items.filter(q=>q.required!==false).map(policy.prepare).map(spec).filter(Boolean);
  if(!checks.some(x=>!x.objective&&x.item.type!=='single_choice'))return;
  if(!checks.every(x=>{const r=examine(x,map.get(x.item.id));return r.full&&!r.wrong;}))return;
  const sig=signature(act,map);
  if(cache.get(key)?.sig===sig)return;
  const result=await require('./homeworkChecker').checkClassroomAttempt({
    template:{title:tpl.title,config:{coreQuestion:tpl.config.coreQuestion,activities:[act]}},answers,config:cfg
  });
  if(!['ai','rule'].includes(result.source)||result.status==='pending'||db.getAttemptById(id)?.status==='submitted')return;
  const open=checks.filter(q=>!q.objective&&q.item.type!=='single_choice');
  const verdict=open.every(q=>result.detail.itemReviews.some(r=>r.itemId===q.item.id&&r.verdict==='correct'))?'met':'retry';
  if(cache.size>=2000)cache.delete(cache.keys().next().value);
  cache.set(key,{sig,verdict});
  require('./sseHub').notifyTeacherClients('classroom_updated',{batchId:batch.id,studentNo:attempt.studentNo,reason:'stage_review'});
}
module.exports={schedule,read};
