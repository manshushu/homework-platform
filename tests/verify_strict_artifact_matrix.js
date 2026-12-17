'use strict';
const a=require('node:assert/strict'),fs=require('node:fs'),os=require('node:os'),path=require('node:path'),Z=require('adm-zip');
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'grading-types-'));
process.env.STORAGE_DIR=dir;
const p=require('../server/utils/worksheetPolicy'), router=require('../server/utils/gradingCourseRouting'), grade=require('../server/utils/homeworkChecker');
const item={id:'item_2_3',type:'short_text',label:'你比较了哪两个片段？有什么差别？',correctValue:'以本次观察为准'};
a.equal(p.reference(item,{id:'someone_else',version:'1.0.0'}),'以本次观察为准');
a.match(p.reference(item,{id:'g7_l16_radio_v06',version:'1.0.0'}),/436/);
a.equal(p.reference(item,{id:'g7_l16_radio_v06',version:'2.0.0'}),'以本次观察为准');
const rubric={id:745,name:'七年级｜第1课 走近机器之眼',prompt:'文字标准：观察图像的对照记录\n【程序批改要求】\n程序标准：输入图像后输出类别'};
const onlyWord={...rubric,prompt:'文字标准：观察图像的对照记录'};
const c='七年级1班';const prog='走近机器之眼.py';
a.equal(router.resolve({kind:'code',previewText:'代码'},prog,c,[onlyWord]),null);
a.equal(router.resolve({kind:'code',previewText:'代码'},prog,c,[rubric])?.id,rubric.id);
a.equal(router.conflictsWithPinned({kind:'docx',paragraphs:['第1课 玩具船实验学习单']},rubric),true);
const doc=path.join(dir,'example.docx');const zip=new Z();
zip.addFile('word/document.xml',Buffer.from('<w:document><w:body><w:p><w:r><w:t>第1课 走近机器之眼</w:t></w:r></w:p><w:p><w:r><w:t>对照记录显示遮挡影响识别</w:t></w:r></w:p></w:body></w:document>'));zip.writeZip(doc);
const file=path.join(dir,'write.py');fs.writeFileSync(file,'img=read_sample()\nresult=classify(img)\nprint(result)\n');
const seen=[];
global.fetch=async(url,o)=>{
 const prompt=JSON.parse(o.body).messages[0].content;seen.push(prompt);
 const reply=prompt.includes('程序标准')?{criteria:[{id:1,status:'met',evidence:['L2'],detail:'输入交给分类处理'}]}:
 {score:90,feedback:'写了对照观察',fault:'none',checks:[{id:'core',verdict:'met',quote:'L2'}]};
 return {ok:true,text:async()=>JSON.stringify({choices:[{message:{content:JSON.stringify(reply)}}]})};
};
const config={aiEnabled:true,evidenceGrading:true,aiChannels:[{id:'t',name:'synthetic',provider:'openai_compatible',endpoint:'https://synthetic.invalid/v1',apiKeys:'fixture',model:'fixture'}]};
(async()=>{
 const w=await grade.checkSubmission({filePath:doc,originalName:'走近机器之眼.docx',className:c,allPresets:[rubric],autoMatchPreset:true,config});
 const g=await grade.checkSubmission({filePath:file,originalName:prog,className:c,allPresets:[rubric],autoMatchPreset:true,config});
 a.equal(w.status,'excellent');a.equal(g.status,'passed');a.equal(seen.length,2);
 a.match(seen[0],/文字标准/);a.doesNotMatch(seen[0],/程序标准/);a.match(seen[1],/程序标准/);a.doesNotMatch(seen[1],/文字标准/);
 console.log('PASS future Word and program rubrics for same course, manual title conflict, version-scoped online criteria');
})().catch(e=>{console.error(e);process.exitCode=1;});

