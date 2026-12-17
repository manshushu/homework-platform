'use strict';
const crypto=require('node:crypto');
const db=require('../db');
const key=item=>'material_permissions_v1:'+item.stored_name;
function get(item){
 const raw=db.getSetting(key(item));
 if(!raw)return {scope:'all',className:''};
 try{const p=JSON.parse(raw);return ['all','teacher','class'].includes(p.scope)?p:{scope:'teacher',className:''};}
 catch{return {scope:'teacher',className:''};}
}
function validate(b={},optional=false){
 let scope=String(b.scope || (optional?'all':''));
 if(!['all','teacher','class'].includes(scope))return null;
 const className=scope==='class'?String(b.className||'').trim():'';
 if(scope==='class'&&!db.getClasses().some(c=>c.name===className))return null;
 return {scope,className,...(scope==='class'?{token:crypto.randomBytes(24).toString('hex')}:{})};
}
function put(item,p){db.setSetting(key(item),JSON.stringify(p));}
function allow(req,p,teacher){
 if(teacher||p.scope==='all')return true;
 if(p.scope!=='class'||typeof p.token!=='string'||!p.token)return false;
 const supplied=req.query.access;
 return typeof supplied==='string'&&/^[a-f0-9]{48}$/.test(supplied)&&supplied.length===p.token.length&&crypto.timingSafeEqual(Buffer.from(supplied,'utf8'),Buffer.from(p.token,'utf8'));
}
function dto(item,p,teacher) {
 const row={id:item.id,title:item.title,original_name:item.original_name,file_size:item.file_size,created_at:item.created_at};
 if(teacher)row.permission={scope:p.scope,className:p.className,sharedPath:p.scope==='class'&&p.token?'/api/materials/download/'+item.id+'?access='+p.token:''};
 return row;
}
module.exports={get,validate,put,allow,dto};
