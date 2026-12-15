'use strict';
const {isProxy}=require('node:util').types;
const SharedEvidence=require('./shared-evidence.js');
const SharedRights=require('./shared-rights.js');

// Check only the containers that folder() will inspect by descriptor.
function child(value,key){
 if(!value||typeof value!=='object'||isProxy(value))return null;
 const d=Object.getOwnPropertyDescriptor(value,key);
 return d&&Object.hasOwn(d,'value')&&!isProxy(d.value)?d.value:null;
}
function safeRows(identityRows,folderRows){
 const rights=child(child(folderRows,0),'EffectiveRights');
 if(!child(identityRows,0)||!Array.isArray(rights)||rights.length>7)return false;
 for(let i=0;i<rights.length;i++)if(!Array.isArray(child(rights,i)))return false;
 return true;
}
function utc(value){
 if(typeof value!=='string'||!/^(?!0000)\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value))return false;
 const time=Date.parse(value);
 return Number.isFinite(time)&&new Date(time).toISOString()===value;
}
const entities={'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&apos;'};
const fields=['item:ParentFolderId','calendar:Start','calendar:End','calendar:IsCancelled','calendar:LegacyFreeBusyStatus']
 .map(name=>`<t:FieldURI FieldURI="${name}"/>`).join('');
function sharedFindItem(ownerSmtp,folderId,identityRows,folderRows,from,to){
 if(!utc(from)||!utc(to)||from>=to||Date.parse(to)-Date.parse(from)>31*86400000||
    !safeRows(identityRows,folderRows))return null;
 const proof=SharedEvidence.folder(identityRows,folderRows);
 if(!proof||proof.ownerSmtp!==ownerSmtp||proof.FolderId!==folderId||
    !SharedRights.canReadSharedCalendar(ownerSmtp,folderId,proof))return null;
 const id=folderId.replace(/[&<>"']/g,c=>entities[c]);
 return '<m:FindItem Traversal="Shallow"><m:ItemShape><t:BaseShape>IdOnly</t:BaseShape>'+
  `<t:AdditionalProperties>${fields}</t:AdditionalProperties></m:ItemShape>`+
  `<m:CalendarView MaxEntriesReturned="1000" StartDate="${from}" EndDate="${to}"/>`+
  `<m:ParentFolderIds><t:FolderId Id="${id}"/></m:ParentFolderIds></m:FindItem>`;
}
module.exports={sharedFindItem};
