'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const fs=require('node:fs/promises');
const {basename,dirname,join,normalize}=require('node:path');
const {createHash}=require('node:crypto');
const {createContext,runInContext}=require('node:vm');

const limit=1024*1024,now=Date.UTC(2026,11,13,12),boundary=now-400*86400000;
const date='2026-12-14',owner='a'.repeat(64),freshKey='b'.repeat(64),expiredKey='c'.repeat(64);
const old={start:`${date}T09:00:00.000Z`,end:`${date}T09:30:00.000Z`};
const change={start:`${date}T10:00:00.000Z`,end:`${date}T10:30:00.000Z`};
const receipt=at=>({state:'sent',at,verified:true});
const draft={date,change,audience:'SendToNone'};
const journal=entries=>JSON.stringify({version:1,owner,entries});
const hash=value=>createHash('sha256').update(value).digest('hex');
const sources=['zones.js','core.js','recurrence.js','meeting-controller.js','organizer-controller.js','occurrence-controller.js','api.js'].map(name=>{
  const filename='xpi/'+name;
  return [readFileSync(filename,'utf8'),{filename}];
});

// Историческое поле квитанции допустимо для readJournal. Кириллица разводит
// длину строки и размер UTF-8, не приближая фикстуру к пределу в 4096 ключей.
function atLimit(entries){
  const fresh={...receipt(boundary),title:''};
  const result={...entries,[freshKey]:fresh};
  const free=limit-Buffer.byteLength(journal(result));
  assert.ok(free>0);
  fresh.title='я'.repeat(Math.floor(free/2))+'x'.repeat(free%2);
  assert.equal(Buffer.byteLength(journal(result)),limit);
  assert.ok(journal(result).length<limit);
  return result;
}

class ExtensionError extends Error{}

async function stand(t,initialTime=now){
  const dir=normalize(await fs.mkdtemp('./occ-journal-'));
  t.after(()=>fs.rm(dir,{recursive:true,force:true}));
  const file=join(dir,owner+'.sendlog');
  const writes=[],posts=[];
  const visible=new Map(),onPost=new Map();
  let clock=initialTime,jsonReads=0;
  const local=path=>{assert.equal(dirname(path),dir);return path;};
  const IOUtils={
    async exists(path){
      try{await fs.access(local(path));return true;}catch(e){if(e.code==='ENOENT')return false;throw e;}
    },
    stat:path=>fs.stat(local(path)),
    async readJSON(path){jsonReads++;return JSON.parse(await fs.readFile(local(path),'utf8'));},
    async write(path,bytes,{tmpPath,permissions}={}){
      writes.push({path,size:bytes.byteLength});
      await fs.writeFile(local(tmpPath??path),bytes,{mode:permissions});
      if(tmpPath)await fs.rename(local(tmpPath),local(path));
    },
  };
  const bytes=()=>fs.readFile(file);
  const entries=async()=>JSON.parse(await bytes()).entries;
  async function singleFile(size){
    assert.deepEqual(await fs.readdir(dir),[basename(file)]);
    const actual=(await fs.stat(file)).size;
    assert.ok(actual<=limit);
    if(size!==undefined)assert.equal(actual,size);
    assert.ok(writes.every(write=>write.path===file&&write.size<=limit));
  }
  async function oversize(){
    const {size}=await fs.stat(file);
    await fs.appendFile(file,' '.repeat(limit+1-size));
    assert.equal((await fs.stat(file)).size,limit+1);
  }
  function boot(){
    const box={key:'box',hash:owner,email:'owner@example.invalid',ready:true,c:{getProperty:()=>false}};
    const master=id=>({id,ck:'master-key',folder:'calendar',itemType:'RecurringMaster',uid:id,
      subject:'Серия '+id,organizer:box.email,startTz:'UTC',guests:[],...old,
      recurrence:{type:'Weekly',interval:1,days:['Monday'],firstDay:'Monday',range:{kind:'none',start:date}}});
    const parse=(_parser,response)=>response;
    const ctx=createContext({IOUtils,PathUtils:{join},Date:class extends Date{static now(){return clock;}},
      ChromeUtils:{importESModule:()=>({ExtensionUtils:{ExtensionError},ExtensionCommon:{ExtensionAPI:class{}}})},
      Services:{wm:{getMostRecentWindow:()=>({TextEncoder})},appinfo:{version:'140.0'},vc:{compare:()=>-1}},
      MeetingWire:{folderRequest:()=>({}),parseFolder:parse,seriesRequest:id=>({id}),series:parse,
        occurrenceReadRequest:id=>({id:id+'-occ'}),occurrenceRead:parse,
        occurrenceChange:(id,_ck,_index,times)=>({id,times}),occurrenceAck:parse},
      OrganizerWire:{detailXml:id=>({id}),detail:(_parser,d)=>({...d,type:d.itemType,org:d.organizer,
        mine:'Organizer',allDay:false,meeting:true,sent:true,modify:true})}});
    for(const [source,options] of sources)runInContext(source,ctx,options);
    const api=new ctx.ewsReader();
    const ctl=new ctx.OccurrenceController({
      binding:key=>key===box.key?box:null,offline:()=>false,ownerStillMatches:()=>true,
      parser:()=>null,credentials:async()=>null,hash,uuid:()=> 'preview',refresh:()=>{},
      readJournal:b=>api.readJournal(b),saveJournal:(b,next)=>api.saveJournal(b,next),
      async call(_box,_auth,op,body){
        if(op==='GetFolder')return 'calendar';
        if(op==='GetItem'){
          if(!body.id.endsWith('-occ'))return master(body.id);
          const seriesId=body.id.slice(0,-4),m=master(seriesId);
          return {id:body.id,ck:'occ-key',folder:m.folder,itemType:'Occurrence',uid:m.uid,
            organizer:box.email,seriesId,recurrenceId:old.start,cancelled:false,...(visible.get(seriesId)??old)};
        }
        posts.push([op,body.id]);
        assert.equal(op,'UpdateItem');
        if(onPost.has(body.id))return onPost.get(body.id)();
        visible.set(body.id,body.times);
        return {id:body.id+'-occ',slotStatus:'verified'};
      },
    });
    Object.assign(api,{cacheDir:dir,E:ctx.Ews,meet:ctl,ensure:async()=>{}});
    return {ctl,fault:code=>new ctx.Ews.Fault(code),seed:next=>api.saveJournal(box,next),
      read:()=>api.readJournal(box),state:async()=>({...await api.journalState(box)}),
      async submit(id,throughAPI=false){
        const {token}=await ctl.occPreview(box.key,id,draft);
        return throughAPI?api.meetCall('confirm',token):ctl.confirm(token);
      },
      alias:id=>ctl.guard(box,id,1),sig:id=>ctl.sig(box,id,'master-key',1,change,draft.audience),
      pending:async()=>Array.from(await ctl.occPending(box.key),entry=>({...entry})),
      recover:id=>ctl.occRecover(box.key,id,1,date)};
  }
  return {boot,bytes,entries,singleFile,oversize,writes,posts,visible,onPost,
    advanceTo:time=>{clock=time;},jsonReads:()=>jsonReads,
    files:()=>fs.readdir(dir),filename:basename(file)};
}

test('Ровно 1 МиБ допустим, рост на диске запрещён до POST, в том числе после перезапуска',async t=>{
  const h=await stand(t),first=h.boot(),seed=atLimit({});
  await first.seed(seed);
  const before=await h.bytes();
  await h.singleFile(limit);
  assert.deepEqual(await first.state(),{pending:0,unverified:0,journalError:false});
  await assert.rejects(first.submit('target'),{code:'JournalFull',message:'JournalFull'});
  await assert.rejects(first.submit('target',true),{
    name:'Error',message:'Локальный журнал заполнен. Отправка заблокирована.',
  });
  const restarted=h.boot();
  await assert.rejects(restarted.submit('target'),{code:'JournalFull',message:'JournalFull'});
  assert.deepEqual(h.posts,[]);
  assert.equal(h.writes.length,1);
  assert.deepEqual(await h.bytes(),before);
  await h.singleFile(limit);

  // Имитируем уже выросший файл: причина чтения, не повреждение JSON.
  await h.oversize();
  const oversized=await h.bytes(),reads=h.jsonReads();
  await assert.rejects(restarted.read(),{code:'JournalFull',message:'JournalFull'});
  assert.deepEqual(await restarted.state(),{pending:0,unverified:0,journalError:true,journalErrorKind:'read'});
  await assert.rejects(restarted.submit('target'),{code:'JournalFull'});
  assert.equal(h.jsonReads(),reads,'отказ до разбора JSON');
  assert.deepEqual(h.posts,[]);
  assert.equal(h.writes.length,1);
  assert.deepEqual(await h.bytes(),oversized);
  assert.deepEqual(await h.files(),[h.filename]);
});

test('Вытеснение старых квитанций освобождает место, но сохраняет блокировку до восстановления',async t=>{
  const h=await stand(t,boundary-1),first=h.boot(),id='locked',alias=first.alias(id);
  h.onPost.set(id,()=>{throw first.fault('Timeout');});
  await assert.rejects(first.submit(id),{code:'OccurrenceUncertain'});
  const pending=(await h.entries())[alias];
  assert.equal(pending.state,'pending');
  assert.equal(pending.at,boundary-1);
  assert.deepEqual(h.posts,[['UpdateItem',id]]);

  h.advanceTo(now);
  const seed=atLimit({[alias]:pending,[expiredKey]:{...receipt(boundary-1),title:'я'.repeat(1024)}});
  await first.seed(seed);
  await h.singleFile(limit);
  assert.deepEqual({...await first.submit('other')},{accepted:true,verified:true,duplicate:false});
  const after={[alias]:pending,[freshKey]:seed[freshKey],[first.sig('other')]:receipt(now)};
  assert.deepEqual(await h.entries(),after);
  assert.ok((await h.bytes()).length<limit);
  await h.singleFile();

  const before=await h.bytes(),writes=h.writes.length,restarted=h.boot();
  assert.notEqual(restarted.ctl.session,first.ctl.session);
  for(const app of [first,restarted]){
    assert.deepEqual(await app.pending(),[{id,index:1,date,kind:'occChange',title:'Серия '+id,at:boundary-1}]);
    await assert.rejects(app.submit(id),{code:'OccurrenceUncertain'});
  }
  assert.deepEqual(h.posts,[['UpdateItem',id],['UpdateItem','other']]);
  assert.equal(h.writes.length,writes);
  assert.deepEqual(await h.bytes(),before);

  // Сервер начинает показывать результат первого POST. Восстановление только читает SOAP.
  h.visible.set(id,change);
  assert.deepEqual({...await restarted.recover(id)},{applied:true,verified:true});
  assert.deepEqual(await restarted.pending(),[]);
  delete after[alias];
  assert.deepEqual(await h.entries(),{...after,[first.sig(id)]:receipt(now)});
  assert.deepEqual(h.posts,[['UpdateItem',id],['UpdateItem','other']]);
  await h.singleFile();
});

test('Ниже 1 МиБ непросроченные квитанции не вытесняются',async t=>{
  const h=await stand(t),app=h.boot();
  const seed={[freshKey]:receipt(boundary),['d'.repeat(64)]:{...receipt(now),verified:false}};
  await app.seed(seed);
  assert.deepEqual({...await app.submit('target')},{accepted:true,verified:true,duplicate:false});
  assert.deepEqual(await h.entries(),{...seed,[app.sig('target')]:receipt(now)});
  assert.deepEqual(h.posts,[['UpdateItem','target']]);
  assert.ok((await h.bytes()).length<limit);
  await h.singleFile();
});

test('JournalFull при очистке pending не подменяет отказ Exchange',async t=>{
  const h=await stand(t),app=h.boot(),serverError=app.fault('ErrorAccessDenied');
  let before;
  h.onPost.set('target',async()=>{
    // Внешний рост между POST и очисткой: JSON остаётся корректным.
    await h.oversize();
    before=await h.bytes();
    throw serverError;
  });
  await assert.rejects(app.submit('target'),e=>{
    assert.equal(e,serverError);
    assert.equal(e.code,'ErrorAccessDenied');
    assert.equal(e.message,'ErrorAccessDenied');
    assert.equal(e.cause?.code,'JournalFull');
    assert.equal(e.cause?.message,'JournalFull');
    return true;
  });
  assert.deepEqual(h.posts,[['UpdateItem','target']]);
  assert.equal(h.writes.length,1);
  assert.deepEqual(await h.bytes(),before);
  assert.equal((await h.entries())[app.alias('target')].state,'pending');
  assert.deepEqual(await h.files(),[h.filename]);
});
