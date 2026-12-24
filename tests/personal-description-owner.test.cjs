'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), vm = require('node:vm');
const scope = vm.createContext({structuredClone});
for (const name of ['core','meeting-wire','meeting-controller','personal-file-check',
  'personal-description-risk','personal-description-summary'])
  vm.runInContext(fs.readFileSync(`xpi/${name}.js`,'utf8'),scope,{filename:name});
const {Ews:{soap,m,t},MeetingWire:wire} = scope;
const el = (localName,data=[],attrs={},namespaceURI=t) => ({localName,namespaceURI,
  children:Array.isArray(data)?data:[],textContent:typeof data==='string'?data:'',
  getAttribute:k=>attrs[k]??null,getAttributeNS:()=>null,getElementsByTagNameNS:()=>[]});
function response(op,box) {
  const msg = el(op+'ResponseMessage',[el('ResponseCode','NoError',{},m),box],{ResponseClass:'Success'},m);
  const reply = el(op+'Response',[el('ResponseMessages',[msg],{},m)],{},m);
  return {documentElement:el('Envelope',[el('Body',[reply],{},soap)],{},soap)};
}
const reasons = ['Описание содержит разметку.','Не удалось проверить описание.',
  'В описании есть ссылка на встроенное содержимое.','Сведения о вложениях не подтверждены.'];
function requests({b,row}) {
  const folders = ['',b.email].map(owner=>[b,'GetFolder',wire.folderRequest('calendar',owner)]);
  return [...folders,[b,'GetItem',wire.personalReadRequest(row.id,true,true)],
    ...folders,[b,'GetItem',wire.personalDescriptionRequest(row.id)]];
}
function fixture() {
  const row = {id:'event&1',ck:'private-version',title:'Тема',itemType:'Single',cancelled:false,
    guests:[],dateOnly:false,a:'2030-07-15T09:00:00Z',b:'2030-07-15T10:00:00Z'};
  const b = {key:'box',email:'me@example.invalid',gen:3,ready:true,rows:[row],c:{getProperty:()=>false}};
  const proof = {mailboxKey:b.key,itemId:row.id,changeKey:row.ck,owner:b.email,generation:7,folderId:'cal',
    personal:true,complete:true,canRead:true};
  const fields = [el('ItemId',[],{Id:row.id,ChangeKey:row.ck}),el('ParentFolderId',[],{Id:'cal'}),
    el('CalendarItemType','Single'),el('IsMeeting','false'),el('IsCancelled','false'),el('IsRecurring','false'),
    el('IsAllDayEvent','false'),el('Start',row.a),el('End',row.b)];
  const address = el('EmailAddress',b.email), read = el('Read','true');
  const best = [...fields,el('Organizer',[el('Mailbox',[address,el('RoutingType','SMTP')])]),
    el('EffectiveRights',[read,el('Modify','false')]),el('Body','<img src="cid:private">',{BodyType:'HTML',IsTruncated:'false'})];
  const f = {row,b,proof,best,address,read,current:b,calls:[],folder:'cal',parsed:0};
  const parser = {parseFromString(xml) {
    if (xml==='<primary/>' || xml==='<selected/>') return response('GetFolder',el('Folders',[
      el('CalendarFolder',[el('FolderId',[],{Id:xml==='<primary/>'?'cal':f.folder})])],{},m));
    if (xml==='<best/>') { f.parsed++; f.onParse?.(); }
    else if (xml!=='<card/>') throw Error('Неизвестный ответ');
    return response('GetItem',el('Items',[el('CalendarItem',xml==='<best/>'?best:fields)],{},m));
  }};
  f.parser = parser;
  f.controller = new scope.MeetingController({binding:k=>k===b.key?f.current:null,offline:()=>false,
    ownerStillMatches:()=>true,parser:()=>parser,credentials:()=>f.auth?.(),
    call(binding,auth,op,body) {
      f.calls.push([binding,op,body]);
      if (op==='GetFolder') {
        f.onFolder?.();
        return body.includes(b.email)?'<selected/>':'<primary/>';
      }
      if (op==='GetItem' && body===wire.personalReadRequest(row.id,true,true)) return '<card/>';
      if (op==='GetItem' && body===wire.personalDescriptionRequest(row.id)) return f.fetch?f.fetch():'<best/>';
      throw Error('Неизвестный запрос');
    }});
  f.owner = () => scope.PersonalDescriptionOwner(f.controller,()=>f.proof);
  return f;
}

test('Контрпример: совпадение Id и версии не исключает чужого организатора в Best',async()=>{
  const f = fixture();
  f.address.textContent = 'other@example.invalid';
  const reply = {mailboxKey:'box',mode:'Best',xml:'<best/>',parser:f.parser};
  assert.deepEqual(Array.from(scope.PersonalDescriptionSummary(f.proof,reply)),reasons);
  const page = await f.owner().inspect();
  assert.equal(await page.read(),null);
});
vm.runInContext(fs.readFileSync('xpi/personal-description-owner.js','utf8'),scope);

function switchBothFolders(f) {
  f.folder = 'other';
  const parse = f.parser.parseFromString;
  f.parser.parseFromString = xml => parse(xml==='<primary/>'?'<selected/>':xml);
}

test('Контрпример: смена обеих папок после inspect не подтверждает исходную карточку',async()=>{
  const f = fixture();
  f.proof.folderId = 'other';
  f.best[1] = el('ParentFolderId',[],{Id:'other'});
  const page = await f.owner().inspect();
  switchBothFolders(f);
  if (page) assert.equal(await page.read(),null);
  assert.equal(page,null);
  assert.deepEqual(f.calls,requests(f).slice(0,2));
  assert.equal(f.parsed,0);
});

test('Совпадение proof и Best не подтверждает папку личной карточки',async()=>{
  const f = fixture();
  f.proof.folderId = 'other';
  f.best[1] = el('ParentFolderId',[],{Id:f.proof.folderId});
  const page = await f.owner().inspect({folderId:'cal',expectedFolderId:'cal'});
  assert.equal(page,null);
  assert.equal(f.parsed,0);
  assert.deepEqual(f.calls,requests(f).slice(0,2));
});

test('После открытия смена обеих папок останавливает read перед Best',async()=>{
  const f = fixture(), page = await f.owner().inspect({folderId:'other',expectedFolderId:'other'});
  assert.deepEqual(f.calls,requests(f).slice(0,3));
  switchBothFolders(f);
  assert.equal(await page.read(),null);
  assert.equal(f.parsed,0);
  assert.deepEqual(f.calls,requests(f).slice(0,5));
});

test('Только явный запрос Best, один документ, только причины, без права Modify',async()=>{
  const f = fixture(), page = await f.owner().inspect();
  assert.deepEqual(Object.keys(page),['read']);
  assert.deepEqual(f.calls,requests(f).slice(0,3));
  assert.equal(await page.read({xml:'<best/>',canRead:true}),null);
  assert.equal(f.calls.length,3);
  assert.deepEqual(structuredClone(await page.read()),reasons);
  assert.deepEqual(f.calls,requests(f));
  assert.match(f.calls[5][2],/<t:BodyType>Best<\/t:BodyType>/);
  assert.equal(f.parsed,1);
});

test('Отзыв права на любом GetFolder останавливает чтение до разбора ответа',async()=>{
  for (const stop of [4,5]) {
    const f = fixture(), page = await f.owner().inspect();
    const parse = f.parser.parseFromString;
    let parsed = 0;
    f.parser.parseFromString = xml => { parsed++; return parse(xml); };
    f.onFolder = () => { if (f.calls.length===stop) f.proof.canRead=false; };
    assert.equal(await page.read(),null);
    assert.equal(parsed,stop-4);
    f.proof.canRead = true;
    assert.equal(await page.read(),null);
    assert.deepEqual(f.calls,requests(f).slice(0,stop));
  }
});

test('Каждый read заново проверяет обе папки, аргумент страницы не заменяет Id',async()=>{
  const f = fixture(), page = await f.owner().inspect();
  assert.equal(await page.read({folderId:'cal'}),null);
  assert.deepEqual(f.calls,requests(f).slice(0,3));
  assert.deepEqual(structuredClone(await page.read()),reasons);
  f.folder = 'other';
  assert.equal(await page.read(),null);
  assert.deepEqual(f.calls,[...requests(f),...requests(f).slice(3,5)]);
  assert.equal(f.parsed,1);
});

test('Нельзя заменить доказательство хоста аргументом страницы',async()=>{
  for (const patch of [{canRead:false},{canRead:1},{owner:undefined},{owner:'other@example.invalid'},
    {personal:false},{complete:false},{changeKey:'old'},{generation:undefined}]) {
    const f = fixture(), forged = {...f.proof};
    Object.assign(f.proof,patch);
    assert.equal(await f.owner().inspect(forged),null);
    assert.equal(f.calls.length,0);
  }
});

test('Чужая папка или неподтверждённый владелец карточки не дают доступ к Best',async()=>{
  const f = fixture();
  f.folder = 'other';
  assert.equal(await f.owner().inspect(),null);
  assert.equal(f.calls.length,2);
  f.controller.personalInspect = async()=>({});
  assert.equal(await f.owner().inspect(),null);
  assert.equal(f.calls.length,2);
});

test('Best без организатора, с неоднозначным организатором или без Read',async()=>{
  for (const change of [f=>f.best.splice(9,1),f=>f.best.push(f.best[9])]) {
    const f = fixture(), page = await f.owner().inspect();
    change(f);
    assert.equal(await page.read(),null);
  }
  const f = fixture(), page = await f.owner().inspect();
  f.read.textContent = 'false';
  assert.deepEqual(Array.from(await page.read()),['Право на чтение не подтверждено.']);
});

test('Best: другая или неоднозначная папка после подтверждения карточки',async()=>{
  for (const change of [f=>f.best[1]=el('ParentFolderId',[],{Id:'different'}),
    f=>f.best.splice(1,1),f=>f.best.push(f.best[1]),f=>f.best[1].getAttributeNS=()=> 'true',
    f=>f.best[1].textContent='conflict']) {
    const f=fixture(), page=await f.owner().inspect();
    change(f);
    assert.equal(await page.read(),null);
    assert.deepEqual(f.calls,requests(f));
  }
  const f=fixture();
  delete f.proof.folderId;
  assert.equal(await f.owner().inspect(),null);
  assert.equal(f.calls.length,0);
});

for (const [name,change] of [
  ['папка',f=>f.proof.folderId='different'],
  ['версия',f=>f.row.ck='next'],['ящик',f=>f.current={...f.b}],['поколение ящика',f=>f.b.gen++],
  ['право',f=>f.proof.canRead=false],['выбор',f=>f.proof.generation++],['отзыв',(_,owner)=>owner.revoke()]
]) test(`В ожидании Best изменилось: ${name}`,async()=>{
  const f = fixture(), owner = f.owner(), page = await owner.inspect();
  let release, start;
  const started = new Promise(resolve=>start=resolve);
  f.fetch = () => new Promise(resolve=>{ release=resolve; start(true); });
  const pending = page.read();
  assert.equal(await Promise.race([started,pending.then(()=>false)]),true);
  change(f,owner);
  release('<best/>');
  assert.equal(await pending,null);
  assert.equal(f.parsed,0);
  f.proof.canRead = true;
  assert.equal(await page.read(),null);
  assert.deepEqual(f.calls,requests(f));
});

test('Запрещённый XML не попадает в парсер, ошибка транспорта не раскрывается',async()=>{
  const f = fixture(), page = await f.owner().inspect();
  const parse = f.parser.parseFromString;
  f.parser.parseFromString = xml => {
    if (xml==='<primary/>' || xml==='<selected/>') return parse(xml);
    f.parsed++;
    throw Error('private');
  };
  f.fetch = () => '<!DOCTYPE test><best/>';
  assert.equal(await page.read(),null);
  assert.equal(f.parsed,0);
  f.fetch = () => { throw Error('private'); };
  assert.equal(await page.read(),null);
  assert.deepEqual(f.calls,[...requests(f),...requests(f).slice(3)]);
});

test('Отзыв во время авторизации останавливает запрос, при разборе скрывает результат',async()=>{
  const f = fixture(), page = await f.owner().inspect();
  f.auth = async()=>{ f.proof.canRead=false; };
  assert.equal(await page.read(),null);
  assert.equal(f.calls.length,3);
  const g = fixture(), other = await g.owner().inspect();
  g.onParse = ()=>{ g.proof.canRead=false; };
  assert.equal(await other.read(),null);
  assert.equal(g.parsed,1);
});
