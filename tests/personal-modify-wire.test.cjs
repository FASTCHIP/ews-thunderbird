'use strict';
const {test}=require('node:test'),a=require('node:assert/strict');
const vm=require('node:vm'),ctx=vm.createContext({});
for(const name of ['core','meeting-wire'])vm.runInContext(require('node:fs').readFileSync(`xpi/${name}.js`,'utf8'),ctx);
const {MeetingWire:W,Ews:{soap,m,t,Fault}}=ctx;
const n=(localName,value=[],attrs={},namespaceURI=t)=>({localName,namespaceURI,
  children:Array.isArray(value)?value:[],textContent:typeof value==='string'?value:value.map(x=>x.textContent).join(''),
  getAttribute:k=>attrs[k]??null,getAttributeNS:(ns,k)=>attrs[k]??null,getElementsByTagNameNS:()=>[]});
const nil=el=>({...el,getAttributeNS:()=> '1'}),foreign=el=>({...el,namespaceURI:'urn:other'});
const read=n('Read','true'),modify=n('Modify','1'),rights=n('EffectiveRights',[read,modify,n('Delete','false')]);
const folder=[n('FolderId',[],{Id:'f'}),n('FolderClass','IPF.Appointment')];
const org=(email='A@example.invalid',route='SMTP')=>n('Organizer',[n('Mailbox',[n('EmailAddress',email),n('RoutingType',route)])]);
const item=[n('ItemId',[],{Id:'i',ChangeKey:'c'}),n('ParentFolderId',[],{Id:'f'}),n('Subject','Тема'),
  n('CalendarItemType','Single'),n('IsMeeting','false'),n('IsCancelled','0'),n('IsAllDayEvent','false'),
  n('Start','2028-02-29T09:00:00Z'),n('End','2028-02-29T10:00:00Z'),n('IsRecurring','false'),org()];
function parser(kind,fields,change=()=>{}){
  const op='Get'+kind,row=n('Calendar'+kind,fields),box=n(kind+'s',[row],{},m),code=n('ResponseCode','NoError',{},m);
  const msg=n(op+'ResponseMessage',[code,box],{ResponseClass:'Success'},m),list=n('ResponseMessages',[msg],{},m);
  const response=n(op+'Response',[list],{},m),body=n('Body',[response],{},soap);
  change({body,response,list,msg,code,box,row});
  return {parseFromString:()=>({documentElement:n('Envelope',[body],{},soap)})};
}
const xml='<synthetic/>';
test('Запросы проверки: только календарь и свойства для изменения темы',()=>{
  const props='<t:AdditionalProperties><t:FieldURI FieldURI="folder:EffectiveRights"/><t:FieldURI FieldURI="folder:FolderClass"/></t:AdditionalProperties>';
  for(const owner of ['','A&B@example.invalid']){
    const plain=W.folderRequest('calendar',owner);
    a.doesNotMatch(plain,/EffectiveRights|FolderClass/);
    a.equal(W.personalModifyFolderRequest(owner),plain.replace('</m:FolderShape>',props+'</m:FolderShape>'));
  }
  for(const owner of [null,false,0,' ','bad'])a.throws(()=>W.personalModifyFolderRequest(owner),{code:'InvalidAddress'});
  const plain=W.personalReadRequest('a&b');
  a.doesNotMatch(plain,/EffectiveRights/);
  a.equal(W.personalModifyRequest('a&b'),plain.replace('</t:AdditionalProperties>','<t:FieldURI FieldURI="item:EffectiveRights"/></t:AdditionalProperties>'));
  a.throws(()=>W.personalModifyRequest(' '),{code:'InvalidId'});
});
for(const [kind,base,method] of [['Folder',folder,'personalModifyFolder'],['Item',item,'personalModifyRead']]){
  const parse=(fields,change)=>W[method](parser(kind,fields,change),xml);
  const reject=(...args)=>a.throws(()=>parse(...args),e=>e instanceof Fault&&['InvalidResponse','InvalidAddress'].includes(e.code));
  test(kind+': явные права, прежний формат результата',()=>{
    for(const r of [rights,n('EffectiveRights',[n('Modify','true'),n('Read','1')])]){
      const result=parse([...base,r]);
      if(kind==='Folder')a.equal(result,'f');
      else a.deepEqual(result,W.personalRead(parser(kind,item),xml));
    }
  });
  test(kind+': неоднозначные или недостаточные права',()=>{
    for(const extra of [[],[rights,rights],[foreign(rights)],[rights,foreign(rights)],[nil(rights)]])reject([...base,...extra]);
    reject([...base,n('EffectiveRights',[read,modify,n('Delete','maybe')])]);
    reject([...base,{...rights,childNodes:[{nodeType:3,textContent:'false'}]}]);
    for(const [flag,other] of [[read,modify],[modify,read]]){
      for(const flags of [[],[flag,flag],[flag,foreign(flag)],[foreign(flag)],[nil(flag)],
        ...['false','0','TRUE','', [n('Value','true')]].map(v=>[n(flag.localName,v)])]){
        reject([...base,n('EffectiveRights',[other,...flags])]);
      }
    }
  });
  test(kind+': единственный ответ, объект и поля',()=>{
    for(const k of ['body','response','list','msg','box'])reject([...base,rights],p=>p[k].children.push(n('Other')));
    reject([...base,rights],p=>p.msg.children.push(foreign(p.box)));
    reject([...base,rights],p=>p.code.children.push(n('Value','NoError')));
    reject([...base,rights],p=>p.row.localName='Other');
    for(const field of base){
      reject([...base,rights,field]);
      reject([...base,rights,foreign(field)]);
      reject([...base.map(x=>x===field?nil(x):x),rights]);
    }
  });
  if(kind==='Folder')test('Только IPF.Appointment с непустым Id',()=>{
    for(const v of ['', 'IPF.Note',[n('Value','IPF.Appointment')]])reject([folder[0],n('FolderClass',v),rights]);
    reject([folder[0],rights]);reject([n('FolderId',[],{Id:' '}),folder[1],rights]);
  });
  else test('Явная одиночная личная запись без гостей, с SMTP организатором',()=>{
    const old=item.slice(0,-2);
    a.equal(W.personalRead(parser(kind,old),xml).organizer,'');
    a.throws(()=>W.personalRead(parser(kind,[...item,rights]),xml),{code:'InvalidResponse'});
    reject([...old,org(),rights]);reject([...item.slice(0,-1),rights]);
    const noRoute=n('Organizer',[n('Mailbox',[n('EmailAddress','a@example.invalid')])]);
    a.equal(W.personalRead(parser(kind,[...item.slice(0,-1),noRoute]),xml).organizer,'a@example.invalid');
    for(const replacement of [noRoute,org(''),org('bad'),org('a@example.invalid','EX'),n('IsRecurring','true'),
      n('IsMeeting','1'),n('IsCancelled','true'),n('CalendarItemType','Occurrence'),n('Recurrence'),
      ...['RequiredAttendees','OptionalAttendees','Resources'].map(k=>n(k,[n('Attendee')]))]){
      reject([...item.filter(x=>x.localName!==replacement.localName),replacement,rights]);
    }
  });
}
