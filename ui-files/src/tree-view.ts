/**
 * DOM tree component for `kumikit.ui-files` (issue #64): renders `TreeModel` rows,
 * keyboard navigation (ArrowUp/Down, Right/Left expand/collapse, Enter open, `/` focus
 * filter while ignoring IME composition), hover row actions, and context menu trigger.
 */
import { fileIcon, parentDir, type TreeEntry, type TreeModel } from './tree';

export type RowAction = 'open' | 'open-pinned' | 'copy-path' | 'copy-rel' | 'insert-composer';

export interface TreeViewCallbacks {
  loadFolder(dirPath: string): Promise<void>;
  onAction(action: RowAction, entry: TreeEntry): void;
  onContextMenu?(entry: TreeEntry, x: number, y: number): void;
  focusFilter(): void;
}

export interface TreeViewHandle {
  render(): void;
  destroy(): void;
}

/** Mounts an accessible, keyboard-navigable file tree inside `host`. */
export function mountTreeView(
  host: HTMLElement,
  model: TreeModel,
  callbacks: TreeViewCallbacks,
): TreeViewHandle {
  const clear = (el: Element) => {
    while (el.firstChild) el.removeChild(el.firstChild);
  };

  const render = () => {
    const rows = model.visibleRows();
    clear(host);
    if (rows.length === 0) {
      const empty = host.ownerDocument.createElement('p');
      empty.className = 'status-msg';
      empty.textContent = model.filter.trim() ? 'No matching files in loaded folders. Press Enter to search all files.' : 'Empty folder.';
      host.appendChild(empty);
      return;
    }

    if (!model.selectedPath || !rows.some((r) => r.entry.path === model.selectedPath)) {
      model.selectedPath = rows[0]!.entry.path;
    }

    const frag = host.ownerDocument.createDocumentFragment();
    for (const row of rows) {
      const isDir = row.entry.kind === 'dir';
      const el = host.ownerDocument.createElement('div');
      el.className = 'tree-row';
      el.setAttribute('role', 'treeitem');
      el.setAttribute('aria-selected', row.entry.path === model.selectedPath ? 'true' : 'false');
      if (isDir) {
        el.setAttribute('aria-expanded', row.expanded ? 'true' : 'false');
      }
      el.dataset.path = row.entry.path;
      el.dataset.kind = row.entry.kind;
      el.style.paddingLeft = `${8 + row.depth * 14}px`;

      const chevron = host.ownerDocument.createElement('span');
      chevron.className = 'tree-chevron';
      chevron.textContent = isDir ? (row.loading ? '…' : row.expanded ? '▾' : '▸') : '';

      const iconMeta = fileIcon(row.entry.name, row.entry.kind, row.expanded);
      const icon = host.ownerDocument.createElement('span');
      icon.className = `file-icon icon-${iconMeta.category}`;
      icon.textContent = iconMeta.label;
      icon.setAttribute('aria-hidden', 'true');

      const name = host.ownerDocument.createElement('span');
      name.className = 'tree-name';
      name.textContent = row.entry.name;
      name.title = row.entry.path;

      const actions = host.ownerDocument.createElement('span');
      actions.className = 'row-actions';

      const insertBtn = host.ownerDocument.createElement('button');
      insertBtn.type = 'button';
      insertBtn.className = 'row-action-btn';
      insertBtn.textContent = '@';
      insertBtn.title = `Insert @${row.entry.path} in composer`;
      insertBtn.setAttribute('aria-label', `Insert @${row.entry.path} in composer`);
      insertBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        callbacks.onAction('insert-composer', row.entry);
      });

      const copyBtn = host.ownerDocument.createElement('button');
      copyBtn.type = 'button';
      copyBtn.className = 'row-action-btn';
      copyBtn.textContent = 'cp';
      copyBtn.title = 'Copy relative path';
      copyBtn.setAttribute('aria-label', `Copy relative path ${row.entry.path}`);
      copyBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        callbacks.onAction('copy-rel', row.entry);
      });

      actions.append(insertBtn, copyBtn);
      el.append(chevron, icon, name, actions);

      el.addEventListener('click', () => {
        model.selectedPath = row.entry.path;
        if (isDir) {
          const needsLoad = model.toggle(row.entry.path);
          if (needsLoad) {
            model.markLoading(row.entry.path);
            render();
            void callbacks.loadFolder(row.entry.path).then(() => render());
            return;
          }
          render();
        } else {
          render();
          callbacks.onAction('open', row.entry);
        }
      });

      if (!isDir) {
        el.addEventListener('dblclick', (e) => {
          e.preventDefault();
          model.selectedPath = row.entry.path;
          render();
          callbacks.onAction('open-pinned', row.entry);
        });
      }

      el.addEventListener('contextmenu', (e) => {
        e.preventDefault();
        model.selectedPath = row.entry.path;
        render();
        callbacks.onContextMenu?.(row.entry, e.clientX, e.clientY);
      });

      frag.appendChild(el);
    }
    host.appendChild(frag);
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === '/' && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.preventDefault();
      callbacks.focusFilter();
      return;
    }

    const rows = model.visibleRows();
    if (rows.length === 0) return;

    const currentIdx = Math.max(
      0,
      rows.findIndex((r) => r.entry.path === model.selectedPath),
    );
    const current = rows[currentIdx]!;

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      const next = rows[Math.min(rows.length - 1, currentIdx + 1)]!;
      model.selectedPath = next.entry.path;
      render();
      return;
    }

    if (e.key === 'ArrowUp') {
      e.preventDefault();
      const prev = rows[Math.max(0, currentIdx - 1)]!;
      model.selectedPath = prev.entry.path;
      render();
      return;
    }

    if (e.key === 'ArrowRight') {
      e.preventDefault();
      if (current.entry.kind === 'dir') {
        if (!current.expanded) {
          const needsLoad = model.expand(current.entry.path);
          if (needsLoad) {
            model.markLoading(current.entry.path);
            render();
            void callbacks.loadFolder(current.entry.path).then(() => render());
          } else {
            render();
          }
        } else {
          const next = rows[currentIdx + 1];
          if (next && next.depth > current.depth) {
            model.selectedPath = next.entry.path;
            render();
          }
        }
      }
      return;
    }

    if (e.key === 'ArrowLeft') {
      e.preventDefault();
      if (current.entry.kind === 'dir' && current.expanded) {
        model.collapse(current.entry.path);
        render();
      } else {
        const parent = parentDir(current.entry.path);
        if (parent) {
          model.selectedPath = parent;
          render();
        }
      }
      return;
    }

    if (e.key === 'Enter') {
      e.preventDefault();
      if (current.entry.kind === 'dir') {
        const needsLoad = model.toggle(current.entry.path);
        if (needsLoad) {
          model.markLoading(current.entry.path);
          render();
          void callbacks.loadFolder(current.entry.path).then(() => render());
        } else {
          render();
        }
      } else {
        callbacks.onAction('open', current.entry);
      }
    }
  };

  host.addEventListener('keydown', onKeyDown);

  return {
    render,
    destroy() {
      host.removeEventListener('keydown', onKeyDown);
    },
  };
}
