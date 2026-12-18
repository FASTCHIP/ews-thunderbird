'use strict';
const test=require('node:test'),a=require('node:assert/strict'),vm=require('node:vm');
const {readFileSync}=require('node:fs'),{createHash}=require('node:crypto');
const read=name=>readFileSync(`xpi/${name}.js`,'utf8');
const source=read('api').split('var {ExtensionUtils}')[0].replace('/* @ews:static-helpers */',()=>[
  'zones','core','meeting-wire','recurrence','planner-wire','meeting-controller',
  'roster-wire','organizer-wire','organizer-controller','occurrence-controller'
].map(read).join('\n;\n'));
const owner='me@example.invalid',zone='Eastern Standard Time',hash=v=>createHash('sha256').update(v).digest('hex');
const reads=['auth','GetFolder','GetFolder','GetItem'],strict=['journal',...reads];
const expired={code:'PreviewExpired'},busy={code:'Uncertain'},neighbor={[hash('сосед')]:{state:'sent',at:1}};
const texts={schedule:['Новые планы',''],pairSubject:['Новые планы','Зал'],pairLocation:['Планы','']};
const operation=field=>field.startsWith('pair')?'schedulePair':field;
async function setup(){
  const row={id:'i',ck:'v',title:'Планы',itemType:'Single',cancelled:false,guests:[],dateOnly:false,
    a:'2025-01-15T14:00:00Z',b:'2025-01-15T15:00:00Z',startTz:zone};
  const box={key:'k',gen:1,email:owner,hash:hash('box'),ready:true,c:{getProperty:()=>false},rows:[row]};
  const alias=hash(JSON.stringify(['personal-edit-lock-v1',box.hash,row.id]));
  const s={box,version:162,entries:structuredClone(neighbor),calls:[],attempts:[],alias};
  const ctx=vm.createContext({Intl,writeRestricted:()=>s.version>=163});vm.runInContext(source,ctx);
  const {Ews:{m,t:ns,soap},OccurrenceController}=ctx.makeEwsRuntime(URL);
  const n=(localName,v=[],attrs={},namespaceURI=ns)=>({localName,namespaceURI,children:Array.isArray(v)?v:[],
    textContent:typeof v==='string'?v:v.map(c=>c.textContent).join(''),getAttribute:k=>attrs[k]??null});
  function parseFromString(){
    const op=s.calls.at(-1),kind=op.slice(3);
    const fields=kind==='Folder'?[n('FolderId',[],{Id:'f'}),n('FolderClass','IPF.Appointment')]:[
      n('ItemId',[],{Id:row.id,ChangeKey:row.ck}),n('ParentFolderId',[],{Id:'f'}),n('Subject',row.title),
      n('Location','Зал'),n('CalendarItemType','Single'),n('IsMeeting','false'),n('IsCancelled','false'),
      n('IsRecurring','false'),n('IsAllDayEvent','false'),n('Start',row.a),n('End',row.b),
      n('StartTimeZone',[],{Id:zone}),n('EndTimeZone',[],{Id:zone}),
      n('Organizer',[n('Mailbox',[n('EmailAddress',owner),n('RoutingType','SMTP')])])];
    if(s.strict)fields.push(n('EffectiveRights',['Read','Modify','Delete'].map(r=>n(r,'true'))));
    const result=n(kind+'s',[n('Calendar'+kind,fields)],{},m);
    const msg=n(op+'ResponseMessage',[n('ResponseCode','NoError',{},m),result],{ResponseClass:'Success'},m);
    const response=n(op+'Response',[n('ResponseMessages',[msg],{},m)],{},m);
    return {documentElement:n('Envelope',[n('Body',[response],{},soap)],{},soap)};
  }
  const restart=()=>new OccurrenceController({binding:()=>s.box,ownerStillMatches:()=>true,offline:()=>false,
    parser:()=>({parseFromString}),hash,uuid:()=>'12345678-1234-4234-8123-123456789abc',
    async readJournal(){s.calls.push('journal');return structuredClone(s.entries);},
    async saveJournal(b,next){
      s.calls.push('save');
      if(s.hold==='save')await s.pause();
      s.entries=structuredClone(next);
    },
    async credentials(){s.calls.push('auth');},async call(b,auth,op,body){
      s.calls.push(op);
      if(!['GetFolder','GetItem'].includes(op)){
        s.attempts.push({op,entries:structuredClone(s.entries)});throw Error('Ответ потерян');
      }
      if(s.strict&&op==='GetItem'){
        a.equal(body,c.W.personalModifyRequest(row.id));
        if(s.hold==='GetItem')await s.pause();
      }
      return '<synthetic/>';
    }});
  const c=restart(),v=await c.personalInspect('k','i');a.deepEqual(s.calls.splice(0),reads);s.strict=true;
  const stage=(field,ctl=c)=>{
    if(field==='subject')return ctl.personalSubjectStage('k','i',v.subject,'Итоги',v.revision);
    if(field==='delete')return ctl.personalDeleteStage('k','i',v.revision);
    const args=['k','i',v.subject,v.location,v.start,v.end,zone,...texts[field],
      '2025-07-15T09:15','2025-07-15T10:30',v.revision];
    return field==='schedule'?ctl.personalScheduleStage(...args):ctl.personalSchedulePairStage(...args);
  };
  async function prepare(field){
    const {token}=await stage(field);a.deepEqual(s.calls.splice(0),[...strict,'journal']);
    a.equal(c.personalEdits.get(token).field,operation(field));
    const confirm=()=>field==='subject'?c.personalSubjectConfirm(token):field==='delete'?
      c.personalDeleteConfirm(token):field==='schedule'?c.personalScheduleConfirm(token):c.personalSchedulePairConfirm(token);
    return {token,confirm};
  }
  return Object.assign(s,{c,prepare,stage,restart});
}
// Все имитации, кроме удержанного чтения или резерва, завершаются в микрозадачах.
const turn=()=>new Promise(resolve=>setImmediate(resolve));
const races=[['schedule','subject'],['schedule','delete'],['pairSubject','pairLocation']];
for(const pair of ['pairSubject','pairLocation'])races.push([pair,'schedule'],[pair,'subject']);
for(const [x,y] of races)for(const [first,second] of [[x,y],[y,x]])for(const hold of ['GetItem','save']){
  test(`${first} перед ${second}: общий замок при задержке ${hold} и после перезапуска`,{timeout:3000},async()=>{
    const s=await setup(),p=await s.prepare(first),q=await s.prepare(second);
    a.notEqual(p.token,q.token);
    const prefix=hold==='GetItem'?strict:[...strict,'journal','save'];
    let release,outcome;
    const gate=new Promise(resolve=>{release=resolve;});
    s.hold=hold;s.pause=()=>{s.hold=null;return gate;};
    const result=p.confirm().then(()=>{outcome={};},error=>{outcome={error};});
    try{
      await turn();
      if(outcome?.error)throw outcome.error;
      a.equal(outcome,undefined,'Первое подтверждение уже завершилось');
      a.equal(s.hold,null,`Первое подтверждение не дошло до ${hold}`);
      a.deepEqual(s.calls,prefix);a.deepEqual(s.entries,neighbor);a.deepEqual(s.attempts,[]);
      const rejected=a.rejects(q.confirm(),busy).then(()=>true);
      a.equal(await Promise.race([rejected,turn()]),true,'Второй токен ждёт освобождения первого');
      a.equal(s.c.personalEdits.has(q.token),false);
      a.deepEqual(s.calls,prefix);a.deepEqual(s.entries,neighbor);a.deepEqual(s.attempts,[]);
      a.equal(outcome,undefined,'Первое подтверждение завершилось до снятия задержки');
    }finally{release();}
    await Promise.race([result,turn()]);
    a.ok(outcome,'Первое подтверждение не завершилось после снятия задержки');
    a.equal(outcome.error?.code,'Uncertain');
    const op=first==='delete'?'DeleteItem':'UpdateItem';
    a.deepEqual(s.calls.splice(0),[...strict,'journal','save',op]);
    const pending=s.entries[s.alias];
    a.equal(pending.state,'pending');a.equal(pending.personalOp,operation(first));a.equal(pending.item,'i');a.equal(pending.ck,'v');
    if(texts[first])a.deepEqual(pending,{state:'pending',at:pending.at,personalOp:operation(first),item:'i',ck:'v',
      target:hash(JSON.stringify([...texts[first],zone,'2025-07-15T13:15:00.000Z','2025-07-15T14:30:00.000Z']))});
    const saved={...neighbor,[s.alias]:structuredClone(pending)};
    a.deepEqual(s.attempts,[{op,entries:saved}]);
    await a.rejects(q.confirm(),expired);await a.rejects(p.confirm(),expired);a.deepEqual(s.calls,[]);
    await a.rejects(s.stage(second,s.restart()),busy);
    a.deepEqual(s.calls,['journal']);a.deepEqual(s.entries,saved);
  });
}
for(const [reason,code] of [['версия 163','BETA_READONLY'],['версия 164','BETA_READONLY'],['замена привязки','PreviewExpired']]){
  test(`После подготовки: ${reason} поглощает токен без журнала и SOAP`,async()=>{
    const s=await setup(),{confirm}=await s.prepare('schedule'),original=s.box;
    if(code==='PreviewExpired')s.box={...original};else s.version=reason==='версия 163'?163:164;
    await a.rejects(confirm(),{code});
    s.box=original;s.version=162;
    await a.rejects(confirm(),expired);a.deepEqual(s.calls,[]);a.deepEqual(s.entries,neighbor);
  });
}
