// Статична збірка демо-версії (наприклад, для GitHub Pages).
// Запуск: node scripts/build-static.js [папка] [--base=/назва-репозиторію/]
// Сторінки збираються тим самим кодом, що й на сервері. Адмінка в демо зберігає зміни в браузері відвідувача.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCtx, renderPage, renderDocument, STATIC_PAGES, DEFAULT_LANG } from '../public/assets/js/render.js';
import { LANGS } from '../public/assets/js/i18n.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const outDir = path.resolve(root, args.find((arg) => !arg.startsWith('--')) || 'dist');
const baseArg = args.find((arg) => arg.startsWith('--base='))?.slice(7) || process.env.PAGES_BASE || '/';
const absoluteBase = `/${baseArg.replace(/^\/+|\/+$/g, '')}/`.replace(/^\/\/$/, '/');

const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const db = JSON.parse(fs.readFileSync(path.join(root, 'data', 'seed.json'), 'utf8'));
const version = `${pkg.version}-${Date.now().toString(36)}`;

function write(file, content) {
  const target = path.join(outDir, file);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, content);
}

function routeFor(name) {
  if (name === 'catalog') return { name, query: {} };
  // Товар і стаття в статичній версії відкриваються через ?slug=, тому сторінка збирається як заготовка.
  if (name === 'product' || name === 'article') return { name, pending: true };
  if (name === 'page') return { name: 'custom', pending: true };
  return { name };
}

function page(lang, name, base) {
  const ctx = createCtx({ mode: 'static', base, lang, db, route: routeFor(name), version });
  return renderDocument(ctx, renderPage(ctx));
}

fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(outDir, { recursive: true });
fs.cpSync(path.join(root, 'public', 'assets'), path.join(outDir, 'assets'), { recursive: true });

let count = 0;
for (const lang of LANGS) {
  const prefix = lang === DEFAULT_LANG ? '' : `${lang}/`;
  const up = lang === DEFAULT_LANG ? '' : '../';
  write(`${prefix}index.html`, page(lang, 'home', up || './'));
  count += 1;
  for (const name of STATIC_PAGES) {
    write(`${prefix}${name}/index.html`, page(lang, name, `${up}../`));
    count += 1;
  }
}

// Сторінка «не знайдено» відкривається з будь-якої адреси, тому їй потрібна абсолютна база.
const missing = createCtx({ mode: 'static', base: absoluteBase, lang: DEFAULT_LANG, db, route: { name: 'notfound' }, version });
write('404.html', renderDocument(missing, renderPage(missing)));

const admin = fs.readFileSync(path.join(root, 'public', 'admin', 'index.html'), 'utf8').replace('<html lang="uk" data-base="../">', '<html lang="uk" data-base="../" data-mode="static">');
if (!admin.includes('data-mode="static"')) throw new Error('Не вдалося позначити адмінку як демо-версію: перевірте тег <html> у public/admin/index.html');
write('admin/index.html', admin);

write('data/db.json', JSON.stringify(db));
write('.nojekyll', '');

console.log(`Готово: ${count + 2} сторінок у ${path.relative(root, outDir) || '.'} (база для 404: ${absoluteBase})`);
