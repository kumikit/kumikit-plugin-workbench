/**
 * Maps Kumikit `--kk-*` theme tokens to an xterm.js `ITheme` (issue #62).
 * Bright ANSI colors are mixed 20% toward the terminal foreground (`code.text`).
 */
import type { ITheme } from '@xterm/xterm';

export interface Rgba {
  r: number;
  g: number;
  b: number;
  a: number;
}

function clampByte(n: number): number {
  return Math.max(0, Math.min(255, Math.round(n)));
}

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const hp = (((h % 360) + 360) % 360) / 60;
  const x = c * (1 - Math.abs((hp % 2) - 1));
  let r = 0;
  let g = 0;
  let b = 0;
  if (hp < 1) [r, g, b] = [c, x, 0];
  else if (hp < 2) [r, g, b] = [x, c, 0];
  else if (hp < 3) [r, g, b] = [0, c, x];
  else if (hp < 4) [r, g, b] = [0, x, c];
  else if (hp < 5) [r, g, b] = [x, 0, c];
  else [r, g, b] = [c, 0, x];
  const m = l - c / 2;
  return [clampByte((r + m) * 255), clampByte((g + m) * 255), clampByte((b + m) * 255)];
}

/** Parses CSS hex (`#rgb`, `#rrggbb`, `#rrggbbaa`), `rgb()`/`rgba()`, or `hsl()`/`hsla()`. */
export function parseCssColor(raw: string): Rgba | null {
  const s = raw.trim();
  if (s.startsWith('#')) {
    const hex = s.slice(1);
    if (/^[0-9a-f]{3}$/i.test(hex)) {
      return {
        r: parseInt(hex[0]! + hex[0]!, 16),
        g: parseInt(hex[1]! + hex[1]!, 16),
        b: parseInt(hex[2]! + hex[2]!, 16),
        a: 1,
      };
    }
    if (/^[0-9a-f]{6}$/i.test(hex)) {
      return {
        r: parseInt(hex.slice(0, 2), 16),
        g: parseInt(hex.slice(2, 4), 16),
        b: parseInt(hex.slice(4, 6), 16),
        a: 1,
      };
    }
    if (/^[0-9a-f]{8}$/i.test(hex)) {
      return {
        r: parseInt(hex.slice(0, 2), 16),
        g: parseInt(hex.slice(2, 4), 16),
        b: parseInt(hex.slice(4, 6), 16),
        a: parseInt(hex.slice(6, 8), 16) / 255,
      };
    }
    return null;
  }

  const rgbMatch = /^rgba?\(\s*([\d.]+)\s*[,\s]\s*([\d.]+)\s*[,\s]\s*([\d.]+)(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/i.exec(s);
  if (rgbMatch) {
    const rawAlpha = rgbMatch[4];
    const alpha =
      rawAlpha === undefined
        ? 1
        : rawAlpha.endsWith('%')
          ? parseFloat(rawAlpha) / 100
          : parseFloat(rawAlpha);
    return {
      r: clampByte(parseFloat(rgbMatch[1]!)),
      g: clampByte(parseFloat(rgbMatch[2]!)),
      b: clampByte(parseFloat(rgbMatch[3]!)),
      a: Math.max(0, Math.min(1, alpha)),
    };
  }

  const hslMatch = /^hsla?\(\s*([-\d.]+)(?:deg)?\s*[,\s]\s*([\d.]+)%\s*[,\s]\s*([\d.]+)%(?:\s*[,/]\s*([\d.]+%?))?\s*\)$/i.exec(s);
  if (hslMatch) {
    const [r, g, b] = hslToRgb(
      parseFloat(hslMatch[1]!),
      Math.max(0, Math.min(1, parseFloat(hslMatch[2]!) / 100)),
      Math.max(0, Math.min(1, parseFloat(hslMatch[3]!) / 100)),
    );
    const rawAlpha = hslMatch[4];
    const alpha =
      rawAlpha === undefined
        ? 1
        : rawAlpha.endsWith('%')
          ? parseFloat(rawAlpha) / 100
          : parseFloat(rawAlpha);
    return { r, g, b, a: Math.max(0, Math.min(1, alpha)) };
  }

  return null;
}

function toHex(c: Rgba): string {
  const h = (n: number) => clampByte(n).toString(16).padStart(2, '0');
  if (c.a < 0.999) {
    return `#${h(c.r)}${h(c.g)}${h(c.b)}${h(c.a * 255)}`;
  }
  return `#${h(c.r)}${h(c.g)}${h(c.b)}`;
}

/** Mixes `base` toward `target` by `weight` (0..1). Falls back to `base` if unparseable. */
export function mixColors(base: string, target: string, weight: number): string {
  const a = parseCssColor(base);
  const b = parseCssColor(target);
  if (!a || !b) return base;
  const w = Math.max(0, Math.min(1, weight));
  return toHex({
    r: a.r + (b.r - a.r) * w,
    g: a.g + (b.g - a.g) * w,
    b: a.b + (b.b - a.b) * w,
    a: a.a + (b.a - a.a) * w,
  });
}

function token(tokens: Readonly<Record<string, string>>, key: string, fallback: string): string {
  const val = tokens[key]?.trim();
  return val && val.length > 0 ? val : fallback;
}

/** Builds an xterm `ITheme` from Kumikit theme tokens and appearance. */
export function mapThemeToXterm(
  tokens: Readonly<Record<string, string>>,
  appearance: 'light' | 'dark',
): ITheme {
  const isLight = appearance === 'light';
  const background = token(tokens, 'code.background', isLight ? '#f7f7f7' : '#18181b');
  const foreground = token(tokens, 'code.text', isLight ? '#18181b' : '#f4f4f5');
  const cursor = token(tokens, 'accent', isLight ? '#2563eb' : '#60a5fa');
  const selectionBackground = token(tokens, 'surface.selected', isLight ? '#dbeafe' : '#27272a');

  const red = token(tokens, 'state.danger', '#dc2626');
  const green = token(tokens, 'state.success', '#16a34a');
  const yellow = token(tokens, 'state.warning', '#ca8a04');
  const blue = token(tokens, 'state.info', '#2563eb');
  const magenta = token(tokens, 'syntax.keyword', '#9333ea');
  const cyan = token(tokens, 'syntax.function', '#0891b2');

  const surface = token(tokens, 'surface.panel', background);
  const text = token(tokens, 'text.primary', foreground);
  const black = isLight ? text : surface;
  const white = isLight ? surface : text;

  const bright = (c: string) => mixColors(c, foreground, 0.2);

  return {
    background,
    foreground,
    cursor,
    cursorAccent: background,
    selectionBackground,
    black,
    red,
    green,
    yellow,
    blue,
    magenta,
    cyan,
    white,
    brightBlack: bright(black),
    brightRed: bright(red),
    brightGreen: bright(green),
    brightYellow: bright(yellow),
    brightBlue: bright(blue),
    brightMagenta: bright(magenta),
    brightCyan: bright(cyan),
    brightWhite: bright(white),
  };
}
