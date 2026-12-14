'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const {readFileSync}=require('node:fs');
const {createContext,runInContext}=require('node:vm');

const sources=['core.js','meeting-wire.js','meeting-controller.js','api.js'].map(name=>{
  const filename='xpi/'+name;
  return [readFileSync(filename,'utf8'),{filename}];
});
const draft={subject:'Встреча',body:'',location:'',start:'2030-10-25T09:00:00.000Z',end:'2030-10-25T09:30:00.000Z',
  required:['guest@example.invalid'],optional:[]};
const expired='Подтверждение уже использовано или истекло. Откройте предпросмотр заново.';
class ExtensionError extends Error{}

function deferred(){
  let resolve;
  const promise=new Promise(done=>{resolve=done;});
  return {promise,resolve};
}

function setup(){
  const files=new Map(),posts=[],writes=[],responses=new Map();
  const win={TextEncoder,TextDecoder,AbortController,
    // В Node нет DOMParser: транспортная фикстура отдаёт готовое DOM-дерево.
    DOMParser:class{parseFromString(id){return responses.get(id);}},
    async fetch(url,{method,headers,body}){
      const box=byUrl.get(url),op=/^".*\/(\w+)"$/.exec(headers.SOAPAction)?.[1];
      assert.ok(box);
      assert.equal(method,'POST');
      assert.match(body,new RegExp(`<m:${op}[ >]`));
      posts.push({key:box.key,op});
      if(gate&&op==='GetFolder'){
        const {started,release}=gate;
        gate=null;
        started.resolve();
        await release.promise;
      }
      const id=`response-${++nextResponse}`;
      responses.set(id,soapResponse(box,op));
      return new Response(id);
    },
  };
  const ctx=createContext({setTimeout,clearTimeout,
    ChromeUtils:{importESModule:()=>({setTimeout,clearTimeout,ExtensionUtils:{ExtensionError},
      ExtensionCommon:{ExtensionAPI:class{},EventManager:class{api(){}}}})},
    Services:{appinfo:{version:'162.0'},vc:{compare:()=>-1},wm:{getMostRecentWindow:()=>win}},
    PathUtils:{join:(...parts)=>parts.join('/')},
    IOUtils:{exists:async path=>files.has(path),
      stat:async path=>({size:Buffer.byteLength(files.get(path))}),
      readJSON:async path=>JSON.parse(files.get(path)),
      async write(path,bytes){
        const json=Buffer.from(bytes).toString('utf8');
        files.set(path,json);
        writes.push({path,entries:JSON.parse(json).entries});
      },
    },
  });
  for(const [source,options] of sources)runInContext(source,ctx,options);
  const {Ews}=ctx,{soap,m,t}=Ews;
  const node=namespaceURI=>(localName,children=[],attrs={},textContent='')=>
    ({namespaceURI,localName,children,textContent,getAttribute:name=>attrs[name]??null});
  const S=node(soap),M=node(m),T=node(t),text=(name,value)=>T(name,[],{},value);
  function soapResponse(box,op){
    const folderId='calendar-'+box.hash[0],itemId='item-'+box.hash[0];
    const item=[T('ItemId',[],{Id:itemId,ChangeKey:'ck'})];
    const mailbox=email=>T('Mailbox',[text('EmailAddress',email)]);
    let payload;
    switch(op){
      case 'GetFolder':
        payload=M('Folders',[T('CalendarFolder',[T('FolderId',[],{Id:folderId})])]);
        break;
      case 'GetItem':
        item.push(T('ParentFolderId',[],{Id:folderId}),text('IsMeeting','true'),
          text('Subject',draft.subject),text('Start',draft.start),text('End',draft.end),
          T('Organizer',[mailbox(box.email)]),
          T('RequiredAttendees',[T('Attendee',[mailbox(draft.required[0])])]));
        // Тот же ItemId возвращается на CreateItem и при чтении результата.
        // falls through
      case 'CreateItem':
        payload=M('Items',[T('CalendarItem',item)]);
        break;
      default: assert.fail('Неожиданный SOAP-вызов: '+op);
    }
    const message=M(op+'ResponseMessage',[M('ResponseCode',[],{},'NoError'),payload],{ResponseClass:'Success'});
    return {documentElement:S('Envelope',[S('Body',[M(op+'Response',[M('ResponseMessages',[message])])])])};
  }
  function mailbox(label){
    const hash=label.repeat(64);
    return {hash,key:'ews-reader://mailbox/'+hash,email:label+'@example.invalid',
      url:`https://${label}.example.invalid/ews`,ready:true,c:{getProperty:()=>false}};
  }
  const a=mailbox('a'),b=mailbox('b'),byUrl=new Map([a,b].map(box=>[box.url,box]));
  const api=Object.assign(new ctx.ewsReader(),{E:Ews,cacheDir:'cache',initPromise:Promise.resolve(),
    bindings:new Map([a,b].map(box=>[box.key,box]))});
  let nextToken=0,nextResponse=0,gate;
  const ctl=api.meet=new ctx.MeetingController({
    binding:key=>api.bindings.get(key),offline:()=>false,ownerStillMatches:()=>true,
    credentials:async()=>null,parser:()=>new win.DOMParser(),uuid:()=>String(++nextToken),refresh:()=>{},
    hash:value=>createHash('sha256').update(value).digest('hex'),
    call:(...args)=>api.call(...args),readJournal:box=>api.readJournal(box),
    saveJournal:(box,entries)=>api.saveJournal(box,entries),
  });
  const reader=api.getAPI({}).ewsReader;
  return {a,b,api,ctl,reader,posts,writes,
    preview:async box=>(await reader.meetCreate(box.key,draft)).token,
    pauseNextFolder(){
      const started=deferred(),release=deferred();
      gate={started,release};
      return {started:started.promise,resume:release.resolve};
    },
  };
}

async function assertEffects(h,createdIn){
  assert.deepEqual(h.posts.filter(({op})=>!['GetFolder','GetItem'].includes(op)),
    createdIn?[{key:createdIn.key,op:'CreateItem'}]:[]);
  for(const box of [h.a,h.b]){
    const entries=Object.entries(await h.api.readJournal(box));
    if(box===createdIn){
      assert.equal(entries.length,1);
      const [[signature,record]]=entries;
      assert.deepEqual(record,{at:record.at,state:'sent',verified:true});
      // Одна логическая запись, но три сохранения одного и того же ключа:
      // pending (113), sent (117), verified (118) в xpi/meeting-controller.js.
      assert.deepEqual(h.writes.map(({path,entries})=>[path,Object.keys(entries),
        entries[signature]?.state,entries[signature]?.verified]),[
        [h.api.journalFile(box),[signature],'pending',undefined],
        [h.api.journalFile(box),[signature],'sent',false],
        [h.api.journalFile(box),[signature],'sent',true],
      ]);
    }else assert.deepEqual(entries,[]);
  }
  if(!createdIn)assert.deepEqual(h.writes,[]);
}

async function assertExpired(h,token,createdIn){
  const postCount=h.posts.length;
  await assert.rejects(h.reader.meetConfirm(token),{message:expired});
  assert.equal(h.posts.length,postCount);
  await assertEffects(h,createdIn);
}

const created={accepted:true,verified:true,duplicate:false};

test('confirm забирает токен до ожидания очереди: отзыв не отменяет создание и не порождает дубль',{timeout:2000},async()=>{
  const h=setup(),first=await h.preview(h.a),queued=await h.preview(h.a);
  const gate=h.pauseNextFolder();
  const active=h.reader.meetConfirm(first);
  let waiting;
  try{
    await Promise.race([gate.started,active.then(()=>assert.fail('Первое подтверждение не ждало ответа'))]);
    const lock=h.ctl.locks.get(h.a.key);
    assert.ok(lock);
    waiting=h.ctl.confirm(queued);
    waiting.catch(()=>{}); // Сам результат проверяется после освобождения транспорта.
    assert.notEqual(h.ctl.locks.get(h.a.key),lock);
    assert.equal(h.ctl.revokePreviews(h.a.key),0);
    await assertExpired(h,queued);
    // Четыре чтения предпросмотров и одно заблокированное чтение первого confirm.
    assert.deepEqual(h.posts,Array(5).fill({key:h.a.key,op:'GetFolder'}));
  }finally{
    gate.resume();
  }
  assert.deepEqual({...await active},created);
  assert.deepEqual({...await waiting},{...created,duplicate:true});
  await assertEffects(h,h.a);
  await assertExpired(h,queued,h.a);
});

test('отзыв до confirm даёт PreviewExpired без POST записи и изменений журнала',async()=>{
  const h=setup(),token=await h.preview(h.a);
  assert.equal(h.ctl.revokePreviews(h.a.key),1);
  const postCount=h.posts.length;
  await assert.rejects(h.ctl.confirm(token),{code:'PreviewExpired'});
  assert.equal(h.posts.length,postCount);
  await assertEffects(h);
  await assertExpired(h,token);
});

test('отзыв по k1 не отменяет подтверждение другого ящика',async()=>{
  const h=setup(),token=await h.preview(h.a),other=await h.preview(h.b);
  assert.equal(h.ctl.revokePreviews(h.a.key),1);
  await assertExpired(h,token);
  assert.deepEqual({...await h.reader.meetConfirm(other)},created);
  await assertEffects(h,h.b);
  await assertExpired(h,token,h.b);
});
