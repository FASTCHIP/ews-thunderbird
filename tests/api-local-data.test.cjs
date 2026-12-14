/* local data lifecycle: restore status, inventory, safe forget, reconcile keeps journal */
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {join}=require('node:path');
const {runInNewContext}=require('node:vm');

const HASH='a'.repeat(64), OTHER='b'.repeat(64);
const DAY=86400000;

function makeFs(){
  const files=new Map(),meta=new Map();
  const norm=p=>String(p).replace(/\\/g,'/').replace(/\/+$/,'');
  const put=(p,data,t)=>{const n=norm(p);const buf=Buffer.isBuffer(data)?data:ArrayBuffer.isView(data)?Buffer.from(data.buffer,data.byteOffset,data.byteLength):data instanceof ArrayBuffer?Buffer.from(data):Buffer.from(String(data));files.set(n,buf);meta.set(n,{size:buf.length,lastModified:t||Date.now()});return n;};
  const api={
    exists:p=>files.has(norm(p)),
    stat:async p=>{const n=norm(p);if(!files.has(n))throw Object.assign(new Error('NOENT '+p),{name:'NotFoundError'});return {...meta.get(n)};},
    readJSON:async p=>{const n=norm(p);if(!files.has(n))throw Object.assign(new Error('NOENT '+p),{name:'NotFoundError'});return JSON.parse(files.get(n).toString('utf8'));},
    read:async p=>{const n=norm(p);if(!files.has(n))throw Object.assign(new Error('NOENT '+p),{name:'NotFoundError'});return files.get(n);},
    write:async(p,data)=>{put(p,data);},
    writeJSON:async(p,o)=>{put(p,JSON.stringify(o));},
    remove:async(p,opts)=>{const n=norm(p);if(!files.has(n)){if(opts&&opts.ignoreAbsent)return;throw Object.assign(new Error('NOENT '+p),{name:'NotFoundError'});}files.delete(n);meta.delete(n);},
    getChildren:async dir=>{const d=norm(dir)+'/';if(!dirExists(dir))throw Object.assign(new Error('NOENT '+dir),{name:'NotFoundError'});return [...files.keys()].filter(x=>x.startsWith(d)&&!x.slice(d.length).includes('/'));},
    makeDirectory:async()=>{},
  };
  const dirs=new Set();
  function dirExists(dir){const d=norm(dir);if(dirs.has(d))return true;const pre=d+'/';return [...files.keys()].some(x=>x.startsWith(pre));}
  return {api,put,del:p=>{const n=norm(p);files.delete(n);meta.delete(n);},has:p=>files.has(norm(p)),dirs};
}

function load(fs){
  const src=readFileSync(process.env.EWS_API_JS||join(__dirname,'../xpi/api.js'),'utf8');
  const code=src.replace('this.ewsReader=class extends ExtensionCommon.ExtensionAPI {','var Api=class {');
  const PathUtils={
    profileDir:'/profile',
    join:(...p)=>p.map(String).filter(x=>x!=='').join('/').replace(/\/{2,}/g,'/'),
  };
  const w={closed:false,TextEncoder,DOMParser:class{}};
  const calStub={manager:{getCalendars:()=>[],registerCalendarProvider(){},unregisterCalendar(){}},dtz:{floating:null},createDateTime:()=>{}};
  const msStub={accounts:{accounts:[]}};
  const ctx={
    console,
    IOUtils:fs.api,
    PathUtils,
    setTimeout,clearTimeout,
    ChromeUtils:{importESModule:()=>({
      ExtensionUtils:{ExtensionError:class ExtensionError extends Error{}},
      ExtensionCommon:{ExtensionAPI:class{},EventManager:class{api(){}}},
      ExtensionSupport:{},MailServices:msStub,cal:calStub,CalMemoryCalendar:class{},CalEvent:class{},CalAttendee:class{},MsgAuthPrompt:{},
    })},
    Services:{wm:{getMostRecentWindow:()=>w},io:{offline:false},appinfo:{version:'140.15.0'},vc:{compare:()=>-1},console:{logStringMessage(){}},logins:{}},
    Cc:{},Ci:{},Components:{Exception:m=>new Error(m)},
    MailServices:msStub,
    cal:calStub,
  };
  const out=runInNewContext(code+'\n;({Api,ReaderCalendar,TYPE})',ctx);
  return {...out,ctx,win:w,cal:calStub,ms:msStub};
}

function makeApi(fs,opts={}){
  const loaded=load(fs);
  const api=Object.create(loaded.Api.prototype);
  Object.assign(api,{bindings:new Map(),cacheQueues:new Map(),secrets:new Map(),closed:false,
    cacheDir:'/profile/ews-calendar-reader',
    E:{MAX:1000,Fault:class Fault extends Error{constructor(c){super('fault:'+c);this.name='Fault';this.code=c;}}},
    getConfig:()=>({endpoint:'https://mail.dept.invalid/EWS/Exchange.asmx',domains:['dept.invalid'],auth:'basic'}),
    ...opts});
  return {api,loaded};
}

function calObj(){
  return {mItems:Object.create(null),startBatch(){},endBatch(){},observers:{notify(){}},superCalendar:{id:'cal'},getProperty:()=>null};
}
function binding(hash=HASH,extra={}){
  const c=calObj();
  return {key:'ews-reader://mailbox/'+hash,hash,email:'alice@dept.invalid',auth:'basic',c,rows:[],last:0,status:'',ready:true,dead:false,backoff:0,...extra};
}
const journal=pending=>({version:1,owner:HASH,entries:Object.fromEntries(pending.map((e,i)=>[(i+1).toString(16).padStart(64,'0'),e]))});
const tick=async(n=8)=>{while(n--)await Promise.resolve();};

test('restore: снимок старше 30 суток даёт статус «Копия устарела», файл не удаляется',async()=>{
  const fs=makeFs(),{api}=makeApi(fs),b=binding();
  fs.put(api.cacheFile(b),JSON.stringify({schema:2,owner:HASH,rows:[],at:Date.now()-40*DAY}));
  await api.restore(b);
  assert.equal(b.status.startsWith('Копия устарела ('),true,'status='+b.status);
  assert.equal(b.status.includes('40 дн.'),true,'status='+b.status);
  assert.equal(fs.has(api.cacheFile(b)),true,'снимок не должен удаляться');
});

test('restore: свежий снимок остаётся «Последняя копия»',async()=>{
  const fs=makeFs(),{api}=makeApi(fs),b=binding();
  fs.put(api.cacheFile(b),JSON.stringify({schema:2,owner:HASH,rows:[],at:Date.now()-3600000}));
  await api.restore(b);
  assert.equal(b.status,'Последняя копия');
});

test('localInventory: активный ящик отдаёт размеры и состояние журнала без ложного journalError',async()=>{
  const fs=makeFs(),{api}=makeApi(fs),b=binding();
  api.bindings.set(b.key,b);
  fs.put(api.cacheFile(b),'x'.repeat(100));
  fs.put(api.journalFile(b),JSON.stringify(journal([{state:'pending',at:1},{state:'sent',verified:false,at:2},{state:'sent',verified:true,at:3}])));
  const inv=await api.localInventory();
  assert.equal(inv.mailboxes.length,1);
  const m=inv.mailboxes[0];
  assert.equal(m.key,b.key);
  assert.equal(m.cacheBytes,100);
  assert.equal(m.journalBytes>0,true);
  assert.equal(m.pending,1);
  assert.equal(m.unverified,1);
  assert.equal(m.journalError,false,'journalState обязан читать журнал через контроллер, а не падать');
  assert.equal(inv.orphans.length,0);
  assert.equal(typeof m.cacheAgeMs,'number');
});

test('localInventory: чужие файлы попадают в orphans, битый журнал помечается error',async()=>{
  const fs=makeFs(),{api}=makeApi(fs),b=binding();
  api.bindings.set(b.key,b);
  fs.put(api.cacheFile(b),'{}');
  fs.put('/profile/ews-calendar-reader/'+OTHER+'.sendlog',JSON.stringify({version:1,owner:OTHER,entries:{[ 'c'.repeat(64)]:{state:'pending',at:1}}}));
  fs.put('/profile/ews-calendar-reader/'+ 'd'.repeat(64)+'.sendlog','{not json');
  const inv=await api.localInventory();
  const good=inv.orphans.find(o=>o.file===OTHER+'.sendlog');
  const bad=inv.orphans.find(o=>o.file==='d'.repeat(64)+'.sendlog');
  assert.equal(good.pending,1);
  assert.equal(good.error,false);
  assert.equal(bad.error,true);
  assert.equal(bad.pending,0);
  assert.equal(inv.mailboxes.length,1,'активный ящик не должен попадать в orphans');
});

test('localInventory: без каталога возвращает пустые списки без исключения',async()=>{
  const fs=makeFs(),{api}=makeApi(fs);
  const inv=await api.localInventory();
  assert.equal(inv.mailboxes.length,0);
  assert.equal(inv.orphans.length,0);
});

test('forgetLocal: незавершённый журнал отклоняет удаление и оба файла остаются',async()=>{
  const fs=makeFs(),{api}=makeApi(fs),b=binding();
  api.bindings.set(b.key,b);
  fs.put(api.cacheFile(b),'{}');
  fs.put(api.journalFile(b),JSON.stringify(journal([{state:'pending',at:1}])));
  await assert.rejects(()=>api.forgetLocal(b.key),/незавершённые операции: 1/);
  assert.equal(fs.has(api.cacheFile(b)),true,'снимок не должен исчезнуть при отказе');
  assert.equal(fs.has(api.journalFile(b)),true,'журнал не должен исчезнуть при отказе');
});

test('forgetLocal с force удаляет оба файла при незавершённом журнале',async()=>{
  const fs=makeFs(),{api}=makeApi(fs),b=binding();
  api.bindings.set(b.key,b);
  fs.put(api.cacheFile(b),'{}');
  fs.put(api.journalFile(b),JSON.stringify(journal([{state:'pending',at:1}])));
  const r=await api.forgetLocal(b.key,{force:true});
  assert.equal(r.pending,1);
  assert.equal(r.removed.length,2);
  assert.equal(fs.has(api.cacheFile(b)),false);
  assert.equal(fs.has(api.journalFile(b)),false);
});

test('forgetLocal: подтверждённый журнал удаляется без force, kept пуст',async()=>{
  const fs=makeFs(),{api}=makeApi(fs),b=binding();
  api.bindings.set(b.key,b);
  fs.put(api.cacheFile(b),'{}');
  fs.put(api.journalFile(b),JSON.stringify(journal([{state:'sent',verified:true,at:1}])));
  const r=await api.forgetLocal(b.key);
  assert.equal(r.pending,0);
  assert.equal(r.kept.length,0);
  assert.equal(fs.has(api.cacheFile(b)),false);
  assert.equal(fs.has(api.journalFile(b)),false);
});

test('forgetLocal: повреждённый журнал требует подтверждения',async()=>{
  const fs=makeFs(),{api}=makeApi(fs),b=binding();
  api.bindings.set(b.key,b);
  fs.put(api.cacheFile(b),'{}');
  fs.put(api.journalFile(b),'{broken');
  await assert.rejects(()=>api.forgetLocal(b.key),{message:'Журнал отправки не удалось прочитать: удаление требует подтверждения.'});
  assert.equal(fs.has(api.journalFile(b)),true);
});

function unreadableJournal(method){
  const fs=makeFs(),{api}=makeApi(fs),b=binding();
  api.bindings.set(b.key,b);
  const cache=api.cacheFile(b),log=api.journalFile(b);
  fs.put(cache,'{}');
  fs.put(log,JSON.stringify(journal([{state:'sent',verified:true,at:1}])));
  const original=fs.api[method],error=new Error('I/O: '+method);
  fs.api[method]=(path,...args)=>{
    if(path!==log)return original(path,...args);
    if(method==='exists')throw error;
    return Promise.reject(error);
  };
  return {fs,api,b,cache,log};
}

for(const method of ['exists','stat','readJSON']){
  test('forgetLocal: сбой '+method+' журнала требует force и сохраняет оба файла',async()=>{
    const {fs,api,b,cache,log}=unreadableJournal(method);
    await assert.rejects(()=>api.forgetLocal(b.key),{message:'Журнал отправки не удалось прочитать: удаление требует подтверждения.'});
    assert.equal(fs.has(cache),true,'снимок не должен исчезнуть при отказе');
    assert.equal(fs.has(log),true,'журнал не должен исчезнуть при отказе');
    const r=await api.forgetLocal(b.key,{force:true});
    assert.deepEqual(Array.from(r.removed).sort(),[cache,log].sort());
    assert.equal(r.kept.length,0);
    assert.equal(fs.has(cache),false);
    assert.equal(fs.has(log),false);
  });
}

for(const kind of ['снимка','журнала']){
  test('forgetLocal с force: при нечитаемом журнале сбой удаления '+kind+' возвращается отдельно',async()=>{
    const {fs,api,b,cache,log}=unreadableJournal('readJSON');
    const target=kind==='снимка'?cache:log,error=new Error('I/O: remove '+target),remove=fs.api.remove;
    fs.api.remove=async(path,opts)=>{
      if(path===target)throw error;
      return remove(path,opts);
    };
    await assert.rejects(()=>api.forgetLocal(b.key,{force:true}),e=>e===error);
    assert.equal(fs.has(cache),target===cache);
    assert.equal(fs.has(log),true);
    assert.notEqual(b.status,'Локальные данные удалены');
  });
}

test('forgetLocal с force: ошибка ожидаемой записи снимка не считается успешным удалением',async()=>{
  const {fs,api,b,cache,log}=unreadableJournal('readJSON');
  const error=new Error('I/O: write '+cache),write=fs.api.write;
  fs.api.write=async(path,...args)=>{
    if(path===cache)throw error;
    return write(path,...args);
  };
  // forgetLocal не пишет снимок сам, но ждёт уже запущенную операцию.
  b.running=fs.api.write(cache,'{}');
  await assert.rejects(()=>api.forgetLocal(b.key,{force:true}),e=>e===error);
  assert.equal(fs.has(cache),true);
  assert.equal(fs.has(log),true);
  assert.notEqual(b.status,'Локальные данные удалены');
});

test('forgetLocal: неизвестный или отключённый ящик отклоняется, файлы не трогаются',async()=>{
  const fs=makeFs(),{api}=makeApi(fs),b=binding();
  api.bindings.set(b.key,b);
  fs.put(api.cacheFile(b),'{}');
  fs.put(api.journalFile(b),JSON.stringify(journal([])));
  await assert.rejects(()=>api.forgetLocal('ews-reader://mailbox/'+OTHER),/недоступен/);
  b.dead=true;
  await assert.rejects(()=>api.forgetLocal(b.key),/недоступен/);
  assert.equal(fs.has(api.cacheFile(b)),true);
  assert.equal(fs.has(api.journalFile(b)),true);
});

test('reconcile: удалённая учётная запись убирает снимок, но НЕ стирает журнал отправки',async()=>{
  const fs=makeFs(),{api,loaded}=makeApi(fs);
  const removed=[];
  const obj={type:loaded.TYPE,uri:{spec:'ews-reader://mailbox/'+HASH},wrappedJSObject:undefined,mItems:Object.create(null),
    getProperty:n=>n==='ews.reader.accounts'?'account1':null};
  loaded.cal.manager.getCalendars=()=>[obj];
  loaded.cal.manager.unregisterCalendar=o=>removed.push(o);
  fs.put('/profile/ews-calendar-reader/'+HASH+'.json','{}');
  fs.put('/profile/ews-calendar-reader/'+HASH+'.sendlog',JSON.stringify(journal([{state:'pending',at:1}])));
  api.reconcile(false);
  await tick(20);
  assert.equal(removed.length,1,'календарь должен быть снят с регистрации');
  assert.equal(fs.has('/profile/ews-calendar-reader/'+HASH+'.json'),false,'снимок удаляется');
  assert.equal(fs.has('/profile/ews-calendar-reader/'+HASH+'.sendlog'),true,'журнал хранится до явного forgetLocal');
});

const ORPHAN='e'.repeat(64);
const orphanPath=(kind='json')=>'/profile/ews-calendar-reader/'+ORPHAN+'.'+kind;

test('forgetOrphan: недопустимые имена отклоняются, файлы не трогаются',async()=>{
  const fs=makeFs(),{api}=makeApi(fs);
  fs.put(orphanPath(),'{}');
  for(const bad of ['../'+ORPHAN+'.json','/tmp/'+ORPHAN+'.json','A'.repeat(64)+'.json',
    ORPHAN.slice(0,63)+'.json',ORPHAN+'.txt',ORPHAN,'',null,'..\\'+ORPHAN+'.json',
    'aAbB'.repeat(16)+'.json','g'.repeat(64)+'.json',ORPHAN.toUpperCase()+'.json']){
    await assert.rejects(()=>api.forgetOrphan(bad),/Недопустимое имя/,'должно отклоняться: '+JSON.stringify(bad));
  }
  assert.equal(fs.has(orphanPath()),true,'снимок не должен исчезнуть при отказе');
});

test('forgetOrphan: непроверенная отправка (sent без verified) тоже требует force',async()=>{
  const fs=makeFs(),{api}=makeApi(fs);
  fs.put(orphanPath('sendlog'),JSON.stringify({version:1,owner:ORPHAN,entries:{[ 'c'.repeat(64)]:{state:'sent',verified:false,at:1},[ 'd'.repeat(64)]:{state:'sent',verified:true,at:2}}}));
  await assert.rejects(()=>api.forgetOrphan(ORPHAN+'.sendlog'),/незавершённые операции: 1/);
  assert.equal(fs.has(orphanPath('sendlog')),true);
  const r=await api.forgetOrphan(ORPHAN+'.sendlog',{force:true});
  assert.equal(r.unverified,1);
  assert.equal(fs.has(orphanPath('sendlog')),false);
});

test('forgetOrphan: файл активного ящика не удаляется через чужой путь',async()=>{
  const fs=makeFs(),{api}=makeApi(fs),b=binding();
  api.bindings.set(b.key,b);
  fs.put(api.cacheFile(b),'{}');
  fs.put(api.journalFile(b),JSON.stringify(journal([{state:'pending',at:1}])));
  await assert.rejects(()=>api.forgetOrphan(HASH+'.json'),/подключённому ящику/);
  await assert.rejects(()=>api.forgetOrphan(HASH+'.sendlog',{force:true}),/подключённому ящику/);
  assert.equal(fs.has(api.cacheFile(b)),true);
  assert.equal(fs.has(api.journalFile(b)),true);
});

test('forgetOrphan: снимок удалённой учётки удаляется без подтверждения',async()=>{
  const fs=makeFs(),{api}=makeApi(fs);
  fs.put(orphanPath(),'{}');
  const r=await api.forgetOrphan(ORPHAN+'.json');
  assert.equal(r.pending,0);
  assert.equal(r.removed.length,1);
  assert.equal(fs.has(orphanPath()),false);
});

test('forgetOrphan: незавершённый чужой журнал требует force',async()=>{
  const fs=makeFs(),{api}=makeApi(fs);
  fs.put(orphanPath('sendlog'),JSON.stringify({version:1,owner:ORPHAN,entries:{[ 'c'.repeat(64)]:{state:'pending',at:1}}}));
  await assert.rejects(()=>api.forgetOrphan(ORPHAN+'.sendlog'),/незавершённые операции: 1/);
  assert.equal(fs.has(orphanPath('sendlog')),true,'журнал не удаляется без подтверждения');
  const r=await api.forgetOrphan(ORPHAN+'.sendlog',{force:true});
  assert.equal(r.pending,1);
  assert.equal(fs.has(orphanPath('sendlog')),false);
});

test('forgetOrphan: повреждённый чужой журнал требует force и не считается пустым',async()=>{
  const fs=makeFs(),{api}=makeApi(fs);
  fs.put(orphanPath('sendlog'),'{broken');
  await assert.rejects(()=>api.forgetOrphan(ORPHAN+'.sendlog'),{message:'Журнал отправки не удалось прочитать: удаление требует подтверждения.'});
  assert.equal(fs.has(orphanPath('sendlog')),true);
  await api.forgetOrphan(ORPHAN+'.sendlog',{force:true});
  assert.equal(fs.has(orphanPath('sendlog')),false);
});

test('forgetOrphan: уже отсутствующий файл не считается ошибкой',async()=>{
  const fs=makeFs(),{api}=makeApi(fs);
  const r=await api.forgetOrphan(ORPHAN+'.sendlog');
  assert.equal(r.removed.length,0);
  assert.equal(r.pending,0);
});

test('forgetOrphan: повторное удаление после успеха идемпотентно',async()=>{
  const fs=makeFs(),{api}=makeApi(fs);
  fs.put(orphanPath(),'{}');
  await api.forgetOrphan(ORPHAN+'.json');
  const again=await api.forgetOrphan(ORPHAN+'.json');
  assert.equal(again.removed.length,0,'второй вызов ничего не удаляет и не бросает');
  assert.equal(fs.has(orphanPath()),false);
});
test('cacheCoverage: допустимое покрытие нормализуется, недопустимое даёт null',async()=>{
  const fs=makeFs(),{loaded}=makeApi(fs);
  const ok=loaded.ctx.cacheCoverage({from:1,to:2,covered:[{from:1,to:2}],complete:true,calls:3});
  assert.equal(ok.from,1);assert.equal(ok.to,2);assert.equal(ok.complete,true);assert.equal(ok.calls,3);
  assert.equal(ok.covered.length,1);
  for(const bad of [null,{},{from:1,to:2,covered:'x'},{from:1,to:2,covered:[{from:2,to:1}]},{from:NaN,to:2,covered:[]},{from:1,to:2,covered:[{from:1,to:Infinity}]}])assert.equal(loaded.ctx.cacheCoverage(bad),null,JSON.stringify(bad));
  const partial=loaded.ctx.cacheCoverage({from:1,to:2,covered:[],complete:false});
  assert.equal(partial.complete,false);assert.equal(partial.calls,0);
});

test('restore: покрытие берётся из снимка, битое покрытие не отбрасывает строки',async()=>{
  const fs=makeFs(),{api}=makeApi(fs),b=binding();
  fs.put(api.cacheFile(b),JSON.stringify({schema:2,owner:HASH,at:Date.now(),rows:[],coverage:{from:10,to:20,covered:[{from:10,to:20}],complete:true,calls:1}}));
  await api.restore(b);
  assert.equal(b.coverage.from,10);assert.equal(b.coverage.to,20);assert.equal(b.coverage.complete,true);
  const b2=binding();
  fs.put(api.cacheFile(b2),JSON.stringify({schema:2,owner:HASH,at:Date.now(),rows:[],coverage:{from:'x',to:20,covered:[]}}));
  await api.restore(b2);
  assert.equal(b2.coverage,null,'битое покрытие — неизвестность, а не «полностью загружено»');
  assert.equal(b2.status,'Последняя копия','строки при этом принимаются');
});

test('syncFor: покрытие пишется в снимок и отдаётся inspect() вместе со временем проверки',async()=>{
  const fs=makeFs(),{api,loaded}=makeApi(fs),b=binding(HASH,{auth:'system'});
  const now=Date.parse('2026-12-12T12:00:00Z');
  loaded.ctx.Date=class extends Date{static now(){return now;}};
  loaded.cal.dtz.defaultTimezone={tzid:'UTC'};
  api.bindings.set(b.key,b);
  api.cfg={endpoint:'https://mail.dept.invalid/EWS/Exchange.asmx',domains:['dept.invalid'],auth:'system'};
  api.managed=false;api.viewError='';api.ensure=async()=>{};
  const cov={from:100,to:200,covered:[{from:100,to:200}],complete:true,calls:2};
  api.E.snapshot=async()=>({rows:[],coverage:cov});
  api.call=async()=>'';
  const inspect=api.getAPI({}).ewsReader.inspect;
  assert.equal((await inspect()).calendars[0].lastCheckedAt,0);
  await api.syncFor(b.key,true);
  const saved=await fs.api.readJSON(api.cacheFile(b));
  assert.equal(saved.coverage.from,100);assert.equal(saved.coverage.complete,true);
  assert.equal(saved.at,now);
  assert.equal(Object.hasOwn(saved,'lastCheckedAt'),false);
  assert.equal(b.coverage.complete,true,'покрытие доступно без повторного чтения файла');
  const {calendars}=await inspect();
  assert.deepEqual(Array.from(calendars,calendar=>({...calendar})),[{
    key:b.key,mail:b.email,auth:'system',status:'Синхронизировано',last:now,lastCheckedAt:now,count:0,coverage:cov,
    pending:0,unverified:0,journalError:false,refreshInterval:0,
  }]);
  await api.clearCache(b.key);
  assert.equal(b.coverage,null,'очистка копии снимает и покрытие');
});
