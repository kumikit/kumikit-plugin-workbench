/**
 * kumikit.ui-browser: inline UI plugin providing a Browser view tab, local server
 * discovery (`ctx.ui.listPorts`), element picking into the composer (`ctx.composer.insert`),
 * and agent browser tools (`ctx.tools.handle`).
 *
 * Built strictly on the public `@kumikit/ui-sdk` (0.1.15, ADR 0042, ADR 0051, issue #63).
 */
import type { Dispose, Plugin, PluginContext, ToolCallContext } from '@kumikit/ui-sdk';

import { linkStyles } from './style';
import { NO_WINDOW_ERROR, registerBrowserTools, type BrowserTarget } from './tools';
import { mountBrowserView, type BrowserViewRegistry, type MountedBrowserView } from './view';

export const VIEW_ID = 'browser';
export const OPEN_COMMAND_ID = 'kumikit.ui-browser.open';

interface PendingWaiter {
  resolve: (view: MountedBrowserView) => void;
  reject: (err: Error) => void;
}

export class ViewStore implements BrowserViewRegistry {
  #views = new Map<string, MountedBrowserView>();
  #waiters = new Map<string, PendingWaiter[]>();

  register(view: MountedBrowserView): Dispose {
    this.#views.set(view.key, view);
    const waiting = this.#waiters.get(view.key);
    if (waiting) {
      this.#waiters.delete(view.key);
      for (const w of waiting) w.resolve(view);
    }
    return () => {
      if (this.#views.get(view.key) === view) {
        this.#views.delete(view.key);
      }
    };
  }

  touch(key: string): void {
    const view = this.#views.get(key);
    if (view) view.lastActiveAt = Date.now();
  }

  /** Finds the best open Browser view for a tool call's `(connection, workspace, thread)`. */
  findFor(context: Pick<ToolCallContext, 'thread' | 'workspace'>): MountedBrowserView | undefined {
    const connection = context.thread.connection;
    const workspace = context.workspace;
    const thread = context.thread.thread;
    let best: MountedBrowserView | undefined;
    for (const view of this.#views.values()) {
      if (view.connection !== connection || view.workspace !== workspace) continue;
      if (!best) {
        best = view;
        continue;
      }
      const viewMatchesThread = view.thread === thread;
      const bestMatchesThread = best.thread === thread;
      if (viewMatchesThread && !bestMatchesThread) {
        best = view;
      } else if (viewMatchesThread === bestMatchesThread && view.lastActiveAt > best.lastActiveAt) {
        best = view;
      }
    }
    return best;
  }

  /** Waits for the view opened under `key` to mount, or rejects on abort/timeout. */
  waitFor(key: string, signal?: AbortSignal, timeoutMs = 5000): Promise<MountedBrowserView> {
    const existing = this.#views.get(key);
    if (existing) return Promise.resolve(existing);
    if (signal?.aborted) return Promise.reject(new Error('The browser tool call was cancelled.'));

    return new Promise<MountedBrowserView>((resolve, reject) => {
      let settled = false;
      const entry: PendingWaiter = {
        resolve: (v) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          signal?.removeEventListener('abort', onAbort);
          resolve(v);
        },
        reject: (err) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          signal?.removeEventListener('abort', onAbort);
          reject(err);
        },
      };

      const removeWaiter = () => {
        const list = this.#waiters.get(key);
        if (!list) return;
        const next = list.filter((w) => w !== entry);
        if (next.length > 0) this.#waiters.set(key, next);
        else this.#waiters.delete(key);
      };

      const onAbort = () => {
        removeWaiter();
        entry.reject(new Error('The browser tool call was cancelled.'));
      };

      const timer = setTimeout(() => {
        removeWaiter();
        entry.reject(new Error(NO_WINDOW_ERROR));
      }, timeoutMs);

      signal?.addEventListener('abort', onAbort, { once: true });
      const list = this.#waiters.get(key) ?? [];
      list.push(entry);
      this.#waiters.set(key, list);
    });
  }

  clear(): void {
    this.#views.clear();
    for (const waiters of this.#waiters.values()) {
      for (const w of waiters) w.reject(new Error(NO_WINDOW_ERROR));
    }
    this.#waiters.clear();
  }
}

export interface ActivateOptions {
  /** Whether to link `../style.css` into `document.head` (default `true`). */
  styles?: boolean;
}

const SVG_NS = 'http://www.w3.org/2000/svg';

function makeGlobeIcon(doc: Document): SVGSVGElement {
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
  const circle = doc.createElementNS(SVG_NS, 'circle');
  circle.setAttribute('cx', '8');
  circle.setAttribute('cy', '8');
  circle.setAttribute('r', '6');
  const hline = doc.createElementNS(SVG_NS, 'line');
  hline.setAttribute('x1', '2');
  hline.setAttribute('y1', '8');
  hline.setAttribute('x2', '14');
  hline.setAttribute('y2', '8');
  const meridian = doc.createElementNS(SVG_NS, 'path');
  meridian.setAttribute('d', 'M8 2a9.5 9.5 0 0 1 0 12A9.5 9.5 0 0 1 8 2Z');
  svg.append(circle, hline, meridian);
  return svg;
}

export function activateBrowser(ctx: PluginContext, options: ActivateOptions = {}): Dispose {
  const unlinkStyles = options.styles === false ? () => {} : linkStyles();
  const views = new ViewStore();

  const unregisterView = ctx.slots.register('view', {
    id: VIEW_ID,
    title: 'Browser',
    scope: 'global',
    placements: ['view', 'inspector.tab'],
    mount(el, props) {
      return mountBrowserView(ctx, props, views, el);
    },
  });

  const unregisterStatus = ctx.slots.register('statusbar.item', {
    id: 'browser-button',
    mount(el) {
      const doc = el.ownerDocument;
      const btn = doc.createElement('button');
      btn.type = 'button';
      btn.className = 'kk-browser-status-btn';
      btn.setAttribute('aria-label', 'Open browser');
      btn.title = 'Open browser';
      btn.append(makeGlobeIcon(doc));
      btn.addEventListener('click', () => {
        if (typeof ctx.ui.openView !== 'function') {
          ctx.notify('Opening views is not available in this window.', 'warning');
          return;
        }
        ctx.ui.openView(VIEW_ID, undefined, { reuse: true });
      });
      el.replaceChildren(btn);
      return () => el.replaceChildren();
    },
  });

  const unregisterCommand = ctx.commands.register(
    { id: OPEN_COMMAND_ID, title: 'Open browser' },
    (args) => {
      if (typeof ctx.ui.openView !== 'function') {
        ctx.notify('Opening views is not available in this window.', 'warning');
        return;
      }
      ctx.ui.openView(VIEW_ID, args);
    },
  );

  const resolveTarget = async (context: ToolCallContext): Promise<BrowserTarget | undefined> => {
    const existing = views.findFor(context);
    if (existing) {
      views.touch(existing.key);
      return existing.target;
    }
    if (typeof ctx.ui.openView !== 'function') {
      return undefined;
    }
    let key: string;
    try {
      key = ctx.ui.openView(VIEW_ID, { workspace: context.workspace }, { pane: 'split' });
    } catch {
      return undefined;
    }
    if (!key) return undefined;
    const opened = await views.waitFor(key, context.signal);
    if (opened.connection !== context.thread.connection || opened.workspace !== context.workspace) {
      opened.close();
      return undefined;
    }
    return opened.target;
  };

  // Registers no tools when `ctx.ui.webview` is unavailable (browser client).
  const unregisterTools = registerBrowserTools(ctx, resolveTarget);

  return () => {
    unregisterTools();
    unregisterCommand();
    unregisterStatus();
    unregisterView();
    views.clear();
    unlinkStyles();
  };
}

let disposeActive: Dispose | undefined;

export default {
  activate(ctx) {
    disposeActive?.();
    disposeActive = activateBrowser(ctx);
  },
  deactivate() {
    disposeActive?.();
    disposeActive = undefined;
  },
} satisfies Plugin;
