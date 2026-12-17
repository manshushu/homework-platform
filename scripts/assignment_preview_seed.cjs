'use strict';
const path=require('node:path');
const root=path.resolve(__dirname,'..','storage_exp');
const storage=path.resolve(process.env.STORAGE_DIR||'.');
if(process.env.HOMEWORK_PREVIEW!=='1'||!storage.startsWith(root+path.sep)||path.basename(storage)!=='assignment_preview_20261216'){throw Error('Only the assignment preview database may be initialized');}
const db=require('../server/db');
const auth=require('../server/utils/auth');
if(db.getSetting('assignment_preview_seeded')==='1')return;
for(const [c,n,lesson,prompt] of [
 ['六年级试用班',45,'A13-飞天小猫','功能：按键改变造型，碰撞后气球有反馈。'],
 ['七年级试用班',45,'七年级｜第14课 探秘语义分析分词算法','区分不同切分方向，记录实际分词结果。'],
 ['八年级试用班',45,'八年级｜第13课 门铃通知即时到','按铃触发、网络转发与室内反馈。']
]){
 if(!db.getClassByName(c))db.addClass(c,n);
 if(!db.getLessonPresets().some(p=>p.name===lesson))db.saveLessonPreset({name:lesson,prompt});
}
const pin=process.env.HOMEWORK_PREVIEW_PIN||'431726';
auth.ensurePasswordInitialized();
auth.updateTeacherPassword(pin);
db.setHomeworkCheckConfig({enabled:false,aiEnabled:false,sendPetEntryOnPass:false,autoUnlockPet:false});
db.setSetting('assignment_preview_seeded','1');
