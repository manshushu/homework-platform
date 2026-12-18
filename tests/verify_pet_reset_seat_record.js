'use strict';
const vm=require('node:vm'),fs=require('node:fs'),assert=require('node:assert/strict'),path=require('node:path');
const dir=process.env.PET_SYSTEM_SRC||'';
if(!dir||!fs.existsSync(path.join(dir,'services/pwd-reset-queue.js'))){console.log('SKIP: set PET_SYSTEM_SRC to run external pet system reset-seat test');process.exit(0);}
const file=path.join(dir,'services/pwd-reset-queue.js');
const fake={id:42,username:'fixture',displayName:'模拟学生',passwordHash:'kept-old-hash',seatHistory:['fixture-seat']};
let active='A',resets=0;
const store={getConfig:()=>({className:active}),getStudentById:(id)=>id===42?fake:null,resetStudentPassword:()=>{resets++},evaluateSeatTrust:()=>({isTrusted:false,trustLevel:'mismatch',trustLabel:'换座'}),addLog(){}};
const ctx={module:{exports:null},require(s){return s==='./data-store'?store:require(s);}};
vm.runInNewContext(fs.readFileSync(file,'utf8'),ctx);
const q=ctx.module.exports;
assert(q.submitRequest(fake,{binding:'original-browser',ip:'class-ip-a',deviceId:'recorded-machine-a'}).ok);
assert(q.approveOne(fake.id).ok);assert.equal(resets,0);assert.equal(fake.passwordHash,'kept-old-hash');assert.deepEqual(fake.seatHistory,['fixture-seat']);
assert.equal(q.getStatusForStudent(fake,{binding:'another-browser'}).status,'none');
const ok=q.getStatusForStudent(fake,{binding:'original-browser'});
assert.equal(ok.status,'approved');assert(ok.resetToken);
assert(!q.consumeResetToken(fake,ok.resetToken,{binding:'another-browser'}).valid);
assert(q.consumeResetToken(fake,ok.resetToken,{binding:'original-browser',ip:'class-ip-b',deviceId:'recorded-machine-b'}).valid);
assert(!q.consumeResetToken(fake,ok.resetToken,{binding:'original-browser'}).valid);
assert.equal(resets,0);
q.submitRequest(fake,{binding:'original-browser'});q.approveOne(fake.id); active='B';
assert.equal(q.getStatusForStudent(fake,{binding:'original-browser'}).status,'none');
const ui=fs.readFileSync(path.join(dir,'public/teacher/js/teacher.js'),'utf8');
assert(!ui.includes('批准并更新机位'));assert(ui.includes('核对学生后批准，机位只作记录'));
console.log('PASS teacher approval leaves password untouched; changed seat metadata does not block same browser; wrong browser and replay blocked; class switch isolated');

