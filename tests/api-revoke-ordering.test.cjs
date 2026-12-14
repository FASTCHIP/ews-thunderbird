'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const {readFileSync}=require('node:fs');
const {createContext,runInContext}=require('node:vm');

const sources=['core.js','meeting-wire.js','meeting-controller.js','organizer-controller.js','occurrence-controller.js','api.js']
  .map(name=>{const filename='xpi/'+name;return [readFileSync(filename,'utf8'),{filename}];});
const endpoint='https://exchange.example.invalid/ews';
const start='2030-10-25T09:00:00.000Z',end='2030-10-25T09:30:00.000Z',guest='guest@example.invalid';
const subject=box=>'Предпросмотр '+box.email;

async function setup(){
  const accounts=['a','b'].map(key=>({key,incomingServer:{type:'imap'},defaultIdentity:{key,email:key+'@example.invalid'}}));
  const calendars=new Set(),files=new Map(),removed=[],writes=[],soap=[];
  let Provider,id=0;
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
  const manager={
    registerCalendarProvider(_type,ctor){Provider=ctor;},
    createCalendar(_type,uri){const c=new Provider();c.uri=uri;return c;},
    getCalendars:()=>[...calendars],
    registerCalendar:c=>calendars.add(c),
    unregisterCalendar:c=>calendars.delete(c),
  };
  const win={TextEncoder,DOMParser:class{parseFromString(xml){return responses.get(xml);}}};
  const responses=new Map();
  const ctx=createContext({URL,Cu:{Sandbox:()=>({URL})},Ci:{},
    Cc:{'@mozilla.org/security/hash;1':{createInstance(){
      const hash=createHash('sha256');
      return {init(){},update:bytes=>hash.update(bytes),finish:()=>hash.digest('latin1')};
    }}},
    ChromeUtils:{importESModule:()=>({setTimeout,clearTimeout,CalMemoryCalendar,
      ExtensionUtils:{ExtensionError:class extends Error{}},
      ExtensionCommon:{ExtensionAPI:class{},EventManager:class{api(){}}},
      ExtensionSupport:{registerWindowListener(){}},MailServices:{accounts:{accounts}},
      cal:{manager,getUUID:()=>String(++id)},
    })},
    Services:{appinfo:{version:'162.0'},vc:{compare:()=>-1},wm:{getMostRecentWindow:()=>win,getEnumerator:()=>[]},
      io:{offline:false,newURI:spec=>({spec})},scriptSecurityManager:{createNullPrincipal(){}},obs:{addObserver(){}},
      prefs:{addObserver(){},getStringPref:(name,fallback)=>name.endsWith('.config')?
        JSON.stringify({endpoint,domains:['example.invalid'],auth:'system'}):fallback},
    },
    PathUtils:{profileDir:'profile',join:(...parts)=>parts.join('/')},
    IOUtils:{makeDirectory:async()=>{},exists:async path=>files.has(path),
      stat:async path=>({size:Buffer.byteLength(files.get(path))}),readJSON:async path=>JSON.parse(files.get(path)),
      async write(path,bytes){writes.push(path);files.set(path,Buffer.from(bytes).toString());},
      async remove(path){removed.push(path);files.delete(path);},
    },
  });
  for(const [source,options] of sources)runInContext(source,ctx,options);
  const api=new ctx.ewsReader();
  api.extension={id:'ews-ordering-test',readJSON:async()=>({})};
  // Фоновая синхронизация не участвует в проверках отзыва и удаления.
  api.syncFor=async()=>{};
  const node=namespaceURI=>(localName,children=[],attrs={},textContent='')=>
    ({namespaceURI,localName,children,textContent,getAttribute:name=>attrs[name]??null});
  const S=node(ctx.Ews.soap),M=node(ctx.Ews.m),T=node(ctx.Ews.t);
  const field=(name,text)=>T(name,[],{},text);
  const sent=new Map();
  api.call=async(box,_auth,op,body)=>{
    soap.push({key:box.key,op,body});
    assert.match(body,new RegExp(`<m:${op}[ >]`));
    const folder=T('FolderId',[],{Id:box.account+'-calendar'});
    const item=[T('ItemId',[],{Id:box.account+'-item',ChangeKey:'ck'})];
    let payload;
    if(op==='GetFolder')payload=M('Folders',[T('CalendarFolder',[folder])]);
    else if(op==='CreateItem'){
      sent.set(box.key,/<t:Subject>([^<]+)<\/t:Subject>/.exec(body)[1]);
      payload=M('Items',[T('CalendarItem',item)]);
    }else if(op==='GetItem'){
      assert.ok(sent.has(box.key));
      item.push(T('ParentFolderId',[],{Id:folder.getAttribute('Id')}),field('IsMeeting','true'),
        field('Subject',sent.get(box.key)),field('Start',start),field('End',end),
        T('Organizer',[T('Mailbox',[field('EmailAddress',box.email)])]),
        T('RequiredAttendees',[T('Attendee',[T('Mailbox',[field('EmailAddress',guest)])])]));
      payload=M('Items',[T('CalendarItem',item)]);
    }else assert.fail('Неожиданный SOAP-вызов: '+op);
    const msg=M(op+'ResponseMessage',[M('ResponseCode',[],{},'NoError'),payload],{ResponseClass:'Success'});
    const xml=String(++id);
    responses.set(xml,{documentElement:S('Envelope',[S('Body',[M(op+'Response',[M('ResponseMessages',[msg])])])])});
    return xml;
  };
  const reader=api.getAPI({}).ewsReader;
  await reader.start();
  await Promise.all([...api.bindings.values()].map(box=>box.starting));
  const [a,b]=accounts.map(account=>api.bindings.get(api.target(account,api.cfg).key));
  const cache=api.cacheFile(a),journal=api.journalFile(a);
  const original=JSON.stringify({version:1,owner:a.hash,entries:{['1'.repeat(64)]:{state:'pending',at:1}}});
  files.set(cache,JSON.stringify({schema:2,owner:a.hash,rows:[]}));
  files.set(journal,original);
  return {api,reader,ctl:api.meet,a,b,calendars,files,removed,writes,soap,cache,journal,original,
    dropAccount:()=>accounts.shift(),
    preview:async box=>(await reader.meetCreate(box.key,{
      subject:subject(box),body:'',location:'',start,end,required:[guest],optional:[],
    })).token};
}

function watchRevocations(ctl,observe){
  const revoke=ctl.revokePreviews.bind(ctl);
  ctl.revokePreviews=key=>{observe(key);return revoke(key);};
}

function detachWithoutRevoke({api,ctl,a}){
  api.meet={};
  try{api.detach(a.key,a.c);}finally{api.meet=ctl;}
}

function watchCacheQueue(h,token){
  const calls=[],queue=h.api.queueCache.bind(h.api);
  h.api.queueCache=(hash,op)=>{
    const pending=h.ctl.previews.has(token),cacheExists=h.files.has(h.cache);
    const task=queue(hash,op);
    calls.push({hash,pending,cacheExists,task});
    return task;
  };
  return calls;
}

async function assertQueuedAfterRevoke(h,calls){
  assert.deepEqual(calls.map(({hash,pending,cacheExists})=>({hash,pending,cacheExists})),
    [{hash:h.a.hash,pending:false,cacheExists:true}]);
  await calls[0].task;
  assert.deepEqual(h.removed,[h.cache]);
  assert.equal(h.files.has(h.cache),false);
}

test('detach удаляет привязку и секрет до отзыва только своих превью',async()=>{
  const h=await setup(),tokens=[await h.preview(h.a),await h.preview(h.a)],other=await h.preview(h.b);
  h.api.secrets.set(h.a.key,{password:'synthetic-a'});
  const otherSecret={password:'synthetic-b'};
  h.api.secrets.set(h.b.key,otherSecret);
  const seen=[];
  watchRevocations(h.ctl,key=>seen.push({key,bound:h.api.bindings.has(h.a.key),secret:h.api.secrets.has(h.a.key)}));
  h.api.detach(h.a.key,h.a.c);
  assert.deepEqual(seen,[{key:h.a.key,bound:false,secret:false}]);
  assert.equal(h.api.bindings.has(h.a.key),false);
  assert.equal(h.api.secrets.has(h.a.key),false);
  assert.equal(h.api.bindings.get(h.b.key),h.b);
  assert.equal(h.api.secrets.get(h.b.key),otherSecret);
  for(const token of tokens)assert.equal(h.ctl.previews.has(token),false);
  assert.equal(h.ctl.previews.get(other)?.key,h.b.key);
});

test('повторный detach безопасен и не повторяет отзыв',async()=>{
  const h=await setup(),token=await h.preview(h.a),keys=[];
  watchRevocations(h.ctl,key=>keys.push(key));
  h.api.detach(h.a.key,h.a.c);
  assert.doesNotThrow(()=>h.api.detach(h.a.key,h.a.c));
  assert.deepEqual(keys,[h.a.key]);
  assert.equal(h.ctl.previews.has(token),false);
  assert.equal(h.api.bindings.has(h.a.key),false);
});

test('detach удаляет привязку и секрет с legacy-контроллером без revokePreviews',async()=>{
  const h=await setup();
  h.api.secrets.set(h.a.key,{password:'synthetic-a'});
  assert.doesNotThrow(()=>detachWithoutRevoke(h));
  assert.equal(h.api.bindings.has(h.a.key),false);
  assert.equal(h.api.secrets.has(h.a.key),false);
  assert.equal(h.a.dead,true);
});

test('reconcile отзывает превью до постановки удаления снимка в queueCache',async()=>{
  const h=await setup(),token=await h.preview(h.a);
  // Оставляем зарегистрированный календарь с токеном, но без привязки:
  // иначе отзыв из detach скрыл бы отсутствие отдельного отзыва в reconcile.
  detachWithoutRevoke(h);
  assert.equal(h.ctl.previews.has(token),true);
  const calls=watchCacheQueue(h,token);
  h.dropAccount();
  h.api.reconcile();
  await assertQueuedAfterRevoke(h,calls);
});

test('clearCache отзывает превью до постановки удаления снимка в queueCache',async()=>{
  const h=await setup(),token=await h.preview(h.a),calls=watchCacheQueue(h,token);
  await h.api.clearCache(h.a.key);
  await assertQueuedAfterRevoke(h,calls);
});

test('reconcile при снятии календаря отзывает превью и сохраняет журнал',async()=>{
  const h=await setup(),token=await h.preview(h.a);
  detachWithoutRevoke(h);
  assert.equal(h.calendars.has(h.a.c),true);
  assert.equal(h.ctl.previews.has(token),true);
  h.dropAccount();
  h.api.reconcile();
  await h.api.cacheQueues.get(h.a.hash);
  assert.equal(h.calendars.has(h.a.c),false);
  assert.equal(h.calendars.has(h.b.c),true);
  assert.equal(h.ctl.previews.has(token),false);
  assert.deepEqual(h.removed,[h.cache]);
  assert.deepEqual(h.writes,[]);
  assert.equal(h.files.get(h.journal),h.original);
});

test('confirm отозванного токена даёт PreviewExpired без SOAP и записи журнала',async()=>{
  const h=await setup(),token=await h.preview(h.a),key=h.a.key;
  assert.deepEqual(h.soap.map(({op})=>op),['GetFolder','GetFolder']);
  h.soap.length=0;
  h.api.detach(key,h.a.c);
  // Снова подключаем тот же ящик: отсутствие привязки не должно маскировать отзыв.
  h.api.reconcile();
  const current=h.api.bindings.get(key);
  await current.starting;
  assert.equal(current.ready,true);
  await assert.rejects(h.ctl.confirm(token),{code:'PreviewExpired'});
  assert.deepEqual(h.soap,[]);
  assert.deepEqual(h.writes,[]);
  assert.equal(h.files.get(h.journal),h.original);
});

test('confirm другого ящика после detach отправляет встречу и пишет только его журнал',async()=>{
  const h=await setup(),token=await h.preview(h.a),other=await h.preview(h.b);
  h.soap.length=0;
  h.api.detach(h.a.key,h.a.c);
  assert.equal(h.ctl.previews.has(token),false);
  const result=await h.reader.meetConfirm(other);
  assert.equal(result.accepted,true);
  assert.equal(result.duplicate,false);
  assert.equal(result.verified,true);
  assert.ok(h.soap.every(({key})=>key===h.b.key));
  const creates=h.soap.filter(({op})=>op==='CreateItem');
  assert.equal(creates.length,1);
  assert.ok(creates[0].body.includes('<t:Subject>'+subject(h.b)+'</t:Subject>'));
  const otherJournal=h.api.journalFile(h.b);
  assert.deepEqual([...new Set(h.writes)],[otherJournal]);
  assert.deepEqual(Object.values(JSON.parse(h.files.get(otherJournal)).entries).map(e=>e.state),['sent']);
  assert.equal(h.files.get(h.journal),h.original);
});
