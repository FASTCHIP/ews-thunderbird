"""One reproducible package for both Thunderbird release lines."""
from pathlib import Path
import unittest,tempfile,sys,json,subprocess,os
from zipfile import ZipFile
ROOT=Path(__file__).resolve().parents[1]
MANIFEST=json.loads((ROOT/'xpi/manifest.json').read_bytes())
class Targets(unittest.TestCase):
 def test_single_xpi_and_preset(self):
  with tempfile.TemporaryDirectory(dir=os.environ.get('TMPDIR') or os.environ.get('TEMP')) as tmp:
   p=Path(tmp)/'calendar.xpi';args=[sys.executable,str(ROOT/'scripts/build_xpi.py'),'--out',str(p)]
   subprocess.run(args,check=True,capture_output=True);raw=p.read_bytes();subprocess.run(args,check=True,capture_output=True);self.assertEqual(raw,p.read_bytes())
   with ZipFile(p) as z:
    self.assertIsNone(z.testzip());default={n:z.read(n) for n in z.namelist()};m=json.loads(default['manifest.json']);g=m['browser_specific_settings']['gecko'];self.assertEqual((g['strict_min_version'],g['strict_max_version']),('140.15.0','163.*'));self.assertEqual(g['id'],'ews-calendar@client.local');self.assertEqual(m,MANIFEST);self.assertEqual(json.loads(default['site.json']),{'endpoint':'','domains':[],'auth':'system'});parent=default[m['experiment_apis']['ewsReader']['parent']['script']];self.assertNotIn(b'loadSubScript',parent);self.assertNotIn(b'@ews:static-helpers',parent);self.assertIn(b'var OrganizerController=',parent);self.assertNotIn('organizer-controller.js',default)
   site=Path(tmp)/'site.json';cfg={'endpoint':'https://mail.dept.invalid/EWS/Exchange.asmx','domains':['dept.invalid'],'auth':'system'};site.write_text(json.dumps(cfg),encoding='utf8');subprocess.run(args+['--site',str(site)],check=True,capture_output=True)
   with ZipFile(p) as z:
    self.assertEqual(json.loads(z.read('site.json')),cfg);self.assertEqual({n:z.read(n) for n in z.namelist() if n!='site.json'},{n:v for n,v in default.items() if n!='site.json'})
 def test_preset_limits_and_atomic_reject(self):
  with tempfile.TemporaryDirectory(dir=os.environ.get('TMPDIR') or os.environ.get('TEMP')) as tmp:
   dest=Path(tmp)/'calendar.xpi';site=Path(tmp)/'site.json'
   args=[sys.executable,str(ROOT/'scripts/build_xpi.py'),'--out',str(dest),'--site',str(site)]
   domains=[f'd{i}.invalid' for i in range(64)]
   url='https://mail.dept.invalid/EWS/'.ljust(2048,'x')
   def build(ds,endpoint=url):
    site.write_text(json.dumps(dict(endpoint=endpoint,domains=ds,auth='system')),encoding='utf8')
    return subprocess.run(args,capture_output=True).returncode
   self.assertEqual(build(domains+['D0.INVALID']),0)
   saved=dest.read_bytes()
   for ds,endpoint in [(domains+['d64.invalid'],url),(domains,url+'x'),([],url)]:
    with self.subTest(count=len(ds),length=len(endpoint)):
     self.assertNotEqual(build(ds,endpoint),0)
     self.assertEqual(dest.read_bytes(),saved)
def test_preset_canonical_limits(self):
  with tempfile.TemporaryDirectory(dir=os.environ.get('TMPDIR') or os.environ.get('TEMP')) as tmp:
   dest=Path(tmp)/'calendar.xpi';site=Path(tmp)/'site.json'
   args=[sys.executable,str(ROOT/'scripts/build_xpi.py'),'--out',str(dest),'--site',str(site)]
   prefix='https://mail.dept.invalid/EWS/'
   def build(endpoint,domains=('dept.invalid',)):
    site.write_text(json.dumps(dict(endpoint=endpoint,domains=list(domains),auth='system'),ensure_ascii=False),encoding='utf8')
    return subprocess.run(args,capture_output=True).returncode
   self.assertEqual(build(prefix+'Exchange.asmx'),0);saved=dest.read_bytes()
   self.assertEqual(build('https://почта.dept.invalid/EWS/Exchange.asmx'),0)
   self.assertEqual(build('https://mail.dept.invalid:443/EWS/'+'a'*(2048-len(prefix))),0)
   self.assertEqual(build(prefix+'x',['a'*244+'.invalid']),0)
   self.assertEqual(build('https://mail.dept.invalid/EWS/a/../Exchange.asmx'),0)
   with ZipFile(dest) as z:
    # The preset file is shipped verbatim; only the client canonicalizes.
    self.assertEqual(json.loads(z.read('site.json'))['endpoint'],'https://mail.dept.invalid/EWS/a/../Exchange.asmx')
   saved=dest.read_bytes()
   for name,endpoint,domains in [
    ('canonical 2049 after percent-encoding',prefix+'Ü'*400,('dept.invalid',)),
    ('canonical 2049 ascii',prefix+'a'*(2049-len(prefix)),('dept.invalid',)),
    ('domain 253 chars',prefix+'x',('a'*245+'.invalid',)),
    ('root after dot normalization',"https://mail.dept.invalid/EWS/..",('dept.invalid',)),
    ('idn overflow',prefix+'Ü'*400,('dept.invalid',))]:
    with self.subTest(name):
     self.assertNotEqual(build(endpoint,domains),0)
     self.assertEqual(dest.read_bytes(),saved)
if __name__=='__main__':unittest.main()
