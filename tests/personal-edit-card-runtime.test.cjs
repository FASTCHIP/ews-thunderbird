'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const vm=require('node:vm'),{readFileSync}=require('node:fs');
const {createHash,randomUUID}=require('node:crypto');
const read=file=>readFileSync(`xpi/${file}`,'utf8');
const html=read('meetings.html'),page=read('meetings.js');
// В упакованном api.js нет маркера: отдельные файлы не читаются.
const runtime=read('api.js').replace('/* @ews:static-helpers */',()=>[
  'zones','core','meeting-wire','recurrence','planner-wire','meeting-controller',
  'roster-wire','organizer-wire','organizer-controller','occurrence-controller'
].map(name=>read(name+'.js')).join('\n;\n'));
const hash=value=>createHash('sha256').update(value).digest('hex');
const key='a',owner='a@example.invalid',id='one',before='Старая',after='Новая & тема';
const inspection=['GetFolder','GetFolder','GetItem'];
const detailsAPI=['personalDetailsCheck','personalDetailsStage','personalDetailsConfirm','personalDetailsDiscard','personalDetailsReconcile'];
const descriptionAPI=['personalDescriptionCheck','personalDescriptionStage','personalDescriptionDiscard'];
const busyAPI=['personalBusyCheck','personalBusyStage','personalBusyConfirm','personalBusyDiscard','personalBusyReconcile'];
const reminderAPI=['personalReminderCheck','personalReminderStage','personalReminderConfirm','personalReminderDiscard','personalReminderReconcile'];
const sensitivityAPI=['personalSensitivityCheck','personalSensitivityStage','personalSensitivityConfirm','personalSensitivityDiscard','personalSensitivityReconcile'];
const categoriesAPI=['personalCategoriesCheck','personalCategoriesStage','personalCategoriesConfirm','personalCategoriesDiscard','personalCategoriesReconcile'];
const start='2030-03-04T10:00:00Z',end='2030-03-04T11:00:00Z',now=Date.parse(start);
const alias=hash(JSON.stringify(['personal-edit-lock-v1',hash(key),id]));
const other={[hash('create')]:{state:'pending',at:now,sig:hash('create')}};
const pending={...other,[alias]:{state:'pending',at:now,personalOp:'subject',item:id,ck:'v',target:hash(after)}};
const update='<m:UpdateItem ConflictResolution="NeverOverwrite" SendMeetingInvitationsOrCancellations="SendToNone">'+
  '<m:ItemChanges><t:ItemChange><t:ItemId Id="one" ChangeKey="v"/>'+
  '<t:Updates><t:SetItemField><t:FieldURI FieldURI="item:Subject"/>'+
  '<t:CalendarItem><t:Subject>Новая &amp; тема</t:Subject></t:CalendarItem>'+
  '</t:SetItemField></t:Updates></t:ItemChange></m:ItemChanges></m:UpdateItem>';

const office='Офис & холл';
function locationBody(value){
  const field=value===''?'<t:DeleteItemField><t:FieldURI FieldURI="calendar:Location"/></t:DeleteItemField>':
    '<t:SetItemField><t:FieldURI FieldURI="calendar:Location"/><t:CalendarItem><t:Location>Офис &amp; холл</t:Location></t:CalendarItem></t:SetItemField>';
  return update.replace(/<t:SetItemField>.*<\/t:SetItemField>/,field);
}
const zoneName='Eastern Standard Time',movedStart='2030-07-04T09:15:00.000Z',movedEnd='2030-07-04T10:45:00.000Z';
function timeBody(){
  const field=(name,v)=>`<t:SetItemField><t:FieldURI FieldURI="calendar:${name}"/><t:CalendarItem><t:${name}>${v}</t:${name}></t:CalendarItem></t:SetItemField>`;
  return update.replace(/<t:SetItemField>.*<\/t:SetItemField>/,field('End',movedEnd)+field('Start',movedStart));
}
for(const mode of ['успех','разрыв до применения','разрыв после применения','подмена зоны','подмена окончания','подмена начала']){
  test(`Перенос из карточки: ${mode}`,async()=>{
    const s=await card(mode,'162.0',{event:{zone:zoneName}}),{e,wire}=s;
    const action=label=>placeClick(e.pTimeActions,label);
    e.pStart.value='2030-08-02T20:00';e.pNewStart.value='2030-07-04T05:15';e.pNewStart.oninput();
    e.pNewEnd.value='2030-07-04T06:45';e.pNewEnd.oninput();
    const prepare=async()=>{
      const stage=action('Подготовить перенос');await Promise.all([stage(),stage()]);
      assert.deepEqual(s.intentCounts(),[0,1],e.pTimeDiff.textContent);assert.deepEqual(s.posts,[]);
      assert.match(e.pTimeDiff.textContent,/a@example.invalid.*Eastern Standard Time.*05:00 UTC-05:00.*06:00 UTC-05:00.*05:15 UTC-04:00.*06:45 UTC-04:00.*Без приглашений/);
      return action('Сохранить время');
    };
    const old=await prepare();action('Назад')();await old();assert.deepEqual(s.intentCounts(),[0,0]);
    const save=await prepare();await old();assert.deepEqual(s.intentCounts(),[0,1]);
    const mark=wire.length,strict=wire.slice(mark-3);
    assert.deepEqual(strict.map(r=>r.op),inspection);
    for(const {xml} of strict)assert.match(xml,/:EffectiveRights"/);
    assert.match(strict[2].xml,/calendar:StartTimeZone/);assert.match(strict[2].xml,/calendar:EndTimeZone/);
    await Promise.all([save(),save()]);await save();
    assert.deepEqual(s.posts,[s.timePost]);assert.deepEqual(s.intentCounts(),[0,0]);
    assert.deepEqual(wire.slice(mark,mark+3),strict);
    assert.deepEqual(s.requests,[...inspection,...inspection,...inspection,...inspection,'UpdateItem',...(mode.startsWith('разрыв')?[]:['GetItem'])]);
    assert.equal(s.event.location,'Зал');assert.equal(s.event.subject,before);
    assert.equal(e.pSubject.value,'Черновик создания');assert.equal(e.pStart.value,'2030-08-02T20:00');
    if(mode==='успех'){
      assert.match(e.pBrowseStatus.textContent,/Время сохранено и проверено/);
      assert.deepEqual(s.trace,['резерв','UpdateItem','разбор UpdateItem','GetItem','разбор GetItem','освобождение']);
      assert.deepEqual(await s.journal(),other);return;
    }
    assert.match(e.pBrowseStatus.textContent,/неизвестен.*Не повторяйте/);
    assert.deepEqual(await s.journal(),s.timePost.log.entries);
    const snapshot=s.snapshot(),next=await card('перезапуск','162.0',snapshot),n=next.wire.length;
    await placeClick(next.e.pTimeReconcileActions,'Проверить сохранение времени')();
    const text=next.e.pTimeReconcileStatus.textContent;
    assert.match(text,mode==='разрыв до применения'?/Версия события не изменилась/:mode==='разрыв после применения'?/Время соответствует запрошенному изменению/:/Событие изменилось иначе/);
    assert.match(text,/Сохранение не подтверждено\. Не повторяйте/);
    await next.button('Подготовить сохранение')();
    assert.deepEqual(next.intentCounts(),[0,0]);assert.deepEqual(next.snapshot(),snapshot);
    assert.deepEqual(next.wire.slice(n),strict);assert.deepEqual(next.posts,[]);assert.deepEqual(next.trace,[]);
  });
}
for(const [index,target] of ['основная папка','выбранная папка','событие'].entries())for(const right of ['Read','Modify']){
  test(`Перенос из карточки: после подготовки отозвано ${right} — ${target}`,async()=>{
    const s=await card('успех','162.0',{event:{zone:zoneName}}),{e,wire}=s;
    const saved=s.snapshot(),action=label=>placeClick(e.pTimeActions,label);
    e.pStart.value='2030-08-02T20:00';e.pEnd.value='2030-08-02T21:00';e.pLocation.value='Черновик места';
    e.pNewStart.value='2030-07-04T05:15';e.pNewStart.oninput();
    e.pNewEnd.value='2030-07-04T06:45';e.pNewEnd.oninput();
    await action('Подготовить перенос')();
    const save=action('Сохранить время'),[token]=s.timeTokens;
    assert.match(token,/^personal-edit:/);assert.deepEqual(s.intentCounts(),[0,1]);
    assert.deepEqual(s.requests,[...inspection,...inspection]);
    const mark=wire.length,strict=wire.slice(inspection.length);
    assert.doesNotMatch(strict[0].xml,/<t:Mailbox>/);
    assert.ok(strict[1].xml.includes(`<t:EmailAddress>${owner}</t:EmailAddress>`));
    assert.ok(strict[2].xml.includes(`<t:ItemId Id="${id}"`));
    for(const {xml} of strict)assert.match(xml,/:EffectiveRights"/);
    s.denied.set(strict[index].xml,right);
    await save();
    assert.deepEqual(s.timeConfirms,[[token]]);assert.deepEqual(s.intentCounts(),[0,0]);
    assert.deepEqual(wire.slice(mark),strict.slice(0,index+1));
    const io=s.io();
    await assert.rejects(s.api.personalTimeConfirm(token),{code:'PreviewExpired'});
    assert.deepEqual(s.io(),io);assert.deepEqual(s.posts,[]);assert.deepEqual(s.snapshot(),saved);
    assert.deepEqual(s.trace,['неизвестно']);
    assert.match(e.pBrowseStatus.textContent,/неизвестен.*Не повторяйте/);
    assert.doesNotMatch(e.pBrowseStatus.textContent,/Время сохранено/i);
    assert.deepEqual([e.pSubject.value,e.pLocation.value,e.pStart.value,e.pEnd.value],
      ['Черновик создания','Черновик места','2030-08-02T20:00','2030-08-02T21:00']);
  });
}
for(const version of ['163.0','164.0'])test(`Перенос запрещён: ${version}`,async()=>{
  const s=await card('просмотр',version,{event:{zone:zoneName}});
  assert.deepEqual(s.e.pTimeActions.children,[]);assert.equal(s.e.pTimeReconcileActions.children[0].hidden,true);
  await assert.rejects(s.api.personalTimeStage(key,id,start,end,zoneName,'2030-07-04T05:15','2030-07-04T06:45',s.view().revision),{code:'BETA_READONLY'});
  assert.deepEqual(s.requests,inspection);assert.deepEqual(s.posts,[]);assert.deepEqual(s.intentCounts(),[0,0]);
});

function boot(mode,trace,version,restore,race){
  const files=new Map(),posts=[],requests=[],wire=[],denied=new Map();
  let reads=0,credentials=0,journalReads=0;
  const IOUtils={exists:async path=>{reads++;return files.has(path);},stat:async path=>{reads++;return {size:files.get(path).length};},
    readJSON:async path=>{reads++;journalReads++;return JSON.parse(files.get(path));},
    async write(path,data){
      race?.writes.push({path,log:JSON.parse(Buffer.from(data))});
      files.set(path,Buffer.from(data));
      trace.push(JSON.parse(files.get(path)).entries[alias]?'резерв':'освобождение');
    }};
  const env=vm.createContext({URL,Intl,IOUtils,PathUtils:{join:(...parts)=>parts.join('/')},
    Date:class extends Date{static now(){return now;}},
    Services:{appinfo:{version},vc:{compare:(a,b)=>parseInt(a,10)-parseInt(b,10)},
      wm:{getMostRecentWindow:()=>({TextEncoder})}},
    ChromeUtils:{importESModule:()=>({ExtensionUtils:{ExtensionError:class extends Error{}},
      ExtensionCommon:{ExtensionAPI:class{},EventManager:class{api(){}}}})}});
  vm.runInContext(runtime,env,{filename:'xpi/api.js'});
  const {Ews,OccurrenceController}=env.makeEwsRuntime(URL);
  const box={key,email:owner,hash:hash(key),gen:1,ready:true,c:{getProperty:()=>false},
    rows:[{id,ck:'v',title:before,a:start,b:end,itemType:'Single',dateOnly:false,cancelled:false,guests:[],organizer:null}]};
  const reader=Object.assign(new env.ewsReader(),{E:Ews,cacheDir:'profile',ensure:async()=>{},
    cfg:{domains:[]},bindings:new Map([[key,box]])});
  const path=reader.journalFile(box),log=entries=>({version:1,owner:box.hash,entries});
  files.set(path,Buffer.from(restore?.bytes??JSON.stringify(log(other))));
  const journal=b=>JSON.parse(files.get(reader.journalFile(b)));
  const event={ck:'v',subject:before,location:'Зал',...restore?.event};
  Object.assign(box.rows[0],{ck:event.ck,a:event.start??start,b:event.end??end});
  if(event.allDay)Object.assign(box.rows[0],{dateOnly:true,startTz:event.zone,a:restore.dates?.start??spring.start,b:restore.dates?.end??spring.end});
  if(race){
    const second={...box,key:'b',hash:hash('b'),email:'b@example.invalid',rows:[{...box.rows[0],ck:'vb'}]};
    if(race.calendar)second.c=race.calendar;
    reader.bindings.set(second.key,second);
    race.paths=[path,reader.journalFile(second)];
    assert.notEqual(...race.paths);
    files.set(race.paths[1],Buffer.from(JSON.stringify({version:1,owner:second.hash,entries:other})));
    race.bytes=()=>race.paths.map(p=>Buffer.from(files.get(p)));
    race.xml=ck=>Ews.wrap(`<m:DeleteItem DeleteType="MoveToDeletedItems" SendMeetingCancellations="SendToNone"><m:ItemIds><t:ItemId Id="one" ChangeKey="${ck}"/></m:ItemIds></m:DeleteItem>`);
  }
  if(restore?.noRow)box.rows=[];
  const snapshot=()=>({bytes:Buffer.from(files.get(path)),event:{...event}});
  const detailsPost=location=>{
    const field=locationBody(location).split('<t:Updates>')[1].split('</t:Updates>')[0];
    const xml=Ews.wrap(update.replace('</t:Updates>',field+'</t:Updates>'));
    return {op:'UpdateItem',xml,log:log({...other,[alias]:{...pending[alias],personalOp:'details',target:hash(JSON.stringify([after,location]))}})};
  };
  const categoriesPost=clear=>{
    const field=clear?'<t:DeleteItemField><t:FieldURI FieldURI="item:Categories"/></t:DeleteItemField>':
      '<t:SetItemField><t:FieldURI FieldURI="item:Categories"/><t:CalendarItem><t:Categories>'+
      '<t:String>План, А; Б &amp; В</t:String><t:String>Дело</t:String></t:Categories></t:CalendarItem></t:SetItemField>';
    return {op:'UpdateItem',xml:Ews.wrap(update.replace(/<t:SetItemField>.*<\/t:SetItemField>/,field)),
      log:log({...other,[alias]:{...pending[alias],personalOp:'categories',target:hash(clear?'[]':'["План, А; Б & В","Дело"]')}})};
  };
  const sensitivityPost={op:'UpdateItem',xml:Ews.wrap(update.replaceAll('Subject','Sensitivity').replace('Новая &amp; тема','Confidential')),
    log:log({...other,[alias]:{...pending[alias],personalOp:'sensitivity',target:hash('Confidential')}})};
  const reminderPost=value=>{
    const field=(k,v)=>`<t:SetItemField><t:FieldURI FieldURI="item:${k}"/><t:CalendarItem><t:${k}>${v}</t:${k}></t:CalendarItem></t:SetItemField>`;
    const fields=value==='off'?field('ReminderIsSet','false'):field('ReminderIsSet','true')+field('ReminderMinutesBeforeStart',value);
    return {op:'UpdateItem',xml:Ews.wrap(update.replace(/<t:SetItemField>.*<\/t:SetItemField>/,fields)),
      log:log({...other,[alias]:{...pending[alias],personalOp:'reminder',target:hash(value)}})};
  };
  const busyPost={op:'UpdateItem',xml:Ews.wrap(update.replace(/<t:SetItemField>.*<\/t:SetItemField>/,
    '<t:SetItemField><t:FieldURI FieldURI="calendar:LegacyFreeBusyStatus"/>'+
    '<t:CalendarItem><t:LegacyFreeBusyStatus>Free</t:LegacyFreeBusyStatus></t:CalendarItem></t:SetItemField>')),
    log:log({...other,[alias]:{...pending[alias],personalOp:'busy',target:hash('Free')}})};
  const timePost={op:'UpdateItem',xml:Ews.wrap(timeBody()),
    log:log({...other,[alias]:{...pending[alias],personalOp:'time',target:hash(JSON.stringify([zoneName,movedStart,movedEnd]))}})};
  const daysPost={op:'UpdateItem',xml:timePost.xml.replace(movedStart,'2025-11-02T04:00:00.000Z').replace(movedEnd,'2025-11-03T05:00:00.000Z'),
    log:log({...other,[alias]:{...pending[alias],personalOp:'days',target:hash(JSON.stringify([zoneName,autumn.start,autumn.end]))}})};
  const locationPost=value=>({op:'UpdateItem',xml:Ews.wrap(locationBody(value)),
    log:log({...other,[alias]:{...pending[alias],personalOp:'location',target:hash(value)}})});
  const node=namespaceURI=>(localName,value=[],attrs={})=>({namespaceURI,localName,
    children:Array.isArray(value)?value:[],textContent:typeof value==='string'?value:'',getAttribute:k=>attrs[k]??null});
  const T=node(Ews.t),M=node(Ews.m),S=node(Ews.soap);
  const parser={parseFromString(reply){
    const {op,modify,ck,subject,revoked,mail,missing,includeBody}=JSON.parse(reply);
    if(posts.length)trace.push('разбор '+op);
    const rights=modify?[T('EffectiveRights',[T('Read',String(revoked!=='Read')),T('Modify',String(revoked!=='Modify')),
      ...(mode==='проверка удаления'?[T('Delete',String(revoked!=='Delete'))]:[])])]:[];
    const item=T('ItemId',[],{Id:op==='UpdateItem'&&mode==='чужой ответ'?'other':id,ChangeKey:ck});
    const data=op==='GetFolder'?M('Folders',[T('CalendarFolder',[
      T('FolderId',[],{Id:'cal'}),T('FolderClass','IPF.Appointment'),...rights])]):
      M('Items',[T('CalendarItem',op==='UpdateItem'?[item]:[
        item,T('ParentFolderId',[],{Id:'cal'}),T('CalendarItemType','Single'),T('IsMeeting','false'),
        T('IsRecurring','false'),T('IsCancelled','false'),T('IsAllDayEvent',String(!!event.allDay)),T('Subject',subject),
        ...(event.description===undefined||!includeBody?[]:[T('Body',race?.descriptions?.[mail]??event.description,{BodyType:'Text',IsTruncated:'false',...event.bodyAttrs})]),
        ...(event.sensitivity===undefined?[]:[T('Sensitivity',event.sensitivity)]),
        ...(event.categories===undefined?[]:[T('Categories',event.categories.map(c=>T('String',c)))]),
        ...(event.flag===undefined?[]:[T('ReminderIsSet',event.flag)]),
        ...(event.minutes===undefined?[]:[T('ReminderMinutesBeforeStart',event.minutes)]),
        ...(Object.hasOwn(event,'busy')?[T('LegacyFreeBusyStatus',event.busy)]:[]),
        ...(event.location===''?[]:[T('Location',event.location)]),T('Start',event.start??start),T('End',event.end??end),...rights,
        ...(event.zone?[T('StartTimeZone',[],{Id:event.zone}),...(event.endZone===null?[]:[T('EndTimeZone',[],{Id:event.endZone||event.zone})])]:[]),
        T('Organizer',[T('Mailbox',[T('EmailAddress',mail),T('RoutingType','SMTP')])])])]);
    const msg=missing?M('GetItemResponseMessage',[M('ResponseCode','ErrorItemNotFound')],{ResponseClass:'Error'}):
      M(op+'ResponseMessage',[M('ResponseCode','NoError'),data],{ResponseClass:'Success'});
    return {documentElement:S('Envelope',[S('Body',[M(op+'Response',[M('ResponseMessages',[msg])])])])};
  }};
  reader.meet=new OccurrenceController({hash,uuid:randomUUID,binding:k=>reader.bindings.get(k)??null,
    offline:()=>false,ownerStillMatches:()=>true,credentials:async()=>{credentials++;return {};},parser:()=>parser,refresh(){},
    readJournal:b=>reader.readJournal(b),saveJournal:(b,e)=>reader.saveJournal(b,e),
    async call(b,auth,op,xml){
      race?.calls.push({key:b.key,op,xml});
      requests.push(op);
      wire.push({op,xml});
      if(op==='GetItem'&&restore?.hold){
        const hold=restore.hold;delete restore.hold;
        hold.enter();await hold.reply;
      }
      if(op!=='GetFolder'&&op!=='GetItem'){
        // Снимок до эффекта: ошибки транспорта перехватывает сам контроллер.
        posts.push({op,xml,log:journal(b)});trace.push(op);
        if(race&&op==='DeleteItem'&&b===box&&xml===race.xml('v')){
          event.moved=true;
          race.enter();await race.reply;
          throw Error('Разрыв после перемещения');
        }
        if(op!=='UpdateItem'||mode==='разрыв до применения')throw Error('Разрыв');
        if(xml===locationPost('').xml)Object.assign(event,{ck:'v2',location:''});
        else if(xml===locationPost(office).xml)Object.assign(event,{ck:'v2',location:office});
        else if(xml===detailsPost('').xml)Object.assign(event,{ck:'v2',subject:after,location:''});
        else if(xml===detailsPost(office).xml)Object.assign(event,{ck:'v2',subject:after,location:office});
        else if(xml===Ews.wrap(update))Object.assign(event,{ck:'v2',subject:after});
        else if(xml===reminderPost('30').xml)Object.assign(event,{ck:'v2',flag:'1',minutes:'30'});
        else if(xml===reminderPost('0').xml)Object.assign(event,{ck:'v2',flag:'1',minutes:'0'});
        else if(xml===reminderPost('off').xml)Object.assign(event,{ck:'v2',flag:'0'});
        else if(xml===categoriesPost(true).xml){delete event.categories;event.ck='v2';}
        else if(xml===categoriesPost(false).xml)Object.assign(event,{ck:'v2',categories:['План, А; Б & В','Дело']});
        else if(xml===sensitivityPost.xml)Object.assign(event,{ck:'v2',sensitivity:'Confidential'});
        else if(xml===busyPost.xml)Object.assign(event,{ck:'v2',busy:'Free'});
        else if(event.allDay&&xml===daysPost.xml)Object.assign(event,movedDay);
        else if(xml===timePost.xml){
          Object.assign(event,{ck:'v2',start:movedStart.replace('.000Z','Z'),end:movedEnd.replace('.000Z','+00:00')});
          if(mode==='подмена зоны')event.endZone='America/New_York';
          if(mode==='подмена окончания')event.end='2030-07-04T10:46:00Z';
          if(mode==='подмена начала')event.start='2030-07-04T09:16:00Z';
        }else throw Error('Неожиданный UpdateItem');
        if(mode==='разрыв после применения')throw Error('Разрыв');
      }else if(posts.length)trace.push(op);
      const modify=xml.includes(`FieldURI="${op==='GetFolder'?'folder':'item'}:EffectiveRights"`);
      const subject=op==='GetItem'&&posts.length&&mode==='другая тема'?'Иная':event.subject;
      return JSON.stringify({op,modify,ck:b===box?event.ck:b.rows[0].ck,subject,revoked:denied.get(xml)??denied.get(op),
        includeBody:!restore?.projectBody||xml.includes('FieldURI="item:Body"'),
        mail:b.email,missing:b===box&&event.moved&&op==='GetItem'});
    }});
  const api=reader.getAPI({}).ewsReader;
  function client(){
  const recovery=[],detailsChecks=[],daysStages=[],daysTokens=[],daysConfirms=[],daysDiscards=[],daysReconciles=[];
  const busyStages=[],busyTokens=[],busyConfirms=[],busyDiscards=[];
  const reminder={stages:[],tokens:[],confirms:[],discards:[]};
  const sensitivity={stages:[],tokens:[],confirms:[],discards:[]};
  const categories={stages:[],tokens:[],confirms:[],discards:[]};
  const details={stages:[],tokens:[],confirms:[],discards:[]};
  const descriptionChecks=[],descriptionStages=[],descriptionDiscards=[];
  const stages=[],tokens=[],confirms=[],discards=[],reconciles=[],deleteConfirms=[],deleteReconciles=[];
  let view;
  const browser={ewsReader:{...api}},timeTokens=[],timeConfirms=[],deleteChecks=[],deleteStages=[],deleteTokens=[],deleteDiscards=[];
  // Только журналируем существующие методы API, не добавляя отсутствующие.
  for(const name of ['personalInspect','personalSubjectStage','personalSubjectConfirm','personalSubjectDiscard','personalSubjectReconcile',
    'personalEditPending','personalLocationReconcile','personalTimeReconcile','personalDeletePending',...detailsAPI,...descriptionAPI,
    ...busyAPI.slice(1),...reminderAPI.slice(1),...sensitivityAPI.slice(1),...categoriesAPI.slice(1),
    'personalDaysStage','personalDaysConfirm','personalDaysDiscard','personalDaysReconcile',
    'personalTimeStage','personalTimeConfirm','personalDeleteCheck','personalDeleteStage','personalDeleteDiscard','personalDeleteConfirm','personalDeleteReconcile']){
    if(typeof api[name]!=='function')continue;
    browser.ewsReader[name]=(...args)=>{
      if(name==='personalCategoriesStage')categories.stages.push(args);
      if(name==='personalCategoriesConfirm')categories.confirms.push(args);
      if(name==='personalCategoriesDiscard')categories.discards.push(args);
      if(name==='personalSensitivityStage')sensitivity.stages.push(args);
      if(name==='personalSensitivityConfirm')sensitivity.confirms.push(args);
      if(name==='personalSensitivityDiscard')sensitivity.discards.push(args);
      if(name==='personalReminderStage')reminder.stages.push(args);
      if(name==='personalReminderConfirm')reminder.confirms.push(args);
      if(name==='personalReminderDiscard')reminder.discards.push(args);
      if(name==='personalBusyStage')busyStages.push(args);
      if(name==='personalBusyConfirm')busyConfirms.push(args);
      if(name==='personalBusyDiscard')busyDiscards.push(args);
      if(name==='personalDaysStage')daysStages.push(args);
      if(name==='personalDaysConfirm')daysConfirms.push(args);
      if(name==='personalDaysDiscard')daysDiscards.push(args);
      if(name==='personalDaysReconcile')daysReconciles.push(args);
      if(name==='personalDeleteCheck')deleteChecks.push(args);
      if(name==='personalDeleteStage')deleteStages.push(args);
      if(name==='personalDeleteConfirm')deleteConfirms.push(args);
      if(name==='personalDeleteReconcile')deleteReconciles.push(args);
      if(name==='personalDeleteDiscard')deleteDiscards.push(args);
      if(name==='personalSubjectStage')stages.push(args);
      if(name==='personalSubjectConfirm')confirms.push(args);
      if(name==='personalTimeConfirm')timeConfirms.push(args);
      if(name==='personalSubjectDiscard')discards.push(args);
      if(name==='personalSubjectReconcile')reconciles.push(args);
      const result=api[name](...args);
      if(name==='personalDetailsCheck')detailsChecks.push({args,result});
      if(name==='personalDescriptionCheck')descriptionChecks.push({args,result});
      if(name==='personalDescriptionStage')descriptionStages.push({args,result});
      if(name==='personalDescriptionDiscard')descriptionDiscards.push({args,result});
      if(name==='personalDetailsStage'){
        details.stages.push(args);result.then(v=>details.tokens.push(v?.token),()=>{});
      }
      if(name==='personalDetailsConfirm')details.confirms.push(args);
      if(name==='personalDetailsDiscard')details.discards.push(args);
      if(/Pending$|Reconcile$/.test(name))recovery.push({name,args,result});
      if(name==='personalCategoriesStage')result.then(v=>categories.tokens.push(v?.token),()=>{});
      if(name==='personalSensitivityStage')result.then(v=>sensitivity.tokens.push(v?.token),()=>{});
      if(name==='personalReminderStage')result.then(v=>reminder.tokens.push(v?.token),()=>{});
      if(name==='personalBusyStage')result.then(v=>busyTokens.push(v?.token),()=>{});
      if(name==='personalDaysStage')result.then(v=>daysTokens.push(v?.token),()=>{});
      if(name==='personalInspect')result.then(v=>{view=v;},()=>{});
      if(name==='personalSubjectStage')result.then(v=>tokens.push(v?.token),()=>{});
      if(name==='personalDeleteStage')result.then(v=>deleteTokens.push(v.token),()=>{});
      if(name==='personalTimeStage')result.then(v=>timeTokens.push(v?.token),()=>{});
      return result;
    };
  }
  return {browser,api,client,deleteConfirms,deleteReconciles,stages,tokens,confirms,discards,reconciles,requests,wire,event,posts,view:()=>view,snapshot,locationPost,timePost,detailsPost,
    recovery,details,detailsChecks,descriptionChecks,descriptionStages,descriptionDiscards,daysPost,daysStages,daysTokens,daysConfirms,daysDiscards,daysReconciles,
    categories,categoriesPost,sensitivity,sensitivityPost,reminder,reminderPost,busyPost,busyStages,busyTokens,busyConfirms,busyDiscards,
    controller:reader.meet,checkDeletion:revision=>reader.meet.personalDeleteCheck(key,id,revision),
    denied,timeTokens,timeConfirms,deleteChecks,deleteStages,deleteTokens,deleteDiscards,row:box.rows[0],intentCounts:()=>[reader.meet.previews.size,reader.meet.personalEdits.size],
    io:()=>[credentials,reads,requests.length,trace.length],journalReads:()=>journalReads,
    expected:{op:'UpdateItem',xml:Ews.wrap(update),log:log(pending)},journal:()=>reader.readJournal(box)};
  }
  return client();
}

async function card(mode,version='162.0',restore){
  const trace=[],s=boot(mode,trace,version,restore);
  const result=await openPage(s,trace,key);
  assert.deepEqual(s.requests,inspection);
  return result;
}
async function personalTab(s,trace,mailbox,daysAdapter=null,reminderAdapter=null,sensitivityAdapter=null,categoriesAdapter=null,detailsAdapter=null){
  const e={};
  function element(tag){return {tag,value:'',hidden:false,disabled:false,dataset:{},textContent:'',children:[],
    append(...nodes){this.children.push(...nodes);},replaceChildren(...nodes){this.children=nodes;},
    setAttribute(k,v){this[k]=v;},removeAttribute(k){delete this[k];},addEventListener(){},querySelectorAll(){return [];},querySelector(){return null;}};}
  for(const [markup,tag,id] of html.matchAll(/<(\w+)\b[^>]*\bid="([^"]+)"[^>]*>/g))
    e[id]={...element(tag),id,hidden:/\bhidden\b/.test(markup),disabled:/\bdisabled\b/.test(markup)};
  e.pBrowse.append(e.pDetail,e.pReminderDraft,e.pSensitivityDraft,e.pCategoriesDraft,e.pBusyDraft);
  e.pBrowse.append(e.pSubjectDraft,e.pLocationDraft,e.pCheckDetails,e.pDetailsDiff);
  e.pSubjectDraft.append(e.pNewSubject);
  e.pLocationDraft.append(e.pLocationHint,e.pNewLocation,e.pClearLocation,e.pCheckLocation,e.pLocationActions,e.pLocationDiff);
  e.pCategoriesDraft.append(e.pEditCategoriesHint,e.pEditCategories,e.pCheckCategories,e.pCategoriesDiff);
  e.pSensitivityDraft.append(e.pEditSensitivityHint,e.pEditSensitivity,e.pCheckSensitivity,e.pSensitivityDiff);
  e.pReminderDraft.append(e.pEditReminderHint,e.pReminderMode,e.pReminderMinutes,e.pCheckReminder,e.pReminderDiff);
  e.pBusyDraft.append(e.pBusyHint,e.pNewBusy,e.pCheckBusy,e.pBusyDiff);
  e.pAttachments.querySelector=()=>element('button');
  let status='';
  Object.defineProperty(e.pBrowseStatus,'textContent',{get:()=>status,set(value){
    status=value;
    if(/сохранена/i.test(value))trace.push('успех');
    if(/неизвест/i.test(value))trace.push('неизвестно');
  }});
  const document={getElementById:id=>e[id],createElement:element,querySelectorAll:q=>Object.values(e)
    .filter(x=>q==='button'?x.tag==='button':/^(select|textarea|input)$/.test(x.tag)&&x!==e.owner)};
  const ui={bind(){},clearResults(){},reset(){}};
  const init='const personalBrowser=bindPersonalBrowser();';
  const script=detailsAdapter?page.replace(init,'const personalBrowser=bindPersonalBrowser(undefined,undefined,undefined,undefined,undefined,undefined,undefined,detailsAdapter);'):
    categoriesAdapter?page.replace(init,'const personalBrowser=bindPersonalBrowser(undefined,undefined,undefined,undefined,undefined,undefined,categoriesAdapter);'):
    sensitivityAdapter?page.replace(init,'const personalBrowser=bindPersonalBrowser(undefined,undefined,undefined,undefined,undefined,sensitivityAdapter);'):
    reminderAdapter?page.replace(init,'const personalBrowser=bindPersonalBrowser(undefined,undefined,undefined,undefined,reminderAdapter);'):daysAdapter?page.replace(init,'const personalBrowser=bindPersonalBrowser(undefined,undefined,daysAdapter);'):page;
  if(daysAdapter||reminderAdapter||sensitivityAdapter||categoriesAdapter||detailsAdapter)assert.notEqual(script,page);
  await vm.runInNewContext(script,{document,daysAdapter,reminderAdapter,sensitivityAdapter,categoriesAdapter,detailsAdapter,location:{hash:''},browser:s.browser,
    PlannerUI:ui,OrganizerUI:ui,RosterUI:ui},{filename:'xpi/meetings.js'});
  e.owner.value=mailbox;await e.owner.onchange();await e.tabPersonal.onclick();
  return e;
}
async function openPage(s,trace,mailbox,daysAdapter=null,reminderAdapter=null,sensitivityAdapter=null,categoriesAdapter=null,detailsAdapter=null){
  const e=await personalTab(s,trace,mailbox,daysAdapter,reminderAdapter,sensitivityAdapter,categoriesAdapter,detailsAdapter);
  e.pSubject.value='Черновик создания';
  await e.pList.onclick();
  const option=e.pCandidate.children.find(x=>x.value===id);
  assert.ok(option,e.pBrowseStatus.textContent);assert.ok(option.textContent.includes(before));
  e.pCandidate.value=option.value;e.pCandidate.onchange();
  async function open(){
    assert.ok(!e.pOpen.disabled);await e.pOpen.onclick();
    assert.ok(!e.pDetail.hidden&&!e.pSubjectDraft.hidden,e.pBrowseStatus.textContent);
    assert.match(s.view().revision,/^[a-f0-9]{64}$/);assert.equal(e.pNewSubject.value,before);
    e.pNewSubject.value=' '+after+' ';e.pNewSubject.oninput();
  }
  await open();
  function button(label){
    const b=e.pSubjectActions.children.find(x=>x.textContent===label);
    assert.ok(b&&!b.disabled,label+': '+e.pSubjectDiff.textContent);assert.equal(b.type,'button');return b.onclick;
  }
  return {...s,e,trace,open,button};
}

for(const timing of ['одновременно','при удержанном ответе'])
test(`Один getAPI: две карточки подтверждают ${timing}, тот же ID в другом ящике`,async()=>{
  const trace=[],race={calls:[],writes:[]};
  const entered=new Promise(resolve=>{race.enter=resolve;});
  race.reply=new Promise(resolve=>{race.release=resolve;});
  const s=boot('проверка удаления',trace,'162.0',null,race);
  const first=await openPage(s,trace,key),second=await openPage(s.client(),trace,key);
  const log=(k,ck)=>({version:1,owner:hash(k),entries:{...other,
    [hash(JSON.stringify(['personal-edit-lock-v1',hash(k),id]))]:{
      state:'pending',at:now,personalOp:'delete',item:id,ck,target:hash('MoveToDeletedItems')}}});
  const logs=[log(key,'v'),log('b','vb')],initial=race.bytes();
  const attempts=()=>race.calls.filter(r=>!inspection.includes(r.op));
  const expected=[{key,op:'DeleteItem',xml:race.xml('v')},{key:'b',op:'DeleteItem',xml:race.xml('vb')}];
  async function prepare(page,k){
    const n=race.calls.length;
    await placeClick(page.e.pBrowse,'Предпросмотр перемещения в «Удалённые»')();
    assert.deepEqual(page.deleteStages,[[k,id,page.view().revision]]);
    assert.equal(page.deleteTokens.length,1);
    const [token]=page.deleteTokens,strict=race.calls.slice(n);
    assert.match(token,/^personal-edit:/);
    assert.deepEqual(strict.map(r=>r.op),inspection);
    assert.ok(strict.every(r=>r.key===k&&r.xml.includes(':EffectiveRights"')));
    assert.ok(strict[1].xml.includes(`<t:EmailAddress>${k}@example.invalid</t:EmailAddress>`));
    return {token,strict,move:placeClick(page.e.pBrowse,'Переместить в «Удалённые»')};
  }
  const a=await prepare(first,key),loser=await prepare(second,key);
  assert.notEqual(a.token,loser.token);assert.deepEqual(a.strict,loser.strict);
  assert.deepEqual(s.intentCounts(),[0,2]);assert.deepEqual(attempts(),[]);assert.deepEqual(race.writes,[]);
  const mark=race.calls.length,winning=a.move();
  let losing=timing==='одновременно'?loser.move():null,third,b,saved;
  try{
    await Promise.race([entered,winning.then(()=>assert.fail('Нет отложенного DeleteItem'))]);
    losing??=loser.move();
    assert.equal(await Promise.race([losing.then(()=>true),new Promise(resolve=>setImmediate(()=>resolve(false)))]),true,'Второе подтверждение не ждёт ответа первого');
    assert.deepEqual(first.deleteConfirms,[[a.token]]);assert.deepEqual(second.deleteConfirms,[[loser.token]]);
    assert.match(first.e.pBrowseStatus.textContent,/Отправляем/);
    assert.match(second.e.pBrowseStatus.textContent,/неизвестен.*Не повторяйте/);
    assert.deepEqual(race.calls.slice(mark),[...a.strict,expected[0]]);
    assert.equal(s.event.moved,true);assert.deepEqual(s.intentCounts(),[0,0]);
    assert.deepEqual(s.posts,[{op:'DeleteItem',xml:expected[0].xml,log:logs[0]}]);
    const [reserved,untouched]=race.bytes();
    assert.deepEqual(JSON.parse(reserved),logs[0]);assert.deepEqual(untouched,initial[1]);
    // Пока ответ A удерживается, B не должен видеть его резерв или ждать его блокировку.
    third=await openPage(s.client(),trace,'b');
    await third.e.pPendingList.onclick();
    assert.match(third.e.pPendingStatus.textContent,/в списке нет/);
    const n=race.calls.length;
    await assert.rejects(s.api.personalDeleteReconcile('b',id),{code:'Uncertain'});
    assert.equal(race.calls.length,n);
    b=await prepare(third,'b');
    assert.ok(![a.token,loser.token].includes(b.token));
    const start=race.calls.length;await b.move(); // В B разрыв до эффекта.
    assert.deepEqual(third.deleteConfirms,[[b.token]]);
    assert.deepEqual(race.calls.slice(start),[...b.strict,expected[1]]);
    saved=race.bytes();assert.deepEqual(saved[0],reserved);assert.deepEqual(JSON.parse(saved[1]),logs[1]);
  }finally{race.release();await Promise.all([winning,losing]);}
  assert.match(first.e.pBrowseStatus.textContent,/неизвестен.*Не повторяйте/);
  const io=s.io();await loser.move();await a.move();
  assert.deepEqual(second.deleteConfirms,[[loser.token]]);assert.deepEqual(first.deleteConfirms,[[a.token]]);
  for(const {token} of [loser,a,b])await assert.rejects(s.api.personalDeleteConfirm(token),{code:'PreviewExpired'});
  assert.deepEqual(s.io(),io);assert.deepEqual(s.intentCounts(),[0,0]);
  for(const [page,k,strict,outcome] of [[second,key,a.strict,/не найдено/],[third,'b',b.strict,/не изменилось/]]){
    const {e}=page,n=race.calls.length;
    await e.pPendingList.onclick();assert.match(e.pPendingStatus.textContent,/перемещений: 1\./);
    e.pPendingChoice.value=e.pPendingChoice.children[1].value;e.pPendingChoice.onchange();
    assert.equal(e.pPendingCheck.disabled,false);await e.pPendingCheck.onclick();
    assert.deepEqual(page.deleteReconciles,[[k,id]]);assert.deepEqual(race.calls.slice(n),strict);
    assert.match(e.pPendingStatus.textContent,outcome);
    assert.match(e.pPendingStatus.textContent,/Перенос не подтверждён\. Перенос не повторялся/);
    assert.deepEqual(race.bytes(),saved);
  }
  assert.deepEqual(attempts(),expected);
  assert.deepEqual(race.writes,logs.map((log,i)=>({path:race.paths[i],log})));
  assert.deepEqual(s.posts,expected.map(({op,xml},i)=>({op,xml,log:logs[i]})));
});

test('Предпросмотр из карточки: чтение, один токен, точный отзыв, без записи',async()=>{
  const s=await card('проверка удаления'),{e,wire}=s,revision=s.view().revision,snapshot=s.snapshot();
  const n=wire.length;await s.checkDeletion(revision);const expected=wire.slice(n);
  assert.deepEqual(expected.map(x=>x.op),inspection);
  const visible=()=>e.pBrowse.children.filter(x=>!x.hidden);
  const show=()=>visible().find(x=>x.type==='button'&&/Предпросмотр.*Удалённые/.test(x.textContent));
  const detail=()=>visible().find(x=>x.id==='pDeleteReview').textContent;
  for(const {xml} of expected)s.denied.set(xml,'Modify');
  const button=show();assert.ok(button&&!button.disabled);const open=button.onclick;
  const mark=wire.length;await Promise.all([open(),open()]);
  assert.deepEqual(s.deleteStages,[[key,id,revision]]);assert.deepEqual(wire.slice(mark),expected);
  assert.deepEqual(s.intentCounts(),[0,1]);assert.equal(s.deleteTokens.length,1);
  const [token]=s.deleteTokens;assert.match(token,/^personal-edit:/);
  assert.match(detail(),/Ящик: a@example.invalid.*Тема: Старая.*2030.*Ничего не удалено/);
  assert.ok(!detail().includes(token));assert.deepEqual(s.posts,[]);assert.deepEqual(s.snapshot(),snapshot);
  const back=visible().find(x=>x.textContent==='Назад');assert.ok(back&&!back.disabled);
  const close=back.onclick;close();close();await open();
  assert.deepEqual(s.deleteDiscards,[[token]]);assert.deepEqual(s.intentCounts(),[0,0]);
  assert.equal(detail(),'');assert.equal(await s.api.personalDeleteDiscard(token),false);
  assert.deepEqual(wire.slice(mark),expected);assert.deepEqual(s.deleteStages,[[key,id,revision]]);
  s.denied.set(expected[1].xml,'Delete');const retry=wire.length;await show().onclick();
  assert.match(detail(),/Не удалось.*Ничего не удалено/);assert.deepEqual(wire.slice(retry),expected.slice(0,2));
  assert.deepEqual(s.deleteTokens,[token]);assert.deepEqual(s.intentCounts(),[0,0]);
  assert.deepEqual(s.posts,[]);assert.deepEqual(s.trace,[]);assert.deepEqual(s.snapshot(),snapshot);
  assert.equal(e.pSubject.value,'Черновик создания');assert.equal(e.pNewSubject.value,' '+after+' ');
});

test('Проверка из карточки: версия, Read и Delete без записи и намерения',async()=>{
  const s=await card('проверка удаления'),{e,wire}=s,revision=s.view().revision;
  const reads=s.io()[1],bytes=s.snapshot().bytes,button=e.pCheckDelete;
  const baseline=wire.length;await s.checkDeletion(revision);const expected=wire.slice(baseline);
  assert.deepEqual(expected.map(r=>r.op),inspection);
  async function check(yes,count=3){
    const n=wire.length,seen=s.deleteChecks.length;
    assert.equal(button.hidden,false);assert.equal(button.disabled,false);
    await Promise.all([button.onclick(),button.onclick()]);
    assert.deepEqual(s.deleteChecks.slice(seen),[[key,id,revision]]);
    assert.deepEqual(wire.slice(n),expected.slice(0,count));
    const text=e.pDeleteStatus.textContent;
    assert.match(text,yes?/^Право на удаление подтверждено\./:/^Не удалось подтвердить право на удаление\./);
    assert.match(text,/Ничего не удалено/);
    assert.deepEqual(s.intentCounts(),[0,0]);assert.deepEqual(s.posts,[]);assert.deepEqual(s.trace,[]);
    assert.equal(s.io()[1],reads);assert.deepEqual(s.snapshot().bytes,bytes);
    assert.equal(e.pSubject.value,'Черновик создания');assert.equal(e.pNewSubject.value,' '+after+' ');
  }
  await check(true);
  for(const [i,{xml}] of expected.entries())for(const right of ['Read','Delete']){
    s.denied.set(xml,right);await check(false,i+1);s.denied.clear();
  }
  for(const {xml} of expected)s.denied.set(xml,'Modify');
  await check(true);s.row.ck=s.event.ck='v2';await check(false);
});

test('Внутренняя проверка удаления по ревизии открытой карточки: Read и Delete, без токена и записи',async()=>{
  const s=await card('проверка удаления'),revision=s.view().revision,initial=s.snapshot(),reads=s.io()[1];
  assert.deepEqual(Object.keys(s.api).filter(name=>name.startsWith('personalDelete')),['personalDeleteCheck','personalDeleteStage','personalDeleteConfirm','personalDeleteDiscard','personalDeletePending','personalDeleteReconcile']);
  const check=()=>s.checkDeletion(revision),result={owner,subject:before,start,end,allDay:false};
  assert.deepEqual(structuredClone(await check()),result);
  const strict=s.wire.slice(inspection.length);
  assert.deepEqual(strict.map(r=>r.op),inspection);
  assert.doesNotMatch(strict[0].xml,/<t:Mailbox>/);
  assert.ok(strict[1].xml.includes(`<t:EmailAddress>${owner}</t:EmailAddress>`));
  assert.ok(strict[2].xml.includes(`<t:ItemId Id="${id}"`));
  for(const {xml} of strict)assert.match(xml,/:EffectiveRights"/);
  for(const [i,{xml}] of strict.entries())for(const flag of ['Delete','Read']){
    const mark=s.wire.length;s.denied.set(xml,flag);
    await assert.rejects(check(),{code:'InvalidResponse'});
    assert.deepEqual(s.wire.slice(mark),strict.slice(0,i+1));s.denied.clear();
  }
  for(const {xml} of strict)s.denied.set(xml,'Modify');
  assert.deepEqual(structuredClone(await check()),result);
  s.row.ck=s.event.ck='v2';await assert.rejects(check(),{code:'Stale'});
  assert.deepEqual(s.wire.slice(-6),[...strict,...strict]);
  assert.deepEqual(s.posts,[]);assert.deepEqual(s.intentCounts(),[0,0]);
  assert.equal(s.io()[1],reads);assert.deepEqual(s.snapshot().bytes,initial.bytes);
  assert.equal(s.e.pSubject.value,'Черновик создания');
});
for(const version of ['163.0','164.0'])test(`Внутренняя проверка удаления запрещена до чтений ${version}`,async()=>{
  const s=await card('проверка удаления',version),startIO=s.io();
  assert.ok(!s.e.pBrowse.children.some(n=>!n.hidden&&/Удалённые/.test(n.textContent)));
  await assert.rejects(s.api.personalDeleteStage(key,id,s.view().revision),{code:'BETA_READONLY'});
  assert.equal(s.e.pCheckDelete.hidden,true);assert.equal(s.e.pCheckDelete.onclick,null);
  await assert.rejects(s.api.personalDeleteCheck(key,id,s.view().revision),{code:'BETA_READONLY'});
  await assert.rejects(s.checkDeletion(s.view().revision),{code:'BETA_READONLY'});
  assert.deepEqual(s.io(),startIO);assert.deepEqual(s.intentCounts(),[0,0]);
});

for(const version of ['162.0','163.0','164.0'])test(`Сверка времени из карточки ${version}: две зоны, версия, DST, только чтение`,async()=>{
  const zone='Eastern Standard Time',s=await card('просмотр',version,{event:{zone}}),{e}=s;
  assert.equal(e.pTimeDraft.hidden,false);assert.equal(e.pTimeDraft.disabled,false);
  assert.equal(e.pNewStart.value,'2030-03-04T05:00');assert.equal(e.pNewEnd.value,'2030-03-04T06:00');
  assert.match(e.pTimeHint.textContent,/Eastern Standard Time.*America\/New_York/);
  const initial=s.wire.slice(),saved=s.snapshot(),initialReads=s.io()[1];
  async function check(first,last,ok){
    const n=s.wire.length;
    e.pNewStart.value=first;e.pNewStart.oninput();e.pNewEnd.value=last;e.pNewEnd.oninput();
    assert.equal(e.pTimeDiff.textContent,'');assert.equal(e.pCheckTime.disabled,false);
    await e.pCheckTime.onclick();
    assert.deepEqual(s.wire.slice(n),initial);assert.deepEqual(s.intentCounts(),[0,0]);
    assert.deepEqual(s.posts,[]);assert.deepEqual(s.trace,[]);assert.equal(s.io()[1],initialReads);
    assert.deepEqual(s.snapshot().bytes,saved.bytes);assert.equal(e.pSubject.value,'Черновик создания');
    assert.equal(e.pNewSubject.value,' '+after+' ');
    if(ok)assert.match(e.pTimeDiff.textContent,/До: 2030-03-04 05:00 UTC-05:00 — 2030-03-04 06:00 UTC-05:00\. После: 2030-07-04 05:15 UTC-04:00 — 2030-07-04 06:45 UTC-04:00\..*не сохранено/);
    else{assert.match(e.pTimeDiff.textContent,/Не удалось.*не сохранено/);assert.doesNotMatch(e.pTimeDiff.textContent,/После:/);}
  }
  const proposed=['2030-07-04T05:15','2030-07-04T06:45'];
  await check(...proposed,true);
  await check('2030-03-10T02:15','2030-03-10T03:30',false);
  assert.match(e.pTimeDiff.textContent,/при переводе часов/);
  await check('2030-11-03T00:15','2030-11-03T01:30',false);
  assert.match(e.pTimeDiff.textContent,/при переводе часов/);
  s.event.endZone='America/New_York';await check(...proposed,false);
  assert.match(e.pTimeDiff.textContent,/откройте событие заново/);
  s.event.endZone=zone;await check(...proposed,true);
  s.row.ck=s.event.ck='v2';await check(...proposed,false);
  assert.match(e.pTimeDiff.textContent,/откройте событие заново/);
});

function placeClick(box,label){
  const button=box.children.find(b=>b.textContent===label);
  assert.ok(button&&!button.hidden&&!button.disabled,label);assert.equal(button.type,'button');return button.onclick;
}
for(const value of [office,''])for(const mode of ['успех','разрыв до применения','разрыв после применения','другая тема']){
  test(`Место из карточки: ${value||'очистка'} — ${mode}`,async()=>{
    const s=await card(mode),{e,wire}=s,expected=s.locationPost(value);
    e.pLocation.value='Черновик места';e.pNewLocation.value=' '+office+' ';e.pNewLocation.oninput();
    e.pClearLocation.checked=value==='';e.pClearLocation.onchange();
    const action=label=>placeClick(e.pLocationActions,label);
    const prepare=async()=>{
      const stage=action('Подготовить сохранение места');await Promise.all([stage(),stage()]);
      assert.deepEqual(s.intentCounts(),[0,1]);assert.equal(s.posts.length,0);
      assert.ok(e.pLocationDiff.textContent.includes(`Ящик: ${owner} · До: Зал → После: ${value||'очистить'}.`));
      return action('Сохранить место');
    };
    const stale=await prepare();action('Назад')();await stale();
    assert.deepEqual(s.intentCounts(),[0,0]);assert.deepEqual(s.trace,[]);
    const save=await prepare();await stale();assert.deepEqual(s.intentCounts(),[0,1]);
    const mark=wire.length,strict=wire.slice(mark-inspection.length);
    assert.deepEqual(strict.map(r=>r.op),inspection);
    await Promise.all([save(),save()]);await save();
    assert.deepEqual(s.intentCounts(),[0,0]);assert.deepEqual(s.posts,[expected]);
    assert.deepEqual(wire.slice(mark,mark+3),strict);
    assert.deepEqual(s.requests,[...inspection,...inspection,...inspection,...inspection,'UpdateItem',...(mode.startsWith('разрыв')?[]:['GetItem'])]);
    assert.equal(s.event.location,mode==='разрыв до применения'?'Зал':value);assert.equal(s.event.subject,before);
    assert.equal(e.pSubject.value,'Черновик создания');assert.equal(e.pLocation.value,'Черновик места');
    assert.deepEqual(s.confirms,[]);assert.deepEqual(s.stages,[]);
    if(mode==='успех'){
      assert.match(e.pBrowseStatus.textContent,/Место сохранено и проверено/);
      assert.deepEqual(s.trace,['резерв','UpdateItem','разбор UpdateItem','GetItem','разбор GetItem','освобождение']);
      assert.deepEqual(await s.journal(),other);return;
    }
    assert.match(e.pBrowseStatus.textContent,/неизвестен.*Не повторяйте/);
    assert.deepEqual(await s.journal(),expected.log.entries);
    const snapshot=s.snapshot(),next=await card('перезапуск','162.0',snapshot);
    const beforeCheck=next.wire.length;
    await placeClick(next.e.pLocationReconcileActions,'Проверить сохранение места')();
    assert.deepEqual(next.wire.slice(beforeCheck),strict);
    const text=next.e.pLocationReconcileStatus.textContent;
    assert.match(text,mode==='разрыв до применения'?/Версия события не изменилась/:/Место соответствует запрошенному изменению/);
    assert.match(text,/Сохранение не подтверждено\. Не повторяйте/);
    await next.button('Подготовить сохранение')();
    assert.deepEqual(next.intentCounts(),[0,0]);assert.deepEqual(next.snapshot(),snapshot);
    assert.deepEqual(next.wire.slice(beforeCheck),strict);assert.deepEqual(next.posts,[]);assert.deepEqual(next.trace,[]);
  });
}
for(const version of ['162.0','163.0','164.0'])test('Место: сверка, явная очистка и смена версии на TB '+version,async()=>{
  const s=await card('только чтение',version),{e,wire}=s;
  const original=wire.slice(),reads=s.io()[1];
  assert.equal(e.pLocationDraft.hidden,false);assert.equal(e.pNewLocation.value,'Зал');
  e.pLocation.value='Несвязанный черновик';
  e.pNewLocation.value=' Офис ';e.pNewLocation.oninput();
  for(const clear of [false,true]){
    e.pClearLocation.checked=clear;e.pClearLocation.onchange();
    const n=wire.length;
    await e.pCheckLocation.onclick();
    assert.equal(e.pLocationDiff.textContent,`До: Зал → После: ${clear?'очистить':'Офис'}. Изменения НЕ сохранены.`);
    assert.deepEqual(wire.slice(n),original);
  }
  s.event.ck=s.row.ck='v2';
  const n=wire.length;await e.pCheckLocation.onclick();
  assert.match(e.pLocationDiff.textContent,/Откройте событие заново/);
  assert.deepEqual(wire.slice(n),original);
  assert.equal(e.pLocation.value,'Несвязанный черновик');assert.equal(e.pNewSubject.value,' '+after+' ');
  assert.deepEqual(s.intentCounts(),[0,0]);assert.equal(s.io()[1],reads);
  assert.deepEqual([s.trace,s.posts,s.stages,s.confirms,s.discards],[[],[],[],[],[]]);
  assert.deepEqual(await s.journal(),other);
});

for(const version of ['163.0','164.0'])test('TB '+version+': просмотр и сверка без сохранения',async()=>{
  const s=await card('только чтение',version),{e,api,button,trace,posts,stages,confirms,discards}=s;
  const {writeWarning}=await api.inspect();
  assert.match(writeWarning,/запись в Exchange отключена/);
  assert.equal(e.writeWarning.hidden,false);assert.equal(e.writeWarning.textContent,writeWarning);
  assert.match(e.pBrowseStatus.textContent,/Только просмотр/);
  const actions=()=>e.pSubjectActions.children.map(b=>b.textContent);
  const readOnly=['Сравнить','Отмена','Сверить с Exchange'];
  assert.deepEqual(actions(),readOnly);
  await button('Сверить с Exchange')();
  assert.match(e.pSubjectDiff.textContent,/До: Старая.*После: Новая & тема.*Сверено с Exchange.*НЕ сохранены/);
  assert.deepEqual(s.requests,[...inspection,...inspection]);
  assert.deepEqual(actions(),readOnly);
  assert.deepEqual([trace,posts,stages,confirms,discards],[[],[],[],[],[]]);
  const io=s.io(),blocked={code:'BETA_READONLY',message:writeWarning};
  assert.deepEqual(e.pLocationActions.children,[]);
  assert.ok(e.pLocationReconcileActions.children[0].hidden);
  await assert.rejects(api.personalLocationStage(key,id,'Зал','',s.view().revision),blocked);
  await assert.rejects(api.personalLocationConfirm(`personal-edit:${randomUUID()}:1`),blocked);
  await assert.rejects(api.personalLocationReconcile(key,id),blocked);
  await assert.rejects(api.personalSubjectStage(key,id,before,after,s.view().revision),blocked);
  await assert.rejects(api.personalSubjectConfirm(`personal-edit:${randomUUID()}:1`),blocked);
  assert.deepEqual(s.io(),io);assert.deepEqual(await s.journal(),other);
});

for(const version of ['163.0','164.0'])test('TB '+version+': сверка pending запрещена до ввода-вывода',async()=>{
  const s=await card('только чтение',version),{api,e}=s;
  const {writeWarning}=await api.inspect(),io=s.io();
  assert.equal(typeof api.personalSubjectReconcile,'function','Нет API personalSubjectReconcile');
  await assert.rejects(api.personalSubjectReconcile(key,id),{code:'BETA_READONLY',message:writeWarning});
  assert.ok(e.pReconcile?.hidden||e.pReconcile?.disabled,'Сверка pending должна быть недоступна');
  assert.deepEqual(s.reconciles,[]);assert.deepEqual(s.io(),io);
  assert.deepEqual(s.posts,[]);assert.deepEqual(await s.journal(),other);
});

test('Сверка pending: отдельная кнопка и статус в pBrowse вне черновика',()=>{
  const panel=html.match(/<section\b[^>]*\bid="pBrowse"[^>]*>([\s\S]*?)<\/section>/)?.[1];
  assert.ok(panel);
  const outside=panel.replace(/<fieldset\b[^>]*\bid="pSubjectDraft"[^>]*>[\s\S]*?<\/fieldset>/,'');
  assert.notEqual(outside,panel);
  assert.match(outside,/<button\b(?=[^>]*\bid="pReconcile")(?=[^>]*\btype="button")[^>]*>/);
  assert.match(outside,/<\w+\b(?=[^>]*\bid="pReconcileStatus")(?=[^>]*\brole="status")[^>]*>/);
});

for(const [mode,message,changed] of [
  ['разрыв до применения','Версия события не изменилась'],
  ['разрыв после применения','Новая тема найдена'],
  ['разрыв после применения','Событие изменилось иначе',true]
])test('Карточка → потеря ответа Confirm → сверка: '+message,async()=>{
  const s=await card(mode),{e,button,wire,trace}=s;
  await button('Подготовить сохранение')();
  const mark=wire.length;
  await button('Сохранить')();
  const strict=wire.slice(mark,-1);
  assert.deepEqual(strict.map(r=>r.op),inspection);
  assert.deepEqual(trace,['резерв','UpdateItem','неизвестно']);
  assert.deepEqual(s.posts,[s.expected]);assert.deepEqual(await s.journal(),pending);
  assert.deepEqual(s.reconciles,[]);
  assert.ok(!e.pBrowse.hidden&&e.pSubjectDraft.hidden);
  assert.equal(e.pSubject.value,'Черновик создания');
  const draft=e.pNewSubject.value;
  if(changed)Object.assign(s.event,{ck:'v3',subject:'Иная'});
  const action=e.pReconcile,status=e.pReconcileStatus;
  assert.ok(action&&!action.hidden&&!action.disabled,'Нет доступной кнопки pReconcile');
  assert.equal(typeof action.onclick,'function');
  const offset=wire.length;
  await action.onclick();
  assert.deepEqual(s.reconciles,[[key,id]]);
  assert.deepEqual(wire.slice(offset),strict);
  assert.deepEqual(trace,['резерв','UpdateItem','неизвестно',...inspection.flatMap(op=>[op,'разбор '+op])]);
  assert.deepEqual(s.confirms,[[s.tokens[0]]]);assert.equal(s.stages.length,1);
  assert.deepEqual(s.posts,[s.expected]);assert.deepEqual(await s.journal(),pending);
  assert.ok(!e.pBrowse.hidden&&e.pSubjectDraft.hidden&&!status.hidden);
  assert.equal(e.pSubject.value,'Черновик создания');assert.equal(e.pNewSubject.value,draft);
  assert.ok(status.textContent.includes(message),status.textContent);
  assert.match(status.textContent,/Сохранение не подтверждено\. Не повторяйте сохранение\./);
});

test('Назад отзывает точный токен: прямое подтверждение отклоняется без ввода-вывода',async()=>{
  const s=await card('успех'),{e,button}=s;
  await button('Подготовить сохранение')();
  const save=button('Сохранить'),[token]=s.tokens,io=s.io();
  assert.match(token,/^personal-edit:/);
  await button('Назад')();await save();
  assert.deepEqual(s.discards,[[token]]);assert.deepEqual(s.confirms,[]);
  assert.equal(e.pNewSubject.value,' '+after+' ');assert.equal(e.pSubject.value,'Черновик создания');
  button('Подготовить сохранение');
  await assert.rejects(s.api.personalSubjectConfirm(token),{code:'PreviewExpired'});
  assert.deepEqual(s.io(),io);assert.deepEqual(s.posts,[]);assert.deepEqual(s.trace,[]);
  assert.deepEqual(await s.journal(),other);
});

for(const mode of ['успех','разрыв до применения','разрыв после применения','чужой ответ','другая тема']){
  test('Карточка → подтверждение темы: '+mode,async()=>{
    const s=await card(mode),{e,button,trace}=s;
    async function prepare(){
      const stage=button('Подготовить сохранение');
      await Promise.all([stage(),stage()]);
      assert.deepEqual(s.stages.at(-1),[key,id,before,after,s.view().revision]);
      assert.match(e.pSubjectDiff.textContent,/a@example\.invalid.*До: Старая.*После: Новая & тема.*без приглашений.*не сохранены/i);
      return button('Сохранить');
    }
    const stale=await prepare();await s.open();
    const save=await prepare();await stale();
    assert.equal(s.stages.length,2);assert.deepEqual(s.confirms,[]);
    assert.deepEqual(trace,[]);assert.deepEqual(s.posts,[]);assert.deepEqual(await s.journal(),other);
    await Promise.all([save(),save()]);await save();await stale();
    assert.equal(s.confirms.length,1);assert.match(s.confirms[0][0],/^personal-edit:/);
    assert.deepEqual(s.confirms,[[s.tokens[1]]]);assert.deepEqual(s.discards,[[s.tokens[0]]]);
    assert.deepEqual(s.posts,[s.expected]);
    assert.equal(s.event.subject,mode==='разрыв до применения'?before:after);
    const expected=['резерв','UpdateItem'];
    if(!mode.startsWith('разрыв'))expected.push('разбор UpdateItem');
    if(mode==='успех'||mode==='другая тема')expected.push('GetItem','разбор GetItem');
    assert.ok(!e.pBrowse.hidden&&!e.pBrowseStatus.hidden&&e.pSubjectDraft.hidden&&e.pDetail.hidden);
    assert.equal(e.pSubject.value,'Черновик создания');
    if(mode==='успех'){
      assert.deepEqual(trace,[...expected,'освобождение','успех']);
      assert.match(e.pBrowseStatus.textContent,/сохранена и проверена/i);
      assert.deepEqual(await s.journal(),other);
    }else{
      assert.deepEqual(trace,[...expected,'неизвестно']);
      assert.match(e.pBrowseStatus.textContent,/неизвестен.*не повторяйте/i);
      assert.deepEqual(await s.journal(),pending);
    }
  });
}

test('Карточка → API: сутки с переводом часов, только строгие чтения без намерения',async()=>{
  const event={allDay:true,zone:zoneName,start:'2025-03-09T05:00:00Z',end:'2025-03-10T04:00:00+00:00'};
  const s=await card('даты','162.0',{event}),{wire,e}=s;
  const box=e.pBrowse.children.find(n=>n.tag==='fieldset'&&!n.hidden&&n.children.some(el=>el.id==='pDaysFirst'));
  assert.ok(box,'Нет сверки дат в карточке');
  const node=id=>box.children.find(n=>n.id===id);
  const first=node('pDaysFirst'),last=node('pDaysLast'),status=node('pDaysDiff');
  assert.equal(first.value,'2025-03-09');assert.equal(last.value,'2025-03-09');
  first.value=last.value='2025-11-02';first.oninput();last.onchange();
  const compare=placeClick(box,'Сравнить даты'),initial=s.snapshot().bytes,reads=s.io()[1];
  const mark=wire.length;await Promise.all([compare(),compare()]);
  assert.equal(status.textContent,`Ящик: ${owner} · Зона: Eastern Standard Time (America/New_York). До: 2025-03-09 — 2025-03-09 включительно. После: 2025-11-02 — 2025-11-02 включительно. Ничего не сохранено.`);
  const strict=wire.slice(mark);assert.deepEqual(strict.map(r=>r.op),inspection);
  for(const {xml} of strict)assert.match(xml,/:EffectiveRights"/);
  assert.doesNotMatch(strict[0].xml,/<t:Mailbox>/);
  assert.ok(strict[1].xml.includes(`<t:EmailAddress>${owner}</t:EmailAddress>`));
  assert.ok(strict[2].xml.includes(`<t:ItemId Id="${id}"`));
  for(const k of ['StartTimeZone','EndTimeZone','IsAllDayEvent'])assert.ok(strict[2].xml.includes(`calendar:${k}"`));
  async function refuse(count){
    const n=wire.length;await compare();assert.match(status.textContent,/Не удалось сверить даты/);
    assert.deepEqual(wire.slice(n),strict.slice(0,count));
  }
  for(const [i,{xml}] of strict.entries())for(const right of ['Read','Modify']){
    s.denied.set(xml,right);await refuse(i+1);s.denied.clear();
  }
  for(const endZone of ['America/New_York','Invalid/Unknown',null]){
    s.event.endZone=endZone;await refuse(3);
  }
  delete s.event.endZone;s.row.ck=s.event.ck='changed';await refuse(3);
  assert.equal(s.io()[1],reads);assert.deepEqual(s.snapshot().bytes,initial);
  assert.deepEqual(s.posts,[]);assert.deepEqual(s.intentCounts(),[0,0]);assert.deepEqual(s.trace,[]);
  assert.equal(e.pSubject.value,'Черновик создания');assert.equal(e.pNewSubject.value,' '+after+' ');
  const blocked=await card('даты','163.0',{event});
  assert.deepEqual(blocked.e.pBrowse.children.filter(n=>n.tag==='fieldset'&&!n.hidden).map(n=>n.id),['pSubjectDraft','pLocationDraft']);
  assert.ok(!blocked.e.pBrowse.children.some(n=>!n.hidden&&n.children.some(el=>el.id==='pDaysFirst')));
  assert.ok(!blocked.e.pLocationDraft.children.some(n=>!n.hidden&&[detailsLabel,'Сохранить тему и место'].includes(n.textContent)));
  assert.deepEqual(blocked.requests,inspection);
});

const wholeDay={allDay:true,zone:zoneName,start:'2025-03-09T05:00:00Z',end:'2025-03-10T04:00:00+00:00'};
test('Описание: точные сигнатуры Check, Stage и Discard без Take и Confirm',()=>{
  const {api}=boot('сверка',[],'162.0');
  const {functions}=JSON.parse(read('schema.json')).find(n=>n.namespace==='ewsReader');
  for(const names of [Object.keys(api),functions.map(f=>f.name)]){
    assert.deepEqual(names.filter(n=>n.startsWith('personalDescription')),descriptionAPI);
    const i=names.indexOf('personalDetailsReconcile');
    assert.deepEqual(names.slice(i,i+4),['personalDetailsReconcile',...descriptionAPI]);
  }
  for(const name of descriptionAPI){
    const params=name==='personalDescriptionDiscard'?['token']:['key','id','expectedDescription','newDescription','revision'];
    assert.equal(typeof api[name],'function',name);assert.equal(api[name].length,params.length,name);
    assert.deepEqual(functions.find(f=>f.name===name),{name,type:'function',async:true,
      parameters:params.map(name=>({name,type:'string'}))});
  }
  for(const name of ['personalDescriptionTake','personalDescriptionConfirm'])assert.ok(!(name in api));
});

const description='План & сроки\nВторая строка',replacement=' Новый план\n\nА & Б\n';
const descriptionLabel='Подготовить обзор описания';
for(const mode of ['замена','очистка','смена CK','изменение текста','HTML','усечение','нет Modify','163.0','164.0'])
test(`Штатная карточка → getAPI: сверка описания без записи — ${mode}`,async()=>{
  const blocked=['163.0','164.0'].includes(mode);
  const s=await card('описание',blocked?mode:'162.0',{event:{description}}),{e,wire,descriptionChecks}=s;
  const revision=s.view().revision,io=s.io(),reads=s.journalReads(),seq=s.controller.personalEditSeq;
  function body(xml,type){
    assert.deepEqual(xml.match(/<t:BodyType>[^<]*<\/t:BodyType>/g),[`<t:BodyType>${type}</t:BodyType>`]);
    assert.match(xml,/FieldURI="item:Body"/);assert.ok(xml.includes(`<t:ItemId Id="${id}"`));
  }
  body(wire[2].xml,'Text');assert.equal(s.view().description,description);
  const box=e.pBrowse.children.find(n=>n.id==='pDescriptionDraft'&&!n.hidden);
  assert.ok(box,'Нет черновика описания');
  const noReview=()=>{
    assert.deepEqual(s.descriptionStages,[]);assert.deepEqual(s.descriptionDiscards,[]);
    assert.ok(!box.children.some(n=>n.textContent==='Назад'||(n.textContent===descriptionLabel&&(blocked||!n.disabled))));
  };
  noReview();
  const field=id=>box.children.find(n=>n.id===id);
  const edit=field('pEditDescription'),diff=field('pDescriptionDiff'),button=field('pCheckDescription');
  assert.equal(edit.value,description);assert.ok(diff);
  const draft='Отдельный черновик\nсоздания',value=mode==='очистка'?'':replacement;
  e.pBody.value=draft;e.pLocation.value='Черновик места';
  if(mode==='смена CK')s.row.ck=s.event.ck='v2';
  if(mode==='изменение текста')s.event.description=description+' ';
  if(mode==='HTML')s.event.bodyAttrs={BodyType:'HTML'};
  if(mode==='усечение')s.event.bodyAttrs={IsTruncated:'true'};
  if(mode==='нет Modify')s.denied.set('GetItem','Modify');
  const initial=s.snapshot(),args=[key,id,description,value,revision];
  edit.value=value;edit.oninput();
  noReview();
  assert.deepEqual(descriptionChecks,[]);assert.deepEqual(s.io(),io);
  if(blocked){
    assert.ok(!button||button.hidden||button.disabled,'Сверка доступна в режиме только чтения');
    await assert.rejects(s.api.personalDescriptionCheck(...args),{code:'BETA_READONLY'});
    assert.deepEqual(s.io(),io);assert.deepEqual(descriptionChecks,[]);
  }else{
    assert.ok(button,'Нет pCheckDescription в pDescriptionDraft');
    assert.equal(button.tag,'button');assert.equal(button.type,'button');
    assert.ok(!box.disabled&&!button.hidden&&!button.disabled);
    await button.onclick();
    assert.deepEqual(descriptionChecks.map(c=>c.args),[args]);
    const strict=wire.slice(inspection.length);
    assert.deepEqual(strict.map(r=>r.op),inspection);
    assert.doesNotMatch(strict[0].xml,/<t:Mailbox>/);
    assert.ok(strict[1].xml.includes(`<t:EmailAddress>${owner}</t:EmailAddress>`));
    for(const {xml} of strict)assert.match(xml,/:EffectiveRights"/);
    body(strict[2].xml,'Best');assert.equal(diff.hidden,false);
    const W=s.controller.W;
    assert.deepEqual(strict.map(r=>r.xml),[W.personalModifyFolderRequest(''),W.personalModifyFolderRequest(owner),W.personalDescriptionRequest(id)]);
    const {result}=descriptionChecks[0];
    if(mode==='замена'||mode==='очистка'){
      assert.deepEqual(structuredClone(await result),{owner,before:description,after:value});
      assert.equal(diff.textContent,`Описание сверено. Исходный формат не проверен.\nБыло:\n${description}\n`+
        (value?`Стало:\n${value}`:'Стало: очистить описание.')+'\nНичего не сохранено.');
    }else{
      if(mode==='смена CK'||mode==='изменение текста')await assert.rejects(result,{code:'Stale'});
      else await assert.rejects(result,error=>{
        // Внутренний InvalidResponse проверяется у контроллера, в API его нет в списке публичных кодов.
        assert.equal(error.message,'Не удалось выполнить операцию EWS: неизвестная ошибка');
        assert.equal(Object.hasOwn(error,'code'),false);return true;
      });
      assert.equal(diff.textContent,'Не удалось сверить описание. Ничего не сохранено.');
    }
  }
  noReview();
  assert.equal(s.io()[1],io[1]);assert.equal(s.journalReads(),reads);assert.deepEqual(s.snapshot(),initial);
  assert.deepEqual(s.posts,[]);assert.deepEqual(s.trace,[]);assert.deepEqual(s.intentCounts(),[0,0]);
  assert.equal(s.controller.personalEditSeq,seq);
  assert.deepEqual([e.pSubject.value,e.pLocation.value,e.pBody.value],['Черновик создания','Черновик места',draft]);
});

for(const value of ['\tНовый план\n\nА & Б\t\n',''])
test(`Штатная карточка → getAPI: обзор описания — ${value?'замена с LF и табуляцией':'очистка'}, Назад и смена версии`,async()=>{
  const s=await card('описание','162.0',{event:{description}});
  const {e,trace,controller,wire,descriptionChecks,descriptionStages,descriptionDiscards}=s;
  const staged=()=>descriptionStages.map(c=>c.args),discarded=()=>descriptionDiscards.map(c=>c.args);
  const seq=controller.personalEditSeq,ioReads=s.io()[1],W=controller.W;
  const box=e.pBrowse.children.find(n=>n.id==='pDescriptionDraft'&&!n.hidden);
  assert.ok(box&&!box.disabled,'Нет доступного черновика описания');
  const field=id=>box.children.find(n=>n.id===id);
  const edit=field('pEditDescription'),diff=field('pDescriptionDiff');
  function action(label){
    const children=box.children.filter(n=>!n.hidden&&n.textContent===label);
    assert.equal(children.length,1,label);assert.equal(children[0].tag,'button');
    return placeClick({children},label);
  }
  const initial=s.snapshot(),reads=s.journalReads(),args=[key,id,description,value,s.view().revision];
  e.pBody.value='Черновик\nсоздания';e.pLocation.value='Черновик места';
  function unchanged(ck='v',subject=before){
    assert.deepEqual([edit.value,e.pBody.value,e.pLocation.value,e.pSubject.value,e.pNewSubject.value],
      [value,'Черновик\nсоздания','Черновик места','Черновик создания',subject]);
    assert.deepEqual(s.snapshot(),{bytes:initial.bytes,event:{...initial.event,ck}});
    assert.deepEqual(trace,[]);assert.deepEqual(s.posts,[]);
    assert.deepEqual([s.stages,s.confirms,s.discards],[[],[],[]]);
    assert.ok(!box.children.some(n=>n.tag==='button'&&/сохранить|подтвердить/i.test(n.textContent)));
  }
  assert.equal(edit.value,description);edit.value=value;edit.oninput();
  assert.deepEqual(s.requests,inspection);assert.deepEqual(descriptionChecks,[]);assert.deepEqual(staged(),[]);
  const check=field('pCheckDescription');assert.ok(check&&!check.hidden&&!check.disabled);
  await Promise.all([check.onclick(),check.onclick()]);
  const checked=wire.slice(inspection.length),mark=wire.length;
  assert.deepEqual(descriptionChecks.map(c=>c.args),[args]);
  assert.deepEqual(structuredClone(await descriptionChecks[0].result),{owner,before:description,after:value});
  assert.deepEqual(checked.map(r=>r.op),inspection);
  assert.deepEqual(checked.map(r=>r.xml),[W.personalModifyFolderRequest(''),W.personalModifyFolderRequest(owner),W.personalDescriptionRequest(id)]);
  assert.deepEqual(checked[2].xml.match(/<t:BodyType>[^<]*<\/t:BodyType>/g),['<t:BodyType>Best</t:BodyType>']);
  for(const {xml} of checked)assert.match(xml,/:EffectiveRights"/);
  assert.deepEqual(staged(),[]);assert.equal(s.journalReads(),reads);unchanged('v',' '+after+' ');
  assert.equal(s.io()[1],ioReads);assert.deepEqual(s.intentCounts(),[0,0]);
  const checkedIO=s.io();
  const blocked=box.children.find(n=>n.textContent===descriptionLabel&&!n.hidden);
  assert.ok(blocked?.disabled,'Обзор при изменённой теме запрещён');
  await blocked.onclick();assert.deepEqual(staged(),[]);unchanged('v',' '+after+' ');
  assert.deepEqual(s.io(),checkedIO);assert.equal(controller.personalEditSeq,seq);
  e.pNewSubject.value=before;e.pNewSubject.oninput();
  const difference=`Исходный формат не проверен.\nБыло:\n${description}\n`+
    (value?`Стало:\n${value}`:'Стало: очистить описание.')+'\nНичего не сохранено.';
  assert.equal(diff.textContent,'Описание сверено. '+difference);
  const run=action(descriptionLabel);await Promise.all([run(),run()]);
  assert.deepEqual(staged(),[args]);assert.deepEqual(wire.slice(mark),checked);
  assert.equal(s.journalReads(),reads+2);assert.equal(s.io()[1],ioReads+6);
  const issued=structuredClone(await descriptionStages[0].result),{token}=issued;
  assert.match(token,/^personal-edit:/);assert.equal(controller.personalEditSeq,seq+1n);
  assert.deepEqual(issued,{owner,before:description,after:value,token});
  assert.deepEqual(s.intentCounts(),[0,1]);assert.deepEqual(discarded(),[]);unchanged();
  assert.equal(diff.hidden,false);assert.equal(diff.textContent,'Обзор описания. '+difference);
  const back=action('Назад'),io=s.io();await Promise.all([back(),back()]);await run();
  assert.deepEqual(discarded(),[[token]]);assert.equal(await descriptionDiscards[0].result,true);
  assert.deepEqual(staged(),[args]);assert.deepEqual(s.intentCounts(),[0,0]);
  await assert.rejects(controller.personalDescriptionTake(token),{code:'PreviewExpired'});
  assert.equal(await s.api.personalDescriptionDiscard(token),false);
  assert.equal(await controller.personalDescriptionDiscard(token),false);
  assert.equal(diff.textContent,'');assert.deepEqual(s.io(),io);unchanged();
  s.row.ck=s.event.ck='v2';
  const stale=action(descriptionLabel);await stale();
  assert.deepEqual(staged(),[args,args]);await assert.rejects(descriptionStages[1].result,{code:'Stale'});
  assert.deepEqual(wire.slice(mark),[...checked,...checked]);assert.equal(s.journalReads(),reads+3);
  assert.equal(s.io()[1],ioReads+9);
  assert.equal(diff.textContent,'Не удалось подготовить обзор описания. Ничего не сохранено.');
  const stopped=s.io();await stale();await back();await run();
  assert.deepEqual(s.io(),stopped);assert.deepEqual(staged(),[args,args]);assert.equal(descriptionChecks.length,1);
  assert.equal(controller.personalEditSeq,seq+1n);assert.deepEqual(discarded(),[[token]]);assert.deepEqual(s.intentCounts(),[0,0]);unchanged('v2');
});

for(const version of ['163.0','164.0'])test(`Обзор описания: TB ${version} блокирует Stage до ввода-вывода`,async()=>{
  const s=await card('описание',version,{event:{description}}),{e,controller}=s;
  const initial=s.snapshot(),io=s.io(),seq=controller.personalEditSeq;
  const box=e.pBrowse.children.find(n=>n.id==='pDescriptionDraft'&&!n.hidden);
  const edit=box.children.find(n=>n.id==='pEditDescription');
  e.pBody.value='Черновик\nсоздания';e.pLocation.value='Черновик места';
  e.pNewSubject.value=before;e.pNewSubject.oninput();
  for(const value of [replacement,'']){
    edit.value=value;edit.oninput();
    assert.ok(!box.children.some(n=>[descriptionLabel,'Назад'].includes(n.textContent)));
    const args=[key,id,description,value,s.view().revision];
    assert.equal(typeof s.api.personalDescriptionStage,'function','Нет API personalDescriptionStage');
    await assert.rejects(s.api.personalDescriptionStage(...args),{code:'BETA_READONLY'});
    assert.deepEqual([s.descriptionChecks,s.descriptionStages,s.descriptionDiscards],[[],[],[]]);
    assert.deepEqual(s.io(),io);assert.deepEqual(s.snapshot(),initial);assert.deepEqual(s.intentCounts(),[0,0]);
    assert.equal(controller.personalEditSeq,seq);assert.deepEqual(s.posts,[]);assert.deepEqual(s.trace,[]);
    assert.deepEqual([edit.value,e.pBody.value,e.pLocation.value,e.pSubject.value],
      [value,'Черновик\nсоздания','Черновик места','Черновик создания']);
  }
});

for(const action of ['pOpen','pList'])for(const review of [false,true])
test(`Штатная карточка → getAPI: ${action}, ${review?'открытый обзор':'черновик описания'} — Остаться и однократный сброс`,async()=>{
  const trace=[],client=boot('описание',trace,'162.0',{event:{description},projectBody:true});
  const api=client.browser.ewsReader,calls=[];
  // Наблюдаем и локальное чтение списка: его не видно на транспорте EWS.
  for(const [name,run] of Object.entries(api))if(typeof run==='function'){
    api[name]=(...args)=>{calls.push([name,...args]);return run(...args);};
  }
  const s=await openPage(client,trace,key),{e,controller,wire}=s,opening=action==='pOpen';
  const original=wire.slice(),detail=e.pDetail.textContent,initial=s.snapshot();
  assert.deepEqual(s.requests,inspection);assert.ok(detail.includes(description));
  assert.deepEqual(calls.slice(-2),[['personalList',key,true],['personalInspect',key,id]]);
  const creation={pSubject:'Черновик создания',pBody:' Другой текст\nсоздания\n',pLocation:'Другое место',
    pStart:'2030-08-02T20:00',pEnd:'2030-08-02T21:00',pBusy:'Tentative'};
  for(const [name,value] of Object.entries(creation))e[name].value=value;
  const visible=(parent,name)=>parent.children.flatMap(n=>n.hidden?[]:n.id===name?[n]:visible(n,name));
  const drafts=()=>visible(e.pBrowse,'pDescriptionDraft');
  const [box]=drafts(),[edit]=visible(box,'pEditDescription'),[diff]=visible(box,'pDescriptionDiff');
  const value='\t Новый план\n\nА & Б\t\n';
  calls.length=0;
  e.pNewSubject.value=before;e.pNewSubject.oninput();
  assert.equal(edit.value,description);edit.value=value;edit.oninput();
  assert.deepEqual(calls,[]);
  let token;
  if(review){
    await placeClick(box,descriptionLabel)();
    assert.deepEqual(calls,[['personalDescriptionStage',key,id,description,value,s.view().revision]]);
    ({token}=await s.descriptionStages[0].result);assert.match(token,/^personal-edit:/);
    assert.match(diff.textContent,/^Обзор описания\./);assert.ok(diff.textContent.includes(value));
    assert.deepEqual(s.requests,[...inspection,...inspection]);
    calls.length=0;
  }
  const summary=diff.textContent,seq=controller.personalEditSeq,mark=wire.length;
  const io=()=>[...s.io(),s.journalReads(),wire.length],baseline=io();
  function unchanged(){
    assert.ok(!e.personalForm.hidden&&!e.pBrowse.hidden);
    for(const [name,text] of Object.entries(creation))assert.equal(e[name].value,text,name);
    assert.deepEqual(s.snapshot(),initial);assert.deepEqual(s.posts,[]);assert.deepEqual(trace,[]);
    assert.equal(controller.personalEditSeq,seq);
  }
  function retained(){
    assert.deepEqual(calls,[],'До согласия нельзя вызывать API');assert.deepEqual(io(),baseline);
    assert.deepEqual(s.descriptionDiscards,[]);assert.deepEqual(s.intentCounts(),[0,review?1:0]);
    if(review)assert.ok(controller.personalEdits.has(token));
    unchanged();assert.equal(e.pCandidate.value,id);assert.equal(e.pDetail.hidden,false);
    assert.equal(e.pDetail.textContent,detail);assert.equal(e.pSubjectDraft.hidden,false);
    assert.equal(drafts().length,1);assert.equal(drafts()[0],box);
    assert.equal(visible(box,'pEditDescription')[0],edit);assert.equal(edit.value,value);
    if(review){assert.equal(visible(box,'pDescriptionDiff')[0],diff);assert.equal(diff.textContent,summary);}
  }
  const stay='pDescriptionStay',drop='pDescriptionDrop';
  function closed(){
    for(const name of [stay,drop])assert.equal(visible(e.pBrowse,name).length,0,name);
  }
  function button(name){
    const buttons=visible(e.pBrowse,name);assert.equal(buttons.length,1,name);
    const [b]=buttons;assert.equal(b.tag,'button');assert.equal(b.type,'button');
    assert.ok(!b.disabled,name);assert.equal(typeof b.onclick,'function');
    if(name===stay)assert.equal(b.textContent,'Остаться');else assert.match(b.textContent,/отбросить/i);
    return b.onclick;
  }
  async function ask(){
    closed();assert.ok(!e[action].hidden&&!e[action].disabled,action);
    await e[action].onclick();retained();
    return {stay:button(stay),drop:button(drop)};
  }
  retained();const first=await ask();await first.stay();retained();closed();
  await first.drop();retained();
  const second=await ask();await first.drop();retained();button(stay);button(drop);
  await Promise.all([second.drop(),second.drop()]);await second.drop();await first.drop();
  const expected=opening?['personalInspect',key,id]:['personalList',key,true];
  assert.deepEqual(calls,review?[['personalDescriptionDiscard',token],expected]:[expected]);
  assert.deepEqual(s.descriptionDiscards.map(c=>c.args),review?[[token]]:[]);
  if(review){
    assert.equal(await s.descriptionDiscards[0].result,true);
    await assert.rejects(controller.personalDescriptionTake(token),{code:'PreviewExpired'});
  }
  assert.deepEqual(s.intentCounts(),[0,0]);assert.deepEqual(wire.slice(mark),opening?original:[]);
  assert.deepEqual(s.requests.slice(mark),opening?inspection:[]);
  assert.equal(s.io()[1],baseline[1]);assert.equal(s.journalReads(),baseline[4]);
  unchanged();closed();assert.equal(e.pDetail.hidden,!opening);
  if(opening){
    assert.equal(e.pDetail.textContent,detail);assert.equal(e.pCandidate.value,id);
    assert.equal(drafts().length,1);assert.equal(visible(drafts()[0],'pEditDescription')[0].value,description);
  }else{
    assert.equal(drafts().length,0);assert.equal(e.pCandidate.value,'');
    assert.ok(e.pCandidate.children.some(n=>n.value===id&&n.textContent.includes(before)));
  }
});

for(const [target,review,creation] of [
  ['tabNew',false,false],['tabNew',true,false],['owner',false,false],['owner',true,false],
  ['owner',true,true],['контроль',false,false]
])test(`Штатная страница → getAPI: ${target}, ${review?'обзор':'описание'}, ${creation?'с черновиком создания':'без черновика создания'}`,async t=>{
  const trace=[],calls=[],second='Описание только в Б',failure='Ошибка чтения календаря Б';
  let refuse=false;
  const race={calls:[],writes:[],descriptions:{'b@example.invalid':second},calendar:{getProperty(name){
    if(refuse&&name==='refreshInterval')throw Error(failure);
    return false;
  }}};
  const s=boot('описание',trace,'162.0',{event:{description},projectBody:true},race);
  const initial=s.snapshot(),bytes=race.bytes(),api=s.browser.ewsReader;
  t.after(()=>{
    assert.deepEqual(s.posts,[]);assert.deepEqual(race.writes,[]);assert.deepEqual(trace,[]);
    assert.deepEqual(race.bytes(),bytes);assert.deepEqual(s.snapshot(),initial);
    assert.ok(race.calls.every(r=>inspection.includes(r.op)));
  });
  for(const [name,run] of Object.entries(api))if(typeof run==='function'){
    api[name]=(...args)=>{calls.push([name,...args]);return run(...args);};
  }
  // Не используем openPage: там всегда заполнены тема создания и правка темы.
  const e=await personalTab(s,trace,key),change=k=>{e.owner.value=k;return e.owner.onchange();};
  const blank={pSubject:'',pBody:'',pLocation:'',pBusy:'Busy'};
  const draft=creation?{pSubject:'Отдельное событие',pBody:' Создание\nв А\n',pLocation:'Другой зал',pBusy:'Tentative',
    pStart:'2030-08-02T20:00',pEnd:'2030-08-02T21:00'}:blank;
  function form(values){for(const [name,value] of Object.entries(values))assert.equal(e[name].value,value,name);}
  form(blank);
  if(creation)for(const [name,value] of Object.entries(draft))e[name].value=value;
  const boxes=()=>e.pBrowse.children.filter(n=>n.id==='pDescriptionDraft'&&!n.hidden);
  async function open(k,text){
    assert.equal(e.owner.value,k);assert.ok(!e.personalForm.hidden&&!e.pBrowse.hidden&&!e.pList.disabled);
    assert.equal(e.pDetail.hidden,true);assert.equal(e.pCandidate.value,'');assert.equal(boxes().length,0);
    const n=calls.length,m=race.calls.length;
    await e.pList.onclick();assert.ok(e.pCandidate.children.some(n=>n.value===id));
    e.pCandidate.value=id;e.pCandidate.onchange();assert.equal(e.pOpen.disabled,false);await e.pOpen.onclick();
    assert.deepEqual(calls.slice(n),[['personalList',k,true],['personalInspect',k,id]]);
    assert.deepEqual(race.calls.slice(m).map(r=>[r.key,r.op]),inspection.map(op=>[k,op]));
    assert.equal(s.view().description,text);assert.equal(e.pDetail.hidden,false);assert.ok(e.pDetail.textContent.includes(text));
    assert.ok(!e.pDetail.textContent.includes(replacement));assert.equal(boxes().length,1);
    const [box]=boxes(),field=name=>box.children.find(n=>n.id===name);
    const edit=field('pEditDescription'),diff=field('pDescriptionDiff');
    assert.equal(edit.value,text);assert.equal(diff.textContent,'');form(k===key?draft:blank);
    return {box,edit,diff};
  }
  const {box,edit,diff}=await open(key,description),detail=e.pDetail.textContent;
  calls.length=0;
  let token;
  if(target!=='контроль'){
    edit.value=replacement;edit.oninput();assert.deepEqual(calls,[]);
    if(review){
      await placeClick(box,descriptionLabel)();
      assert.deepEqual(calls,[['personalDescriptionStage',key,id,description,replacement,s.view().revision]]);
      ({token}=await s.descriptionStages[0].result);assert.match(token,/^personal-edit:/);
      assert.match(diff.textContent,/^Обзор описания\./);assert.ok(diff.textContent.includes(replacement));
      calls.length=0;
    }
  }
  const summary=diff.textContent,io=()=>[...s.io(),s.journalReads(),race.calls.length],baseline=io();
  const inspect=[['inspect']],tab=target==='tabNew';
  function retained(expected=[]){
    assert.deepEqual(calls,expected);assert.deepEqual(io(),baseline);assert.equal(e.owner.value,key);
    assert.ok(!e.personalForm.hidden&&e.newForm.hidden&&!e.pBrowse.hidden&&!e.pDetail.hidden);
    assert.equal(e.pCandidate.value,id);assert.equal(e.pDetail.textContent,detail);form(draft);
    assert.equal(boxes().length,1);assert.equal(boxes()[0],box);assert.ok(box.children.includes(edit)&&!edit.hidden);
    assert.equal(edit.value,replacement);assert.equal(diff.textContent,summary);
    assert.deepEqual(s.descriptionDiscards,[]);assert.deepEqual(s.intentCounts(),[0,review?1:0]);
    if(review){assert.ok(box.children.includes(diff)&&!diff.hidden);assert.ok(s.controller.personalEdits.has(token));}
  }
  function notice(){
    assert.equal(e.switchNotice.hidden,false,'Нет общего предупреждения о смене контекста');
    assert.ok(!e.switchText.hidden);assert.match(e.switchText.textContent,/описани/i);
    for(const b of [e.switchStay,e.switchConfirm]){
      assert.ok(!b.hidden&&!b.disabled,b.id);assert.equal(typeof b.onclick,'function');
    }
    return e.switchConfirm.onclick;
  }
  async function ask(){
    assert.equal(e.switchNotice.hidden,true);assert.equal(e[target].disabled,false);
    if(tab)await e.tabNew.onclick();else await change('b');
    retained();return notice();
  }
  if(target==='контроль'){
    await change('b');assert.deepEqual(calls,inspect);
  }else{
    const stale=await ask();await e.switchStay.onclick();retained();assert.equal(e.switchNotice.hidden,true);
    let confirm=await ask();await stale();retained();assert.equal(notice(),confirm);
    if(!tab){
      refuse=true;await confirm();refuse=false;
      assert.equal(e.status.textContent,failure);assert.equal(e.switchNotice.hidden,true);retained(inspect);
      calls.length=0;const failed=confirm;confirm=await ask();await failed();retained();assert.equal(notice(),confirm);
    }
    await Promise.all([confirm(),confirm()]);await confirm();await stale();
    assert.deepEqual(calls,[...(tab?[]:inspect),...(review?[['personalDescriptionDiscard',token]]:[])]);
    assert.deepEqual(s.descriptionDiscards.map(c=>c.args),review?[[token]]:[]);
    if(review){
      assert.equal(await s.descriptionDiscards[0].result,true);
      await assert.rejects(s.controller.personalDescriptionTake(token),{code:'PreviewExpired'});
    }
  }
  assert.deepEqual(io(),baseline);assert.deepEqual(s.intentCounts(),[0,0]);assert.equal(e.switchNotice.hidden,true);
  calls.length=0;
  if(tab){
    assert.equal(e.owner.value,key);assert.ok(e.personalForm.hidden&&!e.newForm.hidden);assert.equal(e.body.value,'');
    await e.tabPersonal.onclick();assert.deepEqual(calls,[]);
  }else{
    form(blank);await open('b',second);calls.length=0;
    await change(key);assert.deepEqual(calls,inspect);assert.equal(e.switchNotice.hidden,true);
  }
  form(draft);await open(key,description);assert.deepEqual(s.intentCounts(),[0,0]);
  assert.deepEqual(s.descriptionDiscards.map(c=>c.args),review?[[token]]:[]);
});

const detailsLabel='Подготовить обзор темы и места';

// Наблюдаем вызовы getAPI до привязки штатной страницы, без подмены редакторов.
async function descriptionConflict(kind,container){
  // Карточка запрашивает Body, строгая проверка соседней правки — нет.
  const event={description,...({Busy:{busy:'Busy'},Time:{zone:zoneName},Days:wholeDay,
    Sensitivity:{sensitivity:'Personal'},Reminder:{flag:'0'},Categories:{categories:['Старое']}})[kind]};
  const trace=[],client=boot(kind==='Delete'?'проверка удаления':'описание',trace,'162.0',{event,projectBody:true});
  const api=client.browser.ewsReader,calls=[];
  for(const [name,run] of Object.entries(api))if(/^personal.*(Stage|Confirm|Discard)$/.test(name)){
    api[name]=(...args)=>{
      const call={name,args};calls.push(call);
      return call.result=run(...args);
    };
  }
  const s=await openPage(client,trace,key),{e}=s;
  const box=e.pBrowse.children.find(n=>n.id==='pDescriptionDraft'&&!n.hidden);
  const edit=box.children.find(n=>n.id==='pEditDescription');
  const locked=()=>!!(box.hidden||box.disabled||edit.hidden||edit.disabled||edit.readOnly);
  assert.equal(locked(),false);assert.equal(edit.value,description);
  const creation={pSubject:'Черновик создания',pBody:' Отдельный\nтекст создания\n',pLocation:'Другое место',
    pStart:'2030-08-02T20:00',pEnd:'2030-08-02T21:00',pBusy:'Tentative'};
  for(const [name,value] of Object.entries(creation))e[name].value=value;
  const initial=s.snapshot(),seq=s.controller.personalEditSeq;
  const io=()=>[...s.io(),s.journalReads(),s.wire.length];
  const baseline=io();
  if(kind!=='Subject'&&kind!=='Details'){e.pNewSubject.value=before;e.pNewSubject.oninput();}
  if(kind==='Details'){e.pNewSubject.value=after;e.pNewSubject.oninput();}
  if(kind==='Location'||kind==='Details'){
    e.pNewLocation.value=office;e.pNewLocation.oninput();e.pClearLocation.checked=false;e.pClearLocation.onchange();
  }
  if(kind==='Busy'){e.pNewBusy.value='Free';e.pNewBusy.onchange();}
  if(kind==='Time'){
    e.pNewStart.value='2030-07-04T05:15';e.pNewStart.oninput();
    e.pNewEnd.value='2030-07-04T06:45';e.pNewEnd.oninput();
  }
  const fields=[e.pNewSubject,e.pNewLocation,e.pNewBusy,e.pNewStart,e.pNewEnd,e.pEditSensitivity,
    e.pReminderMode,e.pReminderMinutes,e.pEditCategories];
  if(kind==='Sensitivity'){e.pEditSensitivity.value='Confidential';e.pEditSensitivity.onchange();}
  if(kind==='Reminder'){
    e.pReminderMode.value='on';e.pReminderMode.onchange();e.pReminderMinutes.value='0';e.pReminderMinutes.oninput();
  }
  if(kind==='Categories'){e.pEditCategories.value='А, Б; В';e.pEditCategories.oninput();}
  if(kind==='Days'){
    const {group,first,last}=daysForm(s);container=group;fields.push(first,last);
    first.value=last.value=autumn.start;first.oninput();last.onchange();
  }else container=e[container];
  const neighbours=fields.map(n=>n.value);
  const buttons=label=>container.children.filter(n=>!n.hidden&&n.textContent===label);
  function action(label){
    assert.ok(!container.hidden&&!container.disabled,label);
    const children=buttons(label);assert.equal(children.length,1,label);
    return placeClick({children},label);
  }
  function unchanged(value){
    assert.equal(edit.value,value);assert.deepEqual(fields.map(n=>n.value),neighbours);
    for(const [name,text] of Object.entries(creation))assert.equal(e[name].value,text,name);
    assert.deepEqual(s.snapshot(),initial);assert.deepEqual(s.posts,[]);assert.deepEqual(trace,[]);
  }
  function idle(value){
    assert.deepEqual(calls.map(c=>c.name),[]);assert.deepEqual(io(),baseline);
    assert.deepEqual(s.intentCounts(),[0,0]);assert.equal(s.controller.personalEditSeq,seq);
    assert.equal(locked(),false);unchanged(value);
  }
  async function review(label){
    await action(label)();
    assert.deepEqual(calls.map(c=>c.name),[`personal${kind}Stage`]);
    const {token}=await calls[0].result;assert.match(token,/^personal-edit:/);
    assert.deepEqual(s.requests,[...inspection,...inspection]);assert.deepEqual(s.intentCounts(),[0,1]);
    assert.equal(s.controller.personalEditSeq,seq+1n);unchanged(description);
    const mark=io(),back=action('Назад');
    return async()=>{
      await back();
      assert.deepEqual(calls.map(c=>c.name),[`personal${kind}Stage`,`personal${kind}Discard`]);
      assert.deepEqual(calls[1].args,[token]);assert.equal(await calls[1].result,true);
      assert.deepEqual(s.intentCounts(),[0,0]);assert.deepEqual(io(),mark);
      assert.equal(locked(),false);unchanged(description);
    };
  }
  assert.deepEqual(s.requests,inspection);idle(description);
  return {s,box,edit,locked,buttons,action,idle,review,io,unchanged,calls};
}

for(const [field,kind,container,prepare,save] of [
  ['тема','Subject','pSubjectActions','Подготовить сохранение','Сохранить'],
  ['тема и место','Details','pLocationDraft',detailsLabel,'Сохранить тему и место'],
  ['удаление','Delete','pBrowse','Предпросмотр перемещения в «Удалённые»','Переместить в «Удалённые»'],
  ['место','Location','pLocationActions','Подготовить сохранение места','Сохранить место'],
  ['занятость','Busy','pBusyDraft','Подготовить сохранение занятости','Сохранить занятость'],
  ['категории','Categories','pCategoriesDraft','Подготовить обзор категорий','Сохранить категории'],
  ['напоминание','Reminder','pReminderDraft','Подготовить обзор напоминания','Сохранить напоминание'],
  ['конфиденциальность','Sensitivity','pSensitivityDraft','Подготовить обзор конфиденциальности','Сохранить конфиденциальность'],
  ['даты','Days',null,'Подготовить сохранение дат','Сохранить даты'],
  ['время','Time','pTimeActions','Подготовить перенос','Сохранить время']
]){
  const open=()=>descriptionConflict(kind,container);
  test(`Описание → getAPI: явный сброс, подготовка (${field}) и отзыв`,async()=>{
    const {edit,box,idle,review}=await open();
    edit.value=replacement;edit.oninput();idle(replacement);
    await placeClick(box,'Сбросить черновик описания')();idle(description);
    const back=await review(prepare);await back();
  });
  for(const [mode,value] of [['замена',replacement],['очистка',''],['недопустимый символ','Текст\u0001\n']])
  test(`Описание → getAPI: ${mode} блокирует подготовку (${field})`,async()=>{
    const {edit,action,buttons,idle,box,review}=await open(),saved=action(prepare);
    edit.value=value;edit.oninput();idle(value);
    const current=buttons(prepare).find(n=>!n.disabled);
    if(current&&current.onclick!==saved)await current.onclick();
    await saved();idle(value);
    await placeClick(box,'Сбросить черновик описания')();idle(description);
    const back=await review(prepare);await back();
  });
  test(`Описание → getAPI: обзор (${field}) блокирует ввод до Назад`,async()=>{
    const {locked,review}=await open(),back=await review(prepare);
    const disabled=locked();await back();assert.ok(disabled,'Во время обзора описание доступно для ввода');
  });
  test(`Описание → getAPI: сохранённое подтверждение (${field}) не обходит черновик`,async()=>{
    const {s,edit,action,review,io,unchanged,calls}=await open();
    const input=edit.oninput;await review(prepare);
    const confirm=action(save),mark=io(),seq=s.controller.personalEditSeq;
    // Имитируем запоздалый ввод, даже если поле уже заблокировано.
    edit.value=replacement;input.call(edit);await confirm();
    assert.deepEqual(calls.filter(c=>/Stage$|Confirm$/.test(c.name)).map(c=>c.name),[`personal${kind}Stage`]);
    assert.equal(s.controller.personalEditSeq,seq);assert.deepEqual(io(),mark);unchanged(replacement);
  });
}
test('Тема и место: точные публичные сигнатуры без внутренних методов',()=>{
  const {api}=boot('сверка',[],'162.0');
  const {functions}=JSON.parse(read('schema.json')).find(n=>n.namespace==='ewsReader');
  const pair=['key','id','expectedSubject','expectedLocation','newSubject','newLocation','revision'];
  const params=[pair,pair,['token'],['token'],['key','id']];
  for(const names of [Object.keys(api),functions.map(f=>f.name)]){
    assert.deepEqual(names.filter(n=>n.startsWith('personalDetails')),detailsAPI);
    const first=names.indexOf('personalDetailsCheck');
    assert.deepEqual(names.slice(first,first+detailsAPI.length),detailsAPI);
  }
  for(const [i,name] of detailsAPI.entries()){
    assert.equal(typeof api[name],'function',name);assert.equal(api[name].length,params[i].length,name);
    assert.deepEqual(functions.find(f=>f.name===name),{name,type:'function',async:true,
      parameters:params[i].map(name=>({name,type:'string'}))});
  }
  for(const name of ['personalDetailsTake','personalDetailsUpdate','personalDetailsReserve'])assert.ok(!(name in api));
  assert.ok(!html.includes(detailsLabel));
  assert.ok(!html.includes('Сохранить тему и место'));
});
for(const allDay of [false,true])test(`Штатная карточка → getAPI: тема и место без записи, весь день=${allDay}`,async()=>{
  const s=await card('сверка','162.0',{event:allDay?wholeDay:{}}),{e,wire,event,detailsChecks}=s;
  const panel=html.match(/<section\b[^>]*\bid="pBrowse"[^>]*>([\s\S]*?)<\/section>/)?.[1];
  const rest=panel.match(/<fieldset\b[^>]*\bid="pLocationDraft"[^>]*>[\s\S]*?<\/fieldset>([\s\S]*)/)?.[1];
  assert.ok(e.pCheckDetails,'Нет кнопки pCheckDetails в штатной карточке');
  assert.match(rest,/<button\b(?=[^>]*\bid="pCheckDetails")(?=[^>]*\btype="button")[^>]*>/);
  assert.match(rest,/<\w+\b(?=[^>]*\bid="pDetailsDiff")(?=[^>]*\brole="status")[^>]*>/);
  const revision=s.view().revision,reads=s.io()[1],bytes=s.snapshot().bytes,seq=s.controller.personalEditSeq;
  e.pLocation.value='Черновик места';
  e.pNewSubject.value=after;e.pNewSubject.oninput();
  e.pNewLocation.value=office;e.pNewLocation.oninput();
  assert.deepEqual(detailsChecks,[]);assert.deepEqual(s.requests,inspection);
  async function check(clear,stale=false){
    const location=clear?'':office,n=wire.length,i=detailsChecks.length,initial={...event};
    const noReview=()=>{
      assert.ok(!e.pLocationDraft.children.some(b=>['Назад','Сохранить тему и место'].includes(b.textContent)));
      assert.deepEqual(s.details,{stages:[],tokens:[],confirms:[],discards:[]});
    };
    noReview();
    assert.ok(!e.pBrowse.hidden&&!e.pCheckDetails.hidden&&!e.pCheckDetails.disabled);
    await e.pCheckDetails.onclick();
    noReview();
    assert.deepEqual(detailsChecks.slice(i).map(c=>c.args),[[key,id,before,'Зал',after,location,revision]]);
    const strict=wire.slice(n);
    assert.deepEqual(strict.map(r=>r.op),inspection);
    for(const {xml} of strict)assert.match(xml,/:EffectiveRights"/);
    assert.doesNotMatch(strict[0].xml,/<t:Mailbox>/);
    assert.ok(strict[1].xml.includes(`<t:EmailAddress>${owner}</t:EmailAddress>`));
    for(const part of ['ItemId Id="one"','item:Subject','calendar:Location'])assert.ok(strict[2].xml.includes(part));
    assert.equal(e.pDetailsDiff.hidden,false);
    const text=e.pDetailsDiff.textContent;
    assert.ok(text.includes('Ничего не сохранено.'),text);
    if(stale){
      await assert.rejects(detailsChecks[i].result,{code:'Stale'});
      assert.match(text,/не удалось|заново|изменил/i);assert.ok(!text.includes(after)&&!text.includes(office));
    }else{
      assert.deepEqual(structuredClone(await detailsChecks[i].result),{owner,before:{subject:before,location:'Зал'},after:{subject:after,location}});
      assert.ok(text.includes(owner),text);
      for(const [old,next] of [[before,after],['Зал',location||'очистить']])
        assert.ok(text.includes(old)&&text.indexOf(old)<text.indexOf(next),text);
      if(clear)assert.ok(!text.includes(office));
    }
    assert.equal(s.io()[1],reads);assert.deepEqual(s.snapshot(),{bytes,event:initial});
    assert.deepEqual(s.posts,[]);assert.deepEqual(s.trace,[]);assert.deepEqual(s.intentCounts(),[0,0]);
    assert.equal(s.controller.personalEditSeq,seq);
    assert.deepEqual([e.pSubject.value,e.pLocation.value],['Черновик создания','Черновик места']);
  }
  for(const clear of [false,true]){
    e.pClearLocation.checked=clear;e.pClearLocation.onchange();await check(clear);
  }
  event.location='Другой зал';await check(true,true);
  event.location='Зал';s.row.ck=event.ck='v2';await check(true,true);
});

for(const allDay of [false,true])for(const clear of [false,true])
test(`Обзор темы и места через тестовый адаптер: весь день=${allDay}, очистка=${clear}`,async()=>{
  const trace=[],s=boot('сверка',trace,'162.0',{event:allDay?wholeDay:{}}),{controller,wire}=s;
  const staged=[],issued=[],discarded=[],failures=[];
  const adapter={async stage(...args){
    staged.push(args);
    try{
      const result=await controller.personalDetailsStage(...args);
      issued.push(structuredClone(result));return result;
    }catch(error){failures.push(error.code);throw error;}
  },discard(...args){discarded.push(args);return controller.personalDetailsDiscard(...args);}};
  const {e}=await openPage(s,trace,key,null,null,null,null,adapter);
  const initial=s.snapshot(),reads=s.journalReads(),ioReads=s.io()[1],box=e.pLocationDraft;
  const raw=clear?office:'очистить',location=clear?'':raw;
  const args=[key,id,before,'Зал',after,location,s.view().revision];
  e.pLocation.value='Черновик места';e.pNewSubject.value=after;e.pNewSubject.oninput();
  e.pNewLocation.value=raw;e.pNewLocation.oninput();e.pClearLocation.checked=clear;e.pClearLocation.onchange();
  function unchanged(ck='v'){
    assert.deepEqual([e.pSubject.value,e.pLocation.value,e.pNewSubject.value,e.pNewLocation.value,e.pClearLocation.checked],
      ['Черновик создания','Черновик места',after,raw,clear]);
    assert.deepEqual(s.snapshot(),{bytes:initial.bytes,event:{...initial.event,ck}});
    assert.deepEqual(s.posts,[]);assert.deepEqual(trace,[]);
  }
  function action(label){
    assert.ok(!box.hidden&&!box.disabled);
    const buttons=box.children.filter(n=>!n.hidden&&n.textContent===label);
    assert.equal(buttons.length,1,label);assert.equal(buttons[0].tag,'button');
    return placeClick({children:buttons},label);
  }
  assert.deepEqual(s.requests,inspection);await e.pCheckDetails.onclick();
  const checked=wire.slice(inspection.length),mark=wire.length;
  assert.deepEqual(s.detailsChecks.map(c=>c.args),[args]);assert.deepEqual(checked.map(r=>r.op),inspection);
  for(const {xml} of checked)assert.match(xml,/:EffectiveRights"/);
  assert.equal(s.journalReads(),reads);assert.equal(s.io()[1],ioReads);unchanged();
  const text=`Ящик: ${owner} · Тема. Было: ${before} → Стало: ${after} · Место. Было: Зал → Стало: ${clear?'очистить':'«очистить»'}. Ничего не сохранено.`;
  assert.equal(e.pDetailsDiff.textContent,text);
  e.pDetailsDiff.textContent=''; // Обзор должен вывести результат заново, а не оставить текст сверки.
  const run=action(detailsLabel);await Promise.all([run(),run()]);
  assert.deepEqual(staged,[args]);assert.deepEqual(wire.slice(mark),checked);
  assert.equal(s.journalReads(),reads+2);assert.equal(s.io()[1],ioReads+6);
  assert.equal(issued.length,1);const {token}=issued[0];assert.match(token,/^personal-edit:/);
  assert.deepEqual(issued[0],{owner,before:{subject:before,location:'Зал'},after:{subject:after,location},token});
  assert.deepEqual(s.intentCounts(),[0,1]);assert.deepEqual(discarded,[]);unchanged();
  assert.equal(e.pDetailsDiff.hidden,false);assert.equal(e.pDetailsDiff.textContent,text);
  const back=action('Назад'),io=s.io();await Promise.all([back(),back()]);await run();
  assert.deepEqual(discarded,[[token]]);assert.equal(controller.personalDetailsDiscard(token),false);
  assert.deepEqual(s.intentCounts(),[0,0]);assert.equal(e.pDetailsDiff.textContent,'');
  assert.deepEqual(staged,[args]);assert.deepEqual(s.io(),io);unchanged();
  s.row.ck=s.event.ck='v2';await action(detailsLabel)();
  assert.deepEqual(staged,[args,args]);assert.deepEqual(failures,['Stale']);
  assert.deepEqual(wire.slice(mark),[...checked,...checked]);assert.equal(s.detailsChecks.length,1);
  assert.equal(s.journalReads(),reads+3);assert.equal(s.io()[1],ioReads+9);
  assert.equal(e.pDetailsDiff.textContent,'Не удалось подготовить обзор темы и места. Ничего не сохранено.');
  assert.ok(!e.pDetailsDiff.textContent.includes(after));
  assert.equal(issued.length,1);assert.deepEqual(discarded,[[token]]);assert.deepEqual(s.intentCounts(),[0,0]);unchanged('v2');
});
const spring={start:'2025-03-09',end:'2025-03-10'},autumn={start:'2025-11-02',end:'2025-11-03'};
const movedDay={ck:'v2',start:'2025-11-02T04:00:00Z',end:'2025-11-03T05:00:00+00:00'};
function stageDays(s,dates=spring,day=autumn.start){
  return s.controller.personalDaysStage(key,id,dates.start,dates.end,zoneName,day,day,s.view().revision);
}
async function noReplay(s,...tokens){
  const io=s.io();
  for(const token of tokens)await assert.rejects(s.controller.personalDaysConfirm(token),{code:'PreviewExpired'});
  assert.deepEqual(s.io(),io);assert.deepEqual(s.intentCounts(),[0,0]);
}
for(const mode of ['успех','разрыв до применения','разрыв после применения'])
test(`Внутренний перенос 23 → 25 часов: ${mode}`,async()=>{
  const s=await card(mode,'162.0',{event:wholeDay}),initial=s.snapshot();
  const {token,...view}=await stageDays(s),strict=s.wire.slice(inspection.length);
  assert.deepEqual(structuredClone(view),{owner,zoneId:zoneName,before:spring,after:autumn});
  assert.match(token,/^personal-edit:/);assert.deepEqual(strict.map(r=>r.op),inspection);
  for(const {xml} of strict)assert.match(xml,/:EffectiveRights"/);
  assert.deepEqual(s.snapshot(),initial);assert.deepEqual(s.trace,[]);
  const mark=s.wire.length,confirm=s.controller.personalDaysConfirm(token),success=mode==='успех';
  if(success)assert.deepEqual(structuredClone(await confirm),{...structuredClone(view),verified:true});
  else await assert.rejects(confirm,{code:'Uncertain'});
  await noReplay(s,token);
  const {op,xml,log}=s.daysPost;
  assert.deepEqual(s.posts,[s.daysPost]);
  assert.deepEqual(s.wire.slice(mark),[...strict,{op,xml},...(success?[strict[2]]:[])]);
  const unchanged=mode==='разрыв до применения';
  assert.deepEqual(s.event,unchanged?initial.event:{...initial.event,...movedDay});
  if(success){
    assert.deepEqual(s.trace,['резерв','UpdateItem','разбор UpdateItem','GetItem','разбор GetItem','освобождение']);
    assert.deepEqual(await s.journal(),other);return;
  }
  const saved=s.snapshot(),dates=unchanged?spring:autumn;
  assert.deepEqual(JSON.parse(saved.bytes),log);
  await assert.rejects(stageDays(s),{code:'Uncertain'});
  assert.deepEqual(s.snapshot(),saved);assert.deepEqual(s.trace,['резерв','UpdateItem']);
  const next=await card('перезапуск','162.0',{...saved,dates}),n=next.wire.length;
  const result=await next.controller.personalDaysReconcile(key,id);
  assert.deepEqual(structuredClone(result),{owner,state:unchanged?'unchanged':'target-present',verified:false});
  await noReplay(next,token);
  await assert.rejects(stageDays(next,dates,unchanged?autumn.start:spring.start),{code:'Uncertain'});
  await assert.rejects(next.controller.personalSubjectStage(key,id,before,after,next.view().revision),{code:'Uncertain'});
  assert.deepEqual(next.wire.slice(n),strict);assert.deepEqual(next.snapshot(),saved);
  assert.deepEqual(next.trace,[]);assert.deepEqual(next.intentCounts(),[0,0]);
  assert.deepEqual([...s.posts,...next.posts],[s.daysPost]);
});

test('Два токена дат одного ID: второй отклонён до резерва первого',async()=>{
  const restore={event:wholeDay},s=await card('успех','162.0',restore),initial=s.snapshot();
  const {token,...view}=await stageDays(s),strict=s.wire.slice(inspection.length);
  const second=await stageDays(s,spring,'2025-11-04');
  assert.notEqual(second.token,token);assert.deepEqual(s.intentCounts(),[0,2]);
  const hold=restore.hold={},entered=new Promise(resolve=>{hold.enter=resolve;});
  hold.reply=new Promise(resolve=>{hold.release=resolve;});
  const mark=s.wire.length,winning=s.controller.personalDaysConfirm(token);
  try{
    await Promise.race([entered,winning.then(()=>assert.fail('Нет сверки до записи'))]);
    const io=s.io();
    const losing=assert.rejects(s.controller.personalDaysConfirm(second.token),{code:'Uncertain'});
    await Promise.race([losing,new Promise((_,reject)=>setImmediate(()=>reject(Error('Второй токен ждёт первого'))))]);
    assert.deepEqual(s.io(),io);assert.deepEqual(s.wire.slice(mark),strict);
    assert.deepEqual(s.posts,[]);assert.deepEqual(s.trace,[]);assert.deepEqual(s.snapshot(),initial);
    await noReplay(s,token,second.token);
  }finally{hold.release();await winning;}
  assert.deepEqual(structuredClone(await winning),{...structuredClone(view),verified:true});
  await noReplay(s,token,second.token);
  assert.deepEqual(s.posts,[s.daysPost]);assert.deepEqual(await s.journal(),other);
});

for(const subject of [true,false])test(`Несохранённые даты и ${subject?'тема':'место'}: форма → настоящий API`,async()=>{
  const s=await card('даты','162.0',{event:wholeDay}),{e}=s;
  const group=e.pBrowse.children.find(n=>n.tag==='fieldset'&&!n.hidden&&n.children.some(el=>el.id==='pDaysFirst'));
  const first=group.children.find(n=>n.id==='pDaysFirst'),last=group.children.find(n=>n.id==='pDaysLast');
  e.pNewLocation.value=office;e.pNewLocation.oninput();
  const host=subject?e.pSubjectActions:e.pLocationActions;
  const stage=host.children.find(n=>n.textContent.startsWith('Подготовить'));
  const old=stage.onclick,io=s.io(),bytes=s.snapshot().bytes;
  first.value=last.value='2025-11-02';first.oninput();last.onchange();
  assert.equal(stage.disabled,true);await old();assert.deepEqual(s.io(),io);
  assert.deepEqual(s.intentCounts(),[0,0]);assert.deepEqual(s.stages,[]);
  await placeClick(group,'Сравнить даты')();
  assert.equal(stage.disabled,true);await old();assert.deepEqual(s.requests,[...inspection,...inspection]);
  assert.deepEqual(s.intentCounts(),[0,0]);assert.equal(s.io()[1],io[1]);
  await placeClick(group,'Вернуть исходные даты без записи')();
  assert.deepEqual([first.value,last.value],['2025-03-09','2025-03-09']);
  assert.deepEqual([e.pSubject.value,e.pNewSubject.value,e.pNewLocation.value],['Черновик создания',' '+after+' ',office]);
  assert.equal(stage.disabled,false);assert.equal(s.io()[1],io[1]);assert.deepEqual(s.requests,[...inspection,...inspection]);
  await stage.onclick();assert.deepEqual(s.intentCounts(),[0,1]);assert.deepEqual(s.requests,[...inspection,...inspection,...inspection]);
  assert.deepEqual(s.wire.slice(-3),s.wire.slice(3,6));
  await placeClick(host,'Назад')();assert.deepEqual(s.intentCounts(),[0,0]);
  assert.deepEqual(s.posts,[]);assert.deepEqual(s.snapshot().bytes,bytes);assert.deepEqual(s.trace,[]);
});
const daysAPI=['personalDaysCheck','personalDaysStage','personalDaysConfirm','personalDaysDiscard','personalDaysReconcile'];
test('Внутренний перенос: строгие чтения → одноразовое намерение → XML, публичный контракт дат',async()=>{
  const s=await card('даты','162.0',{event:wholeDay}),c=s.controller,bytes=s.snapshot().bytes;
  const args=[key,id,'2025-03-09','2025-03-10',zoneName,'2025-11-02','2025-11-02',s.view().revision];
  assert.deepEqual(Object.keys(s.api).filter(n=>n.startsWith('personalDays')),daysAPI);
  const expected=await s.api.personalDaysCheck(...args),reads=s.wire.slice(-3);
  const {token,...view}=await c.personalDaysStage(...args);
  assert.deepEqual(structuredClone(expected),{owner,zoneId:zoneName,before:{start:'2025-03-09',end:'2025-03-10'},after:{start:'2025-11-02',end:'2025-11-03'}});
  assert.deepEqual(structuredClone(view),structuredClone(expected));assert.deepEqual(s.intentCounts(),[0,1]);
  const taken=await c.personalDaysTake(token);assert.deepEqual(taken,expected);
  await assert.rejects(c.personalDaysTake(token),{code:'PreviewExpired'});
  assert.deepEqual(s.wire.slice(3),[...reads,...reads,...reads]);
  const xml=c.W.personalDaysUpdate(id,s.event.ck,taken.zoneId,taken.before.start,taken.before.end,taken.after.start,taken.after.end);
  assert.equal(xml,s.timePost.xml.replace(movedStart,'2025-11-02T04:00:00.000Z').replace(movedEnd,'2025-11-03T05:00:00.000Z'));
  assert.deepEqual(s.intentCounts(),[0,0]);assert.deepEqual(s.posts,[]);assert.deepEqual(s.snapshot().bytes,bytes);
  const ro=await card('даты','163.0',{event:wholeDay}),io=ro.io();
  await assert.rejects(ro.controller.personalDaysStage(...args),{code:'BETA_READONLY'});
  assert.deepEqual(ro.io(),io);assert.deepEqual(ro.intentCounts(),[0,0]);
});

// Явный адаптер в VM должен по-прежнему передавать вызовы внутреннему контроллеру.
for(const mode of ['успех','разрыв после применения'])test(`Даты через тестовый адаптер карточки → контроллер: ${mode}`,async()=>{
  const trace=[],client=boot(mode,trace,'162.0',{event:wholeDay}),c=client.controller;
  const staged=[],discarded=[],confirmed=[];
  const adapter={async stage(...args){const result=await c.personalDaysStage(...args);staged.push(result.token);return result;},
    discard(t){discarded.push(t);return c.personalDaysDiscard(t);},confirm(t){confirmed.push(t);return c.personalDaysConfirm(t);}};
  const s=await openPage(client,trace,key,adapter),{e}=s;
  assert.deepEqual(Object.keys(client.api).filter(n=>n.startsWith('personalDays')),daysAPI);
  const group=e.pBrowse.children.find(n=>n.children.some(el=>el.id==='pDaysFirst'));
  const press=name=>{const b=group.children.find(n=>n.textContent===name&&!n.hidden);assert.ok(b&&!b.disabled,name);return b.onclick;};
  for(const field of ['pDaysFirst','pDaysLast']){
    const n=group.children.find(n=>n.id===field);n.value=autumn.start;n.oninput();
  }
  const stage=group.children.find(n=>n.textContent==='Подготовить сохранение дат');
  assert.equal(stage.disabled,true);await stage.onclick();assert.deepEqual(s.requests,inspection);
  e.pNewSubject.value=before;e.pNewSubject.oninput();
  const prepare=press('Подготовить сохранение дат');await prepare();
  const old=press('Сохранить даты');await press('Назад')();assert.equal(staged.length,1);
  assert.deepEqual(discarded,[staged[0]]);await noReplay(s,staged[0]);
  await prepare();assert.equal(staged.length,2);assert.notEqual(staged[0],staged[1]);
  await old();assert.deepEqual(confirmed,[]);assert.deepEqual(s.posts,[]);
  const send=press('Сохранить даты');await Promise.all([send(),send()]);await send();
  assert.deepEqual(confirmed,[staged[1]]);assert.deepEqual(discarded,[staged[0]]);
  assert.deepEqual(s.posts,[s.daysPost]);assert.equal(e.pSubject.value,'Черновик создания');
  const success=mode==='успех';
  assert.deepEqual(s.requests,[...inspection,...inspection,...inspection,...inspection,'UpdateItem',...(success?['GetItem']:[])]);
  assert.match(e.pBrowseStatus.textContent,success?/Даты сохранены и проверены/:/неизвестен.*не повторяйте/i);
  assert.deepEqual(await s.journal(),success?other:s.daysPost.log.entries);await noReplay(s,...staged);
});

function daysForm({e}){
  e.pNewSubject.value=before;e.pNewSubject.oninput();
  const group=e.pBrowse.children.find(n=>!n.hidden&&n.children.some(el=>el.id==='pDaysFirst'));
  assert.ok(group&&!group.disabled,'Нет доступной формы дат');
  function node(id){
    const n=group.children.find(el=>el.id===id);
    assert.ok(n&&!n.hidden,id);return n;
  }
  return {group,node,first:node('pDaysFirst'),last:node('pDaysLast')};
}

for(const mode of ['Назад','успех','разрыв после применения'])
test(`Штатная карточка → getAPI: перенос 23 → 25 часов, ${mode}`,async()=>{
  const s=await card(mode,'162.0',{event:wholeDay}),initial=s.snapshot();
  const {group,first,last}=daysForm(s),{wire,e}=s;
  assert.deepEqual([first.value,last.value],[spring.start,spring.start]);
  first.value=last.value=autumn.start;first.oninput();last.onchange();
  await placeClick(group,'Подготовить сохранение дат')();
  assert.deepEqual(s.daysStages,[[key,id,spring.start,spring.end,zoneName,autumn.start,autumn.start,s.view().revision]]);
  assert.equal(s.daysTokens.length,1);
  const [token]=s.daysTokens,strict=wire.slice(inspection.length),mark=wire.length;
  assert.match(token,/^personal-edit:/);assert.deepEqual(s.intentCounts(),[0,1]);
  assert.deepEqual(strict.map(r=>r.op),inspection);
  for(const {xml} of strict)assert.match(xml,/:EffectiveRights"/);
  assert.doesNotMatch(strict[0].xml,/<t:Mailbox>/);
  assert.ok(strict[1].xml.includes(`<t:EmailAddress>${owner}</t:EmailAddress>`));
  assert.ok(strict[2].xml.includes(`<t:ItemId Id="${id}"`));
  assert.deepEqual(s.snapshot(),initial);assert.deepEqual(s.posts,[]);assert.deepEqual(s.trace,[]);
  const save=placeClick(group,'Сохранить даты');
  if(mode==='Назад'){
    const io=s.io();await placeClick(group,'Назад')();await save();
    assert.deepEqual(s.daysDiscards,[[token]]);assert.deepEqual(s.daysConfirms,[]);
    assert.deepEqual(s.intentCounts(),[0,0]);
    await assert.rejects(s.api.personalDaysConfirm(token),{code:'PreviewExpired'});
    assert.deepEqual(s.io(),io);assert.deepEqual(s.snapshot(),initial);assert.deepEqual(s.posts,[]);return;
  }
  await Promise.all([save(),save()]);await save();
  assert.deepEqual(s.daysConfirms,[[token]]);assert.deepEqual(s.daysDiscards,[]);
  assert.deepEqual(s.intentCounts(),[0,0]);assert.deepEqual(s.posts,[s.daysPost]);
  const {op,xml,log}=s.daysPost,success=mode==='успех';
  assert.deepEqual(wire.slice(mark),[...strict,{op,xml},...(success?[strict[2]]:[])]);
  assert.deepEqual(s.event,{...initial.event,...movedDay});
  assert.equal(e.pSubject.value,'Черновик создания');
  if(success){
    assert.match(e.pBrowseStatus.textContent,/Даты сохранены и проверены/);
    assert.deepEqual(s.trace,['резерв','UpdateItem','разбор UpdateItem','GetItem','разбор GetItem','освобождение']);
    assert.deepEqual(await s.journal(),other);return;
  }
  assert.match(e.pBrowseStatus.textContent,/неизвестен.*не повторяйте/i);
  assert.deepEqual(s.trace,['резерв','UpdateItem','неизвестно']);
  const saved=s.snapshot();assert.deepEqual(JSON.parse(saved.bytes),log);
  const next=await card('перезапуск','162.0',{...saved,dates:autumn}),form=daysForm(next);
  assert.deepEqual([next.row.ck,next.row.a,next.row.b],[movedDay.ck,autumn.start,autumn.end]);
  assert.deepEqual([form.first.value,form.last.value],[autumn.start,autumn.start]);
  const check=form.node('pDaysReconcile');
  assert.equal(check.type,'button');assert.equal(check.disabled,false);
  assert.deepEqual(next.daysReconciles,[]);assert.deepEqual(next.requests,inspection);
  await check.onclick();
  assert.deepEqual(next.daysReconciles,[[key,id]]);
  assert.deepEqual(next.wire.slice(inspection.length),strict);
  assert.deepEqual(next.daysStages,[]);assert.deepEqual(next.daysConfirms,[]);
  assert.deepEqual(next.posts,[]);assert.deepEqual(next.trace,[]);assert.deepEqual(next.snapshot(),saved);
  assert.deepEqual(next.intentCounts(),[0,0]);
  const text=form.node('pDaysReconcileStatus').textContent;
  assert.match(text,/Даты (?:соответствуют запрошенному изменению|совпадают с запрошенными)|Запрошенные даты найдены/i);
  assert.match(text,/Сохранение не подтверждено\. Не повторяйте/i);
  assert.doesNotMatch(text,/даты (?:сохранены|изменены нами)|вы (?:сохранили|изменили)|сохранение подтверждено/i);
});

async function recoverWithoutRow(saved,field,method,strict){
  const trace=[],audit={calls:[],writes:[]};
  const s=boot('перезапуск',trace,'162.0',{...saved,noRow:true},audit),bytes=audit.bytes();
  assert.equal(s.row,undefined);assert.deepEqual(bytes[0],saved.bytes);
  const e=await personalTab(s,trace,key);
  const calls=()=>s.recovery.map(({name,args})=>[name,...args]);
  const expected=[];
  function unchanged(){
    assert.deepEqual(calls(),expected);assert.deepEqual(audit.writes,[]);
    assert.deepEqual(audit.bytes(),bytes);assert.deepEqual(s.posts,[]);
    assert.deepEqual(s.intentCounts(),[0,0]);assert.deepEqual(s.deleteConfirms,[]);
    if(field==='busy')assert.deepEqual([s.busyStages,s.busyConfirms,s.busyDiscards],[[],[],[]]);
    if(field==='reminder')assert.deepEqual(s.reminder,{stages:[],tokens:[],confirms:[],discards:[]});
    if(field==='sensitivity')assert.deepEqual(s.sensitivity,{stages:[],tokens:[],confirms:[],discards:[]});
    if(field==='categories')assert.deepEqual(s.categories,{stages:[],tokens:[],confirms:[],discards:[]});
    if(field==='details')assert.deepEqual(s.details,{stages:[],tokens:[],confirms:[],discards:[]});
  }
  unchanged();assert.deepEqual(audit.calls,[]);
  for(const name of ['pEditPendingList','pEditPendingChoice','pEditPendingCheck','pEditPendingStatus'])
    assert.ok(e[name],`В meetings.html отсутствует ${name}`);
  async function list(k,mail,items){
    assert.ok(!e.pEditPendingList.hidden&&!e.pEditPendingList.disabled);
    await e.pEditPendingList.onclick();
    expected.push(['personalEditPending',k]);unchanged();
    assert.deepEqual(structuredClone(await s.recovery.at(-1).result),{owner:mail,items});
    if(!items.length){
      assert.ok(e.pEditPendingChoice.children.length<=1);
      assert.equal(e.pEditPendingCheck.disabled,true);
    }
  }
  await list(key,owner,field?[{id,at:now,field}]:[]);
  assert.deepEqual(audit.calls,[]);
  if(field){
    assert.equal(e.pEditPendingChoice.children.length,2);
    assert.equal(e.pEditPendingChoice.disabled,false);
    if(field==='sensitivity'||field==='categories'||field==='details'){
      const option=e.pEditPendingChoice.children[1];
      const label=field==='details'?'Тема и место':field==='categories'?'Категории':'Конфиденциальность';
      assert.ok(option.textContent.startsWith(`${option.value}. ${label} — `),option.textContent);
      assert.equal(e.pEditPendingCheck.disabled,true);
    }
    if(field==='busy'||field==='reminder'){
      assert.match(e.pEditPendingChoice.children[1].textContent,field==='busy'?/Занятость/:/Напоминание — /);
      assert.equal(e.pEditPendingCheck.disabled,true);
    }
    e.pEditPendingChoice.value=e.pEditPendingChoice.children[1].value;
    await e.pEditPendingChoice.onchange();
    unchanged();assert.deepEqual(audit.calls,[]);
    assert.ok(!e.pEditPendingCheck.hidden&&!e.pEditPendingCheck.disabled);
    await e.pEditPendingCheck.onclick();
    expected.push([method,key,id]);unchanged();
    assert.deepEqual(structuredClone(await s.recovery.at(-1).result),{owner,state:'target-present',verified:false});
    assert.deepEqual(s.requests,inspection);
    assert.deepEqual(audit.calls,strict.map(r=>({key,...r})));
    assert.equal(e.pEditPendingStatus.hidden,false);
    assert.match(e.pEditPendingStatus.textContent,/совпада/i);
    assert.match(e.pEditPendingStatus.textContent,/не подтвержд/i);
    if(field==='busy'||field==='reminder'||field==='sensitivity'||field==='categories'||field==='details')assert.equal(e.pEditPendingStatus.textContent,
      'Значение поля совпадает с запрошенным. Изменение не подтверждено. Повторной записи не было.');
  }
  e.owner.value='b';await e.owner.onchange();unchanged();
  await list('b','b@example.invalid',[]);
  assert.deepEqual(s.requests,field?inspection:[]);
}

for(const allDay of [false,true])for(const clear of [false,true])
for(const mode of ['Назад','успех','разрыв после применения'])
test(`Штатная карточка → getAPI: тема и место, весь день=${allDay}, очистка=${clear}, ${mode}`,async()=>{
  const s=await card(mode,'162.0',{event:allDay?wholeDay:{}}),{e,wire,details}=s;
  const initial=s.snapshot(),location=clear?'':office,box=e.pLocationDraft;
  e.pLocation.value='Черновик места';e.pNewSubject.value=after;e.pNewSubject.oninput();
  e.pNewLocation.value=office;e.pNewLocation.oninput();e.pClearLocation.checked=clear;e.pClearLocation.onchange();
  const draft=()=>assert.deepEqual([e.pSubject.value,e.pLocation.value],['Черновик создания','Черновик места']);
  function action(label){
    assert.ok(!box.hidden&&!box.disabled);
    const children=box.children.filter(b=>!b.hidden&&b.textContent===label);
    assert.equal(children.length,1,label);assert.equal(children[0].tag,'button');
    return placeClick({children},label);
  }
  const stage=action(detailsLabel);await Promise.all([stage(),stage()]);
  const args=[key,id,before,'Зал',after,location,s.view().revision];
  assert.deepEqual(details.stages,[args]);assert.equal(details.tokens.length,1);
  const [token]=details.tokens,strict=wire.slice(inspection.length),mark=wire.length;
  assert.match(token,/^personal-edit:/);assert.deepEqual(s.intentCounts(),[0,1]);
  assert.deepEqual(strict.map(r=>r.op),inspection);
  for(const {xml} of strict)assert.match(xml,/:EffectiveRights"/);
  assert.doesNotMatch(strict[0].xml,/<t:Mailbox>/);
  assert.ok(strict[1].xml.includes(`<t:EmailAddress>${owner}</t:EmailAddress>`));
  for(const part of ['ItemId Id="one"','item:Subject','calendar:Location'])assert.ok(strict[2].xml.includes(part));
  assert.equal(e.pDetailsDiff.hidden,false);
  assert.equal(e.pDetailsDiff.textContent,`Ящик: ${owner} · Тема. Было: ${before} → Стало: ${after} · Место. Было: Зал → Стало: ${clear?'очистить':`«${office}»`}. Ничего не сохранено.`);
  assert.deepEqual(s.snapshot(),initial);assert.deepEqual(s.trace,[]);assert.deepEqual(s.posts,[]);draft();
  const save=action('Сохранить тему и место'),back=action('Назад');
  if(mode==='Назад'){
    const io=s.io();await back();await back();await save();
    assert.deepEqual(details.discards,[[token]]);assert.deepEqual(details.confirms,[]);
    assert.deepEqual(s.intentCounts(),[0,0]);assert.equal(e.pDetailsDiff.textContent,'');
    await assert.rejects(s.api.personalDetailsConfirm(token),{code:'PreviewExpired'});
    assert.deepEqual(s.io(),io);assert.deepEqual(s.snapshot(),initial);assert.deepEqual(s.posts,[]);draft();return;
  }
  await Promise.all([save(),save()]);await save();draft();
  assert.deepEqual(details,{stages:[args],tokens:[token],confirms:[[token]],discards:[]});
  const post=s.detailsPost(location),{op,xml,log}=post,success=mode==='успех';
  assert.deepEqual(s.posts,[post]);assert.deepEqual(s.intentCounts(),[0,0]);
  assert.deepEqual(wire.slice(mark),[...strict,{op,xml},...(success?[strict[2]]:[])]);
  assert.deepEqual(s.event,{...initial.event,ck:'v2',subject:after,location});
  if(success){
    assert.match(e.pBrowseStatus.textContent,/Тема и место сохранены и проверены/);
    assert.deepEqual(s.trace,['резерв','UpdateItem','разбор UpdateItem','GetItem','разбор GetItem','освобождение']);
    assert.deepEqual(await s.journal(),other);return;
  }
  assert.deepEqual(s.trace,['резерв','UpdateItem','неизвестно']);
  assert.match(e.pBrowseStatus.textContent,/неизвестен.*Не повторяйте/);
  assert.equal(e.pEditRecovery.hidden,false);assert.deepEqual(s.recovery,[]);
  const saved=s.snapshot();assert.deepEqual(JSON.parse(saved.bytes),log);
  await recoverWithoutRow(saved,'details','personalDetailsReconcile',strict);
});

for(const version of ['163.0','164.0'])test(`Тема и место: TB ${version} запрещает запись до ввода-вывода`,async()=>{
  const s=await card('просмотр',version),{api,e}=s,io=s.io(),initial=s.snapshot();
  e.pNewSubject.value=after;e.pNewSubject.oninput();e.pNewLocation.value=office;e.pNewLocation.oninput();
  assert.ok(!e.pLocationDraft.children.some(b=>!b.hidden&&[detailsLabel,'Сохранить тему и место'].includes(b.textContent)));
  assert.equal(e.pEditRecovery.hidden,true);
  const blocked={code:'BETA_READONLY'};
  assert.equal(typeof api.personalDetailsStage,'function');
  await assert.rejects(api.personalDetailsStage(key,id,before,'Зал',after,office,s.view().revision),blocked);
  await assert.rejects(api.personalDetailsConfirm(`personal-edit:${randomUUID()}:1`),blocked);
  await assert.rejects(api.personalDetailsReconcile(key,id),blocked);
  assert.deepEqual(s.io(),io);assert.deepEqual(s.snapshot(),initial);assert.deepEqual(s.intentCounts(),[0,0]);
  assert.deepEqual(s.posts,[]);assert.deepEqual(s.trace,[]);
});

for(const [field,method] of [['subject','personalSubjectReconcile'],['location','personalLocationReconcile'],
  ['time','personalTimeReconcile'],['days','personalDaysReconcile']])
test(`Потеря ответа → перезапуск без строки кэша → сверка из списка: ${field}`,async()=>{
  const event=field==='days'?wholeDay:field==='time'?{zone:zoneName}:{};
  const s=await card('разрыв после применения','162.0',{event}),{e}=s;
  let host=e.pSubjectActions,stage='Подготовить сохранение',save='Сохранить',post=s.expected;
  if(field==='location'){
    e.pNewLocation.value=office;e.pNewLocation.oninput();
    host=e.pLocationActions;stage='Подготовить сохранение места';save='Сохранить место';post=s.locationPost(office);
  }else if(field==='time'){
    e.pNewStart.value='2030-07-04T05:15';e.pNewStart.oninput();
    e.pNewEnd.value='2030-07-04T06:45';e.pNewEnd.oninput();
    host=e.pTimeActions;stage='Подготовить перенос';save='Сохранить время';post=s.timePost;
  }else if(field==='days'){
    const {group,first,last}=daysForm(s);
    first.value=last.value=autumn.start;first.oninput();last.onchange();
    host=group;stage='Подготовить сохранение дат';save='Сохранить даты';post=s.daysPost;
  }
  await placeClick(host,stage)();
  const strict=s.wire.slice(inspection.length);
  assert.deepEqual(strict.map(r=>r.op),inspection);
  await placeClick(host,save)();
  assert.deepEqual(s.posts,[post]);assert.equal(s.event.ck,'v2');
  assert.deepEqual(s.trace,['резерв','UpdateItem','неизвестно']);
  const saved=s.snapshot();assert.deepEqual(JSON.parse(saved.bytes),post.log);
  assert.equal(e.pEditRecovery.hidden,false);
  assert.match(e.pBrowseStatus.textContent,/Показать неподтверждённые изменения.*Сверить изменение без повтора/);
  await recoverWithoutRow(saved,field,method,strict);
});

test('Потеря ответа DeleteItem: список изменений не предлагает и не повторяет удаление',async()=>{
  const trace=[],race={calls:[],writes:[],enter(){},reply:Promise.resolve()};
  const s=await openPage(boot('проверка удаления',trace,'162.0',null,race),trace,key);
  await placeClick(s.e.pBrowse,'Предпросмотр перемещения в «Удалённые»')();
  await placeClick(s.e.pBrowse,'Переместить в «Удалённые»')();
  assert.equal(s.event.moved,true);assert.deepEqual(s.posts.map(r=>r.op),['DeleteItem']);
  const saved=s.snapshot();assert.equal(JSON.parse(saved.bytes).entries[alias].personalOp,'delete');
  await recoverWithoutRow(saved);
});

for(const allDay of [false,true])test(`Карточка: занятость без записи, весь день=${allDay}`,async()=>{
  const s=await card('занятость','162.0',{event:{...(allDay?wholeDay:{}),busy:'Busy'}}),{e,wire,event}=s;
  assert.equal(e.pBusyDraft.hidden,false);assert.equal(e.pBusyDraft.disabled,false);
  assert.equal(e.pNewBusy.value,'Busy');assert.equal(typeof e.pCheckBusy.onclick,'function');
  const reads=s.io()[1],bytes=s.snapshot().bytes;
  e.pBusy.value='Tentative';e.pNewBusy.value='Free';e.pNewBusy.onchange();
  const run=e.pCheckBusy.onclick;
  const compare=async(expected,ok=false)=>{
    const offset=wire.length;await Promise.all([run(),run()]);
    const got=wire.slice(offset);assert.deepEqual(got.map(x=>x.op),inspection.slice(0,expected.length));
    if(expected.length)assert.deepEqual(got,expected);
    const text=e.pBusyDiff.textContent;
    if(ok)assert.match(text,/a@example.invalid.*Было: Занято.*Стало: Свободно.*не сохранено/i);
    else assert.match(text,/не удалось сверить.*не сохранено/i);
    assert.equal(s.io()[1],reads);assert.deepEqual(s.snapshot().bytes,bytes);assert.deepEqual(s.intentCounts(),[0,0]);
    assert.deepEqual(s.posts,[]);assert.equal(e.pBusy.value,'Tentative');assert.equal(e.pSubject.value,'Черновик создания');
    assert.equal(e.pNewSubject.value,' '+after+' ');
  };
  const mark=wire.length;await run();const strict=wire.slice(mark);
  assert.deepEqual(strict.map(x=>x.op),inspection);assert.notEqual(strict[0].xml,strict[1].xml);
  for(const {xml} of strict)assert.match(xml,/:EffectiveRights"/);
  assert.match(strict[2].xml,/calendar:LegacyFreeBusyStatus/);assert.match(strict[2].xml,/ItemId Id="one"/);
  await compare(strict,true);
  for(const value of ['OOF','Free','WorkingElsewhere',' Busy','']){event.busy=value;await compare(strict);}
  delete event.busy;await compare(strict);event.busy='Busy';
  s.row.ck=event.ck='fresh';await compare(strict);s.row.ck=event.ck='v';
  for(const [index,r] of strict.entries())for(const right of ['Read','Modify']){
    s.denied.set(r.xml,right);await compare(strict.slice(0,index+1));s.denied.clear();
  }
  await compare(strict,true);
  e.pNewBusy.value='Busy';e.pNewBusy.onchange();assert.equal(e.pBusyDiff.textContent,'');
});
test('Занятость: публичные методы getAPI сразу после проверки',()=>{
  const {api}=boot('занятость',[],'162.0'),names=Object.keys(api);
  const first=names.indexOf('personalBusyCheck');
  assert.deepEqual(names.slice(first,first+busyAPI.length),busyAPI);
  for(const name of busyAPI)assert.equal(typeof api[name],'function',name);
});

for(const allDay of [false,true])for(const mode of ['Назад','успех','разрыв после применения'])
test(`Занятость из карточки → getAPI: ${allDay?'весь день':'обычное событие'}, ${mode}`,async()=>{
  const s=await card(mode,'162.0',{event:{...(allDay?wholeDay:{}),busy:'Busy'}}),{e,wire}=s;
  const initial=s.snapshot(),box=e.pBusyDraft;
  // card меняет тему редактирования; возвращаем её, не трогая черновик создания.
  e.pNewSubject.value=before;e.pNewSubject.oninput();
  e.pBusy.value='Tentative';
  const draft=()=>assert.deepEqual([e.pSubject.value,e.pBusy.value],['Черновик создания','Tentative']);
  assert.equal(e.pNewBusy.value,'Busy');e.pNewBusy.value='Free';e.pNewBusy.onchange();
  function action(label){
    assert.ok(!box.hidden&&!box.disabled);
    // После onchange в модели DOM могут остаться скрытые кнопки прежнего обзора.
    const buttons=box.children.filter(n=>!n.hidden&&n.textContent===label);
    assert.equal(buttons.length,1,label);const [button]=buttons;
    assert.equal(button.type,'button');assert.ok(!button.disabled,label);
    assert.equal(typeof button.onclick,'function');return button.onclick;
  }
  const stage=action('Подготовить сохранение занятости');await Promise.all([stage(),stage()]);
  assert.deepEqual(s.busyStages,[[key,id,'Busy','Free',s.view().revision]]);
  assert.equal(s.busyTokens.length,1);const [token]=s.busyTokens;
  assert.match(token,/^personal-edit:/);assert.deepEqual(s.intentCounts(),[0,1]);
  assert.match(e.pBusyDiff.textContent,/Ящик: a@example\.invalid.*Было: Занято.*Стало: Свободно.*не сохран/i);
  const strict=wire.slice(inspection.length),mark=wire.length;
  assert.deepEqual(strict.map(r=>r.op),inspection);
  for(const {xml} of strict)assert.match(xml,/:EffectiveRights"/);
  assert.doesNotMatch(strict[0].xml,/<t:Mailbox>/);
  assert.ok(strict[1].xml.includes(`<t:EmailAddress>${owner}</t:EmailAddress>`));
  assert.match(strict[2].xml,/ItemId Id="one"/);assert.match(strict[2].xml,/calendar:LegacyFreeBusyStatus/);
  assert.deepEqual(s.snapshot(),initial);assert.deepEqual(s.posts,[]);assert.deepEqual(s.trace,[]);draft();
  const save=action('Сохранить занятость');
  if(mode==='Назад'){
    const io=s.io();await action('Назад')();await save();
    assert.deepEqual(s.busyDiscards,[[token]]);assert.deepEqual(s.busyConfirms,[]);
    assert.deepEqual(s.intentCounts(),[0,0]);
    await assert.rejects(s.api.personalBusyConfirm(token),{code:'PreviewExpired'});
    assert.deepEqual(s.io(),io);assert.deepEqual(s.snapshot(),initial);assert.deepEqual(s.posts,[]);draft();return;
  }
  await Promise.all([save(),save()]);await save();draft();
  assert.deepEqual(s.busyConfirms,[[token]]);assert.deepEqual(s.busyDiscards,[]);
  assert.deepEqual(s.intentCounts(),[0,0]);assert.deepEqual(s.posts,[s.busyPost]);
  const {op,xml,log}=s.busyPost,success=mode==='успех';
  assert.deepEqual(wire.slice(mark),[...strict,{op,xml},...(success?[strict[2]]:[])]);
  assert.deepEqual(s.event,{...initial.event,ck:'v2',busy:'Free'});
  if(success){
    assert.match(e.pBrowseStatus.textContent,/Занятость сохранена и проверена/);
    assert.deepEqual(s.trace,['резерв','UpdateItem','разбор UpdateItem','GetItem','разбор GetItem','освобождение','успех']);
    assert.deepEqual(await s.journal(),other);return;
  }
  assert.deepEqual(s.trace,['резерв','UpdateItem','неизвестно']);
  assert.match(e.pBrowseStatus.textContent,/неизвестен.*не повторяйте/i);
  assert.equal(e.pEditRecovery.hidden,false);
  const saved=s.snapshot();assert.deepEqual(JSON.parse(saved.bytes),log);
  await recoverWithoutRow(saved,'busy','personalBusyReconcile',strict);
});

for(const version of ['163.0','164.0'])test(`Занятость: TB ${version} блокирует запись до ввода-вывода`,async()=>{
  const s=await card('занятость',version,{event:{busy:'Busy'}}),{api,e}=s,io=s.io(),saved=s.snapshot();
  assert.equal(e.pBusyDraft.hidden,true);
  assert.ok(!e.pBusyDraft.children.some(n=>!n.hidden&&/^(Подготовить|Сохранить)/.test(n.textContent)));
  const blocked={code:'BETA_READONLY'};
  await assert.rejects(api.personalBusyStage(key,id,'Busy','Free',s.view().revision),blocked);
  await assert.rejects(api.personalBusyConfirm(`personal-edit:${randomUUID()}:1`),blocked);
  await assert.rejects(api.personalBusyReconcile(key,id),blocked);
  assert.deepEqual(s.io(),io);assert.deepEqual(s.snapshot(),saved);assert.deepEqual(s.intentCounts(),[0,0]);
  assert.deepEqual(s.posts,[]);assert.deepEqual(s.trace,[]);
});

test('Карточка: занятость скрыта при неизвестном значении и в TB163+',async()=>{
  for(const [version,event] of [['162.0',{}],['162.0',{busy:'Unknown'}],['163.0',{busy:'Busy'}]]){
    const s=await card('занятость',version,{event});assert.equal(s.e.pBusyDraft.hidden,true);
    assert.ok(!s.e.pCheckBusy.onclick);assert.deepEqual(s.requests,inspection);assert.deepEqual(s.posts,[]);
  }
});

for(const allDay of [false,true])test(`Напоминание из карточки → getAPI: весь день=${allDay}`,async()=>{
  const s=await card('сверка','162.0',{event:{...(allDay?wholeDay:{}),flag:'0',minutes:'15'}}),{e,wire,event}=s;
  const reads=s.io()[1],bytes=s.snapshot().bytes;
  e.pReminder.value='45';assert.equal(e.pReminderDraft.hidden,false);
  assert.equal(e.pReminderMode.value,'off');assert.equal(e.pReminderMinutes.disabled,true);
  e.pReminderMode.value='on';e.pReminderMode.onchange();e.pReminderMinutes.value='0';e.pReminderMinutes.oninput();
  const click=e.pCheckReminder.onclick;
  const check=async(expected,ok=false)=>{
    const n=wire.length;await Promise.all([click(),click()]);
    const got=wire.slice(n);if(expected)assert.deepEqual(got,expected);
    assert.match(e.pReminderDiff.textContent,ok?/a@example.invalid.*Было: выключено.*Стало: в момент начала.*Ничего не сохранено/:/Не удалось сверить напоминание.*Ничего не сохранено/);
    assert.equal(s.io()[1],reads);assert.deepEqual(s.snapshot().bytes,bytes);assert.deepEqual(s.intentCounts(),[0,0]);
    assert.deepEqual(s.posts,[]);assert.deepEqual(s.trace,[]);assert.equal(e.pReminder.value,'45');
    assert.equal(e.pSubject.value,'Черновик создания');assert.equal(e.pNewSubject.value,' '+after+' ');
    return got;
  };
  const strict=await check(null,true);assert.deepEqual(strict.map(r=>r.op),inspection);
  for(const r of strict)assert.match(r.xml,/:EffectiveRights"/);
  assert.doesNotMatch(strict[0].xml,/<t:Mailbox>/);assert.ok(strict[1].xml.includes(`<t:EmailAddress>${owner}</t:EmailAddress>`));
  for(const part of ['ItemId Id="one"','item:ReminderIsSet','item:ReminderMinutesBeforeStart'])assert.ok(strict[2].xml.includes(part));
  for(const flag of ['1','yes',undefined]){event.flag=flag;await check(strict);}
  event.flag='0';event.minutes='000';await check(strict);event.minutes='15';
  s.row.ck=event.ck='v2';await check(strict);s.row.ck=event.ck='v';
  for(const [i,r] of strict.entries())for(const right of ['Read','Modify']){
    s.denied.set(r.xml,right);await check(strict.slice(0,i+1));s.denied.clear();
  }
  await check(strict,true);
});
for(const version of ['163.0','164.0'])test(`Напоминание из карточки: запрет ${version}`,async()=>{
  const s=await card('сверка',version,{event:{flag:'1',minutes:'0'}});
  assert.equal(s.e.pReminderDraft.hidden,true);assert.ok(!s.e.pCheckReminder.onclick);
  const io=s.io();await assert.rejects(s.api.personalReminderCheck(key,id,'0','off',s.view().revision),{code:'BETA_READONLY'});
  assert.deepEqual(s.io(),io);assert.deepEqual(s.posts,[]);
});

test('Напоминание: порядок публичных методов getAPI',()=>{
  const {api}=boot('просмотр',[],'162.0'),names=Object.keys(api),first=names.indexOf('personalReminderCheck');
  assert.deepEqual(names.slice(first,first+reminderAPI.length),reminderAPI);
  for(const name of reminderAPI)assert.equal(typeof api[name],'function',name);
});

for(const allDay of [false,true])for(const target of ['off','0','30'])for(const mode of ['Назад','успех','разрыв после применения'])
test(`Штатная карточка → getAPI: напоминание ${target}, весь день=${allDay}, ${mode}`,async()=>{
  const off=target==='off',event={...(allDay?wholeDay:{}),flag:off?'1':'0',minutes:off?'0':'15',busy:'Busy'};
  const s=await card(mode,'162.0',{event}),{e,wire,reminder:r}=s,initial=s.snapshot();
  e.pNewSubject.value=before;e.pNewSubject.oninput();e.pReminder.value='45';
  const draft=()=>assert.deepEqual([e.pSubject.value,e.pReminder.value],['Черновик создания','45']);
  assert.equal(e.pReminderMode.value,off?'on':'off');
  e.pReminderMode.value=off?'off':'on';e.pReminderMode.onchange();
  if(!off){e.pReminderMinutes.value=target;e.pReminderMinutes.oninput();}
  function action(label){
    const box=e.pReminderDraft;
    assert.ok(!box.hidden&&!box.disabled);
    const buttons=box.children.filter(b=>!b.hidden&&b.textContent===label);
    assert.equal(buttons.length,1,label+': '+e.pReminderDiff.textContent);
    return placeClick({children:buttons},label);
  }
  const stage=action('Подготовить обзор напоминания');await Promise.all([stage(),stage()]);
  assert.deepEqual(r.stages,[[key,id,off?'0':'off',target,s.view().revision]]);
  assert.equal(r.tokens.length,1);const [token]=r.tokens;
  assert.match(token,/^personal-edit:/);assert.deepEqual(s.intentCounts(),[0,1]);
  const change=target==='30'?'Было: выключено · Стало: за 30 мин':off?'Было: в момент начала · Стало: выключено':'Было: выключено · Стало: в момент начала';
  assert.equal(e.pReminderDiff.textContent,`Ящик: ${owner} · ${change}. Ничего не сохранено.`);
  const strict=wire.slice(inspection.length),mark=wire.length;
  assert.deepEqual(strict.map(r=>r.op),inspection);
  for(const {xml} of strict)assert.match(xml,/:EffectiveRights"/);
  assert.doesNotMatch(strict[0].xml,/<t:Mailbox>/);
  assert.ok(strict[1].xml.includes(`<t:EmailAddress>${owner}</t:EmailAddress>`));
  for(const part of ['ItemId Id="one"','item:ReminderIsSet','item:ReminderMinutesBeforeStart'])assert.ok(strict[2].xml.includes(part));
  assert.deepEqual(s.snapshot(),initial);assert.deepEqual(s.posts,[]);assert.deepEqual(s.trace,[]);draft();
  const save=action('Сохранить напоминание');
  if(mode==='Назад'){
    const io=s.io();await action('Назад')();await save();
    assert.deepEqual(r.discards,[[token]]);assert.deepEqual(r.confirms,[]);assert.deepEqual(s.intentCounts(),[0,0]);
    await assert.rejects(s.api.personalReminderConfirm(token),{code:'PreviewExpired'});
    assert.deepEqual(s.io(),io);assert.deepEqual(s.snapshot(),initial);assert.deepEqual(s.posts,[]);draft();return;
  }
  await Promise.all([save(),save()]);await save();draft();
  assert.deepEqual(r.confirms,[[token]]);assert.deepEqual(r.discards,[]);assert.deepEqual(s.intentCounts(),[0,0]);
  const post=s.reminderPost(target),{op,xml,log}=post,success=mode==='успех';
  assert.deepEqual(s.posts,[post]);assert.deepEqual(wire.slice(mark),[...strict,{op,xml},...(success?[strict[2]]:[])]);
  assert.deepEqual(s.event,{...initial.event,ck:'v2',flag:off?'0':'1',minutes:off?'0':target});
  if(success){
    assert.match(e.pBrowseStatus.textContent,/Напоминание сохранено и проверено/);
    assert.deepEqual(s.trace,['резерв','UpdateItem','разбор UpdateItem','GetItem','разбор GetItem','освобождение']);
    assert.deepEqual(await s.journal(),other);return;
  }
  assert.deepEqual(s.trace,['резерв','UpdateItem','неизвестно']);
  assert.match(e.pBrowseStatus.textContent,/неизвестен.*Не повторяйте/);assert.equal(e.pEditRecovery.hidden,false);
  const saved=s.snapshot();assert.deepEqual(JSON.parse(saved.bytes),log);
  await recoverWithoutRow(saved,'reminder','personalReminderReconcile',strict);
});

for(const version of ['163.0','164.0'])test(`Напоминание: TB ${version} запрещает запись до ввода-вывода`,async()=>{
  const s=await card('просмотр',version,{event:{flag:'1',minutes:'0'}}),{api,e}=s,io=s.io(),saved=s.snapshot();
  assert.equal(e.pReminderDraft.hidden,true);assert.equal(e.pEditRecovery.hidden,true);
  assert.ok(!e.pReminderDraft.children.some(n=>!n.hidden&&/^(Подготовить|Сохранить)/.test(n.textContent)));
  const blocked={code:'BETA_READONLY'};
  await assert.rejects(api.personalReminderStage(key,id,'0','off',s.view().revision),blocked);
  await assert.rejects(api.personalReminderConfirm(`personal-edit:${randomUUID()}:1`),blocked);
  await assert.rejects(api.personalReminderReconcile(key,id),blocked);
  assert.deepEqual(s.io(),io);assert.deepEqual(s.snapshot(),saved);assert.deepEqual(s.intentCounts(),[0,0]);
  assert.deepEqual(s.posts,[]);assert.deepEqual(s.trace,[]);
});

for(const allDay of [false,true])test(`Тестовый адаптер напоминания → внутренний Stage и Назад: весь день=${allDay}`,async()=>{
  const trace=[],s=boot('сверка',trace,'162.0',{event:{...(allDay?wholeDay:{}),flag:'0',minutes:'15',busy:'Busy'}});
  const staged=[],discarded=[],issued=[];
  const adapter={async stage(...args){
    staged.push(args);const result=await s.controller.personalReminderStage(...args);
    issued.push(result.token);return result;
  },discard(token){discarded.push(token);return s.controller.personalReminderDiscard(token);}};
  const {e}=await openPage(s,trace,key,null,adapter);
  e.pNewSubject.value=before;e.pNewSubject.oninput();e.pReminder.value='45';
  e.pReminderMode.value='on';e.pReminderMode.onchange();e.pReminderMinutes.value='0';e.pReminderMinutes.oninput();
  const original=s.snapshot().bytes,reads=s.io()[1],strict=()=>s.wire.slice(-3);
  const journalIO=count=>reads+count*3; // exists, stat, readJSON на каждый снимок журнала.
  await e.pCheckReminder.onclick();const checked=strict();assert.deepEqual(checked.map(v=>v.op),inspection);
  assert.equal(s.io()[1],reads);assert.ok(checked.every(v=>v.xml.includes(':EffectiveRights"')));
  const action=label=>{
    const nodes=e.pReminderDraft.children.filter(n=>n.textContent===label&&!n.hidden);
    assert.equal(nodes.length,1,label+': '+e.pReminderDiff.textContent);assert.equal(nodes[0].disabled,false);
    return nodes[0].onclick;
  };
  const startReview=()=>action('Подготовить обзор напоминания');
  const run=startReview();await Promise.all([run(),run()]);
  assert.deepEqual(staged,[[key,id,'off','0',s.view().revision]]);assert.equal(issued.length,1);
  assert.deepEqual(s.intentCounts(),[0,1]);assert.equal(s.io()[1],journalIO(2));
  assert.deepEqual(strict(),checked);assert.match(e.pReminderDiff.textContent,/Было: выключено.*Стало: в момент начала.*Ничего не сохранено/);
  const back=action('Назад');back();back();await run();
  assert.deepEqual(discarded,issued);assert.deepEqual(s.intentCounts(),[0,0]);assert.equal(e.pReminderDiff.textContent,'');
  s.row.ck=s.event.ck='v2';await startReview()();
  assert.match(e.pReminderDiff.textContent,/Не удалось подготовить.*Ничего не сохранено/);
  assert.equal(issued.length,1);assert.equal(staged.length,2);assert.equal(s.io()[1],journalIO(3));
  assert.deepEqual(s.wire.slice(3),[...checked,...checked,...checked]);assert.deepEqual(s.intentCounts(),[0,0]);
  assert.equal(e.pReminder.value,'45');assert.equal(e.pSubject.value,'Черновик создания');
  assert.deepEqual(s.snapshot().bytes,original);assert.deepEqual(s.posts,[]);assert.deepEqual(trace,[]);
});

for(const target of ['off','0'])for(const mode of ['успех','разрыв до применения','разрыв после применения'])
test(`Подтверждение напоминания через тестовый адаптер: ${target}, ${mode}`,async()=>{
  const trace=[],off=target==='off',initial=off?'15':'off';
  const s=boot(mode,trace,'162.0',{event:{...(off?wholeDay:{}),flag:off?'true':'false',minutes:'15',busy:'Busy'}});
  const tokens=[],sent=[],discarded=[];
  const adapter={async stage(...args){
    const result=await s.controller.personalReminderStage(...args);tokens.push(result.token);return result;
  },confirm(t){sent.push(t);return s.controller.personalReminderConfirm(t);},
  discard(t){discarded.push(t);return s.controller.personalReminderDiscard(t);}};
  const {e}=await openPage(s,trace,key,null,adapter);
  e.pNewSubject.value=before;e.pNewSubject.oninput();e.pReminder.value='45';
  e.pReminderMode.value=off?'off':'on';e.pReminderMode.onchange();
  if(!off){e.pReminderMinutes.value='0';e.pReminderMinutes.oninput();}
  const click=label=>{
    const items=e.pReminderDraft.children.filter(b=>b.textContent===label&&!b.hidden&&!b.disabled);
    assert.equal(items.length,1,label+': '+e.pReminderDiff.textContent);return items[0].onclick;
  };
  await click('Подготовить обзор напоминания')();
  assert.equal(tokens.length,1);assert.deepEqual(s.posts,[]);assert.deepEqual(trace,[]);
  const strict=s.wire.slice(3);assert.deepEqual(strict.map(r=>r.op),inspection);
  assert.ok(strict.every(r=>r.xml.includes(':EffectiveRights"')));
  const save=click('Сохранить напоминание');await Promise.all([save(),save()]);await save();
  assert.deepEqual(sent,tokens);assert.deepEqual(discarded,[]);assert.deepEqual(s.intentCounts(),[0,0]);
  const expected=s.reminderPost(target),ok=mode==='успех';
  assert.deepEqual(s.posts,[expected]);assert.deepEqual(s.wire.slice(6,9),strict);
  assert.deepEqual(s.requests,[...inspection,...inspection,...inspection,'UpdateItem',...(ok?['GetItem']:[])]);
  assert.equal(s.event.flag==='1'||s.event.flag==='true'?s.event.minutes:'off',mode==='разрыв до применения'?initial:target);
  assert.equal(s.event.subject,before);assert.equal(s.event.busy,'Busy');assert.equal(s.event.location,'Зал');
  assert.equal(e.pReminder.value,'45');assert.equal(e.pSubject.value,'Черновик создания');
  if(ok){
    assert.match(e.pBrowseStatus.textContent,/Напоминание сохранено и проверено/);
    assert.deepEqual(s.wire.at(-1),strict[2]);assert.deepEqual(await s.journal(),other);
    assert.deepEqual(trace,['резерв','UpdateItem','разбор UpdateItem','GetItem','разбор GetItem','освобождение']);return;
  }
  assert.match(e.pBrowseStatus.textContent,/неизвестен.*Не повторяйте/);
  assert.deepEqual(await s.journal(),expected.log.entries);assert.deepEqual(trace,['резерв','UpdateItem','неизвестно']);
  const snap=s.snapshot(),nextTrace=[],next=boot('перезапуск',nextTrace,'162.0',{...snap,noRow:true});
  assert.equal(next.row,undefined);
  const state=mode==='разрыв до применения'?'unchanged':'target-present';
  assert.deepEqual({...await next.controller.personalReminderReconcile(key,id)},{owner,state,verified:false});
  assert.deepEqual(next.wire,strict);assert.deepEqual(next.snapshot().bytes,snap.bytes);
  assert.deepEqual(next.posts,[]);assert.deepEqual(nextTrace,[]);
});

for(const allDay of [false,true])test(`Конфиденциальность из карточки → getAPI: весь день=${allDay}`,async()=>{
  const s=await card('сверка','162.0',{event:{...(allDay?wholeDay:{}),sensitivity:'Personal'}}),{e,wire,event}=s;
  const reads=s.io()[1],bytes=s.snapshot().bytes;
  e.pSensitivity.value='Normal';assert.equal(e.pSensitivityDraft.hidden,false);
  assert.equal(e.pEditSensitivity.value,'Personal');assert.match(e.pDetail.textContent,/Конфиденциальность: Личный/);
  e.pEditSensitivity.value='Confidential';e.pEditSensitivity.onchange();
  const click=e.pCheckSensitivity.onclick;
  const check=async(expected,ok=false)=>{
    const n=wire.length;await Promise.all([click(),click()]);
    const got=wire.slice(n);if(expected)assert.deepEqual(got,expected);
    assert.match(e.pSensitivityDiff.textContent,ok?/a@example.invalid.*Было: Личный.*Стало: Конфиденциальный.*Ничего не сохранено/:/Не удалось сверить конфиденциальность.*Ничего не сохранено/);
    assert.equal(s.io()[1],reads);assert.deepEqual(s.snapshot().bytes,bytes);assert.deepEqual(s.intentCounts(),[0,0]);
    assert.deepEqual(s.posts,[]);assert.deepEqual(s.trace,[]);assert.equal(e.pSensitivity.value,'Normal');
    assert.equal(e.pSubject.value,'Черновик создания');assert.equal(e.pNewSubject.value,' '+after+' ');
    return got;
  };
  const strict=await check(null,true);assert.deepEqual(strict.map(r=>r.op),inspection);
  for(const r of strict)assert.match(r.xml,/:EffectiveRights"/);
  assert.doesNotMatch(strict[0].xml,/<t:Mailbox>/);assert.ok(strict[1].xml.includes(`<t:EmailAddress>${owner}</t:EmailAddress>`));
  for(const part of ['ItemId Id="one"','item:Sensitivity'])assert.ok(strict[2].xml.includes(part));
  for(const value of ['Private',' Personal','',undefined]){event.sensitivity=value;await check(strict);}
  event.sensitivity='Personal';s.row.ck=event.ck='v2';await check(strict);s.row.ck=event.ck='v';
  for(const [i,r] of strict.entries())for(const right of ['Read','Modify']){
    s.denied.set(r.xml,right);await check(strict.slice(0,i+1));s.denied.clear();
  }
  await check(strict,true);
});
for(const version of ['163.0','164.0'])test(`Конфиденциальность из карточки: запрет ${version}`,async()=>{
  const s=await card('сверка',version,{event:{sensitivity:'Normal'}});
  assert.equal(s.e.pSensitivityDraft.hidden,true);assert.ok(!s.e.pCheckSensitivity.onclick);
  const io=s.io();await assert.rejects(s.api.personalSensitivityCheck(key,id,'Normal','Private',s.view().revision),{code:'BETA_READONLY'});
  assert.deepEqual(s.io(),io);assert.deepEqual(s.posts,[]);
});

for(const allDay of [false,true])test(`Конфиденциальность из карточки: внутренний обзор и Назад, весь день=${allDay}`,async()=>{
  const trace=[],s=boot('сверка',trace,'162.0',{event:{...(allDay?wholeDay:{}),sensitivity:'Personal'}});
  const staged=[],issued=[],discarded=[];
  assert.equal(s.api.personalSensitivityTake,undefined);
  const adapter={async stage(...args){
    staged.push(args);const p=await s.controller.personalSensitivityStage(...args);issued.push(p.token);return p;
  },discard(token){discarded.push(token);return s.controller.personalSensitivityDiscard(token);}};
  const {e}=await openPage(s,trace,key,null,null,adapter);
  const bytes=s.snapshot().bytes,reads=s.io()[1];
  e.pNewSubject.value=before;e.pNewSubject.oninput();e.pSensitivity.value='Normal';
  e.pEditSensitivity.value='Confidential';e.pEditSensitivity.onchange();
  await e.pCheckSensitivity.onclick();const checked=s.wire.slice(3);
  assert.deepEqual(checked.map(v=>v.op),inspection);assert.equal(s.io()[1],reads);
  assert.ok(checked.every(v=>v.xml.includes(':EffectiveRights"')));
  const action=label=>{
    const nodes=e.pSensitivityDraft.children.filter(n=>n.textContent===label&&!n.hidden&&!n.disabled);
    assert.equal(nodes.length,1,label+': '+e.pSensitivityDiff.textContent);return nodes[0].onclick;
  };
  const prepare=()=>action('Подготовить обзор конфиденциальности');
  const run=prepare();await Promise.all([run(),run()]);
  assert.deepEqual(staged,[[key,id,'Personal','Confidential',s.view().revision]]);assert.equal(issued.length,1);
  assert.deepEqual(s.intentCounts(),[0,1]);assert.equal(s.io()[1],reads+6);
  assert.match(e.pSensitivityDiff.textContent,/a@example.invalid.*Было: Личный.*Стало: Конфиденциальный.*Ничего не сохранено/);
  const back=action('Назад');back();back();await run();
  assert.deepEqual(discarded,issued);assert.deepEqual(s.intentCounts(),[0,0]);assert.equal(e.pSensitivityDiff.textContent,'');
  assert.equal(s.controller.personalSensitivityDiscard(issued[0]),false);
  s.row.ck=s.event.ck='v2';await prepare()();
  assert.match(e.pSensitivityDiff.textContent,/Не удалось подготовить.*Ничего не сохранено/);
  assert.equal(issued.length,1);assert.equal(staged.length,2);assert.equal(s.io()[1],reads+9);
  assert.deepEqual(s.wire.slice(3),[...checked,...checked,...checked]);assert.deepEqual(s.intentCounts(),[0,0]);
  assert.equal(e.pSensitivity.value,'Normal');assert.equal(e.pSubject.value,'Черновик создания');
  assert.deepEqual(s.snapshot().bytes,bytes);assert.deepEqual(s.posts,[]);assert.deepEqual(trace,[]);
});

for(const allDay of [false,true])for(const mode of ['успех','разрыв до применения','разрыв после применения'])
test(`Конфиденциальность из карточки: тестовый адаптер подтверждения, весь день=${allDay}, ${mode}`,async()=>{
  const trace=[],s=boot(mode,trace,'162.0',{event:{...(allDay?wholeDay:{}),busy:'Busy',sensitivity:'Personal'}});
  assert.equal(s.api.personalSensitivityUpdate,undefined);
  const stages=[],issued=[],sent=[],discarded=[];
  const adapter={async stage(...args){
    stages.push(args);const view=await s.controller.personalSensitivityStage(...args);issued.push(view.token);return view;
  },confirm(t){sent.push(t);return s.controller.personalSensitivityConfirm(t);},
  discard(t){discarded.push(t);return s.controller.personalSensitivityDiscard(t);}};
  const {e}=await openPage(s,trace,key,null,null,adapter);
  e.pNewSubject.value=before;e.pNewSubject.oninput();e.pSensitivity.value='Private';
  e.pEditSensitivity.value='Confidential';e.pEditSensitivity.onchange();
  const click=label=>{
    const nodes=e.pSensitivityDraft.children.filter(b=>b.textContent===label&&!b.hidden&&!b.disabled);
    assert.equal(nodes.length,1,label+': '+e.pSensitivityDiff.textContent);return nodes[0].onclick;
  };
  await click('Подготовить обзор конфиденциальности')();
  assert.deepEqual(stages,[[key,id,'Personal','Confidential',s.view().revision]]);
  assert.equal(issued.length,1);assert.deepEqual(s.posts,[]);assert.deepEqual(trace,[]);
  assert.match(e.pSensitivityDiff.textContent,/a@example.invalid.*Было: Личный.*Стало: Конфиденциальный.*Ничего не сохранено/);
  const strict=s.wire.slice(3);assert.deepEqual(strict.map(r=>r.op),inspection);
  assert.ok(strict.every(r=>r.xml.includes(':EffectiveRights"')));
  const save=click('Сохранить конфиденциальность'),back=click('Назад');
  await Promise.all([save(),save()]);back();await save();
  assert.deepEqual(sent,issued);assert.deepEqual(discarded,[]);assert.deepEqual(s.intentCounts(),[0,0]);
  const expected=s.sensitivityPost,ok=mode==='успех';
  assert.deepEqual(s.posts,[expected]);assert.deepEqual(s.wire.slice(6,9),strict);
  assert.deepEqual(s.requests,[...inspection,...inspection,...inspection,'UpdateItem',...(ok?['GetItem']:[])]);
  assert.equal(s.event.sensitivity,mode==='разрыв до применения'?'Personal':'Confidential');
  assert.equal(s.event.subject,before);assert.equal(s.event.busy,'Busy');assert.equal(s.event.location,'Зал');
  assert.equal(e.pSensitivity.value,'Private');assert.equal(e.pSubject.value,'Черновик создания');
  if(ok){
    assert.match(e.pBrowseStatus.textContent,/Конфиденциальность сохранена и проверена/);
    assert.deepEqual(s.wire.at(-1),strict[2]);assert.deepEqual(await s.journal(),other);
    assert.deepEqual(trace,['резерв','UpdateItem','разбор UpdateItem','GetItem','разбор GetItem','освобождение','успех']);return;
  }
  assert.match(e.pBrowseStatus.textContent,/неизвестен.*Не повторяйте/);
  assert.deepEqual(await s.journal(),expected.log.entries);assert.deepEqual(trace,['резерв','UpdateItem','неизвестно']);
  const snap=s.snapshot(),nextTrace=[],next=boot('перезапуск',nextTrace,'162.0',{...snap,noRow:true});
  assert.equal(next.row,undefined);
  const state=mode==='разрыв до применения'?'unchanged':'target-present';
  assert.deepEqual({...await next.controller.personalSensitivityReconcile(key,id)},{owner,state,verified:false});
  assert.deepEqual(next.wire,strict);assert.deepEqual(next.snapshot().bytes,snap.bytes);
  assert.deepEqual(next.posts,[]);assert.deepEqual(nextTrace,[]);
});

const sensitivityArgs=['key','id','expectedSensitivity','newSensitivity','revision'];
const signatures=[sensitivityArgs,sensitivityArgs,['token'],['token'],['key','id']];
function checkSensitivityNames(names){
  const first=names.indexOf('personalSensitivityCheck');
  assert.deepEqual(names.filter(n=>n.startsWith('personalSensitivity')),sensitivityAPI);
  assert.deepEqual(names.slice(first,first+sensitivityAPI.length),sensitivityAPI);
}
test('Конфиденциальность: точные публичные сигнатуры схемы',()=>{
  const {functions}=JSON.parse(read('schema.json')).find(n=>n.namespace==='ewsReader');
  checkSensitivityNames(functions.map(f=>f.name));
  assert.deepEqual(functions.filter(f=>sensitivityAPI.includes(f.name)),sensitivityAPI.map((name,i)=>({
    name,type:'function',async:true,parameters:signatures[i].map(name=>({name,type:'string'}))
  })));
});
test('Конфиденциальность: порядок и число параметров getAPI, без внутренних методов',()=>{
  const {api}=boot('просмотр',[],'162.0');
  checkSensitivityNames(Object.keys(api));
  for(const [i,name] of sensitivityAPI.entries()){
    assert.equal(typeof api[name],'function',name);assert.equal(api[name].length,signatures[i].length,name);
  }
});

for(const allDay of [false,true])for(const mode of ['Назад','успех','разрыв после применения'])
test(`Штатная карточка → getAPI: конфиденциальность, весь день=${allDay}, ${mode}`,async()=>{
  const event={...(allDay?wholeDay:{}),busy:'Busy',sensitivity:'Personal'};
  const s=await card(mode,'162.0',{event}),{e,wire,sensitivity:r}=s,initial=s.snapshot();
  e.pNewSubject.value=before;e.pNewSubject.oninput();e.pSensitivity.value='Private';
  const draft=()=>assert.deepEqual([e.pSubject.value,e.pSensitivity.value],['Черновик создания','Private']);
  assert.equal(e.pEditSensitivity.value,'Personal');
  e.pEditSensitivity.value='Confidential';e.pEditSensitivity.onchange();
  function action(label){
    const box=e.pSensitivityDraft;
    assert.ok(!box.hidden&&!box.disabled);
    const children=box.children.filter(b=>!b.hidden&&b.textContent===label);
    assert.equal(children.length,1,label+': '+e.pSensitivityDiff.textContent);
    return placeClick({children},label);
  }
  const stage=action('Подготовить обзор конфиденциальности');await Promise.all([stage(),stage()]);
  assert.deepEqual(r.stages,[[key,id,'Personal','Confidential',s.view().revision]]);
  assert.equal(r.tokens.length,1);const [token]=r.tokens;
  assert.match(token,/^personal-edit:/);assert.deepEqual(s.intentCounts(),[0,1]);
  assert.match(e.pSensitivityDiff.textContent,/a@example\.invalid.*Было: Личный.*Стало: Конфиденциальный.*Ничего не сохранено/);
  const strict=wire.slice(inspection.length),mark=wire.length;
  assert.deepEqual(strict.map(r=>r.op),inspection);
  for(const {xml} of strict)assert.match(xml,/:EffectiveRights"/);
  assert.doesNotMatch(strict[0].xml,/<t:Mailbox>/);
  assert.ok(strict[1].xml.includes(`<t:EmailAddress>${owner}</t:EmailAddress>`));
  assert.match(strict[2].xml,/ItemId Id="one"/);assert.match(strict[2].xml,/item:Sensitivity"/);
  assert.deepEqual(s.snapshot(),initial);assert.deepEqual(s.posts,[]);assert.deepEqual(s.trace,[]);draft();
  const save=action('Сохранить конфиденциальность');
  if(mode==='Назад'){
    const io=s.io();await action('Назад')();await save();
    assert.deepEqual(r.discards,[[token]]);assert.deepEqual(r.confirms,[]);assert.deepEqual(s.intentCounts(),[0,0]);
    await assert.rejects(s.api.personalSensitivityConfirm(token),{code:'PreviewExpired'});
    assert.deepEqual(s.io(),io);assert.deepEqual(s.snapshot(),initial);assert.deepEqual(s.posts,[]);draft();return;
  }
  await Promise.all([save(),save()]);await save();draft();
  assert.deepEqual(r.confirms,[[token]]);assert.deepEqual(r.discards,[]);assert.deepEqual(s.intentCounts(),[0,0]);
  const {op,xml,log}=s.sensitivityPost,success=mode==='успех';
  assert.deepEqual(s.posts,[s.sensitivityPost]);
  assert.deepEqual(wire.slice(mark),[...strict,{op,xml},...(success?[strict[2]]:[])]);
  assert.deepEqual(s.event,{...initial.event,ck:'v2',sensitivity:'Confidential'});
  if(success){
    assert.match(e.pBrowseStatus.textContent,/Конфиденциальность сохранена и проверена/);
    assert.deepEqual(s.trace,['резерв','UpdateItem','разбор UpdateItem','GetItem','разбор GetItem','освобождение','успех']);
    assert.deepEqual(await s.journal(),other);return;
  }
  assert.deepEqual(s.trace,['резерв','UpdateItem','неизвестно']);
  assert.match(e.pBrowseStatus.textContent,/неизвестен.*Не повторяйте/);assert.equal(e.pEditRecovery.hidden,false);
  const saved=s.snapshot();assert.deepEqual(JSON.parse(saved.bytes),log);
  await recoverWithoutRow(saved,'sensitivity','personalSensitivityReconcile',strict);
});

for(const version of ['163.0','164.0'])test(`Конфиденциальность: TB ${version} запрещает запись до ввода-вывода`,async()=>{
  const s=await card('просмотр',version,{event:{sensitivity:'Personal'}}),{api,e}=s,io=s.io(),saved=s.snapshot();
  assert.equal(e.pSensitivityDraft.hidden,true);assert.equal(e.pEditRecovery.hidden,true);
  assert.ok(!e.pSensitivityDraft.children.some(n=>!n.hidden&&/^(Подготовить|Сохранить)/.test(n.textContent)));
  const blocked={code:'BETA_READONLY'};
  await assert.rejects(api.personalSensitivityStage(key,id,'Personal','Confidential',s.view().revision),blocked);
  await assert.rejects(api.personalSensitivityConfirm(`personal-edit:${randomUUID()}:1`),blocked);
  await assert.rejects(api.personalSensitivityReconcile(key,id),blocked);
  assert.deepEqual(s.io(),io);assert.deepEqual(s.snapshot(),saved);assert.deepEqual(s.intentCounts(),[0,0]);
  assert.deepEqual(s.posts,[]);assert.deepEqual(s.trace,[]);
});

const categoryArgs=['key','id','expectedCategories','newCategories','revision'];
const categorySignatures=[categoryArgs,categoryArgs,['token'],['token'],['key','id']];
function checkCategoryNames(names){
  const first=names.indexOf('personalCategoriesCheck');
  assert.deepEqual(names.filter(n=>n.startsWith('personalCategories')),categoriesAPI);
  assert.deepEqual(names.slice(first,first+categoriesAPI.length),categoriesAPI);
}
test('Категории: точные публичные сигнатуры схемы',()=>{
  const {functions}=JSON.parse(read('schema.json')).find(n=>n.namespace==='ewsReader');
  checkCategoryNames(functions.map(f=>f.name));
  assert.deepEqual(functions.filter(f=>categoriesAPI.includes(f.name)),categoriesAPI.map((name,i)=>({
    name,type:'function',async:true,parameters:categorySignatures[i].map(name=>({name,type:'string'}))
  })));
});
test('Категории: порядок и число параметров getAPI, без внутренних методов',()=>{
  const {api}=boot('просмотр',[],'162.0');
  checkCategoryNames(Object.keys(api));
  for(const [i,name] of categoriesAPI.entries()){
    assert.equal(typeof api[name],'function',name);
    assert.equal(api[name].length,categorySignatures[i].length,name);
  }
});

for(const allDay of [false,true])for(const clear of [false,true])for(const mode of ['Назад','успех','разрыв после применения'])
test(`Штатная карточка → getAPI: категории, весь день=${allDay}, очистка=${clear}, ${mode}`,async()=>{
  const initial=['Проект','Дело'],target=clear?[]:['План, А; Б & В','Дело'];
  const s=await card(mode,'162.0',{event:{...(allDay?wholeDay:{}),categories:[...initial]}});
  const {e,wire,categories:r}=s,original=s.snapshot(),box=e.pCategoriesDraft;
  e.pNewSubject.value=before;e.pNewSubject.oninput();
  e.pCategories.value='Черновик, не трогать';
  const draft=()=>assert.deepEqual([e.pSubject.value,e.pCategories.value],['Черновик создания','Черновик, не трогать']);
  assert.equal(e.pEditCategories.value,initial.join('\n'));
  e.pEditCategories.value=target.join('\n');e.pEditCategories.oninput();
  function action(label){
    assert.ok(!box.hidden&&!box.disabled);
    const buttons=box.children.filter(b=>!b.hidden&&b.textContent===label);
    assert.equal(buttons.length,1,label+': '+e.pCategoriesDiff.textContent);
    return placeClick({children:buttons},label);
  }
  const stage=action('Подготовить обзор категорий');await Promise.all([stage(),stage()]);
  assert.deepEqual(r.stages,[[key,id,JSON.stringify(initial),JSON.stringify(target),s.view().revision]]);
  assert.equal(r.tokens.length,1);const [token]=r.tokens;
  assert.match(token,/^personal-edit:/);assert.deepEqual(s.intentCounts(),[0,1]);
  assert.equal(e.pCategoriesDiff.textContent,`Ящик: ${owner}\nБыло:\n• Проект\n• Дело\nСтало:${clear?' убрать все категории':'\n• План, А; Б & В\n• Дело'}\nНичего не сохранено.`);
  const strict=wire.slice(inspection.length),mark=wire.length;
  assert.deepEqual(strict.map(r=>r.op),inspection);
  for(const {xml} of strict)assert.match(xml,/:EffectiveRights"/);
  assert.doesNotMatch(strict[0].xml,/<t:Mailbox>/);
  assert.ok(strict[1].xml.includes(`<t:EmailAddress>${owner}</t:EmailAddress>`));
  assert.match(strict[2].xml,/ItemId Id="one"/);assert.match(strict[2].xml,/item:Categories"/);
  assert.deepEqual(s.snapshot(),original);assert.deepEqual(s.posts,[]);assert.deepEqual(s.trace,[]);draft();
  const save=action('Сохранить категории');
  if(mode==='Назад'){
    const io=s.io();await action('Назад')();await save();
    assert.deepEqual(r.discards,[[token]]);assert.deepEqual(r.confirms,[]);assert.deepEqual(s.intentCounts(),[0,0]);
    await assert.rejects(s.api.personalCategoriesConfirm(token),{code:'PreviewExpired'});
    assert.deepEqual(s.io(),io);assert.deepEqual(s.snapshot(),original);assert.deepEqual(s.posts,[]);draft();return;
  }
  await Promise.all([save(),save()]);await save();draft();
  assert.deepEqual(r.confirms,[[token]]);assert.deepEqual(r.discards,[]);assert.deepEqual(s.intentCounts(),[0,0]);
  const post=s.categoriesPost(clear),{op,xml,log}=post,success=mode==='успех';
  assert.deepEqual(s.posts,[post]);assert.deepEqual(wire.slice(mark),[...strict,{op,xml},...(success?[strict[2]]:[])]);
  const expected={...original.event,ck:'v2',categories:target};if(clear)delete expected.categories;
  assert.deepEqual(s.event,expected);
  if(success){
    assert.match(e.pBrowseStatus.textContent,/Категории сохранены и проверены/);
    assert.deepEqual(s.trace,['резерв','UpdateItem','разбор UpdateItem','GetItem','разбор GetItem','освобождение']);
    assert.deepEqual(await s.journal(),other);return;
  }
  assert.deepEqual(s.trace,['резерв','UpdateItem','неизвестно']);
  assert.match(e.pBrowseStatus.textContent,/неизвестен.*Не повторяйте/);assert.equal(e.pEditRecovery.hidden,false);
  const saved=s.snapshot();assert.deepEqual(JSON.parse(saved.bytes),log);
  await recoverWithoutRow(saved,'categories','personalCategoriesReconcile',strict);
});

for(const version of ['163.0','164.0'])test(`Категории: TB ${version} запрещает запись до ввода-вывода`,async()=>{
  const s=await card('просмотр',version,{event:{categories:['Один']}}),{api,e}=s,io=s.io(),saved=s.snapshot();
  assert.equal(e.pCategoriesDraft.hidden,true);assert.equal(e.pEditRecovery.hidden,true);
  assert.ok(!e.pCategoriesDraft.children.some(n=>!n.hidden&&/^(Подготовить|Сохранить)/.test(n.textContent)));
  const blocked={code:'BETA_READONLY'};
  await assert.rejects(api.personalCategoriesStage(key,id,'["Один"]','[]',s.view().revision),blocked);
  await assert.rejects(api.personalCategoriesConfirm(`personal-edit:${randomUUID()}:1`),blocked);
  await assert.rejects(api.personalCategoriesReconcile(key,id),blocked);
  assert.deepEqual(s.io(),io);assert.deepEqual(s.snapshot(),saved);assert.deepEqual(s.intentCounts(),[0,0]);
  assert.deepEqual(s.posts,[]);assert.deepEqual(s.trace,[]);
});

for(const allDay of [false,true])test(`Категории из карточки → getAPI: весь день=${allDay}`,async()=>{
  const initial=['Проект, А; Б','«План»','план'],proposed=['Клиент; Зал, 1','Бюджет "А"'];
  const s=await card('сверка','162.0',{event:{...(allDay?wholeDay:{}),categories:[...initial]}}),{e,wire,event}=s;
  const reads=s.io()[1],bytes=s.snapshot().bytes;
  e.pCategories.value='Черновик, не трогать';assert.equal(e.pCategoriesDraft.hidden,false);
  assert.equal(e.pEditCategories.value,initial.join('\n'));
  function edit(list){e.pEditCategories.value=list.join('\n');e.pEditCategories.oninput();}
  edit(proposed);const click=e.pCheckCategories.onclick;
  const check=async(expected,result)=>{
    const n=wire.length;await Promise.all([click(),click()]);
    const got=wire.slice(n);if(expected)assert.deepEqual(got,expected);
    assert.equal(e.pCategoriesDiff.textContent,result?
      `Ящик: ${owner}\nБыло:\n• Проект, А; Б\n• «План»\n• план\nСтало:${result.length?'\n• Клиент; Зал, 1\n• Бюджет "А"':' убрать все категории'}\nНичего не сохранено.`:
      'Не удалось сверить категории. Откройте событие заново. Ничего не сохранено.');
    assert.equal(s.io()[1],reads);assert.deepEqual(s.snapshot().bytes,bytes);assert.deepEqual(s.intentCounts(),[0,0]);
    assert.deepEqual(s.posts,[]);assert.deepEqual(s.trace,[]);assert.equal(e.pCategories.value,'Черновик, не трогать');
    assert.equal(e.pSubject.value,'Черновик создания');assert.equal(e.pNewSubject.value,' '+after+' ');
    return got;
  };
  const strict=await check(null,proposed);assert.deepEqual(strict.map(r=>r.op),inspection);
  for(const r of strict)assert.match(r.xml,/:EffectiveRights"/);
  assert.doesNotMatch(strict[0].xml,/<t:Mailbox>/);assert.ok(strict[1].xml.includes(`<t:EmailAddress>${owner}</t:EmailAddress>`));
  for(const part of ['ItemId Id="one"','item:Categories'])assert.ok(strict[2].xml.includes(part));
  edit([]);await check(strict,[]);
  for(const value of [initial.toReversed(),['Проект','А','Б',...initial.slice(1)],[],undefined]){event.categories=value;await check(strict);}
  event.categories=[...initial];s.row.ck=event.ck='v2';await check(strict);s.row.ck=event.ck='v';
  for(const [i,r] of strict.entries())for(const right of ['Read','Modify']){
    s.denied.set(r.xml,right);await check(strict.slice(0,i+1));s.denied.clear();
  }
  await check(strict,[]);
});
test('Категории из карточки: отсутствие не равно пустому набору',async()=>{
  const {e,event,wire,posts}=await card('сверка');assert.ok(e.pCategoriesDraft.hidden);assert.ok(!e.pCheckCategories.onclick);
  event.categories=[];await e.pOpen.onclick();assert.equal(e.pCategoriesDraft.hidden,false);assert.equal(e.pEditCategories.value,'');
  e.pEditCategories.value='А, Б; В';e.pEditCategories.oninput();const mark=wire.length;
  await e.pCheckCategories.onclick();assert.equal(e.pCategoriesDiff.textContent,`Ящик: ${owner}\nБыло: категорий нет\nСтало:\n• А, Б; В\nНичего не сохранено.`);
  assert.deepEqual(wire.slice(mark).map(x=>x.op),inspection);assert.deepEqual(posts,[]);
});
for(const version of ['163.0','164.0'])test(`Категории из карточки: запрет ${version}`,async()=>{
  const s=await card('сверка',version,{event:{categories:['Один']}});
  assert.equal(s.e.pCategoriesDraft.hidden,true);assert.ok(!s.e.pCheckCategories.onclick);
  const io=s.io();await assert.rejects(s.api.personalCategoriesCheck(key,id,'["Один"]','[]',s.view().revision),{code:'BETA_READONLY'});
  assert.deepEqual(s.io(),io);assert.deepEqual(s.posts,[]);
});

for(const allDay of [false,true])for(const clear of [false,true])test(`Обзор категорий через тестовый адаптер: весь день=${allDay}, очистка=${clear}`,async()=>{
  const initial=['Проект, А; Б','план'],target=clear?[]:['план','Проект, А; Б'];
  const trace=[],s=boot('сверка',trace,'162.0',{event:{...(allDay?wholeDay:{}),categories:[...initial]}});
  const staged=[],issued=[],discarded=[];
  assert.equal(s.api.personalCategoriesTake,undefined);
  const adapter={async stage(...args){
    staged.push(args);const p=await s.controller.personalCategoriesStage(...args);issued.push(p.token);return p;
  },discard(token){discarded.push(token);return s.controller.personalCategoriesDiscard(token);}};
  const {e}=await openPage(s,trace,key,null,null,null,adapter);
  const bytes=s.snapshot().bytes,reads=s.io()[1];
  e.pNewSubject.value=before;e.pNewSubject.oninput();e.pCategories.value='Черновик, не трогать';
  e.pEditCategories.value=target.join('\n');e.pEditCategories.oninput();
  await e.pCheckCategories.onclick();const checked=s.wire.slice(3);
  assert.deepEqual(checked.map(v=>v.op),inspection);assert.equal(s.io()[1],reads);
  assert.ok(checked.every(v=>v.xml.includes(':EffectiveRights"')));
  const action=label=>{
    const nodes=e.pCategoriesDraft.children.filter(n=>n.textContent===label&&!n.hidden&&!n.disabled);
    assert.equal(nodes.length,1,label+': '+e.pCategoriesDiff.textContent);return nodes[0].onclick;
  };
  const prepare=()=>action('Подготовить обзор категорий');
  const run=prepare();await Promise.all([run(),run()]);
  assert.deepEqual(staged,[[key,id,JSON.stringify(initial),JSON.stringify(target),s.view().revision]]);
  assert.equal(issued.length,1);assert.match(issued[0],/^personal-edit:/);
  assert.deepEqual(s.intentCounts(),[0,1]);assert.equal(s.io()[1],reads+6);
  assert.equal(e.pCategoriesDiff.textContent,`Ящик: ${owner}\nБыло:\n• Проект, А; Б\n• план\nСтало:${clear?' убрать все категории':'\n• план\n• Проект, А; Б'}\nНичего не сохранено.`);
  const back=action('Назад');back();back();await run();
  assert.deepEqual(discarded,issued);assert.deepEqual(s.intentCounts(),[0,0]);assert.equal(e.pCategoriesDiff.textContent,'');
  assert.equal(s.controller.personalCategoriesDiscard(issued[0]),false);
  s.row.ck=s.event.ck='v2';await prepare()();
  assert.match(e.pCategoriesDiff.textContent,/Не удалось сверить.*Ничего не сохранено/);
  assert.equal(issued.length,1);assert.equal(staged.length,2);assert.equal(s.io()[1],reads+9);
  assert.deepEqual(s.wire.slice(3),[...checked,...checked,...checked]);assert.deepEqual(s.intentCounts(),[0,0]);
  assert.equal(e.pCategories.value,'Черновик, не трогать');assert.equal(e.pSubject.value,'Черновик создания');
  assert.deepEqual(s.snapshot().bytes,bytes);assert.deepEqual(s.posts,[]);assert.deepEqual(trace,[]);
});

for(const allDay of [false,true])for(const clear of [false,true])for(const mode of ['успех','разрыв до применения','разрыв после применения'])
test(`Подтверждение категорий через тестовый адаптер: весь день=${allDay}, очистка=${clear}, ${mode}`,async()=>{
  const initial=['Проект','Дело'],target=clear?[]:['План, А; Б & В','Дело'];
  const trace=[],s=boot(mode,trace,'162.0',{event:{...(allDay?wholeDay:{}),categories:[...initial]}});
  const issued=[],confirmed=[],discarded=[];
  const adapter={async stage(...args){
    const p=await s.controller.personalCategoriesStage(...args);issued.push(p.token);return p;
  },discard(token){discarded.push(token);return s.controller.personalCategoriesDiscard(token);},
  confirm(token){confirmed.push(token);return s.controller.personalCategoriesConfirm(token);}};
  const {e}=await openPage(s,trace,key,null,null,null,adapter);
  e.pNewSubject.value=before;e.pNewSubject.oninput();e.pCategories.value='Черновик, не трогать';
  e.pEditCategories.value=target.join('\n');e.pEditCategories.oninput();
  const action=label=>placeClick({children:e.pCategoriesDraft.children.filter(b=>!b.hidden)},label);
  await action('Подготовить обзор категорий')();
  assert.equal(issued.length,1);assert.deepEqual(s.posts,[]);assert.deepEqual(trace,[]);
  const strict=s.wire.slice(3),expected=s.categoriesPost(clear);
  assert.deepEqual(strict.map(r=>r.op),inspection);assert.ok(strict.every(r=>r.xml.includes(':EffectiveRights"')));
  const save=action('Сохранить категории');await Promise.all([save(),save()]);await save();
  assert.deepEqual(confirmed,issued);assert.deepEqual(discarded,[]);assert.deepEqual(s.intentCounts(),[0,0]);
  assert.deepEqual(s.posts,[expected]);assert.deepEqual(s.wire.slice(6,9),strict);
  assert.deepEqual(s.requests,[...inspection,...inspection,...inspection,'UpdateItem',...(mode==='успех'?['GetItem']:[])]);
  assert.equal(e.pCategories.value,'Черновик, не трогать');assert.equal(e.pSubject.value,'Черновик создания');
  assert.deepEqual(s.event.categories,mode==='разрыв до применения'?initial:clear?undefined:target);
  const io=s.io();await assert.rejects(s.controller.personalCategoriesConfirm(issued[0]),{code:'PreviewExpired'});assert.deepEqual(s.io(),io);
  if(mode==='успех'){
    assert.match(e.pBrowseStatus.textContent,/Категории сохранены и проверены/);
    assert.deepEqual(s.wire.at(-1),strict[2]);assert.deepEqual(await s.journal(),other);
    assert.deepEqual(trace,['резерв','UpdateItem','разбор UpdateItem','GetItem','разбор GetItem','освобождение']);return;
  }
  assert.match(e.pBrowseStatus.textContent,/неизвестен.*Не повторяйте/);
  assert.deepEqual(trace,['резерв','UpdateItem','неизвестно']);assert.deepEqual(await s.journal(),expected.log.entries);
  const snap=s.snapshot(),nextTrace=[],next=boot('перезапуск',nextTrace,'162.0',{...snap,noRow:true});
  assert.equal(next.row,undefined);
  const state=mode==='разрыв до применения'?'unchanged':'target-present';
  assert.deepEqual({...await next.controller.personalCategoriesReconcile(key,id)},{owner,state,verified:false});
  assert.deepEqual(next.wire,strict);assert.deepEqual(next.snapshot().bytes,snap.bytes);
  assert.deepEqual(next.posts,[]);assert.deepEqual(nextTrace,[]);
});

for(const mode of ['успех','разрыв до применения','разрыв после применения'])for(const clear of [false,true])
test(`Подтверждение пары через адаптер: ${mode}, очистка=${clear}`,async()=>{
  const trace=[],s=boot(mode,trace,'162.0',{event:clear?wholeDay:{}}),{controller,wire}=s;
  const issued=[],confirmed=[],discarded=[],location=clear?'':office;
  const adapter={async stage(...args){const result=await controller.personalDetailsStage(...args);issued.push(result.token);return result;},
    confirm(token){confirmed.push(token);return controller.personalDetailsConfirm(token);},
    discard(token){discarded.push(token);return controller.personalDetailsDiscard(token);}};
  const {e}=await openPage(s,trace,key,null,null,null,null,adapter);
  e.pLocation.value='Черновик места';e.pNewSubject.value=after;e.pNewSubject.oninput();
  e.pNewLocation.value=office;e.pNewLocation.oninput();e.pClearLocation.checked=clear;e.pClearLocation.onchange();
  const click=label=>placeClick(e.pLocationDraft,label);
  await click(detailsLabel)();assert.equal(issued.length,1);assert.match(issued[0],/^personal-edit:/);
  assert.equal(e.pDetailsDiff.textContent,`Ящик: ${owner} · Тема. Было: ${before} → Стало: ${after} · Место. Было: Зал → Стало: ${clear?'очистить':`«${office}»`}. Ничего не сохранено.`);
  const strict=wire.slice(inspection.length);assert.deepEqual(strict.map(r=>r.op),inspection);
  assert.deepEqual(s.posts,[]);const save=click('Сохранить тему и место'),mark=wire.length;
  await Promise.all([save(),save()]);await save();assert.deepEqual(confirmed,issued);assert.deepEqual(discarded,[]);
  const expected=s.detailsPost(location),success=mode==='успех';
  assert.deepEqual(s.posts,[expected]);assert.deepEqual(s.intentCounts(),[0,0]);
  assert.deepEqual(wire.slice(mark),[...strict,{op:expected.op,xml:expected.xml},...(success?[strict[2]]:[])]);
  assert.deepEqual([e.pSubject.value,e.pLocation.value],['Черновик создания','Черновик места']);
  const snap=s.snapshot();assert.deepEqual(JSON.parse(snap.bytes).entries,success?other:expected.log.entries);
  const applied=mode!=='разрыв до применения';
  assert.deepEqual([snap.event.subject,snap.event.location,snap.event.ck],applied?[after,location,'v2']:[before,'Зал','v']);
  if(success)assert.match(e.pBrowseStatus.textContent,/Тема и место сохранены и проверены/);
  else{
    assert.match(e.pBrowseStatus.textContent,/неизвестен.*Не повторяйте/);
    const next=boot('сверка',[],'162.0',{...snap,noRow:true});assert.equal(next.row,undefined);
    const seen=await next.controller.personalDetailsReconcile(key,id);
    assert.deepEqual(structuredClone(seen),{owner,state:applied?'target-present':'unchanged',verified:false});
    assert.deepEqual(next.wire,strict);assert.deepEqual(next.posts,[]);assert.deepEqual(next.snapshot(),snap);
  }
});

for(const version of ['162.0','163.0'])test(`Карточка ${version}: локальная разница темы, места и времени без обмена`,async()=>{
  const s=await card('просмотр',version,{event:{zone:zoneName}}),{e}=s;
  const io=s.io(),bytes=s.snapshot().bytes,reads=s.journalReads();
  const controls=e.pTimeDraft.children.filter(b=>!b.hidden&&b.textContent==='Сравнить тему, место и время');
  assert.equal(controls.length,1);
  const [button]=controls,diff=e.pTimeDraft.children.find(n=>n.id===button['aria-describedby']);
  assert.equal(button.type,'button');assert.ok(!button.disabled&&!e.pTimeDraft.disabled&&!e.pTimeDraft.hidden);
  assert.equal(diff.role,'status');assert.ok(!diff.hidden);
  const first='2030-07-04T05:15',last='2030-07-04T06:45';
  for(const [field,value] of [[e.pNewSubject,after],[e.pNewLocation,office],[e.pNewStart,first],[e.pNewEnd,last]]){
    field.value=value;field.oninput();
  }
  await button.onclick();
  const summary=diff.textContent;
  for(const part of [owner,`Было: «${before}». Стало: «${after}».`,`Было: «Зал». Стало: «${office}».`,zoneName,
    '2030-03-04 05:00 UTC-05:00 — 2030-03-04 06:00 UTC-05:00','После: 2030-07-04 05:15 — 2030-07-04 06:45.',
    'Время не сверено с Exchange. Ничего не сохранено.'])assert.ok(summary.includes(part),summary);
  assert.deepEqual(s.io(),io);assert.deepEqual(s.requests,inspection);assert.deepEqual(s.intentCounts(),[0,0]);
  assert.equal(e.pSubject.value,'Черновик создания');
  // Только тест: контроллер не подключён к этой кнопке. Проверяем те же значения независимо.
  const v=s.view(),check=()=>s.controller.personalScheduleCheck(key,id,before,'Зал',v.start,v.end,zoneName,after,office,first,last,v.revision);
  if(version==='163.0'){
    await assert.rejects(check(),{code:'BETA_READONLY'});assert.deepEqual(s.io(),io);
  }else{
    const result=await check();
    assert.deepEqual(structuredClone(result),{owner,zoneId:zoneName,
      before:{subject:before,location:'Зал',start:new Date(start).toISOString(),end:new Date(end).toISOString()},
      after:{subject:after,location:office,start:movedStart,end:movedEnd}});
    assert.deepEqual(s.requests,[...inspection,...inspection]);
    const a=result.after,b=result.before;
    const xml=s.controller.W.personalScheduleUpdate(id,s.event.ck,a.subject,a.location,b.start,b.end,a.start,a.end);
    assert.match(xml,/NeverOverwrite.*SendToNone.*Новая &amp; тема.*Офис &amp; холл.*<t:End>2030-07-04T10:45:00.000Z.*<t:Start>2030-07-04T09:15:00.000Z/);
  }
  assert.deepEqual(s.posts,[]);assert.deepEqual(s.intentCounts(),[0,0]);assert.equal(s.journalReads(),reads);
  assert.deepEqual(s.snapshot().bytes,bytes);assert.equal(diff.textContent,summary);
});

test('Тема, место и время: сигнатура personalScheduleCheck после personalDescriptionDiscard',()=>{
  const {api}=boot('сверка',[],'162.0'),name='personalScheduleCheck';
  const {functions}=JSON.parse(read('schema.json')).find(n=>n.namespace==='ewsReader');
  const params=['key','id','expectedSubject','expectedLocation','expectedStart','expectedEnd','zoneId',
    'newSubject','newLocation','newStart','newEnd','revision'];
  assert.equal(typeof api[name],'function','Нет personalScheduleCheck в getAPI');
  assert.equal(api[name].length,params.length);
  for(const names of [Object.keys(api),functions.map(f=>f.name)]){
    const i=names.indexOf('personalDescriptionDiscard');
    assert.deepEqual(names.slice(i,i+2),['personalDescriptionDiscard',name]);
  }
  assert.deepEqual(functions.find(f=>f.name===name),{name,type:'function',async:true,
    parameters:params.map(name=>({name,type:'string'}))});
});

for(const version of ['162.0','163.0','164.0'])
test(`Штатная карточка ${version} → getAPI → SOAP: сверка темы, места и времени без записи`,async()=>{
  const trace=[],client=boot('сверка',trace,version,{event:{zone:zoneName}}),calls=[];
  const api=client.browser.ewsReader;
  // Наблюдаем штатный API до привязки кнопок, не добавляя отсутствующий метод.
  for(const [name,run] of Object.entries(api))if(typeof run==='function'){
    api[name]=(...args)=>{
      const result=run(...args);calls.push({name,args,result});return result;
    };
  }
  const s=await openPage(client,trace,key),{e,wire,controller}=s,box=e.pTimeDraft;
  const io=s.io(),reads=s.journalReads(),seq=controller.personalEditSeq,initial=s.snapshot();
  const creation={pSubject:'Черновик создания',pBody:'Отдельный\nтекст',pLocation:'Другое место',
    pStart:'2030-08-02T20:00',pEnd:'2030-08-02T21:00',pBusy:'Tentative'};
  for(const [name,value] of Object.entries(creation))e[name].value=value;
  const first='2030-07-04T05:15',last='2030-07-04T06:45',v=s.view();
  const args=[key,id,before,'Зал',v.start,v.end,zoneName,after,office,first,last,v.revision];
  calls.length=0;
  for(const [field,value] of [[e.pNewSubject,after],[e.pNewLocation,office],[e.pNewStart,first],[e.pNewEnd,last]]){
    field.value=value;field.oninput();
  }
  function unchanged(ck='v'){
    assert.deepEqual(s.posts,[]);assert.deepEqual(trace,[]);assert.deepEqual(s.intentCounts(),[0,0]);
    assert.equal(controller.personalEditSeq,seq);assert.equal(s.journalReads(),reads);assert.equal(s.io()[1],io[1]);
    assert.deepEqual(s.snapshot(),{bytes:initial.bytes,event:{...initial.event,ck}});
    for(const [name,value] of Object.entries(creation))assert.equal(e[name].value,value,name);
  }
  const label='Сверить тему, место и время с Exchange';
  const buttons=text=>box.children.filter(n=>!n.hidden&&n.textContent===text);
  assert.ok(!box.hidden&&!box.disabled);assert.deepEqual(s.requests,inspection);
  const local='Сравнить тему, место и время';
  await placeClick(box,local)();
  const localId=buttons(local)[0]['aria-describedby'];
  assert.match(box.children.find(n=>n.id===localId).textContent,/Время не сверено с Exchange/);
  assert.deepEqual(calls,[]);assert.deepEqual(s.io(),io);unchanged();
  if(version!=='162.0'){
    assert.ok(buttons(label).every(b=>b.disabled),'Сверка с Exchange доступна в режиме просмотра');
    assert.equal(typeof s.api.personalScheduleCheck,'function','Нет personalScheduleCheck в getAPI');
    await assert.rejects(s.api.personalScheduleCheck(...args),{code:'BETA_READONLY'});
    assert.deepEqual(calls,[]);assert.deepEqual(s.io(),io);unchanged();return;
  }
  const W=controller.W,strict=[W.personalModifyFolderRequest(''),W.personalModifyFolderRequest(owner),W.personalModifyRequest(id)];
  async function check(stale){
    assert.equal(buttons(label).length,1,label);
    const [button]=buttons(label),statusId=button['aria-describedby'];
    assert.equal(button.tag,'button');assert.ok(statusId&&statusId!==localId&&statusId!==e.pTimeDiff.id);
    const mark=wire.length;
    await placeClick(box,label)();
    assert.deepEqual(calls.map(c=>[c.name,...c.args]),[['personalScheduleCheck',...args]]);
    const {result}=calls.shift(),requests=wire.slice(mark);
    assert.deepEqual(requests.map(r=>r.op),inspection);assert.deepEqual(requests.map(r=>r.xml),strict);
    for(const {op,xml} of requests)assert.ok(xml.includes(`FieldURI="${op==='GetFolder'?'folder':'item'}:EffectiveRights"`));
    for(const field of ['StartTimeZone','EndTimeZone'])assert.ok(requests[2].xml.includes(`FieldURI="calendar:${field}"`));
    const statuses=box.children.filter(n=>n.id===statusId&&!n.hidden);
    assert.equal(statuses.length,1);assert.equal(statuses[0].role,'status');
    const text=statuses[0].textContent;
    assert.match(text,/Ничего не сохранено/);
    if(stale){
      await assert.rejects(result,{code:'Stale'});
      assert.match(text,/не удалось|изменил|заново|устарел/i);assert.doesNotMatch(text,/Новая & тема|Офис & холл|UTC-04:00/);
    }else{
      assert.deepEqual(structuredClone(await result),{owner,zoneId:zoneName,
        before:{subject:before,location:'Зал',start:new Date(start).toISOString(),end:new Date(end).toISOString()},
        after:{subject:after,location:office,start:movedStart,end:movedEnd}});
      assert.match(text,/Старая.*Новая & тема/s);assert.match(text,/Зал.*Офис & холл/s);
      assert.match(text,/2030-03-04 05:00 UTC-05:00.*2030-03-04 06:00 UTC-05:00.*2030-07-04 05:15 UTC-04:00.*2030-07-04 06:45 UTC-04:00/s);
    }
    unchanged(stale?'v2':'v');
  }
  await check(false);
  // Кэш и Exchange согласны между собой, но не с ревизией открытой карточки.
  s.row.ck=s.event.ck='v2';await check(true);
});
