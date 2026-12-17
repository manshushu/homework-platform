'use strict';
const names = {一:1, 二:2, 三:3, 四:4, 五:5, 六:6, 七:7, 八:8, 九:9, 十:10};
const num = s => names[s] || (/^\d{1,2}$/.test(String(s || '').normalize('NFKC')) ? Number(String(s).normalize('NFKC')) : 0);
const attr = (tag, key) => {const m=String(tag||'').match(new RegExp('\\s'+key+'\\s*=\\s*(?:"([^"]*)"|\'([^\']*)\'|([^\\s>]+))','i'));return m?(m[1]??m[2]??m[3]):'';};
const explicitOrdinal = text => {let m=String(text||'').match(/^(?:活动|任务|环节|步骤)\s*([一二三四五六七八九十\d０-９]+)(?=[\s：:、.\-—)）]|$)/);return m?num(m[1]):0;};
const strictMarker = /对应\s*(?:学习单\s*)?(?:活动|任务|环节|步骤)\s*([一二三四五六七八九十\d０-９]+)(?=[\s：:、.\-—)）]|$)/g;
function inspectLessonHtml(raw) {
  const html=String(raw||'').replace(/<!--[\s\S]*?-->|<(script|style)\b[^>]*>[\s\S]*?<\/\1\s*>/gi,'');
  const tabs=[...html.matchAll(/<button\b[^>]*>/gi)].filter(m=>attr(m[0],'data-tab') || attr(m[0],'aria-controls') || attr(m[0],'role')==='tab');
  const panelOpen=[...html.matchAll(/<(section|div|article|main)\b[^>]*>/gi)].filter(m=>attr(m[0],'id'));
  const panels=new Map(panelOpen.map(m=>[attr(m[0],'id'),m]));
  const warnings=[], links=[];
  for(const [i,b] of tabs.entries()) {
    const target=attr(b[0],'data-tab')||attr(b[0],'aria-controls');
    const panel=panels.get(target);
    if(!target||!panel){warnings.push('网页第 '+(i+1)+' 页找不到对应内容面板。');continue;}
    const next=panelOpen.find(m=>m.index>panel.index && tabs.some(tab=>[attr(tab[0],'data-tab'),attr(tab[0],'aria-controls')].includes(attr(m[0],'id'))));
    const inline=html.slice(panel.index+panel[0].length,next?.index??html.length).replace(/<[^>]+>/g,' ').replace(/&nbsp;|&#160;/gi,' ').replace(/[\t\r\n ]+/g,' ');
    const markers=[num(attr(b[0],'data-worksheet-activity')),num(attr(panel[0],'data-worksheet-activity')),...[...inline.matchAll(strictMarker)].map(m=>num(m[1]))].filter(Boolean);
    const found=[...new Set(markers)];
    if(found.length===1)links.push({page:i+1,target,ordinal:found[0]});
    else warnings.push('网页第 '+(i+1)+' 页'+(found.length?'标了不同活动，无法确认。':'没有明确标注对应哪个活动。'));
  }
  const numDup=new Set(links.filter(x=>links.filter(y=>y.ordinal===x.ordinal).length>1).map(x=>x.ordinal));
  for(const id of numDup)warnings.push('有多个网页标成了活动 '+id+'，未自动绑定。');
  return {tabCount:tabs.length,links:links.filter(x=>!numDup.has(x.ordinal)),warnings};
}
function planLessonBinding(activities, raw, previous = []) {
  const lesson=inspectLessonHtml(raw);
  const warnings=[...lesson.warnings];
  const rows=activities.map((act,i)=>({act,ordinal:explicitOrdinal(act.title)||i+1}));
  const ordDup=new Set(rows.filter(x=>rows.filter(y=>y.ordinal===x.ordinal).length>1).map(x=>x.ordinal));
  for(const id of ordDup)warnings.push('学习单活动 '+id+' 重号，未自动绑定。');
  const attachments=[];
  for(const row of rows) {
    const {act,ordinal}=row;
    const old=previous.find(x=>x.id===act.id&&x.title===act.title);
    if(old?.iframeFile&&old.iframeFile!=='app.html'){
      attachments.push({id:act.id,title:act.title,page:null,file:old.iframeFile,query:old.iframeQuery||''});continue;
    }
    const matching=!ordDup.has(ordinal)&&lesson.links.find(x=>x.ordinal===ordinal);
    if(matching)attachments.push({id:act.id,title:act.title,page:matching.page,file:'app.html',query:'?activity='+matching.page+'&embed=1'});
    else if(rows.length===1&&lesson.tabCount===0)attachments.push({id:act.id,title:act.title,page:null,file:'app.html',query:'?embed=1'});
    else attachments.push({id:act.id,title:act.title,page:null,file:'',query:''});
  }
  for(const link of lesson.links){
    if(!rows.some(x=>x.ordinal===link.ordinal))warnings.push('网页第 '+link.page+' 页指向学习单没有的活动 '+link.ordinal+'，未自动绑定。');
  }
  if(rows.length>1&&lesson.tabCount===0)warnings.push('没有可验证的分页标记，未猜测活动对应。请在老师预览中选择对应活动。');
  const result=activities.map((a,i)=>({...a,iframeFile:attachments[i].file,iframeQuery:attachments[i].query}));
  return {activities:result,attachments,warnings};
}
module.exports={inspectLessonHtml,planLessonBinding};
