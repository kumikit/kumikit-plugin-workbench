/**
 * Start page for the Browser view (issue #63):
 * lists local TCP listeners from `proxy.listeners` (`ctx.ui.listPorts`) on demand with
 * Refresh (no polling), and renders the browser-client fallback ("Open in a new tab")
 * when native child webviews are unavailable.
 */
import type { PortListener } from '@kumikit/ui-sdk';

/**
 * Formats one TCP listener per issue #63:
 * `localhost:5173 — node (pid 1234)` when process and pid are known.
 */
export function formatListenerLabel(listener: PortListener): string {
  const host = `localhost:${listener.port}`;
  const proc = listener.process?.trim();
  const hasPid = typeof listener.pid === 'number' && Number.isFinite(listener.pid);
  if (proc && hasPid) return `${host} — ${proc} (pid ${listener.pid})`;
  if (proc) return `${host} — ${proc}`;
  if (hasPid) return `${host} — pid ${listener.pid}`;
  return host;
}

export interface StartPageOptions {
  /** Whether native child webviews are unavailable (browser client fallback). */
  browserFallback: boolean;
  /** Loads listeners on demand (`ctx.ui.listPorts`). */
  loadListeners: () => Promise<PortListener[]>;
  /** Called when the user selects a listener row. */
  onSelectListener: (listener: PortListener) => void;
  /** Called when the user clicks "Open in a new tab" in fallback mode. */
  onOpenExternal: (url: string) => void;
}

export interface StartPageHandle {
  /** Fetches listeners on demand and updates the list. */
  refresh(): Promise<void>;
  /** Updates the browser-client fallback URL card (when `browserFallback` is true). */
  setFallbackUrl(url: string | undefined): void;
  /** Switches into browser-client fallback mode if webview creation returns `undefined`. */
  setBrowserFallback(enabled: boolean): void;
}

export function mountStartPage(container: HTMLElement, options: StartPageOptions): StartPageHandle {
  const doc = container.ownerDocument;
  let browserFallback = options.browserFallback;
  let fallbackUrl: string | undefined;
  let requestSeq = 0;

  container.replaceChildren();
  container.className = 'kk-browser-start';

  // Fallback card for browser client (shown only when webviews are unavailable).
  const fallbackCard = doc.createElement('section');
  fallbackCard.className = 'kk-browser-fallback';
  fallbackCard.setAttribute('aria-label', 'Browser client fallback');
  fallbackCard.hidden = !browserFallback;

  const fallbackText = doc.createElement('p');
  fallbackText.className = 'kk-browser-start-hint';
  fallbackText.textContent =
    'Embedded browser previews run in the Kumikit desktop app. Open a URL in a new browser tab instead.';

  const fallbackUrlEl = doc.createElement('div');
  fallbackUrlEl.className = 'kk-browser-fallback-url';
  fallbackUrlEl.hidden = true;

  const openTabBtn = doc.createElement('button');
  openTabBtn.type = 'button';
  openTabBtn.className = 'kk-browser-btn kk-browser-btn-primary';
  openTabBtn.textContent = 'Open in a new tab';
  openTabBtn.hidden = true;
  openTabBtn.addEventListener('click', () => {
    if (fallbackUrl) options.onOpenExternal(fallbackUrl);
  });

  fallbackCard.append(fallbackText, fallbackUrlEl, openTabBtn);

  // Header + Refresh button (on demand, no polling).
  const head = doc.createElement('div');
  head.className = 'kk-browser-start-head';

  const title = doc.createElement('h2');
  title.className = 'kk-browser-start-title';
  title.textContent = 'Local servers';

  const refreshBtn = doc.createElement('button');
  refreshBtn.type = 'button';
  refreshBtn.className = 'kk-browser-btn';
  refreshBtn.textContent = 'Refresh';
  refreshBtn.addEventListener('click', () => {
    void refresh();
  });

  head.append(title, refreshBtn);

  const hint = doc.createElement('p');
  hint.className = 'kk-browser-start-hint';
  hint.textContent = 'Open a listening port on this core, or type a URL, hostname, or localhost port above.';

  const listRegion = doc.createElement('div');
  listRegion.className = 'kk-browser-list-region';
  listRegion.setAttribute('aria-live', 'polite');

  container.append(fallbackCard, head, hint, listRegion);

  function syncFallbackCard(): void {
    fallbackCard.hidden = !browserFallback;
    if (browserFallback && fallbackUrl) {
      fallbackUrlEl.textContent = fallbackUrl;
      fallbackUrlEl.hidden = false;
      openTabBtn.hidden = false;
    } else {
      fallbackUrlEl.textContent = '';
      fallbackUrlEl.hidden = true;
      openTabBtn.hidden = true;
    }
  }

  function renderListeners(listeners: readonly PortListener[]): void {
    listRegion.replaceChildren();
    if (listeners.length === 0) {
      const empty = doc.createElement('p');
      empty.className = 'kk-browser-empty';
      empty.textContent = 'No local TCP listeners found on this core.';
      listRegion.append(empty);
      return;
    }
    const ul = doc.createElement('ul');
    ul.className = 'kk-browser-listeners';
    ul.setAttribute('aria-label', 'Local TCP listeners');

    for (const listener of listeners) {
      const li = doc.createElement('li');
      const btn = doc.createElement('button');
      btn.type = 'button';
      btn.className = 'kk-browser-listener';
      btn.dataset.port = String(listener.port);

      const label = doc.createElement('span');
      label.className = 'kk-browser-listener-label';
      label.textContent = formatListenerLabel(listener);

      const action = doc.createElement('span');
      action.className = 'kk-browser-listener-open';
      action.textContent = browserFallback ? 'Open in new tab' : 'Open';

      btn.append(label, action);
      btn.addEventListener('click', () => options.onSelectListener(listener));
      li.append(btn);
      ul.append(li);
    }

    listRegion.append(ul);
  }

  function renderError(message: string): void {
    listRegion.replaceChildren();
    const err = doc.createElement('p');
    err.className = 'kk-browser-error';
    err.setAttribute('role', 'alert');
    err.textContent = message;
    listRegion.append(err);
  }

  let lastListeners: PortListener[] | undefined;

  async function refresh(): Promise<void> {
    const seq = ++requestSeq;
    refreshBtn.disabled = true;
    if (lastListeners === undefined) {
      listRegion.replaceChildren();
      const loading = doc.createElement('p');
      loading.className = 'kk-browser-empty';
      loading.textContent = 'Checking local servers…';
      listRegion.append(loading);
    }
    try {
      const listeners = await options.loadListeners();
      if (seq !== requestSeq) return;
      lastListeners = listeners;
      renderListeners(listeners);
    } catch (e: unknown) {
      if (seq !== requestSeq) return;
      lastListeners = undefined;
      renderError(e instanceof Error ? e.message : String(e));
    } finally {
      if (seq === requestSeq) {
        refreshBtn.disabled = false;
      }
    }
  }

  syncFallbackCard();

  return {
    refresh,
    setFallbackUrl(url: string | undefined) {
      fallbackUrl = url;
      syncFallbackCard();
    },
    setBrowserFallback(enabled: boolean) {
      browserFallback = enabled;
      syncFallbackCard();
      if (lastListeners !== undefined) {
        renderListeners(lastListeners);
      }
    },
  };
}
