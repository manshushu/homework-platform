'use strict';
const a=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const w=require('../server/utils/wordAnswerEvidence'),v=require('../server/utils/verifiedWordForms');
const root=process.env.GRADE_FIXTURE_LESSON_ROOT;
if(!root||!fs.existsSync(root)){console.log('SKIP: set GRADE_FIXTURE_LESSON_ROOT to run verified word forms test');process.exit(0);}
function file(n,inc){const folders=fs.readdirSync(root).filter(x=>x.startsWith(n));const folder=path.join(root,folders[0]);const name=fs.readdirSync(folder).find(x=>x.endsWith('v02.docx')&&x.includes(inc)&&(/\u53c2\u8003/.test(inc)||!/\u53c2\u8003/.test(x)));a(name);return path.join(folder,name);}
const d=w.openWord(file('第13课','学习单'));
const key=w.openWord(file('第13课','参考答案'));
a.equal(v.doorbell(d).status,'pending');
a.equal(v.doorbell(key),null);
const g=structuredClone(d);
g.paragraphs.find(p=>p.text.startsWith('小结')).text=g.paragraphs.find(p=>p.text.startsWith('小结')).text.replace('( )','(B)');
g.paragraphs.find(p=>p.text.startsWith('结论')).text=g.paragraphs.find(p=>p.text.startsWith('结论')).text.replace('( )','(A)');
for(let i=1;i<=3;i++){g.tables[0][i][1]='('+i+')';g.tables[1][i][2]='('+['b','c','a'][i-1]+')';}
a.equal(v.doorbell(g).status,'good');
const ex=structuredClone(g);
ex.paragraphs.find(p=>p.text.includes('发布本组执行回执')).text=ex.paragraphs.find(p=>p.text.includes('发布本组执行回执')).text.replace('( ________ )','(汇报主题)');
for(let i=1;i<4;i++)for(let j=1;j<=2;j++)ex.tables[3][i][j]=ex.tables[3][i][j].split(' / ')[0];
a.equal(v.doorbell(ex).status,'excellent');
const pass=structuredClone(g);pass.tables[0][1][1]='( )';pass.tables[0][2][1]='( )';a.equal(v.doorbell(pass).status,'passed');
const bad=structuredClone(g);
for(const x of bad.tables[0].slice(1))x[1]='(3)';
for(const [i,x] of bad.tables[1].slice(1).entries())x[2]='('+['a','b','c'][i]+')';
a.equal(v.doorbell(bad).status,'needs_revision');
const bus=w.openWord(file('第11课','学习单'));
a.equal(v.bus(bus).status,'pending');
const gbus=structuredClone(bus);
gbus.tables[0][0][1]=gbus.tables[0][0][1].replace(/[(]\s*[)](?=A[.])/, '(B)');
const qq=gbus.paragraphs.find(p=>p.text.includes('第 3 轮先发 800'));
qq.text=qq.text.replace(/\(\s*\)(?=A[.])/, '(B)');
gbus.tables[1][1][3]='GPS定位';gbus.tables[1][2][3]='MQTT传输';gbus.tables[1][3][3]='比较距离后显示';gbus.tables[2][2][4]='300小于500米，提示即将进站';
a.equal(v.bus(gbus).status,'good');
console.log('PASS teacher-source exact form, empty, correct, pass, wrong, excellent, and worksheet recognition');
