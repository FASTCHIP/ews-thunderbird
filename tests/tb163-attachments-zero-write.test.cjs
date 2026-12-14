'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');

const script=name=>{
  const filename='xpi/'+name+'.js';
  return new vm.Script(readFileSync(filename,'utf8'),{filename});
};
const backend=['zones','core','recurrence','meeting-wire','planner-wire','roster-wire',
  'organizer-wire','meeting-controller','organizer-controller','occurrence-controller','api'].map(script);
const page=['planner-ui','meetings'].map(script);
const markup=readFileSync('xpi/meetings.html','utf8');
const warning='В Thunderbird 163 запись в Exchange отключена: при сетевом сбое клиент может повторить запрос. Календарь, адресная книга и планирование доступны. Для отправки используйте стабильный Thunderbird.';
const denied=['CreateItem','UpdateItem','DeleteItem','SendItem','SyncFolderItems','GetUserOofSettings'];
const owner='owner@example.invalid',guest='guest@example.invalid';
const group='rooms@example.invalid',room='room@example.invalid';
const endpoint='https://ews.example.invalid/EWS/Exchange.asmx';
const key='calendar-binding',folder='calendar-id',item='item-id',attachmentId='attachment-id';
const subject='Синтетическое событие',day='2030-01-15',from='09:00',until='09:30';
const start=day+'T09:00:00Z',end=day+'T09:30:00Z';
const now=Date.parse(day+'T06:00:00Z');
const download={name:'из-календаря.txt',type:'text/plain',size:2,base64:'eHk='};
const files=[{name:'повестка.txt',type:'text/plain',size:1,base64:'eA=='},
  {name:'приложение.bin',type:'application/octet-stream',size:2,base64:'eHk='}];
const attachments=files.map(({name,type,base64})=>({name,contentType:type,base64}));
const clone=structuredClone;
class ExtensionError extends Error{}

function dom(){
  const nodes=new Map();
  const desc=e=>e.children.flatMap(n=>[n,...desc(n)]);
  function element(tag,attrs=new Map()){
    const listeners=new Map();
    const e={tag,value:attrs.get('value')??'',textContent:'',dataset:{},children:[],
      append(...nodes){for(const node of nodes){node.remove();node.parentElement=this;this.children.push(node);}},
      remove(){if(this.parentElement){const siblings=this.parentElement.children;siblings.splice(siblings.indexOf(this),1);this.parentElement=null;}},
      replaceChildren(...nodes){for(const node of [...this.children])node.remove();this.append(...nodes);},
      getAttribute:name=>attrs.get(name)??null,setAttribute:(name,value)=>attrs.set(name,String(value)),
      removeAttribute:name=>attrs.delete(name),addEventListener:(name,fn)=>listeners.set(name,fn),
      click(){if(!this.disabled)return (this.onclick??listeners.get('click'))?.();},
      classList:{toggle(){}},scrollIntoView(){},
      querySelector(selector){return this.querySelectorAll(selector)[0]??null;},
      querySelectorAll(selector){
        const match={button:n=>n.tag==='button','button[data-index]':n=>n.tag==='button'&&Object.hasOwn(n.dataset,'index'),
          '[data-slot]':n=>Object.hasOwn(n.dataset,'slot')}[selector];
        assert.ok(match,selector);return desc(this).filter(match);
      }
    };
    for(const name of ['hidden','disabled','checked','open'])Object.defineProperty(e,name,{
      get:()=>attrs.has(name),set:on=>on?attrs.set(name,''):attrs.delete(name)
    });
    return e;
  }
  const root=element('document'),stack=[root];
  for(const [,close,tag,raw] of markup.matchAll(/<(\/?)([\w-]+)\b([^<>]*)>/g)){
    if(close){assert.equal(stack.pop().tag,tag);continue;}
    const attrs=new Map(Array.from(raw.matchAll(/([\w-]+)(?:="([^"]*)")?/g),([,name,value])=>[name,value??'']));
    const node=element(tag,attrs);
    if(attrs.has('id'))nodes.set(attrs.get('id'),node);
    stack.at(-1).append(node);
    if(!['input','meta','link','br'].includes(tag))stack.push(node);
  }
  const $=id=>nodes.get(id)??null;
  return {$,document:{getElementById:$,createElement:element,querySelectorAll(selector){
    if(selector==='button')return root.querySelectorAll(selector);
    assert.equal(selector,'#controls input,#controls select,#controls textarea');
    return desc($('controls')).filter(n=>['input','select','textarea'].includes(n.tag));
  }}};
}

// Токены fetch заменяют только XML-байты: EWS-парсеры получают синтетические DOM-деревья.
function documents({soap,m,t}){
  const node=(namespaceURI,localName,v=[],attrs={})=>({namespaceURI,localName,
    textContent:typeof v==='string'?v:'',children:Array.isArray(v)?v:[],
    getAttribute:name=>attrs[name]??null,getAttributeNS:()=>null});
  const M=(...args)=>node(m,...args),T=(...args)=>node(t,...args);
  const success={ResponseClass:'Success'},ok=()=>M('ResponseCode','NoError');
  const envelope=(op,children,attrs)=>({documentElement:node(soap,'Envelope',[
    node(soap,'Body',[M(op+'Response',children,attrs)])
  ])});
  const response=(op,payload)=>envelope(op,[M('ResponseMessages',[M(op+'ResponseMessage',[ok(),payload],success)])]);
  const id=()=>T('ItemId',[],{Id:item,ChangeKey:'ck'});
  const mailbox=email=>[T('EmailAddress',email),T('RoutingType','SMTP')];
  const file=(...extra)=>T('FileAttachment',[
    T('AttachmentId',[],{Id:attachmentId}),T('Name',download.name),
    T('ContentType',download.type),T('Size',String(download.size)),...extra
  ]);
  const free=()=>M('FreeBusyResponse',[M('ResponseMessage',[ok()],success),M('FreeBusyView',[
    T('FreeBusyViewType','MergedOnly'),T('MergedFreeBusy','0'.repeat(96))
  ])]);
  return {
    GetFolder:response('GetFolder',M('Folders',[T('CalendarFolder',[T('FolderId',[],{Id:folder})])])),
    FindItem:response('FindItem',M('RootFolder',[T('Items',[T('CalendarItem',[id()])])],
      {IncludesLastItemInRange:'true',TotalItemsInView:'1'})),
    GetItem:response('GetItem',M('Items',[T('CalendarItem',[
      id(),T('ParentFolderId',[],{Id:folder}),T('Subject',subject),T('Start',start),T('End',end),
      T('CalendarItemType','Single'),T('IsAllDayEvent','false'),T('IsCancelled','false'),
      T('HasAttachments','true'),T('Attachments',[file()])
    ])])),
    GetAttachment:response('GetAttachment',M('Attachments',[file(T('Content',download.base64))])),
    ResolveNames:response('ResolveNames',M('ResolutionSet',[
      T('Resolution',[T('Mailbox',mailbox(guest))])
    ],{IncludesLastItemInRange:'true'})),
    GetRoomLists:envelope('GetRoomLists',[ok(),M('RoomLists',[T('Address',mailbox(group))])],success),
    GetRooms:envelope('GetRooms',[ok(),M('Rooms',[T('Room',[T('Id',mailbox(room))])])],success),
    GetUserAvailability:envelope('GetUserAvailability',[M('FreeBusyResponseArray',[free(),free()])])
  };
}

async function setup(){
  const soap=[],fetches=[],controller=[],uiCalls=[],localWrites=[];
  const window={AbortController,TextDecoder,TextEncoder,
    DOMParser:class{parseFromString(op,type){
      assert.equal(type,'application/xml');assert.ok(Object.hasOwn(replies,op),op);return replies[op];
    }},
    fetch:async(url,{headers})=>{
      const action=headers.SOAPAction;
      fetches.push(action);
      assert.equal(url,endpoint);
      const op=action.slice(E.m.length+2,-1);
      assert.equal(action,`"${E.m}/${op}"`);
      assert.ok(Object.hasOwn(replies,op),op);
      let sent=false;
      return {ok:true,headers:{get:()=>null},body:{getReader:()=>({read:async()=>{
        if(sent)return {done:true};sent=true;return {done:false,value:new TextEncoder().encode(op)};
      }})}};
    }
  };
  const clock=class extends Date{static now(){return now;}};
  const ctx=vm.createContext({Date:clock,ChromeUtils:{importESModule:()=>({
    ExtensionCommon:{ExtensionAPI:class{},EventManager:class{api(){}}},
    ExtensionUtils:{ExtensionError},setTimeout,clearTimeout,
    cal:{dtz:{defaultTimezone:{tzid:'UTC'}},createDateTime:()=>({})},
    CalEvent:class{setProperty(){} makeImmutable(){}}
  })},Services:{appinfo:{version:'163.0'},vc:{compare:(a,b)=>a.localeCompare(b,'en',{numeric:true})},
    wm:{getMostRecentWindow:()=>window},io:{offline:false},console:{logStringMessage(){}}},
  PathUtils:{join:(...parts)=>parts.join('/')},
  IOUtils:{exists:async()=>false,write:async file=>{localWrites.push(file);}}});
  for(const s of backend)s.runInContext(ctx);
  const {Ews:E,OccurrenceController,ewsReader:API}=ctx,replies=documents(E);
  const msPerDay=86400000,edge=Math.floor(now/msPerDay)*msPerDay;
  const sync={folder,start:edge-30*msPerDay,end:edge+366*msPerDay,syncState:'saved-cursor=='};
  const binding={key,email:owner,url:endpoint,auth:'system',ready:true,gen:1,hash:'a'.repeat(64),
    rows:[],last:1,folder,sync,c:{mItems:new Map(),getProperty:()=>null,startBatch(){},endBatch(){},observers:{notify(){}}}};
  const api=Object.assign(new API(),{E,cfg:{endpoint,domains:['example.invalid'],auth:'system'},
    closed:false,initPromise:Promise.resolve(),bindings:new Map([[key,binding]]),
    cacheDir:'synthetic-cache',cacheQueues:new Map()});
  const call=api.call.bind(api);
  // Запись ДО штатного allowlist: отказ внутри транспорта не скрывает вызов из журнала.
  api.call=(b,auth,op,body)=>{soap.push(op);return call(b,auth,op,body);};
  api.meet=new OccurrenceController({binding:k=>api.bindings.get(k),offline:()=>false,
    ownerStillMatches:()=>true,credentials:async()=>null,parser:()=>new window.DOMParser(),
    call:(...args)=>api.call(...args)});
  for(const method of ['previewCreate','previewPersonal','previewPlanned','confirm']){
    const original=api.meet[method].bind(api.meet);
    api.meet[method]=(...args)=>{controller.push(method);return original(...args);};
  }
  const reader=api.getAPI({}).ewsReader,{$,document}=dom();
  const browser={ewsReader:new Proxy(reader,{get(target,name){
    const method=target[name];
    if(typeof method!=='function')return method;
    return (...args)=>{uiCalls.push(name);return method(...args);};
  }})};
  class FileReader{
    readAsDataURL(file){this.result=`data:${file.type};base64,${file.base64}`;queueMicrotask(()=>this.onload());}
  }
  const ui=vm.createContext({Date:clock,document,browser,FileReader,location:{hash:''},
    RosterUI:{bind(){}},OrganizerUI:{bind(){},reset(){},isAction:()=>false}});
  for(const s of page)s.runInContext(ui);
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(uiCalls,['inspect']);
  assert.equal($('owner').value,key);
  assert.deepEqual(soap,[]);
  return {$,ui,reader,uiCalls,controller,soap,fetches,localWrites,api,binding,
    action:op=>`"${E.m}/${op}"`};
}

function assertWarning($,button){
  assert.equal($('writeWarning').hidden,false);
  assert.equal($('writeWarning').textContent,warning);
  assert.equal($('controls').hidden,false);
  assert.equal($(button).disabled,true);
  assert.equal($(button).getAttribute('aria-disabled'),'true');
}

for(const [title,method,personal,planned] of [
  ['новая встреча','meetCreate',false,false],
  ['личное событие','personalCreate',true,false],
  ['плановая встреча с guard','plannedCreate',false,true]
])test(`TB163: ${title} — вложения остаются, попытки предпросмотра не доходят до транспорта`,async()=>{
  const h=await setup(),{$,reader}=h;
  const prefix=personal?'p':'out',form=personal?'personalForm':'newForm';
  const button=personal?'pPreview':'previewCreate';
  if(personal)await $('tabPersonal').click();
  assert.equal($(form).hidden,false);
  assertWarning($,button);
  const field=name=>$(personal?'p'+name:name[0].toLowerCase()+name.slice(1));
  field('Subject').value=subject;
  field('Start').value=day+'T'+from;field('End').value=day+'T'+until;
  if(!personal)$('required').value=guest;
  const pick=$(prefix+'AttachPick'),list=$(prefix+'AttachList');
  assert.equal(pick.getAttribute('type'),'file');assert.equal(pick.disabled,false);
  pick.files=files;
  await pick.onchange();
  const guard=()=>clone(vm.runInContext('PlannerUI.guard()',h.ui));
  const toISO=time=>new Date(day+'T'+time).toISOString();
  const spec={start:toISO(from),end:toISO(until),duration:30,required:[guest],
    optional:[],resources:[],rooms:[],includeOptional:false};
  if(planned){
    $('planDate').value=day;$('planFrom').value=from;$('planUntil').value=until;
    $('planDuration').value='30';$('includeOptional').checked=false;
    await $('planCheck').click();
    assert.equal($('planChoices').children.length,1,$('status').textContent);
    await $('planChoices').children[0].click();
    assert.equal($('planSelection').hidden,false);
    assert.deepEqual(guard(),{spec,optionalConflicts:[]});
  }else assert.equal(guard(),null);

  const selected=()=>clone(vm.runInContext(
    `(()=>{const draft={};${personal?'personalAttachments':'meetingAttachments'}.addTo(draft);return draft.attachments;})()`,h.ui));
  const expected=planned?['GetFolder','GetFolder','GetUserAvailability']:[];
  const beforeCalls=[...h.uiCalls],beforeStatus=$('status').textContent;
  const assertNoWrites=ops=>{
    assert.deepEqual(h.soap.filter(op=>denied.includes(op)),[],'Запрещённые вызовы до allowlist');
    assert.deepEqual(h.fetches.filter(action=>denied.map(h.action).includes(action)),[]);
    assert.deepEqual(h.soap,ops);
    assert.deepEqual(h.fetches,ops.map(h.action));
    assert.deepEqual(h.controller,[]);
    assert.equal(h.api.meet.previews.size,0);
  };
  const assertFiles=()=>{
    assert.deepEqual(selected(),attachments);
    assert.deepEqual(list.children.map(row=>row.children[0].textContent),files.map(f=>f.name));
    assert.equal($(prefix+'AttachStatus').textContent,'Выбрано файлов: 2.');
  };
  assertFiles();
  for(let attempt=0;attempt<2;attempt++){
    assertWarning($,button);
    let prevented=false;
    // Прямой submit проверяет обработчик независимо от disabled на кнопке.
    await $(form).onsubmit({preventDefault(){prevented=true;}});
    assert.equal(prevented,true);
    assert.deepEqual(h.uiCalls,beforeCalls,'Форма не должна обращаться к API предпросмотра');
    assert.equal($('status').textContent,beforeStatus);
    assert.equal($('review').hidden,true);
    assertNoWrites(expected);
    assertFiles();

    // Отдельно проверяем границу API с файлами из черновика: UI её не вызывает.
    const draft={subject,start:toISO(from),end:toISO(until),body:'',location:'',attachments:selected(),
      ...(personal?{allDay:false}:{required:[guest],optional:[],resources:[]})};
    const args=planned?[key,draft,guard()]:[key,draft];
    await assert.rejects(reader[method](...args),error=>{
      assert.ok(error instanceof ExtensionError);
      assert.equal(error.message,warning);
      return true;
    });
    assertNoWrites(expected);
    assert.deepEqual(h.localWrites,[]);
    assertFiles();
    if(planned)assert.deepEqual(guard(),{spec,optionalConflicts:[]});
  }

  if(planned){
    // Не сбрасываем журналы: читаем в том же TB163 после обоих отказов.
    assert.equal(await reader.refresh(key),1);
    assert.equal(h.binding.c.mItems.get('ews:'+item).title,subject);
    assert.equal(h.binding.sync,undefined);
    assert.deepEqual(clone(await reader.meetAttachment(key,item,attachmentId)),download);
    assert.deepEqual(Array.from((await reader.directorySearch(key,'guest','directory')).items,x=>x.email),[guest]);
    assert.deepEqual(Array.from((await reader.roomLists(key)).items,x=>x.email),[group]);
    assert.deepEqual(Array.from((await reader.roomSearch(key,group)).items,x=>x.email),[room]);
    const availability=await reader.availability(key,spec);
    assert.deepEqual(Array.from(availability.rows,x=>[x.email,x.slots]),[[owner,'00'],[guest,'00']]);
    const reads=[...expected,'GetFolder','FindItem','GetItem','GetItem','GetFolder','GetFolder','GetAttachment',
      'GetFolder','GetFolder','ResolveNames','GetFolder','GetFolder','GetRoomLists',
      'GetFolder','GetFolder','GetRooms','GetFolder','GetFolder','GetUserAvailability'];
    assert.deepEqual(h.fetches,reads.map(h.action));
    assertFiles();
    // Сохранённый курсор сейчас вызывает SyncFolderItems до allowlist. Успешный fallback
    // на FindItem/GetItem не должен скрывать этот вызов в более строгой проверке журнала.
    assertNoWrites(reads);
  }
});
