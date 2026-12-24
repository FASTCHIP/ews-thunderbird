/* Восстановление экземпляра: реальные контроллер и clearCache, SOAP и файлы только в памяти. */
'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const {readFileSync}=require('node:fs');
const {createContext,runInContext,runInNewContext}=require('node:vm');

class Fault extends Error{constructor(code){super(code);this.code=code;}}
const date='2026-12-14',index=2,audience='SendToAllAndSaveCopy';
const times=hour=>({start:`${date}T${hour}:00:00.000Z`,end:`${date}T${hour}:30:00.000Z`});
const old=times('09'),change=times('10');
const hash=value=>createHash('sha256').update(value).digest('hex');
const aliasFor=(key,item)=>hash(JSON.stringify(['occ-lock-v1',key,item,index]));
const folderReads=['GetFolder','GetFolder','GetItem'];
const recoveryReads=[...folderReads,'GetItem','GetItem'];
const apiPath='xpi/api.js',apiSource=readFileSync(apiPath,'utf8');
const sources=['zones.js','core.js','recurrence.js','meeting-controller.js','organizer-controller.js','occurrence-controller.js']
  .map(name=>{const filename='xpi/'+name;return [readFileSync(filename,'utf8'),{filename}];});

function setup(afterPost=change){
  const files=new Map(),reads=[],saves=[],refreshes=[],soap=[];
  const {ewsReader:Api}=runInNewContext(apiSource+'\n;this',{
    ChromeUtils:{importESModule:()=>({ExtensionUtils:{ExtensionError:class extends Error{}},
      ExtensionCommon:{ExtensionAPI:class{}}})},
    PathUtils:{join:(...parts)=>parts.join('/')},
    Services:{wm:{getMostRecentWindow:()=>({TextEncoder})}},
    IOUtils:{
      exists:async path=>files.has(path),
      stat:async path=>({size:files.get(path).length}),
      async readJSON(path){reads.push(path);return JSON.parse(files.get(path).toString('utf8'));},
      async write(path,bytes){saves.push(path);files.set(path,Buffer.from(bytes));},
      async remove(path){files.delete(path);},
    },
  },{filename:apiPath});
  const binding=email=>({key:email,email,hash:hash(email),ready:true,gen:0,rows:[{id:'o2'}],
    sync:{syncState:'cursor'},last:1,coverage:{from:1,to:2},
    c:{mItems:{o2:{id:'o2'}},getProperty:()=>false,startBatch(){},endBatch(){},observers:{notify(){}}}});
  const a=binding('a@dept.invalid'),b=binding('b@dept.invalid');
  const api=Object.assign(Object.create(Api.prototype),{closed:false,cacheDir:'cache',cacheQueues:new Map(),
    bindings:new Map([[a.key,a]]),E:{Fault}});
  const master={id:'m1',ck:'mk1',folder:'cal-primary',itemType:'RecurringMaster',uid:'u1',subject:'Планёрка',
    start:'2026-12-07T09:00:00.000Z',end:'2026-12-07T09:30:00.000Z',startTz:'UTC',allDay:false,cancelled:false,
    organizer:a.email,guests:['guest@dept.invalid'],
    recurrence:{type:'Weekly',interval:1,days:['Monday'],firstDay:'Monday',range:{kind:'none',start:'2026-12-07'}}};
  let serverTimes=old,tokens=0;
  const occurrence=()=>({id:'o2',ck:'ok2',folder:master.folder,itemType:'Occurrence',seriesId:master.id,
    recurrenceId:old.start,uid:master.uid,organizer:master.organizer,cancelled:false,...serverTimes});
  const OrganizerWire={detailXml:id=>({id}),detail:(_parser,d)=>({id:d.id,ck:d.ck,uid:d.uid,
    type:d.itemType,folder:d.folder,org:d.organizer,mine:'Organizer',allDay:false,meeting:true,sent:true,
    cancelled:d.cancelled,complete:true,modify:true,att:master.guests.map(email=>({email,role:'Required'}))})};
  const ctx=createContext({Ews:{Fault},OrganizerWire,Intl,URL,MeetingWire:{
    folderRequest:(_folder,owner)=>({owner}),parseFolder:(_parser,value)=>value,
    seriesRequest:id=>({id}),series:(_parser,value)=>value,
    occurrenceReadRequest:(id,ck,index)=>({id,ck,index}),occurrenceRead:(_parser,value)=>value,
    occurrenceChange:(id,ck,index,change,audience)=>({id,ck,index,change,audience}),
  }});
  for(const [source,options] of sources)runInContext(source,ctx,options);
  const path=box=>api.journalFile(box),bytes=(box=a)=>Buffer.from(files.get(path(box)));
  const journal=box=>JSON.parse(bytes(box).toString('utf8')).entries;
  // Только для подмены входных данных: не считаем подготовку фикстуры сохранением контроллера.
  const seed=(box,entries)=>files.set(path(box),Buffer.from(JSON.stringify({version:1,owner:box.hash,entries})));
  const host={binding:key=>api.bindings.get(key),offline:()=>false,ownerStillMatches:()=>true,
    credentials:async()=>null,parser:()=>null,uuid:()=>`token-${++tokens}`,hash,
    readJournal:box=>api.readJournal(box),saveJournal:(box,entries)=>api.saveJournal(box,entries),
    refresh:key=>refreshes.push(key),
    async call(box,_auth,op,body){
      soap.push({box,op});
      assert.equal(box,a);
      if(op==='GetFolder')return master.folder;
      if(op==='GetItem'){
        if(body.index!==undefined){assert.deepEqual({...body},{id:master.id,ck:master.ck,index});return occurrence();}
        if(body.id===master.id)return {...master};
        assert.equal(body.id,'o2');return occurrence();
      }
      assert.equal(op,'UpdateItem');
      assert.deepEqual({...body,change:{...body.change}},{id:master.id,ck:master.ck,index,change,audience});
      serverTimes=afterPost;
      throw new Fault('ECONNRESET');
    },
  };
  const newController=()=>new ctx.OccurrenceController(host),ctl=api.meet=newController();
  const alias=aliasFor(a.key,master.id),cache=api.cacheFile(a);
  files.set(cache,Buffer.from(JSON.stringify({rows:a.rows,sync:a.sync})));
  return {a,b,api,ctl,newController,master,alias,cache,files,path,bytes,journal,seed,
    setServerTimes:value=>{serverTimes=value;},
    preview:(controller=ctl)=>controller.occPreview(a.key,master.id,{date,change,audience}),
    recover:(box=a,controller=ctl)=>controller.occRecover(box.key,master.id,index,date),
    mark:()=>({soap:soap.length,reads:reads.length,saves:saves.length,refreshes:refreshes.length}),
    effects(from,{ops=[],post=0,read=[],save=[],refresh=[]}={}){
      const calls=soap.slice(from.soap);
      assert.equal(calls.filter(({op})=>!['GetItem','GetFolder'].includes(op)).length,post,'SOAP POST записи');
      assert.deepEqual(calls.map(({op})=>op),ops);
      assert.deepEqual(reads.slice(from.reads),read.map(path));
      assert.deepEqual(saves.slice(from.saves),save.map(path));
      assert.deepEqual(refreshes.slice(from.refreshes),refresh.map(box=>box.key));
    },
  };
}

async function loseResponse(h){
  const {token}=await h.preview(),from=h.mark();
  await assert.rejects(h.ctl.confirm(token),{code:'OccurrenceUncertain'});
  // Перед новой отправкой — ещё полные детали экземпляра и мастера. Не при восстановлении.
  h.effects(from,{ops:[...recoveryReads,'GetItem','GetItem','UpdateItem'],post:1,save:[h.a],refresh:[h.a]});
  const entries=h.journal(),rec=entries[h.alias];
  assert.deepEqual(Object.keys(entries),[h.alias]);
  assert.equal(rec.state,'pending');
  assert.equal(rec.orgOp,'occChange');
  assert.equal(rec.session,h.ctl.session);
  assert.ok(rec.sig&&rec.sig!==h.alias);
  return rec;
}

function assertReceipt(h,sig){
  const entries=h.journal(),{at}=entries[sig];
  assert.ok(Number.isFinite(at));
  assert.deepEqual(entries,{[sig]:{state:'sent',at,verified:true}});
}

// Мутации: очистка .sendlog вместе с кэшем, доверие к снимку вместо чтения или повторный UpdateItem.
for(const [label,serverTimes,outcome] of [
  ['целевое время',change,{applied:true,verified:true}],
  ['исходное время',old,{applied:false,retry:true}],
  ['сторонний сдвиг',times('11'),null],
])test(`после очистки кэша: ${label}`,async()=>{
  const h=setup(),rec=await loseResponse(h),pending=h.bytes(),from=h.mark();
  await h.api.clearCache(h.a.key);
  h.effects(from);
  assert.equal(h.files.has(h.cache),false);
  assert.equal(h.a.gen,1);
  assert.equal(h.a.rows.length,0);
  assert.equal(h.a.sync,undefined);
  assert.deepEqual(h.bytes(),pending);
  h.setServerTimes(serverTimes);
  if(outcome)assert.deepEqual({...await h.recover()},outcome);
  else await assert.rejects(h.recover(),{code:'OccurrenceUncertain'});
  h.effects(from,{ops:recoveryReads,read:outcome?[h.a,h.a]:[h.a],save:outcome?[h.a]:[],refresh:outcome?[h.a]:[]});
  if(outcome?.applied)assertReceipt(h,rec.sig);
  else if(outcome)assert.deepEqual(h.journal(),{});
  else assert.deepEqual(h.bytes(),pending);
});

// Мутация: выбор журнала исходного ящика или поиск произвольного pending вместо точного alias.
test('другой объект привязки и ключ не подхватывают исходное ожидание',async()=>{
  const h=setup(),rec=await loseResponse(h),original=h.bytes(),otherItem='m-other';
  h.seed(h.b,{[aliasFor(h.b.key,otherItem)]:{...rec,item:otherItem,sig:hash('other-command')}});
  const foreign=h.bytes(h.b),from=h.mark();
  h.api.bindings.delete(h.a.key);
  h.api.bindings.set(h.b.key,h.b);
  await assert.rejects(h.recover(h.b),{code:'NothingPending'});
  h.effects(from,{read:[h.b]});
  assert.deepEqual(h.bytes(h.b),foreign);
  assert.deepEqual(h.bytes(h.a),original);
});

// Мутации: игнорирование item или folder позволяет превратить ожидание чужой цели в квитанцию.
for(const [field,value,code,ops] of [['item','m-other','Stale',[]],['folder','cal-other','WrongFolder',folderReads]]){
  test(`подмена ${field} в записи: ${code} и исходное ожидание сохранено`,async()=>{
    const h=setup(),rec=await loseResponse(h);
    h.seed(h.a,{[h.alias]:{...rec,[field]:value}});
    const pending=h.bytes(),from=h.mark();
    try{
      // Подмена item отсекается Stale до чтения, подмена folder — проверкой folder в occState (WrongFolder).
      // Оба исхода обязаны сохранить pending и не выполнить записи; ожидание Stale для folder не выполняется.
      await assert.rejects(h.recover(),{code});
    }finally{
      h.effects(from,{ops,read:[h.a]});
      assert.deepEqual(h.bytes(),pending);
    }
  });
}

// Мутация: удаление проверки session из occSubmit разрешает повтор при исходном времени.
test('новый сеанс блокирует occSubmit, но может прочитать и восстановить старую запись',async()=>{
  const h=setup(old),rec=await loseResponse(h),pending=h.bytes(),next=h.newController();
  assert.notEqual(next.session,rec.session);
  const {token}=await h.preview(next),beforeSubmit=h.mark();
  await assert.rejects(next.confirm(token),{code:'OccurrenceUncertain'});
  h.effects(beforeSubmit,{read:[h.a,h.a]});
  assert.deepEqual(h.bytes(),pending);
  assert.equal(h.journal()[h.alias].session,rec.session);
  const beforeRecover=h.mark();
  // Известное ограничение: occRecover не сравнивает session и разрешает снять блокировку чтением.
  assert.deepEqual({...await h.recover(h.a,next)},{applied:false,retry:true});
  h.effects(beforeRecover,{ops:recoveryReads,read:[h.a,h.a],save:[h.a],refresh:[h.a]});
  assert.deepEqual(h.journal(),{});
});

// Мутация: оставленный pending или повторная запись SOAP/квитанции после уже подтверждённого результата.
test('повторное восстановление не пишет SOAP и оставляет квитанцию побайтно неизменной',async()=>{
  const h=setup(),rec=await loseResponse(h),first=h.mark();
  assert.deepEqual({...await h.recover()},{applied:true,verified:true});
  h.effects(first,{ops:recoveryReads,read:[h.a,h.a],save:[h.a],refresh:[h.a]});
  assertReceipt(h,rec.sig);
  const receipt=h.bytes(),second=h.mark();
  await assert.rejects(h.recover(),{code:'NothingPending'});
  h.effects(second,{read:[h.a]});
  assert.deepEqual(h.bytes(),receipt);
});
