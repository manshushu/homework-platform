'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const page=fs.readFileSync(path.join(__dirname,'../public/teacher.html'),'utf8');
const script=fs.readFileSync(path.join(__dirname,'../public/js/teacher.js'),'utf8');
const sent=[], ids={}, events={};
for(const id of ['gradingCourseToggle','gradingCourseInline','gradingCourseGrade','gradingCourseSearch','gradingCourseSelect','gradingCourseReset','filterClassSelect']){
 ids[id]={value:'',hidden:true,options:[],replaceChildren(...opts){this.options=opts;},get selectedOptions(){return this.options.filter(x=>x.value===this.value)},setAttribute(k,v){this[k]=v},addEventListener(k,cb){events[id+':'+k]=cb}};
}
ids.filterClassSelect.value='八年级7班';
const cachedPresets=[{id:1,name:'A01-飞天小猫'},{id:2,name:'七年级｜第13课 语音识别',prompt:'key'},{id:3,name:'八年级｜第12课 刷卡开锁易实现',prompt:'key'},{id:4,name:'八年级｜第11课 物联功能细分解',prompt:''}];
const ctx={cachedPresets,Option:function(t,v){this.textContent=t;this.value=v;},document:{getElementById:id=>ids[id]},fetch:async(url,opts)=>{sent.push({url,opts})}};
vm.createContext(ctx);vm.runInContext(script.slice(script.indexOf('function gradingCourseMeta'),script.indexOf('function initBatchRecheckButton')),ctx);
(async()=>{
assert(!page.includes('gradingCourseDialog'));
ctx.initInlineGradingCourse();assert.equal(ids.gradingCourseInline.hidden,true);
await ctx.postFileGrade('/recheck',ctx.currentGradingPreset(),true);assert.deepEqual(JSON.parse(sent.at(-1).opts.body),{presetId:null,keepTeacherReview:true});
await events['gradingCourseToggle:click']();assert.equal(ids.gradingCourseInline.hidden,false);assert.equal(ids.gradingCourseGrade.value,'八');
assert.equal(ids.gradingCourseSelect.options[1].disabled,true);assert.equal(ids.gradingCourseSelect.options[2].value,'3');
ids.gradingCourseSearch.value='12';events['gradingCourseSearch:input']();assert.equal(ids.gradingCourseSelect.options.length,2);
ids.gradingCourseSelect.value='3';events['gradingCourseSelect:change']();assert.match(ids.gradingCourseToggle.textContent,/刷卡/);
await ctx.postFileGrade('/recheck',ctx.currentGradingPreset(),true);assert.deepEqual(JSON.parse(sent.at(-1).opts.body),{presetId:3,keepTeacherReview:true});
events['gradingCourseReset:click']();assert.equal(ctx.currentGradingPreset(),null);assert.equal(ids.gradingCourseInline.hidden,true);
console.log('PASS inline grading controls, default automatic, grade order, disabled drafts, manual override and reset');
})().catch(e=>{console.error(e);process.exitCode=1;});
