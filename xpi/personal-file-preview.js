/* Локальный сеанс эмулятора. Доверенный source() подтверждает существующее
 * личное событие, права и свежесть полного снимка PersonalFileCheck без CID.
 * Поколение не используется повторно. Индекс относится только к этому снимку.
 * Для добавления нужны {kind,inline,name,type,bytes:Uint8Array}; содержимое
 * не сохраняется: отмена закрывает сеанс, откатывать данные не требуется. */
var PersonalFilePreview = function (binding, source) {
  'use strict';
  const value = (obj,key) => Object.getOwnPropertyDescriptor(obj,key)?.value;
  const limit = 52428800;
  const fields = ['id','kind','inline','name','size','type'];
  const ordinary = row => row.kind==='file' && row.inline===false &&
    !('cid' in row || 'contentId' in row) && !row.type.split(';')[0].includes('*');
  function label({name,size}) {
    const leaf = name.normalize('NFKC').replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu,'').split(/[\\/]/).pop();
    return Object.freeze({name:leaf.replace(/[<>:"|?*]/g,'_').trim().replace(/^[. ]+|[. ]+$/g,'') || 'вложение',size});
  }
  try {
    const expected = {personal:true,complete:true,canRead:true,canModify:true};
    const bindingKeys = ['mailboxKey','itemId','changeKey','generation'];
    for (const k of bindingKeys) expected[k] = value(binding,k);
    if (!Number.isSafeInteger(expected.generation) || expected.generation<0) return null;
    // Отсутствие поля тоже фиксируем: старый хост не должен менять контракт в ходе показа.
    const context = {owner:null,folderId:null};
    for (const k of Object.keys(context)) {
      if (!(k in binding)) continue;
      const id = value(binding,k);
      if (typeof id!=='string' || !id || id.length>4096 ||
          /[\s\x00-\x1f\x7f\ufffe\uffff\p{Bidi_Control}\p{Surrogate}]/u.test(id)) return null;
      context[k] = id;
    }
    const matches = obj => Object.keys(context).every(k=>context[k]===null ?
      !(k in obj) : value(obj,k)===context[k]);
    const validSnapshot = s => PersonalFileCheck.validSnapshot(s) &&
      ['mailboxKey','itemId','changeKey'].every(k=>value(s,k)===expected[k]);
    const files = rows => Array.from({length:rows.length},(_,i)=>value(rows,i));
    const copy = row => Object.fromEntries(fields.map(k=>[k,value(row,k)]));
    const same = (file,row) => ordinary(file) && fields.every(k=>value(file,k)===row[k]);
    // Сохраняем значения карточки до первого вызова source, а не только ссылку.
    const hasReference = 'referenceSnapshot' in binding;
    const reference = value(binding,'referenceSnapshot');
    if (hasReference && !validSnapshot(reference)) return null;
    const baseline = hasReference ? files(reference.attachments).map(copy) : null;
    const proof = source(), snapshot = value(proof,'snapshot');
    function matchesReference() {
      if (!hasReference) return !('referenceSnapshot' in binding);
      if (value(binding,'referenceSnapshot')!==reference || reference===snapshot ||
          !validSnapshot(reference)) return false;
      const card = reference.attachments, live = snapshot.attachments;
      return card!==live && card.length===baseline.length && live.length===baseline.length &&
        baseline.every((row,i)=>{
          const a = value(card,i), b = value(live,i);
          return a!==b && same(a,row) && same(b,row);
        });
    }
    function valid(p) {
      return matches(binding) && bindingKeys.every(k=>value(binding,k)===expected[k]) &&
        matches(p) && Object.keys(expected).every(k=>value(p,k)===expected[k]) &&
        value(p,'snapshot')===snapshot && validSnapshot(snapshot) && matchesReference();
    }
    if (!valid(proof)) return null;
    const rows = snapshot.attachments;
    const originals = files(rows);
    if (!originals.every(ordinary)) return null;
    const saved = baseline || originals.map(copy);
    const total = saved.reduce((n,row)=>n+row.size,0);
    if (total>2*limit) return null;
    const before = Object.freeze(saved.map(label));
    let closed = false, preview = null;
    function cancel() { closed = true; preview = null; }
    function current() {
      if (closed) return false;
      try {
        if (valid(source()) && snapshot.attachments===rows && rows.length===saved.length &&
            saved.every((row,i)=>value(rows,i)===originals[i] && same(originals[i],row)) && !closed) return true;
      } catch { /* Нет свежего подтверждения. */ }
      cancel();
      return false;
    }
    function stage(after) {
      if (!current() || preview) return null;
      preview = Object.freeze({before,after:Object.freeze(after)});
      return preview;
    }
    function remove(index) {
      if (!current() || preview) return null;
      if (!Number.isInteger(index) || index<0 || index>=saved.length) return null;
      const id = saved[index].id;
      return stage(before.filter((_,i)=>saved[i].id!==id));
    }
    function add(file) {
      if (!current() || preview) return null;
      try {
        if (saved.length>=20 || !file || typeof file!=='object' || Array.isArray(file) ||
            Reflect.ownKeys(file).length!==5 || 'cid' in file || 'contentId' in file) return null;
        const bytes = value(file,'bytes');
        if (!ArrayBuffer.isView(bytes) || Reflect.get(Uint8Array.prototype,Symbol.toStringTag,bytes)!=='Uint8Array') return null;
        const size = Reflect.get(Uint8Array.prototype,'byteLength',bytes);
        const row = {id:'local',kind:value(file,'kind'),inline:value(file,'inline'),
          name:value(file,'name'),type:value(file,'type'),size};
        if (total+size>2*limit || !PersonalFileCheck.validSnapshot({...snapshot,attachments:[row]}) ||
            !ordinary(row) || !/^[\w.+-]+\/[\w.+-]+$/.test(row.type) || /[\x80-\x9f]/.test(row.name)) return null;
        const added = label(row);
        if (before.some(r=>r.name===added.name)) {
          current(); // При отказе stage не проверит отзыв прав во время разбора.
          return null;
        }
        return stage([...before,added]);
      } catch { return null; }
    }
    return Object.freeze({list:()=>current() ? before : null,add,remove,view:()=>current() ? preview : null,cancel});
  } catch { return null; }
};
