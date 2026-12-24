'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),vm=require('node:vm');
const key='a',master='RecurringMaster';
function screen({connected=true,delay}={}){
  const fields={owner:{value:key},orgEvent:{value:'Exception',get selectedOptions(){return [{dataset:{type:this.value}}];}},
    orgDetail:{hidden:true},orgAbout:{},orgLoad:{},status:{},writeWarning:{textContent:'Только чтение'}};
  const root={children:[],replaceChildren(...nodes){this.children=nodes;},
    ownerDocument:{createElement:tag=>({tag,textContent:'',setAttribute(){}})}};
  const inspections=[],loads=[];
  const api=Object.freeze({async orgInspect(k,id){
    inspections.push([k,id]);
    if(delay&&id==='Exception')await delay.promise;
    if(id==='Single')return {key,id,subject:id,att:[]};
    return {key,id:master,kind:'seriesReadOnly',subject:'Серия '+id,roster:{addresses:[],resources:[]},
      recurrence:{type:'Daily',interval:1,range:{start:'2028-01-01'}},exceptions:{modified:0,deleted:0}};
  }});
  const env=vm.createContext({api,$:id=>fields[id],work:fn=>fn(),timedInvitationRange:()=>'',
    RosterUI:{clear(){}},PlannerUI:{setEdit(){}}});
  for(const name of ['recurrence-master-card-ui','organizer-ui'])
    vm.runInContext(fs.readFileSync(`xpi/${name}.js`,'utf8'),env,{filename:name});
  const selections=[];
  const page={selection(...args){
    if(args.length)selections.push(args);
    return 1;
  },load(number){loads.push(number);return 'Сводка серии';}};
  const adapter=env.RecurrenceMasterCardUI.organizer(root,page,api),organizer=env.OrganizerUI;
  if(connected)organizer.bind(adapter);else organizer.bind();
  return {fields,root,organizer,inspections,loads,selections,api,env};
}

test('Контрпример: bind должен подключить сводку только к открытию в OrganizerUI',async()=>{
  const {fields,root,inspections,loads,selections,api,env}=screen();
  await fields.orgLoad.onclick();
  assert.deepEqual(inspections,[[key,'Exception']]);
  assert.match(fields.orgAbout.textContent,/Тема: Серия Exception/);
  assert.equal(root.children[0]?.tag,'button');
  assert.ok(selections.length>0);
  for(const args of selections)assert.deepEqual(args,[key,'Exception',master]);
  assert.deepEqual(loads,[]);
  await root.children[0].onclick();
  assert.equal(root.children[2].textContent,'Сводка серии');
  assert.deepEqual(loads,[1]);
  assert.equal(env.api,api);
  await env.api.orgInspect(key,master);
  assert.equal(root.children[2].textContent,'Сводка серии');
  assert.deepEqual(inspections,[[key,'Exception'],[key,master]]);
});

test('Смена строки и явный reset сразу отзывают сводку и старую кнопку',async()=>{
  const {fields,root,organizer,inspections,loads,selections}=screen();
  await organizer.open();
  const old=root.children[0].onclick;
  await old();
  fields.orgEvent.value='Occurrence';
  fields.orgEvent.onchange();
  assert.deepEqual(root.children,[]);
  assert.equal(fields.orgDetail.hidden,true);
  await old();
  assert.deepEqual(loads,[1]);
  await organizer.open();
  assert.equal(root.children[0].tag,'button');
  assert.deepEqual(selections.at(-1),[key,'Occurrence',master]);
  organizer.reset();
  assert.deepEqual(root.children,[]);
  assert.deepEqual(inspections,[[key,'Exception'],[key,'Occurrence']]);
});

for(const id of ['Single',master])test(`Поздний ответ не возвращает сводку после выбора ${id}`,async()=>{
  const delay=Promise.withResolvers();
  const {fields,root,organizer,inspections,selections}=screen({delay});
  const pending=organizer.open();
  assert.deepEqual(inspections,[[key,'Exception']]);
  fields.orgEvent.value=id;
  await fields.orgEvent.onchange();
  delay.resolve();
  await pending;
  assert.deepEqual(root.children,[]);
  assert.equal(fields.orgDetail.hidden,true);
  await organizer.open();
  assert.equal(fields.orgDetail.hidden,false);
  assert.ok(fields.orgAbout.textContent.includes(id));
  assert.deepEqual(selections,[]);
  assert.deepEqual(root.children,[]);
  assert.deepEqual(inspections,[[key,'Exception'],[key,id]]);
});

test('Без адаптера bind сохраняет штатное открытие и сброс',async()=>{
  const {fields,root,organizer,inspections}=screen({connected:false});
  await organizer.open();
  assert.match(fields.orgAbout.textContent,/Тема: Серия Exception/);
  assert.deepEqual(root.children,[]);
  organizer.reset();
  assert.equal(fields.orgDetail.hidden,true);
  assert.deepEqual(inspections,[[key,'Exception']]);
});
