"""One reproducible package for both Thunderbird release lines."""
from pathlib import Path
from base64 import b64encode
import unittest,tempfile,sys,json,subprocess,os,re
from html.parser import HTMLParser
from xml.dom.minidom import parseString
from zipfile import ZipFile
ROOT=Path(__file__).resolve().parents[1]
MANIFEST=json.loads((ROOT/'xpi/manifest.json').read_bytes())
class Targets(unittest.TestCase):
 def meetings_page(self,z,pages):
  nodes=[];stack=[];ids={};scripts=[]
  case=self
  class Page(HTMLParser):
   def handle_starttag(self,tag,attrs):
    a=dict(attrs);index=len(nodes)
    if 'id' in a:
     case.assertNotIn(a['id'],ids)
     ids[a['id']]=index
    parent=stack[-1] if stack else None
    nodes.append((tag,a,parent))
    if tag=='script':
     case.assertEqual(attrs,[('src',a.get('src'))])
     case.assertEqual(nodes[parent][0],'body')
     scripts.append(a['src'])
    if tag not in ('meta','link','input','br','hr','img'):stack.append(index)
   def handle_endtag(self,tag):case.assertEqual(nodes[stack.pop()][0],tag)
  html=z.read('meetings.html').decode()
  parser=Page();parser.feed(html);parser.close()
  self.assertEqual(stack,[])
  self.assertIn('sharedToggle',ids,'missing sharedToggle before controls')
  button=ids['sharedToggle'];region=ids['sharedRegion'];root=ids['sharedRoot']
  self.assertEqual([button,region,root,ids['controls']],list(range(button,button+4)))
  main=nodes[button][2]
  self.assertEqual(nodes[main][0],'main')
  self.assertEqual([nodes[i][2] for i in (region,root,ids['controls'])],[main,region,main])
  block=(r'<button id="sharedToggle" type="button" aria-controls="sharedRegion" aria-expanded="false">Общие календари</button>\s*'
   r'<section id="sharedRegion" aria-labelledby="sharedToggle" tabindex="-1" hidden>\s*'
   r'<div id="sharedRoot"></div>\s*</section>\s*(?=<div id="controls">)')
  stripped,count=re.subn(block,'',html)
  self.assertEqual(count,1,'shared calendar markup before controls')
  self.assertEqual(scripts,['roster-ui.js','zones.js','planner-ui.js','personal-file-preview-ui.js',*pages,'recurrence-master-card-ui.js','organizer-ui.js','personal-file-panel.js','meetings.js'])
  tags=r'\s*'.join(re.escape(f'<script src="{name}"></script>') for name in scripts)
  stripped,count=re.subn(r'</main>\s*'+tags+r'\s*</body></html>\s*\Z','',stripped)
  self.assertEqual(count,1,'classic scripts after main')
  self.assertNotRegex(stripped,r'(?i)<script\b')
  return stripped.encode(),(nodes,[(name,z.read(name).decode()) for name in scripts])
 def assert_static_package(self,z):
  files='''UNICODE-LICENSE.txt api.js background.js manifest.json meetings.css meetings.html
   meetings.js meetings.svg planner-ui.js organizer-ui.js roster-ui.js personal-file-preview-ui.js shared-range.js
   shared-panel-ui.js shared-calendar-intersection.js shared-compare-ui.js
   options.css options.html options.js schema.json site.json zones.js'''.split()
  with self.subTest(module='host'):
   self.assertEqual(z.read('api.js').count(b'// module: shared-period-host.js\n'),1)
  with self.subTest(module='context'):
   self.assertNotIn('shared-period-context.js',z.namelist())
   self.assertEqual(z.read('api.js').count(b'// module: shared-period-context.js\n'),1)
   self.assertEqual(z.read('api.js').count(b'SharedPeriodContext'),2)
   self.assertEqual(z.read('api.js').count(b'const createSharedPeriod=(resolve,onRevoke)=>SharedPeriodContext.create(resolve,onRevoke);'),1)
  with self.subTest(module='page'):
   self.assertEqual(z.namelist().count('shared-period-page.js'),1)
  files.insert(files.index('options.css'),'shared-period-page.js')
  files.insert(files.index('options.css'),'personal-file-panel.js')
  card_ui='recurrence-master-card-ui.js'
  files.insert(files.index('organizer-ui.js'),card_ui)
  master_helpers=['recurrence-master-card.js','recurrence-master-port.js']
  for name in master_helpers:
   with self.subTest(module=name):
    self.assertNotIn(name,z.namelist())
    self.assertEqual(z.read('api.js').count(b'// module: '+name.encode()+b'\n'),1)
  self.assertEqual(z.namelist(),files)
  self.assertNotIn('shared-period-host.js',files)
  self.assertNotIn('shared-period-boundary.js',z.namelist())
  self.assertNotIn('shared-period-session.js',z.namelist())
  manifest=json.loads(z.read('manifest.json'))
  self.assertCountEqual(manifest['permissions'],['accountsRead','messagesRead','addressBooks'])
  for field in ('optional_permissions','host_permissions','optional_host_permissions'):
   self.assertNotIn(field,manifest)
  self.assertNotIn('shared-compare-boundary.js',z.namelist())
  self.assertNotIn('shared-compare-session.js',z.namelist())
  src=ROOT/'xpi'
  for name in files:
   if name not in ('api.js','site.json'):
    self.assertEqual(z.read(name),(src/name).read_bytes(),name)

  helpers='''zones.js core.js shared-folder-query.js shared-folder-response.js shared-folder-guard.js
   shared-range.js shared-calendar-response.js shared-calendar-union.js shared-calendar-query.js shared-calendar-read.js shared-period-action.js shared-period-boundary.js shared-compare-action.js shared-compare-boundary.js shared-period-port.js meeting-wire.js recurrence.js
   recurrence-exceptions.js recurrence-master-view.js planner-wire.js
   meeting-controller.js roster-wire.js organizer-wire.js organizer-controller.js occurrence-controller.js'''.split()
  personal=['personal-file-'+part+'.js' for part in ('query','metadata','response','check','recheck')]
  helpers[2:2]=personal
  session='personal-file-session.js'
  self.assertNotIn(session,z.namelist())
  self.assertEqual(z.read('api.js').count(b'// module: personal-file-session.js\n'),1,session)
  readers=['personal-file-read.js','personal-file-choice.js']
  after_wire=helpers.index('meeting-wire.js')+1
  preview='personal-file-preview.js'
  self.assertNotIn(preview,z.namelist())
  description=['personal-description-'+part+'.js' for part in ('risk','summary','owner')]
  helpers[after_wire:after_wire]=[*readers,session,preview,*description]
  for name in description:self.assertNotIn(name,z.namelist())
  for name in readers+description:
   with self.subTest(module=name):
    self.assertEqual(z.read('api.js').count(b'// module: '+name.encode()+b'\n'),1,name)
  index=helpers.index('shared-period-port.js')
  helpers.insert(index+1,'shared-period-host.js')
  helpers.insert(index+2,'shared-period-context.js')
  after_view=helpers.index('recurrence-master-view.js')+1
  helpers[after_view:after_view]=master_helpers
  helpers.append('item-actions.js')
  self.assertNotIn('item-actions.js',z.namelist())
  self.assertEqual(z.read('api.js').count(b'// module: item-actions.js\n'),1)
  template=(src/'api.js').read_bytes()
  marker=b'/* @ews:static-helpers */'
  self.assertRegex(template,rb'function makeEwsRuntime\(URL\)\{\s*/\* @ews:static-helpers \*/')
  modules=[b'// module: '+n.encode('ascii')+b'\n'+(src/n).read_bytes().replace(b'\r\n',b'\n') for n in helpers]
  parent=z.read('api.js')
  added=b'\n;\n'.join(modules[after_view:after_view+2])+b'\n;\n'
  before=template.replace(marker,b'\n;\n'.join(modules[:after_view]+modules[after_view+2:]))
  self.assertEqual(parent.replace(added,b'',1),before)
  self.assertEqual(len(parent)-len(before),len(added))
  card_tag=b'<script src="recurrence-master-card-ui.js"></script>'
  for name in files:
   if name==card_ui:continue
   body=before if name=='api.js' else z.read(name)
   if name=='meetings.html':
    self.assertEqual(body.count(card_tag),1)
    self.assertIn(card_tag+b'<script src="organizer-ui.js"></script>',body)
    body=body.replace(card_tag,b'',1)
   self.assertNotRegex(body,rb'(?i)recurrence-?master-?(?:card|port)',name)
  self.assertNotIn('shared-period-port.js',z.namelist())
  self.assertEqual(parent.count(b'// module: shared-period-port.js\n'),1)
  private=[module for name,module in zip(helpers,modules) if name.startswith('shared-')]
  rest=parent
  bodies=[]
  series=[module for name,module in zip(helpers,modules) if name.startswith('recurrence-')]
  chain=[module for name,module in zip(helpers,modules) if name in personal]
  reading=[module for name,module in zip(helpers,modules) if name in readers]
  session_module=modules[helpers.index(session)]
  preview_module=modules[helpers.index(preview)]
  descriptions=[modules[helpers.index(name)] for name in description]
  block=b'\n;\n'.join(descriptions)+b'\n;\n'
  self.assertIn(preview_module+b'\n;\n'+block,parent)
  previous_parent=parent.replace(block,b'',1)
  self.assertEqual(previous_parent,template.replace(marker,b'\n;\n'.join(m for m in modules if m not in descriptions)))
  symbols=rb'(?i)personal-?description-?(?:risk|summary|owner)'
  for name in files:self.assertNotRegex(previous_parent if name=='api.js' else z.read(name),symbols,name)
  for i,module in enumerate(descriptions):
   body=module.split(b'\n',1)[1]
   self.assertEqual(re.findall(rb'(?i)personal-?file\w*',body),[b'PersonalFileMetadata',b'PersonalFileCheck'] if i==0 else [])
   self.assertEqual(body.count(b'PersonalFileCheck.validSnapshot(snapshot)'),int(i==0))
   self.assertNotRegex(body,rb'(?i)shared|recurrence|\b(?:browser|document|window|CreateAttachment|DeleteAttachment|UpdateItem|CreateItem|DeleteItem|GetAttachment)\b')
  self.assertEqual(parent.replace(preview_module+b'\n;\n',b'',1),
   template.replace(marker,b'\n;\n'.join(m for m in modules if m!=preview_module)))
  self.assertEqual(parent.count(b'PersonalFilePreview'),1)
  self.assertNotIn(b'personal-file-preview-ui.js',parent)
  preview_body=preview_module.split(b'\n',1)[1]
  self.assertEqual(re.findall(rb'(?i)personal-?file\w*',preview_body),
   [b'PersonalFileCheck',b'PersonalFilePreview',b'PersonalFileCheck',b'PersonalFileCheck'])
  self.assertNotRegex(preview_body,rb'(?i)shared|recurrence|\b(?:browser|document|window)\b')
  self.assertEqual(parent.replace(session_module+b'\n;\n',b'',1),
   template.replace(marker,b'\n;\n'.join(m for m in modules if m!=session_module)))
  self.assertNotIn(b'// module: personal-file-choice-ui.js',parent)
  actions=modules[helpers.index('item-actions.js')]
  self.assertEqual(re.findall(rb'\bPersonalFile\w+',actions),[b'PersonalFileResponse',b'PersonalFileQuery',b'PersonalFileRead'])
  self.assertNotRegex(actions,rb'\b(?:fetch|XMLHttpRequest|document|window|browser|require|eval|importESModule)\b')
  self.assertEqual(actions.count(b'await ctx.call(name,body)'),1)
  for module in private+series+chain+reading+[session_module,preview_module,actions]+descriptions:
   header,body=module.split(b'\n',1)
   self.assertEqual(parent.count(header),1,header)
   self.assertEqual(parent.count(body),1,header)
   if module in series:self.assertNotRegex(body,rb'(?i)shared')
   bodies.append(body)
   rest=rest.replace(module,b'',1)
  self.assertEqual(parent,template.replace(marker,b'\n;\n'.join(modules)))
  self.assertEqual(parent.replace(b'\n;\n'.join(reading)+b'\n;\n',b'',1),
   template.replace(marker,b'\n;\n'.join(m for m in modules if m not in reading)))
  self.assertEqual(parent.replace(b'\n;\n'.join(chain)+b'\n;\n',b'',1),
   template.replace(marker,b'\n;\n'.join(m for m in modules if m not in chain)))
  self.assertNotRegex(b'\n'.join(private+series),rb'(?i)personal-?file')
  panel=z.read('personal-file-panel.js')
  tag=b'<script src="personal-file-panel.js"></script>'
  preview_tag=b'<script src="personal-file-preview-ui.js"></script>'
  ui=z.read('personal-file-preview-ui.js')
  self.assertNotRegex(ui,rb'(?i)\b(?:browser|base64|bytes|Uint8Array|AttachmentId|ChangeKey)\b')
  for module in (ui,preview_body):
   self.assertNotRegex(module,rb'(?i)CreateAttachment|DeleteAttachment|UpdateItem|CreateItem|DeleteItem|GetAttachment|GetItem')
  for name in files:
   body=rest if name=='api.js' else z.read(name)
   if name=='meetings.html':
    self.assertEqual(body.count(tag),1)
    body=body.replace(tag,b'',1)
    self.assertEqual(body.count(preview_tag),1)
    body=body.replace(preview_tag,b'',1)
   if name=='personal-file-preview-ui.js':
    self.assertEqual(body.count(b'var PersonalFilePreviewUI = function (root, open)'),1)
    body=body.replace(b'var PersonalFilePreviewUI = function (root, open)',b'',1)
   if name=='personal-file-panel.js':
    body,count=re.subn(rb'\bPersonalFile(?:Page|Panel|Render)\b',b'',body)
    self.assertEqual(count,5)
   self.assertNotRegex(body,rb'(?i)personal-?file',name)
  self.assertIn(b'return {Ews,OrganizerController,OccurrenceController:ReaderMeetingController,cacheSync,createSharedPeriod};',rest)

  pages=('shared-range.js','shared-panel-ui.js','shared-calendar-intersection.js','shared-compare-ui.js','shared-period-page.js')
  self.assertNotRegex(parent,rb'(?i)shared-?(?:calendar-?intersection|compare-?ui|panel-?ui|period-?page)')
  for body in (*bodies,panel,ui,z.read(card_ui),*(z.read(n) for n in pages)):
   self.assertNotRegex(body,rb'\b(?:require|module|exports|process|Buffer|__dirname|__filename|global|node:|import|export|importScripts|loadSubScript\w*|importESModule|eval|Function|fetch|XMLHttpRequest|Worker)\b')
  # Only the meetings page may activate the packaged adapter.
  self.assertNotRegex(parent,rb'(?i)shared-?period-?session')
  # Undo each insertion independently, including its separator.
  context=modules[index+2]+b'\n;\n'
  before_context=template.replace(marker,b'\n;\n'.join(modules[:index+2]+modules[index+3:]))
  self.assertEqual(parent.replace(context,b'',1),before_context)
  self.assertEqual(len(parent)-len(before_context),len(context))
  self.assertEqual(before_context.count(b'SharedPeriodContext'),1)
  self.assertEqual(context.count(b'SharedPeriodHost'),1)
  self.assertEqual(parent.count(b'SharedPeriodHost'),2)
  self.assertEqual(before_context.count(b'SharedPeriodHost'),1)
  self.assertEqual(before_context.count(b'SharedPeriodPort'),3)
  host=modules[index+1]+b'\n;\n'
  before_host=template.replace(marker,b'\n;\n'.join(modules[:index+1]+modules[index+3:]))
  self.assertEqual(before_context.replace(host,b'',1),before_host)
  self.assertEqual(len(before_context)-len(before_host),len(host))
  self.assertEqual(host.count(b'SharedPeriodPort'),2)
  self.assertEqual(parent.count(b'SharedPeriodPort'),3)
  adapter=z.read('shared-period-page.js')
  for symbol in (b'SharedPeriodPage',b'SharedPanelUI',b'SharedCompareUI'):
   self.assertEqual(adapter.count(symbol),1)
   self.assertEqual(sum(z.read(n).count(symbol) for n in pages),1 if symbol==b'SharedPeriodPage' else 2)
  port=modules[index]+b'\n;\n'
  previous=template.replace(marker,b'\n;\n'.join(modules[:index]+modules[index+3:]))
  self.assertEqual(before_host.replace(port,b'',1),previous)
  self.assertEqual(len(before_host)-len(previous),len(port))
  self.assertEqual(before_host.count(b'SharedPeriodPort'),1)
  for boundary in (b'SharedPeriodBoundary',b'SharedCompareBoundary'):
   self.assertEqual(previous.count(boundary),1)
   self.assertEqual(port.count(boundary),1)
   self.assertEqual(parent.count(boundary),2)
  signatures={'sharedSelect':['key','mode'],'sharedList':[],
   'sharedLoad':['opening','action','left','right','start','end'],
   'sharedCancel':['opening','action'],'sharedClose':[]}
  # The private factory and per-context bridge are isolated below.
  # Allow only the reviewed observer, recheck, teardown and meetings references.
  self.assertEqual(rest.count(b'const resolveSharedPeriod=calendarDirectory;'),1)
  first=rest.index(b'const resolveSharedPeriod=calendarDirectory;')
  last=rest.index(b'    onBindingsChanged:',first)
  bridge=rest[first:last]
  self.assertIn(b'const shared=sharedPage(this,context);',bridge)
  for method in signatures:self.assertEqual(bridge.count(method.encode()+b':async('),1)
  self.assertNotRegex(bridge,rb'\b(?:ensure|init|fetch|call|meetCall|XMLHttpRequest|binding|bindings)\b')
  rest=rest[:first]+rest[last:]
  rest=rest.replace(b'const createSharedPeriod=(resolve,onRevoke)=>SharedPeriodContext.create(resolve,onRevoke);',b'',1)
  rest=rest.replace(b'cacheSync,createSharedPeriod};',b'cacheSync};',1)
  for fragment in (b'for(const entry of sharedOwners.get(this)||[])entry.close();\n    sharedOwners.delete(this);',
                   b'for(const entry of sharedOwners.get(this)||[])entry.check(changed);',
                   b'for(const entry of sharedOwners.get(this)||[])entry.check(true);',
                   b'shared?.observers.add(fire);',b'shared?.observers.delete(fire);'):
   self.assertEqual(rest.count(fragment),1)
   rest=rest.replace(fragment,b'',1)
  remainder,meetings=self.meetings_page(z,pages)
  # Only the read-only projection inside ReaderMeetingController may reference the view.
  reader=b'class ReaderMeetingController extends OccurrenceController {\n    itemAction(request){return ItemActions.execute(this,request);}\n'
  projection=(b'    orgSeriesSummary(parser,rowXml,masterXml,{owner,folder,detail,d,expanded}){\n'
   b"      if(detail.type==='RecurringMaster')return RecurrenceMasterView.directSummary(parser,masterXml,{owner,folder,detail:d,expanded});\n"
   b"      if(detail.type==='Exception'||detail.type==='Occurrence')return RecurrenceMasterView.summary(parser,rowXml,masterXml,{owner,folder,detail,masterDetail:d,expanded});\n"
   b'    }\n')
  self.assertEqual(rest.count(reader+projection),1)
  self.assertEqual(parent.count(projection),1)
  rest=rest.replace(reader+projection,reader,1)
  for name in files:
   body=rest if name=='api.js' else z.read(name)
   if name=='meetings.html':body=remainder
   if name=='meetings.js':
    self.assertEqual(body.count(b'api.onBindingsChanged?.addListener?.(close);'),1)
    self.assertEqual(body.count(b'pendingSharedFocus'),5)
    body=body.replace(b'pendingSharedFocus',b'')
    self.assertNotRegex(body,rb'(?i)\bapi\s*(?:\??\.|(?:\?\.)?\[\s*[\x22\x27])\s*shared')
    for fragment in (b"typeof SharedPeriodPage==='undefined'",b'SharedPeriodPage.mount(root,api,mailbox)',
                     b"closest?.('#sharedRegion')",b"$('sharedToggle')",b"$('sharedRegion')",b"$('sharedRoot')",
                     b'function bindSharedCalendars()',b'const closeSharedCalendars=bindSharedCalendars();',b'closeSharedCalendars?.();'):
     self.assertEqual(body.count(fragment),1,fragment)
     body=body.replace(fragment,b'',1)
   if name=='schema.json':
    for method in signatures:body=body.replace(b'"name": "'+method.encode()+b'"',b'',1)
   self.assertNotRegex(body,rb'(?i)shared-?period-?(?:boundary|session|port|host|context)',name)
   if name!='shared-period-page.js':self.assertNotRegex(body,rb'(?i)shared-?period-?page',name)
   self.assertNotRegex(rest if name=='api.js' else z.read(name),rb'(?i)shared-?compare-?(?:boundary|session)',name)
   self.assertNotRegex(rest if name=='api.js' else z.read(name),rb'(?i)recurrence-?(?:exceptions|master-?view|session)',name)
   if name not in pages and name.endswith(('.html','.js','.json')):
    self.assertNotRegex(body,rb'(?i)shared',name)
  schema=json.loads(z.read('schema.json'))
  self.assertEqual([s['namespace'] for s in schema],['ewsReader'])
  methods: list[str] = []
  methods.extend('''start inspect clearCache localInventory forgetLocal forgetOrphan configure refresh signIn
   meetList meetInspect meetAttachment meetAttachmentMail meetMail meetProposalMail meetCreate personalList personalInspect
   personalDeletePending personalEditPending personalItemPending personalCreate meetReply meetConfirm meetContext
   directorySearch nativeDirectorySearch roomLists roomSearch availability plannedCreate orgList orgInspect orgMasterPreview
   orgMasterConfirm orgMasterRosterPreview orgProposalPreview orgRecover orgPreview occPreview occCancelPreview occRecover occPending'''.split())
  methods.extend(['personalDescriptionCheck','personalDescriptionStage','personalDescriptionDiscard'])
  for field in 'Subject Location Time Delete Days Busy Reminder Sensitivity Categories Details Schedule SchedulePair'.split():
   actions=['Preview' if field in ('Subject','Location','Time') else 'Check','Stage','Confirm','Discard','Reconcile']
   methods.extend('personal'+field+a for a in actions)
  functions=schema[0]['functions']
  self.assertCountEqual([f['name'] for f in functions[:106]],methods)
  self.assertEqual(schema[0]['events'],[dict(name='onBindingsChanged',type='function',parameters=[])])
  expected=[{'name':name,'type':'function','async':True,'parameters':[
   dict(name=p,type='integer' if p in ('opening','action') else 'string') for p in fields]}
   for name,fields in signatures.items()]
  additions=[{'name': 'contentInspect', 'type': 'function', 'async': True, 'parameters': [{'name': 'key', 'type': 'string'}, {'name': 'id', 'type': 'string'}, {'name': 'revision', 'type': 'string'}]}, {'name': 'contentRead', 'type': 'function', 'async': True, 'parameters': [{'name': 'key', 'type': 'string'}, {'name': 'id', 'type': 'string'}, {'name': 'revision', 'type': 'string'}, {'name': 'list', 'type': 'string'}, {'name': 'index', 'type': 'integer'}]}, {'name': 'contentStage', 'type': 'function', 'async': True, 'parameters': [{'name': 'key', 'type': 'string'}, {'name': 'id', 'type': 'string'}, {'name': 'revision', 'type': 'string'}, {'name': 'list', 'type': 'string'}, {'name': 'kind', 'type': 'string'}, {'name': 'value', 'type': 'string'}]}, {'name': 'contentReconcile', 'type': 'function', 'async': True, 'parameters': [{'name': 'key', 'type': 'string'}, {'name': 'id', 'type': 'string'}]}, {'name': 'seriesStage', 'type': 'function', 'async': True, 'parameters': [{'name': 'key', 'type': 'string'}, {'name': 'id', 'type': 'string'}, {'name': 'revision', 'type': 'string'}, {'name': 'kind', 'type': 'string'}, {'name': 'value', 'type': 'string'}]}, {'name': 'seriesReconcile', 'type': 'function', 'async': True, 'parameters': [{'name': 'key', 'type': 'string'}, {'name': 'id', 'type': 'string'}]}, {'name': 'changeCommit', 'type': 'function', 'async': True, 'parameters': [{'name': 'token', 'type': 'string'}]}, {'name': 'changeDiscard', 'type': 'function', 'async': True, 'parameters': [{'name': 'token', 'type': 'string'}]}]
  self.assertEqual(functions[106:114],additions)
  self.assertEqual(json.dumps(functions[114:],sort_keys=True),json.dumps(expected,sort_keys=True))
  with self.subTest(module='archived getAPI'):
   self.assert_parent_api(parent.decode(),[f['name'] for f in functions[:106]],signatures,meetings)
  start=parent.index(private[0])
  self.assert_shared_vm(parent[start:start+len(b'\n;\n'.join(private))].decode(),
   parent.split(b'var {ExtensionUtils}',1)[0].decode(), '\n;\n'.join(z.read(n).decode() for n in pages),meetings)
 parent_checks=r'''
const assert=require('node:assert/strict'),vm=require('node:vm');
const {source,legacy,signatures}=input,io=[];
function archive(resolveBox){
const event={};
const env={URL,Services:{appinfo:{version:'162.0'},vc:{compare:()=>-1}},
 ChromeUtils:{importESModule:()=>({ExtensionUtils:{ExtensionError:Error},
 ExtensionCommon:{ExtensionAPI:class{},EventManager:class{
  constructor({register}){event.addListener=fn=>{assert.equal(typeof fn,'function');register({async:async(...args)=>fn(...args)});};}
  api(){return event;}
 }}})}};
let code=source;
if(resolveBox){
 env.resolveBox=resolveBox;
 code=source.replace('const resolveSharedPeriod=calendarDirectory;','const resolveSharedPeriod=resolveBox;');
}
vm.runInNewContext(code,env,{filename:'api.js'});
const parent=new env.ewsReader();
for(const name of ['ensure','init','meetCall','call','syncFor'])parent[name]=()=>{io.push(name);throw Error(name);};
const api=parent.getAPI({callOnClose(){}});
return {parent,api,event};
}
const {parent,api,event}=archive();
assert.deepEqual(Reflect.ownKeys(api),['ewsReader']);
const reader=api.ewsReader,text=fn=>Function.prototype.toString.call(fn);
assert.equal(reader.onBindingsChanged,event);
// Pre-B12: names in schema order and the complete source of each public function.
const old=legacy.map(name=>[name,text(reader[name])]);
assert.equal(require('node:crypto').createHash('sha256').update(JSON.stringify(old)).digest('hex'),
 'b6dbfb1ad8b06020ef86deb7bd97bba67d3b1c78a9cbafdc2c74c7ff861da78a');
const keys=Reflect.ownKeys(reader);
const additions=[{'name': 'contentInspect', 'type': 'function', 'async': true, 'parameters': [{'name': 'key', 'type': 'string'}, {'name': 'id', 'type': 'string'}, {'name': 'revision', 'type': 'string'}]}, {'name': 'contentRead', 'type': 'function', 'async': true, 'parameters': [{'name': 'key', 'type': 'string'}, {'name': 'id', 'type': 'string'}, {'name': 'revision', 'type': 'string'}, {'name': 'list', 'type': 'string'}, {'name': 'index', 'type': 'integer'}]}, {'name': 'contentStage', 'type': 'function', 'async': true, 'parameters': [{'name': 'key', 'type': 'string'}, {'name': 'id', 'type': 'string'}, {'name': 'revision', 'type': 'string'}, {'name': 'list', 'type': 'string'}, {'name': 'kind', 'type': 'string'}, {'name': 'value', 'type': 'string'}]}, {'name': 'contentReconcile', 'type': 'function', 'async': true, 'parameters': [{'name': 'key', 'type': 'string'}, {'name': 'id', 'type': 'string'}]}, {'name': 'seriesStage', 'type': 'function', 'async': true, 'parameters': [{'name': 'key', 'type': 'string'}, {'name': 'id', 'type': 'string'}, {'name': 'revision', 'type': 'string'}, {'name': 'kind', 'type': 'string'}, {'name': 'value', 'type': 'string'}]}, {'name': 'seriesReconcile', 'type': 'function', 'async': true, 'parameters': [{'name': 'key', 'type': 'string'}, {'name': 'id', 'type': 'string'}]}, {'name': 'changeCommit', 'type': 'function', 'async': true, 'parameters': [{'name': 'token', 'type': 'string'}]}, {'name': 'changeDiscard', 'type': 'function', 'async': true, 'parameters': [{'name': 'token', 'type': 'string'}]}];
for(const fn of additions){assert.equal(reader[fn.name].length,fn.parameters.length);assert.match(text(reader[fn.name]),/writeRestricted\(\)/);}
assert.deepEqual(keys.filter(k=>!legacy.includes(k)).sort(),[...Object.keys(signatures),...additions.map(f=>f.name),'onBindingsChanged'].sort());
assert.equal(keys.length,legacy.length+Object.keys(signatures).length+additions.length+1);
for(const [name,fields] of Object.entries(signatures)){
 const {value}=Object.getOwnPropertyDescriptor(reader,name);
 assert.equal(value.length,fields.length,name);
 const arrow=text(value),declaration=new RegExp(`\\b${name}\\s*:\\s*`).exec(text(parent.getAPI));
 const args=name==='sharedClose'?fields:[...fields,'...extra'];
 assert.equal(arrow.split('=>',1)[0].replace(/\s/g,''),`async(${args.join(',')})`,name);
 assert.ok(declaration&&text(parent.getAPI).startsWith(arrow,declaration.index+declaration[0].length),name);
}
(async()=>{
 for(const mode of ['single','compare']){
  assert.equal(await reader.sharedSelect('ews-reader://mailbox/'+'a'.repeat(64),mode),false);
  assert.equal(await reader.sharedList(),null);
  assert.equal(await reader.sharedLoad(1,1,'a',mode==='single'?'':'b','2024-01-01T00:00:00.000Z','2024-02-01T00:00:00.000Z'),null);
  assert.equal(await reader.sharedCancel(1,1),false);
  assert.equal(await reader.sharedClose(),undefined);
  assert.deepEqual(io,[]);
 }
 await checkMeetings(...structuredClone(input.meetings),parent,reader);
 for(const kind of ['single','compare']){
  async function run(late,step,side){
   const box=mailboxFixture();
   box.step=step;box.side=side;
   const fresh=archive(key=>key===box.key?box.value:null);
   await checkMeetings(...structuredClone(input.meetings),fresh.parent,fresh.api.ewsReader,box,kind,late);
  }
  await run();
  for(const side of (kind==='compare'?['a','b']:['a'])){
   for(let step=1;step<=(kind==='compare'?6:3);step++){
    for(const late of ['notify','settle'])await run(late,step,side);
   }
  }
 }
 process.stdout.write('closed');
})().catch(error=>{console.error(error);process.exitCode=1;});
function mailboxFixture(){
 const service='https://mail.dept.invalid/EWS/Exchange.asmx',reader='reader@dept.invalid';
 const rows=[{key:'a',service,reader,owner:'owner@dept.invalid',id:'Cal&1',gen:7},
  {key:'b',service,reader,owner:'second@dept.invalid',id:'Cal&2',gen:8}];
 const box={key:'ews-reader://mailbox/'+'b'.repeat(64),reads:[],allowed:true};
 const sources=rows.map(({key,...live},i)=>({
  parser,binding:()=>live,evidence:()=>({...live,allowed:box.allowed&&box.revoked!==key}),
  getFolder(...args){
   box.reads.push([key,'GetFolder',...args]);
   if(box.reads.length===box.denyAt)return (i?cases.denied2:fixtures[1])[0];
   const reply=(i?cases.folder2:fixtures[0])[0];
   return box.hold&&box.reads.length===box.step?box.hold(reply):reply;
  },
  findItem(...args){
   box.reads.push([key,'FindItem',...args]);
   const reply=cases[box.reply[i]][0];
   return box.hold&&box.reads.length===box.step?box.hold(reply):reply;
  }
 }));
 box.value={service,reader,generation:1,catalog:{generation:1,rows},sources,
  visible:[{key:'b',label:'B'},{key:'a',label:'A'}]};
 return box;
}
'''
 meetings_dom=r'''
function meetingsDOM(nodes,writes,insertions=[]){
 const ids=new Map(),all=[],$=id=>ids.get(id)??null;
 const document=new EventTarget();
 class Element extends EventTarget{
  constructor(tag,a={}){
   super();this.tag=tag;this.ownerDocument=document;this.attrs=a;this.children=[];this.dataset={};
   this.id=a.id;this.value=a.value??'';this.type=a.type;this.textContent='';
   this.classList={toggle(){}};this.selectedOptions=[];this.tBodies=[{replaceChildren(){}}];
   for(const flag of ['hidden','checked','disabled','open'])this[flag]=flag in a;
  }
  reset(){}
  remove(){
   if(this.parentElement)this.parentElement.children=this.parentElement.children.filter(n=>n!==this);
   this.parentElement=null;
  }
  setAttribute(k,v){this.attrs[k]=String(v);}
  getAttribute(k){return this.attrs[k]??null;}
  removeAttribute(k){delete this.attrs[k];}
  appendChild(n){this.append(n);return n;}
  append(...items){for(const n of items){
   if(n.parentElement)n.parentElement.children=n.parentElement.children.filter(c=>c!==n);
   n.parentElement=this;this.children.push(n);
   if(this.tag==='ul')insertions.push(n.textContent);
   if(this.tag==='select'&&(this.children.length===1||'selected' in n.attrs))this.value=n.value;
  }}
  get textContent(){return this.text+this.children.map(n=>n.textContent).join('');}
  set textContent(value){if(value)writes.push(String(value));this.children=[];this.text=value;}
  replaceChildren(...items){this.textContent='';this.append(...items);}
  contains(n){return n===this||this.children.some(c=>c.contains(n));}
  focus(){if(!this.disabled)document.activeElement=this;}
  querySelectorAll(tag){return this.children.filter(n=>n.tag===tag);}
  fire(type){const e=new Event(type);this.dispatchEvent(e);this['on'+type]?.(e);}
 }
 document.getElementById=$;document.createElement=t=>new Element(t);
 for(const [tag,a,p] of nodes){
  const node=new Element(tag,a);all.push(node);
  if(a.id)ids.set(a.id,node);
  if(tag==='body')document.body=document.activeElement=node;
  if(p!==null)all[p].append(node);
 }
 document.querySelectorAll=q=>all.filter(n=>q===n.tag||q==='#controls input,#controls select,#controls textarea'&&
  ['input','select','textarea'].includes(n.tag)&&$('controls').contains(n));
 return {document,$};
}
'''
 def assert_parent_api(self,source,legacy,signatures,meetings):
  runner=self.fixture_parser+self.meetings_dom+self.parent_checks+r'''
async function checkMeetings(nodes,scripts,parent,reader,box,kind,late){
 const key='ews-reader://mailbox/'+'b'.repeat(64),calls=[],startup=[];
 const block=name=>()=>{io.push(name);throw Error(name);};
 // Only local mailbox discovery is synthetic. Use the actual inspect and shared methods.
 parent.ensure=()=>startup.push('ensure');
 parent.inspectCalendars=()=>{startup.push('inspect');return {calendars:[{key,mail:'reader@dept.invalid'}]};};
 const notifications=[],writes=[],insertions=[];
 let pending;
 const client={onBindingsChanged:{addListener(fn){
  reader.onBindingsChanged.addListener((...args)=>{notifications.push(args);return fn(...args);});
 }}};
 for(const name of legacy)client[name]=block(name);
 for(const name of ['inspect',...Object.keys(signatures)])client[name]=async(...args)=>{
  calls.push([name,...args]);
  const result=reader[name](...args);
  if(name==='sharedLoad')pending=result;
  return structuredClone(await result);
 };
 const {document,$}=meetingsDOM(nodes,writes,insertions);
 const page=vm.createContext({document,location:{hash:''},browser:{ewsReader:client},URL,structuredClone,setTimeout,clearTimeout,
  window:new EventTarget(),fetch:block('fetch'),XMLHttpRequest:class{constructor(){block('XHR')();}}});
 for(const [filename,code] of scripts)vm.runInContext(code,page,{filename});
 const tick=()=>new Promise(resolve=>setImmediate(resolve));
 await tick();
 assert.deepEqual(startup,['ensure','inspect']);assert.deepEqual(calls.splice(0),[['inspect']]);
 assert.deepEqual(io,[]);assert.equal($('status').textContent,'');
 assert.equal($('owner').value,key);assert.equal($('newForm').hidden,false);
 parent.ensure=block('ensure');parent.inspectCalendars=block('inspectCalendars');
 const toggle=$('sharedToggle'),region=$('sharedRegion'),root=$('sharedRoot');
 assert.ok(toggle&&region&&region.contains(root),'missing shared calendar controls');
 assert.equal(parent.bindingObservers?.size,1);
 const expanded=open=>{
  assert.equal(toggle.disabled,false);assert.equal(toggle.hidden,false);
  assert.equal(toggle.getAttribute('aria-expanded'),String(open));assert.equal(region.hidden,!open);
 };
 expanded(false);toggle.fire('click');await tick();expanded(true);
 const [mode,body]=root.children;
 assert.deepEqual(root.children.map(n=>n.tag),['select','div','p']);
 assert.ok(root.children[2].textContent.startsWith('Только занятость.'));
 assert.equal(root.children[2].hidden,!box);
 assert.deepEqual(mode.children.map(n=>n.value),['single','compare']);
 if(box){
  const compare=kind==='compare',opening=compare?2:1;
  assert.deepEqual(calls.splice(0),[['sharedSelect',key,'single'],['sharedList']]);
  if(compare){
   mode.value=kind;mode.fire('change');await tick();
   assert.deepEqual(calls.splice(0),[['sharedSelect',key,kind],['sharedList']]);
  }
  const fields=tag=>body.children.filter(n=>n.tag===tag),selects=fields('select');
  assert.equal(selects.length,compare?2:1);
  for(const [i,s] of selects.entries()){
   assert.deepEqual(s.children.map(n=>n.textContent),['B','A']);
   s.selectedIndex=1-i;s.fire('change');
  }
  const button=fields('button').find(n=>n.textContent==='Загрузить');
  const start='2024-01-01T00:00:00.000Z',month='2024-02-01T00:00:00.000Z';
  function trace(i,end){
   const request=(op,xml)=>[i?'b':'a',op,'https://mail.dept.invalid/EWS/Exchange.asmx','reader@dept.invalid',i?8:7,xml];
   const folder=`<t:FolderId Id="Cal&amp;${i+1}"/>`;
   const get=request('GetFolder','<m:GetFolder><m:FolderShape><t:BaseShape>IdOnly</t:BaseShape>'+
    '<t:AdditionalProperties><t:FieldURI FieldURI="folder:FolderClass"/><t:FieldURI FieldURI="folder:EffectiveRights"/>'+
    `</t:AdditionalProperties></m:FolderShape><m:FolderIds>${folder}</m:FolderIds></m:GetFolder>`);
   const find=request('FindItem','<m:FindItem Traversal="Shallow"><m:ItemShape><t:BaseShape>IdOnly</t:BaseShape>'+
    '<t:AdditionalProperties><t:FieldURI FieldURI="item:ParentFolderId"/><t:FieldURI FieldURI="calendar:Start"/>'+
    '<t:FieldURI FieldURI="calendar:End"/><t:FieldURI FieldURI="calendar:IsCancelled"/>'+
    '<t:FieldURI FieldURI="calendar:LegacyFreeBusyStatus"/></t:AdditionalProperties></m:ItemShape>'+
    `<m:CalendarView MaxEntriesReturned="1000" StartDate="${start}" EndDate="${end}"/>`+
    `<m:ParentFolderIds>${folder}</m:ParentFolderIds></m:FindItem>`);
   return [get,find,get];
  }
  let action=0;
  const waiting=compare?'Загрузка…':'Проверка…';
  function history(lines){
   assert.deepEqual(insertions,lines);
   assert.doesNotMatch(writes.join('\n'),/private|Cal(?:&|&amp;)[12]|@dept\.invalid|Subject|ItemId/i);
   assert.deepEqual(writes.filter(s=>s.includes(' — ')&&s.includes('T')),lines);
  }
  function click(){
   writes.length=insertions.length=0;pending=undefined;
   button.fire('click');
   assert.ok(pending);
   assert.deepEqual(fields('ul')[0].children,[]);
  }
  async function load(reply,status,lines,day=false,denyAt=0){
   const end=day?'2024-01-02T00:00:00.000Z':month;
   box.reply=reply;box.denyAt=denyAt;
   for(const [i,d] of fields('input').entries()){
    const value=i&&!day?'2024-01-31':'2024-01-01';
    if(d.value!==value){d.value=value;d.fire('input');}
   }
   assert.deepEqual(calls,[]);assert.deepEqual(box.reads,[]);assert.equal(button.disabled,false);
   click();await tick();expanded(true);
   assert.deepEqual(calls.splice(0),[['sharedLoad',opening,++action,'a',compare?'b':'',start,end],['sharedList']]);
   const expected=trace(0,end).concat(compare?trace(1,end):[]);
   if(status==='Данные не подтверждены'){
    expected.length=denyAt||expected.length-1;
    assert.equal(await pending,null);
    assert.deepEqual(writes,[...(compare?['A','B']:['A']),'Нажмите «Загрузить»',waiting,status]);
   }
   history(lines);assert.deepEqual(notifications,[]);
   assert.deepEqual(box.reads.splice(0),expected);assert.deepEqual(io,[]);
   assert.equal(body.children.find(n=>n.getAttribute('role')==='status').textContent,status);
   assert.deepEqual(fields('ul')[0].children.map(n=>n.textContent),lines);
   assert.doesNotMatch(root.textContent,/private|Cal&[12]|@dept\.invalid/);
  }
  const ok=compare?'Пересечения (UTC)':'Подтверждённые интервалы (UTC)';
  const first=compare?'2024-01-01T04:00:00.000Z — 2024-01-01T06:00:00.000Z':
   '2024-01-01T00:00:00.000Z — 2024-01-01T06:00:00.000Z';
  const lines=compare?[first]:[first,'2024-01-31T23:00:00.000Z — 2024-02-01T00:00:00.000Z'];
  if(late){
   await load(['many','cross'],ok,lines);
   let signal;
   const started=new Promise(resolve=>{signal=resolve;});
   box.hold=reply=>new Promise(resolve=>signal(()=>resolve(reply)));
   click();
   const done=pending,release=await Promise.race([started,done.then(()=>null)]);
   assert.equal(typeof release,'function');
   const prefix=trace(0,month).concat(compare?trace(1,month):[]).slice(0,box.step);
   const request=['sharedLoad',opening,++action,'a',compare?'b':'',start,month];
   const progress=[...(compare?['A','B']:['A']),'Нажмите «Загрузить»',waiting];
   const scenario=`${kind} ${late} ${box.side}@${box.step}`;
   assert.deepEqual(calls,[request]);assert.deepEqual(box.reads,prefix,scenario);
   expanded(true);history([]);assert.deepEqual(writes,progress);
   box.revoked=box.side;
   function closed(){
    expanded(false);assert.deepEqual(body.children,[]);assert.equal(body.textContent,'');
    assert.deepEqual(notifications,[[]],scenario);
    assert.deepEqual(calls,[request,['sharedCancel',opening,action],['sharedClose']],scenario);
    assert.deepEqual(box.reads,prefix,scenario);assert.deepEqual(io,[]);
    history([]);assert.deepEqual(writes,compare?[...progress,'Доступ не настроен']:progress,scenario);
   }
   if(late==='notify'){
    assert.equal(await reader.sharedList(),null);await tick();closed();
    box.revoked=null;
   }
   release();assert.equal(await done,null);await tick();closed();
   box.revoked=null;
   assert.equal(await reader.sharedList(),null);
   assert.equal(await reader.sharedLoad(opening,action+1,'a',compare?'b':'',start,month),null);
   await tick();closed();return;
  }
  await load(['day','cross'],ok,[first],true);
  await load(['many','cross'],ok,lines);
  await load(compare?['many','partial2']:['partial'],'Данные не подтверждены',[]);
  await load(compare?['many','private2']:['detailSecond'],'Данные не подтверждены',[]);
  await load(compare?['many','sensitive2']:['sensitive'],'Данные не подтверждены',[]);
  // Read=false on the initial check or recheck, with local evidence still valid.
  for(const stop of compare?[1,3,4,6]:[1,3]){
   await load(['many','cross'],ok,lines);
   await load(['many','cross'],'Данные не подтверждены',[],false,stop);
  }
  await load(['empty','empty'],compare?'В выбранном периоде нет пересечений':'Подтверждено: в выбранном периоде нет интервалов',[]);
  await load(['many','cross'],ok,lines);
  writes.length=insertions.length=0;
  box.allowed=false;
  assert.equal(await reader.sharedList(),null);await tick();expanded(false);
  assert.deepEqual(notifications,[[]]);
  assert.deepEqual(body.children,[]);assert.equal(body.textContent,'');
  assert.equal(await reader.sharedLoad(opening,action+1,'a',compare?'b':'',start,month),null);
  box.allowed=true;
  assert.equal(await reader.sharedList(),null);
  assert.equal(await reader.sharedLoad(opening,action+2,'a',compare?'b':'',start,month),null);
  await tick();expanded(false);history([]);
  assert.deepEqual(notifications,[[]]);assert.equal(body.textContent,'');
  assert.deepEqual(calls,[['sharedClose']]);assert.deepEqual(box.reads,[]);assert.deepEqual(io,[]);
  return;
 }
 function denied(kind){
  assert.deepEqual(calls.splice(0),[['sharedSelect',key,kind]]);
  assert.equal(body.textContent,'Доступ не настроен');assert.equal(body.children.length,0);
  assert.deepEqual(io,[]);
 }
 denied('single');mode.value='compare';mode.fire('change');await tick();denied('compare');
 toggle.fire('click');await tick();expanded(false);
 assert.deepEqual(calls,[['sharedClose']]);assert.deepEqual(io,[]);
}
'''
  fixtures,cases=self.shared_fixtures()
  payload=json.dumps(dict(source=source,legacy=legacy,signatures=signatures,meetings=meetings,fixtures=fixtures,cases=cases))
  result=subprocess.run(['node','-'],input='const input='+payload+';\n'+runner,
   encoding='utf8',stdout=subprocess.PIPE,check=True,timeout=30)
  self.assertEqual(result.stdout,'closed')
 def shared_fixtures(self):
  def element(node):
   if node.nodeType!=node.ELEMENT_NODE:return dict(nodeType=node.nodeType,textContent=node.data)
   nodes=[element(c) for c in node.childNodes if c.nodeType in (c.ELEMENT_NODE,c.TEXT_NODE,c.CDATA_SECTION_NODE)]
   return dict(nodeType=node.nodeType,namespaceURI=node.namespaceURI,localName=node.localName,
    attributes=[dict(namespaceURI=a.namespaceURI,localName=a.localName,value=a.value) for a in node.attributes.values()],
    childNodes=nodes,textContent=''.join(c['textContent'] for c in nodes))
  def envelope(body):
   xml=f'''<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/"
    xmlns:m="http://schemas.microsoft.com/exchange/services/2006/messages"
    xmlns:t="http://schemas.microsoft.com/exchange/services/2006/types">
    <s:Body>{body}</s:Body></s:Envelope>'''
   return xml,element(parseString(xml).documentElement)
  def response(read,status='Success',code='NoError',folder='Cal&amp;1'):
   return envelope(f'''<m:GetFolderResponse><m:ResponseMessages><m:GetFolderResponseMessage ResponseClass="{status}">
    <m:ResponseCode>{code}</m:ResponseCode><m:Folders><t:CalendarFolder>
    <t:FolderId Id="{folder}"/><t:FolderClass>IPF.Appointment</t:FolderClass>
    <t:EffectiveRights><t:Read>{read}</t:Read></t:EffectiveRights>
    </t:CalendarFolder></m:Folders></m:GetFolderResponseMessage></m:ResponseMessages></m:GetFolderResponse>''')
  fixtures=[response('true'),response('false'),response('true','Error','ErrorAccessDenied')]
  row='''<t:CalendarItem><t:ItemId Id="one"/><t:ParentFolderId Id="Cal&amp;1"/>
   <t:Start>2024-01-31T00:00:00Z</t:Start><t:End>2024-02-01T00:00:00Z</t:End>
   <t:IsCancelled>false</t:IsCancelled><t:LegacyFreeBusyStatus>Bu<![CDATA[sy]]></t:LegacyFreeBusyStatus></t:CalendarItem>'''
  def find(items=row,count=1,complete='true'):
   return envelope(f'''<m:FindItemResponse><m:ResponseMessages><m:FindItemResponseMessage ResponseClass="Success">
    <m:ResponseCode>NoError</m:ResponseCode><m:RootFolder TotalItemsInView="{count}" IncludesLastItemInRange="{complete}">
    <t:Items>{items}</t:Items></m:RootFolder></m:FindItemResponseMessage></m:ResponseMessages></m:FindItemResponse>''')
  cases=dict(ok=find(),empty=find('',0),partial=find(complete='false'),missing=find(count=2),
   foreign=find(row.replace('Cal&amp;1','other')),subject=find(row.replace('<t:Start>','<t:Subject>x</t:Subject><t:Start>')),
   text=find('x'+row),cdata=find(row+'<![CDATA[x]]>'))
  def item(key,start,end):
   return row.replace('Id="one"',f'Id="{key}"').replace('2024-01-31T00',start).replace('2024-02-01T00',end)
  left=item('left','2023-12-31T23','2024-01-01T03')
  overlap=item('middle','2024-01-01T02','2024-01-01T05')
  touch=item('touch','2024-01-01T05','2024-01-01T06')
  right=item('right','2024-01-31T23','2024-02-01T02')
  cases.update(many=find(right+touch+left+overlap,4),badSecond=find(left+overlap.replace('Cal&amp;1','other'),2),
   detailSecond=find(left+overlap.replace('<t:Start>','<t:Subject>private</t:Subject><t:Start>'),2))
  second=item('two','2024-01-15T09','2024-01-15T11').replace('Cal&amp;1','Cal&amp;2')
  cases.update(folder2=response('true',folder='Cal&amp;2'),items2=find(second),partial2=find(second,complete='false'))
  cases.update(cross=find(item('cross','2024-01-01T04','2024-01-01T08').replace('Cal&amp;1','Cal&amp;2')),
   denied2=response('false',folder='Cal&amp;2'))
  cases.update(folder3=response('true',folder='Cal&amp;3'),items3=find(second.replace('Cal&amp;2','Cal&amp;3')))
  private='<t:Sensitivity>Private</t:Sensitivity><t:Start>'
  cases.update(sensitive=find(left+overlap.replace('<t:Start>',private),2),
   sensitive2=find(second.replace('<t:Start>',private)))
  cases.update(day=find(touch+left+overlap,3),
   private2=find(second.replace('<t:Start>','<t:Subject>private</t:Subject><t:Start>')))
  def file_item(ck,selected,detail='',*,kind='FileAttachment',inline='false'):
   rows=''.join(f'''<t:{tag}><t:AttachmentId Id="{key}"/><t:Name>same.txt</t:Name>
    <t:ContentType>text/plain</t:ContentType><t:Size>7</t:Size><t:IsInline>{flag}</t:IsInline>
    </t:{tag}>''' for key,tag,flag in ((selected,kind,inline),('first','FileAttachment','false')))
   return envelope(f'''<m:GetItemResponse><m:ResponseMessages><m:GetItemResponseMessage ResponseClass="Success">
    <m:ResponseCode>NoError</m:ResponseCode><m:Items><t:CalendarItem>
    <t:ItemId Id="event&amp;1" ChangeKey="{ck}"/>{detail}<t:HasAttachments>true</t:HasAttachments>
    <t:Attachments>{rows}</t:Attachments></t:CalendarItem></m:Items>
    </m:GetItemResponseMessage></m:ResponseMessages></m:GetItemResponse>''')
  cases.update(files=file_item('v1','second'),newVersion=file_item('v2','second'),replaced=file_item('v1','other'))
  cases.update(inlineFile=file_item('v1','second',inline='true'),
   nestedItem=file_item('v1','second',kind='ItemAttachment'),oldInline=file_item('v0','second',inline='true'))
  card_detail='''<t:ParentFolderId Id="Cal&amp;1"/><t:CalendarItemType>Single</t:CalendarItemType>
   <t:IsMeeting>false</t:IsMeeting><t:IsCancelled>false</t:IsCancelled><t:IsAllDayEvent>false</t:IsAllDayEvent>
   <t:Start>2028-01-01T10:00:00Z</t:Start><t:End>2028-01-01T11:00:00Z</t:End>'''
  cases['card']=file_item('v1','second',card_detail)
  cases['textCard']=file_item('v1','second',card_detail+'<t:Body BodyType="Text" IsTruncated="false">Исходный текст</t:Body>')
  cases['best']=file_item('v1','second',card_detail+'''<t:Organizer><t:Mailbox><t:EmailAddress>owner@dept.invalid</t:EmailAddress>
   <t:RoutingType>SMTP</t:RoutingType></t:Mailbox></t:Organizer>
   <t:EffectiveRights><t:Read>true</t:Read><t:Modify>false</t:Modify></t:EffectiveRights>
   <t:Body BodyType="HTML" IsTruncated="false">&lt;img src="cid:private"&gt;</t:Body>''')
  def attachment(key,ck,data):
   return envelope(f'''<m:GetAttachmentResponse><m:ResponseMessages><m:GetAttachmentResponseMessage ResponseClass="Success">
    <m:ResponseCode>NoError</m:ResponseCode><m:Attachments><t:FileAttachment>
    <t:AttachmentId Id="{key}" RootItemId="event&amp;1" RootItemChangeKey="{ck}"/>
    <t:Name>same.txt</t:Name><t:ContentType>text/plain</t:ContentType><t:Size>7</t:Size><t:IsInline>false</t:IsInline>
    <t:Content>{b64encode(data).decode('ascii')}</t:Content></t:FileAttachment></m:Attachments>
    </m:GetAttachmentResponseMessage></m:ResponseMessages></m:GetAttachmentResponse>''')
  cases.update(first=attachment('first','v1',b'\x00first\xff'),second=attachment('second','v1',b'\x80second'),
   changedFile=attachment('second','v2',b'\x80second'))
  def series_item(key,ck,kind,extra):
   return envelope(f'''<m:GetItemResponse><m:ResponseMessages><m:GetItemResponseMessage ResponseClass="Success">
    <m:ResponseCode>NoError</m:ResponseCode><m:Items><t:CalendarItem>
    <t:ItemId Id="{key}" ChangeKey="{ck}"/><t:ParentFolderId Id="calendar"/>
    <t:CalendarItemType>{kind}</t:CalendarItemType><t:UID>series</t:UID>
    <t:Organizer><t:Mailbox><t:EmailAddress>owner@dept.invalid</t:EmailAddress></t:Mailbox></t:Organizer>
    <t:IsMeeting>true</t:IsMeeting><t:IsCancelled>false</t:IsCancelled><t:IsAllDayEvent>false</t:IsAllDayEvent>
    <t:Start>2028-01-01T10:00:00Z</t:Start><t:End>2028-01-01T11:00:00Z</t:End>{extra}
    </t:CalendarItem></m:Items></m:GetItemResponseMessage></m:ResponseMessages></m:GetItemResponse>''')
  cases['instance']=series_item('row','v1','Occurrence','<t:RecurrenceId>2028-01-01T10:00:00Z</t:RecurrenceId><t:SeriesId Id="master"/>')
  cases['master']=series_item('master','v2','RecurringMaster','''<t:Recurrence>
   <t:DailyRecurrence><t:Interval>1</t:Interval></t:DailyRecurrence>
   <t:NoEndRecurrence><t:StartDate>2028-01-01</t:StartDate></t:NoEndRecurrence></t:Recurrence>
   <t:ModifiedOccurrences><t:Occurrence><t:OriginalStart>2028-01-02T10:00:00Z</t:OriginalStart>
   <t:Start>2028-01-02T11:00:00Z</t:Start></t:Occurrence></t:ModifiedOccurrences>
   <t:DeletedOccurrences><t:DeletedOccurrence><t:Start>2028-01-03T10:00:00Z</t:Start></t:DeletedOccurrence></t:DeletedOccurrences>''')
  return fixtures,cases
 fixture_parser='''
const {fixtures,cases}=input;
function dom(node){
 node.getAttribute=name=>node.attributes.find(a=>!a.namespaceURI&&a.localName===name)?.value??null;
 node.getAttributeNS=(ns,name)=>node.attributes.find(a=>a.namespaceURI===ns&&a.localName===name)?.value??null;
 node.children=node.childNodes.filter(c=>c.nodeType===1).map(dom);
 return node;
}
const parser={parseFromString(xml,type){
 if(type!=='application/xml') throw Error(type);
 return {documentElement:dom([...fixtures,...Object.values(cases)].find(([text])=>text===xml)[1])};
}};
'''
 def assert_shared_vm(self,source,runtime,panel,meetings):
  fixtures,cases=self.shared_fixtures()
  runner=self.fixture_parser+self.meetings_dom+'''
const {source,runtime,panel,sessionSource}=input;
const scope=Object.create(null);
scope.URL=URL;
require('node:vm').runInNewContext(source,scope);
const id='Cal&1', query=scope.SharedFolderQuery.byId;
const parse=(i,key=id)=>scope.SharedFolderResponse.parse(parser,fixtures[i][0],key);
const assert=require('node:assert/strict');
const vm=require('node:vm'),parent={URL},page={};
vm.runInNewContext(runtime,parent);
assert.deepEqual(Reflect.ownKeys(parent.makeEwsRuntime(URL)).sort(),['Ews','OccurrenceController','OrganizerController','cacheSync','createSharedPeriod']);
assert.equal(parent.SharedCalendarUnion,undefined);
assert.equal(parent.SharedCalendarRead,undefined);
assert.equal(parent.SharedPeriodAction,undefined);
assert.equal(parent.SharedCompareAction,undefined);
assert.equal(parent.RecurrenceExceptions,undefined);
assert.equal(parent.RecurrenceMasterView,undefined);
for(const name of ['RecurrenceMasterCard','RecurrenceMasterPort','RecurrenceMasterCardUI'])
 assert.equal(Object.hasOwn(parent,name),false,name);
async function checkPersonalFiles(){
 for(const part of ['Query','Metadata','Response','Check','Recheck','Read','Choice','Session','SessionPort','Owner','ChoiceUI','Preview','PreviewUI'])
  for(const context of [parent,page])assert.equal(context['PersonalFile'+part],undefined);
 // Expose only the archived recheck in an isolated copy of the factory.
 const probe={URL};
 vm.runInNewContext(runtime.replace('return {Ews,OrganizerController,','return {PersonalFileRecheck,Ews,OrganizerController,'),probe);
 const {PersonalFileRecheck}=probe.makeEwsRuntime(URL);
 const binding={mailboxKey:'box',itemId:'event&1',changeKey:'v1',personal:true,complete:true};
 const opened={...binding,attachments:['first','second'].map(id=>({id,kind:'file',inline:false,name:'same.txt',size:7,type:'text/plain'}))};
 const xml='<?xml version="1.0" encoding="utf-8"?><s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" '+
  'xmlns:m="http://schemas.microsoft.com/exchange/services/2006/messages" xmlns:t="http://schemas.microsoft.com/exchange/services/2006/types">'+
  '<s:Header><t:RequestServerVersion Version="Exchange2010_SP2"/><t:TimeZoneContext><t:TimeZoneDefinition Id="UTC"/></t:TimeZoneContext></s:Header>'+
  '<s:Body><m:GetItem><m:ItemShape><t:BaseShape>IdOnly</t:BaseShape><t:AdditionalProperties>'+
  '<t:FieldURI FieldURI="item:HasAttachments"/><t:FieldURI FieldURI="item:Attachments"/>'+
  '</t:AdditionalProperties></m:ItemShape><m:ItemIds><t:ItemId Id="event&amp;1"/></m:ItemIds></m:GetItem></s:Body></s:Envelope>';
 for(const mode of ['files','newVersion','replaced','closed']){
  const calls=[];
  function source(...args){calls.push(['source',...args]);return mode==='closed'?null:{...binding,generation:1,canRead:true};}
  async function getItem(...args){calls.push(['GetItem',...args]);return cases[mode][0];}
  assert.equal(await PersonalFileRecheck(opened,'second',source,getItem,parser),mode==='files',mode);
  assert.deepEqual(calls,mode==='closed'?[['source']]:[['source'],['GetItem',xml],['source']],mode);
 }
 await checkFileChoice(binding,opened,xml);
 await checkFilePreview(opened);
 await checkFilePreview(opened,true);
}
async function checkFilePreview(opened,noncanonical=false){
 const probe={URL};
 vm.runInNewContext(runtime.replace('return {Ews,OrganizerController,','return {PersonalFilePreview,Ews,OrganizerController,'),probe);
 const {PersonalFilePreview}=probe.makeEwsRuntime(URL);
 assert.equal(typeof PersonalFilePreview,'function');
 const snapshot=structuredClone(opened),{mailboxKey:key,itemId:id,attachments}=snapshot;
 // Одно имя, разные размеры: удаление первой строки вместо второй видно в DOM.
 attachments[1].size=9;
 // Полноширинная буква в снимке: в кнопке и в «До» ожидаем одну подпись B28.
 if(noncanonical)attachments[1].name='ｓame.txt';
 const original=structuredClone(snapshot),files=[{name:'same.txt',size:7},{name:'same.txt',size:9}];
 const cardFiles=attachments.map(({name,size})=>({name,size}));
 const proof={...snapshot,generation:1,canRead:true,canModify:true,snapshot};
 const [nodes,scripts]=structuredClone(input.meetings),writes=[],calls=[],events=[];
 const {document,$}=meetingsDOM(nodes,writes),window=new EventTarget();
 const start='2028-01-01T10:00:00Z',end='2028-01-01T11:00:00Z';
 const api={inspect:()=>({calendars:[{key,mail:owner}]}),
  personalList:()=>({key,rows:[{id,start,end,title:'План'}]}),
  personalInspect:()=>({owner,subject:'План',start,end,attachmentInfo:{partial:false,files:cardFiles}})};
 const reader=new Proxy(api,{get(target,name){
  if(name==='onBindingsChanged')return {addListener(){}};
  return async(...args)=>{calls.push([name,...args]);return structuredClone(target[name](...args));};
 }});
 const ctx=vm.createContext({document,window,location:{hash:''},browser:{ewsReader:reader},URL,structuredClone,setTimeout,clearTimeout});
 const views=[],bytes=Uint8Array.of(88,80,73);
 let session;
 for(const [filename,code] of scripts){
  if(filename!=='meetings.js'){vm.runInContext(code,ctx,{filename});continue;}
  assert.equal(ctx.PersonalFilePreview,undefined);
  ctx.adapter={mount:ctx.PersonalFilePreviewUI,open(...args){
   events.push(args);
   const current=session=PersonalFilePreview(proof,()=>proof);
   if(!current)return null;
   const files=structuredClone(current.list());
   if(files===null)return null;
   return {files,remove(index){events.push(index);return !!current.remove(index);},
    addLocal(...args){
     // Байты остаются у владельца: странице возвращается только признак успеха.
     const ok=!!current.add({kind:'file',inline:false,type:'text/plain',name:'Новый.txt',bytes});
     events.push(['addLocal',args,ok]);return ok;
    },
    view(){const result=structuredClone(current.view());views.push(structuredClone(result));return result;},
    cancel(){events.push('cancel');current.cancel();}};
  }};
  vm.runInContext(code.replace('const personalBrowser=bindPersonalBrowser();',
   'const personalBrowser=bindPersonalBrowser(...Array(13),adapter);'),ctx,{filename});
  delete ctx.adapter;
 }
 await new Promise(resolve=>setImmediate(resolve));
 await $('tabPersonal').onclick();await $('pList').onclick();
 $('pCandidate').value=id;await $('pCandidate').onchange();await $('pOpen').onclick();
 const expected=[['inspect'],['personalList',key,true],['personalInspect',key,id]];
 assert.deepEqual(calls,expected);assert.deepEqual(events,[]);
 assert.equal($('pDetail').hidden,false);
 const root=$('pBrowse').children.find(n=>n.children[0]?.textContent==='Предпросмотр изменений файлов');
 assert.ok(root);const [open]=root.children;
 const previewMark=writes.length;
 open.onclick();assert.deepEqual(events,[[key,id,owner]]);
 const [panel]=root.children,[,first,second]=panel.children;
 const labels=['№1: same.txt (7 Б)','№2: same.txt (9 Б)'];
 assert.deepEqual([first,second].map(n=>n.textContent),labels.map(s=>'Удалить '+s));
 second.onclick();
 const [before,after,cancel]=panel.children;
 assert.deepEqual([before,after].map(n=>[n.getAttribute('aria-label'),n.children[1].children.map(li=>li.textContent)]),
  [['До',labels],['После',[labels[0]]]]);
 assert.deepEqual(structuredClone(session.view()),{before:files,after:[files[0]]});
 assert.deepEqual(calls,expected);assert.equal(cancel.textContent,'Отмена');
 cancel.onclick();assert.equal(session.view(),null);
 assert.deepEqual(root.children,[open]);assert.equal(document.activeElement,open);
 assert.deepEqual(events,[[key,id,owner],1,'cancel']);assert.deepEqual(snapshot,original);
 function chooseAdd(allowed=true){
  open.onclick();
  const [panel]=root.children,[,first,second,add]=panel.children;
  assert.deepEqual([first,second].map(n=>n.textContent),labels.map(s=>'Удалить '+s));
  assert.equal(add.textContent,'Добавить тестовый файл');
  assert.equal(proof.canModify,true);
  proof.canModify=allowed;
  add.onclick();
  proof.canModify=true;
  assert.deepEqual(snapshot,original);assert.deepEqual(calls,expected);
  return panel;
 }
 function added(panel){
  const [before,after,cancel]=panel.children;
  assert.equal(before.getAttribute('aria-label'),'До',before.textContent);
  assert.deepEqual([before,after].map(n=>[n.getAttribute('aria-label'),n.children[1].children.map(li=>li.textContent)]),
   [['До',labels],['После',[...labels,'№3: Новый.txt (3 Б)']]]);
  assert.equal(cancel.textContent,'Отмена');assert.equal(document.activeElement,cancel);
  assert.equal(cancel.getAttribute('aria-description'),'Только предпросмотр. Выбрано: добавление файла. Файлов до: 2, после: 3. Изменения не сохраняются.');
  return cancel;
 }
 const undo=added(chooseAdd());
 const comparison={before:files,after:[...files,{name:'Новый.txt',size:3}]};
 assert.deepEqual(views,[{before:files,after:[files[0]]},comparison]);
 undo.onclick();assert.equal(session.view(),null);
 assert.equal(undo.getAttribute('aria-description'),null);
 assert.deepEqual(root.children,[open]);assert.equal(document.activeElement,open);

 const denied=chooseAdd(false);
 assert.deepEqual(denied.children.map(n=>n.textContent),['Предпросмотр недоступен.','Отмена']);
 const [status,back]=denied.children;
 assert.equal(status.getAttribute('role'),'status');assert.equal(session.view(),null);
 assert.equal(document.activeElement,back);assert.equal(back.getAttribute('aria-description'),null);
 back.onclick();assert.deepEqual(root.children,[open]);assert.equal(document.activeElement,open);

 const close=added(chooseAdd());
 window.dispatchEvent(new Event('pagehide'));
 assert.equal(session.view(),null);assert.equal(close.getAttribute('aria-description'),null);
 assert.equal($('pBrowse').contains(root),false);assert.deepEqual(root.children,[]);
 close.onclick();open.onclick();assert.deepEqual(root.children,[]);
 const binding=[key,id,owner];
 assert.deepEqual(events,[binding,1,'cancel',binding,['addLocal',[],true],'cancel',
  binding,['addLocal',[],false],'cancel',binding,['addLocal',[],true],'cancel']);
 assert.deepEqual(views,[{before:files,after:[files[0]]},comparison,comparison]);
 assert.deepEqual(snapshot,original);
 await new Promise(resolve=>setImmediate(resolve));assert.deepEqual(calls,expected);
 if(noncanonical)assert.ok(!writes.slice(previewMark).some(text=>text.includes(attachments[1].name)));
 assert.doesNotMatch(writes.join('|'),/AttachmentId|base64|first|second/);
 for(const marker of ['bytes',String(bytes),Buffer.from(bytes).toString('base64'),Buffer.from(bytes).toString()])
  assert.equal(writes.join('|').includes(marker),false,marker);
}
async function checkFileChoice(binding,snapshot,itemXml){
 const probe={URL};
 vm.runInNewContext(runtime.replace('return {Ews,OrganizerController,','return {PersonalFileChoice,Ews,OrganizerController,'),probe);
 const {PersonalFileChoice}=probe.makeEwsRuntime(URL);
 const hash=bytes=>require('node:crypto').createHash('sha256').update(bytes).digest('hex');
 const expected=[Buffer.from([0,...Buffer.from('first'),255]),Buffer.from([128,...Buffer.from('second')])];
 assert.notEqual(hash(expected[0]),hash(expected[1]));
 const proof={...binding,snapshot,generation:1,canRead:true},calls=[];
 let reply;
 const getItem=async(...args)=>{calls.push(['GetItem',...args]);return cases.files[0];};
 const getAttachment=async(...args)=>{calls.push(['GetAttachment',...args]);return cases[reply][0];};
 assert.equal(PersonalFileChoice(()=>null,getItem,parser,getAttachment).open(),null);
 const view=PersonalFileChoice(()=>proof,getItem,parser,getAttachment).open();
 assert.deepEqual(structuredClone(view.files),[{name:'same.txt',size:7},{name:'same.txt',size:7}]);
 assert.deepEqual(calls,[]);
 for(const [index,id,fixture] of [[0,'first','first'],[1,'second','second'],[1,'second','changedFile']]){
  reply=fixture;
  const fileXml=itemXml.slice(0,itemXml.indexOf('<m:GetItem>'))+
   `<m:GetAttachment><m:AttachmentIds><t:AttachmentId Id="${id}"/></m:AttachmentIds></m:GetAttachment></s:Body></s:Envelope>`;
  const result=await view.read(index);
  assert.deepEqual(calls.splice(0),[['GetItem',itemXml],['GetAttachment',fileXml]],fixture);
  if(fixture==='changedFile'){assert.equal(result,null);continue;}
  const bytes=Buffer.from(result.base64,'base64');
  assert.deepEqual(bytes,expected[index]);
  assert.equal(hash(bytes),hash(expected[index]));
  assert.deepEqual({...result},{name:'same.txt',type:'text/plain',size:7,base64:expected[index].toString('base64')});
 }
 await checkFilePort(binding,itemXml,expected,hash);
}
async function checkFilePort(binding,itemXml,expected,hash){
 const probe={URL};
 vm.runInNewContext(runtime.replace('return {Ews,OrganizerController,','return {PersonalFileSessionPort,Ews,OrganizerController,'),probe);
 const {PersonalFileSessionPort}=probe.makeEwsRuntime(URL);
 // cases.files lists second, first: index 1 must follow the opening, not the ID spelling.
 const fileXml=itemXml.slice(0,itemXml.indexOf('<m:GetItem>'))+
  '<m:GetAttachment><m:AttachmentIds><t:AttachmentId Id="first"/></m:AttachmentIds></m:GetAttachment></s:Body></s:Envelope>';
 const item=['GetItem',itemXml],order=[item,item,['GetAttachment',fileXml]];
 for(const mode of ['ok','revoke','missing']){
  const calls=[],received=[],notifications=[],key={...binding,generation:7},proof={...key,canRead:true};
  let signal;
  const started=new Promise(resolve=>{signal=resolve;});
  const port=PersonalFileSessionPort(key,()=>proof,(...args)=>{
   calls.push(['GetItem',...args]);return cases.files[0];
  },parser,(...args)=>{
   calls.push(['GetAttachment',...args]);
   if(mode==='revoke')return new Promise(resolve=>signal(()=>resolve(cases.first[0])));
   return cases.first[0];
  },mode==='missing'?undefined:(...args)=>received.push(structuredClone(args)));
  const visible=structuredClone(await port.open()),{opening}=visible;
  assert.deepEqual(visible,{opening:1,files:[{name:'same.txt',size:7},{name:'same.txt',size:7}]});
  assert.equal(await port.read(String(opening),1),false);
  assert.equal(await port.read(opening+1,1),false);
  assert.deepEqual(calls,[item]);assert.deepEqual(received,[]);
  assert.equal(port.watch(opening,(...args)=>notifications.push(args)),true);
  const pending=port.read(opening,1);
  if(mode==='revoke'){
   const release=await Promise.race([started,pending.then(()=>null)]);
   assert.equal(typeof release,'function');assert.deepEqual(calls,order);assert.deepEqual(received,[]);
   proof.canRead=false;release();
  }
  assert.equal(await pending,mode==='ok',mode);
  if(mode==='revoke'){
   proof.canRead=true;
   assert.equal(await port.read(opening,1),false);
  }
  assert.deepEqual(notifications,mode==='revoke'?[[]]:[]);
  assert.deepEqual(calls,mode==='missing'?[item]:order,mode);
  if(mode!=='ok'){assert.deepEqual(received,[]);continue;}
  assert.deepEqual(received,[[{name:'same.txt',size:7,type:'text/plain',base64:expected[0].toString('base64')}]]);
  assert.equal(hash(Buffer.from(received[0][0].base64,'base64')),hash(expected[0]));
 }
 await checkFileOwner(binding,order,expected[0],hash);
}
async function checkFileOwner(binding,order,bytes,hash){
 const probe={URL};
 vm.runInNewContext(runtime.replace('return {Ews,OrganizerController,','return {PersonalFileOwner,Ews,OrganizerController,'),probe);
 const {PersonalFileOwner,OccurrenceController}=probe.makeEwsRuntime(URL);
 const [[,itemXml]]=order,header=itemXml.slice(0,itemXml.indexOf('<m:GetItem>'));
 const folder=mail=>['GetFolder',header+'<m:GetFolder><m:FolderShape><t:BaseShape>IdOnly</t:BaseShape></m:FolderShape>'+
  '<m:FolderIds><t:DistinguishedFolderId Id="calendar">'+(mail?`<t:Mailbox><t:EmailAddress>${mail}</t:EmailAddress></t:Mailbox>`:'')+
  '</t:DistinguishedFolderId></m:FolderIds></m:GetFolder></s:Body></s:Envelope>'];
 const fields=['item:ParentFolderId','item:Subject','item:Sensitivity','calendar:Start','calendar:End','calendar:Location',
  'calendar:LegacyFreeBusyStatus','calendar:CalendarItemType','calendar:IsMeeting','calendar:IsCancelled','calendar:IsAllDayEvent',
  'calendar:IsRecurring','calendar:Recurrence','calendar:Organizer','calendar:RequiredAttendees','calendar:OptionalAttendees',
  'calendar:Resources','calendar:StartTimeZone','calendar:EndTimeZone','item:Categories','item:ReminderIsSet',
  'item:ReminderMinutesBeforeStart','item:Body'];
 const card=itemXml.replace('<t:AdditionalProperties>','<t:BodyType>Text</t:BodyType><t:AdditionalProperties>'+
  fields.map(field=>`<t:FieldURI FieldURI="${field}"/>`).join(''));
 const inspect=[folder(''),folder(owner),['GetItem',card]],full=inspect.concat(order);
 for(const mode of ['ok','changeKey','rebind']){
  const row={id:binding.itemId,ck:binding.changeKey,title:'План',a:'2028-01-01T10:00:00Z',b:'2028-01-01T11:00:00Z',
   itemType:'Single',dateOnly:false,cancelled:false,guests:[],organizer:null};
  const box={key:binding.mailboxKey,email:owner,rows:[row],gen:3,ready:true,c:{getProperty:()=>false}};
  const proof={...binding,owner,generation:7,canRead:true},calls=[],received=[],notifications=[];
  let current=box,signal;
  const started=new Promise(resolve=>{signal=resolve;});
  const controller=new OccurrenceController({binding:key=>key===box.key?current:null,offline:()=>false,
   ownerStillMatches:()=>true,parser:()=>parser,credentials:async()=>{},
   call(b,auth,...args){
    calls.push(args);
    assert.equal(b,box);
    if(args[0]==='GetFolder')return fixtures[0][0];
    if(args[0]==='GetItem')return calls.length===3?cases.card[0]:cases.files[0];
    if(args[0]==='GetAttachment')return new Promise(resolve=>signal(()=>resolve(cases.first[0])));
    throw Error(args[0]);
   }});
  const host=PersonalFileOwner(controller,()=>proof,(...args)=>received.push(structuredClone(args)));
  const client=await host.inspect();
  assert.deepEqual(calls,inspect,mode);
  assert.deepEqual(Reflect.ownKeys(client).sort(),['compare','open','read','revoke','watch']);
  const visible=structuredClone(await client.open()),{opening}=visible;
  assert.deepEqual(visible,{opening:1,files:[{name:'same.txt',size:7},{name:'same.txt',size:7}]});
  assert.deepEqual(calls,full.slice(0,4));assert.deepEqual(received,[]);
  assert.equal(client.watch(opening,(...args)=>notifications.push(args)),true);
  if(mode==='rebind')current={...box};
  const pending=client.read(opening,1);
  const release=await Promise.race([started,pending.then(()=>null)]);
  if(mode==='rebind')assert.equal(release,null);
  else{
   assert.equal(typeof release,'function');assert.deepEqual(calls,full);assert.deepEqual(received,[]);
   if(mode==='changeKey')row.ck='v2';
   release();
  }
  assert.equal(await pending,mode==='ok',mode);
  if(mode!=='ok'){
   current=box;row.ck='v1';
   assert.equal(await client.read(opening,1),false);
   assert.deepEqual(notifications,[[]]);assert.deepEqual(received,[]);
  }else{
   assert.deepEqual(notifications,[]);
   assert.deepEqual(received,[[{name:'same.txt',type:'text/plain',size:7,base64:bytes.toString('base64')}]]);
   const actual=Buffer.from(received[0][0].base64,'base64');
   assert.deepEqual(actual,bytes);assert.equal(hash(actual),hash(bytes));
  }
  assert.deepEqual(calls,mode==='rebind'?full.slice(0,4):full,mode);
 }
 for(const mode of ['closed','ok','absent','panel','panelClosed','panelChanged'])
  await checkFileCard(mode,PersonalFileOwner,OccurrenceController,binding,inspect,full,bytes,hash);
 const best=card.replace('<t:BodyType>Text','<t:BodyType>Best').replace(
  '<t:FieldURI FieldURI="item:HasAttachments"/><t:FieldURI FieldURI="item:Attachments"/>','').replace(
  '<t:FieldURI FieldURI="item:Body"/>','<t:FieldURI FieldURI="item:EffectiveRights"/><t:FieldURI FieldURI="item:Body"/>');
 for(const mode of ['absent','combined','html','files','inlineFile','nestedItem','oldInline','folder','denied','combinedReversed','combinedReplaced'])
  await checkDescriptionOwner(mode,binding,inspect,best,full,bytes,hash);
}
async function checkDescriptionOwner(mode,binding,inspect,best,full,bytes,hash){
 const reversed=mode==='combinedReversed',replaced=mode==='combinedReplaced';
 const combined=mode==='combined'||reversed||replaced,probe={URL};
 vm.runInNewContext(runtime.replace('return {Ews,OrganizerController,',
  'return {PersonalDescriptionOwner,PersonalFileResponse,PersonalFileOwner,PersonalFilePreview,Ews,OrganizerController,'),probe);
 const {PersonalDescriptionOwner,PersonalFileResponse,PersonalFileOwner,PersonalFilePreview,OccurrenceController}=probe.makeEwsRuntime(URL);
 const unknown=['Сведения о вложениях не подтверждены.'];
 const extra={html:unknown,files:[],combined:[],inlineFile:['Есть встроенные вложения.'],
  nestedItem:['Есть вложенные элементы.'],oldInline:unknown}[combined?'combined':mode];
 let snapshot;
 if(extra&&mode!=='html'){
  // Старый снимок корректен для своей версии, но не для открытой карточки.
  const source=mode==='oldInline'?{...binding,changeKey:'v0'}:binding;
  snapshot=PersonalFileResponse.parse(parser,cases[combined?'files':mode][0],source);
  assert.equal(snapshot?.changeKey,source.changeKey,mode);
  assert.deepEqual(Array.from(snapshot.attachments,a=>[a.kind,a.inline]),[
   [mode==='nestedItem'?'item':'file',mode==='inlineFile'||mode==='oldInline'],['file',false]]);
 }
 const [nodes,scripts]=structuredClone(input.meetings),writes=[],calls=[],created=[],requests=[];
 const {document,$}=meetingsDOM(nodes,writes),window=new EventTarget();
 const row={id:binding.itemId,ck:binding.changeKey,title:'План',a:'2028-01-01T10:00:00Z',b:'2028-01-01T11:00:00Z',
  itemType:'Single',dateOnly:false,cancelled:false,guests:[],organizer:null};
 const box={key:binding.mailboxKey,email:owner,rows:[row],gen:3,ready:true,c:{getProperty:()=>false}};
 const proof={...binding,owner,generation:7,canRead:true,folderId:'Cal&1'};
 // E32: меняется только исходный снимок хоста, не ответ порта cases.files.
 if(reversed){
  snapshot=structuredClone(snapshot);
  snapshot.attachments.reverse();
 }
 const received=[],events=[],original=structuredClone(snapshot);
 let session,localBytes,cardBinding,staged,loseBeforeList,candidate;
 const source=()=>proof;
 if(combined){
  localBytes=Uint8Array.of(88,80,73);
  assert.deepEqual(original.attachments.map(a=>a.id),reversed?['first','second']:['second','first']);
  cardBinding=Object.freeze({...binding,owner,generation:proof.generation,folderId:proof.folderId,
   referenceSnapshot:structuredClone(snapshot)});
  Object.assign(proof,{canModify:true,snapshot});
 }
 let parsed=0;
 const controller=new OccurrenceController({binding:key=>key===box.key?box:null,offline:()=>false,
  ownerStillMatches:()=>true,credentials:async()=>{},parser:()=>({parseFromString(xml,type){
   if(xml===cases.best[0])parsed++;
   return parser.parseFromString(xml,type);
  }}),call(b,auth,...args){
   calls.push(args);assert.equal(b,box);
   if(args[0]==='GetFolder')return fixtures[0][0];
   if(args[0]==='GetItem'&&args[1]===inspect[2][1])return cases.textCard[0];
   if(args[0]==='GetItem'&&args[1]===best)return cases.best[0];
   if(combined&&args[0]==='GetItem'&&args[1]===full[3][1]){
    // E33: при чтении №2 (first) меняется только сосед: second → other.
    if(replaced&&calls.filter(a=>a[1]===full[3][1]).length===2)return cases.replaced[0];
    return cases.files[0];
   }
   if(combined&&args[0]==='GetAttachment')return cases.first[0];
   throw Error(args[0]);
  }});
 const api={inspect:()=>({calendars:[{key:box.key,mail:owner}]}),
  personalList:controller.personalList.bind(controller),personalInspect:controller.personalInspect.bind(controller)};
 const client=new Proxy(api,{get(target,name){
  if(name==='onBindingsChanged')return {addListener(){}};
  return async(...args)=>{requests.push([name,...args]);return structuredClone(await target[name](...args));};
 }});
 const page=vm.createContext({document,window,location:{hash:''},browser:{ewsReader:client},URL,structuredClone,setTimeout,clearTimeout});
 if(mode!=='absent')page.adapter={create(...args){
  created.push(args);
  if(snapshot)return PersonalDescriptionOwner(controller,()=>proof,snapshot);
  return PersonalDescriptionOwner(controller,()=>proof);
 }};
 for(const [filename,code] of scripts){
  if(filename!=='meetings.js'||mode==='absent'){vm.runInContext(code,page,{filename});continue;}
  if(combined){
   page.fileAdapter={mount:page.PersonalFilePanel,create(...args){
    events.push(['files',...args]);
    const receive=(...values)=>received.push(structuredClone(values));
    const host=PersonalFileOwner(controller,source,receive,cardBinding.referenceSnapshot);
    return {...host,readConfirmed:true};
   }};
   page.previewAdapter={mount:page.PersonalFilePreviewUI,open(...args){
    events.push(['preview',...args]);
    // Контекст карточки уже зафиксирован. Сравнение с source выполняет PersonalFilePreview.
    const current=session=PersonalFilePreview(cardBinding,source);
    if(!current)return null;
    if(loseBeforeList)proof[loseBeforeList.field]=loseBeforeList.other;
    const files=structuredClone(current.list());
    events.push(['list',files]);
    if(files===null)return null;
    return {files,
     remove(index){events.push(index);staged=current.remove(index);return !!staged;},
     addLocal(...args){
      events.push(['addLocal',...args]);
      staged=current.add(candidate??{kind:'file',inline:false,type:'text/plain',name:'Новый.txt',bytes:localBytes});
      return !!staged;
     },
     view(){events.push('view');return structuredClone(current.view());},
     cancel(){events.push('cancel');current.cancel();}};
   }};
  }
  vm.runInContext(code.replace('const personalBrowser=bindPersonalBrowser();',combined?
   'const personalBrowser=bindPersonalBrowser(...Array(11),fileAdapter,adapter,previewAdapter);':
   'const personalBrowser=bindPersonalBrowser(...Array(12),adapter);'),page,{filename});
 }
 delete page.adapter;delete page.fileAdapter;delete page.previewAdapter;
 for(const context of [parent,page,probe])assert.equal(context.PersonalFileResponse,undefined);
 for(const context of [parent,page,probe])for(const part of ['Risk','Summary','Owner'])
  assert.equal(context['PersonalDescription'+part],undefined);
 await new Promise(resolve=>setImmediate(resolve));
 await $('tabPersonal').onclick();await $('pList').onclick();
 $('pCandidate').value=row.id;await $('pCandidate').onchange();await $('pOpen').onclick();
 assert.deepEqual(calls,inspect);assert.equal($('pDetail').hidden,false);
 assert.deepEqual(created,mode==='absent'?[]:[[box.key,row.id,owner]]);
 const tree=node=>[node,...node.children.flatMap(tree)],elements=tree(document.body);
 const edit=elements.find(n=>n.id==='pEditDescription');
 assert.equal(edit.value,'Исходный текст');
 const buttons=elements.filter(n=>n.tag==='button'&&n.textContent==='Проверить формат описания');
 assert.equal(buttons.length,mode==='absent'?0:1);
 if(mode==='absent'){
  assert.ok(!elements.some(n=>n.id==='pDescriptionFormat'));
  assert.doesNotMatch(document.body.textContent,/Открыть файлы|Предпросмотр изменений файлов|Прочитать файл/);
 }
 let expected=inspect;
 if(mode!=='absent'){
  const [button]=buttons,status=elements.find(n=>n.id==='pDescriptionFormat');
  assert.equal(status.getAttribute('role'),'status');assert.equal(button.disabled,false);
  assert.equal(status.textContent,'');
  edit.value='Мой черновик';edit.oninput();
  if(mode==='folder')proof.folderId='other';
  if(mode==='denied')proof.canRead=false;
  const pending=button.onclick();await button.onclick();await pending;
  if(extra)expected=inspect.concat(inspect,inspect.slice(0,2),[['GetItem',best]]);
  if(mode==='folder')expected=inspect.concat(inspect.slice(0,2));
  assert.ok($('pBrowse').contains(status)&&document.body.contains(status));
  for(let node=status;node;node=node.parentElement)assert.ok(!node.hidden,mode);
  assert.equal(status.textContent,extra?[
   'Описание содержит разметку.','Не удалось проверить описание.',
   'В описании есть ссылка на встроенное содержимое.',...extra
  ].join('\\n'):'Не удалось проверить формат описания.');
  assert.equal(edit.value,'Мой черновик');
  if(combined) fileChecks: {
   const target=[box.key,row.id,owner],summary=status.textContent;
   const buttonIn=(root,label)=>{
    const matches=tree(root).filter(n=>n.tag==='button'&&n.textContent===label);
    assert.equal(matches.length,1,label);
    for(let n=matches[0];n;n=n.parentElement)assert.ok(!n.hidden&&!n.disabled,label);
    return matches[0];
   };
   const browse=$('pBrowse'),open=buttonIn(browse,'Предпросмотр изменений файлов');
   assert.deepEqual(events,[['files',...target]]);assert.deepEqual(calls,expected);
   // У сводки проверенной карточки уже есть две подписи. Порт не должен добавить ни одной.
   const fromFiles=writes.length,detailBefore=$('pDetail').textContent;
   if(reversed){
    assert.ok(browse.contains($('pDetail')));
    assert.equal((detailBefore.match(/same[.]txt/g)||[]).length,2);
    assert.equal((browse.textContent.match(/same[.]txt/g)||[]).length,2);
   }
   await buttonIn(browse,'Открыть файлы').onclick();
   assert.deepEqual(calls,expected.concat(full.slice(0,-2)));assert.deepEqual(received,[]);
   if(reversed){
    expected=expected.concat(full.slice(0,-2));
    const failure='Не удалось открыть список файлов.';
    assert.deepEqual(writes.slice(fromFiles),['Закрыть файлы',failure],
     'E32: при разном порядке B33 должен отказать до выдачи подписей и кнопок');
    const panel=buttonIn(browse,'Закрыть файлы').parentElement;
    assert.equal(panel.textContent,'Закрыть файлы'+failure);
    assert.doesNotMatch(panel.textContent,/Прочитать файл|Сравнить метаданные|same[.]txt/);
    assert.doesNotMatch(browse.textContent,/Прочитать файл|Сравнить метаданные/);
    assert.equal($('pDetail').textContent,detailBefore);
    assert.equal((browse.textContent.match(/same[.]txt/g)||[]).length,2);
    assert.ok(document.body.contains(browse)&&browse.contains(edit)&&browse.contains(status));
    assert.equal(edit.value,'Мой черновик');assert.equal(status.textContent,summary);
    assert.deepEqual(snapshot,original);assert.deepEqual(cardBinding.referenceSnapshot,original);
    assert.deepEqual(events,[['files',...target]]);
    break fileChecks;
   }
   const labels=['№1: same.txt (7 Б)','№2: same.txt (7 Б)'];
   const fromRead=writes.length;
   await buttonIn(browse,'Прочитать файл '+labels[1]).onclick();
   if(replaced){
    expected=expected.concat(full.slice(0,-1));
    assert.deepEqual(calls,expected,'E33: при замене соседа B34 должен отказать до GetAttachment');
    assert.deepEqual(received,[]);
    const failure='№2: не удалось прочитать файл.';
    assert.deepEqual(writes.slice(fromRead),['№2: чтение…',failure]);
    assert.ok(browse.textContent.includes(failure));
    assert.ok(document.body.contains(browse)&&browse.contains($('pDetail'))&&browse.contains(edit)&&browse.contains(status));
    assert.equal($('pDetail').hidden,false);assert.equal($('pDetail').textContent,detailBefore);
    assert.equal(status.textContent,summary);assert.equal(edit.value,'Мой черновик');
    assert.equal(proof.snapshot,snapshot);
    assert.deepEqual(structuredClone(snapshot),original);assert.deepEqual(cardBinding.referenceSnapshot,original);
    break fileChecks;
   }
   expected=expected.concat(full);
   assert.deepEqual(calls,expected);assert.match(browse.textContent,/№2: файл прочитан[.]/);
   const base64=bytes.toString('base64');
   assert.deepEqual(received,[[{name:'same.txt',size:7,type:'text/plain',base64}]]);
   assert.equal(hash(Buffer.from(received[0][0].base64,'base64')),hash(bytes));
   const root=open.parentElement,previewText=[],delivered=structuredClone(received);
   assert.equal(proof.owner,owner);assert.equal(proof.folderId,'Cal&1');
   const files=original.attachments.map(({name,size})=>({name,size}));
   function unchanged(){
    assert.ok(document.body.contains(browse)&&browse.contains(edit)&&browse.contains(status)&&browse.contains(root));
    assert.equal(status.textContent,summary);assert.equal(edit.value,'Мой черновик');
    assert.deepEqual(structuredClone(snapshot),original);
    assert.deepEqual(cardBinding.referenceSnapshot,original);
    assert.deepEqual(received,delivered);assert.deepEqual(calls,expected);
    assert.equal(hash(Buffer.from(received[0][0].base64,'base64')),hash(bytes));
    assert.deepEqual(requests,[['inspect'],['personalList',box.key,true],['personalInspect',box.key,row.id]]);
   }
   function start(){
    assert.equal(buttonIn(browse,'Предпросмотр изменений файлов'),open);
    open.onclick();
    assert.equal(root.children[0].children[0].textContent,'Только предпросмотр. Изменения не сохраняются.');
    assert.deepEqual(root.children[0].children.slice(1,3).map(n=>n.textContent),labels.map(s=>'Удалить '+s));
    unchanged();
   }
   function comparison(choice,rows,afterFiles){
    const [before,after,cancel,note]=root.children[0].children;
    assert.deepEqual([before,after].map(n=>[n.children[0].textContent,n.getAttribute('aria-label'),
     n.children[1].children.map(li=>li.textContent)]),[['До','До',labels],['После','После',rows]]);
    assert.deepEqual(structuredClone(session.view()),{before:files,after:afterFiles});
    assert.equal(note.textContent,`Выбрано: ${choice}. Ничего не сохранено.`);
    for(const n of tree(root))assert.ok(!n.hidden);
    assert.equal(buttonIn(root,'Отмена'),cancel);assert.equal(document.activeElement,cancel);
    previewText.push(root.textContent);unchanged();
    return cancel;
   }
   function undo(cancel){
    cancel.onclick();assert.equal(session.view(),null);assert.equal(document.activeElement,open);
    assert.deepEqual(root.children,[open]);assert.ok(browse.contains(open));unchanged();
   }
   const attempt=['preview',...target],listed=['list',files];
   const log=[['files',...target]];
   // E31: после чтения №2, но до первого открытия, подписи те же, порядок другой.
   proof.snapshot=structuredClone(snapshot);
   proof.snapshot.attachments.reverse();
   assert.deepEqual(proof.snapshot.attachments.map(a=>a.id),['first','second']);
   const fromOpen=writes.length;
   open.onclick();log.push(attempt);
   assert.equal(session,null,'E31: PersonalFilePreview должен отказать уже при открытии');
   assert.equal(writes[fromOpen],'Отмена');
   const closeOpen=refused(fromOpen+1);
   proof.snapshot=snapshot;
   assert.equal(refused(fromOpen+1),closeOpen);
   closeOpen.onclick();assert.deepEqual(root.children,[open]);assert.equal(document.activeElement,open);
   assert.deepEqual(events,log);unchanged();
   start();buttonIn(root,'Удалить '+labels[1]).onclick();
   const removed=session,view=removed.view();
   assert.equal(view.after[0],view.before[0]);assert.notEqual(view.after[0],view.before[1]);
   const cancel=comparison('удаление файла №2',[labels[0]],[files[0]]);
   undo(cancel);
   log.push(attempt,listed,1,'view','cancel');
   assert.deepEqual(events,log);
   start();assert.notEqual(session,removed);assert.equal(removed.view(),null);
   buttonIn(root,'Добавить тестовый файл').onclick();
   const back=comparison('добавление файла',[...labels,'№3: Новый.txt (3 Б)'],[...files,{name:'Новый.txt',size:3}]);
   const added=session.view();
   assert.equal(added.after[0],added.before[0]);assert.equal(added.after[1],added.before[1]);
   cancel.onclick();assert.equal(removed.view(),null);assert.equal(session.view(),added);
   assert.equal(document.activeElement,back);assert.equal(buttonIn(root,'Отмена'),back);
   undo(back);assert.equal(removed.view(),null);
   log.push(attempt,listed,['addLocal'],'view','cancel');assert.deepEqual(events,log);
   // Контроль ошибки прежнего хоста: новая папка передана с обеих сторон.
   proof.folderId='Cal&2';
   const rebound=PersonalFilePreview(proof,source);
   assert.ok(rebound);rebound.cancel();proof.folderId=cardBinding.folderId;
   function refused(mark){
    assert.deepEqual(events,log);
    // Включая промежуточные записи в ещё не подключённые узлы.
    assert.deepEqual(writes.slice(mark),['Предпросмотр недоступен.']);
    assert.equal(root.children.length,1);
    const panel=root.children[0],[notice,close]=panel.children;
    assert.deepEqual(panel.children.map(n=>n.textContent),['Предпросмотр недоступен.','Отмена']);
    assert.equal(notice.getAttribute('role'),'status');
    for(let n=notice;n;n=n.parentElement)assert.ok(!n.hidden);
    assert.equal(buttonIn(root,'Отмена'),close);assert.equal(document.activeElement,close);
    assert.equal(close.getAttribute('aria-description'),null);unchanged();
    return close;
   }
   for(const [field,other] of [['folderId','Cal&2'],['owner','other@dept.invalid']]){
    proof[field]=other;
    const mark=writes.length;
    open.onclick();log.push(attempt);
    assert.equal(session,null);
    const close=refused(mark+1);
    assert.equal(writes[mark],'Отмена');
    proof[field]=cardBinding[field];
    assert.equal(refused(mark+1),close);
    close.onclick();assert.deepEqual(root.children,[open]);assert.equal(document.activeElement,open);
    assert.deepEqual(events,log);unchanged();
    // B28: сеанс создан, но привязка потеряна до выдачи первой подписи.
    loseBeforeList={field,other};
    const fromList=writes.length;
    open.onclick();log.push(attempt,['list',null]);
    loseBeforeList=undefined;
    const lost=session;
    assert.ok(lost);assert.equal(proof[field],other);
    assert.equal(writes[fromList],'Отмена');
    const dismissList=refused(fromList+1);
    proof[field]=cardBinding[field];
    assert.equal(lost.list(),null);assert.equal(lost.remove(1),null);
    assert.equal(refused(fromList+1),dismissList);
    undo(dismissList);assert.deepEqual(events,log);
    for(const [label,event] of [['Удалить '+labels[1],1],['Добавить тестовый файл',['addLocal']]]){
     start();log.push(attempt,listed);assert.deepEqual(events,log);
     const stale=session,choice=buttonIn(root,label),from=writes.length;
     assert.equal(document.activeElement,buttonIn(root,'Удалить '+labels[0]));
     proof[field]=other;
     staged=undefined;
     choice.onclick();log.push(event,'cancel');
     assert.equal(staged,null); // Отказ самого B27, а не только очистка панели.
     const dismiss=refused(from);
     proof[field]=cardBinding[field];
     assert.equal(stale.remove(1),null);assert.equal(stale.view(),null);
     choice.onclick();assert.equal(refused(from),dismiss);
     undo(dismiss);assert.deepEqual(events,log);
     start();log.push(attempt,listed);assert.notEqual(session,stale);
     choice.onclick();assert.deepEqual(events,log);assert.equal(session.view(),null);
     buttonIn(root,label).onclick();log.push(event,'view');
     const done=event===1?comparison('удаление файла №2',[labels[0]],[files[0]]):
      comparison('добавление файла',[...labels,'№3: Новый.txt (3 Б)'],[...files,{name:'Новый.txt',size:3}]);
     undo(done);log.push('cancel');assert.deepEqual(events,log);
    }
   }
   // E30: после list подписи и версия прежние, но №2 уже относится к другой строке.
   for(const replace of [true,false]){
    start();log.push(attempt,listed);assert.deepEqual(events,log);
    const stale=session,label='Удалить '+labels[1],choice=buttonIn(root,label),from=writes.length;
    const rows=snapshot.attachments,[one,two]=rows;
    if(replace)proof.snapshot=structuredClone(snapshot);
    proof.snapshot.attachments.reverse();
    const swapped={...original,attachments:[...original.attachments].reverse()};
    assert.deepEqual(structuredClone(proof.snapshot),swapped);
    assert.deepEqual(structuredClone(snapshot),replace?original:swapped);
    staged=undefined;
    choice.onclick();log.push(1,'cancel');
    assert.equal(session,stale);assert.equal(staged,null);assert.deepEqual(events,log);
    assert.deepEqual(structuredClone(proof.snapshot),swapped);
    if(replace)proof.snapshot=snapshot;
    else rows.reverse();
    assert.equal(snapshot.attachments,rows);assert.equal(rows[0],one);assert.equal(rows[1],two);
    const close=refused(from);
    assert.equal(stale.list(),null);assert.equal(stale.remove(1),null);assert.equal(stale.view(),null);
    choice.onclick();assert.equal(refused(from),close);
    undo(close);assert.deepEqual(events,log);
    start();log.push(attempt,listed);assert.notEqual(session,stale);
    const fresh=buttonIn(root,label),before=writes.length;
    assert.notEqual(fresh,choice);choice.onclick();close.onclick();
    assert.equal(writes.length,before);assert.deepEqual(events,log);assert.equal(session.view(),null);
    assert.equal(buttonIn(root,label),fresh);
    fresh.onclick();log.push(1,'view');assert.deepEqual(events,log);
    assert.ok(staged);assert.equal(staged,session.view());
    assert.equal(staged.after[0],staged.before[0]);assert.notEqual(staged.after[0],staged.before[1]);
    const done=comparison('удаление файла №2',[labels[0]],[files[0]]);
    undo(done);log.push('cancel');assert.deepEqual(events,log);
   }
   // B29: при прежней привязке совпадает только подпись после NFKC, не размер.
   const prefix='private-e29/',leaf='ｓａｍｅ.txt',payload=Uint8Array.of(69,50,57,33);
   const ambiguous={kind:'file',inline:false,type:'text/plain',name:prefix+leaf,bytes:payload};
   for(const file of files){
    assert.notEqual(leaf,file.name);assert.equal(leaf.normalize('NFKC'),file.name);
    assert.notEqual(payload.byteLength,file.size);
   }
   candidate=ambiguous;
   const addLabel='Добавить тестовый файл',begin=writes.length;
   start();log.push(attempt,listed);assert.deepEqual(events,log);
   const rejected=session,oldAdd=buttonIn(root,addLabel),mark=writes.length;
   assert.deepEqual(structuredClone(rejected.list()),files);
   staged=undefined;
   oldAdd.onclick();log.push(['addLocal'],'cancel');
   assert.equal(staged,null);assert.equal(rejected.view(),null);assert.equal(rejected.list(),null);
   const dismiss=refused(mark);
   oldAdd.onclick();assert.equal(refused(mark),dismiss);
   undo(dismiss);assert.deepEqual(events,log);
   assert.deepEqual(writes.slice(begin),['Отмена',...labels.map(s=>'Удалить '+s),addLabel,
    'Только предпросмотр. Изменения не сохраняются.','Предпросмотр недоступен.']);
   // Меняется только имя; путь и содержимое остаются теми же.
   candidate={...ambiguous,name:prefix+'ｓａｆｅ.txt'};
   start();log.push(attempt,listed);assert.notEqual(session,rejected);
   const fresh=buttonIn(root,addLabel),beforeClick=writes.length;
   assert.notEqual(fresh,oldAdd);oldAdd.onclick();dismiss.onclick();
   assert.equal(writes.length,beforeClick);assert.deepEqual(events,log);
   assert.equal(session.view(),null);assert.equal(buttonIn(root,addLabel),fresh);
   fresh.onclick();log.push(['addLocal'],'view');
   assert.ok(staged);assert.equal(staged,session.view());
   const done=comparison('добавление файла',[...labels,'№3: safe.txt (4 Б)'],[...files,{name:'safe.txt',size:4}]);
   assert.deepEqual(events,log);undo(done);log.push('cancel');assert.deepEqual(events,log);
   const visible=[...writes,...previewText,document.body.textContent].join('|');
   const data=Buffer.from(payload);
   for(const marker of ['private-e29',leaf,'ｓａｆｅ.txt',String(payload),data.toString(),data.toString('base64'),data.toString('hex'),hash(data)])
    assert.ok(!visible.includes(marker),marker);
   const local=Buffer.from(localBytes);
   for(const marker of ['bytes',String(localBytes),local.toString(),local.toString('base64'),local.toString('hex'),hash(local)])
    assert.ok(!visible.includes(marker),marker);
   for(const marker of [base64,bytes.toString('hex'),String([...bytes]),hash(bytes),'Cal&1','Cal&amp;1','Cal&2','Cal&amp;2','other@dept.invalid'])
    assert.ok(!visible.includes(marker),marker);
  }
 }
 window.dispatchEvent(new Event('pagehide'));
 await new Promise(resolve=>setImmediate(resolve));
 assert.deepEqual(requests,[['inspect'],['personalList',box.key,true],['personalInspect',box.key,row.id]]);
 assert.deepEqual(calls,expected,mode);assert.equal(parsed,extra?1:0);
 assert.doesNotMatch(writes.join('|'),/cid:private|<img|ChangeKey|AttachmentId|ItemId|event(?:&|&amp;)1|first|second|v[01]|base64|GetAttachment|UpdateItem/i);
}
async function checkFileCard(mode,PersonalFileOwner,OccurrenceController,binding,inspect,full,bytes,hash){
 const [nodes,scripts]=structuredClone(input.meetings),writes=[],calls=[],received=[],created=[],mounted=[];
 const {document,$}=meetingsDOM(nodes,writes),window=new EventTarget();
 const row={id:binding.itemId,ck:binding.changeKey,title:'План',a:'2028-01-01T10:00:00Z',b:'2028-01-01T11:00:00Z',
  itemType:'Single',dateOnly:false,cancelled:false,guests:[],organizer:null};
 const box={key:binding.mailboxKey,email:owner,rows:[row],gen:3,ready:true,c:{getProperty:()=>false}};
 const proof={...binding,owner,generation:7,canRead:true};
 let signal;
 const started=new Promise(resolve=>{signal=resolve;});
 const controller=new OccurrenceController({binding:key=>key===box.key?box:null,offline:()=>false,
  ownerStillMatches:()=>true,parser:()=>parser,credentials:async()=>{},
  call(b,auth,...args){
   calls.push(args);assert.equal(b,box);
   if(args[0]==='GetFolder')return fixtures[0][0];
   if(args[0]==='GetItem')return args[1]===inspect[2][1]?cases.card[0]:cases.files[0];
   if(args[0]==='GetAttachment')return new Promise(resolve=>signal(()=>resolve(cases.first[0])));
   throw Error(args[0]);
  }});
 const client={inspect:async()=>({calendars:[{key:box.key,mail:owner}]}),onBindingsChanged:{addListener(){}},
  personalList:async(...args)=>structuredClone(await controller.personalList(...args)),
  personalInspect:async(...args)=>structuredClone(await controller.personalInspect(...args))};
 const page=vm.createContext({document,window,location:{hash:''},browser:{ewsReader:client},URL,structuredClone,setTimeout,clearTimeout});
 const real=mode==='panel'||mode==='panelClosed'||mode==='panelChanged';
 const revoked=[];
 if(mode!=='absent'){
  page.fileAdapter={
   create(...args){
    created.push(args);
    assert.deepEqual(args,[box.key,row.id,owner]);
    const host=PersonalFileOwner(controller,()=>proof,(...values)=>received.push(structuredClone(values)));
    return {...host,readConfirmed:true};
   },
   mount(root,host,confirmed){
    assert.equal(confirmed,true);
    if(real){
     mounted.push({root});
     return page.PersonalFilePanel(root,host,confirmed);
    }
    // Тестовый mount для отдельной проверки порта и отзыва карточки.
    mounted.push({root,inspect:()=>host.inspect()});
    return {revoke(){revoked.push(root);host.revoke();}};
   }
  };
 }
 for(const [filename,code] of scripts){
  const inject=filename==='meetings.js'&&mode!=='absent';
  vm.runInContext(inject?code.replace('const personalBrowser=bindPersonalBrowser();',
   'const personalBrowser=bindPersonalBrowser(...Array(11),fileAdapter);'):code,page,{filename});
 }
 delete page.fileAdapter;
 await new Promise(resolve=>setImmediate(resolve));
 await $('tabPersonal').onclick();await $('pList').onclick();
 $('pCandidate').value=row.id;await $('pCandidate').onchange();
 assert.equal($('pOpen').disabled,false,$('pBrowseStatus').textContent);
 assert.deepEqual(calls,[]);assert.deepEqual(created,[]);
 await $('pOpen').onclick();
 assert.deepEqual(calls,inspect);assert.equal($('pDetail').hidden,false,$('pBrowseStatus').textContent);
 assert.match($('pDetail').textContent,/Файлов: 2, общий размер: 14 байт/);
 assert.deepEqual(created,mode==='absent'?[]:[[box.key,row.id,owner]],mode);
 assert.equal(mounted.length,mode==='absent'?0:1);
 assert.deepEqual(received,[]);
 assert.deepEqual(Reflect.ownKeys(page).filter(k=>/^PersonalFile/.test(k)).sort(),['PersonalFilePage','PersonalFilePanel','PersonalFilePreviewUI']);
 for(const name of ['PersonalFilePage','PersonalFilePanel','PersonalFilePreviewUI'])assert.equal(typeof page[name],'function');
 for(const name of ['PersonalFileOwner','PersonalFileSessionPort','PersonalFileChoiceUI','OccurrenceController','makeEwsRuntime','fileAdapter'])
  assert.equal(page[name],undefined);
 const tree=node=>[node,...node.children.flatMap(tree)];
 const buttons=node=>tree(node).filter(n=>n.tag==='button');
 assert.deepEqual(buttons(document.body).filter(n=>n.textContent==='Предпросмотр изменений файлов'),[]);
 if(mode==='absent'){
  assert.deepEqual(buttons(document.body).filter(n=>n.textContent==='Добавить тестовый файл'),[]);
  assert.doesNotMatch($('pBrowse').textContent,/Открыть файлы/);
  assert.deepEqual(buttons(document.body).filter(n=>/Открыть файлы|Закрыть файлы|Прочитать файл|Сравнить метаданные/.test(n.textContent)),[]);
  window.dispatchEvent(new Event('pagehide'));
  assert.deepEqual(calls,inspect);assert.deepEqual(received,[]);return;
 }
 const [{root,inspect:getPort}]=mounted;
 assert.equal(root.parentElement,$('pBrowse'));
 const trace=inspect.concat(full);
 if(real){
  const button=label=>{
   const matches=buttons(root).filter(n=>n.textContent===label);
   assert.equal(matches.length,1,label);assert.equal(matches[0].disabled,false);
   return matches[0];
  };
  await button('Открыть файлы').onclick();
  assert.deepEqual(calls,trace.slice(0,-2));assert.deepEqual(received,[]);
  const status=tree(root).find(n=>n.getAttribute('role')==='status');
  const pending=button('Прочитать файл №2: same.txt (7 Б)').onclick();
  const release=await Promise.race([started,pending.then(()=>null)]);
  assert.equal(typeof release,'function');assert.deepEqual(calls,trace);assert.deepEqual(received,[]);
  assert.equal(status.textContent,'№2: чтение…');
  if(mode==='panelClosed'){
   window.dispatchEvent(new Event('pagehide'));
   assert.equal($('pBrowse').contains(root),false);assert.deepEqual(root.children,[]);
  }
  if(mode==='panelChanged')$('pCandidate').value='';
  release();assert.equal(await pending,undefined);
  const base64=bytes.toString('base64');
  if(mode==='panelClosed'||mode==='panelChanged'){
   assert.deepEqual(received,[]);assert.deepEqual(root.children,[]);
   assert.equal($('pBrowse').contains(root),false);
   assert.equal(writes.includes('№2: файл прочитан.'),false);
  }else{
   assert.ok(root.contains(status));assert.equal(status.textContent,'№2: файл прочитан.');
   assert.deepEqual(received,[[{name:'same.txt',type:'text/plain',size:7,base64}]]);
   assert.equal(hash(Buffer.from(received[0][0].base64,'base64')),hash(bytes));
  }
  assert.deepEqual(calls,trace);
  assert.equal(writes.some(text=>text.includes(base64)||text.includes('AttachmentId')),false);
  return;
 }
 const port=await getPort();
 assert.deepEqual(calls,inspect.concat(inspect));
 assert.deepEqual(Reflect.ownKeys(port).sort(),['compare','open','read','revoke','watch']);
 const visible=structuredClone(await port.open()),{opening}=visible;
 assert.deepEqual(visible,{opening:1,files:[{name:'same.txt',size:7},{name:'same.txt',size:7}]});
 assert.deepEqual(calls,trace.slice(0,-2));
 const notices=[];
 assert.equal(port.watch(opening,(...args)=>notices.push(args)),true);
 // №2 в порядке карточки — first, несмотря на совпадающие имена и размеры.
 const pending=port.read(opening,1);
 const release=await Promise.race([started,pending.then(()=>null)]);
 assert.equal(typeof release,'function');assert.deepEqual(calls,trace);assert.deepEqual(received,[]);
 assert.deepEqual(revoked,[]);assert.deepEqual(notices,[]);
 if(mode==='closed'){
  // Доказательство не меняется: отзыв должен прийти именно от страницы.
  window.dispatchEvent(new Event('pagehide'));
  assert.equal($('pBrowse').contains(root),false);
  assert.deepEqual(revoked,[root]);assert.deepEqual(notices,[[]]);
 }
 release();
 assert.equal(await pending,mode==='ok');
 const base64=bytes.toString('base64');
 if(mode==='closed'){
  assert.equal(await port.read(opening,1),false);
  assert.deepEqual(received,[]);
 }else{
  assert.deepEqual(received,[[{name:'same.txt',type:'text/plain',size:7,base64}]]);
  assert.equal(hash(Buffer.from(received[0][0].base64,'base64')),hash(bytes));
 }
 assert.deepEqual(calls,trace);
 assert.equal(writes.some(text=>text.includes(base64)||text.includes('AttachmentId')),false);
}
async function checkSeries(){
 const probe={URL};
 vm.runInNewContext(runtime.replace('return {Ews,OrganizerController,','return {RecurrenceMasterPort,RecurrenceMasterView,MeetingWire,Ews,OrganizerController,'),probe);
 const {RecurrenceMasterPort,RecurrenceMasterView,MeetingWire}=probe.makeEwsRuntime(URL),folder='calendar';
 const detail={id:'row',ck:'v1',type:'Occurrence',uid:'series',folder,org:owner,mine:'Organizer',
  sent:true,meeting:true,cancelled:false,allDay:false};
 const get=id=>['GetItem',MeetingWire.seriesRequest(id)];
 const order=[get('row'),get('master'),['master']];
 for(const mode of ['ok','wrongVersion','changed']){
  const calls=[];
  let current=true;
  const io={
   checkCurrent:()=>current,
   async read(...args){
    calls.push(args);
    if(mode==='changed')current=false;
    return (calls.length===1?cases.instance:cases.master)[0];
   },
   orgDetail(...args){calls.push(args);return {...detail,id:'master',type:'RecurringMaster',ck:mode==='wrongVersion'?'old':'v2'};}
  };
  const card={owner,folder,detail};
  const result=await RecurrenceMasterView.load(parser,card,io);
  assert.deepEqual(calls,mode==='changed'?order.slice(0,1):order,mode);
  calls.length=0;current=true;
  const {host,page}=RecurrenceMasterPort.create(parser,io);
  assert.equal(host.select(card),true);
  const number=page.selection();
  assert.equal(number,1);assert.deepEqual(calls,[]);
  const text=await page.load(number);
  assert.deepEqual(calls,mode==='changed'?order.slice(0,1):order,mode);
  if(mode!=='ok')assert.equal(text,null,mode);
  else assert.equal(text,['Выбрано: экземпляр','Исходное начало: 2028-01-01 10:00:00 UTC',
   'Фактическое начало: 2028-01-01 10:00:00 UTC','Фактическое окончание: 2028-01-01 11:00:00 UTC',
   '','Сводка мастера:',result.text].join('\\n'));
  if(mode!=='ok'){assert.equal(result,null,mode);continue;}
  assert.deepEqual([result.row.id,result.master.id],['row','master']);
  assert.equal(result.text,'Изменение: 2028-01-02 10:00:00 UTC → 2028-01-02 11:00:00 UTC\\nПропуск: 2028-01-03 10:00:00 UTC');
 }
}
assert.deepEqual(Reflect.ownKeys(scope.SharedCompareAction),['create']);
assert.deepEqual(Reflect.ownKeys(scope.SharedPeriodAction),['create']);
assert.deepEqual(Reflect.ownKeys(scope.SharedCalendarRead),['read']);
vm.runInNewContext(panel,page);
assert.deepEqual(Reflect.ownKeys(page).sort(),['SharedCalendarIntersection','SharedCompareUI','SharedPanelUI','SharedPeriodPage','SharedRange']);
for(const context of [parent,page])assert.equal(context.SharedPeriodHost,undefined);
for(const context of [parent,page])assert.equal(context.SharedPeriodContext,undefined);
assert.deepEqual(Reflect.ownKeys(scope.SharedPeriodContext),['create']);
for(const context of [parent,scope])assert.equal(context.SharedPeriodPage,undefined);
assert.deepEqual(Reflect.ownKeys(scope.SharedPeriodHost),['create']);
assert.deepEqual(Reflect.ownKeys(page.SharedPeriodPage).sort(),['mount','mountCompare']);
const calendar=scope.SharedCalendarQuery.byId,folder=`A&<>'"`,first='2024-01-01',last='2024-01-31';
assert.deepEqual(Reflect.ownKeys(scope.SharedCalendarResponse),['parse']);
const read=(key,a=first,b=last)=>scope.SharedCalendarResponse.parse(parser,cases[key][0],id,a,b);
const rows=read('ok'),empty=read('empty');
assert.ok(Array.isArray(rows)&&Array.isArray(empty));
assert.equal(empty.length,0);
assert.equal(rows.length,1);
assert.deepEqual(Reflect.ownKeys(rows[0]).sort(),['end','start']);
assert.deepEqual({...rows[0]},{start:'2024-01-31T00:00:00.000Z',end:'2024-02-01T00:00:00.000Z'});
assert.equal(read('ok',first,'2024-01-30'),null);
assert.equal(read('ok','2024-02-01','2024-02-01'),null);
assert.equal(read('empty',last,first),null);
for(const key of ['partial','missing','foreign','subject','text','cdata']) assert.equal(read(key),null,key);
assert.deepEqual(Reflect.ownKeys(scope.SharedCalendarUnion),['parse']);
const union=key=>scope.SharedCalendarUnion.parse(parser,cases[key][0],id,first,last);
const start='2024-01-01T00:00:00.000Z',end='2024-02-01T00:00:00.000Z';
const expected=[[start,'2024-01-01T06:00:00.000Z'],['2024-01-31T23:00:00.000Z',end]];
const intervals=union('many'),zero=union('empty');
for(const a of [intervals,...intervals,zero]){
 assert.ok(Array.isArray(a));
 assert.deepEqual(Reflect.ownKeys(a),[...Array.from(a,(_,i)=>String(i)),'length']);
}
assert.deepEqual(Array.from(intervals,pair=>[...pair]),expected);
assert.equal(zero.length,0);
for(const key of ['partial','missing','badSecond','detailSecond']) assert.equal(union(key),null,key);
class Element extends EventTarget{
 constructor(tag){super();this.tag=tag;this.ownerDocument={createElement:t=>new Element(t)};this.attrs={};this.children=[];}
 setAttribute(k,v){this.attrs[k]=v;}
 getAttribute(k){return this.attrs[k];}
 replaceChildren(...nodes){this.children=nodes;}
 appendChild(node){this.children.push(node);}
 fire(type){this.dispatchEvent(new Event(type));}
}
async function checkPanel(){
 const root=new Element('div'),calls=[],requests=[],live={service,reader,owner,id,gen};
 const rows=[{key:'opaque',...live}],tick=()=>new Promise(resolve=>setImmediate(resolve));
 let catalog={generation:1,rows},fixture,release,result;
 const choose=scope.SharedPeriodAction.create(()=>catalog,{
  parser,binding:()=>live,evidence:()=>({...live,allowed:true}),
  getFolder(...args){requests.push(['GetFolder',...args]);return fixtures[0][0];},
  findItem(...args){
   requests.push(['FindItem',...args]);
   return fixture==='ABA'?new Promise(resolve=>{release=resolve;}):cases[fixture][0];
  }
 });
 const ui=page.SharedPanelUI.mountPeriod(root,async(...args)=>{
  calls.push(args);
  result=await choose(...args);
  return result;
 });
 ui.setCatalog([{key:'opaque',label:'Team'}]);
 const byTag=tag=>root.children.filter(n=>n.tag===tag),[select]=byTag('select'),[output]=byTag('ul');
 const button=root.children.find(n=>n.name==='shared-load'),status=root.children.find(n=>n.getAttribute('role')==='status');
 select.selectedIndex=0;select.fire('change');
 byTag('input').forEach((input,i)=>{input.value=[first,last][i];input.fire('input');});
 assert.deepEqual(calls,[]);
 assert.deepEqual(requests,[]);
 assert.equal(button.disabled,false);
 const denied='Данные не подтверждены';
 for(const [key,message,lines,count] of [['many','Подтверждённые интервалы (UTC)',expected,3],
   ['badSecond',denied,[],2],['empty','Подтверждено: в выбранном периоде нет интервалов',[],3],
   ['partial',denied,[],2],['ABA',denied,[],2]]){
  fixture=key;result=undefined;button.fire('click');await tick();
  if(key==='ABA'){
   assert.deepEqual(requests,trace.slice(0,2));
   assert.equal(result,undefined);
   catalog={generation:2,rows:[]};catalog={generation:3,rows};
   release(cases.many[0]);await tick();
  }
  assert.deepEqual(calls.splice(0),[['opaque',start,end]]);
  assert.deepEqual(requests.splice(0),trace.slice(0,count),key);
  assert.deepEqual(structuredClone(result),message===denied?null:{key:'opaque',start,end,complete:true,intervals:lines},key);
  assert.equal(status.textContent,message);
  assert.deepEqual(output.children.map(n=>n.textContent),lines.map(pair=>pair.join(' — ')));
 }
}
assert.equal(calendar(folder,first,last),
 '<m:FindItem Traversal="Shallow"><m:ItemShape><t:BaseShape>IdOnly</t:BaseShape>'+
 '<t:AdditionalProperties><t:FieldURI FieldURI="item:ParentFolderId"/><t:FieldURI FieldURI="calendar:Start"/>'+
 '<t:FieldURI FieldURI="calendar:End"/><t:FieldURI FieldURI="calendar:IsCancelled"/>'+
 '<t:FieldURI FieldURI="calendar:LegacyFreeBusyStatus"/></t:AdditionalProperties></m:ItemShape>'+
 '<m:CalendarView MaxEntriesReturned="1000" StartDate="2024-01-01T00:00:00.000Z" EndDate="2024-02-01T00:00:00.000Z"/>'+
 '<m:ParentFolderIds><t:FolderId Id="A&amp;&lt;&gt;&apos;&quot;"/></m:ParentFolderIds></m:FindItem>');
for(const [a,b] of [[last,first],[first,'2024-02-01'],['2023-02-29','2023-03-01']])
 assert.equal(calendar(folder,a,b),null);
assert.equal(query('bad id'),null);
assert.equal(parse(0,'other'),null);
assert.equal(parse(2),null);
for(const [i,read] of [true,false].entries()){
 const result=parse(i);
 assert.equal(result.read,read);
 assert.deepEqual({...result},{id,read});
}
const service='https://mail.dept.invalid/EWS/Exchange.asmx',reader='reader@dept.invalid',owner='owner@dept.invalid',gen=7;
async function guard(mode,expected){
 let live={service,reader,owner,id,gen},confirmed=mode!=='missing',release;
 const calls=[],reply=new Promise(resolve=>{release=resolve;});
 const pending=scope.SharedFolderGuard.check(service,reader,owner,id,gen,{
  evidence:()=>confirmed?{...live,allowed:true}:null,binding:()=>live,parser,
  getFolder(...args){calls.push(args);return reply;}
 });
 const wanted=confirmed?[[service,reader,gen,query(id)]]:[];
 assert.deepEqual(calls,wanted,mode);
 if(mode==='revoke') confirmed=false;
 if(mode==='ABA'){
  live={...live,id:'other',gen:gen+1};
  live={...live,id,gen:gen+2};
 }
 release(fixtures[mode==='unreadable'?1:0][0]);
 assert.equal(await pending,expected,mode);
 assert.deepEqual(calls,wanted,mode);
}
const get=['GetFolder',service,reader,gen,query(id)];
const trace=[get,['FindItem',service,reader,gen,calendar(id,first,last)],get];
function pairFixture(mode){
 const a={service,reader,owner,id,gen},b={service,reader,owner:'second@dept.invalid',id:'Cal&2',gen:8};
 const rows=[{key:'a',...a},{key:'b',...b}],calls=[];
 let allowed=true;
 const left={
  parser,binding:()=>a,evidence:()=>mode==='missing'?null:{...a,allowed},
  getFolder(...args){calls.push(['GetFolder',...args]);return fixtures[mode==='denied'?1:0][0];},
  findItem(...args){calls.push(['FindItem',...args]);return cases.many[0];}
 },right={
  parser,binding:()=>b,evidence:()=>({...b,allowed:true}),
  getFolder(...args){calls.push(['GetFolder',...args]);return (mode==='denied2'?cases.denied2:cases.folder2)[0];},
  async findItem(...args){
   calls.push(['FindItem',...args]);
   await Promise.resolve();
   if(mode==='revoke') allowed=false;
   return (mode==='partial'?cases.partial2:mode==='cross'?cases.cross:cases.items2)[0];
  }
 };
 const second=trace.map(([op,,,,xml])=>[op,service,reader,b.gen,xml.replace('Cal&amp;1','Cal&amp;2')]);
 return {catalog:{generation:1,rows},left,right,calls,order:trace.concat(second),revoke(){allowed=false;}};
}
async function checkPair(mode,count,load=compare=>compare('a','b',start,end)){
 const {catalog,left,right,calls,order}=pairFixture(mode);
 const result=await load(scope.SharedCompareAction.create(()=>catalog,left,right));
 assert.deepEqual(calls,order.slice(0,count),mode);
 const interval=mode==='cross'?['2024-01-01T04:00:00.000Z','2024-01-01T08:00:00.000Z']:
  ['2024-01-15T09:00:00.000Z','2024-01-15T11:00:00.000Z'];
 assert.deepEqual(structuredClone(result),mode==='ok'||mode==='cross'?[
  {key:'a',start,end,complete:true,intervals:expected},
  {key:'b',start,end,complete:true,intervals:[interval]}
 ]:null,mode);
}
function selectPair(root,a=0,b=1){
 for(const [label,value] of [['Первый календарь',a],['Второй календарь',b],['Начальная дата',first],['Конечная дата',last]]){
  const field=root.children.find(n=>n.getAttribute('aria-label')===label);
  if(field.tag==='select')field.selectedIndex=value;else field.value=value;
  field.fire('change');
 }
 const button=root.children.find(n=>n.tag==='button'&&n.textContent==='Загрузить');
 const status=root.children.find(n=>n.getAttribute('role')==='status'),output=root.children.find(n=>n.tag==='ul');
 return {button,status,output};
}
async function checkCompareUI(){
 const root=new Element('div'),loads=[];
 let bridge,result;
 const ui=page.SharedCompareUI.mount(root,async(...args)=>{
  loads.push(args);
  return result=await bridge(...args);
 });
 ui.setCatalog([{key:'a',label:'A'},{key:'b',label:'B'}]);
 const {button,status,output}=selectPair(root);
 assert.deepEqual(loads,[]);
 for(const [mode,count,message,lines] of [
  ['cross',6,'Пересечения (UTC)',['2024-01-01T04:00:00.000Z — 2024-01-01T06:00:00.000Z']],
  ['denied2',4,'Данные не подтверждены',[]],['ok',6,'В выбранном периоде нет пересечений',[]]]){
  await checkPair(mode,count,async compare=>{
   bridge=compare;result=undefined;
   assert.equal(button.disabled,false);
   button.fire('click');await new Promise(resolve=>setImmediate(resolve));
   assert.deepEqual(loads.splice(0),[['a','b',start,end]]);
   assert.equal(status.textContent,message);
   assert.deepEqual(output.children.map(n=>n.textContent),lines);
   return result;
  });
 }
}
async function checkPackagedPort(){
 for(const context of [parent,page])assert.equal(context.SharedPeriodPort,undefined);
 const port=scope.SharedPeriodPort;
 assert.deepEqual(Reflect.ownKeys(port).sort(),['create','createCompare']);
 const rows=[{key:'b',label:'B'},{key:'a',label:'A'}];
 const results=[{key:'a',start,end,complete:true,intervals:expected},
  {key:'b',start,end,complete:true,intervals:[['2024-01-01T04:00:00.000Z','2024-01-01T08:00:00.000Z']]}];
 for(const compare of [false,true])for(const mode of ['ok','cancel','revoke']){
  const {host,page:client}=compare?port.createCompare():port.create();
  assert.deepEqual(Reflect.ownKeys(client).sort(),['cancel','list','load']);
  const {catalog,left,right,calls,order,revoke}=pairFixture('cross');
  const full=compare?order:trace,side=compare?right:left,find=side.findItem;
  let signal,release;
  const started=new Promise(resolve=>{signal=resolve;});
  if(mode!=='ok')side.findItem=(...args)=>{
   const reply=find(...args);
   return new Promise(resolve=>{release=()=>resolve(reply);signal(true);});
  };
  const list=()=>structuredClone(client.list());
  assert.equal(list(),null);
  assert.equal(host.open(catalog,rows,left,right),true);
  const visible=list(),{opening}=visible;
  assert.ok(Number.isSafeInteger(opening)&&opening>0);
  assert.deepEqual(visible,{opening,rows});
  assert.deepEqual(calls,[]);
  const keys=compare?['a','b']:['a'];
  const load=async n=>structuredClone(await client.load(...structuredClone([opening,n,...keys,start,end])));
  const pending=load(1);
  if(mode==='ok'){
   assert.deepEqual(await pending,compare?results:results[0]);
   assert.deepEqual(calls,full);
  }else{
   assert.equal(await Promise.race([started,pending.then(()=>false)]),true,mode);
   const prefix=full.slice(0,-1);
   assert.deepEqual(calls,prefix);
   if(mode==='cancel')assert.equal(client.cancel(opening,1),true);
   else revoke();
   release();
   assert.equal(await pending,null);
   assert.deepEqual(list(),mode==='cancel'?visible:null);
   assert.equal(await load(mode==='cancel'?1:2),null);
   assert.deepEqual(calls,prefix);
  }
  assert.equal(host.open(catalog,[{key:'b',label:id},rows[1]],left,right),false);
  assert.equal(list(),null);
 }
}
async function checkPackagedHost(){
 const rows=[{key:'b',label:'B'},{key:'a',label:'A'}];
 const tick=()=>new Promise(resolve=>setImmediate(resolve));
 const events=[];
 let view;
 const {host,page:client}=scope.SharedPeriodHost.create((...args)=>{
  events.push(['close',...structuredClone(args)]);
  view.close();
 });
 assert.deepEqual(Reflect.ownKeys(host).sort(),['check','close','open']);
 assert.deepEqual(Reflect.ownKeys(client).sort(),['cancel','list','load']);
 const bridge=Object.fromEntries(['list','load','cancel'].map(name=>[name,async(...args)=>{
  const request=structuredClone(args);
  events.push([name,...request]);
  const reply=structuredClone(await client[name](...request));
  events.push([name+'Result',reply]);
  return reply;
 }]));
 for(const [opening,mode] of [[1,'single'],[2,'compare']]){
  const compare=mode==='compare',root=new Element('div');
  const {catalog,left,right,calls,order,revoke}=pairFixture('cross');
  const full=compare?order:trace,prefix=full.slice(0,-1),side=compare?right:left;
  const find=side.findItem;
  let release;
  side.findItem=(...args)=>{
   const reply=find(...args);
   if(release)return reply;
   return new Promise(resolve=>{release=()=>resolve(reply);});
  };
  assert.equal(host.open(mode,catalog,rows,left,right),true);
  view=compare?page.SharedPeriodPage.mountCompare(root,bridge):page.SharedPeriodPage.mount(root,bridge);
  assert.equal(await view.refresh(),true);
  const fields=tag=>root.children.filter(n=>n.tag===tag);
  const status=()=>root.children.find(n=>n.getAttribute('role')==='status').textContent;
  const lines=()=>fields('ul')[0].children.map(n=>n.textContent);
  const keys=compare?['a','b']:['a'];
  const labels=()=>fields('p').slice(0,keys.length).map(n=>n.textContent);
  assert.equal(fields('select').length,keys.length);
  for(const [i,select] of fields('select').entries()){
   assert.deepEqual(select.children.map(n=>n.textContent),['B','A']);
   select.selectedIndex=1-i;select.fire('change');
  }
  const dates=fields('input');
  for(const [i,date] of dates.entries()){date.value=[first,last][i];date.fire('input');}
  const button=fields('button').find(n=>n.textContent==='Загрузить');
  const list=[['list'],['listResult',{opening,rows}]];
  const load=n=>['load',opening,n,...keys,start,end];
  assert.deepEqual(labels(),compare?['A','B']:['A']);
  assert.equal(button.disabled,false);
  assert.deepEqual(events.splice(0),list);
  assert.deepEqual(calls,[]);
  button.fire('click');await tick();
  assert.deepEqual(events.splice(0),[load(1)]);
  assert.deepEqual(calls,prefix);
  dates[1].value='2024-01-30';dates[1].fire('input');await tick();
  assert.deepEqual(events.splice(0),[['cancel',opening,1],['cancelResult',true]]);
  release();await tick();
  assert.deepEqual(events.splice(0),[['loadResult',null]]);
  assert.deepEqual(calls,prefix);
  assert.deepEqual(lines(),[]);
  assert.equal(host.check(),true);
  dates[1].value=last;dates[1].fire('input');
  assert.equal(button.disabled,false);
  assert.deepEqual(events,[]);
  button.fire('click');await tick();
  const a={key:'a',start,end,complete:true,intervals:expected};
  const b={key:'b',start,end,complete:true,intervals:[['2024-01-01T04:00:00.000Z','2024-01-01T08:00:00.000Z']]};
  assert.deepEqual(events.splice(0),[load(2),['loadResult',compare?[a,b]:a],...list]);
  assert.deepEqual(calls,prefix.concat(full));
  assert.equal(host.check(),true);
  assert.equal(status(),compare?'Пересечения (UTC)':'Подтверждённые интервалы (UTC)');
  assert.deepEqual(lines(),compare?['2024-01-01T04:00:00.000Z — 2024-01-01T06:00:00.000Z']:expected.map(pair=>pair.join(' — ')));
  revoke();
  assert.equal(host.check(),false);
  assert.equal(host.check(),false);
  assert.equal(client.list(),null);
  assert.equal(status(),'Доступ отозван');
  assert.deepEqual(lines(),[]);
  assert.deepEqual(labels().map(label=>label??''),keys.map(()=>''));
  assert.equal(fields('select').length,keys.length);
  for(const select of fields('select')){
   assert.equal(select.disabled,true);
   assert.deepEqual(select.children,[]);
  }
  assert.equal(fields('button')[0].disabled,true);
  assert.deepEqual(events.splice(0),[['close']]);
  assert.deepEqual(calls,prefix.concat(full));
  view.destroy();
 }
}
async function checkPackagedContext(){
 const privateVM={URL},uiVM={};
 vm.runInNewContext(source,privateVM);
 vm.runInNewContext(panel,uiVM);
 const {SharedPeriodContext:context}=privateVM,{SharedPeriodPage:adapter}=uiVM;
 const visible=[{key:'b',label:'B'},{key:'a',label:'A'}];
 const a={key:'a',start,end,complete:true,intervals:expected};
 const b={key:'b',start,end,complete:true,intervals:[['2024-01-01T04:00:00.000Z','2024-01-01T08:00:00.000Z']]};
 for(const mode of ['single','compare']){
  const compare=mode==='compare',keys=compare?['a','b']:['a'];
  const mount=compare?adapter.mountCompare:adapter.mount;
  const boxes=new Map(),resolutions=[],events=[],root=new Element('div');
  for(const key of ['x','y']){
   const f=pairFixture('cross');
   boxes.set(key,{...f,box:{service,reader,generation:key==='x'?10:11,catalog:f.catalog,visible,sources:[f.left,f.right]}});
  }
  const x=boxes.get('x'),y=boxes.get('y'),full=compare?x.order:trace,prefix=full.slice(0,-1);
  const side=compare?x.right:x.left,send=side.findItem;
  let signal;
  side.findItem=(...args)=>{
   const reply=send(...args);
   return new Promise(resolve=>signal(()=>resolve(reply)));
  };
  const closed=context.create();
  assert.equal(closed.page.select('x',mode),false);
  assert.equal(closed.page.list(),null);
  assert.equal(await closed.page.load(1,1,...keys,start,end),null);
  assert.equal(closed.host.check(),false);
  const blocked=mount(root,closed.page);
  assert.equal(await blocked.refresh(),false);
  const blockedButton=root.children.find(n=>n.textContent==='Загрузить');
  assert.equal(blockedButton.disabled,true);
  blockedButton.fire('click');
  assert.deepEqual(x.calls,[]);assert.deepEqual(y.calls,[]);
  blocked.destroy();closed.host.destroy();
  const {host,page:client}=context.create((...args)=>{
   resolutions.push(args);
   return boxes.get(args[0])?.box;
  },(...args)=>{events.push(['close',...args]);view.close();});
  assert.deepEqual(Reflect.ownKeys(host).sort(),['check','destroy']);
  assert.deepEqual(Reflect.ownKeys(client).sort(),['cancel','close','list','load','select']);
  let pending;
  const bridge={
   list(){const value=structuredClone(client.list());events.push(['list',value]);return value;},
   cancel(...args){const ok=client.cancel(...args);events.push(['cancel',...args,ok]);return ok;},
   load(...args){events.push(['load',...args]);return pending=client.load(...structuredClone(args)).then(structuredClone);}
  };
  assert.equal(client.select('x',mode),true);
  const view=mount(root,bridge),fields=tag=>root.children.filter(n=>n.tag===tag);
  let button,until;
  const lines=()=>fields('ul')[0].children.map(n=>n.textContent);
  const status=()=>root.children.find(n=>n.getAttribute('role')==='status').textContent;
  const labels=()=>fields('p').slice(0,keys.length).map(n=>n.textContent??'');
  async function prepare(opening){
   assert.equal(await view.refresh(),true);
   button=fields('button').find(n=>n.textContent==='Загрузить');
   until=fields('input')[1];
   assert.deepEqual(events.splice(0),[['list',{opening,rows:visible}]]);
   for(const [i,s] of fields('select').entries()){
    assert.deepEqual(s.children.map(n=>n.textContent),['B','A']);
    s.selectedIndex=1-i;s.fire('change');
   }
   for(const [i,d] of fields('input').entries()){d.value=[first,last][i];d.fire('input');}
   assert.deepEqual(labels(),compare?['A','B']:['A']);
   assert.equal(button.disabled,false);
  }
  function cleared(){
   assert.equal(status(),'Доступ отозван');
   assert.deepEqual(lines(),[]);
   assert.deepEqual(labels(),keys.map(()=>''));
   for(const s of fields('select')){assert.equal(s.disabled,true);assert.deepEqual(s.children,[]);}
   assert.equal(button.disabled,true);
  }
  async function hold(action,opening=1){
   const started=new Promise(resolve=>{signal=resolve;});
   pending=undefined;button.fire('click');
   assert.deepEqual(events.splice(0),[['load',opening,action,...keys,start,end]]);
   const release=await Promise.race([started,pending.then(()=>null)]);
   assert.equal(typeof release,'function');
   assert.deepEqual(x.calls,prefix);
   return {release,done:pending};
  }
  await prepare(1);
  assert.deepEqual(x.calls,[]);assert.deepEqual(y.calls,[]);
  const cancelled=await hold(1);
  until.value='2024-01-30';until.fire('input');
  assert.deepEqual(events.splice(0),[['cancel',1,1,true]]);
  cancelled.release();assert.equal(await cancelled.done,null);
  assert.deepEqual(x.calls.splice(0),prefix);
  assert.deepEqual(lines(),[]);assert.equal(host.check(),true);
  until.value=last;until.fire('input');
  const old=await hold(2);
  assert.equal(client.select('y',mode),true);
  assert.deepEqual(events.splice(0),[['close'],['cancel',1,2,false]]);
  cleared();await prepare(2);
  assert.deepEqual(y.calls,[]);
  button.fire('click');
  assert.deepEqual(await pending,compare?[a,b]:a);
  // Drain the page's post-load list and render after the actual load settles.
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(events.splice(0),[['load',2,3,...keys,start,end],['list',{opening:2,rows:visible}]]);
  function rendered(){
   assert.equal(status(),compare?'Пересечения (UTC)':'Подтверждённые интервалы (UTC)');
   assert.deepEqual(lines(),compare?['2024-01-01T04:00:00.000Z — 2024-01-01T06:00:00.000Z']:expected.map(p=>p.join(' — ')));
   assert.deepEqual(y.calls,full);
  }
  rendered();old.release();assert.equal(await old.done,null);
  await new Promise(resolve=>setImmediate(resolve));
  rendered();assert.deepEqual(x.calls,prefix);
  y.revoke();assert.equal(host.check(),false);cleared();
  assert.equal(client.list(),null);assert.equal(await client.load(2,4,...keys,start,end),null);
  assert.deepEqual(events,[['close']]);assert.deepEqual(y.calls,full);
  events.length=0;
  assert.equal(client.select('x',mode),true);
  await prepare(3);
  assert.deepEqual(x.calls.splice(0),prefix);
  const stale=await hold(4,3);
  x.box.generation++;
  stale.release();assert.equal(await stale.done,null);
  assert.equal(host.check(),false);cleared();
  assert.deepEqual(events,[['close'],['cancel',3,4,false]]);
  assert.deepEqual(x.calls,prefix);
  assert.deepEqual([...new Set(resolutions.map(args=>args[0]))],['x','y']);
  for(const args of resolutions)assert.equal(args.length,1);
  view.destroy();host.destroy();
 }
}
async function checkPackagedPeriod(){
 for(const context of [parent,page])assert.equal(context.SharedPeriodBoundary,undefined);
 for(const context of [parent,page,scope])assert.equal(context.SharedPeriodSession,undefined);
 assert.deepEqual(Reflect.ownKeys(scope.SharedPeriodBoundary),['create']);
 const {catalog,left,right,calls,order}=pairFixture('ok'),root=new Element('div'),loads=[];
 const visible=[{key:'b',label:'B'},{key:'a',label:'A'}],second=order.slice(3);
 let mode,allowed=true,result;
 const get=right.getFolder;
 right.evidence=()=>({...right.binding(),allowed});
 right.getFolder=(...args)=>{
  const reply=get(...args);
  if(mode==='change'&&calls.length===1)until.value='2024-01-30';
  return reply;
 };
 right.findItem=(...args)=>{
  calls.push(['FindItem',...args]);
  return (mode==='empty'?cases.empty:cases.items2)[0];
 };
 const ui=page.SharedPanelUI.mountPeriod(root,async(...args)=>{
  loads.push(args);
  return result=await load(...args);
 });
 const host=scope.SharedPeriodBoundary.create(ui.isLoadCurrent);
 host.open(catalog,visible,left,right);
 const view=host.view(),{rows,load}=view;
 assert.deepEqual(Reflect.ownKeys(view).sort(),['load','rows']);
 assert.deepEqual(structuredClone(rows),visible);
 for(const row of rows)assert.deepEqual(Reflect.ownKeys(row).sort(),['key','label']);
 ui.setCatalog(structuredClone(rows));
 const tag=t=>root.children.find(n=>n.tag===t),select=tag('select');
 const [from,until]=root.children.filter(n=>n.tag==='input');
 const button=root.children.find(n=>n.name==='shared-load');
 const status=()=>root.children.find(n=>n.getAttribute('role')==='status').textContent;
 const lines=()=>tag('ul').children.map(n=>n.textContent);
 assert.deepEqual(select.children.map(n=>n.textContent),['B','A']);
 select.selectedIndex=0;select.fire('change');
 from.value=first;from.fire('input');until.value=last;until.fire('input');
 const interval=['2024-01-15T09:00:00.000Z','2024-01-15T11:00:00.000Z'];
 for(mode of ['change','ok','empty','ok']){
  assert.equal(button.disabled,false);
  assert.deepEqual(calls,[]);
  assert.deepEqual(loads,[]);
  result=undefined;button.fire('click');await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(loads.splice(0),[['b',start,end]]);
  assert.deepEqual(calls.splice(0),mode==='change'?second.slice(0,1):second,mode);
  assert.equal(ui.isLoadCurrent(),false);
  assert.ok(host.view());
  if(mode==='change'){
   assert.equal(result,null);
   assert.equal(status(),'Нажмите «Загрузить»');
   assert.deepEqual(lines(),[]);
   until.value=last;until.fire('input');
   continue;
  }
  const intervals=mode==='empty'?[]:[interval];
  assert.deepEqual(structuredClone(result),{key:'b',start,end,complete:true,intervals});
  assert.equal(status(),mode==='empty'?'Подтверждено: в выбранном периоде нет интервалов':'Подтверждённые интервалы (UTC)');
  assert.deepEqual(lines(),intervals.map(pair=>pair.join(' — ')));
 }
 allowed=false;
 assert.equal(host.view(),null);
 ui.revoke();
 assert.equal(status(),'Доступ отозван');
 assert.deepEqual(lines(),[]);
 assert.deepEqual(tag('select').children,[]);
 assert.equal(tag('select').disabled,true);
 allowed=true;
 assert.equal(host.view(),null);
 assert.equal(await load('b',start,end),null);
 assert.deepEqual(calls,[]);
}
async function checkPackagedLatePeriod(){
 for(let stop=1;stop<=3;stop++)for(const field of ['evidence','binding']){
  const {catalog,left,right,calls,order}=pairFixture('cross'),tag=`${field}@${stop}`;
  const full=order.slice(3),prefix=full.slice(0,stop),args=['b',start,end];
  const visible=[{key:'b',label:'B'},{key:'a',label:'A'}],root=new Element('div');
  // Keep the boundary live independently of UI cancellation, even for saved loads.
  const host=scope.SharedPeriodBoundary.create(),loads=[];
  let lost,release,load,pending;
  for(const side of [left,right]){
   const read=side[field];
   side[field]=()=>lost!==side?read():field==='evidence'?{...read(),allowed:false}:null;
  }
  for(const method of ['getFolder','findItem']){
   const send=right[method];
   right[method]=(...params)=>{
    const reply=send(...params);
    if(calls.length===stop)return new Promise(resolve=>{release=()=>resolve(reply);});
    return reply;
   };
  }
  const ui=page.SharedPanelUI.mountPeriod(root,(...params)=>{
   loads.push(params);
   return pending=load(...params);
  });
  const node=t=>root.children.find(n=>n.tag===t);
  function checkScreen(status,lines,labels){
   assert.equal(root.children.find(n=>n.getAttribute('role')==='status').textContent,status,tag);
   assert.deepEqual(node('ul').children.map(n=>n.textContent),lines,tag);
   assert.deepEqual(node('select').children.map(n=>n.textContent),labels,tag);
   assert.equal(node('p').textContent,labels[0],tag);
   assert.equal(node('select').disabled,!labels.length,tag);
   assert.equal(node('button').disabled,!labels.length,tag);
  }
  function open(){
   host.open(catalog,visible,left,right);
   const view=host.view();
   assert.deepEqual(Reflect.ownKeys(view).sort(),['load','rows']);
   assert.deepEqual(structuredClone(view.rows),visible);
   for(const row of view.rows)assert.deepEqual(Reflect.ownKeys(row).sort(),['key','label']);
   load=view.load;
   ui.setCatalog(structuredClone(view.rows));
   node('select').selectedIndex=0;node('select').fire('change');
   for(const [i,input] of root.children.filter(n=>n.tag==='input').entries()){
    input.value=[first,last][i];input.fire('input');
   }
   return load;
  }
  const saved=open();
  assert.deepEqual(calls,[]);
  node('button').fire('click');
  const old=pending;
  let settled=false;
  old.then(()=>{settled=true;});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(typeof release,'function',tag);
  assert.deepEqual(loads,[args]);
  assert.deepEqual(calls,prefix,tag);
  lost=left;
  assert.equal(host.view().load,saved,tag);
  checkScreen('Проверка…',[],['B','A']);
  lost=right;
  assert.equal(host.view(),null,tag);
  ui.revoke();
  checkScreen('Доступ отозван',[],[]);
  lost=null;
  assert.equal(host.view(),null,tag);
  assert.equal(await saved(...args),null,tag);
  // Same catalog and generation, different interval for the new request.
  right.findItem=(...params)=>{calls.push(['FindItem',...params]);return cases.items2[0];};
  const fresh=open();
  assert.equal(await saved(...args),null,tag);
  assert.deepEqual(calls,prefix,tag);
  node('button').fire('click');
  const result=await pending,interval=['2024-01-15T09:00:00.000Z','2024-01-15T11:00:00.000Z'];
  assert.deepEqual(Reflect.ownKeys(result).sort(),['complete','end','intervals','key','start']);
  assert.deepEqual(Reflect.ownKeys(result.intervals),['0','length']);
  assert.deepEqual(Reflect.ownKeys(result.intervals[0]),['0','1','length']);
  assert.deepEqual(structuredClone(result),{key:'b',start,end,complete:true,intervals:[interval]});
  function checkFresh(){
   assert.equal(host.view().load,fresh,tag);
   checkScreen('Подтверждённые интервалы (UTC)',[interval.join(' — ')],['B','A']);
   assert.deepEqual(loads,[args,args],tag);
   assert.deepEqual(calls,prefix.concat(full),tag);
  }
  checkFresh();
  assert.equal(settled,false,tag);
  release();
  assert.equal(await old,null,tag);
  assert.equal(await saved(...args),null,tag);
  await new Promise(resolve=>setImmediate(resolve));
  checkFresh();
 }
}
async function checkPackagedBoundary(){
 for(const context of [parent,page])assert.equal(context.SharedCompareBoundary,undefined);
 assert.deepEqual(Reflect.ownKeys(scope.SharedCompareBoundary),['create']);
 for(const [mode,count] of [['cross',6],['missing',0],['close',5]]){
  const host=scope.SharedCompareBoundary.create(),root=new Element('div'),loads=[];
  const {catalog,left,right,calls,order}=pairFixture(mode==='close'?'cross':mode);
  const visible=[{key:'b',label:'B'},{key:'a',label:'A'}],args=['a','b',start,end];
  if(mode==='close'){
   const find=right.findItem;
   right.findItem=(...params)=>{const pending=find(...params);host.close();return pending;};
  }
  const open=()=>host.open(catalog,visible,left,right);
  open();
  const view=host.view(),{rows,load}=view;
  assert.deepEqual(Reflect.ownKeys(view).sort(),['load','rows']);
  assert.deepEqual(structuredClone(rows),visible);
  for(const [i,row] of rows.entries()){
   assert.deepEqual(Reflect.ownKeys(row).sort(),['key','label']);
   assert.notEqual(row,visible[i]);
  }
  let result;
  page.SharedCompareUI.mount(root,async(...params)=>{
   loads.push(params);
   return result=await load(...params);
  }).setCatalog(structuredClone(rows));
  const {button,status,output}=selectPair(root,1,0);
  assert.equal(button.disabled,false);
  assert.deepEqual(loads,[]);
  assert.deepEqual(calls,[]);
  button.fire('click');await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(loads,[args]);
  assert.deepEqual(calls,order.slice(0,count),mode);
  const ok=mode==='cross';
  if(!ok)assert.equal(result,null);
  else assert.deepEqual(structuredClone(result),[
   {key:'a',start,end,complete:true,intervals:expected},
   {key:'b',start,end,complete:true,intervals:[['2024-01-01T04:00:00.000Z','2024-01-01T08:00:00.000Z']]}
  ]);
  assert.equal(status.textContent,ok?'Пересечения (UTC)':'Данные не подтверждены');
  assert.deepEqual(output.children.map(n=>n.textContent),ok?['2024-01-01T04:00:00.000Z — 2024-01-01T06:00:00.000Z']:[]);
  open();
  assert.ok(host.view());
  assert.equal(await load(...args),null);
  assert.deepEqual(calls,order.slice(0,count),mode);
 }
}
function packagedScreen(host){
 const root=new Element('div'),loads=[];
 let load;
 const ui=page.SharedCompareUI.mount(root,(...args)=>{
  const pending=load(...args);
  loads.push({args,pending});
  return pending;
 });
 function recheck(){
  const view=host.view();
  if(!view)ui.revoke();
  return view;
 }
 function show(){
  const view=recheck();
  load=view.load;
  ui.setCatalog(structuredClone(view.rows));
  return load;
 }
 function click(a=0,b=1){
  const {button}=selectPair(root,a,b);
  assert.equal(button.disabled,false);
  const i=loads.length;
  button.fire('click');
  assert.equal(loads.length,i+1);
  return loads[i];
 }
 function check(revoked=false){
  const labels=root.children.filter(n=>n.tag==='p').slice(0,2);
  assert.deepEqual(labels.map(n=>n.textContent),revoked?['','']:['A','B']);
  assert.equal(root.children.find(n=>n.getAttribute('role')==='status').textContent,
   revoked?'Доступ отозван':'Пересечения (UTC)');
  assert.deepEqual(root.children.find(n=>n.tag==='ul').children.map(n=>n.textContent),
   revoked?[]:['2024-01-01T04:00:00.000Z — 2024-01-01T06:00:00.000Z']);
  assert.equal(root.children.find(n=>n.tag==='button').disabled,revoked);
 }
 return {show,recheck,click,check};
}
async function checkPackagedRevoke(){
 // Zero keeps the completed-load case; otherwise hold the indicated reply.
 for(let stop=0;stop<=6;stop++)
 for(const name of ['left','right'])for(const field of ['evidence','binding']){
  const host=scope.SharedCompareBoundary.create(),screen=packagedScreen(host);
  const f=pairFixture('cross'),side=f[name],read=side[field];
  const prefix=stop?f.order.slice(0,stop):f.order,tag=`${name}.${field}@${stop}`;
  let lost=false,release;
  if(stop)for(const source of [f.left,f.right])for(const method of ['getFolder','findItem']){
   const send=source[method];
   source[method]=(...args)=>{
    const reply=send(...args);
    if(f.calls.length!==stop)return reply;
    return new Promise(resolve=>{release=()=>resolve(reply);});
   };
  }
  side[field]=()=>!lost?read():field==='evidence'?{...read(),allowed:false}:{...read(),gen:99};
  const open=()=>{
   host.open(f.catalog,[{key:'a',label:'A'},{key:'b',label:'B'}],f.left,f.right);
   return screen.show();
  };
  const saved=open(),{args,pending}=screen.click();
  assert.deepEqual(args,['a','b',start,end]);
  if(stop){
   await new Promise(resolve=>setImmediate(resolve));
   assert.equal(typeof release,'function',tag);
  }else{
   assert.ok(await pending);
   assert.ok(screen.recheck());screen.check();
  }
  assert.deepEqual(f.calls,prefix,tag);
  lost=true;
  assert.equal(screen.recheck(),null,tag);
  screen.check(true);
  lost=false;
  assert.equal(host.view(),null);
  if(stop){
   assert.deepEqual(f.calls,prefix,tag);
   release();
   assert.equal(await pending,null,tag);
   screen.check(true);
   assert.equal(host.view(),null);
   assert.deepEqual(f.calls,prefix,tag);
  }
  assert.equal(await saved(...args),null);
  screen.check(true);
  open();
  assert.equal(await saved(...args),null);
  assert.deepEqual(f.calls,prefix,tag);
  assert.ok(await screen.click().pending);
  screen.check();
  assert.deepEqual(f.calls,prefix.concat(f.order),tag);
 }
}
async function checkPackagedLatePair(){
 for(let stop=1;stop<=6;stop++){
  const host=scope.SharedCompareBoundary.create(),screen=packagedScreen(host);
  const {catalog,left,right,calls,order}=pairFixture('cross');
  const c={service,reader,owner:'third@dept.invalid',id:'Cal&3',gen:9};
  catalog.rows.push({key:'c',...c});
  let allowed=true,secondAllowed=true,release;
  right.evidence=()=>({...right.binding(),allowed:secondAllowed});
  const third={parser,binding:()=>c,evidence:()=>({...c,allowed}),
   getFolder(...args){calls.push(['GetFolder',...args]);return cases.folder3[0];},
   findItem(...args){calls.push(['FindItem',...args]);return cases.items3[0];}};
  const prefix=trace.map(([op,,,,xml])=>[op,service,reader,c.gen,xml.replace('Cal&amp;1','Cal&amp;3')]).concat(trace).slice(0,stop);
  for(const side of [third,left])for(const method of ['getFolder','findItem']){
   const send=side[method];
   side[method]=(...args)=>{
    const reply=send(...args);
    if(calls.length!==stop)return reply;
    return new Promise(resolve=>{release=()=>resolve(reply);});
   };
  }
  host.open(catalog,[{key:'a',label:'A'},{key:'b',label:'B'},{key:'c',label:'C'}],left,right,third);
  screen.show();
  const old=screen.click(2,0);
  assert.deepEqual(old.args,['c','a',start,end]);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(typeof release,'function');
  assert.deepEqual(calls,prefix);
  const fresh=screen.click();
  assert.deepEqual(fresh.args,['a','b',start,end]);
  await new Promise(resolve=>setImmediate(resolve));
  screen.check();
  assert.deepEqual(calls,prefix.concat(order));
  assert.deepEqual(Array.from(await fresh.pending,row=>row.key),['a','b']);
  release();
  assert.equal(await old.pending,null);
  allowed=false;
  assert.ok(screen.recheck());screen.check();
  allowed=true;secondAllowed=false;
  assert.equal(screen.recheck(),null);screen.check(true);
  assert.deepEqual(calls,prefix.concat(order));
 }
}
for(const context of [parent,scope,page])assert.equal(context.SharedCompareSession,undefined);
async function checkSourceSession(){
 const bridge={SharedCompareUI:page.SharedCompareUI,SharedCompareBoundary:scope.SharedCompareBoundary};
 vm.runInNewContext(sessionSource,bridge);
 for(const [mode,count] of [['missing',0],['revoke',5],['cross',6]]){
  const root=new Element('div'),session=bridge.SharedCompareSession.create(root);
  const {catalog,left,right,calls,order,revoke}=pairFixture(mode);
  const visible=[{key:'b',label:'B'},{key:'a',label:'A'}];
  session.open(catalog,visible,left,right);
  const {button,status,output}=selectPair(root,1,0);
  const labels=root.children.filter(n=>n.tag==='p').slice(0,2);
  assert.equal(button.disabled,false);
  assert.deepEqual(calls,[]);
  button.fire('click');await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(calls,order.slice(0,count),mode);
  if(mode!=='cross'){
   assert.equal(status.textContent,'Данные не подтверждены');
   assert.deepEqual(output.children,[]);
   continue;
  }
  assert.deepEqual(labels.map(n=>n.textContent),['A','B']);
  assert.deepEqual(output.children.map(n=>n.textContent),['2024-01-01T04:00:00.000Z — 2024-01-01T06:00:00.000Z']);
  revoke();session.recheck();
  assert.deepEqual(calls,order);
  assert.deepEqual(labels.map(n=>n.textContent),['','']);
  assert.deepEqual(output.children,[]);
  assert.deepEqual(root.children,[]);
 }
}
async function checkRead(mode,wanted,count){
 const live={service,reader,owner,id,gen},calls=[];
 let allowed=true;
 const result=await scope.SharedCalendarRead.read(service,reader,owner,id,gen,first,last,{
  parser,binding:()=>live,evidence:()=>({...live,allowed}),
  getFolder(...args){
   calls.push(['GetFolder',...args]);
   return fixtures[mode==='unreadable'&&calls.length===3?1:0][0];
  },
  async findItem(...args){
   calls.push(['FindItem',...args]);
   await Promise.resolve();
   if(mode==='revoke') allowed=false;
   return (cases[mode]??cases.many)[0];
  }
 });
 assert.deepEqual(calls,trace.slice(0,count),mode);
 assert.deepEqual(structuredClone(result),wanted,mode);
}
(async()=>{
 if(sessionSource!==undefined){
  await checkSourceSession();
  process.stdout.write(query(id));
  return;
 }
 await checkPersonalFiles();
 await checkSeries();
 for(const [mode,count] of [['ok',6],['denied',1],['revoke',5],['partial',5]]) await checkPair(mode,count);
 await checkCompareUI();
 await checkPackagedPort();
 await checkPackagedHost();
 await checkPackagedContext();
 await checkPackagedPeriod();
 await checkPackagedLatePeriod();
 await checkPackagedBoundary();
 await checkPackagedRevoke();
 await checkPackagedLatePair();
 await checkRead('many',expected,3);
 await checkRead('empty',[],3);
 await checkRead('unreadable',null,3);
 for(const mode of ['revoke','partial','missing']) await checkRead(mode,null,2);
 await checkPanel();
 await guard('allowed',true);
 for(const mode of ['unreadable','missing','revoke','ABA']) await guard(mode,false);
 process.stdout.write(query(id));
})().catch(error=>{console.error(error);process.exitCode=1;});
'''
  request=('<m:GetFolder><m:FolderShape><t:BaseShape>IdOnly</t:BaseShape>'
   '<t:AdditionalProperties><t:FieldURI FieldURI="folder:FolderClass"/>'
   '<t:FieldURI FieldURI="folder:EffectiveRights"/></t:AdditionalProperties></m:FolderShape>'
   '<m:FolderIds><t:FolderId Id="Cal&amp;1"/></m:FolderIds></m:GetFolder>')
  def run(**extra):
   # Keep the runner off the Windows command line.
   payload=json.dumps(dict(source=source,runtime=runtime,panel=panel,fixtures=fixtures,cases=cases,**extra))
   result=subprocess.run(['node','-'],input='const input='+payload+';\n'+runner,
    encoding='utf8',stdout=subprocess.PIPE,check=True,timeout=30)
   self.assertEqual(result.stdout,request)
  run(meetings=meetings)
  # Isolate the existing source-only session check from the archive VM.
  run(sessionSource=(ROOT/'xpi/shared-compare-session.js').read_text(encoding='utf8'))
 def test_single_xpi_and_preset(self):
  with tempfile.TemporaryDirectory(dir=os.environ.get('TMPDIR') or os.environ.get('TEMP')) as tmp:
   p=Path(tmp)/'calendar.xpi';args=[sys.executable,str(ROOT/'scripts/build_xpi.py'),'--out',str(p)]
   subprocess.run(args,check=True,capture_output=True);raw=p.read_bytes();subprocess.run(args,check=True,capture_output=True);self.assertEqual(raw,p.read_bytes())
   with ZipFile(p) as z:
    self.assert_static_package(z)
    self.assertIsNone(z.testzip());default={n:z.read(n) for n in z.namelist()};m=json.loads(default['manifest.json']);g=m['browser_specific_settings']['gecko'];self.assertEqual((g['strict_min_version'],g['strict_max_version']),('140.15.0','163.*'));self.assertEqual(g['id'],'ews-calendar@client.local');self.assertEqual(m,MANIFEST);self.assertEqual(json.loads(default['site.json']),{'endpoint':'','domains':[],'auth':'system'});parent=default[m['experiment_apis']['ewsReader']['parent']['script']];self.assertNotIn(b'loadSubScript',parent);self.assertNotIn(b'@ews:static-helpers',parent);self.assertIn(b'var OrganizerController=',parent);self.assertNotIn('organizer-controller.js',default)
   site=Path(tmp)/'site.json';cfg={'endpoint':'https://mail.dept.invalid/EWS/Exchange.asmx','domains':['dept.invalid'],'auth':'system'};site.write_text(json.dumps(cfg),encoding='utf8');subprocess.run(args+['--site',str(site)],check=True,capture_output=True)
   with ZipFile(p) as z:
    self.assert_static_package(z)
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
