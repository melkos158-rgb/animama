// Спільні дрібні утиліти. Модуль працює і в Node (сервер, збірка), і в браузері.

const HTML_ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

/** Екранує текст для вставки в HTML (і в атрибути). */
export function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => HTML_ESCAPES[ch]);
}

/** 1549 → «1 549 ₴» (нерозривні пробіли). */
export function formatPrice(value, currency = '₴') {
  const n = Math.round(Number(value) || 0);
  const digits = String(Math.abs(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
  return `${n < 0 ? '−' : ''}${digits} ${currency}`;
}

/** Українська множина: plural(5, ['товар', 'товари', 'товарів']) → «товарів». */
export function plural(count, forms) {
  const n = Math.abs(Number(count) || 0);
  const n10 = n % 10;
  const n100 = n % 100;
  if (n10 === 1 && n100 !== 11) return forms[0];
  if (n10 >= 2 && n10 <= 4 && (n100 < 12 || n100 > 14)) return forms[1];
  return forms[2];
}

const TRANSLIT = {
  а: 'a', б: 'b', в: 'v', г: 'h', ґ: 'g', д: 'd', е: 'e', є: 'ie', ж: 'zh', з: 'z', и: 'y',
  і: 'i', ї: 'i', й: 'i', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's',
  т: 't', у: 'u', ф: 'f', х: 'kh', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'shch', ю: 'iu', я: 'ia',
  ь: '', ъ: '', ы: 'y', э: 'e', ё: 'io',
};

/** «Вітамін D3 4000 МО» → «vitamin-d3-4000-mo». */
export function slugify(input) {
  const lower = String(input ?? '').toLowerCase();
  let out = '';
  for (const ch of lower) out += ch in TRANSLIT ? TRANSLIT[ch] : ch;
  return out
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/['’ʼ`]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
}

/** Нормалізація для пошуку: регістр, апострофи, зайві пробіли. */
export function normalize(value) {
  return String(value ?? '')
    .toLowerCase()
    .replace(/['’ʼ`]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Простий текст → HTML. Порожній рядок розділяє абзаци,
 * рядки з «- » на початку стають маркованим списком. Увесь вміст екранується.
 */
/** Рядок тексту з адмінки: екранується, потім **жирний** і [текст](адреса) стають розміткою. */
function inline(text) {
  return esc(text)
    .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>')
    .replace(/\[([^\]\n]+)\]\(([^)\s]+)\)/g, (match, label, href) => {
      const url = href.replace(/&amp;/g, '&');
      if (!/^(https?:\/\/|mailto:|tel:|\/)/i.test(url)) return match;
      const external = /^https?:/i.test(url);
      return `<a href="${esc(url)}"${external ? ' target="_blank" rel="noopener"' : ''}>${label}</a>`;
    });
}

export function richText(text) {
  const blocks = String(text ?? '')
    .replace(/\r\n?/g, '\n')
    .split(/\n{2,}/)
    .map((block) => block.trim())
    .filter(Boolean);
  const isItem = (line) => /^[-•]\s+/.test(line);
  let html = '';
  for (const block of blocks) {
    const lines = block.split('\n').map((line) => line.trim()).filter(Boolean);
    let para = [];
    let items = [];
    const flushPara = () => {
      if (para.length) html += `<p>${para.map(inline).join('<br>')}</p>`;
      para = [];
    };
    const flushItems = () => {
      if (items.length) html += `<ul>${items.map((item) => `<li>${inline(item)}</li>`).join('')}</ul>`;
      items = [];
    };
    for (const line of lines) {
      if (isItem(line)) {
        flushPara();
        items.push(line.replace(/^[-•]\s+/, ''));
      } else {
        flushItems();
        para.push(line);
      }
    }
    flushPara();
    flushItems();
  }
  return html;
}

/** Перший абзац без розмітки: для описів у meta та картках. */
export function firstParagraph(text, max = 160) {
  const first = String(text ?? '').replace(/\r\n?/g, '\n').split(/\n{2,}/)[0] || '';
  const flat = first.replace(/^[-•]\s+/gm, '').replace(/\s+/g, ' ').trim();
  if (flat.length <= max) return flat;
  const cut = flat.slice(0, max - 1);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(' '), max - 30))}…`;
}

/** Короткий випадковий ідентифікатор. */
export function uid(prefix = 'id') {
  const rand = Math.random().toString(36).slice(2, 8);
  return `${prefix}-${Date.now().toString(36)}${rand}`;
}

export function clone(value) {
  return typeof structuredClone === 'function' ? structuredClone(value) : JSON.parse(JSON.stringify(value));
}

/** «+38 (063) 897-62-08» → «tel:+380638976208». */
export function telHref(phone) {
  const digits = String(phone ?? '').replace(/[^\d+]/g, '');
  return digits ? `tel:${digits}` : '';
}

/** «@luna_support» або посилання → https://t.me/luna_support. */
export function telegramHref(handle) {
  const value = String(handle ?? '').trim();
  if (!value) return '';
  if (/^https?:\/\//i.test(value)) return safeUrl(value);
  const name = value.replace(/^@/, '').replace(/[^\w]/g, '');
  return name ? `https://t.me/${name}` : '';
}

/** Пропускає лише безпечні адреси посилань. */
export function safeUrl(url) {
  const value = String(url ?? '').trim();
  if (!value) return '';
  if (/^(https?:|mailto:|tel:)/i.test(value)) return value;
  if (/^[a-z][a-z0-9+.-]*:/i.test(value)) return '';
  return value;
}

/** Дата для інтерфейсу: «27 листопада 2026, 19:08». */
export function formatDate(iso, { time = true, locale = 'uk-UA' } = {}) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const options = { day: 'numeric', month: 'long', year: 'numeric' };
  if (time) Object.assign(options, { hour: '2-digit', minute: '2-digit' });
  return new Intl.DateTimeFormat(locale, options).format(date);
}
