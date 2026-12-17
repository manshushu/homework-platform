'use strict';
// Import only supplemental lesson presets. Never overwrite teacher edits or student records.
const fs = require('node:fs'), path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const sourceBasis = require('../server/utils/gradingCourseBasis');
const Zip = require('adm-zip');
const root = process.argv[2];
const dbFile = process.argv[3];
if (!root || !dbFile || !fs.existsSync(dbFile)) throw Error('用法：node scripts/import_grading_catalog.js <备课目录> <已有数据库的隔离副本>');
if (!path.resolve(dbFile).split(path.sep).some(s => s.toLowerCase() === 'storage_exp')) throw Error('只可导入 storage_exp 下的实验数据库');
const manifest = [
 [7,1,'走近机器之眼'],[7,2,'解码机器之眼'],[7,3,'训练机器之眼'],[7,4,'善用机器之眼'],[7,7,'训练模型与评价'],[7,10,'模型训练参数'],[7,11,'生活中的智能语音技术'],
 [7,12,'计算机听到的声音','声音数字化_学习单_教师参考答案_v06.docx'],[7,13,'基于梅尔频谱的语音识别','梅尔频谱_学习单_教师参考答案_v04.docx'],[7,14,'探秘语义分析分词算法','分词算法_学习单_教师参考答案_v02.docx'],[7,15,'探秘语义分析技术','语义分析_学习单_教师参考答案_v03.docx'],[7,16,'探秘语音合成技术','语音合成_学习单_教师参考答案_v07.docx'],
 [8,1,'找准校园气象需求'],[8,2,'理清气象传感原理'],[8,3,'测量可靠环境数据'],[8,4,'探索物联数据价值'],[8,6,'数据传输方式多'],[8,7,'电子标签我揭秘'],[8,8,'巧用蓝牙做工具'],[8,9,'互联协议仍沿用'],[8,10,'物物互通有新径'],[8,11,'物联功能细分解'],
 [8,12,'刷卡开锁易实现','第12课_刷卡开锁易实现_教学设计_v02.docx'],[8,13,'门铃通知即时到','第13课_门铃通知即时到_学习单_参考答案_v02.docx'],[8,14,'远程控制更便捷','第14课_远程控制更便捷_学习单_参考答案_v01.docx']
];
const readLines = file => new Zip(file).readAsText('word/document.xml').split(/<\/w:p>/)
  .map(s=>[...s.matchAll(/<w:t(?:\s[^>]*)?>([^<]*)<\/w:t>/g)].map(m=>m[1]).join('').trim()).filter(Boolean);
const rules = '只评已上传的 Word 学习单。不把题干、预印选项、空白框或“请填写”当作学生证据。只认学生实际填写、勾选或作出的可见标记；若勾选样式读不到，记为待核对，不判错误。接受合理等义答案和如实记录的实验失败，不要求记录和参考现象完全一样。不能确认对应版本时待核对。';
const chosen = [];
for(const g of [7,8]){
  const folder = path.join(root,g===7?'01_七年级人工智能':'02_八年级物联网');
  for(const [grade,n,title,key] of manifest.filter(x=>x[0]===g)){
    const options=fs.readdirSync(folder,{recursive:true,withFileTypes:true}).filter(x=>x.isDirectory()&&x.name.replace(/^第0/,'第')==='第'+n+'课_'+title);
    if(options.length!==1) throw Error('备课目录匹配不唯一：'+grade+' / '+n+' / '+title);
    const base=path.join(options[0].parentPath,options[0].name);
    const name=(g===7?'七':'八')+'年级｜第'+n+'课 '+title;
    let prompt='';
    if(key){
      const paths=fs.readdirSync(base,{recursive:true,withFileTypes:true}).filter(x=>x.isFile()&&x.name===key);
      if(paths.length!==1) throw Error('找不到唯一教师依据：'+key);
      if(g===8&&n===12) {
        const source=readLines(path.join(paths[0].parentPath,paths[0].name)).join(' ');
        if(!source.includes('1-b，2-a，3-c') || !source.includes('防不住')) throw Error('教学设计与规则必须重新核对');
        prompt='必做：任务一对应 1-b、2-a、3-c。任务二能辨认合法卡绿灯放行、非法卡红灯拒绝、同卡 UID 相同且不同卡不同；若实际实验异常，按真实现象与解释判断。个人 UID 没有标准数值，不复述、不核对具体号码。任务三：仅比对明文 UID 不能防拷贝；双重验证、加密校验等均可作改进。';
      } else {
        const lines=readLines(path.join(paths[0].parentPath,paths[0].name));
        const start=lines.indexOf('教师用参考答案');
        if(g===7&&start<0) throw Error('没有教师答案区：'+key);
        const keys=lines.filter(v=>/^答案[:：]\s*[A-D]$/.test(v));
        prompt=[keys.length?'按原顺序的单选答案：'+keys.map(v=>v.at(-1)).join('、'):'', ...(start>=0?lines.slice(start+1):lines).filter(v=>!/^(课件|旧|课堂配套|授课衔接|配套|班级[:：])/.test(v))].filter(Boolean).join('\n');
        if(prompt.length < 50) throw Error('参考答案无法解析：'+key);
      }
      prompt=rules+'\n'+prompt;
    }
    if(!prompt && sourceBasis[g+':'+n]?.rubric) prompt=rules+'\n'+sourceBasis[g+':'+n].rubric;
    chosen.push({g,n,name,prompt});
  }
}
const cold=process.argv[4];
if(cold){
 const ext=[[7,5,'数据预处理（2）'],[7,6,'字符识别初体验'],[7,8,'设计手写字符应用程序'],[7,9,'手写字符应用程序开发'],[8,5,'物联功能趣体验'],...[[7,17,"合成声音体验"],[7,18,"设计聊天机器人"],[7,19,"制作聊天机器人"],[7,20,"项目分享"],[7,21,"系统工程设计"],[7,22,"人工智能产品方案设计"],[7,23,"制作智能伙伴"],[7,24,"智能助手测试优化"],[7,25,"汇报准备"],[7,26,"智能伙伴发布会"],[7,27,"探秘生成式人工智能"],[7,28,"运动会开幕式I"],[7,29,"运动会开幕式II"],[7,30,"运动会开幕式III"],[7,31,"运动会开幕式项目分享"],[8,15,"面容钥匙显智能"],[8,16,"模块功能先划分"],[8,17,"物联数据需采集"],[8,18,"数据分析与处理"],[8,19,"数据呈现可视化"],[8,20,"反馈控制有算法"],[8,21,"文物保护新手段"],[8,22,"健康生活新设备"],[8,23,"医疗设施新功能"],[8,24,"农业生产新模式"],[8,25,"学习探究新工具"],[8,26,"数字世界有身份"],[8,27,"安全事件与风险"],[8,28,"安全防范讲策略"],[8,29,"自主可控意义大"],[8,30,"系统安全需升级"]]];
 for(const [g,n,title] of ext){
  const folder=path.join(cold,g===7?'01_七年级人工智能/00_课程指南与区里资源/人工智能基础课初中（2026版）':'02_八年级物联网/00_备课参考');
  const primary=g===7?folder:path.join(folder,'02教案课件学习单');
  const pattern=g===7?new RegExp('^[1-4]\\.'+n+'(?!\\d).*学习单\\.docx$'):new RegExp('^'+n+'(?!\\d).*学习任务单\\.docx$');
  let refs=fs.readdirSync(primary,{recursive:true,withFileTypes:true}).filter(r=>r.isFile()&&pattern.test(r.name));
  if(!refs.length&&g===8){
    refs=fs.readdirSync(path.join(folder,'8年级信息科技','课件'),{withFileTypes:true}).filter(r=>r.isFile()&&r.name.endsWith('.pptx')).filter(r=>new Zip(path.join(r.parentPath,r.name)).readAsText('ppt/slides/slide1.xml').replace(/<[^>]+>/g,'').replace(/\s+/g,'').includes('第'+n+'课'+title));
    refs.sort((a,b)=>Number(b.name.startsWith('第'+n+'课'))-Number(a.name.startsWith('第'+n+'课')));
  }
  if(!refs.length)throw Error('找不到可核对的档案：'+g+' / '+n+' / '+title);
  const src=new Zip(path.join(refs[0].parentPath,refs[0].name));
  if(refs[0].name.endsWith('.docx')?!src.getEntry('word/document.xml'):!src.getEntry('ppt/presentation.xml'))throw Error('无效教学参考：'+title);
  chosen.push({g,n,name:(g===7?'七':'八')+'年级｜第'+n+'课 '+title,prompt:rules+'\n'+sourceBasis[g+':'+n].rubric});
 }
}
const db = new DatabaseSync(dbFile);
const check = db.prepare('select id,prompt from lesson_presets where name=?');
const fill = db.prepare("update lesson_presets set prompt=?,updated_at=datetime('now','localtime') where id=? and trim(coalesce(prompt,''))=''");
const ins = db.prepare("insert into lesson_presets(name,prompt,allowed_exts,min_file_size,reference_files,created_at,updated_at) values(?,?,?,100,'[]',datetime('now','localtime'),datetime('now','localtime'))");
db.exec('BEGIN IMMEDIATE');
try {
 let added=0,filled=0;
 for(const c of chosen){const x=check.get(c.name);if(!x){ins.run(c.name,c.prompt,'');added++;}else if(c.prompt&&!String(x.prompt||'').trim())filled+=Number(fill.run(c.prompt,x.id).changes);}
 db.exec('COMMIT');console.log(JSON.stringify({added,filled,catalog:chosen.length, ready:chosen.filter(c=>c.prompt).length, pending:chosen.filter(c=>!c.prompt).length}));
} catch(e) {db.exec('ROLLBACK');throw e;} finally {db.close();}
