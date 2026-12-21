import { describe, expect, it } from 'vitest';

async function readPanelCss(): Promise<string> {
  const fsMod = 'node:fs';
  const fs = (await import(/* @vite-ignore */ fsMod)) as { readFileSync(path: URL, enc: 'utf8'): string };
  return fs.readFileSync(new URL('../package/panel.css', import.meta.url), 'utf8');
}

function ruleBody(css: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = css.match(new RegExp(`(?:^|\\n)${escaped}\\s*\\{([^}]*)\\}`));
  return match?.[1] ?? '';
}

describe('terminal layout padding', () => {
  it('places padding on .term-stack and keeps .term-host padding at 0 so FitAddon does not clip the bottom row', async () => {
    const css = await readPanelCss();
    const stack = ruleBody(css, '.term-stack');
    const host = ruleBody(css, '.term-host');
    expect(stack).toMatch(/padding:\s*6px\s+8px\s+10px\s*;/);
    expect(host).toMatch(/padding:\s*0\s*;/);
  });
});
