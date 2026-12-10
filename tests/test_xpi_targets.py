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
if __name__=='__main__':unittest.main()
