'use strict';
const {norm}=require('./evidenceGrading');

// Derive teacher-side criteria only. Never add them to the student template.
function legacyRadio(template) {return template?.id==='g7_l16_radio_v06' && String(template.version)==='1.0.0';}
function prepare(item,template) {
  if(item.type==='single_choice'){
    const key=norm(item.correctValue);
    const options=item.options||[];
    const valid=key && (!options.length || (options.length>1 && options.some(o=>norm(o.value)===key)));
    return {...item, correctValue: valid ? item.correctValue : ''};
  }
  if(item.type!=='table') return item;
  const radio=legacyRadio(template)&&item.id==='item_3_tbl_1'&&item.headers?.length===4 && item.rows?.length===3 &&
    String(item.headers[1]||'').includes('听到的问题') && /A\.\s*偏闷.*B\.\s*有杂音.*C\.\s*偏高/s.test(item.headers[1]) &&
    String(item.headers[2]||'').includes('实际试听') && String(item.headers[3]||'').includes('修复后') &&
    item.rows.every((r,i)=>r[0]?.text==='甲乙丙'[i] && r.length===4);
  return {...item, rows:(item.rows||[]).map((row,i)=>row.map((cell,j)=>{
    if(!cell || !['choice','input'].includes(cell.type)) return cell;
    if(radio && cell.type==='input')return {...cell,letters:true,correctValue:j===1?(cell.correctValue||'CAB'[i]):'',recordOnly:j>1};
    if(cell.type==='choice' && cell.correctValue && !(cell.options||[]).some(v=>norm(v)===norm(cell.correctValue)))return {...cell,correctValue:''};
    return cell;
  }))};
}
function reference(item,template) {
  if(item.type==='table')return [item.hint,...(item.rows||[]).flatMap((row,i)=>row.map((cell,j)=>cell?.correctValue?'第'+(i+1)+'行第'+(j+1)+'列：'+cell.correctValue:null))].filter(Boolean).join('；');
  let rubric='';
  if(legacyRadio(template)&&item.id==='item_2_3'&&item.label?.includes('比较了哪两个片段'))rubric='本题只比较同一句话中“三班”这两个字的不同录音。学生用一、二、三或1、2、3等表示片段编号。只要指明两个编号并说出一处合理的相对差别就给correct，例如用更尖表示音调更高，用更快表示时长更短。无需分别描述两个片段，无需解释原因。片段一、二、三分别约436、247、310 Hz，0.44、0.77、0.62秒。允许不同听感或说明听不清的具体位置，不要求写数字。';
  if(legacyRadio(template)&&item.id==='item_4_3'&&item.label?.includes('第二条通知的原速版'))rubric='比较同一通知两种读法，结合班级、时间、物品或地点中的一处，给出相关播报建议。允许没有明显差别或偏好原速，理由具体即可。';
  return [item.correctValue,item.hint,rubric].filter(Boolean).join('；');
}
function gradeTable(item,answer) {
  const cells=[];
  for(const [i,row] of item.rows.entries())for(const [j,c] of row.entries()){
    if(!['choice','input'].includes(c?.type))continue;
    if(!c.correctValue&&!c.recordOnly)return null;
    const v=norm(answer?.cells?.[i+'_'+j]);
    const valid=v&&(!c.letters||/^[A-D]$/.test(v));
    cells.push({name:(row[0]?.text||'第'+(i+1)+'行')+'第'+(j+1)+'列',count:!c.recordOnly,valid,ok:valid&&v===norm(c.correctValue)});
  }
  const keyed=cells.filter(c=>c.count),n=keyed.filter(c=>c.ok).length;
  if(!keyed.length)return null;
  const missing=cells.filter(c=>!c.valid),errors=keyed.filter(c=>c.valid&&!c.ok);
  return {itemId:item.id,required:item.required!==false,points:n/keyed.length,
    verdict:missing.length?'missing':errors.length?(n?'partial':'wrong'):'correct',
    comment:'核对 '+keyed.length+' 格，答对 '+n+' 格。'+(missing.length?'请补全或检查 '+missing.map(c=>c.name).join('、'):errors.length?'再看 '+errors.map(c=>c.name).join('、'):'')};
}

// Build the grading plan once per template, independently of student answers.
function plan(items){
  const weights=new Map(),parts=new Map();
  let objective=0,written=0;
  for(const i of items){
    if(i.type==='single_choice'&&!i.correctValue)continue;
    const text=i.type==='short_text';
    const cells=i.type==='table'?(i.rows||[]).flat().filter(c=>['choice','input'].includes(c?.type)&&!c.recordOnly).length:0;
    const w=text?3:Math.min(3,cells||1);
    weights.set(i.id,w);
    if(i.required!==false){if(text)written+=w;else objective+=w;}
    if(!text)continue;
    const label=String(i.label||'').replace(/^\s*\d+[.、．]\s*/,'');
    const clauses=label.split(/[?？]+/).map(t=>t.trim()).filter(Boolean);
    if(clauses.length>1)parts.set(i.id,clauses);
  }
  if(written&&objective>1.5*written){
    for(const i of items)if(i.type==='short_text')weights.set(i.id,3*objective/(1.5*written));
  }
  return {weights,parts};
}
function obvious(item,answer){
  if(item.type!=='short_text')return null;
  const raw=String(answer?.value??answer?.text??'').trim();
  if(!raw)return null;
  const v=norm(raw), key=norm(item.correctValue);
  const label=String(item.label||'');
  const explanatory=/理由|为什么|原因|解释|比较|差别|区别|建议|说说|举例|描述|说明|分析|依据|不同之处/.test(label);
  const result=(ok,comment)=>({itemId:item.id,required:item.required!==false,verdict:ok?'correct':'wrong',points:ok?1:0,comment,rule:true});

  if(key&&key===v)return result(true,'与参考答案一致');
  // If the teacher enumerates equivalent causes, a bare factor names
  // one relevant point but does not explain the observed difference.
  const rawKey=String(item.correctValue||'').normalize('NFKC').trim();
  const factorList=rawKey.match(/^([\p{Script=Han}]{2,7})、([\p{Script=Han}]{2,7})(?:或|、)([\p{Script=Han}]{2,7}?)(?:不同|不一样)(?:都|均)?(?:可能|会|都)?(?:影响|导致)/u);
  if(factorList&&/为什么.{0,32}(不一样|不同|有差异)|差异.{0,8}(原因|为什么)/.test(label)&&factorList.slice(1).map(norm).includes(v)){
    return {itemId:item.id,required:item.required!==false,verdict:'partial',points:0.5,
      comment:'找到了一个相关因素，请说明两组在这个因素上有什么不同。',rule:true};
  }

  if(/^(我)?(不知道|不会答?|不清楚|不知道怎么写|随便填的|没做)[。！!]*$/.test(v)||
     (explanatory&&!/计算|多少|数值|代码|符号|二进制|填数字|编号作答/.test(label)&&(
       /^(?:[\p{P}\p{S}]+|\d+)$/u.test(v)||/^(无|没有写|略|不懂|随便)[。！!]*$/.test(v)||
       /^(.)\1{5,}$/u.test(v)))){
    return result(false,'没有提供题目要求的有效回答，请补充具体内容');
  }
  return null;
}


// Cap only a clearly incomplete comparison or a direct contradiction.
// Do not use an adjective/verb wordlist to judge an arbitrary lesson.
function guard(q,rev){
  if(!q.parts||!rev.points)return;
  const question=String(q.question||'');
  if(!/哪两|两个.{0,6}分别/.test(question)||!/差别|区别|差异|不同之处/.test(question))return;
  const a=norm(q.answer);
  const id='[1-9一二三四五六七八九甲乙丙丁]';
  const left=a.match(new RegExp('^第?('+id+')(?:号|段)?(?:和|与|、|,|及)第?('+id+')(?:号|段)?(?:[,。;:：.]|$)'));
  if(!left || left[1]===left[2])return;
  const normalizeId=v=>String('一二三四五六七八九'.indexOf(v)+1).replace(/^0$/,v);
  const tail=a.slice(left[0].length);
  const compared=tail.match(new RegExp('^(?:差别(?:在于|是)?[:：]?)?第?('+id+')(?:号|段)?(?:的[^0-9一二三四五六七八九甲乙丙丁，。;]{1,14})?比第?('+id+')(?:号|段)?'));
  const conflict=compared && !(new Set([normalizeId(left[1]),normalizeId(left[2])]).has(normalizeId(compared[1])) &&
    new Set([normalizeId(left[1]),normalizeId(left[2])]).has(normalizeId(compared[2])));
  if(!tail||conflict){
    if(rev.verdict==='correct')Object.assign(rev,{points:Math.min(0.5,rev.points),verdict:'partial',
      comment:conflict?'请核对前后比较的对象是否一致。':'请补充这两个对象的具体差别。'});
  }
}
module.exports={guard,prepare,reference,gradeTable,plan,obvious};
