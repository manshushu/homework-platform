'use strict';
const Zip=require('adm-zip');
const fs=require('node:fs');
const MAX_XML=5*1024*1024;
const clean=x=>String(x??'').normalize('NFKC').replace(/\s+/gu,' ').trim();
const keyOf=x=>clean(x).replace(/\s+/gu,'').replace(/[\s：:？?，、。；;.!！]/gu,'').toUpperCase();
function xmlText(x){
 return Array.from(String(x||'').matchAll(/<w:t(?:\s[^>]*?)?>([\s\S]*?)<\/w:t>/g),m=>m[1]).join('')
 .replace(/&(?:lt|gt|amp|quot|apos|#\d{1,7}|#x[\da-f]{1,6});/gi,z=>{
   if(z[1]==='#'){const c=z[2].toLowerCase()==='x'?parseInt(z.slice(3,-1),16):Number(z.slice(2,-1));return Number.isInteger(c)&&c>0&&c<=0x10ffff?String.fromCodePoint(c):'';}
   return {'&lt;':'<','&gt;':'>','&amp;':'&','&quot;':'"','&apos;':"'"}[z]||'';
 });
}
function parseParagraph(raw){
 const rs=Array.from(raw.matchAll(/<w:r(?=[\s>])[^>]*>[\s\S]*?<\/w:r>/g),m=>m[0]);
 const marks=rs.map((t)=>{
   const props=t.match(/<w:rPr(?=[\s>])[^>]*>[\s\S]*?<\/w:rPr>/)?.[0]||'';
   const at=(tag)=>props.match(new RegExp('<w:'+tag+'\\b[^>]*\\bw:val="([^"]+)"','i'))?.[1]?.toLowerCase()||'';
   const marked=Boolean(at('highlight')&&at('highlight')!=='none')||/\b(?:ff0000|c00000|00b050)\b/i.test(at('color'));
   return {text:xmlText(t),marked};
 }).filter(x=>x.text);
 const checked=/<w14:checked\b[^>]*\bw14:val="(?:1|true|on)"/i.test(raw);
 const drawing=/<(?:w:drawing|w:pict|w:object|mc:AlternateContent)\b/i.test(raw);
 return {text:clean(xmlText(raw)),marks,checked,drawing};
}
function docStructure(xml){
 if(typeof xml!=='string'||Buffer.byteLength(xml)>MAX_XML)throw Error('Word正文过大或无法读取');
 const tables=[], paragraphs=[];
 const scan=(q)=>Array.from(q.matchAll(/<w:p(?=[\s>])[^>]*>[\s\S]*?<\/w:p>/g),m=>parseParagraph(m[0])).filter(x=>x.text||x.drawing||x.checked);
 const body=xml.replace(/<w:tbl(?=[\s>])[^>]*>[\s\S]*?<\/w:tbl>/g,raw=>{
   const table=Array.from(raw.matchAll(/<w:tr(?=[\s>])[^>]*>[\s\S]*?<\/w:tr>/g),row=>Array.from(row[0].matchAll(/<w:tc(?=[\s>])[^>]*>[\s\S]*?<\/w:tc>/g),x=>scan(x[0]).map(y=>y.text).join(' ').trim()));
   if(table.length)tables.push(table.slice(0,40));
   return '';
 });
 paragraphs.push(...scan(body).slice(0,350));
 return {paragraphs,tables,drawingCount:(xml.match(/<w:drawing(?=[\s/>])/g)||[]).length,hasRevisions:/<w:(?:del|ins)(?=[\s>])/i.test(xml)};
}
function openWord(file){
 const info=fs.statSync(file);if(info.size<10||info.size>30*1024*1024)throw Error('Word文件大小不支持');
 const z=new Zip(file),e=z.getEntry('word/document.xml');if(!e||e.header.size>MAX_XML)throw Error('Word正文缺失或过大');
 return docStructure(e.getData().toString('utf-8'));
}
const qStart=/(?:[【\[]\s*(?:单选|选择题|多选)\s*[】\]]|^(?:第\s*\d+\s*题\s*)?(?:单选题|选择题)\s*[:：])/u;
const blankAnswer=/\(\s*([A-D])\s*\)\s*$/iu;
const keyLine=/^(?:(?:参考|标准|正确)\s*)?答案\s*[:：]\s*([A-D])\s*[。.]*$/iu;
const optLine=/^(?:[☑✓✔√]\s*)?([A-D])\s*[.、．:：）)]\s*(.+)$/iu;
function stemKey(s){
 return keyOf(clean(s).replace(qStart,'').replace(/\(\s*(?:[A-D])?\s*\)\s*$/iu,''));
}
function choices(doc){
 const out=[];
 for(let i=0;i<doc.paragraphs.length;i++){
  const p=doc.paragraphs[i];if(!qStart.test(p.text))continue;
  const inline=p.text.match(/^(.*?\(\s*([A-D])?\s*\))\s*([A-D]\s*[.、．:：）)].+)$/iu);
  const stem=stemKey(inline?inline[1]:p.text);if(!stem)continue;
  const options=[];let marked=[],explicitKey=null;
  if(inline){
    const tail=inline[3];const boundary=[...tail.matchAll(/(?:^|\s)([A-D])\s*[.、．:：）)]\s*/giu)];
    for(const [k,m] of boundary.entries()){
      const label=m[1].toUpperCase();
      const val=tail.slice(m.index+m[0].length,boundary[k+1]?.index??tail.length);
      if(!clean(val))continue;
      options.push([label,keyOf(val)]);
      const runs=p.marks.filter(x=>x.marked);
      if(runs.some(z=>{const known=keyOf(z.text);return known.length>=2&&(known===keyOf(val)||known===label+keyOf(val));}))marked.push(label);
    }
  }
  for(let j=i+1;j<Math.min(doc.paragraphs.length,i+10);j++){
    const q=doc.paragraphs[j];
    if(qStart.test(q.text))break;
    const k=q.text.match(keyLine);if(k){explicitKey=k[1].toUpperCase();break;}
    if(inline)break;
    const o=q.text.match(optLine);
    if(!o){if(options.length)break;continue;}
    const label=o[1].toUpperCase();
    options.push([label,keyOf(o[2].replace(/^[（(]\s*[✓√]\s*[)）]/u,''))]);
    if(q.checked||/^[☑✓✔√]/u.test(q.text)||/\(\s*[✓√]\s*\)\s*$/u.test(q.text)||q.marks.some(z=>z.marked&&clean(z.text).length>0))marked.push(label);
  }
  out.push({stem,options,marked:[...new Set(marked)],filled:(inline?.[2]||p.text.match(blankAnswer)?.[1])?.toUpperCase()||null,explicitKey,paragraph:i+1});
 }
 return out;
}
function unique(xs,k){const a=xs.filter(x=>x.stem===k);return a.length===1?a[0]:null;}
function compareChoices(student,template,{teacherKey=null,confirmedKeys=null}={}){
 const base=choices(template), cand=choices(student), keys=teacherKey?choices(teacherKey):[];
 return base.map((q,i)=>{
  const target=unique(cand,q.stem);
  const needs={question:i+1,verdict:'unknown',answer:null,source:'none'};
  if(!target)return {...needs,reason:'question_not_found_or_duplicated'};
  if(q.options.length<2||JSON.stringify(target.options)!==JSON.stringify(q.options))return {...needs,reason:'options_changed'};
  const all=[...new Set([target.filled,...target.marked.filter(k=>!q.marked.includes(k))].filter(Boolean))];
  if(all.length!==1)return {...needs,reason:all.length?'conflicting_marks':'no_readable_selection'};
  const t=unique(keys,q.stem);
  const fromTeacher=t&&JSON.stringify(t.options)===JSON.stringify(q.options)?(t.explicitKey||t.filled||null):null;
  const fromRubric=confirmedKeys?.[q.stem]||null;
  if(fromTeacher&&fromRubric&&fromTeacher!==fromRubric)return {...needs,reason:'answer_keys_disagree'};
  const expected=fromTeacher||fromRubric;
  if(!q.options.some(x=>x[0]===all[0]))return {...needs,reason:'invalid_selection'};
  if(!expected||!q.options.some(x=>x[0]===expected))return {...needs,answer:all[0],source:'visible_mark',reason:'no_confirmed_key'};
  return {question:i+1,answer:all[0],verdict:all[0]===expected?'correct':'wrong',source:fromTeacher?'teacher_document':'confirmed_rubric'};
 });
}
function blanks(x){return !clean(x)||/^(?:[_＿\s./\-—]*)$/u.test(clean(x));}
function promptSlot(x){
 const s=clean(x);
 return blanks(s)||/\(\s*(?:[_＿\s/／]*)\s*\)/u.test(s)||/[＿_]{2,}/u.test(s);
}
function valueInSlot(current,template){
 const v=clean(current), base=clean(template);
 if(blanks(v)||keyOf(v)===keyOf(base))return {value:null,partial:false};
 if(!promptSlot(base))return {value:null,partial:false};
 const partial=/\(\s*(?:[_＿\s/／]*)\s*\)/u.test(v)||/[＿_]{2,}/u.test(v);
 if(partial&&v.replace(/\(\s*(?:[_＿\s/／]*)\s*\)/gu,'').replace(/[＿_\s]/gu,'').length<2)return {value:null,partial:true};
 return {value:v.slice(0,300),partial};
}
function tableAnswers(student,base){
 const rows=[];let unmatched=0;
 for(const [t,table] of base.tables.entries()){
   if(!table.length)continue;
   const headings=table[0].map(keyOf);
   const matches=student.tables.filter(x=>x.length&&JSON.stringify(headings)===JSON.stringify(x[0].map(keyOf)));
   if(matches.length!==1){unmatched++;continue;}
   for(const [i,row] of table.slice(1).entries()){
     const label=keyOf(row[0]);if(!label)continue;
     const candidate=matches[0].slice(1).filter(x=>keyOf(x[0])===label);
     if(candidate.length!==1){unmatched++;continue;}
     for(let j=1;j<row.length;j++){
       if(!promptSlot(row[j]))continue;
       const answer=valueInSlot(candidate[0][j],row[j]);
       rows.push({id:'T'+(t+1)+'R'+(i+2)+'C'+(j+1),task:clean(row[0]).slice(0,80),header:clean(table[0][j]).slice(0,80),...answer});
     }
   }
 }
 return {rows,unmatched};
}
function modelPacket(student,template,rubric){
 const objective=compareChoices(student,template,rubric);
 const observations=tableAnswers(student,template);
 const baseSet=new Set(template.paragraphs.map(x=>keyOf(x.text)));
 const open=student.paragraphs.filter(x=>x.text&&!x.drawing&&!baseSet.has(keyOf(x.text))&&!qStart.test(x.text)&&!optLine.test(x.text)&&!/(?:姓名|班级|学号)\s*[:：]/iu.test(x.text))
   .map((x,i)=>({id:'P'+(i+1),text:x.text.slice(0,240)})).slice(0,24);
 return {objective,observations,open,possibleNonTextAnswer:student.drawingCount!==template.drawingCount||student.hasRevisions};
}
function formFingerprint(doc){
 const qs=choices(doc);
 const tables=doc.tables.filter(t=>t[0]?.some(Boolean)).map(t=>keyOf(t[0].join('|')));
 const title=doc.paragraphs.slice(0,12).map(x=>x.text).find(x=>x.includes('学习单')&&x.length<=52)||'';
 const normalizedTitle=keyOf(title).replace(/(?:第\d+课|V\d+|无声版|学习单|学生版)/gu,'').replace(/[\[\]()（）【】]/gu,'');
 return {qs:qs.map(q=>q.stem),tables,title:normalizedTitle,structured:qs.length>=2||tables.length>=2};
}
function compatibility(student,template){
 const a=formFingerprint(student),b=formFingerprint(template);
 const sharedQuestions=a.qs.filter(k=>b.qs.includes(k)).length;
 const sharedTables=a.tables.filter(k=>b.tables.includes(k)).length;
 const sameTitle=Boolean(a.title&&b.title&&(a.title===b.title||a.title.includes(b.title)||b.title.includes(a.title)));
 let state='insufficient_structure';
 if(a.structured&&b.structured){
   if((sharedQuestions>=2&&sharedQuestions>=Math.min(a.qs.length,b.qs.length)*0.65) || (sameTitle&&sharedTables>=2&&sharedQuestions>=1))state='compatible';
   else if(sameTitle)state='template_version_mismatch';
   else if(sharedQuestions===0&&sharedTables===0)state='worksheet_course_mismatch';
   else state='ambiguous_format';
 }
 return {state,sharedQuestions,sharedTables,sameTitle,signature:JSON.stringify([a.title,a.qs,a.tables])};
}
module.exports={docStructure,openWord,choices,stemKey,compareChoices,tableAnswers,modelPacket,formFingerprint,compatibility};
