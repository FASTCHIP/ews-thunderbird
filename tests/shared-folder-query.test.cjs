'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {runInNewContext}=require('node:vm');

function load(){
 const scope=Object.create(null);
 runInNewContext(readFileSync('xpi/shared-folder-query.js','utf8'),scope);
 assert.deepEqual(Reflect.ownKeys(scope),['SharedFolderQuery']);
 assert.deepEqual(Reflect.ownKeys(scope.SharedFolderQuery),['byId']);
 return scope.SharedFolderQuery;
}

const expected=id=>'<m:GetFolder><m:FolderShape><t:BaseShape>IdOnly</t:BaseShape>'+
 '<t:AdditionalProperties><t:FieldURI FieldURI="folder:FolderClass"/>'+
 '<t:FieldURI FieldURI="folder:EffectiveRights"/></t:AdditionalProperties></m:FolderShape>'+
 `<m:FolderIds><t:FolderId Id="${id}"/></m:FolderIds></m:GetFolder>`;

test('GetFolder requests only class and rights for one opaque ID',()=>{
 const query=load();
 assert.equal(query.byId('Cal+A/01=%2F'),expected('Cal+A/01=%2F'));
 assert.equal(query.byId(`&amp;<>"'&`),expected('&amp;amp;&lt;&gt;&quot;&apos;&amp;'));
});

test('length applies before escaping; only visible ASCII is accepted',()=>{
 const query=load();
 for(const id of ['!','~','A'.repeat(1024)])assert.equal(query.byId(id),expected(id));
 assert.equal(query.byId('&'.repeat(1024)),expected('&amp;'.repeat(1024)));
 for(const id of ['', 'A'.repeat(1025),' a','a ','a b','a\t','a\n','a\r','\0a','a\x1f','a\x7f','\x80','\u00a0','Я','\ud800'])
  assert.equal(query.byId(id),null);
});

test('rejects wrong arity and non-strings without inspecting or coercing objects',()=>{
 const query=load();
 assert.equal(query.byId(),null);
 assert.equal(query.byId('A','B'),null);
 const trap=new Proxy({},{get(){assert.fail('unexpected property access');}});
 for(const id of [null,undefined,false,1,1n,Symbol(),['A'],new String('A'),{FolderId:'A'},()=> 'A',trap])
  assert.equal(query.byId(id),null);
});
