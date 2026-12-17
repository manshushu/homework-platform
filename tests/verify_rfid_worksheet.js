const {rfidWorksheet}=require('../server/utils/keyedWordGrading'),a=require('node:assert/strict');
const t={paragraphs:['第12课《刷卡开锁易实现》学习单','同一张卡每次刷出的 UID（☑相同 □ 不同），不同卡片的 UID（□ 相同 ✓ 不同）。','这套只核对明文 UID 的门锁还能防住吗？ □ 能防住 ☑ 防不住'],tables:[[['工作环节','使用器材','对应任务'],['1','a','( b ) A'],['2','b','（a） B'],['3','c','(c) C']],[['刷哪张卡','实际看到的灯光','是否符合预期'],['合法卡','☑亮绿灯 □ 亮红灯','☑符合 □ 需检查'],['非法卡','□亮绿灯 √ 亮红灯','✓ 符合 □需检查']]]};
a.equal(rfidWorksheet(t)?.status,'passed');
const bad=structuredClone(t); bad.tables[1][2][1]='□亮绿灯 □亮红灯';a.equal(rfidWorksheet(bad),null);
const inconclusive=structuredClone(t);inconclusive.tables[1][2][1]='☑亮绿灯 □亮红灯';a.equal(rfidWorksheet(inconclusive),null);
inconclusive.tables[1][2][2]='□符合 √ 需检查';a.equal(rfidWorksheet(inconclusive)?.status,'passed');
const other=structuredClone(t);other.paragraphs[0]='第12课 声音数字化 学习单';a.equal(rfidWorksheet(other),null);
const no=structuredClone(t);no.paragraphs[2]='这套只核对明文 UID 的门锁还能防住吗？ √能防住 □防不住';a.equal(rfidWorksheet(no),null);
console.log('PASS clear checks only, respects real observed failure, does not guess blank or wrong-version records');

