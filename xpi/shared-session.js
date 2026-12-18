'use strict';
const {isProxy}=require('node:util').types;
const {createSharedScreen,createRequestSnapshotScreen}=require('./shared-screen.js');
const {createSharedIdentitySource}=require('./shared-snapshot-source.js');
const {smtp}=require('./shared-source.js');

function own(record,key){
 if(!record||typeof record!=='object'||isProxy(record))return undefined;
 return Object.getOwnPropertyDescriptor(record,key)?.value;
}

// Неверная замена закрывает весь набор, не оставляя прежние кнопки.
function mailboxes(entries){
 return buildMailboxes(entries,false);
}
function buildMailboxes(entries,request){
 if(isProxy(entries)||!Array.isArray(entries)||entries.length>100)return [];
 const boxes=[],labels=new Set(),readers=new Set();
 for(let i=0;i<entries.length;i++){
  const entry=own(entries,i),label=own(entry,'label'),binding=own(entry,'binding');
  const readerSmtp=own(binding,'readerSmtp'),gen=own(binding,'gen');
  const driver=own(entry,'catalogDriver'),readDriver=own(entry,'readDriver');
  if(typeof label!=='string'||!label||label.length>255||label.trim()!==label||/[\p{Cc}\p{Cf}\u2028\u2029]/u.test(label)||
     labels.has(label)||readers.has(readerSmtp)||!smtp(readerSmtp)||!Number.isSafeInteger(gen)||gen<0||
     !driver||typeof driver!=='object'||!readDriver||typeof readDriver!=='object')return [];
  // Workspace создаёт createSharedCatalogPages на каждую загрузку. Каталог
  // сверяет обе привязки и цели строк, но не даёт права на чтение.
  labels.add(label);readers.add(readerSmtp);
  // Проверяем явную привязку на пути render и перед каждым чтением.
  // История снимков остаётся у исходного драйвера, а не у обёртки.
  const methods=request&&[
   [driver,'binding'],[driver,'page'],
   [readDriver,'binding'],[readDriver,'identity'],[readDriver,'folder'],[readDriver,'calendarView']
  ].map(([target,key])=>[target,key,own(target,key)]);
  let revoked=false;
  function current(){
   if(revoked)return false;
   if(own(entries,i)!==entry||own(entry,'catalogDriver')!==driver||own(entry,'readDriver')!==readDriver||
      own(entry,'binding')!==binding||own(binding,'readerSmtp')!==readerSmtp||own(binding,'gen')!==gen||
      (request&&methods.some(([target,key,fn])=>own(target,key)!==fn)))revoked=true;
   return !revoked;
  }
  const source=request?readDriver:createSharedIdentitySource(readDriver);
  if(!request){
   const lookup=source.binding;
   source.binding=key=>{
    if(!current())return null;
    const handle=lookup(key);
    return current()?handle:null;
   };
  }
  boxes.push({label,readerSmtp,gen,driver,source,sessionCurrent:current});
 }
 return boxes;
}

function createSharedSession(root,entries){
 const screen=createSharedScreen(root,mailboxes(entries));
 return {render:screen.render,revoke:screen.revoke,rebind:next=>screen.rebind(mailboxes(next))};
}
function createRequestSnapshotSession(root,entries){
 const screen=createRequestSnapshotScreen(root,buildMailboxes(entries,true));
 return {render:screen.render,revoke:screen.revoke,rebind:next=>screen.rebind(buildMailboxes(next,true))};
}
module.exports={createSharedSession,createRequestSnapshotSession,mailboxes,buildMailboxes};
