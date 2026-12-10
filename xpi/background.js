const galBooks=new Map();let bookQueue=Promise.resolve();
function syncBooks(){bookQueue=bookQueue.catch(()=>{}).then(async()=>{const {calendars}=await browser.ewsReader.inspect(),wanted=new Set(calendars.map(c=>c.key)),provider=browser.addressBooks.provider.onSearchRequest;
 for(const [key,cb] of galBooks)if(!wanted.has(key)){provider.removeListener(cb);galBooks.delete(key);}
 for(const c of calendars){if(galBooks.has(c.key))continue;const hash=c.key.split('/').pop();if(!/^[a-f0-9]{64}$/.test(hash))continue;const id='ews-gal-'+hash;
 const cb=async(node,text)=>{if(node?.id!==id||typeof text!=='string'||text.trim().length<2)return {results:[],isCompleteResult:false};const r=await browser.ewsReader.nativeDirectorySearch(c.key,id,text);return {results:r.items.map(p=>({DisplayName:p.name,PrimaryEmail:p.email,FirstName:p.first,LastName:p.last,Department:p.department,JobTitle:p.job})),isCompleteResult:r.complete};};
 provider.addListener(cb,{id,addressBookName:'Адресная книга Exchange — '+c.mail,isSecure:true});galBooks.set(c.key,cb);}}).catch(()=>console.error('EWS: не удалось обновить список адресных книг'));return bookQueue;}
browser.ewsReader.onBindingsChanged.addListener(syncBooks);browser.ewsReader.start().then(syncBooks).catch(()=>console.error('EWS: не удалось запустить провайдер календаря'));
const meetingContexts=new Map();
function openMeetings(){return browser.tabs.create({url:browser.runtime.getURL('meetings.html')});}
browser.browserAction.onClicked.addListener(()=>openMeetings());
browser.messageDisplayAction.onClicked.addListener(async tab=>{
  let context;try{const message=await browser.messageDisplay.getDisplayedMessage(tab.id);
    if(!message?.folder?.accountId||!message.headerMessageId)throw Error('Нужно открыть письмо из корпоративного почтового ящика.');
    context={account:message.folder.accountId,header:message.headerMessageId};
  }catch(e){context={error:e.message};}
  const key=crypto.randomUUID();for(const [k,v] of meetingContexts)if(v.until<Date.now())meetingContexts.delete(k);meetingContexts.set(key,{...context,until:Date.now()+5*60000});
  await browser.tabs.create({url:browser.runtime.getURL('meetings.html')+'#mail-'+key});
});
browser.runtime.onMessage.addListener((msg,sender)=>{if(msg?.type!=='exchange-mail-context'||!sender.url?.startsWith(browser.runtime.getURL('meetings.html'))||sender.id!==browser.runtime.id)return undefined;const c=meetingContexts.get(msg.key);meetingContexts.delete(msg.key);return Promise.resolve(c&&c.until>Date.now()?c:{error:'Откройте приглашение снова из его письма.'});});
