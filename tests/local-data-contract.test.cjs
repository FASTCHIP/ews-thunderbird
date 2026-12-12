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

function sites(src){ // src: {file: text} — все операции с файлами
  const out=[];
  for(const [file,text] of Object.entries(src)){
    for(const needle of [WRITE,WRITEJSON,REMOVE]){
      let i=text.indexOf(needle);
      while(i!==-1){out.push({file,text,at:i,needle});i=text.indexOf(needle,i+1);}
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
  const tail=rec.text.slice(rec.at+rec.needle.length);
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
  if(CACHE_DERIVED.test(arg))return true;
  let id=arg,base=rec.at;
  for(let hop=0;hop<3;hop++){
    if(!/^[A-Za-z_$][\w$]*$/.test(id))return false;
    const at=lastAssign(rec.text,id,base);
    if(at<0)return false;
    const rhs=statement(rec.text,at).split('=').slice(1).join('=');
    if(CACHE_DERIVED.test(rhs))return true;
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
  assert.ok(ops.length>=6,'ожидались точки удаления снимка/журнала');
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

test('негативный контроль: гейт видит запись без прав',()=>{
  const sample="await IOUtils.write(path,bytes,{tmpPath:path+'.tmp'});";
  const hits=[...sample.matchAll(/IOUtils\.write\(/g)];
  assert.equal(hits.length,1);
  assert.doesNotMatch(sample,/permissions:0o600/,'образец должен проваливать требование прав');
});

test('негативный контроль: произвольный путь вместо каталога кеша даёт ровно одну ошибку path',()=>{
  const mutated={...source,'api.js':source['api.js'].replace(
    "const force=!!(opts&&opts.force),full=PathUtils.join(this.cacheDir,o.name);",
    "const force=!!(opts&&opts.force),full='/var/tmp/'+o.name;")};
  assert.notEqual(mutated['api.js'],source['api.js'],'подстановка в копии не сработала — правило переименовано');
  const found=problems(mutated).filter(p=>p.kind==='path');
  assert.equal(found.length,1,'ожидалась ровно одна ошибка пути, найдено '+JSON.stringify(found));
  assert.equal(found[0].file,'api.js');
});

test('негативный контроль: новая точка записи вне каталога кеша ловится',()=>{
  const mutated={...source,'api.js':source['api.js'].replace(
    'async forgetLocal(key,opts){',
    "async leak(){await IOUtils.write('/tmp/ews.json',new (win().TextEncoder)().encode('{}'));}\n  async forgetLocal(key,opts){")};
  assert.notEqual(mutated['api.js'],source['api.js'],'вставка в копии не сработала');
  const found=problems(mutated).filter(p=>p.kind==='path');
  assert.equal(found.length,1,'ожидалась одна ошибка пути (только вставка), найдено '+JSON.stringify(found));
});