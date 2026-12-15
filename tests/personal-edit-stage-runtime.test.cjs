'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const vm=require('node:vm'),{readFileSync}=require('node:fs');
const {createHash,randomUUID}=require('node:crypto');
const read=name=>readFileSync(`xpi/${name}.js`,'utf8');
// В сборке маркера уже нет: отдельные модули не читаются.
const source=read('api').replace('/* @ews:static-helpers */',()=>[
  'zones','core','meeting-wire','recurrence','planner-wire','meeting-controller',
  'roster-wire','organizer-wire','organizer-controller','occurrence-controller'
].map(read).join('\n;\n'));
const hash=value=>createHash('sha256').update(value).digest('hex');
const owner='a@example.invalid',key='a',id='one',before='Проверено',after='Новая тема';
const start='2030-03-04T10:00:00Z',end='2030-03-04T11:00:00Z';
const diff={owner,before,after},methods=['personalSubjectStage','personalSubjectTake'];
const reads=['GetFolder:primary','GetFolder:'+owner,'GetItem'];
const strict=reads.map(op=>op+':права'),full=['журнал',...strict,'журнал'];

async function setup(t){
  const appinfo={version:'162.0'},vc={compare:(a,b)=>parseInt(a,10)-parseInt(b,10)};
  const s={now:Date.parse(start),ck:'v',appinfo};
  const env=vm.createContext({URL,Intl,Services:{appinfo,vc},Date:class extends Date{static now(){return s.now;}},
    ChromeUtils:{importESModule:()=>({ExtensionUtils:{ExtensionError:class extends Error{}},
      ExtensionCommon:{ExtensionAPI:class{},EventManager:class{api(){}}}})}});
  vm.runInContext(source,env,{filename:'xpi/api.js'});
  const {Ews,OccurrenceController}=env.makeEwsRuntime(URL);
  const node=namespaceURI=>(localName,value=[],attrs={})=>({namespaceURI,localName,
    children:Array.isArray(value)?value:[],textContent:typeof value==='string'?value:'',getAttribute:k=>attrs[k]??null});
  const T=node(Ews.t),M=node(Ews.m),S=node(Ews.soap);
  const b=s.current=s.b={key,email:owner,hash:hash(key),gen:1,ready:true,c:{getProperty:()=>false},
    rows:[{id,ck:'v',a:start,b:end,itemType:'Single',title:'Копия',dateOnly:false,cancelled:false,guests:[],organizer:null}]};
  const alias=hash(JSON.stringify(['personal-edit-lock-v1',b.hash,id]));
  const trace=[],effects=[];
  const parser={parseFromString(op){
    const rights=s.rights?[T('EffectiveRights',[T('Read','true'),T('Modify',String(s.deny!==s.request))])]:[];
    const data=op==='GetFolder'?M('Folders',[T('CalendarFolder',[T('FolderId',[],{Id:'cal'}),
      ...(s.rights?[T('FolderClass','IPF.Appointment')]:[]),...rights])]):M('Items',[T('CalendarItem',[
      T('ItemId',[],{Id:id,ChangeKey:s.ck}),T('ParentFolderId',[],{Id:'cal'}),T('CalendarItemType','Single'),
      T('IsMeeting','false'),T('IsRecurring','false'),T('IsCancelled','false'),T('IsAllDayEvent','false'),
      T('Subject',before),T('Start',start),T('End',end),...rights,
      T('Organizer',[T('Mailbox',[T('EmailAddress',owner),T('RoutingType','SMTP')])])])]);
    const msg=M(op+'ResponseMessage',[M('ResponseCode','NoError'),data],{ResponseClass:'Success'});
    return {documentElement:S('Envelope',[S('Body',[M(op+'Response',[M('ResponseMessages',[msg])])])])};
  }};
  const meet=s.meet=new OccurrenceController({hash,uuid:randomUUID,binding:k=>k===key?s.current:null,
    offline:()=>false,ownerStillMatches:()=>true,credentials:async()=>({}),parser:()=>parser,
    async readJournal(box){
      trace.push('журнал');assert.equal(box,s.current);
      return s.pending?{[alias]:{state:'pending',at:s.now,personalOp:'subject',item:id,ck:'v',target:hash(after)}}:{};
    },
    saveJournal(){effects.push('saveJournal');},refresh(){effects.push('refresh');},
    async call(box,auth,op,xml){
      if(!['GetFolder','GetItem'].includes(op)||/<m:(?:Create|Update|Delete|Send|Move|Copy)/.test(xml)){
        effects.push(op);assert.fail('Недопустимый POST: '+op);
      }
      assert.equal(box,s.current);assert.ok(xml.includes(`<m:${op}>`));assert.ok(!xml.includes(after));
      const folder=op==='GetFolder';
      if(folder)assert.match(xml,/<t:DistinguishedFolderId Id="calendar">/);
      else assert.ok(xml.includes(`<t:ItemId Id="${id}"/>`));
      const email=xml.match(/<t:EmailAddress>([^<]*)<\/t:EmailAddress>/)?.[1];
      s.request=folder?op+':'+(email??'primary'):op;
      s.rights=xml.includes(`FieldURI="${folder?'folder':'item'}:EffectiveRights"`);
      trace.push(s.request+(s.rights?':права':''));
      if(!folder&&s.race)s.pending=true;
      return op;
    }});
  t.after(()=>assert.deepEqual(effects,[]));
  s.expect=expected=>assert.deepEqual(trace.splice(0),expected);
  s.api=Object.assign(new env.ewsReader(),{ensure:async()=>{},meet}).getAPI({}).ewsReader;
  const view=await s.api.personalInspect(key,id);
  assert.equal(view.subject,before);assert.match(view.revision,/^[0-9a-f]{64}$/);s.expect(reads);
  s.args=[key,id,view.subject,' '+after+' ',view.revision];
  s.stage=()=>meet.personalSubjectStage(...s.args);
  s.issue=async()=>{
    const result=await s.stage();s.expect(full);
    const {token}=result;assert.equal(typeof token,'string');assert.ok(token.length);
    assert.deepEqual(structuredClone(result),{...diff,token});return token;
  };
  s.spent=async token=>{await assert.rejects(meet.personalSubjectTake(token));s.expect([]);};
  return s;
}

test('Контроль: карточка → строгая сверка; TB163 сохраняет обычный просмотр, но не открывает внутренние методы',async t=>{
  const s=await setup(t);
  assert.deepEqual(structuredClone(await s.meet.personalSubjectCheck(...s.args)),diff);s.expect(strict);
  s.appinfo.version='163.0';
  assert.deepEqual(structuredClone(await s.api.personalSubjectPreview(...s.args)),diff);s.expect(reads);
  const schema=JSON.parse(readFileSync('xpi/schema.json','utf8'));
  assert.equal(typeof s.api.personalSubjectStage,'function');
  assert.equal(schema.flatMap(ns=>ns.functions||[]).filter(f=>f.name==='personalSubjectStage').length,1);
  await assert.rejects(s.api.personalSubjectStage(...s.args),{code:'BETA_READONLY'});s.expect([]);
  assert.equal(typeof s.api.personalSubjectReconcile,'function');
  assert.deepEqual(schema.flatMap(ns=>ns.functions||[]).filter(f=>f.name==='personalSubjectReconcile'),
    [{name:'personalSubjectReconcile',type:'function',async:true,parameters:['key','id'].map(name=>({name,type:'string'}))}]);
  await assert.rejects(s.api.personalSubjectReconcile(...s.args.slice(0,2)),{code:'BETA_READONLY'});s.expect([]);
  for(const name of ['personalSubjectTake','personalSubjectCheck','personalSubjectReserve']){
    assert.equal(name in s.api,false);
    assert.ok(!schema.some(ns=>ns.functions?.some(f=>f.name===name)));
  }
});

test('Внутренняя подготовка и однократное получение темы',async t=>{
  const s=await setup(t);
  assert.deepEqual(methods.filter(name=>typeof s.meet[name]!=='function'),[],'Нет методов OccurrenceController');
  const token=await s.issue();
  await assert.rejects(s.meet.confirm(token),{code:'PreviewExpired'});s.expect([]);
  s.now+=5*60*1000-1;
  assert.deepEqual(structuredClone(await s.meet.personalSubjectTake(token)),diff);s.expect(full);
  await s.spent(token);

  await t.test('Ровно через пять минут срок истёк',async t=>{
    const s=await setup(t),token=await s.issue();s.now+=5*60*1000;
    await s.spent(token);s.now-=5*60*1000;await s.spent(token);
  });
  for(const phase of ['Stage','Take']){
    for(const [name,change,error,expected] of [
      ['pending после GetItem',{race:true},'Uncertain',full],
      ['устаревший ChangeKey',{ck:'v2'},'Stale',full.slice(0,-1)],
      ...reads.map((deny,i)=>['нет Modify: '+deny,{deny},'InvalidResponse',full.slice(0,i+2)])
    ])await t.test(`${phase}: ${name}`,async t=>{
      const s=await setup(t),token=phase==='Take'?await s.issue():null;
      Object.assign(s,change);
      await assert.rejects(token?s.meet.personalSubjectTake(token):s.stage(),{code:error});s.expect(expected);
      Object.assign(s,{race:false,pending:false,ck:'v',deny:null});
      if(token)await s.spent(token);
    });
  }
  await t.test('Та же почта, ключ и поколение, другой объект привязки',async t=>{
    const s=await setup(t),token=await s.issue();s.current={...s.b};
    await assert.rejects(s.meet.personalSubjectTake(token));s.expect([]);
    s.current=s.b;await s.spent(token);
  });
  for(const version of ['163.0','164.0'])await t.test(`TB ${version}: запрет до журнала и SOAP`,async t=>{
    const s=await setup(t),token=await s.issue();s.appinfo.version=version;
    await assert.rejects(s.stage(),{code:'BETA_READONLY'});s.expect([]);
    await assert.rejects(s.meet.personalSubjectTake(token),{code:'BETA_READONLY'});s.expect([]);
    assert.deepEqual(structuredClone(await s.api.personalSubjectPreview(...s.args)),diff);s.expect(reads);
    s.appinfo.version='162.0';await s.spent(token);
  });
});
