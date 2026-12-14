'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const ctx=require('node:vm').createContext({MeetingWire:{}});
for(const name of ['meeting','organizer']){
  const filename=`xpi/${name}-controller.js`;
  require('node:vm').runInContext(require('node:fs').readFileSync(filename,'utf8'),ctx,{filename});
}
const zone=()=>new Intl.DateTimeFormat().resolvedOptions().timeZone;
const day=['day','2026-12-20',true];
function scenario(tz,offset,input,order){
  for(const own of [false,true])test(`${own?'Организатор':'Входящие'}: ${tz}, ${order}`,async()=>{
    const old=process.env.TZ,initial=zone();
    try{
      process.env.TZ=tz;
      assert.equal(new Date(input[0][1]).getTimezoneOffset(),offset);
      if(order==='early late')assert.equal(new Date(input[1][1]).getTimezoneOffset(),420);
      const email='me@example.invalid',other='other@example.invalid';
      const rows=input.map(([id,a,dateOnly=false])=>({id,a,dateOnly,title:'Тема '+id,ck:'ck',
        organizer:{address:own?email:other},guests:[{address:own?other:email}],
        ...(dateOnly?{itemType:'Single',startTz:'UTC'}:{})}));
      const expected=order.split(' ').map(id=>{
        const r=rows.find(x=>x.id===id);
        return {id,title:r.title,start:r.a,...(own?{type:r.itemType??'',startTz:r.startTz??'',dateOnly:r.dateOnly}:{organizer:other})};
      });
      rows.push({...rows[0],cancelled:true},{...rows[0],guests:[]},{...rows[0],organizer:{address:own?other:email}},
        {...rows[0],organizer:{address:other},guests:[{address:other}]});
      const b={email,rows},entries={x:{item:'p',state:'pending',orgOp:'change',at:1}},before=structuredClone({b,entries});
      let reads=0;
      const host={binding:key=>key==='k'?b:null,readJournal:()=>{reads++;return entries;}};
      const c=own?new ctx.OrganizerController(host):new ctx.MeetingController(host);
      const list=key=>structuredClone(own?c.ownCandidates(key):c.list(key));
      assert.deepEqual(list('other'),[]);
      assert.deepEqual(list('k'),expected);
      assert.equal(reads,0);
      if(own){
        assert.deepEqual(structuredClone(await c.orgList('k')),{items:expected,
          pending:[{id:'p',kind:'change',at:1,ack:false,title:'',start:''}]});
        assert.equal(reads,1);
      }
      assert.deepEqual({b,entries},before);
    }finally{
      process.env.TZ=old??initial;
      if(old===undefined)delete process.env.TZ;
      assert.equal(process.env.TZ,old);
      assert.equal(zone(),initial);
    }
  });
}
scenario('America/Los_Angeles',480,[['mid','2026-12-20T08:00:00Z'],day,['eve','2026-12-20T03:00:00Z']],'eve day mid');
scenario('Asia/Kathmandu',-345,[['z','2026-12-20T01:45:00+05:45'],['a','2026-12-19T20:00:00Z'],
  ['mid','2026-12-19T18:15:00Z'],day],'day mid z a');
scenario('America/Los_Angeles',480,[['late','2026-11-01T01:10:00-08:00'],['early','2026-11-01T01:50:00-07:00']],'early late');
scenario('UTC',0,[['late','2026-12-21T00:00:00Z'],['bad','не дата'],['missing'],day,
  ['wrong','2026-02-30',true],['empty',null,true],['early','2026-12-19T00:00:00Z']],'early day late bad missing wrong empty');
