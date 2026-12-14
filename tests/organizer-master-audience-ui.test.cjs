'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');

const source=readFileSync('xpi/organizer-ui.js','utf8');
const all='SendToAllAndSaveCopy',none='SendToNone',changed='SendToChangedAndSaveCopy';
const old={subject:'Старая тема',location:'Старое место'};
const values={subject:'Новая тема',location:'Новое место'};
const token='preview-token';
const card={kind:'seriesReadOnly',id:'master-1',stamp:'a'.repeat(64),canChange:true,...old,
 owner:'organizer@example.invalid',recurrence:{type:'Daily',interval:1,range:{start:'2030-07-01'}},
 exceptions:{modified:0,deleted:0},roster:{addresses:[],resources:[]}};
const confirmId='orgMasterConfirmBtn',resultId='orgMasterConfirmMessage',messageId='orgMasterMessage';
const unchanged='Ничего не сохранено и не отправлено.';
const unknownOwner='Ящик организатора: не указан';
const changes=['Тема: Старая тема → Новая тема','Место: Старое место → Новое место'];
const allMode='Уведомления: всех участников с сохранением копии.';
const summary='Сводка внешних адресатов.';

async function harness(reply){
 const nodes=new Map('status owner orgEvent orgPanel orgDetail orgMasterEdit orgMasterSubject orgMasterLocation orgMasterAudience orgMasterPreviewBtn'.split(' ')
  .concat(confirmId,resultId,messageId).map(id=>[id,{value:'',textContent:'',hidden:false,disabled:false,dataset:{},children:[],
   replaceChildren(){this.children=[];}}]));
 const $=id=>nodes.get(id);
 const previews=[],confirms=[],noteCalls=[];
 const externalNote=(...args)=>{noteCalls.push(structuredClone(args));return '\n'+summary;};
 const api={orgInspect:async()=>card,orgList:async()=>({items:[],pending:[]}),occPending:async()=>[],
  orgMasterPreview:async(key,id,stamp,draft)=>{
   previews.push([key,id,stamp,structuredClone(draft)]);
   return {old,values,token,audience:draft.audience,recipients:[m,b],resources:[b],...await reply(draft.audience)};
  },orgMasterConfirm:async value=>{confirms.push(value);return {verified:false};}};
 const ctx=vm.createContext({$,api,externalNote,work:fn=>fn(),RosterUI:{clear(){}},PlannerUI:{setEdit(){}}});
 vm.runInContext(source,ctx,{filename:'xpi/organizer-ui.js'});
 ctx.OrganizerUI.bind();
 $('owner').value='owner';$('orgEvent').value='occurrence-1';
 await ctx.OrganizerUI.open();
 const preview=async audience=>{
  $('orgMasterSubject').value=values.subject;$('orgMasterLocation').value=values.location;
  $('orgMasterAudience').value=audience;
  await $('orgMasterPreviewBtn').onclick();
  assert.deepEqual(previews.at(-1),['owner',card.id,card.stamp,{audience,...values}]);
 };
 return {$,preview,confirm:()=>$(confirmId).onclick(),confirms,noteCalls};
}

const z='z@example.invalid',a='a@example.invalid',m='m@example.invalid',b='b@example.invalid';
for(const {mode,groups,lines} of [
 {mode:all,groups:{notified:[z,a],silent:[m,b]},lines:[allMode,
  'Письмо уйдёт: z@example.invalid, a@example.invalid','Без уведомления: m@example.invalid, b@example.invalid']},
 {mode:none,groups:{notified:[],silent:[z,m,b,a]},lines:['Уведомления: никого не уведомлять.',
  'Письмо уйдёт: —','Без уведомления: z@example.invalid, m@example.invalid, b@example.invalid, a@example.invalid']}
])test(`${mode}: обе группы в порядке ответа, подтверждение передаёт токен`,async()=>{
 const h=await harness(()=>({owner:'preview@example.invalid',audienceGroups:groups}));
 await h.preview(mode);
 assert.equal(h.$(messageId).textContent,['Ящик организатора: preview@example.invalid',...changes,...lines,summary,unchanged].join('\n'));
 assert.deepEqual(h.noteCalls,[[{recipients:groups.notified}]]);
 assert.equal(h.$(confirmId).hidden,false);
 assert.equal(h.$(confirmId).disabled,false);
 assert.deepEqual(h.confirms,[]);
 await h.confirm();
 assert.deepEqual(h.confirms,[token]);
});

test('Без audienceGroups остаётся прежняя строка режима',async()=>{
 const h=await harness(()=>({}));
 await h.preview(all);
 assert.equal(h.$(messageId).textContent,[unknownOwner,...changes,allMode,unchanged].join('\n'));
 assert.deepEqual(h.noteCalls,[]);
 assert.equal(h.$(confirmId).hidden,false);
});

test('Некорректный ящик предпросмотра не заменяется ящиком карточки или формы',async()=>{
 for(const owner of ['', ' \t ',null,[a],`${a}\n${b}`,`${a}\r${b}`,`${a}\r\n`,`${a}\u2028${b}`,`${a}\u2029${b}`]){
  const h=await harness(()=>({owner}));
  await h.preview(all);
  assert.equal(h.$(messageId).textContent,[unknownOwner,...changes,allMode,unchanged].join('\n'));
  assert.equal(h.$(confirmId).disabled,false);
 }
});

test('Если одна из групп не массив, оба списка пропускаются',async()=>{
 for(const groups of [{notified:z,silent:[a]},{notified:[z],silent:a}]){
  const h=await harness(()=>({audienceGroups:groups}));
  await h.preview(all);
  assert.equal(h.$(messageId).textContent,[unknownOwner,...changes,allMode,unchanged].join('\n'));
  assert.deepEqual(h.noteCalls,[]);
  assert.equal(h.$(confirmId).disabled,false);
 }
});

const refusal='Для изменения темы или места серии рассылка только изменённым адресатам невозможна: выберите всех участников или режим без писем.';
for(const [name,error] of [
 ['машинный код',Object.assign(new Error('Ошибка предпросмотра'),{code:'MasterNotifyAllRequired'})],
 ['код в тексте API',new Error('Не удалось выполнить операцию EWS: MasterNotifyAllRequired')]
])test(`Только изменённым: ${name}, подтверждение закрыто`,async()=>{
 const h=await harness(audience=>{
  if(audience===changed)throw error;
  return {audienceGroups:{notified:[z,a],silent:[]}};
 });
 await h.preview(all);
 assert.equal(h.$(confirmId).hidden,false);
 await h.preview(changed);
 assert.equal(h.$(messageId).textContent,refusal);
 assert.equal(h.$(confirmId).hidden,true);
 assert.equal(h.$(confirmId).disabled,true);
 assert.equal(h.$(resultId).hidden,true);
 await h.confirm(); // Прямой вызов обходит disabled и проверяет, что токен недоступен.
 assert.equal(h.confirms.length,0);
});
