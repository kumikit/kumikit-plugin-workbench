/**
 * Per-client terminal settings kept in panel storage (issue #62).
 */

export const SETTINGS_STORAGE_KEY = 'settings';

export interface TerminalSettings {
  fontSize: number;
  fontFamily: string;
  scrollback: number;
}

export const DEFAULT_SETTINGS: Readonly<TerminalSettings> = {
  fontSize: 13,
  fontFamily: '',
  scrollback: 5000,
};

export const FONT_SIZE_MIN = 8;
export const FONT_SIZE_MAX = 32;
export const SCROLLBACK_MIN = 100;
export const SCROLLBACK_MAX = 100_000;

/** Common Nerd Font families appended before generic `monospace` so Private Use Area
 * file/prompt icons render cleanly without replacing the primary monospace font. */
export const NERD_FONT_FALLBACKS =
  '"Symbols Nerd Font Mono", "Symbols Nerd Font", "JetBrainsMono Nerd Font Mono", "JetBrainsMono Nerd Font", "CaskaydiaMono Nerd Font Mono", "CaskaydiaMono Nerd Font", "FiraCode Nerd Font Mono", "FiraCode Nerd Font", "Hack Nerd Font Mono", "Hack Nerd Font", "MesloLGS NF"';

function clampInt(raw: unknown, min: number, max: number, fallback: number): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return fallback;
  return Math.max(min, Math.min(max, Math.round(raw)));
}

/** Parses serialized JSON settings from panel storage, applying defaults and bounds. */
export function parseTerminalSettings(raw: string | undefined): TerminalSettings {
  if (!raw) return { ...DEFAULT_SETTINGS };
  try {
    const parsed = JSON.parse(raw) as Partial<Record<keyof TerminalSettings, unknown>> | null;
    if (!parsed || typeof parsed !== 'object') return { ...DEFAULT_SETTINGS };
    const fontSize = clampInt(parsed.fontSize, FONT_SIZE_MIN, FONT_SIZE_MAX, DEFAULT_SETTINGS.fontSize);
    const scrollback = clampInt(parsed.scrollback, SCROLLBACK_MIN, SCROLLBACK_MAX, DEFAULT_SETTINGS.scrollback);
    const fontFamily = typeof parsed.fontFamily === 'string' ? parsed.fontFamily.trim() : '';
    return { fontSize, fontFamily, scrollback };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

function appendNerdFontFallbacks(stack: string): string {
  if (/nerd font|symbols nerd|\bnf\b/i.test(stack)) return stack;
  const parts = stack
    .split(',')
    .map((p) => p.trim())
    .filter((p) => p.length > 0);
  const genericIdx = parts.findIndex((p) => p.toLowerCase() === 'monospace');
  if (genericIdx >= 0) {
    return [...parts.slice(0, genericIdx), NERD_FONT_FALLBACKS, ...parts.slice(genericIdx)].join(', ');
  }
  return [...parts, NERD_FONT_FALLBACKS, 'monospace'].join(', ');
}

/** Resolves the effective CSS font-family string, falling back to the theme's `font.mono`
 * plus Nerd Font glyph fallbacks before generic `monospace`. */
export function resolveFontFamily(
  settings: TerminalSettings,
  tokens: Readonly<Record<string, string>>,
): string {
  if (settings.fontFamily.trim().length > 0) {
    return appendNerdFontFallbacks(settings.fontFamily.trim());
  }
  const mono = tokens['font.mono']?.trim();
  return appendNerdFontFallbacks(mono && mono.length > 0 ? mono : 'monospace');
}
