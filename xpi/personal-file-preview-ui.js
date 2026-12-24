/* Отдельный контейнер. Хост синхронно открывает новый сеанс с подписями
 * files[{name,size}] в порядке снимка, remove(index), view(), cancel()
 * и необязательным addLocal(). До смены контекста хост вызывает revoke(). */
var PersonalFilePreviewUI = function (root, open) {
  'use strict';
  function node(tag,text) {
    const el = root.ownerDocument.createElement(tag);
    if (text) el.textContent = text;
    return el;
  }
  function button(text,run) {
    const el = node('button',text);
    el.type = 'button';
    el.onclick = run;
    return el;
  }
  function label({name,size},index) {
    return `№${index+1}: ${name} (${size} Б)`;
  }
  function group(title,rows) {
    const section = node('section'), list = node('ul');
    section.setAttribute('aria-label',title);
    list.replaceChildren(...rows.map((row,i)=>node('li',label(row,i))));
    section.replaceChildren(node('h4',title),rows.length ? list : node('p','Нет файлов.'));
    return section;
  }

  let active, disposed = false;
  const opener = button('Предпросмотр изменений файлов',show);
  function clearEmptyDescription(token) {
    token.emptyTarget?.removeAttribute('aria-description');
    token.emptyTarget = null;
  }
  function release(token) {
    clearEmptyDescription(token);
    const session = token.session;
    token.session = null;
    token.cancelButton.removeAttribute('aria-description');
    token.panel.replaceChildren(token.cancelButton);
    try { session?.cancel(); }
    catch { /* Локально сеанс уже закрыт. Повторять отмену нельзя. */ }
  }
  function revoke() {
    if (disposed) return;
    disposed = true;
    const old = active;
    active = null;
    root.replaceChildren();
    if (old) release(old);
  }
  function show() {
    if (disposed || active) return;
    const token = active = {};
    const current = () => active === token;
    const panel = token.panel = node('section');
    panel.setAttribute('aria-label','Предпросмотр изменений файлов без записи');
    const cancel = token.cancelButton = button('Отмена',()=>{
      if (!current()) return;
      active = null;
      release(token);
      if (disposed || active) return;
      root.replaceChildren(opener);
      opener.focus();
    });
    panel.onkeydown = event => {
      if (!current() || event.key!=='Escape') return;
      event.preventDefault();
      event.stopPropagation();
      cancel.click();
    };
    root.replaceChildren(panel);
    function failed() {
      if (!current()) return;
      release(token);
      if (!current()) return;
      const status = node('div','Предпросмотр недоступен.');
      status.setAttribute('role','status');
      panel.replaceChildren(status,cancel);
      cancel.focus();
    }
    let chosen = false;
    function select(run,choice,removeIndex) {
      if (!current() || chosen || !token.session) return;
      chosen = true;
      clearEmptyDescription(token);
      try {
        const staged = run();
        if (!current()) return;
        const view = staged && token.session.view();
        if (!view) return failed();
        if (!current()) return;
        const spoken = removeIndex===undefined ? choice :
          `удаление файла ${label(view.before[removeIndex],removeIndex)}`;
        panel.replaceChildren(group('До',view.before),group('После',view.after),cancel,
          node('p',`Выбрано: ${choice}. Ничего не сохранено.`));
        if (!current()) return;
        cancel.setAttribute('aria-description',`Только предпросмотр. Выбрано: ${spoken}. `+
          `Файлов до: ${view.before.length}, после: ${view.after.length}. Изменения не сохраняются.`);
        cancel.focus();
      } catch { failed(); }
    }
    try {
      const session = open();
      if (!current()) return session?.cancel();
      if (!session) return failed();
      token.session = session;
      const files = session.files;
      if (!Array.isArray(files)) return failed();
      const actions = files.map((row,index)=>button('Удалить '+label(row,index),
        ()=>select(()=>session.remove(index),`удаление файла №${index+1}`,index)));
      const canAdd = typeof session.addLocal==='function';
      if (canAdd)
        actions.push(button('Добавить тестовый файл',()=>select(()=>session.addLocal(),'добавление файла')));
      const first = actions[0] ?? cancel;
      const intro = [node('p','Только предпросмотр. Изменения не сохраняются.')];
      if (files.length===0) {
        const message = 'Нет файлов для удаления.'+(canAdd?'':' Добавление файлов недоступно.');
        const status = node('div',message);
        status.setAttribute('role','status');
        intro.push(status);
        token.emptyTarget = first;
        first.setAttribute('aria-description',message);
      }
      panel.replaceChildren(...intro,...actions,cancel);
      first.focus();
    } catch { failed(); }
  }
  root.replaceChildren(opener);
  return Object.freeze({revoke});
};
