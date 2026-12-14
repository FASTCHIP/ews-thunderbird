'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');

const ctx=vm.createContext({});
for(const file of ['xpi/core.js','xpi/meeting-wire.js','xpi/zones.js'])
  vm.runInContext(fs.readFileSync(file,'utf8'),ctx,{filename:file});
const W=ctx.MeetingWire;

const namespaces={s:'http://schemas.xmlsoap.org/soap/envelope/',m:'http://schemas.microsoft.com/exchange/services/2006/messages',t:'http://schemas.microsoft.com/exchange/services/2006/types',xsi:'http://www.w3.org/2001/XMLSchema-instance'};
const envelope=`<s:Envelope xmlns:s="${namespaces.s}" xmlns:m="${namespaces.m}" xmlns:t="${namespaces.t}">`;
const requestHead='<?xml version="1.0" encoding="utf-8"?>'+envelope+
  '<s:Header><t:RequestServerVersion Version="Exchange2010_SP2"/><t:TimeZoneContext><t:TimeZoneDefinition Id="UTC"/></t:TimeZoneContext></s:Header><s:Body>';
const requestBody=[
  '<m:SyncFolderItems><m:ItemShape><t:BaseShape>IdOnly</t:BaseShape><t:BodyType>Text</t:BodyType><t:AdditionalProperties>',
  '<t:FieldURI FieldURI="item:ParentFolderId"/><t:FieldURI FieldURI="item:Subject"/><t:FieldURI FieldURI="item:Sensitivity"/><t:FieldURI FieldURI="item:Categories"/>',
  '<t:FieldURI FieldURI="calendar:Start"/><t:FieldURI FieldURI="calendar:End"/><t:FieldURI FieldURI="calendar:IsAllDayEvent"/><t:FieldURI FieldURI="calendar:LegacyFreeBusyStatus"/>',
  '<t:FieldURI FieldURI="calendar:CalendarItemType"/><t:FieldURI FieldURI="calendar:IsCancelled"/><t:FieldURI FieldURI="calendar:IsMeeting"/>',
  '<t:FieldURI FieldURI="calendar:ReminderIsSet"/><t:FieldURI FieldURI="calendar:ReminderMinutesBeforeStart"/><t:FieldURI FieldURI="calendar:Location"/>',
  '<t:FieldURI FieldURI="calendar:RequiredAttendees"/><t:FieldURI FieldURI="calendar:OptionalAttendees"/><t:FieldURI FieldURI="calendar:Resources"/>',
  '<t:FieldURI FieldURI="item:Body"/><t:FieldURI FieldURI="calendar:UID"/><t:FieldURI FieldURI="calendar:Organizer"/><t:FieldURI FieldURI="calendar:MyResponseType"/>',
  '<t:FieldURI FieldURI="calendar:StartTimeZone"/><t:FieldURI FieldURI="calendar:EndTimeZone"/>',
  '</t:AdditionalProperties></m:ItemShape><m:SyncFolderId><t:FolderId Id="cal&lt;&amp;&quot;"/></m:SyncFolderId>'
].join('');
const requestTail='</m:SyncFolderItems></s:Body></s:Envelope>';
const response=body=>envelope+'<s:Body><m:SyncFolderItemsResponse><m:ResponseMessages><m:SyncFolderItemsResponseMessage ResponseClass="Success"><m:ResponseCode>NoError</m:ResponseCode>'+body+
  '</m:SyncFolderItemsResponseMessage></m:ResponseMessages></m:SyncFolderItemsResponse></s:Body></s:Envelope>';
const empty=response('<m:SyncState>same==</m:SyncState><m:IncludesLastItemInRange>true</m:IncludesLastItemInRange><m:Changes/>');
const initial=response(`<m:SyncState>next&lt;&amp;=</m:SyncState><m:IncludesLastItemInRange>false</m:IncludesLastItemInRange><m:Changes>
  <t:Create><t:CalendarItem><t:ItemId Id="item-1" ChangeKey="ck-1"/><t:ParentFolderId Id="cal"/>
    <t:Subject>План &amp; этапы</t:Subject><t:Body BodyType="Text">Текст</t:Body><t:Location>Комната</t:Location>
    <t:Start>2026-12-15T10:00:00Z</t:Start><t:End>2026-12-15T10:30:00Z</t:End>
    <t:UID>uid-1</t:UID><t:IsMeeting>true</t:IsMeeting><t:IsAllDayEvent>false</t:IsAllDayEvent><t:CalendarItemType>Single</t:CalendarItemType>
    <t:LegacyFreeBusyStatus>Busy</t:LegacyFreeBusyStatus><t:Sensitivity>Private</t:Sensitivity><t:Categories><t:String>Планы</t:String></t:Categories>
    <t:ReminderIsSet>true</t:ReminderIsSet><t:ReminderMinutesBeforeStart>10</t:ReminderMinutesBeforeStart>
    <t:Organizer><t:Mailbox><t:EmailAddress>OWNER@example.invalid</t:EmailAddress></t:Mailbox></t:Organizer>
    <t:Resources><t:Attendee><t:Mailbox><t:EmailAddress>room@example.invalid</t:EmailAddress></t:Mailbox></t:Attendee></t:Resources>
  </t:CalendarItem></t:Create>
</m:Changes>`);
const continued=response('<m:SyncState>final==</m:SyncState><m:IncludesLastItemInRange>1</m:IncludesLastItemInRange><m:Changes><t:Update><t:CalendarItem><t:ItemId Id="item-1" ChangeKey="ck-2"/><t:IsCancelled>true</t:IsCancelled></t:CalendarItem></t:Update></m:Changes>');
const deleteChange='<t:Delete><t:ItemId Id="item-1"/></t:Delete>';
const deleteOnly=response('<m:SyncState>gone==</m:SyncState><m:IncludesLastItemInRange>0</m:IncludesLastItemInRange><m:Changes>'+deleteChange+'<t:Delete><t:ItemId Id="item-2" ChangeKey="ck-3"/></t:Delete></m:Changes>');

// Адаптер DOM только для контролируемого подмножества XML этих фикстур.
const names={'&amp;':'&','&lt;':'<','&gt;':'>','&quot;':'"','&apos;':"'"};
const decode=s=>s.replace(/&(?:amp|lt|gt|quot|apos);/g,x=>names[x]);
const descendants=(el,ns,tag)=>el.children.flatMap(child=>[
  ...(child.namespaceURI===ns&&child.localName===tag?[child]:[]),...descendants(child,ns,tag)
]);
const parser={parseFromString(xml,mime){
  assert.equal(mime,'application/xml');
  const tokens=/<\/?[\w:]+(?:\s+[\w:]+="[^"]*")*\s*\/?>|[^<]+/gy,stack=[];
  const error={documentElement:{localName:'parsererror'}};
  let root,pos=0,token;
  while((token=tokens.exec(xml))){
    const raw=token[0];pos=tokens.lastIndex;
    if(raw.startsWith('</')){
      if(stack.pop()?.tag!==raw.slice(2,-1))return error;
    }else if(raw.startsWith('<')){
      const tag=/^<([\w:]+)/.exec(raw)[1];
      const [prefix,localName]=tag.split(':');
      const attrs=new Map([...raw.matchAll(/\s+([\w:]+)="([^"]*)"/g)].map(([,k,v])=>[k,decode(v)]));
      const el={tag,localName,namespaceURI:namespaces[prefix],children:[],textContent:'',getAttribute:k=>attrs.get(k)??null,
        getAttributeNS:(ns,k)=>ns===namespaces.xsi?attrs.get('xsi:'+k)??null:null,
        getElementsByTagNameNS:(ns,tag)=>descendants(el,ns,tag)};
      if(stack.length)stack.at(-1).children.push(el);
      else if(root)return error;
      else root=el;
      if(!raw.endsWith('/>'))stack.push(el);
    }else if(stack.length)stack.at(-1).textContent+=decode(raw);
    else if(raw.trim())return error;
  }
  return pos===xml.length&&root&&!stack.length?{documentElement:root}:error;
}};
const parse=xml=>JSON.parse(JSON.stringify(W.parseSync(parser,xml)));
const invalid={code:'InvalidResponse'};

test('начальная синхронизация: запрос без SyncState, ответ с новой встречей',()=>{
  assert.equal(W.syncRequest('cal<&"'),requestHead+requestBody+'<m:MaxChangesReturned>100</m:MaxChangesReturned>'+requestTail);
  assert.deepEqual(parse(initial),{syncState:'next<&=',includesLastItemInRange:false,updates:[],deletes:[],creates:[{
    itemId:'item-1',changeKey:'ck-1',folder:'cal',subject:'План & этапы',body:'Текст',location:'Комната',
    start:'2026-12-15T10:00:00Z',end:'2026-12-15T10:30:00Z',uid:'uid-1',itemType:'Single',mine:'',
    isMeeting:true,allDay:false,cancelled:false,busy:'Busy',sensitivity:'Private',categories:['Планы'],startTz:'',endTz:'',
    reminderSet:true,reminderMinutes:10,organizer:'owner@example.invalid',guests:['room@example.invalid'],resources:['room@example.invalid']
  }]});
});
test('продолжение: исходный курсор экранируется, изменение возвращается отдельно',()=>{
  assert.equal(W.syncRequest('cal<&"',parse(initial).syncState,512),requestHead+requestBody+
    '<m:SyncState>next&lt;&amp;=</m:SyncState><m:MaxChangesReturned>512</m:MaxChangesReturned>'+requestTail);
  const result=parse(continued);
  assert.equal(result.syncState,'final==');assert.equal(result.includesLastItemInRange,true);
  assert.deepEqual(result.creates,[]);assert.deepEqual(result.deletes,[]);
  assert.deepEqual(result.updates.map(({itemId,changeKey,cancelled})=>({itemId,changeKey,cancelled})),[{itemId:'item-1',changeKey:'ck-2',cancelled:true}]);
});
test('пустой результат сохраняет курсор и признак последней страницы',()=>{
  const expected={syncState:'same==',includesLastItemInRange:true,creates:[],updates:[],deletes:[]};
  assert.deepEqual(parse(empty),expected);
  assert.deepEqual(parse(empty.replace('<m:Changes/>','')),expected);
});
test('удаления содержат только идентификатор и ChangeKey, который сервер может опустить',()=>{
  assert.deepEqual(parse(deleteOnly),{syncState:'gone==',includesLastItemInRange:false,creates:[],updates:[],
    deletes:[{itemId:'item-1',changeKey:''},{itemId:'item-2',changeKey:'ck-3'}]});
});
test('битый XML, отсутствующий или некорректный курсор и неизвестный тип изменения отклоняются',()=>{
  for(const field of ['', '<m:SyncState/>','<m:SyncState>two parts</m:SyncState>',
    '<m:SyncState><t:String>nested</t:String></m:SyncState>',
    '<m:SyncState xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:nil="true">nil</m:SyncState>',
    '<m:SyncState>a</m:SyncState><m:SyncState>b</m:SyncState>'])
    assert.throws(()=>parse(empty.replace('<m:SyncState>same==</m:SyncState>',field)),invalid);
  for(const xml of [empty.slice(0,-1),empty.replace('<m:Changes/>','<m:Changes><t:ReadFlagChange/></m:Changes>'),
    empty.replace('<m:Changes/>','<t:Changes/>'),
    empty.replace('<m:Changes/>','<m:Changes><m:Delete><t:ItemId Id="item-1"/></m:Delete></m:Changes>'),
    empty.replace('<m:Changes/>','<m:Changes><t:Create><t:CalendarItem><t:ItemId Id="item-1"/></t:CalendarItem></t:Create></m:Changes>'),
    empty.replace('>true<','>yes<')])assert.throws(()=>parse(xml),invalid);
});
test('лимиты размера XML до DOM, числа изменений и аргументов запроса',()=>{
  const noParse={parseFromString(){assert.fail('слишком большой XML передан парсеру');}};
  const oversized=empty.replace('<m:Changes/>','<m:Changes>'+ ' '.repeat(4*1024*1024)+'</m:Changes>');
  assert.throws(()=>W.parseSync(noParse,oversized),{code:'TooLarge'});
  assert.throws(()=>parse(empty.replace('<m:Changes/>','<m:Changes>'+deleteChange.repeat(513)+'</m:Changes>')),{code:'TooLarge'});
  assert.match(W.syncRequest('cal',null,1),/<m:MaxChangesReturned>1<\/m:MaxChangesReturned>/);
  for(const bad of [0,513,1.5,'100',Infinity])assert.throws(()=>W.syncRequest('cal',undefined,bad),{code:'InvalidMaxChangesReturned'});
  for(const state of ['', ' ', '\u0001', 'A'.repeat(256*1024+1)])assert.throws(()=>W.syncRequest('cal',state),{code:'InvalidSyncState'});
});

test('CalendarView: числовые признаки целого дня и отмены в ответе GetItem',async()=>{
  const reply=(op,body)=>envelope+`<s:Body><m:${op}Response><m:ResponseMessages><m:${op}ResponseMessage ResponseClass="Success"><m:ResponseCode>NoError</m:ResponseCode>${body}</m:${op}ResponseMessage></m:ResponseMessages></m:${op}Response></s:Body></s:Envelope>`;
  const calendar=(id,fields='')=>`<t:CalendarItem><t:ItemId Id="${id}"/>${fields}</t:CalendarItem>`;
  const dates='<t:Start>2026-12-15T00:00:00Z</t:Start><t:End>2026-12-16T00:00:00Z</t:End>';
  const details=(id,flag)=>calendar(id,`${dates}<t:IsAllDayEvent>${flag}</t:IsAllDayEvent><t:IsCancelled>${flag}</t:IsCancelled>`);
  const replies={
    GetFolder:'<m:Folders><t:CalendarFolder><t:FolderId Id="cal"/></t:CalendarFolder></m:Folders>',
    FindItem:`<m:RootFolder IncludesLastItemInRange="true"><t:Items>${calendar('daily')}${calendar('timed')}</t:Items></m:RootFolder>`,
    GetItem:`<m:Items>${details('daily',' \t1\r\n')}${details('timed','0')}</m:Items>`
  };
  const ops=[];
  const result=await ctx.Ews.snapshot({parser,email:'owner@example.invalid',now:Date.parse('2026-12-15T00:00:00Z'),
    call:async(op,body)=>{
      ops.push(op);
      if(op==='FindItem')assert.match(body,/<m:CalendarView\b/);
      assert.ok(Object.hasOwn(replies,op));
      return reply(op,replies[op]);
    }});
  assert.deepEqual(ops,['GetFolder','FindItem','GetItem']);
  assert.deepEqual(Array.from(result.rows,r=>[r.id,r.a,r.dateOnly,r.cancelled]),[
    ['daily','2026-12-15',true,true],['timed','2026-12-15T00:00:00.000Z',false,false]
  ]);
});

const syncDates='<t:Start>2026-12-15T00:00:00Z</t:Start><t:End>2026-12-16T00:00:00Z</t:End>';
const flags=(allDay,cancelled)=>`<t:IsAllDayEvent>${allDay}</t:IsAllDayEvent><t:IsCancelled>${cancelled}</t:IsCancelled>`;
const calendarRow=(id,fields='',ck='key')=>`<t:CalendarItem><t:ItemId Id="${id}" ChangeKey="${ck}"/>${fields}</t:CalendarItem>`;
const findPage=(attrs,items)=>`<m:RootFolder${attrs}>${items===undefined?'':`<t:Items>${items}</t:Items>`}</m:RootFolder>`;
const syncPage=(changes,last=' 1 ',state='next==')=>response(`<m:SyncState>${state}</m:SyncState>${
  last===null?'':`<m:IncludesLastItemInRange>${last}</m:IncludesLastItemInRange>`}<m:Changes>${changes}</m:Changes>`);
const change=(kind,row)=>`<t:${kind}>${row}</t:${kind}>`;
const from=Date.parse('2026-12-15T00:00:00Z'),to=Date.parse('2026-12-17T00:00:00Z');
const savedRow=Object.freeze({id:'saved',ck:'key'});
const previousSync=Object.freeze({folder:'cal',start:from,end:to,syncState:'saved==',rows:Object.freeze([savedRow])});

// Факт: ниже проверяются решения клиента на заданных ответах. Допущения о порядке
// изменений, смысле SyncState, стабильности Id/ChangeKey между операциями и удалении
// серии без отдельных Delete экземпляров требуют проверки на реальном сервере.
const completeFind=items=>findPage(' IncludesLastItemInRange="1"',items);
const details=(id,title,ck,type='Single')=>calendarRow(id,syncDates+flags('0','0')+
  `<t:Subject>${title}</t:Subject><t:CalendarItemType>${type}</t:CalendarItemType>`,ck);
const rowVersions=result=>Array.from(result.rows,({id,ck,title})=>[id,ck,title]);

function calendarServer(replies,options={}){
  const ops=[],bodies=[];
  return {ops,bodies,refresh:()=>ctx.Ews.snapshot({parser,email:'owner@example.invalid',from,to,...options,
    call:async(op,body)=>{
      ops.push(op);bodies.push(body);
      if(op==='GetFolder')return reply('<m:Folders><t:CalendarFolder><t:FolderId Id="cal"/></t:CalendarFolder></m:Folders>');
      assert.ok(Object.hasOwn(replies,op),`Неожиданный запрос: ${op}`);
      const content=typeof replies[op]==='function'?replies[op]():replies[op];
      return op==='SyncFolderItems'?content:reply(content);
      function reply(content){return envelope+`<s:Body><m:${op}Response><m:ResponseMessages><m:${op}ResponseMessage ResponseClass="Success"><m:ResponseCode>NoError</m:ResponseCode>${content}</m:${op}ResponseMessage></m:ResponseMessages></m:${op}Response></s:Body></s:Envelope>`;}
    }})};
}

const nil=` xmlns:xsi="${namespaces.xsi}"`;
const badScalars=tag=>[
  `<t:${tag}>yes</t:${tag}>`, `<t:${tag}/>`, `<t:${tag}>1<t:String/></t:${tag}>`,
  `<t:${tag}${nil} xsi:nil="true">0</t:${tag}>`, `<t:${tag}${nil} xsi:nil=" 1 ">0</t:${tag}>`
];
const otherFlag=tag=>tag==='IsAllDayEvent'?'<t:IsCancelled>0</t:IsCancelled>':'<t:IsAllDayEvent>0</t:IsAllDayEvent>';

test('GetItem: отсутствующий или некорректный признак отклоняет строку',async()=>{
  for(const tag of ['IsAllDayEvent','IsCancelled'])for(const field of ['',...badScalars(tag)]){
    const s=calendarServer({FindItem:findPage(' IncludesLastItemInRange="1"',calendarRow('row')),
      GetItem:`<m:Items>${calendarRow('row',syncDates+otherFlag(tag)+field)}</m:Items>`});
    await assert.rejects(s.refresh(),invalid,`${tag}: ${field||'нет элемента'}`);
    assert.deepEqual(s.ops,['GetFolder','FindItem','GetItem']);
  }
});

for(const code of ['HTTP429','HTTP503'])test(`SyncFolderItems: ${code} прерывает чтение без перехода к поиску`,async()=>{
  const fault=new ctx.Ews.Fault(code,30000);
  const s=calendarServer({SyncFolderItems:()=>{throw fault;},
    FindItem:findPage(' IncludesLastItemInRange="1"',calendarRow('saved'))},{previousSync});
  await assert.rejects(s.refresh(),err=>err===fault&&err.code===code&&err.delay===30000);
  assert.deepEqual(s.ops,['GetFolder','SyncFolderItems']);
  assert.equal(previousSync.syncState,'saved==');
  assert.deepEqual(previousSync.rows,[savedRow]);
});

test('SyncFolderItems: ответ SOAP с ErrorServerBusy прерывает чтение без перехода к поиску',async()=>{
  const xml=response('<m:MessageXml><t:Value Name="BackOffMilliseconds">45000</t:Value></m:MessageXml>')
    .replace('ResponseClass="Success"','ResponseClass="Error"').replace('NoError','ErrorServerBusy');
  const s=calendarServer({SyncFolderItems:xml,
    FindItem:findPage(' IncludesLastItemInRange="1"',calendarRow('saved'))},{previousSync});
  await assert.rejects(s.refresh(),err=>err instanceof ctx.Ews.Fault&&err.code==='ErrorServerBusy'&&err.delay===45000);
  assert.deepEqual(s.ops,['GetFolder','SyncFolderItems']);
  assert.equal(previousSync.syncState,'saved==');
  assert.deepEqual(previousSync.rows,[savedRow]);
});

test('SyncFolderItems: битый XML переключает чтение на обычный поиск без курсора',async()=>{
  const s=calendarServer({SyncFolderItems:syncPage(change('Create',calendarRow('new',syncDates))).slice(0,-1),
    FindItem:findPage(' IncludesLastItemInRange="1"',calendarRow('saved'))},{previousSync});
  const result=await s.refresh();
  assert.deepEqual(s.ops,['GetFolder','SyncFolderItems','FindItem']);
  assert.equal(result.coverage.complete,true);
  assert.equal(Object.hasOwn(result,'syncState'),false);
  assert.deepEqual(Array.from(result.rows),[savedRow]);
});

test('SyncFolderItems: успешное чтение возвращает новый курсор и обновлённые строки',async()=>{
  const s=calendarServer({SyncFolderItems:syncPage(change('Update',calendarRow('saved',syncDates,'updated'))+
    change('Create',calendarRow('new',syncDates)))},{previousSync});
  const result=await s.refresh();
  assert.deepEqual(s.ops,['GetFolder','SyncFolderItems']);
  assert.match(s.bodies[1],/<m:SyncState>saved==<\/m:SyncState>/);
  assert.equal(result.syncState,'next==');
  assert.deepEqual(Array.from(result.rows,r=>[r.id,r.ck]),[['saved','updated'],['new','key']]);
});

test('Начальное чтение продолжает непоследнюю страницу, дельта — нет; пропуск признака не завершает снимок',async()=>{
  const first=syncPage(change('Create',details('partial','Первая страница','p1')),'false','page-1==');
  const second=syncPage(change('Create',details('another','Вторая страница','p2')),null,'page-2==');
  for(const [options,pages,expectedStates] of [
    [{initialSync:true},[first,second],[undefined,'page-1==']],
    [{previousSync},[first,second],['saved==']],
    [{previousSync},[second],['saved==']]
  ]){
    const s=calendarServer({SyncFolderItems:()=>pages.shift(),FindItem:completeFind(calendarRow('full','','f1')),
      GetItem:`<m:Items>${details('full','Полный снимок','f1')}</m:Items>`},options);
    const result=await s.refresh();
    assert.deepEqual(s.ops,['GetFolder',...expectedStates.map(()=>'SyncFolderItems'),'FindItem','GetItem']);
    assert.deepEqual(s.bodies.slice(1,1+expectedStates.length).map(body=>/<m:SyncState>([^<]*)<\/m:SyncState>/.exec(body)?.[1]),expectedStates);
    assert.deepEqual(rowVersions(result),[['full','f1','Полный снимок']],'частичные строки не возвращаются');
    assert.equal(result.coverage.complete,true);
    assert.equal(Object.hasOwn(result,'syncState'),false,'курсор неполной страницы не выдаётся');
  }
});

test('Дельта: повторный Id сворачивается по порядку ответа, а не по типу операции или ChangeKey',async()=>{
  const update=change('Update',details('saved','Обновление','z-rev'));
  const create=change('Create',details('saved','Создание','a-rev'));
  for(const [changes,expected] of [
    [update+create,['saved','a-rev','Создание']],
    [create+update,['saved','z-rev','Обновление']]
  ]){
    const s=calendarServer({SyncFolderItems:syncPage(changes)},{previousSync});
    const result=await s.refresh();
    assert.deepEqual(rowVersions(result),[expected]);
    assert.equal(result.syncState,'next==');
    assert.deepEqual(s.ops,['GetFolder','SyncFolderItems']);
  }
});

test('Дельта: Delete известного экземпляра и Create нового применяются вместе',async()=>{
  const previous={...previousSync,rows:[{...savedRow,itemType:'Occurrence'}]};
  const s=calendarServer({SyncFolderItems:syncPage(change('Delete','<t:ItemId Id="saved"/>')+
    change('Create',details('new','Новый экземпляр','new-rev','Occurrence')))}, {previousSync:previous});
  const result=await s.refresh();
  assert.deepEqual(s.ops,['GetFolder','SyncFolderItems']);
  assert.deepEqual(Array.from(result.rows,r=>[r.id,r.ck,r.itemType]),[['new','new-rev','Occurrence']]);
  assert.equal(result.syncState,'next==');
});

test('Одинаковый ChangeKey: полное чтение переиспользует строку, проба не сравнивает заголовок, дельта применяет его',async()=>{
  const found=completeFind(calendarRow('saved'));
  const baseline=await calendarServer({FindItem:found,GetItem:`<m:Items>${details('saved','Из кэша','key')}</m:Items>`}).refresh();
  const previous={...previousSync,rows:baseline.rows};
  const changed=details('saved','Из ответа','key');
  const full=calendarServer({FindItem:found,
    GetItem:`<m:Items>${changed}</m:Items>`,SyncFolderItems:syncPage(change('Create',changed))},
  {previous:previous.rows,cursor:true});
  const result=await full.refresh();
  assert.deepEqual(full.ops,['GetFolder','FindItem','SyncFolderItems'],'совпадение ChangeKey исключает GetItem');
  assert.strictEqual(result.rows[0],previous.rows[0],'полное чтение оставляет кэшированную строку');
  assert.equal(result.syncState,'next==','разный заголовок при том же ChangeKey не блокирует пробу');

  const delta=calendarServer({SyncFolderItems:syncPage(change('Update',changed),'1','advanced==')},{previousSync:previous});
  const applied=await delta.refresh();
  assert.deepEqual(delta.ops,['GetFolder','SyncFolderItems']);
  assert.deepEqual(Array.from(applied.rows,r=>({...r,guests:Array.from(r.guests)})),
    [{...previous.rows[0],title:'Из ответа',guests:[]}],'дельта не отбрасывает Update с тем же ChangeKey');
  assert.equal(applied.syncState,'advanced==');
});

test('SyncFolderItems: некорректная строка отменяет изменения и не продвигает курсор',async()=>{
  for(const tag of ['IsAllDayEvent','IsCancelled'])for(const field of badScalars(tag)){
    const s=calendarServer({FindItem:findPage(' IncludesLastItemInRange="1"',calendarRow('saved')),
      SyncFolderItems:syncPage(change('Delete','<t:ItemId Id="saved"/>')+
        change('Update',calendarRow('bad',syncDates+otherFlag(tag)+field)))},{previousSync});
    const result=await s.refresh();
    assert.deepEqual(s.ops,['GetFolder','SyncFolderItems','FindItem'],field);
    assert.match(s.bodies[1],/<m:SyncState>saved==<\/m:SyncState>/);
    assert.equal(Object.hasOwn(result,'syncState'),false);
    assert.deepEqual(Array.from(result.rows),[savedRow]);
  }
});

test('SyncFolderItems: числовые признаки и допустимое отсутствие сохраняют курсор',async()=>{
  const s=calendarServer({SyncFolderItems:syncPage(
    change('Create',calendarRow('daily',syncDates+flags('1',' 1 ')))+
    change('Create',calendarRow('timed',syncDates+flags('0','0')))+
    change('Create',calendarRow('optional',syncDates)))},{previousSync});
  const result=await s.refresh();
  assert.deepEqual(s.ops,['GetFolder','SyncFolderItems']);
  assert.equal(result.syncState,'next==');
  assert.deepEqual(Array.from(result.rows,r=>[r.id,r.dateOnly,r.cancelled]),[
    ['saved',undefined,undefined],['daily',true,true],['timed',false,false],['optional',false,false]
  ]);
});

test('SyncFolderItems: xsi:nil в признаке полноты страницы отменяет приём курсора',async()=>{
  const xml=syncPage('').replace('<m:IncludesLastItemInRange>',`<m:IncludesLastItemInRange${nil} xsi:nil="1">`);
  const s=calendarServer({SyncFolderItems:xml,
    FindItem:findPage(' IncludesLastItemInRange="1"',calendarRow('saved'))},{previousSync});
  const result=await s.refresh();
  assert.deepEqual(s.ops,['GetFolder','SyncFolderItems','FindItem']);
  assert.equal(Object.hasOwn(result,'syncState'),false);
});

test('CalendarView: неверный атрибут полноты отклоняется без дробления окна',async()=>{
  for(const last of ['yes','','xsi:nil',' 1 0 ']){
    const s=calendarServer({FindItem:findPage(` IncludesLastItemInRange="${last}" TotalItemsInView="0"`,'')},{maxCalls:1});
    await assert.rejects(s.refresh(),invalid,last);
    assert.deepEqual(s.ops,['GetFolder','FindItem']);
  }
});

test('CalendarView: 1 с пробелами и без завершает поиск, а 0 дробит окно',async()=>{
  const pages=[findPage(' IncludesLastItemInRange="0" TotalItemsInView="0"',''),
    findPage(' IncludesLastItemInRange=" 1 " TotalItemsInView="0"'),
    findPage(' IncludesLastItemInRange="1"','')];
  const s=calendarServer({FindItem:()=>pages.shift()},{maxCalls:3});
  const result=await s.refresh();
  assert.deepEqual(s.ops,['GetFolder','FindItem','FindItem','FindItem']);
  assert.equal(result.coverage.complete,true);
  assert.equal(result.rows.length,0);
});

test('CalendarView: при отсутствии атрибута применяется проверка TotalItemsInView',async()=>{
  const s=calendarServer({FindItem:findPage(' TotalItemsInView="0"','')});
  assert.equal((await s.refresh()).coverage.complete,true);
  assert.deepEqual(s.ops,['GetFolder','FindItem']);
  const noItems=calendarServer({FindItem:findPage(' TotalItemsInView="0"')});
  await assert.rejects(noItems.refresh(),{code:'IncompleteResponse'});
});
