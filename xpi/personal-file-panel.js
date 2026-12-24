/* Страница работает только с портом владельца. */
var PersonalFilePage, PersonalFilePanel;
const PersonalFileRender = (function () {
  'use strict';
  function render(root,files,current,compare,read) {
    const create = tag => root.ownerDocument.createElement(tag);
    const status = create('div');
    status.setAttribute('role','status');
    if (!files.length) status.textContent = 'Нет подходящих файлов для сравнения.';
    const buttons = [];
    files.forEach(({name,size},index) => {
      const number = `№${index+1}`;
      function add(label,progress,success,failure,run) {
        const button = create('button');
        button.type = 'button';
        button.textContent = `${label} ${number}: ${name} (${size} Б)`;
        button.onclick = async () => {
          if (!current() || button.disabled) return;
          const doc = root.ownerDocument;
          const before = doc.activeElement;
          for (const b of buttons) b.disabled = true;
          if (!current()) return;
          // Клик не всегда сам ставит фокус. После ухода пользователя не возвращаем его.
          const after = doc.activeElement;
          const restore = before === after || (before === button &&
            (after == null || after === doc.body || after === doc.documentElement));
          status.textContent = `${number}: ${progress}`;
          let ok;
          try { ok = await run(index); } catch { ok = false; }
          if (!current()) return;
          status.textContent = `${number}: ${ok === true ? success : failure}`;
          for (const b of buttons) b.disabled = false;
          if (current() && restore && doc.activeElement === after) button.focus?.();
        };
        buttons.push(button);
      }
      add('Сравнить метаданные','сравнение…','метаданные совпадают.',
        'совпадение не подтверждено.',compare);
      if (read) add('Прочитать файл','чтение…','файл прочитан.',
        'не удалось прочитать файл.',read);
    });
    root.replaceChildren(...buttons,status);
  }

  // Владелец отдельно подтверждает наличие транспорта и получателя:
  // у порта без получателя может не быть read. Отзыв очищает страницу.
  function page(root, port, readConfirmed, onRevoked) {
    let active;
    function clear() {
      active = null;
      root.replaceChildren();
    }
    function revoke() {
      clear();
      port.revoke();
    }
    async function open() {
      const token = active = {};
      const current = () => active === token;
      root.replaceChildren();
      if (!current()) return;
      const data = await port.open();
      if (!current() || !data) return;
      if (!port.watch(data.opening,()=>{
        if (!current()) return;
        clear();
        onRevoked?.();
      }) || !current()) return;
      const {opening,files} = structuredClone(data);
      if (!current()) return;
      const action = method => async index => {
        const request = structuredClone({opening,index});
        return structuredClone(await port[method](request.opening,request.index));
      };
      const canRead = readConfirmed === true && typeof port.read === 'function';
      render(root,files,current,action('compare'),canRead ? action('read') : undefined);
      return true;
    }
    return Object.freeze({open,revoke});
  }
  PersonalFilePage = function (root, port, readConfirmed) {
    const view = page(root,port,readConfirmed);
    return Object.freeze({async open(){ await view.open(); },revoke:view.revoke});
  };

  // Отдельный владелец на карточку. До смены карточки хост вызывает revoke().
  PersonalFilePanel = function (root, owner, readConfirmed) {
    const create = tag => root.ownerDocument.createElement(tag);
    function button(label) {
      const node = create('button'); // Enter и пробел обрабатывает сама кнопка.
      node.type = 'button';
      node.textContent = label;
      return node;
    }
    const opener = button('Открыть файлы');
    let active, disposed = false;
    function dispose() {
      disposed = true;
      active = null;
      root.replaceChildren();
    }
    function cancel(token) {
      try {
        if (token.page) token.page.revoke();
        else owner.revoke();
      } catch { /* Локально уже закрыто. Повторять отзыв нельзя. */ }
    }
    function revoke() {
      if (disposed) return;
      const old = active;
      dispose();
      if (old) cancel(old);
    }
    opener.onclick = async () => {
      if (disposed || active) return;
      const token = active = {};
      const current = () => active === token;
      const panel = create('section'), list = create('div');
      panel.setAttribute('aria-label','Файлы личной карточки');
      const close = button('Закрыть файлы');
      close.onclick = () => {
        if (!current()) return;
        active = null;
        cancel(token);
        if (disposed || active) return;
        root.replaceChildren(opener);
        opener.focus();
      };
      panel.onkeydown = event => {
        if (current() && event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          close.click();
        }
      };
      panel.replaceChildren(close,list);
      root.replaceChildren(panel);
      close.focus();
      if (!current()) return;
      try {
        const port = await owner.inspect();
        if (!current()) return;
        if (port) {
          token.page = page(list,port,readConfirmed,()=>{ if (current()) dispose(); });
          if (await token.page.open()) return;
        }
      } catch { /* Не показываем детали отказа. */ }
      if (!current()) return;
      const status = create('div');
      status.setAttribute('role','status');
      status.textContent = 'Не удалось открыть список файлов.';
      list.replaceChildren(status);
    };
    root.replaceChildren(opener);
    return Object.freeze({revoke});
  };
  return render;
})();
