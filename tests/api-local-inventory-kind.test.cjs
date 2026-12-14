const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {runInNewContext}=require('node:vm');

const source=readFileSync('xpi/api.js','utf8');
const HASH='a'.repeat(64), DIR='/profile/ews-calendar-reader', FILE=DIR+'/'+HASH+'.sendlog';
const KEY='ews-reader://mailbox/'+HASH, LIMIT=1024*1024;
const journal={version:1,owner:HASH,entries:{
  ['b'.repeat(64)]:{state:'pending',at:1},
  ['c'.repeat(64)]:{state:'sent',at:2},
  ['d'.repeat(64)]:{state:'sent',verified:false,at:3},
  ['e'.repeat(64)]:{state:'sent',verified:true,at:4},
}};

function load({text=JSON.stringify(journal),absent=false,fail,size=Buffer.byteLength(text)}={}){
  let reads=0;
  const ioError=name=>Object.assign(new Error(name),{name});
  const IOUtils={
    async getChildren(){return absent?[]:[FILE];},
    async exists(path){
      if(path===FILE&&fail==='exists')throw ioError('NotAllowedError');
      return path===FILE&&!absent;
    },
    async stat(path){
      if(path!==FILE||absent)throw ioError('NotFoundError');
      if(fail==='stat')throw ioError('NotAllowedError');
      return {size};
    },
    async readJSON(path){
      reads++;
      if(path!==FILE||absent)throw ioError('NotFoundError');
      if(fail==='readJSON')throw ioError('NotAllowedError');
      return JSON.parse(text);
    },
  };
  const ctx={IOUtils,PathUtils:{join:(...parts)=>parts.join('/')},
    ChromeUtils:{importESModule:()=>({ExtensionCommon:{ExtensionAPI:class{}}})}};
  runInNewContext(source,ctx);
  const api=new ctx.ewsReader();
  Object.assign(api,{cacheDir:DIR,bindings:new Map([[KEY,{hash:HASH}]]),
    E:{Fault:class Fault extends Error{constructor(code){super(code);this.code=code;}}}});
  return {api,readCount:()=>reads};
}

for(const [name,options,kind,reads,pending=0,unverified=0] of [
  ['корректный журнал',{},undefined,1,1,2],
  ['журнал ровно 1 МиБ',{size:LIMIT},undefined,1,1,2],
  ['повреждённая запись',{text:JSON.stringify({...journal,entries:{...journal.entries,
    ['f'.repeat(64)]:{state:'unknown',at:5},
  }})},'content',1],
  ['неизвестная версия',{text:JSON.stringify({...journal,version:2})},'content',1],
  ['чужой владелец',{text:JSON.stringify({...journal,owner:'b'.repeat(64)})},'content',1],
  ['неверный контейнер записей',{text:JSON.stringify({...journal,entries:[]})},'content',1],
  ['сбой exists',{fail:'exists'},'read',0],
  ['сбой stat',{fail:'stat'},'read',0],
  ['сбой readJSON',{fail:'readJSON'},'read',1],
  ['некорректный JSON',{text:'{!'},'read',1],
  ['JournalFull',{size:LIMIT+1},'read',0],
  ['журнал отсутствует',{absent:true},undefined,0],
]){
  test('localInventory: '+name,async()=>{
    const {api,readCount}=load(options);
    const {mailboxes:[state]}=await api.localInventory();
    assert.equal(state.key,KEY);
    assert.equal(state.journalError,kind!==undefined);
    assert.equal(Object.hasOwn(state,'journalErrorKind'),kind!==undefined);
    assert.equal(state.journalErrorKind,kind);
    assert.deepEqual([state.pending,state.unverified],[pending,unverified]);
    assert.equal(readCount(),reads);
  });
}
