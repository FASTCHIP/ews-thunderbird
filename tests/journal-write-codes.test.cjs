'use strict';
// JournalWrite сообщает о сбое работы с журналом и предлагает повторить операцию.
// Код возможен при чтении или разборе, даже если записи журнала и отправки не было.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const {readFileSync}=require('node:fs');
const {createContext,runInContext}=require('node:vm');

const sources=['core.js','meeting-controller.js','api.js'].map(name=>{
  const filename='xpi/'+name;
  return [readFileSync(filename,'utf8'),{filename}];
});
const hash=value=>createHash('sha256').update(value).digest('hex');
const owner='owner@example.invalid',guest='guest@example.invalid';
const draft={subject:'Встреча',start:'2030-10-25T09:00:00Z',end:'2030-10-25T09:30:00Z',required:[guest],optional:[]};
const folderReads=[['GetFolder',''],['GetFolder',owner]];

async function setup({failAt,readError,badText}={}){
  const box={key:'box',hash:'a'.repeat(64),email:owner,ready:true,c:{getProperty:()=>false}};
  const journal=entries=>JSON.stringify({version:1,owner:box.hash,entries});
  let text=journal({}),reads=0,originalError,created;
  const events=[];
  const IOUtils={
    exists:async()=>true,
    stat:async()=>({size:Buffer.byteLength(text)}),
    async readJSON(){
      events.push(['read']);
      if(++reads!==failAt)return JSON.parse(text);
      if(readError)throw readError;
      return JSON.parse(badText);
    },
  };
  const wire={
    draft:v=>v,folderRequest:(_folder,email)=>email,parseFolder:(_parser,response)=>response,
    create:(folder,item,sig)=>({folder,item,sig}),parseWrite:(_parser,id)=>({id}),
    detailsRequest:id=>id,details:(_parser,response)=>response,
  };
  const ctx=createContext({MeetingWire:wire,IOUtils,PathUtils:{join:(...parts)=>parts.join('/')},
    ChromeUtils:{importESModule:()=>({ExtensionCommon:{ExtensionAPI:class{}}})}});
  for(const [source,options] of sources)runInContext(source,ctx,options);
  const api=new ctx.ewsReader();
  Object.assign(api,{cacheDir:'profile',E:ctx.Ews});
  const ctl=new ctx.MeetingController({
    binding:key=>key===box.key?box:null,offline:()=>false,ownerStillMatches:()=>true,
    parser:()=>null,uuid:()=>'token',credentials:async()=>null,hash,refresh:()=>{},
    async readJournal(b){
      try{return await api.readJournal(b);}catch(e){originalError=e;throw e;}
    },
    async saveJournal(_box,entries){
      const [entry]=Object.values(entries);
      events.push(['save',entry?.state,entry?.verified]);
      text=journal(entries);
    },
    async call(_box,_auth,op,body){
      if(op==='GetFolder'){events.push([op,body]);return 'calendar';}
      if(op==='CreateItem'){
        events.push([op,body.sig]);
        created={...body.item,id:'created',folder:body.folder,isMeeting:true,org:owner,guests:body.item.required};
        return created.id;
      }
      if(op==='GetItem'){events.push([op,body]);return created;}
      assert.fail('Неожиданный SOAP-вызов: '+op);
    },
  });
  const {token}=await ctl.previewCreate(box.key,draft);
  events.length=0;
  return {confirm:()=>ctl.confirm(token),events,originalError:()=>originalError,entries:()=>JSON.parse(text).entries};
}

for(const [kind,failure,name] of [
  ['чтения',{readError:Object.assign(new Error('Ошибка чтения'),{name:'NotAllowedError'})},'NotAllowedError'],
  ['разбора',{badText:'{!'},'SyntaxError'],
]){
  test(`create: сбой ${kind} внутри startPending даёт JournalWrite без записи и отправки`,async()=>{
    const h=await setup({...failure,failAt:2});
    await assert.rejects(h.confirm(),{code:'JournalWrite'});
    assert.equal(h.originalError().name,name);
    assert.equal(h.originalError().code,undefined);
    assert.deepEqual(h.events,[...folderReads,['read'],['read']]);
  });

  test(`create: сбой ${kind} начальной квитанции выходит без замены ошибки`,async()=>{
    const h=await setup({...failure,failAt:1});
    await assert.rejects(h.confirm(),e=>e===h.originalError()&&e.name===name&&e.code===undefined);
    assert.deepEqual(h.events,[...folderReads,['read']]);
  });
}

test('create: неверная структура внутри startPending сохраняет JournalInvalid',async()=>{
  const h=await setup({failAt:2,badText:JSON.stringify({version:1,owner:'a'.repeat(64),entries:[]})});
  await assert.rejects(h.confirm(),e=>e===h.originalError()&&e.code==='JournalInvalid');
  assert.deepEqual(h.events,[...folderReads,['read'],['read']]);
});

test('create: pending до отправки, затем подтверждение и проверка',async()=>{
  const h=await setup(),sig=hash(JSON.stringify(['new','box',draft]));
  assert.deepEqual({...await h.confirm()},{accepted:true,verified:true,duplicate:false});
  assert.deepEqual(h.events,[...folderReads,['read'],['read'],['save','pending',undefined],['CreateItem',sig],
    ['read'],['save','sent',false],['GetItem','created'],['read'],['save','sent',true]]);
  const entries=h.entries();
  assert.ok(Number.isFinite(entries[sig].at));
  assert.deepEqual(entries,{[sig]:{at:entries[sig].at,state:'sent',verified:true}});
});
