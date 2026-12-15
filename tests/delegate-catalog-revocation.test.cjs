'use strict';
const {test}=require('node:test'),a=require('node:assert/strict');
const {resolve}=require('node:path');
const {bindSharedCatalog}=require(resolve('xpi/shared-catalog.js'));
const {createSharedSource}=require(resolve('xpi/shared-source.js'));
const policy=require(resolve('xpi/delegate-policy.js'));
const readerSmtp='reader@dept.invalid',gen=7,day='2026-12-14';
const from=day+'T00:00:00.000Z',to='2026-12-15T00:00:00.000Z';
const rows=['A','B'].map(key=>({key,label:'Группа '+key,ownerSmtp:key.toLowerCase()+'@dept.invalid',FolderId:'Cal'+key}));
const proof=k=>[[k,'identity'],[k,'folder']];
const view=k=>[...proof(k),[k,'calendarView','Cal'+k,from,to]];
const full=k=>[...view(k),...proof(k)];
const both=[...view('A'),...full('B')];
const slot=h=>({start:`${day}T${h}:00:00.000Z`,end:`${day}T${h}:30:00.000Z`});
function fixture(){
 const calls=[],writes=[],folders={A:[],B:[]},identities={A:[],B:[]};
 const boxes=Object.fromEntries(rows.map(({key,ownerSmtp,FolderId})=>[key,{readerSmtp,gen,ownerSmtp,FolderId}]));
 const allowed={A:true,B:true},rights={A:[],B:[]};
 let gate;
 function block(){
  const entered=Promise.withResolvers(),release=Promise.withResolvers();
  gate={entered,release};return gate;
 }
 function reply(b,operation,data,...args){
  const k=Object.keys(boxes).find(k=>boxes[k]===b);
  calls.push([k,operation,...args]);
  return {readerSmtp,gen,operation,status:'Success',...data};
 }
 const source=createSharedSource({
  binding:k=>boxes[k],
  identity(b){
   const {ownerSmtp,FolderId}=b,row={ownerSmtp,FolderId};
   identities[FolderId.slice(-1)].push(row);
   return reply(b,'identity',{rows:[row]});
  },
  async folder(b){
   const k=b.FolderId.slice(-1),pair=['Read',allowed[k]];
   const EffectiveRights=[pair];
   folders[k].push(pair);rights[k].push(EffectiveRights);
   return reply(b,'folder',{rows:[{FolderId:b.FolderId,FolderClass:'IPF.Appointment',EffectiveRights}]});
  },
  calendarView(b,folderId,lo,hi){
   const h=b===boxes.B?'12':folders.A.length===1?'09':'15';
   const result=reply(b,'calendarView',{page:{folderId,from:lo,to:hi,totalItemsInView:1,includesLastItemInRange:true,
    items:[{folderId,...slot(h),busy:'Busy',cancelled:false}]}},folderId,lo,hi);
   if(!gate)return result;
   const {entered,release}=gate;gate=null;entered.resolve(true);
   return release.promise.then(()=>result);
  }
 });
 const field=()=>({value:day,addEventListener(type,fn){a.equal(this[type],undefined);this[type]=fn;}});
 const key={...field(),ownerDocument:{createElement:()=>({})},replaceChildren(){this.options=[];},appendChild(o){this.options.push(o);}};
 const list={set textContent(v){writes.push(v);this.text=v;}},status={},show=field();
 const catalog=bindSharedCatalog({key,first:field(),last:field(),list,status,show,clear:field()});
 catalog.replace(source,readerSmtp,gen,rows);
 a.deepEqual(key.options,rows.map(({key,label})=>({value:key,textContent:label})));
 function check(trace,h){
  a.deepEqual(calls,trace);
  const text=h?slot(h).start+' — '+slot(h).end:'';
  a.equal(list.text,text);a.equal(status.textContent,h?'Занято (UTC). Остальное неизвестно.':'Нет данных');
  for(const value of writes)if(value)a.equal(value,text);
  writes.length=0;
 }
 function select(k){key.value=k;key.selectedIndex=k==='A'?0:1;key.change();return show.click();}
 function render(trace,h){catalog.render();check(trace,h);}
 async function delay(k,prefix){
  const {entered,release}=block(),pending=select(k);
  a.equal(await Promise.race([entered.promise,pending]),true);
  check([...prefix,...view(k)]);
  return async fail=>{if(fail)release.reject(new Error('late'));else release.resolve();await pending;};
 }
 check([]);
 return {delay,render,select,check,boxes,folders,rights,identities,allowed,key,writes,source,catalog};
}
for(const back of [false,true])for(const fail of [false,true])
 test(`${back?'A→B→A':'A→B'}: поздний calendarView A (${fail?'ошибка':'успех'}) не меняет текущие доказательства`,async()=>{
  const f=fixture(),finish=await f.delay('A',[]);
  await f.select('B');f.check(both,'12');f.render(both,'12');
  const trace=back?[...both,...full('A')]:both,h=back?'15':'12';
  if(back){await f.select('A');f.check(trace,h);}
  await finish(fail);a.deepEqual(f.writes,[]);f.check(trace,h);
  f.folders.A[0][1]=false;f.identities.A[0].ownerSmtp=rows[1].ownerSmtp;
  if(back)f.folders.B[1][1]=false;
  f.render(trace,h);
  const pair=back?f.folders.A[fail?1:2]:f.folders.B[fail?0:1];
  pair[1]=false;f.render(trace);pair[1]=true;f.render(trace);
  a.equal(f.key.value,'');a.equal(f.key.selectedIndex,-1);
 });
for(const back of [false,true])test(`render во время ${back?'возврата к A':'загрузки B'} игнорирует прежние права`,async()=>{
 const f=fixture(),finish=await f.delay('A',[]);
 if(back){await f.select('B');f.check(both,'12');}
 const prefix=back?both:view('A'),k=back?'A':'B',h=back?'15':'12';
 const complete=await f.delay(k,prefix),trace=[...prefix,...view(k)];
 (back?f.folders.B[1]:f.folders.A[0])[1]=false;
 f.render(trace);a.equal(f.key.value,k);
 await finish(false);a.deepEqual(f.writes,[]);f.check(trace);
 await complete(false);f.check([...prefix,...full(k)],h);f.render([...prefix,...full(k)],h);
});
for(const change of ['Read','ownerSmtp','FolderId'])test(`Подмена доказательства B после показа: ${change}`,async()=>{
 const f=fixture(),finish=await f.delay('A',[]);
 await f.select('B');f.check(both,'12');
 if(change==='Read')f.rights.B[1][0]=['Read',true];
 else f.identities.B[0][change]=f.boxes.A[change];
 f.render(both);a.equal(f.key.value,'');
 await finish(false);a.deepEqual(f.writes,[]);f.render(both);
});
for(const field of ['ownerSmtp','FolderId'])test(`Подмена ${field} только у B закрывает каталог до replace`,async()=>{
 const f=fixture(),finish=await f.delay('A',[]);
 await f.select('B');f.check(both,'12');
 const original=f.boxes.B[field];f.boxes.B[field]=f.boxes.A[field];
 f.render(both);a.deepEqual(f.key.options,[]);a.equal(f.key.value,'');a.equal(f.key.selectedIndex,-1);
 f.boxes.B[field]=original;await finish(false);a.deepEqual(f.writes,[]);
 for(const k of ['B','A']){await f.select(k);f.render(both);a.deepEqual(f.key.options,[]);}
});
test('review-required не заменяет свежий Read у B',async()=>{
 const f=fixture();await f.select('B');f.check(full('B'),'12');
 const {ownerSmtp,FolderId}=f.boxes.B;
 a.equal(await policy.recheck(readerSmtp,ownerSmtp,FolderId,{
  binding:()=>f.source.binding('B'),now:()=>15,
  evidence:()=>({actorSmtp:readerSmtp,ownerSmtp,FolderId,calendarPermission:'Editor',sendOnBehalf:true,
   validFromMs:10,expiresAtMs:20,revoked:false})
 }),'review-required');
 f.allowed.B=false;await f.select('B');
 const denied=[...full('B'),...proof('B')];f.check(denied);f.render(denied);f.catalog.reset();f.render(denied);
});
