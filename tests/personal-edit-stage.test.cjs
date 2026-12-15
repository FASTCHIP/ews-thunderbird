'use strict';
const test=require('node:test'),a=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm'),crypto=require('node:crypto');
const source=fs.readFileSync('xpi/meeting-controller.js','utf8');
const hash=v=>crypto.createHash('sha256').update(v).digest('hex');
const owner='me@example.invalid',before='Планы',after='Итоги',view={owner,before,after};
const order=['journal','auth','GetFolder','GetFolder','GetItem','journal'];
const expired={code:'PreviewExpired'},readonly={code:'BETA_READONLY'};
class Fault extends Error{constructor(code){super(code);this.code=code;}}
async function setup(){
  const row={id:'item',ck:'version',title:before,itemType:'Single',cancelled:false,guests:[],dateOnly:false,a:'2030-01-02T10:00:00Z',b:'2030-01-02T11:00:00Z'};
  const b={key:'k',gen:1,email:owner,hash:hash('box'),ready:true,c:{getProperty:()=>false},rows:[row]};
  const s={b,now:1000,log:[],entries:{},item:{id:row.id,ck:row.ck,subject:before,folder:'f',organizer:owner,start:row.a,end:row.b}};
  const step=async name=>{s.log.push(name);await Promise.resolve();s.hook?.(name);};
  const host={hash,uuid:()=>'same',binding:key=>key==='k'?s.b:null,ownerStillMatches:()=>true,offline:()=>false,parser:()=>({}),
    credentials:()=>step('auth'),call:(binding,auth,op)=>step(op),readJournal:async()=>{await step('journal');return {...s.entries};},
    saveJournal:()=>a.fail('Запись журнала'),writeRestricted:()=>false};
  const context={Ews:{Fault,mail:x=>x},MeetingWire:{folderRequest:()=>'',parseFolder:()=>'f',personalReadRequest:()=>'',personalRead:()=>s.item},
    Date:class extends Date{static now(){return s.now;}},writeRestricted:()=>false};
  const C=vm.runInNewContext(source+'\nMeetingController',context),ctl=new C(host);
  const {revision}=await ctl.personalInspect('k',row.id);
  ctl.W={personalModifyFolderRequest:()=>'',personalModifyFolder:()=>'f',personalModifyRequest:()=>'',personalModifyRead:()=>s.item};
  s.log.length=0;
  const pending=()=>{s.entries[hash(JSON.stringify(['personal-edit-lock-v1',b.hash,row.id]))]={state:'pending'};};
  const stage=()=>ctl.personalSubjectStage('k',row.id,before,` ${after} `,revision);
  return Object.assign(s,{ctl,context,pending,stage,take:token=>ctl.personalSubjectTake(token)});
}
test('Две строгие сверки между чтениями журнала, изоляция и конкурентное поглощение',async()=>{
  const s=await setup(),p=await s.stage(),{token}=p;
  a.match(token,/^personal-edit:same/);a.deepEqual({...p},{...view,token});a.deepEqual(s.log.splice(0),order);
  a.equal(s.ctl.previews.size,0);await a.rejects(s.ctl.confirm(token),expired);
  const first=s.take(token);await a.rejects(s.take(token),expired);
  a.deepEqual({...await first},view);await a.rejects(s.take(token),expired);a.deepEqual(s.log,order);
  a.notEqual((await s.stage()).token,token);await a.rejects(s.take(token),expired);
});
test('Лимит независим от общих токенов, истечение строго по границе и во время чтения',async()=>{
  const s=await setup(),tokens=new Set();
  for(let i=0;i<100;i++)tokens.add((await s.stage()).token);
  a.equal(tokens.size,100);await a.rejects(s.stage(),{code:'TooManyPreviews'});
  const {token}=s.ctl.remember({key:'k'},{});await a.rejects(s.take(token),expired);a.ok(s.ctl.previews.has(token));
  const [x,y,z]=tokens;s.now+=299999;await s.take(x);
  s.hook=name=>{if(name==='GetItem')s.now++;};await a.rejects(s.take(y),expired);
  s.log.length=0;await a.rejects(s.take(z),expired);a.deepEqual(s.log,[]);
  a.ok(!tokens.has((await s.stage()).token));a.equal(s.ctl.revokePreviews('k'),2);
});
test('Отзыв по ключу и сохранение исходной строки между этапами',async()=>{
  const s=await setup(),p=await s.stage();a.equal(s.ctl.revokePreviews('other'),0);
  await s.take(p.token);const q=await s.stage();a.equal(s.ctl.revokePreviews('k'),1);
  const r=await s.stage();a.notEqual(r.token,q.token);await a.rejects(s.take(q.token),expired);
  s.b.rows=[{...s.b.rows[0]}];s.log.length=0;await a.rejects(s.take(r.token),{code:'Stale'});a.deepEqual(s.log,[]);
});
for(const phase of ['Stage','Take']){
  async function ready(){
    const s=await setup(),token=phase==='Take'?(await s.stage()).token:null;
    s.log.length=0;s.run=()=>token?s.take(token):s.stage();return s;
  }
  test(`${phase}: только явный false до журнала и чтений`,async()=>{
    for(const gate of [null,()=>true,()=>0,()=>undefined,()=>{throw Error();},async()=>false,async()=>{throw Error();}]){
      const s=await ready();if(gate)s.context.writeRestricted=gate;else delete s.context.writeRestricted;
      await a.rejects(s.run(),readonly);s.context.writeRestricted=()=>false;
      if(phase==='Take')await a.rejects(s.run(),expired);a.deepEqual(s.log,[]);
    }
  });
  test(`${phase}: pending до и во время проверки`,async()=>{
    for(const late of [false,true]){
      const s=await ready();if(late)s.hook=name=>{if(name==='GetItem')s.pending();};else s.pending();
      await a.rejects(s.run(),{code:'Uncertain'});a.deepEqual(s.log,late?order:['journal']);
      if(phase==='Take')await a.rejects(s.run(),expired);
    }
  });
  test(`${phase}: привязка, поколение, хеш, отзыв и запрет записи на каждом ожидании`,async()=>{
    for(const [change,error] of [[s=>{s.b={...s.b};},expired],[s=>s.b.gen++,expired],
      [s=>{s.b.hash=hash('other');},{code:'IdentityChanged'}],[s=>s.ctl.revokePreviews('k'),expired],
      [s=>{s.context.writeRestricted=()=>true;},readonly]]){
      for(let n=1;n<=order.length;n++){
        const s=await ready();s.hook=()=>{if(s.log.length===n)change(s);};
        await a.rejects(s.run(),error);a.deepEqual(s.log,order.slice(0,n));
      }
    }
  });
}
