const {test}=require('node:test'),a=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');

const owner='owner@dept.invalid',org='sender@dept.invalid';
const start='2099-02-02T09:00:00.000Z',end='2099-02-02T10:00:00.000Z';
const required=['required@dept.invalid'],optional=['optional@dept.invalid'],resources=['room@dept.invalid'];
const metadata={reminder:0,busy:'Tentative',sensitivity:'Private',categories:['Проект']};
const fields={subject:'Совещание',start,end,location:'Зал',body:'Повестка\nВопросы'};
const draft={...fields,body:`  ${fields.body}  `,required,optional,resources,...metadata};
const source={kind:'calendar',id:'inv-1'};
const plain=v=>JSON.parse(JSON.stringify(v));

function boot(parsed={}){
  const ctx=vm.createContext({URL,Intl});
  for(const name of ['zones.js','core.js','meeting-wire.js','planner-wire.js','meeting-controller.js']){
    const path=`xpi/${name}`;
    vm.runInContext(fs.readFileSync(path,'utf8'),ctx,{filename:path});
  }
  const b={key:'mailbox',email:owner,ready:true,backoff:0,rows:[{id:source.id}],c:{getProperty:()=>false}};
  const detail={...fields,id:source.id,ck:'ck-1',folder:'cal',org,guests:[owner],isMeeting:true,
    uid:'uid-1',itemType:'Single',mine:'NeedsAction',actions:['accept'],...metadata,required,optional,resources,...parsed};
  ctx.MeetingWire.parseFolder=()=> 'cal';
  ctx.MeetingWire.details=()=>detail;
  ctx.PlannerWire.availability=(_parser,_reply,p)=>p.people.map(person=>({...person,
    slots:(person.role==='Optional'?'2':'0').repeat(p.count)}));
  const calls=[],writes=[];
  const host={binding:key=>key===b.key?b:null,offline:()=>false,ownerStillMatches:()=>true,
    credentials:async()=>({}),parser:()=>({}),uuid:()=> 'preview-token',hash:s=>s,
    async call(_binding,_auth,op){
      calls.push(op);
      if(!['GetFolder','GetItem','GetUserAvailability'].includes(op))writes.push(op);
      return {};
    },
    saveJournal:async()=>{writes.push('saveJournal');},refresh:()=>{writes.push('refresh');}};
  return {ctl:new ctx.MeetingController(host),key:b.key,check(expected){
    a.deepEqual(writes,[],'предпросмотр не пишет');
    a.deepEqual(calls,expected);
  }};
}

test('приглашение показывает только логический флаг из разобранных данных',async()=>{
  for(const [parsed,expected] of [[{proposable:true},true],[{proposable:false},false],[{},false],[{proposable:'true'},false]]){
    const {ctl,key,check}=boot(parsed);
    const info=await ctl.inspectInvitation(key,source);
    check(['GetFolder','GetFolder','GetItem']);
    a.equal(info.organizer,org);
    a.equal(info.proposable,expected);
  }
});

for(const planned of [false,true]){
  test(`${planned?'Подобранное время':'Ручное время'}: предпросмотр сохраняет описание, роли и метаданные`,async()=>{
    const {ctl,key,check}=boot();
    const view=planned?await ctl.previewPlanned(key,draft,{spec:{start,end,duration:60,includeOptional:false,
      required,optional,resources,rooms:resources},optionalConflicts:optional}):await ctl.previewCreate(key,draft);
    check(['GetFolder','GetFolder',...(planned?['GetUserAvailability']:[])]);
    a.deepEqual(plain(view),{kind:'create',owner,...fields,required,optional,resources,...metadata,
      recipients:[...required,...optional,...resources],attachments:null,...(planned?{optionalConflicts:optional}:{}),token:'preview-token'});
  });
}

test('ручной предпросмотр без метаданных или ресурсов не придумывает их',async()=>{
  const {ctl,key,check}=boot();
  const view=await ctl.previewCreate(key,{...fields,required,optional:[]});
  check(['GetFolder','GetFolder']);
  a.deepEqual(plain(view),{kind:'create',owner,...fields,required,optional:[],resources:[],recipients:required,attachments:null,token:'preview-token'});
});

test('личное событие показывает описание и метаданные без получателей',async()=>{
  const {ctl,key,check}=boot();
  const view=await ctl.previewPersonal(key,{...fields,...metadata});
  check(['GetFolder','GetFolder']);
  a.deepEqual(plain(view),{kind:'personal',owner,...fields,...metadata,allDay:false,
    reminder:{set:true,minutes:0},attachments:null,token:'preview-token'});
});

test('предпросмотр ответа не переносит описание, роли или метаданные встречи',async()=>{
  const {ctl,key,check}=boot({proposable:true});
  const view=await ctl.previewReply(key,source,'accept',null,'Буду');
  check(['GetFolder','GetFolder','GetItem']);
  a.deepEqual(plain(view.recipients),[org]);
  a.equal(view.note,'Буду');
  for(const field of ['body','required','optional','resources','optionalConflicts',...Object.keys(metadata)]){
    a.equal(Object.hasOwn(view,field),false,field);
  }
});
