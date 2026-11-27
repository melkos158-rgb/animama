// Перевірка рендеру: кожна сторінка збирається для трьох мов без «дірок» у тексті.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createCtx, renderPage, renderDocument, queryCatalog } from '../public/assets/js/render.js';
import { LANGS, CURRENCIES, tr, pick, convert, priceIn, formatMoney } from '../public/assets/js/i18n.js';
import { richText, slugify } from '../public/assets/js/util.js';

const db = JSON.parse(fs.readFileSync(new URL('../data/seed.json', import.meta.url), 'utf8'));
const routes = [
  { name: 'home' },
  { name: 'catalog', query: {} },
  { name: 'catalog', query: { cat: 'joints', q: 'msm', sort: 'priceAsc' } },
  { name: 'product', slug: db.products[0].slug },
  { name: 'articles' },
  { name: 'article', slug: db.articles[0].slug },
  { name: 'about' },
  { name: 'info' },
  { name: 'contacts' },
  { name: 'cart' },
];

for (const lang of LANGS) {
  for (const mode of ['server', 'static']) {
    test(`усі сторінки збираються: ${lang}, ${mode}`, () => {
      for (const route of routes) {
        const ctx = createCtx({ mode, base: mode === 'static' ? '../' : '/', lang, db, siteUrl: mode === 'server' ? 'https://example.com' : '', route });
        const page = renderPage(ctx);
        const html = renderDocument(ctx, page);
        assert.equal(page.status, 200, `${route.name} має відкриватись`);
        assert.ok(page.title && page.description, `${route.name}: заголовок і опис`);
        assert.doesNotMatch(html, /undefined|NaN|\[object Object\]/, `${route.name}: у розмітці є порожні підстановки`);
        assert.match(html, new RegExp(`<html lang="${lang}"`));
        assert.equal((html.match(/<h1[\s>]/g) || []).length, 1, `${route.name}: рівно один h1`);
      }
    });
  }
}

test('невідомі адреси повертають 404 і не індексуються', () => {
  for (const route of [{ name: 'notfound' }, { name: 'product', slug: 'no-such' }, { name: 'article', slug: 'no-such' }]) {
    const ctx = createCtx({ db, route, siteUrl: 'https://example.com' });
    const page = renderPage(ctx);
    assert.equal(page.status, 404);
    assert.match(renderDocument(ctx, page), /noindex/);
  }
});

test('неопублікована стаття не відкривається', () => {
  const copy = structuredClone(db);
  copy.articles[0].published = false;
  const page = renderPage(createCtx({ db: copy, route: { name: 'article', slug: copy.articles[0].slug } }));
  assert.equal(page.status, 404);
});

test('розмітка для пошуковиків: canonical, hreflang, JSON-LD товару без вигаданих оцінок', () => {
  const ctx = createCtx({ db, lang: 'pl', siteUrl: 'https://example.com', route: { name: 'product', slug: db.products[0].slug } });
  const html = renderDocument(ctx, renderPage(ctx));
  assert.match(html, /<link rel="canonical" href="https:\/\/example\.com\/pl\/product\//);
  for (const code of [...LANGS, 'x-default']) assert.match(html, new RegExp(`hreflang="${code}"`));
  const blocks = [...html.matchAll(/<script type="application\/ld\+json">(.*?)<\/script>/gs)].map((match) => JSON.parse(match[1]));
  const product = blocks.find((item) => item['@type'] === 'Product');
  assert.ok(product, 'є блок Product');
  assert.equal(product.offers.priceCurrency, 'PLN');
  assert.equal(product.aggregateRating, undefined);
  assert.equal(product.review, undefined);
});

test('текст з адмінки екранується', () => {
  const copy = structuredClone(db);
  copy.products[0].name = '<img src=x onerror=alert(1)>';
  copy.home.hero.title = { uk: '<script>alert(1)</script>' };
  const ctx = createCtx({ db: copy, route: { name: 'home' } });
  const html = renderDocument(ctx, renderPage(ctx));
  assert.doesNotMatch(html, /<img src=x onerror/);
  assert.doesNotMatch(html, /<script>alert\(1\)<\/script>/);
  assert.equal(richText('<b>жирний</b>\n\n- <i>пункт</i>').includes('<b>'), false);
});

test('каталог: пошук, категорія і сортування', () => {
  const ctx = createCtx({ db, route: { name: 'catalog' } });
  assert.equal(queryCatalog(db, {}, ctx).total, db.products.length);
  const joints = queryCatalog(db, { cat: 'joints' }, ctx);
  assert.ok(joints.total > 0 && joints.items.every((item) => item.categoryId === 'joints'));
  assert.equal(queryCatalog(db, { q: 'такого-товару-немає' }, ctx).total, 0);
  const sorted = queryCatalog(db, { sort: 'priceAsc' }, ctx).items.map((item) => item.price);
  assert.deepEqual(sorted, [...sorted].sort((a, b) => a - b));
});

test('переклади: однаковий набір ключів і запасна мова', () => {
  const source = fs.readFileSync(new URL('../public/assets/js/i18n.js', import.meta.url), 'utf8');
  const keys = [...new Set([...source.matchAll(/^\s+'([a-z][\w.]*)':/gim)].map((match) => match[1]))];
  assert.ok(keys.length > 100);
  for (const key of keys) {
    for (const lang of LANGS) assert.notEqual(tr(lang, key), key, `немає перекладу «${key}» для ${lang}`);
  }
  assert.equal(pick({ uk: 'так', pl: '', en: '' }, 'pl'), 'так');
  assert.equal(pick('рядок', 'en'), 'рядок');
});

test('ціни: курс, заокруглення, окрема ціна у валюті', () => {
  const settings = { baseCurrency: 'PLN', rates: { UAH: 11.9, USD: 0.267 } };
  assert.equal(convert(105, 'PLN', settings), 105);
  assert.equal(convert(105, 'UAH', settings), 1250);
  assert.equal(convert(105, 'USD', settings), 28);
  assert.equal(priceIn({ price: 105, prices: { UAH: 1199 } }, 'UAH', settings), 1199);
  assert.equal(priceIn({ price: 105, prices: {} }, 'UAH', settings), 1250);
  assert.equal(formatMoney(73.5, 'USD', 'en'), '$73.50');
  for (const code of CURRENCIES) assert.ok(formatMoney(10, code, 'uk').length > 2);
});

test('адреса сторінки з української назви', () => {
  assert.equal(slugify('Тестовий продукт'), 'testovyi-produkt');
  assert.equal(slugify('  Coral  Boswellia! '), 'coral-boswellia');
});
