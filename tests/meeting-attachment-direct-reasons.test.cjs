'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const vm=require('node:vm');

const scripts=['zones','core','meeting-wire','planner-wire','meeting-controller','api'].map(name=>{
  const filename=`xpi/${name}.js`;
  return new vm.Script(readFileSync(filename,'utf8'),{filename});
});
const key='test-mailbox',owner='owner@example.invalid',guest='guest@example.invalid';
const start='2030-07-15T09:00:00.000Z',end='2030-07-15T10:00:00.000Z';
const fields={subject:'Повестка',start,end,body:'Обсуждение',location:'Кабинет'};
const meeting={...fields,required:[guest],optional:[],resources:[]};
const guard={spec:{start,end,duration:60,includeOptional:false,required:[guest],optional:[],resources:[]},optionalConflicts:[]};

function setup(){
  class Clock extends Date {static now(){return Date.parse('2030-07-01T00:00:00.000Z');}}
  const ctx=vm.createContext({Date:Clock,Intl,URL,
    ChromeUtils:{importESModule:()=>({ExtensionCommon:{ExtensionAPI:class{},EventManager:class{api(){}}},
      ExtensionUtils:{ExtensionError:class extends Error{}}})},
    Services:{appinfo:{version:'140.15.0'},vc:{compare:(a,b)=>a.localeCompare(b,'en',{numeric:true})},console:{logStringMessage(){}}}});
  for(const script of scripts)script.runInContext(ctx);
  const {Ews:{soap,m,t},MeetingController,ewsReader}=ctx;
  // Синтетические ответы транспорта; разбирает их настоящий wire-код без DOM.
  const node=(namespaceURI,localName,value=[],attrs={})=>({namespaceURI,localName,
    children:Array.isArray(value)?value:[],textContent:typeof value==='string'?value:'',getAttribute:k=>attrs[k]??null});
  const M=(...args)=>node(m,...args),T=(...args)=>node(t,...args);
  const envelope=response=>({documentElement:node(soap,'Envelope',[node(soap,'Body',[response])])});
  const success=(tag,...children)=>M(tag,[M('ResponseCode','NoError'),...children],{ResponseClass:'Success'});
  const folder=M('Folders',[T('CalendarFolder',[T('FolderId',[],{Id:'calendar-1'})])]);
  const freeBusy=()=>M('FreeBusyResponse',[success('ResponseMessage'),
    M('FreeBusyView',[T('FreeBusyViewType','MergedOnly'),T('MergedFreeBusy','0'.repeat(96))])]);
  const replies={
    GetFolder:envelope(M('GetFolderResponse',[M('ResponseMessages',[success('GetFolderResponseMessage',folder)])])),
    GetUserAvailability:envelope(M('GetUserAvailabilityResponse',[M('FreeBusyResponseArray',[freeBusy(),freeBusy()])]))
  };
  const requests=[];
  let tokens=0;
  const binding={key,email:owner,ready:true,gen:1,c:{getProperty:()=>null}};
  const ctl=new MeetingController({binding:k=>k===key?binding:undefined,offline:()=>false,ownerStillMatches:()=>true,
    credentials:async()=>null,uuid:()=>`preview-${++tokens}`,
    parser:()=>({parseFromString:op=>replies[op]}),
    async call(b,auth,op){
      requests.push(op);
      assert.equal(b,binding);
      assert.equal(Object.hasOwn(replies,op),true,`Неожиданный запрос EWS: ${op}`);
      return op;
    }});
  const api=Object.assign(Object.create(ewsReader.prototype),{meet:ctl,ensure:async()=>{}});
  return {reader:api.getAPI({}).ewsReader,requests,previews:ctl.previews,tokens:()=>tokens};
}

const maxFileBytes=50*1024*1024;
// 50 МиБ и 50 МиБ + 1 байт имеют одинаковую длину base64, но разный padding.
const overFile='A'.repeat(4*Math.ceil(maxFileBytes/3));
const fullFile=overFile.slice(0,-1)+'=';
const file=(i,base64='')=>({name:`${i}.bin`,base64});
const boundary=()=>Array.from({length:20},(_,i)=>file(i,i<2?fullFile:''));
const refusals=[
  ['21-й файл',()=>Array.from({length:21},(_,i)=>file(i)),
    'AttachmentCountLimit','Можно приложить не более 20 файлов.'],
  ['50 МиБ + 1 байт',()=>[file(0,overFile)],
    'AttachmentFileSizeLimit','Размер одного вложения не должен превышать 50 МиБ.'],
  ['100 МиБ + 1 байт суммарно',()=>boundary().map((entry,i)=>i===2?file(i,'AA=='):entry),
    'AttachmentTotalSizeLimit','Общий размер вложений не должен превышать 100 МиБ.'],
  ['пустое имя',()=>[{name:'',base64:'AA=='}],
    'AttachmentNameRequired','У каждого вложения должно быть имя.']
];

for(const [method,draft,args,expectedRequests] of [
  ['meetCreate',meeting,[],['GetFolder','GetFolder']],
  ['personalCreate',fields,[],['GetFolder','GetFolder']],
  ['plannedCreate',meeting,[guard],['GetFolder','GetFolder','GetUserAvailability']]
]){
  for(const [label,files,code,message] of refusals)test(`${method}: ${label} — точная причина, без EWS и токена`,async()=>{
    const h=setup();
    await assert.rejects(h.reader[method](key,{...draft,attachments:files()},...args),{code,message});
    assert.deepEqual(h.requests,[]);
    assert.equal(h.tokens(),0);
    assert.equal(h.previews.size,0);
  });

  test(`${method}: 20 файлов, 50 МиБ на файл, 100 МиБ суммарно — предпросмотр`,async()=>{
    const h=setup(),attachments=boundary();
    const preview=await h.reader[method](key,{...draft,attachments},...args);
    assert.deepEqual(structuredClone(preview.attachments),{
      count:20,names:attachments.map(entry=>entry.name),bytes:100*1024*1024
    });
    assert.equal(preview.token,'preview-1');
    assert.equal(h.tokens(),1);
    assert.deepEqual([...h.previews.keys()],['preview-1']);
    assert.deepEqual(h.requests,expectedRequests);
  });
}
