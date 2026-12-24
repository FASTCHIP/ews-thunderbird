/* Одна привязка и поколение на сеанс. Владелец вызывает open() по действию,
 * revoke() при смене контекста. Независимый source() — как в PersonalFileRecheck;
 * поколение не повторяется даже при возврате к тому же событию. */
var PersonalFileSession, PersonalFileSessionPort, PersonalFileOwner;
(function () {
  'use strict';
  const value = (obj,k) => Object.getOwnPropertyDescriptor(obj,k)?.value;
  function session(binding, source, getItem, parser, getAttachment, receive, adapter) {
    const expected = {personal:true,complete:true,canRead:true};
    for (const k of ['mailboxKey','itemId','changeKey','generation']) expected[k] = value(binding,k);
    const {mailboxKey,itemId,changeKey,generation} = expected;
    const enabled = typeof getAttachment === 'function' && typeof receive === 'function';
    let active;
    function revoke() {
      active = null;
      adapter.clear();
    }
    function current(token) {
      if (active !== token) return false;
      try {
        const p = source();
        if (Object.keys(expected).every(k=>value(p,k)===expected[k])) return active === token;
      } catch { /* Нет подтверждения прав. */ }
      if (active === token) revoke();
      return false;
    }
    async function open() {
      revoke();
      const token = active = {};
      if (!Number.isSafeInteger(generation) || generation < 0 || !PersonalFileCheck.validSnapshot(
        {mailboxKey,itemId,changeKey,personal:true,complete:true,attachments:[]}) || !current(token)) return null;
      const query = PersonalFileQuery(itemId);
      if (!query) return null;
      let xml;
      try { xml = await getItem(query); } catch { xml = null; }
      if (!current(token)) return null;
      const snapshot = PersonalFileResponse.parse(parser,xml,expected);
      if (!snapshot) {
        if (current(token)) adapter.error?.();
        return null;
      }
      if (active !== token || (adapter.confirm && !adapter.confirm(snapshot))) return null;
      const valid = () => current(token);
      const read = () => valid() ? {...expected,snapshot} : null;
      // Проверяем права и при отказе транспорта или получателя.
      const guarded = (fn,revokeOnError=false) => async arg => {
        if (!valid()) return;
        try { return await fn(arg); }
        catch (error) {
          if (revokeOnError && active === token) revoke();
          throw error;
        }
        finally { valid(); }
      };
      const fetchFile = enabled ? guarded(getAttachment,adapter.revokeOnReadError) : undefined;
      const choice = PersonalFileChoice(read,guarded(getItem),parser,fetchFile,adapter.confirm);
      return adapter.show(choice,enabled ? guarded(receive) : undefined,valid);
    }
    function recheck() {
      if (active) current(active);
    }
    return Object.freeze({open,revoke,recheck});
  }

  PersonalFileSession = function (root, binding, source, getItem, parser, getAttachment, receive) {
    let ui;
    const core = session(binding,source,getItem,parser,getAttachment,receive,{
      clear() {
        if (ui) ui.revoke();
        else root.replaceChildren();
        ui = null;
      },
      error() {
        const status = root.ownerDocument.createElement('div');
        status.setAttribute('role','status');
        status.textContent = 'Не удалось подтвердить метаданные.';
        root.replaceChildren(status);
      },
      show(choice,accept) {
        ui = PersonalFileChoiceUI(root,choice,accept);
        ui.open();
      }
    });
    return Object.freeze({...core,async open() { await core.open(); }});
  };

  // Порт остаётся у владельца. Странице передаются только данные открытия
  // и исход действия; содержимое получает только заданный при создании receive.
  PersonalFileSessionPort = function (binding, source, getItem, parser, getAttachment, receive) {
    return makePort(binding,source,getItem,parser,getAttachment,receive);
  };
  function makePort(binding, source, getItem, parser, getAttachment, receive, confirm) {
    let serial = 0, selected;
    const core = session(binding,source,getItem,parser,getAttachment,receive,{
      confirm,
      revokeOnReadError:true,
      clear() {
        const entry = selected;
        selected = null;
        entry?.choice.revoke();
        const notify = entry?.notify;
        notify?.();
      },
      show(choice,accept,valid) {
        const view = choice.open();
        if (!view || !valid() || serial === Number.MAX_SAFE_INTEGER) return null;
        const opening = ++serial;
        selected = {opening,choice,view,accept,valid};
        return {opening,files:view.files};
      }
    });
    // Подписка только на живое открытие: ответ мог задержаться до отзыва.
    function watch(opening,notify) {
      const entry = selected;
      if (!entry || entry.opening !== opening || entry.notify || typeof notify !== 'function' || !entry.valid()) return false;
      entry.notify = notify;
      return true;
    }
    async function compare(opening,index) {
      const entry = selected;
      if (!entry || entry.opening !== opening) return false;
      return await entry.view.compare(index) && entry.valid();
    }
    async function read(opening,index) {
      const entry = selected;
      if (!entry || entry.opening !== opening || !entry.accept) return false;
      const result = await entry.view.read(index);
      if (!result || !entry.valid()) return false;
      try { await entry.accept(result); } catch { return false; }
      return entry.valid();
    }
    return Object.freeze({...core,watch,compare,read});
  }

  // До первого source фиксируем значения, а не ссылки на строки карточки.
  function capture(reference) {
    try {
      if (!PersonalFileCheck.validSnapshot(reference)) return null;
      const keys = ['mailboxKey','itemId','changeKey'];
      const fields = ['id','kind','inline','name','size','type'];
      const copy = (obj,names) => Object.fromEntries(names.map(k=>[k,value(obj,k)]));
      const binding = copy(reference,keys), rows = value(reference,'attachments');
      const saved = Array.from({length:rows.length},(_,i)=>copy(value(rows,i),fields));
      function matches(snapshot) {
        if (!PersonalFileCheck.validSnapshot(snapshot) || !keys.every(k=>value(snapshot,k)===binding[k])) return false;
        const files = value(snapshot,'attachments');
        return files.length===saved.length && saved.every((row,i)=>{
          const file = value(files,i);
          return !('cid' in file || 'contentId' in file) && fields.every(k=>value(file,k)===row[k]);
        });
      }
      return {
        current:()=>matches(reference),
        confirm:snapshot=>matches(snapshot) && saved.every(row=>row.kind==='file' && !row.inline &&
          !row.type.split(';')[0].includes('*'))
      };
    } catch { return null; }
  }

  // Только для доверенного хоста. personalInspect не возвращает право чтения,
  // поколение выбора или ChangeKey; attachmentInfo не содержит ID, MIME и IsInline.
  // source независимо подтверждает выбор, права и полноту; при переключении
  // хост вызывает revoke(). Странице доступен лишь результат inspect().
  // Приватного получателя задаёт только хост при создании владельца.
  PersonalFileOwner = function (controller,source,receive,referenceSnapshot) {
    const reference = arguments.length<4 ? undefined : capture(referenceSnapshot);
    const enabled = typeof receive === 'function';
    let active;
    function revoke() {
      const old = active;
      active = null;
      old?.port?.revoke();
    }
    // Дополнительный запрет локального хоста. Не заменяет source и права.
    async function inspect(stillSelected = null) {
      revoke();
      const token = active = {};
      try {
        if (reference===null || (reference && !reference.current())) return null;
        const initial = source();
        const expected = {personal:true,complete:true,canRead:true};
        for (const k of ['mailboxKey','itemId','owner','changeKey','generation']) expected[k] = value(initial,k);
        const {mailboxKey:key,itemId:id,owner,changeKey,generation} = expected;
        // Только отсутствие поля разрешает прежний контракт хоста.
        const bound = 'folderId' in initial;
        if (bound) {
          const folderId = value(initial,'folderId');
          if (typeof folderId!=='string' || !folderId || folderId.length>4096 ||
              /[\s\x00-\x1f\x7f\ufffe\uffff\p{Bidi_Control}\p{Surrogate}]/u.test(folderId)) return null;
          expected.folderId = folderId;
        }
        const matches = p => ('folderId' in p)===bound && Object.keys(expected).every(k=>value(p,k)===expected[k]);
        if (!matches(initial) || !Number.isSafeInteger(generation) || generation<0 || !PersonalFileQuery(id)) return null;
        const selection = controller.personalSelection(key,id);
        const {b} = selection;
        if (selection.owner!==owner || selection.ck!==changeKey || !Number.isSafeInteger(b.gen) || b.gen<0) return null;
        function check() {
          if (active!==token) throw Error();
          try {
            if (typeof stillSelected==='function' && (stillSelected()!==true || active!==token)) throw Error();
            selection.check();
            if (!matches(source()) || (reference && !reference.current()) || active!==token) throw Error();
            return expected;
          } catch (error) {
            if (active===token) revoke();
            throw error;
          }
        }
        token.check = check;
        check();
        const inspection = {...selection,check};
        if (bound) inspection.expectedFolderId = expected.folderId;
        const card = await controller.personalInspect(key,id,inspection);
        check();
        if (card.owner!==owner) return null;
        const transport = op => async xml => {
          const ctx = await controller.io(key,b,true,check);
          return ctx.read(op,xml,check);
        };
        const port = token.port = makePort(expected,check,transport('GetItem'),controller.h.parser(),
          enabled ? transport('GetAttachment') : undefined,receive,reference?.confirm);
        const {open,watch,compare} = port;
        const page = {open,watch,compare,revoke() { if (active===token) revoke(); }};
        if (enabled) page.read = port.read;
        return Object.freeze(page);
      } catch { return null; }
    }
    function recheck() {
      try { active?.check?.(); } catch { /* Проверка уже отозвала страницу. */ }
    }
    return Object.freeze({inspect,revoke,recheck});
  };
})();
