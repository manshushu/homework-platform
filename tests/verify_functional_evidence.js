'use strict';
const assert=require('node:assert/strict');
const { describeProject,packEvidence,readDecision }=require('../server/utils/functionalEvidence');
function p(connected){return {targets:[{blocks:{
 event:{opcode:'event_whenflagclicked',topLevel:true,next:connected?'send':null},
 send:{opcode:'event_broadcast',parent:connected?'event':null,next:null,fields:{BROADCAST_OPTION:['go','x']}},
 receiver:{opcode:'event_whenbroadcastreceived',topLevel:true,next:'condition',fields:{BROADCAST_OPTION:['go','x']}},
 condition:{opcode:'control_if_else',parent:'receiver',inputs:{CONDITION:[2,'equals'],SUBSTACK:[2,'bell'],SUBSTACK2:[2,'say']}},
 equals:{opcode:'operator_equals',parent:'condition',inputs:{OPERAND1:[1,[10,'1']],OPERAND2:[1,[10,'1']]}},
 bell:{opcode:'sound_play',parent:'condition',fields:{SOUND_MENU:['bell']}},
 say:{opcode:'looks_say',parent:'condition',inputs:{MESSAGE:[1,[10,'quiet']]}}}}]};}
const a=describeProject(p(true));const b=describeProject(p(false));
assert(a.lines.some(x=>x.includes('body')&&x.includes('sound_play')));
assert(a.lines.some(x=>x.includes('else')&&x.includes('looks_say')));
assert(a.lines.some(x=>x.includes('CONDITION:operator_equals')));
assert(b.lines.some(x=>x.includes('start event_broadcast')));
assert(!a.lines.some(x=>x.includes('start event_broadcast')));
assert(a.lines.some(x=>x.includes('BROADCAST_OPTION="go"')));
const word=packEvidence({kind:'docx',paragraphs:['Question'],tables:[[['Date',''],['today','Complete']]]});
assert(word.lines.some(x=>x.includes('[空格]')));
const rubric=['press the button'];
assert.equal(readDecision(JSON.stringify({criteria:[{id:1,status:'met',evidence:['P1'],detail:'evidence',fault:'none'}]}),word,rubric).status,'passed');
assert.throws(()=>readDecision(JSON.stringify({criteria:[{id:1,status:'met',evidence:['P99'],detail:'made up',fault:'none'}]}),word,rubric),/invalid_anchor/);
assert.equal(readDecision(JSON.stringify({criteria:[{id:1,status:'unknown',evidence:[],detail:'cannot see',fault:'none'}]}),word,rubric).status,'pending');
assert.throws(()=>readDecision(JSON.stringify({criteria:[{id:3,status:'met',evidence:['P1'],detail:'wrong criterion',fault:'none'}]}),word,rubric),/wrong_criterion_id/);
console.log('PASS event links, nested branches, message field, blank Word cells, missing/forged citation, unknown rubric result');
