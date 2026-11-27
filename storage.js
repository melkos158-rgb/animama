// Сховище даних. Якщо задано DATABASE_URL, дані лежать у PostgreSQL:
//   luna_kv       — товари й тексти сайту (db) та службові налаштування (private);
//   luna_orders   — замовлення, по рядку на кожне;
//   luna_messages — повідомлення з форми контактів.
// Без DATABASE_URL усе зберігається у JSON-файлах у DATA_DIR, як раніше.

import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

class FileStore {
  constructor(dir) {
    this.kind = 'files';
    this.files = {
      db: path.join(dir, 'db.json'),
      orders: path.join(dir, 'orders.json'),
      messages: path.join(dir, 'messages.json'),
      private: path.join(dir, 'private.json'),
    };
    this.queue = Promise.resolve();
  }

  async load() {
    return {
      db: readJson(this.files.db, null),
      orders: readJson(this.files.orders, []),
      messages: readJson(this.files.messages, []),
      private: readJson(this.files.private, {}),
    };
  }

  write(name, value) {
    const file = this.files[name];
    this.queue = this.queue
      .catch(() => {})
      .then(async () => {
        const tmp = `${file}.${crypto.randomBytes(4).toString('hex')}.tmp`;
        await fsp.writeFile(tmp, JSON.stringify(value, null, 2));
        await fsp.rename(tmp, file);
      });
    return this.queue;
  }

  saveDb(db) { return this.write('db', db); }
  savePrivate(value) { return this.write('private', value); }
  saveOrder(order, all) { return this.write('orders', all); }
  deleteOrder(id, all) { return this.write('orders', all); }
  saveMessage(message, all) { return this.write('messages', all); }
  deleteMessage(id, all) { return this.write('messages', all); }
}

class PgStore {
  constructor(url) {
    this.kind = 'postgres';
    this.url = url;
  }

  async connect() {
    const { default: pg } = await import('pg');
    const local = /localhost|127\.0\.0\.1|\.railway\.internal/.test(this.url);
    this.pool = new pg.Pool({ connectionString: this.url, max: 5, ssl: local ? false : { rejectUnauthorized: false } });
    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS luna_kv (key text PRIMARY KEY, value jsonb NOT NULL, updated_at timestamptz NOT NULL DEFAULT now());
      CREATE TABLE IF NOT EXISTS luna_orders (id text PRIMARY KEY, created_at timestamptz NOT NULL, data jsonb NOT NULL);
      CREATE TABLE IF NOT EXISTS luna_messages (id text PRIMARY KEY, created_at timestamptz NOT NULL, data jsonb NOT NULL);
    `);
  }

  async load() {
    const kv = await this.pool.query('SELECT key, value FROM luna_kv');
    const map = Object.fromEntries(kv.rows.map((row) => [row.key, row.value]));
    const orders = await this.pool.query('SELECT data FROM luna_orders ORDER BY created_at DESC');
    const messages = await this.pool.query('SELECT data FROM luna_messages ORDER BY created_at DESC');
    return { db: map.db || null, orders: orders.rows.map((row) => row.data), messages: messages.rows.map((row) => row.data), private: map.private || {} };
  }

  setKey(key, value) {
    return this.pool.query('INSERT INTO luna_kv (key, value, updated_at) VALUES ($1, $2, now()) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()', [key, JSON.stringify(value)]);
  }

  saveDb(db) { return this.setKey('db', db); }
  savePrivate(value) { return this.setKey('private', value); }

  saveRow(table, record) {
    return this.pool.query(`INSERT INTO ${table} (id, created_at, data) VALUES ($1, $2, $3) ON CONFLICT (id) DO UPDATE SET data = EXCLUDED.data`, [record.id, record.createdAt || new Date().toISOString(), JSON.stringify(record)]);
  }

  saveOrder(order) { return this.saveRow('luna_orders', order); }
  deleteOrder(id) { return this.pool.query('DELETE FROM luna_orders WHERE id = $1', [id]); }
  saveMessage(message) { return this.saveRow('luna_messages', message); }
  deleteMessage(id) { return this.pool.query('DELETE FROM luna_messages WHERE id = $1', [id]); }
}

/**
 * Відкриває сховище й повертає його разом із даними.
 * Під час першого підключення бази переносить у неї дані з JSON-файлів (якщо вони вже були на диску).
 */
export async function openStorage({ dataDir, seed, databaseUrl }) {
  fs.mkdirSync(dataDir, { recursive: true });
  const files = new FileStore(dataDir);
  if (!databaseUrl) {
    const data = await files.load();
    if (!data.db) {
      data.db = seed;
      await files.saveDb(seed);
    }
    return { store: files, data };
  }

  const pg = new PgStore(databaseUrl);
  await pg.connect();
  const data = await pg.load();
  if (!data.db) {
    const old = await files.load();
    data.db = old.db || seed;
    await pg.saveDb(data.db);
    if (Object.keys(old.private).length) {
      data.private = old.private;
      await pg.savePrivate(old.private);
    }
    for (const order of old.orders.slice().reverse()) await pg.saveOrder(order);
    for (const message of old.messages.slice().reverse()) await pg.saveMessage(message);
    data.orders = old.orders;
    data.messages = old.messages;
    if (old.db) console.log(`[luna] Дані перенесено з файлів у базу: замовлень ${old.orders.length}, повідомлень ${old.messages.length}`);
  }
  return { store: pg, data };
}
