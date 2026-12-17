'use strict';
const assert=require('node:assert/strict'),fs=require('fs'),path=require('path');
const {parseDocxWorksheet}=require('../server/utils/docxWorksheetParser');
const {inspectLessonHtml,planLessonBinding}=require('../server/utils/worksheetHtmlBinding');
const tabs=(rows)=>rows.map(([id])=>'<button data-tab="'+id+'">tab</button>').join('');
const html=(rows)=>tabs(rows)+rows.map(([id,marker])=>'<section id="'+id+'">'+marker+'</section>').join('');
const acts=[1,2,3,4].map((i)=>({id:'act_'+i,title:'活动 '+i+': test',items:[{id:'x'+i,type:'single_choice',correctValue:'B'}]}));
const h=html([['p1','对应学习单 活动二'],['p2','对应学习单 任务三'],['p3','对应学习单 活动四']]);
const out=planLessonBinding(acts,h);
assert.deepEqual(out.activities.map(a=>a.iframeQuery),['','?activity=1&embed=1','?activity=2&embed=1','?activity=3&embed=1']);
assert.deepEqual(out.warnings,[]);
assert.deepEqual(out.activities.map(a=>a.items[0].correctValue),['B','B','B','B']);
const wrong=planLessonBinding(acts,html([['p1','对应学习单 活动二'],['p2','对应学习单 活动二'],['p3','完全没定义']]));
assert.deepEqual(wrong.activities.map(a=>a.iframeFile),['','','','']);assert.equal(wrong.warnings.length,2);
let noMatch=planLessonBinding(acts,html([['p1','对应学习单 活动六']]));
assert.equal(noMatch.warnings.length,1);assert.equal(noMatch.activities.filter(a=>a.iframeFile).length,0);
const old=[{...acts[0],iframeFile:'act_act_1.html',iframeQuery:'?embed=1'}];
assert.equal(planLessonBinding(acts,h,old).activities[0].iframeFile,'act_act_1.html');
assert.equal(planLessonBinding([acts[0]],'<p>单页</p>').activities[0].iframeQuery,'?embed=1');
if(process.env.L16_SOURCE){
 for(const v of ['v01','v02']){
  const root=process.env.L16_SOURCE;
  const word=fs.readFileSync(path.join(root,'语音合成_学习单_'+v+'.docx'));
  const page=fs.readFileSync(path.join(root,'语音合成_学生网页_'+v+'.html'),'utf8');
  const parsed=parseDocxWorksheet(word,{id:'test_'+v,hasHtml:false});
  const result=planLessonBinding(parsed.activities,page);
  assert.deepEqual(result.activities.map(a=>a.iframeQuery),['','?activity=1&embed=1','?activity=2&embed=1','?activity=3&embed=1']);
  assert.equal(result.warnings.length,0);
  assert.deepEqual(inspectLessonHtml(page).links.map(x=>x.target),['t1','t2','t3']);
 }
}
console.log('PASS L16 Word+HTML v01/v02 when present; skip non-interactive; reject ambiguous/out-of-range; retain answer IDs');
