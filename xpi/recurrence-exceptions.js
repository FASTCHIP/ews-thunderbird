// Доверенный DOM мастера. Для каждого списка null — нет полных данных, [] — явно пуст.
var RecurrenceExceptions = (() => {
  'use strict';
  const t='http://schemas.microsoft.com/exchange/services/2006/types';
  const xsi='http://www.w3.org/2001/XMLSchema-instance';
  function valid(el){
    const nil=el?.getAttributeNS?.(xsi,'nil');
    return el?.namespaceURI===t&&(nil==null||['0','false'].includes(nil.trim()));
  }
  function unique(parent,name){
    const matches=Array.from(parent.children).filter(el=>el.localName===name);
    return matches.length===1&&valid(matches[0])?matches[0]:null;
  }
  function container(el){
    const nonSpace=/[^ \t\r\n]/;
    if(!el.children.length)return !nonSpace.test(el.textContent);
    for(const n of el.childNodes??[]){
      if((n.nodeType===3||n.nodeType===4)&&nonSpace.test(n.textContent))return false;
    }
    return true;
  }
  function utc(value){
    const p=/^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(\.\d{1,7})?(?:Z|\+00:00)$/.exec(value);
    if(!p||p[1].startsWith('0000-'))return null;
    const date=new Date(p[1]+'Z');
    if(!Number.isFinite(date.getTime())||date.toISOString().slice(0,19)!==p[1])return null;
    return p[1]+(p[2]||'')+'Z';
  }
  // Ключ слота не зависит от переноса и сохраняет все семь знаков дробной части.
  function slot(value){
    return value.slice(0,-1).padEnd(20,'.').padEnd(27,'0');
  }
  function list(item,modified){
    const box=unique(item,modified?'ModifiedOccurrences':'DeletedOccurrences');
    if(!box||box.children.length>50||!container(box))return null;
    const result=[],seen=new Set();
    const allowed=modified?['OriginalStart','Start','End','ItemId']:['Start'];
    for(const row of box.children){
      if(!valid(row)||row.localName!==(modified?'Occurrence':'DeletedOccurrence')||!container(row))return null;
      const fields=Object.create(null);
      for(const el of row.children){
        const name=el.localName;
        if(!valid(el)||!allowed.includes(name)||fields[name]||el.children.length)return null;
        fields[name]=el;
      }
      const start=utc(fields.Start?.textContent);
      const originalStart=modified?utc(fields.OriginalStart?.textContent):start;
      if(!start||!originalStart)return null;
      if(modified&&fields.End){
        const end=utc(fields.End.textContent);
        if(!end||slot(end)<=slot(start))return null;
      }
      const key=slot(originalStart);
      if(seen.has(key))return null;
      seen.add(key);
      result.push(modified?{originalStart,start}:{start});
    }
    return result;
  }
  function read(item){
    const type=valid(item)&&item.localName==='CalendarItem'&&unique(item,'CalendarItemType');
    if(!type||type.children.length||type.textContent!=='RecurringMaster')return {modified:null,deleted:null};
    const modified=list(item,true),deleted=list(item,false);
    if(modified&&deleted){
      const skipped=new Set(deleted.map(({start})=>slot(start)));
      if(modified.some(({originalStart})=>skipped.has(slot(originalStart))))return {modified:null,deleted:null};
    }
    return {modified,deleted};
  }
  function summary(item,preferredOriginalUtc,expanded){
    const {modified,deleted}=read(item),limit=3;
    if(modified?.length>limit&&typeof preferredOriginalUtc==='string'){
      const preferred=utc(preferredOriginalUtc);
      if(preferred){
        const key=slot(preferred);
        const index=modified.findIndex(r=>slot(r.originalStart)===key);
        if(index>=limit)modified.unshift(modified.splice(index,1)[0]);
      }
    }
    const time=value=>value.slice(0,-1).replace('T',' ')+' UTC';
    function formatDates(max){
      function section(rows,label,format){
        if(!rows)return label+': неизвестно';
        if(!rows.length)return label+': нет';
        const text=rows.slice(0,max).map(format).join('\n');
        return rows.length>max?text+` (ещё: ${rows.length-max})`:text;
      }
      return section(modified,'Изменения',r=>`Изменение: ${time(r.originalStart)} → ${time(r.start)}`)+'\n'+
        section(deleted,'Пропуски',r=>`Пропуск: ${time(r.start)}`);
    }
    // Тот же проверенный снимок (до 50 строк на список), без выдачи XML или ID.
    if(typeof expanded==='function'&&(modified?.length>limit||deleted?.length>limit))expanded(formatDates(50));
    return formatDates(limit);
  }
  return Object.freeze({read,summary});
})();
