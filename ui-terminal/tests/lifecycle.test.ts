import { describe, expect, it } from 'vitest';

import {
  formatExitLine,
  initialState,
  isAllowedTerminalLink,
  isRemoteRefusedError,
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
  readSavedSessions,
  REMOTE_REFUSED_MESSAGE,
  tabMetadata,
  type PtySessionSummary,
} from '../src/lifecycle';

const liveSession: PtySessionSummary = {
  id: 'pty_1',
  workspace: 'ws_1',
  program: 'zsh',
  title: 'zsh — repo',
  cols: 80,
  rows: 24,
  running: true,
  lastSeq: 12,
};

describe('terminal lifecycle state machine', () => {
  it('attaches when view.args.session exists in pty.list, otherwise opens new', () => {
    expect(planStartup({ session: 'pty_1' }, [liveSession])).toEqual({
      action: 'attach',
      session: liveSession,
    });
    expect(planStartup({ session: 'pty_missing' }, [liveSession])).toEqual({ action: 'open' });
    expect(planStartup(undefined, [liveSession])).toEqual({ action: 'open' });
  });

  it('tracks running, title fallback/OSC, output seq, exit, and restart', () => {
    let s = initialState();
    expect(tabMetadata(s)).toEqual({ title: 'Terminal', status: 'idle', dirty: false });

    s = onOpened(s, { id: 'pty_2', workspace: 'ws_1', program: 'sh', title: 'sh — demo', cols: 80, rows: 24 });
    expect(s.phase).toBe('running');
    expect(tabMetadata(s)).toEqual({ title: 'sh — demo', status: 'running', dirty: true });

    s = onOscTitle(s, 'vim src/lib.rs');
    expect(tabMetadata(s).title).toBe('vim src/lib.rs');

    s = onOscTitle(s, '   ');
    expect(tabMetadata(s).title).toBe('sh — demo');

    s = onOutputEvent(s, 5);
    s = onOutputEvent(s, 3);
    expect(s.lastSeq).toBe(5);

    s = onExitedEvent(s, 6, 0);
    expect(s.phase).toBe('exited');
    expect(s.exitCode).toBe(0);
    expect(tabMetadata(s)).toEqual({ title: 'sh — demo', status: 'idle', dirty: false });
    expect(formatExitLine(s.exitCode)).toContain('[Process exited with code 0 — press Enter to start a new shell]');

    s = onRestarting(s);
    expect(s.phase).toBe('connecting');
    expect(s.sessionId).toBeNull();
    expect(s.lastSeq).toBe(0);
  });

  it('attaches to an already-exited session in exited phase with saved seq', () => {
    const exited: PtySessionSummary = { ...liveSession, running: false, exitCode: 130 };
    const s = onAttached(initialState(), exited, parseSavedSeq('9'));
    expect(s.phase).toBe('exited');
    expect(s.lastSeq).toBe(9);
    expect(s.exitCode).toBe(130);
    expect(tabMetadata(s).dirty).toBe(false);
  });

  it('recognizes remote-refused errors and switches to remote_refused without retrying', () => {
    const remoteErr = {
      code: 'permission_denied',
      message: 'terminals are disabled over remote access; enable "Allow terminals over remote access" for this core',
    };
    expect(isRemoteRefusedError(remoteErr)).toBe(true);
    const s = onError(initialState(), remoteErr);
    expect(s.phase).toBe('remote_refused');
    expect(s.message).toBe(REMOTE_REFUSED_MESSAGE);
    expect(tabMetadata(s)).toEqual({ title: 'Terminal', status: 'idle', dirty: false });

    const otherErr = { code: 'internal', message: 'boom' };
    expect(isRemoteRefusedError(otherErr)).toBe(false);
    expect(onError(initialState(), otherErr).phase).toBe('error');
  });

  it('handles restart Enter key while ignoring IME composition and modifiers', () => {
    expect(isRestartKey({ key: 'Enter', ctrlKey: false, altKey: false, metaKey: false })).toBe(true);
    expect(isRestartKey({ key: 'Enter', ctrlKey: false, altKey: false, metaKey: false, isComposing: true })).toBe(false);
    expect(isRestartKey({ key: 'Enter', ctrlKey: false, altKey: false, metaKey: false, keyCode: 229 })).toBe(false);
    expect(isRestartKey({ key: 'Enter', ctrlKey: true, altKey: false, metaKey: false })).toBe(false);
    expect(isRestartKey({ key: 'a', ctrlKey: false, altKey: false, metaKey: false })).toBe(false);
  });

  it('allows only https links from the terminal', () => {
    expect(isAllowedTerminalLink('https://kumikit.dev/docs')).toBe(true);
    expect(isAllowedTerminalLink('http://example.com')).toBe(false);
    expect(isAllowedTerminalLink('javascript:alert(1)')).toBe(false);
  });

  it('reads saved multi-session args and falls back to legacy single session', () => {
    expect(readSavedSessions({ sessions: ['p1', 'p2', 'p1'], active: 'p2' })).toEqual({
      sessions: ['p1', 'p2'],
      active: 'p2',
    });
    expect(readSavedSessions({ session: 'legacy_1' })).toEqual({
      sessions: ['legacy_1'],
      active: 'legacy_1',
    });
    expect(readSavedSessions(undefined)).toEqual({ sessions: [], active: null });
  });
});
