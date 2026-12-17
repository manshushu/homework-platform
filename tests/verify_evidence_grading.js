'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
process.env.STORAGE_DIR=fs.mkdtempSync(path.join(os.tmpdir(),'hw-evidence-grade-'));
const grader=require('../server/utils/homeworkChecker');
const usage=require('../server/utils/aiUsage');
const temp=process.env.STORAGE_DIR;
const config={aiEnabled:true,evidenceGrading:true,lessonPrompt:'Build a button that sends a message and a receiver that rings.',aiChannels:[
 {id:'a',name:'A',provider:'openai_compatible',endpoint:'https://a.invalid/v1',apiKeys:'mock',model:'a',priority:1},
 {id:'b',name:'B',provider:'gemini',endpoint:'https://b.invalid/v1',apiKeys:'mock',model:'b',priority:2}
]};
const q=(id,type,key)=>({id,type,correctValue:key,label:'What information arrives at the receiver?'});
const template=(...items)=>({title:'Doorbell',config:{coreQuestion:'How can I ring a remote bell?',activities:[{items}]}});
const a=(itemId,value)=>({itemId,answer:{value}});
const open=q('open','short_text','the receiver reads a message and plays a sound');
const choice=q('choice','single_choice','A');
let responses=[], calls=[];
function queue(...items){responses=items;calls=[];grader.resetAiPoolState();}
global.fetch=async (url,opts)=>{
  const k=String(url).includes('a.invalid')?'A':'B';
  calls.push(k);
  const item=responses.shift();
  if(item===undefined)throw Error('unexpected mock call');
  if(item===429)return {ok:false,status:429,text:async()=>JSON.stringify({error:{message:'mock capacity'}})};
  const raw=JSON.stringify(item);
  const j=k==='A'?{choices:[{message:{content:raw}}],usage:{prompt_tokens:100,completion_tokens:20,total_tokens:120}}
    :{candidates:[{content:{parts:[{text:raw}]}}],usageMetadata:{promptTokenCount:70,candidatesTokenCount:12,thoughtsTokenCount:8,totalTokenCount:90}};
  return {ok:true,text:async()=>JSON.stringify(j)};
};
const assess=(t,answers,overrides={})=>grader.checkClassroomAttempt({template:t,answers,config:{...config,...overrides}});
const j=(verdict,quote,id='open')=>({itemReviews:[{itemId:id,verdict,quote,comment:'A specific point about the response.'}]});
(async()=>{
  queue();
  let v=await assess(template(choice),[a('choice','ａ')]);
  assert.equal(v.status,'excellent');assert.equal(calls.length,0);
  v=await assess(template(q('choice','single_choice','')),[a('choice','A')]);
  assert.equal(v.status,'pending');assert.equal(v.detail.itemReviews[0].verdict,'ungraded');assert.equal(calls.length,0);
  const table={id:'table',type:'table',label:'Data',rows:[[{type:'input',correctValue:'A'},{type:'input',correctValue:'B'}]]};
  v=await assess(template(table),[{itemId:'table',answer:{cells:{'0_0':'A','0_1':'W'}}}]);
  assert.equal(v.score,50);assert.equal(calls.length,0);
  const alternate='Receiver interprets the MQTT message and rings its speaker.';
  queue(j('correct','rings its speaker'));
  v=await assess(template(choice,open),[a('choice','A'),a('open',alternate)]);
  assert.equal(v.status,'excellent');assert.deepEqual(calls,['A']);assert.equal(v.detail.itemReviews[0].verdict,'correct');
  const irrelevant='This assignment is about cooking pasta.';
  queue(j('wrong','cooking pasta'),j('wrong','cooking pasta'));
  v=await assess(template(open),[a('open',irrelevant)]);
  assert.equal(v.status,'needs_revision');assert.deepEqual(calls,['A','B']);assert.equal(v.detail.reviewMode,'confirmed');
  queue(j('wrong','rings its speaker'),j('correct','rings its speaker'));
  v=await assess(template(open),[a('open',alternate)]);
  assert.equal(v.status,'pending');assert.equal(v.detail.reviewReason,'models_disagree');
  queue({},j('correct','rings its speaker'));
  v=await assess(template(open),[a('open',alternate)]);
  assert.equal(v.status,'excellent');assert.equal(v.detail.reviewMode,'fallback');
  queue(j('correct','not in submission'),{});
  v=await assess(template(open),[a('open',alternate)]);
  assert.equal(v.status,'pending');
  queue(j('wrong','cooking pasta'));
  v=await assess(template(open),[a('open',irrelevant)],{aiChannels:[config.aiChannels[0]]});
  assert.equal(v.status,'pending');assert.deepEqual(calls,['A']);
  queue(429,j('correct','rings its speaker'));
  v=await assess(template(open),[a('open',alternate)]);
  assert.equal(v.status,'excellent');assert.deepEqual(calls,['A','B']);
  const f=path.join(temp,'project.txt');
  const text='when button is pressed publish an event; when receiver reads event ring the speaker;\n// alternative implementation of the project; keep the routine concise.\n';
  fs.writeFileSync(f,text);
  queue({score:92,feedback:'Uses a message and rings the bell',fault:'none',checks:[{id:'core',verdict:'met',quote:'publish an event'}]});
  v=await grader.checkSubmission({filePath:f,originalName:'project.txt',config});
  assert.equal(v.status,'excellent');assert.deepEqual(calls,['A']);
  queue({score:25,feedback:'No receiver',fault:'missing_core',checks:[{id:'core',verdict:'unmet',quote:''}]},
        {score:40,feedback:'Missing the receiver handler',fault:'missing_core',checks:[{id:'core',verdict:'unmet',quote:''}]});
  v=await grader.checkSubmission({filePath:f,originalName:'project.txt',config});
  assert.equal(v.status,'needs_revision');assert.deepEqual(calls,['A','B']);
  queue();
  v=await grader.checkSubmission({filePath:f,originalName:'project.txt',config:{...config,lessonPrompt:''}});
  assert.equal(v.status,'pending');assert.deepEqual(calls,[]);
  const rows=usage.summary(7);
  assert(rows.some(r=>r.channel==='A'&&r.failures===1&&r.calls-r.measured===1));
  assert(rows.some(r=>r.channel==='B'&&r.input===70*r.measured&&r.output===20*r.measured&&r.total===90*r.measured));
  assert.deepEqual(usage.extractUsage({},'gemini'),{input:null,output:null,total:null});
  assert.deepEqual(usage.extractUsage({usage:{prompt_tokens:2,completion_tokens:3}},'openai_compatible'),{input:2,output:3,total:5});
  assert.equal(rows.reduce((n,r)=>n+r.calls,0),15);
  console.log(JSON.stringify({checks:14,usageRows:rows.length,dbPath:temp,externalCalls:0,productionWrites:0}));
})().catch(e=>{console.error(e);process.exitCode=1;});
