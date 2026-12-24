/* Только для внутреннего источника: до вызова он проверил успешный GetItem,
 * единственный личный CalendarItem, принадлежность ящику, версию и полноту
 * списка без подстановок. Для подтверждения нужен новый свежий ответ.
 * source — результат этих проверок, не параметры запроса или данные карточки.
 * Принимается минимальная форма метаданных; любое отклонение даёт null. */
var PersonalFileMetadata = (() => {
  'use strict';
  const t = 'http://schemas.microsoft.com/exchange/services/2006/types';
  const text = (s,max) => typeof s === 'string' && s.length > 0 && s.length <= max && s === s.trim() &&
    !/[\x00-\x1f\x7f\ufffe\uffff\p{Bidi_Control}\p{Surrogate}]/u.test(s);
  const ref = s => text(s,4096) && !/\s/.test(s);
  // Тот же синтаксис, что в PersonalFileCheck; значения не нормализуем.
  const mime = /^[\w!#$%&'*+.^`|~-]+\/[\w!#$%&'*+.^`|~-]+(?: *; *[\w!#$%&'*+.^`|~-]+=(?:[\w!#$%&'*+.^`|~-]+|"[\x20-\x21\x23-\x5b\x5d-\x7e]*"))*$/;
  function requireValid(ok) { if (!ok) throw new Error(); }
  function present(node, structural) {
    const nil = node.getAttributeNS?.('http://www.w3.org/2001/XMLSchema-instance','nil');
    requireValid(nil == null || nil === 'false' || nil === '0');
    if (structural) for (const n of node.childNodes ?? []) {
      if (n.nodeType === 3 || n.nodeType === 4) requireValid(!/[^ \t\r\n]/.test(n.textContent));
    }
  }
  function fields(node, names) {
    present(node,true);
    const result = Object.create(null);
    for (const child of node.children) {
      const key = child.localName;
      requireValid(child.namespaceURI === t && names.includes(key) && !result[key]);
      present(child,key === 'Attachments' || key === 'ItemId' || key === 'AttachmentId');
      if (key !== 'Attachments') requireValid(child.children.length === 0);
      result[key] = child;
    }
    return result;
  }
  function flag(node) {
    const value = node.textContent;
    requireValid(value === 'true' || value === 'false');
    return value === 'true';
  }
  function attachment(node, seen, inlineMap) {
    requireValid(node.namespaceURI === t && ['FileAttachment','ItemAttachment'].includes(node.localName));
    const f = fields(node,['AttachmentId','Name','ContentType','Size','IsInline',...(inlineMap?['ContentId']:[])]);
    const id = f.AttachmentId.getAttribute('Id'), name = f.Name.textContent, type = f.ContentType.textContent;
    const raw = f.Size.textContent;
    requireValid(ref(id) && !seen.has(id) && text(name,255) && text(type,255) && mime.test(type));
    requireValid(typeof raw === 'string' && /^(0|[1-9]\d{0,7})$/.test(raw) && Number(raw) <= 52428800);
    if(inlineMap){
      const inline=flag(f.IsInline),cid=f.ContentId?.textContent;
      if(inline){
        requireValid(node.localName==='FileAttachment'&&typeof cid==='string'&&/^[a-zA-Z0-9._+@-]{1,255}$/.test(cid));
        requireValid(![...inlineMap.values()].some(other=>other.toLowerCase()===cid.toLowerCase()));
        inlineMap.set(id,cid);
      }else requireValid(!f.ContentId);
    }
    seen.add(id);
    return {id, kind:node.localName === 'FileAttachment' ? 'file' : 'item', inline:flag(f.IsInline), name, size:Number(raw), type};
  }
  return function project(item, source, inlineMap=null) {
    try {
      const value = k => Object.getOwnPropertyDescriptor(source,k)?.value;
      const mailboxKey = value('mailboxKey');
      if (value('personal') !== true || value('complete') !== true || !ref(mailboxKey) ||
          item.namespaceURI !== t || item.localName !== 'CalendarItem') return null;
      const f = fields(item,['ItemId','HasAttachments','Attachments']);
      const itemId = f.ItemId.getAttribute('Id'), changeKey = f.ItemId.getAttribute('ChangeKey');
      if (!ref(itemId) || !ref(changeKey) || itemId !== value('itemId') || changeKey !== value('changeKey')) return null;
      const rows = f.Attachments ? f.Attachments.children : [];
      if (rows.length > 20 || flag(f.HasAttachments) !== (rows.length > 0)) return null;
      const seen = new Set(), attachments = Array.from(rows,node => attachment(node,seen,inlineMap));
      return {personal:true, mailboxKey, itemId, changeKey, complete:true, attachments};
    } catch { return null; }
  };
})();
