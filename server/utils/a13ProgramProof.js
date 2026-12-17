'use strict';
// A13 only: positive proof for the teacher's verified assets and reachable Scratch blocks.
// This parser never runs a student program. Unproven or alternate solutions do not fail here.
const fs=require('node:fs'), path=require('node:path'), crypto=require('node:crypto'),Zip=require('adm-zip');
const archive=(file)=>{
 const stat=fs.statSync(file);if(stat.size>24*1024*1024||stat.size<1)throw Error('size');
 const z=new Zip(file),entries=z.getEntries();
 if(entries.length>800)throw Error('entries');
 const pp=entries.filter(e=>/(?:^|\/)project\.json$/i.test(e.entryName));
 if(pp.length!==1||pp[0].header.size>5*1024*1024)throw Error('project');
 const obj=JSON.parse(pp[0].getData().toString('utf8'));
 const ts=[...(obj.targets||[])];for(const [n,g] of Object.entries(obj))if(/^page\d+$/i.test(n)&&Array.isArray(g?.targets))ts.push(...g.targets);
 if(ts.length>80)return null;
 const digests=new Map();
 function asset(c){
  const base=String(c?.md5ext||c?.assetId||'').toLowerCase().split('.')[0];
  if(!/^[a-f0-9]{32}$/.test(base))return '';
  if(digests.has(base))return digests.get(base);
  const files=entries.filter(x=>!x.isDirectory&&path.basename(x.entryName).split('.')[0].toLowerCase()===base);
  let h='';
  if(files.length===1&&files[0].header.size<=1024*1024)h=crypto.createHash('sha256').update(files[0].getData()).digest('hex');
  digests.set(base,h); return h;
 }
 return {ts,asset};
};
const rc=new Map();
function reference(preset){
 const file=preset.reference_files?.find(x=>/\.sb3$/i.test(x.originalName||x.filePath||''))?.filePath;
 if(!file)return null;
 const k=file+':'+fs.statSync(file).mtimeMs;if(rc.has(k))return rc.get(k);
 const a=archive(file);if(!a)return null;
 // Reference identity is verified by actual image bytes. Student metadata alone is not sufficient.
 const c=a.ts.find(x=>/^cat flying$/i.test(x.name))||a.ts.find(x=>x.costumes?.some(y=>/cat flying-a2/i.test(y.name)));
 const b=a.ts.find(x=>/^balloon1$/i.test(x.name))||a.ts.find(x=>x.costumes?.some(y=>/^balloon1-a2$/i.test(y.name)));
 if(!c||!b)return null;
 const image=(t,n)=>a.asset(t.costumes?.find(z=>String(z.name).toLowerCase()===n));
 const colors=Object.values(b.blocks||{}).filter(x=>x?.opcode==='sensing_touchingcolor').map(x=>String(x.inputs?.COLOR?.[1]?.[1]||'').toLowerCase());
 const result={cat:[image(c,'cat flying-a'),image(c,'cat flying-a2')],balloon:[image(b,'balloon1-a'),image(b,'balloon1-a2')],color:colors[0]};
 if([...result.cat,...result.balloon].some(x=>!x)||new Set(colors).size!==1||result.color!=='#ff6666')return null;
 rc.clear();rc.set(k,result);return result;
}
function tree(target,a){
 const bs=target.blocks||{},ids=Object.keys(bs);if(ids.length>4500)throw Error('oversize');
 const nodes=ids.map(i=>bs[i]).filter(b=>b&&typeof b==='object'&&!b.shadow);
 const get=i=>typeof i==='string'&&Object.hasOwn(bs,i)?bs[i]:null;
 const input=(x,k)=>x?.inputs?.[k]?.[1];
 const inp=(x,k)=>get(input(x,k));
 const val=(x,k)=>Array.isArray(input(x,k))?input(x,k)[1]:null;
 const chain=(start)=>{
  const out=[],seen=new Set();let id=start;
  while(id&&get(id)&&!seen.has(id)&&out.length<128){seen.add(id);const n=get(id);if(n.shadow)break;out.push(n);id=n.next;}
  return out;
 };
 const flags=nodes.filter(n=>n.opcode==='event_whenflagclicked'&&!n.parent);
 const starts=flags.map(n=>chain(n.next));
 const forever=starts.flatMap(s=>s.filter(n=>n.opcode==='control_forever').map(n=>({root:s,at:s.indexOf(n),body:chain(input(n,'SUBSTACK'))})));
 const key=n=>{
  const cond=inp(n,'CONDITION');if(cond?.opcode!=='sensing_keypressed')return '';
  return String(inp(cond,'KEY_OPTION')?.fields?.KEY_OPTION?.[0]||cond.fields?.KEY_OPTION?.[0]||val(cond,'KEY_OPTION')||'').toLowerCase();
 };
 const costume=n=>a.asset(target.costumes?.find(x=>x.name===(inp(n,'COSTUME')?.fields?.COSTUME?.[0]||val(n,'COSTUME'))));
 return {nodes,chain,starts,forever,inp,input,val,key,costume};
}
const op=(n,k)=>n?.opcode===k;
const permitted=new Set(['event_whenflagclicked','motion_setrotationstyle','motion_movesteps','motion_ifonedgebounce','control_forever','motion_changeyby','control_if','sensing_keypressed','looks_switchcostumeto','control_if_else','looks_show','control_wait','looks_hide','sensing_touchingcolor','motion_glideto']);
function sameRenderColor(a,b){
 const rgb=s=>/^#[\da-f]{6}$/i.test(s)?[1,3,5].map(i=>parseInt(s.slice(i,i+2),16)):null;
 const x=rgb(a),y=rgb(b), masks=[248,248,240];
 return !!x&&!!y&&x.every((v,i)=>(v&masks[i])===(y[i]&masks[i]));
}
function a13(file,preset){
 try{
  if(!/^A13[-_ ]/.test(preset?.name||''))return null;
  const r=reference(preset),a=archive(file);if(!r||!a)return null;
  const ts=a.ts.filter(t=>!t.isStage),sprites=ts.map(t=>({t,data:(t.costumes||[]).map(a.asset)}));
  const cats=sprites.filter(s=>r.cat.every(d=>s.data.includes(d)));
  const balls=sprites.filter(s=>r.balloon.every(d=>s.data.includes(d)));
  if(!cats.length||!balls.length)return null;
  const matched={confirmedCourse:true,pass:false,reason:'program_alt_or_incomplete'};
  const extras=sprites.filter(x=>!cats.includes(x)&&!balls.includes(x));
  // Mind+ includes an empty Python page when saving otherwise native Scratch projects.
  if(extras.some(x=>Object.values(x.t.blocks||{}).some(n=>n?.opcode&&!n.shadow&&!['pythonBase_main_functions','control_loop'].includes(n.opcode))))return matched;
  const all=[...cats,...balls].map(s=>tree(s.t,a));
  if(all.some(g=>g.nodes.some(n=>!permitted.has(n.opcode))))return matched;
  const inspectCat=(c)=>{
  const moving=c.forever.some(l=>l.body.length===2&&op(l.body[0],'motion_movesteps')&&Number(c.val(l.body[0],'STEPS'))>0&&op(l.body[1],'motion_ifonedgebounce'));
  const y=c.forever.some(l=>l.body.length===2&&[['up arrow',1],['down arrow',-1]].every(([key,sign])=>{
    const arm=l.body.find(n=>op(n,'control_if')&&c.key(n)===key);
    const q=c.chain(c.input(arm,'SUBSTACK'));
    return q.length===1&&op(q[0],'motion_changeyby')&&Number(c.val(q[0],'DY'))*sign>0;
  }));
  let inverted=false;
  const swap=c.forever.some(l=>{
    const n=l.body[0];if(l.body.length!==1||!op(n,'control_if_else')||c.key(n)!=='space')return false;
    const arm=c.chain(c.input(n,'SUBSTACK')), release=c.chain(c.input(n,'SUBSTACK2'));
    if(arm.length!==1||release.length!==1||!op(arm[0],'looks_switchcostumeto')||!op(release[0],'looks_switchcostumeto'))return false;
    const held=c.costume(arm[0]),rest=c.costume(release[0]);
    if(held===r.cat[0]&&rest===r.cat[1])inverted=true;
    return held===r.cat[1]&&rest===r.cat[0];
  });
  const safe=c.nodes.filter(n=>op(n,'looks_switchcostumeto')).length===2;
  return {complete:safe&&moving&&y&&swap, inverted:safe&&moving&&y&&!swap&&inverted, basic:(moving&&y)||(moving&&safe&&swap)||(y&&safe&&swap)};
  };
  const controls=all.slice(0,cats.length).map(inspectCat);
  if(!controls.every(x=>x.complete||x.inverted))return controls.every(x=>x.basic)?{...matched,partialPass:true,partialReason:"basic_controls"}:matched;
  let verified=0,unverified=0,colorMismatch=0;
  for(const g of all.slice(cats.length)){
    let colorDiff=false, switchCount=0, showCount=0;
    const full=g.forever.some(l=>{
     const reset=l.root.slice(0,l.at);const n=l.body[0];
     if(reset.length!==2||!reset.some(n=>op(n,'looks_show'))||!reset.some(n=>op(n,'looks_switchcostumeto')&&g.costume(n)===r.balloon[0]))return false;
     if(l.body.length!==1||!op(n,'control_if'))return false;
     const touch=g.inp(n,'CONDITION');if(!op(touch,'sensing_touchingcolor'))return false;
     const actualColor=String(g.val(touch,'COLOR')||'').toLowerCase();
     const burst=g.chain(g.input(n,'SUBSTACK'));
     const tail=burst.slice(3);
     const waits=tail.filter(n=>op(n,'control_wait')&&Number(g.val(n,'DURATION'))>0);
     const restore=tail.findIndex(n=>op(n,'looks_switchcostumeto')&&g.costume(n)===r.balloon[0]);
     const respawn=restore>=1&&restore===waits.length&&tail.slice(0,restore).every(n=>waits.includes(n))&&tail.length<=restore+2&&(tail.length===restore+1||op(tail.at(-1),'looks_show'));
     const actions=(tail.length===0||respawn)&&op(burst[0],'looks_switchcostumeto')&&g.costume(burst[0])===r.balloon[1]&&op(burst[1],'control_wait')&&Number(g.val(burst[1],'DURATION'))>0&&op(burst[2],'looks_hide');
     if(actions){switchCount=respawn?3:2;showCount=respawn&&op(tail.at(-1),'looks_show')?2:1;}
     if(actions && /^#[a-f0-9]{6}$/.test(actualColor)&&actualColor!==r.color)colorDiff=true;
     return actions&&sameRenderColor(actualColor,r.color);
    });
    const counts=g.nodes.filter(n=>op(n,'looks_switchcostumeto')).length===switchCount&&g.nodes.filter(n=>op(n,'looks_hide')).length===1&&g.nodes.filter(n=>op(n,'looks_show')).length===showCount;
    if(full&&counts)verified++;else {unverified++;if(colorDiff&&counts)colorMismatch++;}
  }
  if(!verified&&colorMismatch&&controls.every(x=>x.complete))return {...matched,partialPass:true,partialReason:"collision_optional"};
  if(!verified&&controls.every(x=>x.complete))return {...matched,partialPass:true,partialReason:"basic_controls"};
  if(!verified)return colorMismatch?{...matched,reason:'a13_color_needs_test'}:matched;
  if(!unverified&&controls.every(x=>x.complete))return {confirmedCourse:true,pass:true};
  return {...matched,partialPass:true,partialReason:controls.some(x=>x.inverted)?'swap_order':'extra_balloon'};
 }catch(e){return null;}
}
module.exports={a13};

