'use strict';
const {test}=require('node:test'),a=require('node:assert/strict');
const vm=require('node:vm'),ctx=vm.createContext({});
for(const name of ['core','meeting-wire'])vm.runInContext(require('node:fs').readFileSync(`xpi/${name}.js`,'utf8'),ctx);
const {MeetingWire:W,Ews:{soap,m,t}}=ctx;
const n=(localName,value=[],attrs={},namespaceURI=t)=>({localName,namespaceURI,
  children:Array.isArray(value)?value:[],textContent:typeof value==='string'?value:value.map(x=>x.textContent).join(''),
  getAttribute:k=>attrs[k]??null,getAttributeNS:(ns,k)=>attrs[k]??null,getElementsByTagNameNS:()=>[]});
const item=[n('ItemId',[],{Id:'i',ChangeKey:'c'}),n('ParentFolderId',[],{Id:'f'}),n('Subject','Тема'),
  n('CalendarItemType','Single'),n('IsMeeting','false'),n('IsCancelled','0'),n('IsAllDayEvent','false'),
  n('Start','2028-02-29T09:00:00Z'),n('End','2028-02-29T10:00:00Z'),n('IsRecurring','false'),
  n('Organizer',[n('Mailbox',[n('EmailAddress','a@example.invalid'),n('RoutingType','SMTP')])])];
const read=n('Read','true'),modify=n('Modify','1'),rights=n('EffectiveRights',[read,modify]);
const body=(value='',IsTruncated='false')=>n('Body',value,{BodyType:'Text',IsTruncated});
const xml='<synthetic/>';
function parser(fields){
  const box=n('Items',[n('CalendarItem',fields)],{},m),code=n('ResponseCode','NoError',{},m);
  const msg=n('GetItemResponseMessage',[code,box],{ResponseClass:'Success'},m);
  const response=n('GetItemResponse',[n('ResponseMessages',[msg],{},m)],{},m);
  return {parseFromString:()=>({documentElement:n('Envelope',[n('Body',[response],{},soap)],{},soap)})};
}
const parse=fields=>W.personalDescriptionRead(parser(fields),xml);
const reject=fields=>a.throws(()=>parse(fields),{code:'InvalidResponse'});
test('GetItem для сравнения: к запросу изменения добавлены только Best и item:Body',()=>{
  const expected=W.personalModifyRequest('a&b').replace('<t:AdditionalProperties>',
    '<t:BodyType>Best</t:BodyType><t:AdditionalProperties>').replace('</t:AdditionalProperties>',
    '<t:FieldURI FieldURI="item:Body"/></t:AdditionalProperties>');
  a.equal(W.personalDescriptionRequest('a&b'),expected);
  for(const id of ['',null,'a b','\ud800'])a.throws(()=>W.personalDescriptionRequest(id),{code:'InvalidId'});
});
test('К прежнему результату добавляется точное описание, включая пустое и 16000 единиц UTF-16',()=>{
  const base=W.personalModifyRead(parser([...item,rights]),xml);
  for(const description of ['','  \t\n ','  текст\n\t<&>  ','😀'.repeat(8000)])for(const flag of ['false','0']){
    a.deepEqual({...parse([...item,rights,body(description,flag)])},{...base,description});
  }
});
test('Обязателен один полный текстовый Body в пространстве типов EWS',()=>{
  for(const extra of [[],[body(),body()],[{...body(),namespaceURI:'urn:other'}],[body([n('String','текст')])],
    [n('Body','',{BodyType:'Text'})],[n('Body','',{IsTruncated:'false'})],
    [n('Body','',{BodyType:'HTML',IsTruncated:'false'})],[n('Body','',{BodyType:'Text',IsTruncated:'0',nil:'1'})],
    ...['','true','1',' false ','False'].map(flag=>[body('',flag)])])reject([...item,rights,...extra]);
});
test('Некорректное описание отклоняется без очистки или усечения',()=>{
  for(const value of ['\0','\x0b','\r','\r\n','\x7f','\x85','\u2028','\u2029','\ufffe','\uffff','\u061c','\u200f',
    '\u202e','\u2066','\ud800','\udfff','😀'.repeat(8000)+'!'])reject([...item,rights,body(value)]);
});
test('Нужны явные Read и Modify и одиночная личная запись',()=>{
  for(const flags of [[],[read],[modify],[read,modify,modify],[read,n('Modify','0')],[modify,n('Read','false')]])
    reject([...item,n('EffectiveRights',flags),body()]);
  reject([...item,body()]);
  for(const tag of ['Organizer','IsRecurring'])reject([...item.filter(x=>x.localName!==tag),rights,body()]);
  for(const tag of ['IsCancelled','IsMeeting','IsRecurring'])reject([...item.map(x=>x.localName===tag?n(tag,'1'):x),rights,body()]);
  reject([...item,rights,body(),n('RequiredAttendees',[n('Attendee')])]);
});
test('Прежние проекции: Modify без Body, обычное чтение с необязательным текстом',()=>{
  a.doesNotMatch(W.personalModifyRequest('i'),/item:Body|BodyType/);
  a.match(W.personalReadRequest('i',true),/<t:BodyType>Text<\/t:BodyType>/);
  a.throws(()=>W.personalModifyRead(parser([...item,rights,body()]),xml),{code:'InvalidResponse'});
  a.equal(Object.hasOwn(W.personalRead(parser(item),xml,true),'description'),false);
  a.equal(W.personalRead(parser([...item,n('Body',' текст ',{BodyType:'Text'})]),xml,true).description,' текст ');
});
