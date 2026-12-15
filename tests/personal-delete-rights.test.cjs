'use strict';
const {test}=require('node:test'),a=require('node:assert/strict');
const vm=require('node:vm'),ctx=vm.createContext({});
for(const name of ['core','meeting-wire'])vm.runInContext(require('node:fs').readFileSync(`xpi/${name}.js`,'utf8'),ctx);
const {MeetingWire:W,Ews:{soap,m,t,Fault}}=ctx;
const n=(localName,value=[],attrs={},namespaceURI=t)=>({localName,namespaceURI,
  children:Array.isArray(value)?value:[],textContent:typeof value==='string'?value:value.map(x=>x.textContent).join(''),
  getAttribute:k=>attrs[k]??null,getAttributeNS:(ns,k)=>attrs[k]??null,getElementsByTagNameNS:()=>[]});
const xml='<synthetic/>',read=n('Read','true'),del=n('Delete','1'),modify=n('Modify','true');
const rights=(...flags)=>n('EffectiveRights',flags),ok=rights(read,del);
const folder=[n('FolderId',[],{Id:'f'}),n('FolderClass','IPF.Appointment')];
const email=n('EmailAddress','owner@example.invalid'),smtp=n('RoutingType','SMTP');
const org=(...fields)=>n('Organizer',[n('Mailbox',fields)]);
const item=[n('ItemId',[],{Id:'i',ChangeKey:'c'}),n('ParentFolderId',[],{Id:'f'}),n('Subject','Тема'),
  n('CalendarItemType','Single'),n('IsMeeting','false'),n('IsCancelled','0'),n('IsAllDayEvent','false'),
  n('Start','2028-02-29T09:00:00Z'),n('End','2028-02-29T10:00:00Z'),n('IsRecurring','false'),
  n('StartTimeZone',[],{Id:'UTC'}),n('EndTimeZone',[],{Id:'UTC'}),org(email,smtp)];
function parser(kind,fields){
  const op='Get'+kind,row=n('Calendar'+kind,fields),box=n(kind+'s',[row],{},m),code=n('ResponseCode','NoError',{},m);
  const msg=n(op+'ResponseMessage',[code,box],{ResponseClass:'Success'},m),list=n('ResponseMessages',[msg],{},m);
  const response=n(op+'Response',[list],{},m),body=n('Body',[response],{},soap);
  return {parseFromString:()=>({documentElement:n('Envelope',[body],{},soap)})};
}
const reject=fn=>a.throws(fn,e=>e instanceof Fault&&['InvalidResponse','InvalidAddress'].includes(e.code));
for(const [kind,base,suffix] of [['Folder',folder,'Folder'],['Item',item,'Read']]){
  const parse=(fields,...args)=>W['personalDelete'+suffix](parser(kind,fields),xml,...args);
  const old=(fields,...args)=>W['personalModify'+suffix](parser(kind,fields),xml,...args);
  test(kind+': Delete и Modify независимы, результат без зон',()=>{
    const expected=old([...base,rights(read,modify)]);
    if(kind==='Item')a.equal(expected.organizer,'owner@example.invalid');
    for(const r of [ok,rights(n('Read','1'),n('Delete','true'),n('Modify','0'))]){
      a.deepEqual(parse([...base,r]),expected);
      reject(()=>old([...base,r]));
      reject(()=>old([...base,r],'Delete'));
      reject(()=>old([...base,r],false,'Delete'));
    }
    a.deepEqual(parse([...base,rights(read,del,modify)],true),expected);
    reject(()=>parse([...base,rights(read,modify)],'Modify'));
  });
  test(kind+': обязательные права, дубли и повреждённые соседние флаги',()=>{
    for(const extra of [[],[ok,ok],[rights(read,del,modify,modify)]])reject(()=>parse([...base,...extra]));
    for(const [flag,other] of [[read,del],[del,read]]){
      for(const flags of [[],[flag,flag],[{...flag,namespaceURI:'urn:other'}],[{...flag,getAttributeNS:()=> '1'}],
        ...['0','false','TRUE','',[n('Value','1')]].map(v=>[n(flag.localName,v)])]){
        reject(()=>parse([...base,rights(other,modify,...flags)]));
      }
    }
    for(const tag of ['Modify','CreateAssociated','CreateContents','CreateHierarchy','ViewPrivateItems']){
      reject(()=>parse([...base,rights(read,del,n(tag,'maybe'))]));
    }
  });
  if(kind==='Folder')test('Только папка календаря с идентификатором',()=>{
    reject(()=>parse([folder[0],n('FolderClass','IPF.Note'),ok]));
    reject(()=>parse([n('FolderId',[],{Id:' '}),folder[1],ok]));
  });
  else test('Только одиночное событие без гостей с однозначным SMTP-организатором',()=>{
    const without=tag=>item.filter(x=>x.localName!==tag);
    for(const tag of ['Organizer','IsRecurring'])reject(()=>parse([...without(tag),ok]));
    const other=n('EmailAddress','other@example.invalid');
    reject(()=>parse([...item,org(other,smtp),ok]));
    for(const field of [org(email,other,smtp),org(email),org(email,n('RoutingType','EX')),org({...other,namespaceURI:'urn:other'},smtp),
      n('IsMeeting','1'),n('IsCancelled','true'),n('IsRecurring','true'),n('CalendarItemType','RecurringMaster'),
      n('CalendarItemType','Occurrence'),n('Recurrence'),n('ParentFolderId',[],{Id:''}),
      ...['RequiredAttendees','OptionalAttendees','Resources'].map(tag=>n(tag,[n('Attendee')]))]){
      reject(()=>parse([...without(field.localName),field,ok]));
    }
  });
}
