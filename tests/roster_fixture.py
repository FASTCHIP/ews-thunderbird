"""Independent mailbox-level oracle for editing only the intended roster. All addresses are reserved test identities."""
from copy import deepcopy
from collections import Counter
from xml.etree import ElementTree as ET
import datetime as dt,re
from xpi_live import NS,S,M,T,tag,check
from meeting_fixture import A,B,addr,name,record
from organizer_fixture import setup_organizer,shape,before,PRIMARY
from planner_fixture import C,ROOM
D='denis@dept.invalid';H='south@dept.invalid';E='elena@dept.invalid';F='fedor@dept.invalid'
CH='SendToChangedAndSaveCopy';ALL='SendToAllAndSaveCopy';R='Required';O='Optional';G='Resource';GROUP={'RequiredAttendees':R,'OptionalAttendees':O,'Resources':G}
PHASES=('seed','roster-upgrade','replace','delivered','append','role','combined','snapshot','notify-all','time-gate','manual-gate','room-location','preview-slot-lost','bounds','roster-stale','reject','rights','roster-slot-lost','lost-roster','roster-recover','wrong-role','proof-blocked','detached','restart','offline')
MODE={'seed':ALL,'replace':CH,'append':CH,'role':ALL,'combined':ALL,'snapshot':CH,'notify-all':ALL,'lost-roster':CH,'wrong-role':CH}
WHERE={'seed':'lost','replace':'primary','append':'primary','role':'primary','combined':'primary','snapshot':'primary','notify-all':'other','lost-roster':'busy','wrong-role':'ackprobe'}
DEST={'seed':{A:R},'replace':{A:R,D:O,H:G},'append':{A:R,E:R,D:O,H:G},'role':{A:R,D:R,E:R,H:G},'combined':{D:R,E:R,F:O,H:G},'snapshot':{D:R,E:R,H:G},'notify-all':{B:R,D:O},'lost-roster':{A:R,E:O},'wrong-role':{A:R,D:O}}
NOTES={'seed':{'UPDATE':[A]},'replace':{'INVITE':[D,H],'CANCEL':[C,ROOM]},'append':{'INVITE':[E]},'role':{'UPDATE':[A,D,E,H]},'combined':{'INVITE':[F],'CANCEL':[A],'UPDATE':[D,E,H]},'snapshot':{'CANCEL':[F]},'notify-all':{'INVITE':[D],'UPDATE':[B]},'lost-roster':{'INVITE':[E]},'wrong-role':{'INVITE':[D]}}
METHODS={'seed':{},'replace':{O:'SetItemField',G:'SetItemField'},'append':{R:'AppendToItemField'},'role':{O:'DeleteItemField',R:'AppendToItemField'},'combined':{R:'SetItemField',O:'SetItemField'},'snapshot':{O:'DeleteItemField'},'notify-all':{O:'SetItemField'},'lost-roster':{O:'SetItemField'},'wrong-role':{O:'SetItemField'}}
def roles(e):return {p:G if p in e['resources'] else O if p in e['optional'] else R for p in e['guests']}
def setup_roster(c):
 setup_organizer(c);c.update(organizerWire=write,orgBefore=pre_read,orgShape=read_shape,directoryExtras={'Денис':[('Денис Лебедев',D,'SMTP','Mailbox','Аналитика')]},roomExtras=[(H,'Зал Юг')],busyExtras={D:'01000000',H:'00003000',E:'00000000',F:'00140000'},receipts=[],sentR=[],ckLedger={},orderControls={});
 for w in map(name,[D,E,F,H]):c['cal'][w]={};c['inbox'][w]={};c['notes'][w]=[]
 p=c['events'][c['labels']['primary']];stamp=(c['day']+dt.timedelta(minutes=14)).isoformat();c['originalReplyTime']=stamp
 for w in list(p['ck']):
  e=c['cal'][w]['cal-'+w+'-'+p['key']];e['parts'][A]='Accept';e.setdefault('responseTimes',{})[A]=stamp

def pre_read(c,e,who,obs):
 before(c,e,who,obs);label=obs['label'];i=c['versionsRead'][(c['phase'],e['key'],who)];
 if c['phase']=='roster-stale' and label=='stale' and i==3:e['ck'][who]+=1;e['guests'].append(E);e['parts'][E]='NoResponseReceived';obs['serverRosterChanged']=True

def read_shape(c,who,req,it,e,obs):shape(c,who,req,it,e,obs)

def write(c,req,op,who,obs):
 phase=c['phase'];check(phase in MODE and op=='UpdateItem' and who==('alice' if phase=='notify-all' else 'bob'),'unexpected command/identity: '+phase);check(req.attrib=={'MessageDisposition':'SaveOnly','ConflictResolution':'NeverOverwrite','SendMeetingInvitationsOrCancellations':MODE[phase]},'wrong recipient policy');changes=req.find('m:ItemChanges',NS);check(len(req)==1 and len(changes)==1 and len(changes[0])==2,'multi-write');ref=changes[0].find('t:ItemId',NS);id=ref.get('Id');e=c['cal'][who].get(id);check(e and e['org']==addr(who) and e['key']==c['labels'][WHERE[phase]] and id=='cal-'+who+'-'+e['key'] and ref.attrib=={'Id':id,'ChangeKey':'v'+str(e['ck'][who])},'wrong item/version/owner');beforeRoles=roles(e);dest={r:sorted(m for m,v in beforeRoles.items() if v==r) for r in (R,O,G)};fields={};methods={};marker=None;prevRNA=deepcopy(e['parts']);prevTimes=deepcopy(e.get('responseTimes',{}));oldText={k:e[k] for k in ('start','end','where','subject','body','attachment')}
 for elem in changes[0].find('t:Updates',NS):
  path=elem[0];method=elem.tag.split('}')[1];f=path.get('FieldURI');
  if path.tag=='{'+T+'}ExtendedFieldURI':
   xp=elem.find('t:CalendarItem/t:ExtendedProperty',NS);check(method=='SetItemField' and len(elem)==2 and len(elem[1])==1 and xp is not None and len(xp)==2 and xp[0].attrib==path.attrib=={'PropertySetId':'93563771-67ae-4a2d-b1ef-9930fa28c864','PropertyName':'EwsTbOrganizerChange','PropertyType':'String'} and marker is None,'invalid marker');marker=xp.findtext('t:Value','',NS);continue
  check(path.tag=='{'+T+'}FieldURI' and f,'invalid property selector');uri=f.split(':',1)[1];
  if uri in GROUP:
   role=GROUP[uri];check(f=='calendar:'+uri and role not in methods and method in ('AppendToItemField','SetItemField','DeleteItemField'),'bad collection operation');methods[role]=method;oldGroup=dest[role].copy();
   if method=='DeleteItemField':check(len(elem)==1 and oldGroup,'deleting nonexistent property');dest[role]=[]
   else:
    check(len(elem)==2 and elem[1].tag=='{'+T+'}CalendarItem' and len(elem[1])==1 and elem[1][0].tag=='{'+T+'}'+uri,'not the referenced collection');group=elem[1][0];check(len(group)>0,'empty invalid Set (use DeleteItemField)');add=[];
    for node in group:
     check(node.tag=='{'+T+'}Attendee' and len(node)==1 and node[0].tag=='{'+T+'}Mailbox' and len(node[0])==1 and node[0][0].tag=='{'+T+'}EmailAddress','forged reply, name, or direct recipient');a=node[0][0].text;check(a!=addr(who) and a not in add and name(a) in c['cal'],'invalid fixture recipient');add.append(a)
    if method=='AppendToItemField':check(oldGroup and not set(add)&set(oldGroup),'incorrect append (or duplicate)');dest[role]=sorted(oldGroup+add)
    else:dest[role]=sorted(add)
   current=[p for xs in dest.values() for p in xs];check(len(current)==len(set(current)),'transient cross-role duplication inside single update');continue
  allowed={'item:Subject':('Subject','subject'),'calendar:Start':('Start','start'),'calendar:End':('End','end'),'calendar:Location':('Location','where')};check(f in allowed and method=='SetItemField' and len(elem)==2 and len(elem[1])==1,'unapproved scalar write');local,k=allowed[f];check(elem[1][0].tag=='{'+T+'}'+local and k not in fields,'bad scalar path');fields[k]=elem[1][0].text or ''
 result={p:r for r,group in dest.items() for p in group};check(methods==METHODS[phase] and result==DEST[phase] and re.fullmatch('[a-f0-9]{64}',marker or ''),'wrong collection method/target/stamp '+repr((phase,methods,result)));expectedFields={'seed':{'where'},'combined':{'start','end','where'}}.get(phase,set());check(set(fields)==expectedFields,'changed unexpected scalar fields: '+repr(fields));old=set(beforeRoles);new=set(result);newPeople=new-old;gone=old-new;kept=old&new;mode=req.get('SendMeetingInvitationsOrCancellations');
 for k,v in fields.items():e[k]=v;check(dt.datetime.fromisoformat(e['end'])>dt.datetime.fromisoformat(e['start']),'intermediate negative duration');
 e['organizerStamp']=marker;e['guests']=dest[R]+dest[O]+dest[G];e['optional']=dest[O];e['resources']=dest[G];e['parts']={a:prevRNA.get(a,'NoResponseReceived') for a in new};e['responseTimes']={a:t for a,t in prevTimes.items() if a in new};e['ck'][who]+=1
 def notify(a,kind):
  w=name(a);cid='cal-'+w+'-'+e['key'];oldPeer=c['cal'][w].get(cid);note={'phase':phase,'kind':kind,'to':a,'from':e['org'],'uid':e['key'],'id':cid,'subject':e['subject'],'start':e['start'],'end':e['end'],'role':result.get(a),'previousRole':beforeRoles.get(a)};c['notes'][w].append(deepcopy(note));c['receipts'].append(deepcopy(note));record(c,e['org'],kind,cid,a,e['subject']);
  if kind=='CANCEL':check(oldPeer and oldPeer is not e and not oldPeer.get('cancelled'),'duplicate removal or shared copy');oldPeer['cancelled']=True;oldPeer['ck'][w]+=1;return
  check((kind=='INVITE')==(oldPeer is None or bool(oldPeer.get('cancelled'))) and oldPeer is not e,'wrong notification kind or shared object');ck=1+int(oldPeer['ck'][w] if oldPeer else 0);peer=deepcopy(e);peer['ck'][w]=ck;peer['cancelled']=False;c['cal'][w][cid]=peer;ii='req-'+w+'-'+e['key']+'-'+str(e['ck'][who]);c['inbox'][w][ii]={'id':ii,'internet':'<'+ii+'@fixture.invalid>','event':deepcopy(peer)}
 for a in sorted(newPeople):notify(a,'INVITE')
 for a in sorted(gone):notify(a,'CANCEL')
 if mode==ALL:
  for a in sorted(kept):notify(a,'UPDATE')
 if phase=='replace': # D answers the invite as Optional; a later role change must keep this reply
  stamp=(c['day']+dt.timedelta(minutes=26)).isoformat();c['roleReplyTime']=stamp;c['roleReplyBefore']=(e['parts'].get(D),e.get('responseTimes',{}).get(D));conf=c['cal'][name(D)]['cal-'+name(D)+'-'+e['key']]
  for obj in (e,conf):obj['parts'][D]='Tentative';obj.setdefault('responseTimes',{})[D]=stamp
 if phase=='wrong-role':e['optional'].remove(D);obs['wrongStoredRole']=True # same addresses and marker, deliberately wrong role on readback
 c['sentR'].append({'phase':phase,'id':id,'uid':e['key'],'mode':mode,'owner':addr(who),'old':beforeRoles,'new':result,'fields':sorted(fields),'methods':methods,'marker':marker,'readbackRoles':roles(e),'unchangedReplyBefore':prevRNA.get(A),'unchangedReplyAfter':e['parts'].get(A),'unchangedReplyTime':e['responseTimes'].get(A),'partsAfter':dict(e['parts']),'timesAfter':dict(e.get('responseTimes',{}))});obs.update(command='UpdateItem',label=WHERE[phase],mode=mode,id=id,oldCk=ref.get('ChangeKey'),postFields=sorted(fields),roles=result);check(e['body']==oldText['body'] and e['attachment']==oldText['attachment'],'modified unrelated content');en=ET.Element('{'+S+'}Envelope');rg=tag(tag(tag(en,S,'Body'),M,'UpdateItemResponse'),M,'ResponseMessages');resp=tag(rg,M,'UpdateItemResponseMessage',ResponseClass='Success');tag(resp,M,'ResponseCode','NoError');it=tag(tag(resp,M,'Items'),T,'CalendarItem');tag(it,T,'ItemId',Id=id,ChangeKey='v'+str(e['ck'][who]));tag(tag(resp,M,'ConflictResults'),T,'Count','0');return en,phase in ('seed','lost-roster')

def verify_roster(c,phases,trap):
 tr=c['trace'];check(not c['faults'] and trap==0,str(c['faults']));commands=[x for x in tr if x['op'] in ('UpdateItem','DeleteItem','CreateItem','SendItem')];check([x['phase'] for x in commands]==list(MODE) and len(c['sentR'])==len(MODE),'duplicate write or sent copy');expected=Counter((k,v,to) for k,cmd in NOTES.items() for v,ls in cmd.items() for to in ls);seen=Counter((n['phase'],n['kind'],n['to']) for n in c['receipts']);check(seen==expected and all(x==1 for x in seen.values()),'incorrect recipient or duplicate delivery: '+repr(seen-expected));check(all(n['from']==(A if n['phase']=='notify-all' else B) and n['uid']==c['labels'][WHERE[n['phase']]] for n in c['receipts']),'delivery changed identity or meeting');check(all(r['mode']==MODE[r['phase']] and (r['unchangedReplyAfter']=='Accept' and r['unchangedReplyTime']==c['originalReplyTime'] if r['phase'] in ('replace','append','role') else True) for r in c['sentR']),'existing RSVP, timestamp or scope lost');rr={r['phase']:r for r in c['sentR']};check(all(rr[k]['partsAfter'].get(D)=='Tentative' and rr[k]['timesAfter'].get(D)==c['roleReplyTime'] for k in ('append','role','combined')),'role or roster change dropped the reply of a retained attendee');check(rr['role']['partsAfter'].get(A)=='Accept' and rr['role']['timesAfter'].get(A)==c['originalReplyTime'],'role change reset an unchanged participant reply');primary=c['events'][c['labels']['primary']];shadow=c['events'][c['labels']['shadow']];check(primary['org']==B and primary['subject']==shadow['subject']==PRIMARY and not shadow.get('organizerStamp') and roles(shadow)=={A:R} and roles(primary)==DEST['snapshot'] and primary['body']==c['orig']['body'] and primary['attachment']==c['orig']['attachment'],'wrong item / role / attachment');fb=[r for r in tr if r['op']=='GetUserAvailability'];combined=[r for r in fb if r['phase']=='combined'];check(len(combined)==3 and all(set(map(tuple,r['people']))=={(B,'Organizer'),(E,R),(D,R),(F,O),(H,G)} for r in combined),'availability did not use intended roster');start=dt.datetime.fromisoformat(combined[0]['officeStart'])+dt.timedelta(minutes=75);check(dt.datetime.fromisoformat(primary['start'])==start and dt.datetime.fromisoformat(primary['end'])-start==dt.timedelta(minutes=35),'wrong planned interval');check(c['fbCalls']['time-gate']==1 and c['fbCalls']['manual-gate']==1 and c['fbCalls']['roster-slot-lost']==3 and c['fbCalls']['preview-slot-lost']==2,'guard/recheck paths missing');check(any(r.get('serverRosterChanged') for r in tr),'no stale-roster test');check(not [r for r in tr if r['phase']=='offline'],'offline contacted network');check(tuple(phases)==PHASES and all(r['ok'] and r['version']==c['expectedVersions'][k] for k,r in phases.items()) and phases['seed']['ids']==phases['roster-upgrade']['ids']==phases['restart']['ids'],'client run or upgrade failed');check(all(r['who']=='bob' for r in tr if r['op'] in ('ResolveNames','GetRooms','GetRoomLists')),'lookup from wrong identity');check(phases['seed']['oldVersion']==c['rosterPrevious'] and phases['roster-upgrade']['oldGuardReconciled'] and phases['proof-blocked']['notVerified'],'readback semantics failed');return {'deliveries':c['receipts'],'sentCopies':c['sentR'],'commands':commands,'phases':phases,'trace':tr,'redirectTargetRequests':trap}
