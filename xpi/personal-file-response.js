/* Только минимальный синтетический GetItem. Доверенный источник отдельно
 * проверяет привязку ящика, личность владельца и личный характер события,
 * полноту, свежесть каждого снимка и права. Ни запрос, ни успешный ответ
 * этого не доказывают. source — результат проверок, не параметры запроса. */
var PersonalFileResponse = (() => {
  'use strict';
  const soap = 'http://schemas.xmlsoap.org/soap/envelope/';
  const m = 'http://schemas.microsoft.com/exchange/services/2006/messages';
  const t = 'http://schemas.microsoft.com/exchange/services/2006/types';
  const xsi = 'http://www.w3.org/2001/XMLSchema-instance';
  function valid(ok) { if (!ok) throw new Error(); }

  function expect(node,ns,name) {
    valid(node.namespaceURI === ns && node.localName === name);
    const nil = node.getAttributeNS?.(xsi,'nil');
    valid(nil == null || nil === 'false' || nil === '0');
    let status = false;
    for (const a of node.attributes ?? []) {
      if (a.namespaceURI === 'http://www.w3.org/2000/xmlns/') continue;
      if (a.localName === 'nil') valid(a.namespaceURI === xsi && ['false','0'].includes(a.value));
      if (a.localName === 'ResponseClass') {
        valid(!status && !a.namespaceURI && name === 'GetItemResponseMessage' && a.value === 'Success');
        status = true;
      }
    }
    if (name !== 'ResponseCode') for (const n of node.childNodes ?? []) {
      if (n.nodeType === 3 || n.nodeType === 4) valid(!/[^ \t\r\n]/.test(n.textContent));
    }
    return node;
  }
  function only(parent,ns,name) {
    valid(parent.children.length === 1);
    return expect(parent.children[0],ns,name);
  }
  function parse(parser,xml,source,inlineMap=null) {
    if (typeof xml !== 'string' || xml.length > 256*1024 || !xml.trim() || /<!\s*(?:DOCTYPE|ENTITY)\b/i.test(xml)) return null;
    try {
      const doc = parser.parseFromString(xml,'application/xml');
      if (doc.doctype) return null;
      const root = expect(doc.documentElement,soap,'Envelope');
      const parts = root.children;
      if (parts.length === 2) {
        const header = expect(parts[0],soap,'Header');
        if (header.children.length) valid(!only(header,t,'ServerVersionInfo').children.length);
      } else valid(parts.length === 1);
      const body = expect(parts[parts.length-1],soap,'Body');
      const response = only(body,m,'GetItemResponse');
      const list = only(response,m,'ResponseMessages');
      const msg = only(list,m,'GetItemResponseMessage');
      if (msg.getAttribute('ResponseClass') !== 'Success' || msg.children.length !== 2) return null;
      const code = expect(msg.children[0],m,'ResponseCode');
      if (code.children.length || code.textContent !== 'NoError') return null;
      const items = expect(msg.children[1],m,'Items');
      return PersonalFileMetadata(only(items,t,'CalendarItem'),source,inlineMap);
    } catch { return null; }
  }
  return Object.freeze({parse});
})();
