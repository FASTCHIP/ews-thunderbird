'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {runInNewContext}=require('node:vm');

const real={};
for(const name of ['query','response'])runInNewContext(readFileSync(`xpi/shared-folder-${name}.js`,'utf8'),real);
const guard=readFileSync('xpi/shared-folder-guard.js','utf8');
const selected={service:'https://ews.example/EWS/Exchange.asmx',reader:'r@example.org',owner:'o@example.org',id:'Cal&+/=',gen:7};
const {service,reader,id,gen}=selected,xml='<fixture/>';
const before=[['evidence'],['binding']];
const sent=[...before,['byId',id],['getFolder',service,reader,gen,real.SharedFolderQuery.byId(id)]];

function documentFor(key,read){
 const s='http://schemas.xmlsoap.org/soap/envelope/';
 const m='http://schemas.microsoft.com/exchange/services/2006/messages';
 const t='http://schemas.microsoft.com/exchange/services/2006/types';
 function node(namespaceURI,localName,children=[],attrs={},textContent=''){
  return {namespaceURI,localName,children,textContent,getAttribute:name=>attrs[name]};
 }
 const folder=node(t,'CalendarFolder',[node(t,'FolderId',[],{Id:key}),node(t,'FolderClass',[],{},'IPF.Appointment'),
  node(t,'EffectiveRights',[node(t,'Read',[],{},read)])]);
 const msg=node(m,'GetFolderResponseMessage',[node(m,'ResponseCode',[],{},'NoError'),node(m,'Folders',[folder])],{ResponseClass:'Success'});
 const response=node(m,'GetFolderResponse',[node(m,'ResponseMessages',[msg])]);
 return {documentElement:node(s,'Envelope',[node(s,'Body',[response])])};
}
function fixture(choice=selected){
 const calls=[];
 const trace=(name,fn)=>(...args)=>{calls.push([name,...args]);return fn(...args);};
 const scope={URL,SharedFolderQuery:{byId:trace('byId',real.SharedFolderQuery.byId)},
  SharedFolderResponse:{parse:trace('parse',real.SharedFolderResponse.parse)}};
 runInNewContext(guard,scope);
 assert.deepEqual(Reflect.ownKeys(scope.SharedFolderGuard),['check']);
 const f={calls,evidence:{...choice,allowed:true},binding:{...choice},key:choice.id,read:'true',reply:xml};
 const parser={parseFromString:trace('dom',()=>documentFor(f.key,f.read))};
 f.sources={evidence:trace('evidence',()=>f.evidence),binding:trace('binding',()=>f.binding),
  getFolder:trace('getFolder',async()=>f.reply),parser};
 f.run=()=>scope.SharedFolderGuard.check(choice.service,choice.reader,choice.owner,choice.id,choice.gen,f.sources);
 f.complete=[...sent,['parse',parser,xml,id],['dom',xml,'application/xml'],...before];
 return f;
}

test('one exact B1 request and B2 parse, returning only a diagnostic boolean',async()=>{
 const f=fixture();
 assert.equal(await f.run(),true);
 assert.deepEqual(f.calls,f.complete);
});

const changes={service:service+'/other',reader:'b@example.org',owner:'c@example.org',id:id+'B',gen:8};
for(const source of ['evidence','binding']){
 const mutations=[f=>{f[source]=null;},...Object.entries(changes).map(([k,v])=>f=>{f[source][k]=v;})];
 if(source==='evidence')for(const v of [false,1,'true',undefined])mutations.push(f=>{f.evidence.allowed=v;});
 test(`${source}: absent, revoked or mismatched before dispatch`,async()=>{
  for(const change of mutations){
   const f=fixture();change(f);
   assert.equal(await f.run(),false);
   assert.deepEqual(f.calls,before);
  }
 });
 test(`${source}: recheck after dispatch, including in-place changes`,async()=>{
  for(const change of mutations){
   const f=fixture(),pending=f.run();
   assert.deepEqual(f.calls,sent);
   change(f);
   assert.equal(await pending,false);
   assert.deepEqual(f.calls,f.complete);
  }
 });
}

test('A to B to A cannot restore the captured generation',async()=>{
 const f=fixture(),pending=f.run();
 for(const row of [f.binding,f.evidence]){
  Object.assign(row,changes);
  Object.assign(row,selected,{gen:9});
 }
 assert.equal(await pending,false);
 assert.deepEqual(f.calls,f.complete);
});

test('even matching invalid primitives cannot initiate a read',async()=>{
 let touched=false;
 const trap={toString(){touched=true;return id;}};
 for(const [key,values] of Object.entries({service:['http://ews.example','https://','https://a@b/x','https:///x','https://a/x#y',trap],
  reader:['bad','a..b@example.org',trap],owner:['',reader,'a@-b',trap],id:['','a b','a'.repeat(1025),trap],gen:[-1,1.2,'7',2**53,trap]})){
  for(const value of values){
   const f=fixture({...selected,[key]:value});
   assert.equal(await f.run(),false,key);
   assert.ok(!f.calls.some(c=>c[0]==='getFolder'));
  }
 }
 const f=fixture();
 Object.defineProperty(f.evidence,'owner',{get(){touched=true;return selected.owner;}});
 assert.equal(await f.run(),false);
 assert.deepEqual(f.calls,before);
 assert.equal(touched,false);
});

test('wrong folder, malformed rights and explicit denial fail after exactly one read',async()=>{
 for(const patch of [{key:'other'},{read:'false'},{read:'0'},{read:'yes'}]){
  const f=Object.assign(fixture(),patch);
  assert.equal(await f.run(),false);
  assert.deepEqual(f.calls,f.complete);
 }
});

test('missing dependencies, source exceptions and transport rejection fail closed',async()=>{
 for(const key of ['evidence','binding','getFolder','parser']){
  const f=fixture();delete f.sources[key];
  assert.equal(await f.run(),false);
  assert.deepEqual(f.calls,[]);
 }
 for(const key of ['evidence','binding']){
  const f=fixture();f.sources[key]=()=>{throw Error('unavailable');};
  assert.equal(await f.run(),false);
  assert.ok(!f.calls.some(c=>c[0]==='getFolder'));
 }
 const f=fixture();f.reply=Promise.reject(Error('offline'));
 assert.equal(await f.run(),false);
 assert.deepEqual(f.calls,sent);
});
