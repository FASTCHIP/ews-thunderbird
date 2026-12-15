'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const vm=require('node:vm'),{readFileSync}=require('node:fs');
const {createHash,randomUUID}=require('node:crypto');
const read=name=>readFileSync(`xpi/${name}.js`,'utf8');
// В извлечённой сборке маркер заменён, отдельные файлы не нужны.
const source=read('api').replace('/* @ews:static-helpers */',()=>[
  'zones','core','meeting-wire','recurrence','planner-wire','meeting-controller',
  'roster-wire','organizer-wire','organizer-controller','occurrence-controller'
].map(read).join('\n;\n'));
const hash=value=>createHash('sha256').update(value).digest('hex');
const owner='a@example.invalid',key='a',id='one',before='Проверено',after='Новая & тема';
const start='2030-03-04T10:00:00Z',end='2030-03-04T11:00:00Z',now=Date.parse(start);
const alias=item=>hash(JSON.stringify(['personal-edit-lock-v1',hash(key),item]));
const lock=item=>({state:'pending',at:now,personalOp:'subject',item,ck:'v',target:hash(after)});
const neighbor={[alias('other')]:lock('other')},pending={...neighbor,[alias(id)]:lock(id)};
const reads=['primary','selected','GetItem'],strict=reads.map(x=>x+':права');
const post=[...strict,'pending','UpdateItem'],verified=[...post,strict[2],'разобран GetItem'];
const update='<m:UpdateItem ConflictResolution="NeverOverwrite" SendMeetingInvitationsOrCancellations="SendToNone">'+
  '<m:ItemChanges><t:ItemChange><t:ItemId Id="one" ChangeKey="v"/>'+
  '<t:Updates><t:SetItemField><t:FieldURI FieldURI="item:Subject"/>'+
  '<t:CalendarItem><t:Subject>Новая &amp; тема</t:Subject></t:CalendarItem>'+
  '</t:SetItemField></t:Updates></t:ItemChange></m:ItemChanges></m:UpdateItem>';

function server(){
  const s={ck:'v',subject:before,location:'Зал',journal:structuredClone(neighbor),attempts:0,effects:0,trace:[],writes:[]};
  s.expect=(trace,attempts=0,effects=0,journal=neighbor)=>{
    assert.deepEqual(s.trace.splice(0),trace);
    assert.deepEqual([s.attempts,s.effects],[attempts,effects]);
    assert.deepEqual(s.journal,journal);
  };
  return s;
}

function boot(s){
  const appinfo={version:'162.0'},vc={compare:(a,b)=>parseInt(a,10)-parseInt(b,10)};
  const env=vm.createContext({URL,Intl,Services:{appinfo,vc},Date:class extends Date{static now(){return now;}},
    ChromeUtils:{importESModule:()=>({ExtensionUtils:{ExtensionError:class extends Error{}},
      ExtensionCommon:{ExtensionAPI:class{},EventManager:class{api(){}}}})}});
  vm.runInContext(source,env,{filename:'xpi/api.js'});
  const {Ews,OccurrenceController}=env.makeEwsRuntime(URL);
  const b={key,email:owner,hash:hash(key),gen:1,ready:true,c:{getProperty:()=>false},
    rows:[{id,ck:s.ck,a:start,b:end,itemType:'Single',title:s.subject,dateOnly:false,cancelled:false,guests:[],organizer:null}]};
  const node=namespaceURI=>(localName,value=[],attrs={})=>({namespaceURI,localName,
    children:Array.isArray(value)?value:[],textContent:typeof value==='string'?value:'',getAttribute:k=>attrs[k]??null});
  const T=node(Ews.t),M=node(Ews.m),S=node(Ews.soap);
  const items=fields=>M('Items',[T('CalendarItem',fields)]);
  let ack=false;
  const parser={parseFromString(op){
    const rights=s.strict?[T('EffectiveRights',[T('Read','true'),T('Modify',String(s.deny!==s.request))])]:[];
    let data;
    if(op==='GetFolder')data=M('Folders',[T('CalendarFolder',[T('FolderId',[],{Id:'cal'}),
      ...(s.strict?[T('FolderClass','IPF.Appointment')]:[]),...rights])]);
    else if(op==='UpdateItem'){
      data=items([T('ItemId',[],{Id:s.mode==='id'?'other':id,ChangeKey:s.ck})]);
      ack=true;
      if(s.mode==='тема')s.subject='Чужая тема';
      if(s.mode==='CK')s.ck='v3';
      if(s.mode==='место')s.location='Другой зал';
    }else{
      if(ack)s.trace.push('разобран GetItem');
      data=items([T('ItemId',[],{Id:id,ChangeKey:s.ck}),T('ParentFolderId',[],{Id:'cal'}),
        T('CalendarItemType','Single'),T('IsMeeting','false'),T('IsRecurring','false'),
        T('IsCancelled','false'),T('IsAllDayEvent','false'),T('Subject',s.subject),T('Location',s.location),
        T('Start',start),T('End',end),...rights,
        T('Organizer',[T('Mailbox',[T('EmailAddress',owner),T('RoutingType','SMTP')])])]);
    }
    const msg=M(op+'ResponseMessage',[M('ResponseCode','NoError'),data],{ResponseClass:'Success'});
    return {documentElement:S('Envelope',[S('Body',[M(op+'Response',[M('ResponseMessages',[msg])])])])};
  }};
  const meet=new OccurrenceController({hash,uuid:randomUUID,binding:k=>k===key?b:null,
    offline:()=>false,ownerStillMatches:()=>true,credentials:async()=>({}),parser:()=>parser,refresh(){},
    async readJournal(box){assert.equal(box,b);return structuredClone(s.journal);},
    async saveJournal(box,entries){
      await Promise.resolve();
      s.journal=structuredClone(entries);
      s.trace.push(s.journal[alias(id)]?'pending':'освобождён');
      assert.equal(box,b);
    },
    async call(box,auth,op,xml){
      if(op==='UpdateItem'){
        s.attempts++;s.trace.push(op);
        // Контроллер может преобразовать ошибку транспорта в Uncertain: сравниваем снимок снаружи.
        s.writes.push({xml,journal:structuredClone(s.journal)});
        if(s.mode==='до эффекта')throw new Error('Нет ответа');
        s.effects++;s.ck='v2';s.subject=after;
        if(s.mode==='после эффекта')throw new Error('Нет ответа');
        return op;
      }
      const folder=op==='GetFolder';
      s.request=folder?(xml.includes('<t:Mailbox>')?'selected':'primary'):op;
      s.strict=xml.includes(`FieldURI="${folder?'folder':'item'}:EffectiveRights"`);
      s.trace.push(s.request+(s.strict?':права':''));
      assert.equal(box,b);assert.ok(['GetFolder','GetItem'].includes(op));
      assert.ok(xml.includes(`<m:${op}>`));assert.doesNotMatch(xml,/<m:(?:Create|Update|Delete|Send|Move|Copy)/);
      if(folder){
        const mailbox=s.request==='primary'?'':`<t:Mailbox><t:EmailAddress>${owner}</t:EmailAddress></t:Mailbox>`;
        assert.ok(xml.includes(`<t:DistinguishedFolderId Id="calendar">${mailbox}</t:DistinguishedFolderId>`));
        if(s.strict)assert.match(xml,/FieldURI="folder:FolderClass"/);
      }else{
        assert.ok(xml.includes(`<m:ItemIds><t:ItemId Id="${id}"/></m:ItemIds>`));
        if(s.strict){
          assert.match(xml,/FieldURI="calendar:Location"/);
          s.strictItem??=xml;assert.equal(xml,s.strictItem);
        }
      }
      return op;
    }});
  const api=Object.assign(new env.ewsReader(),{ensure:async()=>{},meet}).getAPI({}).ewsReader;
  const inspect=async()=>{
    const view=await api.personalInspect(key,id);
    assert.equal(view.subject,s.subject);assert.match(view.revision,/^[0-9a-f]{64}$/);
    return view;
  };
  const stage=(view,target)=>meet.personalSubjectStage(key,id,view.subject,target,view.revision);
  return {api,meet,appinfo,inspect,stage,update:Ews.wrap(update),confirm:token=>meet.personalSubjectConfirm(token),
    fault:code=>err=>err instanceof Ews.Fault&&err.code===code};
}

async function prepare(){
  const s=server(),runtime=boot(s),view=await runtime.inspect();s.expect(reads);
  const result=await runtime.stage(view,after);s.expect(strict);
  const {token}=result;assert.equal(typeof token,'string');assert.ok(token.length);
  assert.deepEqual(structuredClone(result),{owner,before,after,token});
  return {s,token,...runtime};
}

test('После Inspect и Stage подтверждение темы доступно через отдельный метод API',async t=>{
  const first=await prepare(),name='personalSubjectConfirm';
  assert.equal(typeof first.api[name],'function');
  const schema=JSON.parse(readFileSync('xpi/schema.json','utf8'));
  assert.equal(schema.flatMap(ns=>ns.functions||[]).filter(f=>f.name===name).length,1);
  assert.equal(typeof first.meet[name],'function','Нет OccurrenceController.personalSubjectConfirm(token)');

  await t.test('Один POST под блокировкой, освобождение только после строгой сверки',async()=>{
    const {s,confirm,token,update}=first;
    assert.deepEqual(structuredClone(await confirm(token)),{owner,before,after,verified:true});
    s.expect([...verified,'освобождён'],1,1);
    assert.deepEqual(s.writes,[{xml:update,journal:pending}]);
    await assert.rejects(confirm(token));s.expect([],1,1);
  });

  for(const mode of ['до эффекта','после эффекта','id','тема','CK','место']){
    await t.test('Неопределённый результат: '+mode,async()=>{
      const {s,confirm,token,update,fault}=await prepare();s.mode=mode;
      await assert.rejects(confirm(token),fault('Uncertain'));
      const effects=mode==='до эффекта'?0:1;
      s.expect(['тема','CK','место'].includes(mode)?verified:post,1,effects,pending);
      assert.deepEqual(s.writes,[{xml:update,journal:pending}]);
      await assert.rejects(confirm(token));s.expect([],1,effects,pending);
      const fresh=boot(s),view=await fresh.inspect();s.expect(reads,1,effects,pending);
      await assert.rejects(fresh.stage(view,'Ещё одна тема'),fresh.fault('Uncertain'));
      s.expect([],1,effects,pending);
    });
  }
  for(const [label,change,code,trace] of [
    ...reads.map((deny,i)=>['Нет Modify: '+deny,{deny},'InvalidResponse',strict.slice(0,i+1)]),
    ['Устаревший ChangeKey',{ck:'v2'},'Stale',strict],
    ...['163.0','164.0'].map(version=>['TB '+version,{version},'BETA_READONLY',[]])
  ])await t.test(label+' после Stage',async()=>{
    const {s,appinfo,confirm,token,fault}=await prepare();
    Object.assign(change.version?appinfo:s,change);
    await assert.rejects(confirm(token),fault(code));s.expect(trace);
    appinfo.version='162.0';s.ck='v';s.deny=null;
    await assert.rejects(confirm(token));s.expect([]);
  });
});
