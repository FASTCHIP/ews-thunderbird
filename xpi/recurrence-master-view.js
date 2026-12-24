// Контекст карточки проверен независимо от двух ответов серии.
var RecurrenceMasterView = (() => {
  'use strict';
  const present=v=>typeof v==='string'&&v.trim().length>0;
  function scalar(item,tag){
    const fields=Array.from(item.children).filter(el=>el.localName===tag),el=fields[0];
    if(fields.length!==1||el.namespaceURI!==Ews.t||el.children.length)return null;
    const nil=el.getAttributeNS?.('http://www.w3.org/2001/XMLSchema-instance','nil')??el.getAttribute('xsi:nil');
    return nil==null||['false','0'].includes(nil.trim())?el.textContent:null;
  }
  function utc(value){
    const p=/^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.(\d{1,7}))?(?:Z|\+00:00)$/.exec(value);
    if(!p||p[1].startsWith('0000-'))return null;
    const date=new Date(p[1]+'Z');
    if(!Number.isFinite(date.getTime())||date.toISOString().slice(0,19)!==p[1])return null;
    return p[1]+'.'+(p[2]||'').padEnd(7,'0');
  }
  function read(parser,xml,instance=false){
    const {one,soap,m,t}=Ews;
    let item;
    function parseFromString(source,type){
      const doc=parser.parseFromString(source,type),path=[doc.documentElement];
      for(const [ns,tag] of [[soap,'Body'],[m,'GetItemResponse'],[m,'ResponseMessages'],
        [m,'GetItemResponseMessage'],[m,'Items'],[t,'CalendarItem']])path.push(one(path.at(-1),ns,tag));
      item=path.at(-1);
      if(!instance)return doc;
      const rid=scalar(item,'RecurrenceId');
      if(!utc(rid)||!rid.endsWith('+00:00'))return doc;
      // Только для series подменяем ветку до проверенного поля, не меняя исходный DOM.
      let child=one(item,t,'RecurrenceId');
      let view={localName:'RecurrenceId',namespaceURI:t,children:[],textContent:rid.slice(0,-6)+'Z'};
      for(const parent of path.reverse()){
        view={localName:parent.localName,namespaceURI:parent.namespaceURI,
          getAttribute:parent.getAttribute.bind(parent),
          children:Array.from(parent.children,el=>el===child?view:el)};
        child=parent;
      }
      return {documentElement:view};
    }
    const row=MeetingWire.series({parseFromString},xml);
    return {row,item};
  }
  function valid({row,item},owner,folder){
    return present(row.ck)&&row.folder===folder&&row.organizer===owner&&
      scalar(item,'IsMeeting')==='true'&&scalar(item,'IsCancelled')==='false'&&
      scalar(item,'IsAllDayEvent')==='false';
  }
  function matches(row,d){
    return row.id===d.id&&row.ck===d.ck&&row.itemType===d.type&&row.uid===d.uid&&
      row.folder===d.folder&&row.organizer===d.org&&d.mine==='Organizer'&&
      d.sent===true&&d.meeting===true&&d.cancelled===false&&d.allDay===false;
  }
  function once(next){
    return value=>{
      const run=next;next=null;
      try{return run?run(value):null;}catch{return null;}
    };
  }
  // Только для отображения: проекция не даёт разрешения на действия с серией.
  function begin(parser,rowXml,card){
    try{
      const {owner,folder,detail}=card;
      if(!present(owner)||!present(folder)||!present(detail.uid)||
        !['Occurrence','Exception'].includes(detail.type))return null;
      const instance=read(parser,rowXml,true),{row}=instance,{seriesId}=row;
      const rid=scalar(instance.item,'RecurrenceId'),slot=utc(rid);
      const actual=utc(scalar(instance.item,'Start')),actualEnd=utc(scalar(instance.item,'End'));
      if(!valid(instance,owner,folder)||!matches(row,detail)||!present(seriesId)||seriesId===row.id||
        !slot||!actual||!actualEnd||actual>=actualEnd)return null;
      const readMaster=once(xml=>{
        const response=read(parser,xml),{row:master,item}=response;
        if(!valid(response,owner,folder)||master.id!==seriesId||master.uid!==row.uid||
          master.itemType!=='RecurringMaster'||!master.recurrence)return null;
        const start=utc(scalar(item,'Start')),end=utc(scalar(item,'End'));
        if(!start||!end||start>=end)return null;
        // Пропуск относится к исходному слоту, а не к фактическому началу переноса.
        for(const box of Ews.kids(item,Ews.t,'DeletedOccurrences')){
          if(Ews.kids(box,Ews.t,'DeletedOccurrence').some(el=>utc(scalar(el,'Start'))===slot))return null;
        }
        // Только явное противоречие для выбранного слота, не отсутствие подтверждения.
        if(row.itemType==='Exception'||actual!==slot){
          for(const box of Ews.kids(item,Ews.t,'ModifiedOccurrences')){
            for(const el of Ews.kids(box,Ews.t,'Occurrence')){
              if(utc(scalar(el,'OriginalStart'))!==slot)continue;
              const reported=utc(scalar(el,'Start'));
              if(!reported)continue;
              if(reported!==actual)return null;
              const reportedEnd=utc(scalar(el,'End'));
              if(reportedEnd&&reportedEnd!==actualEnd)return null;
            }
          }
        }
        return once(d=>{
          if(!matches(master,d))return null;
          const preferred=row.itemType==='Exception'?[rid]:[];
          const text=typeof card.expanded==='function'?
            RecurrenceExceptions.summary(item,preferred[0],card.expanded):RecurrenceExceptions.summary(item,...preferred);
          return {row,master,text};
        });
      });
      return Object.freeze({seriesId,readMaster});
    }catch{return null;}
  }
  function project(parser,rowXml,masterXml,card){
    try{
      const {detail,masterDetail}=card;
      if(detail.uid!==masterDetail.uid||masterDetail.type!=='RecurringMaster'||detail.id===masterDetail.id)return null;
      const step=begin(parser,rowXml,card);
      if(!step||step.seriesId!==masterDetail.id)return null;
      return step.readMaster(masterXml)?.(masterDetail)??null;
    }catch{return null;}
  }
  function summary(parser,rowXml,masterXml,card){
    return project(parser,rowXml,masterXml,card)?.text??null;
  }
  function directSummary(parser,masterXml,card){
    try{
      const {owner,folder,detail}=card;
      if(detail.type!=='RecurringMaster'||!present(owner)||!present(folder)||
        !present(detail.id)||!present(detail.uid)||!present(detail.ck))return null;
      const response=read(parser,masterXml),{row,item}=response;
      if(!valid(response,owner,folder)||!matches(row,detail)||!row.recurrence)return null;
      const start=utc(scalar(item,'Start')),end=utc(scalar(item,'End'));
      if(!start||!end||start>=end)return null;
      return typeof card.expanded==='function'?RecurrenceExceptions.summary(item,undefined,card.expanded):RecurrenceExceptions.summary(item);
    }catch{return null;}
  }
  // Изолированное чтение для отображения, без проверки прав на действия.
  async function load(parser,card,io){
    try{
      const {detail}=card;
      if(!['Occurrence','Exception'].includes(detail.type)||!present(detail.id)||
        detail.allDay!==false||detail.meeting!==true||detail.sent!==true||detail.cancelled!==false)return null;
      const get=id=>io.read('GetItem',MeetingWire.seriesRequest(id));
      const check=()=>{if(io.checkCurrent()===false)throw Error('IdentityChanged');};
      let xml,d;
      check();
      try{xml=await get(detail.id);}finally{check();}
      const step=begin(parser,xml,card);
      if(!step)return null;
      check();
      try{xml=await get(step.seriesId);}finally{check();}
      const finish=step.readMaster(xml);
      if(!finish)return null;
      check();
      try{d=await io.orgDetail(step.seriesId);}finally{check();}
      return finish(d);
    }catch{return null;}
  }
  return Object.freeze({summary,project,begin,load,directSummary});
})();
