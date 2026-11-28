// Рендер вітрини. Один і той самий код працює на сервері (SSR), у збірці статичної
// демо-версії та в браузері, коли сторінку треба перемалювати з даних.

import { themeCss, themeFontFiles } from './theme.js';
import { esc, richText, firstParagraph, normalize, telHref, telegramHref, safeUrl, formatDate } from './util.js';
import { icon } from './icons.js';
import { logo } from './brand.js';
import { tr, pick, priceIn, convert, formatMoney, LANGS, LANG_NAMES, LANG_SHORT, LOCALES, OG_LOCALES, CURRENCIES, CURRENCY_SIGNS } from './i18n.js';

export const DEFAULT_LANG = 'uk';
export const PAGE_SIZE = 12;
export const STATIC_PAGES = ['catalog', 'product', 'articles', 'article', 'page', 'about', 'info', 'contacts', 'cart'];

const SOCIALS = [
  ['instagram', 'Instagram'],
  ['facebook', 'Facebook'],
  ['tiktok', 'TikTok'],
  ['youtube', 'YouTube'],
];

// ---------- Адреси ----------

function queryString(params = {}) {
  const parts = [];
  for (const [key, value] of Object.entries(params)) {
    if (value == null || value === '' || (key === 'page' && Number(value) <= 1) || (key === 'sort' && value === 'default')) continue;
    parts.push(`${encodeURIComponent(key)}=${encodeURIComponent(value)}`);
  }
  return parts.length ? `?${parts.join('&')}` : '';
}

/** Набір адрес для мови. У статичній версії товар і стаття відкриваються через ?slug=. */
export function buildUrls(base, isStatic, lang) {
  const root = base + (lang === DEFAULT_LANG ? '' : `${lang}/`);
  const page = (name) => `${root}${name}${isStatic ? '/' : ''}`;
  return {
    home: () => root,
    page,
    catalog: (params) => page('catalog') + queryString(params),
    product: (slug) => (isStatic ? `${root}product/?slug=${encodeURIComponent(slug)}` : `${root}product/${encodeURIComponent(slug)}`),
    articles: () => page('articles'),
    article: (slug) => (isStatic ? `${root}article/?slug=${encodeURIComponent(slug)}` : `${root}articles/${encodeURIComponent(slug)}`),
    custom: (slug) => (isStatic ? `${root}page/?slug=${encodeURIComponent(slug)}` : `${root}page/${encodeURIComponent(slug)}`),
  };
}

export function routeUrl(urls, route) {
  switch (route?.name) {
    case 'catalog': return urls.catalog(route.query || {});
    case 'product': return route.slug ? urls.product(route.slug) : urls.catalog();
    case 'articles': return urls.articles();
    case 'article': return route.slug ? urls.article(route.slug) : urls.articles();
    case 'custom': return route.slug ? urls.custom(route.slug) : urls.home();
    case 'about':
    case 'info':
    case 'contacts':
    case 'cart': return urls.page(route.name);
    default: return urls.home();
  }
}

/** Контекст рендеру: мова, валюта, адреси, переклад. */
export function createCtx({ mode = 'server', base = '/', lang = DEFAULT_LANG, db, siteUrl = '', currency = '', route = { name: 'home' }, version = '' }) {
  const settings = db.settings || {};
  const isStatic = mode === 'static';
  const safeLang = LANGS.includes(lang) ? lang : DEFAULT_LANG;
  const asset = (path) => {
    const value = String(path || '');
    if (!value) return '';
    if (/^(data:|blob:|https?:)/i.test(value)) return value;
    return base + value.replace(/^\/+/, '');
  };
  return {
    mode,
    isStatic,
    base,
    lang: safeLang,
    db,
    settings,
    siteUrl: String(siteUrl || '').replace(/\/+$/, ''),
    currency: CURRENCIES.includes(currency) ? currency : settings.currencyByLanguage?.[safeLang] || settings.baseCurrency || 'PLN',
    route,
    version,
    urls: buildUrls(base, isStatic, safeLang),
    urlsFor: (code) => buildUrls(base, isStatic, code),
    t: (key, vars) => tr(safeLang, key, vars),
    loc: (value) => pick(value, safeLang),
    asset,
  };
}

// ---------- Дрібні будівельні блоки ----------

function img(ctx, src, alt, { width, height, cls = '', lazy = true, priority = false } = {}) {
  if (!src) return '';
  const attrs = [
    `src="${esc(ctx.asset(src))}"`,
    `alt="${esc(alt || '')}"`,
    width ? `width="${width}"` : '',
    height ? `height="${height}"` : '',
    cls ? `class="${cls}"` : '',
    priority ? 'fetchpriority="high"' : lazy ? 'loading="lazy"' : '',
    'decoding="async"',
  ];
  return `<img ${attrs.filter(Boolean).join(' ')}>`;
}

function pricesJson(product, settings, field = 'price') {
  const out = {};
  for (const code of CURRENCIES) out[code] = priceIn(product, code, settings, field);
  return out;
}

/** Сума з базової валюти, яку клієнт зможе перемкнути в іншу валюту. */
export function moneySpan(ctx, baseAmount, cls = '') {
  const data = {};
  for (const code of CURRENCIES) data[code] = convert(baseAmount, code, ctx.settings);
  return `<span${cls ? ` class="${cls}"` : ''} data-prices="${esc(JSON.stringify(data))}">${esc(formatMoney(data[ctx.currency], ctx.currency, ctx.lang))}</span>`;
}

function priceBlock(ctx, product) {
  const now = pricesJson(product, ctx.settings);
  const old = pricesJson(product, ctx.settings, 'oldPrice');
  const cur = ctx.currency;
  let html = `<span class="price" data-prices="${esc(JSON.stringify(now))}">${esc(formatMoney(now[cur], cur, ctx.lang))}</span>`;
  // Стара ціна показується лише в тій валюті, де вона справді більша за поточну.
  if (CURRENCIES.some((code) => old[code] > now[code])) {
    html += ` <s class="price-old" data-prices="${esc(JSON.stringify(old))}" data-above="${esc(JSON.stringify(now))}"${old[cur] > now[cur] ? '' : ' hidden'}>${esc(formatMoney(old[cur], cur, ctx.lang))}</s>`;
  }
  return html;
}

function badgeHtml(ctx, product) {
  const badge = (product.badges || [])[0];
  if (!badge) return '';
  return `<span class="tag tag--${esc(badge)}">${esc(ctx.t(`badge.${badge}`))}</span>`;
}

function categoryOf(db, product) {
  return (db.categories || []).find((item) => item.id === product.categoryId) || null;
}

export function productCard(ctx, product, { heading = 'h3' } = {}) {
  const href = ctx.urls.product(product.slug);
  const name = esc(product.name);
  const button = product.inStock
    ? `<button type="button" class="btn btn--primary btn--small" data-add="${esc(product.id)}">${icon('bag', { size: 18 })}<span>${esc(ctx.t('product.add'))}</span></button>`
    : `<p class="stock stock--out">${esc(ctx.t('product.outOfStock'))}</p>`;
  return `<article class="product-card">
  <a class="product-card__media" href="${esc(href)}" tabindex="-1" aria-hidden="true">${img(ctx, product.image, '', { width: 600, height: 600 })}${badgeHtml(ctx, product)}</a>
  <div class="product-card__body">
    <${heading} class="product-card__title"><a href="${esc(href)}">${name}</a></${heading}>
    <p class="product-card__meta">${esc(ctx.loc(product.pack))}</p>
    <p class="product-card__short">${esc(ctx.loc(product.short))}</p>
    <div class="product-card__foot">
      <p class="product-card__price">${priceBlock(ctx, product)}</p>
      ${button}
    </div>
  </div>
</article>`;
}

function articleCard(ctx, article, heading = 'h3') {
  const href = ctx.urls.article(article.slug);
  return `<article class="article-card">
  <a class="article-card__media" href="${esc(href)}" tabindex="-1" aria-hidden="true">${img(ctx, article.cover, '', { width: 640, height: 480 })}</a>
  <div class="article-card__body">
    <p class="article-card__date"><time datetime="${esc(article.date)}">${esc(formatDate(article.date, { time: false, locale: LOCALES[ctx.lang] }))}</time></p>
    <${heading} class="article-card__title"><a href="${esc(href)}">${esc(ctx.loc(article.title))}</a></${heading}>
    <p class="article-card__text">${esc(ctx.loc(article.excerpt))}</p>
  </div>
</article>`;
}

/** Фаза місяця для кроків «Як ми працюємо»: частка освітленого диска від 0 до 1. */
function moonPhase(fraction) {
  const r = 20;
  const f = Math.min(Math.max(fraction, 0.05), 1);
  const lit = f >= 0.999
    ? `<circle cx="24" cy="24" r="${r}" class="phase__lit"/>`
    : `<path class="phase__lit" d="M24 4A${r} ${r} 0 0 1 24 44A${(r * Math.abs(1 - 2 * f)).toFixed(2)} ${r} 0 0 ${f > 0.5 ? 1 : 0} 24 4Z"/>`;
  return `<svg class="phase" viewBox="0 0 48 48" width="48" height="48" aria-hidden="true" focusable="false"><circle cx="24" cy="24" r="${r}" class="phase__disc"/>${lit}</svg>`;
}

function videoBlock(ctx, src, poster, title) {
  const url = String(src || '').trim();
  if (!url) return '';
  const yt = url.match(/(?:youtu\.be\/|youtube\.com\/(?:watch\?v=|embed\/|shorts\/))([\w-]{6,})/);
  if (yt) {
    const posterSrc = poster ? ctx.asset(poster) : `https://i.ytimg.com/vi/${yt[1]}/hqdefault.jpg`;
    return `<div class="video" data-youtube="${esc(yt[1])}">
  <img src="${esc(posterSrc)}" alt="" loading="lazy" decoding="async">
  <button type="button" class="video__play" aria-label="${esc(ctx.t('ui.playVideo'))}${title ? `: ${esc(title)}` : ''}">${icon('send', { size: 28 })}</button>
</div>`;
  }
  const safe = safeUrl(url);
  if (!safe) return '';
  return `<div class="video"><video controls preload="metadata" playsinline${poster ? ` poster="${esc(ctx.asset(poster))}"` : ''} src="${esc(ctx.asset(safe))}"></video></div>`;
}

function socialLinks(ctx, cls = 'social') {
  const social = ctx.settings.social || {};
  const items = SOCIALS.filter(([key]) => safeUrl(social[key])).map(
    ([key, label]) => `<li><a href="${esc(safeUrl(social[key]))}" target="_blank" rel="noopener noreferrer">${esc(label)}</a></li>`
  );
  return items.length ? `<ul class="${cls}">${items.join('')}</ul>` : '';
}

function contactItems(ctx) {
  const c = ctx.settings.contacts || {};
  const rows = [];
  if (c.email) rows.push(['mail', ctx.t('contact.email'), `<a href="mailto:${esc(c.email)}">${esc(c.email)}</a>`]);
  if (c.phone) rows.push(['phone', ctx.t('contact.phone'), `<a href="${esc(telHref(c.phone))}">${esc(c.phone)}</a>`]);
  if (c.telegram) rows.push(['send', ctx.t('contact.telegram'), `<a href="${esc(telegramHref(c.telegram))}" target="_blank" rel="noopener noreferrer">${esc(c.telegram)}</a>`]);
  if (c.viber) rows.push(['message', ctx.t('contact.viber'), `<a href="viber://chat?number=${esc(encodeURIComponent(String(c.viber).replace(/[^\d+]/g, '')))}">${esc(c.viber)}</a>`]);
  if (c.whatsapp) rows.push(['message', ctx.t('contact.whatsapp'), `<a href="https://wa.me/${esc(String(c.whatsapp).replace(/\D/g, ''))}" target="_blank" rel="noopener noreferrer">${esc(c.whatsapp)}</a>`]);
  return rows;
}

function contactList(ctx, { full = false } = {}) {
  const rows = contactItems(ctx);
  const c = ctx.settings.contacts || {};
  if (full) {
    if (ctx.loc(c.hours)) rows.push(['clock', ctx.t('contact.hours'), esc(ctx.loc(c.hours))]);
    if (ctx.loc(c.address)) rows.push(['map-pin', ctx.t('contact.address'), esc(ctx.loc(c.address))]);
  }
  return `<ul class="contact-list">${rows
    .map(([name, label, value]) => `<li>${icon(name, { size: 22 })}<span class="sr-only">${esc(label)}: </span><span>${value}</span></li>`)
    .join('')}</ul>`;
}

function breadcrumbs(ctx, trail) {
  const items = [{ label: ctx.t('ui.home'), href: ctx.urls.home() }, ...trail];
  return `<nav class="crumbs" aria-label="Breadcrumb"><ol>${items
    .map((item, index) =>
      index === items.length - 1
        ? `<li aria-current="page">${esc(item.label)}</li>`
        : `<li><a href="${esc(item.href)}">${esc(item.label)}</a></li>`
    )
    .join('')}</ol></nav>`;
}

function emptyState(title, text, action = '', heading = 'h2') {
  return `<div class="empty"><${heading} class="empty__title">${esc(title)}</${heading}><p>${esc(text)}</p>${action}</div>`;
}

// ---------- Каркас сторінки ----------

function switchMenu(id, label, current, itemsHtml) {
  return `<div class="menu" data-menu>
  <button type="button" class="menu__btn" aria-expanded="false" aria-controls="${id}"><span class="sr-only">${esc(label)}: </span><span>${esc(current)}</span>${icon('chevron-down', { size: 16 })}</button>
  <ul class="menu__list" id="${id}" hidden>${itemsHtml}</ul>
</div>`;
}

function langSwitch(ctx, id) {
  const items = LANGS.map((code) => {
    const href = routeUrl(ctx.urlsFor(code), ctx.route);
    const current = code === ctx.lang;
    return `<li><a href="${esc(href)}" lang="${code}" hreflang="${code}" data-set-lang="${code}"${current ? ' aria-current="true"' : ''}>${esc(LANG_NAMES[code])}</a></li>`;
  }).join('');
  return switchMenu(id, ctx.t('ui.language'), LANG_SHORT[ctx.lang], items);
}

function currencySwitch(ctx, id) {
  const items = CURRENCIES.map(
    (code) => `<li><button type="button" data-set-currency="${code}"${code === ctx.currency ? ' aria-current="true"' : ''}>${esc(CURRENCY_SIGNS[code])} <span class="menu__code">${code}</span></button></li>`
  ).join('');
  return `<div class="menu" data-menu>
  <button type="button" class="menu__btn" aria-expanded="false" aria-controls="${id}"><span class="sr-only">${esc(ctx.t('ui.currency'))}: </span><span data-currency-label>${esc(CURRENCY_SIGNS[ctx.currency])}</span>${icon('chevron-down', { size: 16 })}</button>
  <ul class="menu__list" id="${id}" hidden>${items}</ul>
</div>`;
}

/** Власні сторінки з адмінки, які можна показувати. */
function customPages(ctx) {
  return (ctx.db.pages?.custom || []).filter((item) => item && item.slug && item.published !== false && ctx.loc(item.title));
}

/** Пункти меню: place = 'nav' для шапки, 'footer' для підвалу. */
function navItems(ctx, place = 'nav') {
  const custom = customPages(ctx)
    .filter((item) => (place === 'nav' ? item.inNav : item.inNav || item.inFooter !== false))
    .map((item) => [`custom:${item.slug}`, ctx.urls.custom(item.slug), ctx.loc(item.title), []]);
  const items = [
    ['catalog', ctx.urls.catalog(), ctx.t('nav.catalog'), ['catalog', 'product']],
    ['articles', ctx.urls.articles(), ctx.t('nav.articles'), ['articles', 'article']],
    ['about', ctx.urls.page('about'), ctx.t('nav.about'), ['about']],
    ['info', ctx.urls.page('info'), ctx.t('nav.info'), ['info']],
  ];
  return [...items, ...custom, ['contacts', ctx.urls.page('contacts'), ctx.t('nav.contacts'), ['contacts']]];
}

function navLinks(ctx, place = 'nav') {
  return navItems(ctx, place)
    .map(([id, href, label, active]) => {
      const current = active.includes(ctx.route.name) || (ctx.route.name === 'custom' && id === `custom:${ctx.route.slug}`);
      return `<li><a href="${esc(href)}"${current ? ' aria-current="page"' : ''}>${esc(label)}</a></li>`;
    })
    .join('');
}

/** Логотип: завантажене зображення, інакше назва магазину текстом, інакше стандартний знак Luna. */
function brandLogo(ctx) {
  const s = ctx.settings;
  const name = String(s.siteName || 'Luna').trim() || 'Luna';
  if (s.logo) {
    const dark = s.logoDark ? `<img class="logo logo--img logo--dark" src="${esc(ctx.asset(s.logoDark))}" alt="">` : '';
    return `<img class="logo logo--img${dark ? ' logo--light' : ''}" src="${esc(ctx.asset(s.logo))}" alt="${esc(name)}">${dark}`;
  }
  if (name !== 'Luna') return `<span class="logo logo--text">${esc(name)}</span>`;
  return logo({ label: name });
}

/** Смуга оголошення над шапкою: акція, зміна графіка тощо. */
function announcement(ctx) {
  const a = ctx.settings.announcement || {};
  const text = a.enabled ? ctx.loc(a.text) : '';
  if (!text) return '';
  const href = safeUrl(a.url) || (String(a.url || '').startsWith('/') ? ctx.base + String(a.url).replace(/^\/+/, '') : '');
  return `<p class="announce">${href ? `<a href="${esc(href)}">${esc(text)}</a>` : esc(text)}</p>`;
}

export function renderHeader(ctx) {
  const name = esc(ctx.settings.siteName || 'Luna');
  return `${announcement(ctx)}<header class="site-header" data-header>
  <div class="wrap site-header__inner">
    <button type="button" class="icon-btn site-header__menu" data-open="nav" aria-label="${esc(ctx.t('ui.openMenu'))}" data-tip="${esc(ctx.t('ui.openMenu'))}">${icon('menu')}</button>
    <a class="site-header__logo" href="${esc(ctx.urls.home())}" aria-label="${name}: ${esc(ctx.t('ui.home'))}">${brandLogo(ctx)}</a>
    <nav class="site-nav" aria-label="${esc(ctx.t('nav.main'))}"><ul>${navLinks(ctx)}</ul></nav>
    <div class="site-header__tools">
      <div class="site-header__switches">${langSwitch(ctx, 'menu-lang')}${currencySwitch(ctx, 'menu-currency')}</div>
      <button type="button" class="icon-btn" data-theme-toggle aria-label="${esc(ctx.t('ui.themeDark'))}" data-tip="${esc(ctx.t('ui.themeDark'))}" data-label-dark="${esc(ctx.t('ui.themeDark'))}" data-label-light="${esc(ctx.t('ui.themeLight'))}"><span class="theme-icon theme-icon--moon">${icon('moon')}</span><span class="theme-icon theme-icon--sun">${icon('sun')}</span></button>
      <button type="button" class="icon-btn" data-open="search" aria-label="${esc(ctx.t('ui.search'))}" data-tip="${esc(ctx.t('ui.search'))}">${icon('search')}</button>
      <a class="icon-btn cart-link" href="${esc(ctx.urls.page('cart'))}" aria-label="${esc(ctx.t('ui.cart'))}" data-tip="${esc(ctx.t('ui.cart'))}"${ctx.route.name === 'cart' ? ' aria-current="page"' : ''}>${icon('bag')}<span class="cart-link__count" data-cart-count hidden>0</span></a>
    </div>
  </div>
</header>`;
}

export function renderFooter(ctx) {
  const s = ctx.settings;
  const year = new Date().getFullYear();
  const adminHref = `${ctx.base}admin/`;
  return `<footer class="site-footer">
  <div class="wrap site-footer__inner">
    <div class="site-footer__brand">
      <a class="site-footer__logo" href="${esc(ctx.urls.home())}" aria-label="${esc(s.siteName || 'Luna')}">${brandLogo(ctx)}</a>
      ${contactList(ctx)}
      ${socialLinks(ctx)}
    </div>
    <nav class="site-footer__nav" aria-label="${esc(ctx.t('footer.nav'))}"><ul>${navLinks(ctx, 'footer')}</ul></nav>
    <div class="site-footer__notes">
      <p>${esc(ctx.loc(s.disclaimer))}</p>
      <p>${esc(ctx.loc(s.brandNote))}</p>
    </div>
  </div>
  <div class="wrap site-footer__base">
    <p>© ${year} ${esc(s.siteName || 'Luna')}. ${esc(ctx.t('footer.rights'))}</p>
    <p><a href="${esc(adminHref)}" rel="nofollow">${esc(ctx.t('footer.admin'))}</a></p>
  </div>
</footer>`;
}

function renderOverlays(ctx) {
  const assistant = ctx.db.assistant || {};
  const chat = assistant.enabled
    ? `<div class="chat" data-chat>
  <button type="button" class="chat__fab" data-chat-toggle aria-expanded="false" aria-controls="chat-panel" aria-label="${esc(ctx.t('chat.open'))}">${icon('message', { size: 22 })}<span>${esc(ctx.t('chat.open'))}</span></button>
  <section class="chat__panel" id="chat-panel" role="dialog" aria-labelledby="chat-title" hidden>
    <header class="chat__head">
      <h2 id="chat-title">${esc(ctx.t('chat.title'))}</h2>
      <button type="button" class="icon-btn" data-chat-close aria-label="${esc(ctx.t('ui.close'))}" data-tip="${esc(ctx.t('ui.close'))}">${icon('x')}</button>
    </header>
    <div class="chat__log" data-chat-log role="log" aria-live="polite"></div>
    <div class="chat__suggest" data-chat-suggest></div>
    <form class="chat__form" data-chat-form novalidate>
      <label for="chat-input">${esc(ctx.t('chat.inputLabel'))}</label>
      <div class="chat__row">
        <textarea id="chat-input" name="message" rows="2" maxlength="1000" placeholder="${esc(ctx.t('chat.placeholder'))}"></textarea>
        <button type="submit" class="icon-btn icon-btn--accent" aria-label="${esc(ctx.t('chat.send'))}" data-tip="${esc(ctx.t('chat.send'))}">${icon('send')}</button>
      </div>
    </form>
    <p class="chat__note">${esc(ctx.t('chat.disclaimer'))}</p>
  </section>
</div>`
    : '';
  return `<dialog class="sheet" data-dialog="nav" aria-label="${esc(ctx.t('nav.main'))}">
  <div class="sheet__head">
    <a class="sheet__logo" href="${esc(ctx.urls.home())}" aria-label="${esc(ctx.settings.siteName || 'Luna')}">${logo({ label: ctx.settings.siteName || 'Luna' })}</a>
    <button type="button" class="icon-btn" data-close aria-label="${esc(ctx.t('ui.closeMenu'))}" data-tip="${esc(ctx.t('ui.closeMenu'))}">${icon('x')}</button>
  </div>
  <nav aria-label="${esc(ctx.t('nav.main'))}"><ul class="sheet__nav">${navLinks(ctx)}</ul></nav>
  <div class="sheet__switches">${langSwitch(ctx, 'sheet-lang')}${currencySwitch(ctx, 'sheet-currency')}</div>
  ${contactList(ctx)}
</dialog>
<dialog class="search" data-dialog="search" aria-labelledby="search-title">
  <form class="search__form" action="${esc(ctx.urls.catalog())}" method="get" role="search">
    <div class="search__head">
      <label id="search-title" for="search-input">${esc(ctx.t('ui.searchLabel'))}</label>
      <button type="button" class="icon-btn" data-close aria-label="${esc(ctx.t('ui.close'))}" data-tip="${esc(ctx.t('ui.close'))}">${icon('x')}</button>
    </div>
    <div class="search__field">${icon('search', { size: 22 })}<input id="search-input" name="q" type="search" autocomplete="off" enterkeyhint="search" aria-describedby="search-hint"></div>
    <p class="search__hint" id="search-hint">${esc(ctx.t('ui.searchHint'))}</p>
  </form>
  <div class="search__results" data-search-results aria-live="polite"></div>
</dialog>
${chat}
<div class="toasts" data-toasts aria-live="polite" aria-atomic="false"></div>
<div class="tip" role="tooltip" data-tip-el hidden></div>`;
}

// ---------- Сторінки ----------

function renderHome(ctx) {
  const { db } = ctx;
  const home = db.home || {};
  const hero = home.hero || {};
  const featured = (db.products || []).filter((item) => item.featured).slice(0, 4);
  const picks = featured.length ? featured : (db.products || []).slice(0, 4);
  const trust = (home.trust || [])
    .map((item) => `<li>${icon(item.icon, { size: 26 })}<span>${esc(ctx.loc(item.label))}</span></li>`)
    .join('');
  const needs = (db.categories || [])
    .map(
      (cat) => `<li><a class="need-card" href="${esc(ctx.urls.catalog({ cat: cat.slug }))}">
      <span class="need-card__media">${img(ctx, cat.image, '', { width: 640, height: 480 })}</span>
      <span class="need-card__body"><span class="need-card__title">${esc(ctx.loc(cat.name))}</span><span class="need-card__text">${esc(ctx.loc(cat.description))}</span></span>
      <span class="need-card__go" aria-hidden="true">${icon('arrow-right', { size: 20 })}</span>
    </a></li>`
    )
    .join('');
  const steps = home.steps || {};
  const stepItems = (steps.items || [])
    .map(
      (item, index, all) => `<li class="step">${moonPhase((index + 1) / all.length)}<h3 class="step__title">${esc(ctx.loc(item.title))}</h3><p>${esc(ctx.loc(item.text))}</p></li>`
    )
    .join('');
  const video = home.video || {};
  const videoHtml = videoBlock(ctx, video.src, video.poster, ctx.loc(video.title));
  const articles = (db.articles || []).filter((item) => item.published !== false).slice(0, 3);
  const about = home.about || {};
  const benefits = (home.benefits || [])
    .map((item) => `<li>${icon(item.icon, { size: 30 })}<span>${esc(ctx.loc(item.label))}</span></li>`)
    .join('');
  // Перемикачі блоків з адмінки: блок показується, доки його явно не вимкнули.
  const show = (key) => home.show?.[key] !== false;
  const chatButton = db.assistant?.enabled && ctx.loc(hero.cta2)
    ? `<button type="button" class="btn btn--ghost" data-chat-open>${icon('message', { size: 20 })}<span>${esc(ctx.loc(hero.cta2))}</span></button>`
    : '';

  return `<section class="hero">
  <div class="wrap hero__inner">
    <div class="hero__copy">
      <p class="hero__eyebrow">${esc(ctx.loc(hero.eyebrow))}</p>
      <h1 class="hero__title">${esc(ctx.loc(hero.title))}</h1>
      <p class="hero__text">${esc(ctx.loc(hero.text))}</p>
      <div class="hero__actions">
        <a class="btn btn--primary" href="${esc(ctx.urls.catalog())}"><span>${esc(ctx.loc(hero.cta))}</span>${icon('arrow-right', { size: 20 })}</a>
        ${chatButton}
      </div>
    </div>
    <div class="hero__visual">
      <svg class="hero__orbit" viewBox="0 0 600 600" aria-hidden="true" focusable="false"><ellipse cx="300" cy="300" rx="292" ry="118" transform="rotate(-24 300 300)"/><path class="hero__star" d="M531 142l5 17 17 5-17 5-5 17-5-17-17-5 17-5z"/></svg>
      <div class="moon">${img(ctx, hero.image, ctx.loc(hero.imageAlt), { width: 900, height: 900, lazy: false, priority: true })}</div>
    </div>
  </div>
  ${trust && show('trust') ? `<div class="wrap"><ul class="trust">${trust}</ul></div>` : ''}
</section>
${needs && show('needs') ? `<section class="section" aria-labelledby="needs-title"><div class="wrap">
  <h2 class="section__title" id="needs-title">${esc(ctx.loc(home.needsTitle))}</h2>
  <ul class="needs">${needs}</ul>
</div></section>` : ''}
${picks.length && show('featured') ? `<section class="section section--tint" aria-labelledby="featured-title"><div class="wrap">
  <div class="section__head">
    <h2 class="section__title" id="featured-title">${esc(ctx.loc(home.featuredTitle))}</h2>
    <a class="link-arrow" href="${esc(ctx.urls.catalog())}"><span>${esc(ctx.t('ui.allProducts'))}</span>${icon('arrow-right', { size: 18 })}</a>
  </div>
  <div class="product-grid">${picks.map((item) => productCard(ctx, item)).join('')}</div>
</div></section>` : ''}
${stepItems && show('steps') ? `<section class="section section--night" aria-labelledby="steps-title"><div class="wrap">
  <h2 class="section__title" id="steps-title">${esc(ctx.loc(steps.title))}</h2>
  <ol class="steps">${stepItems}</ol>
  ${videoHtml ? `<div class="home-video"><div class="home-video__copy"><h3>${esc(ctx.loc(video.title))}</h3>${ctx.loc(video.text) ? `<p>${esc(ctx.loc(video.text))}</p>` : ''}</div>${videoHtml}</div>` : ''}
</div></section>` : ''}
${articles.length && show('articles') ? `<section class="section section--tint" aria-labelledby="articles-title"><div class="wrap">
  <div class="section__head">
    <h2 class="section__title" id="articles-title">${esc(ctx.loc(home.articlesTitle))}</h2>
    <a class="link-arrow" href="${esc(ctx.urls.articles())}"><span>${esc(ctx.t('ui.allArticles'))}</span>${icon('arrow-right', { size: 18 })}</a>
  </div>
  <div class="article-grid">${articles.map((item) => articleCard(ctx, item)).join('')}</div>
</div></section>` : ''}
${show('about') ? `<section class="section" aria-labelledby="about-title"><div class="wrap band">
  <div class="band__about">
    <h2 class="section__title" id="about-title">${esc(ctx.loc(about.title))}</h2>
    <p>${esc(ctx.loc(about.text))}</p>
    <a class="btn btn--outline" href="${esc(ctx.urls.page('about'))}">${esc(ctx.loc(about.cta))}</a>
  </div>
  ${benefits ? `<ul class="benefits">${benefits}</ul>` : ''}
  <div class="band__contacts">
    <h2 class="band__title">${esc(ctx.loc(home.contactsTitle))}</h2>
    ${contactList(ctx)}
    ${socialLinks(ctx)}
  </div>
</div></section>` : ''}`;
}

/** Фільтрація, пошук і сортування каталогу. */
export function queryCatalog(db, query = {}, ctx) {
  const categories = db.categories || [];
  const category = query.cat ? categories.find((item) => item.slug === query.cat) : null;
  const needle = normalize(query.q);
  let items = (db.products || []).slice();
  if (category) items = items.filter((item) => item.categoryId === category.id);
  if (needle) {
    items = items.filter((item) => {
      const cat = categories.find((entry) => entry.id === item.categoryId);
      const hay = normalize([item.name, pick(item.short, ctx.lang), pick(item.pack, ctx.lang), pick(item.composition, ctx.lang), cat ? pick(cat.name, ctx.lang) : '', item.sku].join(' '));
      return needle.split(' ').every((word) => hay.includes(word));
    });
  }
  const sort = ['priceAsc', 'priceDesc', 'name'].includes(query.sort) ? query.sort : 'default';
  const price = (item) => priceIn(item, ctx.settings.baseCurrency || 'PLN', ctx.settings);
  if (sort === 'priceAsc') items.sort((a, b) => price(a) - price(b));
  if (sort === 'priceDesc') items.sort((a, b) => price(b) - price(a));
  if (sort === 'name') items.sort((a, b) => String(a.name).localeCompare(String(b.name), LOCALES[ctx.lang]));
  const pages = Math.max(1, Math.ceil(items.length / PAGE_SIZE));
  const page = Math.min(Math.max(1, Number.parseInt(query.page, 10) || 1), pages);
  return { category, q: String(query.q || '').trim(), sort, total: items.length, pages, page, items: items.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE) };
}

function renderCatalog(ctx) {
  const { db } = ctx;
  const result = queryCatalog(db, ctx.route.query || {}, ctx);
  const { category, q, sort } = result;
  const baseQuery = { cat: category?.slug, q, sort };
  const tabs = [
    `<li><a href="${esc(ctx.urls.catalog({ q, sort }))}"${category ? '' : ' aria-current="true"'}>${esc(ctx.t('catalog.all'))}</a></li>`,
    ...(db.categories || []).map(
      (cat) => `<li><a href="${esc(ctx.urls.catalog({ cat: cat.slug, q, sort }))}"${category?.id === cat.id ? ' aria-current="true"' : ''}>${esc(ctx.loc(cat.name))}</a></li>`
    ),
  ].join('');
  const sortOptions = ['default', 'priceAsc', 'priceDesc', 'name']
    .map((value) => `<option value="${value}"${value === sort ? ' selected' : ''}>${esc(ctx.t(`catalog.sort.${value}`))}</option>`)
    .join('');
  const hasFilters = Boolean(category || q);
  const reset = `<a class="btn btn--outline" href="${esc(ctx.urls.catalog())}">${esc(ctx.t('catalog.reset'))}</a>`;
  let body;
  if (!(db.products || []).length) {
    body = emptyState(ctx.t('catalog.noneTitle'), ctx.t('catalog.noneText'));
  } else if (!result.total) {
    body = emptyState(ctx.t('catalog.emptyTitle'), ctx.t('catalog.emptyText'), reset);
  } else {
    body = `<div class="product-grid">${result.items.map((item) => productCard(ctx, item, { heading: 'h2' })).join('')}</div>`;
  }
  const pageLink = (target, label, iconName, before) => {
    const enabled = target >= 1 && target <= result.pages && target !== result.page;
    const inner = before ? `${icon(iconName, { size: 18 })}<span>${esc(label)}</span>` : `<span>${esc(label)}</span>${icon(iconName, { size: 18 })}`;
    return enabled
      ? `<a class="btn btn--outline btn--small" href="${esc(ctx.urls.catalog({ ...baseQuery, page: target }))}">${inner}</a>`
      : `<span class="btn btn--outline btn--small" aria-disabled="true">${inner}</span>`;
  };
  return `<div class="wrap">
  ${breadcrumbs(ctx, [{ label: ctx.t('catalog.title'), href: ctx.urls.catalog() }, ...(category ? [{ label: ctx.loc(category.name) }] : [])].slice(0, category ? 2 : 1))}
  <header class="page-head">
    <h1 class="page-title">${esc(category ? ctx.loc(category.name) : ctx.t('catalog.title'))}</h1>
    <p class="page-lead">${esc(category ? ctx.loc(category.description) : ctx.t('catalog.lead'))}</p>
  </header>
  <div class="catalog-bar">
    <nav aria-label="${esc(ctx.t('catalog.categories'))}"><ul class="tabs">${tabs}</ul></nav>
    <form class="catalog-tools" action="${esc(ctx.urls.catalog())}" method="get" data-catalog-form>
      ${category ? `<input type="hidden" name="cat" value="${esc(category.slug)}">` : ''}
      <div class="field field--inline">
        <label for="catalog-q">${esc(ctx.t('ui.search'))}</label>
        <div class="input-icon">${icon('search', { size: 20 })}<input id="catalog-q" name="q" type="search" value="${esc(q)}" autocomplete="off" enterkeyhint="search"></div>
      </div>
      <div class="field field--inline">
        <label for="catalog-sort">${esc(ctx.t('catalog.sort'))}</label>
        <select id="catalog-sort" name="sort">${sortOptions}</select>
      </div>
      <button type="submit" class="btn btn--outline btn--small catalog-tools__go">${esc(ctx.t('ui.search'))}</button>
    </form>
  </div>
  <p class="catalog-count" aria-live="polite">${esc(ctx.t('catalog.count', { n: result.total }))}${q ? ` · ${esc(ctx.t('catalog.query', { q }))}` : ''}${hasFilters && result.total ? ` <a href="${esc(ctx.urls.catalog())}">${esc(ctx.t('catalog.reset'))}</a>` : ''}</p>
  ${body}
  <nav class="pager" aria-label="${esc(ctx.t('page.nav'))}">
    ${pageLink(result.page - 1, ctx.t('page.prev'), 'arrow-left', true)}
    <span class="pager__status">${esc(ctx.t('page.of', { page: result.page, pages: result.pages }))}</span>
    ${pageLink(result.page + 1, ctx.t('page.next'), 'arrow-right', false)}
  </nav>
</div>`;
}

function renderProduct(ctx, product) {
  const { db } = ctx;
  const category = categoryOf(db, product);
  const related = (db.products || []).filter((item) => item.categoryId === product.categoryId && item.id !== product.id).slice(0, 4);
  const section = (key, html) => (html ? `<section class="spec"><h2 class="spec__title">${esc(ctx.t(key))}</h2><div class="prose">${html}</div></section>` : '');
  const note = category ? ctx.loc(category.note) : '';
  const gallery = [product.image, ...(Array.isArray(product.images) ? product.images.map((item) => (typeof item === 'string' ? item : item?.src)) : [])].filter(Boolean);
  const free = Number(ctx.settings.freeDeliveryFrom) || 0;
  const freeNote = free
    ? `<p class="buy__note">${icon('truck', { size: 20 })}<span>${ctx.t('product.freeFrom', { amount: '%%' }).split('%%').map(esc).join(moneySpan(ctx, free))}</span></p>`
    : '';
  const buy = product.inStock
    ? `<div class="buy__row">
        <div class="buy__qty">
          <label for="qty-input">${esc(ctx.t('product.qty'))}</label>
          <div class="qty" data-qty>
            <button type="button" class="icon-btn" data-qty-step="-1" aria-label="${esc(ctx.t('product.qtyMinus'))}" data-tip="${esc(ctx.t('product.qtyMinus'))}">${icon('minus', { size: 18 })}</button>
            <input id="qty-input" type="number" inputmode="numeric" min="1" max="99" value="1" data-qty-input>
            <button type="button" class="icon-btn" data-qty-step="1" aria-label="${esc(ctx.t('product.qtyPlus'))}" data-tip="${esc(ctx.t('product.qtyPlus'))}">${icon('plus', { size: 18 })}</button>
          </div>
        </div>
        <button type="button" class="btn btn--primary" data-add="${esc(product.id)}" data-add-qty>${icon('bag', { size: 20 })}<span>${esc(ctx.t('product.add'))}</span></button>
      </div>`
    : '';
  const chat = db.assistant?.enabled
    ? `<button type="button" class="btn btn--ghost" data-chat-open data-chat-topic="${esc(product.name)}">${icon('message', { size: 20 })}<span>${esc(ctx.t('product.ask'))}</span></button>`
    : '';
  return `<div class="wrap">
  ${breadcrumbs(ctx, [
    { label: ctx.t('catalog.title'), href: ctx.urls.catalog() },
    ...(category ? [{ label: ctx.loc(category.name), href: ctx.urls.catalog({ cat: category.slug }) }] : []),
    { label: product.name },
  ])}
  <article class="product">
    <div class="product__media">
      <div class="product__image" data-gallery-main>${img(ctx, product.image, product.name, { width: 1000, height: 1000, lazy: false, priority: true })}${badgeHtml(ctx, product)}</div>
      ${gallery.length > 1 ? `<ul class="product__thumbs" aria-label="${esc(ctx.t('product.photos'))}">${gallery.map((src, index) => `<li><button type="button" data-gallery-thumb="${esc(ctx.asset(src))}" aria-label="${esc(ctx.t('product.photo', { n: index + 1 }))}" aria-pressed="${index === 0}">${img(ctx, src, '', { width: 160, height: 160 })}</button></li>`).join('')}</ul>` : ''}
      ${ctx.loc(ctx.settings.photoNote) ? `<p class="product__photo-note">${esc(ctx.loc(ctx.settings.photoNote))}</p>` : ''}
    </div>
    <div class="product__summary">
      <h1 class="page-title">${esc(product.name)}</h1>
      <p class="product__pack">${esc(ctx.loc(product.pack))}</p>
      <p class="product__short">${esc(ctx.loc(product.short))}</p>
      <div class="buy">
        <p class="buy__price">${priceBlock(ctx, product)}</p>
        <p class="stock ${product.inStock ? 'stock--in' : 'stock--out'}">${icon(product.inStock ? 'check-circle' : 'alert-circle', { size: 20 })}<span>${esc(ctx.t(product.inStock ? 'product.inStock' : 'product.outOfStock'))}</span></p>
        ${buy}
        ${chat}
        ${freeNote}
      </div>
      ${note ? `<p class="product__note">${esc(note)}</p>` : ''}
    </div>
    <div class="product__details">
      ${section('product.description', richText(ctx.loc(product.description)))}
      ${videoBlock(ctx, product.video, '', product.name)}
      ${section('product.composition', richText(ctx.loc(product.composition)))}
      ${section('product.usage', richText(ctx.loc(product.usage)))}
      ${section('product.warnings', richText(ctx.loc(product.warnings)))}
      ${product.sku ? `<p class="product__sku">${esc(ctx.t('product.sku'))}: ${esc(product.sku)}</p>` : ''}
    </div>
  </article>
  ${related.length ? `<section class="section section--flush" aria-labelledby="related-title">
    <h2 class="section__title" id="related-title">${esc(ctx.t('product.related'))}</h2>
    <div class="product-grid">${related.map((item) => productCard(ctx, item)).join('')}</div>
  </section>` : ''}
</div>`;
}

function renderArticles(ctx) {
  const articles = (ctx.db.articles || []).filter((item) => item.published !== false);
  return `<div class="wrap">
  ${breadcrumbs(ctx, [{ label: ctx.t('articles.title') }])}
  <header class="page-head">
    <h1 class="page-title">${esc(ctx.t('articles.title'))}</h1>
    <p class="page-lead">${esc(ctx.t('articles.lead'))}</p>
  </header>
  ${articles.length
    ? `<div class="article-grid">${articles.map((item) => articleCard(ctx, item, 'h2')).join('')}</div>`
    : emptyState(ctx.t('articles.emptyTitle'), ctx.t('articles.emptyText'), `<a class="btn btn--primary" href="${esc(ctx.urls.catalog())}">${esc(ctx.t('ui.openCatalog'))}</a>`)}
</div>`;
}

function renderArticle(ctx, article) {
  const date = formatDate(article.date, { time: false, locale: LOCALES[ctx.lang] });
  return `<div class="wrap">
  ${breadcrumbs(ctx, [{ label: ctx.t('articles.title'), href: ctx.urls.articles() }, { label: ctx.loc(article.title) }])}
  <article class="article">
    <header class="article__head">
      <h1 class="page-title">${esc(ctx.loc(article.title))}</h1>
      <p class="article__date"><time datetime="${esc(article.date)}">${esc(ctx.t('article.published', { date }))}</time></p>
    </header>
    ${article.cover ? `<div class="article__cover">${img(ctx, article.cover, '', { width: 1200, height: 675, lazy: false, priority: true })}</div>` : ''}
    <div class="prose article__body">${richText(ctx.loc(article.body))}</div>
    ${videoBlock(ctx, article.video, '', ctx.loc(article.title))}
    <p class="article__note">${esc(ctx.loc(ctx.settings.disclaimer))}</p>
    <p><a class="link-arrow link-arrow--back" href="${esc(ctx.urls.articles())}">${icon('arrow-left', { size: 18 })}<span>${esc(ctx.t('ui.allArticles'))}</span></a></p>
  </article>
</div>`;
}

function renderAbout(ctx) {
  const about = ctx.db.pages?.about || {};
  const blocks = (about.blocks || [])
    .map((block) => `<section class="about-block"><h2>${esc(ctx.loc(block.title))}</h2><div class="prose">${richText(ctx.loc(block.text))}</div></section>`)
    .join('');
  const expert = about.expert || {};
  const expertHtml = String(expert.name || '').trim()
    ? `<section class="expert" aria-labelledby="expert-name">
    ${expert.photo ? `<div class="expert__photo">${img(ctx, expert.photo, expert.name, { width: 400, height: 400 })}</div>` : ''}
    <div class="expert__body"><h2 id="expert-name">${esc(expert.name)}</h2>${ctx.loc(expert.role) ? `<p class="expert__role">${esc(ctx.loc(expert.role))}</p>` : ''}<div class="prose">${richText(ctx.loc(expert.bio))}</div></div>
  </section>`
    : '';
  const social = socialLinks(ctx, 'social social--large');
  return `<div class="wrap">
  ${breadcrumbs(ctx, [{ label: ctx.loc(about.title) }])}
  <header class="about-hero">
    <div class="about-hero__copy"><h1 class="page-title">${esc(ctx.loc(about.title))}</h1><p class="page-lead">${esc(ctx.loc(about.lead))}</p></div>
    ${about.image ? `<div class="about-hero__image">${img(ctx, about.image, ctx.loc(about.imageAlt), { width: 1600, height: 1200, lazy: false, priority: true })}</div>` : ''}
  </header>
  <div class="about-blocks">${blocks}</div>
  ${expertHtml}
  ${social ? `<section class="about-social" aria-labelledby="social-title"><h2 id="social-title">${esc(ctx.loc(about.socialTitle) || ctx.t('contact.social'))}</h2>${social}</section>` : ''}
  <section class="cta-band"><h2>${esc(ctx.loc(about.ctaTitle))}</h2><a class="btn btn--primary" href="${esc(ctx.urls.catalog())}"><span>${esc(ctx.loc(about.ctaButton))}</span>${icon('arrow-right', { size: 20 })}</a></section>
</div>`;
}

function renderInfo(ctx) {
  const info = ctx.db.pages?.info || {};
  const sections = info.sections || [];
  const faq = info.faq || [];
  const nav = [
    ...sections.map((item) => `<li><a href="#${esc(item.id)}">${esc(ctx.loc(item.title))}</a></li>`),
    ...(faq.length ? [`<li><a href="#faq">${esc(ctx.loc(info.faqTitle))}</a></li>`] : []),
  ].join('');
  return `<div class="wrap">
  ${breadcrumbs(ctx, [{ label: ctx.loc(info.title) }])}
  <header class="page-head"><h1 class="page-title">${esc(ctx.loc(info.title))}</h1><p class="page-lead">${esc(ctx.loc(info.lead))}</p></header>
  <div class="info">
    <nav class="info__nav" aria-label="${esc(ctx.loc(info.title))}"><ul>${nav}</ul></nav>
    <div class="info__body">
      ${sections.map((item) => `<section class="info__section" id="${esc(item.id)}"><h2>${esc(ctx.loc(item.title))}</h2><div class="prose">${richText(ctx.loc(item.body))}</div></section>`).join('')}
      ${faq.length ? `<section class="info__section" id="faq"><h2>${esc(ctx.loc(info.faqTitle))}</h2><div class="faq">${faq
        .map((item) => `<details class="faq__item"><summary>${esc(ctx.loc(item.q))}${icon('chevron-down', { size: 20 })}</summary><div class="prose">${richText(ctx.loc(item.a))}</div></details>`)
        .join('')}</div></section>` : ''}
    </div>
  </div>
</div>`;
}

function fieldHtml({ id, name, label, type = 'text', autocomplete = '', hint = '', optional = '', rows = 0, inputmode = '', placeholder = '', value = '' }) {
  const describe = `${hint ? `${id}-hint ` : ''}${id}-error`;
  const common = `id="${id}" name="${name}" aria-describedby="${describe.trim()}"${autocomplete ? ` autocomplete="${autocomplete}"` : ''}${placeholder ? ` placeholder="${esc(placeholder)}"` : ''}`;
  const control = rows
    ? `<textarea ${common} rows="${rows}">${esc(value)}</textarea>`
    : `<input ${common} type="${type}"${inputmode ? ` inputmode="${inputmode}"` : ''} value="${esc(value)}">`;
  return `<div class="field" data-field="${name}">
    <label for="${id}">${esc(label)}${optional ? ` <span class="field__optional">(${esc(optional)})</span>` : ''}</label>
    ${control}
    ${hint ? `<p class="field__hint" id="${id}-hint">${esc(hint)}</p>` : ''}
    <p class="field__error" id="${id}-error" role="alert" hidden></p>
  </div>`;
}

function renderContacts(ctx) {
  const page = ctx.db.pages?.contacts || {};
  const social = socialLinks(ctx, 'social social--large');
  return `<div class="wrap">
  ${breadcrumbs(ctx, [{ label: ctx.loc(page.title) }])}
  <header class="page-head"><h1 class="page-title">${esc(ctx.loc(page.title))}</h1><p class="page-lead">${esc(ctx.loc(page.lead))}</p></header>
  <div class="contacts">
    <div class="contacts__info">
      ${contactList(ctx, { full: true })}
      ${social ? `<h2 class="contacts__subtitle">${esc(ctx.t('contact.social'))}</h2>${social}` : ''}
    </div>
    <form class="form contacts__form" data-contact-form novalidate>
      <h2 class="form__title">${esc(ctx.loc(page.formTitle))}</h2>
      ${fieldHtml({ id: 'c-name', name: 'name', label: ctx.t('contact.name'), autocomplete: 'name' })}
      ${fieldHtml({ id: 'c-contact', name: 'contact', label: ctx.t('contact.contact'), hint: ctx.t('contact.contactHint') })}
      ${fieldHtml({ id: 'c-message', name: 'message', label: ctx.t('contact.message'), rows: 5 })}
      <div class="hp" aria-hidden="true"><label for="c-site">Website</label><input id="c-site" name="website" type="text" tabindex="-1" autocomplete="off"></div>
      <p class="form__consent">${esc(ctx.t('checkout.consent'))} <a href="${esc(ctx.urls.page('info'))}#privacy">${esc(ctx.t('checkout.consentLink'))}</a></p>
      <div class="form__actions"><button type="submit" class="btn btn--primary" data-submit><span>${esc(ctx.t('contact.submit'))}</span></button></div>
      <div class="form__status" data-form-status aria-live="polite"></div>
    </form>
  </div>
</div>`;
}

/** Кошик малюється в браузері: вміст зберігається в localStorage відвідувача. */
export function renderCartView(ctx, lines, draft = {}) {
  if (!lines.length) {
    return emptyState(ctx.t('cart.emptyTitle'), ctx.t('cart.emptyText'), `<a class="btn btn--primary" href="${esc(ctx.urls.catalog())}"><span>${esc(ctx.t('ui.openCatalog'))}</span>${icon('arrow-right', { size: 20 })}</a>`);
  }
  const cur = ctx.currency;
  const money = (value) => esc(formatMoney(value, cur, ctx.lang));
  const subtotal = lines.reduce((sum, line) => sum + priceIn(line.product, cur, ctx.settings) * line.qty, 0);
  const freeFrom = convert(Number(ctx.settings.freeDeliveryFrom) || 0, cur, ctx.settings);
  const isFree = freeFrom > 0 && subtotal >= freeFrom;
  const rows = lines
    .map((line) => {
      const { product, qty } = line;
      const unit = priceIn(product, cur, ctx.settings);
      const href = ctx.urls.product(product.slug);
      return `<li class="cart-line" data-line="${esc(product.id)}">
      <a class="cart-line__media" href="${esc(href)}" tabindex="-1" aria-hidden="true">${img(ctx, product.image, '', { width: 160, height: 160 })}</a>
      <div class="cart-line__info"><a class="cart-line__name" href="${esc(href)}">${esc(product.name)}</a><span class="cart-line__meta">${esc(ctx.loc(product.pack))} · ${money(unit)}</span></div>
      <div class="qty qty--small">
        <button type="button" class="icon-btn" data-line-step="-1" aria-label="${esc(ctx.t('product.qtyMinus'))}" data-tip="${esc(ctx.t('product.qtyMinus'))}">${icon('minus', { size: 18 })}</button>
        <span class="qty__value" aria-label="${esc(ctx.t('product.qty'))}">${qty}</span>
        <button type="button" class="icon-btn" data-line-step="1" aria-label="${esc(ctx.t('product.qtyPlus'))}" data-tip="${esc(ctx.t('product.qtyPlus'))}">${icon('plus', { size: 18 })}</button>
      </div>
      <p class="cart-line__sum">${money(unit * qty)}</p>
      <button type="button" class="icon-btn" data-line-remove aria-label="${esc(ctx.t('cart.remove'))}: ${esc(product.name)}" data-tip="${esc(ctx.t('cart.remove'))}">${icon('trash', { size: 20 })}</button>
    </li>`;
    })
    .join('');
  const country = draft.country || (ctx.lang === 'uk' ? 'ua' : 'pl');
  const payment = draft.payment || 'cod';
  const option = (name, value, label, current) =>
    `<label class="choice"><input type="radio" name="${name}" value="${value}"${current === value ? ' checked' : ''}><span>${esc(label)}</span></label>`;
  return `<div class="cart">
  <section class="cart__items" aria-label="${esc(ctx.t('cart.items'))}">
    <ul class="cart-lines">${rows}</ul>
    <dl class="totals">
      <div><dt>${esc(ctx.t('cart.subtotal'))}</dt><dd>${money(subtotal)}</dd></div>
      <div><dt>${esc(ctx.t('cart.delivery'))}</dt><dd>${esc(ctx.t(isFree ? 'cart.deliveryFree' : 'cart.deliveryPaid'))}</dd></div>
      <div class="totals__total"><dt>${esc(ctx.t('cart.total'))}</dt><dd>${money(subtotal)}</dd></div>
    </dl>
    ${freeFrom > 0 && !isFree ? `<p class="cart__hint">${icon('truck', { size: 20 })}<span>${esc(ctx.t('cart.toFree', { amount: formatMoney(freeFrom - subtotal, cur, ctx.lang) }))}</span></p>` : ''}
  </section>
  <form class="form cart__form" data-checkout-form novalidate>
    <h2 class="form__title">${esc(ctx.t('checkout.title'))}</h2>
    <p class="form__lead">${esc(ctx.t('checkout.lead'))}</p>
    ${fieldHtml({ id: 'o-name', name: 'name', label: ctx.t('checkout.name'), autocomplete: 'name', value: draft.name })}
    ${fieldHtml({ id: 'o-phone', name: 'phone', label: ctx.t('checkout.phone'), type: 'tel', autocomplete: 'tel', inputmode: 'tel', placeholder: '+48 600 100 200', value: draft.phone })}
    ${fieldHtml({ id: 'o-email', name: 'email', label: ctx.t('checkout.email'), type: 'email', autocomplete: 'email', optional: ctx.t('checkout.optional'), placeholder: 'name@example.com', value: draft.email })}
    <fieldset class="field"><legend>${esc(ctx.t('checkout.country'))}</legend><div class="choices">
      ${option('country', 'pl', ctx.t('checkout.country.pl'), country)}${option('country', 'ua', ctx.t('checkout.country.ua'), country)}${option('country', 'other', ctx.t('checkout.country.other'), country)}
    </div></fieldset>
    ${fieldHtml({ id: 'o-city', name: 'city', label: ctx.t('checkout.city'), autocomplete: 'address-level2', value: draft.city })}
    ${fieldHtml({ id: 'o-address', name: 'address', label: ctx.t('checkout.address'), autocomplete: 'street-address', hint: ctx.t('checkout.addressHint'), value: draft.address })}
    <fieldset class="field"><legend>${esc(ctx.t('checkout.payment'))}</legend><div class="choices">
      ${option('payment', 'cod', ctx.t('checkout.payment.cod'), payment)}${option('payment', 'transfer', ctx.t('checkout.payment.transfer'), payment)}
    </div></fieldset>
    ${fieldHtml({ id: 'o-comment', name: 'comment', label: ctx.t('checkout.comment'), optional: ctx.t('checkout.optional'), rows: 3, value: draft.comment })}
    <div class="hp" aria-hidden="true"><label for="o-site">Website</label><input id="o-site" name="website" type="text" tabindex="-1" autocomplete="off"></div>
    <p class="form__consent">${esc(ctx.t('checkout.consent'))} <a href="${esc(ctx.urls.page('info'))}#privacy">${esc(ctx.t('checkout.consentLink'))}</a></p>
    <div class="form__actions"><button type="submit" class="btn btn--primary" data-submit><span>${esc(ctx.t('checkout.submit'))}</span></button></div>
    <div class="form__status" data-form-status aria-live="polite"></div>
  </form>
</div>`;
}

export function renderOrderSuccess(ctx, number) {
  return `<div class="empty empty--success">${icon('check-circle', { size: 40 })}<h2 class="empty__title">${esc(ctx.t('checkout.successTitle', { number }))}</h2><p>${esc(ctx.t('checkout.successText'))}</p><a class="btn btn--primary" href="${esc(ctx.urls.catalog())}">${esc(ctx.t('checkout.successBack'))}</a></div>`;
}

function renderCart(ctx) {
  return `<div class="wrap">
  ${breadcrumbs(ctx, [{ label: ctx.t('cart.title') }])}
  <header class="page-head"><h1 class="page-title">${esc(ctx.t('cart.title'))}</h1></header>
  <div data-cart-root><div class="skeleton skeleton--cart" aria-hidden="true"></div><noscript>${emptyState(ctx.t('cart.emptyTitle'), ctx.t('cart.emptyText'))}</noscript></div>
</div>`;
}

function renderCustom(ctx, item) {
  const video = videoBlock(ctx, item.video, item.image, ctx.loc(item.title));
  return `<div class="wrap">
  ${breadcrumbs(ctx, [{ label: ctx.loc(item.title) }])}
  <article class="article">
    <header class="page-head"><h1 class="page-title">${esc(ctx.loc(item.title))}</h1>${ctx.loc(item.lead) ? `<p class="page-lead">${esc(ctx.loc(item.lead))}</p>` : ''}</header>
    ${item.image && !video ? `<div class="article__cover">${img(ctx, item.image, '', { width: 1280, height: 720, lazy: false, priority: true })}</div>` : ''}
    ${video ? `<div class="article__video">${video}</div>` : ''}
    <div class="prose article__body">${richText(ctx.loc(item.body))}</div>
  </article>
</div>`;
}

function renderNotFound(ctx) {
  return `<div class="wrap">${emptyState(ctx.t('notfound.title'), ctx.t('notfound.text'), `<a class="btn btn--primary" href="${esc(ctx.urls.catalog())}">${esc(ctx.t('ui.openCatalog'))}</a>`, 'h1')}</div>`;
}

function loadingMain(ctx) {
  return `<div class="wrap"><div class="skeleton skeleton--page" aria-hidden="true"></div><p class="sr-only">${esc(ctx.t('ui.loading'))}</p></div>`;
}

// ---------- Мета-дані й розмітка для пошуковиків ----------

function jsonLd(ctx, page, canonical) {
  if (!ctx.siteUrl) return [];
  const abs = (path) => `${ctx.siteUrl}${path}`;
  const serverUrls = buildUrls('/', false, ctx.lang);
  const s = ctx.settings;
  const out = [];
  const org = {
    '@context': 'https://schema.org',
    '@type': 'Organization',
    name: s.siteName || 'Luna',
    url: abs(serverUrls.home()),
    logo: abs('/assets/img/apple-touch-icon.png'),
  };
  const same = SOCIALS.map(([key]) => safeUrl(s.social?.[key])).filter(Boolean);
  if (same.length) org.sameAs = same;
  if (s.contacts?.phone) org.contactPoint = { '@type': 'ContactPoint', telephone: s.contacts.phone, contactType: 'customer service' };
  if (ctx.route.name === 'home' || ctx.route.name === 'about') out.push(org);
  if (ctx.route.name === 'home') {
    out.push({ '@context': 'https://schema.org', '@type': 'WebSite', name: s.siteName || 'Luna', url: abs(serverUrls.home()), inLanguage: ctx.lang });
  }
  if (page.product) {
    const p = page.product;
    const data = {
      '@context': 'https://schema.org',
      '@type': 'Product',
      name: p.name,
      description: firstParagraph(ctx.loc(p.description) || ctx.loc(p.short), 300),
      image: [abs(`/${String(p.image || '').replace(/^\/+/, '')}`)],
      offers: {
        '@type': 'Offer',
        url: canonical,
        price: String(priceIn(p, ctx.currency, s)),
        priceCurrency: ctx.currency,
        availability: p.inStock ? 'https://schema.org/InStock' : 'https://schema.org/OutOfStock',
      },
    };
    if (p.sku) data.sku = p.sku;
    if (/^(data:|https?:)/i.test(String(p.image))) data.image = [p.image];
    out.push(data);
  }
  if (page.article) {
    const a = page.article;
    out.push({
      '@context': 'https://schema.org',
      '@type': 'Article',
      headline: ctx.loc(a.title),
      description: ctx.loc(a.excerpt),
      datePublished: a.date,
      inLanguage: ctx.lang,
      author: { '@type': 'Organization', name: s.siteName || 'Luna' },
      publisher: { '@type': 'Organization', name: s.siteName || 'Luna' },
      mainEntityOfPage: canonical,
      ...(a.cover && !/^data:/i.test(a.cover) ? { image: [/^https?:/i.test(a.cover) ? a.cover : abs(`/${a.cover.replace(/^\/+/, '')}`)] } : {}),
    });
  }
  if (ctx.route.name === 'info') {
    const faq = ctx.db.pages?.info?.faq || [];
    if (faq.length) {
      out.push({
        '@context': 'https://schema.org',
        '@type': 'FAQPage',
        mainEntity: faq.map((item) => ({ '@type': 'Question', name: ctx.loc(item.q), acceptedAnswer: { '@type': 'Answer', text: ctx.loc(item.a) } })),
      });
    }
  }
  if (page.trail?.length) {
    out.push({
      '@context': 'https://schema.org',
      '@type': 'BreadcrumbList',
      itemListElement: [{ name: ctx.t('ui.home'), path: serverUrls.home() }, ...page.trail].map((item, index) => ({
        '@type': 'ListItem',
        position: index + 1,
        name: item.name,
        item: abs(item.path),
      })),
    });
  }
  return out;
}

/** Збирає сторінку: заголовок, опис, HTML основної частини. */
export function renderPage(ctx) {
  const { db, route } = ctx;
  const s = ctx.settings;
  const siteName = s.siteName || 'Luna';
  const serverUrls = buildUrls('/', false, ctx.lang);
  const page = { status: 200, title: '', description: ctx.loc(s.seo?.description), main: '', image: db.home?.hero?.image || '', trail: [], type: 'website' };
  const withSite = (title) => `${title} | ${siteName}`;
  switch (route.name) {
    case 'home':
      page.title = ctx.loc(s.seo?.title) || siteName;
      page.main = renderHome(ctx);
      break;
    case 'catalog': {
      const result = queryCatalog(db, route.query || {}, ctx);
      const name = result.category ? ctx.loc(result.category.name) : ctx.t('catalog.title');
      page.title = withSite(name);
      page.description = result.category ? ctx.loc(result.category.description) : ctx.t('catalog.lead');
      page.main = renderCatalog(ctx);
      page.trail = [{ name: ctx.t('catalog.title'), path: serverUrls.catalog() }];
      if (result.category) page.trail.push({ name, path: serverUrls.catalog({ cat: result.category.slug }) });
      page.noindex = Boolean(result.q || result.sort !== 'default' || result.page > 1);
      break;
    }
    case 'product': {
      const product = (db.products || []).find((item) => item.slug === route.slug);
      if (!product) {
        if (route.pending) { page.title = withSite(ctx.t('catalog.title')); page.main = loadingMain(ctx); break; }
        return notFound(ctx, page);
      }
      const category = categoryOf(db, product);
      page.product = product;
      page.type = 'product';
      page.title = withSite(`${product.name}, ${ctx.loc(product.pack)}`);
      page.description = firstParagraph(`${ctx.loc(product.short)}. ${ctx.loc(product.description)}`, 160);
      page.image = product.image;
      page.main = renderProduct(ctx, product);
      page.trail = [{ name: ctx.t('catalog.title'), path: serverUrls.catalog() }];
      if (category) page.trail.push({ name: ctx.loc(category.name), path: serverUrls.catalog({ cat: category.slug }) });
      page.trail.push({ name: product.name, path: serverUrls.product(product.slug) });
      break;
    }
    case 'articles':
      page.title = withSite(ctx.t('articles.title'));
      page.description = ctx.t('articles.lead');
      page.main = renderArticles(ctx);
      page.trail = [{ name: ctx.t('articles.title'), path: serverUrls.articles() }];
      break;
    case 'article': {
      const article = (db.articles || []).find((item) => item.slug === route.slug && item.published !== false);
      if (!article) {
        if (route.pending) { page.title = withSite(ctx.t('articles.title')); page.main = loadingMain(ctx); break; }
        return notFound(ctx, page);
      }
      page.article = article;
      page.type = 'article';
      page.title = withSite(ctx.loc(article.title));
      page.description = ctx.loc(article.excerpt);
      page.image = article.cover || page.image;
      page.main = renderArticle(ctx, article);
      page.trail = [{ name: ctx.t('articles.title'), path: serverUrls.articles() }, { name: ctx.loc(article.title), path: serverUrls.article(article.slug) }];
      break;
    }
    case 'custom': {
      const item = customPages(ctx).find((entry) => entry.slug === ctx.route.slug);
      if (!item) {
        if (ctx.route.pending) {
          page.main = loadingMain(ctx);
          page.title = siteName;
          page.noindex = true;
          break;
        }
        return notFound(ctx, page);
      }
      page.title = withSite(ctx.loc(item.title));
      page.description = ctx.loc(item.lead) || firstParagraph(ctx.loc(item.body), 160) || page.description;
      page.main = renderCustom(ctx, item);
      page.image = item.image || page.image;
      page.trail = [{ name: ctx.loc(item.title), path: serverUrls.custom(item.slug) }];
      break;
    }
    case 'about':
      page.title = withSite(ctx.loc(db.pages?.about?.title));
      page.description = firstParagraph(ctx.loc(db.pages?.about?.lead), 160);
      page.image = db.pages?.about?.image || page.image;
      page.main = renderAbout(ctx);
      page.trail = [{ name: ctx.loc(db.pages?.about?.title), path: serverUrls.page('about') }];
      break;
    case 'info':
      page.title = withSite(ctx.loc(db.pages?.info?.title));
      page.description = ctx.loc(db.pages?.info?.lead);
      page.main = renderInfo(ctx);
      page.trail = [{ name: ctx.loc(db.pages?.info?.title), path: serverUrls.page('info') }];
      break;
    case 'contacts':
      page.title = withSite(ctx.loc(db.pages?.contacts?.title));
      page.description = ctx.loc(db.pages?.contacts?.lead);
      page.main = renderContacts(ctx);
      page.trail = [{ name: ctx.loc(db.pages?.contacts?.title), path: serverUrls.page('contacts') }];
      break;
    case 'cart':
      page.title = withSite(ctx.t('cart.title'));
      page.main = renderCart(ctx);
      page.noindex = true;
      break;
    default:
      return notFound(ctx, page);
  }
  return page;
}

function notFound(ctx, page) {
  page.status = 404;
  page.title = `${ctx.t('notfound.title')} | ${ctx.settings.siteName || 'Luna'}`;
  page.main = renderNotFound(ctx);
  page.noindex = true;
  page.trail = [];
  return page;
}

/** Повний HTML-документ для сервера та статичної збірки. */
export function renderDocument(ctx, page = renderPage(ctx)) {
  const s = ctx.settings;
  const v = ctx.version ? `?v=${encodeURIComponent(ctx.version)}` : '';
  const a = (path) => esc(`${ctx.base}${path}`);
  const canonicalPath = routeUrl(buildUrls('/', false, ctx.lang), page.status === 404 ? { name: 'home' } : ctx.route);
  const canonical = ctx.siteUrl ? `${ctx.siteUrl}${canonicalPath}` : '';
  const alternates = ctx.siteUrl && page.status !== 404
    ? [...LANGS.map((code) => [code, `${ctx.siteUrl}${routeUrl(buildUrls('/', false, code), ctx.route)}`]), ['x-default', `${ctx.siteUrl}${routeUrl(buildUrls('/', false, DEFAULT_LANG), ctx.route)}`]]
        .map(([code, href]) => `<link rel="alternate" hreflang="${code}" href="${esc(href)}">`)
        .join('\n')
    : '';
  const imagePath = String(page.image || '');
  const ogImage = /^https?:/i.test(imagePath) ? imagePath : ctx.siteUrl && imagePath && !/^data:/i.test(imagePath) ? `${ctx.siteUrl}/${ctx.route.name === 'home' ? String(s.seo?.image || 'assets/img/og.jpg').replace(/^\/+/, '') : imagePath.replace(/^\/+/, '')}` : '';
  const ld = jsonLd(ctx, page, canonical)
    .map((item) => `<script type="application/ld+json">${JSON.stringify(item).replace(/</g, '\\u003c')}</script>`)
    .join('\n');
  const fontSubset = ctx.lang === 'uk' ? 'cyrillic' : 'latin';
  const robots = ctx.isStatic || page.noindex ? '<meta name="robots" content="noindex, follow">' : '';
  const theme = s.defaultTheme === 'dark' ? 'dark' : 'light';
  return `<!doctype html>
<html lang="${ctx.lang}" data-mode="${ctx.mode}" data-base="${esc(ctx.base)}" data-lang="${ctx.lang}" data-page="${esc(ctx.route.name)}" data-theme="${theme}" data-default-theme="${theme}" data-currency="${ctx.currency}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(page.title)}</title>
<meta name="description" content="${esc(page.description)}">
${robots}
${canonical ? `<link rel="canonical" href="${esc(canonical)}">` : ''}
${alternates}
<meta property="og:type" content="${page.type === 'product' ? 'product' : page.type === 'article' ? 'article' : 'website'}">
<meta property="og:site_name" content="${esc(s.siteName || 'Luna')}">
<meta property="og:title" content="${esc(page.title)}">
<meta property="og:description" content="${esc(page.description)}">
<meta property="og:locale" content="${OG_LOCALES[ctx.lang]}">
${canonical ? `<meta property="og:url" content="${esc(canonical)}">` : ''}
${ogImage ? `<meta property="og:image" content="${esc(ogImage)}">\n<meta name="twitter:card" content="summary_large_image">` : ''}
<meta name="theme-color" content="#F6FAFE" media="(prefers-color-scheme: light)">
<meta name="theme-color" content="#050A12" media="(prefers-color-scheme: dark)">
${s.favicon
    ? `<link rel="icon" href="${esc(ctx.asset(s.favicon))}" type="image/png">\n<link rel="apple-touch-icon" href="${esc(ctx.asset(s.favicon))}">`
    : `<link rel="icon" href="${a('assets/img/favicon.svg')}" type="image/svg+xml">\n<link rel="icon" href="${a('assets/img/favicon-32.png')}" sizes="32x32" type="image/png">\n<link rel="apple-touch-icon" href="${a('assets/img/apple-touch-icon.png')}">`}
<link rel="preload" href="${a(`assets/fonts/cormorant-garamond-${fontSubset}-600-normal.woff2`)}" as="font" type="font/woff2" crossorigin>
<link rel="preload" href="${a(`assets/fonts/nunito-sans-${fontSubset}-wght-normal.woff2`)}" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="${a('assets/css/site.css')}${v}">
${themeFontFiles(s.design).map((file) => `<link rel="stylesheet" href="${a(`assets/fonts/${file}`)}" data-theme-font>`).join('\n')}
<style id="luna-theme">${themeCss(s.design).replace(/</g, '')}</style>
<script src="${a('assets/js/boot.js')}${v}"></script>
${s.uiText && Object.keys(s.uiText).length ? `<script type="application/json" id="luna-ui">${JSON.stringify(s.uiText).replace(/</g, '\\u003c')}</script>` : ''}
${ld}
</head>
<body>
<a class="skip" href="#main">${esc(ctx.t('ui.skip'))}</a>
${ctx.isStatic ? `<p class="demo-bar">${esc(ctx.t('demo.banner'))}</p>` : ''}
<div data-shell="header">${renderHeader(ctx)}</div>
<main id="main" class="page page--${esc(ctx.route.name)}" tabindex="-1">${page.main}</main>
<div data-shell="footer">${renderFooter(ctx)}</div>
<div data-shell="overlays">${renderOverlays(ctx)}</div>
<script type="module" src="${a('assets/js/main.js')}${v}"></script>
</body>
</html>`;
}

/** Частини каркаса для перемальовування в браузері. */
export function renderShell(ctx) {
  return { header: renderHeader(ctx), footer: renderFooter(ctx), overlays: renderOverlays(ctx) };
}

/** Підказки пошуку в шапці. */
export function renderSearchResults(ctx, query) {
  const q = String(query || '').trim();
  if (q.length < 2) return '';
  const result = queryCatalog(ctx.db, { q }, ctx);
  if (!result.total) {
    return `<div class="search__empty"><p>${esc(ctx.t('ui.searchEmpty'))}</p><a class="link-arrow" href="${esc(ctx.urls.catalog())}"><span>${esc(ctx.t('ui.openCatalog'))}</span>${icon('arrow-right', { size: 18 })}</a></div>`;
  }
  const cur = ctx.currency;
  return `<ul class="search__list">${result.items
    .slice(0, 6)
    .map(
      (item) => `<li><a href="${esc(ctx.urls.product(item.slug))}">${img(ctx, item.image, '', { width: 96, height: 96 })}<span class="search__name">${esc(item.name)}<small>${esc(ctx.loc(item.pack))}</small></span><span class="search__price">${esc(formatMoney(priceIn(item, cur, ctx.settings), cur, ctx.lang))}</span></a></li>`
    )
    .join('')}</ul><a class="link-arrow" href="${esc(ctx.urls.catalog({ q }))}"><span>${esc(ctx.t('ui.searchAll'))}</span>${icon('arrow-right', { size: 18 })}</a>`;
}
