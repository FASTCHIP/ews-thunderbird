"""Organizer oracle with distinct per-mailbox calendars, immutable notification snapshots and sent copies. TEST ONLY."""
from copy import deepcopy
import datetime as dt,os,re
from xml.etree import ElementTree as ET
from xpi_live import NS,S,M,T,tag,check
from meeting_fixture import A,B,addr,name,meeting,record,verb
from planner_fixture import extension as availability,C,ROOM
PRIMARY='Совещание отдела'; CHANGED='Совещание отдела — перенесено'; SHADOW=PRIMARY

def setup_organizer(c, *, series_card=False):
 c.update(organizerWire=write_operation,orgBefore=before,orgShape=shape,planner=availability,labels={},sent=[],notes={w:[] for w in ('alice','bob','carol','room')},versionsRead={},removed=set());c['cal']['room']={};c['inbox']['room']={}
 def seed(label,owner,subject,guests,**extra):
  e=meeting(c,owner,subject,guests,None,extra.pop('start',None),extra.pop('end',None),'Корпус A','Конфиденциальная повестка — не переписывать',extra.pop('optional',()),extra.pop('resources',()));e.update(extra);e['attachment']='fixture-proof.bin';e['initialRoster']=list(guests);c['labels'][label]=e['key'];org=name(e['org']);
  for mail in guests:
   w=name(mail);cid='cal-'+w+'-'+e['key'];copy=deepcopy(e);c['cal'][w][cid]=copy;c['inbox'][w]['req-'+w+'-'+e['key']]['event']=copy;check(copy is not e and copy['parts'] is not e['parts'],'shared recipient calendar');
  return e
 e=seed('primary','bob',PRIMARY,[A,C,ROOM],optional=[C],resources=[ROOM]);seed('shadow','bob',SHADOW,[A]);seed('other','alice','План от Алисы',[B]);
 for label,title in [('ro','Только просмотр'),('action','Нет права отмены'),('foreign','Неверный владелец'),('draft','Черновик без рассылки'),('folder','Другая папка'),('group','Неполный список'),('series','Элемент серии'),('allday','Событие на весь день'),('stale','Старая версия'),('race','Гонка на сервере'),('busy','Слот уже занят'),('lost','Неясный перенос'),('lostcancel','Неясная отмена'),('unknown','Неясная запись'),('ackprobe','Сверка позже')]:
  extra={'type':'Occurrence'} if label=='series' else {'allDay':True,'start':(c['day']+dt.timedelta(days=2)).isoformat(),'end':(c['day']+dt.timedelta(days=3)).isoformat()} if label=='allday' else {};seed(label,'bob',title,[A],**extra)
 if series_card:
  # The master is not a visible CalendarView row. Only a separate, linked
  # GetItem by the owner can retrieve it. Keep the unlinked negative control.
  occ=seed('seriesCard','bob','Экземпляр с мастером',[A],type='Occurrence')
  mid='master-bob-'+occ['key'];occ['seriesMaster']=mid
  master=deepcopy(occ);master.update(type='RecurringMaster',subject='Ежедневный созвон')
  master['ck']['bob']=7
  editable=seed('editableSeries','bob','Редактируемая серия',[A],type='Occurrence')
  editId='master-bob-'+editable['key'];editable['seriesMaster']=editId
  writable=deepcopy(editable);writable.update(type='RecurringMaster',subject='Планирование недели')
  writable['ck']['bob']=9
  c['seriesMasters']={('bob',mid):master,('bob',editId):writable}
 for w in e['ck']:
  x=c['cal'][w]['cal-'+w+'-'+e['key']];x['parts'][C]='Tentative';x['parts'][ROOM]='Accept'
 c['orig']={'start':e['start'],'end':e['end'],'body':e['body'],'room':ROOM,'attachment':e['attachment']};c['initialIDs']={w:'cal-'+w+'-'+e['key'] for w in e['ck']}

def before(c,e,who,obs):
 label=next((k for k,v in c['labels'].items() if v==e['key']),None);obs.update(orgDetail=True,label=label);key=(c['phase'],e['key'],who);c['versionsRead'][key]=c['versionsRead'].get(key,0)+1
 if c['phase']=='stale-view' and label=='stale' and c['versionsRead'][key]==3:e['ck'][who]+=1;e['where']='Изменено в OWA';c['staleInjected']=True

def shape(c,who,req,it,e,obs):
 label=obs['label'];check(req.find('m:ItemShape/t:BaseShape',NS).text=='IdOnly','unexpected whole-item read');properties=req.find('m:ItemShape/t:AdditionalProperties',NS);fs={f.get('FieldURI') for f in properties if f.tag=='{'+T+'}FieldURI'};check({'item:EffectiveRights','item:ResponseObjects','calendar:MeetingRequestWasSent','calendar:CalendarItemType','calendar:MyResponseType','calendar:IsRecurring','calendar:Resources'}<=fs and 'item:Body' not in fs,'organizer read fields');check(properties.find('t:ExtendedFieldURI',NS).get('PropertyName')=='EwsTbOrganizerChange','missing separate update marker');tag(it,T,'MeetingRequestWasSent','false' if label=='draft' else 'true');tag(it,T,'IsRecurring','true' if label in ('series','seriesCard','editableSeries') else 'false');rights=tag(it,T,'EffectiveRights');tag(rights,T,'Modify','false' if label in ('ro','seriesCard') else 'true');tag(rights,T,'Delete','false' if label in ('ro','seriesCard') else 'true');
 # A missing application marker and a missing Exchange ChangeKey are different.
 # Only the first reconciliation read omits the version; inspecting the row
 # afterwards must still show both actions locked on a normally versioned item.
 if label=='unknown' and who=='bob':
  ref=it.find('t:ItemId',NS)
  if c['phase']=='blocked-again' and not c.get('versionWithheld'):
   check(ref.attrib.pop('ChangeKey',None) and not e.get('organizerStamp'),'expected original version without update marker')
   c['versionWithheld']=True;obs['versionWithheld']=True
  elif c['phase'] in ('blocked-again','unchanged-retry'):
   check(ref.get('ChangeKey') and not e.get('organizerStamp'),'retry must read versioned original without update marker')
   obs['originalRead']=True
 if label=='foreign':it.find('t:MyResponseType',NS).text='Accept'
 if label=='folder':it.find('t:ParentFolderId',NS).set('Id','not-primary')
 if label=='group':box=it.find('t:RequiredAttendees/t:Attendee/t:Mailbox',NS);box.find('t:RoutingType',NS).text='EX';box.find('t:EmailAddress',NS).text='/o=Fixture/cn=non-smtp'
 if who==name(e['org']) and label not in ('action','ro'):tag(tag(it,T,'ResponseObjects'),T,'CancelCalendarItem')
 if e.get('organizerStamp'):
  x=tag(it,T,'ExtendedProperty');tag(x,T,'ExtendedFieldURI',PropertySetId='93563771-67ae-4a2d-b1ef-9930fa28c864',PropertyName='EwsTbOrganizerChange',PropertyType='String');tag(x,T,'Value',e['organizerStamp'])
 neg=os.environ.get('EWS_FIX_NEG');drop=(neg=='role-reply-drop' and c['phase']=='role' or neg=='reschedule-reply-drop' and c['phase']=='recipient') and who==name(e['org'])
 for x in it.findall('.//t:Attendee',NS):
  mail=x.findtext('t:Mailbox/t:EmailAddress','',NS);last=e.get('responseTimes',{}).get(mail)
  if drop:x.find('t:ResponseType',NS).text='NoResponseReceived';continue
  if last:tag(x,T,'LastResponseTime',last)

def write_operation(c,req,op,who,obs):
 phase=c['phase'];en=ET.Element('{'+S+'}Envelope');ms=tag(tag(tag(en,S,'Body'),M,op+'Response'),M,'ResponseMessages');
 def msg(code='NoError'):
  v=tag(ms,M,op+'ResponseMessage',ResponseClass='Success' if code=='NoError' else 'Error');tag(v,M,'ResponseCode',code);return v
 def send(fromMail,to,kind,e,reason=''):
  rid='cal-'+name(to)+'-'+e['key'];note={'phase':phase,'kind':kind,'uid':e['key'],'id':rid,'from':fromMail,'to':to,'subject':e['subject'],'start':e['start'],'end':e['end'],'where':e['where'],'note':reason};c['notes'][name(to)].append(deepcopy(note));record(c,fromMail,kind,rid,to,e['subject'])
 if op=='UpdateItem':
  check(req.attrib=={'MessageDisposition':'SaveOnly','ConflictResolution':'NeverOverwrite','SendMeetingInvitationsOrCancellations':'SendToAllAndSaveCopy'},'unsafe update disposition');group=req.find('m:ItemChanges',NS);check(len(group)==1 and len(group[0])==2,'multi-item update');one=group[0];ref=one.find('t:ItemId',NS);verbName='UPDATE';fields={};marker=None;us=one.find('t:Updates',NS);check(us is not None,'missing updates');allowed={'item:Subject':('Subject','subject'),'calendar:Start':('Start','start'),'calendar:End':('End','end'),'calendar:Location':('Location','where')};
  for x in us:
   field=x[0];f=field.get('FieldURI');
   if field.tag=='{'+T+'}ExtendedFieldURI':
    p=x.find('t:CalendarItem/t:ExtendedProperty',NS);check(x.tag=='{'+T+'}SetItemField' and p is not None and field.attrib==p[0].attrib=={'PropertySetId':'93563771-67ae-4a2d-b1ef-9930fa28c864','PropertyName':'EwsTbOrganizerChange','PropertyType':'String'} and marker is None,'bad update stamp');marker=p.findtext('t:Value','',NS);continue
   check(f in allowed,'overwriting unapproved field '+str(f));el,key=allowed[f];check(key not in fields,'duplicate update field');
   if x.tag=='{'+T+'}DeleteItemField':check(f=='calendar:Location' and len(x)==1,'delete arbitrary field');fields[key]=''
   else:check(x.tag=='{'+T+'}SetItemField' and len(x)==2 and len(x[1])==1 and x[1][0].tag=='{'+T+'}'+el,'wrong change');fields[key]=x[1][0].text or ''
  check(fields and re.fullmatch('[a-f0-9]{64}',marker or ''),'no business change or bad marker');check(('start' in fields)==('end' in fields),'unpaired times');note=''
 else:
  check(req.attrib=={'MessageDisposition':'SendAndSaveCopy'} and len(req)==1 and len(req[0])==1,'wrong response disposition');child=req[0][0];el=child.tag.split('}')[1];ref=child.find('t:ReferenceItemId',NS);check(ref is not None,'response needs exact item');
  if el in verb:verbName='REPLY';check(el=='AcceptItem' and phase=='respond' and who=='alice' and len(child)==1,'unexpected attendee response')
  else:verbName='CANCEL';check(el=='CancelCalendarItem' and [x.tag for x in child] in (['{'+T+'}ReferenceItemId'],['{'+T+'}ReferenceItemId','{'+T+'}NewBodyContent']),'plain deletion, arbitrary recipients or wrong cancellation order');txt=child.find('t:NewBodyContent',NS);note='' if txt is None else txt.text or '';check(txt is None or txt.get('BodyType')=='Text','cancel body type')
 id=ref.get('Id');e=c['cal'][who].get(id);check(e is not None and set(ref.attrib)=={'Id','ChangeKey'},'bad item identity or fields');label=next(k for k,v in c['labels'].items() if v==e['key']);obs.update(command=verbName,item=id,label=label,oldCk=ref.get('ChangeKey'),UID=e['key']);expected={'respond':('REPLY','primary'),'change':('UPDATE','primary'),'cancel':('CANCEL','primary'),'race-at-post':('UPDATE','race'),'lost-change':('UPDATE','lost'),'lost-cancel':('CANCEL','lostcancel'),'unknown-update':('UPDATE','unknown'),'other-owner':('UPDATE','other'),'ack-readfail':('UPDATE','ackprobe')};check(expected.get(phase)==(verbName,label),'unapproved outbound command during '+phase);check(ref.get('ChangeKey')=='v'+str(e['ck'][who]),'incorrect ChangeKey on normal submit')
 if phase=='race-at-post':e['ck'][who]+=1;e['where']='Server won';obs['serverRefused']=True;msg('ErrorIrresolvableConflict');return en,False
 if phase=='unknown-update':obs['droppedBeforeCommit']=True;return en,True
 if verbName=='REPLY':
  org=name(e['org']);target=c['cal'][org]['cal-'+org+'-'+e['key']];check(e is not target and addr(who) in target['guests'] and addr(who)!=e['org'],'reply alias or wrong sender');stamp=dt.datetime.now(dt.timezone.utc).isoformat();
  for obj,owner in [(e,who),(target,org)]:obj['parts'][addr(who)]='Accept';obj['ck'][owner]+=1;obj.setdefault('responseTimes',{})[addr(who)]=stamp
  send(addr(who),e['org'],'ACCEPT',target);c['sent'].append({'phase':phase,'kind':verbName,'who':who,'uid':e['key']});tag(msg(),M,'Items');return en,False
 check(e['org']==addr(who) and id=='cal-'+who+'-'+e['key'] and e['guests']==e['initialRoster'],'organizer or attendee list switched');before_ck=e['ck'][who];e['ck'][who]+=1
 if verbName=='UPDATE':
  for field,value in fields.items():
   e[field]=value;check(dt.datetime.fromisoformat(e['end'])>dt.datetime.fromisoformat(e['start']),'intermediate negative/empty duration')
  e['organizerStamp']=marker;obs.update(fields=sorted(fields),newStart=e['start'],newEnd=e['end']);check(dt.datetime.fromisoformat(e['end'])>dt.datetime.fromisoformat(e['start']),'bad persisted times')
 for target in e['guests']:
  w=name(target);cid='cal-'+w+'-'+e['key'];peer=c['cal'][w].get(cid);check(peer is not None and peer is not e and peer['key']==e['key'],'not an independent recipient copy');send(e['org'],target,verbName,e,note);peer['ck'][w]+=1
  if verbName=='UPDATE':peer.update(deepcopy(fields));check(peer['body']==e['body'] and peer['attachment']==e['attachment'],'original payload changed')
  else:peer['cancelled']=True
 c['sent'].append({'phase':phase,'kind':verbName,'who':who,'uid':e['key'],'recipients':list(e['guests']),'reason':note});response=msg();its=tag(response,M,'Items');
 if verbName=='UPDATE':it=tag(its,T,'CalendarItem');tag(it,T,'ItemId',Id=id,ChangeKey='v'+str(before_ck+1));tag(tag(response,M,'ConflictResults'),T,'Count','0')
 else:del c['cal'][who][id];c['removed'].add(id)
 return en,phase in ('lost-change','lost-cancel')

def verify_organizer(c,phases,trap):
 check(not c['faults'] and trap==0,str(c['faults']));trace=c['trace'];mail=c['mail'];sent=c['sent'];commands=[r for r in trace if r['op'] in ('CreateItem','UpdateItem','DeleteItem')];check([r['phase'] for r in commands]==['respond','change','cancel','race-at-post','lost-change','lost-cancel','unknown-update','other-owner','ack-readfail'],'duplicate or extra write');expected=[('respond',A,B,'ACCEPT')]+[(ph,B,to,kind) for ph,kind in [('change','UPDATE'),('cancel','CANCEL')] for to in [A,C,ROOM]]+[('lost-change',B,A,'UPDATE'),('lost-cancel',B,A,'CANCEL'),('other-owner',A,B,'UPDATE'),('ack-readfail',B,A,'UPDATE')];check([(m['phase'],m['from'],m['to'],m['kind']) for m in mail]==expected,'wrong/update cancel deliveries');check(len(sent)==7 and [r for r in sent if r['phase']=='cancel'][0]['reason']=='Отменено <без замены>','sent copies or cancel reason');main=c['events'][c['labels']['primary']];shadow=c['events'][c['labels']['shadow']];check(main['key']!=shadow['key'] and shadow['subject']==PRIMARY and not shadow.get('organizerStamp') and not shadow.get('cancelled') and 'cal-bob-'+shadow['key'] in c['cal']['bob'],'lookalike meeting was targeted');original=c['orig'];check(main['subject']==CHANGED and main['where']=='Зал B & онлайн' and main['body']==original['body'] and main['attachment']==original['attachment'] and main['guests']==[A,C,ROOM] and main['optional']==[C] and main['resources']==[ROOM],'original item data or roles lost');check(c['initialIDs']['bob'] in c['removed'],'organizer did not cancel original');slots=c['fbCalls'];check(slots['change']==3 and slots['slot-lost']==3,'selected slot not checked 3 times');wire=next(r for r in trace if r['phase']=='change' and r['op']=='GetUserAvailability');desired=dt.datetime.fromisoformat(wire['officeStart'])+dt.timedelta(minutes=75);check(dt.datetime.fromisoformat(main['start'])==desired and dt.datetime.fromisoformat(main['end'])-desired==dt.timedelta(minutes=35),'wrong reschedule time');
 check(phases['restrictions'].get('readOnlySeries') is True and phases['restrictions'].get('unlinkedRejected') is True,'series checks not executed')
 # A confirmed discard reopens the editable card; all three reads must resolve the same way.
 check(phases['restrictions'].get('masterDiscardGuard') is True and phases['cleared'].get('rosterDiscardGuard') is True,'missing explicit discard checks')
 series_reads=[r['seriesRead'] for r in trace if r['phase']=='restrictions' and r.get('seriesRead')]
 check(series_reads==['Occurrence','RecurringMaster']*3,'expected read-only, editable and explicitly reopened master reads: '+str(series_reads))
 check(phases['restrictions'].get('masterPreviewOnly') is True and not any(r['phase']=='restrictions' for r in commands),'master preview/clear must not write')
 blocked=[r for r in trace if r['phase']=='blocked-again' and r.get('label')=='unknown']
 check(sum(bool(r.get('versionWithheld')) for r in blocked)==1 and any(r.get('originalRead') for r in blocked),'missing version/refreshed row control not exercised')
 check(phases['blocked-again'].get('bothMutationsLocked') and phases['unchanged-retry'].get('manualOnly'),'uncertainty/retry contract missing')
 check(sum(bool(r.get('originalRead')) for r in trace if r['phase']=='unchanged-retry')>=2,'manual retry was not based on separate reads')
 for to in [A,C,ROOM]:
  w=name(to);peer=c['cal'][w][c['initialIDs'][w]];notes=[n for n in c['notes'][w] if n['uid']==main['key']];check(peer is not main and peer.get('cancelled') and peer['subject']==CHANGED and [(n['kind'],n['id']) for n in notes]==[('UPDATE',c['initialIDs'][w]),('CANCEL',c['initialIDs'][w])],'recipient did not receive update/cancel on original ID');check(notes[-1]['note']=='Отменено <без замены>','wrong reason');
 check(c['staleInjected'] and any(x.get('serverRefused') for x in commands) and any(x.get('droppedBeforeCommit') for x in commands),'missing concurrency/uncertainty controls');check(any(r.get('readbackFailed') for r in trace) and any(r.get('orgDetail') and r.get('label')=='ackprobe' for r in trace if r['phase']=='recover-ack') and any(r['op']=='GetItem' for r in trace if r['phase']=='cancel-audit'),'missing reconciliation probe');check(not [r for r in trace if r['phase']=='offline'],'offline contacted server');check(all(r.get('ok') and r.get('version')==c['expectedVersions'][k] for k,r in phases.items()) and phases['seed']['ids']==phases['manage']['ids']==phases['restart']['ids'],'client lifecycle failed');return {'deliveries':mail,'sentCopies':sent,'commands':commands,'recipientSnapshots':c['notes'],'originalItemIds':c['initialIDs'],'phases':phases,'trace':trace,'redirectTargetRequests':trap}
