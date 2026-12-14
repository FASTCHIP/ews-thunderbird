'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');
const code=readFileSync('xpi/meetings.js','utf8');
const calendar={kind:'calendar',id:'event-1'};
const mail={kind:'request',internetId:'<invite@example.test>'};
const file={kind:'file',size:5,inline:false,tooBig:false};
const entry=(id,fields={})=>({...file,id,name:`${id}.txt`,...fields});
const typePrefix='text/plain; name=';
const maxType=typePrefix+'a'.repeat(255-typePrefix.length);
const plain=entry('plain',{type:'text/plain'});
const octet=entry('octet',{type:'application/octet-stream'});
const quoted=entry('quoted',{type:'application/octet-stream; name="some file.bin"'});
const parameter=entry('parameter',{type:'application/pdf; charset=UTF-8'});
const max=entry('max-255',{type:maxType});
const rejected=[
 entry('missing'),entry('empty',{type:''}),entry('non-string',{type:42}),
 entry('long-256',{type:maxType+'a'}),entry('malformed',{type:'text/plain\n'}),
 entry('inline',{type:'text/plain',inline:true}),entry('too-big',{type:'text/plain',tooBig:true}),
 entry('item-missing',{kind:'item'}),entry('item-typed',{kind:'item',type:'text/plain'})
];
const info=listed=>({subject:'Встреча',organizer:'boss@example.test',owner:'me@example.test',
 start:'2026-12-15T09:00:00Z',end:'2026-12-15T10:00:00Z',actions:['accept'],
 attachments:{count:listed.length,listed}});

async function harness(source,data,allowed,script){
 const els=new Map(),calls=[];
 const node=tag=>({tag,children:[],parent:null,value:'',textContent:'',disabled:false,hidden:false,dataset:{},attrs:{},
  contains(n){return this===n||this.children.some(child=>child.contains(n));},
  setAttribute(name,value){this.attrs[name]=value;},removeAttribute(name){delete this.attrs[name];},
  append(...nodes){for(const n of nodes){n.parent=this;this.children.push(n);}},
  replaceChildren(...nodes){for(const n of [...this.children])n.remove();this.append(...nodes);},
  after(n){assert.ok(this.parent);n.parent=this.parent;this.parent.children.splice(this.parent.children.indexOf(this)+1,0,n);},
  remove(){if(this.parent){this.parent.children.splice(this.parent.children.indexOf(this),1);this.parent=null;}}
 });
 const $=id=>{if(!els.has(id))els.set(id,node('div'));return els.get(id);};
 const descendants=n=>n.children.flatMap(child=>[child,...descendants(child)]);
 const byTag=tag=>descendants($('replyAttachments')).filter(n=>n.tag===tag);
 const transfer=method=>async(...args)=>{
  calls.push([method,...args]);
  return {name:allowed.name,type:allowed.type,size:allowed.size,base64:'aGVsbG8='};
 };
 const api={inspect:async()=>({calendars:[{key:'A',mail:'me@example.test'}]}),
  meetContext:async()=>({kind:'reply',key:'A',id:calendar.id}),meetInspect:async()=>data,
  meetMail:async()=>({key:'A',source,info:data}),
  meetAttachment:transfer('meetAttachment'),meetAttachmentMail:transfer('meetAttachmentMail')};
 const ctx=vm.createContext({document:{getElementById:$,createElement:node,querySelectorAll:s=>s==='button'?byTag('button'):[]},
  location:{hash:source.kind==='calendar'?'#ctx-fixture':'#mail-fixture'},
  browser:{ewsReader:api,runtime:{sendMessage:async()=>({account:'test',header:'message'})}},
  RosterUI:{bind(){}},PlannerUI:{bind(){},clearResults(){}},OrganizerUI:{bind(){},reset(){},isAction:()=>false},
  atob,Blob,URL:{createObjectURL:()=> 'blob:fixture',revokeObjectURL(){}}});
 vm.runInContext(script,ctx);
 await new Promise(setImmediate);
 assert.equal(vm.runInContext('busy',ctx),false);
 assert.equal($('status').textContent,'');
 return {calls,buttons:byTag('button'),links:()=>byTag('a')};
}

const routes=[
 ['календарь',calendar,'meetAttachment',calendar.id,'Загрузить: '],
 ['письмо',mail,'meetAttachmentMail',mail.internetId,'Загрузить вложение письма: ']
];
const enabledMessage='Доступна ровно одна кнопка для допустимого MIME-типа';
async function checkScenario([,source,method,sourceId,prefix],data,allowed,script=code){
 const h=await harness(source,data,allowed,script),label=f=>prefix+f.name;
 const isMail=source.kind==='request';
 const enabled=h.buttons.filter(b=>!b.disabled&&b.attrs['aria-disabled']!=='true');
 assert.deepEqual(enabled.map(b=>b.textContent),[label(allowed)],enabledMessage);
 assert.deepEqual(h.buttons.map(b=>b.textContent),(isMail?[...rejected,allowed]:[allowed]).map(label));
 for(const f of rejected){
  const button=h.buttons.find(b=>b.textContent===label(f));
  if(isMail){
   // В письме остаётся отключённая кнопка без обработчика загрузки.
   assert.equal(button.disabled,true,f.id);
   assert.equal(button.onclick,undefined,f.id);
  }else assert.equal(button,undefined,f.id);
 }
 assert.deepEqual(h.calls,[]);
 assert.deepEqual(h.links(),[]);
 await enabled[0].onclick();
 assert.deepEqual(h.calls,[[method,'A',sourceId,allowed.id]]);
 assert.deepEqual(h.links().map(link=>link.download),[allowed.name]);
}

for(const route of routes)for(const allowed of [plain,octet,quoted,parameter,max]){
 const data=info([...rejected,allowed]);
 for(const [format,input] of [['исходные данные',data],['после JSON',JSON.parse(JSON.stringify(data))]]){
  const mime=allowed===max?'MIME длиной 255':allowed.type;
  test(`${route[0]}: доступна загрузка только файла с допустимым типом ${mime} (${format})`,
   ()=>checkScenario(route,input,allowed));
 }
}

// Подменяем только проверку типа в отдельной копии скрипта в памяти.
function mutateMimeCheck(script,condition){
 const matches=[...script.matchAll(/(?<![\w$])attachmentMimeType\s*\(\s*([A-Za-z_$][\w$]*\s*\.\s*type)\s*\)/g)];
 assert.ok(matches.length,'Не найден вызов attachmentMimeType с аргументом вида переменная.type');
 assert.equal(matches.length,1,'Ожидался ровно один вызов attachmentMimeType с аргументом вида переменная.type');
 const [{0:predicate,1:type,index}]=matches;
 return script.slice(0,index)+`(${predicate}&&(${condition(type)}))`+script.slice(index+predicate.length);
}

for(const [name,allowed,condition] of [
 ['octet-stream',octet,type=>`${type}!=='application/octet-stream'`],
 ['двойных кавычек',quoted,type=>`!${type}.includes('"')`],
 ['точки с запятой',parameter,type=>`!${type}.includes(';')`]
])for(const route of routes){
 test(`${route[0]}: запрет ${name} ломает положительный сценарий`,async()=>{
  const mutant=mutateMimeCheck(code,condition);
  await assert.rejects(checkScenario(route,info([...rejected,allowed]),allowed,mutant),{
   code:'ERR_ASSERTION',message:new RegExp('^'+enabledMessage),actual:[],expected:[route[4]+allowed.name]
  });
 });
}
