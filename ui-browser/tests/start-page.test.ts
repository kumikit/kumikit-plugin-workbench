// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import type { PortListener } from '@kumikit/ui-sdk';

import { formatListenerLabel, mountStartPage } from '../src/start-page';

describe('formatListenerLabel', () => {
  it('formats listener labels per issue #63', () => {
    expect(formatListenerLabel({ port: 5173, address: '127.0.0.1', pid: 1234, process: 'node' })).toBe(
      'localhost:5173 — node (pid 1234)',
    );
    expect(formatListenerLabel({ port: 3000, address: '::1', process: 'vite' })).toBe('localhost:3000 — vite');
    expect(formatListenerLabel({ port: 8080, address: '0.0.0.0', pid: 42 })).toBe('localhost:8080 — pid 42');
    expect(formatListenerLabel({ port: 9000, address: '127.0.0.1' })).toBe('localhost:9000');
  });
});

describe('mountStartPage', () => {
  it('renders fake listeners, handles click selection, and refreshes only on demand', async () => {
    const listenersA: PortListener[] = [
      { port: 5173, address: '127.0.0.1', pid: 1234, process: 'node' },
      { port: 8000, address: '0.0.0.0', pid: 5678, process: 'python3' },
    ];
    const listenersB: PortListener[] = [
      { port: 3000, address: '127.0.0.1', pid: 9999, process: 'bun' },
    ];
    const loadListeners = vi.fn<() => Promise<PortListener[]>>()
      .mockResolvedValueOnce(listenersA)
      .mockResolvedValueOnce(listenersB);
    const onSelectListener = vi.fn();
    const onOpenExternal = vi.fn();

    const host = document.createElement('div');
    const page = mountStartPage(host, {
      browserFallback: false,
      loadListeners,
      onSelectListener,
      onOpenExternal,
    });

    // No automatic call before refresh() is invoked.
    expect(loadListeners).not.toHaveBeenCalled();

    await page.refresh();
    expect(loadListeners).toHaveBeenCalledTimes(1);

    const buttons = [...host.querySelectorAll<HTMLButtonElement>('.kk-browser-listener')];
    expect(buttons).toHaveLength(2);
    expect(buttons[0].textContent).toContain('localhost:5173 — node (pid 1234)');
    expect(buttons[1].textContent).toContain('localhost:8000 — python3 (pid 5678)');

    buttons[0].click();
    expect(onSelectListener).toHaveBeenCalledWith(listenersA[0]);

    // Click Refresh to load updated listeners on demand.
    const refreshBtn = [...host.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent === 'Refresh',
    )!;
    refreshBtn.click();
    await vi.waitFor(() => {
      const updated = host.querySelectorAll('.kk-browser-listener');
      expect(updated).toHaveLength(1);
      expect(updated[0].textContent).toContain('localhost:3000 — bun (pid 9999)');
    });
    expect(loadListeners).toHaveBeenCalledTimes(2);
  });

  it('renders empty and error states cleanly', async () => {
    const loadListeners = vi
      .fn<() => Promise<PortListener[]>>()
      .mockResolvedValueOnce([])
      .mockRejectedValueOnce(new Error('Allow port forwarding over remote access'));

    const host = document.createElement('div');
    const page = mountStartPage(host, {
      browserFallback: false,
      loadListeners,
      onSelectListener: vi.fn(),
      onOpenExternal: vi.fn(),
    });

    await page.refresh();
    expect(host.querySelector('.kk-browser-empty')?.textContent).toContain('No local TCP listeners');

    await page.refresh();
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('Allow port forwarding');
  });

  it('shows Open in a new tab in browser-client fallback mode', async () => {
    const onOpenExternal = vi.fn();
    const host = document.createElement('div');
    const page = mountStartPage(host, {
      browserFallback: true,
      loadListeners: vi.fn().mockResolvedValue([]),
      onSelectListener: vi.fn(),
      onOpenExternal,
    });

    page.setFallbackUrl('https://example.com/preview');
    const openBtn = [...host.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent === 'Open in a new tab',
    )!;
    expect(openBtn.hidden).toBe(false);
    openBtn.click();
    expect(onOpenExternal).toHaveBeenCalledWith('https://example.com/preview');
  });
});
