'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');

const ctx=vm.createContext({});
for(const name of ['core','meeting-wire','planner-wire','meeting-controller']){
  const file=`xpi/${name}.js`;
  vm.runInContext(readFileSync(file,'utf8'),ctx,{filename:file});
}
const {Ews,PlannerWire,MeetingController}=ctx;
const fault=code=>error=>error instanceof Ews.Fault&&error.code===code;
const key='selected',raw='  Анна & Ольга  ';
const scopes={directory:'ActiveDirectory',contacts:'Contacts'};
const ns={s:Ews.soap,m:Ews.m,t:Ews.t};

function reply(op,body){
  return `<s:Envelope xmlns:s="${ns.s}" xmlns:m="${ns.m}" xmlns:t="${ns.t}"><s:Body>`+
    `<m:${op}Response><m:ResponseMessages><m:${op}ResponseMessage ResponseClass="Success">`+
    `<m:ResponseCode>NoError</m:ResponseCode>${body}</m:${op}ResponseMessage></m:ResponseMessages></m:${op}Response></s:Body></s:Envelope>`;
}
const address=(b,scope)=>`${scope.toLowerCase()}-${b.id}@example.invalid`;
const folderReply=b=>reply('GetFolder',`<m:Folders><t:CalendarFolder><t:FolderId Id="cal-${b.id}"/></t:CalendarFolder></m:Folders>`);
const namesReply=(b,scope)=>reply('ResolveNames','<m:ResolutionSet IncludesLastItemInRange="true">'+
  `<t:Resolution><t:Mailbox><t:Name>Анна</t:Name><t:EmailAddress>${address(b,scope)}</t:EmailAddress></t:Mailbox></t:Resolution></m:ResolutionSet>`);

// DOM-адаптер для ограниченного набора синтетических SOAP-ответов.
function parseFixture(xml,mime){
  assert.equal(mime,'application/xml');
  const stack=[];
  let root,end=0;
  for(const match of xml.matchAll(/<\/?([\w:]+)((?:\s+[\w:]+="[^"]*")*)(\/?)>|([^<]+)/g)){
    const [token,tag,attributes,selfClosing,text]=match;
    assert.equal(match.index,end);
    end+=token.length;
    if(!tag){stack.at(-1).textContent+=text;continue;}
    if(token.startsWith('</')){assert.equal(stack.pop()?.tag,tag);continue;}
    const [prefix,localName]=tag.split(':');
    const attrs=new Map([...attributes.matchAll(/\s+([\w:]+)="([^"]*)"/g)].map(([,k,v])=>[k,v]));
    const el={tag,localName,namespaceURI:ns[prefix],children:[],textContent:'',getAttribute:k=>attrs.get(k)??null};
    if(stack.length)stack.at(-1).children.push(el);
    else{assert.equal(root,undefined);root=el;}
    if(!selfClosing)stack.push(el);
  }
  assert.equal(end,xml.length);
  assert.equal(stack.length,0);
  return {documentElement:root};
}

const folderRequest=owner=>Ews.wrap('<m:GetFolder><m:FolderShape><t:BaseShape>IdOnly</t:BaseShape></m:FolderShape>'+
  `<m:FolderIds><t:DistinguishedFolderId Id="calendar">${owner?`<t:Mailbox><t:EmailAddress>${owner}</t:EmailAddress></t:Mailbox>`:''}</t:DistinguishedFolderId></m:FolderIds></m:GetFolder>`);
const resolveRequest=scope=>Ews.wrap(`<m:ResolveNames SearchScope="${scope}" ReturnFullContactData="true">`+
  '<m:UnresolvedEntry>Анна &amp; Ольга</m:UnresolvedEntry></m:ResolveNames>');
const deferred=()=>{
  let resolve;
  const promise=new Promise(done=>{resolve=done;});
  return {promise,resolve};
};

function boot(){
  const box=id=>({id,key,email:`${id}@example.invalid`,ready:true,backoff:0,c:{getProperty:()=>false}});
  const a=box('a'),b=box('b');
  const authA={},authB={},auth=new Map([[a,authA],[b,authB]]);
  const owners=new Set([a,b]),calls=[],parsed=[],credentials=[],lookups=[];
  const s={a,b,current:a,owners,calls,parsed,credentials,lookups};
  let pending;
  s.hold=()=>{
    const entered=deferred(),resume=deferred();
    pending={entered,resume};
    return {entered:entered.promise,release:resume.resolve};
  };
  const controller=new MeetingController({
    binding(k){lookups.push(k);assert.equal(k,key);return s.current;},
    offline:()=>false,ownerStillMatches:binding=>owners.has(binding),
    async credentials(binding){credentials.push(binding);return auth.get(binding);},
    parser:()=>({parseFromString(xml,mime){parsed.push(xml);return parseFixture(xml,mime);}}),
    async call(binding,credential,op,body){
      calls.push({binding,credential,op,body});
      if(op==='GetFolder')return folderReply(binding);
      assert.equal(op,'ResolveNames');
      const scope=Object.values(scopes).find(value=>body===resolveRequest(value));
      assert.ok(scope,'Неожиданный SOAP-запрос ResolveNames');
      if(pending){
        const {entered,resume}=pending;
        pending=undefined;
        entered.resolve();
        await resume.promise;
      }
      return namesReply(binding,scope);
    }
  });
  s.search=(source,query=raw)=>controller.directory(key,query,source);
  s.assertTrace=(...searches)=>{
    let i=0;
    for(const [binding,source] of searches){
      for(const [op,body] of [['GetFolder',folderRequest('')],['GetFolder',folderRequest(binding.email)],
        ['ResolveNames',resolveRequest(scopes[source])]]){
        const call=calls[i++];
        assert.ok(call,`Отсутствует ${op}`);
        assert.equal(call.binding,binding);
        assert.equal(call.credential,binding===a?authA:authB);
        assert.equal(call.op,op);
        assert.equal(call.body,body);
      }
    }
    assert.equal(calls.length,i,'Лишние вызовы EWS');
    assert.deepEqual(credentials,searches.map(([binding])=>binding));
  };
  return s;
}

function addresses(result,binding,source){
  assert.equal(result.source,source);
  assert.equal(result.complete,true);
  const emails=Array.from(result.items,item=>item.email);
  assert.deepEqual(emails,[address(binding,scopes[source])]);
  return emails;
}

for(const source of Object.keys(scopes)){
  test(`${source}: повтор того же запроса после смены ящика; поздний ответ старого не публикуется`,{timeout:2000},async()=>{
    const s=boot();
    const first=await s.search(source);
    addresses(first,s.a,source);
    s.assertTrace([s.a,source]);

    const hold=s.hold(),published=[];
    const stale=s.search(source).then(result=>published.push(...Array.from(result.items,item=>item.email)));
    const rejected=assert.rejects(stale,fault('IdentityChanged'));
    await Promise.race([hold.entered,rejected]);
    s.assertTrace([s.a,source],[s.a,source]);
    s.current=s.b;
    try{
      const second=await s.search(source);
      published.push(...addresses(second,s.b,source));
    }finally{hold.release();}
    await rejected;
    assert.deepEqual(published,[address(s.b,scopes[source])]);
    addresses(first,s.a,source);
    s.assertTrace([s.a,source],[s.a,source],[s.b,source]);
    assert.deepEqual(s.parsed,[folderReply(s.a),folderReply(s.a),namesReply(s.a,scopes[source]),
      folderReply(s.a),folderReply(s.a),folderReply(s.b),folderReply(s.b),namesReply(s.b,scopes[source])]);
  });

  for(const [label,code,invalidate] of [
    ['замена привязки','IdentityChanged',s=>{s.current=s.b;}],
    // В api.js новая привязка без gen, первая очистка присваивает 1.
    ['первое изменение поколения','PreviewExpired',s=>{s.a.gen=1;}],
    ['снятие владельца','IdentityChanged',s=>{s.owners.delete(s.a);}]
  ]){
    test(`${source}: ${label} во время ResolveNames → ${code}`,{timeout:2000},async()=>{
      const s=boot(),hold=s.hold(),published=[];
      const running=s.search(source).then(result=>published.push(...Array.from(result.items,item=>item.email)));
      const rejected=assert.rejects(running,fault(code));
      await Promise.race([hold.entered,rejected]);
      s.assertTrace([s.a,source]);
      invalidate(s);
      hold.release();
      await rejected;
      s.assertTrace([s.a,source]);
      assert.deepEqual(published,[]);
      assert.deepEqual(s.parsed,[folderReply(s.a),folderReply(s.a)]);
    });
  }
}

test('Неверный source: DirectoryScope до запроса, привязки и сети',async()=>{
  const s=boot();
  for(const query of [raw,''])await assert.rejects(s.search('ActiveDirectory',query),fault('DirectoryScope'));
  s.assertTrace();
  assert.deepEqual(s.lookups,[]);
});

test('Пустой и мусорный запросы сохраняют DirectoryQuery от PlannerWire.query',async()=>{
  const s=boot();
  for(const query of ['','  ','!?','Анна*']){
    assert.throws(()=>PlannerWire.query(query),fault('DirectoryQuery'));
    for(const source of Object.keys(scopes))await assert.rejects(s.search(source,query),fault('DirectoryQuery'));
  }
  s.assertTrace();
  assert.deepEqual(s.lookups,[]);
});
