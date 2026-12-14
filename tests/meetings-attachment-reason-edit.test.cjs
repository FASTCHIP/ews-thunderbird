'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');

const page=new vm.Script(readFileSync('xpi/meetings.js','utf8'),{filename:'xpi/meetings.js'});
const MiB=1024*1024,owner='owner@example.invalid';
const hint='Чтобы продолжить, выберите файлы заново или уберите ненужное вложение.';
const fallback='Уберите отклонённый файл или выберите файлы заново.';
const name='большой.bin',readingText='Чтение вложений…',removedText=`Убрано: ${name}.`;
const file=(name,size=1)=>({name,size,type:'application/octet-stream'});
const forms=[
 {label:'новая встреча',form:'newForm',prefix:'out',button:'previewCreate',method:'meetCreate',kind:'create'},
 {label:'новое личное событие',form:'personalForm',prefix:'p',button:'pPreview',method:'personalCreate',kind:'personal'},
 // Отдельной формы правки здесь нет: меняем уже выбранный файл личного черновика.
 {label:'правка вложения личного черновика',form:'personalForm',prefix:'p',button:'pPreview',method:'personalCreate',kind:'personal',replace:true}
];

async function harness(mode){
 const nodes=new Map(),calls=[],atPreview=[];
 const document={getElementById:$,createElement:element,querySelectorAll:()=>[]};
 function element(tag){return {tag,value:'',textContent:'',hidden:false,checked:false,dataset:{},children:[],
  append(...children){for(const child of children){child.parent=this;this.children.push(child);}},
  replaceChildren(...children){this.children=[];this.append(...children);},
  remove(){const siblings=this.parent.children;siblings.splice(siblings.indexOf(this),1);},
  get lastElementChild(){return this.children.at(-1);},
  querySelector(tag){return this.children.find(child=>child.tag===tag);},
  focus(){document.activeElement=this;},setAttribute(){},addEventListener(event,fn){this['on'+event]=fn;}};}
 function $(id){if(!nodes.has(id))nodes.set(id,element(id));return nodes.get(id);}
 const input=$(mode.prefix+'AttachPick'),status=$(mode.prefix+'AttachStatus'),list=$(mode.prefix+'AttachList');
 for(const prefix of ['out','p'])$(prefix+'Attachments').append(element('button'));
 $('personalForm').hidden=$('replyPanel').hidden=$('orgPanel').hidden=$('review').hidden=true;
 class FileReader{
  // File.size моделирует лимиты без выделения больших буферов.
  readAsDataURL(f){queueMicrotask(()=>{this.result=`data:${f.type};base64,YQ==`;this.onload();});}
 }
 const handlers={inspect:()=>({calendars:[{key:owner,mail:owner}]}),
  [mode.method]:(key,draft)=>{
   atPreview.push({status:status.textContent,attachments:Array.from(draft.attachments??[],({name})=>name)});
   return {...draft,kind:mode.kind,owner:key,token:'preview',recipients:[],attachments:null};
  }};
 const ewsReader=new Proxy(handlers,{get(target,method){return async(...args)=>{
  calls.push(method);return target[method](...args);
 };}});
 const PlannerUI={bind(){},clearResults(){},wallState:()=>null,guard:()=>null,manual:()=>false,stale:()=>false};
 page.runInNewContext({document,FileReader,browser:{ewsReader},PlannerUI,
  OrganizerUI:{bind(){},reset(){},isAction:()=>false},RosterUI:{bind(){}},location:{hash:''}});
 await new Promise(resolve=>setImmediate(resolve));
 if(mode.form==='personalForm')await $('tabPersonal').onclick();
 assert.deepEqual(calls.splice(0),['inspect']);
 assert.equal($(mode.form).hidden,false);
 assert.equal($('owner').value,owner);
 const fields=mode.form==='personalForm'?['pSubject','pStart','pEnd']:['subject','start','end'];
 for(const [i,value] of ['Повестка','2030-01-15T09:00','2030-01-15T10:00'].entries())$(fields[i]).value=value;
 const h={$,status,list,calls,atPreview,focused:()=>document.activeElement,button:$(mode.button),
  choose(...files){input.files=files;return input.onchange();},
  preview:()=>$(mode.form).onsubmit({preventDefault(){}})};
 if(mode.replace){
  await h.choose(file(name));
  assert.equal(status.textContent,'Выбрано файлов: 1.');
  assert.deepEqual(list.children.map(row=>row.children[0].textContent),[name]);
 }
 return h;
}

async function blocked(h){
 h.button.focus();
 await h.preview();
 assert.equal(h.focused(),h.button);
 assert.equal(h.$('review').hidden,true);
 await h.$('send').onclick();
 assert.deepEqual(h.calls,[]);
 assert.deepEqual(h.atPreview,[]);
}

const failures=[
 ['50 МиБ',[file(name,50*MiB+1)],`«${name}»: размер файла больше 50 МиБ.`],
 ['20 файлов',[file(name),...Array.from({length:20},(_,i)=>file(`${i+1}.bin`))],'«20.bin»: не больше 20 файлов.'],
 ['100 МиБ',[file(name,50*MiB),file('b.bin',50*MiB),file('c.bin')],'«c.bin»: общий размер больше 100 МиБ.'],
 ['пустое имя',[file(name),file('   ')],'У каждого вложения должно быть имя.']
];
for(const mode of forms){
 for(const [label,files,reason] of failures)test(`${mode.label}: ${label}`,async()=>{
  const h=await harness(mode),before=h.list.children.slice(),expected=`${reason}\n${hint}`;
  await h.choose(...files);
  assert.equal(h.status.textContent,expected);
  await blocked(h);
  assert.equal(h.status.textContent,expected);
  assert.deepEqual(h.list.children,before);
 });

 test(`${mode.label}: посторонний текст без отказа не подменяется подсказкой`,async()=>{
  const h=await harness(mode);
  h.status.textContent=readingText;
  await h.preview();
  assert.deepEqual(h.calls,[mode.method]);
  assert.deepEqual(h.atPreview,[{status:readingText,attachments:mode.replace?[name]:[]}]);
  assert.equal(h.$('review').hidden,false);
  assert.equal(h.status.textContent,'');
 });
}

for(const stale of [readingText,removedText])test(`отказ при постороннем статусе «${stale}»`,async()=>{
 const h=await harness(forms[2]);
 await h.choose(file(name,50*MiB+1));
 assert.equal(h.status.textContent,`«${name}»: размер файла больше 50 МиБ.\n${hint}`);
 // Только текст DOM: реальное удаление ниже снимает отказ.
 h.status.textContent=stale;
 await blocked(h);
 assert.equal(h.status.textContent,fallback);
});

test('удаление файла, замену которого отклонили, восстанавливает предпросмотр',async()=>{
 const mode=forms[2],h=await harness(mode),[row]=h.list.children;
 await h.choose(file(name,50*MiB+1));
 await blocked(h);
 assert.equal(h.status.textContent,`«${name}»: размер файла больше 50 МиБ.\n${hint}`);
 row.lastElementChild.onclick();
 assert.equal(h.status.textContent,removedText);
 assert.deepEqual(h.list.children,[]);
 await h.preview();
 assert.deepEqual(h.calls,[mode.method]);
 assert.deepEqual(h.atPreview,[{status:removedText,attachments:[]}]);
 assert.equal(h.$('review').hidden,false);
 assert.equal(h.status.textContent,'');
});
