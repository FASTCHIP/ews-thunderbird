"""Isolated directory and availability oracle. Separate from client code; all addresses reserved .invalid."""
import datetime as dt, os, re
from xml.etree import ElementTree as ET
from xpi_live import S, M, T, NS, tag, check
from meeting_fixture import A, B
C='carol@dept.invalid'; ROOM='room@dept.invalid'; LIST='rooms@dept.invalid'

def address(parent,element,email,title,route='SMTP',typ='Mailbox'):
 e=tag(parent,T,element);tag(e,T,'Name',title);tag(e,T,'EmailAddress',email);tag(e,T,'RoutingType',route);tag(e,T,'MailboxType',typ);return e

def extension(ctx,env,req,op,who,obs):
 phase=ctx['phase'];obs['plannedRead']=True;check(env.find('s:Header/t:RequestServerVersion',NS).get('Version')=='Exchange2010_SP2','schema version');check(env.find('s:Header/t:TimeZoneContext/t:TimeZoneDefinition',NS).get('Id')=='UTC','UTC context');check(req.tag=='{'+M+'}'+('GetUserAvailabilityRequest' if op=='GetUserAvailability' else op),'request root');en=ET.Element('{'+S+'}Envelope');resp=tag(tag(en,S,'Body'),M,op+'Response');
 if op=='ResolveNames':
  scope=req.get('SearchScope');term=req.findtext('m:UnresolvedEntry','',NS)
  check(req.attrib=={'SearchScope':scope,'ReturnFullContactData':'true'} and len(req)==1 and scope in ('Contacts','ActiveDirectory'),'directory scope')
  check(scope=='ActiveDirectory' or (phase=='directory' and term=='Петров' and who in ('alice','bob')),'unexpected access to personal contacts')
  check(2<=len(term)<=128,'query size');obs.update(query=term,scope=scope);fields=[];warn=False;full=True
  if term=='Алиса':fields=[('Алиса Иванова',A,'SMTP','Mailbox','Инженерный отдел'),('Алиса Смирнова','alina@dept.invalid','SMTP','Mailbox','Кадры'),('Дубликат',A.upper(),'SMTP','Mailbox',''),('Только EX','/o=Test/cn=internal','EX','Mailbox','')];warn=True
  elif term in ctx.get('directoryExtras',{}):fields=ctx['directoryExtras'][term]
  elif term=='Каролина':fields=[('Каролина Петрова','/o=F/cn=Carol','EX','Mailbox','Проекты')]
  elif scope=='Contacts':fields=[('Личный — '+who,'mine-'+who+'@dept.invalid','SMTP','Contact','')]
  elif term=='Петров':fields=[('Петрова — '+who,'gold-'+who+'@dept.invalid','SMTP','Mailbox','Администрация')]
  elif term=='Много':fields=[('Пользователь '+str(i),'u'+str(i)+'@dept.invalid','SMTP','Mailbox','') for i in range(45)];warn=True;full=False
  elif term=='Никаких':fields=[]
  elif term=='Отказ':fields=[]
  else:raise ValueError('unexpected fixture directory search '+repr(term))
  code=('ErrorAccessDenied' if term=='Отказ' else 'ErrorNameResolutionNoResults') if not fields else ('ErrorNameResolutionMultipleResults' if warn else 'NoError');msg=tag(tag(resp,M,'ResponseMessages'),M,'ResolveNamesResponseMessage',ResponseClass=('Error' if not fields else 'Warning' if warn else 'Success'));tag(msg,M,'ResponseCode',code)
  if fields:
   res=tag(msg,M,'ResolutionSet',TotalItemsInView=str(len(fields)),IncludesLastItemInRange=str(full).lower());
   for title,email,route,typ,dept in fields:
    r=tag(res,T,'Resolution');address(r,'Mailbox',email,title,route,typ);card=tag(r,T,'Contact');tag(card,T,'DisplayName',title);tag(card,T,'GivenName',title.split()[0]);tag(card,T,'Surname',title.split()[-1]);tag(card,T,'JobTitle','Сотрудник');tag(card,T,'Department',dept)
    if term=='Каролина':tag(tag(card,T,'EmailAddresses'),T,'Entry','SMTP:'+C,Key='EmailAddress1')
 elif op in ['GetRooms','GetRoomLists']:
  resp.set('ResponseClass','Success');tag(resp,M,'ResponseCode','NoError');ls=tag(resp,M,'RoomLists' if op=='GetRoomLists' else 'Rooms');
  if op=='GetRoomLists':check(len(req)==0,'unexpected list fields');address(ls,'Address',LIST,'Главный офис','SMTP','PublicDL')
  else:check(req.findtext('m:RoomList/t:EmailAddress','',NS)==LIST,'wrong room list');address(tag(ls,T,'Room'),'Id',ROOM,'Зал Север');
  if op=='GetRooms':
   for email,title in ctx.get('roomExtras',[]):address(tag(ls,T,'Room'),'Id',email,title)
 else:
  check([n.tag for n in req]==['{'+M+'}MailboxDataArray','{'+T+'}FreeBusyViewOptions'],'no detailed or suggested data requested');opt=req[1];check(opt.findtext('t:RequestedView','',NS)=='MergedOnly' and opt.findtext('t:MergedFreeBusyIntervalInMinutes','',NS)=='15','free/busy properties');start=opt.findtext('t:TimeWindow/t:StartTime','',NS);end=opt.findtext('t:TimeWindow/t:EndTime','',NS);check(re.fullmatch(r'\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}',start) and re.fullmatch(r'\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}',end),'UTC context requires unscoped times');n=int((dt.datetime.fromisoformat(end)-dt.datetime.fromisoformat(start)).total_seconds()//900);check(n in (96,192) and start.endswith('T00:00:00') and end.endswith('T00:00:00'),'compatibility: request full UTC day(s), not office hours');night=phase=='midnight';step_offset=1 if phase=='day-step' and ctx.get('fbCalls',{}).get(phase,0) in (0,3) else 0;anchor=dt.datetime.combine((ctx['day']+dt.timedelta(days=2+step_offset)).date(),dt.time(0,15) if night else dt.time(9)).astimezone(dt.timezone.utc);w0=dt.datetime.fromisoformat(start).replace(tzinfo=dt.timezone.utc);idx=int((anchor-w0).total_seconds()//900);check(0<=idx<=n-8,'requested UTC days do not cover fixture office hours');players=[(x.findtext('t:Email/t:Address','',NS),x.findtext('t:AttendeeType','',NS)) for x in req[0]];check(players[0]==(who+'@dept.invalid','Organizer') and all(x.findtext('t:ExcludeConflicts','',NS)=='false' for x in req[0]),'organizer/attendee map');obs.update(people=players,wireWindow=[start,end],officeStart=anchor.isoformat(),wireSlots=n,only='MergedOnly');counter=ctx.setdefault('fbCalls',{});counter[phase]=counter.get(phase,0)+1
  if phase=='planner':check(players==[(B,'Organizer'),(A,'Required'),(C,'Optional'),(ROOM,'Room')],'planner roster mismatch')
  if phase=='room-busy':check(players==[(B,'Organizer'),(A,'Required'),(ROOM,'Room')],'room-busy roster mismatch')
  if phase=='midnight':check(players==[(B,'Organizer'),(A,'Required'),(C,'Optional')],'midnight roster mismatch')
  matrix={B:'00000000',A:'01000000',C:'00000000'} if phase=='midnight' else {B:'20000000',A:'01000000',C:'00140000',ROOM:'00003000'};
  if phase=='room-busy':matrix={B:'20000000',A:'01000000',ROOM:'00000000'}
  matrix.update(ctx.get('busyExtras',{}));group=tag(resp,M,'FreeBusyResponseArray');
  for i,(email,role) in enumerate(players):
   if phase=='broken' and i==len(players)-1:continue
   row=tag(group,M,'FreeBusyResponse');neg=os.environ.get('EWS_FIX_NEG');gate=phase=='midnight' and role=='Required' and counter[phase]>=2;error=email=='sealed@dept.invalid' or (phase=='midnight' and role=='Required' and neg=='midnight-unavailable-first') or (gate and neg!='midnight-recheck-free');m=tag(row,M,'ResponseMessage',ResponseClass='Error' if error else 'Success');tag(m,M,'ResponseCode','ErrorNoFreeBusyAccess' if error else 'NoError');view=tag(row,M,'FreeBusyView');tag(view,T,'FreeBusyViewType','None' if error else 'MergedOnly');
   if not error:
    slots=matrix.get(email,'00000000')
    if phase=='room-busy' and role=='Room' and counter[phase]>=2 and os.environ.get('EWS_FIX_NEG')!='room-recheck-free':slots='00000300'
    if gate and neg=='midnight-recheck-free':slots='00000000'
    if email=='short@dept.invalid':slots='00'
    if ((phase in ('recheck','preview-slot-lost') and counter[phase]>=2) or (phase in ('lastcheck','slot-lost','roster-slot-lost') and counter[phase]>=3)) and role=='Required':slots='22222222'
    tag(view,T,'MergedFreeBusy',slots if email=='short@dept.invalid' else '2'*idx+slots+'2'*(n-idx-len(slots)))
 return en

def verify_planner(ctx,phases,trap):
 check(not ctx['faults'] and trap==0,str(ctx['faults']));trace=ctx['trace'];mail=ctx['mail'];writes=[r for r in trace if r['op']=='CreateItem'];expected=[('seed',A),('planner',A),('planner',C),('planner',ROOM)];check([(m['phase'],m['to']) for m in mail]==expected and all(m['from']==B and m['kind']=='REQUEST' for m in mail),'unexpected send, delivery or principal');check([r['phase'] for r in writes]==['seed','planner'],'non-explicit side effects');planned=writes[-1];check(planned['resources']==[ROOM],'room not asked to attend');wire=next(r for r in trace if r.get('phase')=='planner' and r['op']=='GetUserAvailability');utc=dt.datetime.fromisoformat(wire['officeStart']);st=dt.datetime.fromisoformat(planned['start']);end=dt.datetime.fromisoformat(planned['end']);check(st==utc+dt.timedelta(minutes=75) and end-st==dt.timedelta(minutes=35),'wrong selected interval or duration');check(any(r['event']['subject']=='Планирование с комнатой' for r in ctx['inbox']['room'].values()),'resource never received invite');check(ctx['fbCalls']['planner']==3 and ctx['fbCalls']['recheck']==2 and ctx['fbCalls']['lastcheck']==3,'did not recheck selected slot');check(ctx['fbCalls'].get('room-busy')==2,'room conflict at recheck was not requested exactly twice');check(ctx['fbCalls'].get('stale-duration')==1,'unexpected availability call after an unchecked duration edit')
 night=[r for r in trace if r.get('phase')=='midnight' and r['op']=='GetUserAvailability'];check(len(night)==2,'midnight window was not checked then rechecked at the gate');check(night[0]['wireSlots']==96 and night[0]['wireWindow']==[(ctx['day']+dt.timedelta(days=1)).strftime('%Y-%m-%dT00:00:00'),(ctx['day']+dt.timedelta(days=2)).strftime('%Y-%m-%dT00:00:00')],'local window after the UTC day boundary did not request exactly the full UTC day(s): '+repr(night[0]['wireWindow']));check(not [r for r in writes if r['phase']=='midnight'],'write after an unavailable free/busy answer');check(all(r.get('ok') and r.get('version')==ctx['expectedVersions'][k] for k,r in phases.items()),'client phase');check(phases['seed']['ids']==phases['directory']['ids']==phases['restart']['ids'],'lost mailbox binding');check(not [r for r in trace if r.get('phase') in ('reject','offline') and r.get('plannedRead')],'forbidden lookups');check(sorted((r['who'],r['query']) for r in trace if r['phase']=='native' and r['op']=='ResolveNames')==[('alice','Петров'),('bob','Петров'),('bob','Петров')],'native address book leaked search to all identities')
 if 'day-step' in phases:
  check(phases['day-step'].get('dayStepReset') is True and ctx['fbCalls'].get('day-step')==5 and len([t for t in trace if t['phase']=='day-step' and t['op']=='GetUserAvailability'])==5,'day-step recheck count')
 check(phases['directory'].get('personalSourceIsolated') is True,'contacts UI not checked')
 check([(r['who'],r['scope']) for r in trace if r.get('phase')=='directory' and r['op']=='ResolveNames' and r.get('query')=='Петров']==[('bob','ActiveDirectory'),('bob','Contacts'),('alice','Contacts'),('alice','ActiveDirectory')],'unexpected recipient search sequence')
 check([(r['who'],r['query']) for r in trace if r['phase']=='native' and r['op']=='ResolveNames']==[('bob','Петров'),('alice','Петров'),('bob','Петров')],'native directory request outside the selected mailbox or after a book switch')
 check(phases['native'].get('switchKeepsQuery') is True,'switching the selected book with a live query was not verified');return {'deliveries':mail,'writes':writes,'phases':phases,'trace':trace,'redirectTargetRequests':trap}
