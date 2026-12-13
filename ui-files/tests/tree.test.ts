import { describe, expect, it } from 'vitest';

import { baseName, fileIcon, joinCheckoutPath, parentDir, TreeModel } from '../src/tree';

describe('TreeModel', () => {
  it('expands, collapses and filters loaded folders', () => {
    const m = new TreeModel();
    m.setEntries('', [
      { name: 'src', path: 'src', kind: 'dir', size: 0 },
      { name: 'README.md', path: 'README.md', kind: 'file', size: 120 },
    ]);
    expect(m.visibleRows().map((r) => r.entry.path)).toEqual(['src', 'README.md']);

    // Expanding an unloaded folder asks caller to load it.
    expect(m.expand('src')).toBe(true);
    m.setEntries('src', [
      { name: 'main.rs', path: 'src/main.rs', kind: 'file', size: 80 },
      { name: 'lib.rs', path: 'src/lib.rs', kind: 'file', size: 60 },
    ]);
    expect(m.visibleRows().map((r) => r.entry.path)).toEqual(['src', 'src/main.rs', 'src/lib.rs', 'README.md']);

    // Filter keeps matching files and their parent directories.
    m.filter = 'main';
    expect(m.visibleRows().map((r) => r.entry.path)).toEqual(['src', 'src/main.rs']);

    m.filter = '';
    m.selectedPath = 'src/lib.rs';
    m.collapse('src');
    expect(m.visibleRows().map((r) => r.entry.path)).toEqual(['src', 'README.md']);
    expect(m.selectedPath).toBe('src');
  });

  it('computes expanded folders to refresh on changes events', () => {
    const m = new TreeModel();
    m.setEntries('', [{ name: 'src', path: 'src', kind: 'dir', size: 0 }]);
    m.expand('src');
    m.setEntries('src', [{ name: 'nested', path: 'src/nested', kind: 'dir', size: 0 }]);

    expect(m.foldersToRefresh(['README.md'])).toEqual(['']);
    expect(m.foldersToRefresh(['src/lib.rs'])).toEqual(['src']);
    // Unexpanded nested folder refreshes its nearest expanded ancestor (`src`).
    expect(m.foldersToRefresh(['src/nested/deep.rs'])).toEqual(['src']);
    expect(m.foldersToRefresh(['README.md', 'src/a.rs', 'src/b.rs'])).toEqual(['', 'src']);
  });

  it('maps extensions to built-in file icons and path helpers', () => {
    expect(fileIcon('src', 'dir', false)).toEqual({ label: '[+]', category: 'dir' });
    expect(fileIcon('src', 'dir', true)).toEqual({ label: '[-]', category: 'dir' });
    expect(fileIcon('lib.rs', 'file')).toEqual({ label: 'RS', category: 'code' });
    expect(fileIcon('README.md', 'file')).toEqual({ label: 'MD', category: 'doc' });
    expect(fileIcon('logo.png', 'file')).toEqual({ label: 'IM', category: 'image' });
    expect(parentDir('src/a/b.rs')).toBe('src/a');
    expect(parentDir('README.md')).toBe('');
    expect(baseName('src/a/b.rs')).toBe('b.rs');
    expect(joinCheckoutPath('/repo/', 'src/lib.rs')).toBe('/repo/src/lib.rs');
    expect(joinCheckoutPath('C:\\repo', 'src/lib.rs')).toBe('C:\\repo\\src\\lib.rs');
  });
});
