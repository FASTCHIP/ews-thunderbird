"""Build the standalone Thunderbird extension; no RPM, registry, token or server required."""
from pathlib import Path
from zipfile import ZipFile,ZipInfo,ZIP_DEFLATED
import argparse,hashlib,json,re,sys
from urllib.parse import urlsplit
ROOT=Path(__file__).resolve().parents[1]
HELPERS=('zones.js', 'core.js', 'meeting-wire.js', 'planner-wire.js', 'meeting-controller.js', 'roster-wire.js', 'organizer-wire.js', 'organizer-controller.js')
FILES=('UNICODE-LICENSE.txt', 'api.js', 'background.js', 'manifest.json', 'meetings.css', 'meetings.html', 'meetings.js', 'meetings.svg', 'planner-ui.js', 'organizer-ui.js', 'roster-ui.js', 'options.css', 'options.html', 'options.js', 'schema.json', 'site.json')
STATIC_MARK=b'/* @ews:static-helpers */'
def parent_script(template):
 if template.count(STATIC_MARK)!=1:raise RuntimeError('Expected exactly one static helper insertion point')
 parts=[b'// module: '+n.encode('ascii')+b'\n'+(ROOT/'xpi'/n).read_bytes().replace(b'\r\n',b'\n') for n in HELPERS]
 return template.replace(STATIC_MARK,b'\n;\n'.join(parts))
def preset(path):
 cfg=json.loads(path.read_text(encoding='utf-8-sig'))
 if set(cfg)!= {'endpoint','domains','auth'} or cfg['auth'] not in ('basic','system') or not isinstance(cfg['domains'],list) or not cfg['domains']:raise ValueError('Expected endpoint, nonempty domains list and auth=basic|system only. No credentials.')
 u=urlsplit(cfg['endpoint']); _=u.port
 if u.scheme!='https' or not u.hostname or u.username is not None or u.password is not None or u.query or u.fragment or u.path in ('','/'):raise ValueError('Trusted HTTPS endpoint required')
 if not all(isinstance(s,str) and re.fullmatch(r'(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]*[a-z0-9])?',s.lower()) for s in cfg['domains']):raise ValueError('Use exact DNS domains')
 return (json.dumps(cfg,ensure_ascii=False,sort_keys=True,separators=(',',':'))+'\n').encode()
TARGETS={'esr140':('140.15.0','140.*'),'tb158':('158.0','158.*')}
def build(dest,site=None,target='esr140'):
 dest.parent.mkdir(parents=True,exist_ok=True);tmp=dest.with_suffix(dest.suffix+'.tmp'); data={n:(ROOT/'xpi'/n).read_bytes() for n in FILES};
 data['api.js']=parent_script(data['api.js']);manifest=json.loads(data['manifest.json']);g=manifest['browser_specific_settings']['gecko'];assert (g['strict_min_version'],g['strict_max_version'])==TARGETS['esr140'];lo,hi=TARGETS[target]
 if target!='esr140':g.update(strict_min_version=lo,strict_max_version=hi);data['manifest.json']=(json.dumps(manifest,ensure_ascii=False,indent=2)+'\n').encode('utf-8')
 if site:data['site.json']=preset(site)
 with ZipFile(tmp,'w') as z:
  for n,b in data.items():
   info=ZipInfo(n,(2020,1,1,0,0,0));info.create_system=3;info.external_attr=0o100644<<16;z.writestr(info,b,compress_type=ZIP_DEFLATED,compresslevel=9)
 with ZipFile(tmp) as z:
  if z.testzip() or list(z.namelist())!=list(FILES) or any(z.read(n)!=data[n] for n in FILES):raise RuntimeError('XPI verification failed')
 tmp.replace(dest);print(f'{dest} SHA256={hashlib.sha256(dest.read_bytes()).hexdigest()}')
if __name__=='__main__':
 version=json.loads((ROOT/'xpi/manifest.json').read_text(encoding='utf-8'))['version'];p=argparse.ArgumentParser(description=__doc__);p.add_argument('--target',choices=tuple(TARGETS),default='esr140',help='Use only a release branch that was tested');p.add_argument('--site',type=Path);p.add_argument('--out',type=Path);a=p.parse_args();build(a.out or ROOT/'dist'/('ews-calendar-'+version+('-tb158' if a.target=='tb158' else '')+('-site' if a.site else '')+'.xpi'),a.site,a.target)
