/* source() — доверенный источник PersonalFileRecheck с полем snapshot:
 * тот же проверенный полный снимок до смены поколения. Индекс локален
 * для открытия; подпись только для текста, совпадение не даёт прав. */
var PersonalFileChoice = function (source, getItem, parser, getAttachment, confirmSnapshot) {
  'use strict';
  let active;
  const revoke = () => { active = null; };
  const value = (obj,k) => Object.getOwnPropertyDescriptor(obj,k)?.value;
  const copy = obj => Object.create(null,Object.getOwnPropertyDescriptors(obj));
  function label(name) {
    const leaf = name.normalize('NFKC').replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu,'').split(/[\\/]/).pop();
    return leaf.replace(/[<>:"|?*]/g,'_').trim().replace(/^[. ]+|[. ]+$/g,'') || 'вложение';
  }
  function open() {
    const token = active = {};
    try {
      const proof = source(), snapshot = value(proof,'snapshot'), generation = value(proof,'generation');
      if (!Number.isSafeInteger(generation) || generation < 0 || !PersonalFileCheck.validSnapshot(snapshot)) return null;
      const rows = value(snapshot,'attachments');
      const originals = Array.from({length:rows.length},(_,i)=>value(rows,i));

      const saved = originals.map(copy), choices = saved.filter(r=>r.kind==='file' && !r.inline);
      const keys = ['mailboxKey','itemId','changeKey','personal','complete'];
      const binding = keys.map(k=>snapshot[k]);
      function current(p) {
        return active===token && value(p,'canRead')===true && value(p,'generation')===generation &&
          value(p,'snapshot')===snapshot && value(snapshot,'attachments')===rows && rows.length===saved.length &&
          keys.every((k,i)=>value(p,k)===binding[i] && value(snapshot,k)===binding[i]) &&
          PersonalFileCheck.validSnapshot(snapshot) && saved.every((r,i)=>
            rows[i]===originals[i] && Reflect.ownKeys(r).every(k=>rows[i][k]===r[k]));
      }
      if (!current(proof)) return null;
      function currentProof() {
        const p = source();
        return current(p) ? p : null;
      }
      function validIndex(index) {
        return active===token && Number.isInteger(index) && index>=0 && index<choices.length;
      }
      async function compare(index) {
        if (!validIndex(index)) return false;
        try {
          const same = await PersonalFileRecheck(snapshot,choices[index].id,currentProof,getItem,parser,confirmSnapshot);
          return same === true && currentProof() !== null;
        } catch { return false; }
      }
      async function read(index) {
        if (!validIndex(index)) return null;
        try {
          const result = await PersonalFileRead(snapshot,choices[index].id,generation,currentProof,getItem,getAttachment,parser,confirmSnapshot);
          return result && currentProof() ? result : null;
        } catch { return null; }
      }
      const files = choices.map(({name,size})=>Object.freeze({name:label(name),size}));
      const view = {files:Object.freeze(files),compare};
      if (typeof getAttachment==='function') view.read = read;
      return Object.freeze(view);
    } catch { return null; }
  }
  return Object.freeze({open,revoke});
};
