/* PersonalFileCheck(opened, confirmed, attachmentId) -> boolean.
 * Доверенный источник отдельно подтверждает личное событие, привязку ящика,
 * свежесть второго снимка и полноту списка без пропусков и подстановок.
 * Снимок: {personal:true, mailboxKey, itemId, changeKey, complete:true,
 *   attachments:[{id, kind, inline, name, size, type}]}.
 * attachmentInfo карточки содержит лишь partial и files[{name,size}]:
 * даже partial:false не подтверждает ID, вид, IsInline и MIME-тип. */
var PersonalFileCheck = (() => {
  'use strict';
  const binding = ['mailboxKey','itemId','changeKey'];
  const snapshot = [...binding,'personal','complete','attachments'];
  const fields = ['id','kind','inline','name','size','type'];
  const record = (obj, keys) => obj !== null && typeof obj === 'object' && !Array.isArray(obj) &&
    Reflect.ownKeys(obj).length === keys.length && keys.every(k =>
      Object.hasOwn(Object.getOwnPropertyDescriptor(obj,k) || {}, 'value'));
  const text = (s, max) => typeof s === 'string' && s.length > 0 && s.length <= max && s === s.trim() &&
    !/[\x00-\x1f\x7f\ufffe\uffff\p{Bidi_Control}\p{Surrogate}]/u.test(s);
  const ref = s => text(s,4096) && !/\s/.test(s);
  // Границы и синтаксис MIME из MeetingWire; сравнение без нормализации.
  const mime = /^[\w!#$%&'*+.^`|~-]+\/[\w!#$%&'*+.^`|~-]+(?: *; *[\w!#$%&'*+.^`|~-]+=(?:[\w!#$%&'*+.^`|~-]+|"[\x20-\x21\x23-\x5b\x5d-\x7e]*"))*$/;

  function inspect(s, id) {
    if (!record(s,snapshot) || s.personal !== true || s.complete !== true || !binding.every(k => ref(s[k]))) return null;
    const rows = s.attachments;
    if (!Array.isArray(rows) || rows.length > 20) return null;
    const seen = new Set();
    let match = null;
    for (let i = 0; i < rows.length; i++) {
      const row = Object.getOwnPropertyDescriptor(rows,i)?.value;
      if (!record(row,fields) || !ref(row.id) || seen.has(row.id) ||
          !['file','item'].includes(row.kind) || typeof row.inline !== 'boolean' ||
          !text(row.name,255) || !text(row.type,255) || !mime.test(row.type) ||
          !Number.isSafeInteger(row.size) || row.size < 0 || row.size > 52428800) return null;
      seen.add(row.id);
      if (row.id === id && row.kind === 'file' && !row.inline) match = row;
    }
    return {match};
  }

  function check(opened, confirmed, id) {
    try {
      if (!ref(id) || opened === confirmed) return false;
      const a = inspect(opened,id)?.match, b = inspect(confirmed,id)?.match;
      return !!a && !!b && binding.every(k => opened[k] === confirmed[k]) && fields.every(k => a[k] === b[k]);
    } catch { return false; }
  }
  check.validSnapshot = s => {
    try { return inspect(s) !== null; } catch { return false; }
  };
  return check;
})();
