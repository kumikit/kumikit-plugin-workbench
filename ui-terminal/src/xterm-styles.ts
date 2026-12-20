/**
 * Bridges `@xterm/xterm` v6's dynamically injected `<style>` elements (theme ANSI color
 * classes, cursor styles, cell dimensions, scrollbars) into a constructed `CSSStyleSheet`
 * in `document.adoptedStyleSheets`.
 *
 * Kumikit's sandboxed panel CSP sets `style-src {own}` without `'unsafe-inline'`, which
 * blocks inline `<style>` tags while allowing CSSOM `adoptedStyleSheets`.
 */
export interface XtermStyleBridge {
  sync(): void;
  dispose(): void;
}

export function adoptXtermStyles(root: HTMLElement, doc: Document = root.ownerDocument): XtermStyleBridge {
  const canAdopt = typeof CSSStyleSheet !== 'undefined' && 'adoptedStyleSheets' in doc;
  const sheet = canAdopt ? new CSSStyleSheet() : undefined;
  let lastCss = '';

  const ensureAdopted = () => {
    if (!sheet) return;
    const current = Array.from(doc.adoptedStyleSheets ?? []);
    if (!current.includes(sheet)) {
      doc.adoptedStyleSheets = [...current, sheet];
    }
  };

  const sync = () => {
    if (!sheet) return;
    const css = Array.from(root.querySelectorAll('style'))
      .map((s) => s.textContent ?? '')
      .filter((t) => t.length > 0)
      .join('\n');
    ensureAdopted();
    if (css === lastCss) return;
    lastCss = css;
    try {
      sheet.replaceSync(css);
    } catch {
      // Ignore transient/partial CSS text during DOM updates.
    }
  };

  ensureAdopted();
  sync();

  const observer =
    typeof MutationObserver !== 'undefined'
      ? new MutationObserver(() => sync())
      : undefined;
  observer?.observe(root, { childList: true, subtree: true, characterData: true });

  return {
    sync,
    dispose() {
      observer?.disconnect();
      if (sheet && 'adoptedStyleSheets' in doc) {
        doc.adoptedStyleSheets = Array.from(doc.adoptedStyleSheets ?? []).filter((s) => s !== sheet);
      }
    },
  };
}
