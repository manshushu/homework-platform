
const fs = require("node:fs"), vm = require("node:vm"), assert = require("node:assert/strict");
const src = fs.readFileSync("public/js/worksheet.js","utf8");
const html = fs.readFileSync("public/worksheet.html","utf8");
assert.match(html,/id="wsSubmitFeedback" role="status"/);
assert.match(html,/id="wsNextFeedback" role="status"/);
assert.ok(!src.includes("还有答案未同步"));
const attempt={status:"submitted",submittedAt:"2026-12-16 15:43:12",submittedSnapshot:{items:[{itemId:"q1",answer:{value:"原答案"},version:1}]}};
const ok=(data)=>({status:200,json:async()=>({success:true,data})});
const err=(code,data)=>({status:409,json:async()=>({success:false,code,data})});
function boot(handler){
 const els={}, calls=[];
 const context={AbortSignal, setTimeout,clearTimeout,setInterval(){},window:{addEventListener(){}},document:{addEventListener(){},querySelectorAll(){return[]},getElementById(id){return els[id]??={style:{}};}},alert(){throw new Error("no modal expected");},fetch:async (url,opts)=>{
  const key=url.split("/").at(-1); const body=opts.body?JSON.parse(opts.body):{};
  calls.push({key,body}); return handler(key,body,calls);
 }};
 vm.createContext(context);
 vm.runInContext(src.replace(/\}\)\(\);\s*$/, "globalThis.api={state,failed,saveItemAnswer,submitWorksheet};})();"),context);
 const api=context.api;
 Object.assign(api.state,{token:"test-token", batch:{status:"active"},template:{config:{activities:[]}},attempt:{status:"in_progress"}});
 return {...api,els,calls};
}
(async()=>{
 for(const key of ["正常交卷","保存失败自动补传","已交但旧页面再保存","交卷回执丢失","网络一直断","同一答案已存","另一页有新答案"]){
  const x=boot((route, body, calls)=>{
   if(route==="answers"){
    const n=calls.filter(v=>v.key==="answers").length;
    if((key==="保存失败自动补传"&&n===1)||key==="网络一直断") throw new Error("offline");
    if(key==="已交但旧页面再保存") return err("ALREADY_SUBMITTED");
    if(key==="同一答案已存"||key==="另一页有新答案") return err("VERSION_CONFLICT",{latestAnswer:{itemId:"q1",version:2,answer:{value:key==="同一答案已存"?"原答案":"另一页"}}});
    return ok({answer:{itemId:"q1",answer:body.answer,version:1}});
   }
   if(route==="submit"){
    if(key==="交卷回执丢失") throw new Error("lost receipt");
    return ok({attempt});
   }
   if(route==="state") return ok({attempt:key.includes("已交但")||key==="交卷回执丢失"?attempt:{status:"in_progress"}});
   throw new Error("unexpected " + route);
  });
  await x.saveItemAnswer("a1","q1",{value:"原答案"});
  await x.submitWorksheet();
  const updates=x.calls.filter(v=>v.key==="answers");
  const posts=x.calls.filter(v=>v.key==="submit");
  if(key==="保存失败自动补传") {
   assert.equal(updates.length,2); assert.deepEqual(updates[0].body.answer,updates[1].body.answer);
  }
  if(key==="网络一直断"||key==="另一页有新答案"){
   assert.equal(posts.length,0);
   assert.equal(x.failed.get("q1").answerObj.value,"原答案");
   assert.equal(x.els.btnSubmitWorksheet.disabled,false);
   assert.match(x.els.wsSubmitFeedback.textContent,key==="网络一直断"?/请别关页面/:/另一个页面/);
  } else {
   assert.equal(x.state.attempt.status,"submitted");
   assert.match(x.els.wsSubmitFeedback.textContent,/已交卷/);
   assert.equal(x.els.btnSubmitWorksheet.disabled,true);
   assert.equal(posts.length,key==="已交但旧页面再保存"?0:1);
  }
  console.log("PASS",key);
 }
})().catch(e=>{console.error(e);process.exitCode=1;});

