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

export function activateBrowser(ctx: PluginContext, options: ActivateOptions = {}): Dispose {
  const unlinkStyles = options.styles === false ? () => {} : linkStyles();
  const views = new ViewStore();

  const unregisterView = ctx.slots.register('view', {
    id: VIEW_ID,
    title: 'Browser',
    mount(el, props) {
      return mountBrowserView(ctx, props, views, el);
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
