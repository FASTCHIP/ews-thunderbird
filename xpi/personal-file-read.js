/* generation сохраняется при открытии, не берётся из текущего состояния.
 * source() — как в PersonalFileRecheck. Оба транспорта синтетические,
 * без кеша. Результат: {name,type,size,base64} либо null. */
var PersonalFileRead = async function (opened, id, generation, source, getItem, getAttachment, parser, confirmSnapshot) {
  'use strict';
  try {
    if (!Number.isSafeInteger(generation) || generation < 0 || !PersonalFileCheck.validSnapshot(opened)) return null;
    const {mailboxKey,itemId,changeKey,attachments} = opened;
    const binding = {mailboxKey,itemId,changeKey,personal:true,complete:true};
    const saved = {...binding,attachments:Array.from({length:attachments.length},(_,i) =>
      Object.create(null,Object.getOwnPropertyDescriptors(attachments[i])))};
    if (!PersonalFileCheck(opened,saved,id)) return null;

    const expected = {...binding,generation,canRead:true};
    function current() {
      const proof = source();
      return Object.keys(expected).every(k => Object.getOwnPropertyDescriptor(proof,k)?.value === expected[k]) &&
        PersonalFileCheck(opened,saved,id) ? expected : null;
    }
    // Recheck проверяет источник до GetItem и до разбора. После разбора
    // заново сверяем выбор и поколение непосредственно перед отправкой.
    if (await PersonalFileRecheck(saved,id,current,getItem,parser,confirmSnapshot) !== true) return null;
    const item = {id:itemId,attachments:{listed:saved.attachments}};
    const query = MeetingWire.attachmentRequest(item,id);
    if (!current()) return null;
    const xml = await getAttachment(query);
    if (!current()) return null;
    // Сохраняем DOM только при разборе в MeetingWire, после его проверки размера XML.
    let doc;
    const result = MeetingWire.parseAttachment({parseFromString(text,type) {
      doc = parser.parseFromString(text,type);
      return doc;
    }},xml,item,id);
    const {one,kids,soap,m,t} = Ews;
    const body = one(doc.documentElement,soap,'Body');
    const messages = one(one(body,m,'GetAttachmentResponse'),m,'ResponseMessages');
    const message = one(messages,m,'GetAttachmentResponseMessage');
    const file = one(one(message,m,'Attachments'),t,'FileAttachment');
    const version = one(file,t,'AttachmentId').getAttribute('RootItemChangeKey');
    if (version !== null && version !== changeKey) return null;
    const inline = kids(file,t,'IsInline');
    if (inline.length > 1 || (inline.length && !['false','0'].includes(inline[0].textContent.trim()))) return null;
    const selected = saved.attachments.find(row => row.id === id);
    return current() && result.name === selected.name && result.type === selected.type ? result : null;
  } catch { return null; }
};
