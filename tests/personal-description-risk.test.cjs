'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const vm = require('node:vm'), fs = require('node:fs'), ctx = vm.createContext({});
for (const name of ['core','meeting-wire','personal-file-check','personal-file-metadata','personal-description-risk'])
  vm.runInContext(fs.readFileSync(`xpi/${name}.js`,'utf8'),ctx);
const {MeetingWire:W,Ews:{soap,m,t},PersonalDescriptionRisk:risk} = ctx;
const n = (localName,value=[],attrs={},namespaceURI=t) => ({localName,namespaceURI,
  children:Array.isArray(value)?value:[],textContent:typeof value==='string'?value:value.map(x=>x.textContent).join(''),
  getAttribute:k=>attrs[k]??null,getAttributeNS:(ns,k)=>attrs[k]??null,getElementsByTagNameNS:()=>[]});
const id = n('ItemId',[],{Id:'event',ChangeKey:'ck'});
const item = [id,n('ParentFolderId',[],{Id:'folder'}),n('Subject','Тема'),n('CalendarItemType','Single'),
  n('IsMeeting','false'),n('IsCancelled','0'),n('IsAllDayEvent','false'),n('IsRecurring','false'),
  n('Start','2028-02-29T09:00:00Z'),n('End','2028-02-29T10:00:00Z'),
  n('Organizer',[n('Mailbox',[n('EmailAddress','a@example.invalid'),n('RoutingType','SMTP')])])];
function read(mode,body,extra=[]) {
  const fields = [...item,...(body?[body]:[]),...extra];
  if (mode==='Best') fields.push(n('EffectiveRights',[n('Read','true'),n('Modify','true')]));
  const items = n('Items',[n('CalendarItem',fields)],{},m);
  const msg = n('GetItemResponseMessage',[n('ResponseCode','NoError',{},m),items],{ResponseClass:'Success'},m);
  const response = n('GetItemResponse',[n('ResponseMessages',[msg],{},m)],{},m);
  const parser = {parseFromString:()=>({documentElement:n('Envelope',[n('Body',[response],{},soap)],{},soap)})};
  return mode==='Best' ? W.personalDescriptionRead(parser,'<fixture/>') : W.personalRead(parser,'<fixture/>',true,true);
}
const body = (BodyType='Text',IsTruncated='false',value='Закрытое описание') => n('Body',value,{BodyType,IsTruncated});
const expect = (actual,...codes) => assert.deepEqual(structuredClone(actual),codes);
test('Text из Best и обычная проекция не доказывают исходный формат',()=>{
  for (const mode of ['Best','Text']) for (const value of ['Закрытое описание','']) {
    const node = body('Text','0',value), view = read(mode,node);
    assert.equal(view.description,value);
    expect(risk.body(mode,node,view),mode==='Best'?'source-format-unknown':'text-projection');
  }
  const absent = read('Text');
  assert.equal(Object.hasOwn(absent,'description'),false);
  expect(risk.body('Text',undefined,absent),'body-missing');
  const empty = body('Text','false','');
  expect(risk.body('Text',empty,absent),'text-projection','body-unverified');
  for (const view of ['',Object.create({description:''}),read('Text',body())])
    expect(risk.body('Text',empty,view),'text-projection','body-unverified');
  const nil = n('Body','',{BodyType:'Text',IsTruncated:'false',nil:'1'});
  assert.throws(()=>read('Best',nil),{code:'InvalidResponse'});
  expect(risk.body('Best',nil,null),'body-unverified');
  const node = n('Body','',{BodyType:'Text'});
  expect(risk.body('Text',node,read('Text',node)),'text-projection','completeness-unknown');
});
test('Отказ строгой проекции: формат и усечение не скрывают друг друга',()=>{
  for (const [node,...codes] of [[body('HTML'),'html'],[body('RTF'),'format-unknown'],
    [body('Text','1'),'source-format-unknown','truncated'],[body('HTML','true'),'html','truncated'],
    [n('Body',''),'format-unknown','completeness-unknown'],[body('Text','false','\r'),'source-format-unknown']]) {
    assert.throws(()=>read('Best',node),{code:'InvalidResponse'});
    expect(risk.body('Best',node,null),...codes,'body-unverified');
  }
});
const source = {personal:true,complete:true,mailboxKey:'box',itemId:'event',changeKey:'ck'};
const file = (kind,inline,key) => n(kind,[n('AttachmentId',[],{Id:key}),n('Name','Список.txt'),
  n('Size','7'),n('ContentType','text/plain'),n('IsInline',inline)]);
const project = rows => ctx.PersonalFileMetadata(n('CalendarItem',[id,n('HasAttachments',String(!!rows.length)),
  n('Attachments',rows)]),source);
test('Только привязанные полные метаданные различают обычный файл, встроенный и вложенный элемент',()=>{
  const regular = file('FileAttachment','false','A'), inline = file('FileAttachment','true','B');
  const nested = file('ItemAttachment','false','C');
  expect(risk.attachments(source,project([])));
  expect(risk.attachments(source,project([regular])));
  expect(risk.attachments(source,project([regular,inline,nested])),'inline-attachment','item-attachment');
  const snapshot = project([regular]);
  for (const key of ['mailboxKey','itemId','changeKey'])
    expect(risk.attachments({...source,[key]:'other'},snapshot),'attachments-unknown');
});
test('Корректный снимок не заменяет собственные подтверждения независимого источника',()=>{
  const regular = file('FileAttachment','false','A');
  const snapshot = project([regular]), independent = project([regular]);
  expect(risk.attachments(independent,snapshot));
  expect(risk.attachments({...independent,changeKey:'ck2'},snapshot),'attachments-unknown');
  for (const key of ['personal','complete','mailboxKey','itemId','changeKey']) {
    const {[key]:valid,...rest} = independent;
    const inherited = Object.assign(Object.create({[key]:valid}),rest);
    let calls = 0;
    const accessor = Object.defineProperty({...rest},key,{get(){calls++;return valid;}});
    for (const candidate of [rest,inherited,accessor,...[false,1,'true'].map(v=>({...rest,[key]:v}))])
      expect(risk.attachments(candidate,snapshot),'attachments-unknown');
    assert.equal(calls,0);
  }
});
test('Сводка, пропуск, неполные строки и подмена не заменяют снимок; содержимое не читается',()=>{
  const row = file('FileAttachment','false','A');
  row.children.pop();
  const view = read('Text',body(),[n('HasAttachments','true'),n('Attachments',[row])]);
  assert.equal(view.attachmentInfo.partial,false);
  assert.equal(project([row]),null);
  const snapshot = project([file('FileAttachment','false','A')]);
  let accessed = false;
  Object.defineProperty(snapshot.attachments[0],'Content',{get(){accessed=true;}});
  for (const value of [undefined,project([row]),view.attachmentInfo,snapshot,{...project([]),complete:false}])
    expect(risk.attachments(source,value),'attachments-unknown');
  assert.equal(accessed,false);
});
