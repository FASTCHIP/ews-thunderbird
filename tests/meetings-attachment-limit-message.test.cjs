'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');

const source=readFileSync('xpi/meetings.js','utf8');
const scripts=['core','meeting-wire','meeting-controller'].map(name=>{
 const filename=`xpi/${name}.js`;
 return new vm.Script(readFileSync(filename,'utf8'),{filename});
});
const MiB=1024*1024,owner='owner@example.invalid';
const file=(name,size=0)=>({name,size,type:'application/octet-stream'});
const hint='Чтобы продолжить, выберите файлы заново или уберите ненужное вложение.';
const fallback='Уберите отклонённый файл или выберите файлы заново.';

function controllerHarness(){
 const ctx=vm.createContext({});
 for(const script of scripts)script.runInContext(ctx);
 const {Ews:{soap,m,t},MeetingController}=ctx;
 const node=(namespaceURI,localName,children=[],attrs={})=>({namespaceURI,localName,
  children:Array.isArray(children)?children:[],textContent:typeof children==='string'?children:'',
  getAttribute:name=>attrs[name]??null});
 const folder=node(m,'Folders',[node(t,'CalendarFolder',[node(t,'FolderId',[],{Id:'calendar'})])]);
 const message=node(m,'GetFolderResponseMessage',[node(m,'ResponseCode','NoError'),folder],{ResponseClass:'Success'});
 const response=node(m,'GetFolderResponse',[node(m,'ResponseMessages',[message])]);
 const reply={documentElement:node(soap,'Envelope',[node(soap,'Body',[response])])};
 const binding={email:owner,ready:true,gen:1,c:{getProperty:()=>null}};
 const requests=[],tokens=[];
 const controller=new MeetingController({binding:key=>key===owner?binding:null,offline:()=>false,
  ownerStillMatches:()=>true,credentials:async()=>null,parser:()=>({parseFromString:()=>reply}),
  async call(_binding,_auth,op){requests.push(op);assert.equal(op,'GetFolder');return op;},
  uuid(){const token=`preview-${tokens.length+1}`;tokens.push(token);return token;}});
 return {controller,requests,tokens};
}

async function harness(){
 const nodes=new Map(),calls=[];
 const {controller,requests,tokens}=controllerHarness();
 const element=tag=>({tag,value:'',textContent:'',hidden:false,dataset:{},children:[],
  append(...children){for(const child of children){child.parent=this;this.children.push(child);}},
  replaceChildren(){this.children=[];},
  remove(){const siblings=this.parent.children;siblings.splice(siblings.indexOf(this),1);},
  get lastElementChild(){return this.children.at(-1);},
  querySelector(tag){return this.children.find(child=>child.tag===tag);},
  focus(){document.activeElement=this;},
  setAttribute(){},addEventListener(name,fn){this['on'+name]=fn;}});
 function $(id){if(!nodes.has(id))nodes.set(id,element(id));return nodes.get(id);}
 const input=$('outAttachPick'),status=$('outAttachStatus'),list=$('outAttachList');
 $('outAttachments').append(element('button'));
 $('orgPanel').hidden=$('replyPanel').hidden=$('personalForm').hidden=true;
 const document={getElementById:$,createElement:element,querySelectorAll:()=>[]};
 class FileReader{
  readAsDataURL(f){queueMicrotask(()=>{
   // Для лимитов форма проверяет File.size; большие буферы не нужны.
   this.result=`data:${f.type};base64,`;this.onload();
  });}
 }
 const methods={inspect:()=>({calendars:[{key:owner,mail:owner}]}),
  meetCreate:(key,draft)=>controller.previewCreate(key,draft)};
 const ewsReader=new Proxy(methods,{get(target,name){return async(...args)=>{
  calls.push(name);return target[name](...args);
 };}});
 const PlannerUI={bind(){},clearResults(){},wallState:()=>null,guard:()=>null,manual:()=>false,stale:()=>false};
 vm.runInNewContext(source,{document,FileReader,browser:{ewsReader},PlannerUI,
  OrganizerUI:{bind(){},reset(){},isAction:()=>false},RosterUI:{bind(){}},location:{hash:''}});
 await new Promise(resolve=>setImmediate(resolve));
 assert.deepEqual(calls.splice(0),['inspect']);
 assert.equal($('newForm').hidden,false);
 assert.equal($('owner').value,owner);
 $('subject').value='Повестка';$('start').value='2030-01-15T09:00';$('end').value='2030-01-15T10:00';
 $('required').value='guest@example.invalid';$('busy').value='Busy';$('sensitivity').value='Normal';
 return {$,status,list,calls,requests,tokens,previews:controller.previews,focused:()=>document.activeElement,
  choose(...files){input.files=files;return input.onchange();},
  preview:()=>$('newForm').onsubmit({preventDefault(){}})};
}

async function assertBlocked(h,message){
 const button=h.$('previewCreate');button.focus();
 await h.preview();
 assert.equal(h.focused(),button);
 assert.equal(h.$('review').hidden,true);
 await h.$('send').onclick();
 assert.deepEqual(h.calls,[]);
 assert.deepEqual(h.requests,[]);
 assert.equal(h.tokens.length,0);
 assert.equal(h.previews.size,0);
 assert.equal(h.status.textContent,message);
}

test('точная причина превышения 50 МиБ остаётся после предпросмотра',async()=>{
 const h=await harness(),message=`«большой.bin»: размер файла больше 50 МиБ.\n${hint}`;
 await h.choose(file('большой.bin',50*MiB+1));
 assert.equal(h.status.textContent,message);
 await assertBlocked(h,message);
});

for(const [label,files,reason] of [
 ['20 файлов',Array.from({length:21},(_,i)=>file(`${i+1}.bin`)),'«21.bin»: не больше 20 файлов.'],
 ['100 МиБ суммарно',[file('a.bin',50*MiB),file('b.bin',50*MiB),file('c.bin',1)],'«c.bin»: общий размер больше 100 МиБ.'],
 ['пустое имя',[file('   ')],'У каждого вложения должно быть имя.']
])test(`точная причина (${label}) остаётся после предпросмотра`,async()=>{
 const h=await harness(),message=`${reason}\n${hint}`;
 await h.choose(...files);
 assert.equal(h.status.textContent,message);
 await assertBlocked(h,message);
});

test('если у отказа нет отображаемой причины, предпросмотр показывает общую подсказку',async()=>{
 const h=await harness();
 await h.choose(file('большой.bin',50*MiB+1));
 assert.equal(h.status.textContent,`«большой.bin»: размер файла больше 50 МиБ.\n${hint}`);
 // Моделируем отсутствие текста при установленной блокировке выбора.
 h.status.textContent='';
 await assertBlocked(h,fallback);
});

test('после удаления прежнего вложения, замену которого отклонили, предпросмотр снова проходит',async()=>{
 const h=await harness();
 await h.choose(file('замена.bin'));
 assert.equal(h.list.children.length,1);
 await h.choose(file('замена.bin',50*MiB+1));
 await assertBlocked(h,`«замена.bin»: размер файла больше 50 МиБ.\n${hint}`);
 const [row]=h.list.children;
 assert.equal(row.children[0].textContent,'замена.bin');
 row.lastElementChild.onclick();
 assert.equal(h.status.textContent,'Убрано: замена.bin.');
 assert.equal(h.list.children.length,0);
 await h.preview();
 assert.equal(h.$('review').hidden,false,h.$('status').textContent);
 assert.deepEqual(h.calls,['meetCreate']);
 assert.deepEqual(h.requests,['GetFolder','GetFolder']);
 assert.deepEqual(h.tokens,['preview-1']);
 assert.deepEqual([...h.previews.keys()],['preview-1']);
 assert.equal(h.status.textContent,'');
});
