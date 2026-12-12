"""Install the QA hook only inside the designated disposable clone. Keep the known enterprise trust setting intact."""
from pathlib import Path
import re
from stand_root import is_stand_root

def qa_config(root,app,body,name='ews-live-qa.cfg'):
 root=root.resolve();app=app.resolve();assert app!=root and app.is_relative_to(root) and is_stand_root(root) and (app/'application.ini').is_file(), 'Refusing to edit a non-test application';prefs=app/'defaults/pref';prefs.mkdir(parents=True,exist_ok=True);names=set()
 for fp in prefs.glob('*.js'):
  for n in re.findall(r'\b(?:pref|defaultPref)\(\s*["\']general\.config\.filename["\']\s*,\s*["\']([^"\']+)["\']\s*\)',fp.read_text(encoding='utf-8-sig',errors='replace')):names.add(n)
 if len(names)>1:raise ValueError('Multiple existing AutoConfig files; use a clean vendor image for this test')
 prev=''
 if names:
  name=next(iter(names));assert re.fullmatch(r'[A-Za-z0-9._-]+\.cfg',name),'Unexpected existing AutoConfig path';prev=(app/name).read_text(encoding='utf-8-sig');lines=[s.strip() for s in prev.splitlines() if s.strip() and not s.lstrip().startswith('//')];
  if any(not re.fullmatch(r"lockPref\(\s*['\"]security\.enterprise_roots\.enabled['\"]\s*,\s*true\s*\);?",l) for l in lines):raise ValueError('Unrecognized site AutoConfig; use a clean vendor image instead of changing its settings')
 # Existing pref files keep pointing at the same filename. No lexical-order dependency.
 (app/name).write_text('// Isolated test configuration\n'+prev+'\n'+body,encoding='utf8');fp=prefs/'ews-isolated-qa.js';assert not fp.exists(),'Already instrumented';fp.write_text('pref("general.config.filename", "'+name+'");\npref("general.config.obscure_value", 0);\npref("general.config.sandbox_enabled", false);\n',encoding='utf8')
