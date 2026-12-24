/* Хост задаёт независимый источник выбора и права, при смене карточки
 * вызывает revoke(). Странице передаётся только результат inspect(). */
var PersonalDescriptionOwner = (() => {
  'use strict';
  const value = (obj,key) => Object.getOwnPropertyDescriptor(obj,key)?.value;
  const generation = n => Number.isSafeInteger(n) && n >= 0;

  // Строгая проекция отклоняет HTML и требует Modify. Для просмотра
  // проверяем организатора отдельно на том же документе, что и сводка.
  function verifyOwner(message,{owner,folderId}) {
    const {one,m,t} = Ews;
    const items = one(message,m,'Items');
    const item = one(items,t,'CalendarItem');
    function direct(parent,name) {
      const nodes = Array.from(parent.children).filter(el=>el.localName===name);
      const el = nodes[0];
      if (nodes.length!==1 || el.namespaceURI!==t || !['false','0'].includes(
        (el.getAttributeNS?.('http://www.w3.org/2001/XMLSchema-instance','nil') ?? 'false').trim())) throw Error();
      return el;
    }
    // Идентификатор личной папки подтверждает хост, а не страница или сам Best.
    const folder = direct(item,'ParentFolderId');
    if (folder.getAttribute('Id')!==folderId || folder.children.length || folder.textContent.trim()) throw Error();
    const organizer = direct(item,'Organizer'), box = direct(organizer,'Mailbox');
    const email = direct(box,'EmailAddress'), routing = direct(box,'RoutingType');
    if (organizer.children.length!==1 || email.children.length || routing.children.length ||
        routing.textContent.trim().toUpperCase()!=='SMTP' || Ews.mail(email.textContent)!==owner) throw Error();
  }

  return function (controller,source,snapshot) {
    let active;
    function revoke() { active = null; }
    async function inspect(stillSelected = null) {
      const token = active = {};
      try {
        const initial = source();
        const expected = {personal:true,complete:true,canRead:true};
        for (const k of ['mailboxKey','itemId','owner','folderId','changeKey','generation']) expected[k] = value(initial,k);
        const {mailboxKey:key,itemId:id,owner,folderId,changeKey} = expected;
        const matches = p => Object.keys(expected).every(k=>value(p,k)===expected[k]);
        if (!matches(initial) || !generation(expected.generation) ||
            ![key,id,owner,folderId,changeKey].every(s=>typeof s==='string' && s.length && s.length<=4096 && !/[\s\x00-\x1f\x7f\ufffe\uffff\p{Bidi_Control}\p{Surrogate}]/u.test(s))) return null;
        const selection = controller.personalSelection(key,id);
        const {b} = selection;
        if (selection.owner!==owner || selection.ck!==changeKey || !generation(b.gen)) return null;
        function check() {
          if (active!==token) throw Error();
          try {
            if (typeof stillSelected==='function' && (stillSelected()!==true || active!==token)) throw Error();
            selection.check();
            if (!matches(source()) || active!==token) throw Error();
          } catch (error) {
            if (active===token) revoke();
            throw error;
          }
        }
        check();
        const card = await controller.personalInspect(key,id,{...selection,check,expectedFolderId:folderId});
        check();
        if (card.owner!==owner) return null;
        async function read() {
          if (arguments.length) return null;
          try {
            check();
            const ctx = await controller.io(key,b,true,check);
            check();
            // personalInspect не возвращает Id папки. Только по запросу страницы
            // повторяем ту же проверку календаря перед Best в одном контексте.
            const checkedRead = async (op,body) => {
              const reply = await ctx.read(op,body,check);
              check();
              return reply;
            };
            const folder = await controller.owned({b,parser:ctx.parser,read:checkedRead});
            check();
            if (folder!==folderId) return null;
            const xml = await checkedRead('GetItem',MeetingWire.personalDescriptionRequest(id));
            check();
            if (typeof xml!=='string') return null;
            let doc;
            const parser = {parseFromString:(s,type)=>doc ??= ctx.parser.parseFromString(s,type)};
            const messages = Ews.messages(parser,'GetItem',xml);
            if (messages.length!==1) return null;
            verifyOwner(messages[0],expected);
            check();
            const reasons = PersonalDescriptionSummary(expected,{mailboxKey:key,mode:'Best',xml,parser},snapshot);
            check();
            return Object.freeze(reasons);
          } catch { return null; }
        }
        return Object.freeze({read});
      } catch { return null; }
    }
    return Object.freeze({inspect,revoke});
  };
})();
