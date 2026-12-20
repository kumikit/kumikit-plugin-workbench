// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import type {
  Dispose,
  PageInfo,
  PageSnapshot,
  PickedElement,
  PluginContext,
  PortProxy,
  ToolCallContext,
  ToolContent,
  ToolHandler,
  ViewHandle,
  ViewProps,
  WebviewEvent,
  WebviewHandle,
} from '@kumikit/ui-sdk';

import { activateBrowser, VIEW_ID } from '../src/index';
import {
  BROWSER_TOOL_NAMES,
  createHandleTarget,
  MAX_READ_ELEMENTS,
  MAX_READ_TEXT_BYTES,
  NO_PAGE_ERROR,
  NO_WINDOW_ERROR,
  registerBrowserTools,
  validateClickInput,
  validateEmptyInput,
  validateNavigateInput,
  validateTypeInput,
} from '../src/tools';

interface FakeWebview extends WebviewHandle {
  emit(ev: WebviewEvent): void;
  setState(next: Partial<{ url: string; title: string; loading: boolean }>): void;
  readonly calls: { method: string; args: unknown[] }[];
}

function createFakeWebview(initialUrl: string, initialTitle = 'Initial'): FakeWebview {
  let url = initialUrl;
  let title = initialTitle;
  let loading = false;
  const listeners = new Set<(ev: WebviewEvent) => void>();
  const calls: { method: string; args: unknown[] }[] = [];

  const emit = (ev: WebviewEvent) => {
    if (ev.kind === 'loading') {
      url = ev.url;
      loading = true;
    } else if (ev.kind === 'loaded') {
      url = ev.url;
      loading = false;
    } else if (ev.kind === 'title') {
      title = ev.title;
    }
    for (const fn of listeners) fn(ev);
  };

  return {
    get url() {
      return url;
    },
    get title() {
      return title;
    },
    get loading() {
      return loading;
    },
    calls,
    emit,
    setState(next) {
      if (next.url !== undefined) url = next.url;
      if (next.title !== undefined) title = next.title;
      if (next.loading !== undefined) loading = next.loading;
    },
    async navigate(nextUrl: string) {
      calls.push({ method: 'navigate', args: [nextUrl] });
      emit({ kind: 'loading', url: nextUrl });
      emit({ kind: 'title', title: `Title for ${nextUrl}` });
      emit({ kind: 'loaded', url: nextUrl });
    },
    async back() {
      calls.push({ method: 'back', args: [] });
      emit({ kind: 'loading', url: 'https://prev.example/' });
      emit({ kind: 'title', title: 'Previous' });
      emit({ kind: 'loaded', url: 'https://prev.example/' });
    },
    async forward() {
      calls.push({ method: 'forward', args: [] });
      emit({ kind: 'loading', url: 'https://next.example/' });
      emit({ kind: 'title', title: 'Next' });
      emit({ kind: 'loaded', url: 'https://next.example/' });
    },
    async reload() {
      calls.push({ method: 'reload', args: [] });
      emit({ kind: 'loading', url });
      emit({ kind: 'loaded', url });
    },
    onEvent(fn): Dispose {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    close() {
      calls.push({ method: 'close', args: [] });
      listeners.clear();
    },
    async inspect(): Promise<PageInfo> {
      calls.push({ method: 'inspect', args: [] });
      return {
        url,
        title,
        text: 'Hello page',
        elements: [{ selector: '#go', role: 'button', name: 'Go', tag: 'button' }],
      };
    },
    async click(selector: string) {
      calls.push({ method: 'click', args: [selector] });
    },
    async type(selector: string, text: string) {
      calls.push({ method: 'type', args: [selector, text] });
    },
    async pick(): Promise<PickedElement | undefined> {
      calls.push({ method: 'pick', args: [] });
      return {
        url,
        title,
        selector: '#go',
        tag: 'button',
        text: 'Go',
        markup: '<button id="go">Go</button>',
        bounds: { x: 10, y: 20, width: 80, height: 30 },
      };
    },
    async snapshot(): Promise<PageSnapshot> {
      calls.push({ method: 'snapshot', args: [] });
      return {
        data: 'iVBORw0KGgo=',
        mimeType: 'image/png',
        width: 800,
        height: 600,
      };
    },
  };
}

function makeCallContext(overrides: Partial<ToolCallContext> = {}): ToolCallContext {
  return {
    thread: { connection: 'local', workspace: 'ws-1', thread: 'th-1' },
    workspace: 'ws-1',
    signal: new AbortController().signal,
    ...overrides,
  };
}

describe('tool input validation', () => {
  it('validates navigate input', () => {
    expect(validateNavigateInput({ url: ':5173/app' }).parsed).toEqual({
      ok: true,
      url: 'http://localhost:5173/app',
      localhostPort: 5173,
    });
    expect(validateNavigateInput({ url: 'example.com' }).url).toBe('https://example.com/');
    expect(() => validateNavigateInput({})).toThrow(/url/);
    expect(() => validateNavigateInput({ url: '' })).toThrow();
    expect(() => validateNavigateInput({ url: 'javascript:alert(1)' })).toThrow(/http and https/);
    expect(() => validateNavigateInput({ url: 'https://example.com', extra: 1 })).toThrow(/unexpected/);
    expect(() => validateNavigateInput('https://example.com')).toThrow(/JSON object/);
  });

  it('validates click input', () => {
    expect(validateClickInput({ selector: '#submit' })).toEqual({ selector: '#submit' });
    expect(() => validateClickInput({})).toThrow(/selector/);
    expect(() => validateClickInput({ selector: '   ' })).toThrow(/selector/);
    expect(() => validateClickInput({ selector: 'a'.repeat(1025) })).toThrow(/1024/);
    expect(() => validateClickInput({ selector: '#ok', bad: true })).toThrow(/unexpected/);
  });

  it('validates type input', () => {
    expect(validateTypeInput({ selector: '#name', text: 'Ada' })).toEqual({ selector: '#name', text: 'Ada' });
    // Empty text clears an input and must be allowed.
    expect(validateTypeInput({ selector: '#name', text: '' })).toEqual({ selector: '#name', text: '' });
    expect(() => validateTypeInput({ selector: '#name' })).toThrow(/text/);
    expect(() => validateTypeInput({ selector: '#name', text: 42 })).toThrow(/text/);
    expect(() => validateTypeInput({ selector: '#name', text: 'a'.repeat(65537) })).toThrow(/65536/);
    expect(() => validateTypeInput({ selector: '', text: 'hi' })).toThrow(/selector/);
  });

  it('validates empty-input tools', () => {
    expect(validateEmptyInput({}, 'read')).toEqual({});
    expect(validateEmptyInput(undefined, 'back')).toEqual({});
    expect(() => validateEmptyInput({ foo: 1 }, 'reload')).toThrow(/unexpected/);
    expect(() => validateEmptyInput([], 'screenshot')).toThrow(/JSON object/);
  });
});

describe('tool -> WebviewHandle mapping', () => {
  it('maps navigate, read, click, type, back, forward, reload, and screenshot to the fake handle', async () => {
    let fake: FakeWebview | undefined;
    const closedProxies: number[] = [];
    const openPort = vi.fn(async (port: number): Promise<PortProxy> => ({
      url: `http://127.0.0.1:${50000 + port}/`,
      close: async () => {
        closedProxies.push(port);
      },
    }));

    const target = createHandleTarget({
      getHandle: () => fake,
      openHandle: (url) => {
        fake = createFakeWebview(url, 'Dev App');
        return fake;
      },
      openPort,
      settleMs: 0,
    });

    const handlers = new Map<string, ToolHandler>();
    registerBrowserTools(
      {
        ui: { webview: () => fake } as unknown as PluginContext['ui'],
        tools: {
          handle: (name, fn) => {
            handlers.set(name, fn);
            return () => handlers.delete(name);
          },
        },
      },
      async () => target,
    );

    expect([...handlers.keys()].sort()).toEqual([...BROWSER_TOOL_NAMES].sort());

    const callCtx = makeCallContext();

    // Calling read before navigating fails cleanly.
    await expect(handlers.get('read')!({}, callCtx)).rejects.toThrow(NO_PAGE_ERROR);

    // 1. Navigate to localhost port -> goes through openPort and maps display URL back.
    const navRes = (await handlers.get('navigate')!({ url: 'localhost:5173/dashboard' }, callCtx)) as ToolContent[];
    expect(openPort).toHaveBeenCalledWith(5173);
    expect(fake?.url).toBe('http://127.0.0.1:55173/dashboard');
    expect(navRes[0]).toEqual({
      type: 'text',
      text: JSON.stringify({ url: 'http://localhost:5173/dashboard', title: 'Dev App' }),
    });
    expect(navRes[1].type === 'text' && navRes[1].text).toContain('untrusted');

    // 2. Read maps inspect() and rewrites proxied URL back to logical localhost URL.
    const readRes = (await handlers.get('read')!({}, callCtx)) as ToolContent[];
    const parsedRead = JSON.parse((readRes[0] as { type: 'text'; text: string }).text) as PageInfo;
    expect(parsedRead).toEqual({
      url: 'http://localhost:5173/dashboard',
      title: 'Dev App',
      text: 'Hello page',
      elements: [{ selector: '#go', role: 'button', name: 'Go', tag: 'button' }],
    });

    // 3. Click maps to handle.click(selector) and returns { url, title }.
    const clickRes = (await handlers.get('click')!({ selector: '#go' }, callCtx)) as ToolContent[];
    expect(fake?.calls.at(-1)).toEqual({ method: 'click', args: ['#go'] });
    expect(JSON.parse((clickRes[0] as { type: 'text'; text: string }).text)).toEqual({
      url: 'http://localhost:5173/dashboard',
      title: 'Dev App',
    });

    // 4. Type maps to handle.type(selector, text) and returns {}.
    const typeRes = (await handlers.get('type')!({ selector: '#email', text: 'a@b.com' }, callCtx)) as ToolContent[];
    expect(fake?.calls.at(-1)).toEqual({ method: 'type', args: ['#email', 'a@b.com'] });
    expect(typeRes).toEqual([{ type: 'text', text: '{}' }]);

    // 5. Navigate to a remote https site closes the old port proxy and skips openPort.
    openPort.mockClear();
    const extNav = (await handlers.get('navigate')!({ url: 'example.com/docs' }, callCtx)) as ToolContent[];
    expect(openPort).not.toHaveBeenCalled();
    expect(closedProxies).toEqual([5173]);
    expect(JSON.parse((extNav[0] as { type: 'text'; text: string }).text)).toEqual({
      url: 'https://example.com/docs',
      title: 'Title for https://example.com/docs',
    });

    // 6. Back, forward, reload.
    const backRes = (await handlers.get('back')!({}, callCtx)) as ToolContent[];
    expect(JSON.parse((backRes[0] as { type: 'text'; text: string }).text)).toEqual({
      url: 'https://prev.example/',
      title: 'Previous',
    });
    const fwdRes = (await handlers.get('forward')!({}, callCtx)) as ToolContent[];
    expect(JSON.parse((fwdRes[0] as { type: 'text'; text: string }).text)).toEqual({
      url: 'https://next.example/',
      title: 'Next',
    });
    const reloadRes = (await handlers.get('reload')!({}, callCtx)) as ToolContent[];
    expect(JSON.parse((reloadRes[0] as { type: 'text'; text: string }).text)).toEqual({
      url: 'https://next.example/',
      title: 'Next',
    });

    // 7. Screenshot returns MCP image content.
    const shotRes = (await handlers.get('screenshot')!({}, callCtx)) as ToolContent[];
    expect(shotRes[0]).toEqual({
      type: 'image',
      data: 'iVBORw0KGgo=',
      mimeType: 'image/png',
    });
  });

  it('caps read output to 32 KiB text and 200 elements and validates screenshot limits', async () => {
    const fake = createFakeWebview('https://example.com/', 'Big');
    fake.inspect = async () => ({
      url: 'https://example.com/',
      title: 'Big',
      text: 'a'.repeat(MAX_READ_TEXT_BYTES + 5000),
      elements: Array.from({ length: 250 }, (_, i) => ({
        selector: `#el-${i}`,
        role: 'button',
        name: `Btn ${i}`,
        tag: 'button',
      })),
    });

    const target = createHandleTarget({
      getHandle: () => fake,
      openHandle: () => fake,
      settleMs: 0,
    });

    const info = await target.read();
    expect(new TextEncoder().encode(info.text).byteLength).toBe(MAX_READ_TEXT_BYTES);
    expect(info.elements).toHaveLength(MAX_READ_ELEMENTS);

    fake.snapshot = async () => ({
      data: 'iVBORw0KGgo=',
      mimeType: 'image/png',
      width: 3000,
      height: 1000,
    });
    await expect(target.screenshot()).rejects.toThrow(/2048px/);
  });

  it('fails with the clear missing-window error when no browser window is available', async () => {
    const handlers = new Map<string, ToolHandler>();
    registerBrowserTools(
      {
        ui: { webview: () => undefined } as unknown as PluginContext['ui'],
        tools: {
          handle: (name, fn) => {
            handlers.set(name, fn);
            return () => handlers.delete(name);
          },
        },
      },
      async () => undefined,
    );

    await expect(handlers.get('navigate')!({ url: 'https://example.com' }, makeCallContext())).rejects.toThrow(
      NO_WINDOW_ERROR,
    );
  });

  it('registers no tools and renders Open in a new tab in browser-client fallback mode', async () => {
    const handleSpy = vi.fn(() => () => {});
    const openExternal = vi.fn(async () => true);
    let viewMount: ((el: HTMLElement, props: ViewProps) => Dispose | void) | undefined;

    const ctx = {
      id: 'kumikit.ui-browser',
      slots: {
        register: (slot: string, contrib: { mount: (el: HTMLElement, props: ViewProps) => Dispose | void }) => {
          if (slot === 'view') viewMount = contrib.mount;
          return () => {};
        },
      },
      commands: {
        register: () => () => {},
        run: async () => undefined,
      },
      connection: undefined,
      threads: { watch: () => () => {} },
      theme: { tokens: {}, appearance: 'dark' as const, variants: [], choice: { variant: null, appearance: 'dark' as const, reduceMotion: false }, select: () => {}, onChange: () => () => {} },
      storage: { get: () => undefined, set: () => {}, delete: () => {} },
      notify: vi.fn(),
      tools: { handle: handleSpy },
      ui: {
        markdown: () => {},
        renderItem: () => () => {},
        openExternal,
        listPorts: vi.fn(async () => []),
        // Browser client: ctx.ui.webview is undefined.
        webview: undefined,
      },
    } as unknown as PluginContext;

    const dispose = activateBrowser(ctx, { styles: false });
    expect(handleSpy).not.toHaveBeenCalled();
    expect(viewMount).toBeDefined();

    const el = document.createElement('div');
    const viewHandle: ViewHandle = {
      key: 'v-1',
      setTitle: vi.fn(),
      setStatus: vi.fn(),
      setDirty: vi.fn(),
      setArgs: vi.fn(),
      setCaptureKeys: vi.fn(),
      close: vi.fn(),
    };
    const unmount = viewMount!(el, {
      connection: { id: 'core', ready: true, call: vi.fn(), subscribe: vi.fn(), models: vi.fn() },
      workspace: 'ws-1',
      args: { url: 'https://example.com/app' },
      view: viewHandle,
    });

    const openTabBtn = [...el.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent === 'Open in a new tab',
    )!;
    expect(openTabBtn).toBeDefined();
    expect(openTabBtn.hidden).toBe(false);
    openTabBtn.click();
    expect(openExternal).toHaveBeenCalledWith('https://example.com/app');

    unmount?.();
    dispose();
  });

  it('activates lazily (no webview on start page), auto-opens view for tools, and picks into composer', async () => {
    let viewMount: ((el: HTMLElement, props: ViewProps) => Dispose | void) | undefined;
    const handlers = new Map<string, ToolHandler>();
    const composerInsert = vi.fn(async () => true);
    const webviewSpy = vi.fn((_el: HTMLElement, opts: { url: string }) => {
      const fake = createFakeWebview(opts.url, 'Loaded');
      queueMicrotask(() => fake.emit({ kind: 'loaded', url: opts.url }));
      return fake;
    });
    const openViewSpy = vi.fn((id: string, args?: unknown) => {
      expect(id).toBe(VIEW_ID);
      const key = 'view-auto-1';
      queueMicrotask(() => {
        const container = document.createElement('div');
        viewMount!(container, {
          connection: { id: 'local', ready: true, call: vi.fn(), subscribe: vi.fn(), models: vi.fn() },
          workspace: (args as { workspace?: string } | undefined)?.workspace ?? 'ws-1',
          thread: 'th-1',
          args,
          view: {
            key,
            setTitle: vi.fn(),
            setStatus: vi.fn(),
            setDirty: vi.fn(),
            setArgs: vi.fn(),
            setCaptureKeys: vi.fn(),
            close: vi.fn(),
          },
        });
      });
      return key;
    });

    const ctx = {
      id: 'kumikit.ui-browser',
      slots: {
        register: (slot: string, contrib: { mount: (el: HTMLElement, props: ViewProps) => Dispose | void }) => {
          if (slot === 'view') viewMount = contrib.mount;
          return () => {};
        },
      },
      commands: { register: () => () => {}, run: async () => undefined },
      connection: undefined,
      threads: { watch: () => () => {} },
      theme: { tokens: {}, appearance: 'dark' as const, variants: [], choice: { variant: null, appearance: 'dark' as const, reduceMotion: false }, select: () => {}, onChange: () => () => {} },
      storage: { get: () => undefined, set: () => {}, delete: () => {} },
      notify: vi.fn(),
      composer: { insert: composerInsert, register: () => () => {} },
      tools: {
        handle: (name: string, fn: ToolHandler) => {
          handlers.set(name, fn);
          return () => handlers.delete(name);
        },
      },
      ui: {
        markdown: () => {},
        renderItem: () => () => {},
        openView: openViewSpy,
        openExternal: vi.fn(async () => true),
        listPorts: vi.fn(async () => []),
        webview: webviewSpy,
      },
    } as unknown as PluginContext;

    const dispose = activateBrowser(ctx, { styles: false });
    expect(handlers.size).toBe(8);

    // Mounting with no URL must NOT create a webview (ADR 0042).
    const manualEl = document.createElement('div');
    const unmountManual = viewMount!(manualEl, {
      connection: { id: 'local', ready: true, call: vi.fn(), subscribe: vi.fn(), models: vi.fn() },
      workspace: 'ws-other',
      thread: 'th-other',
      view: {
        key: 'view-manual',
        setTitle: vi.fn(),
        setStatus: vi.fn(),
        setDirty: vi.fn(),
        setArgs: vi.fn(),
        setCaptureKeys: vi.fn(),
        close: vi.fn(),
      },
    });
    expect(webviewSpy).not.toHaveBeenCalled();

    // Navigate via address bar, then click Pick -> inserts untrusted block into thread's composer.
    const addrInput = manualEl.querySelector<HTMLInputElement>('input[aria-label="Address"]')!;
    addrInput.value = 'https://example.com/';
    manualEl.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
    await vi.waitFor(() => expect(webviewSpy).toHaveBeenCalledTimes(1));

    const pickBtn = manualEl.querySelector<HTMLButtonElement>('button[aria-label="Pick element"]')!;
    pickBtn.click();
    await vi.waitFor(() => expect(composerInsert).toHaveBeenCalledTimes(1));
    expect(composerInsert).toHaveBeenCalledWith(
      expect.stringContaining('Untrusted page content'),
      { address: { connection: 'local', workspace: 'ws-other', thread: 'th-other' } },
    );

    // Agent tool call for ws-1 (which has no open browser view yet) auto-opens one in split pane.
    const res = (await handlers.get('navigate')!({ url: 'https://kumikit.dev/' }, makeCallContext())) as ToolContent[];
    expect(openViewSpy).toHaveBeenCalledWith(VIEW_ID, { workspace: 'ws-1' }, { pane: 'split' });
    expect(JSON.parse((res[0] as { type: 'text'; text: string }).text)).toEqual({
      url: 'https://kumikit.dev/',
      title: 'Loaded',
    });

    unmountManual?.();
    dispose();
  });

  it('registers statusbar.item icon button, inspector.tab placement, and icon-only Pick/External buttons', () => {
    const registered = new Map<string, { placements?: readonly string[]; mount: (el: HTMLElement, props?: unknown) => Dispose | void }>();
    const openViewSpy = vi.fn(() => 'view-1');
    const ctx = {
      id: 'kumikit.ui-browser',
      slots: {
        register: (slot: string, contrib: { placements?: readonly string[]; mount: (el: HTMLElement, props?: unknown) => Dispose | void }) => {
          registered.set(slot, contrib);
          return () => {};
        },
      },
      commands: { register: () => () => {}, run: async () => undefined },
      connection: undefined,
      threads: { watch: () => () => {} },
      theme: { tokens: {}, appearance: 'dark' as const, variants: [], choice: { variant: null, appearance: 'dark' as const, reduceMotion: false }, select: () => {}, onChange: () => () => {} },
      storage: { get: () => undefined, set: () => {}, delete: () => {} },
      notify: vi.fn(),
      tools: { handle: () => () => {} },
      ui: {
        markdown: () => {},
        renderItem: () => () => {},
        openView: openViewSpy,
        openExternal: vi.fn(async () => true),
        listPorts: vi.fn(async () => []),
        webview: vi.fn(() => createFakeWebview('https://example.com', 'Ex')),
      },
    } as unknown as PluginContext;

    const dispose = activateBrowser(ctx, { styles: false });
    expect(registered.get('view')?.placements).toEqual(['view', 'inspector.tab']);
    expect(registered.has('statusbar.item')).toBe(true);

    // Status bar button renders an icon and opens browser on click.
    const statusEl = document.createElement('div');
    const unmountStatus = registered.get('statusbar.item')!.mount(statusEl);
    const statusBtn = statusEl.querySelector<HTMLButtonElement>('button[aria-label="Open browser"]')!;
    expect(statusBtn.querySelector('svg')).not.toBeNull();
    statusBtn.click();
    expect(openViewSpy).toHaveBeenCalledWith(VIEW_ID, undefined, { reuse: true });
    unmountStatus?.();

    // Mounting in inspector.tab (no `props.view`) renders icon-only Pick & Open externally buttons.
    const inspEl = document.createElement('div');
    const unmountInsp = registered.get('view')!.mount(inspEl, {
      connection: { id: 'local', ready: true, call: vi.fn(), subscribe: vi.fn(), models: vi.fn() },
      workspace: 'ws-1',
      placement: 'inspector.tab',
    });
    const pickBtn = inspEl.querySelector<HTMLButtonElement>('button[aria-label="Pick element"]')!;
    const extBtn = inspEl.querySelector<HTMLButtonElement>('button[aria-label="Open in system browser"]')!;
    expect(pickBtn.querySelector('svg')).not.toBeNull();
    expect(pickBtn.textContent?.trim()).toBe('');
    expect(extBtn.querySelector('svg')).not.toBeNull();
    expect(extBtn.textContent?.trim()).toBe('');
    unmountInsp?.();
    dispose();
  });
});
