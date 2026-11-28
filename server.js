// Luna: сервер. Віддає сторінки (SSR), статичні файли та API для вітрини й адмінки.
// Дані лежать у JSON-файлах у DATA_DIR. На Railway підключіть Volume, і дані переживуть перезапуск.

import express from 'express';
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { openStorage } from './storage.js';
import { normalizeDesign } from './public/assets/js/theme.js';
import { createCtx, renderPage, renderDocument, buildUrls, DEFAULT_LANG } from './public/assets/js/render.js';
import { LANGS, CURRENCIES, pick, priceIn, formatMoney, setTextOverrides } from './public/assets/js/i18n.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(__dirname, 'public');
const DATA_DIR = process.env.DATA_DIR || process.env.RAILWAY_VOLUME_MOUNT_PATH || path.join(__dirname, '.data');
const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');
const PORT = Number(process.env.PORT) || 3000;
const SITE_URL = String(process.env.SITE_URL || '').replace(/\/+$/, '');
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const MAX_VIDEO_BYTES = (Number(process.env.MAX_VIDEO_MB) || 200) * 1024 * 1024;
const VERSION = `${JSON.parse(fs.readFileSync(path.join(__dirname, 'package.json'), 'utf8')).version}-${Date.now().toString(36)}`;

// ---------- Сховище ----------

const state = { db: null, orders: [], messages: [], private: {}, rev: 1 };
let storage = null;

async function loadState() {
  fs.mkdirSync(UPLOAD_DIR, { recursive: true });
  const seed = JSON.parse(fs.readFileSync(path.join(__dirname, 'data', 'seed.json'), 'utf8'));
  const opened = await openStorage({ dataDir: DATA_DIR, seed, databaseUrl: process.env.DATABASE_URL || '' });
  storage = opened.store;
  Object.assign(state, opened.data);
  state.rev = Number(state.private.rev) || 1;
  setTextOverrides(state.db.settings?.uiText);
  console.log(`[luna] сховище: ${storage.kind === 'postgres' ? 'база PostgreSQL' : `файли в ${DATA_DIR}`}`);
}

// ---------- Адміністратор: пароль і сесія ----------

// Пароль і секрет сесії: зі змінних середовища, а якщо їх немає, створюються один раз і зберігаються в DATA_DIR,
// щоб не мінятися після кожного перезапуску. Пароль друкується в журналі сервера.
function persistentSecret(envName, fileName, make) {
  if (process.env[envName]) return { value: process.env[envName], fromEnv: true };
  const file = path.join(DATA_DIR, fileName);
  try {
    const saved = fs.readFileSync(file, 'utf8').trim();
    if (saved) return { value: saved, fromEnv: false };
  } catch {
    /* файлу ще немає */
  }
  const value = make();
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(file, value, { mode: 0o600 });
  return { value, fromEnv: false };
}
const passwordInfo = persistentSecret('ADMIN_PASSWORD', 'admin-password.txt', () => crypto.randomBytes(9).toString('base64url'));
const adminPassword = passwordInfo.value;
if (!passwordInfo.fromEnv) {
  console.log(`[luna] Пароль адмінки: ${adminPassword}  (щоб задати свій, додайте змінну ADMIN_PASSWORD)`);
}
const sessionSecret = persistentSecret('SESSION_SECRET', 'session-secret.txt', () => crypto.randomBytes(32).toString('hex')).value;
const SESSION_DAYS = 7;

const sign = (value) => crypto.createHmac('sha256', sessionSecret).update(value).digest('base64url');
function safeEqual(a, b) {
  const left = Buffer.from(String(a));
  const right = Buffer.from(String(b));
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}
function parseCookies(header = '') {
  const out = {};
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index <= 0) continue;
    const value = part.slice(index + 1).trim();
    try {
      out[part.slice(0, index).trim()] = decodeURIComponent(value);
    } catch {
      out[part.slice(0, index).trim()] = value;
    }
  }
  return out;
}
function isAdmin(req) {
  const token = parseCookies(req.headers.cookie).luna_admin || '';
  const [expires, signature] = token.split('.');
  if (!expires || !signature) return false;
  return Number(expires) > Date.now() && safeEqual(signature, sign(expires));
}
function requireAdmin(req, res, next) {
  if (!isAdmin(req)) return res.status(401).json({ error: 'unauthorized' });
  if (req.method !== 'GET' && req.headers['x-luna-admin'] !== '1') return res.status(403).json({ error: 'forbidden' });
  next();
}

// ---------- Обмеження частоти запитів ----------

const buckets = new Map();
function allow(key, max, windowMs) {
  const now = Date.now();
  const bucket = buckets.get(key);
  if (!bucket || bucket.reset < now) {
    buckets.set(key, { count: 1, reset: now + windowMs });
    return true;
  }
  bucket.count += 1;
  return bucket.count <= max;
}
setInterval(() => {
  const now = Date.now();
  for (const [key, bucket] of buckets) if (bucket.reset < now) buckets.delete(key);
}, 60_000).unref();

const clip = (value, max) => String(value ?? '').trim().slice(0, max);

// ---------- Застосунок ----------

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);

app.use((req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; img-src 'self' data: blob: https:; media-src 'self' blob: https:; frame-src 'self' https://www.youtube-nocookie.com; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; base-uri 'self'; form-action 'self'; frame-ancestors 'self'"
  );
  next();
});

app.get('/healthz', (req, res) => res.type('text').send('ok'));
app.use('/assets', express.static(path.join(PUBLIC_DIR, 'assets'), {
  maxAge: '1h',
  fallthrough: false,
  // Скрипти й стилі браузер перевіряє щоразу (швидко, через ETag), щоб після оновлення не лишалась стара версія.
  setHeaders: (res, file) => {
    if (/\.(js|css)$/.test(file)) res.setHeader('Cache-Control', 'no-cache');
  },
}));
app.use('/uploads', express.static(UPLOAD_DIR, { maxAge: '30d', fallthrough: false, index: false }));
app.get(['/admin', '/admin/'], (req, res) => {
  if (req.path === '/admin') return res.redirect(301, '/admin/');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  // Версія в адресах файлів: після оновлення сайту браузер не тримає стару адмінку в кеші.
  const html = fs.readFileSync(path.join(PUBLIC_DIR, 'admin', 'index.html'), 'utf8')
    .replace('admin.css"', `admin.css?v=${VERSION}"`)
    .replace('admin/app.js"', `admin/app.js?v=${VERSION}"`);
  res.type('html').send(html);
});

// Публічні форми приймають лише невеликі запити. Великий обсяг дозволено тільки для збереження даних з адмінки, після перевірки входу.
const json = express.json({ limit: '100kb' });
const bigJson = express.json({ limit: '25mb' });

// ---------- Сповіщення власнику в Telegram ----------

async function telegram(method, payload, token) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);
  try {
    const response = await fetch(`${TELEGRAM_API}/bot${token}/${method}`, {
      method: 'POST',
      signal: controller.signal,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = await response.json().catch(() => ({}));
    if (!data.ok) throw new Error(data.description || `telegram ${response.status}`);
    return data.result;
  } finally {
    clearTimeout(timer);
  }
}

const TELEGRAM_TOKEN = /^\d{5,}:[\w-]{30,}$/;
const TELEGRAM_API = String(process.env.TELEGRAM_API_BASE || 'https://api.telegram.org').replace(/\/+$/, '');
function notifyConfig() {
  const saved = state.private.notify || {};
  const token = process.env.TELEGRAM_BOT_TOKEN || saved.token || '';
  return {
    token: TELEGRAM_TOKEN.test(token) ? token : '',
    chatId: String(process.env.TELEGRAM_CHAT_ID || saved.chatId || '').trim(),
    orders: saved.orders !== false,
    messages: saved.messages !== false,
    envToken: Boolean(process.env.TELEGRAM_BOT_TOKEN),
  };
}

/** Надсилає власнику повідомлення й не затримує відповідь покупцю: помилка лише пишеться в журнал. */
function notifyOwner(kind, text) {
  const config = notifyConfig();
  if (!config.token || !config.chatId || !config[kind]) return;
  telegram('sendMessage', { chat_id: config.chatId, text: text.slice(0, 3900), disable_web_page_preview: true }, config.token).catch((error) => {
    console.error('[luna] telegram:', error.message);
  });
}

// ---------- Публічне API ----------

app.get('/api/public', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json(state.db);
});

app.post('/api/orders', json, async (req, res) => {
  if (!allow(`order:${req.ip}`, 8, 10 * 60_000)) return res.status(429).json({ error: 'too_many' });
  const body = req.body || {};
  const customer = body.customer || {};
  const delivery = body.delivery || {};
  const name = clip(customer.name, 120);
  const phone = clip(customer.phone, 40);
  const currency = CURRENCIES.includes(body.currency) ? body.currency : state.db.settings.baseCurrency || 'PLN';
  const lang = LANGS.includes(body.lang) ? body.lang : DEFAULT_LANG;
  if (name.length < 2 || phone.replace(/\D/g, '').length < 9) return res.status(400).json({ error: 'invalid_customer' });
  const items = [];
  for (const raw of Array.isArray(body.items) ? body.items.slice(0, 50) : []) {
    const product = state.db.products.find((item) => item.id === raw?.id);
    const qty = Math.min(99, Math.max(1, Number.parseInt(raw?.qty, 10) || 0));
    if (!product || !qty) continue;
    items.push({ id: product.id, name: product.name, pack: pick(product.pack, lang), qty, price: priceIn(product, currency, state.db.settings) });
  }
  if (!items.length) return res.status(400).json({ error: 'empty_order' });
  const order = {
    id: `o-${Date.now().toString(36)}${crypto.randomBytes(2).toString('hex')}`,
    number: `LN-${String(1001 + state.orders.length).padStart(5, '0')}`,
    status: 'new',
    createdAt: new Date().toISOString(),
    customer: { name, phone, email: clip(customer.email, 120) },
    delivery: { country: clip(delivery.country, 20), city: clip(delivery.city, 120), address: clip(delivery.address, 300) },
    payment: clip(body.payment, 20),
    comment: clip(body.comment, 1000),
    items,
    currency,
    lang,
    total: Math.round(items.reduce((sum, item) => sum + item.price * item.qty, 0) * 100) / 100,
  };
  state.orders.unshift(order);
  await storage.saveOrder(order, state.orders);
  notifyOwner('orders', [
    `🛒 Нове замовлення ${order.number}`,
    `${order.customer.name}, ${order.customer.phone}`,
    [order.delivery.city, order.delivery.address].filter(Boolean).join(', '),
    ...order.items.map((item) => `• ${item.name} × ${item.qty}: ${formatMoney(item.price * item.qty, currency, 'uk')}`),
    `Разом: ${formatMoney(order.total, currency, 'uk')}`,
    order.comment ? `Коментар: ${order.comment}` : '',
    `${siteUrlOf(req)}/admin/#/orders/${order.id}`,
  ].filter(Boolean).join('\n'));
  res.json({ number: order.number });
});

app.post('/api/messages', json, async (req, res) => {
  if (!allow(`message:${req.ip}`, 6, 10 * 60_000)) return res.status(429).json({ error: 'too_many' });
  const body = req.body || {};
  const message = {
    id: `m-${Date.now().toString(36)}${crypto.randomBytes(2).toString('hex')}`,
    createdAt: new Date().toISOString(),
    read: false,
    name: clip(body.name, 120),
    contact: clip(body.contact, 160),
    message: clip(body.message, 3000),
    lang: LANGS.includes(body.lang) ? body.lang : DEFAULT_LANG,
  };
  if (message.name.length < 2 || message.contact.length < 5 || message.message.length < 3) return res.status(400).json({ error: 'invalid_message' });
  state.messages.unshift(message);
  await storage.saveMessage(message, state.messages);
  notifyOwner('messages', `✉️ Нове повідомлення з сайту\n${message.name}, ${message.contact}\n\n${message.message}\n\n${siteUrlOf(req)}/admin/#/messages`);
  res.json({ ok: true });
});

// ---------- ШІ-консультант ----------

function assistantConfig() {
  const saved = state.private.assistant || {};
  // Змінні середовища мають пріоритет: так консультанта можна налаштувати прямо в Railway.
  const providerRaw = process.env.AI_PROVIDER || saved.provider;
  const provider = providerRaw === 'openai' ? 'openai' : 'anthropic';
  return {
    provider,
    model: process.env.AI_MODEL || saved.model || (provider === 'anthropic' ? 'claude-haiku-5-5' : 'gpt-4o-mini'),
    baseUrl: String(process.env.AI_BASE_URL || saved.baseUrl || 'https://api.openai.com/v1').replace(/\/+$/, ''),
    systemPrompt: saved.systemPrompt || '',
    dailyLimit: Number(saved.dailyLimit) || 300,
    apiKey: process.env.AI_API_KEY || saved.apiKey || '',
    envKey: Boolean(process.env.AI_API_KEY),
    imageModel: process.env.AI_IMAGE_MODEL || saved.imageModel || '',
    imageQuality: ['low', 'medium', 'high'].includes(saved.imageQuality) ? saved.imageQuality : 'medium',
  };
}

/** Доступ до моделі зображень: окремий ключ зі змінних середовища або ключ консультанта, якщо сервіс OpenAI. */
function imageConfig() {
  const config = assistantConfig();
  const ownKey = process.env.AI_IMAGE_API_KEY || '';
  const apiKey = ownKey || (config.provider === 'openai' ? config.apiKey : '');
  const baseUrl = String(process.env.AI_IMAGE_BASE_URL || (ownKey ? 'https://api.openai.com/v1' : config.baseUrl)).replace(/\/+$/, '');
  // Якщо власник не вказав модель сам, беремо найновішу й маємо запасні на випадок, коли вона ще недоступна для ключа.
  return { apiKey, baseUrl, models: config.imageModel ? [config.imageModel] : STUDIO_MODELS, quality: config.imageQuality };
}
const STUDIO_MODELS = ['gpt-image-2.6-sunburst', 'gpt-image-2.5-sunburst', 'gpt-image-2'];

function assistantSystemPrompt(config, lang) {
  const db = state.db;
  const s = db.settings;
  const cur = s.currencyByLanguage?.[lang] || s.baseCurrency || 'PLN';
  const catalog = db.products
    .map((p) => {
      const cat = db.categories.find((item) => item.id === p.categoryId);
      return `- ${p.name} (${pick(p.pack, lang)}), ${formatMoney(priceIn(p, cur, s), cur, lang)}, ${cat ? pick(cat.name, lang) : ''}. ${pick(p.short, lang)}. ${pick(p.usage, lang)} ${pick(p.warnings, lang)}${p.inStock ? '' : ' (out of stock)'}`;
    })
    .join('\n');
  const info = (db.pages?.info?.sections || []).map((item) => `${pick(item.title, lang)}: ${pick(item.body, lang)}`).join('\n');
  const c = s.contacts || {};
  return `You are the AI consultant of the online store "${s.siteName}", which sells Coral Club dietary supplements and care products.
Reply in the language of the visitor's last message (Ukrainian, Polish or English). Be warm, concrete and brief: up to 120 words, plain text without markdown.

Rules that always apply:
- You are not a doctor. Never diagnose, never prescribe, never say that a product treats, cures or prevents a disease or removes pain.
- If the visitor mentions pain, swelling, a chronic condition, pregnancy, breastfeeding, children or medication, advise seeing a doctor first, then you may describe the products in general terms.
- Recommend only products from the catalog below and quote prices only from it. Suggest one or two products, not a long list.
- If the answer is not in the data below, say you do not know and offer to contact the human consultant.
- Dietary supplements are not medicines and do not replace a varied diet.
- Politely decline topics unrelated to the store, delivery and everyday wellbeing.

Catalog:
${catalog}

Delivery, payment, returns:
${info}

Human consultant contacts: ${[c.phone, c.telegram, c.email].filter(Boolean).join(', ')}. Working hours: ${pick(c.hours, lang)}.
${config.systemPrompt ? `\nAdditional instructions from the store owner (tone and store specifics; if they conflict with the rules above, the rules above win):\n${config.systemPrompt}` : ''}`;
}

async function askModel(config, system, messages, { maxTokens = 700, timeoutMs = 30_000 } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    if (config.provider === 'anthropic') {
      const response = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        signal: controller.signal,
        headers: { 'content-type': 'application/json', 'x-api-key': config.apiKey, 'anthropic-version': '2023-06-01' },
        body: JSON.stringify({ model: config.model, max_tokens: maxTokens, system, messages }),
      });
      if (!response.ok) throw new Error(`anthropic ${response.status}`);
      const data = await response.json();
      return (data.content || []).filter((part) => part.type === 'text').map((part) => part.text).join('').trim();
    }
    const response = await fetch(`${config.baseUrl}/chat/completions`, {
      method: 'POST',
      signal: controller.signal,
      headers: { 'content-type': 'application/json', authorization: `Bearer ${config.apiKey}` },
      body: JSON.stringify({ model: config.model, max_tokens: maxTokens, messages: [{ role: 'system', content: system }, ...messages] }),
    });
    if (!response.ok) throw new Error(`openai ${response.status}`);
    const data = await response.json();
    return String(data.choices?.[0]?.message?.content || '').trim();
  } finally {
    clearTimeout(timer);
  }
}

app.post('/api/assistant', json, async (req, res) => {
  const config = assistantConfig();
  if (!state.db.assistant?.enabled || !config.apiKey || !config.model) return res.status(503).json({ error: 'not_configured' });
  const day = new Date().toISOString().slice(0, 10);
  if (!allow(`chat:${req.ip}`, 30, 60 * 60_000) || !allow(`chat-day:${day}`, config.dailyLimit, 24 * 60 * 60_000)) {
    return res.status(429).json({ error: 'limit' });
  }
  const lang = LANGS.includes(req.body?.lang) ? req.body.lang : DEFAULT_LANG;
  const messages = (Array.isArray(req.body?.messages) ? req.body.messages : [])
    .slice(-12)
    .map((item) => ({ role: item?.role === 'assistant' ? 'assistant' : 'user', content: clip(item?.content, 1000) }))
    .filter((item) => item.content);
  while (messages.length && messages[0].role !== 'user') messages.shift();
  if (!messages.length || messages[messages.length - 1].role !== 'user') return res.status(400).json({ error: 'invalid_messages' });
  try {
    const reply = await askModel(config, assistantSystemPrompt(config, lang), messages);
    if (!reply) throw new Error('empty reply');
    res.json({ reply });
  } catch (error) {
    console.error('[luna] assistant error:', error.message);
    res.status(502).json({ error: 'assistant_failed' });
  }
});

// ---------- API адмінки ----------

app.get('/api/admin/session', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json({ authenticated: isAdmin(req), mode: 'server', version: VERSION });
});

app.post('/api/admin/login', json, (req, res) => {
  if (!allow(`login:${req.ip}`, 8, 10 * 60_000)) return res.status(429).json({ error: 'too_many' });
  if (!safeEqual(req.body?.password || '', adminPassword)) return res.status(401).json({ error: 'wrong_password' });
  const expires = String(Date.now() + SESSION_DAYS * 24 * 60 * 60_000);
  const secure = req.secure ? '; Secure' : '';
  res.setHeader('Set-Cookie', `luna_admin=${expires}.${sign(expires)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${SESSION_DAYS * 24 * 60 * 60}${secure}`);
  res.json({ ok: true });
});

app.post('/api/admin/logout', (req, res) => {
  res.setHeader('Set-Cookie', 'luna_admin=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0');
  res.json({ ok: true });
});

function adminNotifyView() {
  const config = notifyConfig();
  return { hasToken: Boolean(config.token), envToken: config.envToken, chatId: config.chatId, orders: config.orders, messages: config.messages };
}

function adminAssistantView() {
  const config = assistantConfig();
  return { provider: config.provider, model: config.model, baseUrl: config.baseUrl, systemPrompt: config.systemPrompt, dailyLimit: config.dailyLimit, hasKey: Boolean(config.apiKey), envKey: config.envKey, imageModel: config.imageModel, imageModelDefault: STUDIO_MODELS[0], imageQuality: config.imageQuality, imageReady: Boolean(imageConfig().apiKey) };
}

app.get('/api/admin/state', requireAdmin, (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json({ db: state.db, orders: state.orders, messages: state.messages, rev: state.rev, assistant: adminAssistantView(), notify: adminNotifyView(), limits: { videoMb: Math.round(MAX_VIDEO_BYTES / 1024 / 1024) } });
});

function isValidDb(db) {
  return Boolean(
    db && typeof db === 'object' && db.settings && typeof db.settings === 'object' && db.home && db.pages &&
      Array.isArray(db.categories) && Array.isArray(db.products) && Array.isArray(db.articles ?? []) &&
      db.products.every((item) => item && typeof item.id === 'string' && typeof item.slug === 'string' && item.slug) &&
      db.categories.every((item) => item && typeof item.id === 'string' && typeof item.slug === 'string' && item.slug)
  );
}

app.put('/api/admin/db', requireAdmin, bigJson, async (req, res) => {
  const { db, rev } = req.body || {};
  if (Number(rev) !== state.rev) return res.status(409).json({ error: 'stale', rev: state.rev });
  if (!isValidDb(db)) return res.status(400).json({ error: 'invalid_db' });
  db.articles = db.articles || [];
  await snapshot();
  await replaceDb(db);
  res.json({ rev: state.rev });
});

// Історія змін: перед збереженням попередня версія відкладається, щоб помилку можна було відкотити.
// Знімок робиться не частіше, ніж раз на 10 хвилин, тому серія правок за один раз дає одну версію «як було до».
let lastSnapshotAt = 0;
async function snapshot(force = false) {
  if (!force && Date.now() - lastSnapshotAt < 10 * 60_000) return;
  lastSnapshotAt = Date.now();
  try {
    await storage.addHistory(state.db);
  } catch (error) {
    console.error('[luna] history:', error.message);
  }
}

async function replaceDb(db) {
  state.db = db;
  state.rev += 1;
  state.private.rev = state.rev;
  setTextOverrides(state.db.settings?.uiText);
  await storage.saveDb(state.db);
  await storage.savePrivate(state.private);
}

app.get('/api/admin/history', requireAdmin, async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.json({ items: await storage.listHistory() });
});

app.post('/api/admin/history/:id/restore', requireAdmin, async (req, res) => {
  const db = await storage.getHistory(req.params.id);
  if (!isValidDb(db)) return res.status(404).json({ error: 'not_found' });
  await snapshot(true);
  await replaceDb(db);
  res.json({ db: state.db, rev: state.rev });
});

// Автопереклад текстів з української через ту саму модель, що й консультант.
const LANGUAGE_NAMES = { pl: 'Polish', en: 'English' };
app.post('/api/admin/translate', requireAdmin, bigJson, async (req, res) => {
  const config = assistantConfig();
  if (!config.apiKey || !config.model) return res.status(503).json({ error: 'not_configured' });
  if (!allow('translate', 200, 60 * 60_000)) return res.status(429).json({ error: 'limit' });
  const to = LANGUAGE_NAMES[req.body?.to] ? req.body.to : '';
  const source = req.body?.texts;
  if (!to || !source || typeof source !== 'object') return res.status(400).json({ error: 'invalid_request' });
  const entries = Object.entries(source)
    .filter(([, value]) => typeof value === 'string' && value.trim())
    .slice(0, 300)
    .map(([key, value]) => [key, value.slice(0, 12_000)]);
  const batches = [];
  let batch = [];
  let size = 0;
  for (const entry of entries) {
    if (batch.length && size + entry[1].length > 5000) {
      batches.push(batch);
      batch = [];
      size = 0;
    }
    batch.push(entry);
    size += entry[1].length;
  }
  if (batch.length) batches.push(batch);
  const system = `You translate website content of an online store for food supplements from Ukrainian into ${LANGUAGE_NAMES[to]}.
The user sends a JSON object. Reply with ONLY a JSON object that has exactly the same keys and the translated strings as values.
Rules: keep the meaning and tone, natural ${LANGUAGE_NAMES[to]} for a shop website. Keep line breaks, list lines that start with "- ", **bold** markers and [text](url) links (translate the text, keep the url). Do not translate product and brand names (Coral Club, Luna, product names in Latin letters), numbers, units or placeholders in curly braces like {n}. Do not add or remove information and do not add health claims.`;
  const texts = {};
  try {
    for (const part of batches) {
      const payload = Object.fromEntries(part.map(([, value], index) => [`t${index}`, value]));
      const reply = await askModel(config, system, [{ role: 'user', content: JSON.stringify(payload) }], { maxTokens: 4000, timeoutMs: 90_000 });
      const parsed = JSON.parse(reply.slice(reply.indexOf('{'), reply.lastIndexOf('}') + 1));
      part.forEach(([key], index) => {
        const value = parsed[`t${index}`];
        if (typeof value === 'string' && value.trim()) texts[key] = value;
      });
    }
    res.json({ texts });
  } catch (error) {
    console.error('[luna] translate error:', error.message);
    res.status(502).json({ error: 'translate_failed', texts });
  }
});

// ---------- Студійне фото ----------
// Власник завантажує кілька знімків товару, модель зображень прибирає фон і ставить товар у студійну сцену.
// Генерація триває до двох хвилин, тому запит лише запускає завдання, а адмінка питає про готовність.

const STUDIO_BACKGROUNDS = {
  catalog: 'a low round glossy white plinth in front of a seamless studio backdrop with a smooth vertical gradient from saturated royal blue at the top to pale icy blue at the bottom',
  white: 'a seamless pure white studio background with a soft contact shadow under the product',
  beige: 'a low round matte plinth in front of a seamless warm beige studio backdrop',
  grey: 'a seamless light grey studio backdrop with a soft floor shadow',
  dark: 'a low round dark plinth in front of a seamless deep navy studio backdrop with a subtle rim light',
};

function studioPrompt(background, count) {
  let scene = STUDIO_BACKGROUNDS[background] || STUDIO_BACKGROUNDS.catalog;
  if (background === 'site') {
    const palette = normalizeDesign(state.db.settings?.design || {}).light;
    scene = `a low round glossy white plinth in front of a seamless studio backdrop with a smooth vertical gradient in the brand colour ${palette.accent} at the top fading to the very light tone ${palette.tint} at the bottom`;
  }
  return [
    `Create a professional e-commerce studio photo of the product shown in the input image${count > 1 ? 's' : ''}.`,
    count > 1 ? 'Image 1 is the main reference for the product. The other images show the same product from other sides and its label up close; use them only to reproduce the product accurately.' : '',
    'Change only the surroundings: replace the background and the surface the product stands on.',
    'Keep the product itself exactly as photographed: the same packaging shape, proportions, materials, colours, cap, label layout, logo and every word, letter and number on the label. Preserve product geometry and label legibility exactly. Do not redesign, translate, rewrite, correct or invent any text. Do not add or remove any part of the packaging.',
    'Remove hands, the table, room reflections and clutter.',
    `Show the product once, standing upright in the centre on ${scene}. If image 1 shows a set of several items sold together, keep the whole set.`,
    'Lighting: soft diffused studio light from the upper left, a gentle natural shadow, clean highlights, true colours.',
    'Composition: square frame, straight-on view from slightly above eye level, the whole product visible with generous empty space on every side, sharp focus on the label.',
    'Do not add text, watermarks, logos, props, people or additional products.',
  ].filter(Boolean).join('\n');
}

function studioUsage() {
  const day = new Date().toISOString().slice(0, 10);
  const usage = state.private.studioUsage?.day === day ? state.private.studioUsage : { day, count: 0 };
  state.private.studioUsage = usage;
  return usage;
}
const studioLimit = () => Math.max(1, Number(process.env.STUDIO_DAILY_LIMIT) || 40);

/** Пояснює відмову сервісу зображень так, щоб адмінка підказала, що робити далі. */
function studioReason(status, error) {
  const text = `${error?.code || ''} ${error?.type || ''} ${error?.message || ''}`.toLowerCase();
  if (status === 401 || /invalid_api_key|incorrect api key/.test(text)) return 'key';
  if (/verif/.test(text)) return 'verify';
  if (/insufficient_quota|billing|current quota|credit balance/.test(text)) return 'balance';
  if (/moderation|safety|content_policy|content policy/.test(text)) return 'blocked';
  if (status === 404 || /model_not_found|does not exist|not have access to/.test(text)) return 'model';
  if (status === 429) return 'busy';
  if (status === 403) return 'access';
  if (status >= 500) return 'upstream';
  return 'unknown';
}

const STUDIO_OPTIONS = {
  full: (quality) => ({ size: '1024x1024', quality, output_format: 'webp', output_compression: 90 }),
  basic: () => ({ size: '1024x1024' }),
  bare: () => ({}),
};

async function studioRequest(config, model, images, prompt, mode, asJson) {
  const options = STUDIO_OPTIONS[mode](config.quality);
  const headers = { authorization: `Bearer ${config.apiKey}` };
  let body;
  if (asJson) {
    headers['content-type'] = 'application/json';
    body = JSON.stringify({ model, prompt, images: images.map((item) => ({ image_url: `data:${item.type};base64,${item.buffer.toString('base64')}` })), ...options });
  } else {
    body = new FormData();
    body.set('model', model);
    body.set('prompt', prompt);
    for (const [key, value] of Object.entries(options)) body.set(key, String(value));
    const field = images.length > 1 ? 'image[]' : 'image';
    images.forEach((item, index) => body.append(field, new Blob([item.buffer], { type: item.type }), `photo-${index + 1}.${item.ext}`));
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 240_000);
  try {
    const response = await fetch(`${config.baseUrl}/images/edits`, { method: 'POST', signal: controller.signal, headers, body });
    const data = await response.json().catch(() => ({}));
    return { status: response.status, data };
  } finally {
    clearTimeout(timer);
  }
}

/** Пробує моделі по черзі. Повторює запит лише після відмови на перевірці параметрів, тобто коли фото ще не створювалось і гроші не списано. */
async function studioGenerate(config, images, prompt) {
  let last = { status: 0, data: {} };
  for (const model of config.models) {
    for (const [mode, asJson] of [['full', false], ['basic', false], ['full', true], ['bare', false]]) {
      last = await studioRequest(config, model, images, prompt, mode, asJson);
      const b64 = last.data?.data?.[0]?.b64_json;
      if (last.status === 200 && b64) return { b64, model };
      const paramProblem = [400, 415, 422].includes(last.status) && studioReason(last.status, last.data?.error) === 'unknown';
      if (!paramProblem) break;
    }
    if (studioReason(last.status, last.data?.error) !== 'model') break;
  }
  const error = new Error(String(last.data?.error?.message || `HTTP ${last.status}`).slice(0, 300));
  error.reason = last.status === 200 ? 'unknown' : studioReason(last.status, last.data?.error);
  error.upstream = last.status;
  throw error;
}

const studioJobs = new Map();
setInterval(() => {
  const old = Date.now() - 30 * 60_000;
  for (const [id, job] of studioJobs) if (job.startedAt < old) studioJobs.delete(id);
}, 5 * 60_000).unref();

async function runStudioJob(job, config, images, background) {
  try {
    const { b64, model } = await studioGenerate(config, images, studioPrompt(background, images.length));
    const buffer = Buffer.from(b64, 'base64');
    const ext = ['webp', 'png', 'jpg'].find((type) => looksLikeMedia(buffer, type));
    if (!ext || buffer.length > 20 * 1024 * 1024) throw Object.assign(new Error('unexpected image data'), { reason: 'unknown' });
    const name = `${Date.now().toString(36)}-studio-${crypto.randomBytes(4).toString('hex')}.${ext}`;
    await fsp.writeFile(path.join(UPLOAD_DIR, name), buffer);
    studioUsage().count += 1;
    storage.savePrivate(state.private).catch(() => {});
    Object.assign(job, { status: 'done', url: `uploads/${name}`, model });
  } catch (error) {
    const reason = error.name === 'AbortError' ? 'timeout' : error.reason || 'network';
    console.error('[luna] studio error:', reason, error.upstream || '', error.message);
    Object.assign(job, { status: 'failed', reason, detail: String(error.message || '').slice(0, 300) });
  }
}

app.post('/api/admin/studio', requireAdmin, bigJson, (req, res) => {
  const config = imageConfig();
  if (!config.apiKey) return res.status(503).json({ error: 'not_configured' });
  const limit = studioLimit();
  if (studioUsage().count >= limit) return res.status(429).json({ error: 'limit', limit });
  if ([...studioJobs.values()].filter((job) => job.status === 'working').length >= 2) return res.status(429).json({ error: 'busy' });
  if (!allow('studio', 30, 60 * 60_000)) return res.status(429).json({ error: 'hour_limit' });
  const images = [];
  for (const item of Array.isArray(req.body?.images) ? req.body.images.slice(0, 4) : []) {
    const match = typeof item === 'string' && item.length < 9_000_000 ? /^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/=]+)$/.exec(item) : null;
    if (!match) continue;
    const ext = match[1] === 'jpeg' ? 'jpg' : match[1];
    const buffer = Buffer.from(match[2], 'base64');
    if (looksLikeMedia(buffer, ext)) images.push({ buffer, ext, type: `image/${match[1]}` });
  }
  if (!images.length) return res.status(400).json({ error: 'no_images' });
  const background = typeof req.body?.background === 'string' ? req.body.background : 'catalog';
  const id = crypto.randomBytes(8).toString('hex');
  const job = { status: 'working', startedAt: Date.now() };
  studioJobs.set(id, job);
  runStudioJob(job, config, images, background);
  res.status(202).json({ id });
});

app.get('/api/admin/studio/:id', requireAdmin, (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  const job = studioJobs.get(req.params.id);
  if (!job) return res.status(404).json({ error: 'not_found' });
  res.json({ status: job.status, url: job.url || '', reason: job.reason || '', detail: job.detail || '', left: Math.max(0, studioLimit() - studioUsage().count) });
});

app.put('/api/admin/notify', requireAdmin, json, async (req, res) => {
  const body = req.body || {};
  const current = state.private.notify || {};
  const next = { token: current.token || '', chatId: clip(body.chatId, 40).replace(/[^\d@\w-]/g, ''), orders: body.orders !== false, messages: body.messages !== false };
  if (typeof body.token === 'string' && body.token.trim()) {
    if (!TELEGRAM_TOKEN.test(body.token.trim())) return res.status(400).json({ error: 'invalid_token' });
    next.token = body.token.trim();
  }
  if (body.clearToken === true) next.token = '';
  state.private.notify = next;
  await storage.savePrivate(state.private);
  res.json({ notify: adminNotifyView() });
});

// Знаходить чат: власник пише боту будь-яке повідомлення, і сервер бере звідти номер чату.
app.post('/api/admin/notify/detect', requireAdmin, async (req, res) => {
  const config = notifyConfig();
  if (!config.token) return res.status(400).json({ error: 'no_token' });
  try {
    const updates = await telegram('getUpdates', { limit: 20, allowed_updates: ['message'] }, config.token);
    const chat = updates.map((item) => item.message?.chat).filter(Boolean).pop();
    if (!chat) return res.status(404).json({ error: 'no_chat' });
    res.json({ chatId: String(chat.id), name: [chat.first_name, chat.last_name].filter(Boolean).join(' ') || chat.title || chat.username || '' });
  } catch (error) {
    res.status(502).json({ error: 'telegram_failed', detail: String(error.message).slice(0, 200) });
  }
});

app.post('/api/admin/notify/test', requireAdmin, async (req, res) => {
  const config = notifyConfig();
  if (!config.token || !config.chatId) return res.status(400).json({ error: 'not_configured' });
  try {
    await telegram('sendMessage', { chat_id: config.chatId, text: `✅ Сповіщення з сайту ${state.db.settings.siteName || 'Luna'} працюють. Сюди приходитимуть нові замовлення й повідомлення.` }, config.token);
    res.json({ ok: true });
  } catch (error) {
    res.status(502).json({ error: 'telegram_failed', detail: String(error.message).slice(0, 200) });
  }
});

app.put('/api/admin/assistant', requireAdmin, json, async (req, res) => {
  const body = req.body || {};
  const current = state.private.assistant || {};
  const next = {
    provider: body.provider === 'openai' ? 'openai' : 'anthropic',
    model: clip(body.model, 80),
    baseUrl: clip(body.baseUrl, 200),
    systemPrompt: clip(body.systemPrompt, 6000),
    dailyLimit: Math.min(5000, Math.max(1, Number.parseInt(body.dailyLimit, 10) || 300)),
    apiKey: current.apiKey || '',
    imageModel: typeof body.imageModel !== 'string' ? current.imageModel || '' : /^[\w.:-]{3,80}$/.test(body.imageModel.trim()) ? body.imageModel.trim() : body.imageModel.trim() ? current.imageModel || '' : '',
    imageQuality: ['low', 'medium', 'high'].includes(body.imageQuality) ? body.imageQuality : current.imageQuality || 'medium',
  };
  if (typeof body.apiKey === 'string' && body.apiKey.trim()) next.apiKey = body.apiKey.trim().slice(0, 400);
  if (body.clearKey === true) next.apiKey = '';
  state.private.assistant = next;
  await storage.savePrivate(state.private);
  res.json({ assistant: adminAssistantView() });
});

const ORDER_STATUSES = ['new', 'processing', 'shipped', 'done', 'cancelled'];
app.patch('/api/admin/orders/:id', requireAdmin, json, async (req, res) => {
  const order = state.orders.find((item) => item.id === req.params.id);
  if (!order) return res.status(404).json({ error: 'not_found' });
  if (ORDER_STATUSES.includes(req.body?.status)) order.status = req.body.status;
  if (typeof req.body?.note === 'string') order.note = clip(req.body.note, 2000);
  await storage.saveOrder(order, state.orders);
  res.json({ order });
});
app.delete('/api/admin/orders/:id', requireAdmin, async (req, res) => {
  state.orders = state.orders.filter((item) => item.id !== req.params.id);
  await storage.deleteOrder(req.params.id, state.orders);
  res.json({ ok: true });
});
app.patch('/api/admin/messages/:id', requireAdmin, json, async (req, res) => {
  const message = state.messages.find((item) => item.id === req.params.id);
  if (!message) return res.status(404).json({ error: 'not_found' });
  if (typeof req.body?.read === 'boolean') message.read = req.body.read;
  await storage.saveMessage(message, state.messages);
  res.json({ message });
});
app.delete('/api/admin/messages/:id', requireAdmin, async (req, res) => {
  state.messages = state.messages.filter((item) => item.id !== req.params.id);
  await storage.deleteMessage(req.params.id, state.messages);
  res.json({ ok: true });
});

const IMAGE_TYPES = { 'image/webp': 'webp', 'image/jpeg': 'jpg', 'image/png': 'png' };
const VIDEO_TYPES = { 'video/mp4': 'mp4', 'video/webm': 'webm', 'video/quicktime': 'mov' };

// Перевірка перших байтів файлу: тип із заголовка запиту може бути будь-яким.
function looksLikeMedia(buffer, ext) {
  if (ext === 'png') return buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  if (ext === 'jpg') return buffer[0] === 0xff && buffer[1] === 0xd8;
  if (ext === 'webp') return buffer.subarray(0, 4).toString() === 'RIFF' && buffer.subarray(8, 12).toString() === 'WEBP';
  if (ext === 'mp4' || ext === 'mov') return buffer.subarray(4, 8).toString() === 'ftyp';
  if (ext === 'webm') return buffer.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]));
  return false;
}

app.post('/api/admin/upload', requireAdmin, async (req, res) => {
  const type = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
  const isVideo = type in VIDEO_TYPES;
  const ext = IMAGE_TYPES[type] || VIDEO_TYPES[type];
  if (!ext) return res.status(415).json({ error: 'unsupported_type' });
  const limit = isVideo ? MAX_VIDEO_BYTES : MAX_IMAGE_BYTES;
  const name = `${Date.now().toString(36)}-${crypto.randomBytes(5).toString('hex')}.${ext}`;
  const target = path.join(UPLOAD_DIR, name);
  let size = 0;
  const guard = new Transform({
    transform(chunk, encoding, callback) {
      size += chunk.length;
      callback(size > limit ? new Error('too_large') : null, chunk);
    },
  });
  try {
    await pipeline(req, guard, fs.createWriteStream(target));
    const handle = await fsp.open(target, 'r');
    const head = Buffer.alloc(16);
    await handle.read(head, 0, 16, 0);
    await handle.close();
    if (!looksLikeMedia(head, ext)) throw new Error('wrong_content');
    res.json({ url: `uploads/${name}`, size });
  } catch (error) {
    await fsp.rm(target, { force: true });
    const code = error.message === 'too_large' ? 413 : 400;
    res.status(code).json({ error: error.message === 'too_large' ? 'too_large' : 'bad_file', limitMb: Math.round(limit / 1024 / 1024) });
  }
});

app.use('/api', (req, res) => res.status(404).json({ error: 'not_found' }));

// ---------- Службові файли для пошуковиків ----------

const siteUrlOf = (req) => SITE_URL || `${req.protocol}://${req.get('host')}`;

app.get('/robots.txt', (req, res) => {
  res.type('text').send(`User-agent: *\nAllow: /\nDisallow: /admin/\nDisallow: /api/\nDisallow: /cart\nDisallow: /pl/cart\nDisallow: /en/cart\n\nSitemap: ${siteUrlOf(req)}/sitemap.xml\n`);
});

app.get('/sitemap.xml', (req, res) => {
  const base = siteUrlOf(req);
  const routes = [
    { name: 'home' }, { name: 'catalog' }, { name: 'articles' }, { name: 'about' }, { name: 'info' }, { name: 'contacts' },
    ...state.db.categories.map((item) => ({ name: 'catalog', query: { cat: item.slug } })),
    ...state.db.products.map((item) => ({ name: 'product', slug: item.slug })),
    ...(state.db.articles || []).filter((item) => item.published !== false).map((item) => ({ name: 'article', slug: item.slug })),
    ...(state.db.pages?.custom || []).filter((item) => item.published !== false && item.slug).map((item) => ({ name: 'custom', slug: item.slug })),
  ];
  const xml = (value) => String(value).replace(/&/g, '&amp;').replace(/</g, '&lt;');
  const locate = (route, lang) => {
    const urls = buildUrls('/', false, lang);
    if (route.name === 'catalog') return urls.catalog(route.query || {});
    if (route.name === 'product') return urls.product(route.slug);
    if (route.name === 'articles') return urls.articles();
    if (route.name === 'article') return urls.article(route.slug);
    if (route.name === 'custom') return urls.custom(route.slug);
    return route.name === 'home' ? urls.home() : urls.page(route.name);
  };
  const entries = routes.flatMap((route) =>
    LANGS.map(
      (lang) => `<url><loc>${xml(base + locate(route, lang))}</loc>${LANGS.map((alt) => `<xhtml:link rel="alternate" hreflang="${alt}" href="${xml(base + locate(route, alt))}"/>`).join('')}</url>`
    )
  );
  res.type('application/xml').send(`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">\n${entries.join('\n')}\n</urlset>\n`);
});

app.get('/llms.txt', (req, res) => {
  const base = siteUrlOf(req);
  const s = state.db.settings;
  const urls = buildUrls('/', false, 'en');
  const lines = [
    `# ${s.siteName}`,
    '',
    `> ${pick(s.seo?.description, 'en')}`,
    '',
    '## Pages',
    `- [Catalog](${base}${urls.catalog()})`,
    `- [Knowledge](${base}${urls.articles()})`,
    `- [About](${base}${urls.page('about')})`,
    `- [Delivery and payment](${base}${urls.page('info')})`,
    `- [Contact](${base}${urls.page('contacts')})`,
    '',
    '## Products',
    ...state.db.products.map((item) => `- [${item.name}](${base}${urls.product(item.slug)}): ${pick(item.short, 'en')}`),
    '',
  ];
  res.type('text/plain; charset=utf-8').send(lines.join('\n'));
});

// ---------- Сторінки ----------

const SIMPLE_PAGES = new Set(['catalog', 'articles', 'about', 'info', 'contacts', 'cart']);

function resolveRoute(segments, query) {
  const text = (value) => (typeof value === 'string' ? value.slice(0, 120) : '');
  const [first, second, ...rest] = segments;
  if (!first) return { name: 'home' };
  if (rest.length) return { name: 'notfound' };
  if (first === 'product' && second) return { name: 'product', slug: second };
  if (first === 'articles' && second) return { name: 'article', slug: second };
  if (first === 'page' && second) return { name: 'custom', slug: second };
  if (second) return { name: 'notfound' };
  if (first === 'catalog') return { name: 'catalog', query: { cat: text(query.cat), q: text(query.q), sort: text(query.sort), page: text(query.page) } };
  if (SIMPLE_PAGES.has(first)) return { name: first };
  return { name: 'notfound' };
}

app.get('*', (req, res) => {
  let segments = req.path.split('/').filter(Boolean).map((part) => {
    try {
      return decodeURIComponent(part);
    } catch {
      return part;
    }
  });
  let lang = DEFAULT_LANG;
  if (LANGS.includes(segments[0])) {
    lang = segments[0];
    segments = segments.slice(1);
    if (lang === DEFAULT_LANG) return res.redirect(301, `/${segments.join('/')}`);
    if (!segments.length && !req.path.endsWith('/')) return res.redirect(301, `/${lang}/`);
  }
  if (segments.length && req.path.endsWith('/')) {
    const search = req.originalUrl.includes('?') ? req.originalUrl.slice(req.originalUrl.indexOf('?')) : '';
    return res.redirect(301, req.path.replace(/\/+$/, '') + search);
  }
  const route = resolveRoute(segments, req.query);
  const ctx = createCtx({ mode: 'server', base: '/', lang, db: state.db, siteUrl: siteUrlOf(req), route, version: VERSION });
  const page = renderPage(ctx);
  res.status(page.status).setHeader('Cache-Control', 'no-cache');
  res.type('html').send(renderDocument(ctx, page));
});

app.use((error, req, res, next) => {
  if (error?.status === 404 || error?.code === 'ENOENT') return res.status(404).type('text').send('Not found');
  if (error?.type === 'entity.too.large') return res.status(413).json({ error: 'too_large' });
  console.error('[luna] error:', error);
  if (res.headersSent) return next(error);
  res.status(500).type('text').send('Server error');
});

loadState()
  .then(() => {
    app.listen(PORT, '0.0.0.0', () => {
      console.log(`[luna] http://localhost:${PORT}  дані: ${DATA_DIR}`);
    });
  })
  .catch((error) => {
    console.error('[luna] Не вдалося відкрити сховище даних:', error.message);
    process.exit(1);
  });
