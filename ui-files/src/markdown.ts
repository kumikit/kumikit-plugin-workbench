/**
 * Sanitized Markdown renderer matching the UI kernel's subset rules
 * (`web/kernel/src/declarative/markdown.ts`, issue #64):
 * - Raw HTML is escaped and shown as plain text.
 * - Images are rendered as their escaped alt text (no network requests leave the panel).
 * - Links allow only `http:`, `https:`, and `mailto:`; unsafe schemes render as plain text.
 */
import { Marked, type Tokens } from 'marked';

const ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

export const escapeHtml = (s: string): string => s.replace(/[&<>"']/g, (c) => ESCAPES[c]!);

/** Allows only `http:`, `https:`, and `mailto:` link targets. */
export function safeHref(href: string): string | undefined {
  try {
    const u = new URL(href);
    return u.protocol === 'http:' || u.protocol === 'https:' || u.protocol === 'mailto:' ? u.href : undefined;
  } catch {
    return undefined;
  }
}

const marked = new Marked({
  gfm: true,
  breaks: false,
  async: false,
  renderer: {
    html(token: Tokens.HTML | Tokens.Tag) {
      return escapeHtml(token.text);
    },
    image(token: Tokens.Image) {
      return escapeHtml(token.text);
    },
    link(this: { parser: { parseInline(t: Tokens.Generic[]): string } }, token: Tokens.Link) {
      const text = this.parser.parseInline(token.tokens);
      const href = safeHref(token.href);
      if (!href) return text;
      return `<a href="${escapeHtml(href)}" data-kk-link title="${escapeHtml(href)}">${text}</a>`;
    },
  },
});

/** Converts Markdown into sanitized HTML following Kumikit's subset rules. */
export function markdownToSafeHtml(text: string): string {
  return marked.parse(text) as string;
}
