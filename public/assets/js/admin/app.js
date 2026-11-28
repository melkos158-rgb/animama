// Адмінка Luna: вхід, навігація та екрани. Кожен екран відповідає одному шаблону сторінки:
// список, форма, огляд, налаштування, деталі запису або вхідні повідомлення.
import { esc, uid, clone, formatDate, slugify } from '../util.js';
import { icon } from '../icons.js';
import { logo } from '../brand.js';
import { FONTS, DEFAULT_DESIGN, normalizeDesign } from '../theme.js';
import { pick, formatMoney, CURRENCIES, LANG_NAMES, editableTexts } from '../i18n.js';
import { store, IS_DEMO, DEMO_PASSWORD, $, $$, toast, errorToast, confirmDialog, initTooltips, busy, mountForm, mountList, getPath, setPath, prepareImage, blobToDataUrl } from './core.js';

const app = $('#app');
let state = null;
let current = { form: null, list: null };
let lastHash = '';
let skipGuard = false;

const uk = (value) => pick(value, 'uk');
const blank = () => ({ uk: '', pl: '', en: '' });
const base = () => state.db.settings.baseCurrency || 'PLN';
const money = (amount, currency = base()) => formatMoney(amount, currency, 'uk');
const date = (iso, time = true) => formatDate(iso, { time });
const imgSrc = (path) => (!path ? '' : /^(data:|blob:|https?:)/i.test(path) ? path : `../${String(path).replace(/^\/+/, '')}`);
const thumb = (path) => (path ? `<img class="table__thumb" src="${esc(imgSrc(path))}" alt="" loading="lazy">` : '<span class="table__thumb"></span>');

const ORDER_STATUS = { new: 'Нове', processing: 'В обробці', shipped: 'Відправлено', done: 'Виконано', cancelled: 'Скасовано' };
const COUNTRY = { pl: 'Польща', ua: 'Україна', other: 'Інша країна' };
const PAYMENT = { cod: 'При отриманні', transfer: 'Переказ на рахунок' };

async function saveDb(message = 'Зміни збережено') {
  try {
    const result = await store.saveDb(state.db, state.rev);
    state.rev = result.rev ?? state.rev;
    if (message) toast(message);
  } catch (error) {
    if (error.status === 409) {
      toast('Дані змінили в іншій вкладці. Оновіть сторінку, щоб продовжити.', { type: 'error', action: 'Оновити сторінку', onAction: () => location.reload(), timeout: 15000 });
    } else if (error.status === 401) {
      toast('Сесія завершилась. Увійдіть ще раз.', { type: 'error' });
      showLogin();
    } else {
      errorToast('Не вдалося зберегти зміни. Перевірте з’єднання і спробуйте ще раз.', error);
    }
    error.handled = true;
    throw error;
  }
}

// ---------- Вхід ----------

function showLogin() {
  state = null;
  app.className = '';
  app.innerHTML = `<main class="auth" id="main">
    <form class="auth__card" novalidate data-login>
      ${logo({ cls: 'auth__logo' })}
      <h1 class="auth__title">Вхід до адмінки</h1>
      ${IS_DEMO ? `<p class="banner banner--warn">Це демо-версія. Пароль для входу: <strong>${DEMO_PASSWORD}</strong>. Зміни зберігаються лише у вашому браузері.</p>` : ''}
      <div class="field" data-field="password">
        <label for="login-password">Пароль</label>
        <input id="login-password" name="password" type="password" autocomplete="current-password" aria-describedby="login-error">
        <p class="field__error" id="login-error" role="alert" hidden></p>
      </div>
      <button type="submit" class="btn btn--primary" data-submit><span>Увійти</span></button>
      <a class="btn btn--text" href="../">Повернутись на сайт</a>
    </form>
  </main>`;
  const form = $('[data-login]');
  const input = $('#login-password');
  const error = $('#login-error');
  const setError = (message) => {
    error.textContent = message;
    error.hidden = !message;
    $('.field', form).classList.toggle('is-invalid', Boolean(message));
  };
  input.addEventListener('input', () => setError(''));
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!input.value) {
      setError('Введіть пароль');
      input.focus();
      return;
    }
    const done = busy($('[data-submit]', form), 'Входимо…');
    try {
      await store.login(input.value);
      done();
      await start();
    } catch (failure) {
      done();
      setError(failure.status === 429 ? 'Забагато спроб. Зачекайте кілька хвилин і спробуйте знову.' : failure.status === 401 ? 'Пароль не підходить. Перевірте розкладку й спробуйте ще раз.' : 'Не вдалося увійти. Перевірте з’єднання і спробуйте ще раз.');
      input.focus();
      input.select();
    }
  });
  input.focus();
}

// ---------- Каркас ----------

const NAV = [
  ['/', 'dashboard', 'Огляд'],
  ['/orders', 'receipt', 'Замовлення', () => state.orders.filter((item) => item.status === 'new').length],
  ['/products', 'package', 'Товари'],
  ['/categories', 'folder', 'Категорії'],
  ['/articles', 'file-text', 'Статті'],
  ['/messages', 'inbox', 'Повідомлення', () => state.messages.filter((item) => !item.read).length],
  ['/site/home', 'monitor', 'Сайт'],
  ['/design', 'sliders', 'Дизайн'],
  ['/assistant', 'sparkles', 'ШІ-консультант'],
  ['/help', 'help', 'Довідка'],
];

function navHtml(path) {
  const section = `/${path.split('/')[1] || ''}`;
  return NAV.map(([href, iconName, label, counter]) => {
    const active = (href === '/' ? path === '/' : section === `/${href.split('/')[1]}`) ? ' aria-current="page"' : '';
    const count = counter ? counter() : 0;
    return `<li><a href="#${href}"${active}>${icon(iconName, { size: 20 })}<span>${esc(label)}</span>${count ? `<span class="side__count" aria-label="нових: ${count}">${count}</span>` : ''}</a></li>`;
  }).join('');
}

function sideHtml(path) {
  return `<a class="side__logo" href="#/">${logo({ label: 'Luna' })}<span>адмінка</span></a>
    <nav aria-label="Розділи адмінки"><ul class="side__nav">${navHtml(path)}</ul></nav>
    <div class="side__foot">
      <a class="btn btn--text" href="../" target="_blank" rel="noopener">${icon('external', { size: 18 })}<span>Відкрити сайт</span></a>
      <button type="button" class="btn btn--text" data-logout>${icon('log-out', { size: 18 })}<span>Вийти</span></button>
    </div>`;
}

function renderLayout(path) {
  app.className = 'app';
  app.innerHTML = `<aside class="side" data-side>${sideHtml(path)}</aside>
    <div class="main-col">
      <header class="topbar"><button type="button" class="icon-btn" data-drawer aria-label="Відкрити меню" data-tip="Відкрити меню">${icon('menu')}</button><span class="topbar__title">Luna · адмінка</span></header>
      ${IS_DEMO ? `<div class="demo-note"><span>Демо-режим: зміни зберігаються лише в цьому браузері. Після підключення сервера вони зберігатимуться для всіх.</span><button type="button" class="btn btn--outline" data-reset-demo>Скинути демо-дані</button></div>` : ''}
      <main class="page" id="main" tabindex="-1"></main>
    </div>
    <dialog class="drawer" data-drawer-dialog aria-label="Розділи адмінки"><div class="drawer__inner" data-drawer-body></div></dialog>`;
}

function refreshNav(path) {
  const side = $('[data-side]');
  if (side) side.innerHTML = sideHtml(path);
}

function head(title, lead, actions = '', back = null) {
  return `${back ? `<a class="back" href="#${back.href}">${icon('arrow-left', { size: 18 })}<span>${esc(back.label)}</span></a>` : ''}
    <div class="page__head"><div><h1 class="page__title">${esc(title)}</h1>${lead ? `<p class="page__lead">${esc(lead)}</p>` : ''}</div>${actions ? `<div class="page__actions">${actions}</div>` : ''}</div>`;
}

function setMain(html, { narrow = false } = {}) {
  const main = $('#main');
  main.className = `page${narrow ? ' page--form' : ''}`;
  main.innerHTML = html;
  return main;
}

const go = (hash) => {
  location.hash = hash;
};

// ---------- Огляд (шаблон: огляд) ----------

function viewDashboard() {
  const newOrders = state.orders.filter((item) => item.status === 'new').length;
  const unread = state.messages.filter((item) => !item.read).length;
  const recent = state.orders.slice(0, 5);
  setMain(`${head('Огляд', 'Коротко про те, що відбувається в магазині.')}
    <div class="kpis">
      <a class="kpi" href="#/orders"><span class="kpi__value">${newOrders}</span><span class="kpi__label">Нові замовлення</span></a>
      <a class="kpi" href="#/messages"><span class="kpi__value">${unread}</span><span class="kpi__label">Непрочитані повідомлення</span></a>
      <a class="kpi" href="#/products"><span class="kpi__value">${state.db.products.length}</span><span class="kpi__label">Товари в каталозі</span></a>
      <a class="kpi" href="#/articles"><span class="kpi__value">${(state.db.articles || []).length}</span><span class="kpi__label">Статті</span></a>
    </div>
    <h2 class="block-title">Швидкі дії</h2>
    <ul class="quick">
      <li><a class="btn btn--outline" href="#/products/new">${icon('plus', { size: 18 })}<span>Додати товар</span></a></li>
      <li><a class="btn btn--outline" href="#/articles/new">${icon('file-text', { size: 18 })}<span>Написати статтю</span></a></li>
      <li><a class="btn btn--outline" href="#/site/home">${icon('monitor', { size: 18 })}<span>Змінити тексти головної</span></a></li>
      <li><a class="btn btn--outline" href="#/site/contacts">${icon('phone', { size: 18 })}<span>Змінити контакти</span></a></li>
      <li><a class="btn btn--outline" href="#/design">${icon('sliders', { size: 18 })}<span>Змінити кольори й шрифти</span></a></li>
      <li><a class="btn btn--outline" href="#/site/backup">${icon('undo', { size: 18 })}<span>Повернути попередню версію</span></a></li>
    </ul>
    <h2 class="block-title">Останні замовлення</h2>
    <div class="frame">${
      recent.length
        ? `<div class="frame__scroll"><table class="table"><thead><tr><th scope="col">Номер</th><th scope="col">Дата</th><th scope="col">Клієнт</th><th scope="col" class="num">Сума</th><th scope="col">Статус</th></tr></thead><tbody>${recent
            .map((order) => `<tr><td><a href="#/orders/${esc(order.id)}">${esc(order.number)}</a></td><td>${esc(date(order.createdAt))}</td><td>${esc(order.customer?.name || '')}</td><td class="num">${esc(money(order.total, order.currency))}</td><td><span class="status status--${esc(order.status)}">${esc(ORDER_STATUS[order.status] || order.status)}</span></td></tr>`)
            .join('')}</tbody></table></div>`
        : `<div class="empty"><h3 class="empty__title">Замовлень поки немає</h3><p>Коли покупець оформить замовлення на сайті, воно з’явиться тут і в розділі «Замовлення».</p><a class="btn btn--outline" href="../" target="_blank" rel="noopener">Відкрити сайт</a></div>`
    }</div>`);
}

// ---------- Товари (шаблон: список і форма) ----------

function moveItem(list, id, dir) {
  const from = list.findIndex((item) => item.id === id);
  const to = from + dir;
  if (from < 0 || to < 0 || to >= list.length) return false;
  list.splice(to, 0, list.splice(from, 1)[0]);
  return true;
}

function moveButtons(id, index, total) {
  return `<span class="row-actions">
    <button type="button" class="icon-btn" data-move="-1" data-id="${esc(id)}" aria-label="Перемістити вище" data-tip="Перемістити вище"${index === 0 ? ' aria-disabled="true"' : ''}>${icon('arrow-up', { size: 18 })}</button>
    <button type="button" class="icon-btn" data-move="1" data-id="${esc(id)}" aria-label="Перемістити нижче" data-tip="Перемістити нижче"${index === total - 1 ? ' aria-disabled="true"' : ''}>${icon('arrow-down', { size: 18 })}</button>
  </span>`;
}

function viewProducts() {
  const main = setMain(`${head('Товари', 'Усі товари каталогу в тому порядку, в якому їх бачить покупець.', `<a class="btn btn--primary" href="#/products/new">${icon('plus', { size: 18 })}<span>Додати товар</span></a>`)}<div data-list></div>`);
  const categoryName = (id) => uk(state.db.categories.find((item) => item.id === id)?.name) || 'Без категорії';
  const badge = { hit: 'Хіт', new: 'Новинка', sale: 'Знижка' };
  current.list = mountList($('[data-list]', main), {
    key: 'products',
    searchLabel: 'Пошук товарів',
    rows: () => state.db.products,
    text: (row) => `${row.name} ${row.sku || ''} ${uk(row.short)}`,
    filters: [
      { key: 'category', label: 'Категорія', options: state.db.categories.map((item) => ({ value: item.id, label: uk(item.name) })), match: (row, value) => row.categoryId === value },
      { key: 'stock', label: 'Наявність', options: [{ value: 'in', label: 'Є в наявності' }, { value: 'out', label: 'Немає в наявності' }], match: (row, value) => (value === 'in') === Boolean(row.inStock) },
    ],
    columns: [
      { label: 'Фото', cls: 'tight', render: (row) => thumb(row.image) },
      { label: 'Назва', render: (row) => `<a href="#/products/${esc(row.id)}">${esc(row.name)}</a><span class="table__sub">${esc(uk(row.pack))}</span>` },
      { label: 'Категорія', render: (row) => esc(categoryName(row.categoryId)) },
      { label: 'Ціна', cls: 'num', render: (row) => esc(money(row.price)) },
      { label: 'Наявність', render: (row) => `<span class="status status--${row.inStock ? 'in' : 'out'}">${row.inStock ? 'Є' : 'Немає'}</span>` },
      { label: 'Позначка', render: (row) => esc(badge[row.badges?.[0]] || '') },
      { label: '', cls: 'tight', render: (row) => moveButtons(row.id, state.db.products.indexOf(row), state.db.products.length) },
    ],
    empty: { title: 'Товарів ще немає', text: 'Додайте перший товар, і він одразу з’явиться в каталозі на сайті.', action: '<a class="btn btn--primary" href="#/products/new">Додати товар</a>' },
    async onAction(button, { refresh }) {
      if (!button.dataset.move) return;
      if (moveItem(state.db.products, button.dataset.id, Number(button.dataset.move))) {
        refresh();
        await saveDb('').catch(() => {});
      }
    },
  });
}

const TEXT_HINT = 'Порожній рядок розділяє абзаци. Рядки, що починаються з «- », стають списком. **Жирний текст** пишіть між двома зірочками, посилання так: [текст](https://адреса).';

function uniqueSlug(list, id) {
  return (value) => (list.some((item) => item.slug === value && item.id !== id) ? 'Така адреса вже зайнята. Змініть її, наприклад додайте цифру.' : '');
}

// ---------- Студійне фото (блок у формі товару) ----------

const STUDIO_BACKGROUNDS = [
  ['catalog', 'Блакитний, як у каталозі'],
  ['site', 'У кольорах сайту'],
  ['white', 'Білий'],
  ['beige', 'Теплий бежевий'],
  ['grey', 'Світло-сірий'],
  ['dark', 'Темно-синій'],
];
const STUDIO_ERRORS = {
  key: 'OpenAI не прийняв ключ. Перевірте ключ у розділі «ШІ-консультант».',
  verify: 'OpenAI просить підтвердити організацію, перш ніж дозволити моделі зображень. Відкрийте platform.openai.com → Settings → Organization → General і натисніть Verify Organization. Доступ з’являється приблизно за 15 хвилин.',
  balance: 'На балансі OpenAI закінчились кошти. Поповніть баланс у кабінеті OpenAI і спробуйте ще раз.',
  blocked: 'OpenAI відхилив ці знімки через свої правила безпеки. Спробуйте інші фото товару.',
  model: 'Модель зображень недоступна для цього ключа. У розділі «ШІ-консультант» очистіть поле «Модель для фото» або вкажіть іншу.',
  busy: 'OpenAI зараз перевантажений. Спробуйте ще раз за хвилину.',
  access: 'OpenAI не дозволив цю дію для ключа. Перевірте права ключа в кабінеті OpenAI.',
  upstream: 'В OpenAI стався збій. Спробуйте ще раз за хвилину.',
  timeout: 'OpenAI не відповів за чотири хвилини. Спробуйте ще раз.',
  network: 'Сервер не зміг зв’язатися з OpenAI. Спробуйте ще раз за хвилину.',
  lost: 'Сервер перезапустився, поки фото готувалося. Спробуйте ще раз.',
  unknown: 'Не вдалося зробити фото. Спробуйте ще раз або виберіть інші знімки.',
};

function studioMessage(error) {
  if (error?.demo) return 'У демо-версії студійні фото недоступні. Вони працюють на сайті, підключеному до сервера.';
  const code = error?.body?.error;
  if (code === 'not_configured') return 'Спершу підключіть ключ OpenAI в розділі «ШІ-консультант»: сервіс «OpenAI або сумісний» і ключ API.';
  if (code === 'limit') return `Сьогодні вже зроблено ${error.body.limit} студійних фото, це денний ліміт. Продовжити можна завтра.`;
  if (code === 'busy') return 'Два фото вже готуються. Дочекайтесь результату і спробуйте ще раз.';
  if (code === 'hour_limit') return 'Забагато спроб за годину. Спробуйте трохи пізніше.';
  if (code === 'no_images' || error?.status === 413) return 'Не вдалося прочитати знімки. Спробуйте фото у форматі JPG або PNG.';
  if (error?.status === 401) return 'Сесія завершилась. Оновіть сторінку й увійдіть знову.';
  if (error?.status && !error.reason) return 'Не вдалося надіслати знімки на сервер. Перевірте з’єднання і спробуйте ще раз.';
  return STUDIO_ERRORS[error?.reason] || STUDIO_ERRORS.unknown;
}

/** З кількох знімків товару нейронка робить студійне фото. Стан живе тут і не губиться, коли форма перемальовується. */
function studioField() {
  const MAX = 4;
  const view = { photos: [], background: 'catalog', busy: false, startedAt: 0, result: '', applied: '', error: '', detail: '' };
  try {
    const saved = localStorage.getItem('luna:admin:studio-bg');
    if (STUDIO_BACKGROUNDS.some(([key]) => key === saved)) view.background = saved;
  } catch {
    /* сховище недоступне: лишається стандартний фон */
  }
  const ready = !IS_DEMO && Boolean(state.assistant?.imageReady);
  let slot = null;
  let form = null;
  let ticker = 0;
  const elapsed = () => {
    const seconds = Math.max(0, Math.round((Date.now() - view.startedAt) / 1000));
    return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
  };
  const src = (path) => (/^(data:|blob:|https?:)/i.test(path) ? path : `../${path.replace(/^\/+/, '')}`);

  function html() {
    const count = view.photos.length;
    const setup = IS_DEMO
      ? '<p class="banner banner--warn">У демо-версії студійні фото недоступні. Вони працюють на сайті, підключеному до сервера.</p>'
      : ready
        ? ''
        : '<p class="banner banner--warn"><span>Щоб робити студійні фото, підключіть ключ OpenAI.</span><a class="btn btn--outline" href="#/assistant">Відкрити «ШІ-консультант»</a></p>';
    const photos = count
      ? `<ul class="studio__photos" aria-label="Вибрані знімки">${view.photos
          .map((photo, index) => `<li class="studio__photo"><img src="${esc(photo.url)}" alt="Знімок ${index + 1}"><button type="button" class="icon-btn studio__remove" data-studio-remove="${index}" aria-label="Прибрати знімок ${index + 1}" data-tip="Прибрати знімок">${icon('x', { size: 18 })}</button></li>`)
          .join('')}</ul>`
      : '';
    const pick = count < MAX && !view.busy ? `<button type="button" class="btn btn--outline" data-studio-pick>${icon('upload', { size: 18 })}<span>${count ? 'Додати ще знімок' : 'Вибрати знімки товару'}</span></button>` : '';
    const controls = count && !view.busy
      ? `<div class="studio__controls">
          <div class="field studio__bg"><label for="studio-bg">Фон студійного фото</label><select id="studio-bg" data-studio-bg>${STUDIO_BACKGROUNDS.map(([key, label]) => `<option value="${key}"${key === view.background ? ' selected' : ''}>${esc(label)}</option>`).join('')}</select></div>
          <button type="button" class="btn btn--primary" data-studio-run>${icon('sparkles', { size: 18 })}<span>${view.result ? 'Зробити інший варіант' : 'Зробити студійне фото'}</span></button>
        </div>
        <p class="field__hint">Одне фото коштує кілька центів з балансу OpenAI.</p>`
      : '';
    const work = view.busy
      ? `<div class="studio__work" role="status"><div class="studio__shot studio__shot--wait" aria-hidden="true">${icon('sparkles', { size: 28 })}</div><div><p><strong>Нейронка розглядає знімки й робить студійне фото.</strong></p><p class="field__hint">Зазвичай це до двох хвилин. Форму можна заповнювати далі. Минуло <span data-studio-time>${elapsed()}</span></p></div></div>`
      : '';
    const result = view.result && !view.busy
      ? `<div class="studio__result">
          <img class="studio__shot" src="${esc(src(view.result))}" alt="Готове студійне фото">
          <div class="studio__done">
            ${view.applied ? `<p class="studio__ok" role="status">${icon('check-circle', { size: 18 })}<span>${view.applied === 'main' ? 'Поставлено головним фото.' : 'Додано до додаткових фото.'} Натисніть «Зберегти зміни».</span></p>` : ''}
            <div class="media__actions">
              ${view.applied === 'main' ? '' : `<button type="button" class="btn btn--outline" data-studio-apply="main">${icon('image', { size: 18 })}<span>Поставити головним фото</span></button>`}
              ${view.applied === 'extra' ? '' : '<button type="button" class="btn btn--text" data-studio-apply="extra">Додати до додаткових фото</button>'}
            </div>
            <p class="field__hint">Звірте написи на упаковці зі справжніми: нейронка інколи змінює дрібний текст. Якщо щось не так, зробіть інший варіант.</p>
          </div>
        </div>`
      : '';
    const error = view.error
      ? `<div class="banner banner--error" role="alert"><span>${esc(view.error)}</span>${view.detail ? '<button type="button" class="btn btn--text" data-studio-copy>Скопіювати деталі</button>' : ''}</div>`
      : '';
    return `<div class="studio">
      <div class="studio__head">
        <span class="studio__icon" aria-hidden="true">${icon('sparkles', { size: 20 })}</span>
        <div><h3 class="studio__title">Студійне фото з ваших знімків</h3><p class="field__hint">Сфотографуйте товар телефоном з одного-чотирьох боків: спереду, збоку, етикетку зблизька. Нейронка прибере фон і зробить знімок, як у каталозі.</p></div>
      </div>
      ${setup}
      ${photos}
      ${pick ? `<div>${pick}</div>` : ''}
      <input type="file" accept="image/jpeg,image/png,image/webp" multiple hidden data-studio-input aria-label="Знімки товару">
      ${controls}
      ${work}
      ${error}
      ${result}
    </div>`;
  }

  function paint() {
    if (slot?.isConnected) slot.innerHTML = html();
  }

  function apply(kind) {
    const url = view.result;
    if (!url || !form) return;
    if (kind === 'main') {
      const previous = form.draft().image;
      view.applied = 'main';
      form.update((draft) => {
        draft.image = url;
      });
      if (previous && previous !== url) {
        toast('Головне фото замінено студійним', {
          action: 'Повернути попереднє',
          timeout: 9000,
          onAction: () => {
            if (!slot?.isConnected) return;
            view.applied = '';
            form.update((draft) => {
              draft.image = previous;
            });
          },
        });
      }
    } else {
      const list = (form.draft().images || []).filter((item) => item && item.src);
      if (list.length >= 8) {
        toast('У товару вже вісім додаткових фото. Приберіть одне, щоб додати це.', { type: 'error' });
        return;
      }
      view.applied = 'extra';
      form.update((draft) => {
        draft.images = [...list, { src: url }];
      });
    }
  }

  async function run() {
    if (view.busy) return;
    if (IS_DEMO || !ready) {
      view.error = studioMessage(IS_DEMO ? { demo: true } : { body: { error: 'not_configured' } });
      view.detail = '';
      paint();
      return;
    }
    Object.assign(view, { busy: true, startedAt: Date.now(), error: '', detail: '', applied: '' });
    paint();
    clearInterval(ticker);
    ticker = setInterval(() => {
      const node = slot?.isConnected ? $('[data-studio-time]', slot) : null;
      if (node) node.textContent = elapsed();
    }, 1000);
    try {
      const images = [];
      for (const photo of view.photos) images.push(await blobToDataUrl(await prepareImage(photo.file, 1536, 0.9)));
      const job = await store.studio({ images, background: view.background });
      view.result = job.url;
      // У товару ще немає головного фото: студійне одразу стає ним, щоб не робити зайвого кроку.
      if (form && slot?.isConnected && !form.draft().image) {
        view.busy = false;
        apply('main');
        toast('Студійне фото готове й поставлене головним. Натисніть «Зберегти зміни».', { timeout: 8000 });
      } else {
        toast('Студійне фото готове');
      }
    } catch (error) {
      view.error = studioMessage(error);
      view.detail = error?.demo ? '' : JSON.stringify({ reason: error?.reason || error?.body?.error || 'network', code: error?.status || '', detail: error?.detail || '', time: new Date().toISOString() });
    } finally {
      clearInterval(ticker);
      view.busy = false;
      paint();
    }
  }

  async function addFiles(files) {
    const free = MAX - view.photos.length;
    const picked = Array.from(files || []).filter((file) => /^image\//.test(file.type));
    if (!picked.length) return;
    if (picked.length > free) toast(`Можна додати до ${MAX} знімків. Зайві не додано.`, { type: 'error' });
    for (const file of picked.slice(0, free)) view.photos.push({ file, url: URL.createObjectURL(file) });
    view.error = '';
    paint();
    $('[data-studio-run]', slot)?.focus();
  }

  return {
    custom: 'studio',
    mount(element, api) {
      slot = element;
      form = api;
      paint();
      slot.addEventListener('click', async (event) => {
        const button = event.target.closest('button');
        if (!button) return;
        if (button.hasAttribute('data-studio-pick')) $('[data-studio-input]', slot)?.click();
        else if (button.dataset.studioRemove) {
          const [removed] = view.photos.splice(Number(button.dataset.studioRemove), 1);
          if (removed) URL.revokeObjectURL(removed.url);
          paint();
          $('[data-studio-pick]', slot)?.focus();
        } else if (button.hasAttribute('data-studio-run')) run();
        else if (button.dataset.studioApply) apply(button.dataset.studioApply);
        else if (button.hasAttribute('data-studio-copy')) {
          try {
            await navigator.clipboard.writeText(view.detail);
            toast('Деталі помилки скопійовано');
          } catch {
            toast(view.detail, { type: 'error', timeout: 20000 });
          }
        }
      });
      slot.addEventListener('change', (event) => {
        if (event.target.matches('[data-studio-input]')) addFiles(event.target.files);
        else if (event.target.matches('[data-studio-bg]')) {
          view.background = event.target.value;
          try {
            localStorage.setItem('luna:admin:studio-bg', view.background);
          } catch {
            /* вибір діє до перезавантаження сторінки */
          }
        }
      });
    },
    dispose() {
      clearInterval(ticker);
      for (const photo of view.photos) URL.revokeObjectURL(photo.url);
    },
  };
}

/** Чернетка товару в тому вигляді, у якому її побачить сайт: без порожніх фото й нульових цін. */
function previewProduct(draft) {
  const product = clone(draft);
  for (const code of Object.keys(product.prices || {})) if (!Number(product.prices[code])) delete product.prices[code];
  product.images = (product.images || []).filter((item) => item && item.src);
  return product;
}

function viewProductForm(id) {
  const isNew = id === 'new';
  const existing = state.db.products.find((item) => item.id === id);
  if (!isNew && !existing) return viewMissing('Товар не знайдено', '/products', 'Усі товари');
  const value = existing || {
    id: `p-${uid('').slice(1)}`, slug: '', name: '', categoryId: state.db.categories[0]?.id || '', price: 0, oldPrice: 0, prices: {}, sku: '',
    pack: blank(), short: blank(), description: blank(), composition: blank(), usage: blank(), warnings: blank(), badges: [], inStock: true, featured: false, image: '', video: '',
  };
  const cur = base();
  const copyButton = isNew ? '' : `<button type="button" class="btn btn--outline" data-duplicate>${icon('copy', { size: 18 })}<span>Створити копію</span></button><a class="btn btn--outline" href="../product/${esc(existing.slug)}" target="_blank" rel="noopener">${icon('external', { size: 18 })}<span>Відкрити на сайті</span></a>`;
  const main = setMain(`${head(isNew ? 'Новий товар' : existing.name, isNew ? 'Заповніть назву, ціну й фото. Решту можна додати пізніше.' : 'Зміни з’являться на сайті одразу після збереження.', copyButton, { href: '/products', label: 'Усі товари' })}
    <div class="pedit">
      <div class="pedit__form" data-form-host></div>
      <aside class="pedit__side" aria-label="Перегляд товару на сайті">
        <button type="button" class="btn btn--outline pedit__toggle" data-pv-toggle aria-expanded="false" aria-controls="pedit-panels">${icon('eye', { size: 18 })}<span>Показати перегляд на сайті</span></button>
        <div class="pedit__panels" id="pedit-panels" data-pv-panels>
          <section class="pv pv--card" aria-labelledby="pv-card-title">
            <div class="pv__head"><h2 class="pv__title" id="pv-card-title">Картка в каталозі</h2></div>
            <div class="pv__frame pv__frame--card" data-pv-wrap="card"><iframe title="Картка товару в каталозі" data-pv-frame="card" tabindex="-1"></iframe></div>
          </section>
          <section class="pv pv--page" aria-labelledby="pv-page-title">
            <div class="pv__head"><h2 class="pv__title" id="pv-page-title">Сторінка товару</h2><div class="langs" role="group" aria-label="Ширина перегляду"><button type="button" aria-pressed="true" data-pv-width="mobile" aria-label="Показати як на телефоні" data-tip="Показати як на телефоні">${icon('smartphone', { size: 18 })}</button><button type="button" aria-pressed="false" data-pv-width="desktop" aria-label="Показати як на комп’ютері" data-tip="Показати як на комп’ютері">${icon('monitor', { size: 18 })}</button></div></div>
            <div class="pv__frame pv__frame--page pv__frame--mobile" data-pv-wrap="page"><iframe title="Сторінка товару на сайті" data-pv-frame="page" tabindex="-1"></iframe></div>
          </section>
          <p class="pv__note">Тут видно ще не збережені зміни. Відвідувачі побачать їх після «Зберегти зміни».</p>
        </div>
      </aside>
    </div>`);
  $('[data-duplicate]', main)?.addEventListener('click', async () => {
    const copy = clone(existing);
    copy.id = `p-${uid('').slice(1)}`;
    copy.name = `${existing.name} (копія)`;
    let slug = `${existing.slug}-copy`;
    for (let n = 2; state.db.products.some((item) => item.slug === slug); n += 1) slug = `${existing.slug}-copy-${n}`;
    copy.slug = slug;
    copy.featured = false;
    state.db.products.splice(state.db.products.indexOf(existing) + 1, 0, copy);
    await saveDb('Копію створено. Змініть назву й збережіть.').catch(() => {});
    go(`#/products/${copy.id}`);
  });

  // Перегляд: два вікна сайту, яким форма надсилає чернетку товару після кожної зміни.
  const side = $('.pedit__side', main);
  const panels = $('[data-pv-panels]', main);
  const frames = { card: $('[data-pv-frame="card"]', main), page: $('[data-pv-frame="page"]', main) };
  const wraps = { card: $('[data-pv-wrap="card"]', main), page: $('[data-pv-wrap="page"]', main) };
  const wide = matchMedia('(min-width: 1280px)');
  const CARD_WIDTH = 300;
  let previewDraft = previewProduct(value);
  let previewLang = 'uk';
  let pageWidth = 'mobile';
  let cardHeight = 0;
  let sendTimer = 0;
  let loaded = false;
  const post = (name) => frames[name].contentWindow?.postMessage({ type: 'luna:product', view: name, lang: previewLang, product: previewDraft }, location.origin);
  const fit = () => {
    if (!panels.clientWidth) return;
    // Коли місця на два повні вікна бракує, картка зменшується, щоб сторінка товару лишалась поруч і на видноті.
    const cardScale = panels.clientWidth >= CARD_WIDTH + 16 + 390 ? 1 : 0.7;
    wraps.card.style.width = `${CARD_WIDTH * cardScale}px`;
    wraps.card.style.height = `${Math.max(120, cardHeight) * cardScale}px`;
    frames.card.style.height = `${Math.max(120, cardHeight)}px`;
    frames.card.style.transform = cardScale === 1 ? '' : `scale(${cardScale})`;
    const width = pageWidth === 'desktop' ? 1280 : 390;
    const scale = Math.min(1, wraps.page.clientWidth / width);
    frames.page.style.width = `${width}px`;
    frames.page.style.height = `${wraps.page.clientHeight / scale}px`;
    frames.page.style.transform = scale === 1 ? '' : `scale(${scale})`;
  };
  const observer = new ResizeObserver(fit);
  observer.observe(panels);
  observer.observe(wraps.page);
  const onMessage = (event) => {
    if (event.origin !== location.origin) return;
    const name = event.source === frames.card.contentWindow ? 'card' : event.source === frames.page.contentWindow ? 'page' : '';
    if (!name) return;
    if (event.data?.type === 'luna:preview-ready') post(name);
    else if (event.data?.type === 'luna:preview-size') {
      wraps[name].classList.add('is-ready');
      if (name === 'card') {
        cardHeight = Math.min(900, Number(event.data.height) || 0);
        fit();
      }
    }
  };
  window.addEventListener('message', onMessage);
  const load = () => {
    if (loaded) return;
    loaded = true;
    const url = IS_DEMO ? '../cart/?preview=1' : '../cart?preview=1';
    frames.card.src = url;
    frames.page.src = url;
  };
  const onWide = () => {
    if (wide.matches) load();
  };
  wide.addEventListener('change', onWide);
  onWide();
  side.addEventListener('click', (event) => {
    const button = event.target.closest('button');
    if (!button) return;
    if (button.hasAttribute('data-pv-toggle')) {
      const open = !side.classList.contains('is-open');
      side.classList.toggle('is-open', open);
      button.setAttribute('aria-expanded', String(open));
      $('span', button).textContent = open ? 'Сховати перегляд' : 'Показати перегляд на сайті';
      if (open) {
        load();
        fit();
      }
    } else if (button.dataset.pvWidth) {
      pageWidth = button.dataset.pvWidth;
      wraps.page.classList.toggle('pv__frame--mobile', pageWidth === 'mobile');
      for (const other of $$('[data-pv-width]', side)) other.setAttribute('aria-pressed', String(other === button));
      fit();
    }
  });
  const studio = studioField();
  current.dispose = () => {
    window.removeEventListener('message', onMessage);
    wide.removeEventListener('change', onWide);
    observer.disconnect();
    clearTimeout(sendTimer);
    studio.dispose();
  };

  current.form = mountForm($('[data-form-host]', main), {
    id: `product:${id}`,
    title: isNew ? 'Новий товар' : existing.name,
    isNew,
    value,
    fields: [
      { group: 'Основне' },
      { key: 'name', label: 'Назва', type: 'text', required: true },
      { key: 'slug', label: 'Адреса сторінки', type: 'slug', from: 'name', required: true, hint: 'Латинські літери, цифри й дефіси. Наприклад: coral-boswellia', validate: uniqueSlug(state.db.products, value.id) },
      { key: 'categoryId', label: 'Категорія', type: 'select', half: true, options: state.db.categories.map((item) => ({ value: item.id, label: uk(item.name) })) },
      { key: 'pack', label: 'Фасування', type: 'text', i18n: true, half: true, placeholder: '90 капсул' },
      { key: 'short', label: 'Короткий опис', type: 'textarea', rows: 2, i18n: true, hint: 'Один рядок для картки товару.' },
      { group: 'Ціна', hint: `Основна ціна вказується у ${cur}. Ціни в інших валютах рахуються за курсом із розділу «Сайт», якщо не вказати їх окремо.` },
      { key: 'price', label: `Ціна, ${cur}`, type: 'number', required: true, half: true, step: '0.01', blankZero: true, requiredMessage: 'Вкажіть ціну товару' },
      { key: 'oldPrice', label: `Стара ціна, ${cur}`, type: 'number', optional: true, half: true, step: '0.01', blankZero: true, hint: 'Якщо більша за ціну, на сайті буде перекреслена.' },
      ...CURRENCIES.filter((code) => code !== cur).map((code) => ({ key: `prices.${code}`, label: `Ціна, ${code}`, type: 'number', optional: true, half: true, step: '0.01', blankZero: true, hint: 'Порожнє поле рахується за курсом.' })),
      { group: 'Фото й відео' },
      studio,
      { key: 'image', label: 'Головне фото', type: 'image', hint: 'Фото показується повністю, без обрізання. Найкраще виглядає квадратне.' },
      { key: 'images', label: 'Додаткові фото', type: 'list', itemLabel: 'Фото', addLabel: 'Додати фото', max: 8, hint: 'Наприклад, упаковка збоку чи склад на етикетці. На сторінці товару їх можна гортати.', fields: [{ key: 'src', label: 'Фото', type: 'image' }], newItem: () => ({ src: '' }) },
      { key: 'video', label: 'Відео', type: 'video', optional: true, hint: 'Посилання на YouTube або файл MP4/WebM.' },
      { group: 'Опис', hint: TEXT_HINT },
      { key: 'description', label: 'Опис', type: 'textarea', rows: 6, i18n: true },
      { key: 'composition', label: 'Склад', type: 'textarea', rows: 4, i18n: true },
      { key: 'usage', label: 'Як приймати', type: 'textarea', rows: 3, i18n: true },
      { key: 'warnings', label: 'Застереження', type: 'textarea', rows: 3, i18n: true },
      { group: 'Показ на сайті' },
      { key: 'inStock', label: 'Є в наявності', type: 'toggle' },
      { key: 'featured', label: 'Показувати на головній', type: 'toggle' },
      { key: 'badges', label: 'Позначка на фото', type: 'badge', half: true },
      { key: 'sku', label: 'Артикул', type: 'text', optional: true, half: true },
    ],
    onChange(draft) {
      // Невелика пауза, щоб перегляд не перемальовувався на кожну літеру.
      clearTimeout(sendTimer);
      sendTimer = setTimeout(() => {
        previewDraft = previewProduct(draft);
        post('card');
        post('page');
      }, 200);
    },
    onLang(code) {
      previewLang = code;
      post('card');
      post('page');
    },
    async onSubmit(draft) {
      for (const code of Object.keys(draft.prices || {})) if (!Number(draft.prices[code])) delete draft.prices[code];
      draft.images = (draft.images || []).filter((item) => item && item.src);
      if (isNew) state.db.products.push(draft);
      else state.db.products.splice(state.db.products.indexOf(existing), 1, draft);
      await saveDb('Товар збережено');
      go('#/products');
    },
    onCancel: () => go('#/products'),
    danger: isNew ? null : {
      label: 'Видалити товар',
      text: 'Товар зникне з каталогу й зі сторінок сайту.',
      title: `Видалити товар «${existing.name}»?`,
      body: 'Сторінка товару перестане відкриватись. Цю дію не можна скасувати.',
      confirm: 'Видалити товар',
      async onDelete() {
        state.db.products = state.db.products.filter((item) => item.id !== existing.id);
        await saveDb('Товар видалено');
        go('#/products');
      },
    },
  });
}

// ---------- Категорії ----------

function viewCategories() {
  const main = setMain(`${head('Категорії', 'Розділи каталогу. На головній вони показані блоком «З чого почати».', `<a class="btn btn--primary" href="#/categories/new">${icon('plus', { size: 18 })}<span>Додати категорію</span></a>`)}<div data-list></div>`);
  current.list = mountList($('[data-list]', main), {
    key: 'categories',
    searchLabel: 'Пошук категорій',
    rows: () => state.db.categories,
    text: (row) => `${uk(row.name)} ${row.slug}`,
    columns: [
      { label: 'Фото', cls: 'tight', render: (row) => thumb(row.image) },
      { label: 'Назва', render: (row) => `<a href="#/categories/${esc(row.id)}">${esc(uk(row.name))}</a>` },
      { label: 'Товарів', cls: 'num', render: (row) => String(state.db.products.filter((item) => item.categoryId === row.id).length) },
      { label: '', cls: 'tight', render: (row) => moveButtons(row.id, state.db.categories.indexOf(row), state.db.categories.length) },
    ],
    empty: { title: 'Категорій ще немає', text: 'Додайте категорію, щоб покупцям було легше знайти потрібне.', action: '<a class="btn btn--primary" href="#/categories/new">Додати категорію</a>' },
    async onAction(button, { refresh }) {
      if (button.dataset.move && moveItem(state.db.categories, button.dataset.id, Number(button.dataset.move))) {
        refresh();
        await saveDb('').catch(() => {});
      }
    },
  });
}

function viewCategoryForm(id) {
  const isNew = id === 'new';
  const existing = state.db.categories.find((item) => item.id === id);
  if (!isNew && !existing) return viewMissing('Категорію не знайдено', '/categories', 'Усі категорії');
  const value = existing || { id: `c-${uid('').slice(1)}`, slug: '', name: blank(), description: blank(), note: blank(), image: '' };
  const count = existing ? state.db.products.filter((item) => item.categoryId === existing.id).length : 0;
  const main = setMain(`${head(isNew ? 'Нова категорія' : uk(existing.name), '', '', { href: '/categories', label: 'Усі категорії' })}<div data-form-host></div>`, { narrow: true });
  current.form = mountForm($('[data-form-host]', main), {
    id: `category:${id}`,
    title: isNew ? 'Нова категорія' : uk(existing.name),
    isNew,
    value,
    fields: [
      { group: 'Категорія' },
      { key: 'name', label: 'Назва', type: 'text', i18n: true, required: true },
      { key: 'slug', label: 'Адреса в каталозі', type: 'slug', from: 'name.uk', required: true, hint: 'Латинські літери, цифри й дефіси. Наприклад: joints', validate: uniqueSlug(state.db.categories, value.id) },
      { key: 'description', label: 'Опис', type: 'textarea', rows: 3, i18n: true, hint: 'Показується на головній і над списком товарів.' },
      { key: 'note', label: 'Примітка на сторінці товару', type: 'textarea', rows: 2, i18n: true, optional: true, hint: 'Наприклад, застереження для дієтичних добавок.' },
      { key: 'image', label: 'Фото', type: 'image' },
    ],
    async onSubmit(draft) {
      if (isNew) state.db.categories.push(draft);
      else state.db.categories.splice(state.db.categories.indexOf(existing), 1, draft);
      await saveDb('Категорію збережено');
      go('#/categories');
    },
    onCancel: () => go('#/categories'),
    danger: isNew ? null : {
      label: 'Видалити категорію',
      text: count ? `У категорії зараз товарів: ${count}. Вони залишаться в каталозі без категорії.` : 'У категорії немає товарів.',
      title: `Видалити категорію «${uk(existing.name)}»?`,
      body: count ? `Товари (${count}) залишаться в каталозі, але без категорії. Цю дію не можна скасувати.` : 'Цю дію не можна скасувати.',
      confirm: 'Видалити категорію',
      async onDelete() {
        state.db.categories = state.db.categories.filter((item) => item.id !== existing.id);
        await saveDb('Категорію видалено');
        go('#/categories');
      },
    },
  });
}

// ---------- Статті ----------

function viewArticles() {
  const main = setMain(`${head('Статті', 'Матеріали розділу «Знання». Нові статті показуються на головній.', `<a class="btn btn--primary" href="#/articles/new">${icon('plus', { size: 18 })}<span>Додати статтю</span></a>`)}<div data-list></div>`);
  current.list = mountList($('[data-list]', main), {
    key: 'articles',
    searchLabel: 'Пошук статей',
    rows: () => state.db.articles,
    text: (row) => `${uk(row.title)} ${uk(row.excerpt)}`,
    filters: [{ key: 'status', label: 'Статус', options: [{ value: 'on', label: 'Опубліковано' }, { value: 'off', label: 'Чернетка' }], match: (row, value) => (value === 'on') === (row.published !== false) }],
    columns: [
      { label: 'Обкладинка', cls: 'tight', render: (row) => thumb(row.cover) },
      { label: 'Заголовок', render: (row) => `<a href="#/articles/${esc(row.id)}">${esc(uk(row.title))}</a>` },
      { label: 'Дата', render: (row) => esc(date(row.date, false)) },
      { label: 'Статус', render: (row) => `<span class="status status--${row.published !== false ? 'in' : 'out'}">${row.published !== false ? 'Опубліковано' : 'Чернетка'}</span>` },
    ],
    empty: { title: 'Статей ще немає', text: 'Статті допомагають покупцям розібратись у темі й довіряти магазину.', action: '<a class="btn btn--primary" href="#/articles/new">Додати статтю</a>' },
  });
}

function viewArticleForm(id) {
  const isNew = id === 'new';
  const existing = state.db.articles.find((item) => item.id === id);
  if (!isNew && !existing) return viewMissing('Статтю не знайдено', '/articles', 'Усі статті');
  const value = existing || { id: `a-${uid('').slice(1)}`, slug: '', date: new Date().toISOString().slice(0, 10), published: true, cover: '', video: '', title: blank(), excerpt: blank(), body: blank() };
  const main = setMain(`${head(isNew ? 'Нова стаття' : uk(existing.title), '', '', { href: '/articles', label: 'Усі статті' })}<div data-form-host></div>`, { narrow: true });
  current.form = mountForm($('[data-form-host]', main), {
    id: `article:${id}`,
    title: isNew ? 'Нова стаття' : uk(existing.title),
    isNew,
    value,
    fields: [
      { group: 'Стаття' },
      { key: 'title', label: 'Заголовок', type: 'text', i18n: true, required: true },
      { key: 'slug', label: 'Адреса сторінки', type: 'slug', from: 'title.uk', required: true, hint: 'Латинські літери, цифри й дефіси.', validate: uniqueSlug(state.db.articles, value.id) },
      { key: 'date', label: 'Дата', type: 'date', half: true },
      { key: 'published', label: 'Опубліковано', type: 'toggle', half: true },
      { key: 'excerpt', label: 'Короткий анонс', type: 'textarea', rows: 2, i18n: true },
      { key: 'body', label: 'Текст', type: 'textarea', rows: 14, i18n: true, hint: TEXT_HINT },
      { group: 'Обкладинка й відео' },
      { key: 'cover', label: 'Обкладинка', type: 'image' },
      { key: 'video', label: 'Відео', type: 'video', optional: true, hint: 'Посилання на YouTube або файл MP4/WebM.' },
    ],
    async onSubmit(draft) {
      if (isNew) state.db.articles.unshift(draft);
      else state.db.articles.splice(state.db.articles.indexOf(existing), 1, draft);
      state.db.articles.sort((a, b) => String(b.date).localeCompare(String(a.date)));
      await saveDb('Статтю збережено');
      go('#/articles');
    },
    onCancel: () => go('#/articles'),
    danger: isNew ? null : {
      label: 'Видалити статтю',
      text: 'Стаття зникне з розділу «Знання».',
      title: `Видалити статтю «${uk(existing.title)}»?`,
      body: 'Сторінка статті перестане відкриватись. Цю дію не можна скасувати.',
      confirm: 'Видалити статтю',
      async onDelete() {
        state.db.articles = state.db.articles.filter((item) => item.id !== existing.id);
        await saveDb('Статтю видалено');
        go('#/articles');
      },
    },
  });
}

// ---------- Замовлення (шаблон: список і деталі запису) ----------

function viewOrders() {
  const main = setMain(`${head('Замовлення', 'Заявки з кошика. Спершу нові.', state.orders.length ? `<button type="button" class="btn btn--outline" data-csv>${icon('download', { size: 18 })}<span>Завантажити таблицю</span></button>` : '')}<div data-list></div>`);
  $('[data-csv]', main)?.addEventListener('click', () => {
    const cell = (value) => `"${String(value ?? '').replace(/"/g, '""')}"`;
    const rows = [['Номер', 'Дата', 'Статус', 'Ім’я', 'Телефон', 'Email', 'Країна', 'Місто', 'Адреса', 'Оплата', 'Товари', 'Сума', 'Валюта', 'Коментар']];
    for (const order of state.orders) {
      rows.push([order.number, date(order.createdAt), ORDER_STATUS[order.status] || order.status, order.customer?.name, order.customer?.phone, order.customer?.email, COUNTRY[order.delivery?.country] || order.delivery?.country, order.delivery?.city, order.delivery?.address, PAYMENT[order.payment] || order.payment, order.items.map((item) => `${item.name} × ${item.qty}`).join('; '), order.total, order.currency, order.comment]);
    }
    // Позначка BOM на початку потрібна, щоб Excel правильно показав українські літери.
    const blob = new Blob(['\ufeff' + rows.map((row) => row.map(cell).join(';')).join('\r\n')], { type: 'text/csv;charset=utf-8' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = `luna-orders-${new Date().toISOString().slice(0, 10)}.csv`;
    link.click();
    URL.revokeObjectURL(link.href);
    toast('Таблицю замовлень завантажено. Її можна відкрити в Excel.');
  });
  current.list = mountList($('[data-list]', main), {
    key: 'orders',
    searchLabel: 'Пошук замовлень',
    rows: () => state.orders,
    text: (row) => `${row.number} ${row.customer?.name || ''} ${row.customer?.phone || ''}`,
    filters: [{ key: 'status', label: 'Статус', options: Object.entries(ORDER_STATUS).map(([value, label]) => ({ value, label })), match: (row, value) => row.status === value }],
    columns: [
      { label: 'Номер', render: (row) => `<a href="#/orders/${esc(row.id)}">${esc(row.number)}</a>` },
      { label: 'Дата', render: (row) => esc(date(row.createdAt)) },
      { label: 'Клієнт', render: (row) => `${esc(row.customer?.name || '')}<span class="table__sub">${esc(row.customer?.phone || '')}</span>` },
      { label: 'Сума', cls: 'num', render: (row) => esc(money(row.total, row.currency)) },
      { label: 'Статус', render: (row) => `<span class="status status--${esc(row.status)}">${esc(ORDER_STATUS[row.status] || row.status)}</span>` },
    ],
    empty: { title: 'Замовлень поки немає', text: 'Коли покупець оформить замовлення на сайті, воно з’явиться тут.', action: '<a class="btn btn--outline" href="../" target="_blank" rel="noopener">Відкрити сайт</a>' },
  });
}

function viewOrder(id) {
  const order = state.orders.find((item) => item.id === id);
  if (!order) return viewMissing('Замовлення не знайдено', '/orders', 'Усі замовлення');
  const fact = (label, value) => (value ? `<div><dt>${esc(label)}</dt><dd>${esc(value)}</dd></div>` : '');
  const main = setMain(`<a class="back" href="#/orders">${icon('arrow-left', { size: 18 })}<span>Усі замовлення</span></a>
    <div class="page__head"><div><h1 class="page__title">Замовлення ${esc(order.number)}</h1>
      <p class="detail__meta"><span class="status status--${esc(order.status)}" data-status-label>${esc(ORDER_STATUS[order.status] || order.status)}</span><span>${esc(date(order.createdAt))}</span><span>Мова сайту: ${esc(LANG_NAMES[order.lang] || '')}</span></p></div>
      <div class="page__actions"><div class="field"><label for="order-status">Статус</label><select id="order-status" data-status>${Object.entries(ORDER_STATUS).map(([value, label]) => `<option value="${value}"${value === order.status ? ' selected' : ''}>${label}</option>`).join('')}</select></div></div>
    </div>
    <div class="detail">
      <section><h2 class="block-title">Склад замовлення</h2><div class="frame"><div class="frame__scroll"><table class="table"><thead><tr><th scope="col">Товар</th><th scope="col" class="num">Кількість</th><th scope="col" class="num">Ціна</th><th scope="col" class="num">Сума</th></tr></thead><tbody>
        ${order.items.map((item) => `<tr><td>${esc(item.name)}<span class="table__sub">${esc(item.pack || '')}</span></td><td class="num">${item.qty}</td><td class="num">${esc(money(item.price, order.currency))}</td><td class="num">${esc(money(item.price * item.qty, order.currency))}</td></tr>`).join('')}
        <tr><td colspan="3"><strong>Разом</strong></td><td class="num"><strong>${esc(money(order.total, order.currency))}</strong></td></tr>
      </tbody></table></div></div></section>
      <section><h2 class="block-title">Клієнт і доставка</h2><div class="frame"><dl class="facts">
        ${fact('Ім’я', order.customer?.name)}${fact('Телефон', order.customer?.phone)}${fact('Email', order.customer?.email)}
        ${fact('Країна', COUNTRY[order.delivery?.country] || order.delivery?.country)}${fact('Місто', order.delivery?.city)}${fact('Адреса або відділення', order.delivery?.address)}
        ${fact('Оплата', PAYMENT[order.payment] || order.payment)}${fact('Коментар', order.comment)}
      </dl></div></section>
      <section class="danger-zone"><h2 class="form__group-title">Видалити замовлення</h2><p>Замовлення зникне зі списку. Цю дію не можна скасувати.</p><button type="button" class="btn btn--danger-outline" data-delete>${icon('trash', { size: 18 })}<span>Видалити замовлення</span></button></section>
    </div>`);
  $('[data-status]', main).addEventListener('change', async (event) => {
    const previous = order.status;
    order.status = event.target.value;
    try {
      await store.updateOrder(order.id, { status: order.status });
      const label = $('[data-status-label]', main);
      label.className = `status status--${order.status}`;
      label.textContent = ORDER_STATUS[order.status];
      refreshNav('/orders');
      toast(`Статус змінено на «${ORDER_STATUS[order.status]}»`);
    } catch (failure) {
      order.status = previous;
      event.target.value = previous;
      errorToast('Не вдалося змінити статус. Спробуйте ще раз.', failure);
    }
  });
  $('[data-delete]', main).addEventListener('click', async () => {
    const ok = await confirmDialog({ title: `Видалити замовлення ${order.number}?`, body: `Замовлення клієнта ${order.customer?.name || ''} зникне зі списку. Цю дію не можна скасувати.`, confirm: 'Видалити замовлення' });
    if (!ok) return;
    try {
      await store.deleteOrder(order.id);
      state.orders = state.orders.filter((item) => item.id !== order.id);
      toast('Замовлення видалено');
      go('#/orders');
    } catch (failure) {
      errorToast('Не вдалося видалити замовлення. Спробуйте ще раз.', failure);
    }
  });
}

// ---------- Повідомлення (шаблон: вхідні) ----------

function viewMessages() {
  let onlyUnread = false;
  const main = setMain(`${head('Повідомлення', 'Звернення з форми на сторінці «Контакти».')}
    <div class="tabs" role="group" aria-label="Які повідомлення показати"><button type="button" aria-pressed="true" data-tab="all">Усі</button><button type="button" aria-pressed="false" data-tab="unread">Непрочитані</button></div>
    <div data-list></div>`);
  const list = mountList($('[data-list]', main), {
    key: 'messages',
    searchLabel: 'Пошук повідомлень',
    rows: () => (onlyUnread ? state.messages.filter((item) => !item.read) : state.messages),
    text: (row) => `${row.name} ${row.contact} ${row.message}`,
    renderRows: (rows) =>
      `<ul class="inbox">${rows
        .map(
          (row) => `<li class="inbox__item${row.read ? '' : ' inbox__item--unread'}">
          <div class="inbox__head"><span class="inbox__name">${row.read ? '' : '<span class="sr-only">Непрочитане. </span>'}${esc(row.name)} · ${esc(row.contact)}</span><span class="inbox__meta">${esc(date(row.createdAt))}</span></div>
          <p class="inbox__text">${esc(row.message)}</p>
          <div class="inbox__actions">
            <button type="button" class="btn btn--outline" data-read="${esc(row.id)}">${row.read ? 'Позначити непрочитаним' : 'Позначити прочитаним'}</button>
            <button type="button" class="btn btn--danger-outline" data-remove="${esc(row.id)}">Видалити повідомлення</button>
          </div>
        </li>`
        )
        .join('')}</ul>`,
    empty: { title: 'Повідомлень поки немає', text: 'Коли відвідувач напише через форму на сторінці «Контакти», повідомлення з’явиться тут.', action: '<a class="btn btn--outline" href="../" target="_blank" rel="noopener">Відкрити сайт</a>' },
    async onAction(button, { refresh }) {
      const message = state.messages.find((item) => item.id === (button.dataset.read || button.dataset.remove));
      if (!message) return;
      try {
        if (button.dataset.read) {
          message.read = !message.read;
          await store.updateMessage(message.id, { read: message.read });
        } else {
          const ok = await confirmDialog({ title: `Видалити повідомлення від ${message.name}?`, body: 'Цю дію не можна скасувати.', confirm: 'Видалити повідомлення' });
          if (!ok) return;
          await store.deleteMessage(message.id);
          state.messages = state.messages.filter((item) => item.id !== message.id);
          toast('Повідомлення видалено');
        }
        refresh();
        refreshNav('/messages');
      } catch (failure) {
        errorToast('Не вдалося виконати дію. Спробуйте ще раз.', failure);
      }
    },
  });
  current.list = list;
  for (const tab of $$('[data-tab]', main)) {
    tab.addEventListener('click', () => {
      onlyUnread = tab.dataset.tab === 'unread';
      for (const other of $$('[data-tab]', main)) other.setAttribute('aria-pressed', String(other === tab));
      list.refresh();
    });
  }
}

// ---------- Сайт (шаблон: налаштування) ----------

const benefit = (label, itemLabel, addLabel, max) => ({
  key: '', label, type: 'list', itemLabel, addLabel, max,
  fields: [{ key: 'icon', label: 'Іконка', type: 'icon', half: true }, { key: 'label', label: 'Підпис', type: 'text', i18n: true, half: true }],
  newItem: () => ({ icon: 'leaf', label: blank() }),
});

const SITE = {
  home: {
    label: 'Головна сторінка',
    lead: 'Тексти й фото головної сторінки.',
    roots: ['home'],
    fields: [
      { group: 'Які блоки показувати', hint: 'Вимкнений блок зникає з головної сторінки. Його тексти зберігаються.' },
      { key: 'home.show.trust', label: 'Переваги під першим екраном', type: 'toggle', half: true },
      { key: 'home.show.needs', label: 'Категорії («З чого почати»)', type: 'toggle', half: true },
      { key: 'home.show.featured', label: 'Товари', type: 'toggle', half: true },
      { key: 'home.show.steps', label: 'Як ми працюємо (нічна смуга)', type: 'toggle', half: true },
      { key: 'home.show.articles', label: 'Статті', type: 'toggle', half: true },
      { key: 'home.show.about', label: 'Про магазин і контакти', type: 'toggle', half: true },
      { group: 'Перший екран' },
      { key: 'home.hero.eyebrow', label: 'Рядок над заголовком', type: 'text', i18n: true },
      { key: 'home.hero.title', label: 'Заголовок', type: 'text', i18n: true, required: true },
      { key: 'home.hero.text', label: 'Текст', type: 'textarea', rows: 3, i18n: true },
      { key: 'home.hero.cta', label: 'Головна кнопка', type: 'text', i18n: true, half: true },
      { key: 'home.hero.cta2', label: 'Кнопка консультанта', type: 'text', i18n: true, half: true },
      { key: 'home.hero.image', label: 'Фото в колі', type: 'image', hint: 'Найкраще квадратне фото, головне в центрі.' },
      { key: 'home.hero.imageAlt', label: 'Опис фото для незрячих', type: 'text', i18n: true },
      { ...benefit('Переваги під першим екраном', 'Перевага', 'Додати перевагу', 3), key: 'home.trust' },
      { group: 'Заголовки блоків' },
      { key: 'home.needsTitle', label: 'Блок категорій', type: 'text', i18n: true, half: true },
      { key: 'home.featuredTitle', label: 'Блок товарів', type: 'text', i18n: true, half: true },
      { key: 'home.articlesTitle', label: 'Блок статей', type: 'text', i18n: true, half: true },
      { key: 'home.contactsTitle', label: 'Блок контактів', type: 'text', i18n: true, half: true },
      { group: 'Як ми працюємо' },
      { key: 'home.steps.title', label: 'Заголовок', type: 'text', i18n: true },
      { key: 'home.steps.items', label: 'Кроки', type: 'list', itemLabel: 'Крок', addLabel: 'Додати крок', max: 4, fields: [{ key: 'title', label: 'Назва кроку', type: 'text', i18n: true }, { key: 'text', label: 'Пояснення', type: 'textarea', rows: 2, i18n: true }], newItem: () => ({ title: blank(), text: blank() }) },
      { group: 'Відео', hint: 'Блок з’являється на головній, коли додано відео.' },
      { key: 'home.video.title', label: 'Заголовок', type: 'text', i18n: true },
      { key: 'home.video.text', label: 'Текст', type: 'textarea', rows: 2, i18n: true, optional: true },
      { key: 'home.video.src', label: 'Відео', type: 'video', optional: true, hint: 'Посилання на YouTube або файл MP4/WebM.' },
      { key: 'home.video.poster', label: 'Заставка відео', type: 'image' },
      { group: 'Про магазин' },
      { key: 'home.about.title', label: 'Заголовок', type: 'text', i18n: true },
      { key: 'home.about.text', label: 'Текст', type: 'textarea', rows: 3, i18n: true },
      { key: 'home.about.cta', label: 'Кнопка', type: 'text', i18n: true },
      { ...benefit('Переваги', 'Перевага', 'Додати перевагу', 4), key: 'home.benefits' },
    ],
  },
  about: {
    label: 'Про нас',
    lead: 'Сторінка «Про нас»: історія, експерт і соцмережі.',
    roots: ['pages.about'],
    fields: [
      { group: 'Початок сторінки' },
      { key: 'pages.about.title', label: 'Заголовок', type: 'text', i18n: true, required: true },
      { key: 'pages.about.lead', label: 'Вступ', type: 'textarea', rows: 3, i18n: true },
      { key: 'pages.about.image', label: 'Фото', type: 'image' },
      { key: 'pages.about.imageAlt', label: 'Опис фото для незрячих', type: 'text', i18n: true },
      { group: 'Блоки з текстом' },
      { key: 'pages.about.blocks', label: 'Блоки', type: 'list', itemLabel: 'Блок', addLabel: 'Додати блок', max: 6, fields: [{ key: 'title', label: 'Заголовок', type: 'text', i18n: true }, { key: 'text', label: 'Текст', type: 'textarea', rows: 4, i18n: true }], newItem: () => ({ title: blank(), text: blank() }) },
      { group: 'Експерт', hint: 'Блок з’являється на сторінці, коли вказано ім’я. Пишіть лише справжні дані й регалії.' },
      { key: 'pages.about.expert.name', label: 'Ім’я та прізвище', type: 'text', optional: true },
      { key: 'pages.about.expert.role', label: 'Спеціалізація', type: 'text', i18n: true, optional: true },
      { key: 'pages.about.expert.bio', label: 'Про експерта', type: 'textarea', rows: 4, i18n: true, optional: true },
      { key: 'pages.about.expert.photo', label: 'Фото експерта', type: 'image' },
      { group: 'Соцмережі та заклик' },
      { key: 'pages.about.socialTitle', label: 'Заголовок блоку соцмереж', type: 'text', i18n: true, hint: 'Самі посилання редагуються в розділі «Соцмережі».' },
      { key: 'pages.about.ctaTitle', label: 'Заклик унизу сторінки', type: 'text', i18n: true, half: true },
      { key: 'pages.about.ctaButton', label: 'Кнопка', type: 'text', i18n: true, half: true },
    ],
  },
  info: {
    label: 'Доставка й оплата',
    lead: 'Умови доставки, оплати, повернення та відповіді на питання.',
    roots: ['pages.info'],
    fields: [
      { group: 'Початок сторінки' },
      { key: 'pages.info.title', label: 'Заголовок', type: 'text', i18n: true, required: true },
      { key: 'pages.info.lead', label: 'Вступ', type: 'textarea', rows: 2, i18n: true },
      { group: 'Розділи', hint: TEXT_HINT },
      { key: 'pages.info.sections', label: 'Розділи сторінки', type: 'list', itemLabel: 'Розділ', addLabel: 'Додати розділ', max: 8, fields: [{ key: 'title', label: 'Заголовок', type: 'text', i18n: true }, { key: 'body', label: 'Текст', type: 'textarea', rows: 5, i18n: true }], newItem: () => ({ id: `s-${uid('').slice(1)}`, title: blank(), body: blank() }) },
      { group: 'Питання й відповіді' },
      { key: 'pages.info.faqTitle', label: 'Заголовок', type: 'text', i18n: true },
      { key: 'pages.info.faq', label: 'Питання', type: 'list', itemLabel: 'Питання', addLabel: 'Додати питання', max: 20, fields: [{ key: 'q', label: 'Питання', type: 'text', i18n: true }, { key: 'a', label: 'Відповідь', type: 'textarea', rows: 3, i18n: true }], newItem: () => ({ q: blank(), a: blank() }) },
    ],
  },
  contacts: {
    label: 'Контакти',
    lead: 'Телефон, месенджери й тексти сторінки «Контакти».',
    roots: ['settings.contacts', 'pages.contacts'],
    fields: [
      { group: 'Як з вами зв’язатись' },
      { key: 'settings.contacts.phone', label: 'Телефон', type: 'text', half: true, placeholder: '+48 600 100 200' },
      { key: 'settings.contacts.email', label: 'Email', type: 'text', half: true, placeholder: 'name@example.com' },
      { key: 'settings.contacts.telegram', label: 'Telegram', type: 'text', half: true, optional: true, placeholder: '@username' },
      { key: 'settings.contacts.viber', label: 'Viber', type: 'text', half: true, optional: true, placeholder: '+48 600 100 200' },
      { key: 'settings.contacts.whatsapp', label: 'WhatsApp', type: 'text', half: true, optional: true, placeholder: '+48 600 100 200' },
      { key: 'settings.contacts.hours', label: 'Графік роботи', type: 'text', i18n: true, half: true },
      { key: 'settings.contacts.address', label: 'Адреса або регіон доставки', type: 'text', i18n: true },
      { group: 'Сторінка «Контакти»' },
      { key: 'pages.contacts.title', label: 'Заголовок', type: 'text', i18n: true, required: true },
      { key: 'pages.contacts.lead', label: 'Вступ', type: 'textarea', rows: 2, i18n: true },
      { key: 'pages.contacts.formTitle', label: 'Заголовок форми', type: 'text', i18n: true },
    ],
  },
  social: {
    label: 'Соцмережі',
    lead: 'Посилання показуються на сторінках «Про нас», «Контакти», на головній і в підвалі. Порожнє поле приховує кнопку.',
    roots: ['settings.social'],
    fields: [
      { group: 'Посилання' },
      { key: 'settings.social.instagram', label: 'Instagram', type: 'text', optional: true, placeholder: 'https://www.instagram.com/…' },
      { key: 'settings.social.facebook', label: 'Facebook', type: 'text', optional: true, placeholder: 'https://www.facebook.com/…' },
      { key: 'settings.social.tiktok', label: 'TikTok', type: 'text', optional: true, placeholder: 'https://www.tiktok.com/@…' },
      { key: 'settings.social.youtube', label: 'YouTube', type: 'text', optional: true, placeholder: 'https://www.youtube.com/@…' },
    ],
  },
  shop: {
    label: 'Магазин і валюти',
    lead: 'Назва, тема оформлення, курси валют і поріг безкоштовної доставки.',
    roots: ['settings.siteName', 'settings.defaultTheme', 'settings.rates', 'settings.currencyByLanguage', 'settings.freeDeliveryFrom', 'settings.logo', 'settings.logoDark', 'settings.favicon', 'settings.announcement'],
    fields: [
      { group: 'Оголошення над шапкою', hint: 'Вузька смуга на всіх сторінках: акція, зміна графіка, новинка.' },
      { key: 'settings.announcement.enabled', label: 'Показувати оголошення', type: 'toggle' },
      { key: 'settings.announcement.text', label: 'Текст оголошення', type: 'text', i18n: true, optional: true },
      { key: 'settings.announcement.url', label: 'Посилання', type: 'text', optional: true, placeholder: '/catalog', hint: 'Куди веде оголошення. Наприклад /catalog або повна адреса https://…' },
      { group: 'Назва й логотип', hint: 'Без зображення в шапці показується назва магазину. Логотип найкраще виглядає на прозорому фоні (PNG).' },
      { key: 'settings.siteName', label: 'Назва магазину', type: 'text', required: true, half: true },
      { key: 'settings.logo', label: 'Логотип', type: 'image', maxSide: 600 },
      { key: 'settings.logoDark', label: 'Логотип для нічної теми', type: 'image', maxSide: 600, hint: 'Світлий варіант логотипа. Якщо не додати, вночі показується звичайний.' },
      { key: 'settings.favicon', label: 'Значок сайту на вкладці браузера', type: 'image', format: 'png', maxSide: 256, hint: 'Квадратна картинка. Зменшиться до 256 px.' },
      { group: 'Магазин' },
      { key: 'settings.defaultTheme', label: 'Тема для нових відвідувачів', type: 'select', half: true, options: [{ value: 'light', label: 'Денна (біло-блакитна)' }, { value: 'dark', label: 'Нічна (темна)' }] },
      { key: 'settings.freeDeliveryFrom', label: 'Безкоштовна доставка від, PLN', type: 'number', optional: true, half: true, blankZero: true, hint: 'Порожнє поле вимикає підказку про безкоштовну доставку.' },
      { group: 'Курси валют', hint: 'Ціни товарів задаються в злотих (PLN). Тут вкажіть, скільки гривень і доларів дорівнює 1 злотому. Оновлюйте курс, коли він помітно зміниться.' },
      { key: 'settings.rates.UAH', label: 'Гривень за 1 PLN', type: 'number', required: true, half: true, step: '0.01', requiredMessage: 'Вкажіть курс гривні' },
      { key: 'settings.rates.USD', label: 'Доларів за 1 PLN', type: 'number', required: true, half: true, step: '0.001', requiredMessage: 'Вкажіть курс долара' },
      { group: 'Валюта за мовою', hint: 'Яку валюту бачить відвідувач, поки не вибере іншу сам.' },
      ...['uk', 'pl', 'en'].map((code) => ({ key: `settings.currencyByLanguage.${code}`, label: LANG_NAMES[code], type: 'select', half: true, options: CURRENCIES.map((value) => ({ value, label: value })) })),
    ],
  },
  seo: {
    label: 'SEO і підписи',
    lead: 'Як сайт виглядає в пошуку, а також службові підписи.',
    roots: ['settings.seo', 'settings.disclaimer', 'settings.brandNote', 'settings.photoNote'],
    fields: [
      { group: 'Пошукові системи' },
      { key: 'settings.seo.title', label: 'Заголовок головної сторінки', type: 'text', i18n: true, hint: 'До 60 символів.' },
      { key: 'settings.seo.description', label: 'Опис сайту', type: 'textarea', rows: 3, i18n: true, hint: 'До 160 символів.' },
      { key: 'settings.seo.image', label: 'Картинка для соцмереж і месенджерів', type: 'image', maxSide: 1200, hint: 'Показується, коли хтось ділиться посиланням на головну. Найкраще 1200 × 630.' },
      { group: 'Службові підписи' },
      { key: 'settings.disclaimer', label: 'Застереження про добавки (підвал і статті)', type: 'textarea', rows: 2, i18n: true },
      { key: 'settings.brandNote', label: 'Примітка про торговельні марки (підвал)', type: 'textarea', rows: 2, i18n: true },
      { key: 'settings.photoNote', label: 'Підпис під фото товару', type: 'text', i18n: true, optional: true },
    ],
  },
  pages: {
    label: 'Свої сторінки',
    lead: 'Додаткові сторінки: акції, сертифікати, умови співпраці тощо. Адреса сторінки: /page/назва.',
    roots: ['pages.custom'],
    fields: [
      { group: 'Сторінки', hint: TEXT_HINT },
      {
        key: 'pages.custom', label: 'Сторінки', type: 'list', itemLabel: 'Сторінка', addLabel: 'Додати сторінку', max: 30,
        fields: [
          { key: 'title', label: 'Назва', type: 'text', i18n: true },
          { key: 'slug', label: 'Адреса латинськими літерами', type: 'text', optional: true, placeholder: 'aktsii', hint: 'Залиште порожнім, і адреса створиться з назви.' },
          { key: 'lead', label: 'Вступ', type: 'textarea', rows: 2, i18n: true, optional: true },
          { key: 'body', label: 'Текст', type: 'textarea', rows: 8, i18n: true },
          { key: 'image', label: 'Фото', type: 'image' },
          { key: 'video', label: 'Відео', type: 'video', optional: true },
          { key: 'published', label: 'Опубліковано', type: 'toggle', half: true },
          { key: 'inNav', label: 'Показувати у верхньому меню', type: 'toggle', half: true },
        ],
        newItem: () => ({ id: `pg-${uid('').slice(1)}`, slug: '', title: blank(), lead: blank(), body: blank(), image: '', video: '', published: true, inNav: false }),
      },
    ],
    prepare(draft) {
      const used = new Set();
      for (const item of draft.pages.custom || []) {
        let slug = slugify(item.slug || item.title?.uk || '') || `page-${used.size + 1}`;
        for (let n = 2; used.has(slug); n += 1) slug = `${slugify(item.slug || item.title?.uk || 'page')}-${n}`;
        used.add(slug);
        item.slug = slug;
      }
    },
  },
  texts: { label: 'Написи на сайті', lead: 'Назви пунктів меню, написи на кнопках і підказки. Порожнє поле означає стандартний напис: його видно сірим у полі.' },
  notify: { label: 'Сповіщення', lead: 'Нові замовлення й повідомлення з сайту можуть одразу приходити вам у Telegram.' },
  backup: { label: 'Резервна копія й історія', lead: 'Поверніть сайт до попередньої версії, збережіть копію даних на комп’ютер або відновіть сайт із копії.' },
};

function viewSite(section) {
  const config = SITE[section];
  if (!config) return viewMissing('Розділ не знайдено', '/site/home', 'Налаштування сайту');
  const nav = Object.entries(SITE)
    .map(([key, item]) => `<li><a href="#/site/${key}"${key === section ? ' aria-current="page"' : ''}>${esc(item.label)}</a></li>`)
    .join('');
  const main = setMain(`${head('Сайт', 'Тексти, контакти й налаштування вітрини.')}
    <div class="settings">
      <nav aria-label="Розділи налаштувань"><ul class="settings__nav">${nav}</ul>
        <div class="settings__select field"><label for="site-section">Розділ</label><select id="site-section" data-section>${Object.entries(SITE).map(([key, item]) => `<option value="${key}"${key === section ? ' selected' : ''}>${esc(item.label)}</option>`).join('')}</select></div>
      </nav>
      <div class="settings__body"><h2 class="block-title">${esc(config.label)}</h2><p class="page__lead">${esc(config.lead)}</p><div data-form-host style="margin-top:16px"></div></div>
    </div>`);
  $('[data-section]', main).addEventListener('change', (event) => go(`#/site/${event.target.value}`));
  const host = $('[data-form-host]', main);
  if (section === 'backup') return renderBackup(host);
  if (section === 'notify') return renderNotify(host);
  const fields = section === 'texts' ? textFields() : config.fields;
  const roots = section === 'texts' ? ['settings.uiText'] : config.roots;
  const value = {};
  for (const root of roots) setPath(value, root, clone(getPath(state.db, root) ?? (root === 'pages.custom' ? [] : root === 'settings.uiText' || root === 'settings.announcement' ? {} : '')));
  // Блоки головної ввімкнені, доки їх явно не вимкнули.
  if (section === 'home') for (const key of ['trust', 'needs', 'featured', 'steps', 'articles', 'about']) if (getPath(value, `home.show.${key}`) == null) setPath(value, `home.show.${key}`, true);
  current.form = mountForm(host, {
    id: `site:${section}`,
    title: config.label,
    value,
    fields,
    async onSubmit(draft) {
      config.prepare?.(draft);
      if (section === 'texts') {
        // Зберігаються лише справді змінені написи.
        for (const [id, item] of Object.entries(draft.settings.uiText || {})) {
          if (!Object.values(item || {}).some((text) => String(text || '').trim())) delete draft.settings.uiText[id];
        }
      }
      for (const root of roots) setPath(state.db, root, getPath(draft, root));
      await saveDb();
      viewSite(section);
    },
    onCancel: () => viewSite(section),
  });
}

const TEXT_GROUPS = [
  ['nav', 'Меню'], ['ui', 'Загальні кнопки й підказки'], ['badge', 'Позначки на товарах'], ['product', 'Сторінка товару'], ['catalog', 'Каталог'],
  ['cart', 'Кошик'], ['checkout', 'Оформлення замовлення'], ['contact', 'Форма контактів'], ['err', 'Повідомлення про помилки'], ['chat', 'Чат консультанта'],
  ['article', 'Статті'], ['articles', 'Статті'], ['page', 'Сторінки'], ['notfound', 'Сторінку не знайдено'], ['footer', 'Підвал'], ['demo', 'Демо-версія'],
];

/** Поля для редагування написів: підпис поля показує стандартний український текст. */
function textFields() {
  const all = editableTexts();
  const fields = [];
  const seen = new Set();
  for (const [prefix, title] of TEXT_GROUPS) {
    const items = all.filter((item) => item.key.startsWith(`${prefix}.`) && !seen.has(item.key));
    if (!items.length) continue;
    fields.push({ group: title, hint: fields.length ? '' : 'Позначки у фігурних дужках, наприклад {n} чи {amount}, лишайте як є: замість них сайт підставляє числа.' });
    for (const item of items) {
      seen.add(item.key);
      fields.push({ key: `settings.uiText.${item.id}`, label: item.uk.length > 70 ? `${item.uk.slice(0, 70)}…` : item.uk, type: item.uk.length > 90 ? 'textarea' : 'text', rows: 2, i18n: true, optional: true, defaults: item });
    }
  }
  const rest = all.filter((item) => !seen.has(item.key));
  if (rest.length) {
    fields.push({ group: 'Інше' });
    for (const item of rest) fields.push({ key: `settings.uiText.${item.id}`, label: item.uk.length > 70 ? `${item.uk.slice(0, 70)}…` : item.uk, type: 'text', i18n: true, optional: true, defaults: item });
  }
  return fields;
}

function renderNotify(host) {
  if (IS_DEMO) {
    host.innerHTML = '<p class="banner banner--warn">Сповіщення працюють на сайті, підключеному до сервера. У демо-версії їх налаштувати не можна.</p>';
    return;
  }
  const n = state.notify || {};
  host.innerHTML = `<div class="form" style="margin-bottom:24px">
    <section class="form__group"><h3 class="form__group-title">Як підключити</h3>
      <ol class="steps-list">
        <li>Відкрийте в Telegram бота <strong>@BotFather</strong>, надішліть йому /newbot і придумайте назву. Він дасть довгий код (токен).</li>
        <li>Вставте токен у поле нижче й натисніть «Зберегти зміни».</li>
        <li>Знайдіть свого нового бота в Telegram і напишіть йому будь-яке повідомлення.</li>
        <li>Натисніть «Знайти мій чат», потім «Зберегти зміни» і «Надіслати перевірку».</li>
      </ol>
      <p class="banner${n.hasToken && n.chatId ? '' : ' banner--warn'}">${n.hasToken && n.chatId ? 'Сповіщення підключено.' : n.hasToken ? 'Токен збережено. Лишилось знайти чат.' : 'Сповіщення ще не підключено.'}</p>
      <div class="media__actions"><button type="button" class="btn btn--outline" data-detect>${icon('search', { size: 18 })}<span>Знайти мій чат</span></button><button type="button" class="btn btn--outline" data-test>${icon('send', { size: 18 })}<span>Надіслати перевірку</span></button></div>
    </section></div><div data-notify-form></div>`;
  const form = mountForm($('[data-notify-form]', host), {
    id: 'notify',
    title: 'Сповіщення',
    value: { token: '', chatId: n.chatId || '', orders: n.orders !== false, messages: n.messages !== false },
    fields: [
      { group: 'Telegram' },
      { key: 'token', label: 'Токен бота', type: 'password', optional: true, autocomplete: 'off', hint: n.envToken ? 'Токен задано на сервері змінною TELEGRAM_BOT_TOKEN.' : n.hasToken ? 'Токен уже збережено. Залиште поле порожнім, щоб не міняти його.' : 'Код від @BotFather, схожий на 123456789:AA…' },
      { key: 'chatId', label: 'Номер чату', type: 'text', optional: true, hint: 'З’явиться сам після кнопки «Знайти мій чат».' },
      { key: 'orders', label: 'Повідомляти про нові замовлення', type: 'toggle' },
      { key: 'messages', label: 'Повідомляти про листи з форми контактів', type: 'toggle' },
    ],
    async onSubmit(draft) {
      try {
        const result = await store.saveNotify(draft);
        state.notify = result.notify;
        toast('Налаштування сповіщень збережено');
        viewSite('notify');
      } catch (error) {
        if (error?.body?.error === 'invalid_token') toast('Токен не схожий на справжній. Скопіюйте його з @BotFather повністю, без пробілів.', { type: 'error', timeout: 9000 });
        else errorToast('Не вдалося зберегти налаштування. Спробуйте ще раз.', error);
        error.handled = true;
        throw error;
      }
    },
    onCancel: () => viewSite('notify'),
  });
  current.form = form;
  $('[data-detect]', host).addEventListener('click', async (event) => {
    const done = busy(event.currentTarget, 'Шукаємо…');
    try {
      const found = await store.detectChat();
      done();
      form.replace({ token: '', chatId: found.chatId, orders: n.orders !== false, messages: n.messages !== false });
      toast(`Знайдено чат${found.name ? `: ${found.name}` : ''}. Натисніть «Зберегти зміни».`, { timeout: 9000 });
    } catch (error) {
      done();
      const code = error?.body?.error;
      toast(code === 'no_token' ? 'Спершу вставте токен бота й натисніть «Зберегти зміни».' : code === 'no_chat' ? 'Бот ще не отримав жодного повідомлення. Напишіть йому щось у Telegram і натисніть кнопку ще раз.' : `Telegram відповів помилкою. Перевірте токен. ${error?.body?.detail || ''}`, { type: 'error', timeout: 10000 });
    }
  });
  $('[data-test]', host).addEventListener('click', async (event) => {
    const done = busy(event.currentTarget, 'Надсилаємо…');
    try {
      await store.testNotify();
      done();
      toast('Перевірку надіслано. Загляньте в Telegram.');
    } catch (error) {
      done();
      toast(error?.body?.error === 'not_configured' ? 'Спершу збережіть токен і номер чату.' : `Не вдалося надіслати. ${error?.body?.detail || 'Перевірте токен і номер чату.'}`, { type: 'error', timeout: 10000 });
    }
  });
}

async function renderHistory(host) {
  if (IS_DEMO) return;
  let items = [];
  try {
    items = (await store.history()).items || [];
  } catch {
    host.innerHTML = '<section class="form__group"><h3 class="form__group-title">Історія змін</h3><p class="form__group-hint">Не вдалося завантажити історію. Оновіть сторінку.</p></section>';
    return;
  }
  if (!host.isConnected) return;
  host.innerHTML = `<section class="form__group"><h3 class="form__group-title">Історія змін</h3>
    <p class="form__group-hint">Сайт сам зберігає попередні версії товарів і текстів перед вашими правками (до 30 останніх). Якщо щось зіпсувалось, поверніть версію з потрібної дати. Замовлення й повідомлення при цьому не змінюються.</p>
    ${items.length ? `<div class="frame"><div class="frame__scroll"><table class="table"><thead><tr><th scope="col">Збережено</th><th scope="col" class="num">Товарів</th><th scope="col" class="num">Статей</th><th scope="col" class="tight"><span class="sr-only">Дії</span></th></tr></thead><tbody>${items
      .map((item) => `<tr><td>${esc(date(item.createdAt))}</td><td class="num">${item.products}</td><td class="num">${item.articles}</td><td class="tight"><button type="button" class="btn btn--outline" data-restore="${esc(item.id)}" data-when="${esc(date(item.createdAt))}">Повернути цю версію</button></td></tr>`)
      .join('')}</tbody></table></div></div>` : '<p>Попередніх версій ще немає. Перша з’явиться після наступного збереження змін.</p>'}
  </section>`;
  host.addEventListener('click', async (event) => {
    const button = event.target.closest('[data-restore]');
    if (!button) return;
    const ok = await confirmDialog({ title: `Повернути версію від ${button.dataset.when}?`, body: 'Товари, тексти й оформлення стануть такими, як були тоді. Поточна версія теж збережеться в історії, тож її можна буде повернути.', confirm: 'Повернути версію', destructive: false });
    if (!ok) return;
    const done = busy(button, 'Повертаємо…');
    try {
      const result = await store.restoreHistory(button.dataset.restore);
      state.db = { ...result.db, articles: result.db.articles || [] };
      state.rev = result.rev;
      done();
      toast('Версію повернуто. Сайт уже показує її.');
      viewSite('backup');
    } catch (error) {
      done();
      errorToast('Не вдалося повернути версію. Спробуйте ще раз.', error);
    }
  });
}

function renderBackup(host) {
  host.innerHTML = `<div class="form">
    <div data-history></div>
    <section class="form__group"><h3 class="form__group-title">Завантажити копію</h3><p class="form__group-hint">Файл містить товари, тексти, замовлення й повідомлення.</p><div><button type="button" class="btn btn--primary" data-export>${icon('download', { size: 18 })}<span>Завантажити копію даних</span></button></div></section>
    <section class="form__group"><h3 class="form__group-title">Відновити з копії</h3><p class="form__group-hint">Товари й тексти сайту заміняться даними з файлу. Замовлення й повідомлення не зміняться.</p><div><button type="button" class="btn btn--outline" data-import>${icon('upload', { size: 18 })}<span>Вибрати файл копії</span></button></div></section>
  </div>`;
  renderHistory($('[data-history]', host));
  $('[data-export]', host).addEventListener('click', () => {
    const blob = new Blob([JSON.stringify({ db: state.db, orders: state.orders, messages: state.messages, exportedAt: new Date().toISOString() }, null, 2)], { type: 'application/json' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = `luna-backup-${new Date().toISOString().slice(0, 10)}.json`;
    link.click();
    URL.revokeObjectURL(link.href);
    toast('Копію даних завантажено');
  });
  $('[data-import]', host).addEventListener('click', () => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'application/json,.json';
    input.addEventListener('change', async () => {
      const file = input.files?.[0];
      if (!file) return;
      let data = null;
      try {
        data = JSON.parse(await file.text());
      } catch {
        data = null;
      }
      const db = data?.db || data;
      if (!db?.settings || !Array.isArray(db?.products) || !Array.isArray(db?.categories)) {
        toast('Це не схоже на копію даних Luna. Виберіть файл, завантажений із цього розділу.', { type: 'error', timeout: 8000 });
        return;
      }
      const ok = await confirmDialog({ title: `Відновити сайт із файлу «${file.name}»?`, body: `Поточні товари (${state.db.products.length}) й тексти заміняться даними з копії (товарів: ${db.products.length}). Цю дію не можна скасувати.`, confirm: 'Відновити з копії' });
      if (!ok) return;
      const previous = state.db;
      state.db = { ...db, articles: db.articles || [] };
      try {
        await saveDb('Дані відновлено з копії');
      } catch {
        state.db = previous;
      }
    });
    input.click();
  });
}

// ---------- ШІ-консультант ----------

function viewAssistant() {
  const a = state.assistant || {};
  const status = IS_DEMO
    ? '<p class="banner banner--warn">Консультант відповідає лише на сайті, підключеному до сервера. У демо-версії можна налаштувати привітання й підказки, а ключ і модель збережуться після підключення сервера.</p>'
    : a.hasKey && a.model
      ? `<p class="banner">Ключ API ${a.envKey ? 'задано змінною AI_API_KEY на сервері' : 'збережено'}. Консультант ${state.db.assistant?.enabled ? 'працює на сайті' : 'вимкнений перемикачем нижче'}.</p>`
      : '<p class="banner banner--warn">Щоб консультант почав відповідати, додайте ключ API і назву моделі нижче.</p>';
  const main = setMain(`${head('ШІ-консультант', 'Чат на сайті, який відповідає на питання про товари, доставку й оплату.')}${status}<div data-form-host style="margin-top:16px"></div>`, { narrow: true });
  current.form = mountForm($('[data-form-host]', main), {
    id: 'assistant',
    title: 'ШІ-консультант',
    value: { public: clone(state.db.assistant || { enabled: false, greeting: blank(), suggestions: [] }), private: { provider: a.provider || 'anthropic', model: a.model || '', baseUrl: a.baseUrl || '', systemPrompt: a.systemPrompt || '', dailyLimit: a.dailyLimit || 300, apiKey: '', imageModel: a.imageModel || '', imageQuality: a.imageQuality || 'medium' } },
    fields: [
      { group: 'Чат на сайті' },
      { key: 'public.enabled', label: 'Показувати чат на сайті', type: 'toggle' },
      { key: 'public.greeting', label: 'Привітання', type: 'textarea', rows: 3, i18n: true },
      { key: 'public.suggestions', label: 'Готові запитання', type: 'list', itemLabel: 'Запитання', addLabel: 'Додати запитання', max: 4, hint: 'Кнопки під привітанням, щоб відвідувачу було легше почати.', fields: [{ key: 'uk', label: 'Українською', type: 'text' }, { key: 'pl', label: 'Польською', type: 'text', half: true }, { key: 'en', label: 'Англійською', type: 'text', half: true }], newItem: blank },
      { group: 'Модель і ключ', hint: 'Ключ зберігається лише на сервері й не потрапляє на сайт. Консультант завжди попереджає, що він не лікар, і не обіцяє лікування: це правило вшите в код.' },
      { key: 'private.provider', label: 'Сервіс', type: 'select', half: true, options: [{ value: 'anthropic', label: 'Claude (Anthropic)' }, { value: 'openai', label: 'OpenAI або сумісний' }] },
      { key: 'private.model', label: 'Модель', type: 'text', half: true, placeholder: 'claude-haiku-5-5', hint: 'Назва моделі з кабінету сервісу.' },
      { key: 'private.apiKey', label: 'Ключ API', type: 'password', optional: true, autocomplete: 'off', hint: a.hasKey ? 'Ключ уже збережено. Залиште поле порожнім, щоб не міняти його.' : 'Вставте ключ із кабінету сервісу.' },
      { key: 'private.baseUrl', label: 'Адреса API', type: 'text', optional: true, placeholder: 'https://api.openai.com/v1', hint: 'Потрібна лише для сумісних з OpenAI сервісів.' },
      { key: 'private.dailyLimit', label: 'Ліміт відповідей на добу', type: 'number', half: true, min: 1, hint: 'Захищає від несподіваних витрат.' },
      { group: 'Студійні фото товарів', hint: IS_DEMO ? 'У демо-версії студійні фото недоступні.' : a.imageReady ? 'Працює з ключем OpenAI. Фото робляться у формі товару, у блоці «Студійне фото з ваших знімків».' : 'Студійні фото робить OpenAI. Виберіть вище сервіс «OpenAI або сумісний» і додайте ключ.' },
      { key: 'private.imageQuality', label: 'Якість фото', type: 'select', half: true, options: [{ value: 'medium', label: 'Звичайна' }, { value: 'high', label: 'Висока: чіткіші дрібні написи, дорожче' }, { value: 'low', label: 'Чернетка: найдешевше' }] },
      { key: 'private.imageModel', label: 'Модель для фото', type: 'text', optional: true, half: true, placeholder: a.imageModelDefault || 'gpt-image-2.6-sunburst', hint: 'Залиште порожнім, щоб сайт сам брав найновішу.' },
      { group: 'Інструкції', hint: 'Каталог, ціни, умови доставки й контакти консультант отримує автоматично.' },
      { key: 'private.systemPrompt', label: 'Додаткові інструкції', type: 'textarea', rows: 6, optional: true, placeholder: 'Наприклад: звертайся на «ви», наприкінці пропонуй написати в Telegram.' },
    ],
    async onSubmit(draft) {
      state.db.assistant = draft.public;
      await saveDb('');
      if (IS_DEMO) {
        toast('Привітання й підказки збережено. Ключ і модель збережуться після підключення сервера.', { timeout: 8000 });
      } else {
        const result = await store.saveAssistant(draft.private);
        state.assistant = result.assistant;
        toast('Налаштування консультанта збережено');
      }
      viewAssistant();
    },
    onCancel: () => viewAssistant(),
  });
}

// ---------- Дизайн (шаблон: налаштування з попереднім переглядом) ----------

const PRESETS = {
  'Luna (стандарт)': DEFAULT_DESIGN,
  'Бірюзовий': { ...DEFAULT_DESIGN, gradient: true, light: { ...DEFAULT_DESIGN.light, bg: '#F2FBFA', bg2: '#DDF3F0', tint: '#E3F5F2', accent: '#0F7C74', ink: '#0B2826', ink2: '#3E5E5B', line: '#CDE6E2' }, dark: { ...DEFAULT_DESIGN.dark, bg: '#041210', bg2: '#08211E', surface: '#0A1C1A', tint: '#0D2421', accent: '#5FD3C6', line: '#183A36' } },
  'Лавандовий': { ...DEFAULT_DESIGN, gradient: true, light: { ...DEFAULT_DESIGN.light, bg: '#F8F6FE', bg2: '#ECE6FC', tint: '#EFEAFD', accent: '#5B3FD1', ink: '#1C1440', ink2: '#57507A', line: '#DFD8F5' }, dark: { ...DEFAULT_DESIGN.dark, bg: '#0A0716', bg2: '#16102E', surface: '#120D24', tint: '#18122E', accent: '#A996FF', line: '#2A2148' } },
  'Тепла пудра': { ...DEFAULT_DESIGN, fontDisplay: 'playfair-display', fontBody: 'manrope', light: { ...DEFAULT_DESIGN.light, bg: '#FCF8F5', bg2: '#F6EAE2', tint: '#F7EEE8', accent: '#B4533C', ink: '#2B1A14', ink2: '#6B5249', line: '#EBDDD4' }, dark: { ...DEFAULT_DESIGN.dark, bg: '#120B08', bg2: '#21140F', surface: '#1A110D', tint: '#221611', accent: '#F0A38C', line: '#3A2820' } },
  'Строгий мінімалізм': { ...DEFAULT_DESIGN, fontDisplay: 'inter', fontBody: 'inter', radius: 6, buttonShape: 'square', headingScale: 0.9, light: { ...DEFAULT_DESIGN.light, bg: '#FFFFFF', bg2: '#F3F4F6', tint: '#F4F5F7', accent: '#111827', ink: '#111827', ink2: '#4B5563', line: '#E5E7EB' }, dark: { ...DEFAULT_DESIGN.dark, bg: '#0A0A0A', bg2: '#141414', surface: '#121212', tint: '#171717', accent: '#F5F5F5', onAccent: '#0A0A0A', ink: '#F5F5F5', ink2: '#A3A3A3', line: '#262626' } },
};

function colorFields(mode) {
  return [
    { key: `${mode}.bg`, label: 'Фон сторінки', type: 'color', half: true },
    { key: `${mode}.bg2`, label: 'Другий колір градієнта', type: 'color', half: true },
    { key: `${mode}.surface`, label: 'Картки й форми', type: 'color', half: true },
    { key: `${mode}.tint`, label: 'Кольорові смуги', type: 'color', half: true },
    { key: `${mode}.accent`, label: 'Кнопки й акценти', type: 'color', half: true },
    { key: `${mode}.onAccent`, label: 'Текст на кнопках', type: 'color', half: true },
    { key: `${mode}.ink`, label: 'Основний текст', type: 'color', half: true },
    { key: `${mode}.ink2`, label: 'Другорядний текст', type: 'color', half: true },
    { key: `${mode}.line`, label: 'Лінії й рамки', type: 'color', half: true },
  ];
}

function contrast(a, b) {
  const lum = (hex) => {
    const [r, g, bl] = [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m);
  return (x + 0.05) / (y + 0.05);
}

function viewDesign() {
  const fontOptions = Object.entries(FONTS).map(([value, item]) => ({ value, label: item.label }));
  let previewMode = 'light';
  let previewPage = '';
  let latest = normalizeDesign(state.db.settings.design || {});
  const main = setMain(`${head('Дизайн', 'Кольори, фон, шрифти й розміри сайту. У вікні перегляду одразу видно, як це виглядатиме. Відвідувачі побачать зміни після збереження.')}
    <div class="design">
      <div class="design__form">
        <div class="design__presets"><span class="field__label">Готові набори</span><div class="design__preset-list">${Object.keys(PRESETS).map((name) => `<button type="button" class="btn btn--outline" data-preset="${esc(name)}">${esc(name)}</button>`).join('')}</div></div>
        <div class="banner banner--warn" data-contrast hidden></div>
        <div data-form-host></div>
      </div>
      <aside class="design__preview" aria-label="Попередній перегляд">
        <div class="design__bar">
          <div class="langs" role="group" aria-label="Тема перегляду"><button type="button" aria-pressed="true" data-pmode="light">День</button><button type="button" aria-pressed="false" data-pmode="dark">Ніч</button></div>
          <div class="langs" role="group" aria-label="Ширина перегляду"><button type="button" aria-pressed="true" data-pwidth="desktop">Комп’ютер</button><button type="button" aria-pressed="false" data-pwidth="mobile">Телефон</button></div>
          <label class="sr-only" for="design-page">Сторінка перегляду</label>
          <select id="design-page" class="design__page" data-ppage><option value="">Головна</option><option value="catalog">Каталог</option>${state.db.products[0] ? `<option value="product/${esc(state.db.products[0].slug)}">Товар</option>` : ''}<option value="about">Про нас</option><option value="contacts">Контакти</option></select>
        </div>
        <div class="design__frame" data-frame-wrap><iframe title="Попередній перегляд сайту" src="../?preview=1" data-preview loading="eager"></iframe></div>
      </aside>
    </div>`);
  const frame = $('[data-preview]', main);
  const wrap = $('[data-frame-wrap]', main);
  // Режим «Комп’ютер»: сторінка малюється шириною 1280 px і зменшується до розміру рамки.
  const fit = () => {
    const mobile = wrap.classList.contains('design__frame--mobile');
    const width = mobile ? wrap.clientWidth : 1280;
    const scale = mobile ? 1 : wrap.clientWidth / 1280;
    frame.style.width = `${width}px`;
    frame.style.height = `${wrap.clientHeight / scale}px`;
    frame.style.transform = scale === 1 ? '' : `scale(${scale})`;
  };
  new ResizeObserver(fit).observe(wrap);
  const send = () => frame.contentWindow?.postMessage({ type: 'luna:design', design: latest, mode: previewMode }, location.origin);
  const onReady = (event) => {
    if (!frame.isConnected) return window.removeEventListener('message', onReady);
    if (event.origin === location.origin && event.data?.type === 'luna:preview-ready') send();
  };
  window.addEventListener('message', onReady);
  frame.addEventListener('load', send);
  const checkContrast = () => {
    const warn = $('[data-contrast]', main);
    const problems = [];
    for (const [mode, name] of [['light', 'денній'], ['dark', 'нічній']]) {
      const p = latest[mode];
      if (contrast(p.ink, p.bg) < 4.5) problems.push(`у ${name} темі основний текст погано видно на фоні`);
      if (contrast(p.onAccent, p.accent) < 4.5) problems.push(`у ${name} темі текст на кнопках погано читається`);
    }
    warn.hidden = !problems.length;
    warn.textContent = problems.length ? `Зверніть увагу: ${problems.join('; ')}. Спробуйте темніший або світліший колір.` : '';
  };
  const form = mountForm($('[data-form-host]', main), {
    id: 'design',
    title: 'Дизайн',
    value: latest,
    fields: [
      { group: 'Фон' },
      { key: 'gradient', label: 'Градієнт на фоні сторінки', type: 'toggle', hint: 'Фон плавно переходить від «Фону сторінки» до «Другого кольору градієнта».' },
      { key: 'gradientAngle', label: 'Напрям градієнта', type: 'range', min: 0, max: 360, step: 15, unit: '°' },
      { group: 'Кольори денної теми' },
      ...colorFields('light'),
      { group: 'Кольори нічної теми' },
      ...colorFields('dark'),
      { group: 'Шрифти' },
      { key: 'fontDisplay', label: 'Шрифт заголовків', type: 'select', options: fontOptions },
      { key: 'fontBody', label: 'Шрифт тексту й кнопок', type: 'select', options: fontOptions },
      { group: 'Розміри й форма' },
      { key: 'baseSize', label: 'Розмір тексту', type: 'range', min: 14, max: 21, step: 1, unit: ' px' },
      { key: 'headingScale', label: 'Розмір заголовків', type: 'range', min: 0.8, max: 1.3, step: 0.05, unit: '×' },
      { key: 'radius', label: 'Заокруглення карток', type: 'range', min: 0, max: 32, step: 2, unit: ' px' },
      { key: 'buttonShape', label: 'Форма кнопок', type: 'select', options: [{ value: 'pill', label: 'Овальні' }, { value: 'rounded', label: 'Заокруглені' }, { value: 'square', label: 'Прямокутні' }] },
      { key: 'buttonHeight', label: 'Висота кнопок', type: 'range', min: 44, max: 60, step: 2, unit: ' px' },
    ],
    onChange(draft) {
      latest = normalizeDesign(draft);
      send();
      checkContrast();
    },
    async onSubmit(draft) {
      state.db.settings.design = normalizeDesign(draft);
      await saveDb('Дизайн збережено. Оновіть сайт, щоб побачити зміни.');
    },
    onCancel: () => viewDesign(),
    danger: {
      label: 'Повернути стандартне оформлення',
      text: 'Кольори, шрифти й розміри повернуться до початкових Luna.',
      title: 'Повернути стандартне оформлення?',
      body: 'Ваші кольори, шрифти й розміри буде замінено початковими. Тексти й товари не зміняться.',
      confirm: 'Повернути стандартне',
      async onDelete() {
        delete state.db.settings.design;
        await saveDb('Стандартне оформлення повернуто');
        viewDesign();
      },
    },
  });
  current.form = form;
  main.addEventListener('click', (event) => {
    const button = event.target.closest('button');
    if (!button) return;
    if (button.dataset.preset) {
      form.replace(normalizeDesign(PRESETS[button.dataset.preset]));
      toast(`Набір «${button.dataset.preset}» підставлено. Натисніть «Зберегти зміни», щоб застосувати на сайті.`);
    } else if (button.dataset.pmode) {
      previewMode = button.dataset.pmode;
      for (const other of $$('[data-pmode]', main)) other.setAttribute('aria-pressed', String(other === button));
      send();
    } else if (button.dataset.pwidth) {
      wrap.classList.toggle('design__frame--mobile', button.dataset.pwidth === 'mobile');
      fit();
      for (const other of $$('[data-pwidth]', main)) other.setAttribute('aria-pressed', String(other === button));
    }
  });
  $('[data-ppage]', main).addEventListener('change', (event) => {
    previewPage = event.target.value;
    frame.src = `../${previewPage}?preview=1`;
  });
  // На телефоні зменшена «комп’ютерна» версія нечитабельна, тому одразу показуємо телефонну.
  if (matchMedia('(max-width: 767.98px)').matches) $('[data-pwidth="mobile"]', main).click();
  checkContrast();
}

// ---------- Довідка ----------

const HELP = [
  ['Додати або змінити товар', 'Відкрийте «Товари». Щоб додати новий, натисніть «Додати товар». Щоб змінити, натисніть на назву товару. Заповніть поля українською і натисніть «Зберегти зміни». Схожий товар швидше зробити кнопкою «Створити копію».', '/products', 'Відкрити товари'],
  ['Змінити ціну', 'У картці товару змініть поле «Ціна» у злотих. Ціни в гривнях і доларах сайт рахує сам за курсом. Курс оновлюється в розділі «Сайт» → «Магазин і валюти».', '/site/shop', 'Відкрити курси валют'],
  ['Додати фото', 'Натисніть «Завантажити зображення» і виберіть фото з комп’ютера чи телефона. Сайт сам зменшить його. До товару можна додати ще кілька фото в блоці «Додаткові фото».', '/products', 'Відкрити товари'],
  ['Зробити студійне фото', 'У формі товару знайдіть блок «Студійне фото з ваших знімків». Виберіть від одного до чотирьох знімків товару з телефона, оберіть фон і натисніть «Зробити студійне фото». За хвилину-дві з’явиться готовий знімок: поставте його головним фото і звірте написи на упаковці. Одне фото коштує кілька центів з балансу OpenAI.', '/products', 'Відкрити товари'],
  ['Побачити товар до збереження', 'Праворуч від форми товару є перегляд: картка в каталозі та сторінка товару. Він змінюється одразу, поки ви пишете. На телефоні перегляд відкриває кнопка «Показати перегляд на сайті». Відвідувачі побачать зміни лише після «Зберегти зміни».', '/products', 'Відкрити товари'],
  ['Перекласти на польську й англійську', 'Пишіть українською. У формі натисніть «Перекласти порожні поля», і переклад з’явиться на вкладках Polski та English. Перегляньте його і збережіть. Якщо змінили український текст, натисніть «Перекласти все заново».', '', ''],
  ['Оформити текст', 'Порожній рядок починає новий абзац. Рядок, що починається з «- », стає пунктом списку. **Жирний текст** пишіть між двома зірочками. Посилання пишіть так: [текст](https://адреса).', '', ''],
  ['Змінити тексти сторінок і контакти', 'У розділі «Сайт» є все: головна сторінка, «Про нас», доставка й оплата, контакти, соцмережі. Назви пунктів меню й написи на кнопках змінюються в «Написи на сайті».', '/site/home', 'Відкрити розділ «Сайт»'],
  ['Додати свою сторінку або оголошення', 'Нова сторінка (акції, сертифікати) додається в «Сайт» → «Свої сторінки». Смуга з оголошенням над шапкою вмикається в «Сайт» → «Магазин і валюти».', '/site/pages', 'Відкрити свої сторінки'],
  ['Змінити кольори, шрифти й кнопки', 'У розділі «Дизайн» виберіть готовий набір або свої кольори. У вікні перегляду одразу видно результат. Відвідувачі побачать зміни після «Зберегти зміни».', '/design', 'Відкрити дизайн'],
  ['Обробити замовлення', 'Нові замовлення з’являються в розділі «Замовлення». Відкрийте замовлення, зв’яжіться з покупцем і змініть статус. Щоб замовлення одразу приходили в Telegram, налаштуйте «Сайт» → «Сповіщення».', '/orders', 'Відкрити замовлення'],
  ['Якщо щось зіпсувалось', 'Нічого страшного. Відкрийте «Сайт» → «Резервна копія й історія» і натисніть «Повернути цю версію» біля дати, коли все було добре. Незбережена форма теж не губиться: чернетка відновиться, коли ви повернетесь.', '/site/backup', 'Відкрити історію змін'],
];

function viewHelp() {
  const strong = (text) => esc(text).replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  setMain(`${head('Довідка', 'Короткі відповіді на те, що найчастіше потрібно зробити на сайті.')}
    <div class="form">${HELP.map(([title, text, href, label]) => `<section class="form__group"><h2 class="form__group-title">${esc(title)}</h2><p class="help__text">${strong(text)}</p>${href ? `<div><a class="btn btn--outline" href="#${href}">${esc(label)}</a></div>` : ''}</section>`).join('')}</div>`, { narrow: true });
}

function viewMissing(title, href, label) {
  setMain(`<div class="frame"><div class="empty"><h1 class="empty__title">${esc(title)}</h1><p>Можливо, запис уже видалили.</p><a class="btn btn--primary" href="#${href}">${esc(label)}</a></div></div>`);
}

// ---------- Нова версія адмінки ----------
// Вкладка може бути відкрита днями. Коли на сервері з’явилась новіша версія, пропонуємо оновити сторінку.

const LOADED_VERSION = new URL(import.meta.url).searchParams.get('v') || '';
let versionChecked = Date.now();
let versionNoticed = false;
async function checkVersion() {
  if (IS_DEMO || versionNoticed || !LOADED_VERSION || !state || Date.now() - versionChecked < 5 * 60_000) return;
  versionChecked = Date.now();
  try {
    const session = await store.session();
    if (!session.version || session.version === LOADED_VERSION) return;
    versionNoticed = true;
    toast('Адмінку оновлено: з’явились нові можливості. Оновіть сторінку, щоб їх побачити.', { action: 'Оновити сторінку', onAction: () => location.reload(), timeout: 24 * 60 * 60_000 });
  } catch {
    /* перевіримо наступного разу */
  }
}

// ---------- Маршрути ----------

const ROUTES = [
  [/^\/$/, viewDashboard],
  [/^\/orders$/, viewOrders],
  [/^\/orders\/([^/]+)$/, viewOrder],
  [/^\/products$/, viewProducts],
  [/^\/products\/([^/]+)$/, viewProductForm],
  [/^\/categories$/, viewCategories],
  [/^\/categories\/([^/]+)$/, viewCategoryForm],
  [/^\/articles$/, viewArticles],
  [/^\/articles\/([^/]+)$/, viewArticleForm],
  [/^\/messages$/, viewMessages],
  [/^\/site\/([a-z]+)$/, viewSite],
  [/^\/assistant$/, viewAssistant],
  [/^\/design$/, viewDesign],
  [/^\/help$/, viewHelp],
];

async function onRoute() {
  if (!state) return;
  if (skipGuard) {
    skipGuard = false;
    return;
  }
  if (current.form?.isDirty() && location.hash !== lastHash) {
    const leave = await confirmDialog({ title: 'Вийти без збереження?', body: `Зміни у формі «${current.form.title}» не збережено. Чернетка залишиться в цьому браузері, і ви зможете до неї повернутись.`, confirm: 'Вийти без збереження', cancel: 'Залишитись' });
    if (!leave) {
      skipGuard = true;
      location.hash = lastHash;
      return;
    }
  }
  lastHash = location.hash;
  checkVersion();
  current.list?.destroy?.();
  current.dispose?.();
  current = { form: null, list: null };
  const path = decodeURIComponent(location.hash.replace(/^#/, '') || '/');
  refreshNav(path);
  const match = ROUTES.map(([pattern, view]) => [path.match(pattern), view]).find(([found]) => found);
  if (match) match[1](...match[0].slice(1));
  else viewMissing('Такого розділу немає', '/', 'На огляд');
  $('[data-drawer-dialog]')?.close();
  const main = $('#main');
  main.focus({ preventScroll: true });
  scrollTo({ top: 0 });
}

function bindGlobal() {
  document.addEventListener('click', async (event) => {
    const target = event.target.closest('button');
    if (!target) return;
    if (target.hasAttribute('data-logout')) {
      await store.logout().catch(() => {});
      showLogin();
    } else if (target.hasAttribute('data-drawer')) {
      const dialog = $('[data-drawer-dialog]');
      const path = decodeURIComponent(location.hash.replace(/^#/, '') || '/');
      $('[data-drawer-body]', dialog).innerHTML = `<div style="display:flex;justify-content:flex-end"><button type="button" class="icon-btn" data-drawer-close aria-label="Закрити меню" data-tip="Закрити меню">${icon('x')}</button></div>${sideHtml(path)}`;
      dialog.showModal();
    } else if (target.hasAttribute('data-drawer-close')) {
      $('[data-drawer-dialog]').close();
    } else if (target.hasAttribute('data-reset-demo')) {
      const ok = await confirmDialog({ title: 'Скинути демо-дані?', body: 'Усі зміни, зроблені в цьому браузері, зникнуть: товари, тексти, тестові замовлення й повідомлення. Цю дію не можна скасувати.', confirm: 'Скинути демо-дані' });
      if (!ok) return;
      await store.resetDemo();
      location.hash = '#/';
      location.reload();
    }
  });
  document.addEventListener('click', (event) => {
    if (event.target instanceof HTMLDialogElement && event.target.matches('[data-drawer-dialog]')) event.target.close();
  });
  window.addEventListener('hashchange', onRoute);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') checkVersion();
  });
  window.addEventListener('beforeunload', (event) => {
    if (current.form?.isDirty()) event.preventDefault();
  });
}

async function start() {
  app.className = '';
  app.innerHTML = '<p class="sr-only" role="status">Завантаження…</p>';
  // Якщо дані вантажаться довше за мить, показуємо обриси сторінки, а не порожній екран.
  const skeleton = setTimeout(() => {
    app.insertAdjacentHTML('beforeend', '<div class="page" aria-hidden="true"><div class="skeleton skeleton--line"></div><div class="skeleton"></div></div>');
  }, 150);
  try {
    const loaded = await store.load();
    state = { ...loaded, db: { ...loaded.db, articles: loaded.db.articles || [] } };
    clearTimeout(skeleton);
  } catch (error) {
    clearTimeout(skeleton);
    if (error.status === 401) return showLogin();
    app.innerHTML = `<div class="auth"><div class="auth__card"><h1 class="auth__title">Не вдалося завантажити дані</h1><p>Перевірте з’єднання і спробуйте ще раз.</p><button type="button" class="btn btn--primary" data-retry>Спробувати ще раз</button></div></div>`;
    $('[data-retry]').addEventListener('click', start);
    return;
  }
  const path = decodeURIComponent(location.hash.replace(/^#/, '') || '/');
  renderLayout(path);
  lastHash = location.hash;
  if (!location.hash) history.replaceState(null, '', '#/');
  lastHash = location.hash;
  await onRoute();
}

async function boot() {
  initTooltips();
  bindGlobal();
  try {
    const session = await store.session();
    if (session.authenticated) await start();
    else showLogin();
  } catch {
    showLogin();
  }
}

boot();
