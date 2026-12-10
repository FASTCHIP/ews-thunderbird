"""Package boundaries and payload parity. Works with Python stdlib only."""
from pathlib import Path
import unittest,tempfile,sys,json,subprocess,os
from zipfile import ZipFile
ROOT=Path(__file__).resolve().parents[1];VERSION=json.loads((ROOT/'xpi/manifest.json').read_text(encoding='utf8'))['version']
class Targets(unittest.TestCase):
 def test_two_bounded_targets(self):
  with tempfile.TemporaryDirectory(dir=os.environ.get('TMPDIR') or os.environ.get('TEMP')) as tmp:
   data={}
   for name,lo,hi in [('esr140','140.15.0','140.*'),('tb158','158.0','158.*')]:
    p=Path(tmp)/(name+'.xpi');args=[sys.executable,str(ROOT/'scripts/build_xpi.py'),'--target',name,'--out',str(p)];subprocess.run(args,check=True,capture_output=True);raw=p.read_bytes();subprocess.run(args,check=True,capture_output=True);self.assertEqual(raw,p.read_bytes());
    with ZipFile(p) as z:
     self.assertIsNone(z.testzip());d={n:z.read(n) for n in z.namelist()};m=json.loads(d.pop('manifest.json'));g=m['browser_specific_settings']['gecko'];self.assertEqual((g.pop('strict_min_version'),g.pop('strict_max_version')),(lo,hi));self.assertEqual(g['id'],'ews-calendar@client.local');self.assertEqual(m['version'],VERSION);parent=d[m['experiment_apis']['ewsReader']['parent']['script']];self.assertNotIn(b'loadSubScript',parent);self.assertNotIn(b'@ews:static-helpers',parent);self.assertIn(b'var OrganizerController=',parent);self.assertNotIn('organizer-controller.js',d);data[name]=(m,d)
   self.assertEqual(data['esr140'],data['tb158']);site=Path(tmp)/'site.json';site.write_text(json.dumps({'endpoint':'https://mail.dept.invalid/EWS/Exchange.asmx','domains':['dept.invalid'],'auth':'system'}),encoding='utf8');preset=Path(tmp)/'preset.xpi';subprocess.run([sys.executable,str(ROOT/'scripts/build_xpi.py'),'--target','tb158','--site',str(site),'--out',str(preset)],check=True,capture_output=True)
   with ZipFile(preset) as z:self.assertEqual(json.loads(z.read('site.json')),json.loads(site.read_bytes()));self.assertEqual(json.loads(z.read('manifest.json'))['browser_specific_settings']['gecko']['strict_min_version'],'158.0')
if __name__=='__main__':unittest.main()
