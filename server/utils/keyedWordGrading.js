'use strict';
const w=require('./wordAnswerEvidence');
const pilotAssets=require('./pilotAssets');
let standard;
function a13Worksheet(file) {
 try {
   if (!standard) {
     const assetPath=pilotAssets.resolvePilotAsset('a13-blank-v02.docx');
     if(!assetPath)return null;
     const doc=w.openWord(assetPath);
     const q=w.choices(doc);
     if(q.length!==3 || !q[0].options[0][1].includes('否则') || !q[1].options[1][1].includes('侦测颜色') || !q[2].options[0][1].includes('错误复制'))return null;
     standard={doc, keys:Object.fromEntries(q.map((x,i)=>[x.stem,['A','B','A'][i]]))};
   }
   const doc=w.openWord(file); if(w.compatibility(doc,standard.doc).state!=='compatible')return null;
   const packet=w.modelPacket(doc,standard.doc,{confirmedKeys:standard.keys});

   const seen=packet.objective.filter(q=>['correct','wrong'].includes(q.verdict));
   const v=Object.fromEntries(packet.observations.rows.filter(r=>r.value&&!r.partial).map(r=>[r.id,String(r.value).normalize('NFKC')]));
   const move=/上.{0,14}下|不动|没有.{0,4}(?:上|下)|无法.{0,4}移/.test(v.T1R2C2||'');
   const costume=/剑.{0,22}(?:无剑|普通|没剑|消失|没有|飞行|不变|原来|空手|恢复)|(?:造型|剑).{0,12}不变|没有切换/.test(v.T1R3C2||'');
   const checks=['T2R2C2','T2R3C2','T3R2C2','T3R3C2'].filter(k=>/^\s*(?:[是否]|对|错|有|无)(?:[。!.！\s]|$)|^(?:没有|不能|不会|能|会)(?:隐藏|破碎|复位|恢复|显示|消失)/.test(v[k]||'')).length;
   const obs=Number(move)+Number(costume)+checks;
   const filled=Object.keys(v).length;
   const goodObs=obs>=4&&Boolean(move||costume);
   const correct=seen.filter(q=>q.verdict==='correct').length;
   const verdict=(correct===3&&goodObs)||(correct>=2&&seen.length===2&&obs>=5)?'good':
     (correct>=2&&(obs>=2||filled>=5||(correct===3&&filled>=2)))||(correct===1&&move&&costume&&checks>=3)?'passed':
     seen.length===3&&correct===0&&obs<3?'needs_revision':'pending';
   const labels=['普通造型应放在否则分支','先核对红剑取色','先验证一个气球，再复制'];
   const revise=packet.objective.map((q,i)=>q.verdict==='wrong'?labels[i]:'').filter(Boolean);
   return {status:verdict,score:{good:80,passed:68,needs_revision:53,pending:0}[verdict],source:'rule',
    feedback:verdict==='pending'?'部分作答没有读到，暂不判错。':revise.length?revise.join('；'):verdict==='good'?'概念判断和观察记录基本完整。':'核心判断已做到，观察和测试记录可以再补全。',
    detail:{gradingVersion:8,reviewMode:'a13_keyed_observed',correctChoices:correct,readableObservationRows:obs,rawObservationRows:filled, ...(verdict==='pending'?{reviewNeeded:true,reviewReason:'worksheet_evidence_unreadable'}:{}),itemReviews:packet.objective.map((x,i)=>({itemId:'choice-'+(i+1),verdict:x.verdict}))}};
 } catch { return null; }
}
function selected(text, labels) {
 const picked=labels.filter(x=>new RegExp('[✓✔☑√]\\s*□?\\s*'+x).test(String(text||'')));
 return picked.length===1 ? picked[0] : '';
}
function rfidWorksheet(s) {
 const title=(s.paragraphs||[]).slice(0,2).join(' ');
 if(!/第\s*12\s*课.*刷卡开锁易实现.*学习单/.test(title))return null;
 const [mapping,results]=s.tables||[];
 if(!mapping?.[0]?.join('').includes('对应任务')|| mapping.length!==4||results?.length!==3||!/实际看到/.test(results[0]?.join('')||''))return null;
 const m=mapping.slice(1).map(r=>String(r.at(-1)||'').normalize('NFKC').match(/\(\s*([abc])\s*\)/i)?.[1]?.toLowerCase()).join('');
 if(m!=='bac')return null;
 const yes=selected(results?.[1]?.[1],['亮绿灯','亮红灯']), no=selected(results?.[2]?.[1],['亮绿灯','亮红灯']);
 const yesCheck=selected(results?.[1]?.[2],['符合','需检查']), noCheck=selected(results?.[2]?.[2],['符合','需检查']);
 if(!yes||!no||!yesCheck||!noCheck || (yes==='亮绿灯')!==(yesCheck==='符合') || (no==='亮红灯')!==(noCheck==='符合'))return null;
 const uid=(s.paragraphs||[]).find(t=>/同一张卡.*不同卡片/.test(t))||'';
 if(selected(uid.split('不同卡片')[0],['相同','不同'])!=='相同'||selected(uid.split('不同卡片')[1],['相同','不同'])!=='不同')return null;
 const safety=(s.paragraphs||[]).find(t=>/只核对明文 UID.*防住/.test(t))||'';
 if(selected(safety,['能防住','防不住'])!=='防不住')return null;
 return {status:'passed',score:78,source:'rule',feedback:'已核对三步分工、两种刷卡结果、UID规律和安全判断。',detail:{gradingVersion:5,reviewMode:'rfid_explicit_checks',observations:['legal_card','other_card'],coreCount:8}};
}
module.exports={a13Worksheet,rfidWorksheet};

