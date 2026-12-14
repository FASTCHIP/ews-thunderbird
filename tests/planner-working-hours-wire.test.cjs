'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {createContext,runInContext}=require('node:vm');

const source=readFileSync('xpi/planner-wire.js','utf8');
function load(wire=source){
  const ctx=createContext({});
  runInContext(readFileSync('xpi/core.js','utf8'),ctx);
  runInContext(wire,ctx);
  return ctx.PlannerWire;
}
const P=load(), golden=JSON.parse(readFileSync('tests/golden/wire-golden.json','utf8'));
const legacy=golden.cases.find(c=>c.id==='planner.availabilityRequest'), [p]=legacy.args;
const ns={s:'http://schemas.xmlsoap.org/soap/envelope/',m:'http://schemas.microsoft.com/exchange/services/2006/messages',t:'http://schemas.microsoft.com/exchange/services/2006/types'};
const slots='0'.repeat(p.wireCount), plain=v=>JSON.parse(JSON.stringify(v));

// DOMParser adapter for the restricted XML syntax used in these fixtures.
const parser={parseFromString(xml,mime){
  assert.equal(mime,'application/xml');
  const invalid={documentElement:{localName:'parsererror'}}, stack=[];
  let root,end=0;
  for(const match of xml.matchAll(/<(\/?)(\w+:\w+)((?:\s+[\w:]+="[^"]*")*)(\/?)>|([^<]+)/g)){
    const [token,closing,tag,attributes,selfClosing,text]=match;
    if(match.index!==end)return invalid;
    end+=token.length;
    if(!tag){
      if(!stack.length){if(text.trim())return invalid;}
      else for(const n of stack)n.textContent+=text;
    }else if(closing){
      if(stack.pop()?.tag!==tag||attributes||selfClosing)return invalid;
    }else{
      const [prefix,localName]=tag.split(':');
      if(!ns[prefix]||(!stack.length&&root))return invalid;
      const attrs=new Map(Array.from(attributes.matchAll(/\s+([\w:]+)="([^"]*)"/g),([,k,v])=>[k,v]));
      const node={tag,localName,namespaceURI:ns[prefix],children:[],textContent:'',getAttribute:k=>attrs.get(k)??null,
        getElementsByTagNameNS:(uri,name)=>node.children.flatMap(n=>[...(n.namespaceURI===uri&&n.localName===name?[n]:[]),...n.getElementsByTagNameNS(uri,name)])};
      if(stack.length)stack.at(-1).children.push(node);
      else root=node;
      if(!selfClosing)stack.push(node);
    }
  }
  return end===xml.length&&root&&!stack.length?{documentElement:root}:invalid;
}};

const response=(...rows)=>`<s:Envelope xmlns:s="${ns.s}" xmlns:m="${ns.m}" xmlns:t="${ns.t}"><s:Body><m:GetUserAvailabilityResponse><m:FreeBusyResponseArray>${rows.join('')}</m:FreeBusyResponseArray></m:GetUserAvailabilityResponse></s:Body></s:Envelope>`;
const row=(hours='',merged=slots,kind='Success',code='NoError')=>`<m:FreeBusyResponse><m:ResponseMessage ResponseClass="${kind}"><m:ResponseCode>${code}</m:ResponseCode></m:ResponseMessage><m:FreeBusyView><t:FreeBusyViewType>FreeBusyMerged</t:FreeBusyViewType><t:MergedFreeBusy>${merged}</t:MergedFreeBusy>${hours}</m:FreeBusyView></m:FreeBusyResponse>`;
const period=(days,start,end)=>`<t:WorkingPeriod><t:DayOfWeek>${days}</t:DayOfWeek><t:StartTimeInMinutes>${start}</t:StartTimeInMinutes><t:EndTimeInMinutes>${end}</t:EndTimeInMinutes></t:WorkingPeriod>`;
const hours=(zone,...periods)=>`<t:WorkingHours>${zone}<t:WorkingPeriodArray>${periods.join('')}</t:WorkingPeriodArray></t:WorkingHours>`;
const named='<t:TimeZone Id="Tokyo Standard Time"/>';
const standard='<t:StandardTime><t:Bias>0</t:Bias><t:Time>02:00:00</t:Time><t:DayOrder>1</t:DayOrder><t:Month>11</t:Month><t:DayOfWeek>Sunday</t:DayOfWeek></t:StandardTime>';
const daylight='<t:DaylightTime><t:Bias>-60</t:Bias><t:Time>02:00:00</t:Time><t:DayOrder>2</t:DayOrder><t:Month>3</t:Month><t:DayOfWeek>Sunday</t:DayOfWeek></t:DaylightTime>';
const pacific=`<t:TimeZone><t:Bias>480</t:Bias>${standard}${daylight}</t:TimeZone>`;

test('Запрос по умолчанию и при false совпадает с прежним побайтно',()=>{
  assert.deepEqual(Buffer.from(P.availabilityRequest(p)),Buffer.from(legacy.xml));
  assert.deepEqual(Buffer.from(P.availabilityRequest(p,false)),Buffer.from(legacy.xml));
});

test('Запрос рабочих часов выбирает FreeBusyMerged без перестановки полей',()=>{
  assert.equal(P.availabilityRequest(p,true),legacy.xml.replace('>MergedOnly<','>FreeBusyMerged<'));
});

test('Один и два рабочих периода: локальные минуты и разные зоны',()=>{
  const xml=response(row(hours(named,period('Monday Tuesday Friday',545,1057))),
    row(hours(pacific,period('Sunday Saturday',0,1440),period('Wednesday Thursday',1230,1350))),row());
  const rows=P.availability(parser,xml,p,true);
  assert.deepEqual(Array.from(rows,r=>r.email),p.people.map(x=>x.email));
  assert.deepEqual(plain(rows[0].working),{days:[1,2,5],start:'09:05',end:'17:37',timeZone:'Tokyo Standard Time'});
  const zone=JSON.stringify({Bias:'480',StandardTime:{Bias:'0',Time:'02:00:00',DayOrder:'1',Month:'11',DayOfWeek:'Sunday'},
    DaylightTime:{Bias:'-60',Time:'02:00:00',DayOrder:'2',Month:'3',DayOfWeek:'Sunday'}});
  assert.deepEqual(plain(rows[1].working),[
    {days:[0,6],start:'00:00',end:'24:00',timeZone:zone},
    {days:[3,4],start:'20:30',end:'22:30',timeZone:zone}
  ]);
  assert.equal(rows[2].working,null);
  assert.equal(Object.hasOwn(P.availability(parser,xml,p)[0],'working'),false);
});

function checkUnknown(wire){
  const xml=response(row(),'<m:FreeBusyResponse/>',row(hours(named,period('Friday',480,975))));
  const rows=wire.availability(parser,xml,p,true);
  assert.equal(rows.length,p.people.length);
  assert.equal(rows[0].email,p.people[0].email);
  assert.equal(rows[0].working,null,'Без рабочих часов интервал неизвестен');
  assert.equal(rows[1],null);
  assert.equal(rows[2].email,p.people[2].email);
  assert.equal(rows[2].working.end,'16:15');
  assert.equal(wire.suggestions(p,rows,0).length,0);
}

test('Неизвестная строка не сдвигает участников и не становится свободным временем',()=>checkUnknown(P));

test('Негативный контроль: подмена отсутствующих часов круглосуточным интервалом отклоняется',()=>{
  const changed=source.replace('working:workingHours(view)','working:workingHours(view)??{days:[0,1,2,3,4,5,6],start:"00:00",end:"24:00",timeZone:"UTC"}');
  assert.ok(changed!==source,'Мутация не применена');
  assert.throws(()=>checkUnknown(load(changed)),{code:'ERR_ASSERTION',message:/Без рабочих часов интервал неизвестен/});
});

test('Отсутствующие или битые часы не становятся пустым рабочим днём',()=>{
  for(const broken of [hours(named),hours('',period('Monday',540,1020)),hours(named,period('Funday',540,1020)),
    hours(named,period('Monday',540,1020),period('Tuesday',540,1441)),hours(named,period('Monday',1020,540)),
    hours(named,period('Monday',540,'')),hours('<t:TimeZone><t:Bias/></t:TimeZone>',period('Monday',540,1020))]){
    assert.equal(P.availability(parser,response(row(broken),row(),row()),p,true)[0].working,null);
  }
});

test('Ошибки, неполная матрица и битый XML не дают подтверждённых интервалов',()=>{
  const good=row(hours(named,period('Monday',540,1020)));
  const rows=P.availability(parser,response(good,row('',slots,'Error','ErrorNoFreeBusyAccess'),row('', '0')),p,true);
  assert.equal(rows[1],null);
  assert.equal(rows[2],null);
  assert.equal(P.suggestions(p,rows,0).length,0);
  assert.equal(P.availability(parser,response(good,row('',`<t:Unexpected>${slots}</t:Unexpected>`),good),p,true)[1],null);
  // При недостающей строке нельзя узнать, адресат на какой позиции пропущен.
  const short=response(good,good);
  assert.deepEqual(plain(P.availability(parser,short,p,true)),[null,null,null]);
  const noArray=response().replace('<m:FreeBusyResponseArray></m:FreeBusyResponseArray>','');
  assert.deepEqual(plain(P.availability(parser,noArray,p,true)),[null,null,null]);
  assert.throws(()=>P.availability(parser,short,p),{code:'AvailabilityIncomplete'});
  assert.throws(()=>P.availability(parser,response(row('',slots,'Error','ErrorServerBusy'),good,good),p,true),{code:'ErrorServerBusy'});
  const malformed=response(good,good,good).replace('</m:FreeBusyView>','</m:WrongView>');
  assert.throws(()=>P.availability(parser,malformed,p,true),{code:'InvalidResponse'});
});
