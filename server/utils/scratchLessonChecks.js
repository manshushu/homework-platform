'use strict';
// A13 course sandbox: analyzes rendered Scratch/Mind+ graph; never executes student projects.
const fs=require('node:fs'),Zip=require('adm-zip');
function readProject(file){
 const stat=fs.statSync(file); if(stat.size>30*1024*1024||stat.size<1)throw Error('size');
 const raw=fs.readFileSync(file);
 if(raw[0]===80&&raw[1]===75){
  const zip=new Zip(raw);const profiles=zip.getEntries().filter(x=>/(?:^|\/)project\.json$/i.test(x.entryName));
  if(profiles.length!==1||profiles[0].header.size>5*1024*1024)throw Error('layout');
  return JSON.parse(profiles[0].getData().toString('utf8'));
 }
 if(raw.length>5*1024*1024)throw Error('size');
 return JSON.parse(raw.toString('utf8').replace(/^\uFEFF/,''));
}
function projectTargets(p){
 const ts=[...(Array.isArray(p?.targets)?p.targets:[])];for(const [name,o] of Object.entries(p||{}))if(/^page\d+$/i.test(name)&&Array.isArray(o?.targets))ts.push(...o.targets);
 return ts.filter(t=>!t.isStage&&t.blocks&&typeof t.blocks==='object');
}
function analyzeTarget(target){
 const bs=target.blocks, entries=Object.keys(bs), b=(id)=>typeof id==='string'&&Object.hasOwn(bs,id)&&bs[id]&&typeof bs[id]==='object'?bs[id]:null;
 if(entries.length>5000)throw Error('size');
 const inp=(node,name)=>b(node.inputs?.[name]?.[1]);
 function tree(root,deep=true){
  const out=[],seen=new Set(),stack=[root];
  while(stack.length&&seen.size<5000){
   const id=stack.pop(),n=b(id);if(!n||seen.has(id))continue;seen.add(id);if(n.shadow)continue;out.push(n);
   if(n.next)stack.push(n.next);
   if(deep)for(const k of ['SUBSTACK2','SUBSTACK']){const v=n.inputs?.[k]?.[1];if(v)stack.push(v);}
  }
  return out;
 }
 const flags=entries.filter(id=>b(id)?.opcode==='event_whenflagclicked'&&!b(id).parent&&!b(id).shadow);
 const all=flags.flatMap(id=>tree(id));
 const complete=entries.map(b).filter(Boolean);
 const custom=complete.filter(x=>!x.shadow).some(x=>/^(?:procedures_|event_(?:broadcast|whenbroadcastreceived)|sensing_video|pen_|extensions_)/.test(x.opcode)||! /^(?:event_|control_|looks_|motion_|sensing_|operator_|data_|sound_|argument_reporter|math_|text_|colour_)/.test(x.opcode||''));
 const costVal=n=>inp(n,'COSTUME')?.fields?.COSTUME?.[0]??n.inputs?.COSTUME?.[1]?.[1]??null;
 const keyVal=n=>inp(n,'KEY_OPTION')?.fields?.KEY_OPTION?.[0]??n.fields?.KEY_OPTION?.[0]??null;
 function predicate(n){
   if(n?.opcode==='sensing_keypressed'&&String(keyVal(n)).toLowerCase()==='space')return 1;
   if(n?.opcode==='operator_not'&&predicate(inp(n,'OPERAND'))===1)return -1;
   return 0;
 }
 const conditional=all.filter(n=>['control_if','control_if_else'].includes(n.opcode));
 const space=conditional.filter(n=>predicate(inp(n,'CONDITION'))!==0);
 const color=conditional.filter(n=>inp(n,'CONDITION')?.opcode==='sensing_touchingcolor');
 const needsCycle=n=>all.some(x=>['control_forever','control_repeat_until'].includes(x.opcode)&&tree(x.inputs?.SUBSTACK?.[1]).includes(n));
 const spacePlan=space.some(n=>{
  if(n.opcode!=='control_if_else'||!needsCycle(n))return false;
  const a=tree(n.inputs?.SUBSTACK?.[1],false).filter(x=>x.opcode==='looks_switchcostumeto').map(costVal).filter(x=>x!==null);
  const c=tree(n.inputs?.SUBSTACK2?.[1],false).filter(x=>x.opcode==='looks_switchcostumeto').map(costVal).filter(x=>x!==null);
  return a.length===1&&c.length===1&&String(a[0])!==String(c[0]);
 });
 const colorBurst=color.some(n=>{
  const v=inp(n,'CONDITION')?.inputs?.COLOR?.[1];
  const validColor=Array.isArray(v)&&/^#[\da-f]{6}$/i.test(v[1]);
  const body=tree(n.inputs?.SUBSTACK?.[1],false);
  const first=body.findIndex(x=>x.opcode==='looks_switchcostumeto'&&costVal(x)!==null);
  const hide=body.findIndex(x=>x.opcode==='looks_hide');
  return validColor&&first>=0&&hide>first;
 });
 const reset=flags.some(id=>{
  const main=tree(id,false);
  const before=main.slice(1,main.findIndex(x=>x.opcode==='control_forever')>0?main.findIndex(x=>x.opcode==='control_forever'):main.length);
  return before.some(x=>x.opcode==='looks_show')&&before.some(x=>x.opcode==='looks_switchcostumeto'&&costVal(x)!==null);
 });
 const seen=op=>complete.some(x=>x.opcode===op);
 const catLike=space.length>0||(seen('sensing_keypressed')&&seen('motion_changeyby'));
 const balloonLike=!catLike&&seen('looks_hide')&&(seen('looks_switchcostumeto')||seen('sensing_touchingcolor'));
 return {catLike,balloonLike,spacePlan,colorBurst,reset,custom,
  hasCostume:seen('looks_switchcostumeto')||seen('looks_nextcostume'),
  hasColor:seen('sensing_touchingcolor')||seen('sensing_coloristouchingcolor'),
  hasShow:seen('looks_show'),showsAlternative:complete.some(b=>/^(?:looks_(?:cleargraphiceffects|seteffectto|changeeffectby)|control_create_clone_of)/.test(b.opcode||'')),
  hasOtherTrigger:complete.some(b=>/^(?:event_whenkeypressed|event_whenthisspriteclicked|event_whenbroadcastreceived|control_start_as_clone)$/.test(b.opcode||''))};
}
function checkA13(project){
 const ts=projectTargets(project);
 if(!ts.length||ts.length>60)return {status:'pending',reason:'unsupported_project'};
 const a=ts.map(analyzeTarget);
 const cats=a.filter(x=>x.catLike), balloons=a.filter(x=>x.balloonLike);
 // A supported variant has both intentionally identifiable teaching roles.
 if(cats.length!==1||balloons.length===0)return {status:'pending',reason:'role_ambiguity'};
 const cat=cats[0], hasExtensions=a.some(x=>x.custom);
 const c1=cat.spacePlan?'present':!cat.hasCostume&&!cat.hasOtherTrigger&&!hasExtensions?'absent':'unknown';
 const c2=balloons.every(x=>x.colorBurst)?'present':balloons.every(x=>!x.hasColor&&!x.hasOtherTrigger)&&!hasExtensions?'absent':'unknown';
 const c3=balloons.every(x=>x.reset)?'present':balloons.every(x=>!x.hasShow&&!x.showsAlternative&&!x.hasOtherTrigger)&&!hasExtensions?'absent':'unknown';
 const points={space_switch_and_release:c1,collision_color_then_hide:c2,green_flag_reshow:c3};
 const grades=Object.values(points);
 return {status:grades.includes('absent')?'needs_revision':grades.every(x=>x==='present')?'passed':'pending',points,mode:'static_structure_only'};
}
function checkFile(file) {try{return checkA13(readProject(file));}catch{return {status:'pending',reason:'unreadable_or_unsupported_project'};}}
module.exports={readProject,checkA13,checkFile};
