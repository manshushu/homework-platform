'use strict';
// Trial output only. Never changes a submission, sends feedback or grants rewards.
const w=require('./wordAnswerEvidence'),k=require('./scratchLessonChecks');
const pilotAssets=require('./pilotAssets');
const fs=require('node:fs'),p=require('node:path'),crypto=require('node:crypto');
const norm=x=>String(x??'').normalize('NFKC');
const supported=preset=>/^A13[-_\s].*飞天小猫/.test(norm(preset?.name));
function preview(rows,preset,{limit=250,asset=pilotAssets.resolvePilotAsset('a13-blank-v02.docx')}={}){
 if(!supported(preset)||!asset||!fs.existsSync(asset))return null;
 const ref=w.openWord(asset), qs=w.choices(ref);
 if(qs.length!==3||!qs[0].stem.includes('普通造型')||!qs[1].stem.includes('红剑')||!qs[2].stem.includes('复制'))throw Error('A13 v02 reference mismatch');
 const keys=Object.fromEntries(qs.map((x,i)=>[x.stem,['A','B','A'][i]]));
 const summary={previewOnly:true,confirmedKey:false,total:0,auto:0,student:0,existing:0,unsupported:0,review:[],audit:[],wrongGroups:[]};
 const perStudent=new Map(), groups=new Map();
 const pointLabels={space_switch_and_release:'按下及松开空格时换造型',collision_color_then_hide:'碰到指定颜色后破碎并隐藏',green_flag_reshow:'再次点绿旗时恢复显示'};
 for(const x of rows.slice(0,limit)){
  summary.total++;
  if(!x||!x.file_path||!fs.existsSync(x.file_path)){summary.unsupported++;continue;}
  // An existing teacher mark is not second-guessed.
  if(x.check_source==='teacher'){summary.existing++;continue;}
  const ext=p.extname(x.original_name||'').toLowerCase();
  const who=String(x.class_name||'')+'|'+String(x.student_no??'');
  const add=(state,reason,extras={})=>{
   if(!perStudent.has(who))perStudent.set(who,[]);
   perStudent.get(who).push({id:Number(x.id),state,reason,kind:ext==='.docx'?'学习单':'程序',...extras});
   if(state==='auto')summary.auto++;if(state==='student')summary.student++;
  };
  if(ext==='.docx'){
   let doc;try{doc=w.openWord(x.file_path);}catch{add('student','Word 暂时读不到，请补交可打开的文件');continue;}
   const fit=w.compatibility(doc,ref);
   if(fit.state!=='compatible'){
    const tag=fit.state+':'+crypto.createHash('sha256').update(fit.signature).digest('hex').slice(0,12);
    if(!groups.has(tag))groups.set(tag,{kind:fit.state,ids:[]});
    groups.get(tag).ids.push(Number(x.id));continue;
   }
   const packet=w.modelPacket(doc,ref,{confirmedKeys:keys});
   const seen=packet.objective.filter(q=>q.verdict!=='unknown');
   const obs=packet.observations.rows.filter(q=>q.value&&!q.partial).length;
   if(seen.length===3&&obs>=5&&!packet.observations.unmatched){
    const choice=seen.filter(q=>q.verdict==='correct').length;
    add('auto',choice>=2?'暂拟合格':'暂拟有题待修改',{choice,filledObservations:obs}); 
   }else if(!packet.possibleNonTextAnswer&&packet.objective.every(q=>!q.reason||q.reason==='no_readable_selection')){
    add('student','有作答未读到，请学生确认后补交',{filledObservations:obs});
   }else add('review','有圈选、版本差异或内容未能可靠读取',{filledObservations:obs});
  }else if(['.mp','.sb3'].includes(ext)){
   const z=k.checkFile(x.file_path);
   if(z.status==='pending')add('review','程序写法需要看一下');
   else if(z.status==='passed')add('auto','三项功能的积木连接齐全',{programPoints:z.points});
   else add('review','需要确认 '+Object.entries(z.points).filter(([,v])=>v==='absent').map(([id])=>pointLabels[id]).join('、'),{programPoints:z.points});
  }else {summary.unsupported++;}
 }
 const auto=[];
 for(const item of perStudent.values()){
  if(item.some(x=>x.state==='review'))summary.review.push(item);
  else if(item.some(x=>x.state==='auto'))auto.push(item);
 }
 // One sample per student, and one per artifact type where available.
 for(const mode of ['学习单','程序']){
  const index=auto.findIndex(x=>x.some(y=>y.kind===mode&&y.state==='auto'));
  if(index>=0)summary.audit.push(auto.splice(index,1)[0]);
 }
 for(const g of groups.values())summary.wrongGroups.push(g);
 summary.teacherTouches=summary.review.length+summary.audit.length+summary.wrongGroups.length;
 return summary;
}
module.exports={supported,preview};
