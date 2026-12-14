'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');

const html=readFileSync('xpi/meetings.html','utf8');
const source=readFileSync('xpi/organizer-ui.js','utf8');
const key='binding',rowId='occurrence',id='series-master',stamp='master-version',token='preview-token';
const audience='SendToAllAndSaveCopy',subject='Тема серии',location='Старый зал';
const clearBtn='orgMasterClearLocationBtn',confirmBtn='orgMasterConfirmBtn';
const previewCall=['orgMasterPreview',key,id,stamp,{audience,location:''}];
const previewResult={token,audience,old:{subject,location},values:{subject,location:''}};

function page(){
 const nodes=new Map();
 const element=(attrs={})=>{
  const listeners=new Map();
  return {value:attrs.value??'',textContent:'',hidden:Object.hasOwn(attrs,'hidden'),
   disabled:Object.hasOwn(attrs,'disabled'),dataset:{},children:[],
   get selectedOptions(){return this.children.filter(n=>n.value===this.value).slice(0,1);},
   append(...children){this.children.push(...children);},replaceChildren(...children){this.children=children;},
   getAttribute(name){return attrs[name]??null;},setAttribute(name,value){attrs[name]=value;},
   removeAttribute(name){delete attrs[name];},
   addEventListener(name,fn){listeners.set(name,fn);},fire(name){listeners.get(name)?.();}};
 };
 for(const [,raw] of html.matchAll(/<[a-z][\w-]*\b([^<>]*)>/gi)){
  const attrs=Object.fromEntries([...raw.matchAll(/\s([\w-]+)(?:="([^"]*)")?/g)].map(([,name,value])=>[name,value??'']));
  if(attrs.id)nodes.set(attrs.id,element(attrs));
 }
 return {$:id=>nodes.get(id)??null,document:{createElement:()=>element()}};
}

async function harness({warning='',card={},preview=()=>previewResult,confirm=()=>({verified:true})}={}){
 const {$,document}=page(),calls=[];
 const series={kind:'seriesReadOnly',id,stamp,subject,location,canChange:true,
  recurrence:{type:'Daily',interval:1,range:{kind:'none',start:'2030-07-01'}},
  exceptions:{modified:0,deleted:0},roster:{addresses:[],resources:[]},...card};
 const methods={orgList:()=>({items:[{id:rowId,type:'Occurrence',start:'2030-07-01T09:00:00Z',title:subject}],pending:[]}),
  occPending:()=>[],orgInspect:()=>series,orgMasterPreview:preview,orgMasterConfirm:confirm};
 const api=Object.fromEntries(Object.entries(methods).map(([name,fn])=>[name,async(...args)=>{
  calls.push([name,...structuredClone(args)]);
  return fn(...args);
 }]));
 const context=vm.createContext({$,document,api,work:fn=>fn(),RosterUI:{clear(){}},PlannerUI:{setEdit(){}}});
 vm.runInContext(source,context,{filename:'xpi/organizer-ui.js'});
 const ui=context.OrganizerUI;
 $('owner').value=key;$('orgPanel').hidden=false;$('writeWarning').textContent=warning;
 ui.bind();await ui.list();$('orgEvent').value=rowId;
 await $('orgEvent').onchange();await $('orgLoad').onclick();
 assert.equal($('orgMasterEdit').hidden,false);
 $('orgMasterSubject').value='Новая тема';
 $('orgMasterLocation').value='Другой зал';
 $('orgMasterAudience').value=audience;
 calls.length=0;
 return {$,ui,calls,click:(button=clearBtn)=>$(button).onclick()};
}

function assertDisabled(button){
 assert.equal(button.disabled,true);
 assert.equal(button.getAttribute('aria-disabled'),'true');
}

test('Очистка места запрашивает один предпросмотр без темы и подтверждает его тем же токеном',async()=>{
 let resolvePreview,resolveConfirm;
 const preview=new Promise(resolve=>{resolvePreview=resolve;});
 const confirm=new Promise(resolve=>{resolveConfirm=resolve;});
 const {$,calls,click}=await harness({preview:()=>preview,confirm:()=>confirm});
 assert.equal($(clearBtn).getAttribute('type'),'button');
 assert.match(html,/<button\b[^>]*\bid="orgMasterClearLocationBtn"[^>]*>Очистить место<\/button>/);
 assert.equal($(clearBtn).disabled,false);
 const pending=click();
 assert.equal($('orgMasterLocation').value,'');
 assert.equal($('orgMasterSubject').value,'Новая тема');
 assertDisabled($(clearBtn));
 assert.deepEqual(calls,[previewCall]);
 assert.equal(Object.hasOwn(calls[0][4],'subject'),false);
 assert.equal($(confirmBtn).hidden,true);
 await click();await click('orgMasterPreviewBtn');await click(confirmBtn);
 assert.deepEqual(calls,[previewCall]);

 resolvePreview(previewResult);await pending;
 assert.equal($(clearBtn).disabled,false);
 assert.equal($(clearBtn).getAttribute('aria-disabled'),null);
 assert.equal($(confirmBtn).hidden,false);
 assert.equal($(confirmBtn).disabled,false);
 assert.match($('orgMasterMessage').textContent,/Место: Старый зал → не указано/);
 assert.deepEqual(calls,[previewCall]);

 const confirming=click(confirmBtn);
 await click(confirmBtn);await click();
 const changes=[previewCall,['orgMasterConfirm',token]];
 assert.deepEqual(calls,changes);
 resolveConfirm({verified:true});await confirming;
 assert.deepEqual(calls,[...changes,['orgList',key],['occPending',key],['orgInspect',key,rowId]]);
});

for(const [label,options] of [
 ['режиме без записи',{warning:'В Thunderbird 163 запись в Exchange отключена.'}],
 ['карточке только для чтения',{card:{canChange:false}}],
 ['карточке без версии',{card:{stamp:''}}]
]){
 test(`Очистка места недоступна при ${label}`,async()=>{
  const {$,calls,click}=await harness(options);
  assertDisabled($(clearBtn));
  await click();
  assert.equal($('orgMasterLocation').value,'Другой зал');
  assert.deepEqual(calls,[]);
 });
}

for(const [label,leave] of [
 ['ящика',({$})=>{$('owner').value='another-binding';$('owner').fire('change');}],
 ['вкладки',({$,ui})=>{$('orgPanel').hidden=true;ui.reset();}]
]){
 test(`После смены ${label} скрытый блок сброшен и очистка не вызывает API`,async()=>{
  const view=await harness(),{$,calls,click}=view;
  leave(view);
  assert.equal($('orgMasterEdit').hidden,true);
  assertDisabled($(clearBtn));
  for(const field of ['orgMasterSubject','orgMasterLocation','orgMasterAudience'])assert.equal($(field).value,'');
  await click();
  assert.deepEqual(calls,[]);
 });
}
