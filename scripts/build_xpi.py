"""Build the standalone Thunderbird extension; no RPM, registry, token or server required."""
from pathlib import Path
from zipfile import ZipFile,ZipInfo,ZIP_DEFLATED
import argparse,hashlib,json,re,sys,unicodedata
from urllib.parse import urlsplit
ROOT=Path(__file__).resolve().parents[1]
HELPERS=('zones.js', 'core.js',
 'personal-file-query.js', 'personal-file-metadata.js', 'personal-file-response.js', 'personal-file-check.js', 'personal-file-recheck.js',
 'shared-folder-query.js', 'shared-folder-response.js', 'shared-folder-guard.js', 'shared-range.js', 'shared-calendar-response.js', 'shared-calendar-union.js', 'shared-calendar-query.js', 'shared-calendar-read.js', 'shared-period-action.js', 'shared-period-boundary.js', 'shared-compare-action.js', 'shared-compare-boundary.js', 'shared-period-port.js', 'shared-period-host.js', 'shared-period-context.js', 'meeting-wire.js',
 'personal-file-read.js', 'personal-file-choice.js', 'personal-file-session.js', 'personal-file-preview.js',
 'personal-description-risk.js', 'personal-description-summary.js', 'personal-description-owner.js',
 'recurrence.js', 'recurrence-exceptions.js', 'recurrence-master-view.js', 'recurrence-master-card.js', 'recurrence-master-port.js', 'planner-wire.js', 'meeting-controller.js', 'roster-wire.js', 'organizer-wire.js', 'organizer-controller.js', 'occurrence-controller.js', 'item-actions.js')
FILES=('UNICODE-LICENSE.txt', 'api.js', 'background.js', 'manifest.json', 'meetings.css', 'meetings.html', 'meetings.js', 'meetings.svg', 'planner-ui.js', 'recurrence-master-card-ui.js', 'organizer-ui.js', 'roster-ui.js', 'personal-file-preview-ui.js', 'shared-range.js', 'shared-panel-ui.js', 'shared-calendar-intersection.js', 'shared-compare-ui.js', 'shared-period-page.js', 'personal-file-panel.js', 'options.css', 'options.html', 'options.js', 'schema.json', 'site.json', 'zones.js')
STATIC_MARK=b'/* @ews:static-helpers */'
def parent_script(template):
 if template.count(STATIC_MARK)!=1:raise RuntimeError('Expected exactly one static helper insertion point')
 parts=[b'// module: '+n.encode('ascii')+b'\n'+(ROOT/'xpi'/n).read_bytes().replace(b'\r\n',b'\n') for n in HELPERS]
 return template.replace(STATIC_MARK,b'\n;\n'.join(parts))
DOMAIN=r'(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)*[a-z0-9](?:[a-z0-9-]*[a-z0-9])?'
PATH_SAFE=set("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-._~!$&'()*+,;=:@/[]|%")
def dot_segments(path):
 # WHATWG removes "." and ".." segments for special schemes; percent-encoded
 # dots ("%2e", ".%2e", "%2e.") count as dot segments too. A trailing slash is kept.
 def kind(seg):
  s=seg.lower()
  if s in ('.','%2e'):return 1
  if s in ('..','.%2e','%2e.','%2e%2e'):return 2
  return 0
 out=[]
 segs=path.split("/")[1:]
 for seg in segs:
  k=kind(seg)
  if k==1:continue
  if k==2:
   if out:out.pop()
   continue
  out.append(seg)
 if segs and kind(segs[-1]):out.append("")
 return "/"+"/".join(out)
def host_ascii(host):
 # The client parses hosts with UTS46 (NFKC + punycode per label, no IDNA2003
 # "straße"->"strasse" shortcut). Mirror that; reject labels holding characters
 # whose UTS46 mapping is not covered here.
 try:return host.encode('ascii').decode('ascii')
 except UnicodeError:pass
 out=[]
 for lab in host.split('.'):
  if lab.isascii():out.append(lab);continue
  norm=unicodedata.normalize('NFKC',lab).lower()
  if not all(c=='-' or unicodedata.category(c)[0] in 'LMN' for c in norm):raise ValueError('Trusted HTTPS endpoint required')
  try:out.append('xn--'+norm.encode('punycode').decode('ascii'))
  except UnicodeError:raise ValueError('Trusted HTTPS endpoint required')
 return '.'.join(out)
def canonical_href(endpoint):
 # Length and shape must match the client's WHATWG URL (xpi/core.js endpoint()).
 if not isinstance(endpoint,str):raise ValueError('Trusted HTTPS endpoint required')
 raw=endpoint.strip()
 if any(ord(c)<0x20 or ord(c)==0x7f for c in raw):raise ValueError('Trusted HTTPS endpoint required')
 u=urlsplit(raw)
 if u.scheme!='https' or not u.hostname or u.username is not None or u.password is not None or u.query or u.fragment:raise ValueError('Trusted HTTPS endpoint required')
 try:port=u.port
 except ValueError:raise ValueError('Trusted HTTPS endpoint required')
 host=u.hostname.lower()
 ascii_host=host_ascii(host)
 if re.fullmatch(r'[0-9.]+',ascii_host):
  # WHATWG re-parses numeric hosts (octal/hex/short forms); only the canonical
  # dotted quad is stable enough to compare.
  parts=ascii_host.split('.')
  if len(parts)!=4 or any(not p.isdigit() or (len(p)>1 and p[0]=='0') or int(p)>255 for p in parts):raise ValueError('Trusted HTTPS endpoint required')
 if not re.fullmatch(r'(?:[a-z0-9_-]+\.)*[a-z0-9_-]+\.?',ascii_host):raise ValueError('Trusted HTTPS endpoint required')
 netloc=ascii_host if port in (None,443) else ascii_host+':'+str(port)
 path=dot_segments((u.path or '/').replace('\\','/'))
 encoded=''.join(c if c in PATH_SAFE else ''.join(f'%{b:02X}' for b in c.encode('utf-8')) for c in path)
 return 'https://'+netloc+encoded
def preset(path):
 cfg=json.loads(path.read_text(encoding='utf-8-sig'))
 if set(cfg)!= {'endpoint','domains','auth'} or cfg['auth'] not in ('basic','system') or not isinstance(cfg['domains'],list) or not cfg['domains']:raise ValueError('Expected endpoint, nonempty domains list and auth=basic|system only. No credentials.')
 href=canonical_href(cfg['endpoint'])
 if urlsplit(href).path in ('','/'):raise ValueError('Trusted HTTPS endpoint required')
 if not all(isinstance(s,str) and re.fullmatch(DOMAIN,s.lower()) for s in cfg['domains']):raise ValueError('Use exact DNS domains')
 if any(len(s.lower())>252 for s in cfg['domains']):raise ValueError('Use exact DNS domains')
 if len(set(s.lower() for s in cfg['domains']))>64:
  raise ValueError('At most 64 distinct domains')
 if len(href)>2048:
  raise ValueError('Endpoint exceeds 2048 characters')
 return (json.dumps(cfg,ensure_ascii=False,sort_keys=True,separators=(',',':'))+'\n').encode()
def build(dest,site=None):
 dest.parent.mkdir(parents=True,exist_ok=True);tmp=dest.with_suffix(dest.suffix+'.tmp'); data={n:(ROOT/'xpi'/n).read_bytes() for n in FILES};
 data['api.js']=parent_script(data['api.js'])
 if site:data['site.json']=preset(site)
 with ZipFile(tmp,'w') as z:
  for n,b in data.items():
   info=ZipInfo(n,(2020,1,1,0,0,0));info.create_system=3;info.external_attr=0o100644<<16;z.writestr(info,b,compress_type=ZIP_DEFLATED,compresslevel=9)
 with ZipFile(tmp) as z:
  if z.testzip() or list(z.namelist())!=list(FILES) or any(z.read(n)!=data[n] for n in FILES):raise RuntimeError('XPI verification failed')
 tmp.replace(dest);print(f'{dest} SHA256={hashlib.sha256(dest.read_bytes()).hexdigest()}')
if __name__=='__main__':
 version=json.loads((ROOT/'xpi/manifest.json').read_text(encoding='utf-8'))['version'];p=argparse.ArgumentParser(description=__doc__);p.add_argument('--site',type=Path);p.add_argument('--out',type=Path);a=p.parse_args();build(a.out or ROOT/'dist'/('ews-calendar-'+version+('-site' if a.site else '')+'.xpi'),a.site)
