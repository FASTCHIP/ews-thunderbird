"""Isolated real Thunderbird / HTTPS EWS fixture. Not a real Exchange deployment.
Win: --installer path --scratch dir; Linux: --app-copy /usr/lib64/thunderbird --scratch dir
Never writes to the original installation or normal profile. Uses test-only private CA.
"""
import argparse,base64,datetime as dt,hashlib,hmac,ipaddress,json,os,secrets,shutil,ssl,subprocess,tempfile,threading,sys,time
from pathlib import Path
from http.server import BaseHTTPRequestHandler,ThreadingHTTPServer
from xml.etree import ElementTree as ET
from cryptography import x509
from cryptography.hazmat.primitives import hashes,serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from cryptography.x509.oid import NameOID,ExtendedKeyUsageOID
ROOT=Path(__file__).resolve().parents[1];sys.path.insert(0,str(ROOT/'tests'));from release_registry import BaselineError,check_all,entries,entry_flag,has_variant,require,successors,supports,validate_upgrade,verify as verify_baseline; S='http://schemas.xmlsoap.org/soap/envelope/';M='http://schemas.microsoft.com/exchange/services/2006/messages';T='http://schemas.microsoft.com/exchange/services/2006/types'; NS={'s':S,'t':T,'m':M}
for prefix,url in NS.items(): ET.register_namespace(prefix,url)
UTC=dt.timezone.utc
from stand_root import check_root as _stand_check, expired_stands as _stand_expired, pending_cleanup_note as _stand_note, remove_stand as _stand_remove, sanitize_stand as _stand_sanitize, write_marker as _stand_mark

# SyncFolderItems reads changes, not writes. All operations outside this list are rejected.
READ_OPS=('GetFolder','FindItem','GetItem','SyncFolderItems')

def check(x,msg):
 if not x:raise ValueError(msg)

def certpair(tmp,tag):
 now=dt.datetime.now(UTC);key=rsa.generate_private_key(public_exponent=65537,key_size=2048);sk=rsa.generate_private_key(public_exponent=65537,key_size=2048)
 def build(common,pub,issuer,ca,sign):
  b=x509.CertificateBuilder().subject_name(x509.Name([x509.NameAttribute(NameOID.COMMON_NAME,common)])).issuer_name(issuer).public_key(pub).serial_number(x509.random_serial_number()).not_valid_before(now-dt.timedelta(days=1)).not_valid_after(now+dt.timedelta(days=3)).add_extension(x509.BasicConstraints(ca=ca,path_length=0 if ca else None),True).add_extension(x509.KeyUsage(digital_signature=True,content_commitment=False,key_encipherment=not ca,data_encipherment=False,key_agreement=False,key_cert_sign=ca,crl_sign=ca,encipher_only=False,decipher_only=False),True)
  if not ca:b=b.add_extension(x509.SubjectAlternativeName([x509.IPAddress(ipaddress.ip_address('127.0.0.1'))]),False).add_extension(x509.ExtendedKeyUsage([ExtendedKeyUsageOID.SERVER_AUTH]),False)
  return b.sign(sign,hashes.SHA256())
 n=x509.Name([x509.NameAttribute(NameOID.COMMON_NAME,'EWS disposable '+tag)]);root=build('EWS disposable '+tag,key.public_key(),n,True,key);leaf=build('Loopback test only',sk.public_key(),n,False,key);cp=tmp/(tag+'.pem');kp=tmp/(tag+'.key');cp.write_bytes(leaf.public_bytes(serialization.Encoding.PEM));kp.write_bytes(sk.private_bytes(serialization.Encoding.PEM,serialization.PrivateFormat.PKCS8,serialization.NoEncryption()));return base64.b64encode(root.public_bytes(serialization.Encoding.DER)).decode(),cp,kp

def tag(parent,ns,k,txt=None,**attrs):
 e=ET.SubElement(parent,'{'+ns+'}'+k,attrs)
 if txt is not None:e.text=txt
 return e
class Handler(BaseHTTPRequestHandler):
 def log_message(self,*a):pass
 def answer(self,status,body=b'',**headers):
  self.send_response(status);self.send_header('Content-Length',str(len(body)));self.send_header('Connection','close');
  for k,v in headers.items():self.send_header(k,v)
  self.end_headers();
  if body:self.wfile.write(body)
 def do_POST(self):
  ctx=self.server.fixture;phase=ctx['phase'];obs={'phase':phase,'op':'','who':None};ctx['trace'].append(obs)
  try:
   check(self.path=='/EWS/Exchange.asmx','unexpected path');size=int(self.headers.get('Content-Length','0'));check(0<size<100000,'unexpected request size');root=ET.fromstring(self.rfile.read(size));check(root.tag=='{'+S+'}Envelope','envelope');check(root.find('s:Header/t:RequestServerVersion',NS).get('Version')=='Exchange2010_SP2','header schema');check(root.find('s:Header/t:TimeZoneContext/t:TimeZoneDefinition',NS).get('Id')=='UTC','timezone');body=root.find('s:Body',NS);req=list(body)[0];op=req.tag.split('}')[1];obs['op']=op;check(op in READ_OPS,'unexpected write operation');check(self.headers.get('SOAPAction')=='"'+M+'/'+op+'"','SOAPAction')
   who=next((k for k,v in ctx['passwords'].items() if hmac.compare_digest(self.headers.get('Authorization',''),'Basic '+base64.b64encode((k+'@dept.invalid:'+v).encode()).decode())),None);obs['who']=who
   if not who or phase=='denied':return self.answer(401,**{'WWW-Authenticate':'Basic realm="fixture"'})
   if phase=='redirect':return self.answer(307,Location=ctx['trapurl'])
   e=ET.Element('{'+S+'}Envelope');rsp=tag(tag(e,S,'Body'),M,op+'Response');msgs=tag(rsp,M,'ResponseMessages')
   def msg(code='NoError'):
    m=tag(msgs,M,op+'ResponseMessage',ResponseClass='Success' if code=='NoError' else 'Error');tag(m,M,'ResponseCode',code);return m
   updated=phase not in ('seed','ui','site','live');floor=ctx['day'];iso=lambda x:x.isoformat(timespec='seconds').replace('+00:00','Z');eventtime=floor+dt.timedelta(days=1,hours=9+(1 if updated else 0));
   rows={'a-one':('Смена A — перенесена' if updated else 'Смена A & 1',eventtime,eventtime+dt.timedelta(hours=1),'Single','a2' if updated else 'a1'),'a-day':('Весь день',floor+dt.timedelta(days=1,hours=-3),floor+dt.timedelta(days=2,hours=-3),'Single','day1')}
   if not updated:rows['a-occ']=('Повтор',floor+dt.timedelta(days=5,hours=17),floor+dt.timedelta(days=5,hours=18),'Occurrence','occ1');
   if who=='bob':rows={'b-one':('Только B',eventtime,eventtime+dt.timedelta(minutes=30),'Exception','b1')}
   if phase=='partial' and who=='alice':rows['a-one']=('НЕ ДОЛЖНО ПОПАСТЬ В КЭШ',eventtime,eventtime+dt.timedelta(hours=1),'Single','bad3');rows['a-fail']=('Неполный',eventtime,eventtime+dt.timedelta(hours=1),'Single','bad1')
   if op=='GetFolder':
    email=req.find('m:FolderIds/t:DistinguishedFolderId/t:Mailbox/t:EmailAddress',NS);check(email is not None and email.text==who+'@dept.invalid','mailbox/auth mismatch');fd=tag(tag(msg(),M,'Folders'),T,'CalendarFolder');tag(fd,T,'FolderId',Id='folder-'+who,ChangeKey='f1')
   elif op=='FindItem':
    check(req.find('m:ParentFolderIds/t:FolderId',NS).get('Id')=='folder-'+who,'folder mismatch');cv=req.find('m:CalendarView',NS);a=dt.datetime.fromisoformat(cv.get('StartDate'));b=dt.datetime.fromisoformat(cv.get('EndDate'));check(a<b and int(cv.get('MaxEntriesReturned'))>0,'calendar view bounds');sel=[(k,v) for k,v in rows.items() if v[1]<b and v[2]>a];split=(b-a)>dt.timedelta(days=205);rf=tag(msg(),M,'RootFolder',IncludesLastItemInRange='false' if split else 'true',TotalItemsInView=str(len(sel)));its=tag(rf,T,'Items');obs['split']=split
    for k,v in (sel[:1] if split else sel):tag(tag(its,T,'CalendarItem'),T,'ItemId',Id=k,ChangeKey=v[4]);
    if phase=='empty-bob' and who=='bob':rf.remove(its);rf.set('TotalItemsInView','0');rf.set('IncludesLastItemInRange','true')
   elif op=='SyncFolderItems':
    check(req.find('m:SyncFolderId/t:FolderId',NS).get('Id')=='folder-'+who,'folder mismatch')
    # This fixture models window reads, not sync state. Let the client fall back to FindItem/GetItem.
    msg('ErrorInvalidOperation')
   else:
    ids=[v.get('Id') for v in req.findall('m:ItemIds/t:ItemId',NS)];obs['ids']=ids;check(ids and len(ids)<=40 and set(ids)<=set(rows),'foreign or unknown item ID');
    for id in ids:
     if id=='a-fail':msg('ErrorItemNotFound');continue
     title,a,b,typ,ck=rows[id];it=tag(tag(msg(),M,'Items'),T,'CalendarItem');tag(it,T,'ItemId',Id=id,ChangeKey=ck);tag(it,T,'Subject',title);tag(it,T,'Sensitivity','Private');tag(it,T,'Body','Текст <без HTML>',BodyType='Text');tag(it,T,'Start',iso(a));tag(it,T,'End',iso(b));tag(it,T,'IsAllDayEvent','true' if id=='a-day' else 'false');tag(it,T,'LegacyFreeBusyStatus','Busy');tag(it,T,'Location','Комната 1');tag(it,T,'CalendarItemType',typ);tag(it,T,'StartTimeZone',Id='Russian Standard Time' if id=='a-day' else 'UTC');tag(it,T,'EndTimeZone',Id='Russian Standard Time' if id=='a-day' else 'UTC');tag(it,T,'IsCancelled','false')
     if id in ('a-one','b-one'):
      org=tag(tag(it,T,'Organizer'),T,'Mailbox');tag(org,T,'Name','Организатор');tag(org,T,'EmailAddress','organizer@dept.invalid');tag(org,T,'RoutingType','SMTP');at=tag(tag(it,T,'RequiredAttendees'),T,'Attendee');mb=tag(at,T,'Mailbox');tag(mb,T,'Name','Участник');tag(mb,T,'EmailAddress',who+'@dept.invalid');tag(at,T,'ResponseType','Accept')
   self.answer(200,ET.tostring(e,encoding='utf-8'),**{'Content-Type':'text/xml; charset=utf-8'})
  except Exception as err:obs['fixtureError']=str(err);self.answer(500)
class Trap(BaseHTTPRequestHandler):
 def log_message(self,*a):pass
 def do_POST(self):self.server.hits+=1;self.send_error(404)
 do_GET=do_POST

def main():
 p=argparse.ArgumentParser(description=__doc__);g=p.add_mutually_exclusive_group(required=False);p.add_argument('--check-baselines',action='store_true',help='Verify tests/baselines.json archives and exit; no Thunderbird needed');g.add_argument('--installer',type=Path);g.add_argument('--app-copy',type=Path);p.add_argument('--expect-tb',default='140.15.0');p.add_argument('--seed-installer',type=Path,help='For migration: official ESR 140 installer for seed only. Rest runs in the target application.');p.add_argument('--previous-release',choices=[t for t,entry in sorted(entries().items()) if '-' not in t and 'roster' in entry['capabilities'] and any(n in entries() and '-' not in n for n in entry['successors'])],help='Roster suite: exercise immediate predecessor instead of historical 0.5.0');p.add_argument('--sevenzip',type=Path,default=Path('C:/Program Files/7-Zip/7z.exe'));p.add_argument('--scratch',type=Path);p.add_argument('--result',type=Path);p.add_argument('--keep-stand',action='store_true',help='Explicitly keep only diagnostics of the disposable stand for diagnosis (no keys, profiles or mail)');p.add_argument('--release',default=json.loads((ROOT/'xpi/manifest.json').read_text(encoding='utf8'))['version'],choices=sorted(t for t in entries() if '-' not in t));p.add_argument('--roster',action='store_true');p.add_argument('--organizer',action='store_true');p.add_argument('--meetings',action='store_true');p.add_argument('--new-form-phases',action='store_true',help='Meetings suite: also run the all-day-create and day-step form phases');p.add_argument('--planner',action='store_true');p.add_argument('--beta-readonly',action='store_true');p.add_argument('--preset',action='store_true');args=p.parse_args();
 if args.check_baselines:
  _report=check_all(expect_tb=args.expect_tb);print(json.dumps(_report,ensure_ascii=False));sys.exit(0 if _report['ok'] else 1)
 check(bool(args.installer or args.app_copy),'--installer or --app-copy is required for a Thunderbird run');check(bool(args.scratch),'--scratch is required for a Thunderbird run');workflow=args.meetings or args.planner or args.organizer or args.roster;check(not args.beta_readonly or args.planner and int(args.expect_tb.split('.')[0])>=163,'--beta-readonly requires --planner and Thunderbird 163+');check(sum(bool(x) for x in (args.meetings,args.planner,args.organizer,args.roster,args.preset))<=1,'select one test workflow');check(not args.new_form_phases or args.meetings or args.planner,'--new-form-phases requires --meetings or --planner');[require(args.release,w) for w,f in (('meetings',args.meetings),('planner',args.planner),('organizer',args.organizer),('roster',args.roster)) if f];check(not args.previous_release or args.roster and args.release in successors(args.previous_release),'immediate upgrade only to the published successor');split_upgrade=args.roster and args.previous_release=='0.6.3';same_branch_upgrade=split_upgrade and args.expect_tb=='158.0' or args.roster and args.previous_release=='0.6.4' and args.expect_tb=='158.0';needseed=args.expect_tb!='140.15.0' and (workflow or args.preset) and not same_branch_upgrade;check(bool(args.seed_installer)==bool(needseed),'a cross-branch migration requires the verified ESR 140 seed installer; a clean reader does not');check(args.expect_tb!='158.0' or supports(args.release,158),'original 0.6.0 XPI cannot be activated on 158');args.scratch.mkdir(parents=True,exist_ok=True);tmp=Path(tempfile.mkdtemp(prefix='xpi-e2e-',dir=args.scratch)).resolve();print('Scratch:',tmp,flush=True)
 stand_session='run-%d-%d'%(os.getpid(),int(time.time()));_stand_mark(tmp,stand_session,dt.datetime.now(UTC).isoformat(timespec='seconds'));check(_stand_check(tmp,require_app=False)==[],'stand root rejected: '+'; '.join(_stand_check(tmp,require_app=False)))
 for stale in _stand_expired(args.scratch,ttl_hours=24)[:5]:print('Stale stand older than 24h:',stale['root'],stale['age_hours'],flush=True)
 def image(d,expected,installer=None,src=None):
  import configparser
  if installer:
   check(expected=='140.15.0' and hashlib.sha512(installer.read_bytes()).hexdigest()=='1f5bfeef945a6a7221dc81d2dc3c02d20608030bc0c4ae1d7b657b63e2b4f4e8ca72982f34643c3389c39431fc35895c5d34e7a729f9d4bb81d8f80603c61ad6','unexpected installer');subprocess.run([str(args.sevenzip),'x','-y','-o'+str(d),str(installer.resolve()),'core/*'],stdout=subprocess.DEVNULL,check=True);app=d/'core'
  else:app=d;shutil.copytree(src.resolve(),app,symlinks=False)
  ini=configparser.ConfigParser(interpolation=None);ini.read(app/'application.ini',encoding='utf8');check(ini['App']['Name']=='Thunderbird' and ini['App']['Version']==expected,'test image does not match expected version');exe=app/('thunderbird.exe' if os.name=='nt' else 'thunderbird');check(exe.exists() and not (app/'live-test.cfg').exists(),'invalid disposable application');from disposable_tb_app import qa_config
  cfg=ROOT/('tests/meetings_live.cfg' if workflow else 'tests/xpi_live.cfg');qa_config(tmp,app,(ROOT/'tests/live_watchdog.cfg').read_text(encoding='utf8')+'\n'+cfg.read_text(encoding='utf8'));policy=app/'distribution/policies.json';policy.parent.mkdir(exist_ok=True,parents=True);policyData=json.loads(policy.read_text(encoding='utf8')) if policy.exists() else {'policies':{}};policyData.setdefault('policies',{})['DisableAppUpdate']=True;policy.write_text(json.dumps(policyData),encoding='utf8');return app,exe,ini['App']['BuildID']
 app,exe,build=image(tmp/'app',args.expect_tb,args.installer,args.app_copy);seedApp,seedExe,seedBuild=image(tmp/'seed-app','140.15.0',args.seed_installer) if args.seed_installer else (app,exe,build);targetName='tb158' if args.expect_tb=='158.0' else 'esr140'
 pf=tmp/'profile';pf.mkdir(); tmpenv={k:str(tmp/('env-'+k.lower())) for k in ('APPDATA','LOCALAPPDATA','HOME','XDG_CONFIG_HOME','XDG_CACHE_HOME')};
 for folder in tmpenv.values():Path(folder).mkdir()
 ca,cert,key=certpair(tmp,'good');_,badcert,badkey=certpair(tmp,'bad');tls=ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER);tls.load_cert_chain(cert,key);trap=ThreadingHTTPServer(('127.0.0.1',0),Trap);trap.hits=0;trap.socket=tls.wrap_socket(trap.socket,server_side=True);handler=Handler
 if workflow:
  from meeting_fixture import MeetingHandler,initialise,verify
  handler=MeetingHandler
 serv=ThreadingHTTPServer(('127.0.0.1',0),handler);serv.socket=tls.wrap_socket(serv.socket,server_side=True);origin='https://127.0.0.1:'+str(serv.server_port);url=origin+'/EWS/Exchange.asmx';pw={k:secrets.token_urlsafe(20) for k in ('alice','bob')};ctx={'phase':'seed','trace':[],'day':dt.datetime.now(UTC).replace(hour=0,minute=0,second=0,microsecond=0),'passwords':pw,'trapurl':'https://127.0.0.1:'+str(trap.server_port)+'/elsewhere'};serv.fixture=ctx
 if workflow:initialise(ctx)
 if args.roster:
  from roster_fixture import setup_roster,verify_roster,PHASES
  pw['denis']=secrets.token_urlsafe(20);setup_roster(ctx)
 if args.organizer:
  from organizer_fixture import setup_organizer,verify_organizer
  setup_organizer(ctx,series_card=True)
 if args.planner:
  from planner_fixture import extension as planner_extension, verify_planner
  ctx['planner']=planner_extension;ctx['cal']['room']={};ctx['inbox']['room']={}
 for srv in (serv,trap):threading.Thread(target=srv.serve_forever,daemon=True).start()
 env={**os.environ,**tmpenv,'MOZ_HEADLESS':'1','MOZ_CRASHREPORTER_DISABLE':'1','EWS_FIX_CA':ca,'EWS_FIX_ORIGIN':origin,'EWS_FIX_QA_DIR':(ROOT/'tests').resolve().as_uri()+'/',**{'EWS_FIX_'+k.upper():v for k,v in pw.items()}};cfg={'endpoint':url,'domains':['dept.invalid'],'auth':'basic'};pref='user_pref("extensions.ewsclient.reader.config", '+json.dumps(json.dumps(cfg))+');\n';(pf/'user.js').write_text('user_pref("mail.shell.checkDefaultClient", false);\nuser_pref("app.update.enabled", false);\nuser_pref("mail.provider.enabled", false);\nuser_pref("network.proxy.type", 0);\nuser_pref("mailnews.start_page.enabled", false);\nuser_pref("datareporting.policy.dataSubmissionEnabled", false);\nuser_pref("datareporting.policy.dataSubmissionPolicyBypassNotification", true);\nuser_pref("toolkit.startup.max_resumed_crashes", -1);\nuser_pref("toolkit.startup.always_use_safe_mode", false);\n',encoding='utf8');dest=seedApp/'distribution/extensions/ews-calendar@client.local.xpi';dest.parent.mkdir(exist_ok=True,parents=True);check(not dest.exists(),'extension already in temp image');xpi=ROOT/'dist'/('ews-calendar-'+args.release+('-tb158' if targetName=='tb158' and has_variant(args.release) else '')+'.xpi');phases={}
 if args.preset:
  sitefile=tmp/'site.json';sitefile.write_text(json.dumps(cfg),encoding='utf8');xpi=tmp/'site-current.xpi'
  if entry_flag(args.release,'presetPatch'):
   from zipfile import ZipFile
   archive=ROOT/'dist'/('ews-calendar-'+args.release+'.xpi');verify_baseline(args.release)
   with ZipFile(archive) as source,ZipFile(xpi,'w') as target:
    for member in source.infolist():target.writestr(member,sitefile.read_bytes() if member.filename=='site.json' else source.read(member))
  else:subprocess.run([sys.executable,str(ROOT/'scripts/build_xpi.py'),'--site',str(sitefile),'--out',str(xpi)],check=True)
  old=ROOT/'dist/ews-calendar.xpi';verify_baseline('audited-0.1.0');shutil.copyfile(old,dest);(seedApp/'defaults/pref/pilot-domains.js').write_text('pref("extensions.ewsclient.domains","dept.invalid");\n',encoding='utf8')
 if workflow:
  env['EWS_FIX_ROSTER']='1' if args.roster else '0';previous=args.previous_release or '0.5.0' if args.roster else '0.4.0' if args.organizer else '0.3.0' if args.planner else '0.2.0';env['EWS_FIX_ORGANIZER']='1' if args.organizer else '0';previous_tag=previous+('-tb158' if split_upgrade and args.expect_tb=='158.0' else '');previous_file=ROOT/'dist'/('ews-calendar-'+previous_tag+'.xpi');verify_baseline(previous_tag);env['EWS_FIX_PREVIOUS']=previous;env['EWS_FIX_PLANNER']='1' if args.planner else '0';shutil.copyfile(previous_file,dest);uf=pf/'user.js';uf.write_text(uf.read_text(encoding='utf8')+pref+'user_pref("mail.openMessageBehavior", 2);\n',encoding='utf8');env['EWS_FIX_MEET_START']=(ctx['day']+dt.timedelta(days=2,hours=9)).strftime('%Y-%m-%dT%H:%M')
 if args.roster or args.organizer:env['EWS_FIX_MAIN_ITEM']=ctx['initialIDs']['bob'];env['EWS_FIX_PEER_ITEM']=ctx['initialIDs']['alice'];env['EWS_FIX_SHADOW']='cal-bob-'+ctx['labels']['shadow']
 env.update(EWS_FIX_VERSION=args.release,EWS_FIX_XPI=str(xpi),EWS_FIX_PRESET='1' if args.preset else '0')
 try:
  sequence=('seed','send','preview-only','mail','autoprocessed','answers','reject','forbidden','stale','uncertain','lost-reply','lost-reply-pre','lost-reply-changed','restart','repeat-after','offline') if args.meetings else ('seed',('site' if args.preset else 'ui'),'live','updated','empty-bob','partial','denied','redirect','restart','invalidtls','offline')
  if args.meetings and args.new_form_phases:sequence=sequence[:3]+('all-day-create',)+sequence[3:]
  if args.planner:sequence=('seed','directory','native','planner','room-busy','midnight','unknown','recheck','lastcheck','broken','stale-duration','old-draft','reject','lifecycle','restart','offline')
  if args.planner and args.new_form_phases:sequence=sequence[:4]+('day-step',)+sequence[4:]
  if args.beta_readonly:sequence=('seed','directory','native','beta-readonly','restart','offline')
  if args.organizer:sequence=('seed','manage','respond','tracking','change','recipient','cancel','cleared','restrictions','reject','stale-view','race-at-post','slot-lost','lost-change','recover','lost-cancel','cancel-audit','unknown-update','blocked-again','other-owner','ack-readfail','recover-ack','restart','unchanged-retry','offline')
  if args.roster:sequence=PHASES
  ctx['expectedVersions']={ph:('140.15.0' if ph=='seed' and args.seed_installer else args.expect_tb) for ph in sequence};ctx['rosterPrevious']=args.previous_release or '0.5.0'
  for phase in sequence:
   if phases:time.sleep(1.25)  # toolkit.startup.last_success has 1s resolution: a relaunch inside the same second is treated as a startup crash and the next run starts in safe mode
   ctx['phase']=phase;runApp,runExe=(seedApp,seedExe) if phase=='seed' else (app,exe)
   if args.meetings and phase in ('mail','autoprocessed'):
    who,title=('alice','План & этапы') if phase=='mail' else ('bob','Автодобавленное');rq=next(r for r in ctx['inbox'][who].values() if r['event']['subject']==title);env['EWS_FIX_MESSAGE']=rq['internet'];env['EWS_FIX_UID']='UID-'+rq['event']['key']
   if phase in ('ui','site','send','directory','manage','roster-upgrade') and dest.exists():dest.unlink()  # new XPI is installed by the normal AddonManager path in the running client
   if phase=='invalidtls':tls.load_cert_chain(badcert,badkey)
   command=[str(runExe),'-headless','-no-remote','-profile',str(pf)];
   if os.name=='nt':command+=['-wait-for-browser']
   if phase=='offline':command+=['-offline']
   with (tmp/(phase+'.log')).open('wb') as log:proc=subprocess.run(command,cwd=runApp,env={**env,'EWS_FIX_PHASE':phase,'EWS_FIX_DIAG':str(tmp/(phase+'-diagnostics.jsonl'))},stdout=log,stderr=log,timeout=80)
   f=pf/('ews-'+phase+'.json');deadline=time.monotonic()+35
   while proc.returncode==0 and not f.exists() and time.monotonic()<deadline:time.sleep(.15)
   check(proc.returncode==0 and f.exists(),'missing report or nonzero exit: '+phase+' exit='+str(proc.returncode)+' JSON='+str(f.exists()));r=json.loads(f.read_bytes());phases[phase]=r;print(phase,r.get('ok'),r.get('error',''),flush=True);check(r.get('phase')==phase and r.get('version')==ctx['expectedVersions'][phase] and r.get('build')==(seedBuild if phase=='seed' else build) and r.get('ok') is True,json.dumps(r,ensure_ascii=True)[:3400]);
  if workflow:
   if args.beta_readonly:
    trace=ctx['trace'];writes=[r for r in trace if r['op'] in ('CreateItem','UpdateItem','DeleteItem','SendItem')];check(not ctx['faults'] and trap.hits==0 and [(r['phase'],r['op']) for r in writes]==[('seed','CreateItem')], 'Beta made writes or had server faults');check(phases['beta-readonly']['writeBlocked'] and ctx['fbCalls'].get('beta-readonly')==1 and phases['native']['noGlobalLookup'] and phases['restart']['nativeBooksStable'], 'Beta checks incomplete');check(phases['seed']['ids']==phases['restart']['ids'],'Beta lost mailbox bindings');out={'phases':phases,'trace':trace,'writes':writes,'redirectTargetRequests':trap.hits}
   else:out=(verify_roster if args.roster else verify_organizer if args.organizer else verify_planner if args.planner else verify)(ctx,phases,trap.hits)
   out.update(ok=True,testServer='Loopback HTTPS fixture, not Microsoft Exchange',thunderbird=args.expect_tb,expectedVersions=ctx['expectedVersions'],xpiSha256=hashlib.sha256(xpi.read_bytes()).hexdigest());installed=pf/'extensions/ews-calendar@client.local.xpi';check(installed.exists() and hashlib.sha256(installed.read_bytes()).hexdigest()==out['xpiSha256'],'active profile copy is not the tested XPI');out['installedProfileCopy']=[str(installed.relative_to(pf)),installed.stat().st_size];dst=args.result or args.scratch/(tmp.name+'-meetings.json');dst.write_text(json.dumps(out,ensure_ascii=False,indent=2),encoding='utf8');print('PASS',dst,flush=True);return
  trace=ctx['trace'];check(not any('fixtureError' in x for x in trace),str([x for x in trace if 'fixtureError' in x]));check(trap.hits==0,'redirect followed');check(not any(x['phase'] in ('invalidtls','offline') for x in trace),'TLS validation bypassed or offline network request');check(all(r.get('aliceId')==phases['live']['aliceId'] for k,r in phases.items() if k!='seed'),'calendar ID changed');check(all(r.get('bobId')==phases['live']['bobId'] for r in phases.values() if r.get('bobId')),'second calendar ID changed');
  specs={k:tuple(sorted((x['name'],x['spec'],x['imip']) for x in r['bindings'])) for k,r in phases.items() if r.get('bindings')}
  check(len(specs)>=2 and len(set(specs.values()))==1,'binding key or iMIP identity changed between phases: '+json.dumps({k:v for k,v in specs.items()},ensure_ascii=True))
  owners={'alias':phases['live'].get('bindingsAfterAlias'),'identity':phases['live'].get('bindingsAfterIdentity'),'restart':phases['restart'].get('bindings')}
  check(all(owners.values()),'binding snapshot missing: '+json.dumps({k:bool(v) for k,v in owners.items()}))
  norm={k:tuple(sorted((x['name'],','.join(sorted(x['accounts']))) for x in v)) for k,v in owners.items()}
  check(len(set(norm.values()))==1,'bound account set changed after the alias phase: '+json.dumps(norm,ensure_ascii=True))
  row=next(x for x in phases['live']['initial'] if x['id']=='ews:a-day');check(row['start']==(ctx['day']+dt.timedelta(days=1)).strftime('%Y%m%d') and row['end']==(ctx['day']+dt.timedelta(days=2)).strftime('%Y%m%d'),'wrong all-day date');check(phases['partial']['status']=='Ошибка: ErrorItemNotFound','SOAP errors swallowed');check(phases['denied']['status']=='Нужен вход в EWS','not 401 status');check(any(x.get('split') for x in trace),'dense calendar view not exercised');check(not any(x['phase']=='updated' and 'a-day' in x.get('ids',[]) for x in trace),'unchanged item fetched');
  check({'GetFolder','GetItem','FindItem'}<=set(x['op'] for x in trace)<=set(READ_OPS),'not read-only');
  out={'runUtc':dt.datetime.now(UTC).isoformat(),'runner':os.name,'thunderbird':args.expect_tb,'expectedVersions':ctx['expectedVersions'],'ewsEndpoint':'isolated HTTPS loopback fixture; no real Exchange','xpiSha256':hashlib.sha256(xpi.read_bytes()).hexdigest(),'phases':phases,'trace':trace,'redirectTargetRequests':trap.hits,'ok':True};dst=args.result or args.scratch/(tmp.name+'.json');dst.write_text(json.dumps(out,ensure_ascii=False,indent=2),encoding='utf8');print('PASS',dst,flush=True)
 finally:
   if workflow:(tmp/'wire-audit.json').write_text(json.dumps({'trace':ctx['trace'],'writes':ctx['mail'],'faults':ctx['faults']},ensure_ascii=False),encoding='utf8')
   serv.shutdown();trap.shutdown();serv.server_close();trap.server_close()
   try:
    if args.keep_stand:
     kept=_stand_sanitize(tmp,stand_session,dry_run=False);print('KEEP',json.dumps(kept,ensure_ascii=False),flush=True)
     try:_stand_note(tmp,stand_session,'stand kept for diagnosis')
     except ValueError as err:print('note failed:',err,flush=True)
    else:
     gone=_stand_remove(tmp,stand_session,dry_run=False);print('CLEAN',json.dumps(gone,ensure_ascii=False),flush=True)
     if not gone['ok']:
      try:_stand_note(tmp,stand_session,'cleanup failed: '+'; '.join(gone['refused']))
      except ValueError:pass
   except Exception as err:print('stand cleanup error:',type(err).__name__,err,flush=True)
if __name__=='__main__':main()
