'use strict';
const fs=require('node:fs'),assert=require('node:assert/strict'),http=require('node:http'),path=require('node:path'),os=require('node:os');
const src=process.env.L16_SOURCE;
const required=['语音合成_学习单_参考答案_v06.docx','语音合成_学生网页_v06_平台适配版.html'];
if(!src||!required.every(name=>fs.existsSync(path.join(src,name)))){
 console.log('SKIP: set L16_SOURCE with v06 fixtures to run radio v06 test');
 process.exit(0);
}
const root=path.join(__dirname,'..'),store=fs.mkdtempSync(path.join(os.tmpdir(),'radio06-'));
const browserTest=!!process.env.RADIO_UI;
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
let cookie='',api,server,browser,issues=[],bad=false,n=0;
const ai=http.createServer((req,res)=>{
 let text='';req.on('data',c=>text+=c);req.on('end',()=>{
 try{
 const prompt=JSON.parse(text).messages[0].content;
 const data=JSON.parse(prompt.split('\n')[1]);
 assert(data.items.every(q=>q.kind==='short_text'&&q.ref));
 n++;
 const replies=data.items.map(q=>({itemId:q.id,quote:bad===true?'捏造的内容':q.answer,verdict:bad==='one'&&q.id==='item_4_3'?'unclear':q.answer.includes('跑题')?'wrong':'correct',comment:'按题意比较'}));
 res.writeHead(200,{'Content-Type':'application/json'});
 res.end(JSON.stringify({choices:[{message:{content:JSON.stringify(replies)}}]}));
 }catch(e){issues.push(e.message);res.writeHead(500);res.end()}
 })
});
async function request(url,body,token,method){
 const form=body instanceof FormData;
 let r=await fetch(api+'/api/'+url,{method:method||(body?'POST':'GET'),headers:{...(token?{'X-Classroom-Token':token}:{Cookie:cookie}),...(!form?{'Content-Type':'application/json'}:{})},body:form?body:JSON.stringify(body)});
 if(url==='teacher/login')cookie=r.headers.get('set-cookie')?.split(';')[0];
 const out=await r.json();assert(r.ok&&out.success,url+': '+out.message);return out.data;
}
const listen=s=>new Promise(resolve=>s.listen(0,'127.0.0.1',()=>resolve(s.address().port)));
(async()=>{
 const m=await listen(ai),tmp=http.createServer(),port=await listen(tmp);await new Promise(r=>tmp.close(r));api='http://127.0.0.1:'+port;
 server=require('child_process').spawn(process.execPath,['server/index.js'],{cwd:root,env:{...process.env,HOST:'127.0.0.1',PORT:String(port),STORAGE_DIR:store,PET_SERVER_URL:'http://127.0.0.1:1'},windowsHide:true,stdio:'ignore'});
 for(let t=0;t<80;t++){if((await fetch(api+'/api/info').catch(()=>null))?.ok)break;await sleep(125)}
 await request('teacher/login',{password:process.env.TEACHER_TEST_PASSWORD||'888888'});
 await request('check-settings',{checkConfig:{enabled:true,aiEnabled:true,autoUnlockPet:false,evidenceGrading:false,aiChannels:[{id:'lab',name:'lab',model:'lab',enabled:true,apiKeys:['mock-local'],provider:'openai_compatible',endpoint:'http://127.0.0.1:'+m+'/v1',priority:1}]}},null,'PUT');
 let form=new FormData();
 for(let [k,name] of [['docx','语音合成_学习单_参考答案_v06.docx'],['html','语音合成_学生网页_v06_平台适配版.html']])form.append(k,new Blob([fs.readFileSync(path.join(src,name))]),name);
 const tpl=await request('classroom/templates/from-files',form),acts=tpl.config.activities;
 assert.deepEqual(acts.map(a=>a.items.length),[2,3,2,3]);
 let className='七年级4班',batch=await request('classroom/batches',{className,templateId:tpl.id,templateVersion:tpl.version});
 const url='classroom/batches/'+batch.id;
 const snapshot=async()=>(await request(url+'/snapshot')).stageAttainment;
 let tokens=[];
 const send=(t,a,q,answer,v=0)=>request('classroom/answers',{activityId:a.id,itemId:q.id,answer,baseVersion:v},t);
 for(let no of [1,2,3,4]){
  const j=await request('classroom/join',{batchId:batch.id,className,studentNo:no,deviceId:'radio'+no});
  assert(!JSON.stringify(j.template).includes('correctValue'));let t=tokens[no]=j.token;
  for(let [i,a] of acts.entries()){
   if(i)await request('classroom/attempt/unlock-next',{step:i+1},t);
   for(let q of a.items){
    if(no===4&&i===3)continue;
    let answer=q.type==='table'?{cells:Object.fromEntries([no===2?'ABA':'CBA','ACA','BAA'].flatMap((s,j)=>[...s].map((v,k)=>[j+'_'+(k+1),v])))}:
    {value:q.type==='single_choice'?(q.correctValue?(no===2&&i===0?(q.correctValue==='A'?'B':'A'):q.correctValue):no===1?'A':'C'):(i===1?'一比三快，声音更尖':'时间后多停顿，更容易听清两点五十分')};
    if(no===4&&i===2&&answer.cells)delete answer.cells['2_2'];
    await send(t,a,q,answer)
   }
  }
 }
 await sleep(650);
 let rows=await snapshot();
 console.log('before submit',rows.map(r=>[r.rate,r.judged,r.completedCount,r.aiJudgedCount]));
 assert.equal(rows[0].rate,75);assert.equal(rows[1].aiJudgedCount,4);assert.equal(rows[2].rate,67);assert.equal(rows[2].counts.incomplete,1);
 assert.equal(rows[3].counts.review,3);
 await send(tokens[3],acts[1],acts[1].items[2],{value:'跑题的说法'},1);
 assert.equal((await snapshot())[1].counts.review,1);
 for(let no of [1,2,3])await request('classroom/submit',{},tokens[no]);
 rows=await snapshot();console.log('after submit',rows.map(r=>[r.rate,r.counts.retry,r.counts.review]));
 assert.deepEqual(rows.map(x=>x.rate),[75,75,67,100]);
 const detail=no=>request(url+'/students/'+no);
 let one=await detail(1);assert.equal(one.student.checkScore,100);
 assert.equal(one.answers.filter(a=>a.aiReview?.verdict==='ungraded').length,2);
 assert.equal((await detail(2)).answers.find(a=>a.itemType==='table').aiReview.verdict,'partial');
 let rev=rows[1].reviewers.find(r=>r.studentNo===3);
 const manual=verdict=>request(url+'/stage-review',{activityId:acts[1].id,studentNo:3,revision:rev.revision,verdict});
 await manual('met');assert.equal((await snapshot())[1].rate,100);
 await manual('reset');assert.equal((await snapshot())[1].rate,75);
 if(browserTest){
  browser=await require('playwright').chromium.launch({channel:'msedge',headless:true});
  const c=await browser.newContext({viewport:{width:1366,height:768}});
  await c.addCookies([{url:api,name:cookie.split('=')[0],value:cookie.split('=').slice(1).join('=')}]);
  const p=await c.newPage();p.on('pageerror',e=>issues.push(e.message));p.setDefaultTimeout(5000);
  await p.goto(api+'/teacher');await p.locator('button[data-tab=classroom]').click();
  await p.locator('.cr-attain-table').waitFor();
  await p.locator('.cr-attain-table').screenshot({path:'standard.png'});
  await p.click('#btnCrBoardFullscreen');
  const board=p.locator('.cr-board-fullscreen');await board.locator('.cr-attain-table').waitFor();
  assert.equal(await board.locator('.cr-attain-row').count(),4);
  assert((await board.innerText()).includes('67%'));
  await board.locator('.cr-attain-table').screenshot({path:'fullscreen.png'});
  await board.locator('[data-cr-attainment="attain_2_retry"]').click();
  await board.locator('[data-cr-attainment="attain_2_retry"][aria-pressed=true]').waitFor();
  await board.locator('[data-cr-attain-expand=act_3]').click();assert((await board.innerText()).includes('易错'));
 }
 bad='one';await request(url+'/students/1/recheck',{});
 let unsure=await snapshot();assert.equal(unsure[3].counts.review,1);assert.equal(unsure[1].rate,75);
 bad=true;const recheck=await request(url+'/students/1/recheck',{});
 assert.equal((await detail(1)).student.checkStatus,'pending');assert.equal((await snapshot())[0].rate,75);
 assert.deepEqual(issues,[]);console.log('PASS v06, AI mock calls',n)
})().catch(e=>{console.error(e);process.exitCode=1}).finally(async()=>{if(browser)await browser.close();if(server)server.kill();ai.close()})



