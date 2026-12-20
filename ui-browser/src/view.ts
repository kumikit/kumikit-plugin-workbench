/**
 * Browser view tab (`slot: 'view'`, `id: 'browser'`, issue #63):
 * - Toolbar: back, forward, reload, address bar, element picking, open in system browser
 * - Start page: `ctx.ui.listPorts` with on-demand Refresh (no webview created until first navigation)
 * - Localhost URLs routed through `ctx.ui.openPort` for remote cores
 * - Browser-client fallback when `ctx.ui.webview` is unavailable ("Open in a new tab")
 */
import {
  isComposing,
  type Dispose,
  type InspectorProps,
  type PluginContext,
  type PortListener,
  type ThreadAddress,
  type ViewProps,
  type WebviewHandle,
} from '@kumikit/ui-sdk';

const SVG_NS = 'http://www.w3.org/2000/svg';

function makePickIcon(doc: Document): SVGSVGElement {
  const svg = doc.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('width', '14');
  svg.setAttribute('height', '14');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.5');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  const frame = doc.createElementNS(SVG_NS, 'path');
  frame.setAttribute('d', 'M13.5 7.5V3.5a1 1 0 0 0-1-1h-9a1 1 0 0 0-1 1v9a1 1 0 0 0 1 1h4');
  const cursor = doc.createElementNS(SVG_NS, 'path');
  cursor.setAttribute('d', 'M8.5 8.5L14 10.5l-2.4.9-.9 2.4-2.2-5.3Z');
  svg.append(frame, cursor);
  return svg;
}

function makeExternalIcon(doc: Document): SVGSVGElement {
  const svg = doc.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('width', '14');
  svg.setAttribute('height', '14');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.5');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');
  const box = doc.createElementNS(SVG_NS, 'path');
  box.setAttribute('d', 'M12 9v3.5a1 1 0 0 1-1 1H3.5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1H7');
  const arrow = doc.createElementNS(SVG_NS, 'polyline');
  arrow.setAttribute('points', '9.5 2.5 13.5 2.5 13.5 6.5');
  const diag = doc.createElementNS(SVG_NS, 'line');
  diag.setAttribute('x1', '7');
  diag.setAttribute('y1', '9');
  diag.setAttribute('x2', '13.5');
  diag.setAttribute('y2', '2.5');
  svg.append(box, arrow, diag);
  return svg;
}

import { parseAddress, titleFromUrl, toDisplayUrl, type ParsedAddress } from './address';
import { formatPickedElement } from './picker';
import { mountStartPage } from './start-page';
import { createHandleTarget, type BrowserTarget } from './tools';

export interface BrowserViewArgs {
  url?: string;
  workspace?: string;
}

export interface MountedBrowserView {
  readonly key: string;
  readonly connection: string;
  readonly workspace: string | undefined;
  readonly thread: string | undefined;
  readonly target: BrowserTarget;
  lastActiveAt: number;
  close(): void;
}

export interface BrowserViewRegistry {
  register(view: MountedBrowserView): Dispose;
  touch(key: string): void;
}

function readArgs(raw: unknown): BrowserViewArgs {
  if (!raw || typeof raw !== 'object') return {};
  const obj = raw as Record<string, unknown>;
  const out: BrowserViewArgs = {};
  if (typeof obj.url === 'string' && obj.url.trim()) out.url = obj.url.trim();
  if (typeof obj.workspace === 'string' && obj.workspace.trim()) out.workspace = obj.workspace.trim();
  return out;
}

export function mountBrowserView(
  ctx: PluginContext,
  props: ViewProps | InspectorProps,
  registry: BrowserViewRegistry,
  el: HTMLElement,
): Dispose {
  const doc = el.ownerDocument;
  const viewHandle = 'view' in props ? props.view : undefined;
  const initialArgs = readArgs('args' in props ? props.args : undefined);
  const connectionId = props.connection.id;
  const workspace = props.workspace ?? initialArgs.workspace;
  const thread = 'thread' in props ? props.thread : 'address' in props ? props.address?.thread : undefined;
  const viewKey = viewHandle?.key ?? `inspector:${connectionId}:${workspace ?? ''}`;

  let browserFallback = typeof ctx.ui.webview !== 'function';
  let handle: WebviewHandle | undefined;
  let offHandle: Dispose | undefined;
  let currentDisplayUrl = '';
  let currentOpenableUrl = '';
  let picking = false;
  let unmounted = false;
  let navAbort: AbortController | undefined;

  // Root layout
  const root = doc.createElement('div');
  root.className = 'kk-browser-root';

  // Toolbar
  const toolbar = doc.createElement('div');
  toolbar.className = 'kk-browser-toolbar';
  toolbar.setAttribute('role', 'toolbar');
  toolbar.setAttribute('aria-label', 'Browser controls');

  const navGroup = doc.createElement('div');
  navGroup.className = 'kk-browser-nav';

  const backBtn = doc.createElement('button');
  backBtn.type = 'button';
  backBtn.className = 'kk-browser-btn';
  backBtn.setAttribute('aria-label', 'Back');
  backBtn.title = 'Back';
  backBtn.textContent = '←';
  backBtn.disabled = true;

  const forwardBtn = doc.createElement('button');
  forwardBtn.type = 'button';
  forwardBtn.className = 'kk-browser-btn';
  forwardBtn.setAttribute('aria-label', 'Forward');
  forwardBtn.title = 'Forward';
  forwardBtn.textContent = '→';
  forwardBtn.disabled = true;

  const reloadBtn = doc.createElement('button');
  reloadBtn.type = 'button';
  reloadBtn.className = 'kk-browser-btn';
  reloadBtn.setAttribute('aria-label', 'Reload');
  reloadBtn.title = 'Reload';
  reloadBtn.textContent = '↻';
  reloadBtn.disabled = true;

  navGroup.append(backBtn, forwardBtn, reloadBtn);

  const form = doc.createElement('form');
  form.className = 'kk-browser-form';

  const addressInput = doc.createElement('input');
  addressInput.type = 'text';
  addressInput.className = 'kk-browser-address';
  addressInput.setAttribute('aria-label', 'Address');
  addressInput.placeholder = 'Enter URL, hostname, or localhost port';
  addressInput.autocomplete = 'off';
  addressInput.spellcheck = false;

  form.append(addressInput);

  const actions = doc.createElement('div');
  actions.className = 'kk-browser-actions';

  const pickBtn = doc.createElement('button');
  pickBtn.type = 'button';
  pickBtn.className = 'kk-browser-btn kk-browser-icon-btn';
  pickBtn.setAttribute('aria-label', 'Pick element');
  pickBtn.setAttribute('aria-pressed', 'false');
  pickBtn.title = 'Pick an element on the page to insert into the composer';
  pickBtn.append(makePickIcon(doc));
  pickBtn.disabled = true;

  const externalBtn = doc.createElement('button');
  externalBtn.type = 'button';
  externalBtn.className = 'kk-browser-btn kk-browser-icon-btn';
  externalBtn.setAttribute('aria-label', 'Open in system browser');
  externalBtn.title = 'Open in system browser';
  externalBtn.append(makeExternalIcon(doc));
  externalBtn.disabled = true;

  actions.append(pickBtn, externalBtn);
  toolbar.append(navGroup, form, actions);

  // Dismissible status / error banner
  const banner = doc.createElement('div');
  banner.className = 'kk-browser-banner';
  banner.setAttribute('role', 'status');
  banner.hidden = true;

  const bannerText = doc.createElement('span');
  bannerText.className = 'kk-browser-banner-text';

  const bannerDismiss = doc.createElement('button');
  bannerDismiss.type = 'button';
  bannerDismiss.className = 'kk-browser-btn';
  bannerDismiss.setAttribute('aria-label', 'Dismiss notice');
  bannerDismiss.textContent = 'Dismiss';
  bannerDismiss.addEventListener('click', () => hideBanner());

  banner.append(bannerText, bannerDismiss);

  // Body: start page + native webview host (no webview until first navigation)
  const body = doc.createElement('div');
  body.className = 'kk-browser-body';

  const startHost = doc.createElement('div');
  const webviewHost = doc.createElement('div');
  webviewHost.className = 'kk-browser-webview';
  webviewHost.setAttribute('aria-label', 'Web page');
  webviewHost.hidden = true;

  body.append(startHost, webviewHost);
  root.append(toolbar, banner, body);
  el.replaceChildren(root);

  function showBanner(message: string, tone: 'info' | 'warning' | 'danger' = 'info'): void {
    banner.dataset.tone = tone;
    bannerText.textContent = message;
    banner.hidden = false;
  }

  function hideBanner(): void {
    banner.hidden = true;
    bannerText.textContent = '';
  }

  function syncToolbar(): void {
    const hasPage = handle !== undefined;
    navGroup.hidden = browserFallback;
    pickBtn.hidden = browserFallback;
    backBtn.disabled = !hasPage;
    forwardBtn.disabled = !hasPage;
    reloadBtn.disabled = !hasPage;
    pickBtn.disabled = !hasPage || typeof handle?.pick !== 'function';
    pickBtn.setAttribute('aria-pressed', picking ? 'true' : 'false');
    const externalLabel = browserFallback ? 'Open in new tab' : 'Open in system browser';
    externalBtn.setAttribute('aria-label', externalLabel);
    externalBtn.title = externalLabel;
    externalBtn.disabled = !currentOpenableUrl || typeof ctx.ui.openExternal !== 'function';
  }

  function saveArgs(url: string): void {
    const next: BrowserViewArgs = { url };
    if (workspace) next.workspace = workspace;
    viewHandle?.setArgs(next);
  }

  function enterFallbackMode(url?: string): void {
    browserFallback = true;
    webviewHost.hidden = true;
    startHost.hidden = false;
    startPage.setBrowserFallback(true);
    if (url) {
      currentDisplayUrl = url;
      currentOpenableUrl = url;
      addressInput.value = url;
      startPage.setFallbackUrl(url);
      viewHandle?.setTitle(titleFromUrl(url));
    }
    syncToolbar();
  }

  function openExternalUrl(url: string): void {
    if (!ctx.ui.openExternal) {
      showBanner('Opening external links is not available in this window.', 'warning');
      return;
    }
    void ctx.ui.openExternal(url).catch((e: unknown) => {
      showBanner(e instanceof Error ? e.message : String(e), 'danger');
    });
  }

  const target = createHandleTarget({
    getHandle: () => handle,
    openHandle: (url) => {
      if (unmounted || typeof ctx.ui.webview !== 'function') return undefined;
      startHost.hidden = true;
      webviewHost.hidden = false;
      const created = ctx.ui.webview(webviewHost, { url });
      if (!created) {
        enterFallbackMode(currentDisplayUrl || url);
        return undefined;
      }
      handle = created;
      offHandle = created.onEvent((ev) => {
        if (unmounted) return;
        registry.touch(viewKey);
        if (ev.kind === 'loading') {
          const display = toDisplayUrl(ev.url, target.getProxyMapping());
          currentDisplayUrl = display;
          currentOpenableUrl = ev.url;
          if (doc.activeElement !== addressInput) addressInput.value = display;
          viewHandle?.setStatus('running');
          syncToolbar();
        } else if (ev.kind === 'loaded') {
          const display = toDisplayUrl(ev.url, target.getProxyMapping());
          currentDisplayUrl = display;
          currentOpenableUrl = ev.url;
          if (doc.activeElement !== addressInput) addressInput.value = display;
          viewHandle?.setStatus('idle');
          if (!created.title) viewHandle?.setTitle(titleFromUrl(display));
          saveArgs(display);
          syncToolbar();
        } else if (ev.kind === 'title') {
          viewHandle?.setTitle(ev.title || titleFromUrl(currentDisplayUrl));
        } else if (ev.kind === 'blocked') {
          viewHandle?.setStatus('idle');
          showBanner(`Navigation blocked: ${ev.url}`, 'warning');
        } else if (ev.kind === 'new_window') {
          showBanner(`Blocked popup window: ${ev.url}`, 'info');
        }
      });
      syncToolbar();
      return created;
    },
    openPort: ctx.ui.openPort
      ? (port) => ctx.ui.openPort!(port, { connection: connectionId })
      : undefined,
    onNavigated: (displayUrl, actualUrl) => {
      currentDisplayUrl = displayUrl;
      currentOpenableUrl = actualUrl;
      if (doc.activeElement !== addressInput) addressInput.value = displayUrl;
      saveArgs(displayUrl);
      syncToolbar();
    },
  });

  async function navigateParsed(parsed: ParsedAddress): Promise<void> {
    navAbort?.abort();
    const controller = new AbortController();
    navAbort = controller;

    hideBanner();
    registry.touch(viewKey);
    currentDisplayUrl = parsed.url;
    currentOpenableUrl = parsed.url;
    addressInput.value = parsed.url;

    if (browserFallback) {
      startPage.setFallbackUrl(parsed.url);
      viewHandle?.setTitle(titleFromUrl(parsed.url));
      saveArgs(parsed.url);
      syncToolbar();
      return;
    }

    try {
      const loc = await target.navigate(parsed, controller.signal);
      if (unmounted || controller.signal.aborted) return;
      currentDisplayUrl = loc.url;
      addressInput.value = loc.url;
      viewHandle?.setTitle(loc.title || titleFromUrl(loc.url));
      saveArgs(loc.url);
      syncToolbar();
    } catch (e: unknown) {
      if (unmounted || controller.signal.aborted) return;
      viewHandle?.setStatus('idle');
      if (!browserFallback) {
        showBanner(e instanceof Error ? e.message : String(e), 'danger');
      }
      syncToolbar();
    } finally {
      if (navAbort === controller) navAbort = undefined;
    }
  }

  async function submitAddress(raw: string): Promise<void> {
    const parsed = parseAddress(raw);
    if (!parsed.ok) {
      showBanner(parsed.error, 'warning');
      return;
    }
    await navigateParsed(parsed);
  }

  async function loadListeners(): Promise<PortListener[]> {
    if (typeof ctx.ui.listPorts !== 'function') {
      return [];
    }
    return ctx.ui.listPorts({ connection: connectionId });
  }

  const startPage = mountStartPage(startHost, {
    browserFallback,
    loadListeners,
    onSelectListener: (listener) => {
      const url = `http://localhost:${listener.port}/`;
      if (browserFallback) {
        enterFallbackMode(url);
        openExternalUrl(url);
        return;
      }
      void navigateParsed({ ok: true, url, localhostPort: listener.port });
    },
    onOpenExternal: (url) => openExternalUrl(url),
  });

  // Event listeners for toolbar controls
  form.addEventListener('submit', (ev) => {
    ev.preventDefault();
    void submitAddress(addressInput.value);
  });

  addressInput.addEventListener('keydown', (ev) => {
    if (isComposing(ev)) return;
    if (ev.key === 'Escape') {
      ev.preventDefault();
      addressInput.value = currentDisplayUrl;
      addressInput.blur();
    }
  });

  backBtn.addEventListener('click', () => {
    if (!handle) return;
    hideBanner();
    void handle.back().catch((e: unknown) => {
      showBanner(e instanceof Error ? e.message : String(e), 'danger');
    });
  });

  forwardBtn.addEventListener('click', () => {
    if (!handle) return;
    hideBanner();
    void handle.forward().catch((e: unknown) => {
      showBanner(e instanceof Error ? e.message : String(e), 'danger');
    });
  });

  reloadBtn.addEventListener('click', () => {
    if (!handle) return;
    hideBanner();
    void handle.reload().catch((e: unknown) => {
      showBanner(e instanceof Error ? e.message : String(e), 'danger');
    });
  });

  externalBtn.addEventListener('click', () => {
    const url = currentOpenableUrl || currentDisplayUrl;
    if (!url) return;
    openExternalUrl(url);
  });

  async function insertPickedIntoComposer(block: string): Promise<boolean> {
    if (!ctx.composer?.insert) return false;
    if (thread && workspace) {
      const address: ThreadAddress = { connection: connectionId, workspace, thread };
      const inserted = await ctx.composer.insert(block, { address });
      if (inserted) return true;
    }
    return ctx.composer.insert(block);
  }

  pickBtn.addEventListener('click', () => {
    if (!handle?.pick || picking) return;
    picking = true;
    syncToolbar();
    showBanner('Hover an element to highlight, click to insert into the composer, or press Escape to cancel.', 'info');
    void handle
      .pick()
      .then(async (picked) => {
        if (unmounted) return;
        picking = false;
        syncToolbar();
        hideBanner();
        if (!picked) return;
        const block = formatPickedElement(picked);
        const inserted = await insertPickedIntoComposer(block);
        if (inserted) {
          ctx.notify('Inserted picked element into the composer.', 'success');
        } else {
          ctx.notify('Open a thread to insert the picked element into its composer.', 'info');
        }
      })
      .catch((e: unknown) => {
        if (unmounted) return;
        picking = false;
        syncToolbar();
        showBanner(e instanceof Error ? e.message : String(e), 'danger');
      });
  });

  const unregister = registry.register({
    key: viewKey,
    connection: connectionId,
    workspace,
    thread,
    target,
    lastActiveAt: Date.now(),
    close: () => viewHandle?.close(),
  });

  syncToolbar();

  if (initialArgs.url) {
    void submitAddress(initialArgs.url);
  } else {
    void startPage.refresh();
  }

  return () => {
    unmounted = true;
    navAbort?.abort();
    navAbort = undefined;
    unregister();
    offHandle?.();
    offHandle = undefined;
    handle?.close();
    handle = undefined;
    void target.closeProxy();
    el.replaceChildren();
  };
}
