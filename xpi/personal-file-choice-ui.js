/* Отдельный контейнер и собственный экземпляр PersonalFileChoice.
 * При смене контекста владелец вызывает revoke(). */
var PersonalFileChoiceUI;
(function (render) {
  'use strict';
  PersonalFileChoiceUI = function (root, choice, receive) {
    let active;
    function revoke() {
      active = null;
      choice.revoke();
      root.replaceChildren();
    }
    function open() {
      revoke();
      const view = active = choice.open();
      if (!view) return;
      const current = () => active === view;
      const canRead = typeof view.read === 'function' && typeof receive === 'function';
      async function read(index) {
        const result = await view.read(index);
        if (!current() || !result) return false;
        await receive(result);
        return true;
      }
      render(root,view.files,current,index=>view.compare(index),canRead ? read : undefined);
    }
    return Object.freeze({open,revoke});
  };
})(PersonalFileRender);
