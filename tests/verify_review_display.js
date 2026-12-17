'use strict';
const vm=require('vm'),fs=require('fs'),p=require('path'),assert=require('node:assert/strict');
const j=fs.readFileSync(p.join(__dirname,'../public/js/teacher.js'),'utf8'),h=fs.readFileSync(p.join(__dirname,'../public/teacher.html'),'utf8');
const q=vm.createContext({}),start=j.indexOf('function gradingReviewSummary'),end=j.indexOf('async function openPreviewModal(',start);vm.runInContext(j.slice(start,end),q);
const r=q.gradingReviewSummary([{id:1,point:'气球破裂',status:'met'},{id:2,point:'绿旗复位',status:'met'}],[{id:1,point:'气球破裂',status:'unknown'},{id:2,point:'绿旗复位',status:'met'}]);
assert.equal(r.join(''), '气球破裂：初判已看到，复判没能确认');
assert.equal(q.gradingReviewSummary('[object Object]',[{id:1,status:'contradicted',detail:'颜色不符'}]).join(''),'颜色不符');
assert.equal(q.gradingReviewSummary([{id:1}],[{id:1}]).join(''),'');
assert(/teacher\.js\?v=[\w.-]+/.test(h));assert(!/高度雷同|防抄袭/.test(j+h));
console.log('PASS teacher review text, legacy data, missing fields, stale asset version');

