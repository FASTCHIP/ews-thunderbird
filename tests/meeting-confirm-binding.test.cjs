'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {createContext,runInContext}=require('node:vm');

const sources=['core.js','meeting-controller.js'].map(name=>{
  const filename='xpi/'+name;
  return [readFileSync(filename,'utf8'),{filename}];
});
const draft={subject:'Встреча',start:'2030-10-25T09:00:00Z',end:'2030-10-25T09:30:00Z',
  required:['guest@example.invalid'],optional:[]};
const created={accepted:true,verified:true,duplicate:false};

function deferred(){
  let resolve;
  const promise=new Promise(done=>{resolve=done;});
  return {promise,resolve};
}

function setup(){
  const makeBox=key=>({key,hash:key,email:`${key}@example.invalid`,auth:'basic',
    ready:true,dead:false,c:{getProperty:()=>false}});
  const a=makeBox('a'),other=makeBox('other');
  const bindings=new Map([[a.key,a],[other.key,other]]);
  const posts=[],reads=[],writes=[],journals=new Map();
  const wire={
    draft:input=>input,
    folderRequest:()=>null,parseFolder:(_parser,folder)=>folder,
    create:(folder,item)=>({folder,item}),parseWrite:(_parser,id)=>({id}),
    detailsRequest:id=>id,details:(_parser,item)=>item,
  };
  let nextToken=0,gate;
  const items=new Map();
  const host={
    binding:key=>bindings.get(key),offline:()=>false,ownerStillMatches:()=>true,
    credentials:async box=>box.auth,parser:()=>null,uuid:()=>String(++nextToken),
    hash:value=>value,refresh:()=>{},
    async readJournal(box){
      reads.push(box.key);
      return structuredClone(journals.get(box.key)||{});
    },
    async saveJournal(box,entries){
      writes.push({box,entries:structuredClone(entries)});
      journals.set(box.key,structuredClone(entries));
    },
    async call(box,auth,op,body){
      posts.push({box,auth,op});
      if(op==='GetFolder'){
        if(gate){
          const {started,release}=gate;
          gate=null;
          started.resolve();
          await release.promise;
        }
        return 'calendar-'+box.key;
      }
      if(op==='CreateItem'){
        const id=String(items.size+1);
        items.set(id,{...body.item,id,folder:body.folder,isMeeting:true,org:box.email,guests:body.item.required});
        return id;
      }
      if(op==='GetItem')return items.get(body);
      assert.fail('Неожиданный SOAP-вызов: '+op);
    },
  };
  const ctx=createContext({MeetingWire:wire});
  for(const [source,options] of sources)runInContext(source,ctx,options);
  const ctl=new ctx.MeetingController(host);
  return {ctl,a,other,posts,reads,writes,journals,
    preview:async (box=a,item=draft)=>(await ctl.previewCreate(box.key,item)).token,
    replace(){
      const b={...a,auth:'oauth2'};
      bindings.set(a.key,b);
      return b;
    },
    pauseNextFolder(){
      const started=deferred(),release=deferred();
      gate={started,release};
      return {started:started.promise,resume:release.resolve};
    },
  };
}

function assertCreated(h,box){
  const sends=h.posts.filter(({op})=>op==='CreateItem');
  assert.equal(sends.length,1);
  assert.equal(sends[0].box,box);
  assert.equal(sends[0].auth,box.auth);
  assert.deepEqual(h.writes.map(({entries})=>Object.values(entries)[0].state),['pending','sent','sent']);
  assert.ok(h.writes.every(write=>write.box===box));
  assert.equal(h.journals.size,1);
  const entries=Object.values(h.journals.get(box.key));
  assert.equal(entries.length,1);
  assert.deepEqual(entries[0],{at:entries[0].at,state:'sent',verified:true});
}

async function assertExpired(h,pending){
  const postCount=h.posts.length;
  await assert.rejects(pending,{code:'PreviewExpired'});
  assert.equal(h.posts.length,postCount);
  assert.deepEqual(h.reads,[]);
  assert.deepEqual(h.writes,[]);
  assert.equal(h.journals.size,0);
}

test('confirm с прежней привязкой отправляет один CreateItem и сохраняет результат',async()=>{
  const h=setup(),token=await h.preview();
  assert.deepEqual({...await h.ctl.confirm(token)},created);
  assertCreated(h,h.a);
});

test('замена привязки под тем же ключом до confirm требует новый предпросмотр',async()=>{
  const h=setup(),token=await h.preview();
  const b=h.replace();
  await assertExpired(h,h.ctl.confirm(token));
  assert.deepEqual({...await h.ctl.confirm(await h.preview(b))},created);
  assertCreated(h,b);
});

test('confirm в очереди проверяет привязку после ожидания',{timeout:2000},async()=>{
  const h=setup(),first=await h.preview(),queued=await h.preview(h.a,{...draft,subject:'Вторая встреча'});
  const gate=h.pauseNextFolder();
  const active=h.ctl.confirm(first);
  let waiting;
  try{
    await Promise.race([gate.started,active.then(()=>assert.fail('Первое подтверждение не ждало ответа'))]);
    const lock=h.ctl.locks.get(h.a.key);
    assert.ok(lock);
    waiting=h.ctl.confirm(queued);
    waiting.catch(()=>{});
    assert.notEqual(h.ctl.locks.get(h.a.key),lock);
    // Как при detach, токен уже забран из previews и отзыв его не находит.
    assert.equal(h.ctl.revokePreviews(h.a.key),0);
    h.replace();
  }finally{
    gate.resume();
  }
  const rejected=assertExpired(h,waiting);
  await assert.rejects(active,{code:'IdentityChanged'});
  await rejected;
});

test('запись без поля binding сохраняет прежнее поведение после замены привязки',async()=>{
  const h=setup();
  const {token}=h.ctl.remember({key:h.a.key,kind:'create',draft},{});
  const b=h.replace();
  assert.deepEqual({...await h.ctl.confirm(token)},created);
  assertCreated(h,b);
});

test('замена привязки не отзывает токен другого ящика',async()=>{
  const h=setup(),token=await h.preview(),other=await h.preview(h.other);
  h.replace();
  await assertExpired(h,h.ctl.confirm(token));
  assert.ok(h.ctl.previews.has(other));
  assert.deepEqual({...await h.ctl.confirm(other)},created);
  assertCreated(h,h.other);
});

test('неизменная, но мёртвая привязка не отправляет и требует новый предпросмотр',async()=>{
  const h=setup(),token=await h.preview();
  h.a.dead=true;
  // Мёртвый тот же объект — это ошибка доступности (так же, как при исчезнувшей привязке), а не подмена объекта.
  const postCount=h.posts.length;
  await assert.rejects(h.ctl.confirm(token),{code:'Unavailable'});
  assert.equal(h.posts.length,postCount);
  assert.deepEqual(h.writes,[]);
  assert.equal(h.journals.size,0);
});
