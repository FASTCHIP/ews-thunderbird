'use strict';
const {test}=require('node:test'),a=require('node:assert/strict');
const {resolve}=require('node:path');
const {bindSharedChooser}=require(resolve('xpi/shared-chooser.js'));
const day='2024-02-29',A='opaque-A',B='opaque-B';
const choices=[{key:A,label:'<Команда 1>'},{key:B,label:'Команда 2'}];
const stamp=h=>`${day}T${h}:00:00.000Z`;
function element(value=''){
 const listeners=new Map();
 return {value,textContent:'old',set innerHTML(_){a.fail('HTML');},
  addEventListener(type,fn){if(!listeners.has(type))listeners.set(type,[]);listeners.get(type).push(fn);},
  fire(type){const handlers=listeners.get(type);a.equal(handlers.length,1);return handlers[0]();}};
}
function fixture(){
 const key=Object.assign(element(A),{tagName:'SELECT',children:[],
  ownerDocument:{createElement(tag){a.equal(tag,'option');return element();}},
  replaceChildren(...nodes){this.children=[];this.value='';for(const node of nodes)this.appendChild(node);},
  appendChild(node){if(!this.children.length)this.value=node.value;this.children.push(node);}});
 const c={key,first:element(day),last:element(day),show:element(),clear:element(),status:element(),list:element()};
 const chooser=bindSharedChooser(c);
 return {c,key,chooser,show:()=>c.show.fire('click')};
}
function source(){
 const boxes=new Map([A,B].map(key=>[key,{FolderId:'folder-'+key,ownerSmtp:key.toLowerCase()+'@dept.invalid',gen:0}]));
 return {boxes,allowed:true,reads:[],lookups:0,privateReads:0,
  binding(key){this.lookups++;return boxes.get(key);},
  identityRows({ownerSmtp,FolderId}){return [{ownerSmtp,FolderId}];},
  folderRows({FolderId}){return [{FolderId,FolderClass:'IPF.Appointment',EffectiveRights:[['Read',this.allowed]]}];},
  calendarView(binding,folderId,from,to){
   const self=this,first=binding===boxes.get(A);
   this.reads.push(first?A:B);
   return {folderId,from,to,totalItemsInView:1,includesLastItemInRange:true,items:[{folderId,
    start:stamp(first?'09':'15'),end:stamp(first?'10':'16'),busy:'Busy',cancelled:false,
    location:'private',get subject(){self.privateReads++;throw Error('private');}}]};
  }};
}
function unknown(c){a.equal(c.status.textContent,'Нет данных');a.equal(c.list.textContent,'');}
function busy(c,key){
 a.equal(c.status.textContent,'Занято (UTC). Остальное неизвестно.');
 a.equal(c.list.textContent,key===A?`${stamp('09')} — ${stamp('10')}`:`${stamp('15')} — ${stamp('16')}`);
}
test('only local labels; explicit selection and live panel checks',async()=>{
 const {c,key,chooser,show}=fixture(),s=source();
 chooser.replace(s,choices);unknown(c);a.equal(key.value,'');
 a.deepEqual(key.children.map(o=>o.textContent),choices.map(o=>o.label));
 chooser.render();await show();a.equal(s.lookups,0);
 key.value=A;key.fire('change');a.equal(s.lookups,0);await show();busy(c,A);
 key.value=B;key.fire('input');unknown(c);await show();busy(c,B);
 s.boxes.get(B).gen++;chooser.render();unknown(c);
 s.allowed=false;await show();unknown(c);
 s.allowed=true;c.last.value='2024-02-30';await show();unknown(c);
 a.deepEqual(s.reads,[A,B]);a.equal(s.privateReads,0);
});
test('replacement snapshots the allowlist; forged option, label and stale key cannot dispatch',async()=>{
 const {c,key,chooser,show}=fixture(),s=source(),row={...choices[0]};
 chooser.replace(s,choices);key.value=B;await show();busy(c,B);
 chooser.replace(s,[row]);unknown(c);a.equal(key.value,'');
 row.key=B;key.children[0].value=B;
 const before=s.lookups;
 for(const value of [B,row.label,{},null,'']){key.value=value;await show();unknown(c);}
 a.equal(s.lookups,before);a.deepEqual(s.reads,[B]);
});
test('invalid lists revoke the whole selection without invoking accessors',async()=>{
 const {c,key,chooser,show}=fixture(),s=source(),one=choices[0];let touches=0;
 const getter={key:B,get label(){touches++;return 'hidden';}};
 for(const bad of [null,{},'mail',[],[one,one],[one,{key:B,label:one.label}],[one,getter],
  [one,,choices[1]],[one,{...choices[1],extra:true}],[Object.create(one)],
  [{key:'bad key',label:'X'}],[{key:1,label:'X'}],[{key:A,label:' '}],[{key:A,label:'X\nY'}],[{key:A,label:42}]]){
  chooser.replace(s,choices);key.value=A;chooser.replace(s,bad);unknown(c);
  a.equal(key.value,'');a.equal(key.children.length,0);key.value=A;await show();unknown(c);
 }
 chooser.replace(null,choices);a.equal(key.children.length,0);
 a.equal(touches,0);a.equal(s.lookups,0);
});
test('replacement during identity lookup stops the old request before folder and calendar reads',async()=>{
 const {key,c,chooser,show}=fixture(),s=source(),other=source();
 let release,folders=0;
 const identity=s.identityRows,folder=s.folderRows;
 s.identityRows=binding=>new Promise(resolve=>{release=()=>resolve(identity(binding));});
 s.folderRows=binding=>{folders++;return folder.call(s,binding);};
 chooser.replace(s,choices);key.value=A;const pending=show();
 chooser.replace(other,choices);key.value=A;release();await pending;
 chooser.render();unknown(c);a.equal(folders,0);a.equal(other.lookups,0);
 a.deepEqual(s.reads,[]);a.deepEqual(other.reads,[]);
});
test('A-B-A with the same key discards late data and keeps a single handler',async()=>{
 const {c,key,chooser,show}=fixture(),s=source(),other=source(),read=s.calendarView;
 let release,signal;
 const started=new Promise(resolve=>{signal=resolve;});
 s.calendarView=function(...args){
  this.calendarView=read;
  const page=read.apply(this,args);page.items[0].start=stamp('08');
  return new Promise(resolve=>{release=()=>resolve(page);signal();});
 };
 chooser.replace(s,choices);key.value=A;const pending=show();
 a.equal(await Promise.race([started.then(()=>true),pending.then(()=>false)]),true);
 chooser.replace(other,choices);a.equal(key.value,'');unknown(c);
 key.value=A;await show();busy(c,A);
 chooser.replace(s,choices);a.equal(key.value,'');unknown(c);
 key.value=A;key.fire('change');await show();busy(c,A);
 release();await pending;busy(c,A);chooser.render();busy(c,A);
 chooser.reset();unknown(c);a.equal(key.value,'');await show();unknown(c);
 a.deepEqual(s.reads,[A,A]);a.deepEqual(other.reads,[A]);
});
