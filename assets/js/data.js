// Доступ до даних у браузері. Два режими:
//   server  — сайт працює на Node-сервері, дані беруться з API;
//   static  — демо-версія на статичному хостингу (GitHub Pages): початкові дані з data/db.json,
//             а зміни з адмінки зберігаються в IndexedDB цього браузера.

const root = typeof document !== 'undefined' ? document.documentElement : null;
export const MODE = root?.dataset.mode === 'static' ? 'static' : 'server';
export const BASE = root?.dataset.base || '/';

const IDB_NAME = 'luna-demo';
const IDB_STORE = 'kv';
const DEMO_FLAG = 'luna:demo:active';

function idb() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(IDB_NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(IDB_STORE);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export async function idbGet(key) {
  const db = await idb();
  return new Promise((resolve, reject) => {
    const request = db.transaction(IDB_STORE).objectStore(IDB_STORE).get(key);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export async function idbSet(key, value) {
  const db = await idb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(IDB_STORE, 'readwrite');
    tx.objectStore(IDB_STORE).put(value, key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function idbDelete(key) {
  const db = await idb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(IDB_STORE, 'readwrite');
    tx.objectStore(IDB_STORE).delete(key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export function demoActive() {
  try {
    return localStorage.getItem(DEMO_FLAG) === '1';
  } catch {
    return false;
  }
}

export function setDemoActive(on) {
  try {
    if (on) localStorage.setItem(DEMO_FLAG, '1');
    else localStorage.removeItem(DEMO_FLAG);
  } catch {
    /* без localStorage демо-зміни просто не запам'ятаються */
  }
}

async function fetchJson(url, options) {
  const response = await fetch(url, options);
  if (!response.ok) {
    const error = new Error(`HTTP ${response.status}`);
    error.status = response.status;
    try {
      error.body = await response.json();
    } catch {
      error.body = null;
    }
    throw error;
  }
  return response.json();
}

/** Початкові дані демо-версії (файл лежить поруч зі статичними сторінками). */
export function loadSeed() {
  return fetchJson(`${BASE}data/db.json`, { cache: 'no-cache' });
}

/**
 * Стан демо: { db, orders, messages, edited }.
 * Поки товари й тексти в адмінці не міняли (edited не виставлено), вони беруться зі свіжої збірки сайту,
 * тож тестове замовлення не «заморожує» стару версію каталогу в браузері.
 */
export async function loadDemoState() {
  if (demoActive()) {
    try {
      const state = await idbGet('state');
      if (state?.db) {
        if (!state.edited) {
          try {
            state.db = await loadSeed();
          } catch {
            /* без мережі лишається збережена копія */
          }
        }
        return state;
      }
    } catch {
      /* IndexedDB недоступна: показуємо початкові дані */
    }
  }
  return { db: await loadSeed(), orders: [], messages: [] };
}

export async function saveDemoState(state) {
  await idbSet('state', state);
  setDemoActive(true);
}

export async function resetDemoState() {
  try {
    await idbDelete('state');
  } finally {
    setDemoActive(false);
  }
}

let publicDb = null;

/** Публічні дані сайту (без замовлень і повідомлень). */
export function loadPublicDb() {
  if (!publicDb) {
    publicDb = (MODE === 'static' ? loadDemoState().then((state) => state.db) : fetchJson(`${BASE}api/public`)).catch((error) => {
      publicDb = null;
      throw error;
    });
  }
  return publicDb;
}

function demoNumber(list) {
  return `LN-${String(1001 + list.length).padStart(5, '0')}`;
}

export async function submitOrder(order) {
  if (MODE === 'static') {
    const state = await loadDemoState();
    const record = { ...order, id: `o-${Date.now().toString(36)}`, number: demoNumber(state.orders), status: 'new', createdAt: new Date().toISOString() };
    state.orders = [record, ...state.orders];
    await saveDemoState(state);
    return { number: record.number };
  }
  return fetchJson(`${BASE}api/orders`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(order) });
}

export async function submitMessage(message) {
  if (MODE === 'static') {
    const state = await loadDemoState();
    state.messages = [{ ...message, id: `m-${Date.now().toString(36)}`, read: false, createdAt: new Date().toISOString() }, ...state.messages];
    await saveDemoState(state);
    return { ok: true };
  }
  return fetchJson(`${BASE}api/messages`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(message) });
}

/** Запит до ШІ-консультанта. У демо-версії сервера немає, тому повертається позначка demo. */
export async function askAssistant(messages, lang) {
  if (MODE === 'static') return { demo: true };
  return fetchJson(`${BASE}api/assistant`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ messages, lang }) });
}
