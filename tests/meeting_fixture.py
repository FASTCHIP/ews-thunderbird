"""Stateful EWS fixture: owns separate primary folders, delivers to recipients, records writes. Test code only."""
import base64, datetime as dt, hmac, socket, threading
from xml.etree import ElementTree as ET
from xpi_live import Handler, NS, S, M, T, tag, check

A='alice@dept.invalid'; B='bob@dept.invalid'; verb={'AcceptItem':'Accept','TentativelyAcceptItem':'Tentative','DeclineItem':'Decline'}
def addr(w):return w+'@dept.invalid'
def name(a):return a.split('@')[0]
def fid(w,kind):return w+':'+kind

def meeting(ctx,owner,subject,guests,marker=None,start=None,end=None,location='Комната',body='',optional=(),resources=()):
 n=ctx['seq']=ctx['seq']+1;k='m'+str(n);st=start or (ctx['day']+dt.timedelta(days=2,hours=n)).isoformat();en=end or (dt.datetime.fromisoformat(st)+dt.timedelta(minutes=30)).isoformat()
 ev={'key':k,'org':addr(owner),'subject':subject,'guests':list(guests),'optional':list(optional),'resources':list(resources),'parts':{x:'NoResponseReceived' for x in guests},'start':st,'end':en,'where':location,'body':body,'marker':marker,'ck':{},'uids':{}};ctx['events'][k]=ev
 for who in dict.fromkeys([owner]+[name(x) for x in guests]):
  ev['ck'][who]=1;cid='cal-'+who+'-'+k;ctx['cal'][who][cid]=ev
  if who!=owner:
   iid='req-'+who+'-'+k;internet='<'+k+'.'+who+'@fixture.invalid>';ev['uids'][who]=internet;ctx['inbox'][who][iid]={'event':ev,'internet':internet,'id':iid}
 return ev

def initialise(c):
 c.update(lock=threading.RLock(),seq=0,events={},cal={w:{} for w in ('alice','bob','carol')},inbox={w:{} for w in ('alice','bob','carol')},mail=[],faults=[],staleInjected=False)
 for title in ['Предварительно','Отклонить','Устаревшее','Ответ потерян','Повтор после обрыва','Повтор после правки','Автодобавленное']:meeting(c,'alice',title,[B])
 meeting(c,'bob','Чужой отправитель',[A]);

def mb(el,email):
 box=tag(el,T,'Mailbox');tag(box,T,'Name',name(email));tag(box,T,'EmailAddress',email);tag(box,T,'RoutingType','SMTP');return box

def record(c,who,what,id,to,subject):c['mail'].append({'phase':c['phase'],'from':who,'to':to,'kind':what,'reference':id,'subject':subject})

class MeetingHandler(Handler):
 def do_POST(self):
  ctx=self.server.fixture;phase=ctx['phase'];obs={'phase':phase};
  try:
   check(self.path=='/EWS/Exchange.asmx','unexpected URL');n=int(self.headers.get('Content-Length',0));check(0<n<128000,'wrong length');root=ET.fromstring(self.rfile.read(n));body=root.find('s:Body',NS);req=list(body)[0];op=req.tag.split('}')[1];op='GetUserAvailability' if op=='GetUserAvailabilityRequest' else op;check(self.headers.get('SOAPAction')=='"'+M+'/'+op+'"','bad action');check(root.find('s:Header/t:ExchangeImpersonation',NS) is None,'impersonation');who=next((k for k,v in ctx['passwords'].items() if hmac.compare_digest(self.headers.get('Authorization',''),'Basic '+base64.b64encode((addr(k)+':'+v).encode()).decode())),None)
   obs.update(op=op,who=who);ctx['trace'].append(obs)
   if not who:return self.answer(401)
   if ctx.get('planner') and op in ['ResolveNames','GetUserAvailability','GetRoomLists','GetRooms']:
    with ctx['lock']:new=ctx['planner'](ctx,root,req,op,who,obs)
    return self.answer(200,ET.tostring(new,encoding='utf-8'),**{'Content-Type':'text/xml; charset=utf-8'})
   if ctx.get('organizerWire') and (op=='UpdateItem' or (op=='CreateItem' and req.find('m:Items/t:CalendarItem',NS) is None)):
    with ctx['lock']:new,drop=ctx['organizerWire'](ctx,req,op,who,obs)
    if drop:self.close_connection=True;self.connection.shutdown(socket.SHUT_RDWR);self.connection.close();return
    return self.answer(200,ET.tostring(new,encoding='utf-8'),**{'Content-Type':'text/xml; charset=utf-8'})
   resp=ET.Element('{'+S+'}Envelope');ms=tag(tag(tag(resp,S,'Body'),M,op+'Response'),M,'ResponseMessages')
   def msg(code='NoError'):
    el=tag(ms,M,op+'ResponseMessage',ResponseClass='Success' if code=='NoError' else 'Error');tag(el,M,'ResponseCode',code);return el
   def items():return tag(msg(),M,'Items')
   with ctx['lock']:
    if op=='GetFolder':
     ref=req.find('m:FolderIds/t:DistinguishedFolderId',NS);folder=ref.get('Id');owner=ref.findtext('t:Mailbox/t:EmailAddress',None,NS);check(folder in ['calendar','inbox'],'unknown folder');target=name(owner) if owner else who
     # Simulate authenticated delegate with access to another mailbox. READ succeeds, WRITE must refuse.
     if phase=='reject' and not owner and who=='bob':target='alice'
     f=tag(tag(msg(),M,'Folders'),T,'CalendarFolder' if folder=='calendar' else 'Folder');tag(f,T,'FolderId',Id=fid(target,folder),ChangeKey='f');obs.update(folder=folder,explicit=bool(owner),resolved=target)
    elif op=='SyncFolderItems':
     ref=req.find('m:SyncFolderId/t:FolderId',NS);check(ref is not None and ref.get('Id') in (fid(who,'calendar'),fid(who,'inbox')),'folder mismatch')
     msg('ErrorInvalidSyncStateData')
    elif op=='FindItem':
     folder=req.find('m:ParentFolderIds/t:FolderId',NS).get('Id');pool=ctx['cal'][who] if folder==fid(who,'calendar') else ctx['inbox'][who] if folder==fid(who,'inbox') else None;check(pool is not None,'foreign find');sel=[];cv=req.find('m:CalendarView',NS)
     if cv is not None:
      a=dt.datetime.fromisoformat(cv.get('StartDate'));b=dt.datetime.fromisoformat(cv.get('EndDate'))
      for id,e in pool.items():
       if dt.datetime.fromisoformat(e['start'])<b and dt.datetime.fromisoformat(e['end'])>a:sel.append((id,e))
     else:
      res=req.find('m:Restriction/t:IsEqualTo',NS);v=res.find('t:FieldURIOrConstant/t:Constant',NS).get('Value');field=res.find('t:FieldURI',NS);ext=res.find('t:ExtendedFieldURI',NS);obs['restriction']='messageId' if field is not None else 'marker';
      if folder==fid(who,'inbox'):
       check(field.get('FieldURI')=='message:InternetMessageId','bad message restriction');sel=[(id,r['event']) for id,r in pool.items() if r['internet']==v]
      else:
       check(ext is not None and ext.get('PropertyName')=='EwsTbMeetingSubmission','bad submission restriction');sel=[(id,r) for id,r in pool.items() if r['marker']==v]
     main=tag(msg(),M,'RootFolder',IncludesLastItemInRange='true',TotalItemsInView=str(len(sel)));its=tag(main,T,'Items');
     for id,e in sel:tag(tag(its,T,'MeetingRequest' if id.startswith('req-') else 'CalendarItem'),T,'ItemId',Id=id,ChangeKey='v'+str(e['ck'][who]));
    elif op=='GetItem':
     special=any(f.get('FieldURI')=='item:ResponseObjects' for f in req.findall('m:ItemShape/t:AdditionalProperties/t:FieldURI',NS));
     for ref in req.findall('m:ItemIds/t:ItemId',NS):
      id=ref.get('Id');request=id.startswith('req-');entry=ctx['inbox'][who].get(id) if request else ctx['cal'][who].get(id);e=entry['event'] if request and entry else entry
      if not request and not e:e=ctx.get('seriesMasters',{}).get((who,id))
      if not e:msg('ErrorItemNotFound');continue
      organizer_detail=ctx.get('orgShape') and any(f.get('FieldURI')=='item:EffectiveRights' for f in req.findall('m:ItemShape/t:AdditionalProperties/t:FieldURI',NS))
      if organizer_detail:
       ctx['orgBefore'](ctx,e,who,obs)
       if phase=='ack-readfail' and obs.get('label')=='ackprobe' and e.get('organizerStamp'):obs['readbackFailed']=True;msg('ErrorServerBusy');continue
      if phase=='stale' and special and e['subject']=='Устаревшее':
       ctx['staleReads']=ctx.get('staleReads',0)+1
       if ctx['staleReads']==3:e['ck'][who]+=1;ctx['staleInjected']=True
      it=tag(items(),T,'MeetingRequest' if request else 'CalendarItem');tag(it,T,'ItemId',Id=id,ChangeKey='v'+str(e['ck'][who]));tag(it,T,'ParentFolderId',Id=fid(who,'inbox' if request else 'calendar'));tag(it,T,'Subject',e['subject']);tag(it,T,'Body',e['body'],BodyType='Text');tag(it,T,'Sensitivity','Normal');tag(it,T,'Start',e['start']);tag(it,T,'End',e['end']);tag(it,T,'IsAllDayEvent',str(e.get('allDay',False)).lower());tag(it,T,'IsCancelled',str(e.get('cancelled',False)).lower());tag(it,T,'IsMeeting','true');tag(it,T,'CalendarItemType',e.get('type','Single'));tag(it,T,'LegacyFreeBusyStatus','Busy');tag(it,T,'StartTimeZone',Id='UTC');tag(it,T,'EndTimeZone',Id='UTC');tag(it,T,'UID','UID-'+e['key']);tag(it,T,'Location',e['where']);tag(it,T,'MyResponseType','Organizer' if e['org']==addr(who) else e['parts'][addr(who)]);mb(tag(it,T,'Organizer'),e['org']);g=tag(it,T,'RequiredAttendees');opt=tag(it,T,'OptionalAttendees') if e['optional'] else None;res=tag(it,T,'Resources') if e['resources'] else None;
      for email in e['guests']:x=tag(res if email in e['resources'] else opt if email in e['optional'] else g,T,'Attendee');mb(x,email);tag(x,T,'ResponseType',e['parts'][email]);
      if special and e['org']!=addr(who) and not(request and e['subject']=='Автодобавленное'):
       acts=tag(it,T,'ResponseObjects');[tag(acts,T,k) for k in verb];
      if e.get('seriesMaster') and not request and any(f.get('FieldURI')=='calendar:Recurrence' for f in req.findall('m:ItemShape/t:AdditionalProperties/t:FieldURI',NS)):
       tag(it,T,'IsRecurring','true');obs['seriesRead']=e['type']
       if e['type']=='Occurrence':
        tag(it,T,'SeriesId',Id=e['seriesMaster']);tag(it,T,'RecurrenceId',e['start'].replace('+00:00','Z'))
       else:
        check(e['type']=='RecurringMaster' and id==e['seriesMaster'],'bad master reference')
        pattern=tag(it,T,'Recurrence');tag(tag(pattern,T,'DailyRecurrence'),T,'Interval','1')
        bounds=tag(pattern,T,'NumberedRecurrence');tag(bounds,T,'StartDate',e['start'][:10]);tag(bounds,T,'NumberOfOccurrences','5')
      if organizer_detail:ctx['orgShape'](ctx,who,req,it,e,obs)
      if request:
       tag(it,T,'InternetMessageId',entry['internet']);tag(it,T,'AssociatedCalendarItemId',Id='cal-'+who+'-'+e['key'],ChangeKey='v'+str(e['ck'][who]));tag(it,T,'HasBeenProcessed','true' if e['subject']=='Автодобавленное' else 'false');tag(it,T,'IsOutOfDate','false');tag(it,T,'IsDelegated','false');
    elif op=='CreateItem':
     child=list(req.find('m:Items',NS))[0];v=child.tag.split('}')[1];obs['write']=v;
     if v=='CalendarItem':
      check(phase in ['send','uncertain','forbidden','planner','seed'],'unplanned creation');
      if phase=='forbidden':msg('ErrorAccessDenied');obs['refused']=True;self.answer(200,ET.tostring(resp,encoding='utf-8'),**{'Content-Type':'text/xml; charset=utf-8'});return
      check(req.attrib=={'SendMeetingInvitations':'SendToAllAndSaveCopy'} and req.find('m:SavedItemFolderId/t:FolderId',NS).get('Id')==fid(who,'calendar'),'folder/disposition mismatch');check(child.find('t:Organizer',NS) is None,'client supplied organizer');subject=child.findtext('t:Subject',None,NS);mark=child.findtext('t:ExtendedProperty/t:Value',None,NS);check(mark and len(mark)==64,'no marker');extra=child.find('t:ExtendedProperty/t:ExtendedFieldURI',NS);check(extra.attrib=={'PropertySetId':'93563771-67ae-4a2d-b1ef-9930fa28c864','PropertyName':'EwsTbMeetingSubmission','PropertyType':'String'},'marker schema');required=[x.text for x in child.findall('t:RequiredAttendees/t:Attendee/t:Mailbox/t:EmailAddress',NS)];optional=[x.text for x in child.findall('t:OptionalAttendees/t:Attendee/t:Mailbox/t:EmailAddress',NS)];resources=[x.text for x in child.findall('t:Resources/t:Attendee/t:Mailbox/t:EmailAddress',NS)];guests=required+optional+resources;check(required==[A] and optional==(['carol@dept.invalid'] if phase in ('send','planner') else []) and resources==(['room@dept.invalid'] if phase=='planner' else []) and who=='bob','sender/recipient isolation and roles');check(dt.datetime.fromisoformat(child.findtext('t:End',None,NS))>dt.datetime.fromisoformat(child.findtext('t:Start',None,NS)),'invalid times');check(child.find('t:Body',NS).get('BodyType')=='Text','body type');e=meeting(ctx,who,subject,guests,mark,child.findtext('t:Start',None,NS),child.findtext('t:End',None,NS),child.findtext('t:Location','',NS),child.findtext('t:Body','',NS),optional,resources);obs.update(subject=subject,resources=resources,start=e['start'],end=e['end']);
      for to in guests:record(ctx,addr(who),'REQUEST','req-'+name(to)+'-'+e['key'],to,subject)
      it=tag(items(),T,'CalendarItem');tag(it,T,'ItemId',Id='cal-'+who+'-'+e['key'],ChangeKey='v1');
      if phase=='uncertain':self.close_connection=True;self.connection.shutdown(socket.SHUT_RDWR);self.connection.close();return
     else:
      check(v in verb and phase in ['mail','autoprocessed','answers','lost-reply','lost-reply-pre','lost-reply-changed','repeat-after'],'unexpected response action');check(req.attrib=={'MessageDisposition':'SendAndSaveCopy'} and req.find('m:SavedItemFolderId',NS) is None,'response disposition');check([el.tag for el in child]==['{'+T+'}ReferenceItemId'],'arbitrary recipients or wrong content');ref=child[0];id=ref.get('Id');request=id.startswith('req-');entry=ctx['inbox'][who].get(id) if request else ctx['cal'][who].get(id);check(entry is not None,'foreign reference');e=entry['event'] if request else entry;check(ref.get('ChangeKey')=='v'+str(e['ck'][who]),'stale reference');check(addr(who) in e['guests'] and addr(who)!=e['org'],'response as wrong user');
      if phase=='lost-reply-pre' and not ctx.get('preDropped'):ctx['preDropped']=True;self.close_connection=True;self.connection.shutdown(socket.SHUT_RDWR);self.connection.close();return
      if phase=='lost-reply-changed' and not ctx.get('chgDropped'):
       ctx['chgDropped']=True;e['ck'][who]+=1;e['ck'][name(e['org'])]+=1  # server-side change after the interrupted attempt
       self.close_connection=True;self.connection.shutdown(socket.SHUT_RDWR);self.connection.close();return
      record(ctx,addr(who),verb[v],id,e['org'],e['subject']);obs.update(subject=e['subject'],ref=id);e['parts'][addr(who)]=verb[v];e['ck'][who]+=1;e['ck'][name(e['org'])]+=1
      for iid in [k for k,r in ctx['inbox'][who].items() if r['event'] is e]:del ctx['inbox'][who][iid]
      if v=='DeclineItem':del ctx['cal'][who]['cal-'+who+'-'+e['key']]
      items()
      if phase=='lost-reply':self.close_connection=True;self.connection.shutdown(socket.SHUT_RDWR);self.connection.close();return
    else:raise ValueError('unsupported operation: '+op)
   self.answer(200,ET.tostring(resp,encoding='utf-8'),**{'Content-Type':'text/xml; charset=utf-8'})
  except Exception as e:ctx['faults'].append(str(e));self.answer(500)

def verify(ctx,phases,trap):
 check(not ctx['faults'] and trap==0,str(ctx['faults']));sent=[(m['from'],m['to'],m['kind'],m['subject']) for m in ctx['mail']];expected=[(B,A,'REQUEST','План & этапы'),(B,'carol@dept.invalid','REQUEST','План & этапы'),(A,B,'Accept','План & этапы'),(B,A,'Accept','Автодобавленное'),(B,A,'Tentative','Предварительно'),(B,A,'Decline','Отклонить'),(B,A,'REQUEST','Связь потеряна'),(B,A,'Accept','Ответ потерян')];
 pre=[m for m in ctx['mail'] if m['subject']=='Повтор после обрыва']
 if pre:expected.append((B,A,'Accept','Повтор после обрыва'))
 check(sent==expected,str(sent));check(len(pre)<=1,'repeated command delivered twice: '+str(pre));check(phases['lost-reply-pre'].get('firstAttemptUncertain'),'reply lost before commit not reported as uncertain');preWrites=[r for r in ctx['trace'] if r['op']=='CreateItem' and r['phase'] in ('lost-reply-pre','repeat-after')];check(len(preWrites)==len(pre)+1,'repeat write count '+str([r['phase'] for r in preWrites])+' vs deliveries '+str(len(pre)));check(phases['lost-reply-changed'].get('changedBlocked'),'repeat after a server-side change was not refused');chg=[r for r in ctx['trace'] if r['op']=='CreateItem' and r['phase']=='lost-reply-changed'];check(len(chg)==1 and not [m for m in ctx['mail'] if m['subject']=='Повтор после правки'],'changed invitation was resent: '+str(len(chg)));check(bool(phases['repeat-after'].get('postRestartApplied'))==bool(pre),'post-restart state disagrees with delivery ledger');check(ctx['staleInjected'],'stale case not exercised');check(next(m for m in ctx['mail'] if m['phase']=='autoprocessed')['reference'].startswith('cal-bob-'),'processed request not bound to associated calendar');check(phases['lost-reply'].get('noAutomaticRetry') and phases['restart'].get('replyReadBack'),'lost reply protection');writes=[r for r in ctx['trace'] if r['op']=='CreateItem'];check(len([w for w in writes if w['phase'] not in ('lost-reply-pre','lost-reply-changed','repeat-after')])==len(expected)-len(pre) and len([m for m in writes if m['phase']=='send'])==1 and sum(1 for m in writes if m.get('refused'))==1,'extra write or retry');check(any(r['event']['subject']=='План & этапы' for r in ctx['inbox']['carol'].values()),'optional recipient never received invitation');check(any(r.get('restriction')=='messageId' for r in ctx['trace'] if r['phase']=='mail'),'mail path missed');check([r for r in ctx['trace'] if r['phase']=='mail' and r['op']=='GetFolder' and r.get('folder')=='inbox'],'invitation never resolved through an inbox');check(any(r.get('explicit') for r in ctx['trace'] if r['phase']=='mail' and r['op']=='GetFolder' and r.get('folder')=='inbox'),'invitation lookup never named a mailbox');check(all(r.get('resolved')=='alice' for r in ctx['trace'] if r['phase']=='mail' and r['op']=='GetFolder' and r.get('folder')=='inbox'),'invitation read outside the replying mailbox');check(all(r['who']=='alice' for r in ctx['trace'] if r['phase']=='mail' and r.get('restriction')=='messageId'),'invitation looked up in the wrong mailbox');seq=[r for r in ctx['trace'] if r['phase']=='mail'];check(next(r for r in seq if r['op']=='CreateItem')['who']=='alice','reply sent from another mailbox');check(any(r.get('restriction')=='marker' for r in ctx['trace'] if r['phase']=='restart'),'no uncertain readback');check(not any(r['phase']=='offline' for r in ctx['trace']),'offline made network request');check(all(r.get('ok') and r.get('version')==ctx['expectedVersions'][k] for k,r in phases.items()),'wrong client results');check(phases['seed']['ids']==phases['send']['ids']==phases['restart']['ids'],'mailbox registrations changed');check(phases['answers'].get('tentativeConfirmed') and phases['answers'].get('declineConfirmed') and phases['mail'].get('organizerReadAccepted'),'missing user-visible results');check(phases['preview-only'].get('noConfirmWithoutPreview') and phases['preview-only'].get('previewTextOk') and phases['preview-only'].get('previewCancelled') and phases['preview-only'].get('noLocalItem') and phases['preview-only'].get('secondPreviewCancelled'),'preview-only phase incomplete');check(not any(r['phase']=='preview-only' and r['op'] in ('CreateItem','SendItem','UpdateItem','DeleteItem') for r in ctx['trace']),'preview-only phase wrote to the server');return {'deliveries':ctx['mail'],'writes':writes,'phases':phases,'trace':ctx['trace']}
