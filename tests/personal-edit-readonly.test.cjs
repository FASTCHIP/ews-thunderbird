'use strict';
const {test}=require('node:test');
const a=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const ctx=vm.createContext({URL,Intl,
  ChromeUtils:{importESModule:()=>({ExtensionCommon:{ExtensionAPI:class{},EventManager:class{api(){}}},ExtensionUtils:{ExtensionError:class extends Error{}}})},
  Services:{appinfo:{version:'163.0'},vc:{compare:()=>0},console:{logStringMessage(){}}}});
for(const name of ['zones','core','meeting-wire','meeting-controller','api'])
  vm.runInContext(fs.readFileSync(`xpi/${name}.js`,'utf8'),ctx,{filename:name});
const owner='me@example.invalid',start='2030-07-15T09:00:00Z',end='2030-07-15T10:00:00Z';
const node=(namespaceURI,localName,children=[],attrs={},textContent='')=>({namespaceURI,localName,children,textContent,getAttribute:k=>attrs[k]??null});
function folder(Id){
  const {soap,m,t}=ctx.Ews;
  const folders=node(m,'Folders',[node(t,'CalendarFolder',[node(t,'FolderId',[],{Id})])]);
  const msg=node(m,'GetFolderResponseMessage',[node(m,'ResponseCode',[],{},'NoError'),folders],{ResponseClass:'Success'});
  const response=node(m,'GetFolderResponse',[node(m,'ResponseMessages',[msg])]);
  return {documentElement:node(soap,'Envelope',[node(soap,'Body',[response])])};
}
const {createHash}=require('node:crypto');
async function setup(t){
  const row={id:'i',ck:'v',title:'Копия',a:start,b:end,itemType:'Single',dateOnly:false,cancelled:false,guests:[],organizer:null};
  const b={key:'k',email:owner,rows:[row],gen:1,ready:true,c:{getProperty:()=>false}};
  const s={b,row,current:b,active:true,calls:[],effects:[],item:{id:'i',ck:'v',folder:'cal',organizer:'',subject:'Планы',start,end,description:'скрыто'}};
  const ctl=s.ctl=new ctx.MeetingController({binding:k=>k==='k'?s.current:null,offline:()=>false,ownerStillMatches:()=>s.active,
    hash:value=>createHash('sha256').update(value).digest('hex'),
    parser:()=>({parseFromString:folder}),credentials:async()=>s.calls.push('auth'),
    async call(binding,auth,op,body){
      a.equal(binding,s.current);s.calls.push(op);
      if(op==='GetFolder')return 'cal';
      if(op!=='GetItem')s.effects.push(op);
      a.equal(body,'personal:i');return s.item;
    },...Object.fromEntries(['uuid','readJournal','saveJournal','refresh'].map(k=>[k,()=>s.effects.push(k)]))});
  ctl.W={...ctx.MeetingWire,personalReadRequest:id=>'personal:'+id,personalRead:(p,xml)=>xml};
  t.after(()=>{a.deepEqual(s.effects,[]);a.equal(ctl.previews.size,0);});
  s.inspect=()=>ctl.personalInspect('k','i');
  const view=await s.inspect();
  a.equal('ck' in view,false);
  s.revision=view.revision;
  s.preview=(before,after)=>ctl.personalSubjectPreview('k','i',before,after,s.revision);
  a.deepEqual(s.calls.splice(0),['auth','GetFolder','GetFolder','GetItem']);
  return s;
}
test('TB163: сверка через API без токена и записи',async t=>{
  const s=await setup(t),inspect=t.mock.method(s.ctl,'personalInspect');
  const api=Object.assign(Object.create(ctx.ewsReader.prototype),{meet:s.ctl,ensure:async()=>{}}).getAPI({}).ewsReader;
  a.equal(typeof api.personalSubjectPreview,'function');
  a.equal(JSON.parse(fs.readFileSync('xpi/schema.json','utf8'))[0].functions.filter(f=>f.name==='personalSubjectPreview').length,1);
  s.preview=(before,after)=>api.personalSubjectPreview('k','i',before,after,s.revision);
  const rows=structuredClone(s.b.rows),item=structuredClone(s.item);
  for(const after of ['Я','я'.repeat(253)+'📄']){
    a.deepEqual(structuredClone(await s.preview('Планы',' '+after+' ')),{owner,before:'Планы',after});
    a.deepEqual(s.calls.splice(0),['auth','GetFolder','GetFolder','GetItem']);
    a.deepEqual(s.b.rows,rows);a.deepEqual(s.item,item);
  }
  a.equal(inspect.mock.callCount(),2);
});
test('Строгие строки и допустимая новая тема до авторизации',async t=>{
  const s=await setup(t),args=['k','i','Планы','Новая',s.revision];
  for(const i of args.keys())for(const bad of [null,undefined,1,[args[i]],new String(args[i])]){
    const input=args.slice();input[i]=bad;await a.rejects(s.ctl.personalSubjectPreview(...input));
  }
  for(const bad of ['', '  ','я'.repeat(256),'\rЯ','Я\n','Я\t','Я\0','\vЯ','Я\x1f','\ud800','\udfff','\ufffe','\uffff','a\u2028b','a\u2029b','a\x85b'])
    await a.rejects(s.preview('Планы',bad));
  a.deepEqual(s.calls,[]);
});
test('Точное совпадение ожидаемой темы, не копии; отказ без изменений',async t=>{
  const s=await setup(t);
  for(const expected of ['Копия','Планы ','планы'])await a.rejects(s.preview(expected,'Новая'),{code:'Stale'});
  await a.rejects(s.preview('Планы',' Планы '));
  s.item.subject=' Планы ';s.revision=(await s.inspect()).revision;
  await a.rejects(s.preview(' Планы ','Планы'),{code:'InvalidDraft'});
  s.item.subject=null;await a.rejects(s.preview('Планы','Новая'));
});
test('Осмотр отклоняет другую папку, версию, тип и владельца',async t=>{
  for(const [patch,code] of [[{folder:'other'},'WrongFolder'],[{ck:'w'},'Stale'],[{allDay:true},'Stale'],[{organizer:'other@example.invalid'},'WrongPrincipal']]){
    const s=await setup(t);Object.assign(s.item,patch);
    await a.rejects(s.preview('Планы','Новая'),{code});
  }
});
test('Нет единственного кандидата с версией — нет чтения',async t=>{
  const s=await setup(t);
  for(const rows of [[],[{...s.row,ck:''}],[s.row,{...s.row,cancelled:true}]]){
    s.b.rows=rows;await a.rejects(s.preview('Планы','Новая'),{code:'RequestMissing'});
  }
  a.deepEqual(s.calls,[]);
});
test('После осмотра привязка, версия и кандидат ещё должны быть актуальны',async t=>{
  for(const change of [s=>s.b.gen++,s=>s.row.ck='w',s=>s.b.rows=[{...s.row}],s=>s.b.rows.push({...s.row}),
    s=>s.row.cancelled=true,s=>s.row.a='2030-07-15T09:01:00Z',s=>s.active=false,s=>s.b.email='other@example.invalid',s=>s.current={...s.b}]){
    const s=await setup(t),inspect=s.ctl.personalInspect.bind(s.ctl);
    s.ctl.personalInspect=async(...args)=>{const view=await inspect(...args);change(s);return view;};
    await a.rejects(s.preview('Планы','Новая'),e=>['Stale','IdentityChanged','PreviewExpired'].includes(e.code));
  }
});
test('Подмена привязки перед осмотром не открывает чужой кэш',async t=>{
  const s=await setup(t);let reads=0,bindings=0;
  const other={...s.b,get rows(){reads++;return [s.row];}};
  s.ctl.h.binding=()=>++bindings===1?s.b:other;
  await a.rejects(s.preview('Планы','Новая'),{code:'PreviewExpired'});
  a.equal(reads,0);a.deepEqual(s.calls,[]);
});
test('Прежняя тема не подтверждает новую версию, поколение или другую привязку',async t=>{
  for(const change of [s=>s.row.ck=s.item.ck='v2',s=>s.b.gen++,s=>s.current={...s.b}]){
    const s=await setup(t);change(s);
    await a.rejects(s.preview('Планы','Новая'),{code:'Stale'});
    a.deepEqual(s.calls,['auth','GetFolder','GetFolder','GetItem']);
    const {revision}=await s.inspect();a.notEqual(revision,s.revision);
    a.deepEqual(structuredClone(await s.ctl.personalSubjectPreview('k','i','Планы','Новая',revision)),
      {owner,before:'Планы',after:'Новая'});
  }
});
test('Без ревизии, с неверным форматом или чужим отпечатком сравнение запрещено',async t=>{
  const s=await setup(t),args=['k','i','Планы','Новая'];
  await a.rejects(s.ctl.personalSubjectPreview(...args));
  a.match(s.revision,/^[0-9a-f]{64}$/);
  for(const bad of ['', 'A'.repeat(64),'g'.repeat(64),s.revision.slice(1),s.revision+'0',s.revision+'\n'])
    await a.rejects(s.ctl.personalSubjectPreview(...args,bad));
  a.deepEqual(s.calls,[]);
  await a.rejects(s.ctl.personalSubjectPreview(...args,'0'.repeat(64)),{code:'Stale'});
});
test('Без hash или с некорректным отпечатком доступен только осмотр',async t=>{
  const s=await setup(t);
  for(const hash of [undefined,()=> 'A'.repeat(64),()=>new String(s.revision),()=>Promise.resolve(s.revision)]){
    s.ctl.h.hash=hash;
    const view=await s.inspect();
    a.equal(view.subject,'Планы');a.equal('revision' in view,false);a.equal('ck' in view,false);
    await a.rejects(s.preview('Планы','Новая'));
  }
});
