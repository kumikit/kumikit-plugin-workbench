/**
 * Entry point for the `kumikit.ui-terminal` sandboxed panel (ADR 0041, issue #62).
 * Serves both the `terminal` view/inspector slot and the `terminal-settings` settings page.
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
  planStartup,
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

async function runTerminalView(ctx: PanelContext): Promise<void> {
  const root = $('terminal-view');
  const banner = $('banner');
  const host = $('term');
  root.hidden = false;

  let settings = parseTerminalSettings(await ctx.storage.get(SETTINGS_STORAGE_KEY));
  let state: TerminalViewState = initialState();
  let unsubscribe: (() => void) | null = null;
  let lastMeta = { title: '', status: '' as string, dirty: false };
  let lastCols = 80;
  let lastRows = 24;
  let persistTimer: ReturnType<typeof setTimeout> | null = null;

  const syncMeta = () => {
    const meta = tabMetadata(state);
    if (ctx.view) {
      if (meta.title !== lastMeta.title) void ctx.view.setTitle(meta.title);
      if (meta.status !== lastMeta.status) void ctx.view.setStatus(meta.status);
      if (meta.dirty !== lastMeta.dirty) void ctx.view.setDirty(meta.dirty);
    }
    lastMeta = meta;
  };

  const showBanner = (text: string | null, error = false) => {
    banner.textContent = text ?? '';
    banner.className = error ? 'banner banner-error' : 'banner';
    banner.hidden = !text;
  };

  const scheduleSeqSave = (sessionId: string, seq: number) => {
    if (persistTimer !== null) clearTimeout(persistTimer);
    persistTimer = setTimeout(() => {
      persistTimer = null;
      void ctx.storage.set(seqStorageKey(sessionId), String(seq));
    }, 200);
  };

  const term = new Terminal({
    cursorBlink: true,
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

  const fitAndMeasure = () => {
    try {
      fitAddon.fit();
    } catch {
      // Container may not have layout yet.
    }
    if (term.cols > 0) lastCols = term.cols;
    if (term.rows > 0) lastRows = term.rows;
  };
  fitAndMeasure();

  // Live theme updates from Kumikit's theme engine.
  ctx.theme.onChange(() => {
    term.options.theme = mapThemeToXterm(ctx.theme.tokens, ctx.theme.appearance);
    term.options.fontFamily = resolveFontFamily(settings, ctx.theme.tokens);
  });

  // OSC 0 / OSC 2 shell title updates.
  term.onTitleChange((title) => {
    state = onOscTitle(state, title);
    syncMeta();
  });

  // Key capture while terminal has focus (Ctrl+Shift+Escape releases via SDK).
  const setCapture = (active: boolean) => {
    if (ctx.view) void ctx.view.setCaptureKeys(active);
  };
  host.addEventListener('focusin', () => setCapture(true));
  host.addEventListener('focusout', (e) => {
    const next = e.relatedTarget as Node | null;
    if (!next || !host.contains(next)) setCapture(false);
  });

  // Send user keystrokes to the PTY when running.
  term.onData((data) => {
    if (state.phase !== 'running' || !state.sessionId) return;
    void ctx.connection.call('pty.write', { id: state.sessionId, text: data });
  });

  // Restart after exit on Enter (ignoring IME composition).
  host.addEventListener('keydown', (e) => {
    if (state.phase !== 'exited') return;
    if (!isRestartKey(e)) return;
    e.preventDefault();
    void startFreshSession();
  });

  // Debounced resize observer -> FitAddon -> pty.resize.
  let resizeTimer: ReturnType<typeof setTimeout> | null = null;
  const resizeObserver = new ResizeObserver(() => {
    if (resizeTimer !== null) clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => {
      resizeTimer = null;
      const prevCols = lastCols;
      const prevRows = lastRows;
      fitAndMeasure();
      if (
        state.phase === 'running' &&
        state.sessionId &&
        (lastCols !== prevCols || lastRows !== prevRows)
      ) {
        void ctx.connection.call('pty.resize', {
          id: state.sessionId,
          cols: lastCols,
          rows: lastRows,
        });
      }
    }, RESIZE_DEBOUNCE_MS);
  });
  resizeObserver.observe(host);

  const subscribeSession = async (sessionId: string, after: number) => {
    unsubscribe?.();
    unsubscribe = null;
    unsubscribe = await ctx.connection.subscribe(`pty:${sessionId}`, after, (event) => {
      if (state.sessionId !== sessionId) return;
      const seq = typeof event.seq === 'number' ? event.seq : state.lastSeq;
      if (event.kind === 'pty.output') {
        const data = (event.data as { data?: unknown } | null)?.data;
        if (typeof data === 'string' && data.length > 0) {
          term.write(decodeBase64(data));
        }
        state = onOutputEvent(state, seq);
        scheduleSeqSave(sessionId, state.lastSeq);
      } else if (event.kind === 'pty.exited') {
        const code = (event.data as { code?: number | null } | null)?.code;
        state = onExitedEvent(state, seq, code);
        scheduleSeqSave(sessionId, state.lastSeq);
        term.write(formatExitLine(state.exitCode));
        syncMeta();
      }
    });
  };

  const startFreshSession = async () => {
    const oldId = state.sessionId;
    unsubscribe?.();
    unsubscribe = null;
    if (oldId) void ctx.storage.delete(seqStorageKey(oldId));

    state = onRestarting(state);
    showBanner(null);
    syncMeta();
    fitAndMeasure();

    try {
      const opened = (await ctx.connection.call('kumikit.terminal/open', {
        cols: lastCols,
        rows: lastRows,
      })) as PtyOpenResult;
      state = onOpened(state, opened);
      if (ctx.view) void ctx.view.setArgs({ session: opened.id });
      await subscribeSession(opened.id, 0);
      syncMeta();
      term.focus();
    } catch (err) {
      state = onError(state, err);
      showBanner(state.message, state.phase === 'error');
      syncMeta();
    }
  };

  const attachOrOpen = async () => {
    if (!ctx.address?.workspace) {
      state = onError(state, new Error('Open a workspace to start a terminal.'));
      showBanner(state.message, false);
      syncMeta();
      return;
    }

    try {
      const listed = (await ctx.connection.call('pty.list', {
        plugin: 'kumikit.terminal',
      })) as { sessions?: PtySessionSummary[] };
      const plan = planStartup(ctx.view?.args, listed.sessions ?? []);
      if (plan.action === 'attach') {
        const savedSeq = parseSavedSeq(await ctx.storage.get(seqStorageKey(plan.session.id)));
        state = onAttached(state, plan.session, savedSeq);
        await subscribeSession(plan.session.id, savedSeq);
        if (plan.session.running && (plan.session.cols !== lastCols || plan.session.rows !== lastRows)) {
          void ctx.connection.call('pty.resize', {
            id: plan.session.id,
            cols: lastCols,
            rows: lastRows,
          });
        } else if (!plan.session.running) {
          term.write(formatExitLine(plan.session.exitCode));
        }
        syncMeta();
        term.focus();
      } else {
        await startFreshSession();
      }
    } catch (err) {
      // Never retry on remote refusal or startup failure.
      state = onError(state, err);
      showBanner(state.message, state.phase === 'error');
      syncMeta();
    }
  };

  // Best-effort cleanup if the panel frame is torn down while running.
  window.addEventListener('pagehide', () => {
    if (state.phase === 'running' && state.sessionId) {
      void ctx.connection.call('pty.close', { id: state.sessionId });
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
        term.options.fontSize = settings.fontSize;
        term.options.fontFamily = resolveFontFamily(settings, ctx.theme.tokens);
        term.options.scrollback = settings.scrollback;
        fitAndMeasure();
      }
    });
  });

  await attachOrOpen();
}

const ctx = await connectPanel();
if (ctx.slot === 'settings.page') {
  await runSettingsPage(ctx);
} else {
  await runTerminalView(ctx);
}
