// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';

import { TreeModel } from '../src/tree';
import { mountTreeView, type RowAction } from '../src/tree-view';

describe('tree-view DOM keyboard navigation', () => {
  it('navigates with arrows, expands/collapses with Right/Left, opens with Enter, focuses filter on /', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);

    const model = new TreeModel();
    model.setEntries('', [
      { name: 'src', path: 'src', kind: 'dir', size: 0 },
      { name: 'README.md', path: 'README.md', kind: 'file', size: 42 },
    ]);

    const actions: { action: RowAction; path: string }[] = [];
    const focusFilter = vi.fn();
    const loadFolder = vi.fn(async (dir: string) => {
      if (dir === 'src') {
        model.setEntries('src', [{ name: 'lib.rs', path: 'src/lib.rs', kind: 'file', size: 100 }]);
      }
    });

    const handle = mountTreeView(host, model, {
      loadFolder,
      onAction: (action, entry) => actions.push({ action, path: entry.path }),
      focusFilter,
    });
    handle.render();

    const press = (key: string, extra: KeyboardEventInit = {}) => {
      host.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, ...extra }));
    };

    expect(model.selectedPath).toBe('src');

    // ArrowRight expands `src` and triggers lazy load.
    press('ArrowRight');
    await Promise.resolve();
    await Promise.resolve();
    expect(loadFolder).toHaveBeenCalledWith('src');
    expect(model.isExpanded('src')).toBe(true);

    // ArrowDown moves to first child `src/lib.rs`, Enter opens it.
    press('ArrowDown');
    expect(model.selectedPath).toBe('src/lib.rs');
    press('Enter');
    expect(actions).toEqual([{ action: 'open', path: 'src/lib.rs' }]);

    // ArrowLeft on child selects its parent folder `src`, second ArrowLeft collapses `src`.
    press('ArrowLeft');
    expect(model.selectedPath).toBe('src');
    press('ArrowLeft');
    expect(model.isExpanded('src')).toBe(false);

    // ArrowDown moves to `README.md`.
    press('ArrowDown');
    expect(model.selectedPath).toBe('README.md');

    // `/` focuses filter; IME composition events are ignored.
    press('/', { isComposing: true });
    expect(focusFilter).not.toHaveBeenCalled();
    press('/');
    expect(focusFilter).toHaveBeenCalledTimes(1);

    handle.destroy();
    host.remove();
  });

  it('opens a file as preview on single click and pinned on double click', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const model = new TreeModel();
    model.setEntries('', [{ name: 'README.md', path: 'README.md', kind: 'file', size: 42 }]);
    const actions: { action: RowAction; path: string }[] = [];
    const handle = mountTreeView(host, model, {
      loadFolder: async () => {},
      onAction: (action, entry) => actions.push({ action, path: entry.path }),
      focusFilter: () => {},
    });
    handle.render();

    const row = host.querySelector<HTMLElement>('[data-path="README.md"]')!;
    row.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    row.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    expect(actions).toEqual([
      { action: 'open', path: 'README.md' },
      { action: 'open-pinned', path: 'README.md' },
    ]);

    handle.destroy();
    host.remove();
  });
});
