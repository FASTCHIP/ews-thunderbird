const $=s=>document.getElementById(s), api=browser.ewsReader;
const setText=(id,text)=>{const el=$(id);if(el)el.textContent=text;};
let first=true,updating,inspection=0;
const rows=new Map();
function size(n){if(n===null)return 'размер неизвестен';if(!Number.isFinite(n)||n<=0)return '0 КБ';if(n<1024)return n+' Б';if(n<1048576)return Math.round(n/1024)+' КБ';return (n/1048576).toFixed(1)+' МБ';}
function age(ms){if(!Number.isFinite(ms)||ms<0)return 'возраст неизвестен';const m=Math.floor(ms/60000);if(m<1)return 'только что';if(m<60)return m+' мин';const h=Math.floor(m/60);if(h<24)return h+' ч';return Math.floor(h/24)+' дн';}
function ago(ms){const a=age(Date.now()-ms);return a==='только что'||a==='возраст неизвестен'?a:a+' назад';}
/* P2/5: покрытие по датам. «Нет событий» и «период не загружен» — разные состояния, поэтому
   отсутствие покрытия показывается как неизвестность, а не как пустой календарь. */
const coveredWindow=cv=>cv&&Number.isFinite(cv.from)&&Number.isFinite(cv.to)&&cv.from<cv.to;
const partialCopyStatus=status=>/^Копия неполная: (?:пропущено [1-9][0-9]* событий|число пропущенных событий неизвестно)$/.test(status);
function span(c){const cv=c.coverage,d=ms=>new Date(ms).toLocaleDateString('ru-RU',{day:'2-digit',month:'2-digit',year:'numeric'}),range=({from,to})=>d(from)+' — '+d(to);
  if(!coveredWindow(cv))return 'покрытие по датам: неизвестно (период не загружался)';
  const window='покрытие по датам: '+range(cv);
  if(cv.complete===true)return window+', загружено полностью';
  const covered=cv.covered||[];
  return window+', загружено частично ('+covered.length+' из '+(cv.calls||0)+' запросов) · Период не загружен полностью; '+(covered.length?'загруженные интервалы: '+covered.map(range).join('; '):'загруженных интервалов нет');}
function journalCounters(parts,pending,unverified){
  if(pending)parts.push('ожидают подтверждения: '+pending);
  if(unverified)parts.push('квитанций без подтверждения чтением: '+unverified);
}
function detail(c,m,status,published){const p=[status];
  if(c.reason==='UnknownTimeZone')p.push('Причина: в событиях календаря неизвестный часовой пояс.');
  if(published)p.push('Снимок опубликован.');
  p.push('Последняя проверка: '+(c.lastCheckedAt?ago(c.lastCheckedAt):'ещё не проверялось'));
  p.push('Последняя публикация: '+(c.last?ago(c.last):'локальная копия не загружена'));
  p.push(span(c));if(c.refreshInterval)p.push('окно синхронизации: '+c.refreshInterval+' мин');
  if(c.count===0){if(!partialCopyStatus(c.status)&&coveredWindow(c.coverage)&&c.coverage.complete===true)p.push('Нет событий');}
  else if(Number.isFinite(c.count))p.push('событий: '+c.count);
  if(m&&(m.cacheBytes||m.cacheBytes===null))p.push('файл копии: '+size(m.cacheBytes)+(Number.isFinite(m.cacheAgeMs)?' ('+age(m.cacheAgeMs)+')':''));
  if(m&&(m.journalBytes||m.journalBytes===null))p.push('журнал отправки: '+size(m.journalBytes));
  journalCounters(p,c.pending||m?.pending,c.unverified||m?.unverified);
  if(c.journalError||m?.journalError){
    const kind=c.journalErrorKind??m?.journalErrorKind;
    p.push(kind==='read'?'не удалось прочитать журнал отправки — отправка заблокирована':'журнал отправки повреждён — отправка заблокирована');
  }return p.join(' · ');}
const ask=t=>typeof confirm==='function'?!!confirm(t):false;
/* Перемещение уже вставленного узла снимает фокус (Gecko): запоминаем активный элемент и возвращаем фокус после перестановки. */
const refocus=()=>{const a=document.activeElement;return a&&typeof a.focus==='function'?a:null;};
const keepFocus=a=>{if(!a)return;try{if(a.isConnected!==false)a.focus();}catch{}};
/* Подтверждение требуется только для этих ошибок журнала из api.js. */
function needsForgetConfirmation(e){const m=e?.message;return typeof m==='string'&&(
  m==='Журнал отправки повреждён: удаление требует подтверждения.'||
  m==='Журнал отправки не удалось прочитать: удаление требует подтверждения.'||
  /^Журнал содержит незавершённые операции: [1-9][0-9]*\. Повтор без подтверждения запрещён\.$/.test(m));}
async function forget(key){try{await api.forgetLocal(key);}catch(e){if(!needsForgetConfirmation(e)||!ask(e.message+'\n\nУдалить локальные данные вместе с журналом отправки? Незавершённую операцию потом не проверить.'))throw e;await api.forgetLocal(key,{force:true});}}
async function forgetOrphan(file){try{await api.forgetOrphan(file);}catch(e){if(!needsForgetConfirmation(e)||!ask(e.message+'\n\nУдалить этот файл вместе с журналом?'))throw e;await api.forgetOrphan(file,{force:true});}}
function setRefreshNotice(r,text){const notice=r.notice;if(notice&&notice.parentNode===r.el)notice.textContent=text;}
function renderStatus(r){const {p,calendar:c,inventory:m}=r;
  const kind=r.outcome?.snapshot?r.outcome.kind:null;
  if(p&&p.parentNode===r.el)p.textContent=detail(c,m,kind==='unchanged'&&!partialCopyStatus(c.status)?'Нет изменений с прошлого обновления':c.status,kind==='published');}
function clearRefreshOutcome(r){setRefreshNotice(r,'');
  if(r.outcome){r.outcome=null;renderStatus(r);}}
const hasCopy=c=>c.last||c.count>0;
const copyError='Ошибка обновления — показана последняя копия.';
function noPublicationNotice(c){
  if(partialCopyStatus(c.status))return 'Новый снимок календаря не опубликован. '+c.status+'.'+
    (c.reason==='UnknownTimeZone'?' Причина: в событиях календаря неизвестный часовой пояс.':'');
  if(!c.status||['Синхронизировано','Обновляется…','Подключение…','Последняя копия','Локальные данные удалены'].includes(c.status)||c.status.startsWith('Копия устарела')||c.status.startsWith('Локальная копия'))
    return 'Новый снимок календаря не опубликован. Результат проверки неизвестен.';
  return hasCopy(c)?copyError:'Ошибка обновления — локальной копии нет.';
}
const deferredFallback='Обновление не выполнено. Показано текущее состояние календаря.';
function refreshNotice(kind,c){
  switch(kind){
    case 'published':return '';
    case 'unchanged':return 'Нет изменений: прочитанный снимок совпадает с текущим';
    case 'error':return hasCopy(c)?copyError:'Результат проверки неизвестен.';
    case 'no-publication':return noPublicationNotice(c);
    default:return 'Результат проверки неизвестен.';
  }
}
const refreshDeferredNotices=new Map([
  ['paused','Календарь отключён или ещё не готов. Данные не прочитаны.'],
  ['backoff','Exchange ограничил частоту запросов. Повторите попытку позже.'],
  ['offline','Нет сети. Показана последняя локальная копия календаря.'],
  ['auth','Сначала войдите в EWS.'],
  ['closed','Подключение к календарю закрыто или заменено. Откройте страницу заново.'],
  ['not-started','Из-за ошибки чтение календаря не началось. Повторите попытку.']
]);
async function rowAction(r,key,fn){
  const action=++r.action;clearRefreshOutcome(r);
  if(fn!==refresh)return fn(key);
  const current=()=>action===r.action&&rows.get(key)===r;
  let result;
  try{result=await fn(key);}catch(e){
    if(!current())return;
    if(e?.code==='NoPublication')result={outcome:'no-publication'};
    else if(e?.code==='RefreshDeferred')result={outcome:'deferred',reason:e.reason};
    else throw e;
  }
  if(!current())return;
  if(result?.outcome==='deferred')setRefreshNotice(r,refreshDeferredNotices.get(result.reason)??deferredFallback);
  // Для сообщения об ошибке нужна копия из нового inspect, а не состояние до обновления.
  else r.outcome={after:inspection,kind:result?.outcome};
}
const refresh=key=>api.refresh(key,'outcome');
/* Строки живут по ключу ящика и обновляются на месте: пересоздание кнопки сбрасывает фокус клавиатуры. */
function row(c,m,read){
  let r=rows.get(c.key);
  if(!r){const el=document.createElement('section'),title=document.createElement('strong'),p=document.createElement('p'),acts=document.createElement('div'),notice=document.createElement('p');
    notice.setAttribute?.('role','status');
    el.append(title,p,acts,notice);r={el,title,p,acts,notice,action:0,buttons:new Map()};rows.set(c.key,r);
    for(const [text,fn] of [['Обновить',refresh],['Ввести учётные данные EWS',k=>api.signIn(k)],['Очистить локальную копию',k=>api.clearCache(k)],['Удалить локальные данные',forget]]){
      const b=document.createElement('button');b.textContent=text;b.onclick=()=>call(()=>rowAction(r,c.key,fn));r.buttons.set(text,b);acts.append(b);}}
  const outcome=r.outcome;
  if(outcome&&read>outcome.after){
    if(!outcome.snapshot){
      outcome.snapshot={status:c.status,last:c.last};
      setRefreshNotice(r,refreshNotice(outcome.kind,c));
    }else if(outcome.snapshot.status!==c.status||outcome.snapshot.last!==c.last){
      r.outcome=null;setRefreshNotice(r,'');
    }
  }
  r.calendar=c;r.inventory=m;r.title.textContent=c.mail;renderStatus(r);
  const signIn=r.buttons.get('Ввести учётные данные EWS');if(signIn)signIn.hidden=c.auth!=='basic';
  return r;
}
function orphanRow(o){
  const key='\u0000orphan:'+o.file;let r=rows.get(key);
  if(!r){const el=document.createElement('section'),title=document.createElement('strong'),p=document.createElement('p'),acts=document.createElement('div'),b=document.createElement('button');
    b.textContent='Удалить файл';b.onclick=()=>call(()=>forgetOrphan(r.file));el.append(title,p,acts);acts.append(b);r={el,title,p,acts,file:o.file};rows.set(key,r);}
  r.file=o.file;r.title.textContent=o.file.slice(0,12)+'…'+o.file.slice(o.file.indexOf('.'));
  const d=[size(o.bytes),'возраст: '+age(o.ageMs)];journalCounters(d,o.pending,o.unverified);if(o.error)d.push('журнал повреждён');
  r.p.textContent=d.join(' · ');return r;
}
const call=async fn=>{try{setText('message','');await fn();await update(true);}catch(e){setText('message','Операция не выполнена: '+e.message);}};
function update(fresh=false){
  if(updating)return fresh?updating.catch(()=>{}).then(()=>update(true)):updating;
  updating=readStatus().finally(()=>{updating=null;});return updating;
}
async function readStatus(){const read=++inspection,s=await api.inspect();if(first){const endpoint=$('endpoint'),domains=$('domains'),auth=$('auth');if(endpoint)endpoint.value=s.cfg.endpoint;if(domains)domains.value=s.cfg.domains.join(', ');if(auth)auth.value=s.cfg.auth;first=false;}const settings=$('settings');if(settings)settings.disabled=s.managed;
  const mode=s.error||(s.managed?'Параметры заданы администратором.':'Параметры сохраняются только в этом профиле.');
  setText('mode',mode+(s.restricted===true||s.writeWarning?' Режим Thunderbird 163: только чтение, полное обновление.':''));
  let inv=null,inventoryFailure='';
  try{if(typeof api.localInventory==='function')inv=await api.localInventory();}catch(e){
    const reason=e?.message||'неизвестная ошибка';
    inventoryFailure='Не удалось обновить список лишних файлов: '+reason+(/[.!?]$/.test(reason)?'':'.')+' Список может быть неполным.';
  }
  const byKey=new Map(((inv&&inv.mailboxes)||[]).map(x=>[x.key,x]));
  const div=$('boxes');if(div){const want=new Set(s.calendars.map(c=>c.key));
    for(const [key,r] of rows)if(!key.startsWith('\u0000')&&!want.has(key)){r.el.remove();rows.delete(key);}
    const notice=rows.get('\u0000empty');
    if(!s.calendars.length){
      if(!notice){const el=document.createElement('p');el.textContent='Нет подходящего ящика. Проверьте адрес почты, домены и HTTPS-адрес EWS.';rows.set('\u0000empty',{el});div.append(el);}
    }else if(notice){notice.el.remove();rows.delete('\u0000empty');}
    for(const c of s.calendars){const r=row(c,byKey.get(c.key),read);if(!r.el.parentNode)div.append(r.el);}
    // Переставляем только если фактический порядок узлов разошёлся с ответом: перемещение узла сохраняет его.
    const seq=s.calendars.map(c=>rows.get(c.key).el),cur=Array.from(div.children);
    if(cur.length!==seq.length||cur.some((el,i)=>el!==seq[i])){const active=refocus();for(const el of seq)div.append(el);keepFocus(active);}
  }
    const ob=$('orphans');if(ob){
      const listFailed=inv?.inventoryError==='list-failed';
      const orphans=!listFailed&&Array.isArray(inv?.orphans)?inv.orphans:null,list=orphans??[],keep=new Set(list.map(o=>'\u0000orphan:'+o.file));
      let retained=false;
      for(const [key,r] of rows)if(key.startsWith('\u0000orphan:')){
        if(listFailed||inventoryFailure){if(r.el.parentNode===ob)retained=true;}
        else if(!keep.has(key)){r.el.remove();rows.delete(key);}
      }
      const hint=rows.get('\u0000orphanempty');
      if(!list.length){
        const tail=retained?' Показаны строки из последнего успешного чтения.':'';
        const text=listFailed?'Не удалось прочитать список лишних файлов при этом обновлении.'+tail:
          inventoryFailure?inventoryFailure+tail+(retained?' Данные могут быть устаревшими.':''):(orphans?'Лишних файлов в каталоге локальных данных нет.':'Список лишних файлов недоступен.');
        const el=hint?.el??document.createElement('p');if(el.textContent!==text)el.textContent=text;
        if(!hint){rows.set('\u0000orphanempty',{el});ob.append(el);}
      }
      else{if(hint){hint.el.remove();rows.delete('\u0000orphanempty');}
        for(const o of list){const r=orphanRow(o);if(!r.el.parentNode)ob.append(r.el);}
        const order=list.map(o=>rows.get('\u0000orphan:'+o.file).el),now=Array.from(ob.children);
        if(now.length!==order.length||now.some((el,i)=>el!==order[i])){const active=refocus();for(const el of order)ob.append(el);keepFocus(active);}}
    }
}
{
  const list=$('orphans'),parent=list?.parentNode;
  if(parent){const hint=document.createElement('p');hint.textContent='Без повторной отправки можно проверить чтением только ожидающие операции, показанные в списке встреч.';parent.insertBefore(hint,list);}
}
const save=$('save');if(save)save.onclick=()=>call(async()=>{const endpoint=$('endpoint'),domains=$('domains'),auth=$('auth');if(!endpoint||!domains||!auth)return;await api.configure(endpoint.value,domains.value,auth.value);first=true;});update().catch(e=>setText('message',e.message));setInterval(()=>update().catch(e=>setText('message','Не удалось обновить состояние: '+e.message)),4000);
