/* Локальная сводка. source — независимый контекст карточки, reply — уже
 * полученный ответ с ящиком и режимом чтения из контекста его получения.
 * В самом CalendarItem нет ключа ящика. Узел и проекцию извне не принимаем. */
var PersonalDescriptionSummary = (() => {
  'use strict';
  const value = (obj,key) => Object.getOwnPropertyDescriptor(obj,key)?.value;
  const unbound = 'Не подтверждена связь описания с текущей карточкой.';
  const denied = 'Право на чтение не подтверждено.';
  const labels = {
    'body-missing':'Описание отсутствует в ответе.',
    'body-unverified':'Не удалось проверить описание.',
    'html':'Описание содержит разметку.',
    'format-unknown':'Формат описания неизвестен.',
    'source-format-unknown':'Исходный формат описания неизвестен.',
    'text-projection':'Получено только текстовое представление описания.',
    'truncated':'Описание усечено.',
    'completeness-unknown':'Полнота описания не подтверждена.',
    'cid':'В описании есть ссылка на встроенное содержимое.',
    'attachments-unknown':'Сведения о вложениях не подтверждены.',
    'inline-attachment':'Есть встроенные вложения.',
    'item-attachment':'Есть вложенные элементы.'
  };
  return function summary(source,reply,snapshot) {
    try {
      if (source == null || value(source,'canRead') !== true) return [denied];
      const mailbox = value(source,'mailboxKey'), id = value(source,'itemId'), ck = value(source,'changeKey');
      function contextFailure() {
        if (value(source,'canRead') !== true) return [denied];
        if (value(source,'personal') !== true || value(source,'complete') !== true ||
            value(source,'mailboxKey') !== mailbox || value(source,'itemId') !== id ||
            value(source,'changeKey') !== ck) return [unbound];
      }
      if (value(source,'personal') !== true || value(source,'complete') !== true ||
          ![mailbox,id,ck].every(s => typeof s === 'string' && s.length && s.length <= 4096 && !/\s/.test(s)) ||
          value(reply,'mailboxKey') !== mailbox) return [unbound];
      const mode = value(reply,'mode'), xml = value(reply,'xml');
      if (!['Best','Text'].includes(mode) || typeof xml !== 'string') return [unbound];
      // Оба разбора работают с одним документом, даже если проекция отвергнет формат.
      let doc;
      const parser = {parseFromString:(s,type) => doc ??= reply.parser.parseFromString(s,type)};
      const {one,kids,t,m,soap} = Ews;
      const messages = Ews.messages(parser,'GetItem',xml);
      const failure = contextFailure();
      if (failure) return failure;
      const envelopeBody = one(doc.documentElement,soap,'Body');
      const list = one(one(envelopeBody,m,'GetItemResponse'),m,'ResponseMessages');
      const box = one(messages[0],m,'Items'), item = one(box,t,'CalendarItem');
      const valid = (el,ns=t) => el.namespaceURI === ns && ['0','false'].includes(
        (el.getAttributeNS?.('http://www.w3.org/2001/XMLSchema-instance','nil') ?? 'false').trim());
      if (!valid(box,m) || !valid(item)) return [unbound];
      // one проверяет уникальность только внутри t; чужой одноимённый сосед тоже недопустим.
      if (Array.from(item.children).some(el => el.namespaceURI !== t &&
          ['ItemId','CalendarItemType','IsMeeting'].includes(el.localName))) return [unbound];
      const ref = one(item,t,'ItemId'), nodes = kids(item,t,'Body');
      const type = one(item,t,'CalendarItemType'), meeting = one(item,t,'IsMeeting');
      if (envelopeBody.children.length !== 1 || list.children.length !== 1 || box.children.length !== 1 ||
          !valid(ref) || ref.children.length || ref.textContent.trim() ||
          Array.from(ref.childNodes ?? []).some(n => n.nodeType === 1 ||
            ([3,4].includes(n.nodeType) && n.textContent.trim())) ||
          ref.getAttribute('Id') !== id || ref.getAttribute('ChangeKey') !== ck ||
          !valid(type) || type.children.length || type.textContent !== 'Single' ||
          !valid(meeting) || meeting.children.length || !['false','0'].includes(meeting.textContent.trim()) ||
          [...item.children].filter(el => el.localName === 'Body').length !== nodes.length || nodes.length > 1)
        return [unbound];
      // Text обычно не запрашивает права. Явный отказ нельзя игнорировать и в этом режиме.
      const rights = Array.from(item.children).filter(el => el.localName === 'EffectiveRights');
      if (mode === 'Best' || rights.length) {
        const read = rights.length === 1 && valid(rights[0]) ?
          Array.from(rights[0].children).filter(el => el.localName === 'Read') : [];
        if (read.length !== 1 || !valid(read[0]) || read[0].children.length ||
            !/^[\t\n\r ]*(true|1)[\t\n\r ]*$/.test(read[0].textContent))
          return [denied];
      }
      let view;
      try {
        view = mode === 'Best' ? MeetingWire.personalDescriptionRead(parser,xml) : MeetingWire.personalRead(parser,xml,true,true);
      } catch { view = null; }
      if (view && (view.id !== id || view.ck !== ck)) return [unbound];
      const node = nodes[0], reasons = PersonalDescriptionRisk.body(mode,node,view);
      // При отказе структуры body возвращает только body-unverified. У HTML
      // этот код возможен и после успешного определения формата.
      if (node && reasons[0] !== 'body-unverified' && /\bcid:/i.test(node.textContent)) reasons.push('cid');
      const result = reasons.concat(PersonalDescriptionRisk.attachments(source,snapshot)).map(code => labels[code]);
      return contextFailure() ?? result;
    } catch { return [unbound]; }
  };
})();
