'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');
const code=readFileSync('xpi/meetings.js','utf8');
const file={kind:'file',id:'shared',name:'отчёт.txt',size:5,type:'text/plain',inline:false,tooBig:false};
const item={...file,kind:'item',name:'Вложенная встреча'};
const unique={...file,id:'unique',name:'план.txt'};
const duplicate={...file,name:'копия.txt'};
const calendar={kind:'calendar',id:'event-1'};
const mail={kind:'request',internetId:'<invite@example.test>'};
const info=listed=>({subject:'Встреча',organizer:'boss@example.test',owner:'me@example.test',
 start:'2026-12-15T09:00:00Z',end:'2026-12-15T10:00:00Z',actions:['accept'],attachments:{count:listed.length,listed}});

async function harness(source,data){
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
 const transfer=method=>(...args)=>{
  calls.push([method,...args]);
  const selected=[file,unique].find(f=>f.id===args[2]);
  return Promise.resolve({name:selected?.name,size:5,base64:'aGVsbG8='});
 };
 const api={inspect:async()=>({calendars:[{key:'A',mail:'me@example.test'}]}),
  meetContext:async()=>({kind:'reply',key:'A',id:calendar.id}),meetInspect:async()=>data,
  meetMail:async()=>({key:'A',source,info:data}),
  meetAttachment:transfer('meetAttachment'),meetAttachmentMail:transfer('meetAttachmentMail')};
 const byTag=tag=>descendants($('replyAttachments')).filter(n=>n.tag===tag);
 const ctx=vm.createContext({document:{getElementById:$,createElement:node,querySelectorAll:s=>s==='button'?byTag('button'):[]},
  location:{hash:source.kind==='calendar'?'#ctx-fixture':'#mail-fixture'},
  browser:{ewsReader:api,runtime:{sendMessage:async()=>({account:'test',header:'message'})}},
  RosterUI:{bind(){}},PlannerUI:{bind(){},clearResults(){}},OrganizerUI:{bind(){},reset(){},isAction:()=>false},
  atob,Blob,URL:{createObjectURL:()=> 'blob:fixture',revokeObjectURL(){}}});
 vm.runInContext(code,ctx);
 await new Promise(setImmediate);
 assert.equal(vm.runInContext('busy',ctx),false);
 assert.equal($('status').textContent,'');
 return {calls,buttons:()=>byTag('button'),links:()=>byTag('a')};
}

for(const [where,source,method,sourceId,prefix] of [
 ['календарь',calendar,'meetAttachment',calendar.id,'Загрузить: '],
 ['письмо',mail,'meetAttachmentMail',mail.internetId,'Загрузить вложение письма: ']
])for(const [format,roundTrip] of [['исходные данные',data=>data],['после JSON',data=>JSON.parse(JSON.stringify(data))]]){
 for(const [scenario,listed,selected,blocked] of [
  ['совпадение ItemId и AttachmentId',[item,unique,file],file,[item]],
  ['повтор AttachmentId',[item,file,unique,duplicate],unique,[item,file,duplicate]]
 ])test(`${where}: ${scenario} (${format})`,async()=>{
  const h=await harness(source,roundTrip(info(listed)));
  const buttons=h.buttons(),label=f=>prefix+f.name,isMail=source.kind==='request';
  const allowed=listed.filter(f=>!blocked.includes(f));
  assert.deepEqual(buttons.map(b=>b.textContent),(isMail?listed:allowed).map(label));
  assert.deepEqual(buttons.filter(b=>!b.disabled).map(b=>b.textContent),allowed.map(label));
  for(const f of blocked){
   const button=buttons.find(b=>b.textContent===label(f));
   if(isMail){
    // В письме сохраняется отключённая кнопка без действия загрузки.
    assert.equal(button.disabled,true);
    assert.equal(button.onclick,undefined);
   }else assert.equal(button,undefined);
  }
  assert.deepEqual(h.calls,[]);
  assert.deepEqual(h.links(),[]);
  const button=buttons.find(b=>b.textContent===label(selected));
  assert.equal(button.disabled,false);
  assert.equal(button.attrs['aria-disabled'],undefined);
  await button.onclick();
  assert.deepEqual(h.calls,[[method,'A',sourceId,selected.id]]);
  assert.deepEqual(h.links().map(link=>link.download),[selected.name]);
 });
}
