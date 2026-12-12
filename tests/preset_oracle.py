"""Oracle for tests/preset-parity.test.cjs: read [{endpoint,domains}] JSON on stdin.

Prints one JSON object per case: {accept: bool, href: str|None, error: str|None}.
Only the shipped builder (scripts/build_xpi.py) is exercised, through its real
preset() entry point in a temporary directory.
"""
from pathlib import Path
import json,os,sys,tempfile
ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/'scripts'))
import build_xpi

def one(case,tmp):
 site=Path(tmp)/'site.json';dest=Path(tmp)/'out.xpi'
 site.write_text(json.dumps(dict(endpoint=case['endpoint'],domains=case['domains'],auth='system'),ensure_ascii=False),encoding='utf-8')
 try:
  href=build_xpi.canonical_href(case['endpoint'])
  build_xpi.preset(site)
  return {'accept':True,'href':href,'error':None}
 except Exception as e:
  try:href=build_xpi.canonical_href(case['endpoint'])
  except Exception:href=None
  return {'accept':False,'href':href,'error':type(e).__name__+': '+str(e)}

def main():
 cases=json.load(sys.stdin)
 with tempfile.TemporaryDirectory(dir=os.environ.get('TMPDIR') or os.environ.get('TEMP')) as tmp:
  print(json.dumps([one(c,tmp) for c in cases],ensure_ascii=False))

if __name__=='__main__':main()