'use strict';
const path=require('node:path');
const fs=require('node:fs');
const {DatabaseSync}=require('node:sqlite');
let conn;
function db(){
  if(conn)return conn;
  const root=path.resolve(process.env.STORAGE_DIR||path.join(__dirname,'../../storage'));
  fs.mkdirSync(root,{recursive:true});
  conn=new DatabaseSync(path.join(root,'ai_usage.sqlite'));
  conn.exec("PRAGMA busy_timeout=3000; PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS usage (id INTEGER PRIMARY KEY, ts TEXT NOT NULL, day TEXT NOT NULL, channel_id TEXT, channel TEXT, provider TEXT, model TEXT, purpose TEXT, outcome TEXT, input INTEGER, output INTEGER, total INTEGER, latency_ms INTEGER); CREATE INDEX IF NOT EXISTS idx_usage_day ON usage(day,channel_id);");
  return conn;
}
function num(x){return typeof x==='number'&&Number.isSafeInteger(x)&&x>=0?x:null;}
function extractUsage(j,provider){
  const x=provider==='gemini'?j?.usageMetadata:j?.usage;
  const input=num(provider==='gemini'?x?.promptTokenCount:x?.prompt_tokens);
  let output=num(provider==='gemini'?x?.candidatesTokenCount:x?.completion_tokens);
  const thoughts=num(x?.thoughtsTokenCount);
  if(provider==='gemini'&&thoughts!==null&&output!==null)output+=thoughts;
  const total=num(provider==='gemini'?x?.totalTokenCount:x?.total_tokens)??(input!==null&&output!==null?input+output:null);
  return {input,output,total};
}
function record(slot,purpose,outcome,response,latency){
  try{
    const now=new Date();
    const day=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'}).format(now);
    const u=extractUsage(response,slot.provider);
    db().prepare('INSERT INTO usage(ts,day,channel_id,channel,provider,model,purpose,outcome,input,output,total,latency_ms) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)').run(now.toISOString(),day,slot.channelId||'',slot.channelName||'',slot.provider||'',slot.model||'',purpose,outcome,u.input,u.output,u.total,latency);
  }catch(e){console.warn('[AI Usage] Could not record usage:',e.code||e.name);}
}
function summary(days=7){
  const n=Math.max(1,Math.min(90,Math.trunc(Number(days)||7)));
  const today=new Date(Date.now()+8*3600000).toISOString().slice(0,10);
  return db().prepare("SELECT day, channel_id, max(channel) channel, provider, model, purpose, count(*) calls, sum(outcome!='ok') failures, count(total) measured, sum(input) input, sum(output) output, sum(total) total FROM usage WHERE day >= date(?,?) GROUP BY day,channel_id,provider,model,purpose ORDER BY day DESC, channel, model").all(today,'-'+(n-1)+' days');
}
module.exports={record,summary,extractUsage};
