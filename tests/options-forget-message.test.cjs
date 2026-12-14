// Проверка удаления через страницу настроек с API и файловой системой в памяти.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {runInNewContext}=require('node:vm');
const apiSource=readFileSync('xpi/api.js','utf8');
const optionsSource=readFileSync('xpi/options.js','utf8');
const contentMessage='Журнал отправки повреждён: удаление требует подтверждения.';
const readMessage='Журнал отправки не удалось прочитать: удаление требует подтверждения.';

class Element{
  constructor(){this.children=[];this.parentNode=null;this.textContent='';}
  append(...nodes){for(const node of nodes){node.remove();node.parentNode=this;this.children.push(node);}}
  remove(){if(this.parentNode){const siblings=this.parentNode.children;siblings.splice(siblings.indexOf(this),1);this.parentNode=null;}}
}

async function boot(orphan,cause){
  const hash='a'.repeat(64),file=hash+'.sendlog',key='ews-reader://mailbox/'+hash;
  const cache=hash+'.json',files=new Set(orphan?[file]:[cache,file]);
  const context={
    ChromeUtils:{importESModule:()=>({ExtensionUtils:{ExtensionError:Error},ExtensionCommon:{ExtensionAPI:class{}}})},
    PathUtils:{join:(_dir,name)=>name},
    IOUtils:{
      exists:async name=>{if(cause==='access'&&name===file)throw Error('отказано в доступе');return files.has(name);},
      stat:async()=>({size:cause==='full'?1024*1024+1:10}),
      readJSON:async()=>JSON.parse(cause==='syntax'?'{': '{"entries":[]}'),
      remove:async name=>{files.delete(name);}
    }
  };
  const Api=runInNewContext(apiSource+'\n;this.ewsReader',context);
  const c={mItems:{},startBatch(){},endBatch(){},observers:{notify(){}}};
  const b={hash,c},impl=new Api();
  Object.assign(impl,{cacheDir:'data',bindings:new Map(orphan?[]:[[key,b]]),cacheQueues:new Map(),
    E:{Fault:class extends Error{constructor(code){super(code);this.code=code;}}}});
  const ids=new Map(['boxes','orphans','message'].map(id=>[id,new Element()]));
  const document={getElementById:id=>ids.get(id),createElement:()=>new Element()};
  const buttonText=orphan?'Удалить файл':'Удалить локальные данные';
  const method=orphan?'forgetOrphan':'forgetLocal',target=orphan?file:key;
  const calls=[],prompts=[];
  let confirmed=false;
  const api={
    inspect:async()=>({calendars:orphan?[]:[{key,mail:'a@dept.invalid',status:'Синхронизировано'}]}),
    localInventory:async()=>({orphans:orphan&&files.has(file)?[{file}]:[]}),
    [method]:(...args)=>{calls.push(args);return impl[method](...args);}
  };
  runInNewContext(optionsSource,{document,browser:{ewsReader:api},setInterval(){},
    confirm:message=>{prompts.push(message);return confirmed;}});
  await new Promise(resolve=>setImmediate(resolve));
  const [row]=ids.get(orphan?'orphans':'boxes').children;
  const button=row.children[2].children.find(node=>node.textContent===buttonText);
  return {button,ids,files,calls,prompts,target,accept:()=>{confirmed=true;}};
}

for(const orphan of [false,true]){
  const followup=orphan?'Удалить этот файл вместе с журналом?':
    'Удалить локальные данные вместе с журналом отправки? Незавершённую операцию потом не проверить.';
  for(const [cause,message] of [['content',contentMessage],['syntax',readMessage],['access',readMessage],
    ...(orphan?[]:[['full',readMessage]])]){
    test(`Подтверждение удаления (${orphan?'лишний файл':'ящик'}, ${cause})`,async()=>{
      const h=await boot(orphan,cause),before=[...h.files];
      const prompt=message+'\n\n'+followup;
      await h.button.onclick();
      assert.deepEqual(h.prompts,[prompt]);
      assert.deepEqual(h.calls,[[h.target]]);
      assert.equal(h.ids.get('message').textContent,'Операция не выполнена: '+message);
      assert.deepEqual([...h.files],before);

      h.accept();
      await h.button.onclick();
      assert.deepEqual(h.prompts,[prompt,prompt]);
      assert.equal(h.calls.length,3);
      assert.deepEqual(h.calls[1],[h.target]);
      assert.equal(h.calls[2][0],h.target);
      assert.equal(h.calls[2][1].force,true);
      assert.equal(h.ids.get('message').textContent,'');
      assert.equal(h.files.size,0);
    });
  }
}
