/* Только сравнение, не разрешение на скачивание. Доверенный source() синхронно
 * подтверждает владельца и контекст независимо от выбора и ответа. При каждой
 * смене контекста он увеличивает generation без повторов, даже при возврате.
 * getItem возвращает свежий XML именно этого запроса, без кеша. */
var PersonalFileRecheck = async function (opened, id, source, getItem, parser, confirmSnapshot) {
  'use strict';
  try {
    // Проверяем форму до копирования строк и до обращения к источнику.
    const copy = obj => Object.create(null,Object.getOwnPropertyDescriptors(obj));
    if (!PersonalFileCheck(opened,copy(opened),id)) return false;
    const {mailboxKey,itemId,changeKey,attachments} = opened;
    const binding = {mailboxKey,itemId,changeKey,personal:true,complete:true};
    const saved = {...binding,attachments:Array.from({length:attachments.length},(_,i) => copy(attachments[i]))};
    function confirm() {
      const proof = source();
      const value = k => Object.getOwnPropertyDescriptor(proof,k)?.value;
      const generation = value('generation');
      if (!Number.isSafeInteger(generation) || generation < 0 || value('canRead') !== true ||
          !Object.keys(binding).every(k => value(k) === binding[k])) return null;
      return {generation,...binding};
    }
    const before = confirm();
    if (!before) return false;
    const query = PersonalFileQuery(before.itemId);
    if (!query) return false;
    const xml = await getItem(query);
    const after = confirm();
    if (after?.generation !== before.generation) return false;
    const fresh = PersonalFileResponse.parse(parser,xml,after);
    return PersonalFileCheck(saved,fresh,id) && (confirmSnapshot === undefined || confirmSnapshot(fresh) === true);
  } catch { return false; }
};
