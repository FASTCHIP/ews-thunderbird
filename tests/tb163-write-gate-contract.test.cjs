'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');

const scripts=['zones.js','core.js','recurrence.js','meeting-wire.js','planner-wire.js',
  'roster-wire.js','organizer-wire.js','meeting-controller.js','organizer-controller.js',
  'occurrence-controller.js','api.js'].map(name=>{
  const filename='xpi/'+name;
  return [readFileSync(filename,'utf8'),{filename}];
});
const owner='owner@example.invalid',guest='guest@example.invalid';
const list='rooms@example.invalid',room='room@example.invalid';
const folder='calendar-id',item='item-id',subject='Синтетическое событие';
const now=Date.parse('2030-10-25T06:00:00.000Z');
const start='2030-10-25T09:00:00.000Z',end='2030-10-25T09:30:00.000Z';
const draft={subject,start,end,body:'',location:'',required:[guest],optional:[]};
const personal={subject,start,end,allDay:false};
const spec={start,end,duration:30,required:[guest],optional:[],resources:[],includeOptional:false};
const reads=['GetFolder','FindItem','GetItem','GetAttachment','ResolveNames','GetRoomLists','GetRooms','GetUserAvailability'];
const denied=['CreateItem','UpdateItem','DeleteItem','SyncFolderItems','SendItem','GetUserOofSettings'];

// Gecko DOMParser подменён готовыми деревьями по токену ответа fetch; разбор EWS остаётся штатным.
function documents({soap,m,t}){
  function node(namespaceURI,localName,content=[],attrs={}){
    return {namespaceURI,localName,children:Array.isArray(content)?content:[],
      textContent:typeof content==='string'?content:'',getAttribute:key=>attrs[key]??null};
  }
  const M=(...args)=>node(m,...args),T=(...args)=>node(t,...args);
  const success={ResponseClass:'Success'},ok=()=>M('ResponseCode','NoError');
  const envelope=(op,children,attrs)=>({documentElement:node(soap,'Envelope',[
    node(soap,'Body',[M(op+'Response',children,attrs)])
  ])});
  const response=(op,payload)=>envelope(op,[M('ResponseMessages',[
    M(op+'ResponseMessage',[ok(),payload],success)
  ])]);
  const id=()=>T('ItemId',[],{Id:item,ChangeKey:'ck'});
  const mailbox=email=>[T('EmailAddress',email),T('RoutingType','SMTP')];
  const busy=()=>M('FreeBusyResponse',[
    M('ResponseMessage',[ok()],success),M('FreeBusyView',[
      T('FreeBusyViewType','MergedOnly'),T('MergedFreeBusy','0'.repeat(96))
    ])
  ]);
  return {
    GetFolder:response('GetFolder',M('Folders',[T('CalendarFolder',[T('FolderId',[],{Id:folder})])])),
    FindItem:response('FindItem',M('RootFolder',[T('Items',[T('CalendarItem',[id()])])],
      {IncludesLastItemInRange:'true',TotalItemsInView:'1'})),
    GetItem:response('GetItem',M('Items',[T('CalendarItem',[
      id(),T('Subject',subject),T('Start',start),T('End',end),T('CalendarItemType','Single'),
      T('IsAllDayEvent','false'),T('IsCancelled','false')
    ])])),
    ResolveNames:response('ResolveNames',M('ResolutionSet',[
      T('Resolution',[T('Mailbox',mailbox(guest))])
    ],{IncludesLastItemInRange:'true'})),
    GetRoomLists:envelope('GetRoomLists',[ok(),M('RoomLists',[T('Address',mailbox(list))])],success),
    GetRooms:envelope('GetRooms',[ok(),M('Rooms',[T('Room',[T('Id',mailbox(room))])])],success),
    GetUserAvailability:envelope('GetUserAvailability',[M('FreeBusyResponseArray',[busy(),busy()])])
  };
}

const noEffects={fetch:0,credentials:0,parser:0,parse:0,soap:0,journalReads:0,
  journalWrites:0,cacheWrites:0,bindingChanges:0};

function setup(version){
  const effects={...noEffects},requests=[],cache=[];
  class ExtensionError extends Error{}
  const window={AbortController,TextDecoder,TextEncoder,
    DOMParser:class{
      constructor(){effects.parser++;}
      parseFromString(token,type){
        effects.parse++;
        assert.equal(type,'application/xml');
        assert.ok(Object.hasOwn(replies,token),`Нет DOM ответа для ${token}`);
        return replies[token];
      }
    },
    fetch:async(_url,{headers,body})=>{
      effects.fetch++;
      const action=headers.SOAPAction;
      requests.push({action,body});
      assert.ok(action.startsWith(`"${E.m}/`)&&action.endsWith('"'));
      const token=action.slice(E.m.length+2,-1);
      let done=false;
      return {ok:true,headers:{get:()=>null},body:{getReader:()=>({read:async()=>{
        if(done)return {done:true};
        done=true;
        return {done:false,value:new TextEncoder().encode(token)};
      }})}};
    }
  };
  const ctx=vm.createContext({
    Date:class extends Date{static now(){return now;}},
    ChromeUtils:{importESModule:()=>({
      ExtensionCommon:{ExtensionAPI:class{},EventManager:class{api(){}}},
      ExtensionUtils:{ExtensionError},setTimeout,clearTimeout,
      cal:{dtz:{defaultTimezone:{tzid:'UTC'}},createDateTime:()=>({})},
      CalEvent:class{setProperty(){} makeImmutable(){}}
    })},
    Services:{appinfo:{version},vc:{compare:(a,b)=>a.localeCompare(b,'en',{numeric:true})},
      wm:{getMostRecentWindow:()=>window},io:{offline:false},console:{logStringMessage(){}}},
    PathUtils:{join:(...parts)=>parts.join('/')},
    IOUtils:{exists:async()=>false,write:async(file,bytes)=>{
      if(file.endsWith('.sendlog'))effects.journalWrites++;
      else{
        effects.cacheWrites++;
        cache.push(JSON.parse(new TextDecoder().decode(bytes)));
      }
    }}
  });
  for(const [source,options] of scripts)vm.runInContext(source,ctx,options);
  const {Ews:E,OccurrenceController,MeetingWire,ewsReader:Api}=ctx;
  const replies=documents(E);
  const watch=target=>new Proxy(target,{
    set(obj,key,value){effects.bindingChanges++;return Reflect.set(obj,key,value);},
    deleteProperty(obj,key){effects.bindingChanges++;return Reflect.deleteProperty(obj,key);},
    defineProperty(obj,key,desc){effects.bindingChanges++;return Reflect.defineProperty(obj,key,desc);}
  });
  const day=86400000,edge=Math.floor(now/day)*day;
  const cursor={folder,start:edge-30*day,end:edge+366*day,syncState:'saved-cursor=='};
  const sync=watch({...cursor});
  const b=watch({key:'binding',hash:'a'.repeat(64),email:owner,url:'https://ews.example.invalid/EWS/Exchange.asmx',
    auth:'system',ready:true,gen:1,rows:watch([]),last:1,folder,sync,
    c:watch({mItems:new Map(),getProperty:()=>null,startBatch(){},endBatch(){},observers:{notify(){}}})});
  const api=Object.assign(new Api(),{E,closed:false,initPromise:Promise.resolve(),
    bindings:new Map([[b.key,b]]),cacheQueues:new Map(),cacheDir:'cache'});
  const transport=api.call.bind(api),readJournal=api.readJournal.bind(api);
  api.call=(...args)=>{effects.soap++;return transport(...args);};
  api.readJournal=(...args)=>{effects.journalReads++;return readJournal(...args);};
  api.meet=new OccurrenceController({
    binding:key=>api.bindings.get(key),forAccount:key=>key==='account'?b:null,
    offline:()=>false,ownerStillMatches:()=>true,uuid:()=> 'preview-token',
    hash:value=>createHash('sha256').update(value).digest('hex'),
    credentials:async()=>{effects.credentials++;return null;},parser:()=>new window.DOMParser(),
    call:(...args)=>api.call(...args),readJournal:binding=>api.readJournal(binding),
    saveJournal:(...args)=>api.saveJournal(...args)
  });
  const reader=api.getAPI({}).ewsReader;
  return {api,b,reader,effects,requests,cache,ExtensionError,E,MeetingWire,
    call:op=>transport(b,null,op,op==='SyncFolderItems'?MeetingWire.syncRequest(folder,cursor.syncState):''),
    actions:()=>requests.map(r=>r.action),action:op=>`"${E.m}/${op}"`,
    assertUntouched(){
      assert.deepEqual(effects,noEffects);
      assert.equal(api.bindings.size,1);
      assert.strictEqual(api.bindings.get(b.key),b);
      assert.equal(b.folder,folder);
      assert.strictEqual(b.sync,sync);
      assert.deepEqual(b.sync,cursor);
    }
  };
}

// Негативный контроль: если writeRestricted() всегда возвращает false, падает
// assert.rejects с проверкой ExtensionError/read-only для каждого из 10 маршрутов API
// и assert.rejects с проверкой Fault/Unavailable для каждой запрещённой операции
// транспорта TB163 (включая неизвестную). Падает и сравнение SOAPAction при чтении
// календаря: в последовательности появляется SyncFolderItems. TB140 остаётся зелёным.
const paths=[
  ['previewCreate','meetCreate',s=>[s.b.key,draft]],
  ['previewPlanned','plannedCreate',s=>[s.b.key,draft,{spec,optionalConflicts:[]}]],
  ['previewPersonal','personalCreate',s=>[s.b.key,personal]],
  ['previewReply','meetReply',s=>[s.b.key,{kind:'calendar',id:item},'accept']],
  ['orgPreview','orgPreview',s=>[s.b.key,item,'stamp','change',draft]],
  ['orgProposalPreview','orgProposalPreview',s=>[s.b.key,'<proposal@example.invalid>']],
  ['proposalMail','meetProposalMail',()=>['account','<proposal@example.invalid>']],
  ['occPreview','occPreview',s=>[s.b.key,item,{date:start.slice(0,10),change:{start,end},audience:'SendToNone'}]],
  ['occCancelPreview','occCancelPreview',s=>[s.b.key,item,{date:start.slice(0,10),audience:'SendToNone'}]],
  ['confirm','meetConfirm',s=>{
    // Действительный токен, чтобы отказ не мог быть следствием просроченного предпросмотра.
    const {token}=s.api.meet.remember({key:s.b.key,binding:s.b,bindingGen:s.b.gen,
      kind:'personal',draft:s.MeetingWire.personalDraft(personal)},{});
    return [token];
  }]
];
for(const [method,name,args] of paths){
  test(`TB163 API: ${name} → ${method} отклоняется без побочных эффектов`,async()=>{
    const s=setup('163.0'),params=args(s),previews=[...s.api.meet.previews];
    await assert.rejects(s.reader[name](...params),error=>error instanceof s.ExtensionError&&
      /^В Thunderbird 163 запись в Exchange отключена:/.test(error.message));
    s.assertUntouched();
    assert.deepEqual([...s.api.meet.previews],previews);
  });
}

for(const op of reads){
  test(`TB163 транспорт: ${op} разрешён`,async()=>{
    const s=setup('163.0');
    assert.equal(await s.call(op),op);
    assert.deepEqual(s.actions(),[s.action(op)]);
  });
}
for(const op of [...denied,'UnknownOperation']){
  test(`TB163 транспорт: ${op} запрещён без побочных эффектов`,async()=>{
    const s=setup('163.0');
    await assert.rejects(s.call(op),error=>error instanceof s.E.Fault&&error.code==='Unavailable');
    s.assertUntouched();
  });
}
for(const op of denied){
  test(`TB140.15.0 транспорт: ${op} не блокируется`,async()=>{
    const s=setup('140.15.0');
    assert.equal(await s.call(op),op);
    assert.deepEqual(s.actions(),[s.action(op)]);
  });
}

test('TB163: календарь публикуется после полного чтения, даже если был курсор',async()=>{
  const s=setup('163.0');
  assert.equal(await s.reader.refresh(s.b.key),1);
  assert.deepEqual(s.actions(),['GetFolder','FindItem','GetItem'].map(s.action));
  assert.match(s.requests[1].body,/<m:CalendarView /);
  assert.match(s.requests[2].body,/<t:ItemId Id="item-id"\/>/);
  assert.equal(s.b.coverage.complete,true);
  assert.equal(s.b.c.mItems.get('ews:'+item).title,subject);
  assert.equal(s.b.sync,undefined);
  assert.equal(s.effects.cacheWrites,1);
  assert.equal(s.cache[0].rows[0].id,item);
});

test('TB163: directorySearch ищет в GAL',async()=>{
  const s=setup('163.0');
  const result=await s.reader.directorySearch(s.b.key,'guest','directory');
  assert.deepEqual(s.actions(),['GetFolder','GetFolder','ResolveNames'].map(s.action));
  assert.match(s.requests[2].body,/SearchScope="ActiveDirectory"/);
  assert.equal(result.source,'directory');
  assert.equal(result.complete,true);
  assert.deepEqual(Array.from(result.items,x=>x.email),[guest]);
});

test('TB163: roomLists разрешает последующий roomSearch',async()=>{
  const s=setup('163.0');
  const lists=await s.reader.roomLists(s.b.key);
  assert.deepEqual(Array.from(lists.items,x=>x.email),[list]);
  const rooms=await s.reader.roomSearch(s.b.key,list);
  assert.deepEqual(s.actions(),['GetFolder','GetFolder','GetRoomLists','GetFolder','GetFolder','GetRooms'].map(s.action));
  assert.ok(s.requests[5].body.includes(`<t:EmailAddress>${list}</t:EmailAddress>`));
  assert.deepEqual(Array.from(rooms.items,x=>x.email),[room]);
});

test('TB163: availability возвращает занятость и свободный интервал',async()=>{
  const s=setup('163.0');
  const result=await s.reader.availability(s.b.key,spec);
  assert.deepEqual(s.actions(),['GetFolder','GetFolder','GetUserAvailability'].map(s.action));
  assert.match(s.requests[2].body,/<t:RequestedView>MergedOnly<\/t:RequestedView>/);
  assert.deepEqual(Array.from(result.rows,x=>[x.email,x.slots]),[[owner,'00'],[guest,'00']]);
  assert.deepEqual(Array.from(result.choices,x=>[x.start,x.end]),[[start,end]]);
});
