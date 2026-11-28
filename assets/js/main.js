// Клієнтська частина вітрини: кошик, пошук, валюта, тема, форми, чат-консультант.
import { themeCss, themeFontFiles } from './theme.js';
import { createCtx, renderPage, renderShell, renderCartView, renderOrderSuccess, renderSearchResults, productCard } from './render.js';
import { MODE, BASE, loadPublicDb, submitOrder, submitMessage, askAssistant, demoActive } from './data.js';
import { tr, pick, priceIn, formatMoney, CURRENCIES, CURRENCY_SIGNS, setTextOverrides } from './i18n.js';
import { esc } from './util.js';
import { icon } from './icons.js';

const html = document.documentElement;
const lang = html.dataset.lang || 'uk';
const pageName = html.dataset.page || 'home';
const t = (key, vars) => tr(lang, key, vars);
const $ = (selector, scope = document) => scope.querySelector(selector);
const $$ = (selector, scope = document) => Array.from(scope.querySelectorAll(selector));

let db = null;
let currency = CURRENCIES.includes(html.dataset.currency) ? html.dataset.currency : 'PLN';

const store = {
  get(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      return raw == null ? fallback : JSON.parse(raw);
    } catch {
      return fallback;
    }
  },
  set(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch {
      /* сховище недоступне: дані живуть до перезавантаження сторінки */
    }
  },
  remove(key) {
    try {
      localStorage.removeItem(key);
    } catch {
      /* нічого не робимо */
    }
  },
};

// ---------- Маршрут і контекст ----------

function currentRoute() {
  const params = new URLSearchParams(location.search);
  const lastSegment = () => decodeURIComponent(location.pathname.replace(/\/+$/, '').split('/').pop() || '');
  if (pageName === 'catalog') {
    return { name: 'catalog', query: { cat: params.get('cat') || '', q: params.get('q') || '', sort: params.get('sort') || '', page: params.get('page') || '' } };
  }
  if (pageName === 'product' || pageName === 'article' || pageName === 'custom') {
    return { name: pageName, slug: MODE === 'static' ? params.get('slug') || '' : lastSegment() };
  }
  return { name: pageName };
}

function makeCtx(route = currentRoute()) {
  return createCtx({ mode: MODE, base: BASE, lang, db, currency, route });
}

let dbLoading = null;
async function ensureDb() {
  if (!db) {
    // Один запит на всіх, хто чекає дані одночасно (сторінка й перегляд з адмінки).
    dbLoading ||= loadPublicDb();
    try {
      const loaded = await dbLoading;
      if (!db) {
        db = loaded;
        setTextOverrides(db.settings?.uiText);
      }
    } finally {
      dbLoading = null;
    }
  }
  return db;
}

// Написи, змінені в адмінці, сервер кладе в сторінку: вони потрібні ще до завантаження даних.
try {
  setTextOverrides(JSON.parse(document.getElementById('luna-ui')?.textContent || '{}'));
} catch {
  /* лишаються стандартні написи */
}

// ---------- Сповіщення і підказки ----------

function toast(text, { href = '', action = '', onAction = null, iconName = 'check-circle', timeout = 5000 } = {}) {
  const host = $('[data-toasts]');
  if (!host) return;
  const node = document.createElement('div');
  node.className = 'toast';
  node.innerHTML = `${icon(iconName, { size: 20 })}<span class="toast__text">${esc(text)}</span>${
    href ? `<a href="${esc(href)}">${esc(action)}</a>` : action ? `<button type="button">${esc(action)}</button>` : ''
  }`;
  const button = $('button', node);
  if (button && onAction) {
    button.addEventListener('click', () => {
      onAction();
      node.remove();
    });
  }
  host.append(node);
  setTimeout(() => node.remove(), timeout);
}

function initTooltips() {
  const tip = () => $('[data-tip-el]');
  const show = (target) => {
    const el = tip();
    if (!el || !target.dataset.tip) return;
    el.textContent = target.dataset.tip;
    el.hidden = false;
    const rect = target.getBoundingClientRect();
    const box = el.getBoundingClientRect();
    const left = Math.min(Math.max(8, rect.left + rect.width / 2 - box.width / 2), innerWidth - box.width - 8);
    const below = rect.bottom + 8 + box.height < innerHeight;
    el.style.left = `${left}px`;
    el.style.top = `${below ? rect.bottom + 8 : rect.top - box.height - 8}px`;
  };
  const hide = () => {
    const el = tip();
    if (el) el.hidden = true;
  };
  const hoverable = matchMedia('(hover: hover)').matches;
  document.addEventListener('mouseover', (event) => {
    const target = event.target.closest?.('[data-tip]');
    if (target && hoverable) show(target);
  });
  document.addEventListener('mouseout', (event) => {
    if (event.target.closest?.('[data-tip]')) hide();
  });
  document.addEventListener('focusin', (event) => {
    const target = event.target.closest?.('[data-tip]');
    if (target && target.matches(':focus-visible')) show(target);
  });
  document.addEventListener('focusout', hide);
  document.addEventListener('scroll', hide, { passive: true });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') hide();
  });
}

// ---------- Тема і валюта ----------

function syncThemeButton() {
  const dark = html.dataset.theme === 'dark';
  for (const button of $$('[data-theme-toggle]')) {
    const label = dark ? button.dataset.labelLight : button.dataset.labelDark;
    button.setAttribute('aria-label', label);
    button.dataset.tip = label;
    button.setAttribute('aria-pressed', String(dark));
  }
}

function applyCurrency() {
  html.dataset.currency = currency;
  for (const node of $$('[data-prices]')) {
    try {
      const prices = JSON.parse(node.dataset.prices);
      if (prices[currency] != null) node.textContent = formatMoney(prices[currency], currency, lang);
      if (node.dataset.above) node.hidden = !(prices[currency] > JSON.parse(node.dataset.above)[currency]);
    } catch {
      /* пошкоджений атрибут пропускаємо */
    }
  }
  for (const label of $$('[data-currency-label]')) label.textContent = CURRENCY_SIGNS[currency];
  for (const button of $$('[data-set-currency]')) {
    if (button.dataset.setCurrency === currency) button.setAttribute('aria-current', 'true');
    else button.removeAttribute('aria-current');
  }
}

function closeMenus(except = null) {
  for (const menu of $$('[data-menu]')) {
    if (menu === except) continue;
    const button = $('.menu__btn', menu);
    const list = $('.menu__list', menu);
    if (list && !list.hidden) {
      list.hidden = true;
      button?.setAttribute('aria-expanded', 'false');
    }
  }
}

// ---------- Кошик ----------

const CART_KEY = 'luna:cart';
const getCart = () => store.get(CART_KEY, []).filter((item) => item && item.id && item.qty > 0);
function setCart(items) {
  store.set(CART_KEY, items);
  updateCartBadge();
}
function updateCartBadge() {
  const count = getCart().reduce((sum, item) => sum + item.qty, 0);
  for (const badge of $$('[data-cart-count]')) {
    badge.textContent = String(count);
    badge.hidden = count === 0;
  }
  const label = `${t('ui.cart')}${count ? `: ${count}` : ''}`;
  for (const link of $$('.cart-link')) link.setAttribute('aria-label', label);
}
function addToCart(id, qty = 1) {
  const items = getCart();
  const line = items.find((item) => item.id === id);
  if (line) line.qty = Math.min(99, line.qty + qty);
  else items.push({ id, qty: Math.min(99, Math.max(1, qty)) });
  setCart(items);
}

function cartLines() {
  const products = db?.products || [];
  return getCart()
    .map((item) => ({ product: products.find((product) => product.id === item.id), qty: item.qty }))
    .filter((line) => line.product);
}

const DRAFT_KEY = 'luna:checkout';
const CONTACT_DRAFT_KEY = 'luna:contact';

function renderCartPage() {
  const rootEl = $('[data-cart-root]');
  if (!rootEl || !db) return;
  if (rootEl.dataset.done) return;
  rootEl.innerHTML = renderCartView(makeCtx(), cartLines(), store.get(DRAFT_KEY, {}));
}

function readForm(form) {
  const data = {};
  for (const [key, value] of new FormData(form).entries()) data[key] = String(value);
  return data;
}

// ---------- Форми: перевірка після виходу з поля, кнопка завжди активна ----------

const digits = (value) => String(value).replace(/\D/g, '').length;
const isEmail = (value) => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(String(value).trim());
const RULES = {
  checkout: {
    name: (v) => v.trim().length >= 2 || 'err.name',
    phone: (v) => digits(v) >= 9 || 'err.phone',
    email: (v) => !v.trim() || isEmail(v) || 'err.email',
    city: (v) => v.trim().length >= 2 || 'err.city',
    address: (v) => v.trim().length >= 2 || 'err.address',
  },
  contact: {
    name: (v) => v.trim().length >= 2 || 'err.nameShort',
    contact: (v) => digits(v) >= 9 || isEmail(v) || /^@[a-z0-9_]{4,32}$/i.test(v.trim()) || 'err.contact',
    message: (v) => v.trim().length >= 3 || 'err.message',
  },
};
const formKind = (form) => (form.matches('[data-checkout-form]') ? 'checkout' : form.matches('[data-contact-form]') ? 'contact' : '');

function setFieldError(field, message) {
  const control = $('input, textarea', field);
  const errorEl = $('.field__error', field);
  field.classList.toggle('is-invalid', Boolean(message));
  if (control) {
    if (message) control.setAttribute('aria-invalid', 'true');
    else control.removeAttribute('aria-invalid');
  }
  if (errorEl) {
    errorEl.textContent = message || '';
    errorEl.hidden = !message;
  }
}

function validateField(form, name) {
  const rule = RULES[formKind(form)]?.[name];
  const field = $(`[data-field="${name}"]`, form);
  if (!rule || !field) return true;
  const control = $('input, textarea', field);
  const result = rule(control?.value || '');
  setFieldError(field, result === true ? '' : t(result));
  return result === true;
}

let keepErrorOnFocus = false;

function validateForm(form) {
  const names = Object.keys(RULES[formKind(form)] || {});
  const invalid = names.filter((name) => !validateField(form, name));
  if (invalid.length) {
    const first = $(`[data-field="${invalid[0]}"] input, [data-field="${invalid[0]}"] textarea`, form);
    // Фокус після невдалої відправки не має ховати пояснення: воно зникне з першим натиском клавіші.
    keepErrorOnFocus = true;
    first?.focus();
    keepErrorOnFocus = false;
    first?.scrollIntoView({ block: 'center', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  }
  return invalid.length === 0;
}

function setBusy(button, busy, busyLabel) {
  if (!button) return () => {};
  const label = $('span', button);
  const original = label?.textContent || '';
  button.setAttribute('aria-busy', 'true');
  const timer = setTimeout(() => {
    button.classList.add('is-loading');
    button.insertAdjacentHTML('afterbegin', '<span class="spinner" aria-hidden="true"></span>');
    if (label && busyLabel) label.textContent = busyLabel;
  }, 100);
  return () => {
    clearTimeout(timer);
    button.removeAttribute('aria-busy');
    button.classList.remove('is-loading');
    $('.spinner', button)?.remove();
    if (label) label.textContent = original;
  };
}

function showFormError(form, messageKey, error, retry) {
  const status = $('[data-form-status]', form);
  if (!status) return;
  const details = JSON.stringify({ code: error?.status || 'network', page: location.pathname, time: new Date().toISOString() });
  status.innerHTML = `<div class="notice notice--error" role="alert"><p>${esc(t(messageKey))}</p><div class="notice__actions"><button type="button" class="btn btn--primary btn--small" data-retry>${esc(t('err.tryAgain'))}</button><button type="button" class="btn btn--outline btn--small" data-copy>${esc(t('err.copy'))}</button></div></div>`;
  $('[data-retry]', status).addEventListener('click', retry);
  $('[data-copy]', status).addEventListener('click', async (event) => {
    try {
      await navigator.clipboard.writeText(details);
      event.currentTarget.textContent = t('err.copied');
    } catch {
      event.currentTarget.textContent = details;
    }
  });
}

const sending = new WeakSet();

async function submitCheckout(form) {
  if (sending.has(form)) return;
  if (!validateForm(form)) return;
  const data = readForm(form);
  if (data.website) return;
  const ctx = makeCtx();
  const lines = cartLines();
  if (!lines.length) return renderCartPage();
  const items = lines.map((line) => ({ id: line.product.id, name: line.product.name, pack: pick(line.product.pack, lang), qty: line.qty, price: priceIn(line.product, currency, ctx.settings) }));
  const order = {
    customer: { name: data.name.trim(), phone: data.phone.trim(), email: (data.email || '').trim() },
    delivery: { country: data.country, city: data.city.trim(), address: data.address.trim() },
    payment: data.payment,
    comment: (data.comment || '').trim(),
    items,
    currency,
    lang,
    total: items.reduce((sum, item) => sum + item.price * item.qty, 0),
  };
  sending.add(form);
  const done = setBusy($('[data-submit]', form), true, t('checkout.sending'));
  try {
    const result = await submitOrder(order);
    setCart([]);
    store.remove(DRAFT_KEY);
    const rootEl = $('[data-cart-root]');
    rootEl.dataset.done = '1';
    rootEl.innerHTML = renderOrderSuccess(ctx, result.number || '');
    $('#main')?.focus();
    scrollTo({ top: 0 });
  } catch (error) {
    showFormError(form, 'checkout.failed', error, () => submitCheckout(form));
  } finally {
    done();
    sending.delete(form);
  }
}

async function submitContact(form) {
  if (sending.has(form)) return;
  if (!validateForm(form)) return;
  const data = readForm(form);
  if (data.website) return;
  sending.add(form);
  const done = setBusy($('[data-submit]', form), true, t('checkout.sending'));
  try {
    await submitMessage({ name: data.name.trim(), contact: data.contact.trim(), message: data.message.trim(), lang });
    form.reset();
    store.remove(CONTACT_DRAFT_KEY);
    $('[data-form-status]', form).innerHTML = `<div class="notice notice--ok" role="status"><p><strong>${esc(t('contact.successTitle'))}</strong></p><p>${esc(t('contact.successText'))}</p></div>`;
  } catch (error) {
    showFormError(form, 'contact.failed', error, () => submitContact(form));
  } finally {
    done();
    sending.delete(form);
  }
}

// ---------- Каталог без перезавантаження ----------

async function softCatalog(url, { push = true } = {}) {
  try {
    await ensureDb();
  } catch {
    location.assign(url);
    return;
  }
  const active = document.activeElement;
  const keep = active?.id === 'catalog-q' ? { start: active.selectionStart, end: active.selectionEnd } : null;
  if (push) history.pushState(null, '', url);
  else history.replaceState(null, '', url);
  const ctx = makeCtx();
  const page = renderPage(ctx);
  $('#main').innerHTML = page.main;
  document.title = page.title;
  applyCurrency();
  if (keep) {
    const input = $('#catalog-q');
    input?.focus();
    input?.setSelectionRange(keep.start, keep.end);
  }
}

function catalogUrlFromForm(form) {
  const data = readForm(form);
  return makeCtx().urls.catalog({ cat: data.cat || '', q: (data.q || '').trim(), sort: data.sort || '' });
}

// ---------- Чат-консультант ----------

const chat = { history: [], ready: false, busy: false };

function chatBubble(text, kind = 'bot') {
  const log = $('[data-chat-log]');
  if (!log) return null;
  const node = document.createElement('p');
  node.className = `chat__msg chat__msg--${kind}`;
  node.textContent = text;
  log.append(node);
  log.scrollTop = log.scrollHeight;
  return node;
}

async function openChat(topic = '') {
  const panel = $('#chat-panel');
  const fab = $('[data-chat-toggle]');
  if (!panel) return;
  panel.hidden = false;
  fab.hidden = true;
  fab.setAttribute('aria-expanded', 'true');
  const input = $('#chat-input');
  if (!chat.ready) {
    chat.ready = true;
    let assistant = {};
    try {
      assistant = (await ensureDb()).assistant || {};
    } catch {
      assistant = {};
    }
    chatBubble(pick(assistant.greeting, lang) || t('chat.title'));
    const suggest = $('[data-chat-suggest]');
    suggest.innerHTML = (assistant.suggestions || [])
      .map((item) => pick(item, lang))
      .filter(Boolean)
      .map((text) => `<button type="button" data-chat-suggestion>${esc(text)}</button>`)
      .join('');
  }
  if (topic && input && !input.value) input.value = `${topic}: `;
  input?.focus();
}

function closeChat() {
  const panel = $('#chat-panel');
  const fab = $('[data-chat-toggle]');
  if (!panel || panel.hidden) return;
  panel.hidden = true;
  fab.hidden = false;
  fab.setAttribute('aria-expanded', 'false');
  fab.focus();
}

async function sendChat(text) {
  const message = String(text || '').trim();
  if (!message || chat.busy) return;
  chat.busy = true;
  $('[data-chat-suggest]').innerHTML = '';
  chatBubble(message, 'user');
  chat.history.push({ role: 'user', content: message });
  const thinkingTimer = setTimeout(() => {
    chat.thinking = chatBubble(t('chat.thinking'), 'note');
  }, 300);
  try {
    const result = await askAssistant(chat.history.slice(-12), lang);
    if (result.demo) {
      chatBubble(t('chat.demo'), 'note');
      chat.history.pop();
    } else {
      chatBubble(result.reply || '');
      chat.history.push({ role: 'assistant', content: result.reply || '' });
    }
  } catch (error) {
    chat.history.pop();
    chatBubble(t(error?.status === 429 ? 'chat.limit' : 'chat.failed'), 'note');
  } finally {
    clearTimeout(thinkingTimer);
    chat.thinking?.remove();
    chat.thinking = null;
    chat.busy = false;
  }
}

// ---------- Події ----------

function bindEvents() {
  document.addEventListener('click', (event) => {
    const target = event.target;

    const menuButton = target.closest('.menu__btn');
    if (menuButton) {
      const menu = menuButton.closest('[data-menu]');
      const list = $('.menu__list', menu);
      closeMenus(menu);
      list.hidden = !list.hidden;
      menuButton.setAttribute('aria-expanded', String(!list.hidden));
      return;
    }
    if (!target.closest('[data-menu]')) closeMenus();

    const currencyButton = target.closest('[data-set-currency]');
    if (currencyButton) {
      currency = currencyButton.dataset.setCurrency;
      store.set('luna:currency', currency);
      try {
        localStorage.setItem('luna:currency', currency);
      } catch {
        /* вибір діятиме до перезавантаження */
      }
      applyCurrency();
      closeMenus();
      renderCartPage();
      return;
    }

    const langLink = target.closest('[data-set-lang]');
    if (langLink) {
      try {
        localStorage.setItem('luna:lang', langLink.dataset.setLang);
      } catch {
        /* нічого не робимо */
      }
      return;
    }

    if (target.closest('[data-theme-toggle]')) {
      const next = html.dataset.theme === 'dark' ? 'light' : 'dark';
      html.dataset.theme = next;
      try {
        localStorage.setItem('luna:theme', next);
      } catch {
        /* тема діятиме до перезавантаження */
      }
      syncThemeButton();
      return;
    }

    const opener = target.closest('[data-open]');
    if (opener) {
      const dialog = $(`[data-dialog="${opener.dataset.open}"]`);
      if (dialog && !dialog.open) {
        dialog.showModal();
        if (opener.dataset.open === 'search') $('#search-input')?.focus();
      }
      return;
    }
    if (target.closest('[data-close]')) {
      target.closest('dialog')?.close();
      return;
    }
    if (target instanceof HTMLDialogElement) {
      target.close();
      return;
    }

    const addButton = target.closest('[data-add]');
    if (addButton) {
      const qtyInput = addButton.hasAttribute('data-add-qty') ? $('[data-qty-input]') : null;
      const qty = Math.min(99, Math.max(1, Number.parseInt(qtyInput?.value, 10) || 1));
      addToCart(addButton.dataset.add, qty);
      toast(t('product.added'), { href: makeCtxUrls().page('cart'), action: t('cart.go') });
      return;
    }

    const step = target.closest('[data-qty-step]');
    if (step) {
      const input = $('[data-qty-input]', step.closest('[data-qty]'));
      input.value = String(Math.min(99, Math.max(1, (Number.parseInt(input.value, 10) || 1) + Number(step.dataset.qtyStep))));
      return;
    }

    const lineStep = target.closest('[data-line-step]');
    if (lineStep) {
      const id = lineStep.closest('[data-line]').dataset.line;
      const items = getCart();
      const line = items.find((item) => item.id === id);
      if (line) line.qty = Math.min(99, Math.max(1, line.qty + Number(lineStep.dataset.lineStep)));
      setCart(items);
      saveDraft();
      renderCartPage();
      $(`[data-line="${CSS.escape(id)}"] [data-line-step="${lineStep.dataset.lineStep}"]`)?.focus();
      return;
    }

    const lineRemove = target.closest('[data-line-remove]');
    if (lineRemove) {
      const id = lineRemove.closest('[data-line]').dataset.line;
      const before = getCart();
      const product = db?.products?.find((item) => item.id === id);
      setCart(before.filter((item) => item.id !== id));
      saveDraft();
      renderCartPage();
      toast(t('cart.removed', { name: product?.name || '' }), {
        action: t('cart.undo'),
        iconName: 'trash',
        timeout: 7000,
        onAction: () => {
          setCart(before);
          renderCartPage();
        },
      });
      $('#main')?.focus();
      return;
    }

    const play = target.closest('.video__play');
    if (play) {
      const box = play.closest('[data-youtube]');
      const id = box.dataset.youtube.replace(/[^\w-]/g, '');
      box.innerHTML = `<iframe src="https://www.youtube-nocookie.com/embed/${id}?autoplay=1&rel=0" title="${esc(t('ui.playVideo'))}" allow="autoplay; encrypted-media; picture-in-picture" allowfullscreen></iframe>`;
      return;
    }

    if (target.closest('[data-chat-toggle]')) return void openChat();
    const chatOpen = target.closest('[data-chat-open]');
    if (chatOpen) return void openChat(chatOpen.dataset.chatTopic || '');
    if (target.closest('[data-chat-close]')) return closeChat();
    const suggestion = target.closest('[data-chat-suggestion]');
    if (suggestion) return void sendChat(suggestion.textContent);

    if (pageName === 'catalog') {
      const link = target.closest('.tabs a, .pager a, .catalog-count a, .empty a');
      if (link && link.origin === location.origin && !event.metaKey && !event.ctrlKey && !event.shiftKey) {
        event.preventDefault();
        softCatalog(link.href).then(() => {
          if (link.closest('.pager')) $('#main')?.scrollIntoView();
        });
      }
    }
  });

  document.addEventListener('submit', (event) => {
    const form = event.target;
    if (form.matches('[data-checkout-form]')) {
      event.preventDefault();
      submitCheckout(form);
    } else if (form.matches('[data-contact-form]')) {
      event.preventDefault();
      submitContact(form);
    } else if (form.matches('[data-chat-form]')) {
      event.preventDefault();
      const input = $('#chat-input');
      const text = input.value;
      input.value = '';
      sendChat(text);
    } else if (form.matches('[data-catalog-form]')) {
      event.preventDefault();
      softCatalog(catalogUrlFromForm(form));
    }
  });

  let searchTimer = 0;
  let catalogTimer = 0;
  document.addEventListener('input', (event) => {
    const target = event.target;
    const field = target.closest('.field.is-invalid');
    if (field) setFieldError(field, '');
    if (target.id === 'search-input') {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(async () => {
        try {
          await ensureDb();
          $('[data-search-results]').innerHTML = renderSearchResults(makeCtx({ name: 'home' }), target.value);
        } catch {
          $('[data-search-results]').innerHTML = '';
        }
      }, 120);
    }
    if (target.id === 'catalog-q') {
      clearTimeout(catalogTimer);
      catalogTimer = setTimeout(() => softCatalog(catalogUrlFromForm(target.form), { push: false }), 300);
    }
    if (target.closest('[data-checkout-form]')) saveDraftSoon();
    if (target.closest('[data-contact-form]')) saveContactDraftSoon();
  });

  document.addEventListener('change', (event) => {
    const target = event.target;
    if (target.id === 'catalog-sort') softCatalog(catalogUrlFromForm(target.form));
    if (target.matches('[data-qty-input]')) target.value = String(Math.min(99, Math.max(1, Number.parseInt(target.value, 10) || 1)));
    if (target.closest('[data-checkout-form]')) saveDraftSoon();
  });

  document.addEventListener('focusout', (event) => {
    const field = event.target.closest?.('[data-field]');
    const form = event.target.closest?.('form');
    if (field && form && formKind(form)) validateField(form, field.dataset.field);
  });
  // Галерея товару: мініатюра показує своє фото у великій рамці.
  document.addEventListener('click', (event) => {
    const thumb = event.target.closest?.('[data-gallery-thumb]');
    if (!thumb) return;
    const main = $('[data-gallery-main] img');
    if (main) {
      main.removeAttribute('srcset');
      main.src = thumb.dataset.galleryThumb;
    }
    for (const other of $$('[data-gallery-thumb]')) other.setAttribute('aria-pressed', String(other === thumb));
  });

  document.addEventListener('focusin', (event) => {
    if (keepErrorOnFocus) return;
    const field = event.target.closest?.('.field.is-invalid');
    if (field) setFieldError(field, '');
  });

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      closeMenus();
      if (!$('dialog[open]')) closeChat();
    }
    if (event.key === 'Enter' && !event.shiftKey && event.target.id === 'chat-input') {
      event.preventDefault();
      event.target.form.requestSubmit();
    }
  });

  window.addEventListener('popstate', () => {
    if (pageName === 'catalog') softCatalog(location.href, { push: false });
  });
  window.addEventListener('storage', (event) => {
    if (event.key === CART_KEY) {
      updateCartBadge();
      renderCartPage();
    }
  });
}

function makeCtxUrls() {
  return createCtx({ mode: MODE, base: BASE, lang, db: db || { settings: {} }, currency }).urls;
}

let draftTimer = 0;
function saveDraft() {
  const form = $('[data-checkout-form]');
  if (!form) return;
  const { website, ...data } = readForm(form);
  store.set(DRAFT_KEY, data);
}
function saveDraftSoon() {
  clearTimeout(draftTimer);
  draftTimer = setTimeout(saveDraft, 600);
}

// Чернетка листа з форми контактів: випадкове оновлення сторінки не стирає набраний текст.
let contactTimer = 0;
function saveContactDraftSoon() {
  clearTimeout(contactTimer);
  contactTimer = setTimeout(() => {
    const form = $('[data-contact-form]');
    if (!form) return;
    const { website, ...data } = readForm(form);
    if (Object.values(data).some((value) => String(value).trim())) store.set(CONTACT_DRAFT_KEY, data);
    else store.remove(CONTACT_DRAFT_KEY);
  }, 600);
}
function restoreContactDraft() {
  const form = $('[data-contact-form]');
  const draft = store.get(CONTACT_DRAFT_KEY, null);
  if (!form || !draft) return;
  for (const [name, value] of Object.entries(draft)) {
    const control = form.elements[name];
    if (control && !control.value && typeof value === 'string') control.value = value;
  }
}

// ---------- Попередній перегляд оформлення з адмінки ----------

/** Коли сайт відкрито в рамці адмінки, він одразу показує зміни кольорів, шрифтів і розмірів. */
function initDesignPreview() {
  if (window.parent === window) return;
  window.addEventListener('message', (event) => {
    if (event.origin !== location.origin) return;
    if (event.data?.type === 'luna:product') {
      showProductPreview(event.data);
      return;
    }
    if (event.data?.type !== 'luna:design') return;
    const design = event.data.design;
    let style = $('#luna-theme');
    if (!style) {
      style = document.createElement('style');
      style.id = 'luna-theme';
      document.head.append(style);
    }
    style.textContent = themeCss(design).replace(/</g, '');
    for (const link of $$('link[data-theme-font]')) link.remove();
    for (const file of themeFontFiles(design)) {
      const link = document.createElement('link');
      link.rel = 'stylesheet';
      link.href = `${BASE}assets/fonts/${file}`;
      link.dataset.themeFont = '';
      document.head.append(link);
    }
    if (event.data.mode === 'light' || event.data.mode === 'dark') {
      html.dataset.theme = event.data.mode;
      syncThemeButton();
    }
  });
  window.parent.postMessage({ type: 'luna:preview-ready' }, location.origin);
}

/**
 * Перегляд товару з адмінки: чернетка з форми показується як картка в каталозі або як сторінка товару,
 * ще до збереження. Дані нікуди не записуються, натискання в перегляді вимкнені.
 */
const preview = { data: null, loading: false, view: '', shellLang: '', locked: false };

/** Оновлює лише те, що змінилось: фото й відео не блимають, поки власник набирає текст. */
function morph(from, to) {
  if (from.nodeType !== to.nodeType || from.nodeName !== to.nodeName) {
    from.replaceWith(to);
    return;
  }
  if (from.nodeType !== Node.ELEMENT_NODE) {
    if (from.nodeValue !== to.nodeValue) from.nodeValue = to.nodeValue;
    return;
  }
  for (const { name } of Array.from(from.attributes)) if (!to.hasAttribute(name)) from.removeAttribute(name);
  for (const { name, value } of Array.from(to.attributes)) if (from.getAttribute(name) !== value) from.setAttribute(name, value);
  morphChildren(from, to);
}
function morphChildren(from, to) {
  const next = Array.from(to.childNodes);
  const prev = Array.from(from.childNodes);
  next.forEach((node, index) => {
    if (prev[index]) morph(prev[index], node);
    else from.append(node);
  });
  for (const extra of prev.slice(next.length)) extra.remove();
}

async function showProductPreview(data) {
  if (!data.product || typeof data.product !== 'object') return;
  preview.data = data;
  if (preview.loading) return;
  preview.loading = true;
  try {
    await ensureDb();
  } catch {
    return;
  } finally {
    preview.loading = false;
  }
  renderProductPreview(preview.data);
}

function renderProductPreview({ product, view, lang: wanted }) {
  const previewLang = ['uk', 'pl', 'en'].includes(wanted) ? wanted : lang;
  const draft = { ...product, slug: product.slug || 'preview', name: product.name || '…' };
  const index = db.products.findIndex((item) => item.id === draft.id);
  if (index >= 0) db.products[index] = draft;
  else db.products.push(draft);
  if (!preview.locked) {
    preview.locked = true;
    html.classList.add('is-preview', view === 'card' ? 'is-preview-card' : 'is-preview-page');
    document.addEventListener('click', (event) => {
      if (event.target.closest?.('[data-gallery-thumb]')) return;
      event.preventDefault();
      event.stopPropagation();
    }, true);
    document.addEventListener('submit', (event) => event.preventDefault(), true);
    if (view === 'card') document.body.inert = true;
  }
  // Валюта як у відвідувача цієї мови за замовчуванням, а не та, яку власник колись вибрав собі на сайті.
  const previewCurrency = db.settings?.currencyByLanguage?.[previewLang] || currency;
  const ctx = createCtx({ mode: MODE, base: BASE, lang: previewLang, db, currency: previewCurrency, route: { name: 'product', slug: draft.slug } });
  if (view !== 'card' && preview.shellLang !== previewLang) {
    preview.shellLang = previewLang;
    for (const [name, markup] of Object.entries(renderShell(ctx))) {
      const host = $(`[data-shell="${name}"]`);
      if (host) host.innerHTML = markup;
    }
    updateCartBadge();
    syncThemeButton();
  }
  const markup = view === 'card' ? `<div class="preview-card"><div class="product-grid">${productCard(ctx, draft)}</div></div>` : renderPage(ctx).main;
  const main = $('#main');
  if (preview.view === view) {
    const next = document.createElement('template');
    next.innerHTML = markup;
    morphChildren(main, next.content);
  } else {
    preview.view = view;
    main.innerHTML = markup;
    window.scrollTo(0, 0);
  }
  const measured = view === 'card' ? main.firstElementChild : main;
  const report = () => window.parent.postMessage({ type: 'luna:preview-size', view, height: Math.ceil(measured.getBoundingClientRect().height) }, location.origin);
  report();
  for (const image of main.querySelectorAll('img')) if (!image.complete) image.addEventListener('load', report, { once: true });
}

// ---------- Поява секцій під час прокручування ----------

let revealObserver = null;
/** Ховає лише ті секції, які ще нижче екрана, і показує їх, коли до них дійшли. Без анімації, якщо її вимкнено в системі. */
function initReveal() {
  if (!('IntersectionObserver' in window) || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  revealObserver?.disconnect();
  revealObserver = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        entry.target.classList.add('is-in');
        revealObserver.unobserve(entry.target);
      }
    },
    { rootMargin: '0px 0px -6% 0px' }
  );
  for (const node of $$('.section > .wrap')) {
    if (node.classList.contains('reveal') || node.getBoundingClientRect().top < innerHeight * 0.92) continue;
    node.classList.add('reveal');
    revealObserver.observe(node);
  }
}

// ---------- Запуск ----------

async function start() {
  bindEvents();
  initTooltips();
  updateCartBadge();
  applyCurrency();
  syncThemeButton();
  initReveal();
  restoreContactDraft();
  initDesignPreview();

  const needsData = pageName === 'cart' || MODE === 'static';
  if (!needsData) return;
  try {
    await ensureDb();
  } catch {
    return;
  }
  // Сторінку вже зайняв перегляд товару з адмінки: звичайний вміст не повертаємо.
  if (preview.view) return;
  if (MODE === 'static') {
    const route = currentRoute();
    const dynamic = pageName === 'product' || pageName === 'article' || (pageName === 'catalog' && location.search.length > 1);
    if (demoActive() || dynamic) {
      const ctx = makeCtx(route);
      if (demoActive()) {
        const shell = renderShell(ctx);
        for (const [name, markup] of Object.entries(shell)) {
          const host = $(`[data-shell="${name}"]`);
          if (host) host.innerHTML = markup;
        }
      }
      const page = renderPage(ctx);
      $('#main').innerHTML = page.main;
      document.title = page.title;
      updateCartBadge();
      syncThemeButton();
      initReveal();
      restoreContactDraft();
    }
    applyCurrency();
  }
  renderCartPage();
}

start();
