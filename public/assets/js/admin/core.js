// Адмінка: доступ до даних, сповіщення, діалог підтвердження, рушій форм і списків.
import { esc, clone, slugify } from '../util.js';
import { icon, CONTENT_ICONS } from '../icons.js';
import { MODE, BASE, loadDemoState, saveDemoState, resetDemoState } from '../data.js';
import { LANGS, LANG_NAMES } from '../i18n.js';

export const IS_DEMO = MODE === 'static';
export const DEMO_PASSWORD = 'luna-demo';
export const $ = (selector, scope = document) => scope.querySelector(selector);
export const $$ = (selector, scope = document) => Array.from(scope.querySelectorAll(selector));

// ---------- Дані ----------

async function api(path, { method = 'GET', body, raw, type } = {}) {
  const headers = {};
  if (method !== 'GET') headers['X-Luna-Admin'] = '1';
  if (body) headers['Content-Type'] = 'application/json';
  if (type) headers['Content-Type'] = type;
  const response = await fetch(`${BASE}api/admin/${path}`, { method, headers, credentials: 'same-origin', body: body ? JSON.stringify(body) : raw });
  if (!response.ok) {
    const error = new Error(`HTTP ${response.status}`);
    error.status = response.status;
    error.body = await response.json().catch(() => null);
    throw error;
  }
  return response.json();
}

export function blobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

/** Зменшує фото в браузері та перекодовує у WebP (або JPEG, якщо WebP недоступний). */
export async function prepareImage(file, maxSide = 1600, quality = 0.86, format = 'webp') {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  const encode = (type) => new Promise((resolve) => canvas.toBlob(resolve, type, quality));
  if (format === 'png') return encode('image/png');
  let blob = await encode('image/webp');
  if (!blob || blob.type !== 'image/webp') blob = await encode('image/jpeg');
  return blob;
}

const serverStore = {
  async session() {
    return api('session');
  },
  async login(password) {
    return api('login', { method: 'POST', body: { password } });
  },
  async logout() {
    return api('logout', { method: 'POST' });
  },
  load: () => api('state'),
  async saveDb(db, rev) {
    return api('db', { method: 'PUT', body: { db, rev } });
  },
  saveAssistant: (config) => api('assistant', { method: 'PUT', body: config }),
  translate: (texts, to) => api('translate', { method: 'POST', body: { texts, to } }),
  history: () => api('history'),
  restoreHistory: (id) => api(`history/${encodeURIComponent(id)}/restore`, { method: 'POST' }),
  saveNotify: (config) => api('notify', { method: 'PUT', body: config }),
  detectChat: () => api('notify/detect', { method: 'POST' }),
  testNotify: () => api('notify/test', { method: 'POST' }),
  /** Запускає студійне фото на сервері й чекає результату: генерація триває до двох хвилин. */
  async studio(payload) {
    const { id } = await api('studio', { method: 'POST', body: payload });
    for (let attempt = 0; attempt < 150; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 2000));
      let job = null;
      try {
        job = await api(`studio/${encodeURIComponent(id)}`);
      } catch (error) {
        if (error.status === 404) throw Object.assign(new Error('lost'), { reason: 'lost' });
        if (error.status === 401) throw error;
        continue; // мережа блимнула: питаємо ще раз
      }
      if (job.status === 'done') return job;
      if (job.status === 'failed') throw Object.assign(new Error(job.detail || job.reason), { reason: job.reason || 'unknown', detail: job.detail });
    }
    throw Object.assign(new Error('timeout'), { reason: 'timeout' });
  },
  updateOrder: (id, patch) => api(`orders/${encodeURIComponent(id)}`, { method: 'PATCH', body: patch }),
  deleteOrder: (id) => api(`orders/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  updateMessage: (id, patch) => api(`messages/${encodeURIComponent(id)}`, { method: 'PATCH', body: patch }),
  deleteMessage: (id) => api(`messages/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  async uploadImage(file, { format = 'webp', maxSide = 1600 } = {}) {
    const blob = await prepareImage(file, maxSide, 0.86, format);
    const result = await api('upload', { method: 'POST', raw: blob, type: blob.type });
    return result.url;
  },
  uploadVideo(file, onProgress) {
    return new Promise((resolve, reject) => {
      const request = new XMLHttpRequest();
      request.open('POST', `${BASE}api/admin/upload`);
      request.setRequestHeader('X-Luna-Admin', '1');
      request.setRequestHeader('Content-Type', file.type || 'video/mp4');
      request.upload.onprogress = (event) => {
        if (event.lengthComputable) onProgress?.(Math.round((event.loaded / event.total) * 100));
      };
      request.onload = () => {
        let body = null;
        try {
          body = JSON.parse(request.responseText);
        } catch {
          body = null;
        }
        if (request.status >= 200 && request.status < 300 && body?.url) resolve(body.url);
        else reject(Object.assign(new Error(`HTTP ${request.status}`), { status: request.status, body }));
      };
      request.onerror = () => reject(new Error('network'));
      request.send(file);
    });
  },
};

const demoStore = {
  async session() {
    return { authenticated: sessionStorage.getItem('luna:admin:demo') === '1', mode: 'static' };
  },
  async login(password) {
    if (password !== DEMO_PASSWORD) throw Object.assign(new Error('wrong'), { status: 401 });
    sessionStorage.setItem('luna:admin:demo', '1');
    return { ok: true };
  },
  async logout() {
    sessionStorage.removeItem('luna:admin:demo');
    return { ok: true };
  },
  async load() {
    const state = await loadDemoState();
    return { ...state, rev: 1, assistant: { provider: 'anthropic', model: 'claude-haiku-5-5', baseUrl: '', systemPrompt: '', dailyLimit: 300, hasKey: false, envKey: false }, limits: { videoMb: 200 } };
  },
  async saveDb(db) {
    const state = await loadDemoState();
    await saveDemoState({ ...state, db, edited: true });
    return { rev: 1 };
  },
  async saveAssistant() {
    throw Object.assign(new Error('demo'), { demo: true });
  },
  async translate() {
    throw Object.assign(new Error('demo'), { demo: true });
  },
  async history() {
    return { items: [] };
  },
  async studio() {
    throw Object.assign(new Error('demo'), { demo: true });
  },
  async updateOrder(id, patch) {
    const state = await loadDemoState();
    const order = state.orders.find((item) => item.id === id);
    if (order) Object.assign(order, patch);
    await saveDemoState(state);
    return { order };
  },
  async deleteOrder(id) {
    const state = await loadDemoState();
    state.orders = state.orders.filter((item) => item.id !== id);
    await saveDemoState(state);
    return { ok: true };
  },
  async updateMessage(id, patch) {
    const state = await loadDemoState();
    const message = state.messages.find((item) => item.id === id);
    if (message) Object.assign(message, patch);
    await saveDemoState(state);
    return { message };
  },
  async deleteMessage(id) {
    const state = await loadDemoState();
    state.messages = state.messages.filter((item) => item.id !== id);
    await saveDemoState(state);
    return { ok: true };
  },
  async uploadImage(file, { format = 'webp', maxSide = 1000 } = {}) {
    return blobToDataUrl(await prepareImage(file, Math.min(maxSide, 1000), 0.8, format));
  },
  async uploadVideo() {
    throw Object.assign(new Error('demo'), { demo: true });
  },
  resetDemo: resetDemoState,
};

export const store = IS_DEMO ? demoStore : serverStore;

// ---------- Сповіщення, підтвердження, підказки ----------

export function toast(text, { type = 'ok', action = '', onAction = null, timeout = 5000 } = {}) {
  let host = $('[data-toasts]');
  if (!host) {
    host = document.createElement('div');
    host.className = 'toasts';
    host.dataset.toasts = '';
    host.setAttribute('aria-live', 'polite');
    document.body.append(host);
  }
  const node = document.createElement('div');
  node.className = `toast toast--${type}`;
  node.innerHTML = `${icon(type === 'error' ? 'alert-circle' : 'check-circle', { size: 20 })}<span class="toast__text">${esc(text)}</span>${action ? `<button type="button">${esc(action)}</button>` : ''}`;
  if (action && onAction) {
    $('button', node).addEventListener('click', () => {
      onAction();
      node.remove();
    });
  }
  host.append(node);
  setTimeout(() => node.remove(), timeout);
}

/** Повідомлення про збій із кнопкою, яка копіює службові деталі для підтримки (без технічного тексту на екрані). */
export function errorToast(text, error) {
  const details = JSON.stringify({ code: error?.status || 'network', error: error?.body?.error || '', route: location.hash || '#/', time: new Date().toISOString() });
  toast(text, {
    type: 'error',
    timeout: 12000,
    action: 'Скопіювати деталі',
    onAction: async () => {
      try {
        await navigator.clipboard.writeText(details);
        toast('Деталі помилки скопійовано');
      } catch {
        toast(details, { type: 'error', timeout: 20000 });
      }
    },
  });
}

/** Діалог підтвердження: називає об'єкт, фокус на «Скасувати», Escape нічого не виконує. */
export function confirmDialog({ title, body = '', confirm, cancel = 'Скасувати', destructive = true }) {
  return new Promise((resolve) => {
    const dialog = document.createElement('dialog');
    dialog.className = 'confirm';
    dialog.setAttribute('aria-labelledby', 'confirm-title');
    dialog.innerHTML = `<h2 class="confirm__title" id="confirm-title">${esc(title)}</h2>${body ? `<p class="confirm__body">${esc(body)}</p>` : ''}
      <div class="confirm__actions"><button type="button" class="btn btn--outline" data-cancel>${esc(cancel)}</button><button type="button" class="btn ${destructive ? 'btn--danger' : 'btn--primary'}" data-ok>${esc(confirm)}</button></div>`;
    document.body.append(dialog);
    let result = false;
    $('[data-ok]', dialog).addEventListener('click', () => {
      result = true;
      dialog.close();
    });
    $('[data-cancel]', dialog).addEventListener('click', () => dialog.close());
    dialog.addEventListener('close', () => {
      dialog.remove();
      resolve(result);
    });
    dialog.showModal();
    $('[data-cancel]', dialog).focus();
  });
}

export function initTooltips() {
  const tip = document.createElement('div');
  tip.className = 'tip';
  tip.setAttribute('role', 'tooltip');
  tip.hidden = true;
  document.body.append(tip);
  const show = (target) => {
    tip.innerHTML = `${esc(target.dataset.tip)}${target.dataset.kbd ? `<kbd>${esc(target.dataset.kbd)}</kbd>` : ''}`;
    tip.hidden = false;
    const rect = target.getBoundingClientRect();
    const box = tip.getBoundingClientRect();
    tip.style.left = `${Math.min(Math.max(8, rect.left + rect.width / 2 - box.width / 2), innerWidth - box.width - 8)}px`;
    tip.style.top = `${rect.bottom + 8 + box.height < innerHeight ? rect.bottom + 8 : rect.top - box.height - 8}px`;
  };
  const hide = () => {
    tip.hidden = true;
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
  document.addEventListener('click', hide);
  document.addEventListener('scroll', hide, { passive: true, capture: true });
}

/** Індикатор на кнопці з'являється лише якщо дія триває довше 100 мс. */
export function busy(button, label = '') {
  if (!button) return () => {};
  const text = $('span', button);
  const original = text?.textContent;
  button.setAttribute('aria-busy', 'true');
  const timer = setTimeout(() => {
    button.insertAdjacentHTML('afterbegin', '<span class="spinner" aria-hidden="true"></span>');
    if (text && label) text.textContent = label;
  }, 100);
  return () => {
    clearTimeout(timer);
    button.removeAttribute('aria-busy');
    $('.spinner', button)?.remove();
    if (text && original != null) text.textContent = original;
  };
}

// ---------- Робота зі шляхами в об'єкті ----------

export function getPath(target, path) {
  return String(path)
    .split('.')
    .reduce((node, key) => (node == null ? undefined : node[key]), target);
}

export function setPath(target, path, value) {
  const keys = String(path).split('.');
  let node = target;
  keys.slice(0, -1).forEach((key, index) => {
    if (node[key] == null || typeof node[key] !== 'object') node[key] = /^\d+$/.test(keys[index + 1]) ? [] : {};
    node = node[key];
  });
  node[keys[keys.length - 1]] = value;
}

// ---------- Рушій форм ----------

const ICON_NAMES = {
  leaf: 'Листок', truck: 'Доставка', 'shield-check': 'Щит', flask: 'Колба', gem: 'Діамант', headphones: 'Підтримка',
  award: 'Нагорода', heart: 'Серце', star: 'Зірка', sparkles: 'Іскри', droplet: 'Крапля', pill: 'Капсула',
  package: 'Посилка', clock: 'Годинник', 'credit-card': 'Картка', smile: 'Усмішка', zap: 'Енергія', sun: 'Сонце', moon: 'Місяць', globe: 'Глобус', message: 'Повідомлення',
};
const BADGES = [['', 'Без позначки'], ['hit', 'Хіт'], ['new', 'Новинка'], ['sale', 'Знижка']];
const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const fieldId = (path) => `f-${String(path).replace(/[^a-z0-9]+/gi, '-')}`;

function draftStore(key) {
  return {
    read() {
      try {
        return JSON.parse(localStorage.getItem(key) || 'null');
      } catch {
        return null;
      }
    },
    write(value) {
      try {
        localStorage.setItem(key, JSON.stringify({ value, at: Date.now() }));
      } catch {
        /* чернетка не збережеться, форма працює далі */
      }
    },
    clear() {
      try {
        localStorage.removeItem(key);
      } catch {
        /* нічого не робимо */
      }
    },
  };
}

/**
 * Малює форму за описом полів і стежить за чернеткою, перевіркою та збереженням.
 * config: { id, fields, value, isNew, submitLabel, onSubmit(draft), onCancel(), danger: { text, label, title, body, confirm, onDelete() } }
 */
export function mountForm(host, config) {
  const drafts = draftStore(`luna:admin:draft:${config.id}`);
  const hasI18n = JSON.stringify(config.fields).includes('"i18n":true');
  let draft = clone(config.value);
  let lang = 'uk';
  let dirty = false;
  let restored = null;
  let submitting = false;
  let keepErrorOnFocus = false;
  let saveTimer = 0;
  let autoSlug = Boolean(config.isNew);
  const errors = new Map();

  const saved = drafts.read();
  if (saved?.value && JSON.stringify(saved.value) !== JSON.stringify(config.value)) {
    draft = saved.value;
    dirty = true;
    restored = saved.at;
  }

  const pathOf = (field, prefix) => `${prefix}${field.key}${field.i18n ? `.${lang}` : ''}`;
  const optionsOf = (field) => (typeof field.options === 'function' ? field.options(draft) : field.options || []);

  /** Обходить усі поля разом з елементами списків: callback(field, path). */
  function walk(fields, prefix, callback) {
    for (const field of fields) {
      if (!field.key) continue;
      if (field.type === 'list') {
        const items = getPath(draft, `${prefix}${field.key}`) || [];
        items.forEach((item, index) => walk(field.fields, `${prefix}${field.key}.${index}.`, callback));
      } else {
        callback(field, prefix);
      }
    }
  }

  function check(field, prefix) {
    const base = `${prefix}${field.key}`;
    const value = field.i18n ? getPath(draft, `${base}.uk`) : getPath(draft, base);
    const text = value == null ? '' : String(value).trim();
    const empty = field.type === 'number' ? !(Number(value) > 0) : !text;
    if (field.required && empty) return field.requiredMessage || `Заповніть поле «${field.label}»`;
    if (field.type === 'number' && text && (Number.isNaN(Number(value)) || Number(value) < (field.min ?? 0))) return `Вкажіть число від ${field.min ?? 0}`;
    if (field.type === 'color' && !/^#[0-9a-f]{6}$/i.test(text)) return 'Вкажіть колір у форматі #RRGGBB, наприклад #1450CC';
    if (field.type === 'slug' && text && !SLUG_RE.test(text)) return 'Лише латинські літери, цифри й дефіси, наприклад coral-boswellia';
    if (field.validate) return field.validate(value, draft) || '';
    return '';
  }

  function control(field, prefix) {
    const path = pathOf(field, prefix);
    const id = fieldId(path);
    const value = getPath(draft, path);
    const error = errors.get(`${prefix}${field.key}`) || '';
    const describe = `${field.hint ? `${id}-hint ` : ''}${id}-error`.trim();
    const common = `id="${id}" data-path="${esc(path)}" aria-describedby="${describe}"${error ? ' aria-invalid="true"' : ''}`;
    const text = value == null ? '' : String(value);
    const placeholder = field.defaults ? field.defaults[lang] || '' : field.placeholder || '';
    let input = '';
    switch (field.type) {
      case 'textarea':
        input = `<textarea ${common} rows="${field.rows || 4}"${placeholder ? ` placeholder="${esc(placeholder)}"` : ''}>${esc(text)}</textarea>`;
        break;
      case 'number':
        input = `<input ${common} type="number" inputmode="decimal" min="${field.min ?? 0}" step="${field.step ?? 'any'}" value="${esc(text === '0' && field.blankZero ? '' : text)}" data-type="number">`;
        break;
      case 'select':
        input = `<select ${common}>${optionsOf(field).map((option) => `<option value="${esc(option.value)}"${String(option.value) === text ? ' selected' : ''}>${esc(option.label)}</option>`).join('')}</select>`;
        break;
      case 'badge': {
        const current = Array.isArray(value) ? value[0] || '' : '';
        input = `<select ${common} data-type="badge">${BADGES.map(([key, label]) => `<option value="${key}"${key === current ? ' selected' : ''}>${label}</option>`).join('')}</select>`;
        break;
      }
      case 'icon':
        input = `<select ${common}>${CONTENT_ICONS.concat('message').map((name) => `<option value="${name}"${name === text ? ' selected' : ''}>${esc(ICON_NAMES[name] || name)}</option>`).join('')}</select>`;
        break;
      case 'color': {
        const hex = /^#[0-9a-f]{6}$/i.test(text) ? text.toLowerCase() : '#000000';
        return `<div class="field" data-field="${esc(prefix + field.key)}">
          <label for="${id}">${esc(field.label)}</label>
          <div class="color-field"><input type="color" value="${hex}" data-path="${esc(path)}" data-type="color" aria-label="${esc(field.label)}: вибрати колір"><input ${common} type="text" value="${esc(text)}" data-type="color" spellcheck="false" maxlength="7" placeholder="#1450CC"></div>
          ${field.hint ? `<p class="field__hint" id="${id}-hint">${esc(field.hint)}</p>` : ''}
          <p class="field__error" id="${id}-error" role="alert"${error ? '' : ' hidden'}>${esc(error)}</p>
        </div>`;
      }
      case 'range':
        return `<div class="field" data-field="${esc(prefix + field.key)}">
          <label for="${id}">${esc(field.label)}: <output data-output="${esc(path)}">${esc(text)}${esc(field.unit || '')}</output></label>
          <input ${common} type="range" min="${field.min}" max="${field.max}" step="${field.step || 1}" value="${esc(text)}" data-type="number" data-unit="${esc(field.unit || '')}">
          ${field.hint ? `<p class="field__hint" id="${id}-hint">${esc(field.hint)}</p>` : ''}
          <p class="field__error" id="${id}-error" role="alert" hidden></p>
        </div>`;
      case 'toggle':
        return `<div class="field" data-field="${esc(prefix + field.key)}"><label class="toggle"><input ${common} type="checkbox" data-type="toggle"${value ? ' checked' : ''}><span>${esc(field.label)}</span></label>${field.hint ? `<p class="field__hint" id="${id}-hint">${esc(field.hint)}</p>` : ''}</div>`;
      case 'image':
        return `<div class="field" data-field="${esc(prefix + field.key)}">
          <span class="field__label" id="${id}-label">${esc(field.label)}</span>
          <div class="media">
            ${text ? `<img class="media__preview" src="${esc(/^(data:|blob:|https?:)/i.test(text) ? text : BASE + text.replace(/^\/+/, ''))}" alt="">` : `<div class="media__preview media__preview--empty">${icon('image', { size: 28 })}</div>`}
            <div class="media__body">
              <div class="media__actions">
                <button type="button" class="btn btn--outline" data-upload-image="${esc(path)}" data-format="${esc(field.format || 'webp')}" data-max="${Number(field.maxSide) || 1600}">${icon('upload', { size: 18 })}<span>Завантажити зображення</span></button>
                ${text ? `<button type="button" class="btn btn--text" data-clear="${esc(path)}">Прибрати зображення</button>` : ''}
              </div>
              <label class="sr-only" for="${id}">Адреса зображення: ${esc(field.label)}</label>
              <input ${common} type="text" value="${esc(/^data:/i.test(text) ? '' : text)}" placeholder="assets/img/photo.webp">
              <p class="field__hint" id="${id}-hint">${esc(field.hint || 'JPG, PNG або WebP. Фото зменшиться автоматично.')}</p>
            </div>
          </div>
          <p class="field__error" id="${id}-error" role="alert"${error ? '' : ' hidden'}>${esc(error)}</p>
        </div>`;
      case 'video':
        input = `<input ${common} type="text" value="${esc(text)}" placeholder="https://youtu.be/…">
          <div class="media__actions"><button type="button" class="btn btn--outline" data-upload-video="${esc(path)}">${icon('upload', { size: 18 })}<span>Завантажити відео</span></button>${text ? `<button type="button" class="btn btn--text" data-clear="${esc(path)}">Прибрати відео</button>` : ''}</div>`;
        break;
      default:
        input = `<input ${common} type="${field.type === 'password' ? 'password' : field.type === 'date' ? 'date' : 'text'}" value="${esc(text)}"${placeholder ? ` placeholder="${esc(placeholder)}"` : ''}${field.autocomplete ? ` autocomplete="${field.autocomplete}"` : ''}${field.type === 'slug' ? ' data-type="slug" spellcheck="false"' : ''}>`;
    }
    return `<div class="field${error ? ' is-invalid' : ''}" data-field="${esc(prefix + field.key)}">
      <label for="${id}">${esc(field.label)}${field.i18n ? `<span class="field__lang">${lang.toUpperCase()}</span>` : ''}${field.optional ? ' <span class="field__optional">(необов’язково)</span>' : ''}</label>
      ${input}
      ${field.hint ? `<p class="field__hint" id="${id}-hint">${esc(field.hint)}</p>` : ''}
      <p class="field__error" id="${id}-error" role="alert"${error ? '' : ' hidden'}>${esc(error)}</p>
    </div>`;
  }

  function listHtml(field, prefix) {
    const base = `${prefix}${field.key}`;
    const items = getPath(draft, base) || [];
    const canAdd = !field.max || items.length < field.max;
    return `<fieldset class="field list-field" data-list="${esc(base)}">
      <legend>${esc(field.label)}</legend>
      ${field.hint ? `<p class="field__hint">${esc(field.hint)}</p>` : ''}
      ${items
        .map(
          (item, index) => `<div class="list-item">
          <div class="list-item__head">
            <span class="list-item__title">${esc(field.itemLabel || 'Елемент')} ${index + 1}</span>
            <span class="list-item__tools">
              <button type="button" class="icon-btn" data-list-move="${esc(base)}" data-index="${index}" data-dir="-1" aria-label="Перемістити вище" data-tip="Перемістити вище"${index === 0 ? ' aria-disabled="true"' : ''}>${icon('arrow-up', { size: 18 })}</button>
              <button type="button" class="icon-btn" data-list-move="${esc(base)}" data-index="${index}" data-dir="1" aria-label="Перемістити нижче" data-tip="Перемістити нижче"${index === items.length - 1 ? ' aria-disabled="true"' : ''}>${icon('arrow-down', { size: 18 })}</button>
              <button type="button" class="icon-btn icon-btn--danger" data-list-remove="${esc(base)}" data-index="${index}" aria-label="Прибрати: ${esc(field.itemLabel || 'елемент')} ${index + 1}" data-tip="Прибрати">${icon('trash', { size: 18 })}</button>
            </span>
          </div>
          ${fieldsHtml(field.fields, `${base}.${index}.`)}
        </div>`
        )
        .join('')}
      ${canAdd ? `<div><button type="button" class="btn btn--outline" data-list-add="${esc(base)}">${icon('plus', { size: 18 })}<span>${esc(field.addLabel || 'Додати')}</span></button></div>` : ''}
    </fieldset>`;
  }

  function fieldsHtml(fields, prefix) {
    let html = '';
    let row = [];
    const flush = () => {
      if (row.length) html += row.length > 1 ? `<div class="field-row">${row.join('')}</div>` : row[0];
      row = [];
    };
    for (const field of fields) {
      if (field.custom) {
        flush();
        html += `<div class="field" data-custom="${esc(field.custom)}"></div>`;
        continue;
      }
      if (!field.key) continue;
      if (field.type === 'list') {
        flush();
        html += listHtml(field, prefix);
      } else if (field.half) {
        row.push(control(field, prefix));
        if (row.length === 2) flush();
      } else {
        flush();
        html += control(field, prefix);
      }
    }
    flush();
    return html;
  }

  function missingIn(code) {
    let missing = false;
    walk(config.fields, '', (field, prefix) => {
      if (!field.i18n) return;
      const base = getPath(draft, `${prefix}${field.key}`) || {};
      if (String(base.uk || '').trim() && !String(base[code] || '').trim()) missing = true;
    });
    return missing;
  }

  function groupsHtml() {
    const groups = [];
    let current = { title: '', hint: '', fields: [] };
    for (const field of config.fields) {
      if (field.group) {
        if (current.fields.length) groups.push(current);
        current = { title: field.group, hint: field.hint || '', fields: [] };
      } else {
        current.fields.push(field);
      }
    }
    if (current.fields.length) groups.push(current);
    return groups
      .map((group) => `<section class="form__group">${group.title ? `<h2 class="form__group-title">${esc(group.title)}</h2>` : ''}${group.hint ? `<p class="form__group-hint">${esc(group.hint)}</p>` : ''}${fieldsHtml(group.fields, '')}</section>`)
      .join('');
  }

  function render() {
    const restoredNote = restored
      ? `<div class="banner" role="status"><span>Відновлено чернетку від ${esc(new Date(restored).toLocaleString('uk-UA', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' }))}.</span><button type="button" class="btn btn--outline" data-discard>Відкинути чернетку</button></div>`
      : '';
    const langbar = hasI18n
      ? `<div class="langbar"><div class="langs" role="group" aria-label="Мова полів">${LANGS.map(
          (code) => `<button type="button" aria-pressed="${code === lang}" data-lang="${code}">${esc(LANG_NAMES[code])}${code !== 'uk' && missingIn(code) ? '<span class="langs__dot" aria-hidden="true"></span><span class="sr-only"> (є поля без перекладу)</span>' : ''}</button>`
        ).join('')}</div><button type="button" class="btn btn--outline" data-translate>${icon('globe', { size: 18 })}<span>Перекласти порожні поля</span></button><button type="button" class="btn btn--text" data-translate-all>Перекласти все заново</button></div><p class="langbar__hint">Поля з позначкою мови мають окремий текст для кожної мови. Якщо переклад порожній, на сайті покажеться український текст.</p>`
      : '';
    const danger = config.danger
      ? `<section class="danger-zone"><h2 class="form__group-title">${esc(config.danger.label)}</h2><p>${esc(config.danger.text)}</p><button type="button" class="btn btn--danger-outline" data-delete>${icon('trash', { size: 18 })}<span>${esc(config.danger.label)}</span></button></section>`
      : '';
    host.innerHTML = `<form class="form" novalidate data-form>
      ${restoredNote}
      ${langbar}
      ${groupsHtml()}
      ${danger}
      <div class="actionbar">
        <button type="button" class="btn btn--outline" data-cancel>Скасувати</button>
        <button type="submit" class="btn btn--primary" data-submit><span>${esc(config.submitLabel || 'Зберегти зміни')}</span></button>
      </div>
    </form>`;
    // Власні блоки форми (наприклад, «Студійне фото») малюють себе самі після кожного оновлення форми.
    for (const field of config.fields) {
      if (!field.custom) continue;
      const slot = host.querySelector(`[data-custom="${CSS.escape(field.custom)}"]`);
      if (slot) field.mount(slot, formApi);
    }
  }

  const formApi = {
    draft: () => draft,
    /** Змінює чернетку так, ніби значення ввели вручну, і перемальовує форму. */
    update(change) {
      change(draft);
      markDirty();
      render();
    },
  };

  function markDirty() {
    dirty = true;
    config.onChange?.(draft);
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => drafts.write(draft), 800);
  }

  function showError(key, message) {
    if (message) errors.set(key, message);
    else errors.delete(key);
    const field = host.querySelector(`[data-field="${CSS.escape(key)}"]`);
    if (!field) return;
    field.classList.toggle('is-invalid', Boolean(message));
    const errorEl = $('.field__error', field);
    if (errorEl) {
      errorEl.textContent = message || '';
      errorEl.hidden = !message;
    }
    const controlEl = $('[data-path]', field);
    if (controlEl) {
      if (message) controlEl.setAttribute('aria-invalid', 'true');
      else controlEl.removeAttribute('aria-invalid');
    }
  }

  function findField(key) {
    let found = null;
    walk(config.fields, '', (field, prefix) => {
      if (`${prefix}${field.key}` === key) found = { field, prefix };
    });
    return found;
  }

  function readControl(target) {
    const path = target.dataset.path;
    if (!path) return;
    let value = target.value;
    if (target.dataset.type === 'number') value = target.value === '' ? 0 : Number(target.value);
    if (target.dataset.type === 'toggle') value = target.checked;
    if (target.dataset.type === 'badge') value = target.value ? [target.value] : [];
    if (target.dataset.type === 'color') {
      value = value.trim();
      if (value && !value.startsWith('#')) value = `#${value}`;
      // Палітра й текстове поле показують той самий колір.
      for (const twin of host.querySelectorAll(`[data-path="${CSS.escape(path)}"]`)) {
        if (twin !== target && /^#[0-9a-f]{6}$/i.test(value)) twin.value = twin.type === 'color' ? value.toLowerCase() : value.toUpperCase();
      }
    }
    if (target.type === 'range') {
      const out = host.querySelector(`[data-output="${CSS.escape(path)}"]`);
      if (out) out.textContent = `${target.value}${target.dataset.unit || ''}`;
    }
    setPath(draft, path, value);
    if (target.dataset.type === 'slug') autoSlug = false;
    const slugField = config.fields.find((field) => field.type === 'slug');
    if (autoSlug && slugField && path === slugField.from) {
      const slug = slugify(value);
      setPath(draft, slugField.key, slug);
      const slugInput = host.querySelector(`[data-path="${CSS.escape(slugField.key)}"]`);
      if (slugInput) slugInput.value = slug;
    }
    markDirty();
  }

  async function submit() {
    if (submitting) return;
    errors.clear();
    walk(config.fields, '', (field, prefix) => {
      const message = check(field, prefix);
      if (message) errors.set(`${prefix}${field.key}`, message);
    });
    if (errors.size) {
      if (lang !== 'uk') config.onLang?.('uk');
      lang = 'uk';
      render();
      const first = host.querySelector('.field.is-invalid [data-path]');
      // Фокус після невдалого збереження не ховає пояснення: воно зникне з першим натиском клавіші.
      keepErrorOnFocus = true;
      first?.focus();
      keepErrorOnFocus = false;
      first?.scrollIntoView({ block: 'center' });
      return;
    }
    submitting = true;
    const done = busy($('[data-submit]', host), 'Зберігаємо…');
    try {
      await config.onSubmit(clone(draft));
      dirty = false;
      restored = null;
      clearTimeout(saveTimer);
      drafts.clear();
    } catch (error) {
      if (!error?.handled) errorToast('Не вдалося зберегти зміни. Перевірте з’єднання і спробуйте ще раз.', error);
    } finally {
      done();
      submitting = false;
    }
  }

  /** Перекладає поля з української на польську й англійську через підключену нейронку. */
  async function translateFields(button, overwrite) {
    const jobs = { pl: {}, en: {} };
    walk(config.fields, '', (field, prefix) => {
      if (!field.i18n) return;
      const base = `${prefix}${field.key}`;
      const value = getPath(draft, base) || {};
      const source = String(value.uk || '').trim();
      if (!source) return;
      for (const code of ['pl', 'en']) {
        if (overwrite || !String(value[code] || '').trim()) jobs[code][base] = source;
      }
    });
    const total = Object.keys(jobs.pl).length + Object.keys(jobs.en).length;
    if (!total) {
      toast(overwrite ? 'Немає українських текстів для перекладу.' : 'Усі поля вже мають переклад. Щоб оновити його, натисніть «Перекласти все заново».');
      return;
    }
    if (overwrite) {
      const ok = await confirmDialog({ title: 'Перекласти все заново?', body: 'Польські й англійські тексти в цій формі буде замінено новим перекладом з української.', confirm: 'Перекласти заново', destructive: false });
      if (!ok) return;
    }
    const done = busy(button, 'Перекладаємо…');
    let filled = 0;
    try {
      for (const code of ['pl', 'en']) {
        if (!Object.keys(jobs[code]).length) continue;
        const result = await store.translate(jobs[code], code);
        for (const [base, text] of Object.entries(result.texts || {})) {
          const value = getPath(draft, base);
          const next = value && typeof value === 'object' ? value : { uk: jobs[code][base] };
          next[code] = text;
          setPath(draft, base, next);
          filled += 1;
        }
      }
      done();
      markDirty();
      render();
      toast(`Перекладено полів: ${filled}. Перегляньте переклад на вкладках Polski та English і натисніть «Зберегти зміни».`, { timeout: 9000 });
    } catch (error) {
      done();
      if (filled) {
        markDirty();
        render();
      }
      if (error?.demo) toast('У демо-версії автопереклад недоступний. Він працює на сайті, підключеному до сервера.', { type: 'error', timeout: 8000 });
      else if (error?.status === 503) toast('Спершу підключіть нейронку: розділ «ШІ-консультант», поля «Модель» і «Ключ API».', { type: 'error', timeout: 9000 });
      else if (error?.status === 429) toast('Забагато перекладів за годину. Спробуйте трохи пізніше.', { type: 'error' });
      else errorToast('Не вдалося перекласти. Перевірте ключ і баланс нейронки та спробуйте ще раз.', error);
    }
  }

  function pickFile(accept) {
    return new Promise((resolve) => {
      const input = document.createElement('input');
      input.type = 'file';
      input.accept = accept;
      input.addEventListener('change', () => resolve(input.files?.[0] || null));
      input.click();
    });
  }

  host.addEventListener('input', (event) => {
    const target = event.target;
    if (!target.dataset?.path) return;
    readControl(target);
    const field = target.closest('[data-field]');
    if (field?.classList.contains('is-invalid')) showError(field.dataset.field, '');
  });
  host.addEventListener('change', (event) => {
    if (event.target.dataset?.path) readControl(event.target);
  });
  host.addEventListener('focusout', (event) => {
    const fieldEl = event.target.closest?.('[data-field]');
    if (!fieldEl || !event.target.dataset?.path) return;
    const found = findField(fieldEl.dataset.field);
    if (found && (!found.field.i18n || lang === 'uk')) showError(fieldEl.dataset.field, check(found.field, found.prefix));
  });
  host.addEventListener('focusin', (event) => {
    if (keepErrorOnFocus) return;
    const fieldEl = event.target.closest?.('.field.is-invalid');
    if (fieldEl && event.target.dataset?.path) showError(fieldEl.dataset.field, '');
  });
  host.addEventListener('submit', (event) => {
    event.preventDefault();
    submit();
  });
  host.addEventListener('click', async (event) => {
    const target = event.target.closest('button');
    if (!target || target.getAttribute('aria-disabled') === 'true') return;
    if (target.dataset.lang) {
      lang = target.dataset.lang;
      render();
      host.querySelector(`[data-lang="${lang}"]`)?.focus();
      config.onLang?.(lang);
    } else if (target.hasAttribute('data-cancel')) {
      config.onCancel?.();
    } else if (target.hasAttribute('data-discard')) {
      draft = clone(config.value);
      dirty = false;
      restored = null;
      drafts.clear();
      errors.clear();
      render();
    } else if (target.hasAttribute('data-delete')) {
      const ok = await confirmDialog({ title: config.danger.title, body: config.danger.body, confirm: config.danger.confirm });
      if (ok) {
        dirty = false;
        drafts.clear();
        await config.danger.onDelete();
      }
    } else if (target.hasAttribute('data-translate') || target.hasAttribute('data-translate-all')) {
      await translateFields(target, target.hasAttribute('data-translate-all'));
    } else if (target.dataset.listAdd) {
      const base = target.dataset.listAdd;
      const found = [];
      const seek = (fields) => fields.forEach((field) => {
        if (field.type === 'list') {
          found.push(field);
          seek(field.fields);
        }
      });
      seek(config.fields);
      const field = found.find((item) => base === item.key || base.endsWith(`.${item.key}`));
      const items = getPath(draft, base) || [];
      items.push(field?.newItem ? field.newItem() : {});
      setPath(draft, base, items);
      markDirty();
      render();
      const added = $$(`[data-list="${CSS.escape(base)}"] > .list-item`, host).pop();
      $('[data-path]', added)?.focus();
    } else if (target.dataset.listRemove) {
      const base = target.dataset.listRemove;
      const index = Number(target.dataset.index);
      const items = getPath(draft, base) || [];
      const [removed] = items.splice(index, 1);
      markDirty();
      render();
      // Прибраний блок можна повернути одним натиском, поки видно повідомлення.
      toast('Елемент прибрано', {
        action: 'Повернути',
        timeout: 8000,
        onAction: () => {
          if (!host.isConnected) return;
          const list = getPath(draft, base) || [];
          list.splice(Math.min(index, list.length), 0, removed);
          setPath(draft, base, list);
          markDirty();
          render();
        },
      });
    } else if (target.dataset.listMove) {
      const items = getPath(draft, target.dataset.listMove) || [];
      const from = Number(target.dataset.index);
      const to = from + Number(target.dataset.dir);
      if (to >= 0 && to < items.length) {
        items.splice(to, 0, items.splice(from, 1)[0]);
        markDirty();
        render();
        host.querySelector(`[data-list-move="${CSS.escape(target.dataset.listMove)}"][data-index="${to}"][data-dir="${target.dataset.dir}"]`)?.focus();
      }
    } else if (target.dataset.clear) {
      setPath(draft, target.dataset.clear, '');
      markDirty();
      render();
    } else if (target.dataset.uploadImage) {
      const path = target.dataset.uploadImage;
      const file = await pickFile('image/jpeg,image/png,image/webp');
      if (!file) return;
      const done = busy(target, 'Завантажуємо…');
      try {
        setPath(draft, path, await store.uploadImage(file, { format: target.dataset.format || 'webp', maxSide: Number(target.dataset.max) || 1600 }));
        markDirty();
        done();
        render();
      } catch {
        done();
        toast('Не вдалося завантажити зображення. Спробуйте файл JPG, PNG або WebP до 8 МБ.', { type: 'error' });
      }
    } else if (target.dataset.uploadVideo) {
      const path = target.dataset.uploadVideo;
      if (IS_DEMO) {
        toast('У демо-версії файли відео не зберігаються. Вставте посилання на YouTube або завантажте відео після підключення сервера.', { type: 'error', timeout: 8000 });
        return;
      }
      const file = await pickFile('video/mp4,video/webm,video/quicktime');
      if (!file) return;
      const label = $('span', target);
      target.setAttribute('aria-busy', 'true');
      try {
        const url = await store.uploadVideo(file, (percent) => {
          if (label) label.textContent = `Завантажуємо… ${percent}%`;
        });
        setPath(draft, path, url);
        markDirty();
        render();
      } catch (error) {
        target.removeAttribute('aria-busy');
        if (label) label.textContent = 'Завантажити відео';
        toast(error?.status === 413 ? `Файл завеликий. Найбільший розмір відео: ${error.body?.limitMb || 200} МБ.` : 'Не вдалося завантажити відео. Спробуйте файл MP4 або WebM.', { type: 'error', timeout: 8000 });
      }
    }
  });

  render();
  config.onChange?.(draft);
  return {
    isDirty: () => dirty,
    title: config.title || '',
    /** Підставляє нові значення у форму, ніби їх ввели вручну (наприклад, готовий набір кольорів). */
    replace(next) {
      draft = clone(next);
      errors.clear();
      markDirty();
      render();
    },
  };
}

// ---------- Рушій списків ----------

/**
 * Список із пошуком, одним блоком фільтрів і пагінацією.
 * config: { key, searchLabel, rows(), text(row), filters: [{ key, label, options, match(row, value) }], columns: [{ label, cls, render(row) }], empty: { title, text, action }, pageSize }
 */
export function mountList(host, config) {
  const pageSize = config.pageSize || 10;
  const memoryKey = `luna:admin:list:${config.key}`;
  let state = { q: '', filters: {}, page: 1, open: false };
  try {
    Object.assign(state, JSON.parse(sessionStorage.getItem(memoryKey) || '{}'), { open: false });
  } catch {
    /* починаємо з порожнього стану */
  }
  const remember = () => {
    try {
      sessionStorage.setItem(memoryKey, JSON.stringify({ q: state.q, filters: state.filters, page: state.page }));
    } catch {
      /* без запам'ятовування */
    }
  };
  const filters = config.filters || [];
  const activeFilters = () => filters.filter((filter) => state.filters[filter.key]);

  function filtered() {
    const needle = state.q.trim().toLowerCase();
    return config.rows().filter((row) => {
      if (needle && !config.text(row).toLowerCase().includes(needle)) return false;
      return activeFilters().every((filter) => filter.match(row, state.filters[filter.key]));
    });
  }

  function bodyHtml() {
    const all = config.rows();
    const rows = filtered();
    const pages = Math.max(1, Math.ceil(rows.length / pageSize));
    state.page = Math.min(Math.max(1, state.page), pages);
    const slice = rows.slice((state.page - 1) * pageSize, state.page * pageSize);
    const chips = activeFilters().length
      ? `<div class="chips">${activeFilters()
          .map((filter) => {
            const option = filter.options.find((item) => String(item.value) === String(state.filters[filter.key]));
            return `<button type="button" class="chip" data-chip="${esc(filter.key)}" aria-label="Прибрати фільтр: ${esc(filter.label)} ${esc(option?.label || '')}"><span>${esc(filter.label)}: ${esc(option?.label || '')}</span>${icon('x', { size: 16 })}</button>`;
          })
          .join('')}<button type="button" class="btn btn--text" data-clear-filters>Скинути фільтри</button></div>`
      : '';
    let content;
    if (!all.length) {
      content = `<div class="empty"><h2 class="empty__title">${esc(config.empty.title)}</h2><p>${esc(config.empty.text)}</p>${config.empty.action || ''}</div>`;
    } else if (!rows.length) {
      content = `<div class="empty"><h2 class="empty__title">Нічого не знайдено</h2><p>Спробуйте інший запит або скиньте фільтри.</p><button type="button" class="btn btn--outline" data-clear-filters>Скинути фільтри</button></div>`;
    } else if (config.renderRows) {
      content = config.renderRows(slice);
    } else {
      content = `<div class="frame__scroll"><table class="table"><thead><tr>${config.columns.map((column) => `<th scope="col"${column.cls ? ` class="${column.cls}"` : ''}>${column.label ? esc(column.label) : '<span class="sr-only">Дії</span>'}</th>`).join('')}</tr></thead><tbody>${slice
        .map((row) => `<tr>${config.columns.map((column) => `<td${column.cls ? ` class="${column.cls}"` : ''}>${column.render(row)}</td>`).join('')}</tr>`)
        .join('')}</tbody></table></div>`;
    }
    const prevOff = state.page <= 1;
    const nextOff = state.page >= pages;
    return `${chips}<div class="frame">${content}<div class="pager"><span>Сторінка ${state.page} з ${pages} · усього ${rows.length}</span><span class="pager__nav"><button type="button" class="btn btn--outline" data-page="-1"${prevOff ? ' aria-disabled="true"' : ''}>Назад</button><button type="button" class="btn btn--outline" data-page="1"${nextOff ? ' aria-disabled="true"' : ''}>Далі</button></span></div></div>`;
  }

  function render() {
    const panel = filters.length
      ? `<div class="filters"><button type="button" class="btn btn--outline" data-filters aria-expanded="${state.open}" aria-controls="filters-${config.key}">${icon('sliders', { size: 18 })}<span>Фільтри</span></button>
        <div class="filters__panel" id="filters-${config.key}"${state.open ? '' : ' hidden'}>${filters
          .map(
            (filter) => `<div class="field"><label for="flt-${config.key}-${filter.key}">${esc(filter.label)}</label><select id="flt-${config.key}-${filter.key}" data-filter="${esc(filter.key)}"><option value="">Усі</option>${filter.options
              .map((option) => `<option value="${esc(option.value)}"${String(state.filters[filter.key] || '') === String(option.value) ? ' selected' : ''}>${esc(option.label)}</option>`)
              .join('')}</select></div>`
          )
          .join('')}</div></div>`
      : '';
    host.innerHTML = `<div class="toolbar">
      <div class="search"><label for="q-${config.key}">${esc(config.searchLabel || 'Пошук')}</label><div class="search__box">${icon('search', { size: 18 })}<input id="q-${config.key}" type="search" value="${esc(state.q)}" autocomplete="off" data-search data-tip="Перейти до пошуку" data-kbd="/"></div></div>
      ${panel}
    </div>
    <div data-list-body>${bodyHtml()}</div>`;
  }

  const refreshBody = () => {
    $('[data-list-body]', host).innerHTML = bodyHtml();
    remember();
  };

  host.addEventListener('input', (event) => {
    if (event.target.matches('[data-search]')) {
      state.q = event.target.value;
      state.page = 1;
      refreshBody();
    }
  });
  host.addEventListener('change', (event) => {
    if (event.target.dataset.filter) {
      state.filters[event.target.dataset.filter] = event.target.value;
      state.page = 1;
      refreshBody();
    }
  });
  host.addEventListener('click', (event) => {
    const button = event.target.closest('button');
    if (!button || button.getAttribute('aria-disabled') === 'true') return;
    if (button.hasAttribute('data-filters')) {
      state.open = !state.open;
      $('.filters__panel', host).hidden = !state.open;
      button.setAttribute('aria-expanded', String(state.open));
      if (state.open) $('.filters__panel select', host)?.focus();
    } else if (button.dataset.chip) {
      state.filters[button.dataset.chip] = '';
      state.page = 1;
      render();
      remember();
    } else if (button.hasAttribute('data-clear-filters')) {
      state.filters = {};
      state.q = '';
      state.page = 1;
      render();
      remember();
    } else if (button.dataset.page) {
      state.page += Number(button.dataset.page);
      refreshBody();
    } else if (config.onAction) {
      config.onAction(button, { refresh: refreshBody });
    }
  });
  const onKey = (event) => {
    if (event.key === '/' && !/^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName || '') && host.isConnected) {
      event.preventDefault();
      $('[data-search]', host)?.focus();
    }
    if (event.key === 'Escape' && state.open && host.isConnected) {
      state.open = false;
      $('.filters__panel', host).hidden = true;
      $('[data-filters]', host)?.setAttribute('aria-expanded', 'false');
      $('[data-filters]', host)?.focus();
    }
  };
  document.addEventListener('keydown', onKey);

  render();
  return { refresh: refreshBody, destroy: () => document.removeEventListener('keydown', onKey) };
}
