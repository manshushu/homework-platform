'use strict';
const path=require('node:path'),fs=require('node:fs'),os=require('node:os'),A=require('node:assert/strict');
const {DatabaseSync}=require('node:sqlite');
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'hw-cross-course-'));
process.env.STORAGE_DIR=tmp;
const {checkClassroomAttempt,resetAiPoolState}=require('../server/utils/homeworkChecker');
const scenarios=[
 ['物联网 门铃',[
  ['盒子里的喇叭为什么响？','按钮通过网络发送消息。收到消息后触发播放声音。','不是电线把声音传过来，接收端看到消息才让喇叭响。','correct'],
  ['用什么办法让铃声不重复？','每次按下只发送一条消息；接收端去重。','买一锅米饭。','wrong']]],
 ['校园气象站',[
  ['温度变化怎样？请根据记录提出一项改进建议。','记录第一次24℃、第二次28℃。温度上升，避免把探头放在阳光下。','从24升到28了，试着放到背阴处再测。','correct'],
  ['为什么两组的测量结果不一样？','位置、采样时间或设备不同都可能影响。','位置','partial']]],
 ['语音合成',[
  ['你比较了哪两个片段？有什么差别？','说明两个片段编号和相关听感。','1和3，差别在于2的音高比3的高。','partial'],
  ['你比较了哪两个片段？有什么差别？','说明两个片段编号和相关听感。','一和三，一号比较尖，三号拖得更久。','correct']]],
 ['图形化编程',[
  ['循环怎样减少重复代码？','让同一组指令重复执行，无需复制多次。','让同一串积木跑好几遍。','correct'],
  ['请解释循环何时停止。','满足停止条件时结束循环。','6666666666','wrong']]],
 ['数学实验',[
  ['改变滑块后观测到了什么？提出一个下一步验证办法。','当系数增大时图像更陡；用另外两个系数重复比较。','看起来更陡了。','partial'],
  ['如何检验结论？','修改一个量，保持其他量不变，重复记录。','只动一个滑块，再多试几组。','correct']]]
];
const mk=(title,items)=>({title,config:{coreQuestion:'用观察说清原理',activities:[{id:'a',title:'解释结果',items}]}});
const model='mock';let calls=0,desired={};let config={aiEnabled:true,aiChannels:[{id:'fixture',name:'fixture',provider:'openai_compatible',endpoint:'https://fixture.invalid/v1',apiKeys:'test',model},{id:'fixture2',name:'fixture2',provider:'openai_compatible',endpoint:'https://fixture2.invalid/v1',apiKeys:'test2',model:'mock2'}]};
const real=process.env.DOT_CROSS_REAL==='1';
if(real){
 // Only configuration of the already selected channel is read. No student rows.
 const d=new DatabaseSync(process.env.DOT_CFG_DB,{readOnly:true});
 config=JSON.parse(d.prepare("select value from settings where key='homework_check_config'").get().value);d.close();
} else global.fetch=async(u,o)=>{
 calls++;const raw=JSON.parse(o.body).messages[0].content;
 const items=JSON.parse(raw.split('\n')[1]).items;
 const rows=items.map(q=>({itemId:q.id,verdict:desired[q.id]||(desired[q.id.split('~')[0]]==='partial'&&q.id.includes('~')?(q.id.endsWith('~1')?'correct':'wrong'):desired[q.id.split('~')[0]]||'correct'),quote:q.answer.slice(0,30)}));
 return {ok:true,text:async()=>JSON.stringify({choices:[{message:{content:JSON.stringify(rows)}}]})};
};
async function run(){
 let total=0,matched=0,pending=0;const misses=[];
 const scenariosToUse=real?scenarios.filter(x=>['物联网 门铃','校园气象站','语音合成','数学实验'].includes(x[0])):scenarios;
 for(const [title,qs] of scenariosToUse){
  const items=qs.map(([label,correctValue],i)=>({id:'q'+i,label,correctValue,type:'short_text'}));
  items.push({id:'choice',type:'single_choice',label:'观察选择',options:[{value:'A'},{value:'B'}],correctValue:'B'},
   {id:'record',type:'single_choice',label:'你更喜欢哪种方案？',options:[{value:'A'},{value:'B'}]},
   {id:'table',type:'table',label:'量化记录',rows:[[{type:'input',correctValue:'0'},{type:'choice',options:['A','B'],correctValue:'A'}]]},
   {id:'zero',type:'short_text',label:'传感器初始读数是多少？',correctValue:'0'});
  const answers=qs.map((x,i)=>({itemId:'q'+i,answer:{value:x[2]}}));
  answers.push({itemId:'choice',answer:{value:'Ａ'}},{itemId:'record',answer:{value:'A'}},{itemId:'zero',answer:{value:'0'}},{itemId:'table',answer:{cells:{'0_0':'0','0_1':'Ａ'}}});
  desired=Object.fromEntries(qs.map((q,i)=>['q'+i, q[2].includes('差别在于2')?'correct':q[3]]));
  resetAiPoolState();
  const d=await checkClassroomAttempt({template:mk(title,items),answers,config});
  const rows=new Map(d.detail.itemReviews.map(v=>[v.itemId,v.verdict]));
  if(d.status==='pending')pending++;
  for(const [id,expected] of [...qs.map((q,i)=>['q'+i,q[3]]),['choice','wrong'],['record','ungraded'],['table','correct'],['zero','correct']]){
    total++;if(rows.get(id)===expected)matched++;else misses.push([title,id,expected,rows.get(id)||'no_result']);
  }
 }
 console.log(JSON.stringify({real,courses:scenariosToUse.length,total,matched,pending,misses,calls}));
 if(!real)A.equal(matched,total);
}
run().catch(e=>{console.error(e);process.exitCode=1;}).finally(()=>{try{fs.rmSync(tmp,{recursive:true,force:true});}catch{}});
