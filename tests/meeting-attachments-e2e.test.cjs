'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');

const script=name=>{
  const filename='xpi/'+name+'.js';
  return new vm.Script(readFileSync(filename,'utf8'),{filename});
};
const backend=['zones','core','meeting-wire','meeting-controller','api'].map(script);
const page=script('meetings');
const stable='140.15.0', beta='163.0';
const endpoint='https://ews.example.invalid/EWS/Exchange.asmx';
const owner='owner@example.invalid', guest='guest@example.invalid', key='mailbox';
const folder='calendar-id', item='created-item';
const subject='План & этапы', body='<повестка>', location='Комната';
const start='2030-07-15T09:00:00.000Z', end='2030-07-15T10:00:00.000Z';
const plain={subject,body,location,start,end,required:[guest],optional:[],resources:[],
  busy:'Busy',sensitivity:'Normal',categories:[]};
const attachments=[
  {name:'z-отчёт <&".txt',contentType:'text/plain',base64:'aGk='},
  {name:'a.bin',contentType:'application/octet-stream',base64:'/wAJCg=='}
];
const files=[
  {name:'z-отчёт <&".txt',type:'text/plain',bytes:Buffer.from('hi')},
  {name:'a.bin',type:'',bytes:Buffer.from([255,0,9,10])}
].map(file=>({...file,size:file.bytes.length}));
const summary={count:2,names:['z-отчёт <&".txt','a.bin'],bytes:6};
const withFiles={...plain,attachments};
const hash=value=>createHash('sha256').update(value).digest('hex');
const legacyDraft={subject,start,end,location,body,required:[guest],optional:[]};
const signature=extra=>hash(JSON.stringify(['new',key,{...legacyDraft,...extra}]));
const block='<t:Attachments>'+
  '<t:FileAttachment><t:Name>z-отчёт &lt;&amp;&quot;.txt</t:Name><t:ContentType>text/plain</t:ContentType><t:Content>aGk=</t:Content></t:FileAttachment>'+
  '<t:FileAttachment><t:Name>a.bin</t:Name><t:ContentType>application/octet-stream</t:ContentType><t:Content>/wAJCg==</t:Content></t:FileAttachment>'+
  '</t:Attachments>';

// Контрольная строка прежнего CreateItem: не строится средствами продукта.
const legacyXml='<?xml version="1.0" encoding="utf-8"?>'+
  '<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" xmlns:m="http://schemas.microsoft.com/exchange/services/2006/messages" xmlns:t="http://schemas.microsoft.com/exchange/services/2006/types">'+
  '<s:Header><t:RequestServerVersion Version="Exchange2010_SP2"/><t:TimeZoneContext><t:TimeZoneDefinition Id="UTC"/></t:TimeZoneContext></s:Header><s:Body>'+
  '<m:CreateItem SendMeetingInvitations="SendToAllAndSaveCopy"><m:SavedItemFolderId><t:FolderId Id="calendar-id"/></m:SavedItemFolderId><m:Items><t:CalendarItem>'+
  '<t:Subject>План &amp; этапы</t:Subject><t:Body BodyType="Text">&lt;повестка&gt;</t:Body>'+
  '<t:ExtendedProperty><t:ExtendedFieldURI PropertySetId="93563771-67ae-4a2d-b1ef-9930fa28c864" PropertyName="EwsTbMeetingSubmission" PropertyType="String"/>'+
  `<t:Value>${signature()}</t:Value></t:ExtendedProperty><t:Start>${start}</t:Start><t:End>${end}</t:End>`+
  '<t:IsAllDayEvent>false</t:IsAllDayEvent><t:LegacyFreeBusyStatus>Busy</t:LegacyFreeBusyStatus><t:Location>Комната</t:Location>'+
  '<t:RequiredAttendees><t:Attendee><t:Mailbox><t:EmailAddress>guest@example.invalid</t:EmailAddress></t:Mailbox></t:Attendee></t:RequiredAttendees>'+
  '<t:Sensitivity>Normal</t:Sensitivity><t:StartTimeZone Id="UTC"/><t:EndTimeZone Id="UTC"/></t:CalendarItem></m:Items></m:CreateItem></s:Body></s:Envelope>';
const attachedXml=legacyXml.replace('</t:Body><t:ExtendedProperty>',`</t:Body>${block}<t:ExtendedProperty>`)
  .replace(signature(),signature({attachments}));
const accepted={accepted:true,verified:true,duplicate:false};
const folderReads=['GetFolder','GetFolder'];
const sendOps=[...folderReads,'CreateItem','GetItem'];

// Только границы Gecko: fetch и DOMParser возвращают синтетические ответы.
function documents({soap,m,t}){
  const node=(namespaceURI,localName,v=[],attrs={})=>({namespaceURI,localName,
    textContent:typeof v==='string'?v:'',children:Array.isArray(v)?v:[],getAttribute:k=>attrs[k]??null});
  const M=(...args)=>node(m,...args), T=(...args)=>node(t,...args);
  const response=(op,payload)=>({documentElement:node(soap,'Envelope',[node(soap,'Body',[
    M(op+'Response',[M('ResponseMessages',[
      M(op+'ResponseMessage',[M('ResponseCode','NoError'),payload],{ResponseClass:'Success'})
    ])])
  ])])});
  const calendar=id=>response('GetFolder',M('Folders',[T('CalendarFolder',[T('FolderId',[],{Id:id})])]));
  const itemId=()=>T('ItemId',[],{Id:item,ChangeKey:'ck'});
  const mailbox=address=>T('Mailbox',[T('EmailAddress',address)]);
  return {
    GetFolder:calendar(folder), OtherFolder:calendar('other-calendar-id'),
    CreateItem:response('CreateItem',M('Items',[T('CalendarItem',[itemId()])])),
    GetItem:response('GetItem',M('Items',[T('CalendarItem',[
      itemId(),T('ParentFolderId',[],{Id:folder}),T('Subject',subject),T('Start',start),T('End',end),
      T('IsMeeting','true'),T('Organizer',[mailbox(owner)]),
      T('RequiredAttendees',[T('Attendee',[mailbox(guest)])])
    ])]))
  };
}

function setup(version=stable){
  const requests=[], journal=new Map(), journalWrites=[], tokens=[], refreshes=[];
  const settings={wrongFolder:false};
  class ExtensionError extends Error{}
  const window={AbortController,TextEncoder,TextDecoder,DOMParser:class{
    parseFromString(token,type){
      assert.equal(type,'application/xml');
      assert.ok(Object.hasOwn(replies,token),`Нет ответа для ${token}`);
      return replies[token];
    }
  },async fetch(url,{headers,body}){
    requests.push({url,action:headers.SOAPAction,body});
    assert.equal(url,endpoint);
    const op=['GetFolder','CreateItem','GetItem'].find(op=>headers.SOAPAction===action(op));
    assert.ok(op,headers.SOAPAction);
    const token=settings.wrongFolder&&op==='GetFolder'&&body.includes(`<t:EmailAddress>${owner}</t:EmailAddress>`)
      ?'OtherFolder':op;
    let done=false;
    return {ok:true,headers:{get:()=>null},body:{getReader:()=>({async read(){
      if(done)return {done:true};
      done=true;
      return {done:false,value:new TextEncoder().encode(token)};
    }})}};
  }};
  const ctx=vm.createContext({ChromeUtils:{importESModule:()=>({setTimeout,clearTimeout,
    ExtensionCommon:{ExtensionAPI:class{},EventManager:class{api(){}}},ExtensionUtils:{ExtensionError}
  })},Services:{appinfo:{version},vc:{compare:(a,b)=>a.localeCompare(b,'en',{numeric:true})},
    wm:{getMostRecentWindow:()=>window},console:{logStringMessage(){}}},
  PathUtils:{join:(...parts)=>parts.join('/')},IOUtils:{
    exists:async path=>journal.has(path),stat:async path=>({size:journal.get(path).length}),
    readJSON:async path=>JSON.parse(journal.get(path)),
    async write(path,bytes){
      assert.equal(path,`synthetic-cache/${hash(owner)}.sendlog`);
      const serialized=new TextDecoder().decode(bytes);
      journal.set(path,serialized);
      journalWrites.push(JSON.parse(serialized));
    }
  }});
  for(const source of backend)source.runInContext(ctx);
  const {Ews:E,MeetingWire:W,MeetingController,ewsReader:API}=ctx;
  const replies=documents(E), action=op=>`"${E.m}/${op}"`;
  const b={key,email:owner,url:endpoint,auth:'system',gen:1,ready:true,hash:hash(owner),rows:[],c:{getProperty:()=>null}};
  // Уже запущенный API, как в tb163-write-gate-contract: без профиля и аккаунтов.
  const api=Object.assign(new API(),{E,bindings:new Map([[key,b]]),closed:false,initPromise:Promise.resolve(),
    cfg:{endpoint,domains:['example.invalid'],auth:'system'},cacheDir:'synthetic-cache'});
  api.meet=new MeetingController({binding:k=>api.bindings.get(k),offline:()=>false,ownerStillMatches:()=>true,
    credentials:async()=>null,parser:()=>new window.DOMParser(),hash,
    uuid(){const token=`preview-${tokens.length+1}`;tokens.push(token);return token;},
    call:(...args)=>api.call(...args),readJournal:b=>api.readJournal(b),saveJournal:(...args)=>api.saveJournal(...args),
    refresh:k=>refreshes.push(k)
  });
  return {api,b,E,W,ExtensionError,settings,requests,action,journalWrites,tokens,refreshes,
    reader:api.getAPI({}).ewsReader,call:(op,xml)=>api.call(b,null,op,xml),
    creates:()=>requests.filter(r=>r.action===action('CreateItem')),
    assertOps:ops=>assert.deepEqual(requests.map(r=>r.action),ops.map(action)),
    previewKeys:()=>[...api.meet.previews.keys()]};
}

async function openForm(h){
  const elements=new Map(), calls=[];
  const element=tag=>({tag,value:'',textContent:'',hidden:false,disabled:false,dataset:{},children:[],
    append(...nodes){this.children.push(...nodes);}, replaceChildren(){this.children=[];},
    querySelector(tag){return this.children.find(n=>n.tag===tag);},
    querySelectorAll(tag){return this.children.filter(n=>n.tag===tag);},
    setAttribute(){},removeAttribute(){},addEventListener(name,fn){this['on'+name]=fn;},reset(){this.onreset?.();}
  });
  const $=id=>{
    if(!elements.has(id))elements.set(id,element(id));
    return elements.get(id);
  };
  const document={getElementById:$,createElement:element,querySelectorAll:()=>[]};
  $('outAttachments').append(element('button'),$('outAttachPick'),$('outAttachStatus'),$('outAttachList'));
  const reader=new Proxy(h.reader,{get(target,method){
    if(method!=='meetCreate'&&method!=='meetConfirm')return target[method];
    return async(...args)=>{
      const call={method,args:structuredClone(args)};
      calls.push(call);
      const result=await target[method](...args);
      call.result=structuredClone(result);
      return result;
    };
  }});
  page.runInContext(vm.createContext({document,browser:{ewsReader:reader},location:{hash:''},
    FileReader:class{readAsDataURL(file){
      this.result=`data:${file.type||'application/octet-stream'};base64,${file.bytes.toString('base64')}`;
      queueMicrotask(()=>this.onload());
    }},
    RosterUI:{bind(){}},OrganizerUI:{bind(){},reset(){},isAction:()=>false},
    PlannerUI:{bind(){},clearResults(){},resetOwner(){},wallState:()=>'',guard:()=>null,manual:()=>false,stale:()=>false}
  }));
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal($('status').textContent,'');
  assert.equal($('owner').value,key);
  const local=iso=>{
    const d=new Date(iso);
    return new Date(d.getTime()-d.getTimezoneOffset()*60000).toISOString().slice(0,16);
  };
  for(const [id,value] of Object.entries({subject,body,location,start:local(start),end:local(end),
    required:guest,busy:'Busy',sensitivity:'Normal'}))$(id).value=value;
  return {$,calls,
    async chooseFiles(){$('outAttachPick').files=files;await $('outAttachPick').onchange();},
    async submit(){
      let prevented=false;
      await $('newForm').onsubmit({preventDefault(){prevented=true;}});
      assert.equal(prevented,true);
    },
    confirm:()=>$('send').onclick()};
}

function assertPreview(h,ui,index){
  const {method,args,result}=ui.calls[index];
  assert.deepEqual({method,args},{method:'meetCreate',args:[key,withFiles]});
  assert.equal(ui.$('review').hidden,false,ui.$('status').textContent);
  assert.deepEqual(result.attachments,summary);
  assert.deepEqual(h.previewKeys(),[result.token]);
  assert.deepEqual(structuredClone(h.api.meet.previews.get(result.token).draft),{
    ...legacyDraft,busy:'Busy',sensitivity:'Normal',attachments
  });
  return result.token;
}

function assertCreate(h,xml){
  assert.deepEqual(h.creates(),[{url:endpoint,action:h.action('CreateItem'),body:xml}]);
}

test('форма → предпросмотр двух файлов → один CreateItem; тот же токен не отправляется повторно',async()=>{
  const h=setup(), ui=await openForm(h);
  await ui.chooseFiles();
  await ui.submit();
  const token=assertPreview(h,ui,0);
  h.assertOps(folderReads);
  assert.deepEqual(h.journalWrites,[]);

  await ui.confirm();
  assert.deepEqual(ui.calls.slice(1),[{method:'meetConfirm',args:[token],result:accepted}]);
  const ops=[...folderReads,...sendOps];
  h.assertOps(ops);
  assertCreate(h,attachedXml);
  const sig=signature({attachments});
  assert.deepEqual(h.journalWrites.map(v=>[Object.keys(v.entries),v.entries[sig].state,v.entries[sig].verified]),
    [[[sig],'pending',undefined],[[sig],'sent',false],[[sig],'sent',true]]);
  assert.deepEqual(h.refreshes,[key]);

  await assert.rejects(h.reader.meetConfirm(token),error=>{
    assert.ok(error instanceof h.ExtensionError);
    assert.equal(error.message,'Подтверждение уже использовано или истекло. Откройте предпросмотр заново.');
    return true;
  });
  h.assertOps(ops);
  assertCreate(h,attachedXml);
  assert.equal(h.journalWrites.length,3);
  assert.deepEqual(h.refreshes,[key]);
  assert.deepEqual(h.previewKeys(),[]);
});

test('транспорт TB163 блокирует CreateItem с вложениями до fetch, но читает; TB140.15.0 отправляет тот же XML',async()=>{
  const restricted=setup(beta), allowed=setup(stable);
  const {W}=restricted;
  const xml=W.create(folder,W.draft(withFiles,owner),signature({attachments}));
  assert.equal(xml,attachedXml);
  // Намеренно вызываем транспорт напрямую: отказ meetCreate не доказывает защиту api.call.
  await assert.rejects(restricted.call('CreateItem',xml),e=>e instanceof restricted.E.Fault&&e.code==='Unavailable');
  assert.deepEqual(restricted.requests,[]);
  for(const [op,request] of [['GetFolder',W.folderRequest('calendar',owner)],['GetItem',W.detailsRequest(item,'calendar')]]){
    assert.equal(await restricted.call(op,request),op);
    assert.deepEqual(restricted.requests.at(-1),{url:endpoint,action:restricted.action(op),body:request});
  }
  restricted.assertOps(['GetFolder','GetItem']);
  assert.equal(await allowed.call('CreateItem',xml),'CreateItem');
  allowed.assertOps(['CreateItem']);
  assertCreate(allowed,attachedXml);
});

test('явный [] и отсутствие attachments дают побайтно прежний CreateItem',async()=>{
  const omitted=setup(), ui=await openForm(omitted), empty=setup();
  await ui.submit();
  assert.deepEqual(ui.calls.map(({method,args})=>({method,args})),[{method:'meetCreate',args:[key,plain]}]);
  assert.equal(ui.calls[0].result.attachments,null);
  await ui.confirm();
  assert.deepEqual(ui.calls[1].result,accepted);
  const preview=await empty.reader.meetCreate(key,{...plain,attachments:[]});
  assert.equal(preview.attachments,null);
  assert.deepEqual(structuredClone(await empty.reader.meetConfirm(preview.token)),accepted);
  for(const h of [omitted,empty]){
    h.assertOps([...folderReads,...sendOps]);
    assert.deepEqual(h.creates().map(r=>Buffer.from(r.body,'utf8')),[Buffer.from(legacyXml,'utf8')]);
  }
  // Тот же черновик с файлами не вырождается в XML без вложений.
  const populated=setup();
  const withPreview=await populated.reader.meetCreate(key,withFiles);
  assert.deepEqual(structuredClone(withPreview.attachments),summary);
  assert.deepEqual(structuredClone(await populated.reader.meetConfirm(withPreview.token)),accepted);
  assertCreate(populated,attachedXml);
});

test('отказ проверки папки при предпросмотре не оставляет токена; повтор с той же формой успешен',async()=>{
  const h=setup(), ui=await openForm(h);
  h.settings.wrongFolder=true;
  await ui.chooseFiles();
  await ui.submit();
  assert.deepEqual(ui.calls,[{method:'meetCreate',args:[key,withFiles]}]);
  assert.equal(ui.$('status').textContent,'Авторизация принадлежит другому ящику. Отправка запрещена.');
  assert.equal(ui.$('review').hidden,true);
  assert.deepEqual(h.tokens,[]);
  assert.deepEqual(h.previewKeys(),[]);
  h.assertOps(folderReads);
  assert.deepEqual(h.journalWrites,[]);

  h.settings.wrongFolder=false;
  await ui.submit();
  const token=assertPreview(h,ui,1);
  assert.deepEqual(h.tokens,[token]);
  await ui.confirm();
  assert.deepEqual(ui.calls.slice(2),[{method:'meetConfirm',args:[token],result:accepted}]);
  h.assertOps([...folderReads,...folderReads,...sendOps]);
  assertCreate(h,attachedXml);
});
