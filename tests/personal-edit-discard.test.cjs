'use strict';
const test=require('node:test'),a=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm'),crypto=require('node:crypto');
const source=fs.readFileSync('xpi/meeting-controller.js','utf8');
const hash=v=>crypto.createHash('sha256').update(v).digest('hex');
const id='item',before='Планы',after='Итоги',expired={code:'PreviewExpired'};
class Fault extends Error{constructor(code){super(code);this.code=code;}}
function setup(){
  const row={id,ck:'old',title:before,itemType:'Single',cancelled:false,guests:[],dateOnly:false,a:'2030-01-02T10:00:00Z',b:'2030-01-02T11:00:00Z'};
  const boxes=new Map(['k','other'].map(key=>[key,{key,gen:1,email:key+'@example.invalid',hash:hash(key),ready:true,c:{getProperty:()=>false},rows:[{...row}]}]));
  const s={boxes,log:[],entries:{},uuid:'same'};
  const host={hash,uuid:()=>s.uuid,binding:key=>boxes.get(key),ownerStillMatches:()=>true,offline:()=>false,parser:()=>({}),
    credentials:async()=>{s.log.push('auth');},
    readJournal:async()=>{s.log.push('journal');return structuredClone(s.entries);},
    saveJournal:async(_,entries)=>{s.log.push('save');s.entries=entries;},
    call:async(b,auth,op)=>{
      s.log.push(op);
      if(op==='GetFolder')return 'f';
      if(op==='UpdateItem'){s.updated=b;return 'new';}
      a.equal(op,'GetItem');
      return {id,ck:s.updated===b?'new':row.ck,subject:s.updated===b?after:before,folder:'f',organizer:b.email,start:row.a,end:row.b};
    }};
  const request=()=>'',read=(_,value)=>value;
  const W={folderRequest:request,parseFolder:read,personalReadRequest:request,personalRead:read,
    personalModifyFolderRequest:request,personalModifyFolder:read,personalModifyRequest:request,personalModifyRead:read,
    personalSubjectUpdate:request,personalSubjectAck:read};
  const C=vm.runInNewContext(source+'\nMeetingController',{MeetingWire:W,Ews:{Fault,mail:x=>x},writeRestricted:()=>!!s.block});
  const ctl=s.ctl=new C(host);
  s.stage=async(key='k')=>{
    const {revision}=await ctl.personalInspect(key,id);
    return (await ctl.personalSubjectStage(key,id,before,after,revision)).token;
  };
  return s;
}
test('Discard забывает только выбранный Stage, Confirm и Take отказывают до I/O',async()=>{
  const s=setup(),{ctl}=s,token=await s.stage(),same=await s.stage(),other=await s.stage('other');
  const common=ctl.remember({key:'k'},{}).token,preview=ctl.previews.get(common);
  s.log.length=0;
  a.equal(ctl.personalSubjectDiscard(common),false);
  a.equal(ctl.personalSubjectDiscard(token),true);
  a.equal(ctl.personalSubjectDiscard(token),false);
  await a.rejects(ctl.personalSubjectConfirm(token),expired);
  await a.rejects(ctl.personalSubjectTake(token),expired);
  a.deepEqual(s.log,[]);
  a.equal(ctl.previews.get(common),preview);
  a.equal((await ctl.personalSubjectTake(same)).owner,'k@example.invalid');
  a.equal(ctl.personalSubjectDiscard(same),false);
  await s.stage();
  a.equal(ctl.revokePreviews('k'),2);
  a.equal(ctl.previews.has(common),false);
  a.equal((await ctl.personalSubjectTake(other)).owner,'other@example.invalid');
});
test('Discard доступен после запрета записи и смены привязки',async()=>{
  const s=setup(),token=await s.stage();
  s.block=true;s.boxes.clear();s.log.length=0;
  a.equal(s.ctl.personalSubjectDiscard(token),true);
  await a.rejects(s.ctl.personalSubjectConfirm(token),expired);
  await a.rejects(s.ctl.personalSubjectTake(token),expired);
  a.deepEqual(s.log,[]);
});
test('Без приведения, пробелов и управляющих символов даже в выданном токене',async()=>{
  const s=setup(),{ctl}=s,token=await s.stage();
  const invalid=[null,undefined,false,0,Symbol(),'',new String(token),[token],{toString(){a.fail('Приведение');}},' '+token,token+'\n','unknown'];
  for(const ch of [' ','\t','\u00a0','\u2028','\x00','\x1f','\x7f','\x9f']){
    s.uuid='a'+ch+'b';invalid.push(await s.stage());
  }
  const size=ctl.personalEdits.size;s.log.length=0;
  for(const value of invalid)a.equal(ctl.personalSubjectDiscard(value),false);
  a.equal(ctl.personalEdits.size,size);
  a.equal(ctl.personalSubjectDiscard(token),true);
  a.deepEqual(s.log,[]);
});
test('Discard не прерывает Confirm и не снимает его резерв',async()=>{
  const s=setup(),{ctl}=s,token=await s.stage(),other=await s.stage();
  const save=ctl.h.saveJournal;
  let checked=false;
  ctl.h.saveJournal=async(b,entries)=>{
    await save(b,entries);
    if(!Object.keys(entries).length)return;
    const pending=structuredClone(entries),log=s.log.slice();
    a.equal(ctl.personalSubjectDiscard(token),false);
    a.equal(ctl.personalSubjectDiscard(other),true);
    a.deepEqual(s.log,log);a.deepEqual(structuredClone(s.entries),pending);
    checked=true;
  };
  a.equal((await ctl.personalSubjectConfirm(token)).verified,true);
  a.ok(checked);a.deepEqual(Object.keys(s.entries),[]);
  a.equal(s.log.filter(op=>op==='UpdateItem').length,1);
});
