/**
 * Entry point for the `kumikit.ui-terminal` sandboxed panel (ADR 0041, issue #62).
 * Serves both the `terminal` view/inspector slot (with multiple terminal sub-tabs,
 * CSP-safe xterm.js CSSOM theme/cursor adoption, and Nerd Font glyph fallbacks)
 * and the `terminal-settings` settings page.
 */
import '@xterm/xterm/css/xterm.css';
import { FitAddon } from '@xterm/addon-fit';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { Terminal } from '@xterm/xterm';
import { connectPanel, type PanelContext } from '@kumikit/ui-sdk/panel';

import { decodeBase64 } from './base64';
import {
  formatExitLine,
  initialState,
  isAllowedTerminalLink,
  isRestartKey,
  onAttached,
  onError,
  onExitedEvent,
  onOpened,
  onOscTitle,
  onOutputEvent,
  onRestarting,
  parseSavedSeq,
  readSavedSessions,
  seqStorageKey,
  tabMetadata,
  type PtyOpenResult,
  type PtySessionSummary,
  type TerminalViewState,
} from './lifecycle';
import {
  DEFAULT_SETTINGS,
  parseTerminalSettings,
  resolveFontFamily,
  SETTINGS_STORAGE_KEY,
  type TerminalSettings,
} from './settings';
import { mapThemeToXterm } from './theme';
import { adoptXtermStyles } from './xterm-styles';

const RESIZE_DEBOUNCE_MS = 50;

const $ = (id: string) => document.getElementById(id)!;

async function runSettingsPage(ctx: PanelContext): Promise<void> {
  const root = $('settings-view');
  root.hidden = false;

  const form = $('settings-form') as HTMLFormElement;
  const fontSizeInput = $('setting-font-size') as HTMLInputElement;
  const fontFamilyInput = $('setting-font-family') as HTMLInputElement;
  const scrollbackInput = $('setting-scrollback') as HTMLInputElement;
  const resetBtn = $('settings-reset') as HTMLButtonElement;
  const statusEl = $('settings-status');

  const fill = (s: TerminalSettings) => {
    fontSizeInput.value = String(s.fontSize);
    fontFamilyInput.value = s.fontFamily;
    scrollbackInput.value = String(s.scrollback);
  };

  const current = parseTerminalSettings(await ctx.storage.get(SETTINGS_STORAGE_KEY));
  fill(current);

  const save = async (next: TerminalSettings, label: string) => {
    await ctx.storage.set(SETTINGS_STORAGE_KEY, JSON.stringify(next));
    fill(next);
    statusEl.textContent = label;
  };

  form.addEventListener('submit', (e) => {
    e.preventDefault();
    const parsed = parseTerminalSettings(
      JSON.stringify({
        fontSize: Number(fontSizeInput.value),
        fontFamily: fontFamilyInput.value,
        scrollback: Number(scrollbackInput.value),
      }),
    );
    void save(parsed, 'Saved');
  });

  resetBtn.addEventListener('click', () => {
    void save({ ...DEFAULT_SETTINGS }, 'Reset to defaults');
  });
}

interface SubTab {
  readonly localId: number;
  state: TerminalViewState;
  readonly host: HTMLDivElement;
  readonly term: Terminal;
  readonly fitAddon: FitAddon;
  unsubscribe: (() => void) | null;
  lastCols: number;
  lastRows: number;
  persistTimer: ReturnType<typeof setTimeout> | null;
}

async function runTerminalView(ctx: PanelContext): Promise<void> {
  const root = $('terminal-view');
  const subtabsEl = $('subtabs');
  const addBtn = $('subtab-add') as HTMLButtonElement;
  const banner = $('banner');
  const stack = $('term-stack');
  root.hidden = false;

  let settings = parseTerminalSettings(await ctx.storage.get(SETTINGS_STORAGE_KEY));
  const tabs: SubTab[] = [];
  let activeLocalId: number | null = null;
  let nextLocalId = 1;
  let lastMeta = { title: '', status: '' as string, dirty: false };

  // Mirror xterm.js's dynamically injected `<style>` elements (ANSI colors, cursor,
  // cell dimensions) into `document.adoptedStyleSheets` so strict panel CSP applies them.
  const styleBridge = adoptXtermStyles(stack, document);

  const activeTab = () => tabs.find((t) => t.localId === activeLocalId) ?? tabs[0];

  const showBanner = (text: string | null, error = false) => {
    banner.textContent = text ?? '';
    banner.className = error ? 'banner banner-error' : 'banner';
    banner.hidden = !text;
  };

  const syncViewArgs = () => {
    if (!ctx.view) return;
    const sessions = tabs
      .map((t) => t.state.sessionId)
      .filter((id): id is string => typeof id === 'string' && id.length > 0);
    const activeSession = activeTab()?.state.sessionId ?? sessions[0];
    if (sessions.length === 0) return;
    void ctx.view.setArgs({ sessions, ...(activeSession ? { active: activeSession } : {}) });
  };

  const syncMeta = () => {
    const cur = activeTab();
    const anyRunning = tabs.some((t) => t.state.phase === 'running');
    const title = cur ? tabMetadata(cur.state).title : 'Terminal';
    const status: 'idle' | 'running' | 'attention' = anyRunning ? 'running' : 'idle';
    const dirty = anyRunning;
    if (ctx.view) {
      if (title !== lastMeta.title) void ctx.view.setTitle(title);
      if (status !== lastMeta.status) void ctx.view.setStatus(status);
      if (dirty !== lastMeta.dirty) void ctx.view.setDirty(dirty);
    }
    lastMeta = { title, status, dirty };
    if (cur) {
      showBanner(cur.state.message, cur.state.phase === 'error');
    } else {
      showBanner(null);
    }
    renderSubTabs();
  };

  const renderSubTabs = () => {
    subtabsEl.replaceChildren();
    tabs.forEach((tab, idx) => {
      const isCurrent = tab.localId === activeLocalId;
      const meta = tabMetadata(tab.state);
      const label = meta.title === 'Terminal' && tabs.length > 1 ? `Terminal ${idx + 1}` : meta.title;

      const wrap = document.createElement('div');
      wrap.className = isCurrent ? 'subtab active' : 'subtab';

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'subtab-btn';
      btn.setAttribute('role', 'tab');
      btn.setAttribute('aria-selected', isCurrent ? 'true' : 'false');
      btn.title = label;
      btn.addEventListener('click', () => activateTab(tab.localId));

      const dot = document.createElement('span');
      dot.className =
        tab.state.phase === 'running'
          ? 'subtab-dot running'
          : tab.state.phase === 'error' || tab.state.phase === 'remote_refused'
            ? 'subtab-dot error'
            : 'subtab-dot';
      dot.setAttribute('aria-hidden', 'true');

      const span = document.createElement('span');
      span.textContent = label;
      btn.append(dot, span);

      const closeBtn = document.createElement('button');
      closeBtn.type = 'button';
      closeBtn.className = 'subtab-close';
      closeBtn.setAttribute('aria-label', `Close ${label}`);
      closeBtn.title = `Close ${label}`;
      closeBtn.textContent = '×';
      closeBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        void closeTab(tab.localId);
      });

      wrap.append(btn, closeBtn);
      subtabsEl.appendChild(wrap);
    });
  };

  const fitAndMeasure = (tab: SubTab) => {
    if (tab.host.hidden) return;
    try {
      tab.fitAddon.fit();
    } catch {
      // Container may not have layout yet.
    }
    if (tab.term.cols > 0) tab.lastCols = tab.term.cols;
    if (tab.term.rows > 0) tab.lastRows = tab.term.rows;
    styleBridge.sync();
  };

  const scheduleSeqSave = (tab: SubTab, sessionId: string, seq: number) => {
    if (tab.persistTimer !== null) clearTimeout(tab.persistTimer);
    tab.persistTimer = setTimeout(() => {
      tab.persistTimer = null;
      void ctx.storage.set(seqStorageKey(sessionId), String(seq));
    }, 200);
  };

  const subscribeSession = async (tab: SubTab, sessionId: string, after: number) => {
    tab.unsubscribe?.();
    tab.unsubscribe = null;
    tab.unsubscribe = await ctx.connection.subscribe(`pty:${sessionId}`, after, (event) => {
      if (tab.state.sessionId !== sessionId) return;
      const seq = typeof event.seq === 'number' ? event.seq : tab.state.lastSeq;
      if (event.kind === 'pty.output') {
        const data = (event.data as { data?: unknown } | null)?.data;
        if (typeof data === 'string' && data.length > 0) {
          tab.term.write(decodeBase64(data));
        }
        tab.state = onOutputEvent(tab.state, seq);
        scheduleSeqSave(tab, sessionId, tab.state.lastSeq);
      } else if (event.kind === 'pty.exited') {
        const code = (event.data as { code?: number | null } | null)?.code;
        tab.state = onExitedEvent(tab.state, seq, code);
        scheduleSeqSave(tab, sessionId, tab.state.lastSeq);
        tab.term.write(formatExitLine(tab.state.exitCode));
        syncMeta();
      }
    });
  };

  const startFreshSession = async (tab: SubTab) => {
    const oldId = tab.state.sessionId;
    tab.unsubscribe?.();
    tab.unsubscribe = null;
    if (oldId) void ctx.storage.delete(seqStorageKey(oldId));

    tab.state = onRestarting(tab.state);
    syncMeta();
    fitAndMeasure(tab);

    try {
      const opened = (await ctx.connection.call('kumikit.terminal/open', {
        cols: tab.lastCols,
        rows: tab.lastRows,
      })) as PtyOpenResult;
      tab.state = onOpened(tab.state, opened);
      syncViewArgs();
      await subscribeSession(tab, opened.id, 0);
      syncMeta();
      if (tab.localId === activeLocalId) tab.term.focus();
    } catch (err) {
      tab.state = onError(tab.state, err);
      syncMeta();
    }
  };

  const setCapture = (active: boolean) => {
    if (ctx.view) void ctx.view.setCaptureKeys(active);
  };

  const createSubTab = (): SubTab => {
    const localId = nextLocalId++;
    const host = document.createElement('div');
    host.className = 'term-host';
    host.tabIndex = 0;
    host.setAttribute('aria-label', 'Interactive terminal');
    host.hidden = true;
    stack.appendChild(host);

    const term = new Terminal({
      cursorBlink: true,
      cursorStyle: 'block',
      cursorInactiveStyle: 'outline',
      fontSize: settings.fontSize,
      fontFamily: resolveFontFamily(settings, ctx.theme.tokens),
      scrollback: settings.scrollback,
      theme: mapThemeToXterm(ctx.theme.tokens, ctx.theme.appearance),
    });

    const fitAddon = new FitAddon();
    const webLinksAddon = new WebLinksAddon((_event, uri) => {
      if (isAllowedTerminalLink(uri)) {
        void ctx.ui.openExternal(uri);
      }
    });
    term.loadAddon(fitAddon);
    term.loadAddon(webLinksAddon);
    term.open(host);
    styleBridge.sync();

    const tab: SubTab = {
      localId,
      state: initialState(),
      host,
      term,
      fitAddon,
      unsubscribe: null,
      lastCols: 80,
      lastRows: 24,
      persistTimer: null,
    };

    term.onTitleChange((title) => {
      tab.state = onOscTitle(tab.state, title);
      syncMeta();
    });

    host.addEventListener('focusin', () => setCapture(true));
    host.addEventListener('focusout', (e) => {
      const next = e.relatedTarget as Node | null;
      if (!next || !stack.contains(next)) setCapture(false);
    });

    term.onData((data) => {
      if (tab.state.phase !== 'running' || !tab.state.sessionId) return;
      void ctx.connection.call('pty.write', { id: tab.state.sessionId, text: data });
    });

    host.addEventListener('keydown', (e) => {
      if (tab.state.phase !== 'exited') return;
      if (!isRestartKey(e)) return;
      e.preventDefault();
      void startFreshSession(tab);
    });

    tabs.push(tab);
    return tab;
  };

  const activateTab = (localId: number) => {
    activeLocalId = localId;
    for (const t of tabs) {
      t.host.hidden = t.localId !== localId;
    }
    const cur = activeTab();
    if (cur) {
      const prevCols = cur.lastCols;
      const prevRows = cur.lastRows;
      fitAndMeasure(cur);
      if (
        cur.state.phase === 'running' &&
        cur.state.sessionId &&
        (cur.lastCols !== prevCols || cur.lastRows !== prevRows)
      ) {
        void ctx.connection.call('pty.resize', {
          id: cur.state.sessionId,
          cols: cur.lastCols,
          rows: cur.lastRows,
        });
      }
      cur.term.focus();
    }
    syncViewArgs();
    syncMeta();
  };

  const closeTab = async (localId: number) => {
    const idx = tabs.findIndex((t) => t.localId === localId);
    if (idx < 0) return;
    const [tab] = tabs.splice(idx, 1);
    if (!tab) return;
    if (tab.persistTimer !== null) clearTimeout(tab.persistTimer);
    tab.unsubscribe?.();
    if (tab.state.phase === 'running' && tab.state.sessionId) {
      void ctx.connection.call('pty.close', { id: tab.state.sessionId });
    }
    if (tab.state.sessionId) void ctx.storage.delete(seqStorageKey(tab.state.sessionId));
    tab.term.dispose();
    tab.host.remove();
    styleBridge.sync();

    if (tabs.length === 0) {
      if (ctx.view) {
        void ctx.view.close();
      } else {
        const fresh = createSubTab();
        activateTab(fresh.localId);
        await startFreshSession(fresh);
      }
      return;
    }

    if (activeLocalId === localId) {
      const next = tabs[Math.min(idx, tabs.length - 1)]!;
      activateTab(next.localId);
    } else {
      syncViewArgs();
      syncMeta();
    }
  };

  addBtn.addEventListener('click', () => {
    if (!ctx.address?.workspace) return;
    const tab = createSubTab();
    activateTab(tab.localId);
    void startFreshSession(tab);
  });

  // Live theme updates from Kumikit's theme engine.
  ctx.theme.onChange(() => {
    const theme = mapThemeToXterm(ctx.theme.tokens, ctx.theme.appearance);
    const fontFamily = resolveFontFamily(settings, ctx.theme.tokens);
    for (const tab of tabs) {
      tab.term.options.theme = theme;
      tab.term.options.fontFamily = fontFamily;
    }
    styleBridge.sync();
  });

  // Debounced resize observer -> FitAddon -> pty.resize for the active sub-tab.
  let resizeTimer: ReturnType<typeof setTimeout> | null = null;
  const resizeObserver = new ResizeObserver(() => {
    if (resizeTimer !== null) clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      resizeTimer = null;
      const cur = activeTab();
      if (!cur) return;
      const prevCols = cur.lastCols;
      const prevRows = cur.lastRows;
      fitAndMeasure(cur);
      if (
        cur.state.phase === 'running' &&
        cur.state.sessionId &&
        (cur.lastCols !== prevCols || cur.lastRows !== prevRows)
      ) {
        void ctx.connection.call('pty.resize', {
          id: cur.state.sessionId,
          cols: cur.lastCols,
          rows: cur.lastRows,
        });
      }
    }, RESIZE_DEBOUNCE_MS);
  });
  resizeObserver.observe(stack);

  // Best-effort cleanup if the panel frame is torn down while running.
  window.addEventListener('pagehide', () => {
    for (const tab of tabs) {
      if (tab.state.phase === 'running' && tab.state.sessionId) {
        void ctx.connection.call('pty.close', { id: tab.state.sessionId });
      }
    }
  });

  // Reload per-client settings when the panel regains focus (e.g. after editing Settings).
  window.addEventListener('focus', () => {
    void ctx.storage.get(SETTINGS_STORAGE_KEY).then((raw) => {
      const next = parseTerminalSettings(raw);
      if (
        next.fontSize !== settings.fontSize ||
        next.fontFamily !== settings.fontFamily ||
        next.scrollback !== settings.scrollback
      ) {
        settings = next;
        const fontFamily = resolveFontFamily(settings, ctx.theme.tokens);
        for (const tab of tabs) {
          tab.term.options.fontSize = settings.fontSize;
          tab.term.options.fontFamily = fontFamily;
          tab.term.options.scrollback = settings.scrollback;
        }
        const cur = activeTab();
        if (cur) fitAndMeasure(cur);
      }
    });
  });

  const attachOrOpen = async () => {
    if (!ctx.address?.workspace) {
      const tab = createSubTab();
      tab.state = onError(tab.state, new Error('Open a workspace to start a terminal.'));
      activateTab(tab.localId);
      return;
    }

    try {
      const listed = (await ctx.connection.call('pty.list', {
        plugin: 'kumikit.terminal',
      })) as { sessions?: PtySessionSummary[] };
      const available = listed.sessions ?? [];
      const saved = readSavedSessions(ctx.view?.args);
      const matched = saved.sessions
        .map((id) => available.find((s) => s.id === id))
        .filter((s): s is PtySessionSummary => s !== undefined);

      if (matched.length > 0) {
        let initialActiveId: number | null = null;
        for (const session of matched) {
          const tab = createSubTab();
          const savedSeq = parseSavedSeq(await ctx.storage.get(seqStorageKey(session.id)));
          tab.state = onAttached(tab.state, session, savedSeq);
          await subscribeSession(tab, session.id, savedSeq);
          if (!session.running) {
            tab.term.write(formatExitLine(session.exitCode));
          }
          if (session.id === saved.active || initialActiveId === null) {
            initialActiveId = tab.localId;
          }
        }
        activateTab(initialActiveId!);
      } else {
        const tab = createSubTab();
        activateTab(tab.localId);
        await startFreshSession(tab);
      }
    } catch (err) {
      const tab = createSubTab();
      tab.state = onError(tab.state, err);
      activateTab(tab.localId);
    }
  };

  await attachOrOpen();
}

const ctx = await connectPanel();
if (ctx.slot === 'settings.page') {
  await runSettingsPage(ctx);
} else {
  await runTerminalView(ctx);
}
