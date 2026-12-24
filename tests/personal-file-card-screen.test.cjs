'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const vm=require('node:vm'),{readFileSync}=require('node:fs');
const {createHash}=require('node:crypto');
const js=readFileSync('xpi/meetings.js','utf8'),html=readFileSync('xpi/meetings.html','utf8');
const ui=readFileSync('xpi/personal-file-panel.js','utf8');
const start='2030-03-04T10:00:00Z',end='2030-03-04T11:00:00Z';
const info={owner:'a@example.invalid',subject:'Встреча',start,end,revision:'private-revision'};
async function page(t,{personalList,personalInspect,create,adapter=true,module=true,descriptionAdapter,previewAdapter,createForSave}){
 const e={},document={getElementById:id=>e[id],createElement:element,querySelectorAll:()=>[]};
 function element(tag){return {tag,ownerDocument:document,hidden:false,disabled:false,value:'',textContent:'',dataset:{},children:[],
  append(...nodes){for(const node of nodes)node.remove=()=>{this.children=this.children.filter(x=>x!==node);};this.children.push(...nodes);},
  replaceChildren(...nodes){this.children=[];this.append(...nodes);},focus(){document.activeElement=this;},
  setAttribute(name,value){this[name]=value;},removeAttribute(name){delete this[name];},addEventListener(){},querySelector(){return null;},querySelectorAll(){return [];}};}
 for(const [markup,tag,id] of html.matchAll(/<(\w+)\b[^>]*\bid="([^"]+)"[^>]*>/g))e[id]={...element(tag),id,hidden:/\bhidden\b/.test(markup)};
 e.pAttachments.querySelector=()=>element('button');
 const api={inspect:async()=>({calendars:['a','b'].map(key=>({key,mail:key+'@example.invalid'}))}),
  personalList,personalInspect};
 const unexpected=[];
 const reader=new Proxy(api,{get(obj,key){return obj[key]??(()=>{unexpected.push(key);throw Error(key);});}});
 t.after(()=>assert.deepEqual(unexpected,[]));
 const stub={bind(){},clearResults(){},reset(){}};
 const ctx=vm.createContext({document,structuredClone,location:{hash:''},browser:{ewsReader:reader},PlannerUI:stub,OrganizerUI:stub,RosterUI:stub});
 if(module)vm.runInContext(ui,ctx);
 const init='const personalBrowser=bindPersonalBrowser();';
 assert.ok(js.includes(init));
 const download={data:new Map()};
 if(createForSave)Object.assign(ctx,{Blob,atob,btoa,URL:{createObjectURL(data){download.data.set('blob:local',data);return 'blob:local';},revokeObjectURL(url){download.data.delete(url);}}});
 ctx.fileAdapter={create,mount:ctx.PersonalFilePanel,createForSave};
 Object.assign(ctx,{descriptionAdapter,previewAdapter});
 await vm.runInContext(adapter?js.replace(init,'const personalBrowser=bindPersonalBrowser(...Array(11),fileAdapter,descriptionAdapter,previewAdapter);'):js,ctx);
 async function owner(value){e.owner.value=value;await e.owner.onchange();}
 function select(value){e.pCandidate.value=value;return e.pCandidate.onchange();}
 return {e,document,owner,select,download};
}
async function screen(t,{adapter=true,module=true,change={},delay}={}){
 const calls=[],events=[];
 function files(key,id,owner){
  events.push([key,id,owner]);
  const revoke=()=>events.push('revoke');
  const port={revoke,open(){events.push('open');return {opening:1,files:[{name:'План.txt',size:3}]};},
   watch:()=>true,compare(){events.push('compare');return true;},read(){events.push('read');return true;}};
  return {revoke,inspect:async()=>{events.push('inspect');await delay;return port;}};
 }
 const {e,document,owner,select}=await page(t,{adapter,module,create:files,
  personalList:async key=>({key,rows:['one','two'].map(id=>({id,start,end,title:id}))}),
  personalInspect:async(key,id)=>{calls.push([key,id]);return {...info,...change};}});
 await owner('a');await e.tabPersonal.onclick();await e.pList.onclick();select('one');
 assert.deepEqual(events,[]);assert.equal(e.pOpen.disabled,false);
 await e.pOpen.onclick();assert.deepEqual(calls,[['a','one']]);
 const root=e.pBrowse.children.find(n=>n.children[0]?.textContent==='Открыть файлы');
 return {e,events,document,root,owner,select};
}

test('Контрпример: проверенная карточка предлагает файлы, но не открывает их сама',async t=>{
 const {root,events,e}=await screen(t);
 assert.equal(e.pDetail.hidden,false);assert.ok(root,'Нет кнопки открытия файлов');
 assert.deepEqual(events,[['a','one',info.owner]]);
 await root.children[0].onclick();
 const [,list]=root.children[0].children;
 assert.deepEqual(list.children.map(n=>n.textContent),['Сравнить метаданные №1: План.txt (3 Б)','']);
 await list.children[0].onclick();
 assert.deepEqual(events,[['a','one',info.owner],'inspect','open','compare']);
 assert.doesNotMatch(e.pDetail.textContent,/private-revision/);
});

test('Без адаптера или модуля остаётся штатный просмотр; чужой ящик и другое время отклонены',async t=>{
 for(const options of [{adapter:false},{module:false},{change:{owner:'b@example.invalid'}},{change:{end:'2030-03-04T12:00:00Z'}}]){
  const {root,events,e}=await screen(t,options);
  assert.equal(root,undefined);assert.deepEqual(events,[]);assert.equal(e.pDetail.hidden,!!options.change);
  if(!options.change)assert.match(e.pDetail.textContent,/Тема: Встреча/);
 }
});

for(const action of ['сброс','выбор','ящик'])test(`Открытые файлы: ${action} отзывает старые кнопки`,async t=>{
 const {root,events,e,select,owner}=await screen(t);
 const opener=root.children[0];await opener.onclick();
 const [,list]=root.children[0].children,compare=list.children[0];
 if(action==='сброс')await e.pList.onclick();
 else if(action==='выбор')select('two');
 else await owner('b');
 assert.ok(e.pDetail.hidden);assert.ok(!e.pBrowse.children.includes(root));
 assert.deepEqual(root.children,[]);assert.deepEqual(list.children,[]);
 await compare.onclick();await opener.onclick();
 assert.deepEqual(events,[['a','one',info.owner],'inspect','open','revoke']);
});

test('Остаться: выбор, панель и черновик сохранены, фокус возвращается к теме',async t=>{
 const {root,events,e,select,document}=await screen(t);
 await root.children[0].onclick();const section=root.children[0];
 const field=e.pNewSubject;field.value='Черновик';field.oninput();select('two');
 const stay=e.pBrowse.children.at(-1).children[1];assert.equal(stay.textContent,'Остаться');
 assert.equal(document.activeElement,stay);stay.onclick();
 assert.equal(document.activeElement,field);assert.equal(field.value,'Черновик');assert.equal(e.pCandidate.value,'one');
 assert.equal(root.children[0],section);assert.ok(e.pBrowse.children.includes(root));
 await section.children[1].children[0].onclick();
 assert.deepEqual(events,[['a','one',info.owner],'inspect','open','compare']);
});

test('Тихая смена выбора отзывает порт один раз и не сбрасывает черновик',async t=>{
 const {root,events,e}=await screen(t);
 await root.children[0].onclick();
 const compare=root.children[0].children[1].children[0];
 e.pNewSubject.value='Черновик';e.pNewSubject.oninput();
 e.pCandidate.value='two';await compare.onclick();
 assert.deepEqual(events,[['a','one',info.owner],'inspect','open','revoke']);
 e.pCandidate.value='one';compare.disabled=false;await compare.onclick();
 assert.equal(e.pNewSubject.value,'Черновик');
 assert.deepEqual(events,[['a','one',info.owner],'inspect','open','revoke']);
});

test('Поздний ответ после смены выбора не открывает список и не забирает фокус',async t=>{
 const {promise,resolve}=Promise.withResolvers();
 const {root,events,e,select,document}=await screen(t,{delay:promise});
 const pending=root.children[0].onclick();select('two');e.pCandidate.focus();resolve();await pending;
 assert.equal(document.activeElement,e.pCandidate);assert.deepEqual(root.children,[]);
 assert.deepEqual(events,[['a','one',info.owner],'inspect','revoke']);
});

function fileHost(combined=false,{exportFile=false,withoutSnapshot=false,stale=false,bestRead=true,canModify=true,secondName='План',beforeList,swapRecheck=false}={}){
 const host=vm.createContext({structuredClone});
 const packaged=process.env.EWS_CARD_XPI_DIR;
 if(packaged!==undefined){
  assert.ok(packaged.trim(),'Не задан каталог EWS_CARD_XPI_DIR');
  const api=readFileSync(require('node:path').join(packaged,'api.js'),'utf8');
  const from='function makeEwsRuntime(URL){',to='return {Ews,OrganizerController,OccurrenceController:ReaderMeetingController,cacheSync,createSharedPeriod};';
  for(const anchor of [from,to])assert.ok(api.indexOf(anchor)>=0&&api.indexOf(anchor)===api.lastIndexOf(anchor));
  assert.ok(api.indexOf(from)<api.indexOf(to));
  // Тестовая область видит приватные модули только из архива.
  const code=api.slice(api.indexOf(from),api.indexOf(to))+
   'return {Ews,MeetingWire,MeetingController,PersonalFileOwner,PersonalFileResponse,PersonalFileCheck,PersonalFilePreview,PersonalDescriptionOwner};}';
  Object.assign(host,vm.runInContext(`(${code})()`,host,{filename:'api.js'}));
 }else for(const name of ['core','meeting-wire','meeting-controller','personal-file-query','personal-file-metadata',
  'personal-file-response','personal-file-check','personal-file-recheck','personal-file-read','personal-file-choice','personal-file-session'])
  vm.runInContext(readFileSync(`xpi/${name}.js`,'utf8'),host,{filename:name});
 const {soap,m,t,wrap}=host.Ews,W=host.MeetingWire;
 const row={id:'e&1',ck:'v',title:info.subject,a:start,b:end,itemType:'Single',dateOnly:false,cancelled:false,guests:[],organizer:null};
 const box={key:'a',email:info.owner,rows:[row],gen:3,ready:true,c:{getProperty:()=>false}};
 const el=(namespaceURI,localName,children=[],attrs={},textContent='')=>
  ({namespaceURI,localName,children,textContent,getAttribute:k=>attrs[k]??null});
 const leaf=(name,text)=>el(t,name,[],{},text);
 function response(op,box){
  const msg=el(m,op+'ResponseMessage',[el(m,'ResponseCode',[],{},'NoError'),box],{ResponseClass:'Success'});
  const result=el(m,op+'Response',[el(m,'ResponseMessages',[msg])]);
  return {documentElement:el(soap,'Envelope',[el(soap,'Body',[result])])};
 }
 const ids=['hidden','second&2'],bytes=[Buffer.from([0,255,1,2]),Buffer.from([3,4,128,0])];
 const attachments=el(t,'Attachments',ids.map((Id,i)=>el(t,'FileAttachment',[el(t,'AttachmentId',[],{Id}),
  leaf('Name',i===1?secondName:'План'),leaf('Size','4'),leaf('IsInline','false'),leaf('ContentType','text/plain')])));
 const id=el(t,'ItemId',[],{Id:row.id,ChangeKey:row.ck}),has=leaf('HasAttachments','true');
 const metadataXml='<metadata/>',metadataId=stale?el(t,'ItemId',[],{Id:row.id,ChangeKey:'other'}):id;
 const card=[id,el(t,'ParentFolderId',[],{Id:'cal'}),leaf('Subject',row.title),leaf('CalendarItemType','Single'),
  leaf('IsMeeting','false'),leaf('IsCancelled','false'),leaf('IsAllDayEvent','false'),leaf('Start',start),leaf('End',end),has,attachments];
 const best=['GetItem',W.personalDescriptionRequest(row.id)],bestStarted=Promise.withResolvers(),bestLate=Promise.withResolvers();
 const events=[];
 const parser={parseFromString(xml){
  if(combined&&xml==='<best/>'){
   events.push('parse');
   return response('GetItem',el(m,'Items',[el(t,'CalendarItem',[...card,leaf('IsRecurring','false'),
    el(t,'Organizer',[el(t,'Mailbox',[leaf('EmailAddress',box.email),leaf('RoutingType','SMTP')])]),
    el(t,'EffectiveRights',[leaf('Read',String(bestRead)),leaf('Modify','false')]),
    el(t,'Body',[],{BodyType:'HTML',IsTruncated:'false'},'<b>Текст</b>')])]));
  }
  if(xml==='<folder/>')return response('GetFolder',el(m,'Folders',[el(t,'CalendarFolder',[el(t,'FolderId',[],{Id:'cal'})])]));
  if(xml==='<swapped/>')return response('GetItem',el(m,'Items',[
   el(t,'CalendarItem',[metadataId,has,el(t,'Attachments',[...attachments.children].reverse())])]));
  if(xml==='<card/>'||xml===metadataXml)return response('GetItem',el(m,'Items',[
   el(t,'CalendarItem',xml==='<card/>'?card:[metadataId,has,attachments])]));
  const i=['<first/>','<second/>'].indexOf(xml);
  if(i<0)throw Error('Неизвестный ответ');
  return response('GetAttachment',el(m,'Attachments',[el(t,'FileAttachment',[
   el(t,'AttachmentId',[],{Id:ids[i],RootItemId:row.id,RootItemChangeKey:row.ck}),
   leaf('Size','4'),leaf('Content',bytes[i].toString('base64'))])]));
 }};
 const inspect=[['GetFolder',W.folderRequest('calendar','')],['GetFolder',W.folderRequest('calendar',box.email)],
  ['GetItem',W.personalReadRequest(row.id,true,true)]];
 const metadata=['GetItem',wrap('<m:GetItem><m:ItemShape><t:BaseShape>IdOnly</t:BaseShape><t:AdditionalProperties>'+
  '<t:FieldURI FieldURI="item:HasAttachments"/><t:FieldURI FieldURI="item:Attachments"/>'+
  '</t:AdditionalProperties></m:ItemShape><m:ItemIds><t:ItemId Id="e&amp;1"/></m:ItemIds></m:GetItem>')];
 const downloads=['hidden','second&amp;2'].map(id=>wrap(
  `<m:GetAttachment><m:AttachmentIds><t:AttachmentId Id="${id}"/></m:AttachmentIds></m:GetAttachment>`));
 const calls=[],received=[],started=Promise.withResolvers(),late=Promise.withResolvers();
 let metadataRequests=0;
 const ctl=new host.MeetingController({binding:key=>key===box.key?box:null,offline:()=>false,
  ownerStillMatches:()=>true,parser:()=>parser,credentials:async()=>{},
  async call(binding,auth,op,body){
   assert.equal(binding,box);calls.push([op,body]);
   if(op==='GetFolder')return '<folder/>';
   if(combined&&op==='GetItem'&&body===best[1]){bestStarted.resolve(true);await bestLate.promise;return '<best/>';}
   if(swapRecheck&&op==='GetItem'&&body===metadata[1]&&++metadataRequests===2)return '<swapped/>';
   if(op==='GetItem')return body===metadata[1]?metadataXml:'<card/>';
   if(op!=='GetAttachment'||!downloads.includes(body))throw Error('Неизвестный запрос');
   started.resolve(true);await late.promise;
   return ['<first/>','<second/>'][downloads.indexOf(body)];
  }});
 const hash=data=>createHash('sha256').update(data).digest('hex');
 // Доказательство остаётся прежним: старый порт должна отозвать сама карточка.
 const proof={mailboxKey:box.key,itemId:row.id,owner:box.email,changeKey:row.ck,generation:7,personal:true,complete:true,canRead:true,folderId:'cal'};
 let snapshot,referenceSnapshot;
 const receive=file=>received.push(hash(Buffer.from(file.base64,'base64')));
 const adapter={personalList:ctl.personalList.bind(ctl),personalInspect:ctl.personalInspect.bind(ctl),
  create(key,itemId,owner){
   assert.deepEqual([key,itemId,owner],[box.key,row.id,box.email]);
   const files=referenceSnapshot?host.PersonalFileOwner(ctl,()=>proof,receive,referenceSnapshot):
    host.PersonalFileOwner(ctl,()=>proof,receive);
   return {...files,readConfirmed:true};
  }};
 if(exportFile)adapter.createForSave=(key,itemId,owner,receive)=>{
  assert.deepEqual([key,itemId,owner],[box.key,row.id,box.email]);
  return {...host.PersonalFileOwner(ctl,()=>proof,receive,referenceSnapshot),readConfirmed:true};
 };
 if(combined){
  if(packaged)vm.runInContext(readFileSync(require('node:path').join(packaged,'personal-file-preview-ui.js'),'utf8'),host);
  else for(const name of ['personal-file-preview','personal-file-preview-ui','personal-description-risk','personal-description-summary','personal-description-owner'])
   vm.runInContext(readFileSync(`xpi/${name}.js`,'utf8'),host,{filename:name});
  // Тот же минимальный ответ, что у порта файлов; разбор локальный, без запроса.
  snapshot=host.PersonalFileResponse.parse(parser,metadataXml,proof);
  if(stale)assert.equal(snapshot,null);
  else {
   assert.ok(host.PersonalFileCheck.validSnapshot(snapshot));
   referenceSnapshot=structuredClone(snapshot);
  }
  adapter.descriptionAdapter={create(...args){
   events.push(['format',...args]);
   const owner=host.PersonalDescriptionOwner(ctl,()=>proof,withoutSnapshot?undefined:snapshot);
   return {inspect:owner.inspect,revoke(){events.push('revoke');owner.revoke();}};
  }};
  const binding=Object.freeze(referenceSnapshot?{...proof,referenceSnapshot}:{...proof});
  const current=()=>({...proof,canModify,snapshot});
  adapter.previewAdapter={mount:host.PersonalFilePreviewUI,open(...args){
   events.push(['preview',...args]);
   const session=host.PersonalFilePreview(binding,current);
   if(!session)return null;
   beforeList?.(proof);
   const files=session.list();
   if(files===null)return null;
   return {files,remove(i){events.push(i);return session.remove(i);},
    view:session.view,cancel(){events.push('cancel');session.cancel();}};
  }};
 }
 return {adapter,proof,snapshot,calls,received,started,late,expected:hash(bytes[1]),inspect,metadata,download:['GetAttachment',downloads[1]],
  bestStarted,bestLate,events,formatCalls:[...inspect,...inspect.slice(0,2),best]};
}

for(const field of ['pCandidate','owner'])for(const action of ['inspect','compare','read'])
 test(`Карточка VM: тихая смена ${field} перед ${action} окончательно отзывает файлы`,async t=>{
  const {adapter,calls,received,late,inspect,metadata}=fileHost();
  late.resolve();
  const {e,owner,select}=await page(t,adapter);
  await owner('a');await e.tabPersonal.onclick();await e.pList.onclick();select('e&1');await e.pOpen.onclick();
  const prefix=[...inspect];
  assert.deepEqual(calls,prefix);assert.deepEqual(received,[]);
  const root=e.pBrowse.children.find(n=>n.children[0]?.textContent==='Открыть файлы');
  const opener=root.children[0];
  let list,button=opener;
  if(action!=='inspect'){
   await opener.onclick();prefix.push(...inspect,metadata);
   assert.deepEqual(calls,prefix);assert.deepEqual(received,[]);
   list=root.children[0].children[1];button=list.children[action==='compare'?2:3];
   assert.match(button.textContent,/№2: План/);
  }
  const previous=e[field].value;
  e[field].value=field==='owner'?'b':'';
  await button.onclick();
  assert.deepEqual(calls,prefix);assert.deepEqual(received,[]);
  assert.deepEqual(root.children,[]);assert.ok(!e.pBrowse.children.includes(root));
  if(list)assert.deepEqual(list.children,[]);
  assert.doesNotMatch(e.pDetail.textContent,/План/);
  e[field].value=previous;
  button.disabled=false;await button.onclick();await opener.onclick();
  assert.deepEqual(calls,prefix);assert.deepEqual(received,[]);assert.deepEqual(root.children,[]);
 });

for(const field of ['owner','pCandidate'])test(`Тихая смена ${field} при GetAttachment запрещает выдачу до получателя`,async t=>{
 const {adapter,calls,received,started,late,inspect,metadata,download}=fileHost();
 const {e,owner,select}=await page(t,adapter);
 await owner('a');await e.tabPersonal.onclick();await e.pList.onclick();select('e&1');await e.pOpen.onclick();
 const root=e.pBrowse.children.find(n=>n.children[0]?.textContent==='Открыть файлы');
 await root.children[0].onclick();
 const list=root.children[0].children[1],second=list.children[3],status=list.children[4];
 const pending=second.onclick();
 assert.equal(await Promise.race([started.promise,pending.then(()=>false)]),true);
 const trace=[...inspect,...inspect,metadata,metadata,download];
 assert.deepEqual(calls,trace);assert.deepEqual(received,[]);
 const previous=e[field].value;
 e[field].value=field==='owner'?'b':'';
 late.resolve();await pending;
 assert.deepEqual(received,[]);assert.deepEqual(calls,trace);
 assert.notEqual(status.textContent,'№2: файл прочитан.');
 assert.deepEqual(list.children,[]);assert.deepEqual(root.children,[]);
 assert.ok(!e.pBrowse.children.includes(root));assert.equal(e.pDetail.textContent,'');
 e[field].value=previous;second.disabled=false;await second.onclick();
 assert.deepEqual(received,[]);assert.deepEqual(calls,trace);
});

test('Карточка VM: возврат в ящик не возобновляет GetAttachment, новый выбор №2 даёт SHA-256 второго файла',async t=>{
 const {adapter,calls,received,started,late,expected,inspect,metadata,download}=fileHost();
 const {e,owner,select,document}=await page(t,adapter),requests=[];
 async function open(){
  await e.pList.onclick();select('e&1');assert.equal(e.pOpen.disabled,false);
  await e.pOpen.onclick();requests.push(...inspect);assert.deepEqual(calls,requests);
  assert.equal(e.pDetail.hidden,false);
  assert.match(e.pDetail.textContent,/Ящик: a@example\.invalid · Тема: Встреча ·/);
  assert.match(e.pDetail.textContent,/Файлов: 2, общий размер: 8 байт/);
  assert.match(e.pDetail.textContent,/Вложения:\n1\. План \(4 байт\)\n2\. План \(4 байт\)/);
  const root=e.pBrowse.children.find(n=>n.children[0]?.textContent==='Открыть файлы');
  assert.ok(root);await root.children[0].onclick();
  requests.push(...inspect,metadata);assert.deepEqual(calls,requests);
  const [close,list]=root.children[0].children;
  assert.equal(close.textContent,'Закрыть файлы');
  assert.deepEqual(list.children.map(n=>n.textContent),[
   'Сравнить метаданные №1: План (4 Б)','Прочитать файл №1: План (4 Б)',
   'Сравнить метаданные №2: План (4 Б)','Прочитать файл №2: План (4 Б)','']);
  return {root,list,close,second:list.children[3],status:list.children[4]};
 }
 await owner('a');await e.tabPersonal.onclick();
 const old=await open(),pending=old.second.onclick();
 let timer;
 try{
  const timeout=new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('GetAttachment не начался')),1000);});
  assert.equal(await Promise.race([started.promise,pending.then(()=>false),timeout]),true);
 }finally{clearTimeout(timer);}
 requests.push(metadata,download);assert.deepEqual(calls,requests);
 assert.equal(old.status.textContent,'№2: чтение…');assert.deepEqual(received,[]);
 await owner('b');assert.equal(e.owner.value,'b');assert.ok(e.pDetail.hidden);
 assert.ok(!e.pBrowse.children.includes(old.root));assert.deepEqual(old.list.children,[]);
 await owner('a');const fresh=await open();
 late.resolve();await pending;
 old.second.disabled=false;await old.second.onclick();
 assert.deepEqual(received,[]);assert.deepEqual(calls,requests);
 assert.equal(document.activeElement,fresh.close);assert.equal(fresh.status.textContent,'');
 await fresh.second.onclick();requests.push(metadata,download);
 assert.deepEqual(calls,requests);assert.deepEqual(received,[expected]);
 assert.equal(fresh.status.textContent,'№2: файл прочитан.');assert.equal(document.activeElement,fresh.second);
});

async function combinedScreen(t,options={}){
 const f=fileHost(true,options),{e,owner,select,document}=await page(t,f.adapter),trace=[];
 if(!options.deferDownload)f.late.resolve();
 await owner('a');await e.tabPersonal.onclick();
 async function open(){
  await e.pList.onclick();select('e&1');await e.pOpen.onclick();trace.push(...f.inspect);
  const root=title=>e.pBrowse.children.find(n=>n.children[0]?.textContent===title);
  const files=root('Открыть файлы'),preview=root('Предпросмотр изменений файлов'),format=root('Проверить формат описания');
  const [opener]=files.children,[show]=preview.children,[check,result]=format.children;
  await opener.onclick();trace.push(...f.inspect,f.metadata);
  const list=files.children[0].children[1],read=list.children[3];
  assert.deepEqual(f.calls,trace);
  if(options.deferPreview)return {files,preview,format,opener,show,check,result,list,read};
  show.onclick();const remove=preview.children[0].children[2];
  if(options.stale||options.canModify===false){
   assert.equal(preview.children[0].children[0].textContent,'Предпросмотр недоступен.');
   assert.equal(remove,undefined);
  }else assert.equal(remove.textContent,'Удалить №2: План (4 Б)');
  assert.deepEqual(f.calls,trace);assert.deepEqual(f.received,[]);
  return {files,preview,format,opener,show,check,result,list,read,remove};
 }
 const old=await open();
 if(options.deferPreview)assert.deepEqual(f.events,[['format','a','e&1',info.owner]]);
 else assert.deepEqual(f.events,[['format','a','e&1',info.owner],['preview','a','e&1',info.owner]]);
 return {...f,e,select,document,open,old,trace};
}

for(const secondName of ['архив/Отчёт.txt','папка\\архив／Отчёт.txt','От\u200bчёт.txt'])
 test(`Сводка, чтение, предпросмотр и До: одна подпись для ${JSON.stringify(secondName)}`,async t=>{
  const {e,old,calls,trace,received}=await combinedScreen(t,{secondName,deferPreview:true});
  const label='№2: Отчёт.txt (4 Б)';
  assert.equal(old.read.textContent,'Прочитать файл '+label);
  old.show.onclick();const remove=old.preview.children[0].children[2];
  assert.equal(remove.textContent,'Удалить '+label);remove.onclick();
  const before=old.preview.children[0].children[0];
  assert.equal(before['aria-label'],'До');assert.equal(before.children[1].children[1].textContent,label);
  assert.deepEqual(calls,trace);assert.deepEqual(received,[]);
  assert.match(e.pDetail.textContent,/Вложения:\n1\. План \(4 байт\)\n2\. Отчёт\.txt \(4 байт\)/);
 });

test('Без адаптера: текстовые подписи, неполный список и описание',async t=>{
 const files=Object.freeze(['CON.txt','План: №1?*','путь\\От\u2028чёт.txt','\u200b'].map((name,size)=>Object.freeze({name,size})));
 const {e}=await screen(t,{adapter:false,change:{attachmentInfo:{files,partial:true},description:'путь/текст'}});
 assert.ok(e.pDetail.textContent.includes('Только известные файлы: 4, общий размер: 6 байт'));
 assert.equal(e.pDetail.textContent.split('Вложения:\n')[1],
  '1. CON.txt (0 байт)\n2. План: №1?* (1 байт)\n3. Отчёт.txt (2 байт)\n4. вложение (3 байт)\nсписок неполный\nОписание: путь/текст');
});

const htmlReasons='Описание содержит разметку.\nНе удалось проверить описание.';
const unknownFiles='Сведения о вложениях не подтверждены.';

for(const [index,label,failure] of [
 [2,'Сравнить метаданные','№2: совпадение не подтверждено.'],
 [3,'Прочитать файл','№2: не удалось прочитать файл.']
])test(`Три панели: ${label} №2 — перестановка одноимённых файлов в повторном GetItem`,async t=>{
 const {e,old,document,calls,trace,metadata,received,started,late}=await combinedScreen(t,
  {swapRecheck:true,deferDownload:true,deferPreview:true});
 const draft=e.pNewSubject,button=old.list.children[index],status=old.list.children[4];
 draft.value='Черновик';draft.oninput();
 assert.equal(button.textContent,`${label} №2: План (4 Б)`);
 assert.deepEqual(calls,trace);assert.deepEqual(received,[]);
 const pending=button.onclick();
 const downloading=await Promise.race([started.promise,pending.then(()=>false)]);
 if(downloading)late.resolve();
 await pending;
 trace.push(metadata);
 assert.deepEqual(calls.slice(0,trace.length),trace);
 assert.ok(e.pBrowse.children.includes(old.files));
 assert.equal(old.files.children[0].children[1],old.list);
 assert.equal(old.list.children[4],status);assert.equal(status.role,'status');
 for(const node of [old.files,old.files.children[0],old.list,status])assert.equal(node.hidden,false);
 assert.equal(document.activeElement,button);assert.equal(draft.value,'Черновик');
 assert.deepEqual({status:status.textContent,downloading,extra:calls.slice(trace.length),received},
  {status:failure,downloading:false,extra:[],received:[]});
});

test('Три панели: подмена порядка одноимённых файлов после чтения №2 до открытия предпросмотра',async t=>{
 const {e,old,document,snapshot,calls,trace,metadata,download,received,expected,events}=await combinedScreen(t,{deferPreview:true});
 const draft=e.pNewSubject,detail=e.pDetail.textContent,opening=['preview','a','e&1',info.owner];
 draft.value='Черновик';draft.oninput();
 assert.equal(old.read.textContent,'Прочитать файл №2: План (4 Б)');
 await old.read.onclick();trace.push(metadata,download);
 assert.equal(old.list.children[4].textContent,'№2: файл прочитан.');
 function unchanged(){
  assert.deepEqual(calls,trace);assert.deepEqual(received,[expected]);assert.equal(draft.value,'Черновик');
 }
 unchanged();
 snapshot.attachments.reverse();
 old.show.onclick();
 const denied=old.preview.children[0],[status,cancel]=denied.children;
 assert.ok(e.pBrowse.children.includes(old.preview));assert.equal(old.preview.hidden,false);
 assert.deepEqual(denied.children.map(n=>n.textContent),['Предпросмотр недоступен.','Отмена']);
 assert.equal(status.role,'status');assert.equal(document.activeElement,cancel);
 assert.equal(e.pDetail.textContent,detail);unchanged();
 cancel.onclick();assert.equal(old.preview.children[0],old.show);assert.equal(document.activeElement,old.show);
 snapshot.attachments.reverse();
 old.show.onclick();
 const panel=old.preview.children[0],[,first,second,close]=panel.children;
 assert.deepEqual([first.textContent,second.textContent],['Удалить №1: План (4 Б)','Удалить №2: План (4 Б)']);
 cancel.onclick();assert.equal(old.preview.children[0],panel);assert.equal(document.activeElement,first);
 assert.deepEqual(events.slice(1),[opening,opening]);unchanged();
 e.pCandidate.value='';await old.read.onclick();e.pCandidate.value='e&1';
 for(const root of [old.files,old.preview,old.format]){
  assert.ok(!e.pBrowse.children.includes(root));assert.deepEqual(root.children,[]);
 }
 assert.deepEqual(old.list.children,[]);
 for(const button of [old.opener,old.read,old.show,cancel,first,second,close,old.check]){
  button.disabled=false;await button.onclick();
 }
 assert.deepEqual(events.slice(1),[opening,opening,'cancel','revoke']);unchanged();
});

test('Три панели: потеря привязки между открытием и list не выдаёт пустой список',async t=>{
 const {old,calls,trace,received,proof}=await combinedScreen(t,{deferPreview:true,beforeList:p=>{p.folderId='other';}});
 old.show.onclick();assert.equal(proof.folderId,'other');
 assert.deepEqual(old.preview.children[0].children.map(n=>n.textContent),['Предпросмотр недоступен.','Отмена']);
 assert.deepEqual(calls,trace);assert.deepEqual(received,[]);
});

for(const field of ['owner','folderId'])test(`Три панели: смена ${field} до открытия и подпись №2 после восстановления`,async t=>{
 const {e,old,proof,trace,calls,received,events,bestLate,formatCalls,metadata,download,expected}=await combinedScreen(t,
  {secondName:'архив/Отчёт.txt',deferPreview:true});
 const detail=e.pDetail.textContent,opening=['preview','a','e&1',info.owner];
 bestLate.resolve();await old.check.onclick();trace.push(...formatCalls);
 function intact(){
  for(const root of [old.files,old.preview,old.format])assert.ok(e.pBrowse.children.includes(root));
  assert.equal(e.pDetail.textContent,detail);assert.equal(old.format.children[1],old.result);
  assert.equal(old.result.textContent,htmlReasons);assert.equal(old.files.children[0].children[1].children[3],old.read);
  assert.deepEqual(calls,trace);assert.deepEqual(received,[]);
 }
 intact();
 const saved=proof[field];proof[field]=field==='owner'?'b@example.invalid':'other';
 old.show.onclick();
 const denied=old.preview.children[0];
 assert.deepEqual(denied.children.map(n=>n.textContent),['Предпросмотр недоступен.','Отмена']);
 assert.deepEqual(events.slice(1),['parse',opening]);intact();
 denied.children[1].onclick();proof[field]=saved;
 assert.equal(old.preview.children[0],old.show);old.show.onclick();
 const actions=old.preview.children[0].children,labels=['№1: План (4 Б)','№2: Отчёт.txt (4 Б)'];
 assert.deepEqual(actions.slice(1,3).map(n=>n.textContent),labels.map(s=>'Удалить '+s));
 actions[2].onclick();
 const [before,after,cancel]=old.preview.children[0].children;
 assert.equal(before['aria-label'],'До');assert.equal(after['aria-label'],'После');
 assert.deepEqual(before.children[1].children.map(n=>n.textContent),labels);
 assert.deepEqual(after.children[1].children.map(n=>n.textContent),labels.slice(0,1));
 assert.ok(cancel['aria-description'].includes('удаление файла '+labels[1]));
 cancel.onclick();assert.deepEqual(events.slice(1),['parse',opening,opening,1,'cancel']);intact();
 await old.read.onclick();assert.deepEqual(calls,[...trace,metadata,download]);assert.deepEqual(received,[expected]);
});

test('Три панели: без снимка у Best видны два файла, но сведения о вложениях не подтверждены',async t=>{
 const {e,old,trace,calls,received,bestLate,formatCalls}=await combinedScreen(t,{withoutSnapshot:true});
 assert.match(e.pDetail.textContent,/Файлов: 2, общий размер: 8 байт/);
 assert.equal(old.read.textContent,'Прочитать файл №2: План (4 Б)');
 bestLate.resolve();await old.check.onclick();
 assert.equal(old.result.textContent,htmlReasons+'\n'+unknownFiles);
 assert.deepEqual(calls,[...trace,...formatCalls]);assert.deepEqual(received,[]);
});

test('Три панели: общий снимок, причины HTML, чтение №2 и отмена удаления без записи',async t=>{
 const {e,old,document,trace,calls,events,received,bestLate,formatCalls,metadata,download,expected}=await combinedScreen(t);
 const detail=e.pDetail.textContent;
 assert.match(detail,/Вложения:\n1\. План \(4 байт\)\n2\. План \(4 байт\)/);
 assert.deepEqual(old.list.children.map(n=>n.textContent),[
  'Сравнить метаданные №1: План (4 Б)','Прочитать файл №1: План (4 Б)',
  'Сравнить метаданные №2: План (4 Б)','Прочитать файл №2: План (4 Б)','']);
 bestLate.resolve();await old.check.onclick();trace.push(...formatCalls);
 assert.equal(old.result.textContent,htmlReasons);assert.deepEqual(calls,trace);
 old.remove.onclick();
 const [before,after,cancel]=old.preview.children[0].children;
 const labels=group=>group.children[1].children.map(n=>n.textContent);
 assert.deepEqual(labels(before),['№1: План (4 Б)','№2: План (4 Б)']);
 assert.deepEqual(labels(after),['№1: План (4 Б)']);
 assert.equal(cancel.textContent,'Отмена');assert.match(cancel['aria-description'],/удаление файла №2/);
 assert.deepEqual(events.slice(2),['parse',1]);assert.deepEqual(calls,trace);assert.deepEqual(received,[]);
 await old.read.onclick();trace.push(metadata,download);
 assert.deepEqual(calls,trace);assert.deepEqual(received,[expected]);
 assert.equal(old.list.children[4].textContent,'№2: файл прочитан.');
 cancel.onclick();
 assert.equal(old.preview.children[0],old.show);assert.equal(document.activeElement,old.show);
 assert.equal(e.pDetail.textContent,detail);assert.equal(old.result.textContent,htmlReasons);
 assert.deepEqual(events.slice(2),['parse',1,'cancel']);
 assert.deepEqual(calls,trace);assert.deepEqual(received,[expected]);
});

test('Три панели: другая версия в минимальном GetItem не подтверждает файлы карточки',async t=>{
 const {e,old,trace,calls,received,bestLate,formatCalls}=await combinedScreen(t,{stale:true});
 assert.match(e.pDetail.textContent,/Файлов: 2, общий размер: 8 байт/);
 assert.deepEqual(old.list.children.map(n=>n.textContent),['Не удалось открыть список файлов.']);
 bestLate.resolve();await old.check.onclick();
 assert.equal(old.result.textContent,htmlReasons+'\n'+unknownFiles);
 assert.deepEqual(calls,[...trace,...formatCalls]);assert.deepEqual(received,[]);
});

test('Три панели: снимок не заменяет право изменения для предпросмотра и Read в Best',async t=>{
 const {old,trace,calls,received,bestLate,formatCalls}=await combinedScreen(t,{canModify:false,bestRead:false});
 assert.equal(old.read.textContent,'Прочитать файл №2: План (4 Б)');
 bestLate.resolve();await old.check.onclick();
 assert.equal(old.result.textContent,'Право на чтение не подтверждено.');
 assert.deepEqual(calls,[...trace,...formatCalls]);assert.deepEqual(received,[]);
});

for(const field of ['owner','pCandidate'])test(`Три панели: тихая смена ${field} перед чтением отзывает также предпросмотр и Best`,async t=>{
 const {e,old,trace,calls,events,received,bestStarted,bestLate,formatCalls}=await combinedScreen(t);
 const draft=e.pNewSubject;draft.value='Черновик';draft.oninput();
 old.remove.onclick();const cancel=old.preview.children[0].children[2];
 assert.equal(old.preview.children[0].children[0].children[1].children[1].textContent,'№2: План (4 Б)');
 const pending=old.check.onclick();trace.push(...formatCalls);
 assert.equal(await Promise.race([bestStarted.promise,pending.then(()=>false)]),true);
 if(field==='owner'){bestLate.resolve();await pending;assert.match(old.result.textContent,/разметку/);}
 const previous=e[field].value;e[field].value=field==='owner'?'b':'';
 await old.read.onclick();
 for(const root of [old.files,old.preview,old.format]){
  assert.ok(!e.pBrowse.children.includes(root));assert.equal(root.children.length,0);
 }
 assert.equal(old.list.children.length,0);assert.equal(old.result.textContent,'');assert.equal(e.pDetail.textContent,'');
 assert.equal(cancel['aria-description'],undefined);
 e[field].value=previous;bestLate.resolve();await pending;
 for(const button of [old.opener,old.read,cancel,old.show,old.remove,old.check]){button.disabled=false;await button.onclick();}
 assert.deepEqual(events.slice(2),field==='owner'?[1,'parse','cancel','revoke']:[1,'cancel','revoke']);
 assert.equal(old.result.textContent,'');assert.equal(draft.value,'Черновик');
 assert.deepEqual(calls,trace);assert.deepEqual(received,[]);
});

for(const action of ['remove','check','Best'])test(`Три панели: расхождение обнаружено при ${action}`,async t=>{
 const {e,old,trace,calls,events,received,bestStarted,bestLate,formatCalls}=await combinedScreen(t);
 let pending;
 if(action==='Best'){
  pending=old.check.onclick();trace.push(...formatCalls);
  assert.equal(await Promise.race([bestStarted.promise,pending.then(()=>false)]),true);
 }
 e.owner.value='b';bestLate.resolve();
 await (pending||old[action].onclick());
 assert.equal(e.pDetail.textContent,'');assert.equal(old.result.textContent,'');
 for(const root of [old.files,old.preview,old.format])assert.equal(root.children.length,0);
 e.owner.value='a';await old.read.onclick();old.remove.onclick();await old.check.onclick();
 assert.deepEqual(events.slice(-2),['cancel','revoke']);assert.deepEqual(calls,trace);assert.deepEqual(received,[]);
});

test('Три панели: поздний Best не затрагивает повторно открытую карточку',async t=>{
 const {e,old,open,document,trace,calls,received,events,bestStarted,bestLate,formatCalls}=await combinedScreen(t);
 const pending=old.check.onclick();trace.push(...formatCalls);
 assert.equal(await Promise.race([bestStarted.promise,pending.then(()=>false)]),true);
 e.pCandidate.value='';await old.read.onclick();e.pCandidate.value='e&1';
 const fresh=await open(),detail=e.pDetail.textContent;
 bestLate.resolve();await pending;await old.check.onclick();old.remove.onclick();
 assert.equal(document.activeElement,fresh.preview.children[0].children[1]);
 assert.equal(e.pDetail.textContent,detail);assert.equal(fresh.result.textContent,'');
 assert.ok(!events.includes('parse'));assert.deepEqual(calls,trace);assert.deepEqual(received,[]);
 fresh.remove.onclick();assert.equal(fresh.preview.children[0].children[0]['aria-label'],'До');
});

test('Остаться сохраняет все три панели и черновик',async t=>{
 const {e,old,select,document,trace,calls,received,bestLate,formatCalls,metadata,download,expected}=await combinedScreen(t);
 const draft=e.pNewSubject;draft.value='Черновик';draft.oninput();select('');
 const stay=e.pBrowse.children.at(-1).children[1];assert.equal(stay.textContent,'Остаться');stay.onclick();
 assert.equal(document.activeElement,draft);assert.equal(e.pCandidate.value,'e&1');
 old.remove.onclick();assert.equal(old.preview.children[0].children[1]['aria-label'],'После');
 bestLate.resolve();await old.check.onclick();assert.match(old.result.textContent,/разметку/);
 assert.deepEqual(calls,[...trace,...formatCalls]);assert.deepEqual(received,[]);
 await old.read.onclick();assert.deepEqual(calls,[...trace,...formatCalls,metadata,download]);
 assert.deepEqual(received,[expected]);assert.equal(draft.value,'Черновик');
});

test('Личный файл: приёмник выгрузки даёт ссылку на выбранные байты, отзывается без повторного чтения',async t=>{
 const {adapter,started,late,expected,received}=fileHost(true,{exportFile:true});
 const {e,owner,select,download}=await page(t,adapter);
 await owner('a');await e.tabPersonal.onclick();await e.pList.onclick();select('e&1');await e.pOpen.onclick();
 const root=e.pBrowse.children.find(n=>n.children[0]?.textContent==='Открыть файлы');
 assert.ok(root);await root.children[0].onclick();
 const [close,list]=root.children[0].children,pending=list.children[3].onclick();
 assert.equal(await Promise.race([started.promise,pending.then(()=>false)]),true);late.resolve();await pending;
 const link=root.children.find(n=>n.tag==='a');assert.ok(link,'После ответа должна быть ссылка сохранения');
 assert.equal(link.download,'План');assert.match(link.textContent,/№2/);
 const blob=download.data.get(link.href);assert.equal(blob.type,'application/octet-stream');
 const bytes=Buffer.from(await blob.arrayBuffer());assert.equal(createHash('sha256').update(bytes).digest('hex'),expected);
 assert.equal(download.data.size,1);assert.deepEqual(received,[]);
 close.onclick();assert.equal(download.data.size,0);assert.equal(root.children.includes(link),false);
 let blocked=false;link.onclick({preventDefault(){blocked=true;}});assert.equal(blocked,true);
});

for(const cause of ['owner','folderId','canRead','order'])test(`Сохранение файла: ${cause} во время получения не оставляет ссылку`,async t=>{
 const {adapter,started,late,proof}=fileHost(true,{exportFile:true,swapRecheck:cause==='order'});
 const {e,owner,select,download}=await page(t,adapter);
 await owner('a');await e.tabPersonal.onclick();await e.pList.onclick();select('e&1');await e.pOpen.onclick();
 const root=e.pBrowse.children.find(n=>n.children[0]?.textContent==='Открыть файлы');
 await root.children[0].onclick();const pending=root.children[0].children[1].children[3].onclick();
 if(cause!=='order'){
  assert.equal(await Promise.race([started.promise,pending.then(()=>false)]),true);
  proof[cause]=cause==='canRead'?false:'other';
 }
 late.resolve();await pending;
 assert.equal(download.data.size,0);assert.equal(root.children.some(n=>n.tag==='a'),false);
});

test('Сохранение файла: после ответа повторная проверка отзыва при нажатии отменяет сохранение',async t=>{
 const {adapter,started,late,proof}=fileHost(true,{exportFile:true});
 const {e,owner,select,download}=await page(t,adapter);
 await owner('a');await e.tabPersonal.onclick();await e.pList.onclick();select('e&1');await e.pOpen.onclick();
 const root=e.pBrowse.children.find(n=>n.children[0]?.textContent==='Открыть файлы');
 await root.children[0].onclick();const pending=root.children[0].children[1].children[3].onclick();
 assert.equal(await Promise.race([started.promise,pending.then(()=>false)]),true);late.resolve();await pending;
 const link=root.children.find(n=>n.tag==='a');assert.ok(link);
 let blocked=false;link.onclick({preventDefault(){blocked=true;}});assert.equal(blocked,false);
 proof.canRead=false;link.onclick({preventDefault(){blocked=true;}});
 assert.equal(blocked,true);assert.equal(download.data.size,0);assert.equal(root.children.includes(link),false);
});
