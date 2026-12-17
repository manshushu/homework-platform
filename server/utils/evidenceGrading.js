'use strict';
function norm(v){return String(v??'').normalize('NFKC').replace(/\s+/g,'').toUpperCase();}
function hasQuote(hay,q){const needle=norm(q); return needle.length>=Math.min(2,norm(hay).length||2)&&needle.length<=100&&norm(hay).includes(needle);}
function clean(v,max=140){return typeof v==='string'?v.replace(/\s+/g,' ').trim().slice(0,max):'';}
function parse(raw){
 const s=String(raw??'').trim().replace(/^\x60{3}(?:json)?\s*/i,'').replace(/\s*\x60{3}$/,'');
 const o=JSON.parse(s);
 if(!o||typeof o!=='object'||Array.isArray(o))throw Error('invalid_review');
 return o;
}
function getSlot(x){const s=x?.slot;return s?{channelName:s.channelName,model:s.model,provider:s.provider}:{};}
function scoreStatus(n){return n>=85?'excellent':n>=75?'good':n>=60?'passed':'needs_revision';}
function hold(reason,meta={},detail={}){
 return {status:'pending',source:'rule',score:0,feedback:'作业已收到，暂不扣分，等待核对。',detail:{...meta,...detail,reviewNeeded:true,reviewReason:reason,gradingVersion:2}};
}
async function judge(getModel,prompt,parseReview,needsSecond,extra){
 let a;
 try{a=await getModel(prompt);if(!a)return {reason:'no_model'};a.decision=parseReview(a.rawText);}
 catch{if(!a?.slot)return {reason:'no_model'};a={...a,invalid:true};}
 if(!a.invalid&&!needsSecond(a.decision))return {decision:a.decision,slot:a,mode:'first'};
 let b;
 try{b=await getModel(prompt+'\n独立复核。不要猜测缺少的内容，仅依据给定题目和可见作答。',a.slot,extra);if(b)b.decision=parseReview(b.rawText);}
 catch{return {reason:'review_invalid',a:a.decision};}
 if(!b?.decision)return {reason:'second_model_unavailable',a:a.decision};
 if(a.invalid){if(needsSecond(b.decision))return {reason:'no_confirmation',b:b.decision};return {decision:b.decision,slot:b,mode:'fallback'};}
 if(a.decision.reasons?.join('|')!==b.decision.reasons?.join('|')||(a.decision.status==='needs_revision')!==(b.decision.status==='needs_revision'))return {reason:'models_disagree',a:a.decision,b:b.decision};
 return {decision:b.decision,slot:b,first:a,mode:'confirmed'};
}
function gradeFileResponse(raw,evidence,canSeeImage,criteria){
 const o=parse(raw);const score=o.score;const ids=new Set(criteria.map(x=>x.id));
 if(!Number.isInteger(score)||score<0||score>100||!clean(o.feedback)||!Array.isArray(o.checks)||!o.checks.length||o.checks.length>8)throw Error('invalid_file');
 const checks=o.checks.map(x=>{
   const id=String(x?.id??'');const verdict=String(x?.verdict??'');const quote=clean(x?.quote,96);
   if(!ids.has(id)||!['met','unmet','unclear'].includes(verdict))throw Error('invalid_file_criterion');
   if(verdict==='met'&&!(canSeeImage?quote.length>=4:hasQuote(evidence,quote)))throw Error('unsupported_file_claim');
   return {id,verdict,quote};
 });
 if(new Set(checks.map(x=>x.id)).size!==criteria.length||checks.some(x=>x.verdict==='unclear'))throw Error('missing_file_criterion');
 const unmet=checks.filter(x=>x.verdict==='unmet');
 const status=unmet.length?'needs_revision':scoreStatus(Math.max(60,score));
 return {score:unmet.length?Math.min(59,score):Math.max(60,score),status,feedback:clean(o.feedback,90),checks,reasons:unmet.map(x=>x.id).sort()};
}
function gradeItems({items,answerById,textFor,referenceFor}){
 const fixed=[],open=[];
 for(const item of items){
   const a=answerById.get(item.id)||{};
   const val=String(a.value??'');
   const reference=referenceFor(item);
   const evidence=textFor(item,a);
   if(item.type==='single_choice'){
     if(!norm(item.correctValue)&&norm(val)){fixed.push({itemId:item.id,verdict:'ungraded',comment:'未设标准答案，仅记录作答',required:item.required!==false});continue;}
     if(!norm(val)){fixed.push({itemId:item.id,verdict:'missing',comment:'未作答',points:0,required:item.required!==false});continue;}
     const ok=norm(val)===norm(item.correctValue);
     fixed.push({itemId:item.id,verdict:ok?'correct':'wrong',comment:ok?'回答正确':'这道选择题需要再想一想',points:ok?1:0,required:item.required!==false});
   }else if(item.type==='table' && (item.rows||[]).flatMap((row,i)=>(row||[]).map((cell,j)=>({cell,i,j}))).filter(x=>['input','choice'].includes(x.cell?.type)).length>0 &&
     (item.rows||[]).flatMap(row=>row||[]).filter(cell=>['input','choice'].includes(cell?.type)).every(cell=>norm(cell.correctValue))){
     const entries=(item.rows||[]).flatMap((row,i)=>(row||[]).map((cell,j)=>({cell,i,j}))).filter(x=>['input','choice'].includes(x.cell?.type));
     const n=entries.filter(({cell,i,j})=>norm(a.cells?.[i+'_'+j])===norm(cell.correctValue)).length;
     fixed.push({itemId:item.id,verdict:n===entries.length?'correct':n?'partial':evidence.trim()?'wrong':'missing',comment:'有 '+n+' 个单元格与标准答案一致，共 '+entries.length+' 个',points:n/entries.length,required:item.required!==false});
   }else if(!evidence.trim()){
     fixed.push({itemId:item.id,verdict:'missing',comment:'未填写',points:0,required:item.required!==false});
   }else{
     open.push({id:String(item.id),kind:item.type,question:String(item.label||''),ref:reference,answer:evidence,required:item.required!==false});
   }
 }
 return {fixed,open};
}
function itemResponse(raw,open){
 const o=parse(raw);
 const z=o.itemReviews;
 if(!Array.isArray(z)||z.length!==open.length)throw Error('missing_item_review');
 const map=new Map(z.map(it=>[it?.itemId,it]));
 if(map.size!==open.length)throw Error('duplicate_item_review');
 return open.map(i=>{
  const r=map.get(i.id);
  if(!r||!['correct','partial','wrong'].includes(r.verdict)||!hasQuote(i.answer,r.quote)||!clean(r.comment))throw Error('unsupported_item_review');
  return {itemId:i.id,verdict:r.verdict,comment:clean(r.comment,80),evidence:clean(r.quote,100),points:{correct:1,partial:0.5,wrong:0}[r.verdict],required:i.required};
 });
}
function rollup(fixed,open,weights){
 const all=[...fixed,...open].map(r=>weights?.has(r.itemId)?{...r,weight:weights.get(r.itemId)}:r);
 const core=all.filter(x=>x.required);
 const counted=(core.length?core:all).filter(x=>x.points!==undefined);
 const score=counted.length?Math.round(100*counted.reduce((n,x)=>n+x.points*(x.weight||1),0)/counted.reduce((n,x)=>n+(x.weight||1),0)):null;
 const reasons=open.filter(x=>x.required&&x.points<1).map(x=>x.itemId+':'+x.verdict).sort();
 return {score,status:score===null?'pending':scoreStatus(score),itemReviews:all,reasons};
}

// A worksheet can have several independent questions. Keep agreed answers
// even when the remaining question needs another reading.
async function judgeSheet(call,prompt,parseReview,needsSecond,open,fixed,weights){
 const passes=[];
 async function run(exclude,extra){
   let r;
   try{
     r=await call(prompt+extra,exclude);
     if(!r)return false;
     passes.push({slot:r.slot,d:parseReview(r.rawText)});
   }catch{passes.push({slot:r?.slot});}
   return true;
 }
 const second='\n请独立核对每一问的证据，不能把只写了关键词当作完整回答。';
 await run(null,'');
 const first=passes[0];
 const certain=p=>p?.d&&!p.d.unclearIds.length&&!needsSecond(p.d);
 if(certain(first))return {decision:first.d,slot:first.slot,mode:'first'};
 if(!first?.slot)await run(null,second);
 else if(!await run(first.slot,second) && !first.d)await run(null,second);
 const valid=()=>{
   const unique=new Map();
   for(const p of passes)if(p.d){
     const id=String(p.slot?.model||p.slot?.channelId||'unknown').toLowerCase();
     if(!unique.has(id))unique.set(id,p);
   }
   return [...unique.values()];
 };
 if(!first?.d&&certain(passes[1]))return {decision:passes[1].d,slot:passes[1].slot,mode:'fallback'};
 function combine(){
   const reviews=[],unclearIds=[];
   for(const q of open){
     const votes=valid().map(p=>p.d.itemReviews.find(r=>r.itemId===q.id)).filter(Boolean);
     const majority=votes.find(r=>votes.filter(v=>v.verdict===r.verdict).length>=2);
     const single=votes.length===1&&votes[0].verdict!=='wrong'?votes[0]:null;
     if(majority||single)reviews.push(majority||single);else unclearIds.push(q.id);
   }
   return {...rollup(fixed,reviews,weights),unclearIds};
 }
 const d=combine();
 if(!valid().length)return {reason:passes.some(p=>p.slot)?'review_invalid':'no_model'};
 const disagreement=d.unclearIds.some(id=>new Set(valid().map(p=>p.d.itemReviews.find(r=>r.itemId===id)?.verdict).filter(Boolean)).size>1);
 return {decision:d,slot:valid().at(-1).slot,mode:valid().length>1?'confirmed':'partial_evidence',reason:disagreement?'models_disagree':'unclear_items'};
}
module.exports={judgeSheet,norm,hold,judge,gradeItems,itemResponse,rollup,gradeFileResponse,getSlot,clean,parse};
