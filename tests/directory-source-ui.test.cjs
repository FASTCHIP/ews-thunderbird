const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');

const html=readFileSync('xpi/meetings.html','utf8');
const script=readFileSync('xpi/planner-ui.js','utf8');
const radios=['directorySourceGal','directorySourceContacts'];
const owner='alice@dept.invalid', otherOwner='bob@dept.invalid', query='Анна';
const gal='anna.gal@dept.invalid', contacts='anna.contact@dept.invalid';
const results=(...emails)=>({items:emails.map(email=>({name:'Анна',email})),complete:true});
const input=id=>html.match(new RegExp(`<input\\b[^>]*\\bid="${id}"[^>]*>`))?.[0] ?? '';

function fixture(search, code){
  const elements=new Map(), calls=[], errors=[];
  function element(){
    return {value:'',textContent:'',children:[],dataset:{},selectedOptions:[],
      append(...nodes){this.children.push(...nodes)},replaceChildren(...nodes){this.children=nodes},
      addEventListener(name,fn){this['on'+name]=fn}};
  }
  function $(id){if(!elements.has(id))elements.set(id,element());return elements.get(id)}
  for(const id of radios){
    $(id).checked=/\schecked(?=\s|>)/.test(input(id));
    $(id).value=input(id).match(/\bvalue="([^"]*)"/)?.[1];
  }
  $('owner').value=owner;
  $('start').value='2030-01-15T09:00';
  $('directoryQuery').value=query;
  const api={directorySearch(...args){calls.push(args);return search(...args)}};
  const ctx=vm.createContext({$,api,document:{createElement:element},
    async work(fn){try{await fn()}catch(error){errors.push(error.message)}}});
  vm.runInContext(code,ctx,{filename:'planner-ui.js'});
  ctx.PlannerUI.bind();
  return {$,calls,errors,
    click:()=>$('directoryFind').onclick(),
    select(id){for(const radio of radios)$(radio).checked=radio===id;$(id).onchange()},
    switchOwner(){ $('owner').value=otherOwner;ctx.PlannerUI.clearResults(); },
    hits:()=>$('directoryHits').children.map(li=>li.dataset.email),
    message:()=>$('directoryMessage').textContent};
}

const scenarios={
  'a: GAL выбран по умолчанию':async code=>{
    const ui=fixture(async()=>results(gal),code);
    assert.equal(ui.$(radios[0]).checked,true);
    assert.equal(ui.$(radios[1]).checked,false);
    await ui.click();
    assert.deepEqual(ui.calls,[[owner,query,'directory']]);
    assert.deepEqual(ui.hits(),[gal]);
    assert.equal(ui.message(),'Корпоративный справочник: 1 совпадений.');
  },
  'b: поиск в личных контактах выбранного ящика':async code=>{
    const ui=fixture(async (key,q,source)=>results(source==='contacts'?contacts:gal),code);
    ui.select(radios[1]);
    await ui.click();
    assert.deepEqual(ui.calls,[[owner,query,'contacts']]);
    assert.deepEqual(ui.hits(),[contacts]);
    assert.equal(ui.message(),'Мои контакты Exchange: 1 совпадений.');
  },
  'c: смена источника или ящика отбрасывает запоздавший ответ':async code=>{
    for(const change of [ui=>ui.select(radios[0]),ui=>ui.switchOwner(),ui=>{
      ui.select(radios[0]);ui.select(radios[1]);
    }]){
      for(const fail of [false,true]){
        const response=Promise.withResolvers();
        const ui=fixture(()=>response.promise,code);
        ui.select(radios[1]);
        const pending=ui.click();
        assert.equal(ui.message(),'Поиск…');
        change(ui);
        if(fail)response.reject(new Error('Запоздавшая ошибка'));else response.resolve(results(contacts));
        await pending;
        assert.deepEqual(ui.hits(),[]);
        assert.equal(ui.message(),'');
        assert.deepEqual(ui.errors,[]);
      }
    }
  },
  'd: смена источника и смена ящика очищают строки и сообщение':async code=>{
    const ui=fixture(async()=>results(contacts),code);
    ui.select(radios[1]);
    await ui.click();
    assert.deepEqual(ui.hits(),[contacts]);
    assert.notEqual(ui.message(),'');
    ui.select(radios[0]);
    assert.deepEqual(ui.hits(),[]);
    assert.equal(ui.message(),'');
    ui.select(radios[1]);
    await ui.click();
    assert.deepEqual(ui.hits(),[contacts]);
    ui.switchOwner();
    assert.deepEqual(ui.hits(),[]);
    assert.equal(ui.message(),'');
  },
  'e: списки не объединяются, пустое сообщение называет источник':async code=>{
    const replies=[results(gal),results(contacts),results(),results()];
    const ui=fixture(async()=>replies.shift(),code);
    await ui.click();
    assert.deepEqual(ui.hits(),[gal]);
    ui.select(radios[1]);
    await ui.click();
    assert.deepEqual(ui.hits(),[contacts]);
    await ui.click();
    assert.deepEqual(ui.hits(),[]);
    assert.equal(ui.message(),'Мои контакты Exchange: подходящих SMTP-адресов не найдено.');
    ui.select(radios[0]);
    await ui.click();
    assert.deepEqual(ui.hits(),[]);
    assert.equal(ui.message(),'Корпоративный справочник: подходящих SMTP-адресов не найдено.');
    assert.equal(ui.calls.length,4);
  },
  'f: нативные radio с клавиатурным доступом, ошибки в directoryMessage':async code=>{
    const group=html.match(/<details id="directoryPanel" open>[^]*?<fieldset id="directorySource"[^>]*>([^]*?)<\/fieldset>/)?.[1];
    assert.ok(group);
    assert.match(group,/^\s*<legend id="directorySourceLegend">Источник адресов<\/legend>/);
    for(const [id,value,label] of [[radios[0],'directory','Корпоративный справочник (GAL)'],
      [radios[1],'contacts','Мои контакты Exchange (выбранный ящик)']]){
      const radio=input(id);
      assert.match(radio,/\stype="radio"\s/);
      assert.match(radio,/\sname="directorySource"\s/);
      assert.ok(radio.includes(` value="${value}"`));
      assert.doesNotMatch(radio,/\s(?:tabindex|disabled|hidden|inert)\b/i);
      assert.ok(group.includes(`<label for="${id}">${radio}${label}</label>`));
    }
    assert.match(html,/<p id="directoryMessage" role="status">/);
    const ui=fixture(async()=>{throw new Error('Нет доступа');},code);
    await ui.click();
    assert.equal(ui.message(),'Не удалось прочитать адресную книгу.');
    assert.deepEqual(ui.hits(),[]);
    assert.deepEqual(ui.errors,['Нет доступа']);
  },
};

for(const [name,run] of Object.entries(scenarios))test(name,()=>run(script));

test('негативный контроль в отдельной VM-копии: всегда GAL ломает только b',async()=>{
  const oldCall='api.directorySearch(key,q,source)';
  assert.equal(script.split(oldCall).length,2);
  const mutant=script.replace(oldCall,"api.directorySearch(key,q,'directory')");
  const failed=[];
  for(const [name,run] of Object.entries(scenarios)){
    try{await run(mutant)}catch(error){assert.equal(error.code,'ERR_ASSERTION');failed.push(name);}
  }
  assert.deepEqual(failed,['b: поиск в личных контактах выбранного ящика']);
});
