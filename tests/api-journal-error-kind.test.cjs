const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {runInNewContext}=require('node:vm');

const source=readFileSync('xpi/api.js','utf8');
const HASH='a'.repeat(64), DIR='/profile/ews-calendar-reader', FILE=DIR+'/'+HASH+'.sendlog';
const KEY='ews-reader://mailbox/'+HASH;
const ioError=name=>Object.assign(new Error(name),{name});
const journal=entries=>JSON.stringify({version:1,owner:HASH,entries});
const valid=journal({
  ['b'.repeat(64)]:{state:'pending',at:1},
  ['c'.repeat(64)]:{state:'sent',at:2},
  ['d'.repeat(64)]:{state:'sent',verified:false,at:3},
  ['e'.repeat(64)]:{state:'sent',verified:true,at:4},
});

function load({text=valid,absent=false,existsError,statError,readError,disappears=false,size}={}){
  let present=!absent,now=10000;
  const calls=[];
  const IOUtils={
    async exists(path){
      calls.push(['exists',path]);
      if(existsError)throw ioError(existsError);
      return present;
    },
    async stat(path){
      calls.push(['stat',path]);
      if(statError)throw ioError(statError);
      if(disappears)present=false;
      return {size:size??Buffer.byteLength(text)};
    },
    async readJSON(path){
      calls.push(['readJSON',path]);
      if(!present)throw ioError('NotFoundError');
      if(readError)throw ioError(readError);
      return JSON.parse(text);
    },
  };
  const ctx={IOUtils,PathUtils:{join:(...parts)=>parts.join('/')},
    Date:class extends Date{static now(){return now;}},
    ChromeUtils:{importESModule:()=>({ExtensionCommon:{ExtensionAPI:class{}}})}};
  runInNewContext(source,ctx);
  const api=new ctx.ewsReader(),b={hash:HASH,c:{getProperty:()=>null}};
  Object.assign(api,{cacheDir:DIR,bindings:new Map([[KEY,b]]),describe:()=>({calendars:[{key:KEY}]}),
    E:{Fault:class Fault extends Error{constructor(code){super(code);this.code=code;}}}});
  return {api,calls,advance:ms=>{now+=ms;},setText:value=>{text=value;}};
}

const exists=['exists'], stat=[...exists,'stat'], read=[...stat,'readJSON'];
for(const [name,options,kind,steps,pending=0,unverified=0] of [
  ['журнал отсутствует',{absent:true},undefined,exists],
  ['журнал корректен',{},undefined,read,1,2],
  ['некорректный JSON',{text:'{!'},'read',read],
  ['неверная структура журнала',{text:journal([])},'content',read],
  ['JSON null',{text:'null'},'content',read],
  ['неизвестное состояние записи',{text:journal({['b'.repeat(64)]:{state:'unknown',at:1}})},'content',read],
  ['exists возвращает NotAllowedError',{existsError:'NotAllowedError'},'read',exists],
  ['stat возвращает NotAllowedError',{statError:'NotAllowedError'},'read',stat],
  ['readJSON возвращает NotAllowedError',{readError:'NotAllowedError'},'read',read],
  ['журнал исчезает между stat и readJSON',{disappears:true},'read',read],
  ['размер журнала превышает лимит',{size:1024*1024+1},'read',stat],
]){
  test('Состояние журнала: '+name,async()=>{
    const {api,calls}=load(options);
    const {calendars:[state]}=await api.inspectCalendars();
    assert.deepEqual([state.journalError,state.journalErrorKind],[kind!==undefined,kind]);
    assert.equal(Object.hasOwn(state,'journalErrorKind'),kind!==undefined);
    assert.deepEqual([state.pending,state.unverified],[pending,unverified]);
    assert.deepEqual(calls,steps.map(step=>[step,FILE]));
  });
}

test('Состояние журнала: до истечения 3000 мс используется сохранённый статус',async()=>{
  const {api,calls,advance,setText}=load({text:'{!'});
  const {calendars:[before]}=await api.inspectCalendars();
  assert.deepEqual([before.journalError,before.journalErrorKind],[true,'read']);
  const expectedCalls=read.map(step=>[step,FILE]);
  assert.deepEqual(calls,expectedCalls);

  setText(valid);
  advance(2999);
  const {calendars:[cached]}=await api.inspectCalendars();
  assert.deepEqual(cached,before);
  assert.deepEqual(calls,expectedCalls);
});

test('Состояние журнала: через 3000 мс статус заменяется результатом нового чтения',async()=>{
  const {api,calls,advance,setText}=load({text:journal([])});
  const expectedCalls=read.map(step=>[step,FILE]);
  const {calendars:[before]}=await api.inspectCalendars();
  assert.deepEqual([before.journalError,before.journalErrorKind,before.pending,before.unverified],[true,'content',0,0]);
  assert.deepEqual(calls,expectedCalls);

  setText(valid);
  advance(3000);
  const {calendars:[ok]}=await api.inspectCalendars();
  assert.deepEqual([ok.journalError,ok.journalErrorKind,ok.pending,ok.unverified],[false,undefined,1,2]);
  assert.equal(Object.hasOwn(ok,'journalErrorKind'),false);
  assert.deepEqual(calls,[...expectedCalls,...expectedCalls]);

  setText('{!');
  advance(3000);
  const {calendars:[after]}=await api.inspectCalendars();
  assert.deepEqual([after.journalError,after.journalErrorKind,after.pending,after.unverified],[true,'read',0,0]);
  assert.deepEqual(calls,[...expectedCalls,...expectedCalls,...expectedCalls]);
});
