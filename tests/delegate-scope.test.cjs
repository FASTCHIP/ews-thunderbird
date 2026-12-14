'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');
const crypto=require('node:crypto');

const ctx=vm.createContext({URL,Intl});
for(const file of ['zones','core','recurrence','meeting-wire','organizer-wire',
  'meeting-controller','organizer-controller','occurrence-controller']){
  const filename=`xpi/${file}.js`;
  vm.runInContext(readFileSync(filename,'utf8'),ctx,{filename});
}
const {soap,m,t}=ctx.Ews;
const W=ctx.MeetingWire;
const own='a@dept.invalid',delegate='b@dept.invalid',guest='guest@dept.invalid';
const primary='cal-a',shared='cal-b';
const single='meeting-1',master='master-1',occ='occurrence-2';
const date='2026-12-14',start=`${date}T09:00:00.000Z`,end=`${date}T09:30:00.000Z`;
const change={start:`${date}T10:00:00.000Z`,end:`${date}T10:30:00.000Z`};
const subject='Планёрка',newSubject='Новая тема';

// DOM-фикстуры как в attachment-scope: разбирают ответы настоящие wire-модули.
const node=(namespaceURI,localName,children=[],attrs={},textContent='')=>({
  namespaceURI,localName,children,textContent,getAttribute:k=>attrs[k]??null,getAttributeNS:()=>null,
  getElementsByTagNameNS:(ns,tag)=>children.flatMap(child=>[
    ...(child.namespaceURI===ns&&child.localName===tag?[child]:[]),
    ...child.getElementsByTagNameNS(ns,tag),
  ]),
});
const text=(tag,value)=>node(t,tag,[],{},value);
const envelope=(op,children=[],code='NoError')=>({documentElement:node(soap,'Envelope',[
  node(soap,'Body',[node(m,`${op}Response`,[node(m,'ResponseMessages',[
    node(m,`${op}ResponseMessage`,[node(m,'ResponseCode',[],{},code),...children],
      {ResponseClass:code==='NoError'?'Success':'Error'}),
  ])])]),
])});
const items=(...children)=>node(m,'Items',children);
const folderResponse=id=>envelope('GetFolder',[node(m,'Folders',[
  node(t,'CalendarFolder',[node(t,'FolderId',[],{Id:id})]),
])]);
const box=email=>node(t,'Mailbox',[text('EmailAddress',email)]);
const keyNode=(Id,ChangeKey)=>node(t,'ItemId',[],{Id,ChangeKey});
const marker={PropertySetId:'93563771-67ae-4a2d-b1ef-9930fa28c864',
  PropertyName:'EwsTbOrganizerChange',PropertyType:'String'};
const slot=[node(t,'SeriesId',[],{Id:master}),text('RecurrenceId',start)];

function boot({denyFolder=false}={}){
  const row={id:single,title:subject,a:start,organizer:{address:own},guests:[{address:guest}]};
  const binding=email=>({key:email,email,hash:email,dead:false,ready:true,backoff:0,
    rows:[{...row,organizer:{address:email}}],c:{getProperty:()=>false}});
  const a=binding(own),b=binding(delegate);
  const bindings=new Map([[a.key,a],[b.key,b]]);
  const folders=new Map([[a.email,primary],[b.email,shared]]);
  // Делегат доступен, но оба контекста используют одну авторизацию ящика a.
  const auth={primary:own};
  const calls=[],journals=new Map(),saved=[];
  const state={
    [single]:{id:single,ck:'ck1',folder:primary,type:'Single',subject,start,end,mark:'',cancelled:false},
    [master]:{id:master,ck:'mk1',folder:primary,type:'RecurringMaster',subject,
      start:'2026-12-07T09:00:00.000Z',end:'2026-12-07T09:30:00.000Z',cancelled:false},
    [occ]:{id:occ,ck:'ok2',folder:primary,type:'Occurrence',subject,start,end,cancelled:false},
  };
  function calendar(d){
    const children=[keyNode(d.id,d.ck),node(t,'ParentFolderId',[],{Id:d.folder}),
      text('UID',d.id===single?'single-uid':'series-uid'),text('Subject',d.subject),
      text('Start',d.start),text('End',d.end),text('CalendarItemType',d.type),
      text('IsAllDayEvent','false'),text('IsMeeting','true'),text('IsCancelled',String(d.cancelled)),
      text('IsRecurring',String(d.id!==single)),text('MyResponseType','Organizer'),
      text('MeetingRequestWasSent','true'),node(t,'Organizer',[box(own)]),
      node(t,'RequiredAttendees',[node(t,'Attendee',[box(guest)])]),
      node(t,'EffectiveRights',[text('Modify','true'),text('Delete','true')]),
      node(t,'ResponseObjects',[node(t,'CancelCalendarItem')])];
    if(d.id===master)children.push(node(t,'Recurrence',[
      node(t,'WeeklyRecurrence',[text('Interval','1'),text('DaysOfWeek','Monday'),text('FirstDayOfWeek','Monday')]),
      node(t,'NoEndRecurrence',[text('StartDate','2026-12-07')]),
    ]));
    if(d.id===occ)children.push(...slot);
    if(d.mark)children.push(node(t,'ExtendedProperty',[node(t,'ExtendedFieldURI',[],marker),text('Value',d.mark)]));
    return node(t,'CalendarItem',children);
  }
  const clone=x=>JSON.parse(JSON.stringify(x));
  let token=0;
  const host={binding:k=>bindings.get(k),offline:()=>false,ownerStillMatches:()=>true,
    credentials:async()=>auth,parser:()=>({parseFromString:key=>calls[Number(key)].response}),
    uuid:()=>`tok-${++token}`,hash:x=>crypto.createHash('sha256').update(String(x)).digest('hex'),refresh:()=>{},
    readJournal:async bb=>clone(journals.get(bb.hash)||{}),
    async saveJournal(bb,entries){
      const snapshot=clone(entries);
      journals.set(bb.hash,snapshot);
      saved.push(snapshot);
    },
    async call(bb,credentials,op,body){
      const entry={bb,op,body};
      const reply=String(calls.push(entry)-1);
      assert.equal(bindings.get(bb.key),bb);
      assert.equal(credentials,auth);
      const occurrence=W.occurrenceId(master,state[master].ck,2);
      if(op==='GetFolder'){
        const owner=['',own,delegate].find(email=>body===W.folderRequest('calendar',email));
        assert.notEqual(owner,undefined,'допустим только distinguished calendar');
        entry.response=denyFolder&&owner===own?envelope(op,[],'ErrorAccessDenied'):
          folderResponse(folders.get(owner||credentials.primary));
      }else if(op==='GetItem'){
        const id=body.includes(occurrence)?occ:/<m:ItemIds><t:ItemId Id="([^"]+)"\/>/.exec(body)?.[1];
        assert.ok(Object.hasOwn(state,id),`Неожиданный ItemId: ${id}`);
        entry.response=envelope(op,[items(calendar(state[id]))]);
      }else if(op==='UpdateItem'){
        const d=body.includes(occurrence)?state[occ]:state[single];
        if(d.id===occ){
          for(const field of ['Start','End'])d[field.toLowerCase()]=new RegExp(`<t:${field}>([^<]+)</t:${field}>`).exec(body)[1];
        }else{
          assert.match(body,/<t:ItemId Id="meeting-1" ChangeKey="ck1"\/>/);
          d.subject=/<t:Subject>([^<]+)<\/t:Subject>/.exec(body)[1];
          d.mark=/<t:Value>([a-f0-9]{64})<\/t:Value>/.exec(body)[1];
        }
        d.ck+='-new';
        entry.response=envelope(op,[items(calendar(d))]);
      }else if(op==='CreateItem'){
        assert.match(body,/<t:CancelCalendarItem><t:ReferenceItemId Id="meeting-1" ChangeKey="ck1"\/>/);
        state[single].cancelled=true;
        entry.response=envelope(op);
      }else if(op==='DeleteItem'){
        assert.ok(body.includes(occurrence));
        state[occ].cancelled=true;
        entry.response=envelope(op);
      }else assert.fail(`Неожиданный запрос ${op}`);
      return reply;
    }};
  const organizer=new ctx.OrganizerController(host),series=new ctx.OccurrenceController(host);
  const writes=()=>calls.filter(({op})=>op!=='GetItem'&&op!=='GetFolder');
  const pending=()=>saved.flatMap(entries=>Object.values(entries)).filter(e=>e.state==='pending');
  const folderReads=(key=own)=>['',key].map(email=>[key,'GetFolder',W.folderRequest('calendar',email)]);
  const requests=(from=0)=>calls.slice(from).map(({bb,op,body})=>[bb.key,op,body]);
  return {a,b,calls,state,organizer,series,writes,pending,folderReads,requests};
}

const actions=[
  {name:'изменение встречи',id:single,op:'UpdateItem',kind:'change'},
  {name:'отмена встречи',id:single,op:'CreateItem',kind:'cancel'},
  {name:'изменение экземпляра',id:occ,op:'UpdateItem',kind:'occPreview'},
  {name:'отмена экземпляра',id:occ,op:'DeleteItem',kind:'occCancelPreview'},
];
async function preview(h,{id,kind}){
  if(id===single){
    const v=await h.organizer.orgInspect(own,id);
    const input=kind==='change'?{subject:newSubject,location:'',start,end}:{reason:'Перенос'};
    return h.organizer.orgPreview(own,id,v.stamp,kind,input);
  }
  const input={date,audience:'SendToAllAndSaveCopy'};
  return h.series[kind](own,master,kind==='occPreview'?{...input,change}:input);
}

for(const action of actions){
  const {name,id,op}=action;
  test(`${name}: перенос в календарь b после предпросмотра даёт WrongFolder`,async t=>{
    const h=boot();
    t.after(()=>{
      assert.deepEqual(h.writes(),[],'ни одной попытки записи');
      assert.deepEqual(h.pending(),[],'ни одной записи ожидания для обеих привязок');
    });
    const {token}=await preview(h,action);
    const from=h.calls.length;
    h.state[id].folder=shared;
    await assert.rejects((id===single?h.organizer:h.series).confirm(token),{code:'WrongFolder'});
    const reads=id===single?[ctx.OrganizerWire.detailXml(single)]:
      [W.seriesRequest(master),W.occurrenceReadRequest(master,'mk1',2)];
    assert.deepEqual(h.requests(from),[...h.folderReads(),...reads.map(body=>[own,'GetItem',body])]);
  });

  test(`${name}: свой календарь допускает ровно одну команду ${op}`,async()=>{
    const h=boot(),{token}=await preview(h,action);
    assert.deepEqual(h.writes(),[],'предпросмотр не пишет');
    await (id===single?h.organizer:h.series).confirm(token);
    assert.deepEqual(h.writes().map(call=>[call.bb,call.op]),[[h.a,op]]);
    const d=h.state[id];
    if(op!=='UpdateItem')assert.equal(d.cancelled,true);
    else if(id===single)assert.equal(d.subject,newSubject);
    else assert.deepEqual({start:d.start,end:d.end},change);
  });
}

test('привязка b с авторизацией a: разные FolderId дают WrongPrincipal',async t=>{
  const h=boot();
  h.state[single].folder=shared;
  t.after(()=>{
    assert.deepEqual(h.writes(),[]);
    assert.deepEqual(h.pending(),[]);
    assert.deepEqual(h.requests(),h.folderReads(h.b.key));
  });
  await assert.rejects(h.organizer.orgPreview(h.b.key,single,'','cancel',{reason:''}),{code:'WrongPrincipal'});
});

test('ошибка GetFolder: отказ сервера без повторного чтения папки или смены ящика',async t=>{
  const h=boot({denyFolder:true});
  t.after(()=>{
    assert.deepEqual(h.writes(),[]);
    assert.deepEqual(h.pending(),[]);
    assert.deepEqual(h.requests(),h.folderReads());
  });
  // Код отказа берётся из ответа Exchange и не превращается в WrongPrincipal:
  // различать «чужая привязка» и «нет доступа к папке» должен пользователь по тексту.
  await assert.rejects(preview(h,actions[0]),{code:'ErrorAccessDenied'});
});
