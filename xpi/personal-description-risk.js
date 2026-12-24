/* Только причины предупреждения при просмотре. Пустой список по вложениям
 * не подтверждает формат описания и не даёт разрешения на изменение.
 * mode — запрошенный BodyType, node — прямой t:Body того же CalendarItem,
 * view — результат personalDescriptionRead (Best) или personalRead (Text),
 * при отказе проекции — null. Атрибуты не восстанавливаем из description. */
var PersonalDescriptionRisk = (() => {
  'use strict';
  const value = (obj,key) => Object.getOwnPropertyDescriptor(obj,key)?.value;
  function body(mode,node,view) {
    if (node == null) return ['body-missing'];
    try {
      const nil = node.getAttributeNS?.('http://www.w3.org/2001/XMLSchema-instance','nil');
      if (node.namespaceURI !== Ews.t || node.localName !== 'Body' || node.children.length ||
          (nil != null && nil !== 'false' && nil !== '0')) return ['body-unverified'];
      const type = node.getAttribute('BodyType'), flag = node.getAttribute('IsTruncated');
      const reasons = [];
      if (type === 'HTML') reasons.push('html');
      else if (type !== 'Text') reasons.push('format-unknown');
      else reasons.push(mode === 'Text' ? 'text-projection' : 'source-format-unknown');
      if (flag === 'true' || flag === '1') reasons.push('truncated');
      else if (flag !== 'false' && flag !== '0') reasons.push('completeness-unknown');
      const description = view == null ? undefined : value(view,'description');
      if (!['Best','Text'].includes(mode) || type !== 'Text' || typeof description !== 'string' ||
          description !== node.textContent) reasons.push('body-unverified');
      return reasons;
    } catch { return ['body-unverified']; }
  }

  // source — независимая привязка просмотра; snapshot — PersonalFileMetadata,
  // не attachmentInfo карточки, где нет признаков вида и встраивания.
  function attachments(source,snapshot) {
    try {
      if (value(source,'personal') !== true || value(source,'complete') !== true ||
          !PersonalFileCheck.validSnapshot(snapshot) ||
          !['mailboxKey','itemId','changeKey'].every(k => value(source,k) === snapshot[k]))
        return ['attachments-unknown'];
      let inline = false, item = false;
      for (let i = 0; i < snapshot.attachments.length; i++) {
        const row = snapshot.attachments[i];
        if (row.inline) inline = true;
        if (row.kind === 'item') item = true;
      }
      const reasons = [];
      if (inline) reasons.push('inline-attachment');
      if (item) reasons.push('item-attachment');
      return reasons;
    } catch { return ['attachments-unknown']; }
  }
  // Только сравнение двух полностью прочитанных снимков, без разрешения на запись.
  // Текстовая проекция не заменяет исходный формат и карту встроенных частей.
  function captureBytes(first,sha256) {
    if (typeof sha256 !== 'function') return null;
    function digest(bytes,limit) {
      if (!ArrayBuffer.isView(bytes) || Reflect.get(Uint8Array.prototype,Symbol.toStringTag,bytes) !== 'Uint8Array' ||
          bytes.byteLength > limit) return null;
      const hash = sha256(new Uint8Array(bytes));
      return typeof hash === 'string' && /^[a-f0-9]{64}$/.test(hash) ? hash : null;
    }
    function sample(event,expected) {
      try {
        const proof=value(event,'proof'), snapshot=value(proof,'snapshot');
        if (value(proof,'canRead') !== true || attachments(proof,snapshot).some(s=>s!=='inline-attachment')) return null;
        const ids=['owner','folderId','mailboxKey','itemId'].map(k=>value(proof,k));
        const generation=value(proof,'generation');
        if (ids.some(s=>typeof s!=='string'||!s||s.trim()!==s||s.length>4096||/[\x00-\x1f\x7f]/.test(s)) ||
            !Number.isSafeInteger(generation) || generation<0) return null;
        const key=JSON.stringify([...ids,generation]);
        if (expected && key!==expected) return null;
        const native=value(event,'native'), format=value(native,'format'), bytes=value(event,'bytes');
        if (value(native,'complete')!==true || !['Text','HTML','RTF'].includes(format) ||
            !bytes || typeof bytes!=='object' || Array.isArray(bytes) ||
            Reflect.ownKeys(bytes).length!==snapshot.attachments.length) return null;
        const parts=Object.hasOwn(native,'contentIds') ? value(native,'contentIds') : {};
        if (!parts || typeof parts!=='object' || Array.isArray(parts)) return null;
        const bodyHash=digest(value(native,'bytes'),16777216);
        if (!bodyHash) return null;
        const rows=[],seen=new Set();let total=0;
        for (const {id,kind,inline,name,size,type} of snapshot.attachments) {
          const bytesForFile=value(bytes,id);
          if (kind!=='file' || (total+=size)>104857600 || bytesForFile?.byteLength!==size) return null;
          const hash=digest(bytesForFile,size);
          if (!hash) return null;
          let cid=null;
          if (inline) {
            cid=value(parts,id);
            if (typeof cid!=='string' || !/^[^\s\x00-\x1f\x7f<>]{1,1024}$/.test(cid) || seen.has(cid)) return null;
            seen.add(cid);
          }
          rows.push([id,name,type,size,inline,cid,hash]);
        }
        if (Reflect.ownKeys(parts).length!==seen.size) return null;
        return {key,signature:JSON.stringify([format,bodyHash,rows])};
      } catch { return null; }
    }
    const before=sample(first);
    if (!before) return null;
    return next=>{
      const after=sample(next,before.key);
      if (!after) return 'unknown';
      return before.signature===after.signature ? 'same' : 'changed';
    };
  }
  return Object.freeze({body,attachments,captureBytes});
})();
