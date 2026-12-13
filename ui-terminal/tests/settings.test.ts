import { describe, expect, it } from 'vitest';

import { DEFAULT_SETTINGS, parseTerminalSettings, resolveFontFamily } from '../src/settings';

describe('terminal settings', () => {
  it('returns defaults for missing or malformed storage values', () => {
    expect(parseTerminalSettings(undefined)).toEqual(DEFAULT_SETTINGS);
    expect(parseTerminalSettings('not json')).toEqual(DEFAULT_SETTINGS);
    expect(parseTerminalSettings('null')).toEqual(DEFAULT_SETTINGS);
  });

  it('clamps numeric values and trims fontFamily', () => {
    expect(
      parseTerminalSettings(JSON.stringify({ fontSize: 4, fontFamily: '  JetBrains Mono  ', scrollback: 999999 })),
    ).toEqual({ fontSize: 8, fontFamily: 'JetBrains Mono', scrollback: 100_000 });
    expect(parseTerminalSettings(JSON.stringify({ fontSize: 64, scrollback: 5 }))).toEqual({
      fontSize: 32,
      fontFamily: '',
      scrollback: 100,
    });
  });

  it('falls back to the theme monospace font when fontFamily is empty', () => {
    expect(resolveFontFamily({ ...DEFAULT_SETTINGS }, { 'font.mono': '"Fira Code", monospace' })).toBe(
      '"Fira Code", monospace',
    );
    expect(
      resolveFontFamily({ ...DEFAULT_SETTINGS, fontFamily: 'Iosevka' }, { 'font.mono': '"Fira Code", monospace' }),
    ).toBe('Iosevka');
  });
});
