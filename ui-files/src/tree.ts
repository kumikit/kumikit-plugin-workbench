/**
 * Pure tree model for `kumikit.ui-files` (issue #64): lazy directory loading,
 * expand/collapse, loaded-folder filtering, change-event refresh selection, and
 * built-in file icons by extension.
 */

export type EntryKind = 'file' | 'dir' | 'symlink' | 'other';

export interface TreeEntry {
  name: string;
  path: string;
  kind: EntryKind;
  size: number;
}

export interface TreeRow {
  entry: TreeEntry;
  depth: number;
  expanded: boolean;
  loading: boolean;
}

export interface FileIcon {
  label: string;
  category: 'dir' | 'code' | 'doc' | 'config' | 'image' | 'plain';
}

const EXT_ICONS: Record<string, FileIcon> = {
  ts: { label: 'TS', category: 'code' },
  tsx: { label: 'TX', category: 'code' },
  js: { label: 'JS', category: 'code' },
  jsx: { label: 'JX', category: 'code' },
  mjs: { label: 'JS', category: 'code' },
  cjs: { label: 'JS', category: 'code' },
  rs: { label: 'RS', category: 'code' },
  py: { label: 'PY', category: 'code' },
  go: { label: 'GO', category: 'code' },
  c: { label: 'C', category: 'code' },
  h: { label: 'H', category: 'code' },
  cpp: { label: 'C+', category: 'code' },
  cc: { label: 'C+', category: 'code' },
  java: { label: 'JV', category: 'code' },
  cs: { label: 'C#', category: 'code' },
  svelte: { label: 'SV', category: 'code' },
  sh: { label: 'SH', category: 'code' },
  bash: { label: 'SH', category: 'code' },
  zsh: { label: 'SH', category: 'code' },
  sql: { label: 'SQ', category: 'code' },
  html: { label: '<>', category: 'code' },
  css: { label: '#', category: 'code' },
  scss: { label: '#', category: 'code' },
  md: { label: 'MD', category: 'doc' },
  markdown: { label: 'MD', category: 'doc' },
  txt: { label: 'TX', category: 'doc' },
  json: { label: '{}', category: 'config' },
  toml: { label: 'TM', category: 'config' },
  yaml: { label: 'YM', category: 'config' },
  yml: { label: 'YM', category: 'config' },
  xml: { label: 'XM', category: 'config' },
  lock: { label: 'LK', category: 'config' },
  png: { label: 'IM', category: 'image' },
  jpg: { label: 'IM', category: 'image' },
  jpeg: { label: 'IM', category: 'image' },
  gif: { label: 'IM', category: 'image' },
  webp: { label: 'IM', category: 'image' },
  svg: { label: 'SG', category: 'image' },
  ico: { label: 'IM', category: 'image' },
};

/** Returns a short built-in icon descriptor for a tree entry. */
export function fileIcon(name: string, kind: EntryKind, expanded = false): FileIcon {
  if (kind === 'dir') {
    return { label: expanded ? '[-]' : '[+]', category: 'dir' };
  }
  const dot = name.lastIndexOf('.');
  if (dot > 0 && dot < name.length - 1) {
    const ext = name.slice(dot + 1).toLowerCase();
    const hit = EXT_ICONS[ext];
    if (hit) return hit;
  }
  return { label: '·', category: 'plain' };
}

/** Returns the parent directory path (`""` for top-level entries). */
export function parentDir(path: string): string {
  const clean = path.replace(/\/+$/, '');
  const idx = clean.lastIndexOf('/');
  return idx < 0 ? '' : clean.slice(0, idx);
}

/** Returns the basename of a relative path. */
export function baseName(path: string): string {
  const clean = path.replace(/\/+$/, '');
  const idx = clean.lastIndexOf('/');
  return idx < 0 ? clean : clean.slice(idx + 1);
}

/** Joins a workspace root path with a relative `/` path using the root's separator. */
export function joinCheckoutPath(root: string | undefined, relPath: string): string {
  if (!root) return relPath;
  const sep = root.includes('\\') && !root.includes('/') ? '\\' : '/';
  const cleanRoot = root.replace(/[\\/]+$/, '');
  const cleanRel = relPath.replace(/^\/+/, '');
  if (!cleanRel) return cleanRoot;
  return `${cleanRoot}${sep}${sep === '\\' ? cleanRel.replace(/\//g, '\\') : cleanRel}`;
}

/** Stateful model of the lazy file tree. */
export class TreeModel {
  readonly expanded = new Set<string>(['']);
  readonly children = new Map<string, TreeEntry[]>();
  readonly loading = new Set<string>();
  selectedPath: string | null = null;
  filter = '';
  showIgnored = false;

  setEntries(dirPath: string, entries: TreeEntry[]): void {
    this.children.set(dirPath, entries);
    this.loading.delete(dirPath);
    if (this.selectedPath === null && dirPath === '' && entries.length > 0) {
      this.selectedPath = entries[0]!.path;
    }
  }

  markLoading(dirPath: string): void {
    this.loading.add(dirPath);
  }

  clearLoaded(): void {
    this.children.clear();
    this.loading.clear();
  }

  isExpanded(dirPath: string): boolean {
    return this.expanded.has(dirPath);
  }

  hasLoaded(dirPath: string): boolean {
    return this.children.has(dirPath);
  }

  /** Expands `dirPath` and returns true when its children still need to be fetched. */
  expand(dirPath: string): boolean {
    this.expanded.add(dirPath);
    return !this.children.has(dirPath);
  }

  collapse(dirPath: string): void {
    if (dirPath === '') return;
    this.expanded.delete(dirPath);
    if (this.selectedPath && this.selectedPath.startsWith(`${dirPath}/`)) {
      this.selectedPath = dirPath;
    }
  }

  /** Toggles a directory; returns true when expanding requires loading children. */
  toggle(dirPath: string): boolean {
    if (this.expanded.has(dirPath)) {
      this.collapse(dirPath);
      return false;
    }
    return this.expand(dirPath);
  }

  /** Returns the currently visible flattened rows respecting expansion and filter text. */
  visibleRows(): TreeRow[] {
    const query = this.filter.trim().toLowerCase();
    const out: TreeRow[] = [];

    const visit = (dirPath: string, depth: number): boolean => {
      const list = this.children.get(dirPath);
      if (!list) return false;
      let anyMatched = false;

      for (const entry of list) {
        const isDir = entry.kind === 'dir';
        const isExp = isDir && this.expanded.has(entry.path);
        const selfMatches =
          query.length === 0 ||
          entry.name.toLowerCase().includes(query) ||
          entry.path.toLowerCase().includes(query);

        if (query.length === 0) {
          out.push({ entry, depth, expanded: isExp, loading: this.loading.has(entry.path) });
          anyMatched = true;
          if (isExp) visit(entry.path, depth + 1);
        } else if (isDir) {
          const beforeLen = out.length;
          const rowIndex = out.length;
          out.push({ entry, depth, expanded: isExp, loading: this.loading.has(entry.path) });
          const childMatched = this.children.has(entry.path) ? visit(entry.path, depth + 1) : false;
          if (selfMatches || childMatched) {
            if (childMatched) {
              out[rowIndex] = { ...out[rowIndex]!, expanded: true };
            }
            anyMatched = true;
          } else {
            out.length = beforeLen;
          }
        } else if (selfMatches) {
          out.push({ entry, depth, expanded: false, loading: false });
          anyMatched = true;
        }
      }

      return anyMatched;
    };

    visit('', 0);
    return out;
  }

  /**
   * Computes which currently expanded directories should be refreshed after a batch of
   * `changes` topic events arrives.
   */
  foldersToRefresh(changedPaths: readonly string[]): string[] {
    const affected = new Set<string>();
    for (const raw of changedPaths) {
      const clean = raw.replace(/^\/+|\/+$/g, '');
      const parent = parentDir(clean);
      if (this.expanded.has(parent)) affected.add(parent);
      if (clean && this.expanded.has(clean)) affected.add(clean);
      // If a parent ancestor of a nested change was collapsed/expanded or removed, refresh nearest expanded ancestor.
      let cursor = parent;
      while (cursor.length > 0 && !this.expanded.has(cursor)) {
        cursor = parentDir(cursor);
      }
      if (this.expanded.has(cursor)) affected.add(cursor);
    }
    return Array.from(affected).sort();
  }
}
