'use strict';

// Serialization only. The caller must verify the folder binding and read rights.
var SharedCalendarQuery=Object.freeze({
 byId(id,first,last){
  if(arguments.length!==3||typeof id!=='string'||!/^[\x21-\x7e]{1,1024}$/.test(id)||
     typeof first!=='string'||typeof last!=='string')return null;
  const bounds=SharedRange.periodBounds(first,last);
  if(!bounds)return null;
  const [from,to]=bounds;
  const entities={'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&apos;'};
  const escaped=id.replace(/[&<>"']/g,c=>entities[c]);
  const fields=['item:ParentFolderId','calendar:Start','calendar:End','calendar:IsCancelled','calendar:LegacyFreeBusyStatus']
   .map(name=>`<t:FieldURI FieldURI="${name}"/>`).join('');
  return '<m:FindItem Traversal="Shallow"><m:ItemShape><t:BaseShape>IdOnly</t:BaseShape>'+
   `<t:AdditionalProperties>${fields}</t:AdditionalProperties></m:ItemShape>`+
   `<m:CalendarView MaxEntriesReturned="1000" StartDate="${from}" EndDate="${to}"/>`+
   `<m:ParentFolderIds><t:FolderId Id="${escaped}"/></m:ParentFolderIds></m:FindItem>`;
 }
});
