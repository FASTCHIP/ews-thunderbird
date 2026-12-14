/* Запись серии (P2, строка 09): адресация одного экземпляра, изменение времени и отмена.
   Продукт: xpi/meeting-wire.js (scope/occurrenceId/occurrenceReadRequest/occurrenceChange/
   cancelOccurrence/occurrence). Сети, диска и Thunderbird нет; XML проверяется как текст,
   ответ сервера — программной DOM-моделью (не парсером Gecko, см. meeting-series.test.cjs). */
'use strict';
const {test} = require('node:test');
const a = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ctx = {URL, Intl};
vm.createContext(ctx);
for(const n of ['zones.js','core.js','meeting-wire.js'])
  vm.runInContext(fs.readFileSync(path.join(__dirname,'../xpi',n),'utf8'),ctx,{filename:n});
const M = ctx.MeetingWire;
const code = f => { try { f(); } catch(e) { return e.code; } return 'NO_THROW'; };
const ID = 'AAMk/master=<&', CK = 'DwAA/ck"1';
const S = '2026-12-08T09:00:00.000Z', E = '2026-12-08T09:30:00.000Z';

/* ── адресация экземпляра ───────────────────────────────────────────────── */

test('OccurrenceItemId: мастер, его ChangeKey и номер с 1; значения экранируются',()=>{
  const x = M.occurrenceId(ID, CK, 3);
  a.equal(x, '<t:OccurrenceItemId RecurringMasterId="AAMk/master=&lt;&amp;" ChangeKey="DwAA/ck&quot;1" InstanceIndex="3"/>');
  a.match(M.occurrenceId('m', 'c', 1), /InstanceIndex="1"/);
});

test('Номер экземпляра: 0, 100001, дробный и строка отвергаются',()=>{
  for(const bad of [0, 100001, 1.5, '3', null, -1, NaN])
    a.equal(code(()=>M.occurrenceId('m','c',bad)), 'InvalidScope', 'принят номер '+String(bad));
  a.equal(code(()=>M.occurrenceId('','c',1)), 'InvalidId');
  a.equal(code(()=>M.occurrenceId('m','',1)), 'InvalidId');
});

test('scope: экземпляр принимается, серия и мусор — отказ с отдельным кодом',()=>{
  a.deepEqual(JSON.parse(JSON.stringify(M.scope({kind:'occurrence', index:5}))), {kind:'occurrence', index:5});
  a.equal(code(()=>M.scope({kind:'series'})), 'SeriesScopeUnsupported');
  a.equal(code(()=>M.scope({kind:'series', index:1})), 'SeriesScopeUnsupported');
  a.equal(code(()=>M.scope({kind:'occurrence', index:0})), 'InvalidScope');
  a.equal(code(()=>M.scope({kind:'occurrence', index:2, extra:true})), 'InvalidScope');
  a.equal(code(()=>M.scope({kind:'occurrence'})), 'InvalidScope');
  a.equal(code(()=>M.scope(null)), 'InvalidScope');
  a.equal(code(()=>M.scope([])), 'InvalidScope');
});

/* ── чтение одного экземпляра ───────────────────────────────────────────── */

test('OccurrenceReadRequest: GetItem по OccurrenceItemId с полями серии, без записи',()=>{
  const x = M.occurrenceReadRequest('m1','c1',7);
  a.match(x, /^<\?xml /);
  a.match(x, /<m:GetItem>/);
  a.match(x, /<t:OccurrenceItemId RecurringMasterId="m1" ChangeKey="c1" InstanceIndex="7"\/>/);
  for(const f of ['calendar:RecurrenceId','calendar:SeriesId','calendar:Start','calendar:IsCancelled'])
    a.ok(x.includes(`FieldURI="${f}"`), 'нет поля '+f);
  a.doesNotMatch(x, /CreateItem|UpdateItem|DeleteItem/);
});

/* ── изменение одного экземпляра ────────────────────────────────────────── */

test('Перенос одного экземпляра: UpdateItem только Start/End, аудитория явная, без слепой перезаписи',()=>{
  const x = M.occurrenceChange('m1','c1',2,{start:'2026-12-08T11:00:00.000Z',end:'2026-12-08T11:30:00.000Z'},'SendToAllAndSaveCopy');
  a.match(x, /<m:UpdateItem ConflictResolution="NeverOverwrite" SendMeetingInvitationsOrCancellations="SendToAllAndSaveCopy">/);
  a.doesNotMatch(x, /AlwaysOverwrite/);
  a.ok(x.includes('<t:OccurrenceItemId RecurringMasterId="m1" ChangeKey="c1" InstanceIndex="2"/>'));
  a.ok(x.includes('<t:FieldURI FieldURI="calendar:Start"/><t:CalendarItem><t:Start>2026-12-08T11:00:00.000Z</t:Start>'));
  a.ok(x.includes('<t:FieldURI FieldURI="calendar:End"/><t:CalendarItem><t:End>2026-12-08T11:30:00.000Z</t:End>'));
  a.equal((x.match(/<t:SetItemField>/g)||[]).length, 2);
  a.doesNotMatch(x, /Subject|Location|RequiredAttendees|Recurrence</);
});

test('Изменение экземпляра: аудитория обязательна и только из подтверждённых значений',()=>{
  const ok = {start:S, end:E};
  a.equal(code(()=>M.occurrenceChange('m','c',1,ok,undefined)), 'InvalidAudience');
  a.equal(code(()=>M.occurrenceChange('m','c',1,ok,'SendOnlyToAll')), 'InvalidAudience');
  a.equal(code(()=>M.occurrenceChange('m','c',1,ok,'sendtoallandsavecopy')), 'InvalidAudience');
  a.match(M.occurrenceChange('m','c',1,ok,'SendToNone'), /SendMeetingInvitationsOrCancellations="SendToNone"/);
});

test('Изменение экземпляра: неверное время и лишние поля отвергаются',()=>{
  a.equal(code(()=>M.occurrenceChange('m','c',1,{start:E, end:S},'SendToNone')), 'InvalidDate');
  a.equal(code(()=>M.occurrenceChange('m','c',1,{start:S, end:S},'SendToNone')), 'InvalidDate');
  a.equal(code(()=>M.occurrenceChange('m','c',1,{start:'2026-12-08T09:00:00Z', end:E},'SendToNone')), 'InvalidDate');
  a.equal(code(()=>M.occurrenceChange('m','c',1,{start:S, end:E, subject:'x'},'SendToNone')), 'InvalidDraft');
  a.equal(code(()=>M.occurrenceChange('m','c',1,null,'SendToNone')), 'InvalidDraft');
  a.equal(code(()=>M.occurrenceChange('m','c',1,{start:S},'SendToNone')), 'InvalidDraft');
});

/* ── отмена одного экземпляра ───────────────────────────────────────────── */

test('Отмена одного экземпляра: DeleteItem в корзину, история серии не удаляется',()=>{
  const x = M.cancelOccurrence('m1','c1',4,'SendToAllAndSaveCopy');
  a.match(x, /<m:DeleteItem DeleteType="MoveToDeletedItems" SendMeetingCancellations="SendToAllAndSaveCopy">/);
  a.ok(x.includes('<t:OccurrenceItemId RecurringMasterId="m1" ChangeKey="c1" InstanceIndex="4"/>'));
  a.doesNotMatch(x, /DeleteType="HardDelete"|DeleteType="SoftDelete"/);
  a.doesNotMatch(x, /UpdateItem|CreateItem/);
  a.equal(code(()=>M.cancelOccurrence('m','c',1,'SendToNone')), 'NO_THROW');
  a.equal(code(()=>M.cancelOccurrence('m','c',0,'SendToNone')), 'InvalidScope');
  a.equal(code(()=>M.cancelOccurrence('m','c',1,'SendToAllAndSaveCopies')), 'InvalidAudience');
});

/* ── разбор ответа на чтение экземпляра ─────────────────────────────────── */

const req = M.seriesRequest('probe');
const nsx = /xmlns:s="([^"]+)"/.exec(req), nsm = /xmlns:m="([^"]+)"/.exec(req), nst = /xmlns:t="([^"]+)"/.exec(req);
const SNS = nsx[1], MNS = nsm[1], T = nst[1];
function node(local,attrs,children,text,ns){const n={namespaceURI:ns,localName:local,children:children||[],getAttribute:k=>Object.hasOwn(attrs||{},k)?String(attrs[k]):null};
  Object.defineProperty(n,'textContent',{get:()=>text!==undefined?text:n.children.map(c=>c.textContent).join('')});return n;}
const leaf = (tag,text) => node(tag,{},[],String(text),T);
const box = email => node('Mailbox',{},[leaf('EmailAddress',email)],undefined,T);
const itemOf = (type,extra) => { const replaced = new Set((extra||[]).map(n => n.localName));
  const base = [['ItemId',{Id:'m1',ChangeKey:'c1'}],['ParentFolderId',{Id:'f1'}]];
  const chartext = {'Subject':'Планёрка','CalendarItemType':type,'Start':S,'End':E,'IsAllDayEvent':'false','IsCancelled':'false','IsMeeting':'true','UID':'uid-1'};
  const kids = base.map(([tag,attrs]) => node(tag,attrs,[],undefined,T));
  for(const [tag,text] of Object.entries(chartext)) if(!replaced.has(tag)) kids.push(leaf(tag,text));
  if(!replaced.has('Organizer')) kids.push(node('Organizer',{},[box('org@example.invalid')],undefined,T));
  kids.push(...(extra||[]));
  return node('CalendarItem',{},kids,undefined,T); };
const parserFor = item => ({parseFromString:()=>{const msg=node('GetItemResponseMessage',{ResponseClass:'Success'},[node('ResponseCode',{},[],'NoError',MNS),node('Items',{},[item],undefined,MNS)],undefined,MNS);
  const resp=node('GetItemResponse',{},[node('ResponseMessages',{},[msg],undefined,MNS)],undefined,MNS);
  return {documentElement:node('Envelope',{},[node('Body',{},[resp],undefined,SNS)],undefined,SNS)};}});

test('Ответ на чтение экземпляра: Occurrence/Exception принимаются, серия и одиночная — нет',()=>{
  const occ = M.occurrence(parserFor(itemOf('Occurrence',[node('SeriesId',{Id:'s1'},[],undefined,T),leaf('RecurrenceId','2026-12-08T09:00:00Z')])),'');
  a.equal(occ.itemType,'Occurrence'); a.equal(occ.seriesId,'s1'); a.equal(occ.recurrenceId,'2026-12-08T09:00:00Z');
  a.equal(M.occurrence(parserFor(itemOf('Exception',[node('SeriesId',{Id:'s1'},[],undefined,T),leaf('RecurrenceId','2026-12-08T09:00:00Z'),leaf('Start','2026-12-08T11:00:00Z')])),'').start,'2026-12-08T11:00:00Z');
  a.equal(code(()=>M.occurrence(parserFor(itemOf('Single',[])),'')), 'InvalidResponse');
  a.equal(code(()=>M.occurrence(parserFor(itemOf('RecurringMaster',[
    node('Recurrence',{},[node('DailyRecurrence',{},[leaf('Interval','1')],undefined,T),node('NoEndRecurrence',{},[leaf('StartDate','2026-12-01')],undefined,T)],undefined,T)])),'')), 'InvalidResponse');
});