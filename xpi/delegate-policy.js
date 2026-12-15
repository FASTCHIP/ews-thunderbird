/* Synthetic review only. Inputs: distinct lowercase ASCII SMTP strings and
 * an opaque visible ASCII folder Id. Supply an independent calendar snapshot,
 * never copies of request claims. Reject duplicates before projection.
 * Evidence contains exactly the own data fields below, never nowMs.
 * Pass nowMs separately from an independent trusted clock, in the same
 * nonnegative integer milliseconds as [validFromMs, expiresAtMs).
 * Neither 'denied' nor 'review-required' grants any access. */
var DelegatePolicy=(()=>{
 'use strict';
 const fields=['actorSmtp','ownerSmtp','FolderId','calendarPermission','sendOnBehalf',
  'validFromMs','expiresAtMs','revoked'];
 function smtp(value){
  if(typeof value!=='string'||value.length>254||!/^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9.-]+$/.test(value))return false;
  const [local,domain]=value.split('@');
  if(local.length>64||local.startsWith('.')||local.endsWith('.')||value.includes('..'))return false;
  return domain.split('.').every(s=>s.length>0&&s.length<=63&&!s.startsWith('-')&&!s.endsWith('-'));
 }
 function snapshot(value){
  if(!value||typeof value!=='object'||Array.isArray(value))return null;
  const proto=Object.getPrototypeOf(value);
  if(proto!==null&&proto!==Object.prototype)return null;
  const keys=Reflect.ownKeys(value);
  if(keys.length!==fields.length||!keys.every(key=>fields.includes(key)))return null;
  const result=Object.create(null);
  for(const key of fields){
   const d=Object.getOwnPropertyDescriptor(value,key);
   if(!d||!Object.hasOwn(d,'value'))return null;
   result[key]=d.value;
  }
  return result;
 }
 function evaluate(actor,owner,folderId,evidence,nowMs){
  if(!Number.isSafeInteger(nowMs)||nowMs<0)return 'denied';
  if(!smtp(actor)||!smtp(owner)||actor===owner||typeof folderId!=='string'||!/^[!-~]+$/.test(folderId))return 'denied';
  let e;
  try{e=snapshot(evidence);}catch{return 'denied';}
  if(!e||e.actorSmtp!==actor||e.ownerSmtp!==owner||e.FolderId!==folderId)return 'denied';
  if(e.revoked!==false||e.calendarPermission!=='Editor'||e.sendOnBehalf!==true)return 'denied';
  const {validFromMs,expiresAtMs}=e;
  if(![validFromMs,expiresAtMs].every(Number.isSafeInteger)||
     validFromMs<0||nowMs<validFromMs||nowMs>=expiresAtMs)return 'denied';
  return 'review-required';
 }
 async function recheck(actor,owner,folderId,source){
  try{
   const binding=source.binding();
   if(!binding||typeof binding!=='object'||Array.isArray(binding))return 'denied';
   const generation=()=>Object.getOwnPropertyDescriptor(binding,'gen')?.value;
   const gen=generation();
   if(!Number.isSafeInteger(gen)||gen<0)return 'denied';
   const current=()=>source.binding()===binding&&generation()===gen;
   const start=source.now();
   if(!Number.isSafeInteger(start)||start<0||!current())return 'denied';

   // Only genuine promises may supply then; awaiting a raw getter can replace a revoked record.
   const read=previous=>{
    const value=source.evidence(binding);
    if(!value||typeof value!=='object')return null;
    // Check before a microtask can restore the first row or gen. Drain rejected replies.
    let valid=false;
    try{valid=(!previous||intact(previous))&&current();}catch{ /* invalid evidence or binding */ }
    if(!valid){
     if('then' in value)Promise.prototype.then.call(value,()=>{},()=>{});
     return null;
    }
    // Copy synchronous data before yielding; a queued change must not repair a denial.
    const capture=row=>({row,data:snapshot(row)});
    return 'then' in value?Promise.prototype.then.call(value,capture):capture(value);
   };
   const intact=reply=>{
    const currentData=snapshot(reply?.row);
    return currentData&&reply.data&&fields.every(key=>currentData[key]===reply.data[key]);
   };
   // Check on resumption before an external clock can undo a visible revocation.
   const first=await read();
   if(!first||!current())return 'denied';
   const saved=first.data;
   const atFirst=source.now();
   if(evaluate(actor,owner,folderId,saved,atFirst)!=='review-required'||atFirst<start||!intact(first)||!current())return 'denied';

   const second=await read(first);
   if(!second||second.row===first.row||!current()||!intact(first))return 'denied';
   const fresh=second.data;
   const atSecond=source.now();
   // A replacement validity window cannot extend the original observation.
   if(evaluate(actor,owner,folderId,saved,atSecond)!=='review-required'||atSecond<atFirst||
      evaluate(actor,owner,folderId,fresh,atSecond)!=='review-required')return 'denied';
   if(!intact(first)||!intact(second)||!fields.every(key=>fresh[key]===saved[key]))return 'denied';
   return current()?'review-required':'denied';
  }catch{return 'denied';}
 }
 return {evaluate,recheck};
})();
if(typeof module!=='undefined'&&module.exports)module.exports=DelegatePolicy;
