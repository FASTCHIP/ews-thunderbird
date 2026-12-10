"""Probe file installation with Thunderbird itself, offline. Only copies/clones are modified."""
from pathlib import Path
from zipfile import ZipFile
import argparse,hashlib,json,configparser,tempfile,shutil,subprocess,os,time
ROOT=Path(__file__).resolve().parents[1]
def version(d):
 cfg=configparser.ConfigParser(interpolation=None);cfg.read(d/'application.ini',encoding='utf8');return cfg['App']['Version']
def test_copy(src,dest,expected):
 if not src.is_dir() or version(src)!=expected:raise ValueError('Wrong source application: '+str(src))
 shutil.copytree(src,dest);from disposable_tb_app import qa_config
 qa_config(dest.parent,dest,(ROOT/'tests/tb_compat.cfg').read_text(encoding='utf8'),name='ews-compat-qa.cfg');pol=dest/'distribution/policies.json';pol.parent.mkdir(parents=True,exist_ok=True);d=json.loads(pol.read_bytes()) if pol.exists() else {'policies':{}};d['policies']['DisableAppUpdate']=True;pol.write_text(json.dumps(d),encoding='utf8');return dest/('thunderbird.exe' if os.name=='nt' else 'thunderbird')
def run():
 p=argparse.ArgumentParser(description=__doc__);p.add_argument('--app-copy',type=Path,required=True);p.add_argument('--expect',choices=['140.15.0','145.0','150.0','157.0','158.0'],required=True);p.add_argument('--reject',type=Path,required=True);p.add_argument('--candidate',type=Path);p.add_argument('--aom',action='store_true',help='Use the real about:addons install-from-file routing and confirm its normal permissions UI');p.add_argument('--scratch',type=Path,required=True);p.add_argument('--result',type=Path,required=True);a=p.parse_args();a.scratch.mkdir(parents=True,exist_ok=True);root=Path(tempfile.mkdtemp(prefix='compat-',dir=a.scratch)).resolve();exe=test_copy(a.app_copy.resolve(),root/'app',a.expect);pf=root/'profile';pf.mkdir();(pf/'user.js').write_text('user_pref("mail.shell.checkDefaultClient",false);\nuser_pref("mailnews.start_page.enabled",false);\nuser_pref("datareporting.policy.dataSubmissionEnabled",false);\n',encoding='utf8');dirs={k:str(root/('env-'+k.lower())) for k in ('APPDATA','LOCALAPPDATA','HOME','XDG_CONFIG_HOME','XDG_CACHE_HOME')};[Path(v).mkdir() for v in dirs.values()];cmd=[str(exe),'-headless','-no-remote','-offline','-profile',str(pf)]+(['-wait-for-browser'] if os.name=='nt' else []);cases=[('reject',a.reject)]+([('install',a.candidate),('restart',a.candidate)] if a.candidate else []);res={};print('Scratch:',root,flush=True)
 for i,(phase,xpi) in enumerate(cases):
  if i:time.sleep(1.25)  # startup crash detection has one-second resolution
  with ZipFile(xpi) as z:ver=json.loads(z.read('manifest.json'))['version']
  e={**os.environ,**dirs,'MOZ_HEADLESS':'1','MOZ_CRASHREPORTER_DISABLE':'1','EWS_COMPAT_PHASE':phase,'EWS_COMPAT_AOM':'1' if a.aom else '0','EWS_COMPAT_TB':a.expect,'EWS_COMPAT_XPI':str(xpi.resolve()),'EWS_COMPAT_ADDON_VERSION':ver};f=pf/('compat-'+phase+'.json');
  with (root/(phase+'.log')).open('wb') as l:rc=subprocess.run(cmd,cwd=exe.parent,env=e,stdout=l,stderr=l,timeout=60).returncode
  until=time.monotonic()+15
  while rc==0 and not f.exists() and time.monotonic()<until:time.sleep(.12)
  if rc!=0 or not f.exists():raise RuntimeError('No result/exit '+str(rc)+': '+phase)
  r=json.loads(f.read_bytes());r['xpiSha256']=hashlib.sha256(xpi.read_bytes()).hexdigest();res[phase]=r;a.result.write_text(json.dumps(res,ensure_ascii=False,indent=2),encoding='utf8');print(json.dumps(r,ensure_ascii=False),flush=True)
  if not r.get('ok') or r['phase']!=phase or r['version']!=a.expect:raise RuntimeError('Phase failed: '+phase)
if __name__=='__main__':run()
