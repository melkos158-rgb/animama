// Перевірка сервера: сторінки, замовлення, вхід до адмінки, захист API та завантаження файлів.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 4300 + Math.floor(Math.random() * 500);
const BASE = `http://127.0.0.1:${PORT}`;
const PASSWORD = 'test-password-123';
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'luna-test-'));
let server;
let cookie = '';

const admin = (pathname, options = {}) =>
  fetch(`${BASE}/api/admin/${pathname}`, {
    ...options,
    headers: { cookie, 'x-luna-admin': '1', ...(options.body && !options.headers?.['content-type'] ? { 'content-type': 'application/json' } : {}), ...options.headers },
  });

before(async () => {
  server = spawn(process.execPath, ['server.js'], {
    cwd: root,
    env: { ...process.env, PORT: String(PORT), DATA_DIR: dataDir, ADMIN_PASSWORD: PASSWORD, SESSION_SECRET: 'test-secret', SITE_URL: '', AI_API_KEY: '' },
    stdio: 'ignore',
  });
  for (let attempt = 0; attempt < 60; attempt += 1) {
    try {
      if ((await fetch(`${BASE}/healthz`)).ok) return;
    } catch {
      /* сервер ще запускається */
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('Сервер не запустився');
});

after(() => {
  server?.kill();
  fs.rmSync(dataDir, { recursive: true, force: true });
});

test('сторінки відкриваються трьома мовами, невідома адреса дає 404', async () => {
  for (const url of ['/', '/pl/', '/en/', '/catalog', '/pl/catalog?cat=joints', '/product/coral-boswellia', '/en/articles', '/about', '/info', '/contacts', '/cart']) {
    const response = await fetch(BASE + url);
    assert.equal(response.status, 200, url);
    assert.match(response.headers.get('content-security-policy') || '', /script-src 'self'/);
  }
  assert.equal((await fetch(`${BASE}/nothing-here`)).status, 404);
  assert.equal((await fetch(`${BASE}/product/nothing-here`)).status, 404);
  assert.equal((await fetch(`${BASE}/uk/catalog`, { redirect: 'manual' })).status, 301);
});

test('службові файли для пошуковиків', async () => {
  const robots = await (await fetch(`${BASE}/robots.txt`)).text();
  assert.match(robots, /Disallow: \/admin\//);
  const sitemap = await (await fetch(`${BASE}/sitemap.xml`)).text();
  assert.match(sitemap, /product\/coral-boswellia/);
  assert.match(sitemap, /hreflang="pl"/);
  assert.match(await (await fetch(`${BASE}/llms.txt`)).text(), /## Products/);
});

test('адмінка закрита без входу', async () => {
  assert.equal((await fetch(`${BASE}/api/admin/state`)).status, 401);
  assert.equal((await fetch(`${BASE}/api/admin/db`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: '{}' })).status, 401);
  assert.equal((await fetch(`${BASE}/api/admin/upload`, { method: 'POST', headers: { 'content-type': 'image/png' }, body: 'x' })).status, 401);
  const wrong = await fetch(`${BASE}/api/admin/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: 'nope' }) });
  assert.equal(wrong.status, 401);
});

test('вхід, сесія та захист від чужих запитів', async () => {
  const login = await fetch(`${BASE}/api/admin/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ password: PASSWORD }) });
  assert.equal(login.status, 200);
  const setCookie = login.headers.get('set-cookie') || '';
  assert.match(setCookie, /HttpOnly/);
  assert.match(setCookie, /SameSite=Strict/);
  cookie = setCookie.split(';')[0];
  // Адмінка порівнює цю версію зі своєю і пропонує оновити сторінку після нового випуску.
  assert.ok((await (await fetch(`${BASE}/api/admin/session`, { headers: { cookie } })).json()).version);
  assert.equal((await (await fetch(`${BASE}/api/admin/session`, { headers: { cookie } })).json()).authenticated, true);
  // Без службового заголовка зміни не приймаються, навіть із дійсною сесією.
  const noHeader = await fetch(`${BASE}/api/admin/db`, { method: 'PUT', headers: { cookie, 'content-type': 'application/json' }, body: '{}' });
  assert.equal(noHeader.status, 403);
  const forged = await fetch(`${BASE}/api/admin/state`, { headers: { cookie: 'luna_admin=9999999999999.fake' } });
  assert.equal(forged.status, 401);
});

test('замовлення: ціну рахує сервер, а не браузер', async () => {
  const body = {
    customer: { name: 'Тест Покупець', phone: '+48 600 100 200' },
    delivery: { country: 'pl', city: 'Warszawa', address: 'InPost WAW01' },
    payment: 'cod',
    currency: 'PLN',
    lang: 'pl',
    items: [{ id: 'p-msm', qty: 2, price: 0.01 }, { id: 'no-such-product', qty: 5 }],
  };
  const response = await fetch(`${BASE}/api/orders`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  assert.equal(response.status, 200);
  assert.match((await response.json()).number, /^LN-\d{5}$/);
  const state = await (await admin('state')).json();
  assert.equal(state.orders.length, 1);
  assert.equal(state.orders[0].items.length, 1);
  assert.equal(state.orders[0].total, 120);
  const bad = await fetch(`${BASE}/api/orders`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...body, customer: { name: 'A', phone: '1' } }) });
  assert.equal(bad.status, 400);
  const empty = await fetch(`${BASE}/api/orders`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ...body, items: [] }) });
  assert.equal(empty.status, 400);
});

test('публічні форми не приймають великих запитів', async () => {
  const huge = JSON.stringify({ name: 'Тест', contact: 'test@example.com', message: 'x'.repeat(300_000) });
  const response = await fetch(`${BASE}/api/messages`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: huge });
  assert.equal(response.status, 413);
});

test('повідомлення з форми контактів', async () => {
  const ok = await fetch(`${BASE}/api/messages`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: 'Ігор', contact: '@igor_test', message: 'Добрий день' }) });
  assert.equal(ok.status, 200);
  const bad = await fetch(`${BASE}/api/messages`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: '', contact: '', message: '' }) });
  assert.equal(bad.status, 400);
  const state = await (await admin('state')).json();
  assert.equal(state.messages[0].read, false);
  const patched = await admin(`messages/${state.messages[0].id}`, { method: 'PATCH', body: JSON.stringify({ read: true }) });
  assert.equal((await patched.json()).message.read, true);
});

test('збереження даних: перевірка версії та структури', async () => {
  const state = await (await admin('state')).json();
  const db = state.db;
  db.products[0].price = 99;
  const saved = await admin('db', { method: 'PUT', body: JSON.stringify({ db, rev: state.rev }) });
  assert.equal(saved.status, 200);
  assert.equal((await (await fetch(`${BASE}/api/public`)).json()).products[0].price, 99);
  const stale = await admin('db', { method: 'PUT', body: JSON.stringify({ db, rev: state.rev }) });
  assert.equal(stale.status, 409);
  const { rev } = await (await admin('state')).json();
  const broken = await admin('db', { method: 'PUT', body: JSON.stringify({ db: { settings: {} }, rev }) });
  assert.equal(broken.status, 400);
});

test('ключ консультанта не повертається назовні', async () => {
  const saved = await admin('assistant', { method: 'PUT', body: JSON.stringify({ provider: 'anthropic', model: 'test-model', apiKey: 'sk-secret-value', dailyLimit: 10 }) });
  const view = (await saved.json()).assistant;
  assert.equal(view.hasKey, true);
  assert.equal(JSON.stringify(view).includes('sk-secret-value'), false);
  assert.equal((await (await admin('state')).text()).includes('sk-secret-value'), false);
  assert.equal((await (await fetch(`${BASE}/api/public`)).text()).includes('sk-secret-value'), false);
  const cleared = await admin('assistant', { method: 'PUT', body: JSON.stringify({ provider: 'anthropic', model: 'test-model', clearKey: true }) });
  assert.equal((await cleared.json()).assistant.hasKey, false);
  const chat = await fetch(`${BASE}/api/assistant`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ messages: [{ role: 'user', content: 'привіт' }] }) });
  assert.equal(chat.status, 503);
});

test('завантаження: приймаються лише справжні зображення та відео', async () => {
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64)]);
  const ok = await admin('upload', { method: 'POST', headers: { 'content-type': 'image/png' }, body: png });
  assert.equal(ok.status, 200);
  const { url } = await ok.json();
  assert.match(url, /^uploads\/[\w-]+\.png$/);
  assert.equal((await fetch(`${BASE}/${url}`)).status, 200);
  const fake = await admin('upload', { method: 'POST', headers: { 'content-type': 'image/png' }, body: Buffer.from('<script>alert(1)</script>') });
  assert.equal(fake.status, 400);
  const html = await admin('upload', { method: 'POST', headers: { 'content-type': 'text/html' }, body: Buffer.from('<p>hi</p>') });
  assert.equal(html.status, 415);
  const video = await admin('upload', { method: 'POST', headers: { 'content-type': 'video/mp4' }, body: Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypisom'), Buffer.alloc(64)]) });
  assert.equal(video.status, 200);
  const notVideo = await admin('upload', { method: 'POST', headers: { 'content-type': 'video/mp4' }, body: Buffer.from('not a video at all') });
  assert.equal(notVideo.status, 400);
});

test('історія змін: попередню версію можна повернути', async () => {
  const before = await (await admin('state')).json();
  const original = before.db.products[1].name;
  const changed = structuredClone(before.db);
  changed.products[1].name = 'Змінена назва';
  assert.equal((await admin('db', { method: 'PUT', body: JSON.stringify({ db: changed, rev: before.rev }) })).status, 200);
  const history = await (await admin('history')).json();
  assert.ok(history.items.length >= 1);
  const oldest = history.items[history.items.length - 1];
  const restored = await admin(`history/${oldest.id}/restore`, { method: 'POST' });
  assert.equal(restored.status, 200);
  const after = await (await admin('state')).json();
  assert.notEqual(after.db.products.find((item) => item.id === before.db.products[1].id)?.name, 'Змінена назва');
  assert.ok(original);
  assert.equal((await admin('history/999999999/restore', { method: 'POST' })).status, 404);
  assert.equal((await fetch(`${BASE}/api/admin/history`)).status, 401);
});

test('переклад і сповіщення без налаштувань відповідають зрозумілою помилкою', async () => {
  const translate = await admin('translate', { method: 'POST', body: JSON.stringify({ texts: { a: 'привіт' }, to: 'pl' }) });
  assert.equal(translate.status, 503);
  assert.equal((await fetch(`${BASE}/api/admin/translate`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status, 401);
  assert.equal((await admin('notify/test', { method: 'POST' })).status, 400);
  const bad = await admin('notify', { method: 'PUT', body: JSON.stringify({ token: 'not-a-token' }) });
  assert.equal(bad.status, 400);
  const saved = await admin('notify', { method: 'PUT', body: JSON.stringify({ token: '123456789:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', chatId: '42', orders: true, messages: false }) });
  const view = (await saved.json()).notify;
  assert.deepEqual([view.hasToken, view.chatId, view.orders, view.messages], [true, '42', true, false]);
  assert.equal((await (await admin('state')).text()).includes('123456789:AAAA'), false);
  await admin('notify', { method: 'PUT', body: JSON.stringify({ clearToken: true }) });
});

test('студійне фото: знімки йдуть до сервісу зображень, готове фото зберігається на сайті', async () => {
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64)]);
  const photo = `data:image/png;base64,${png.toString('base64')}`;
  // Без ключа OpenAI студія пояснює, що її не налаштовано.
  assert.equal((await admin('studio', { method: 'POST', body: JSON.stringify({ images: [photo] }) })).status, 503);
  assert.equal((await fetch(`${BASE}/api/admin/studio`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status, 401);

  // Імітація сервісу зображень: перша модель «недоступна», запасна повертає картинку.
  const seen = [];
  const service = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('latin1');
      const model = /name="model"\r\n\r\n([^\r]+)/.exec(body)?.[1] || '';
      seen.push({ url: req.url, auth: req.headers.authorization, type: req.headers['content-type'], model, files: body.split('filename="').length - 1, prompt: /name="prompt"\r\n\r\n([\s\S]*?)\r\n--/.exec(body)?.[1] || '' });
      res.setHeader('content-type', 'application/json');
      if (model === 'gpt-image-2.6-sunburst') {
        res.statusCode = 404;
        return res.end(JSON.stringify({ error: { message: 'The model does not exist', code: 'model_not_found' } }));
      }
      if (model === 'needs-verification') {
        res.statusCode = 403;
        return res.end(JSON.stringify({ error: { message: 'Your organization must be verified to use the model' } }));
      }
      res.end(JSON.stringify({ data: [{ b64_json: png.toString('base64') }] }));
    });
  });
  await new Promise((resolve) => service.listen(0, '127.0.0.1', resolve));
  const serviceUrl = `http://127.0.0.1:${service.address().port}/v1`;
  const configure = (imageModel) => admin('assistant', { method: 'PUT', body: JSON.stringify({ provider: 'openai', model: 'chat-model', baseUrl: serviceUrl, apiKey: 'sk-image-secret', imageModel, imageQuality: 'high' }) });
  const finish = async (id) => {
    for (let attempt = 0; attempt < 100; attempt += 1) {
      const job = await (await admin(`studio/${id}`)).json();
      if (job.status !== 'working') return job;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw new Error('Студійне фото не завершилось');
  };
  try {
    const view = (await (await configure('')).json()).assistant;
    assert.deepEqual([view.imageReady, view.imageModel, view.imageModelDefault, view.imageQuality], [true, '', 'gpt-image-2.6-sunburst', 'high']);
    assert.equal((await admin('studio', { method: 'POST', body: JSON.stringify({ images: ['data:image/png;base64,AAAA'] }) })).status, 400);

    const started = await admin('studio', { method: 'POST', body: JSON.stringify({ images: [photo, photo], background: 'white' }) });
    assert.equal(started.status, 202);
    const done = await finish((await started.json()).id);
    assert.equal(done.status, 'done');
    assert.match(done.url, /^uploads\/[\w-]+-studio-[\w]+\.png$/);
    assert.equal((await fetch(`${BASE}/${done.url}`)).status, 200);
    assert.deepEqual(seen.map((call) => call.model), ['gpt-image-2.6-sunburst', 'gpt-image-2.5-sunburst']);
    const call = seen[1];
    assert.equal(call.url, '/v1/images/edits');
    assert.equal(call.auth, 'Bearer sk-image-secret');
    assert.match(call.type, /^multipart\/form-data/);
    assert.equal(call.files, 2);
    assert.match(call.prompt, /pure white studio background/);
    assert.match(call.prompt, /every word, letter and number on the label/);

    // Відмова сервісу повертається як зрозуміла причина, без повторних платних спроб.
    seen.length = 0;
    await configure('needs-verification');
    const refused = await finish((await (await admin('studio', { method: 'POST', body: JSON.stringify({ images: [photo] }) })).json()).id);
    assert.deepEqual([refused.status, refused.reason, seen.length], ['failed', 'verify', 1]);
    assert.equal((await admin('studio/nope')).status, 404);
    assert.equal((await (await admin('state')).text()).includes('sk-image-secret'), false);
  } finally {
    await admin('assistant', { method: 'PUT', body: JSON.stringify({ provider: 'anthropic', model: 'test-model', baseUrl: '', imageModel: '', clearKey: true }) });
    service.close();
  }
});

test('власні сторінки відкриваються за адресою /page/назва', async () => {
  const current = await (await admin('state')).json();
  const db = current.db;
  db.pages.custom = [{ id: 'pg-1', slug: 'umovy', title: { uk: 'Умови' }, body: { uk: 'Текст сторінки' }, published: true, inNav: true }];
  assert.equal((await admin('db', { method: 'PUT', body: JSON.stringify({ db, rev: current.rev }) })).status, 200);
  const page = await fetch(`${BASE}/page/umovy`);
  assert.equal(page.status, 200);
  assert.match(await page.text(), /<h1 class="page-title">Умови<\/h1>/);
  assert.equal((await fetch(`${BASE}/page/nema`)).status, 404);
  assert.match(await (await fetch(`${BASE}/sitemap.xml`)).text(), /page\/umovy/);
});

test('вихід завершує сесію', async () => {
  const logout = await fetch(`${BASE}/api/admin/logout`, { method: 'POST', headers: { cookie } });
  assert.match(logout.headers.get('set-cookie') || '', /Max-Age=0/);
});
