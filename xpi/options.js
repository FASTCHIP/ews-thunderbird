const $=s=>document.getElementById(s), api=browser.ewsReader;
let first=true,busy=false;
const rows=new Map();
function size(n){if(!Number.isFinite(n)||n<=0)return '0 КБ';if(n<1024)return n+' Б';if(n<1048576)return Math.round(n/1024)+' КБ';return (n/1048576).toFixed(1)+' МБ';}
function age(ms){if(!Number.isFinite(ms)||ms<0)return 'возраст неизвестен';const m=Math.floor(ms/60000);if(m<1)return 'только что';if(m<60)return m+' мин';const h=Math.floor(m/60);if(h<24)return h+' ч';return Math.floor(h/24)+' дн';}
function ago(ms){if(!ms)return 'локальная копия не загружена';const a=age(Date.now()-ms);return a==='только что'?'обновлена только что':'обновлена '+a+' назад';}
/* P2/5: покрытие по датам. «Нет событий» и «период не загружен» — разные состояния, поэтому
   отсутствие покрытия показывается как неизвестность, а не как пустой календарь. */
function span(c){const cv=c.coverage,d=ms=>new Date(ms).toLocaleDateString('ru-RU',{day:'2-digit',month:'2-digit',year:'numeric'});
  if(!cv||!Number.isFinite(cv.from)||!Number.isFinite(cv.to))return 'покрытие по датам: неизвестно (период не загружался)';
  const parts=['покрытие по датам: '+d(cv.from)+' — '+d(cv.to),cv.complete?'загружено полностью':'загружено частично ('+(cv.covered||[]).length+' из '+(cv.calls||0)+' запросов)'];
  return parts.join(', ');}
function detail(c,m){const p=[c.status];p.push(ago(c.last));p.push(span(c));if(c.refreshInterval)p.push('окно синхронизации: '+c.refreshInterval+' мин');if(Number.isFinite(c.count))p.push('событий: '+c.count);
  if(m&&m.cacheBytes)p.push('файл копии: '+size(m.cacheBytes)+(Number.isFinite(m.cacheAgeMs)?' ('+age(m.cacheAgeMs)+')':''));
  if(m&&m.journalBytes)p.push('журнал отправки: '+size(m.journalBytes));
  if(c.pending)p.push('ожидают подтверждения: '+c.pending);else if(m&&m.pending)p.push('ожидают подтверждения: '+m.pending);
  if(c.unverified)p.push('не проверено чтением: '+c.unverified);else if(m&&m.unverified)p.push('не проверено чтением: '+m.unverified);
  if(c.journalError||m&&m.journalError)p.push('журнал отправки повреждён — отправка заблокирована');return p.join(' · ');}
const ask=t=>typeof confirm==='function'?!!confirm(t):false;
/* Перемещение уже вставленного узла снимает фокус (Gecko): запоминаем активный элемент и возвращаем фокус после перестановки. */
const refocus=()=>{const a=document.activeElement;return a&&typeof a.focus==='function'?a:null;};
const keepFocus=a=>{if(!a)return;try{if(a.isConnected!==false)a.focus();}catch{}};
/* Удаление локальных данных ящика: журнал незавершённых операций требует явного подтверждения. */
async function forget(key){try{await api.forgetLocal(key);}catch(e){if(!ask(e.message+'\n\nУдалить локальные данные вместе с журналом отправки? Незавершённую операцию потом не проверить.'))throw e;await api.forgetLocal(key,{force:true});}}
async function forgetOrphan(file){try{await api.forgetOrphan(file);}catch(e){if(!ask(e.message+'\n\nУдалить этот файл вместе с журналом?'))throw e;await api.forgetOrphan(file,{force:true});}}
/* Строки живут по ключу ящика и обновляются на месте: пересоздание кнопки сбрасывает фокус клавиатуры. */
function row(c,m){
  let r=rows.get(c.key);
  if(!r){const el=document.createElement('section'),title=document.createElement('strong'),p=document.createElement('p'),acts=document.createElement('div');
    el.append(title,p,acts);r={el,title,p,acts,buttons:new Map()};rows.set(c.key,r);
    for(const [text,fn] of [['Обновить',k=>()=>api.refresh(k)],['Ввести учётные данные EWS',k=>()=>api.signIn(k)],['Очистить локальную копию',k=>()=>api.clearCache(k)],['Удалить локальные данные',k=>()=>forget(k)]]){
      const b=document.createElement('button');b.textContent=text;b.onclick=()=>call(fn(c.key));r.buttons.set(text,b);acts.append(b);}}
  r.title.textContent=c.mail;r.p.textContent=detail(c,m);
  r.buttons.get('Ввести учётные данные EWS').hidden=c.auth!=='basic';
  return r;
}
function orphanRow(o){
  const key='\u0000orphan:'+o.file;let r=rows.get(key);
  if(!r){const el=document.createElement('section'),title=document.createElement('strong'),p=document.createElement('p'),acts=document.createElement('div'),b=document.createElement('button');
    b.textContent='Удалить файл';b.onclick=()=>call(()=>forgetOrphan(r.file));el.append(title,p,acts);acts.append(b);r={el,title,p,acts,file:o.file};rows.set(key,r);}
  r.file=o.file;r.title.textContent=o.file.slice(0,12)+'…'+o.file.slice(o.file.indexOf('.'));
  const d=[size(o.bytes),'возраст: '+age(o.ageMs)];if(o.pending)d.push('ожидают подтверждения: '+o.pending);if(o.unverified)d.push('не проверено чтением: '+o.unverified);if(o.error)d.push('журнал повреждён');
  r.p.textContent=d.join(' · ');return r;
}
const call=async fn=>{try{$('message').textContent='';await fn();await update();}catch(e){$('message').textContent='Операция не выполнена: '+e.message;}};
async function update(){if(busy)return;busy=true;try{const s=await api.inspect();if(first){$('endpoint').value=s.cfg.endpoint;$('domains').value=s.cfg.domains.join(', ');$('auth').value=s.cfg.auth;first=false;}$('settings').disabled=s.managed;$('mode').textContent=s.error|| (s.managed?'Параметры заданы администратором.':'Параметры сохраняются только в этом профиле.');
  let inv=null;try{inv=typeof api.localInventory==='function'?await api.localInventory():null;}catch{inv=null;}
  const byKey=new Map(((inv&&inv.mailboxes)||[]).map(x=>[x.key,x]));
  const div=$('boxes'),want=new Set(s.calendars.map(c=>c.key));
    for(const [key,r] of rows)if(!key.startsWith('\u0000')&&!want.has(key)){r.el.remove();rows.delete(key);}
    const notice=rows.get('\u0000empty');
    if(!s.calendars.length){
      if(!notice){const el=document.createElement('p');el.textContent='Нет подходящего ящика. Проверьте адрес почты, домены и HTTPS-адрес EWS.';rows.set('\u0000empty',{el});div.append(el);}
    }else if(notice){notice.el.remove();rows.delete('\u0000empty');}
    for(const c of s.calendars){const r=row(c,byKey.get(c.key));if(!r.el.parentNode)div.append(r.el);}
    // Переставляем только если фактический порядок узлов разошёлся с ответом: перемещение узла сохраняет его.
    const seq=s.calendars.map(c=>rows.get(c.key).el),cur=Array.from(div.children);
    if(cur.length!==seq.length||cur.some((el,i)=>el!==seq[i])){const active=refocus();for(const el of seq)div.append(el);keepFocus(active);}
    const ob=$('orphans');if(ob){
      const list=inv&&Array.isArray(inv.orphans)?inv.orphans:[],keep=new Set(list.map(o=>'\u0000orphan:'+o.file));
      for(const [key,r] of rows)if(key.startsWith('\u0000orphan:')&&!keep.has(key)){r.el.remove();rows.delete(key);}
      const hint=rows.get('\u0000orphanempty');
      if(!list.length){if(!hint){const el=document.createElement('p');el.textContent='Лишних файлов в каталоге локальных данных нет.';rows.set('\u0000orphanempty',{el});ob.append(el);}}
      else{if(hint){hint.el.remove();rows.delete('\u0000orphanempty');}
        for(const o of list){const r=orphanRow(o);if(!r.el.parentNode)ob.append(r.el);}
        const order=list.map(o=>rows.get('\u0000orphan:'+o.file).el),now=Array.from(ob.children);
        if(now.length!==order.length||now.some((el,i)=>el!==order[i])){const active=refocus();for(const el of order)ob.append(el);keepFocus(active);}}
    }
  }finally{busy=false;}}
$('save').onclick=()=>call(async()=>{await api.configure($('endpoint').value,$('domains').value,$('auth').value);first=true;});update().catch(e=>{$('message').textContent=e.message;});setInterval(()=>update().catch(e=>{$('message').textContent='Не удалось обновить состояние: '+e.message;}),4000);
