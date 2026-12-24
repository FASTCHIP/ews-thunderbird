/* Дополнительные действия: исполняются только внутри Experiment. На страницу
   возвращаются номер строки и отпечаток, не EWS ID, ключи версий или XML. */
var ItemActions=(()=>{
 'use strict';
 const requireOk=ok=>{if(!ok)throw Error('Stale');};
 const text=(s,n)=>typeof s==='string'&&s.length<=n&&!/[\x00-\x08\x0b-\x1f\x7f-\x9f\p{Surrogate}\p{Bidi_Control}\ufffe\uffff]/u.test(s);
 const ref=s=>text(s,4096)&&!!s&&!/\s/.test(s);
 const filename=s=>text(s,255)&&s===s.trim()&&!!s&&!/[\\/:*?"<>|\t\n]/.test(s)&&!/[. ]$/.test(s);
 const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
 const tag='<t:ExtendedFieldURI PropertyTag="0x1016" PropertyType="Integer"/>';
 const limit=10*1024*1024;
 // NativeBody + обе бинарные формы запрашиваются вместе. В страницу
 // передаётся только тип, не содержимое HTML, сжатого RTF или inline-файлов.
 const binaryField=code=>`<t:ExtendedFieldURI PropertyTag="${code}" PropertyType="Binary"/>`;
 const nativeFields=tag+binaryField('0x1013')+binaryField('0x1009');
 const scalar=n=>{
  requireOk(n&&!n.children.length&&!n.hasAttributeNS('http://www.w3.org/2001/XMLSchema-instance','nil'));
  return n.textContent;
 };
 function originalProperties(item,includeItem=false){
  const {t,one,kids}=Ews,out=new Map(),props=kids(item,t,'ExtendedProperty');
  requireOk((includeItem||item.children.length===1+props.length)&&props.length<=3);
  for(const p of props){
   const f=one(p,t,'ExtendedFieldURI'),code=f.getAttribute('PropertyTag')?.toLowerCase();
   requireOk(p.children.length===2&&!p.hasAttributeNS('http://www.w3.org/2001/XMLSchema-instance','nil')&&
    scalar(f)===''&&!out.has(code)&&['0x1016','0x1013','0x1009'].includes(code)&&
    f.getAttribute('PropertyType')===(code==='0x1016'?'Integer':'Binary'));
   out.set(code,scalar(one(p,t,'Value')));
  }
  return out;
 }
 function to64(bytes){
  let raw='';for(let i=0;i<bytes.length;i+=16384)raw+=String.fromCharCode(...bytes.subarray(i,i+16384));
  return win().btoa(raw);
 }
 function binary(s){
  requireOk(typeof s==='string'&&s.length>0&&s.length<=2*1024*1024);
  const clean=s.replace(/[ \t\r\n]/g,''),raw=win().atob(clean);
  requireOk(raw.length&&win().btoa(raw)===clean);
  return Uint8Array.from(raw,c=>c.charCodeAt(0));
 }
 function htmlEscape(s){return s.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');}
 function inspectHTML(bytes,description,cids){
  const html=new (win().TextDecoder)('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);
  requireOk(!html.includes('\0')&&html.includes('<')&&!/\bcid\s*(?:&|%)/i.test(html));
  // Не исполнять и не загружать разметку. Только явные ссылки в src;
  // скрытые CSS/сущности и неизвестные схемы не годятся для перезаписи.
  const references=new Set(),mapped=html.replace(/<img\s+src\s*=\s*(["'])cid:([a-z0-9._+@-]{1,255})\1\s*\/?>/gi,(_,q,cid)=>{
   references.add(cid);return '';
  });
  requireOk(!/cid\s*:|&#|&colon;|<img\b/i.test(mapped)&&references.size===cids.size&&[...cids.values()].every(s=>references.has(s)));
  // Только текстовые интервалы. Разделители абзацев не входят в поля,
  // поэтому замена текста не может удалить границу или склеить два стиля.
  const prefix='<html><body>',suffix='</body></html>';
  if(!html.startsWith(prefix)||!html.endsWith(suffix)||!description||html.length>262144)return null;
  const styleOK=css=>{
   if(css===undefined)return true;
   if(!css||css.length>512)return false;
   const names=new Set();
   for(const rule of css.replace(/;\s*$/,'').split(';')){
    const pair=/^\s*([a-z-]+)\s*:\s*([^:;]+?)\s*$/i.exec(rule);if(!pair)return false;
    const key=pair[1].toLowerCase(),v=pair[2];if(names.has(key))return false;names.add(key);
    const safe={
     'font-weight':/^(?:normal|bold|[1-9]00)$/i,'font-style':/^(?:normal|italic|oblique)$/i,
     'font-size':/^(?:[1-9]\d{0,2}(?:\.\d{1,2})?(?:px|pt|%)|[0-9](?:\.\d{1,2})?(?:em|rem))$/i,
     'font-family':/^[a-z0-9][a-z0-9 ,_-]{0,80}$/i,
     'text-decoration':/^(?:underline|line-through|none|underline line-through)$/i,
     'text-align':/^(?:left|right|center|justify)$/i,'vertical-align':/^(?:baseline|super|sub)$/i,
     'color':/^(?:#[\da-f]{3}(?:[\da-f]{3})?|[a-z]{3,20})$/i,
     'background-color':/^(?:#[\da-f]{3}(?:[\da-f]{3})?|[a-z]{3,20})$/i
    };
    if(!Object.hasOwn(safe,key)||!safe[key].test(v))return false;
   }
   return true;
  };
  const runs=[],stack=[];let offset=prefix.length,plain='',paragraphs=0;
  for(const token of html.slice(offset,-suffix.length).split(/(<[^<>]*>)/)){
   if(!token)continue;
   const tag=/^<(\/?)(p|div|b|strong|em|i|u|s|strike|span|sub|sup|small|mark|code)(?: style=(?:"([^"<>]*)"|'([^'<>]*)'))?>$/i.exec(token);
   if(tag){
    const name=tag[2].toLowerCase(),block=name==='p'||name==='div',css=tag[3]??tag[4];
    if(tag[1]){if(css!==undefined||stack.pop()!==name)return null;}
    else{
     if(stack.length>=20||!styleOK(css)||block!==!stack.length)return null;
     if(block){if(paragraphs)plain+='\n';paragraphs++;}
     stack.push(name);
    }
   }else if(!stack.length){if(token.length>4096||!/^[ \t\r\n]+$/.test(token))return null;}
   else if(/^<br\s*\/?>$/i.test(token))plain+='\n';
   else if(!/^<img\s+src\s*=\s*(["'])cid:[a-z0-9._+@-]{1,255}\1\s*\/?>$/i.test(token)){
    if(/[<>\n\t\r]|&(?!(?:amp|lt|gt|quot|apos|nbsp);)/.test(token)||runs.length>=128)return null;
    const s=token.replace(/&(lt|gt|amp|quot|apos|nbsp);/g,(_,name)=>({lt:'<',gt:'>',amp:'&',quot:'"',apos:"'",nbsp:'\u00a0'})[name]);
    if(!text(s,16000))return null;
    runs.push({offset,length:token.length,start:plain.length,end:plain.length+s.length});plain+=s;
   }
   offset+=token.length;
  }
  if(stack.length||plain!==description||!runs.length)return null;
  return richEditor(html,plain,runs,htmlEscape,s=>to64(new (win().TextEncoder)().encode(s)));
 }
 // MS-OXRTFCP. Ограничиваем выход до выделения памяти. Вложенные
 // объекты, поля и незнакомые команды не получают текстового редактора.
 function unpackRTF(bytes){
  const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  requireOk(bytes.length>16&&view.getUint32(0,true)===bytes.length-4);
  const size=view.getUint32(4,true),type=view.getUint32(8,true);
  requireOk(size>0&&size<=1048576);
  if(type===0x414c454d){requireOk(size===bytes.length-16&&view.getUint32(12,true)===0);return bytes.subarray(16);}
  requireOk(type===0x75465a4c);
  let crc=0;
  for(const v of bytes.subarray(16)){
   crc^=v;
   for(let i=8;i;i--)crc=(crc>>>1)^((crc&1)?0xedb88320:0);
  }
  requireOk((crc>>>0)===view.getUint32(12,true));
  const seed="{\\rtf1\\ansi\\mac\\deff0\\deftab720{\\fonttbl;}{\\f0\\fnil \\froman \\fswiss \\fmodern \\fscript \\fdecor MS Sans SerifSymbolArialTimes New RomanCourier{\\colortbl\\red0\\green0\\blue0\r\n\\par \\pard\\plain\\f0\\fs20\\b\\i\\u\\tab\\tx";
  const ring=new Uint8Array(4096),out=new Uint8Array(size);
  for(let i=0;i<seed.length;i++)ring[i]=seed.charCodeAt(i);
  let pos=seed.length,used=0,at=16;
  const put=v=>{requireOk(used<size);ring[pos]=out[used++]=v;pos=(pos+1)&4095;};
  while(at<bytes.length){
   const mask=bytes[at++];
   for(let bit=1;bit<256;bit*=2){
    requireOk(at<bytes.length);
    if(!(bit&mask)){put(bytes[at++]);continue;}
    requireOk(at+1<bytes.length);
    const ref=view.getUint16(at,false);at+=2;
    let cursor=ref>>>4;
    if(cursor===pos){requireOk(at===bytes.length&&used===size);return out;}
    for(let n=(ref&15)+2;n>0;n--){
     requireOk(cursor<seed.length+used);put(ring[cursor]);cursor=(cursor+1)&4095;
    }
   }
  }
  throw Error('InvalidRTF');
 }
 function packRTF(s){
  const raw=new (win().TextEncoder)().encode(s);requireOk(raw.length&&raw.length<=1048576);
  const data=new Uint8Array(raw.length+16),header=new DataView(data.buffer);
  header.setUint32(0,raw.length+12,true);header.setUint32(4,raw.length,true);
  header.setUint32(8,0x414c454d,true);data.set(raw,16);return to64(data);
 }
 function rtfText(s){
  let raw='';
  for(let i=0;i<s.length;i++){
   const n=s.charCodeAt(i);
   if(n>=32&&n<=126)raw+=('\\{}'.includes(s[i])?'\\':'')+s[i];
   else raw+='\\u'+(n>32767?n-65536:n)+'?';
  }
  return raw;
 }
 function rtfEditor(input,description){
  if(input.length>262144||input.some(v=>v!==13&&v!==10&&(v<32||v>126)))return null;
  const raw=new (win().TextDecoder)().decode(input),header='{\\rtf1\\ansi';
  if(!raw.startsWith(header)||!raw.endsWith('}')||!description)return null;
  const cmd=/\\([a-z]{1,24})(-?\d{1,6})?(?![a-zA-Z0-9-]) ?/y,unicode=/\\u(-?\d{1,5})\?/y;
  const fonts=new Set();let colors=0,def=null,cp=null,plain='',at=header.length,depth=0,run=null,finalPar=false;const runs=[];
  // Только декларативные таблицы шрифтов/цветов в начале документа. Никаких
  // произвольных назначений, управляющих групп, объектов или активных полей.
  function readTable(start,font){
   if(depth||plain||runs.length||start>32768||(font?fonts.size:colors))return false;
   at=start+(font?'{\\fonttbl':'{\\colortbl').length;
   const entry=font?/\{\\f(\d{1,3})(?:\\f(?:nil|swiss|roman|modern|script|decor|tech|bidi))?(?:\\fcharset\d{1,3})? [a-zA-Z0-9][a-zA-Z0-9 ._-]{0,80};\}/y:/\\red(\d{1,3})\\green(\d{1,3})\\blue(\d{1,3});/y;
   if(!font&&raw[at]===';'){at++;colors++;}
   while(at<raw.length-1){
    if(raw[at]==='}'){at++;return font?fonts.size>0:colors>0;}
    if(/[\r\n]/.test(raw[at])){at++;continue;}
    entry.lastIndex=at;const m=entry.exec(raw);if(!m)return false;at=entry.lastIndex;
    if(font){if(fonts.has(+m[1])||fonts.size>=64)return false;fonts.add(+m[1]);}
    else if(m.slice(1).some(n=>+n>255)||++colors>256)return false;
   }
   return false;
  }
  if(raw[at]===' ')at++;
  while(at<raw.length-1){
   const start=at,c=raw[at++];let decoded=c;
   if(c==='\r'||c==='\n'){run=null;continue;}
   if(c==='{'||c==='}'){
    if(raw.startsWith('{\\fonttbl',start)||raw.startsWith('{\\colortbl',start)){
     if(!readTable(start,raw.startsWith('{\\fonttbl',start)))return null;
    }else{depth+=c==='{'?1:-1;if(depth<0||depth>20)return null;}
    run=null;continue;
   }
   if(c==='\\'){
    unicode.lastIndex=start;const u=unicode.exec(raw);
    if(u){const v=Number(u[1]);if(v< -32768||v>32767)return null;decoded=String.fromCharCode(v&65535);at=unicode.lastIndex;}
    else if('\\{}'.includes(raw[at]))decoded=raw[at++];
    else if(raw[at]==='~'){decoded='\u00a0';at++;}
    else{
     cmd.lastIndex=start;const ctl=cmd.exec(raw);if(!ctl)return null;
     const [,op,param]=ctl,n=param===undefined?null:Number(param);at=cmd.lastIndex;run=null;
     if(['par','line','tab'].includes(op)&&n===null){plain+=op==='tab'?'\t':'\n';finalPar=op==='par';}
     else if(op==='ansicpg'&&!plain&&!depth&&cp===null&&[1251,1252,65001].includes(n))cp=n;
     else if(op==='deff'&&!plain&&!depth&&def===null&&n!==null&&n>=0&&n<=999)def=n;
     else if(!((['b','i','ul','uldb','ulwave','strike','striked','caps','scaps'].includes(op)&&[null,0,1].includes(n))||
       (['ulnone','plain','pard','ql','qc','qr','qj','sub','super','nosupersub','keep','keepn'].includes(op)&&n===null)||
       (op==='uc'&&n===1)||(op==='fs'&&n>0&&n<1000)||(op==='f'&&fonts.has(n))||
       (['cf','highlight','cb'].includes(op)&&n!==null&&n>=0&&n<colors)||
       (['li','ri','fi','sa','sb','sl','slmult','tx'].includes(op)&&n!==null&&Math.abs(n)<=31680)))return null;
     continue;
    }
   }
   if(!run){if(runs.length>=128)return null;run={offset:start,start:plain.length};runs.push(run);}
   finalPar=false;plain+=decoded;run.length=at-run.offset;run.end=plain.length;
  }
  if(finalPar&&plain===description+'\n')plain=description;
  if(depth||(def!==null&&!fonts.has(def))||plain!==description||!runs.length||!runs.every(r=>text(plain.slice(r.start,r.end),16000)))return null;
  return richEditor(raw,plain,runs,rtfText,packRTF);
 }
 // Обе формы передают только текст. Номера фрагментов определяет
 // проверенный исходник. Сохраняются нетронутые управляющие байты.
 function richEditor(raw,plain,runs,escape,encode){
  const parts=runs.map(r=>plain.slice(r.start,r.end));
  const gaps=runs.map((r,i)=>plain.slice(i?runs[i-1].end:0,r.start));
  gaps.push(plain.slice(runs.at(-1).end));requireOk(gaps.every(s=>/^[\n\t]*$/.test(s)));
  const join=list=>list.map((s,i)=>gaps[i]+s).join('')+gaps.at(-1);
  function replaceText(value,chosen){
   requireOk(value.length&&value.trim()===value&&!/  |[ ]\n|\n[ ]/.test(value));
   const values=parts.slice();
   if(chosen){
    requireOk(Array.isArray(chosen)&&chosen.length===runs.length&&join(chosen)===value);
    chosen.forEach((v,i)=>{values[i]=v;});
   }else{
    const fits=runs.filter(r=>value.length>=r.start+plain.length-r.end&&value.startsWith(plain.slice(0,r.start))&&value.endsWith(plain.slice(r.end)));
    requireOk(fits.length===1);
    const r=fits[0];values[runs.indexOf(r)]=value.slice(r.start,value.length-(plain.length-r.end));
   }
   requireOk(join(values)===value);
   let body='',start=0;const changed=[];
   for(const [i,r] of runs.entries()){
    const s=values[i];requireOk(text(s,16000)&&s.length&&!/[\n\t]/.test(s));
    body+=raw.slice(start,r.offset);start=r.offset+r.length;
    if(s===parts[i])body+=raw.slice(r.offset,start);
    else{body+=escape(s);changed.push(i+1);}
   }
   body+=raw.slice(start);requireOk(changed.length>0);
   return {body,base64:encode(body),changed,values};
  }
  return {parts,gaps,join,replaceText};
 }
 function originalBody(props,d,cids,hash){
  const code=props.get('0x1016');
  if(code==='1'){
   requireOk(!cids.size&&props.size===1&&!/\bcid:/i.test(d.description));
   return {format:'Text',proof:null};
  }
  requireOk(props.size===2&&(code==='3'||code==='2'));
  const html=code==='3',bytes=binary(props.get(html?'0x1013':'0x1009'));
  const proof={format:html?'HTML':'RTF',digest:hash(to64(bytes))};
  if(html)return {format:'HTML',proof,...inspectHTML(bytes,d.description,cids)};
  requireOk(!cids.size);
  return {format:'RTF',proof,...rtfEditor(unpackRTF(bytes),d.description)};
 }
 function listTag(owner,folder,id,ck,rows){return [owner,folder,id,ck,rows.map(r=>[r.id,r.name,r.type,r.inline,r.size,r.kind])];}
 function validateInput(value){
  requireOk(typeof value==='string'&&value.length<=Math.ceil(limit/3)*4+1024);
  const data=JSON.parse(value),{name,type,base64}=data;
  requireOk(Object.keys(data).sort().join(',')==='base64,name,type'&&filename(name)&&type.length<=100&&
    /^[\w!#$%&'*+.^`|~-]+\/[\w!#$%&'*+.^`|~-]+$/.test(type)&&typeof base64==='string'&&
    base64.length>0&&base64.length%4===0&&/^[A-Za-z0-9+/]+={0,2}$/.test(base64));
  const size=base64.length/4*3-(base64.endsWith('==')?2:base64.endsWith('=')?1:0);
  const pad=base64.endsWith('==')?2:base64.endsWith('=')?1:0;
  requireOk(size<=limit&&(!pad||!('ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'.indexOf(base64.at(-1-pad))&(pad===2?15:3))));
  return {name,type,base64,size};
 }
 function attachmentAck(parser,xml,op,id,ck){
  const {m,t,one}=Ews,[msg,...rest]=Ews.messages(parser,op,xml);
  requireOk(!rest.length&&msg.children.length===2&&msg.getAttribute('ResponseClass')==='Success');
  const add=op==='CreateAttachment';let root;
  if(add){const box=one(msg,m,'Attachments'),file=one(box,t,'FileAttachment');
   requireOk(box.children.length===1&&file.children.length===1);root=one(file,t,'AttachmentId');requireOk(ref(root.getAttribute('Id')));
  }else root=one(msg,m,'RootItemId');
  const version=root.getAttribute('RootItemChangeKey');
  requireOk(!root.children.length&&root.getAttribute('RootItemId')===id&&ref(version)&&version!==ck);
  return {version,created:add?root.getAttribute('Id'):null};
 }
 async function execute(ctl,{op,key,id,revision,list,kind,value,b,live,pins}){
  const series=op.startsWith('series');
  const {esc,wrap,one,t,m}=Ews,W=MeetingWire;
  const hash=v=>{const out=ctl.h.hash(JSON.stringify(v));requireOk(/^[a-f0-9]{64}$/.test(out));return out;};
  const slot=series?ctl.guardKey(b,id):hash(['personal-edit-lock-v1',b.hash,id]);
  const idTag=`<t:ItemId Id="${esc(id)}"/>`;
  const fields=Object.freeze({add:'fileAdd',remove:'fileRemove',body:'bodyText'});
  const session=async()=>{
   live();const ctx=await ctl.io(key,b,true,live);live();
   const read=async(name,xml)=>{live();const res=await ctx.read(name,xml,live);live();return res;};
   return {...ctx,read,checkCurrent:live,checkPreview:live};
  };
  async function journal(fn){
   return ctl.withJournalQueue(b.hash,async()=>{
    live();const all=await ctl.h.readJournal(b);live();const entry=all[slot];
    if(series&&Object.values(all).some(r=>r?.state==='pending'&&r.item===id&&['occChange','occCancel'].includes(r.orgOp)))throw Error('Pending');
    const next=fn(entry,all);
    if(next===undefined)return entry;
    if(next===null)delete all[slot];else{requireOk(Object.keys(all).length<4096||entry);all[slot]=next;}
    live();await ctl.h.saveJournal(b,all);delete b.js;live();return next;
   });
  }
  const pending=()=>journal(()=>undefined);
  const release=entry=>journal(saved=>{requireOk(same(entry,saved));return null;});
  async function send(action,ctx,stamp,name,body,validate,verify,step=null){
   live();requireOk(!action.attempted);
   const mode=series?{feature:'series',operation:kind}:{personalOp:fields[kind]};
   const entry={state:'pending',at:Date.now(),item:id,...mode,...stamp};
   if(step)await step.swap(step.previous,entry);
   else await journal(saved=>{requireOk(saved===undefined);return entry;});
   try{
    live();validate();action.attempted=true;
    // С момента вызова транспорта при любом исходе разрешена только сверка чтением.
    const result=await ctx.call(name,body);live();
    const verified=await verify(result,entry);live();
    if(step)return verified;
    requireOk(verified);await release(entry);return {status:'verified'};
   }catch{
    if(!action.attempted){if(step)await step.swap(entry,step.previous);else await release(entry);}
    return {status:action.attempted?'uncertain':'blocked'};
   }
  }
  async function inspect(expected,full=false){
   const ctx=await session();let writableRights=true;
   const folderOf=async owner=>{
    const xml=await ctx.read('GetFolder',W.personalModifyFolderRequest(owner));
    const fid=W.personalContentFolder(ctx.parser,xml);
    try{W.personalModifyFolder(ctx.parser,xml);}catch{writableRights=false;}
    return fid;
   };
   const folder=await folderOf('');requireOk(folder===await folderOf(b.email));
   const xml=await ctx.read('GetItem',W.personalContentRequest(id));
   const d=W.personalContentRead(ctx.parser,xml);
   try{W.personalDescriptionRead(ctx.parser,xml);}catch{writableRights=false;}
   if(full)requireOk(writableRights);
   requireOk(d.id===id&&d.folder===folder&&d.organizer===b.email&&(!expected||d.ck===expected)&&ref(d.ck));
   const proof={personal:true,complete:true,itemId:id,mailboxKey:key,changeKey:d.ck};
   async function fetchList(){
    const cids=new Map(),snap=PersonalFileResponse.parse(ctx.parser,await ctx.read('GetItem',PersonalFileQuery(id)),proof,cids);
    requireOk(snap&&snap.attachments.every(f=>filename(f.name)));
    return {snap,cids};
   }
   const {snap,cids}=await fetchList(),rows=snap.attachments;
   const nativeQuery=wrap(`<m:GetItem><m:ItemShape><t:BaseShape>IdOnly</t:BaseShape><t:AdditionalProperties>${nativeFields}</t:AdditionalProperties></m:ItemShape><m:ItemIds>${idTag}</m:ItemIds></m:GetItem>`);
   const [msg,...rest]=Ews.messages(ctx.parser,'GetItem',await ctx.read('GetItem',nativeQuery));
   const items=one(msg,m,'Items'),item=one(items,t,'CalendarItem'),k=one(item,t,'ItemId');
   requireOk(!rest.length&&items.children.length===1&&k.getAttribute('Id')===id&&k.getAttribute('ChangeKey')===d.ck&&scalar(k)==='');
   const props=originalProperties(item);
   let native=null;
   try{native=originalBody(props,d,cids,hash);}catch{if(full)throw Error('UnsupportedBody');}
   const writable=writableRights&&!!native&&rows.every(f=>f.kind==='file')&&rows.reduce((s,f)=>s+f.size,0)<=limit;
   if(full){
    requireOk(writable);
    if(native.format==='Text'){
     const best=W.personalDescriptionRead(ctx.parser,await ctx.read('GetItem',W.personalDescriptionRequest(id)));
     requireOk(same(best,d));
    }
   }
   // Если список содержит CID, привязка каждой части проверяется в обоих
   // ответах, в том числе у соседей обычного выбранного файла.
   const richFile=async row=>{
    const other=await fetchList();requireOk(same(other.snap,snap)&&same([...other.cids],[...cids]));
    const detail={id,attachments:{listed:rows}};
    const xml=await ctx.read('GetAttachment',W.attachmentRequest(detail,row.id));
    const data=W.parseAttachment(ctx.parser,xml,detail,row.id);
    const [reply]=Ews.messages(ctx.parser,'GetAttachment',xml);
    const file=one(one(reply,m,'Attachments'),t,'FileAttachment'),aid=one(file,t,'AttachmentId');
    requireOk(scalar(aid)===''&&aid.getAttribute('RootItemId')===id&&aid.getAttribute('RootItemChangeKey')===d.ck&&
     scalar(one(file,t,'IsInline'))===String(row.inline)&&scalar(one(file,t,'Name'))===row.name&&
     scalar(one(file,t,'Size'))===String(row.size)&&scalar(one(file,t,'ContentType'))===row.type&&data.type===row.type);
    const links=Ews.kids(file,t,'ContentId');
    requireOk(row.inline?links.length===1&&scalar(links[0])===cids.get(row.id):!links.length);
    return data;
   };
   const parts=new Map();
   if(writable)for(const row of rows)if(row.inline)parts.set(row.id,hash((await richFile(row)).base64));
   const sign=hash([listTag(b.email,folder,id,d.ck,rows),d,native?.proof,[...cids],[...parts]]);
   const get=async index=>{
    const row=rows[index];requireOk(row?.kind==='file'&&!row.inline);
    const data=cids.size?await richFile(row):await PersonalFileRead(snap,row.id,b.gen??0,()=>{live();return {...proof,canRead:true,generation:b.gen??0};},
     q=>ctx.read('GetItem',q),q=>ctx.read('GetAttachment',q),ctx.parser,fresh=>same(fresh,snap));
    live();requireOk(data&&data.size===row.size&&data.name===row.name);
    const pin=sign+':'+index,digest=hash(data.base64);
    if(pins.has(pin))requireOk(pins.get(pin)===digest);
    if(op==='contentRead'){requireOk(pins.has(pin)||pins.size<1024);pins.set(pin,digest);}
    return data;
   };
   const result={ctx,d,snap,rows,sign,get,writable,native,cids};
   if(full){
    const files=[];
    for(const [i,row] of rows.entries()){
     const entry=[row.id,row.name,row.size,row.type];
     if(row.inline)files.push([...entry,parts.get(row.id),cids.get(row.id)]);
     else files.push([...entry,hash((await get(i)).base64)]);
    }
    const {ck,description,...identity}=d;
    result.image={identity,description,files,...(native.proof?{native:native.proof}:{})};
   }
   live();return result;
  }
  function matches(image,entry){
   const attempt={...image,files:image.files.map(row=>[...row])};
   if(entry.operation==='add'||entry.personalOp===fields.add){
    if(!attempt.files.length||attempt.files.slice(0,-1).some(f=>f[0]===attempt.files.at(-1)[0]))return false;
    attempt.files.at(-1)[0]=null;
   }
   return hash(attempt)===entry.target;
  }
  if(series)return seriesWork({ctl,session,op,key,id,revision,kind,value,b,live,hash,pending,send,release,journal});
  if(op==='contentReconcile'){
   const entry=await pending();if(!entry)return {status:'none'};
   requireOk(entry.state==='pending'&&entry.item===id&&Object.values(fields).includes(entry.personalOp));
   const info=await ctl.personalItemPending(key,id);live();
   requireOk(info.owner===b.email&&info.field===entry.personalOp&&same(await pending(),entry));
   let current;
   try{current=await inspect(null,true);}catch{
    // Неизвестный формат или неполный ответ не снимает уже записанный запрет повтора.
    live();return {owner:b.email,verified:false,state:'unknown'};
   }
   const state=current.d.ck===entry.ck?'unchanged':matches(current.image,entry)?'target-present':'changed';
   if(state==='target-present')await release(entry);
   return {owner:b.email,verified:false,state};
  }
  const selection=ctl.personalSelection(key,id),latest=await ctl.personalInspect(key,id,selection);
  live();selection.check();requireOk(latest.revision===revision&&/^[a-f0-9]{64}$/.test(revision));
  const stage=op==='contentStage',state=await inspect(selection.ck,stage),{d,rows,sign,image}=state;
  selection.check();requireOk(latest.description===d.description&&latest.subject===d.subject&&d.start===latest.start&&d.end===latest.end);
  if(op==='contentInspect')return {status:'ok',list:sign,description:d.description,editable:state.writable&&state.native.format==='Text',format:state.native?.format,formatted:state.writable&&!!state.native.replaceText,parts:state.writable?state.native.parts:null,gaps:state.writable?state.native.gaps:null,filesEditable:state.writable,files:rows.map(f=>({name:f.name,size:f.size,inline:f.inline,readable:f.kind==='file'&&!f.inline}))};
  requireOk(sign===list);
  if(op==='contentRead'){
   requireOk(Number.isSafeInteger(value)&&value>=0&&value<rows.length);const data=await state.get(value);
   selection.check();const again=await inspect(selection.ck);selection.check();requireOk(again.sign===sign);return {status:'file',data};
  }
  requireOk(stage&&state.writable&&!await pending());selection.check();
  const target={...image,files:image.files.map(row=>[...row])};
  let name,fragment,summary;
  if(kind==='add'){
   const f=validateInput(value),norm=s=>s.normalize('NFKC').toLowerCase();
   requireOk(rows.length<20&&!rows.some(r=>norm(r.name)===norm(f.name))&&rows.reduce((s,r)=>s+r.size,f.size)<=limit);
   target.files.push([null,f.name,f.size,f.type,hash(f.base64)]);
   name='CreateAttachment';fragment=`<m:CreateAttachment><m:ParentItemId Id="${esc(id)}" ChangeKey="${esc(d.ck)}"/><m:Attachments><t:FileAttachment><t:Name>${esc(f.name)}</t:Name><t:ContentType>${esc(f.type)}</t:ContentType><t:IsInline>false</t:IsInline><t:Content>${f.base64}</t:Content></t:FileAttachment></m:Attachments></m:CreateAttachment>`;
   summary=`Добавить файл: ${f.name} (${f.size} Б)`;
  }else if(kind==='remove'){
   requireOk(typeof value==='string'&&/^(?:0|[1-9]\d?)$/.test(value)&&Number(value)<rows.length);
   const index=Number(value),f=rows[index];requireOk(!f.inline&&f.kind==='file');target.files.splice(index,1);
   name='DeleteAttachment';fragment=`<m:DeleteAttachment><m:AttachmentIds><t:AttachmentId Id="${esc(f.id)}"/></m:AttachmentIds></m:DeleteAttachment>`;
   summary=`Удалить файл №${index+1}: ${f.name} (${f.size} Б)`;
  }else{
   const native=state.native;let parts=null;
   if(kind==='bodyParts'){
    requireOk(native.parts?.length>1&&typeof value==='string'&&value.length<=100000);
    parts=JSON.parse(value);requireOk(Array.isArray(parts)&&parts.length===native.parts.length&&parts.every(v=>text(v,16000)));
    value=native.join(parts);kind='body';
   }
   requireOk(kind==='body'&&text(value,16000)&&value!==d.description&&!/\bcid:|[\u2028\u2029]/i.test(value));target.description=value;
   const bodyType=native.format;let body=value,patch,changed='';
   if(bodyType!=='Text'){
    requireOk(native.replaceText&&['HTML','RTF'].includes(bodyType));
    const next=native.replaceText(value,parts);
    body=next.body;changed=`\nИзменяемые фрагменты: ${next.changed.join(', ')}.`;
    target.native={format:bodyType,digest:hash(next.base64)};
    const replay=bodyType==='RTF'?rtfEditor(unpackRTF(binary(next.base64)),value):inspectHTML(binary(next.base64),value,state.cids);
    requireOk(replay&&same(replay.parts,next.values)&&same(replay.gaps,native.gaps));
    if(bodyType==='RTF'){
     const field=binaryField('0x1009');
     patch=`${field}<t:CalendarItem><t:ExtendedProperty>${field}<t:Value>${next.base64}</t:Value></t:ExtendedProperty></t:CalendarItem>`;
    }
   }
   if(!patch)patch=`<t:FieldURI FieldURI="item:Body"/><t:CalendarItem><t:Body BodyType="${bodyType}">${esc(body)}</t:Body></t:CalendarItem>`;
   name='UpdateItem';fragment=`<m:UpdateItem ConflictResolution="NeverOverwrite" SendMeetingInvitationsOrCancellations="SendToNone"><m:ItemChanges><t:ItemChange><t:ItemId Id="${esc(id)}" ChangeKey="${esc(d.ck)}"/><t:Updates><t:SetItemField>${patch}</t:SetItemField></t:Updates></t:ItemChange></m:ItemChanges></m:UpdateItem>`;
   summary=`Изменить описание (${bodyType})${changed}\nБыло: ${d.description||'—'}\nСтанет: ${value||'—'}`;
  }
  const stamp={ck:d.ck,target:hash(target)};
  const action={summary:`${b.email} · ${d.subject}\n${summary}\nБез рассылки. Сверим описание (${state.native.format}), остальные файлы и встроенные части.`,async commit(){
   selection.check();requireOk(!await pending());const fresh=await inspect(d.ck,true);
   selection.check();requireOk(fresh.sign===sign&&same(image,fresh.image));
   return send(action,fresh.ctx,stamp,name,wrap(fragment),selection.check,async xml=>{
    const ack=kind==='body'?{version:W.personalSubjectAck(fresh.ctx.parser,xml,id,d.ck)}:attachmentAck(fresh.ctx.parser,xml,name,id,d.ck);
    const after=await inspect(ack.version,true);
    return (!ack.created||after.rows.at(-1)?.id===ack.created)&&matches(after.image,{...stamp,operation:kind});
   });
  }};
  return action;
 }
 // Разделение — последовательность независимых подтверждений. Оригинал
 // укорачивается последним, после сверки новой серии и каждого исключения.
 const iso=s=>{
  requireOk(typeof s==='string'&&/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3}0{0,4})?Z$/.test(s));
  const t=new Date(s).toISOString();requireOk(t.slice(0,19)===s.slice(0,19));return t;
 };
 function slotsOf(rule,master,through){
  let range=rule.range;
  requireOk(master.startTz&&master.startTz===master.endTz);
  if(range.kind==='none'){
   // Ограничено только развёртывание для сверки. В исходнике, хеше и
   // создаваемой серии сохраняется исходное правило NoEndRecurrence.
   const bounded={...rule,range:{kind:'count',start:range.start,count:999}};
   const span=Recurrence.expand(bounded,range.start,'9999-12-31');
   const after=span.findIndex(v=>v.date>(through||range.start));
   requireOk(after>0&&after+4<=span.length);
   range={kind:'count',start:range.start,count:after+4};rule={...rule,range};
  }
  requireOk(['count','date'].includes(range.kind));
  const dates=Recurrence.expand(rule,range.start,range.end||'9999-12-31');
  requireOk(dates.length&&dates.length<=999&&(range.kind!=='count'||dates.length===range.count));
  const slots=Recurrence.seriesSlots(rule,master,range.start,dates.at(-1).date);
  requireOk(slots.length===dates.length&&slots.every(v=>!v.ambiguous));
  const last=Recurrence.utcToWall(iso(master.end),master.endTz);
  // Не копируем события со сменой суток/неоднозначным окончанием.
  requireOk(slots[0].start===iso(master.start)&&slots[0].end===iso(master.end)&&last.date===slots[0].date);
  for(const s of slots){
   const e=Recurrence.localToUtc(s.date,last.time,master.endTz);
   requireOk(!e.ambiguous&&e.iso===s.end);
  }
  return slots;
 }
 function partition(record,date){
  const {master,base,changes,slots}=record;
  const cut=slots.findIndex(s=>s.date===date);requireOk(cut>0);
  const pieces=[slots.slice(0,cut),slots.slice(cut)].map((group,i)=>{
   const first=group[0],open=i===1&&base.rule.range.kind==='none';
   const windowRule={...base.rule,range:{kind:'count',start:first.date,count:group.length}};
   const rule=open?{...base.rule,range:{kind:'none',start:first.date}}:windowRule;
   const future={...master,start:first.start,end:first.end};
   const checked=slotsOf(windowRule,future);
   requireOk(same(checked.map(v=>[v.date,v.start,v.end]),group.map(v=>[v.date,v.start,v.end])));
   const relevant=changes.filter(c=>group.some(s=>s.start===c.original));
   requireOk(relevant.filter(c=>!c.start).length<group.length);
   return {base:{...base,start:first.start,end:first.end,rule},changes:relevant,slots:group};
  });
  requireOk(pieces[0].changes.length+pieces[1].changes.length===changes.length);
  return pieces;
 }
 // В обычном режиме допускаются только обычные файлы. При раздельной
 // отправке привязка всех встроенных изображений проверяется по ContentId.
 async function seriesFiles(ctx,d,box,has,inlineMap=null,idsOut=null){
  const {one,kids,t,m}=Ews,W=MeetingWire;
  requireOk(box.length<=1);
  const nodes=box.length?Array.from(box[0].children):[];
  requireOk(nodes.length<=20&&(!box.length||!box[0].hasAttributeNS('http://www.w3.org/2001/XMLSchema-instance','nil')));
  if(!nodes.length){requireOk(has==='false'&&(!box.length||!scalar(box[0]).trim()));return [];}
  const listed=[],names=new Set(),ids=new Set(),used=new Set();let total=0;
  for(const node of nodes){
   const flag=scalar(one(node,t,'IsInline')),inline=flag==='true';
   requireOk(node.namespaceURI===t&&node.localName==='FileAttachment'&&node.children.length===(inline?6:5)&&
    !node.hasAttributeNS('http://www.w3.org/2001/XMLSchema-instance','nil')&&(inline?!!inlineMap:flag==='false'));
   const field=one(node,t,'AttachmentId'),id=field.getAttribute('Id'),name=scalar(one(node,t,'Name'));
   const type=scalar(one(node,t,'ContentType')),raw=scalar(one(node,t,'Size')),norm=name.normalize('NFKC').toLowerCase();
   requireOk(!scalar(field)&&ref(id)&&!ids.has(id)&&filename(name)&&!names.has(norm)&&/^[\w.+-]+\/[\w.+-]+$/.test(type)&&
    type.length<=100&&/^(0|[1-9]\d{0,7})$/.test(raw)&&(total+=Number(raw))<=limit);
   if(inline){
    const cid=scalar(one(node,t,'ContentId'));
    requireOk(/^image\/(?:png|jpeg|gif|webp)$/i.test(type)&&/^[a-z0-9._+@-]{1,255}$/i.test(cid)&&!used.has(cid.toLowerCase()));
    inlineMap.set(id,cid);used.add(cid.toLowerCase());
   }
   names.add(norm);ids.add(id);listed.push({kind:'file',id,name,type,size:Number(raw),inline});
  }
  requireOk(has===String(listed.some(v=>!v.inline)));
  // Не умножать лимит одного файла на число исключений одного снимка.
  ctx.copiedBytes=(ctx.copiedBytes||0)+total;requireOk(ctx.copiedBytes<=limit*2);
  const item={id:d.id,attachments:{listed}},result=[];
  for(const row of listed){
   const xml=await ctx.read('GetAttachment',W.attachmentRequest(item,row.id));
   const data=W.parseAttachment(ctx.parser,xml,item,row.id);
   const file=one(one(Ews.messages(ctx.parser,'GetAttachment',xml)[0],m,'Attachments'),t,'FileAttachment');
   const aid=one(file,t,'AttachmentId'),cid=inlineMap?.get(row.id),links=kids(file,t,'ContentId');
   requireOk(aid.getAttribute('RootItemId')===d.id&&aid.getAttribute('RootItemChangeKey')===d.ck&&
    scalar(one(file,t,'IsInline'))===String(row.inline)&&!kids(file,t,'ContentLocation').length&&
    (row.inline?links.length===1&&scalar(links[0])===cid:!links.length)&&
    scalar(one(file,t,'Name'))===row.name&&scalar(one(file,t,'ContentType'))===row.type&&scalar(one(file,t,'Size'))===String(row.size)&&
    data.name===row.name&&data.type===row.type&&data.size===row.size);
   idsOut?.push(row.id);
   result.push({name:row.name,contentType:row.type,base64:data.base64,...(row.inline?{cid}:{})});
  }
  return result;
 }
 async function copyProperties(ctx,d,separate=false,idsOut=null){
  const {wrap,esc,one,t,m,shape,kids}=Ews;
  const fields=['item:ParentFolderId','item:EffectiveRights','item:Body','item:HasAttachments','item:Attachments',
   'calendar:LegacyFreeBusyStatus','item:Sensitivity','item:ReminderIsSet','item:ReminderMinutesBeforeStart','item:Categories'];
  const query=wrap(`<m:GetItem><m:ItemShape><t:BaseShape>IdOnly</t:BaseShape><t:BodyType>${separate?'Text':'Best'}</t:BodyType><t:AdditionalProperties>${shape(fields)}${separate?nativeFields:tag}</t:AdditionalProperties></m:ItemShape><m:ItemIds><t:ItemId Id="${esc(d.id)}"/></m:ItemIds></m:GetItem>`);
  const [message,...rest]=Ews.messages(ctx.parser,'GetItem',await ctx.read('GetItem',query));
  const items=one(message,m,'Items'),item=one(items,t,'CalendarItem'),field=n=>one(item,t,n);
  const key=field('ItemId'),folder=field('ParentFolderId'),rights=field('EffectiveRights');
  requireOk(!rest.length&&items.children.length===1&&key.getAttribute('Id')===d.id&&key.getAttribute('ChangeKey')===d.ck&&
   folder.getAttribute('Id')===d.folder&&scalar(key)===''&&scalar(folder)===''&&
   scalar(one(rights,t,'Read'))==='true'&&scalar(one(rights,t,'Modify'))==='true');
  const native=originalProperties(item,true),code=native.get('0x1016');
  requireOk(code==='1'?native.size===1:separate&&native.size===2&&(code==='3'||code==='2'));
  const body=field('Body'),note=scalar(body),attachments=kids(item,t,'Attachments');
  requireOk(body.getAttribute('BodyType')==='Text'&&body.getAttribute('IsTruncated')==='false'&&note.trim()===note&&text(note,16000)&&!/\bcid:/i.test(note));
  const categories=Array.from(field('Categories').children,v=>{requireOk(v.namespaceURI===t&&v.localName==='String');return scalar(v);});
  const busy=scalar(field('LegacyFreeBusyStatus')),sensitivity=scalar(field('Sensitivity')),alarm=scalar(field('ReminderIsSet'));
  requireOk(['true','false'].includes(alarm)&&categories.length<=20&&['Free','Tentative','Busy','OOF'].includes(busy)&&['Normal','Personal','Private','Confidential'].includes(sensitivity));
  const minutes=kids(item,t,'ReminderMinutesBeforeStart');requireOk(minutes.length<=1);
  if(minutes.length)requireOk(/^(0|[1-9]\d{0,4})$/.test(scalar(minutes[0])));
  requireOk(!field('Categories').hasAttributeNS('http://www.w3.org/2001/XMLSchema-instance','nil'));
  const props={body:note,busy,sensitivity,categories};
  const links=separate?new Map():null;
  const copied=await seriesFiles(ctx,d,attachments,scalar(field('HasAttachments')),links,idsOut);
  if(code==='3'||code==='2'){
   const html=code==='3',bytes=binary(native.get(html?'0x1013':'0x1009'));
   ctx.copiedBytes=(ctx.copiedBytes||0)+bytes.length;requireOk(ctx.copiedBytes<=limit*2);
   // Only fully parsed text, style and CID structures may leave this item.
   if(html)requireOk(inspectHTML(bytes,note,links));
   else requireOk(!links.size&&rtfEditor(unpackRTF(bytes),note));
   props.rich={type:html?'HTML':'RTF',base64:to64(bytes)};
  }else requireOk(!links?.size);
  if(copied.length)props.attachments=copied;
  if(alarm==='true'){requireOk(minutes.length===1);props.reminder=Number(scalar(minutes[0]));requireOk(props.reminder<=20160);}
  return props;
 }
 async function readSplit(ctl,s,cutDate,separate=false){
  const {ctx,d,master,roster}=s,W=MeetingWire,{one,t,m}=Ews;
  requireOk(ctl.permissions(d).change&&master.exceptionLists?.modified&&master.exceptionLists?.deleted);
  const raw=await ctx.read('GetItem',W.seriesRequest(d.id));
  requireOk(same(W.series(ctx.parser,raw),master));
  const items=one(Ews.messages(ctx.parser,'GetItem',raw)[0],m,'Items'),item=one(items,t,'CalendarItem');
  const ex=RecurrenceExceptions.read(item);
  requireOk(items.children.length===1&&ex.modified&&ex.deleted&&ex.modified.length===master.exceptions.modified&&ex.deleted.length===master.exceptions.deleted);
  const latest=[master.recurrence.range.start,cutDate,...ex.modified.flatMap(e=>[e.originalStart,e.start]),...ex.deleted.map(e=>e.start)]
   .filter(Boolean).map(v=>v.length===10?v:Recurrence.utcToWall(v,master.startTz).date).sort().at(-1);
  const slots=slotsOf(master.recurrence,master,latest),props=await copyProperties(ctx,d,separate);
  const base={subject:d.subject,location:d.location,start:iso(d.start),end:iso(d.end),zone:master.startTz,rule:master.recurrence,roster,props};
  const proofs=new Map(),knownItems=new Set([d.id]),changes=[],moved=one(item,t,'ModifiedOccurrences').children;
  for(const [i,row] of ex.modified.entries()){
   const original=iso(row.originalStart),start=iso(row.start),end=iso(scalar(one(moved[i],t,'End')));
   const hit=slots.find(h=>h.start===original);requireOk(hit&&end>start);
   const occ=await ctl.occurrenceView(ctx,master,hit),detail=await ctl.orgDetail(ctx,occ.id);
   requireOk(!knownItems.has(occ.id)&&ref(occ.id)&&ref(occ.ck));knownItems.add(occ.id);
   const refs=Ews.kids(moved[i],t,'ItemId');
   requireOk(!refs.length||refs.length===1&&refs[0].getAttribute('Id')===occ.id&&(!refs[0].hasAttribute('ChangeKey')||refs[0].getAttribute('ChangeKey')===occ.ck));
   requireOk(detail.recurring===true&&occ.itemType==='Exception'&&!occ.allDay&&occ.isMeeting&&!occ.cancelled&&occ.start===start&&occ.end===end&&
    detail.id===occ.id&&detail.type==='Exception'&&detail.ck===occ.ck&&detail.uid===d.uid&&detail.folder===d.folder&&
    detail.mine==='Organizer'&&detail.org===d.org&&detail.meeting&&detail.sent&&!detail.allDay&&!detail.cancelled&&
    detail.start===start&&detail.end===end&&detail.subject===occ.subject&&ctl.permissions(detail).change&&
    same(occ.guests,detail.att.map(v=>v.email).sort())&&
    same(occ.resources,detail.att.filter(v=>v.role==='Resource').map(v=>v.email).sort()));
   if(separate){
    requireOk(detail.subject.trim()&&text(detail.subject,255)&&text(detail.location,255)&&!/[\n\t]/.test(detail.subject+detail.location));
    const seats=RosterWire.snapshot(d.org,detail.att),individual=await copyProperties(ctx,detail,true);
    changes.push({original,start,end,subject:detail.subject,location:detail.location,seats,props:individual});
    continue;
   }
   requireOk(same(occ.guests,master.guests)&&same(occ.resources,master.resources));
   const ids=[],extra=await copyProperties(ctx,detail,true,ids),change={original,start,end};
   const {rich,attachments=[],...ordinary}=extra,{attachments:commonFiles=[],...baseProps}=props;
   requireOk(!attachments.some(f=>f.cid)&&same({...ordinary,body:props.body},baseProps));
   proofs.set(original,{id:detail.id,ck:detail.ck,mark:detail.mark,ids});
   if(detail.subject!==d.subject){requireOk(text(detail.subject,255)&&!!detail.subject.trim()&&!/[\n\t]/.test(detail.subject));change.subject=detail.subject;}
   if(detail.location!==d.location){requireOk(text(detail.location,255)&&!/[\n\t]/.test(detail.location));change.location=detail.location;}
   if(extra.body!==props.body||rich)change.body=extra.body;
   if(rich)change.rich=rich;
   if(!same(attachments,commonFiles))change.files=attachments;
   if(!same(ctl.roster(detail),roster)){
    const roles=RosterWire.snapshot(d.org,detail.att),delta=RosterWire.plan(d.org,d.att,roles,true,true);
    // Никто не должен получить приглашение на чужой экземпляр, даже временно.
    requireOk(!delta.added.length&&!delta.removed.length&&delta.moved.length>0&&same(occ.guests,detail.att.map(v=>v.email).sort()));
    change.roles=roles;
   }
   changes.push(change);
  }
  for(const row of ex.deleted)changes.push({original:iso(row.start)});
  changes.sort((a,b)=>a.original.localeCompare(b.original));
  requireOk(changes.every((c,i)=>slots.some(s=>s.start===c.original)&&(!i||changes[i-1].original!==c.original)));
  const actual=slots.map(s=>changes.find(v=>v.original===s.start)||s).filter(v=>v.start).sort((a,b)=>a.start.localeCompare(b.start));
  requireOk(actual.length&&actual.every((v,i)=>!i||actual[i-1].end<=v.start));
  return {...s,base,changes,slots,proofs};
 }
 // Separate invitations contain exactly one verified body, audience and file set.
 // Do not turn an exception into a temporary occurrence of a wider invitation.
 function isolatedInvitation(folder,owner,data,marker){
  const {esc,wrap}=Ews,{props,seats,subject,location,start,end,zone,rule}=data;
  const {rich,attachments=[],...fields}=props;
  const files=attachments.map(({name,contentType,base64})=>({name,contentType,base64}));
  const v=MeetingWire.draft({subject,location,start,end,timeZone:zone,...fields,...seats,attachments:files},owner);
  requireOk(/^[a-f0-9]{64}$/.test(marker)&&v.body===props.body&&v.subject===subject&&v.location===location&&
   same(v.categories||[],props.categories)&&same(v.attachments||[],files)&&same(RosterWire.snapshot(owner,RosterWire.members(seats)),seats));
  const element=(key,value)=>`<t:${key}>${esc(value)}</t:${key}>`;
  const extended=(field,value)=>`<t:ExtendedProperty>${field}${element('Value',value)}</t:ExtendedProperty>`;
  const html=rich?.type==='HTML',rtf=rich?.type==='RTF';
  requireOk(!rich||html||rtf);
  const note=html?new (win().TextDecoder)('utf-8',{fatal:true,ignoreBOM:true}).decode(binary(rich.base64)):v.body;
  const body=rtf?'':`<t:Body BodyType="${html?'HTML':'Text'}">${esc(note)}</t:Body>`;
  const links=attachments.map(f=>{
   const link=f.cid?element('ContentId',f.cid)+element('IsInline','true'):'';
   requireOk(!link||html);
   return `<t:FileAttachment>${element('Name',f.name)}${element('ContentType',f.contentType)}${link}${element('Content',f.base64)}</t:FileAttachment>`;
  });
  const filesXML=links.length?`<t:Attachments>${links.join('')}</t:Attachments>`:'';
  const cats=v.categories?`<t:Categories>${v.categories.map(c=>element('String',c)).join('')}</t:Categories>`:'';
  const alarm=element('ReminderIsSet',v.reminder!==undefined)+(v.reminder===undefined?'':element('ReminderMinutesBeforeStart',v.reminder));
  const stamp=extended('<t:ExtendedFieldURI PropertySetId="93563771-67ae-4a2d-b1ef-9930fa28c864" PropertyName="EwsTbMeetingSubmission" PropertyType="String"/>',marker);
  const roles=(tag,list)=>list?.length?`<t:${tag}>${list.map(email=>`<t:Attendee><t:Mailbox>${element('EmailAddress',email)}</t:Mailbox></t:Attendee>`).join('')}</t:${tag}>`:'';
  const people=roles('RequiredAttendees',v.required)+roles('OptionalAttendees',v.optional)+roles('Resources',v.resources);
  const payload=element('Subject',subject)+element('Sensitivity',v.sensitivity)+body+filesXML+cats+alarm+stamp+
   (rtf?extended(binaryField('0x1009'),rich.base64):'')+element('Start',start)+element('End',end)+
   element('IsAllDayEvent',false)+element('LegacyFreeBusyStatus',v.busy)+element('Location',location)+people+
   (rule?Recurrence.build(rule):'')+`<t:StartTimeZone Id="${esc(zone)}"/><t:EndTimeZone Id="${esc(zone)}"/>`;
  return wrap(`<m:CreateItem SendMeetingInvitations="SendToAllAndSaveCopy"><m:SavedItemFolderId><t:FolderId Id="${esc(folder)}"/></m:SavedItemFolderId><m:Items><t:CalendarItem>${payload}</t:CalendarItem></m:Items></m:CreateItem>`);
 }
 function isolatedPlan(a,date,subject,location){
  const [past,future]=partition(a,date),{slots,changes,base}=future;
  const seats=RosterWire.snapshot(a.d.org,a.d.att),zone=base.zone,steps=[],omitted=[],batch=[];
  const actual=new Map(changes.map(c=>[c.original,c]));
  function flush(unbounded){
   if(!batch.length)return;
   const first=batch[0],{start,end}=first;
   const bounds={kind:'count',start:first.date,count:batch.length};
   const sample={...base.rule,range:bounds};
   const check=slotsOf(sample,{...a.master,start,end});
   requireOk(same(check.map(x=>[x.start,x.end]),batch.map(x=>[x.start,x.end])));
   const rule=unbounded?{...base.rule,range:{kind:'none',start:first.date}}:batch.length===1?null:sample;
   steps.push({source:start,exception:false,data:{subject,location,start,end,zone,rule,seats,props:base.props}});
   batch.length=0;
  }
  for(const slot of slots){
   const change=actual.get(slot.start);
   if(!change){batch.push(slot);continue;}
   flush(false);
   if(!change.start){omitted.push(change.original);continue;}
   // An identical old subject does not authorize sharing a new one with a different group.
   const v={subject:change.subject,location:change.location,
    start:change.start,end:change.end,zone,rule:null,seats:change.seats,props:change.props};
   steps.push({source:slot.start,exception:true,data:v});
  }
  flush(base.rule.range.kind==='none');
  requireOk(steps.length&&steps.length<=101);
  // The first verified common range holds the approved title and location.
  // Do not persist these, file data, descriptions or email addresses locally.
  const common=steps.findIndex(s=>!s.exception);
  if(common>0)steps.unshift(...steps.splice(common,1));
  if(common<0)requireOk(subject===a.d.subject&&location===a.d.location);
  let bytes=0;
  for(const {data:{props}} of steps){
   for(const f of [...(props.attachments||[]),...(props.rich?[props.rich]:[])]){
    bytes+=f.base64.length/4*3-(f.base64.endsWith('==')?2:f.base64.endsWith('=')?1:0);
    requireOk(bytes<=limit*2);
   }
  }
  return {past,steps,omitted,common:common>=0};
 }
 function describeIsolated(step,n,total){
  const {subject,location,start,end,zone,rule,seats,props}=step.data;
  const scope=rule?`Диапазон с ${rule.range.start}, ${rule.range.kind==='none'?'без окончания':'дат: '+rule.range.count}`:
   step.exception?`Отдельная встреча вместо ${step.source}`:'Отдельная дата';
  const lines=[`${n} из ${total}. ${scope} (${zone})`,`${start} — ${end} UTC`,`${subject} · ${location||'без места'}`,
   `Описание (${props.rich?.type||'Text'}): ${props.body||'—'}`];
  for(const f of props.attachments||[])lines.push(`${f.cid?'Встроено':'Файл'}: ${f.name} (${f.contentType})`);
  if(!props.attachments)lines.push('Без файлов');
  lines.push('Приглашение только этим адресатам:');
  for(const {role,email} of RosterWire.members(seats))lines.push(({Required:'Обязательный',Optional:'Необязательный',Resource:'Ресурс'})[role]+': '+email);
  return lines.join('\n');
 }
 function describeChange(v){
  if(!v.start)return `Пропуск: ${v.original}`;
  const fields=[`Исключение: ${v.original} → ${v.start} — ${v.end}`];
  if(v.subject!==undefined)fields.push(`Тема: ${v.subject}`);
  if(v.location!==undefined)fields.push(`Место: ${v.location||'очистить'}`);
  if(v.body!==undefined)fields.push(`Описание экземпляра${v.rich?' ('+v.rich.type+')':''}: ${v.body||'очистить'}`);
  if(v.files)fields.push(v.files.length?'Свои файлы: '+v.files.map(f=>`${f.name} (${f.contentType})`).join(', '):'Свои файлы: без вложений');
  if(v.roles)for(const {role,email} of RosterWire.members(v.roles)){
   fields.push((role==='Required'?'Обязательный: ':role==='Optional'?'Необязательный: ':'Ресурс: ')+email);
  }
  return fields.join('\n');
 }
 function copyOccurrence(master,index,change){
  const {esc,wrap}=Ews;
  const set=(uri,tag,value)=>`<t:SetItemField><t:FieldURI FieldURI="${uri}"/><t:CalendarItem><t:${tag}>${esc(value)}</t:${tag}></t:CalendarItem></t:SetItemField>`;
  const a=set('calendar:Start','Start',change.start),b=set('calendar:End','End',change.end);
  let fields=change.start>=master.slots[index-1].end?b+a:a+b;
  // Обновление идёт по индексу исходной даты, а не времени переноса.
  if(change.subject!==undefined)fields+=set('item:Subject','Subject',change.subject);
  if(change.location!==undefined)fields+=change.location?set('calendar:Location','Location',change.location):
   '<t:DeleteItemField><t:FieldURI FieldURI="calendar:Location"/></t:DeleteItemField>';
  if(change.rich?.type==='RTF'){
   const field=binaryField('0x1009');
   fields+=`<t:SetItemField>${field}<t:CalendarItem><t:ExtendedProperty>${field}<t:Value>${change.rich.base64}</t:Value></t:ExtendedProperty></t:CalendarItem></t:SetItemField>`;
  }else if(change.body!==undefined){
   const html=change.rich?.type==='HTML',note=html?new (win().TextDecoder)('utf-8',{fatal:true,ignoreBOM:true}).decode(binary(change.rich.base64)):change.body;
   fields+=`<t:SetItemField><t:FieldURI FieldURI="item:Body"/><t:CalendarItem><t:Body BodyType="${html?'HTML':'Text'}">${esc(note)}</t:Body></t:CalendarItem></t:SetItemField>`;
  }
  if(change.roles){
   const p=RosterWire.plan(master.d.org,master.d.att,change.roles,true,true);
   requireOk(!p.added.length&&!p.removed.length&&p.moved.length);fields+=RosterWire.patches(p);
  }
  return wrap(`<m:UpdateItem ConflictResolution="NeverOverwrite" SendMeetingInvitationsOrCancellations="${change.files?'SendToNone':'SendToAllAndSaveCopy'}"><m:ItemChanges><t:ItemChange>${MeetingWire.occurrenceId(master.d.id,master.d.ck,index)}<t:Updates>${fields}</t:Updates></t:ItemChange></m:ItemChanges></m:UpdateItem>`);
 }
 function rangeUpdate(id,ck,rule){
  const {wrap,esc}=Ews;
  return wrap(`<m:UpdateItem ConflictResolution="NeverOverwrite" SendMeetingInvitationsOrCancellations="SendToAllAndSaveCopy"><m:ItemChanges><t:ItemChange><t:ItemId Id="${esc(id)}" ChangeKey="${esc(ck)}"/><t:Updates><t:SetItemField><t:FieldURI FieldURI="calendar:Recurrence"/><t:CalendarItem>${Recurrence.build(rule)}</t:CalendarItem></t:SetItemField></t:Updates></t:ItemChange></m:ItemChanges></m:UpdateItem>`);
 }
 async function seriesWork({ctl,session,op,key,id,revision,kind,value,b,live,hash,pending,send,release,journal}){
  const O=OrganizerWire;
  async function snapshot(checkStamp,allowCancelled=false,targetId=id){
   const ctx=await session(),folder=await ctl.owned(ctx),d=await ctl.orgDetail(ctx,targetId);
   requireOk(d.id===targetId&&ref(d.ck)&&d.folder===folder&&d.org===b.email&&d.mine==='Organizer'&&
    d.type==='RecurringMaster'&&d.recurring===true&&d.meeting===true&&d.sent===true&&!d.allDay&&
    d.complete&&d.att.length>0&&d.att.length<=100&&(!checkStamp||ctl.versionStamp(b,d)===checkStamp));
   const anchor=ctl.anchor(b,d),roster=ctl.roster(d);
   if(allowCancelled&&d.cancelled===true)return {ctx,d,anchor,roster};
   requireOk(d.cancelled===false);
   const {master}=await ctl.orgSeriesDetail(ctx,d,folder);
   requireOk(master.id===targetId&&master.ck===d.ck&&master.subject===d.subject&&master.location===d.location&&
    Date.parse(master.start)===Date.parse(d.start)&&Date.parse(master.end)===Date.parse(d.end)&&
    same(master.guests,d.att.map(a=>a.email).sort())&&same(master.resources,d.att.filter(a=>a.role==='Resource').map(a=>a.email).sort()));
   live();return {ctx,d,anchor,roster,master};
  }
  function identity(s,rule){
   const {d,anchor,roster,master}=s;
   return hash([anchor,roster,d.subject,d.location,d.start,d.end,rule,master.startTz,master.endTz,master.exceptionLists,master.exceptions]);
  }
  function matches(s,entry){
   if(entry.anchor!==s.anchor||entry.ck===s.d.ck||entry.audience!==hash(s.roster))return false;
   return entry.operation==='cancelAll'?s.d.cancelled===true&&entry.target===hash(['cancelAll',s.anchor,s.roster]):
    ['endBefore','remaining'].includes(entry.operation)&&s.d.cancelled===false&&s.master&&identity(s,s.master.recurrence)===entry.target;
  }
  const W=MeetingWire;
  const partHash=(base,changes)=>hash(['part-v1',base,changes]);
  const capture=s=>partHash(s.base,s.changes);
  const readPart=async(target,stamp,date)=>readSplit(ctl,await snapshot(stamp,false,target),date);
  const announce=roster=>roster.map(row=>row.replace(/^Required /,'Обязательный: ').replace(/^Optional /,'Необязательный: ').replace(/^Resource /,'Ресурс: ')).join('\n');
  const describe=(title,part)=>{
   const {base,slots,changes}=part;
   const lines=changes.map(describeChange);
   const until=base.rule.range.kind==='none'?`без окончания (${base.zone})`:
    `${slots.at(-1).date} (${base.zone}), дат: ${slots.length}, встреч: ${slots.length-changes.filter(c=>!c.start).length}`;
   const files=(base.props.attachments||[]).map((v,i)=>`Вложение №${i+1}: ${v.name} (${v.contentType})`);
   return [`${title}: ${base.subject} · ${base.location||'без места'}`,`${slots[0].date} — ${until}.`,...files,...lines].join('\n');
  };
  const peer=(r)=>({state:'pending',feature:'series',operation:'splitPeer',item:r.child,at:r.at,parent:id,marker:r.marker});
  async function swap(prev,next){
   return journal((saved,all)=>{
    requireOk(same(saved,prev));
    if(prev?.child){
     const k=ctl.guardKey(b,prev.child);requireOk(prev.child!==id&&same(all[k],peer(prev)));delete all[k];
     requireOk(!Object.values(all).some(r=>r?.state==='pending'&&r.item===prev.child));
    }
    if(next?.child){
     const k=ctl.guardKey(b,next.child);
     requireOk(next.child!==id&&!Object.hasOwn(all,k)&&Object.keys(all).length<4096&&
      !Object.values(all).some(r=>r?.state==='pending'&&r.item===next.child));
     all[k]=peer(next);
    }
    return next??null;
   });
  }
  async function findCreated(s,marker){
   requireOk(/^[a-f0-9]{64}$/.test(marker));
   const xml=await s.ctx.read('FindItem',W.find(s.d.folder,'marker',marker));
   const root=Ews.one(Ews.messages(s.ctx.parser,'FindItem',xml)[0],Ews.m,'RootFolder');
   const n=root.getAttribute('TotalItemsInView'),found=W.found(s.ctx.parser,xml,'CalendarItem');
   requireOk(n===(found?'1':'0')&&(!found||ref(found.id)&&ref(found.ck)&&found.id!==id));
   return found;
  }
  // Every intermediate list is derived from the two reviewed byte sequences.
  // Retain the common prefix, remove a suffix from the end, then append.
  // Neither attachment IDs nor contents are saved in the split journal.
  function fileRoute(master,change,number){
   const before=master.props.attachments||[],after=change.files;let kept=0;
   requireOk(Array.isArray(after)&&Number.isSafeInteger(number)&&number>=0);
   while(kept<before.length&&kept<after.length&&same(before[kept],after[kept]))kept++;
   const deletes=before.length-kept,n=deletes+after.length-kept;
   requireOk(n>0&&number<=n);
   const list=number<deletes?before.slice(0,before.length-number):after.slice(0,kept+number-deletes);
   const {files,...event}=change;
   return {event:same(list,before)?event:{...event,files:list},list,done:number===n,
    remove:number<deletes,add:number<deletes||number===n?null:after[list.length]};
  }
  const noticeFor=(r,v)=>hash(['linked-files-v1',r.marker,v.original]);
  function checkNotices(r,z){
   for(const c of z.changes)if(c.files&&c.original!==r.transfer?.original){
    requireOk(z.proofs.get(c.original)?.mark===noticeFor(r,c));
   }
  }
  function linkedFileNotice(z,hit,change,marker){
   const {wrap,esc}=Ews;
   const prop='<t:ExtendedFieldURI PropertySetId="93563771-67ae-4a2d-b1ef-9930fa28c864" PropertyName="EwsTbOrganizerChange" PropertyType="String"/>';
   const stamp=`<t:SetItemField>${prop}<t:CalendarItem><t:ExtendedProperty>${prop}<t:Value>${marker}</t:Value></t:ExtendedProperty></t:CalendarItem></t:SetItemField>`;
   const title=`<t:SetItemField><t:FieldURI FieldURI="item:Subject"/><t:CalendarItem><t:Subject>${esc(change.subject??z.d.subject)}</t:Subject></t:CalendarItem></t:SetItemField>`;
   return wrap(`<m:UpdateItem ConflictResolution="NeverOverwrite" SendMeetingInvitationsOrCancellations="SendToAllAndSaveCopy"><m:ItemChanges><t:ItemChange>${W.occurrenceId(z.d.id,z.d.ck,hit.index)}<t:Updates>${title}${stamp}</t:Updates></t:ItemChange></m:ItemChanges></m:UpdateItem>`);
  }
  async function fileStep(r,a,z,past,future){
   const v=future.changes[r.copied-1],hit=z.slots.find(s=>s.start===v.original),{number}=r.transfer;
   requireOk(capture(past)===r.past);
   const proof=z.proofs.get(v.original),route=fileRoute(z.base,v,number),{wrap,esc}=Ews;
   requireOk(proof&&hit&&proof.ck===z.d.ck&&proof.ids.length===route.list.length&&proof.mark!==noticeFor(r,v));
   const rec={...r,phase:route.done?'notice':'files',transfer:{...r.transfer,number:number+(route.done?0:1)}};
   let name,body,step,detail;
   if(route.done){
    name='UpdateItem';step='Уведомить о файлах экземпляра';
    detail='Список и содержимое сверены. Сообщить об изменении только участникам этого экземпляра:\n'+
     announce(v.roles?ctl.roster({att:RosterWire.members(v.roles)}):a.roster);
    body=linkedFileNotice(z,hit,v,noticeFor(r,v));
   }else if(route.remove){
    const aid=proof.ids.at(-1);requireOk(ref(aid));
    step='Удалить файл экземпляра';name='DeleteAttachment';
    detail=`Удалить только из этого экземпляра: ${route.list.at(-1).name}. Без рассылки.`;
    body=wrap(`<m:DeleteAttachment><m:AttachmentIds><t:AttachmentId Id="${esc(aid)}"/></m:AttachmentIds></m:DeleteAttachment>`);
   }else{
    const f=route.add;requireOk(f&&!f.cid);name='CreateAttachment';step='Добавить файл экземпляра';
    detail=`Добавить только в этот экземпляр: ${f.name} (${f.contentType}). Без рассылки.`;
    body=wrap(`<m:CreateAttachment><m:ParentItemId Id="${esc(proof.id)}" ChangeKey="${esc(proof.ck)}"/><m:Attachments><t:FileAttachment><t:Name>${esc(f.name)}</t:Name><t:ContentType>${esc(f.contentType)}</t:ContentType><t:IsInline>false</t:IsInline><t:Content>${f.base64}</t:Content></t:FileAttachment></m:Attachments></m:CreateAttachment>`);
   }
   const summary=[step,b.email,`Новая серия, №${hit.index} · ${z.d.subject}`,describeChange(v),detail,'Исходная серия пока остаётся целой.'].join('\n');
   const action={summary,async commit(){
    requireOk(same(await pending(),r));const fresh=await pair(r,revision);
    requireOk(same(fresh.z.proofs.get(v.original),proof));
    const ctx=fresh.z.ctx;
    return send(action,ctx,rec,name,body,live,async(xml,entry)=>{
     let ack;
     if(route.done){
      const p=W.occurrenceAck(ctx.parser,xml,{seriesId:z.d.id,recurrenceId:v.original});
      requireOk(p.slotStatus!=='different-slot'&&p.id===proof.id&&ref(p.ck)&&p.ck!==proof.ck);
      ack={version:p.ck};
     }else ack=attachmentAck(ctx.parser,xml,name,proof.id,proof.ck);
     return settle(entry,null,ack);
    },{swap,previous:r});
   }};
   return action;
  }
  async function pair(r,stamp){
   requireOk(r?.state==='pending'&&r.item===id&&r.feature==='series'&&r.operation==='split'&&
    ['create','ready','copy','files','notice','trim'].includes(r.phase)&&ref(r.ck)&&Number.isSafeInteger(r.copied)&&r.copied>=0);
   const a=await readPart(id,stamp,r.date),found=await findCreated(a,r.marker);
   requireOk(found&&a.anchor===r.anchor&&hash(a.roster)===r.audience&&(!r.child||r.child===found.id));
   // Новая серия ещё не содержит переносимых исключений. Раскрыть её
   // по последнему исходному слоту старой, а не только по её первым датам.
   const through=a.changes.map(v=>v.original).sort().at(-1);
   const z=await readPart(found.id,undefined,through);
   requireOk(z.d.folder===a.d.folder&&z.d.uid!==a.d.uid&&z.d.ck===found.ck&&same(z.roster,a.roster)&&
    (!r.child||r.childAnchor===z.anchor)&&(!r.child|| (['copy','files','notice'].includes(r.phase)?z.d.ck!==r.childCk:z.d.ck===r.childCk)));
   if(r.phase==='trim'){
    requireOk(!r.transfer&&a.d.ck!==r.ck&&capture(a)===r.past&&capture(z)===r.future);checkNotices(r,z);
    return {a,z};
   }
   requireOk(a.d.ck===r.ck&&capture(a)===r.source);
   const [past,future]=partition(a,r.date);
   const expected={...future.base,subject:z.d.subject,location:z.d.location};
   requireOk(same(z.base,expected)&&capture(past)===r.past&&partHash(expected,future.changes)===r.future&&r.copied<=future.changes.length);
   const prefix=future.changes.slice(0,r.copied);
   if(r.transfer){
    const v=prefix.at(-1),tr=r.transfer;requireOk(v&&v.original===tr.original&&v.files);
    const stage=fileRoute(expected,v,tr.number),proof=z.proofs.get(v.original);
    requireOk(proof&&proof.ck===z.d.ck&&proof.ids.length===stage.list.length&&
     (!tr.anchor||tr.anchor===hash([proof.id,v.original]))&&(!tr.ids||r.phase==='files'||tr.ids===hash(proof.ids)));
    if(r.phase==='files')requireOk(tr.ids!==hash(proof.ids));
    if(r.phase==='notice')requireOk(stage.done&&proof.mark===noticeFor(r,v));
    else requireOk(proof.mark!==noticeFor(r,v));
    prefix[prefix.length-1]=stage.event;
   }else requireOk(!['files','notice'].includes(r.phase));
   requireOk(same(z.changes,prefix));checkNotices(r,z);
   return {a,z,past,future};
  }
  async function settle(r,ack,fileAck){
   const {a,z}=await pair(r);
   if(ack){const result=r.phase==='trim'?a:z;requireOk(ack.id===result.d.id&&ack.ck===result.d.ck);}
   if(r.phase==='trim'){
    await swap(r,null);return {status:'matches'};
   }
   const ready={...r,phase:'ready',child:z.d.id,childCk:z.d.ck,childAnchor:z.anchor};
   if(r.transfer){
    const {original}=r.transfer,proof=z.proofs.get(original);
    requireOk(proof&&(!fileAck||fileAck.version===proof.ck&&(!fileAck.created||fileAck.created===proof.ids.at(-1))));
    if(r.phase==='notice')delete ready.transfer;
    else ready.transfer={...r.transfer,anchor:hash([proof.id,original]),ids:hash(proof.ids)};
   }
   if(!same(r,ready))await swap(r,ready);
   else requireOk(same(await pending(),r));
   return {status:'stepReady'};
  }
  // Every posted piece has its own marker, immutable target hash, identity
  // and peer reservation. Sent payloads are reconstructed only by reading
  // the source and confirmed children, never by replaying a stored request.
  const isolatedSource=async(stamp,date)=>readSplit(ctl,await snapshot(stamp),date,true);
  const isolatedHash=data=>hash(['isolated-result-v1',data]);
  const markFor=(seed,index)=>hash(['isolated-marker-v1',seed,index]);
  const targetsOf=plan=>plan.steps.map(s=>isolatedHash(s.data));
  const isolatedPeer=(r,p)=>({state:'pending',feature:'series',operation:'splitPeer',item:p.id,at:r.at,parent:id,marker:p.marker});
  function checkPeers(r,all){
   for(const p of r?.peers||[]){
    const k=ctl.guardKey(b,p.id);
    requireOk(p.id!==id&&same(all[k],isolatedPeer(r,p))&&!Object.entries(all).some(([name,e])=>name!==k&&e?.state==='pending'&&e.item===p.id));
   }
  }
  async function swapIsolated(prev,next){
   return journal((saved,all)=>{
    requireOk(same(saved,prev));checkPeers(prev,all);
    for(const p of prev?.peers||[])delete all[ctl.guardKey(b,p.id)];
    if(next){
     requireOk(Object.keys(all).length+(prev?0:1)+next.targets.length<=4096);
     for(const p of next.peers){
      const k=ctl.guardKey(b,p.id);
      requireOk(ref(p.id)&&p.id!==id&&!Object.hasOwn(all,k)&&!Object.values(all).some(e=>e?.state==='pending'&&e.item===p.id));
      all[k]=isolatedPeer(next,p);
     }
    }
    return next??null;
   });
  }
  async function inspectIsolated(r,stamp){
   requireOk(r?.mode==='isolated-v1'&&r.state==='pending'&&r.feature==='series'&&r.operation==='split'&&r.item===id&&
    ref(r.ck)&&/^[a-f0-9]{64}$/.test(r.marker)&&['create','ready','trim'].includes(r.phase)&&
    Array.isArray(r.targets)&&r.targets.length&&r.targets.length<=101&&Array.isArray(r.peers)&&typeof r.common==='boolean');
   const pendingCreate=r.phase==='create',size=r.peers.length+(pendingCreate?1:0);
   requireOk(size>=1&&size<=r.targets.length&&(r.phase!=='trim'||size===r.targets.length));
   await journal((saved,all)=>{requireOk(same(saved,r));checkPeers(r,all);});
   const a=await isolatedSource(stamp,r.date),used=new Set([id]),uids=new Set([a.d.uid]),peers=[];
   requireOk(a.anchor===r.anchor&&hash(a.roster)===r.audience&&
    (r.phase==='trim'?a.d.ck!==r.ck&&capture(a)===r.past:a.d.ck===r.ck&&capture(a)===r.source));
   let subject=a.d.subject,location=a.d.location;
   // Source and outputs receive independent, finite attachment read budgets.
   const ctx={...a.ctx,copiedBytes:0};
   for(let i=0;i<size;i++){
    const marker=markFor(r.marker,i),found=await findCreated(a,marker);
    requireOk(found&&!used.has(found.id));used.add(found.id);
    const d=await ctl.orgDetail(ctx,found.id);
    requireOk(d.id===found.id&&d.ck===found.ck&&d.folder===a.d.folder&&d.org===b.email&&d.mine==='Organizer'&&
     d.meeting&&d.sent&&!d.cancelled&&!d.allDay&&ctl.permissions(d).change&&ref(d.uid)&&!uids.has(d.uid));uids.add(d.uid);
    const single=d.type==='Single';requireOk(single?d.recurring===false:d.type==='RecurringMaster'&&d.recurring===true);
    const xml=await ctx.read('GetItem',W.seriesRequest(d.id)),head=W.series(ctx.parser,xml);
    requireOk(head.id===d.id&&head.ck===d.ck&&head.itemType===d.type&&head.folder===d.folder&&head.organizer===d.org&&head.uid===d.uid&&
     !head.allDay&&!head.cancelled&&head.isMeeting&&head.subject===d.subject&&head.location===d.location&&
     iso(head.start)===d.start&&iso(head.end)===d.end&&head.startTz&&head.startTz===head.endTz&&
     same(head.guests,d.att.map(v=>v.email).sort())&&same(head.resources,d.att.filter(v=>v.role==='Resource').map(v=>v.email).sort())&&
     !head.exceptions.modified&&!head.exceptions.deleted);
    const items=Ews.one(Ews.messages(ctx.parser,'GetItem',xml)[0],Ews.m,'Items'),node=Ews.one(items,Ews.t,'CalendarItem');
    requireOk(items.children.length===1&&scalar(Ews.one(node,Ews.t,'IsRecurring'))===String(!single));
    if(!single){
     const ex=RecurrenceExceptions.read(node);requireOk(ex.modified?.length===0&&ex.deleted?.length===0);
    }else requireOk(!Ews.kids(node,Ews.t,'ModifiedOccurrences').length&&!Ews.kids(node,Ews.t,'DeletedOccurrences').length);
    const data={subject:d.subject,location:d.location,start:d.start,end:d.end,zone:head.startTz,rule:head.recurrence,
     seats:RosterWire.snapshot(b.email,d.att),props:await copyProperties(ctx,d,true)};
    requireOk(isolatedHash(data)===r.targets[i]);
    const peer={id:d.id,ck:d.ck,anchor:ctl.anchor(b,d),marker};
    if(i<r.peers.length)requireOk(same(peer,r.peers[i]));
    peers.push(peer);
    if(!i&&r.common){subject=d.subject;location=d.location;}
   }
   if(r.phase==='trim')return {a,peers};
   const plan=isolatedPlan(a,r.date,subject,location);
   requireOk(plan.common===r.common&&capture(plan.past)===r.past&&same(targetsOf(plan),r.targets));
   return {a,plan,peers};
  }
  async function settleIsolated(r,ack){
   const {a,peers}=await inspectIsolated(r),last=r.phase==='trim'?a.d:peers.at(-1);
   if(ack)requireOk(ack.id===last.id&&ack.ck===last.ck);
   if(r.phase==='trim'){await swapIsolated(r,null);return {status:'matches'};}
   if(r.phase!=='ready')await swapIsolated(r,{...r,peers,phase:'ready'});
   else requireOk(same(await pending(),r));
   return {status:'stepReady'};
  }
  async function isolatedStep(previous,first){
   const initial=!previous;let r,plan,a;
   if(initial){
    requireOk(!await pending()&&typeof first==='string'&&first.length<=2048);
    const input=JSON.parse(first),{date,subject,location}=input;
    requireOk(Object.keys(input).sort().join(',')==='date,location,subject'&&/^\d{4}-\d\d-\d\d$/.test(date)&&text(subject,255)&&
     !!subject.trim()&&subject.trim()===subject&&text(location,255)&&location.trim()===location&&!/[\n\t]/.test(subject+location));
    a=await isolatedSource(revision,date);plan=isolatedPlan(a,date,subject,location);
    r={operation:'split',mode:'isolated-v1',phase:'create',ck:a.d.ck,anchor:a.anchor,audience:hash(a.roster),source:capture(a),
     past:capture(plan.past),date,marker:hash(['isolated-v1',a.anchor,a.d.ck,ctl.h.uuid()]),common:plan.common,targets:targetsOf(plan),peers:[]};
    // Refuse the whole plan before its first POST if a later piece cannot be serialized.
    for(const [i,s] of plan.steps.entries())isolatedInvitation(a.d.folder,b.email,s.data,markFor(r.marker,i));
   }else{
    requireOk(previous.phase==='ready'&&value==='');
    ({plan,a}=await inspectIsolated(previous,revision));r=previous;
   }
   const index=r.peers.length,step=plan.steps[index],n=plan.steps.length,marker=markFor(r.marker,index);
   const rec={...r,phase:step?'create':'trim'};
   const body=step?isolatedInvitation(a.d.folder,b.email,step.data,marker):rangeUpdate(id,a.d.ck,plan.past.base.rule);
   const label=!step?'Завершить исходную серию':step.data.rule?'Создать следующий диапазон':'Создать отдельную встречу';
   let summary;
   if(initial){
    const rows=plan.steps.map((s,i)=>describeIsolated(s,i+1,n));
    summary=[b.email,`Исходная серия закончится перед ${r.date}. Сначала создаём только часть 1 из ${n}.`,
     'Изменённые встречи станут самостоятельными. Диапазоны не связаны между собой. Ответы на старые приглашения не переносятся.',
     'Каждая отправка требует подтверждения. До завершения возможны дубли. Исходная серия изменится последней.',
     ...plan.omitted.map(v=>`Пропуск без приглашений: ${v}`),...rows,'В конце уведомить об укорочении исходной серии:',announce(a.roster)].join('\n\n');
   }else summary=[label,b.email,step?describeIsolated(step,index+1,n):
    `Все новые части (${n}) проверены. Укоротить исходную серию перед ${r.date}.\nУведомить об изменении срока:\n${announce(a.roster)}`].join('\n');
   requireOk(summary.length<=262144);
   const action={summary,async commit(){
    requireOk(same(await pending(),previous));
    const fresh=initial?await isolatedSource(revision,r.date):(await inspectIsolated(previous,revision)).a;
    requireOk(fresh.anchor===r.anchor&&fresh.d.ck===r.ck&&capture(fresh)===r.source);
    if(step)requireOk(!(await findCreated(fresh,marker)));
    const ctx=fresh.ctx;
    return send(action,ctx,rec,step?'CreateItem':'UpdateItem',body,live,async(xml,entry)=>{
     if(!step)O.masterAck(ctx.parser,xml,id);
     const ack=step?W.parseWrite(ctx.parser,xml,true):Ews.key(Ews.one(Ews.one(Ews.messages(ctx.parser,'UpdateItem',xml)[0],Ews.m,'Items'),Ews.t,'CalendarItem'));
     requireOk(ref(ack.id)&&ref(ack.ck));
     const result=await settleIsolated(entry,ack);return result.status==='matches'?{status:'verified'}:result;
    },{swap:swapIsolated,previous});
   }};
   return action;
  }
  async function startSplit(){
   requireOk(!await pending()&&typeof value==='string'&&value.length<=2048);
   const draft=JSON.parse(value),{date,subject,location}=draft;
   requireOk(Object.keys(draft).sort().join(',')==='date,location,subject'&&text(subject,255)&&subject.trim()&&subject.trim()===subject&&
    text(location,255)&&location.trim()===location&&!/[\n\t]/.test(subject+location));
   const a=await readPart(id,revision,date),[past,future]=partition(a,date);
   // При совпадении индивидуального значения с новым мастером различие
   // перестанет быть наблюдаемым; не обещаем восстановить такой override.
   requireOk(!future.changes.some(v=>v.subject===subject||v.location===location));
   future.base={...future.base,subject,location};
   const f=future.base,role=name=>a.d.att.filter(v=>v.role===name).map(v=>v.email);
   const total=(f.props.attachments||[]).reduce((sum,file)=>sum+file.base64.length/4*3-(file.base64.endsWith('==')?2:file.base64.endsWith('=')?1:0),0);
   // Зарезервировать бюджет сверки будущих исключений до первой записи.
   const richSize=future.changes.reduce((n,c)=>n+(c.rich?binary(c.rich.base64).length:0),0);
   const budget=future.changes.reduce((n,c)=>n+(c.start?Math.max(total,(c.files||[]).reduce((m,v)=>m+v.base64.length/4*3,0)):0),0);
   requireOk(!future.changes.length||total*2+budget+richSize<=limit*2);
   const input={subject,location,start:f.start,end:f.end,timeZone:f.zone,...f.props,required:role('Required'),optional:role('Optional'),resources:role('Resource')};
   const v=W.draft(input,b.email);
   requireOk(v.body===input.body&&v.subject===subject&&v.location===location&&same(v.categories||[],f.props.categories)&&same(v.attachments||[],f.props.attachments||[]));
   // Шаблон уже проверен по местным датам, а не по календарной дате UTC.
   const marker=hash(['split-v1',a.anchor,a.d.ck,ctl.h.uuid()]);
   const body=W.create(a.d.folder,{...v,recurrence:f.rule},marker);
   requireOk(body.length<=18*1024*1024);
   const rec={operation:'split',phase:'create',ck:a.d.ck,anchor:a.anchor,audience:hash(a.roster),source:capture(a),
    past:capture(past),future:capture(future),date,marker,copied:0};
   const summary=[b.email,describe('Останется в исходной серии',past),describe('Новая серия',future),
    'Граница определяется исходной датой. Переносы указаны в UTC.',
    'Сейчас будет создана только новая серия с тем же описанием. Сначала приглашения уйдут на все её даты, включая переносы и пропуски. До завершения даты могут дублироваться.',
    ...(future.changes.some(v=>v.files)?['Файлы изменённых экземпляров переносятся отдельно, без промежуточной рассылки. После сверки — отдельное подтверждение уведомления.']:[]),
    `Переносы и пропуски новой части (${future.changes.length}) и завершение старой серии потребуют отдельных подтверждений.`,
    'Отправить приглашение всем:',announce(a.roster)].join('\n');
   const action={summary,async commit(){
    requireOk((await pending())===undefined);const fresh=await readPart(id,revision,date);
    requireOk(fresh.anchor===rec.anchor&&fresh.d.ck===rec.ck&&capture(fresh)===rec.source&&!(await findCreated(fresh,marker)));
    return send(action,fresh.ctx,rec,'CreateItem',body,live,async(xml,entry)=>{
     const ack=W.parseWrite(fresh.ctx.parser,xml,true);requireOk(ref(ack.id)&&ref(ack.ck));
     return settle(entry,ack);
    },{swap});
   }};
   return action;
  }
  async function nextSplit(){
   const r=await pending();
   if(r?.mode==='isolated-v1')return isolatedStep(r);
   requireOk(r?.phase==='ready'&&r.child&&value==='');
   const {a,z,past,future}=await pair(r,revision),change=future.changes[r.copied];
   if(r.transfer)return fileStep(r,a,z,past,future);
   let name,body,step,index;
   const rec={...r,phase:change?'copy':'trim',copied:r.copied+(change?1:0)};
   if(change?.files)rec.transfer={original:change.original,number:0};
   const readyTarget=async child=>{
    const hit=child.slots.find(v=>v.start===change.original);requireOk(hit);
    const occ=await ctl.occurrenceView(child.ctx,child.master,hit),detail=await ctl.orgDetail(child.ctx,occ.id);
    requireOk(occ.itemType==='Occurrence'&&occ.start===hit.start&&occ.end===hit.end&&!occ.cancelled&&occ.isMeeting&&!occ.allDay&&
     detail.id===occ.id&&detail.type==='Occurrence'&&detail.ck===occ.ck&&detail.uid===child.d.uid&&detail.folder===child.d.folder&&
     detail.mine==='Organizer'&&detail.org===b.email&&detail.meeting&&detail.sent&&!detail.allDay&&!detail.cancelled&&
     same(occ.guests,child.master.guests)&&same(occ.resources,child.master.resources)&&
     detail.start===hit.start&&detail.end===hit.end&&detail.subject===child.d.subject&&detail.location===child.d.location&&
     same(ctl.roster(detail),child.roster)&&ctl.permissions(detail)[change.start?'change':'cancel']&&
     same(await copyProperties(child.ctx,detail),child.base.props));
    return {index:hit.index,id:occ.id,ck:occ.ck};
   };
   let guard;
   if(change){
    guard=await readyTarget(z);index=guard.index;const audience='SendToAllAndSaveCopy';
    if(change.start){
     name='UpdateItem';step='Перенести экземпляр';
     body=copyOccurrence(z,index,change);
    }else{
     name='DeleteItem';step='Применить пропуск';body=W.cancelOccurrence(z.d.id,z.d.ck,index,audience);
    }
   }else{
    requireOk(capture(z)===r.future);name='UpdateItem';step='Завершить исходную серию';
    body=rangeUpdate(id,a.d.ck,past.base.rule);
   }
   const scope=change?`Новая серия, №${index}: ${change.original} → ${change.start?change.start+' — '+change.end:'пропуск'}. Исходный ряд пока остаётся целым.`:
    `Укоротить исходный ряд перед ${r.date}. Новая серия и все её исключения проверены.`;
   const summary=[b.email,describe('Исходная часть',past),describe('Новая часть',{...future,base:z.base}),scope,...(change?.files?['Сначала подготовить экземпляр без рассылки. Файлы и уведомление — отдельными шагами.']:['Уведомить всех:',announce(a.roster)])].join('\n');
   const action={summary,async commit(){
    requireOk(same(await pending(),r));const fresh=await pair(r,revision);
    if(guard)requireOk(same(guard,await readyTarget(fresh.z)));
    const ctx=change?fresh.z.ctx:fresh.a.ctx;
    return send(action,ctx,rec,name,body,live,async(xml,entry)=>{
     if(change){
      const target={seriesId:r.child,recurrenceId:change.original};
      const ack=change.start?W.occurrenceAck(ctx.parser,xml,target):W.cancelOccurrenceAck(ctx.parser,xml,target);
      requireOk(ack.slotStatus!=='different-slot');
     }else O.masterAck(ctx.parser,xml,id);
     const ack=change?null:Ews.key(Ews.one(Ews.one(Ews.messages(ctx.parser,'UpdateItem',xml)[0],Ews.m,'Items'),Ews.t,'CalendarItem'));
     const result=await settle(entry,ack);return result.status==='matches'?{status:'verified'}:result;
    },{swap,previous:r});
   }};
   // Кнопка подтверждения выводится из фиксированного словаря UI, а не из ввода.
   action.summary=step+'\n'+summary;
   return action;
  }
  if(op==='seriesStage'&&['split','splitNext','splitIsolated'].includes(kind)){
   requireOk(/^[a-f0-9]{64}$/.test(revision));
   if(kind==='splitIsolated')return isolatedStep(undefined,value);
   return kind==='split'?startSplit():nextSplit();
  }
  if(op==='seriesReconcile'){
   const entry=await pending();if(!entry)return {status:'none'};
   requireOk(entry.state==='pending'&&entry.feature==='series'&&entry.item===id&&ref(entry.ck));
   if(entry.operation==='split'){
    try{return await (entry.mode==='isolated-v1'?settleIsolated(entry):settle(entry));}catch{return {status:'uncertain'};}
   }
   const current=await snapshot(null,entry.operation==='cancelAll');
   if(!matches(current,entry))return {status:'uncertain'};
   await release(entry);return {status:'matches'};
  }
  requireOk(op==='seriesStage'&&['cancelAll','endBefore','remaining'].includes(kind)&&/^[a-f0-9]{64}$/.test(revision)&&!await pending());
  const before=await snapshot(revision),{d,master,roster,anchor}=before;
  const stamp={ck:d.ck,anchor,audience:hash(roster)};
  const cancel=kind==='cancelAll';let body,summary;
  if(cancel){
   requireOk(ctl.permissions(d).cancel&&text(value,4000)&&master.exceptionLists?.modified&&master.exceptionLists?.deleted&&
    master.exceptions.modified===0&&master.exceptions.deleted===0);
   body=O.cancelXml(id,d.ck,value);stamp.target=hash(['cancelAll',anchor,roster]);
   summary='Отмена ВСЕЙ серии без исключений. Уведомить всех.'+(value?'\nПричина: '+value:'');
  }else{
   requireOk(ctl.permissions(d).change&&master.exceptionLists?.modified&&master.exceptionLists?.deleted&&
    master.exceptions.modified===0&&master.exceptions.deleted===0&&master.startTz&&(!master.endTz||master.endTz===master.startTz));
   const resizing=kind==='remaining';
   if(resizing)requireOk(typeof value==='string'&&/^\d{4}-\d{2}-\d{2}:[1-9]\d{0,2}$/.test(value));
   const boundary=resizing?value.split(':')[0]:value,left=resizing?Number(value.split(':')[1]):0;
   const hit=ctl.slot(master,boundary),base=master.recurrence;
   requireOk(!hit.ambiguous&&hit.index>1&&hit.index<=1000&&hit.date===boundary);
   const count=hit.index-1+left;
   if(resizing)requireOk(base.range.kind==='count'&&count!==base.range.count&&count<=999&&left<=366);
   const previous={...base,range:{kind:'count',start:base.range.start,count}};
   const dates=Recurrence.expand(previous,previous.range.start,'9999-12-31');
   const preserved=Recurrence.expand(base,previous.range.start,boundary).slice(0,-1);
   requireOk(dates.length===count&&preserved.length===hit.index-1&&same(preserved,dates.slice(0,hit.index-1)));
   if(resizing){
    const future=Recurrence.seriesSlots(previous,master,boundary,dates.at(-1).date);
    requireOk(future.length===left&&future[0].date===boundary&&future.every(v=>!v.ambiguous));
   }else requireOk(dates.at(-1).date<boundary);
   body=rangeUpdate(id,d.ck,previous);
   stamp.target=identity(before,previous);
   summary=resizing?`С ${boundary} включительно (${master.startTz}): было встреч ${base.range.count-hit.index+1}, станет ${left}. Без изменения предыдущих дат: ${preserved.length}. Последняя дата: ${dates.at(-1).date}. Уведомить всех.`:
     `Завершить ряд перед ${value} (${master.startTz}). Эта и следующие даты будут исключены. Останется: ${dates.length}. Последняя дата: ${dates.at(-1).date}. Уведомить всех.`;
  }
  const recipients=roster.map(row=>row.replace(/^Required /,'Обязательный: ').replace(/^Optional /,'Необязательный: ').replace(/^Resource /,'Ресурс: '));
  const action={summary:`${b.email} · ${d.subject}\n${summary}\nПолучатели и роли:\n${recipients.join('\n')}`,async commit(){
   requireOk(!await pending());const fresh=await snapshot(revision);
   requireOk(same(master,fresh.master)&&same(roster,fresh.roster)&&fresh.anchor===anchor&&
    (cancel?ctl.permissions(fresh.d).cancel:ctl.permissions(fresh.d).change));
   return send(action,fresh.ctx,stamp,cancel?'CreateItem':'UpdateItem',body,live,async xml=>{
    if(cancel){const ack=O.cancelAck(fresh.ctx.parser,xml,{id,ck:d.ck});requireOk(ack.slotStatus!=='different-slot');}
    else O.masterAck(fresh.ctx.parser,xml,id);
    const after=await snapshot(null,cancel);
    return matches(after,{...stamp,operation:kind});
   });
  }};
  return action;
 }
 return Object.freeze({execute});
})();
