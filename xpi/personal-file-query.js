/* Только сериализация. Личность, привязку ящика, версию и права источник
 * проверяет отдельно: запрос по ID не заменяет контекст PersonalFileResponse. */
var PersonalFileQuery = function (id) {
  'use strict';
  if (typeof id !== 'string' || !id || id.length > 4096 ||
      /[\s\x00-\x1f\x7f\ufffe\uffff\p{Bidi_Control}\p{Surrogate}]/u.test(id)) return null;
  const fields = Ews.shape(['item:HasAttachments','item:Attachments']);
  return Ews.wrap('<m:GetItem><m:ItemShape><t:BaseShape>IdOnly</t:BaseShape>' +
    `<t:AdditionalProperties>${fields}</t:AdditionalProperties></m:ItemShape>` +
    `<m:ItemIds><t:ItemId Id="${Ews.esc(id)}"/></m:ItemIds></m:GetItem>`);
};
