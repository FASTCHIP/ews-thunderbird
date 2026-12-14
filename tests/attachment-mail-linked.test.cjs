'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');

const ctx=vm.createContext({});
for(const file of ['xpi/core.js','xpi/meeting-wire.js','xpi/meeting-controller.js'])
  vm.runInContext(readFileSync(file,'utf8'),ctx,{filename:file});
const {soap,m,t}=ctx.Ews;
const key='mailbox-a', email='owner@example.invalid', messageId='invite@example.invalid';
const mailId='request-1', eventId='event-1', mailAttachment='att-mail', eventAttachment='att-event';
const inboxId='inbox-a', calendarId='calendar-a', organizer='organizer@example.invalid', subject='Приглашение';
const name='из письма.bin', type='application/octet-stream';
const mailReads=['GetFolder calendar','GetFolder calendar owner','GetFolder inbox','GetFolder inbox owner',
  'FindItem',`GetItem ${mailId}`];
const linkedReads=[...mailReads,`GetItem ${eventId}`];
const download=`GetAttachment ${mailAttachment}`;
const linkedDownload=[...linkedReads,download];

// DOM-адаптер только для фикстур; SOAP разбирают настоящие Ews и MeetingWire.
const parser={parseFromString(xml,mime){
  assert.equal(mime,'application/xml');
  const namespaces={s:soap,m,t}, entities={lt:'<',gt:'>',amp:'&',quot:'"',apos:"'"};
  const decode=s=>s.replace(/&(lt|gt|amp|quot|apos);/g,(_,name)=>entities[name]);
  const stack=[];
  let root, end=0;
  for(const match of xml.matchAll(/<\/?([\w:]+)((?:\s+[\w:]+="[^"]*")*)(\/?)>|([^<]+)/g)){
    const [raw,tag,attributes,selfClosing,text]=match;
    assert.equal(match.index,end);
    end+=raw.length;
    if(!tag){stack.at(-1).textContent+=decode(text);continue;}
    if(raw.startsWith('</')){assert.equal(stack.pop()?.tag,tag);continue;}
    const [prefix,localName]=tag.split(':');
    const attrs=new Map([...attributes.matchAll(/\s+([\w:]+)="([^"]*)"/g)].map(([,k,v])=>[k,decode(v)]));
    const el={tag,localName,namespaceURI:namespaces[prefix],children:[],textContent:'',getAttribute:k=>attrs.get(k)??null,
      getAttributeNS:(ns,k)=>[...attrs].find(([name])=>name.includes(':')&&name.split(':')[1]===k&&namespaces[name.split(':')[0]]===ns)?.[1]??null};
    if(stack.length)stack.at(-1).children.push(el);
    else{assert.equal(root,undefined);root=el;}
    if(!selfClosing)stack.push(el);
  }
  assert.equal(end,xml.length);
  assert.equal(stack.length,0);
  return {documentElement:root};
}};

function envelope(op,body){
  return `<s:Envelope xmlns:s="${soap}" xmlns:m="${m}" xmlns:t="${t}"><s:Body><m:${op}Response><m:ResponseMessages><m:${op}ResponseMessage ResponseClass="Success"><m:ResponseCode>NoError</m:ResponseCode>${body}</m:${op}ResponseMessage></m:ResponseMessages></m:${op}Response></s:Body></s:Envelope>`;
}
function attachment(id,filename){
  return `<t:HasAttachments>true</t:HasAttachments><t:Attachments><t:FileAttachment><t:AttachmentId Id="${id}"/><t:Name>${filename}</t:Name><t:ContentType>${type}</t:ContentType><t:Size>3</t:Size></t:FileAttachment></t:Attachments>`;
}
function meetingFields(title,org){
  return `<t:Subject>${title}</t:Subject><t:UID>uid-1</t:UID><t:IsMeeting>true</t:IsMeeting><t:CalendarItemType>Single</t:CalendarItemType>
<t:Start>2026-12-15T10:00:00Z</t:Start><t:End>2026-12-15T11:00:00Z</t:End>
<t:Organizer><t:Mailbox><t:EmailAddress>${org}</t:EmailAddress></t:Mailbox></t:Organizer>
<t:RequiredAttendees><t:Attendee><t:Mailbox><t:EmailAddress>${email}</t:EmailAddress></t:Mailbox></t:Attendee></t:RequiredAttendees>`;
}
function boot(testContext,{linked=true,folder=calendarId,eventOrganizer=organizer,eventSubject=subject,replaceAfter}={}){
  const mailItem=`<t:ItemId Id="${mailId}" ChangeKey="mail-ck"/>`;
  const mail=envelope('GetItem',`<m:Items><t:MeetingRequest>${mailItem}<t:ParentFolderId Id="${inboxId}"/>
<t:InternetMessageId>&lt;${messageId}&gt;</t:InternetMessageId>${linked?`<t:AssociatedCalendarItemId Id="${eventId}" ChangeKey="event-ck"/><t:HasBeenProcessed>true</t:HasBeenProcessed>`:''}
${meetingFields(subject,organizer)}${attachment(mailAttachment,name)}</t:MeetingRequest></m:Items>`);
  const event=envelope('GetItem',`<m:Items><t:CalendarItem><t:ItemId Id="${eventId}" ChangeKey="event-ck"/><t:ParentFolderId Id="${folder}"/>
${meetingFields(eventSubject,eventOrganizer)}${attachment(eventAttachment,'из календаря.bin')}</t:CalendarItem></m:Items>`);
  const b={key,email,rows:[],ready:true,c:{getProperty:()=>false}};
  let binding=b, transfers=0;
  const calls=[], journal={}, journalOps=[], auth={};
  const controller=new ctx.MeetingController({binding:k=>k===key?binding:undefined,offline:()=>false,
    ownerStillMatches:()=>true,credentials:async()=>auth,parser:()=>parser,hash:s=>s,
    async readJournal(){journalOps.push('read');return journal;},
    async saveJournal(){journalOps.push('write');},
    // Транспорт под ctx.read: проверка идентичности в самом ctx.read остаётся настоящей.
    async call(actual,action,op,xml){
      const call={op};
      calls.push(call);
      assert.equal(actual,b);
      assert.equal(action,auth);
      if(op==='GetFolder'){
        const match=/<t:DistinguishedFolderId Id="(calendar|inbox)">(.*?)<\/t:DistinguishedFolderId>/.exec(xml);
        assert.ok(match);
        const [,kind,owner]=match;
        if(owner)assert.equal(owner,`<t:Mailbox><t:EmailAddress>${email}</t:EmailAddress></t:Mailbox>`);
        call.target=`${kind}${owner?' owner':''}`;
        const [tag,id]=kind==='calendar'?['CalendarFolder',calendarId]:['Folder',inboxId];
        return envelope(op,`<m:Folders><t:${tag}><t:FolderId Id="${id}"/></t:${tag}></m:Folders>`);
      }
      if(op==='FindItem'){
        assert.match(xml,/<t:FieldURI FieldURI="message:InternetMessageId"\/>/);
        assert.ok(xml.includes(`<t:Constant Value="&lt;${messageId}&gt;"/>`));
        assert.ok(xml.includes(`<m:ParentFolderIds><t:FolderId Id="${inboxId}"/></m:ParentFolderIds>`));
        return envelope(op,`<m:RootFolder IncludesLastItemInRange="true" TotalItemsInView="1"><t:Items><t:MeetingRequest>${mailItem}</t:MeetingRequest></t:Items></m:RootFolder>`);
      }
      if(op==='GetItem'){
        const id=/<m:ItemIds><t:ItemId Id="([^"]+)"\/><\/m:ItemIds>/.exec(xml)?.[1];
        call.target=id;
        const linkField='<t:FieldURI FieldURI="meeting:AssociatedCalendarItemId"/>';
        assert.ok(id===mailId||id===eventId,`Неожиданный ItemId: ${id}`);
        assert.equal(xml.includes(linkField),id===mailId);
        if(id===replaceAfter)binding={...b};
        return id===mailId?mail:event;
      }
      if(op==='GetAttachment'){
        call.target=/<s:Body><m:GetAttachment><m:AttachmentIds><t:AttachmentId Id="([^"]+)"\/><\/m:AttachmentIds><\/m:GetAttachment><\/s:Body>/.exec(xml)?.[1];
        assert.equal(call.target,mailAttachment);
        const content=++transfers===1?'AP\n 8Q':'AQID';
        return envelope(op,`<m:Attachments><t:FileAttachment><t:AttachmentId Id="${mailAttachment}" RootItemId="${mailId}"/><t:Content>${content}</t:Content></t:FileAttachment></m:Attachments>`);
      }
      assert.fail(`Неожиданный запрос ${op}`);
    }});
  testContext.after(()=>{
    assert.deepEqual(journalOps,[]);
    assert.deepEqual(journal,{});
  });
  return {ops:()=>calls.map(({op,target})=>target?`${op} ${target}`:op),
    read:(id=mailAttachment)=>controller.attachmentMail(key,messageId,id)};
}
function assertFile(result,base64,bytes){
  assert.deepEqual({...result},{name,type,size:3,base64});
  assert.deepEqual(Buffer.from(result.base64,'base64'),Buffer.from(bytes));
}

test('связь: один дополнительный GetItem события перед скачиванием вложения исходного письма',async t=>{
  const h=boot(t);
  assertFile(await h.read(),'AP8Q',[0,255,16]);
  assert.deepEqual(h.ops(),linkedDownload);
});

for(const [label,options] of [
  ['в чужой папке',{folder:'other-calendar'}],
  ['с другим организатором',{eventOrganizer:'other@example.invalid'}],
  ['с другой темой',{eventSubject:'Другая встреча'}],
]){
  test(`связанное событие ${label}: Stale до GetAttachment`,async t=>{
    const h=boot(t,options);
    await assert.rejects(h.read,{code:'Stale'});
    assert.deepEqual(h.ops(),linkedReads);
  });
}

test('приглашение без связи скачивается без второго GetItem',async t=>{
  const h=boot(t,{linked:false});
  assertFile(await h.read(),'AP8Q',[0,255,16]);
  assert.deepEqual(h.ops(),[...mailReads,download]);
});

test('новый объект привязки после GetItem письма: IdentityChanged до чтения события и вложения',async t=>{
  const h=boot(t,{replaceAfter:mailId});
  await assert.rejects(h.read,{code:'IdentityChanged'});
  assert.deepEqual(h.ops(),mailReads);
});

test('новый объект привязки после GetItem события: IdentityChanged до отправки GetAttachment',async t=>{
  const h=boot(t,{replaceAfter:eventId});
  await assert.rejects(h.read,{code:'IdentityChanged'});
  assert.deepEqual(h.ops(),linkedReads);
});

test('фактическое поведение: чужой AttachmentId даёт AttachmentUnavailable после GetItem, до GetAttachment',async t=>{
  const h=boot(t);
  await assert.rejects(()=>h.read(eventAttachment),{code:'AttachmentUnavailable'});
  assert.deepEqual(h.ops(),linkedReads);
});

test('повторный attachmentMail на том же контроллере делает новый GetAttachment и возвращает свежие байты',async t=>{
  const h=boot(t);
  assertFile(await h.read(),'AP8Q',[0,255,16]);
  assert.deepEqual(h.ops(),linkedDownload);
  assertFile(await h.read(),'AQID',[1,2,3]);
  assert.deepEqual(h.ops(),[...linkedDownload,...linkedDownload]);
});
