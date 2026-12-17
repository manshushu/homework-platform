'use strict';
const w=require('./wordAnswerEvidence');
const part=(x,re)=>String(x??'').normalize('NFKC').match(re)?.[1]??'';
const squeezed=x=>String(x??'').normalize('NFKC').replace(/\s+/g,'');
const answer=(x,allowed)=>part(x,new RegExp('^\\s*\\(\\s*(['+allowed+'])\\s*\\)','i')).toUpperCase();
function result(status,score,feedback,reason,stats){
 return {status,score,source:'rule',feedback,detail:{gradingVersion:8,reviewMode:reason,...stats,...(status==='pending'?{reviewNeeded:true,reviewReason:'worksheet_evidence_unreadable'}:{})}};
}
function chosenText(p,marker,limit='ABC'){
 const x=p.find(it=>marker.test(it.text));if(!x)return '';
 return part(x.text,new RegExp('\\(\\s*(['+limit+'])\\s*\\)(?=\\s*A[.、．])','i')).toUpperCase();
}
const dock=['显示本组亮灯','显示本组熄灯','本组未再刷新'];
function doorbell(d){
 const title=d.paragraphs.find(x=>x.text.includes('学习单'))?.text||'';
 if(!/^第13课\s*门铃通知即时到\s*学习单\s*\(v02\)/i.test(title)||/参考答案/.test(title))return null;
 const a=d.tables.find(t=>t[0]?.[0]==='生活物联场景'),b=d.tables.find(t=>t[0]?.[0]==='系统模块'),c=d.tables.find(t=>t[0]?.[0]==='测试轮次与操作');
 if(a?.length!==4||b?.length!==4||c?.length!==4||!a[1][0].includes('门铃')||!b[2][0].includes('网络转发端')||!c[3][0].includes('siot/门铃1'))return null;
 const found=[
  ...a.slice(1).map(row=>answer(row[1],'123')),
  ...b.slice(1).map(row=>answer(row[2],'abc')),
  chosenText(d.paragraphs,/小结\(单选\)/),
  chosenText(d.paragraphs,/结论\(单选\)/)
 ];
 const known=['1','2','3','B','C','A','B','A'];
 const readable=found.filter(Boolean).length,correct=found.filter((x,i)=>x===known[i]).length;
 const feedback=found.some((v,i)=>v&&v!==known[i])?'有个别概念需要再检查。':'';
 const marks=(val)=>{
  const s=String(val??'').normalize('NFKC');const choices=s.split(/\s*\/\s*/);
  const hits=choices.filter(x=>/[✓✔☑√【】]/u.test(x));
  if(hits.length===1)return true;
  return choices.length===1&&squeezed(s).length>=3&&!/^[\s_()…—-]+$/.test(s);
 };
 const observations=c.slice(1).filter(row=>marks(row[1])&&marks(row[2])).length;
 const receipt=d.paragraphs.some(x=>/\(\s*(?:汇报主题|回执主题|(?:siot\/)?[^\s()]{0,16}回执)\s*\).*发布本组执行回执/i.test(x.text));
 const stats={correct,readable,observations};
 if(correct===8&&observations>=2&&receipt)return result('excellent',90,'反馈分工、MQTT 条件和实测记录都交代清楚了。','doorbell_keyed',stats);
 if(correct>=7&&correct>=readable-1)return result('good',80,'主要概念已经掌握。'+(observations<2?'可以把实测现象和大屏回执补全。':feedback),'doorbell_keyed',stats);
 const flow=found.slice(3,6).filter((x,i)=>x===known[i+3]).length;
 if(correct>=5&&flow>=2)return result('passed',68,'已能区分门铃的主要分工。'+(feedback||'把未填的判断和测试现象补上。'),'doorbell_keyed',stats);
 if(readable>=6&&(correct<=3||flow===0))return result('needs_revision',55,'对照按铃、网络转发和室内反馈，重新核对分工。','doorbell_keyed',stats);
 return result('pending',0,'有些作答没有读到，暂不判错。','doorbell_keyed',stats);
}
function bus(d){
 const title=d.paragraphs.find(x=>x.text.includes('学习单'))?.text||'';
 if(!/^第11课\s*物联功能细分解\s*学习单/.test(title))return null;
 const t=d.tables.find(t=>t[0]?.[1]==='物联层级');const test=d.tables.find(t=>t[0]?.[1]==='车载距站(米)');
 const first=d.tables.find(t=>t.length===1&&t[0][1]?.includes('车载定位终端'));
 const end=d.tables.find(t=>t[0]?.[1]?.includes('圈选你要拆解'));
 if(!first||t?.length!==4||test?.length!==4||end?.length!==4||test[3][2]?.slice(0,4)!=='1000')return null;
 const s=first[0][1];
 const q1=part(s,/\(\s*([ABC D])\s*\)(?=\s*A[.、])/i).trim().toUpperCase();
 const q2=chosenText(d.paragraphs,/第\s*3\s*轮先发\s*800/,'ABCD');
 const layerChecks=[/传感|定位|采集|刷卡|电子标签|读卡|按钮|摄像|GPS/i,/MQTT|SIoT|Wi-?Fi|蓝牙|发布|订阅|网络|传输|转发|通信/i,/分析|显示|控制|反馈|提醒|比较|判断|亮灯|开锁|响铃/i];
 const layer=t.slice(1).filter((r,i)=>layerChecks[i].test(r[3]||'')).length;
 const cause=test.slice(2).filter(r=>/(?:800|300|500|1000|距离|阈值|门限|靠近|提醒距离)/.test(r[4]||'')).length;
 const scenario=end.slice(1).filter((r,i)=>{const val=String(r[2]||'').replace(/^(?:采集什么数据|传输什么数据|如何判断或控制)\s*[:：]?\s*/,'');return layerChecks[i].test(val)||(i<2&&/UID|卡号|距离|指令|信号|门铃|按铃|刷卡/.test(val));}).length;
 const keys=[q1,q2].filter(v=>v==='B').length, stats={keys,layer,cause,scenario};
 if(keys===2&&layer===3&&cause===2&&scenario===3)return result('excellent',90,'三层分工、距离变化和门锁实例都说清楚了。','bus_keyed',stats);
 if(keys===2&&(layer>=2||(layer>=1&&cause>0&&scenario>=1)))return result('good',80,'能看出感知、传输、判断和呈现之间的关系。','bus_keyed',stats);
 if(keys>=1&&(layer>=2||(layer>=1&&cause>0&&scenario>=2)))return result('passed',68,'三层分工基本正确，再看发布数据和判断阈值分别由谁改变。','bus_keyed',stats);
 return result('pending',0,'现有作答不足以确认三层分工，先不计错。','bus_keyed',stats);
}
function gradeWordForm(file,n){try{const d=w.openWord(file);return n===13?doorbell(d):n===11?bus(d):null;}catch{return null;}}
module.exports={gradeWordForm,doorbell,bus};
