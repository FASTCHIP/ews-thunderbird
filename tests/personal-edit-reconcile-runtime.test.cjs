'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const vm=require('node:vm'),{readFileSync}=require('node:fs');
const {createHash,randomUUID}=require('node:crypto');
const read=name=>readFileSync(`xpi/${name}.js`,'utf8');
// В извлечённом api.js маркера уже нет.
const source=read('api').replace('/* @ews:static-helpers */',()=>[
  'zones','core','meeting-wire','recurrence','planner-wire','meeting-controller',
  'roster-wire','organizer-wire','organizer-controller','occurrence-controller'
].map(read).join('\n;\n'));
const hash=value=>createHash('sha256').update(value).digest('hex');
const key='a',owner='a@example.invalid',id='one',before='До правки',after='Новая & тема';
const start='2030-03-04T10:00:00Z',end='2030-03-04T11:00:00Z',now=Date.parse(start);
const alias=item=>hash(JSON.stringify(['personal-edit-lock-v1',hash(key),item]));
const lock=item=>({state:'pending',at:now,personalOp:'subject',item,ck:'v',target:hash(after)});
const neighbors={
  [alias('other')]:lock('other'),
  [hash('create')]:{state:'pending',at:now,sig:hash('create')},
  [hash('old')]:{state:'sent',at:now-401*86400000,verified:false}
};
const pending={...neighbors,[alias(id)]:lock(id)};
const strict=['primary','selected','GetItem'];

function boot(s,cache={ck:'v',subject:before}){
  const IOUtils={exists:async path=>s.files.has(path),stat:async path=>({size:s.files.get(path).length}),
    readJSON:async path=>JSON.parse(s.files.get(path)),
    async write(path,data){s.effects.push('IOUtils.write');s.files.set(path,Buffer.from(data));}};
  const appinfo={version:'162.0'};
  const env=vm.createContext({URL,Intl,IOUtils,PathUtils:{join:(...parts)=>parts.join('/')},
    Date:class extends Date{static now(){return now;}},
    Services:{appinfo,vc:{compare:(a,b)=>parseInt(a,10)-parseInt(b,10)},wm:{getMostRecentWindow:()=>({TextEncoder})}},
    ChromeUtils:{importESModule:()=>({ExtensionUtils:{ExtensionError:class extends Error{}},
      ExtensionCommon:{ExtensionAPI:class{},EventManager:class{api(){}}}})}});
  vm.runInContext(source,env,{filename:'xpi/api.js'});
  const {Ews,OccurrenceController}=env.makeEwsRuntime(URL);
  const reader=Object.assign(new env.ewsReader(),{E:Ews,cacheDir:'profile',ensure:async()=>{}});
  const boxes=new Map(['a','b'].map(k=>[k,{key:k,email:k+'@example.invalid',hash:hash(k),gen:1,ready:true,
    c:{getProperty:()=>false},rows:[{id,ck:cache.ck,title:cache.subject,a:start,b:end,itemType:'Single',
      dateOnly:false,cancelled:false,guests:[],organizer:null}]}]));
  const box=boxes.get(key);
  const node=namespaceURI=>(localName,value=[],attrs={})=>({namespaceURI,localName,
    children:Array.isArray(value)?value:[],textContent:typeof value==='string'?value:'',getAttribute:k=>attrs[k]??null});
  const T=node(Ews.t),M=node(Ews.m),S=node(Ews.soap);
  const parser={parseFromString(request){
    const {op,step,email,modify}=JSON.parse(request);
    const rights=modify?[T('EffectiveRights',[T('Read','true'),T('Modify',String(step!==s.deny))])]:[];
    const data=op==='GetFolder'?M('Folders',[T('CalendarFolder',[
      T('FolderId',[],{Id:s.swap===step?'other':'cal'}),T('FolderClass','IPF.Appointment'),...rights])]):
      M('Items',[T('CalendarItem',[
        T('ItemId',[],{Id:id,ChangeKey:s.ck}),T('ParentFolderId',[],{Id:s.swap===step?'other':'cal'}),
        T('CalendarItemType','Single'),T('IsMeeting','false'),T('IsRecurring','false'),T('IsCancelled','false'),
        T('IsAllDayEvent','false'),T('Subject',s.subject),T('Location','Зал'),T('Start',start),T('End',end),...rights,
        T('Organizer',[T('Mailbox',[T('EmailAddress',email),T('RoutingType','SMTP')])])])]);
    const msg=M(op+'ResponseMessage',[M('ResponseCode','NoError'),data],{ResponseClass:'Success'});
    return {documentElement:S('Envelope',[S('Body',[M(op+'Response',[M('ResponseMessages',[msg])])])])};
  }};
  const meet=reader.meet=new OccurrenceController({hash,uuid:randomUUID,binding:k=>boxes.get(k),
    offline:()=>false,ownerStillMatches:()=>true,credentials:async()=>({}),parser:()=>parser,refresh(){},
    readJournal:b=>reader.readJournal(b),saveJournal:(b,e)=>reader.saveJournal(b,e),
    async call(b,auth,op,xml){
      if(op!=='GetFolder'&&op!=='GetItem'){
        s.effects.push(op);
        if(op==='UpdateItem'){
          s.post={xml,log:JSON.parse(s.files.get(reader.journalFile(b)))};
          if(s.apply)Object.assign(s,{ck:'v2',subject:after});
        }
        throw new Error('Ответ потерян');
      }
      const folder=op==='GetFolder',step=folder?(xml.includes('<t:Mailbox>')?'selected':'primary'):op;
      const modify=xml.includes(`FieldURI="${folder?'folder':'item'}:EffectiveRights"`);
      s.calls.push({step,xml,modify,email:b.email});
      return JSON.stringify({op,step,modify,email:b.email});
    }});
  const api=reader.getAPI({}).ewsReader;
  return {meet,api,reader,box,appinfo,fault:err=>err instanceof Ews.Fault,
    stage:view=>meet.personalSubjectStage(key,id,view.subject,'Ещё одна тема',view.revision)};
}

async function loseReply(apply=false){
  const s={files:new Map(),effects:[],calls:[],ck:'v',subject:before,apply};
  const {reader,box,api,meet}=boot(s);
  await reader.saveJournal(box,neighbors);
  const view=await api.personalInspect(key,id);
  const {token}=await meet.personalSubjectStage(key,id,view.subject,after,view.revision);
  s.calls.length=0;
  await assert.rejects(meet.personalSubjectConfirm(token),{code:'Uncertain'});
  assert.deepEqual(s.effects.splice(0),['IOUtils.write','IOUtils.write','UpdateItem']);
  assert.deepEqual(s.post.log,{version:1,owner:box.hash,entries:pending});
  assert.match(s.post.xml,/<t:ItemId Id="one" ChangeKey="v"\/>/);
  assert.match(s.post.xml,/<t:Subject>Новая &amp; тема<\/t:Subject>/);
  // Эталон — строгие запросы реального Confirm, без ChangeKey в GetItem.
  s.expected=s.calls.splice(0);
  assert.deepEqual(s.expected.map(c=>c.step),strict);
  for(const {step,xml,modify,email} of s.expected){
    assert.equal(email,owner);assert.ok(modify);
    if(step==='GetItem'){
      assert.ok(xml.includes(`<m:ItemIds><t:ItemId Id="${id}"/></m:ItemIds>`));
      assert.match(xml,/FieldURI="calendar:Location"/);
    }else{
      const mailbox=step==='primary'?'':`<t:Mailbox><t:EmailAddress>${owner}</t:EmailAddress></t:Mailbox>`;
      assert.ok(xml.includes(`<t:DistinguishedFolderId Id="calendar">${mailbox}</t:DistinguishedFolderId>`));
      assert.match(xml,/FieldURI="folder:FolderClass"/);
    }
  }
  const snapshot=new Map([...s.files].map(([path,bytes])=>[path,Buffer.from(bytes)]));
  s.intact=()=>{assert.deepEqual(s.effects,[]);assert.deepEqual(s.files,snapshot);};
  return s;
}

test('Потерянный ответ Confirm: после перезапуска сохранены соседи и заблокирован Stage',async()=>{
  const s=await loseReply(true),{reader,box,api,stage}=boot(s,s);
  assert.deepEqual(await reader.readJournal(box),pending);
  const view=await api.personalInspect(key,id);
  s.calls.length=0;
  await assert.rejects(stage(view),{code:'Uncertain'});
  assert.deepEqual(s.calls,[]);s.intact();
});

test('После перезапуска API сверяет pending только по запросу и не повторяет Confirm',async()=>{
  const s=await loseReply(true),{api,reader,box}=boot(s);
  assert.deepEqual(await reader.readJournal(box),pending);
  assert.deepEqual(s.calls,[]);s.intact();
  assert.equal(typeof api.personalSubjectReconcile,'function','Нет API personalSubjectReconcile(key,id)');
  const result=api.personalSubjectReconcile(key,id);
  assert.equal(typeof result.then,'function');
  assert.deepEqual(structuredClone(await result),{owner,state:'target-present',verified:false});
  assert.deepEqual(s.calls,s.expected);s.intact();
});

test('После потери ответа Confirm сверка доступна внутри OccurrenceController',async t=>{
  const first=await loseReply();
  assert.equal(typeof boot(first).meet.personalSubjectReconcile,'function',
    'Нет OccurrenceController.personalSubjectReconcile(key,id)');
  for(const [state,apply,change] of [
    ['unchanged',false,{}],['target-present',true,{}],
    ['changed',true,{ck:'v3',subject:'Другая тема'}],['changed',false,{ck:'v2'}]
  ])await t.test(state+' — '+(change.subject??(apply?after:before)),async()=>{
    const s=Object.assign(await loseReply(apply),change);
    const {meet,box,stage}=boot(s);
    const result=await meet.personalSubjectReconcile(key,id);
    assert.deepEqual(structuredClone(result),{owner,state,verified:false});
    assert.deepEqual(s.calls.splice(0),s.expected);s.intact();
    // Актуальная ревизия от независимого Inspect, повтор Stage в том же контроллере.
    const view=await boot(s,s).api.personalInspect(key,id);
    Object.assign(box.rows[0],{ck:s.ck,title:s.subject});
    s.calls.length=0;
    await assert.rejects(stage(view),{code:'Uncertain'});
    assert.deepEqual(s.calls,[]);s.intact();
  });
  for(const [label,change,count] of [
    ['Целевая тема со старым CK',{subject:after},3],
    ['Другой ящик с тем же id без pending',{other:true},0],
    ['Подмена выбранной папки',{swap:'selected'},2],['Подмена родителя',{swap:'GetItem'},3],
    ...strict.map((deny,i)=>['Нет Modify: '+deny,{deny},i+1]),
    ...['163.0','164.0'].map(version=>['TB '+version,{version},0])
  ])await t.test(label,async()=>{
    const s=Object.assign(await loseReply(),change),{meet,appinfo,fault}=boot(s);
    if(s.version)appinfo.version=s.version;
    await assert.rejects(meet.personalSubjectReconcile(s.other?'b':key,id),s.version?{code:'BETA_READONLY'}:fault);
    assert.deepEqual(s.calls,s.expected.slice(0,count));s.intact();
  });
});
