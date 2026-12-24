'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const vm=require('node:vm'),{readFileSync}=require('node:fs');
const source=name=>readFileSync(`xpi/${name}`,'utf8');
const host=vm.createContext({structuredClone});
for(const name of ['core','meeting-wire','meeting-controller','personal-file-check','personal-file-metadata','personal-description-risk',
 'personal-description-summary','personal-description-owner'])vm.runInContext(source(name+'.js'),host,{filename:name});
const {Ews:{soap,m,t},MeetingWire:wire}=host;
function el(localName,data=[],attrs={},namespaceURI=t){
 return {localName,namespaceURI,children:Array.isArray(data)?data:[],textContent:typeof data==='string'?data:'',
  getAttribute:k=>attrs[k]??null,getAttributeNS:()=>null,getElementsByTagNameNS:()=>[]};
}
function response(op,box){
 const msg=el(op+'ResponseMessage',[el('ResponseCode','NoError',{},m),box],{ResponseClass:'Success'},m);
 const reply=el(op+'Response',[el('ResponseMessages',[msg],{},m)],{},m);
 return {documentElement:el('Envelope',[el('Body',[reply],{},soap)],{},soap)};
}
function metadata(proof,{kind,inline,stale}){
 const binding={...proof,changeKey:stale?'previous-version':proof.changeKey};
 const attachment=el(kind,[el('AttachmentId',[],{Id:'private-attachment-id'}),el('Name','private.txt'),
  el('ContentType','text/plain'),el('Size','42'),el('IsInline',String(inline))]);
 const item=el('CalendarItem',[el('ItemId',[],{Id:binding.itemId,ChangeKey:binding.changeKey}),
  el('HasAttachments','true'),el('Attachments',[attachment])]);
 const snapshot=host.PersonalFileMetadata(item,binding);
 assert.ok(host.PersonalFileCheck.validSnapshot(snapshot));
 assert.equal(snapshot.changeKey===proof.changeKey,!stale);
 return snapshot;
}
function fixture(file){
 const row={id:'event&1',ck:'private-version',title:'Тема',itemType:'Single',cancelled:false,guests:[],dateOnly:false,
  a:'2030-07-15T09:00:00Z',b:'2030-07-15T10:00:00Z'};
 const box={key:'a',email:'a@example.invalid',gen:3,ready:true,rows:[row,{...row,id:'two'}],c:{getProperty:()=>false}};
 const proof={mailboxKey:box.key,itemId:row.id,changeKey:row.ck,owner:box.email,generation:7,folderId:'cal',personal:true,complete:true,canRead:true};
 const fields=[el('ItemId',[],{Id:row.id,ChangeKey:row.ck}),el('ParentFolderId',[],{Id:'cal'}),el('Subject',row.title),
  el('CalendarItemType','Single'),el('IsMeeting','false'),el('IsCancelled','false'),el('IsRecurring','false'),
  el('IsAllDayEvent','false'),el('Start',row.a),el('End',row.b)];
 const best=[...fields,el('Organizer',[el('Mailbox',[el('EmailAddress',box.email),el('RoutingType','SMTP')])]),
  el('EffectiveRights',[el('Read','true'),el('Modify','false')]),el('Body','<img src="cid:private">',{BodyType:'HTML',IsTruncated:'false'})];
 const card=[...fields,el('Body','Исходный текст',{BodyType:'Text',IsTruncated:'false'})];
 const folders=['',box.email].map(mail=>['GetFolder',wire.folderRequest('calendar',mail)]);
 const inspect=[...folders,['GetItem',wire.personalReadRequest(row.id,true,true)]];
 const expected=[...inspect,...inspect,...folders,['GetItem',wire.personalDescriptionRequest(row.id)]];
 const f={calls:[],created:[],parsed:0,revoked:0,proof,inspect,expected,started:Promise.withResolvers()};
 const parser={parseFromString(xml){
  if(xml==='<folder/>')return response('GetFolder',el('Folders',[el('CalendarFolder',[el('FolderId',[],{Id:'cal'})])],{},m));
  if(xml==='<best/>')f.parsed++;
  else if(xml!=='<card/>')throw Error('Неизвестный ответ');
  return response('GetItem',el('Items',[el('CalendarItem',xml==='<best/>'?best:card)],{},m));
 }};
 const ctl=new host.MeetingController({binding:k=>k===box.key?box:null,offline:()=>false,ownerStillMatches:()=>true,
  parser:()=>parser,credentials:async()=>{},async call(binding,auth,op,body){
   f.calls.push([op,body]);assert.equal(binding,box);
   if(op==='GetFolder'){
    if(f.pauseFolder){f.started.resolve(true);await f.delay;}
    return '<folder/>';
   }
   if(op==='GetItem'&&body===inspect[2][1])return '<card/>';
   if(op==='GetItem'&&body===wire.personalDescriptionRequest(row.id)){
    f.started.resolve(true);await f.delay;return '<best/>';
   }
   throw Error('Неизвестный запрос');
  }});
 f.api={inspect:async()=>({calendars:['a','b'].map(key=>({key,mail:key+'@example.invalid'}))}),
  personalList:ctl.personalList.bind(ctl),personalInspect:ctl.personalInspect.bind(ctl)};
 const snapshot=file?metadata(proof,file):undefined;
 f.adapter={create(...args){
  f.created.push(args);
  const owner=host.PersonalDescriptionOwner(ctl,()=>proof,snapshot);
  async function inspect(...params){
   const view=await owner.inspect(...params);
   f.viewKeys=Reflect.ownKeys(view);
   return {async read(...args){
    const reasons=await view.read(...args);
    f.reasons=structuredClone(reasons);
    return reasons;
   }};
  }
  return {inspect:file?inspect:owner.inspect,revoke(){f.revoked++;owner.revoke();}};
 }};
 return f;
}
async function screen(t,enabled=true,withPanels=false,file){
 const f=fixture(file),e={},hide=[],unexpected=[];
 const document={getElementById:id=>e[id],createElement:element,querySelectorAll:()=>[]};
 function element(tag){return {tag,ownerDocument:document,hidden:false,disabled:false,value:'',textContent:'',dataset:{},children:[],
  append(...nodes){for(const node of nodes)node.remove=()=>{this.children=this.children.filter(x=>x!==node);};this.children.push(...nodes);},
  replaceChildren(...nodes){this.children=[];this.append(...nodes);},focus(){document.activeElement=this;},
  setAttribute(name,value){this[name]=value;},removeAttribute(name){delete this[name];},addEventListener(){},querySelector(){return null;},querySelectorAll(){return [];}};}
 for(const [markup,tag,id] of source('meetings.html').matchAll(/<(\w+)\b[^>]*\bid="([^"]+)"[^>]*>/g))e[id]={...element(tag),id,hidden:/\bhidden\b/.test(markup)};
 e.pAttachments.querySelector=()=>element('button');
 const reader=new Proxy(f.api,{get(obj,key){return obj[key]??(()=>{unexpected.push(key);throw Error(key);});}});
 t.after(()=>assert.deepEqual(unexpected,[]));
 const stub={bind(){},clearResults(){},reset(){}};
 f.e=e;f.roots=[];f.removed=[];
 const sibling=name=>({create:()=>({inspect(){},revoke(){}}),open(){},mount(root){
  f.roots.push(root);return {revoke(){f.removed.push(name);}};
 }});
 const ctx=vm.createContext({document,structuredClone,location:{hash:''},browser:{ewsReader:reader},PlannerUI:stub,OrganizerUI:stub,RosterUI:stub,
  files:withPanels?sibling('files'):null,preview:withPanels?sibling('preview'):null,
  window:{addEventListener(name,fn){if(name==='pagehide')hide.push(fn);}},adapter:f.adapter});
 const js=source('meetings.js'),init='const personalBrowser=bindPersonalBrowser();';
 assert.ok(js.includes(init));
 await vm.runInContext(enabled?js.replace(init,'const personalBrowser=bindPersonalBrowser(...Array(11),files,adapter,preview);'):js,ctx);
 f.owner=value=>{e.owner.value=value;return e.owner.onchange();};
 f.select=value=>{e.pCandidate.value=value;return e.pCandidate.onchange();};
 f.close=()=>hide.forEach(fn=>fn());
 await f.owner('a');await e.tabPersonal.onclick();await e.pList.onclick();await f.select('event&1');
 assert.deepEqual(f.calls,[]);await e.pOpen.onclick();assert.deepEqual(f.calls,f.inspect);
 assert.equal(e.pDetail.hidden,false);
 f.panel=e.pBrowse;f.root=f.panel.children.find(n=>n.children[0]?.textContent==='Проверить формат описания');
 f.edit=f.panel.children.find(n=>n.id==='pDescriptionDraft')?.children.find(n=>n.id==='pEditDescription');
 return f;
}

test('Контрпример: текст карточки скрывает HTML и CID, только кнопка запрашивает причины',async t=>{
 const f=await screen(t);
 assert.ok(f.root,'Нет проверки формата описания');
 const [button,status]=f.root.children;
 assert.equal(f.edit.value,'Исходный текст');f.edit.value='Мой черновик';f.edit.oninput();
 const pending=button.onclick();await button.onclick();await pending;
 assert.deepEqual(f.created,[['a','event&1','a@example.invalid']]);
 assert.deepEqual(f.calls,f.expected);assert.equal(f.parsed,1);
 assert.ok(!f.panel.hidden&&!f.root.hidden&&!status.hidden);
 assert.equal(status.textContent,'Описание содержит разметку.\nНе удалось проверить описание.\nВ описании есть ссылка на встроенное содержимое.\nСведения о вложениях не подтверждены.');
 assert.equal(f.edit.value,'Мой черновик');
});
for(const [label,kind,inline,stale,extra] of [
 ['обычный файл','FileAttachment',false,false,[]],
 ['встроенный файл','FileAttachment',true,false,['Есть встроенные вложения.']],
 ['вложенный элемент','ItemAttachment',false,false,['Есть вложенные элементы.']],
 ['встроенный файл другой версии','FileAttachment',true,true,['Сведения о вложениях не подтверждены.']]
])test(`HTML и CID в карточке: ${label}`,async t=>{
 const f=await screen(t,true,false,{kind,inline,stale}),[button,status]=f.root.children;
 assert.equal(f.edit.value,'Исходный текст');f.edit.value='Мой черновик';f.edit.oninput();
 assert.deepEqual(f.calls,f.inspect);assert.equal(status.textContent,'');
 await button.onclick();
 const reasons=['Описание содержит разметку.','Не удалось проверить описание.',
  'В описании есть ссылка на встроенное содержимое.',...extra];
 assert.deepEqual(f.created,[['a','event&1','a@example.invalid']]);
 assert.deepEqual(f.viewKeys,['read']);assert.deepEqual(f.reasons,reasons);
 assert.ok(!f.panel.hidden&&f.panel.children.includes(f.root)&&!f.root.hidden&&!status.hidden);
 assert.equal(status.textContent,reasons.join('\n'));assert.equal(f.edit.value,'Мой черновик');
 assert.deepEqual(f.calls,f.expected);assert.equal(f.parsed,1);
});
test('Чужая папка: после двух GetFolder нет даже GetItem владельца',async t=>{
 const f=await screen(t);f.proof.folderId='other';
 await f.root.children[0].onclick();
 assert.equal(f.root.children[1].textContent,'Не удалось проверить формат описания.');
 assert.deepEqual(f.calls,f.expected.slice(0,5));assert.equal(f.parsed,0);
});
for(const action of ['выбор','ящик','закрытие'])test(`Ожидание Best: ${action} отзывает владельца и убирает результат`,async t=>{
 const f=await screen(t),[button,status]=f.root.children;
 const late=Promise.withResolvers();f.delay=late.promise;
 const pending=button.onclick();assert.equal(await Promise.race([f.started.promise,pending.then(()=>false)]),true);
 if(action==='выбор')await f.select('two');
 else if(action==='ящик')await f.owner('b');
 else f.close();
 assert.equal(f.revoked,1);assert.ok(!f.panel.children.includes(f.root));
 late.resolve();await pending;button.disabled=false;await button.onclick();
 assert.equal(status.textContent,'');assert.equal(f.parsed,0);assert.deepEqual(f.calls,f.expected);
});
for(const field of ['owner','pCandidate'])for(const stage of ['GetFolder','Best'])
 test(`Тихая смена ${field} в ожидании ${stage} останавливает проверку без второго клика`,async t=>{
  const f=await screen(t,true,true),[button,status]=f.root.children,late=Promise.withResolvers();
  const input=f.e[field],previous=input.value,proof={...f.proof};
  f.pauseFolder=stage==='GetFolder';f.delay=late.promise;
  const prefix=f.pauseFolder?f.expected.slice(0,f.inspect.length+1):f.expected;
  const pending=button.onclick();
  assert.equal(await Promise.race([f.started.promise,pending.then(()=>false)]),true);
  assert.deepEqual(f.calls,prefix);
  input.value=field==='owner'?'b':'two';
  late.resolve();await pending;
  function stopped(){
   assert.deepEqual(f.calls,prefix);assert.equal(f.parsed,0);assert.deepEqual(f.proof,proof);
   assert.equal(f.revoked,1);assert.deepEqual([...f.removed].sort(),['files','preview']);
   for(const root of [...f.roots,f.root])assert.ok(!f.panel.children.includes(root));
   assert.equal(f.root.children.length,0);assert.equal(status.textContent,'');
   assert.equal(f.e.pDetail.hidden,true);assert.equal(f.e.pDetail.textContent,'');
  }
  stopped();input.value=previous;button.disabled=false;await button.onclick();stopped();
 });
test('Без адаптера остаётся локальный черновик без дополнительных чтений',async t=>{
 const f=await screen(t,false);
 assert.equal(f.root,undefined);assert.equal(f.edit.value,'Исходный текст');assert.deepEqual(f.created,[]);
 assert.deepEqual(f.calls,f.inspect);
});
