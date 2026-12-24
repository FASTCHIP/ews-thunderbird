'use strict';

// The caller supplies a FolderId from a verified binding. Building this
// request proves neither ownership nor access rights and grants no read access.
var SharedFolderQuery=Object.freeze({
 byId(id){
  if(arguments.length!==1||typeof id!=='string'||!/^[\x21-\x7e]{1,1024}$/.test(id))return null;
  const entities={'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&apos;'};
  const escaped=id.replace(/[&<>"']/g,c=>entities[c]);
  return '<m:GetFolder><m:FolderShape><t:BaseShape>IdOnly</t:BaseShape>'+
   '<t:AdditionalProperties><t:FieldURI FieldURI="folder:FolderClass"/>'+
   '<t:FieldURI FieldURI="folder:EffectiveRights"/></t:AdditionalProperties></m:FolderShape>'+
   `<m:FolderIds><t:FolderId Id="${escaped}"/></m:FolderIds></m:GetFolder>`;
 }
});
