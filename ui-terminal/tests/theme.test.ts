import { describe, expect, it } from 'vitest';

import { mapThemeToXterm, mixColors, parseCssColor } from '../src/theme';

describe('theme -> xterm mapping', () => {
  it('parses hex, rgb/rgba and hsl/hsla colors', () => {
    expect(parseCssColor('#abc')).toEqual({ r: 0xaa, g: 0xbb, b: 0xcc, a: 1 });
    expect(parseCssColor('#102030')).toEqual({ r: 0x10, g: 0x20, b: 0x30, a: 1 });
    expect(parseCssColor('rgb(10, 20, 30)')).toEqual({ r: 10, g: 20, b: 30, a: 1 });
    expect(parseCssColor('rgba(10, 20, 30, 0.5)')).toEqual({ r: 10, g: 20, b: 30, a: 0.5 });
    expect(parseCssColor('hsl(0, 100%, 50%)')).toEqual({ r: 255, g: 0, b: 0, a: 1 });
    expect(parseCssColor('not-a-color')).toBeNull();
  });

  it('mixes colors 20% toward foreground for bright ANSI variants', () => {
    expect(mixColors('#000000', '#ffffff', 0.2)).toBe('#333333');
    expect(mixColors('#ff0000', '#ffffff', 0.2)).toBe('#ff3333');
  });

  it('maps Kumikit tokens onto the xterm palette for dark and light themes', () => {
    const tokens = {
      'code.background': '#101216',
      'code.text': '#e6edf3',
      accent: '#3b82f6',
      'surface.selected': '#1e293b',
      'surface.panel': '#14171d',
      'text.primary': '#f0f6fc',
      'state.danger': '#ef4444',
      'state.success': '#22c55e',
      'state.warning': '#eab308',
      'state.info': '#38bdf8',
      'syntax.keyword': '#c084fc',
      'syntax.function': '#2dd4bf',
    };

    const dark = mapThemeToXterm(tokens, 'dark');
    expect(dark.background).toBe('#101216');
    expect(dark.foreground).toBe('#e6edf3');
    expect(dark.cursor).toBe('#3b82f6');
    expect(dark.selectionBackground).toBe('#1e293b');
    expect(dark.red).toBe('#ef4444');
    expect(dark.green).toBe('#22c55e');
    expect(dark.yellow).toBe('#eab308');
    expect(dark.blue).toBe('#38bdf8');
    expect(dark.magenta).toBe('#c084fc');
    expect(dark.cyan).toBe('#2dd4bf');
    expect(dark.black).toBe('#14171d');
    expect(dark.white).toBe('#f0f6fc');
    expect(dark.brightRed).toBe(mixColors('#ef4444', '#e6edf3', 0.2));
    expect(dark.brightCyan).toBe(mixColors('#2dd4bf', '#e6edf3', 0.2));

    const light = mapThemeToXterm(tokens, 'light');
    expect(light.black).toBe('#f0f6fc');
    expect(light.white).toBe('#14171d');
  });
});
