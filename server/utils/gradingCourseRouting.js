'use strict';
const basis=require('./gradingCourseBasis');
const compact=x=>String(x||'').normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu,'');
const gradeNum={'六':6,'七':7,'八':8};
function splitRubrics(value) {
 const text=String(value||'');
 const re=/^\s*【程序批改要求】\s*$/m, m=re.exec(text);
 return m ? {word:text.slice(0,m.index).trim(),program:text.slice(m.index+m[0].length).trim()} : {word:text.trim(),program:''};
}
function describe(p) {
 const name=String(p?.name||'').normalize('NFKC');
 let m=/^([ABC])(\d{2})\s*[-_]\s*(.+)$/i.exec(name);
 if(m)return {grade:6,n:+m[2],title:m[3],code:m[1].toLowerCase()+m[2],basis:null};
 m=/^([六七八])年级[|｜]\s*第\s*0*(\d+)\s*课\s+(.+)$/.exec(name);
 if(!m)return null;
 const grade=gradeNum[m[1]],n=Number(m[2]);
 const extra=splitRubrics(p?.prompt).program;
 const key=grade+':'+n;
 const defaults=compact(m[3])===compact(basis.canonicalTitles[key])?basis[key]:null;
 return {grade,n,title:m[3],code:null,basis:extra?{...(defaults||{}),program:extra}:defaults||null};
}
function resolve(summary,filename,className,presets=[]) {
 const g=gradeNum[/^([六七八])(?:年级|[（(])?/.exec(className||'')?.[1]];
 const doc=summary.kind==='docx';
 const entries=presets.map(p=>[p,describe(p)]).filter(([,m])=>m&&(!g||m.grade===g)&&(doc||m.code||m.basis?.program));
 const pars=(summary.paragraphs||[]).slice(0,7);
 const titleRows=(summary.tables||[]).slice(0,1).flatMap(t=>t.slice(0,5).map(r=>r.join(' ')));
 const heading=(doc?[...pars,...titleRows]:[String(summary.projectTitle||''),...String(summary.previewText||'').split('\n').slice(0,5)]).join('\n');
 const explicitHeading=doc?pars.find(s=>/^\s*(?:第\s*[0-9零一二三四五六七八九十两]+\s*课|[AB]\d{2}\b)/i.test(s))||'':'';
 function no(x) {
   const raw=/第\s*([0-9零一二三四五六七八九十两]+)\s*课/.exec(x)?.[1];
   if(!raw)return 0;
   if(/^\d+$/.test(raw))return Number(raw);
   const n=s=>'零一二三四五六七八九'.indexOf(s.replace('两','二'));
   if(raw.includes('十')){const [l,r]=raw.split('十');return (l?n(l):1)*10+(r?n(r):0)}
   return Math.max(0,n(raw));
 }
 const ns=[no(explicitHeading),no(filename)].filter(Boolean);
 if(new Set(ns).size>1)return null;
 const signals=s=>{
   const clean=compact(s);
   return entries.filter(([,m])=>{
     if(ns.length&&m.n!==ns[0])return false;
     if(m.code&&new RegExp('(?:^|[^a-z0-9])'+m.code+'(?:$|[^a-z0-9])','i').test(s))return true;
     return [m.title,...(m.basis?.aliases||[])].map(compact).some(t=>t.length>=2&&clean.includes(t));
   });
 };
 // A later paragraph may mention the previous lesson; prefer the actual Word heading.
 let body=signals(explicitHeading||heading), name=signals(filename);
 if(doc&&explicitHeading&&body.length===0&&name.length)body=signals(heading);
 if(body.length&&name.length) {
   const agree=body.filter(([p])=>name.some(([v])=>v.id===p.id && v.name===p.name));
   return agree.length===1?agree[0][0]:null;
 }
 if(body.length===1)return body[0][0];
 if(name.length===1 && !explicitHeading)return name[0][0];
 return null;
}
function conflictsWithPinned(summary, preset) {
 const meta=describe(preset);
 if(summary?.kind!=='docx'||!meta)return false;
 const top=(summary.paragraphs||[]).slice(0,5).find(p=>/^\s*(?:第\s*[0-9零一二三四五六七八九十两]+\s*课|[AB]\d{2}\s*[-_])/i.test(p));
 if(!top)return false;
 if([meta.title,...(meta.basis?.aliases||[])].map(compact).some(t=>t&&compact(top).includes(t)))return false;
 const tail=compact(top.replace(/^\s*(?:第\s*[0-9零一二三四五六七八九十两]+\s*课|[AB]\d{2}\s*[-_])/i,'')).replace(/(?:学习任务单|课后作业|学习单|任务单|练习单|作答|作业|姓名|班级|学号|v\d+|\d+[年月日])+/g,'');
 return tail.length>=4;
}
module.exports={describe,resolve,splitRubrics,conflictsWithPinned};

