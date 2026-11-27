// Оформлення сайту з адмінки: кольори, градієнт фону, шрифти, розміри й форма кнопок.
// Той самий код працює на сервері (рядок <style> у сторінці) і в попередньому перегляді адмінки.

export const FONTS = {
  'cormorant': { label: 'Cormorant Garamond (класична антиква)', family: '"Cormorant Garamond", Georgia, serif', css: '' },
  'playfair-display': { label: 'Playfair Display (контрастна антиква)', family: '"Playfair Display", Georgia, serif', css: 'playfair-display.css' },
  'lora': { label: 'Lora (м’яка антиква)', family: '"Lora", Georgia, serif', css: 'lora.css' },
  'nunito-sans': { label: 'Nunito Sans (м’який гротеск)', family: '"Nunito Sans", "Segoe UI", system-ui, sans-serif', css: '' },
  'inter': { label: 'Inter (нейтральний гротеск)', family: '"Inter", "Segoe UI", system-ui, sans-serif', css: 'inter.css' },
  'manrope': { label: 'Manrope (сучасний гротеск)', family: '"Manrope", "Segoe UI", system-ui, sans-serif', css: 'manrope.css' },
  'montserrat': { label: 'Montserrat (геометричний)', family: '"Montserrat", "Segoe UI", system-ui, sans-serif', css: 'montserrat.css' },
  'golos-text': { label: 'Golos Text (для кирилиці)', family: '"Golos Text", "Segoe UI", system-ui, sans-serif', css: 'golos-text.css' },
  'onest': { label: 'Onest (округлий гротеск)', family: '"Onest", "Segoe UI", system-ui, sans-serif', css: 'onest.css' },
};

export const BUTTON_SHAPES = { pill: 999, rounded: 12, square: 4 };

export const DEFAULT_DESIGN = {
  light: { bg: '#F5F9FE', bg2: '#E3EEFB', surface: '#FFFFFF', tint: '#E9F2FC', ink: '#0A1B33', ink2: '#44597A', accent: '#1450CC', onAccent: '#FFFFFF', line: '#D2E0F0' },
  dark: { bg: '#050A12', bg2: '#0B1730', surface: '#0B1422', tint: '#0E1A2D', ink: '#EAF2FC', ink2: '#A3B6CE', accent: '#78AEFF', onAccent: '#06101F', line: '#1C2C45' },
  gradient: false,
  gradientAngle: 180,
  fontDisplay: 'cormorant',
  fontBody: 'nunito-sans',
  baseSize: 17,
  headingScale: 1,
  radius: 16,
  buttonShape: 'pill',
  buttonHeight: 48,
};

const HEX = /^#([0-9a-f]{6})$/i;
const clampNum = (value, min, max, fallback) => {
  const n = Number(value);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback;
};

/** Приводить налаштування до безпечного вигляду: лише #RRGGBB, відомі шрифти, числа в межах. */
export function normalizeDesign(input = {}) {
  const d = DEFAULT_DESIGN;
  const palette = (mode) => {
    const out = {};
    for (const key of Object.keys(d[mode])) {
      const value = String(input?.[mode]?.[key] || '').trim();
      out[key] = HEX.test(value) ? value.toUpperCase() : d[mode][key];
    }
    return out;
  };
  return {
    light: palette('light'),
    dark: palette('dark'),
    gradient: Boolean(input.gradient),
    gradientAngle: clampNum(input.gradientAngle, 0, 360, d.gradientAngle),
    fontDisplay: FONTS[input.fontDisplay] ? input.fontDisplay : d.fontDisplay,
    fontBody: FONTS[input.fontBody] ? input.fontBody : d.fontBody,
    baseSize: clampNum(input.baseSize, 14, 21, d.baseSize),
    headingScale: clampNum(input.headingScale, 0.8, 1.3, d.headingScale),
    radius: clampNum(input.radius, 0, 32, d.radius),
    buttonShape: BUTTON_SHAPES[input.buttonShape] != null ? input.buttonShape : d.buttonShape,
    buttonHeight: clampNum(input.buttonHeight, 44, 60, d.buttonHeight),
  };
}

function rgb(hex) {
  const n = Number.parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}
/** Змішує два кольори: amount 0 — перший, 1 — другий. */
function mix(a, b, amount) {
  const x = rgb(a);
  const y = rgb(b);
  return `#${x.map((v, i) => Math.round(v + (y[i] - v) * amount).toString(16).padStart(2, '0')).join('')}`;
}

function paletteVars(p, dark) {
  return [
    `--bg:${p.bg}`,
    `--surface:${p.surface}`,
    `--tint:${p.tint}`,
    `--tint-2:${mix(p.tint, p.accent, dark ? 0.12 : 0.08)}`,
    `--line:${p.line}`,
    `--line-strong:${mix(p.line, p.ink, dark ? 0.3 : 0.35)}`,
    `--ink:${p.ink}`,
    `--ink-2:${p.ink2}`,
    `--accent:${p.accent}`,
    `--accent-hover:${dark ? mix(p.accent, '#FFFFFF', 0.2) : mix(p.accent, '#000000', 0.2)}`,
    `--on-accent:${p.onAccent}`,
    `--accent-soft:${mix(p.surface, p.accent, dark ? 0.2 : 0.14)}`,
    `--sky:${mix(p.accent, '#FFFFFF', 0.35)}`,
  ].join(';');
}

/** CSS, що перекриває стандартні токени сайту. Порожній рядок, якщо оформлення не змінювали. */
export function themeCss(raw) {
  if (!raw) return '';
  const d = normalizeDesign(raw);
  const scale = d.headingScale;
  const steps = [1.2, 1.44, 1.728, 2.074, 2.488, 2.986, 3.583]
    .map((value, index) => `--step-${index + 1}:${(index < 2 ? value : value * scale).toFixed(3)}rem`)
    .join(';');
  const gradient = (p) => (d.gradient ? `linear-gradient(${d.gradientAngle}deg, ${p.bg}, ${p.bg2}) fixed` : p.bg);
  return [
    `:root{${paletteVars(d.light, false)};--font-display:${FONTS[d.fontDisplay].family};--font-body:${FONTS[d.fontBody].family};${steps};--radius-m:${d.radius}px;--radius-l:${Math.round(d.radius * 1.5)}px;--btn-radius:${BUTTON_SHAPES[d.buttonShape]}px;--btn-h:${d.buttonHeight}px;--page-bg:${gradient(d.light)}}`,
    `[data-theme="dark"]{${paletteVars(d.dark, true)};--page-bg:${gradient(d.dark)}}`,
    `html{font-size:${((d.baseSize / 16) * 100).toFixed(3)}%}`,
  ].join('\n');
}

/** Файли шрифтів, які треба підключити для вибраних шрифтів. */
export function themeFontFiles(raw) {
  if (!raw) return [];
  const d = normalizeDesign(raw);
  return [...new Set([FONTS[d.fontDisplay].css, FONTS[d.fontBody].css].filter(Boolean))];
}
