/* Контракт локальных данных: где и как расширение пишет на диск.
   Гейт статический: он ловит новые места записи в xpi/*.js, включая будущие,
   и требует явных прав 0600 и записи через tmpPath. */
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync,readdirSync}=require('node:fs');
const {join}=require('node:path');

const XPI=join(__dirname,'../xpi');
const files=readdirSync(XPI).filter(f=>f.endsWith('.js'));
const source=Object.fromEntries(files.map(f=>[f,readFileSync(join(XPI,f),'utf8')]));

const WRITE='IOUtils.write(',WRITEJSON='IOUtils.writeJSON(',REMOVE='IOUtils.remove(';
const CACHE_DERIVED=/this\.(cacheFile|journalFile)\(|PathUtils\.join\(\s*this\.cacheDir/;
const REMOVE_CACHE_DERIVED=/this\s*\.\s*(cacheFile|journalFile)\s*\(|PathUtils\s*\.\s*join\s*\(\s*this\s*\.\s*cacheDir/;

function sites(src){ // src: {file: text} — все операции с файлами
  const out=[];
  for(const [file,text] of Object.entries(src)){
    for(const needle of [WRITE,WRITEJSON]){
      let i=text.indexOf(needle);
      while(i!==-1){out.push({file,text,at:i,needle});i=text.indexOf(needle,i+1);}
    }
    for(const m of text.matchAll(/\bIOUtils\s*\.\s*remove\s*\(/g)){
      out.push({file,text,at:m.index,needle:REMOVE,argAt:m.index+m[0].length});
    }
  }
  return out;
}
function window(rec){ // аргументы вызова и ближайшие 260 символов после него
  return rec.text.slice(rec.at,rec.at+260);
}
function statement(text,at){ // от начала строки до конца оператора
  const start=text.lastIndexOf('\n',at)+1;
  let end=text.indexOf(';',at);
  if(end===-1)end=text.length;
  return text.slice(start,end+1);
}
function firstArg(rec){ // первый аргумент вызова
  const tail=rec.text.slice(rec.argAt??rec.at+rec.needle.length);
  let depth=0,arg='';
  for(const ch of tail){
    if(ch===')'&&depth===0)break;
    if(ch==='('||ch==='['||ch==='{')depth++;
    else if(ch===')'||ch===']'||ch==='}')depth--;
    if(ch===','&&depth===0)break;
    arg+=ch;
  }
  return arg.trim();
}
function lastAssign(text,id,before){ // последнее присваивание идентификатора до точки
  const re=new RegExp('(?<![\\w$.])'+id.replace(/\$/g,'\\$')+'\\s*=(?!=)','g');
  let last=-1,m;
  while((m=re.exec(text))&&m.index<before)last=m.index;
  return last;
}
/* true, если аргумент выводится из каталога кеша профиля: прямой вызов
   cacheFile/journalFile/PathUtils.join(cacheDir) либо переменная, которой
   такое значение присвоено (до трёх переходов). Окно фиксированной длины
   не годится: `full` объявлен за несколько строк до удаления. */
function derivedFromCache(rec,arg){
  const pattern=rec.needle===REMOVE?REMOVE_CACHE_DERIVED:CACHE_DERIVED;
  if(pattern.test(arg))return true;
  let id=arg,base=rec.at;
  for(let hop=0;hop<3;hop++){
    if(!/^[A-Za-z_$][\w$]*$/.test(id))return false;
    const at=lastAssign(rec.text,id,base);
    if(at<0)return false;
    const rhs=statement(rec.text,at).split('=').slice(1).join('=');
    if(pattern.test(rhs))return true;
    const next=/^\s*([A-Za-z_$][\w$]*)\s*[,;)]/.exec(rhs);
    if(!next||next[1]===id)return false;
    id=next[1];base=at;
  }
  return false;
}
function problems(src){
  const out=[];
  for(const rec of sites(src)){
    const w=window(rec);
    if(rec.needle===REMOVE){
      if(!derivedFromCache(rec,firstArg(rec)))out.push({file:rec.file,kind:'path',at:rec.at});
      if(/PathUtils\.join\([^)]*'\.\.'/.test(statement(rec.text,rec.at)))out.push({file:rec.file,kind:'traversal',at:rec.at});
      continue;
    }
    if(!/permissions:0o600/.test(w))out.push({file:rec.file,kind:'permissions',at:rec.at});
    if(!/tmpPath:/.test(w))out.push({file:rec.file,kind:'tmpPath',at:rec.at});
    if(!derivedFromCache(rec,firstArg(rec)))out.push({file:rec.file,kind:'path',at:rec.at});
  }
  return out;
}

// Для проверяемых методов сравниваем последовательности токенов, не строки
// исходника. Строки и регулярные выражения не влияют на баланс скобок.
function* tokens(text){
  for(const m of text.matchAll(/\/\/[^\r\n]*|\/\*[\s\S]*?\*\/|'(?:\\.|[^'\\])*'|"(?:\\.|[^"\\])*"|`(?:\\.|[^`\\])*`|\/(?:\\.|[^/\\\r\n])+\/[a-z]*|[\w$]+|===|=>|\S/g)){
    if(!/^\/[/*]/.test(m[0]))yield {at:m.index,end:m.index+m[0].length,word:m[0].replace(/^"([\w./-]+)"$/,"'$1'")};
  }
}
function method(text,name){
  const head=new RegExp('\\b'+name+'\\s*\\([^{};]*?\\)\\s*\\{').exec(text);
  assert.ok(head,'не найден метод '+name+' в api.js');
  const start=head.index+head[0].length;
  const body=[];
  let depth=1;
  for(const token of tokens(text.slice(start))){
    if(token.word==='{')depth++;
    if(token.word==='}'&&--depth===0)return {start,end:start+token.at,body};
    body.push(token);
  }
  assert.fail('не найден конец метода '+name);
}
function fragment(body,expected){
  return body.findIndex((_,i)=>expected.every((word,j)=>body[i+j]?.word===word));
}
function requireShape(body,shape,message){
  assert.notEqual(fragment(body,[...tokens(shape)].map(t=>t.word)),-1,message+'; ожидается '+shape);
}
function checkRemovalShapes(src,removes){
  const api=src['api.js'];
  for(const [name,arg] of [
    ['reconcile',"PathUtils.join(this.cacheDir,h+'.json')"],
    ['removeLocalFile','file'],
    ['forgetOrphan','full'],
  ]){
    const {start,end,body}=method(api,name);
    const hits=removes.filter(r=>r.file==='api.js'&&r.at>=start&&r.at<end);
    assert.equal(hits.length,1,name+': ожидается ровно один вызов IOUtils.remove');
    requireShape(body,`IOUtils.remove(${arg},`,name+': недопустимый аргумент удаления');
  }
  for(const name of ['removeLocalFile','clearLocalCopy']){
    const calls=new RegExp('\\.\\s*'+name+'\\s*\\(','g');
    const callers=Object.entries(src).flatMap(([file,text])=>Array.from(text.matchAll(calls),()=>file));
    assert.deepEqual(callers,['api.js','api.js'],name+': ожидаются ровно два места вызова в api.js');
  }
  const check=(name,shape,message)=>requireShape(method(api,name).body,shape,name+': '+message);
  check('reconcile',"const h=key.split('/').pop();",'путь должен строиться из хеша ключа');
  check('removeLocalFile',"const file=kind==='journal'?this.journalFile(b):this.cacheFile(b);",
    'путь должен выбираться только между журналом и снимком привязки');
  check('cacheFile',"return PathUtils.join(this.cacheDir,b.hash+'.json');",'имя снимка должно строиться из хеша привязки');
  check('journalFile',"return PathUtils.join(this.cacheDir,b.hash+'.sendlog');",'имя журнала должно строиться из хеша привязки');
  check('clearLocalCopy',"this.removeLocalFile(key,b,'cache')",'удаление снимка должно использовать привязку');
  check('clearCache','const b=this.bindings.get(key);','снимок должен относиться к записанной привязке');
  check('clearCache','this.clearLocalCopy(key,b,','удаление снимка должно использовать записанную привязку');
  check('forgetLocal','const b=this.bindings.get(key);','путь должен строиться из записанной привязки');
  check('forgetLocal','const cache=this.cacheFile(b),journal=this.journalFile(b),','ожидаются пути снимка и журнала привязки');
  check('forgetLocal','this.clearLocalCopy(key,b,','удаление снимка должно использовать записанную привязку');
  check('forgetLocal',"this.removeLocalFile(key,b,'journal')",'удаление журнала должно использовать записанную привязку');
  check('orphanName',"/^([0-9a-f]{64})\\.(json|sendlog)$/.exec(String(name||''))",'имя должно содержать только хеш и допустимое расширение');
  check('orphanName','return {hash:m[1],kind:m[2],name:String(name)};','имя должно происходить из проверенной записи');
  check('forgetOrphan','const o=this.orphanName(name),','имя должно проверяться перед удалением');
  check('forgetOrphan','full=PathUtils.join(this.cacheDir,o.name);','путь должен строиться из проверенного имени с хешем');
}

test('на диск пишут только два места, оба с правами 0600 и через tmpPath',()=>{
  const writes=sites(source).filter(s=>s.needle!==REMOVE);
  assert.equal(writes.length,2,'ожидаются ровно две точки записи (снимок и журнал): '+JSON.stringify(writes.map(w=>w.file)));
  for(const w of writes){
    assert.match(window(w),/permissions:0o600/,'запись без прав 0600 в '+w.file);
    assert.match(window(w),/tmpPath:/,'запись без tmpPath (атомарность) в '+w.file);
  }
});

test('пути записи и удаления строятся только из каталога кеша профиля',()=>{
  const ops=sites(source);
  const writes=ops.filter(o=>o.needle!==REMOVE),removes=ops.filter(o=>o.needle===REMOVE);
  // Точечное ожидание вместо «>=6»: удаления снимка и журнала сведены в removeLocalFile,
  // поэтому любая новая точка удаления — повод для ревью, а не рост счётчика.
  assert.equal(writes.length,2,'ожидаются ровно две точки записи (снимок и журнал): '+JSON.stringify(writes.map(w=>w.file)));
  assert.equal(removes.length,3,'ожидаются ровно три точки удаления (сверка учётных записей, removeLocalFile, forgetOrphan): '+JSON.stringify(removes.map(r=>r.file)));
  checkRemovalShapes(source,removes);
  const bad=problems(source).filter(p=>p.kind==='path'||p.kind==='traversal');
  assert.deepEqual(bad,[],'операция не выводит путь из каталога кеша: '+JSON.stringify(bad));
  for(const o of ops){
    assert.doesNotMatch(statement(o.text,o.at),/profileDir[^)]*'\.\.'/,'обход каталога кеша в '+o.file);
  }
});

test('каталог кеша один и создаётся с правами 0700',()=>{
  const created=[];
  for(const [file,text] of Object.entries(source)){
    let i=text.indexOf('IOUtils.makeDirectory(');
    while(i!==-1){created.push({file,text,at:i});i=text.indexOf('IOUtils.makeDirectory(',i+1);}
  }
  assert.equal(created.length,1,'каталог кеша должен создаваться в одном месте');
  assert.match(window(created[0]),/permissions:0o700/);
  assert.match(window(created[0]),/this\.cacheDir/,'каталог создаётся не из cacheDir');
  assert.match(source['api.js'],/cacheDir=PathUtils\.join\(PathUtils\.profileDir,/);
});

test('секреты не попадают в файлы: пароль и заголовок Authorization не пишутся',()=>{
  for(const rec of sites(source).filter(s=>s.needle!==REMOVE)){
    const around=rec.text.slice(Math.max(0,rec.at-600),rec.at+260);
    assert.doesNotMatch(around,/\bpassword\b|\bAuthorization\b|\baccessToken\b/i,'в запись на диск попадают секреты: '+rec.file);
  }
  assert.match(source['api.js'],/Services\.logins\.(searchLoginsAsync|addLoginAsync|modifyLogin)/,'учётные данные хранит Login Manager');
});

test('inspect отдаёт время последней проверки отдельно от времени публикации',()=>{
  const api=source['api.js'];
  requireShape(method(api,'describe').body,'last:b.last,lastCheckedAt:b.lastCheckedAt??0,count:b.rows.length',
    'lastCheckedAt должен отражать проверку, а не публикацию');
  for(const name of ['restore','writeCache','requireFullSync']){
    assert.ok(method(api,name).body.every(t=>t.word!=='lastCheckedAt'),name+': время проверки не хранится в кеше');
  }
});

test('негативный контроль: гейт видит запись без прав',()=>{
  const sample="await IOUtils.write(path,bytes,{tmpPath:path+'.tmp'});";
  const hits=[...sample.matchAll(/IOUtils\.write\(/g)];
  assert.equal(hits.length,1);
  assert.doesNotMatch(sample,/permissions:0o600/,'образец должен проваливать требование прав');
});

test('негативный контроль: произвольный путь вместо каталога кеша даёт ровно одну ошибку path',()=>{
  const api=source['api.js'],{start,body}=method(api,'forgetOrphan');
  const expected=[...tokens('PathUtils.join(this.cacheDir,o.name)')].map(t=>t.word);
  const i=fragment(body,expected);
  assert.notEqual(i,-1,'не найден проверяемый путь в forgetOrphan');
  const mutated={...source,'api.js':api.slice(0,start+body[i].at)+"'/var/tmp/'+o.name"+
    api.slice(start+body[i+expected.length-1].end)};
  assert.notEqual(mutated['api.js'],source['api.js'],'подстановка в копии не сработала — правило переименовано');
  const found=problems(mutated).filter(p=>p.kind==='path');
  assert.equal(found.length,1,'ожидалась ровно одна ошибка пути, найдено '+JSON.stringify(found));
  assert.equal(found[0].file,'api.js');
});

test('негативный контроль: новая точка записи вне каталога кеша ловится',()=>{
  const mutated={...source,'api.js':source['api.js'].replace(
    /async\s+forgetLocal\s*\(\s*key\s*,\s*opts\s*\)\s*\{/,
    head=>"async leak(){await IOUtils.write('/tmp/ews.json',new (win().TextEncoder)().encode('{}'));}\n  "+head)};
  assert.notEqual(mutated['api.js'],source['api.js'],'вставка в копии не сработала');
  const found=problems(mutated).filter(p=>p.kind==='path');
  assert.equal(found.length,1,'ожидалась одна ошибка пути (только вставка), найдено '+JSON.stringify(found));
});