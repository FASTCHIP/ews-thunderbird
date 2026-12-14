'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const {createHash}=require('node:crypto');
const {runInNewContext}=require('node:vm');

const read=name=>readFileSync(`xpi/${name}.js`,'utf8').replace(/\r\n/g,'\n');
const marker='/* @ews:static-helpers */', template=read('api');
// Тот же порядок и область видимости, что у родительского скрипта в build_xpi.py.
const helpers=['zones','core','meeting-wire','recurrence','planner-wire','meeting-controller',
  'roster-wire','organizer-wire','organizer-controller','occurrence-controller']
  .map(name=>`// module: ${name}.js\n${read(name)}`).join('\n;\n');
const ns={s:'http://schemas.xmlsoap.org/soap/envelope/',m:'http://schemas.microsoft.com/exchange/services/2006/messages',t:'http://schemas.microsoft.com/exchange/services/2006/types'};
const envelope=`<s:Envelope xmlns:s="${ns.s}" xmlns:m="${ns.m}" xmlns:t="${ns.t}">`;
const reply=body=>`${envelope}<s:Body>${body}</s:Body></s:Envelope>`;
const success='<m:ResponseCode>NoError</m:ResponseCode>';
const folder=reply(`<m:GetFolderResponse><m:ResponseMessages><m:GetFolderResponseMessage ResponseClass="Success">${success}<m:Folders><t:CalendarFolder><t:FolderId Id="synthetic-calendar"/></t:CalendarFolder></m:Folders></m:GetFolderResponseMessage></m:ResponseMessages></m:GetFolderResponse>`);
const availability=body=>reply(`<m:GetUserAvailabilityResponse>${body}</m:GetUserAvailabilityResponse>`);
const matrix=(...rows)=>availability(`<m:FreeBusyResponseArray>${rows.join('')}</m:FreeBusyResponseArray>`);
const row=(digit,working='')=>`<m:FreeBusyResponse><m:ResponseMessage ResponseClass="Success">${success}</m:ResponseMessage><m:FreeBusyView><t:FreeBusyViewType>FreeBusyMerged</t:FreeBusyViewType><t:MergedFreeBusy>${digit.repeat(96)}</t:MergedFreeBusy>${working}</m:FreeBusyView></m:FreeBusyResponse>`;
const period=(days,start,end)=>`<t:WorkingPeriod><t:DayOfWeek>${days}</t:DayOfWeek><t:StartTimeInMinutes>${start}</t:StartTimeInMinutes><t:EndTimeInMinutes>${end}</t:EndTimeInMinutes></t:WorkingPeriod>`;
const hours=(zone,...periods)=>`<t:WorkingHours><t:TimeZone Id="${zone}"/><t:WorkingPeriodArray>${periods.join('')}</t:WorkingPeriodArray></t:WorkingHours>`;
const organizerHours=hours('Tokyo Standard Time',period('Monday Friday',545,1057));
const guestHours=hours('UTC',period('Tuesday',480,720),period('Thursday',780,1020));
const full=matrix(row('0',organizerHours),row('2',guestHours),row('1'));
const endpoint='https://ews.example.invalid/EWS/Exchange.asmx';
const people=[['owner@example.invalid','Organizer'],['z-guest@example.invalid','Required'],['a-guest@example.invalid','Required']];
const day='2030-01-15', now=Date.parse(day+'T06:00:00Z');
const spec={start:day+'T09:00:00.000Z',end:day+'T09:30:00.000Z',duration:15,
  required:people.slice(1).map(([email])=>email),optional:[],resources:[],includeOptional:false};
const plain=value=>JSON.parse(JSON.stringify(value));
class ExtensionError extends Error{}

// Адаптер DOMParser только для синтетических SOAP-ответов в этом файле.
class FixtureDOMParser {
  parseFromString(xml,mime){
    assert.equal(mime,'application/xml');
    const stack=[];
    let root,end=0;
    for(const match of xml.matchAll(/<(\/?)(\w+:\w+)((?:\s+[\w:]+="[^"]*")*)(\/?)>|([^<]+)/g)){
      const [token,close,tag,attributes,selfClosing,text]=match;
      assert.equal(match.index,end);
      end+=token.length;
      if(!tag){for(const node of stack)node.textContent+=text;continue;}
      if(close){assert.equal(stack.pop()?.tag,tag);continue;}
      const [prefix,localName]=tag.split(':');
      assert.ok(ns[prefix]);
      const attrs=new Map(Array.from(attributes.matchAll(/\s+([\w:]+)="([^"]*)"/g),([,k,v])=>[k,v]));
      const node={tag,localName,namespaceURI:ns[prefix],children:[],textContent:'',getAttribute:k=>attrs.get(k)??null};
      if(stack.length)stack.at(-1).children.push(node);
      else{assert.equal(root,undefined);root=node;}
      if(!selfClosing)stack.push(node);
    }
    assert.equal(end,xml.length);
    assert.equal(stack.length,0);
    return {documentElement:root};
  }
}

function runtime({source=template,response=full}={}){
  const soap=[], forwarded=[], accounts=[];
  const win={AbortController,TextDecoder,TextEncoder,DOMParser:FixtureDOMParser,
    async fetch(url,{headers,body}){
      const op=headers.SOAPAction.slice(ns.m.length+2,-1);
      soap.push({op,body});
      assert.equal(url,endpoint);
      assert.equal(headers.SOAPAction,`"${ns.m}/${op}"`);
      assert.ok(['GetFolder','GetUserAvailability'].includes(op));
      const bytes=new TextEncoder().encode(op==='GetFolder'?folder:response);
      let sent=false;
      return {ok:true,headers:{get:()=>null},body:{getReader:()=>({async read(){
        if(sent)return {done:true};sent=true;return {done:false,value:bytes};
      }})}};
    }};
  const modules={ExtensionCommon:{ExtensionAPI:class{},EventManager:class{api(){}}},
    ExtensionUtils:{ExtensionError},ExtensionSupport:{registerWindowListener(){}},
    MailServices:{accounts:{accounts}},cal:{manager:{registerCalendarProvider(){},getCalendars:()=>[]}},setTimeout,clearTimeout};
  assert.equal(source.split(marker).length,2);
  const {ewsReader:API}=runInNewContext(source.replace(marker,()=>helpers)+'\n;this',{
    ChromeUtils:{importESModule:()=>modules},Cu:{Sandbox:()=>({URL})},
    Ci:{nsICryptoHash:{}},Cc:{'@mozilla.org/security/hash;1':{createInstance(){
      const hash=createHash('sha256');
      return {init(){},update:bytes=>hash.update(bytes),finish:()=>hash.digest('latin1')};
    }}},
    PathUtils:{join:(...parts)=>parts.join('/'),profileDir:'synthetic-profile'},IOUtils:{async makeDirectory(){}},
    Services:{wm:{getMostRecentWindow:()=>win},scriptSecurityManager:{createNullPrincipal(){}},
      appinfo:{version:'163.0'},vc:{compare:(a,b)=>a.localeCompare(b,'en',{numeric:true})},
      prefs:{getStringPref:(_key,fallback)=>fallback,addObserver(){}},io:{offline:false},obs:{addObserver(){}}},
    Date:class extends Date{static now(){return now;}}
  },{filename:'xpi/api.js'});
  const api=new API();
  api.extension={id:'fixture',async readJSON(){return {endpoint,domains:['example.invalid'],auth:'system'};}};
  const meetCall=api.meetCall;
  api.meetCall=function(...args){forwarded.push(args);return meetCall.apply(this,args);};
  const reader=api.getAPI({}).ewsReader;
  return {api,reader,soap,forwarded,async ready(){
    await reader.start();
    // Никакой фоновой синхронизации: готовая синтетическая привязка после запуска.
    const account={key:'fixture-account',defaultIdentity:{key:'fixture-identity',email:people[0][0]},incomingServer:{type:'imap'}};
    accounts.push(account);
    const b={...api.target(account,api.getConfig()),ready:true,c:{getProperty:()=>false}};
    api.bindings.set(b.key,b);
    return b.key;
  }};
}

function availabilityXML(soap){
  assert.deepEqual(soap.map(({op})=>op),['GetFolder','GetFolder','GetUserAvailability']);
  return soap[2].body;
}
const legacyXML='<?xml version="1.0" encoding="utf-8"?>'+envelope+
  '<s:Header><t:RequestServerVersion Version="Exchange2010_SP2"/><t:TimeZoneContext><t:TimeZoneDefinition Id="UTC"/></t:TimeZoneContext></s:Header>'+
  '<s:Body><m:GetUserAvailabilityRequest><m:MailboxDataArray>'+
  people.map(([email,role])=>`<t:MailboxData><t:Email><t:Address>${email}</t:Address></t:Email><t:AttendeeType>${role}</t:AttendeeType><t:ExcludeConflicts>false</t:ExcludeConflicts></t:MailboxData>`).join('')+
  '</m:MailboxDataArray><t:FreeBusyViewOptions><t:TimeWindow><t:StartTime>2030-01-15T00:00:00</t:StartTime><t:EndTime>2030-01-16T00:00:00</t:EndTime></t:TimeWindow><t:MergedFreeBusyIntervalInMinutes>15</t:MergedFreeBusyIntervalInMinutes><t:RequestedView>MergedOnly</t:RequestedView></t:FreeBusyViewOptions></m:GetUserAvailabilityRequest></s:Body></s:Envelope>';

async function checkLegacy(source){
  const {reader,soap,forwarded,ready}=runtime({source});
  const key=await ready();
  const earlier=await reader.availability(key,spec);
  assert.equal(availabilityXML(soap.splice(0)),legacyXML,'Прежний XML должен остаться побайтно прежним');
  for(const flag of [false,undefined]){
    assert.equal(JSON.stringify(await reader.availability(key,spec,flag)),JSON.stringify(earlier));
    assert.equal(availabilityXML(soap.splice(0)),legacyXML);
  }
  assert.deepEqual(forwarded[0],['availability',key,spec]);
  assert.deepEqual(forwarded[2],['availability',key,spec]);
  assert.deepEqual(plain(earlier.rows),people.map(([email,role],i)=>({email,role,slots:['00','22','11'][i],reason:''})));
}

test('Публичный availability: прежний XML и результат при пропуске флага и при false',()=>checkLegacy());

test('Публичный availability: true выбирает FreeBusyMerged и разбирает часы в порядке адресов',async()=>{
  const {reader,soap,ready}=runtime();
  const result=await reader.availability(await ready(),spec,true);
  assert.equal(availabilityXML(soap),legacyXML.replace('>MergedOnly<','>FreeBusyMerged<'));
  assert.deepEqual(plain(result.rows),people.map(([email,role],i)=>({email,role,slots:['00','22','11'][i],reason:'',working:[
    {days:[1,5],start:'09:05',end:'17:37',timeZone:'Tokyo Standard Time'},
    [{days:[2],start:'08:00',end:'12:00',timeZone:'UTC'},{days:[4],start:'13:00',end:'17:00',timeZone:'UTC'}],
    null
  ][i]})));
});

test('Неверные флаг и арность отклоняются до запуска API и SOAP',async()=>{
  const {api,reader,soap,forwarded}=runtime();
  for(const args of [[null],[0],[1],['true'],[true,undefined],[undefined,false]]){
    await assert.rejects(reader.availability('fixture',spec,...args),
      err=>err instanceof ExtensionError&&(args.length===1?/includeWorkingHours/:/лишние аргументы/).test(err.message),String(args));
  }
  assert.deepEqual(forwarded,[]);
  assert.deepEqual(soap,[]);
  assert.equal(api.initPromise,undefined);
});

test('Пропуски не становятся свободным временем и не сдвигают адресатов',async()=>{
  for(const [response,expected] of [
    [availability(''),[null,null,null]],
    [matrix(row('0'),row('0',guestHours)),[null,null,null]],
    [matrix(row('0'),'<m:FreeBusyResponse/>',row('0',guestHours)),
      [[people[0][0],'00',null],null,[people[2][0],'00',[
        {days:[2],start:'08:00',end:'12:00',timeZone:'UTC'},{days:[4],start:'13:00',end:'17:00',timeZone:'UTC'}
      ]]]]
  ]){
    const {reader,soap,ready}=runtime({response});
    const {rows,choices}=await reader.availability(await ready(),spec,true);
    availabilityXML(soap);
    assert.deepEqual(plain(rows.map(r=>r===null?null:[r.email,r.slots,r.working])),expected);
    assert.deepEqual(plain(choices),[]);
  }
});

test('true не обходит валидацию спеки и адресов',async()=>{
  const {reader,soap,ready}=runtime();
  const key=await ready();
  for(const invalid of [{...spec,duration:0},{...spec,required:['invalid-address']},{...spec,required:[people[0][0]]}]){
    await assert.rejects(reader.availability(key,invalid,true),ExtensionError);
  }
  assert.deepEqual(soap,[]);
});

test('Негативный контроль: принудительный true ломает проверку прежнего XML',async()=>{
  const mutated=template.replace("includeWorkingHours===true?this.meetCall('availability',k,s,true)",
    "true?this.meetCall('availability',k,s,true)");
  assert.ok(mutated!==template,'Мутация не применена');
  await assert.rejects(checkLegacy(mutated),{code:'ERR_ASSERTION',message:/Прежний XML/});
});
