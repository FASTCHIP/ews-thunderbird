'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');

const ctx=vm.createContext({MeetingWire:{}});
for(const name of ['meeting-controller.js','organizer-controller.js','occurrence-controller.js']){
  const filename='xpi/'+name;
  vm.runInContext(fs.readFileSync(filename,'utf8'),ctx,{filename});
}

const owner='a@dept.invalid';
const plain=value=>JSON.parse(JSON.stringify(value));
function boot(entries){
  const binding={key:owner,email:owner,hash:'owner-a',rows:[]};
  return new ctx.OccurrenceController({
    binding:key=>key===owner?binding:null,
    async readJournal(b){assert.equal(b,binding);return structuredClone(entries);},
    async saveJournal(){assert.fail('Listing must not write the journal');}
  });
}

function mixedJournal(){
  return {
    change:{state:'pending',orgOp:'change',item:'meeting-change',at:100,ack:true,title:'План',start:'2030-10-25T09:00:00Z'},
    occChange:{state:'pending',orgOp:'occChange',item:'series',at:200,index:2,date:'2030-10-25',title:'Планёрка'},
    cancel:{state:'pending',orgOp:'cancel',item:'meeting-cancel',at:300,ack:false,title:'Обзор',start:'2030-10-25T10:00:00Z'},
    occCancel:{state:'pending',orgOp:'occCancel',item:'series',at:400,index:3,date:'2030-11-01',title:'Планёрка'}
  };
}

test('orgList lists pending whole-meeting operations only',async()=>{
  const ctl=boot(mixedJournal());
  assert.deepEqual(plain((await ctl.orgList(owner)).pending),[
    {id:'meeting-change',kind:'change',at:100,ack:true,title:'План',start:'2030-10-25T09:00:00Z'},
    {id:'meeting-cancel',kind:'cancel',at:300,ack:false,title:'Обзор',start:'2030-10-25T10:00:00Z'}
  ]);
});

test('occPending lists pending occurrence operations with their slots',async()=>{
  const ctl=boot(mixedJournal());
  assert.deepEqual(plain(await ctl.occPending(owner)),[
    {id:'series',index:2,date:'2030-10-25',kind:'occChange',title:'Планёрка',at:200},
    {id:'series',index:3,date:'2030-11-01',kind:'occCancel',title:'Планёрка',at:400}
  ]);
});

test('an empty journal returns empty pending lists',async()=>{
  const ctl=boot({});
  assert.deepEqual(plain((await ctl.orgList(owner)).pending),[]);
  assert.deepEqual(plain(await ctl.occPending(owner)),[]);
});

test('pending recovery UI only calls the matching endpoint for known kinds',async()=>{
  const ctl=boot({
    ...mixedJournal(),
    unknown:{state:'pending',orgOp:'occSomething',item:'unknown-series',at:500,index:4,date:'2030-11-08'}
  });
  assert.deepEqual(plain((await ctl.orgList(owner)).pending),[
    {id:'meeting-change',kind:'change',at:100,ack:true,title:'План',start:'2030-10-25T09:00:00Z'},
    {id:'meeting-cancel',kind:'cancel',at:300,ack:false,title:'Обзор',start:'2030-10-25T10:00:00Z'}
  ]);
  assert.deepEqual(plain(await ctl.occPending(owner)),[
    {id:'series',index:2,date:'2030-10-25',kind:'occChange',title:'Планёрка',at:200},
    {id:'series',index:3,date:'2030-11-01',kind:'occCancel',title:'Планёрка',at:400}
  ]);

  const element=()=>({
    children:[],dataset:{},
    append(child){this.children.push(child);},
    replaceChildren(){this.children=[];}
  });
  const nodes={owner:{value:owner},orgEvent:element(),orgPending:element(),status:element()};
  const calls=[];
  const ui=vm.createContext({
    $:name=>nodes[name],document:{createElement:element},
    tell(){},work:fn=>fn(),RosterUI:{clear(){}},PlannerUI:{setEdit(){}},
    api:{
      orgList:key=>ctl.orgList(key),occPending:key=>ctl.occPending(key),
      async orgRecover(...args){calls.push(['orgRecover',...args]);},
      async occRecover(...args){calls.push(['occRecover',...args]);}
    }
  });
  const filename='xpi/organizer-ui.js';
  vm.runInContext(fs.readFileSync(filename,'utf8'),ui,{filename});
  await ui.OrganizerUI.list();
  assert.deepEqual(calls,[]);
  const buttons=nodes.orgPending.children.flatMap(row=>row.children);
  assert.equal(buttons.length,4);
  // Recovery reloads the panel, so click the controls from the original render.
  for(const button of buttons)await button.onclick();
  assert.deepEqual(calls,[
    ['orgRecover',owner,'meeting-change'],
    ['orgRecover',owner,'meeting-cancel'],
    ['occRecover',owner,'series',2,'2030-10-25'],
    ['occRecover',owner,'series',3,'2030-11-01']
  ]);
});
