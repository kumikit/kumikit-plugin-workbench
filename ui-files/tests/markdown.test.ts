import { describe, expect, it } from 'vitest';

import { markdownToSafeHtml, safeHref } from '../src/markdown';

describe('sanitized Markdown renderer', () => {
  it('escapes raw HTML instead of injecting tags', () => {
    const html = markdownToSafeHtml('<script>alert(1)</script>\n\n<img src=x onerror=alert(1)>');
    expect(html).not.toContain('<script>');
    expect(html).not.toContain('<img');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
  });

  it('renders Markdown images as alt text without remote img tags', () => {
    const html = markdownToSafeHtml('![Diagram <v1>](https://example.com/pic.png)');
    expect(html).not.toContain('<img');
    expect(html).toContain('Diagram &lt;v1&gt;');
  });

  it('allows only http/https/mailto links and strips dangerous schemes', () => {
    expect(safeHref('https://kumikit.dev/docs')).toBe('https://kumikit.dev/docs');
    expect(safeHref('mailto:dev@kumikit.dev')).toBe('mailto:dev@kumikit.dev');
    expect(safeHref('javascript:alert(1)')).toBeUndefined();
    expect(safeHref('data:text/html,<h1>hi</h1>')).toBeUndefined();

    const safe = markdownToSafeHtml('[Docs](https://kumikit.dev/docs)');
    expect(safe).toContain('<a href="https://kumikit.dev/docs" data-kk-link');

    const unsafe = markdownToSafeHtml('[Click](javascript:alert(1))');
    expect(unsafe).not.toContain('<a');
    expect(unsafe).toContain('Click');
  });
});
