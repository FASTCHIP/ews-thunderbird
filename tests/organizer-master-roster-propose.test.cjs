'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {createHash}=require('node:crypto');
const vm=require('node:vm');

const env=vm.createContext({});
for(const name of ['core','meeting-wire','roster-wire','organizer-wire','meeting-controller','organizer-controller']){
 const filename=`xpi/${name}.js`;
 vm.runInContext(readFileSync(filename,'utf8'),env,{filename});
}

const mail=n=>`${n}@dept.invalid`;
const [owner,anna,ben,carl,north,eve,south]=['owner','anna','ben','carl','north','eve','south'].map(mail);
const before={required:[anna,ben],optional:[carl],resources:[north]};
const old={subject:'Старая тема',location:'Старый зал'};
const changedOnly='SendToChangedAndSaveCopy',all='SendToAllAndSaveCopy';
const add={...before,required:[eve.toUpperCase(),ben,anna]};
const move={...before,required:[ben],optional:[carl,anna]};

function fixture(t,overrides={},email=owner){
 const events=[];
 const record=name=>(...args)=>{events.push([name,...args]);throw new Error(`Вызван ${name}`);};
 const call=record('call');
 const ctl=new env.OrganizerController({hash:v=>createHash('sha256').update(v).digest('hex'),call,saveJournal:record('saveJournal')});
 for(const name of ['store','journal','remember','io'])ctl[name]=record(name);
 const ctx={b:{key:'binding',email},call,read:record('read')};
 const d=Object.freeze({id:'master',folder:'calendar',uid:'series-uid',ck:'ck-1',org:owner,type:'RecurringMaster',
  mine:'Organizer',recurring:true,allDay:false,meeting:true,sent:true,cancelled:false,complete:true,modify:true,
  ...old,start:'2030-07-01T13:00:00Z',end:'2030-07-01T14:00:00Z',
  att:Object.freeze([[ben,'Required'],[north,'Resource'],[carl,'Optional'],[anna,'Required']]
   .map(([email,role])=>Object.freeze({email,role}))),...overrides});
 t.after(()=>{
  assert.deepEqual(events,[],'Ни одного вызова транспорта, записи или выдачи токена');
  assert.equal(ctl.previews.size,0);
 });
 return {propose:input=>structuredClone(ctl.orgMasterRosterPropose(ctx,d,input)),stamp:()=>ctl.versionStamp(ctx.b,d)};
}

for(const [name,members,after,added,removed,silent] of [
 ['добавление',add,{...before,required:[anna,ben,eve]},[eve],[],[anna,ben,carl,north]],
 ['удаление',{...before,optional:[]},{...before,optional:[]},[],[carl],[anna,ben,north]],
 ['смешанная дельта',{required:[eve,ben],optional:[carl],resources:[south]},
  {required:[ben,eve],optional:[carl],resources:[south]},[eve,south],[anna,north],[ben,carl]],
]){
 test(`предложение состава: ${name}, точный план`,t=>{
  const h=fixture(t);
  assert.deepEqual(h.propose({members}),{kind:'masterRosterChange',id:'master',owner,itemType:'RecurringMaster',
   recurring:true,old,values:old,stamp:h.stamp(),
   plan:{before,after,changed:true,mode:changedOnly,added,removed,moved:[],updates:[],silent}});
 });
}

test('явное «сообщить всем» для смены роли и правки деталей',t=>{
 const h=fixture(t),p=h.propose({members:move,notifyAll:true,subject:'Новая тема',location:''});
 assert.deepEqual(p.old,old);
 assert.deepEqual(p.values,{subject:'Новая тема',location:''});
 assert.deepEqual(p.plan,{before,after:{...move,optional:[anna,carl]},changed:true,mode:all,added:[],removed:[],
  moved:[{email:anna,from:'Required',to:'Optional'}],updates:[anna,ben,carl,north],silent:[]});
 const details=h.propose({members:before,notifyAll:true,location:''});
 assert.deepEqual(details.plan,{before,after:before,changed:false,mode:all,added:[],removed:[],moved:[],
  updates:[anna,ben,carl,north],silent:[]});
 assert.equal(details.values.location,'');
});

test('явное «сообщить всем» для простой дельты; неизменённые детали не повышают аудиторию',t=>{
 const h=fixture(t);
 const p=h.propose({members:add,notifyAll:true});
 assert.deepEqual(p.plan,{before,after:{...before,required:[anna,ben,eve]},changed:true,mode:all,
  added:[eve],removed:[],moved:[],updates:[anna,ben,carl,north],silent:[]});
 assert.equal(h.propose({members:add,notifyAll:false,...old}).plan.mode,changedOnly);
});

for(const [name,overrides,email,code] of [
 ['нет права Modify',{modify:false},owner,'OrganizerRights'],
 ['неполный снимок',{complete:false},owner,'OrganizerRights'],
 ['чужой ящик',{},mail('other'),'NotOrganizer'],
 ['не Organizer',{mine:'Accept'},owner,'NotOrganizer'],
 ['нет ChangeKey',{ck:undefined},owner,'InvalidId'],
 ['не мастер',{type:'Occurrence'},owner,'NotSeries'],
 ['весь день',{allDay:true},owner,'OrganizerAllDay'],
 ['встреча не отправлена',{sent:false},owner,'NotSentMeeting'],
]){
 test(`предложение состава: ${name}`,t=>{
  const h=fixture(t,overrides,email);
  assert.throws(()=>h.propose({members:add}),{code});
 });
}

for(const [name,input,code] of [
 ['лишнее поле',{members:add,audience:all},'RosterInvalid'],
 ['лишнее скрытое поле в составе',{members:Object.defineProperty({...add},'hidden',{value:true})},'RosterInvalid'],
 ['нет состава',{subject:'Новая тема'},'RosterInvalid'],
 ['нет группы',{members:{required:[anna],optional:[]}},'RosterInvalid'],
 ['адрес не строка',{members:{...before,optional:[{email:eve}]}},'RosterInvalid'],
 ['тема не строка',{members:add,subject:1},'RosterInvalid'],
 ['место не строка',{members:add,location:null},'RosterInvalid'],
 ['notifyAll не boolean',{members:add,notifyAll:'false'},'RosterInvalid'],
 ['адрес организатора',{members:{...before,optional:[owner.toUpperCase()]}},'DuplicateAddress'],
 ['дубликат в разных ролях',{members:{...before,optional:[anna.toUpperCase()]}},'DuplicateAddress'],
 ['пустой состав',{members:{required:[],optional:[],resources:[]}},'RosterEmpty'],
 ['превышение общего лимита',{members:{...before,required:Array.from({length:100},(_,i)=>mail(`guest${i}`))}},'RosterLimit'],
 ['перевод в ресурс',{members:{...before,required:[ben],resources:[north,anna]},notifyAll:true},'RosterResourceRole'],
 ['перевод из ресурса',{members:{...before,required:[anna,ben,north],resources:[]},notifyAll:true},'RosterResourceRole'],
 ['встречная смена ролей',{members:{...move,required:[ben,carl],optional:[anna]},notifyAll:true},'RosterRoleSwap'],
 ['смена роли без notifyAll',{members:move},'RosterNotifyAllRequired'],
 ['смена темы с notifyAll:false',{members:add,subject:'Новая тема',notifyAll:false},'RosterNotifyAllRequired'],
 ['очистка места без notifyAll',{members:before,location:''},'RosterNotifyAllRequired'],
 ['нет дельты даже с notifyAll',{members:{...before,required:[ben,anna.toUpperCase()]},notifyAll:true,...old},'NoChange'],
]){
 test(`предложение состава: ${name} — ${code}`,t=>{
  const h=fixture(t);
  assert.throws(()=>h.propose(input),{code});
 });
}
