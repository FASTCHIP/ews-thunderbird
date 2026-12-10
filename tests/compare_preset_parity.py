"""Compare two corporate-preset runs (158.0 vs 140.15.0 ESR) field by field.

Usage:
  python tests/compare_preset_parity.py <a.json> <b.json>

Only per-run volatile values are normalised: branch version strings (each file
must report its own expected versions), random calendar/extension UUIDs,
mailbox-spec hashes (derived from endpoint URL + mailbox, so they carry the
loopback port) and the sha of the locally built preset XPI. Everything else
must match exactly, so an added/removed phase, row, binding or status fails.

Negative control: EWS_PARITY_NEG=1 tampers with one field inside the second
file; the comparison must then fail. This proves the check is not vacuous.
"""
from pathlib import Path
import json,re,sys

UUID=re.compile(r'^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$')
SPEC=re.compile(r'^ews-reader://mailbox/[0-9a-f]{64}$')
MOZ=re.compile(r'^moz-extension://[0-9a-f-]{36}(/.*)?$')
CORPORATE=('noSetupRequired','oldPilotRemaining','addonVersion','active','appDisabled','isCompatible','installedFromXpi')

def fail(msg):
 print('FAIL',msg);sys.exit(1)

def check(cond,msg):
 if not cond:fail(msg)

def load(path):
 r=json.loads(Path(path).read_text(encoding='utf8'))
 check(r.get('ok') is True,path+': run not ok')
 check('not Microsoft Exchange' in r.get('ewsEndpoint','') or 'no real Exchange' in r.get('ewsEndpoint',''),path+': endpoint not declared as fixture')
 return r

def verify_versions(r,path):
 exp=r['expectedVersions'];ph=r['phases']
 check(set(exp)==set(ph),path+': phase set differs from expectedVersions')
 for name,ver in exp.items():
  check(ph[name].get('version')==ver,f'{path}: {name} version {ph[name].get("version")} != {ver}')
  check(ph[name].get('phase')==name,f'{path}: {name} reports phase {ph[name].get("phase")}')

def norm(v,key=None):
 if isinstance(v,dict):return {k:norm(x,k) for k,x in v.items()}
 if isinstance(v,list):return [norm(x,key) for x in v]
 if isinstance(v,str):
  if key=='version':return '<branch-version>'  # verified per file by verify_versions()
  if UUID.match(v):return '<uuid>'
  if SPEC.match(v):return '<mailbox-spec>'
  if MOZ.match(v):return MOZ.sub(r'moz-extension://<uuid>\1',v)
  return v
 return v

def walk(x,y,path,diffs):
 if type(x)!=type(y):diffs.append((path,'type',x,y));return
 if isinstance(x,dict):
  for k in sorted(set(x)|set(y)):
   if k not in x:diffs.append((path+'/'+k,'only-b',None,y[k]));continue
   if k not in y:diffs.append((path+'/'+k,'only-a',x[k],None));continue
   walk(x[k],y[k],path+'/'+k,diffs)
 elif isinstance(x,list):
  if len(x)!=len(y):diffs.append((path,'len',len(x),len(y)))
  for i,(p,q) in enumerate(zip(x,y)):walk(p,q,f'{path}[{i}]',diffs)
 elif x!=y:diffs.append((path,'value',x,y))

def corporate(r,path,release):
 ph=r['phases'];s=ph['site'];live=ph['live'];res=ph['restart']
 for k in CORPORATE:check(k in s,f'{path}: site phase lacks {k}')
 check(s['addonVersion']==release,f'{path}: addon {s["addonVersion"]} != {release}')
 check(s['active'] is True and s['isCompatible'] is True and s['appDisabled'] is False,f'{path}: addon not active/compatible')
 check(s['installedFromXpi'] is True,f'{path}: not installed from the tested file')
 check(s['noSetupRequired'] is True,f'{path}: preset did not pre-fill endpoint/domains')
 check(s['oldPilotRemaining']==0,f'{path}: legacy pilot leftover {s["oldPilotRemaining"]}')
 check(live['readOnly'] is True,f'{path}: corporate calendar not read-only')
 check(live['noAliasDuplicate'] is True,f'{path}: alias created a duplicate calendar')
 check(live['bobInLiveView'] is True,f'{path}: second mailbox absent from the open window composite')
 check(len(ph['live']['bindings'])==2 and len(ph['live']['bindingsAfterIdentity'])==2,f'{path}: binding count changed')
 alice={k:v.get('aliceId') for k,v in ph.items() if v.get('aliceId')}
 check(len(set(alice.values()))==1,f'{path}: alice calendar id changed {sorted(set(alice.values()))}')
 check(ph['restart']['bobId']==ph['live']['bobId'],f'{path}: bob calendar id changed after restart')
 check(res['calendarIds'][0][1]==live['aliceId'] and res['calendarIds'][1][1]==live['bobId'],f'{path}: restart calendar ids do not match live ids')
 check(len(res['calendarIds'])==2,f'{path}: restart reports {len(res["calendarIds"])} calendars')
 check(r['redirectTargetRequests']==0,f'{path}: redirect followed')
 check(ph['partial']['status']=='Ошибка: ErrorItemNotFound',f'{path}: SOAP error swallowed')
 check(ph['denied']['status']=='Нужен вход в EWS',f'{path}: 401 not surfaced')
 check(ph['offline']['status']=='Нет сети — показана последняя копия',f'{path}: offline fallback missing')

def main():
 check(len(sys.argv)==3,'usage: compare_preset_parity.py <a.json> <b.json>')
 a=load(sys.argv[1]);b=load(sys.argv[2])
 verify_versions(a,'A');verify_versions(b,'B')
 release=a['phases']['site']['addonVersion']
 check(release==b['phases']['site']['addonVersion'],'addon version differs between branches')
 for name,(r,p) in (('A',(a,sys.argv[1])),('B',(b,sys.argv[2]))):corporate(r,p,release)
 if __import__('os').environ.get('EWS_PARITY_NEG')=='1':
  b['phases']['restart']['calendarIds'].pop()
  b['phases']['site']['noSetupRequired']=False
  print('NEGATIVE CONTROL: tampered second file')
 A=norm({k:v for k,v in a.items() if k in ('phases','redirectTargetRequests','runner')})
 B=norm({k:v for k,v in b.items() if k in ('phases','redirectTargetRequests','runner')})
 diffs=[];walk(A,B,'',diffs)
 for d in diffs[:40]:print('DIFF',d)
 check(not diffs,f'{len(diffs)} unexpected differences between branches')
 print(f'PARITY OK {a["thunderbird"]} vs {b["thunderbird"]} release {release} phases {len(a["phases"])}')

if __name__=='__main__':main()