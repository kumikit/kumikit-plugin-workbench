/**
 * Pure lifecycle state machine for `kumikit.ui-terminal` (issue #62, ADR 0041):
 * - Attach to an existing `view.args.session` (with saved `seq` replay) or open a new PTY.
 * - Track running / exited / remote_refused / error states, status light, dirty flag and title.
 * - Restart cleanly on Enter after the process exits.
 */

export interface PtySessionSummary {
  id: string;
  workspace: string;
  program: string;
  title: string;
  cols: number;
  rows: number;
  running: boolean;
  exitCode?: number;
  lastSeq: number;
}

export interface PtyOpenResult {
  id: string;
  workspace: string;
  program: string;
  title: string;
  cols: number;
  rows: number;
}

export type TerminalPhase = 'connecting' | 'running' | 'exited' | 'remote_refused' | 'error';

export interface TerminalViewState {
  phase: TerminalPhase;
  sessionId: string | null;
  lastSeq: number;
  fallbackTitle: string;
  oscTitle: string | null;
  exitCode: number | null;
  message: string | null;
}

export interface TabMetadata {
  title: string;
  status: 'idle' | 'running' | 'attention';
  dirty: boolean;
}

export const REMOTE_REFUSED_MESSAGE =
  'Terminals are disabled over remote access. Enable "Allow terminals over remote access" in this core’s settings.';

export const seqStorageKey = (sessionId: string): string => `seq:${sessionId}`;

/** Extracts the saved `session` id from view args if present (legacy single-session format). */
export function readSessionArg(args: unknown): string | null {
  if (typeof args !== 'object' || args === null) return null;
  const session = (args as { session?: unknown }).session;
  return typeof session === 'string' && session.length > 0 ? session : null;
}

/** Extracts saved multi-session sub-tab ids and the active session id from view args. */
export function readSavedSessions(args: unknown): { sessions: string[]; active: string | null } {
  if (typeof args !== 'object' || args === null) return { sessions: [], active: null };
  const obj = args as { sessions?: unknown; active?: unknown; session?: unknown };
  const sessions: string[] = [];
  if (Array.isArray(obj.sessions)) {
    for (const s of obj.sessions) {
      if (typeof s === 'string' && s.length > 0 && !sessions.includes(s)) sessions.push(s);
    }
  }
  if (sessions.length === 0 && typeof obj.session === 'string' && obj.session.length > 0) {
    sessions.push(obj.session);
  }
  const active =
    typeof obj.active === 'string' && sessions.includes(obj.active)
      ? obj.active
      : (sessions[0] ?? null);
  return { sessions, active };
}

/** Parses a persisted sequence number from panel storage. */
export function parseSavedSeq(raw: string | undefined): number {
  if (!raw) return 0;
  const n = Number(raw);
  return Number.isSafeInteger(n) && n >= 0 ? n : 0;
}

/**
 * Decides whether mount should reattach to `args.session` (found in `pty.list`) or open a
 * fresh session via `kumikit.terminal/open`.
 */
export function planStartup(
  args: unknown,
  listed: readonly PtySessionSummary[],
): { action: 'attach'; session: PtySessionSummary } | { action: 'open' } {
  const wanted = readSessionArg(args);
  if (wanted) {
    const existing = listed.find((s) => s.id === wanted);
    if (existing) return { action: 'attach', session: existing };
  }
  return { action: 'open' };
}

/** Returns true when a bridge/protocol error indicates remote terminals are disabled. */
export function isRemoteRefusedError(err: unknown): boolean {
  if (typeof err !== 'object' || err === null) return false;
  const e = err as { code?: unknown; message?: unknown };
  const code = typeof e.code === 'string' ? e.code : '';
  const msg = typeof e.message === 'string' ? e.message.toLowerCase() : '';
  return (
    code === 'permission_denied' &&
    (msg.includes('allow terminals over remote access') || msg.includes('remote access'))
  );
}

/** Formats the exit notice printed into the terminal when the child process exits. */
export function formatExitLine(code: number | null | undefined): string {
  const label = typeof code === 'number' ? String(code) : '?';
  return `\r\n[Process exited with code ${label} — press Enter to start a new shell]\r\n`;
}

/** Validates that a link clicked in the terminal is `https:` before calling `openExternal`. */
export function isAllowedTerminalLink(rawUrl: string): boolean {
  try {
    const u = new URL(rawUrl);
    return u.protocol === 'https:';
  } catch {
    return false;
  }
}

export function initialState(): TerminalViewState {
  return {
    phase: 'connecting',
    sessionId: null,
    lastSeq: 0,
    fallbackTitle: 'Terminal',
    oscTitle: null,
    exitCode: null,
    message: null,
  };
}

export function onAttached(
  state: TerminalViewState,
  session: PtySessionSummary,
  savedSeq: number,
): TerminalViewState {
  return {
    ...state,
    phase: session.running ? 'running' : 'exited',
    sessionId: session.id,
    lastSeq: savedSeq,
    fallbackTitle: session.title || session.program || 'Terminal',
    oscTitle: null,
    exitCode: session.running ? null : (session.exitCode ?? null),
    message: null,
  };
}

export function onOpened(state: TerminalViewState, info: PtyOpenResult): TerminalViewState {
  return {
    ...state,
    phase: 'running',
    sessionId: info.id,
    lastSeq: 0,
    fallbackTitle: info.title || info.program || 'Terminal',
    oscTitle: null,
    exitCode: null,
    message: null,
  };
}

export function onOutputEvent(state: TerminalViewState, seq: number): TerminalViewState {
  return {
    ...state,
    lastSeq: Math.max(state.lastSeq, seq),
  };
}

export function onExitedEvent(
  state: TerminalViewState,
  seq: number,
  code: number | null | undefined,
): TerminalViewState {
  return {
    ...state,
    phase: 'exited',
    lastSeq: Math.max(state.lastSeq, seq),
    exitCode: typeof code === 'number' ? code : null,
  };
}

export function onOscTitle(state: TerminalViewState, title: string): TerminalViewState {
  const trimmed = title.trim();
  return {
    ...state,
    oscTitle: trimmed.length > 0 ? trimmed : null,
  };
}

export function onRestarting(state: TerminalViewState): TerminalViewState {
  return {
    ...state,
    phase: 'connecting',
    sessionId: null,
    lastSeq: 0,
    oscTitle: null,
    exitCode: null,
    message: null,
  };
}

export function onError(state: TerminalViewState, err: unknown): TerminalViewState {
  if (isRemoteRefusedError(err)) {
    return {
      ...state,
      phase: 'remote_refused',
      sessionId: null,
      message: REMOTE_REFUSED_MESSAGE,
    };
  }
  const msg = err instanceof Error ? err.message : String(err);
  return {
    ...state,
    phase: 'error',
    message: msg,
  };
}

/** Derives tab title, status light and dirty flag from current lifecycle state. */
export function tabMetadata(state: TerminalViewState): TabMetadata {
  const title = state.oscTitle ?? state.fallbackTitle;
  if (state.phase === 'running') {
    return { title, status: 'running', dirty: true };
  }
  return { title, status: 'idle', dirty: false };
}

/** Returns true when a key event in exited state should start a new shell. */
export function isRestartKey(e: {
  key: string;
  ctrlKey: boolean;
  altKey: boolean;
  metaKey: boolean;
  isComposing?: boolean;
  keyCode?: number;
}): boolean {
  if (e.isComposing || e.keyCode === 229) return false;
  return e.key === 'Enter' && !e.ctrlKey && !e.altKey && !e.metaKey;
}
