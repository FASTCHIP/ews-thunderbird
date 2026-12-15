'use strict';
const {test}=require('node:test');
const a=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const {createHash}=require('node:crypto');
const ctx=vm.createContext({URL,Intl,
  ChromeUtils:{importESModule:()=>({ExtensionCommon:{ExtensionAPI:class{},EventManager:class{api(){}}},ExtensionUtils:{ExtensionError:class extends Error{}}})},
  Services:{appinfo:{version:'164.0'},vc:{compare:()=>1},console:{logStringMessage(){}}}});
for(const name of ['zones','core','meeting-wire','meeting-controller','api'])
  vm.runInContext(fs.readFileSync(`xpi/${name}.js`,'utf8'),ctx,{filename:name});
const name='personalLocationPreview',owner='me@example.invalid',start='2030-07-15T09:00:00Z',end='2030-07-15T10:00:00Z';
const reads=['auth','GetFolder','GetFolder','GetItem'];
const node=(namespaceURI,localName,children=[],attrs={},textContent='')=>({namespaceURI,localName,children,textContent,getAttribute:k=>attrs[k]??null});
function folder(Id){
  const {soap,m,t}=ctx.Ews;
  const folders=node(m,'Folders',[node(t,'CalendarFolder',[node(t,'FolderId',[],{Id})])]);
  const msg=node(m,'GetFolderResponseMessage',[node(m,'ResponseCode',[],{},'NoError'),folders],{ResponseClass:'Success'});
  const response=node(m,'GetFolderResponse',[node(m,'ResponseMessages',[msg])]);
  return {documentElement:node(soap,'Envelope',[node(soap,'Body',[response])])};
}
async function setup(t,location=' Зал '){
  const row={id:'i',ck:'v',title:'Копия',location:'Кэш',a:start,b:end,itemType:'Single',dateOnly:false,cancelled:false,guests:[],organizer:null};
  const b={key:'k',email:owner,rows:[row],gen:1,ready:true,c:{getProperty:()=>false}};
  const s={row,b,current:b,calls:[],effects:[],item:{id:'i',ck:'v',folder:'cal',organizer:'',subject:'Планы',location,start,end}};
  const ctl=s.ctl=new ctx.MeetingController({binding:k=>k==='k'?s.current:null,offline:()=>false,ownerStillMatches:()=>true,
    hash:value=>createHash('sha256').update(value).digest('hex'),parser:()=>({parseFromString:folder}),credentials:async()=>s.calls.push('auth'),
    async call(binding,auth,op,body){
      a.equal(binding,b);s.calls.push(op);
      if(op==='GetFolder')return 'cal';
      if(op!=='GetItem')s.effects.push(op);
      a.equal(body,ctx.MeetingWire.personalReadRequest('i',true,true));return s.item;
    },...Object.fromEntries(['uuid','readJournal','saveJournal','refresh'].map(k=>[k,()=>s.effects.push(k)]))});
  ctl.W={...ctx.MeetingWire,personalRead:(p,xml)=>xml};
  t.after(()=>{a.deepEqual(s.effects,[]);a.equal(ctl.previews.size,0);a.equal(ctl.personalEdits.size,0);});
  const view=await ctl.personalInspect('k','i');
  a.deepEqual(s.calls.splice(0),reads);
  s.args=['k','i',view.location,' Офис ',view.revision];
  s.preview=()=>ctl[name](...s.args);
  return s;
}
test('Сверка места сразу после сверки темы, пять обязательных строк',()=>{
  const {functions}=JSON.parse(fs.readFileSync('xpi/schema.json','utf8')).find(f=>f.namespace==='ewsReader');
  const api=new ctx.ewsReader().getAPI({}).ewsReader;
  for(const names of [functions.map(f=>f.name),Object.keys(api)]){
    a.deepEqual(names.filter(n=>n.startsWith('personalLocation')),[name,'personalLocationStage','personalLocationConfirm','personalLocationDiscard','personalLocationReconcile']);
    a.equal(names.indexOf(name),names.indexOf('personalSubjectReconcile')+1);
  }
  a.deepEqual(functions.find(f=>f.name===name),{name,type:'function',async:true,
    parameters:['key','id','expectedLocation','newLocation','revision'].map(name=>({name,type:'string'}))});
  a.equal(api[name].length,5);a.equal(ctx.MeetingController.prototype[name].length,5);
});
test('TB164: meetCall, открытый осмотр, точное чтение без записи',async t=>{
  const s=await setup(t),reader=Object.assign(new ctx.ewsReader(),{meet:s.ctl,ensure:async()=>{}});
  const call=t.mock.method(reader,'meetCall'),inspect=t.mock.method(s.ctl,'personalInspect');
  const api=reader.getAPI({}).ewsReader,original=structuredClone([s.item,s.row]);
  for(const after of ['Офис','','Я','я'.repeat(253)+'📍']){
    s.args[3]=after?' '+after+' ':'';
    a.deepEqual(structuredClone(await api[name](...s.args)),{owner,before:' Зал ',after});
    a.deepEqual([...call.mock.calls.at(-1).arguments],[name,...s.args]);
    a.equal(call.mock.callCount(),inspect.mock.callCount());
    a.deepEqual(s.calls.splice(0),reads);a.deepEqual([s.item,s.row],original);
  }
  a.equal(inspect.mock.callCount(),4);
  await a.rejects(api.personalSubjectReconcile('k','i'),{code:'BETA_READONLY'});
});
test('До чтения: арность, типы, формат ревизии, управляющие до trim и предел UTF16',async t=>{
  const {ctl,args,calls}=await setup(t),bad=input=>a.rejects(ctl[name](...input),{code:'InvalidDraft'});
  await bad(args.slice(0,4));await bad([...args,undefined]);
  for(const i of args.keys())for(const v of [undefined,null,1,[args[i]],new String(args[i])])await bad(args.with(i,v));
  for(const v of ['','A'.repeat(64),args[4]+'\n'])await bad(args.with(4,v));
  for(const v of ['  ','\u00a0','📍'.repeat(128),'\tЯ','Я\r','Я\n','Я\0','\x1fЯ','Я\x7f','Я\x85','\u2028Я','Я\u2029',
    '\ud800','\udfff','\ufffe','\uffff','\u061cЯ','Я\u200e','Я\u200f','Я\u202e','Я\u2066','Я\u2069'])await bad(args.with(3,v));
  a.deepEqual(calls,[]);
});
test('Пустое место допустимо, пропуск поля и отсутствие изменения — нет',async t=>{
  const s=await setup(t,'');
  a.deepEqual(structuredClone(await s.preview()),{owner,before:'',after:'Офис'});
  await a.rejects(s.ctl[name](...s.args.with(3,'')),{code:'InvalidDraft'});
  delete s.item.location;await a.rejects(s.preview(),{code:'Stale'});
  s.item.location=null;await a.rejects(s.preview(),{code:'Stale'});
  const other=await setup(t);await a.rejects(other.ctl[name](...other.args.with(3,'Зал')),{code:'InvalidDraft'});
});
test('Точное исходное место и ревизия даже при одновременной смене обеих версий',async t=>{
  for(const change of [s=>s.args[2]='Зал',s=>s.args[2]='Кэш',s=>s.item.location='Другой',s=>s.args[4]='0'.repeat(64),
    s=>s.item.ck='w',s=>s.item.ck=s.row.ck='w',s=>s.b.gen++]){
    const s=await setup(t);change(s);await a.rejects(s.preview(),{code:'Stale'});a.deepEqual(s.calls,reads);
  }
});
test('Подмена ящика до чтения не открывает чужой кэш',async t=>{
  const s=await setup(t);let count=0,access=0;
  const other={...s.b,get rows(){access++;return [s.row];}};
  s.ctl.h.binding=()=>++count===1?s.b:other;
  await a.rejects(s.preview(),{code:'PreviewExpired'});a.equal(access,0);a.deepEqual(s.calls,[]);
});
test('После ожидания повторная проверка привязки, строки и владельца',async t=>{
  for(const change of [s=>s.current={...s.b},s=>s.b.email='other@example.invalid',s=>s.row.ck='w',s=>s.b.rows=[{...s.row}],
    (s,view)=>view.owner='other@example.invalid']){
    const s=await setup(t),inspect=s.ctl.personalInspect.bind(s.ctl);
    s.ctl.personalInspect=async(...args)=>{const view=await inspect(...args);change(s,view);return view;};
    await a.rejects(s.preview(),e=>['Stale','IdentityChanged','PreviewExpired'].includes(e.code));a.deepEqual(s.calls,reads);
  }
});
