'use strict';
const clean=(v,n=60)=>String(v??'').replace(/\s+/g,' ').trim().slice(0,n);
const code=(v)=>/^[\w.:+-]{1,86}$/.test(String(v))?String(v):'unknown';
function describeProject(project,limit=260){
 const targets=[...(Array.isArray(project?.targets)?project.targets:[])];
 for(const [k,v] of Object.entries(project||{}))if(/^page\d+$/i.test(k)&&Array.isArray(v?.targets))targets.push(...v.targets);
 const lines=[];let ids=0, omitted=0;
 for(const [targetId,t] of targets.slice(0,30).entries()){
  const bs=t?.blocks;
  if(!bs||typeof bs!=='object')continue;
  const block=(x)=>Object.hasOwn(bs,x)&&bs[x]&&typeof bs[x]==='object'&&!Array.isArray(bs[x])?bs[x]:null;
  const describe=(b,depth=0)=>{
   const field=Object.entries(b.fields||{}).slice(0,7).filter(([k])=>!/name|label/i.test(k)).map(([k,v])=>code(k)+'='+JSON.stringify(clean(Array.isArray(v)?v[0]:v,42)));
   const inputs=Object.entries(b.inputs||{}).filter(([k])=>!/^SUBSTACK/i.test(k)).slice(0,7).map(([k,v])=>{
    const x=Array.isArray(v)?v[1]:null;
    let lit='?';
    if(Array.isArray(x)&&typeof x[1]!=='object')lit=JSON.stringify(clean(x[1],48));
    else if(typeof x==='string'&&block(x))lit=depth<2?describe(block(x),depth+1):code(block(x).opcode);
    return code(k)+':'+lit;
   });
   return code(b.opcode)+(field.length||inputs.length?'('+[...field,...inputs].join(', ')+')':'');
  };
  const seen=new Set(); let script=0;
  const inbound=new Set(Object.values(bs).filter(b=>b&&typeof b==='object').map(b=>b.next).filter(Boolean));
  function emit(id,depth,stack){
   if(!id||depth>8||lines.length>=limit)return;
   let first=true; while(id&&block(id)&&!seen.has(id)&&lines.length<limit){
    seen.add(id);
    const b=block(id); if(b.shadow)break;
    const prefix='B'+(++ids)+' actor'+(targetId+1)+' '+'script'+script+' '+(first?(stack?stack+' ':''):'next ')+' '.repeat(depth*2);
    lines.push(prefix+describe(b).slice(0,240));
    for(const key of ['SUBSTACK','SUBSTACK2']){
     const x=b.inputs?.[key]?.[1];if(typeof x==='string'&&block(x))emit(x,depth+1,key==='SUBSTACK2'?'else':'body');
    }
    first=false;id=b.next;
   }
  }
  const roots=Object.keys(bs).filter(id=>block(id)&&!block(id).shadow&&(block(id).topLevel||(!block(id).parent&&!inbound.has(id))));
  for(const id of roots){script++;emit(id,0,'start');}
  omitted+=Object.keys(bs).filter(id=>block(id)&&!block(id).shadow&&!seen.has(id)&&!Object.values(block(id).inputs||{}).some(x=>Array.isArray(x)&&x[1]===id)).length;
 }
 return {lines,partial:lines.length>=limit||targets.length>30,unvisitedBlocks:omitted};
}
function docAnchors(sub){
 const out=[];let i=0;
 for(const p of (sub.paragraphs||[]).slice(0,75)){const line=clean(p,240);if(line)out.push('P'+(++i)+' '+line);}
 for(const [ti,t] of (sub.tables||[]).slice(0,8).entries())for(const [ri,r] of t.slice(0,18).entries()){
  out.push('T'+(ti+1)+'R'+(ri+1)+' '+r.map(x=>clean(x,105)||'[空格]').join(' | '));
 }
 return {lines:out,partial:(sub.paragraphs||[]).length>75||(sub.tables||[]).length>8||(sub.tables||[]).some(t=>t.length>18),unvisitedBlocks:0};
}
function packEvidence(sub){
 const x=sub.kind==='mindplus'?sub.functionalGraph:sub.kind==='docx'?docAnchors(sub):null;
 const lines=x?.lines?.length?x.lines:String(sub.previewText||'').split('\n').filter(Boolean).map((l,i)=>'L'+(i+1)+' '+clean(l,260));
 let size=0;const promptLines=[];
 for(const line of lines){if(size+line.length+1>8500)break;promptLines.push(line);size+=line.length+1;}
 return {lines:promptLines,partial:!!x?.partial||lines.length!==promptLines.length,kind:sub.kind,hasGraph:!!sub.functionalGraph?.lines?.length,hasStudentMedia:Boolean(sub.mediaCount)};
}
function extractRubric(text){
 return String(text||'').split(/\n+/).map(x=>clean(x.replace(/^\s*(?:[-*•]|\d+[\s.)、．])+[\s]*/,''),190))
 .filter(x=>x.length>=8&&!/^(?:优秀|良好|合格|待修改|评分|目标|参考|拓展|格式|扣分)[：:]/.test(x)).slice(0,6);
}
function readDecision(raw,ev,rubric){
 const s=String(raw||'').trim().replace(/^\x60{3}(?:json)?\s*/i,'').replace(/\s*\x60{3}$/,'');
 const o=JSON.parse(s);
 if(!o||!Array.isArray(o.criteria)||o.criteria.length!==rubric.length)throw Error('criteria_format');
 const ids=new Set(ev.lines.map(x=>x.split(' ')[0]));
 const rows=o.criteria.map((r,i)=>{
  const point=rubric[i],detail=clean(r?.detail,120);
  if(r?.id!==i+1)throw Error('wrong_criterion_id');const status=r?.status;
  if(!point||!detail||!['met','contradicted','unknown'].includes(status)||!Array.isArray(r.evidence))throw Error('criterion_format');
  const refs=[...new Set(r.evidence.map(x=>String(x)))];
  if(status!=='unknown'&&(!refs.length||refs.some(x=>!ids.has(x))))throw Error('invalid_anchor');
  const fault=r.fault||'none';
  if(status==='contradicted'&&!['wrong_result','wrong_link','off_task','blank','missing_value'].includes(fault))throw Error('invalid_fault');
  return {id:i+1,point,status,detail,refs,fault};
 });
 const bad=rows.filter(x=>x.status==='contradicted');
 const unknown=rows.filter(x=>x.status==='unknown');
 const held=(!bad.length&&unknown.length>0)||(ev.partial&&bad.some(x=>x.fault==='blank'||x.fault==='missing_value'));
 return {rows,bad,unknown,held,status:held?'pending':bad.length?'needs_revision':'passed'};
}
module.exports={describeProject,packEvidence,extractRubric,readDecision};
