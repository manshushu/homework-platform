'use strict';
const fs=require('fs'), p=require('path'), vm=require('vm'), assert=require('node:assert/strict');
const ui=fs.readFileSync(p.join(__dirname,'../public/js/teacher.js'),'utf8');
const page=fs.readFileSync(p.join(__dirname,'../public/teacher.html'),'utf8');
const api=fs.readFileSync(p.join(__dirname,'../server/routes/api.js'),'utf8');
const s=ui.slice(ui.indexOf('function buildDeviceStats('),ui.indexOf('function populateDeviceFilterOptions('));
const ctx=vm.createContext({});vm.runInContext(s,ctx);
const rows=[
 {device_id:'one',class_name:'六年级3班',student_no:2,ip_address:'192.0.2.1'},
 {device_id:'one',class_name:'六年级3班',student_no:2,ip_address:'192.0.2.2'},
 {device_id:'two',class_name:'六年级5班',student_no:2,ip_address:'192.0.2.1'},
 {device_id:'two',class_name:'六年级3班',student_no:2,ip_address:'192.0.2.1'},
 {device_id:'',class_name:'六年级3班',student_no:3,ip_address:'192.0.2.1'}
];
const out=ctx.buildDeviceStats(rows);
assert.equal(out.noDeviceCount,1);
assert.equal(out.map.get('one').submissionCount,2);
assert.equal(out.map.get('one').studentCount,1);
assert.equal(out.map.get('two').studentCount,2);
assert.equal(out.map.size,2);
assert(!/雷同|同机代交|防抄袭/.test(ui+page));assert(!/computeFileSha256|checkSubmissionAntiCopy|shouldHoldPet/.test(api));
console.log('PASS neutral records, distinct students across classes, same IP not combined, same device repeated files counted, no similarity checks');

