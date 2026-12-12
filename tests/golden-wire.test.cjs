/* Замок провода: канонические XML и нормализованные значения 0.6.7.
   Нужен до выделения транспорта/хранилища из xpi/api.js и форматирования:
   любое изменение XML, заголовков SOAP, маркера отправки или сортировки
   адресатов должно ловиться здесь, а не на живом сервере.
   Пересъёмка золота — отдельное решение координатора, не побочный эффект правки:
   при законной пересъёмке GOLDEN_SHA256 обновляют осознанно, вместе с просмотром diff.
   npm-зависимостей нет: модули расширения исполняются в node:vm, как в tests/meeting-wire.test.cjs. */
'use strict';
const {test}=require('node:test');
const a=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const crypto=require('node:crypto');

/* SHA-256 байт tests/golden/wire-golden.json: защита от молчаливой правки золота. */
const GOLDEN_SHA256='5171709859c37823f4dcb10fd6f89458fd62e69d3a4858f951b740c0c97160e6';

/* Модули провода, каждый обязан быть покрыт хотя бы одним случаем. */
const MODULE_PREFIXES=[['MeetingWire','meeting-wire'],['PlannerWire','planner-wire'],['OrganizerWire','organizer-wire'],['RosterWire','roster-wire']];
const SMI_VALUES=['SendToAllAndSaveCopy','SendToNone','SendOnlyToAll','SendOnlyToChanged','SendToChangedAndSaveCopy'];

const ctx={URL,Intl};
vm.createContext(ctx);
for(const n of ['zones.js','core.js','meeting-wire.js','planner-wire.js','organizer-wire.js','roster-wire.js'])
  vm.runInContext(fs.readFileSync(path.join(__dirname,'../xpi',n),'utf8'),ctx,{filename:n});

const goldenRaw=fs.readFileSync(path.join(__dirname,'golden/wire-golden.json'));
const golden=JSON.parse(goldenRaw.toString('utf8'));
const sha256=s=>crypto.createHash('sha256').update(s,'utf8').digest('hex');

function callFn(ref,args){
  const parts=ref.split('.');
  let obj=ctx;
  for(const k of parts.slice(0,-1)){obj=obj&&obj[k];}
  const fn=obj&&obj[parts[parts.length-1]];
  if(typeof fn!=='function')throw new Error('функция не найдена: '+ref);
  return fn.apply(obj,args);
}

/* Инварианты провода. Отдельная функция: негативный контроль обязан падать именно здесь. */
function invariants(c){
  const x=c.xml, id=c.id;
  if(!x.startsWith('<?xml')){a.match(x,/^<[a-z]+@/,id+': не XML и не адрес');return;}
  a.match(x,/^<\?xml version="1\.0" encoding="utf-8"\?><s:Envelope/,id+': предисловие XML изменилось');
  a.match(x,/xmlns:s="http:\/\/schemas\.xmlsoap\.org\/soap\/envelope\/"/,id+': нет пространства SOAP');
  a.match(x,/Exchange2010_SP2/,id+': не зафиксирована версия схемы Exchange');
  a.match(x,/TimeZoneDefinition Id="UTC"/,id+': нет контекста UTC');
  a.doesNotMatch(x,/Impersonation/,id+': появился доступ от имени другого ящика');
  const smi=x.match(/SendMeetingInvitations="([^"]+)"/);
  if(smi)a.ok(SMI_VALUES.includes(smi[1]),id+': аудитория приглашений вне набора: '+smi[1]);
  if(id.startsWith('meeting.create.')){
    a.match(x,/SendMeetingInvitations="SendToAllAndSaveCopy"/,id+': изменилась аудитория приглашений');
    a.match(x,/EwsTbMeetingSubmission/,id+': потерян маркер сверки отправки');
  }
  if(id==='planner.availabilityRequest'){
    a.match(x,/RequestedView>MergedOnly</,id+': запрошен не MergedOnly');
    a.match(x,/MergedFreeBusyIntervalInMinutes>15</,id+': изменился шаг сетки занятости');
    for(const role of ['Organizer','Required','Resource'])a.match(x,new RegExp('AttendeeType>'+role+'<'),id+': потеряна роль '+role);
    a.match(x,/StartTime>\d{4}-\d\d-\d\dT00:00:00</,id+': окно не начинается с полуночи UTC');
    a.match(x,/EndTime>\d{4}-\d\d-\d\dT00:00:00</,id+': окно не кончается полуночью UTC');
  }
  if(id.startsWith('meeting.personal.')){
    a.match(x,/SendMeetingInvitations="SendToNone"/,id+': личная запись не должна рассылать приглашения');
    a.doesNotMatch(x,/RequiredAttendees|OptionalAttendees|<t:Resources>/,id+': у личной записи не может быть участников');
    a.match(x,/EwsTbMeetingSubmission/,id+': потерян маркер сверки отправки');
  }
  if(id.startsWith('meeting.reply.')){
    a.match(x,/MessageDisposition="SendAndSaveCopy"/,id+': изменилась диспозиция ответа');
    a.doesNotMatch(x,/SendMeetingInvitations/,id+': ответ не должен рассылать приглашения');
    a.doesNotMatch(x,/ToRecipients/,id+': ответ не должен содержать получателей');
    a.match(x,/<t:(Accept|TentativelyAccept|Decline)Item>/,id+': неизвестный тип ответа');
    a.match(x,/ReferenceItemId Id="[^"]+" ChangeKey="[^"]+"/,id+': потеряна ссылка на приглашение');
  }
  if(id==='organizer.cancelXml'){
    a.match(x,/MessageDisposition="SendAndSaveCopy"/,id+': отмена без сохранения копии');
    a.match(x,/CancelCalendarItem/,id+': исчез тип отмены');
  }
}

/* Канонический вид значения с типами: объекты из node:vm имеют чужой прототип,
   поэтому deepStrictEqual между ними и JSON-данными сравнивает прототипы, а не поля.
   Своя сериализация ловит и подмену типа (строка вместо числа, Date вместо ISO-строки). */
function canon(v){
  if(v===undefined)return 'undefined';
  if(v===null)return 'null';
  const t=typeof v;
  if(t==='string')return 's'+JSON.stringify(v);
  if(t==='number'||t==='boolean'||t==='bigint')return t[0]+String(v);
  if(t==='function')return 'function';
  if(Array.isArray(v))return '['+v.map(canon).join(',')+']';
  if(Object.prototype.toString.call(v)==='[object Date]')return 'date:'+v.toISOString();
  return '{'+Object.keys(v).sort().map(k=>JSON.stringify(k)+':'+canon(v[k])).join(',')+'}';
}

function compareCase(c,actual){
  if(c.kind==='value'){
    a.equal(canon(actual),canon(c.value),'нормализованное значение изменилось: '+c.id);
    a.equal(canon(JSON.parse(JSON.stringify(actual))),canon(actual),'значение не JSON-сериализуемо без потерь: '+c.id);
    return;
  }
  a.equal(typeof actual,'string','ожидалась строка XML в '+c.id);
  a.equal(sha256(actual),c.sha256,'SHA-256 не совпал: '+c.id);
  a.equal(actual,c.xml,'XML не совпал побайтно: '+c.id);
  invariants({id:c.id,xml:actual});
}

test('файл золота не подменён',()=>{
  a.equal(crypto.createHash('sha256').update(goldenRaw).digest('hex'),GOLDEN_SHA256,'золото изменилось, пересъёмка — отдельное решение');
});

test('каждый случай золота строится текущим кодом',()=>{
  for(const c of golden.cases){
    let out;
    try{out=callFn(c.call,c.args);}
    catch(e){a.fail('случай '+c.id+' не строится ('+c.call+'): '+e.code+' '+e.message);}
    a.notEqual(out,undefined,'случай '+c.id+' вернул undefined');
  }
});

test('уникальность id и покрытие модулей провода',()=>{
  const ids=golden.cases.map(c=>c.id);
  a.equal(new Set(ids).size,ids.length,'дублирующиеся id в золотом наборе');
  for(const [prefix,mod] of MODULE_PREFIXES){
    a.ok(golden.cases.some(c=>c.call.startsWith(prefix+'.')),'нет ни одного случая для модуля '+mod);
  }
});

test('канонические XML и отпечатки совпадают с золотом',()=>{
  a.equal(golden.version,1,'неожиданная версия золотого файла');
  a.ok(golden.cases.length>=20,'золотой набор уменьшился: '+golden.cases.length);
  for(const c of golden.cases)compareCase(c,callFn(c.call,c.args));
});

test('негативный контроль: подмена в золоте и в построенном XML валит сверку',()=>{
  const xml=golden.cases.find(c=>c.kind!=='value');
  const tampered={...xml,xml:xml.xml.slice(0,-1)+(xml.xml.endsWith('X')?'Y':'X')};
  a.notEqual(tampered.xml,xml.xml);
  a.throws(()=>compareCase(tampered,xml.xml),'подменённый XML должен дать AssertionError');
  const value=golden.cases.find(c=>c.kind==='value');
  const changed={...value,value:{...JSON.parse(JSON.stringify(value.value)),subject:'другая тема'}};
  a.throws(()=>compareCase(changed,JSON.parse(JSON.stringify(value.value))),'подменённое значение должно дать AssertionError');
  /* Реальный код строит XML, затем аудитория приглашений подменяется в построенной строке. */
  const create=golden.cases.find(c=>c.id==='meeting.create.basic');
  const built=callFn(create.call,create.args);
  a.equal(built,create.xml,'построенный XML уже расходится с золотом');
  const broken=built.replace('SendMeetingInvitations="SendToAllAndSaveCopy"','SendMeetingInvitations="SendNone"');
  a.notEqual(broken,built,'подмена не изменила строку');
  a.throws(()=>compareCase(create,broken),'подмена аудитории должна дать AssertionError');
  a.throws(()=>invariants({id:create.id,xml:built.replace(/EwsTbMeetingSubmission/g,'')}),'потеря маркера отправки должна дать AssertionError');
  a.throws(()=>invariants({id:'meeting.create.x',xml:built+'<t:Impersonation/>'}),'Impersonation должен дать AssertionError');
});