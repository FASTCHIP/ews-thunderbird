'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const {readFileSync}=require('node:fs');
const {createContext,runInContext}=require('node:vm');

const sources=['core.js','meeting-wire.js','meeting-controller.js','organizer-controller.js','occurrence-controller.js','api.js']
  .map(name=>{const filename='xpi/'+name;return [readFileSync(filename,'utf8'),{filename}];});
const endpoint='https://exchange.example.invalid/ews';
const messagesNS='http://schemas.microsoft.com/exchange/services/2006/messages';
const folderId='actual-calendar-id',syncState='cursor==';
const draft={subject:'Встреча',body:'',location:'',start:'2030-10-25T09:00:00.000Z',end:'2030-10-25T09:30:00.000Z',
  required:['guest@example.invalid'],optional:[]};

function requestOperation(body){
  const xml=/<s:Body>([^]*?)<\/s:Body><\/s:Envelope>$/.exec(body)?.[1];
  assert.ok(xml,'Нет SOAP Body');
  // Достаточно лексики XML, которую пишет Ews.wrap: считаем только верхний уровень Body.
  const stack=[],operations=[];
  let end=0;
  for(const tag of xml.matchAll(/<(\/?)([\w:]+)(?:"[^"]*"|'[^']*'|[^<>"'])*?\s*(\/?)>/g)){
    const [full,close,name,empty]=tag;
    if(!stack.length)assert.equal(xml.slice(end,tag.index).trim(),'','Текст вне операции SOAP');
    if(close)assert.equal(stack.pop(),name,'Несогласованные теги запроса');
    else{
      if(!stack.length)operations.push(name);
      if(!empty)stack.push(name);
    }
    end=tag.index+full.length;
  }
  assert.deepEqual(stack,[]);
  assert.equal(xml.slice(end).trim(),'');
  assert.equal(operations.length,1,'В SOAP Body должна быть ровно одна операция');
  const op=/^m:(\w+)$/.exec(operations[0])?.[1];
  assert.ok(op,'Ожидается операция с префиксом m');
  assert.equal(/<s:Envelope\b[^>]*\sxmlns:m="([^"]+)"/.exec(body)?.[1],messagesNS);
  assert.match(body,new RegExp(`<m:${op}[ >]`));
  return op;
}

const responseMessage=doc=>doc.documentElement.children[0].children[0].children[0].children[0];
function assertResponseShape(op,doc){
  const isRoot=node=>node.namespaceURI===messagesNS&&node.localName==='RootFolder';
  const roots=node=>[...(isRoot(node)?[node]:[]),...node.children.flatMap(roots)];
  const folders=roots(doc.documentElement);
  assert.equal(folders.length,op==='FindItem'?1:0,`${op}: число RootFolder в ответе фикстуры`);
  if(op==='FindItem'){
    const [folder]=folders;
    assert.ok(responseMessage(doc).children.includes(folder),'RootFolder должен быть полем ответа FindItem');
    assert.deepEqual(folder.children.map(node=>[node.namespaceURI,node.localName]),
      [['http://schemas.microsoft.com/exchange/services/2006/types','Items']]);
  }
}

async function setup(testContext){
  const files=new Map(),posts=[],journalChanges=[],responses=new Map(),calendars=new Set(),fixtureErrors=[];
  // Транспорт превращает исключения fetch в Network, а проба курсора их игнорирует.
  testContext.after(()=>assert.deepEqual(fixtureErrors,[]));
  const accounts=['a','b'].map(key=>({key,incomingServer:{type:'imap'},defaultIdentity:{key,email:key+'@example.invalid'}}));
  let id=0,local='',Provider;
  class CalMemoryCalendar {
    mItems=new Map();
    props=new Map();
    observers={notify(){}};
    getProperty(name){return this.props.get(name)??null;}
    setProperty(name,value){this.props.set(name,value);}
    addObserver(){}
    removeObserver(){}
    startBatch(){}
    endBatch(){}
  }
  let changeFindResponse;
  const win={URL,TextEncoder,TextDecoder,AbortController,btoa,
    // Вместо DOMParser Thunderbird транспорт возвращает готовое дерево ответа.
    DOMParser:class{parseFromString(key){return responses.get(key);}},
    async fetch(url,{headers,method,body}){
      try{
        assert.equal(url,endpoint);
        assert.equal(method,'POST');
        const op=requestOperation(body);
        assert.equal(headers.SOAPAction,`"${messagesNS}/${op}"`);
        posts.push({op,body});
        const key=String(++id);
        const doc=soapResponse(op,body);
        assertResponseShape(op,doc);
        // Только негативные сценарии подменяют уже проверенный ответ перед разбором.
        if(op==='FindItem')changeFindResponse?.(responseMessage(doc).children);
        responses.set(key,doc);
        return new Response(key);
      }catch(error){
        fixtureErrors.push(error);
        throw error;
      }
    },
  };
  const ctx=createContext({URL,Cu:{Sandbox:()=>({URL}),},Ci:{},
    Cc:{'@mozilla.org/security/hash;1':{createInstance(){
      const hash=createHash('sha256');
      return {init(){},update:bytes=>hash.update(bytes),finish:()=>hash.digest('latin1')};
    }}},
    ChromeUtils:{importESModule:()=>({setTimeout,clearTimeout,CalMemoryCalendar,
      ExtensionUtils:{ExtensionError:class extends Error{}},
      ExtensionCommon:{ExtensionAPI:class{},EventManager:class{api(){}}},
      ExtensionSupport:{registerWindowListener(){}},MailServices:{accounts:{accounts}},
      cal:{getUUID:()=>String(++id),dtz:{defaultTimezone:{tzid:'UTC'}},manager:{
        registerCalendarProvider(_type,ctor){Provider=ctor;},getCalendars:()=>[...calendars],
        createCalendar(_type,uri){const c=new Provider();c.uri=uri;return c;},
        registerCalendar:c=>calendars.add(c),unregisterCalendar:c=>calendars.delete(c),
      }},
    })},
    Services:{appinfo:{version:'162.0'},vc:{compare:()=>-1},wm:{getMostRecentWindow:()=>win,getEnumerator:()=>[]},
      io:{offline:false,newURI:spec=>({spec})},scriptSecurityManager:{createNullPrincipal(){}},obs:{addObserver(){}},
      prefs:{addObserver(){},getStringPref:(name,fallback)=>name.endsWith('.config')?local:fallback},
      logins:{searchLoginsAsync:async()=>[{origin:new URL(endpoint).origin,
        httpRealm:'EWS Calendar a@example.invalid /ews',username:'a@example.invalid',password:''},
        {origin:new URL(endpoint).origin,httpRealm:'EWS Calendar b@example.invalid /ews',username:'b@example.invalid',password:''}]},
    },
    PathUtils:{profileDir:'profile',join:(...parts)=>parts.join('/')},
    IOUtils:{makeDirectory:async()=>{},exists:async path=>files.has(path),
      stat:async path=>({size:Buffer.byteLength(files.get(path))}),
      readJSON:async path=>JSON.parse(files.get(path)),
      async write(path,bytes){if(path.endsWith('.sendlog'))journalChanges.push(['write',path]);files.set(path,Buffer.from(bytes).toString());},
      async remove(path){if(path.endsWith('.sendlog'))journalChanges.push(['remove',path]);files.delete(path);},
    },
  });
  for(const [source,options] of sources)runInContext(source,ctx,options);
  const {soap,m,t}=ctx.Ews;
  const node=namespaceURI=>(localName,children=[],attrs={},textContent='')=>
    ({namespaceURI,localName,children,textContent,getAttribute:name=>attrs[name]??null});
  const S=node(soap),M=node(m),T=node(t),text=(name,value)=>T(name,[],{},value);
  const subject=box=>draft.subject+' '+box.email;
  let createdSubject;
  function soapResponse(op,body){
    const item=[T('ItemId',[],{Id:'item',ChangeKey:'ck'})];
    let payload;
    switch(op){
      case 'GetFolder':
        payload=[M('Folders',[T('CalendarFolder',[T('FolderId',[],{Id:folderId})])])];
        break;
      case 'FindItem':
        payload=[M('RootFolder',[T('Items')],{IncludesLastItemInRange:'true',TotalItemsInView:'0'})];
        break;
      case 'SyncFolderItems':
        assert.ok(body.includes(`<m:SyncFolderId><t:FolderId Id="${folderId}"/></m:SyncFolderId>`));
        payload=[M('SyncState',[],{},syncState),M('IncludesLastItemInRange',[],{},'true'),M('Changes')];
        break;
      case 'CreateItem':
        createdSubject=/<t:Subject>([^<]+)<\/t:Subject>/.exec(body)[1];
        payload=[M('Items',[T('CalendarItem',item)])];
        break;
      case 'GetItem':
        item.push(T('ParentFolderId',[],{Id:folderId}),text('IsMeeting','true'),text('Subject',createdSubject),
          text('Start',draft.start),text('End',draft.end),
          T('RequiredAttendees',[T('Attendee',[T('Mailbox',[text('EmailAddress',draft.required[0])])])]));
        payload=[M('Items',[T('CalendarItem',item)])];
        break;
      default: assert.fail('Неожиданный SOAP-вызов: '+op);
    }
    const children=[M('ResponseCode',[],{},'NoError'),...payload];
    const message=M(op+'ResponseMessage',children,{ResponseClass:'Success'});
    return {documentElement:S('Envelope',[S('Body',[M(op+'Response',[M('ResponseMessages',[message])])])])};
  }

  const api=new ctx.ewsReader();
  api.extension={id:'ews-test',readJSON:async()=>({})};
  const reader=api.getAPI({}).ewsReader;
  const setAuth=auth=>{local=JSON.stringify({endpoint,domains:['example.invalid'],auth});};
  async function settle(){
    const boxes=[...api.bindings.values()];
    await Promise.all(boxes.map(box=>box.starting));
    await Promise.all(boxes.map(box=>box.running));
  }
  setAuth('system');
  await reader.start();
  await settle();
  const [a,b]=accounts.map(account=>api.bindings.get(api.target(account,api.cfg).key));
  const journal=api.journalFile(a),original=JSON.stringify({version:1,owner:a.hash,entries:{}});
  files.set(journal,original);
  posts.length=0;
  return {api,reader,a,b,ctl:api.meet,calendars,posts,journalChanges,files,journal,original,setAuth,settle,subject,
    findResponse:()=>soapResponse('FindItem'),
    async snapshotWithFindResponse(change){
      changeFindResponse=change;
      try{
        return await ctx.Ews.snapshot({email:a.email,parser:new win.DOMParser(),call:(op,body)=>api.call(a,null,op,body)});
      }finally{changeFindResponse=undefined;}
    },
    preview:async box=>(await reader.meetCreate(box.key,{...draft,subject:subject(box)})).token};
}

async function assertExpired(h,token){
  const before=h.posts.length;
  await assert.rejects(h.ctl.confirm(token),{code:'PreviewExpired'});
  assert.equal(h.posts.length,before);
  assert.deepEqual(h.posts.filter(({op})=>!['GetFolder','FindItem','GetItem','SyncFolderItems'].includes(op)),[]);
  assert.deepEqual(h.journalChanges,[]);
  assert.equal(h.files.get(h.journal),h.original);
}

async function assertConfirms(h,box,token,expectedCursorCalls){
  const before=h.posts.length;
  assert.equal((await h.reader.meetConfirm(token)).accepted,true);
  await h.settle();
  const writes=h.posts.filter(({op})=>!['GetFolder','FindItem','GetItem','SyncFolderItems'].includes(op));
  assert.deepEqual(writes.map(({op})=>op),['CreateItem']);
  assert.ok(writes[0].body.includes('<t:Subject>'+h.subject(box)+'</t:Subject>'));
  assert.ok(h.journalChanges.length>0);
  assert.ok(h.journalChanges.every(([op,path])=>op==='write'&&path===h.api.journalFile(box)));
  const cursors=h.posts.slice(before).filter(({op})=>op==='SyncFolderItems');
  assert.equal(cursors.length,expectedCursorCalls);
  for(const {body} of cursors)assert.ok(body.includes(`<m:SyncFolderId><t:FolderId Id="${box.folder}"/></m:SyncFolderId>`));
  if(expectedCursorCalls===1)assert.equal(box.sync?.syncState,syncState);
}

test('detach: старый токен даёт PreviewExpired без записи SOAP и изменений журнала',async t=>{
  const h=await setup(t),token=await h.preview(h.a);
  h.api.detach(h.a.key,h.a.c);
  assert.equal(h.api.bindings.has(h.a.key),false);
  await assertExpired(h,token);
});

test('detach: токен другого ящика подтверждается',async t=>{
  const h=await setup(t),token=await h.preview(h.a),other=await h.preview(h.b);
  h.api.detach(h.a.key,h.a.c);
  await assertExpired(h,token);
  await assertConfirms(h,h.b,other,1);
});

test('reconcile: смена авторизации для того же ключа отзывает старый токен',async t=>{
  const h=await setup(t),token=await h.preview(h.a);
  h.setAuth('basic');
  h.api.reconcile();
  await h.settle();
  const current=h.api.bindings.get(h.a.key);
  assert.notEqual(current,h.a);
  assert.equal(current.auth,'basic');
  assert.equal(current.c,h.a.c);
  assert.ok(h.calendars.has(current.c));
  assert.equal(current.status,'Синхронизировано');
  await assertExpired(h,token);
  await assertConfirms(h,current,await h.preview(current),1);
});

test('detach: отсутствие revokePreviews не мешает удалить привязку',async t=>{
  const h=await setup(t);
  h.ctl.revokePreviews=undefined;
  assert.doesNotThrow(()=>h.api.detach(h.a.key,h.a.c));
  assert.equal(h.api.bindings.has(h.a.key),false);
  assert.equal(h.a.dead,true);
});

test('обычное обновление и чтение не отзывают токен',async t=>{
  const h=await setup(t),token=await h.preview(h.a),before=h.posts.length;
  // Проверяем прежний маршрут полного чтения, не используя курсор старта.
  delete h.a.sync;
  await h.api.syncFor(h.a.key);
  assert.deepEqual(h.posts.slice(before).map(({op})=>op),['GetFolder','FindItem','SyncFolderItems']);
  assert.equal(h.a.status,'Синхронизировано');
  assert.equal(h.a.sync?.syncState,syncState);
  assert.equal((await h.reader.meetList(h.a.key)).length,0);
  assert.deepEqual(h.journalChanges,[]);
  // После подтверждения снова нужна проба, а не чтение по сохранённому курсору.
  delete h.a.sync;
  await assertConfirms(h,h.a,token,1);
});

const duplicateRoot=fields=>fields.push({...fields[1]});

test('FindItem: два RootFolder отклоняются с InvalidResponse',async t=>{
  const h=await setup(t);
  await assert.rejects(h.snapshotWithFindResponse(duplicateRoot),{code:'InvalidResponse'});
  assert.deepEqual(h.posts.map(({op})=>op),['GetFolder','FindItem']);
});

test('FindItem: непустой RootFolder без Items отклоняется с IncompleteResponse',async t=>{
  const h=await setup(t);
  await assert.rejects(h.snapshotWithFindResponse(fields=>{
    const root=fields[1],getAttribute=root.getAttribute;
    root.getAttribute=name=>name==='TotalItemsInView'?'1':getAttribute(name);
    root.children=[];
  }),{code:'IncompleteResponse'});
  assert.deepEqual(h.posts.map(({op})=>op),['GetFolder','FindItem']);
});

test('негативный контроль: проверка фикстуры ловит второй RootFolder',async t=>{
  const h=await setup(t);
  for(const mutate of [duplicateRoot,fields=>{fields[1].children=[{...fields[1]}];}]){
    const copy=h.findResponse(); // Отдельное дерево в памяти, не отправляемое через транспорт.
    mutate(responseMessage(copy).children);
    assert.throws(()=>assertResponseShape('FindItem',copy),{
      code:'ERR_ASSERTION',actual:2,expected:1,message:/^FindItem: число RootFolder/,
    });
  }
});
