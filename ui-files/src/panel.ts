/**
 * Entry point for the `kumikit.ui-files` sandboxed panel (issue #64).
 * Serves both the `files` inspector/sidebar explorer and the `file` preview view tab.
 */
import { connectPanel, PanelError, type PanelContext } from '@kumikit/ui-sdk/panel';

import { extractChangedPaths } from './changes';
import { formatBytes, highlightCode, isMarkdownPath } from './highlight';
import { markdownToSafeHtml } from './markdown';
import { parseGlobs, splitHighlightSegments, summarizeSearch, type SearchFileGroup } from './search';
import { baseName, joinCheckoutPath, TreeModel, type TreeEntry } from './tree';
import { mountTreeView, type RowAction } from './tree-view';

const CHANGE_DEBOUNCE_MS = 250;

const $ = (id: string) => document.getElementById(id)!;

function clear(el: Element): void {
  while (el.firstChild) el.removeChild(el.firstChild);
}

function errorMessage(err: unknown): string {
  return err instanceof PanelError ? err.message : err instanceof Error ? err.message : String(err);
}

async function copyText(ctx: PanelContext, text: string, label: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    void ctx.notify(`Copied ${label}`, 'info');
  } catch {
    void ctx.notify(`Could not access clipboard`, 'warning');
  }
}

async function insertAtPath(ctx: PanelContext, relPath: string): Promise<void> {
  if (!ctx.composer) {
    void ctx.notify('No thread composer is available here.', 'warning');
    return;
  }
  const ok = await ctx.composer.insert(`@${relPath} `);
  if (!ok) {
    void ctx.notify('Open a thread tab to insert into its composer.', 'info');
  }
}

async function fetchWorkspaceRoot(ctx: PanelContext): Promise<string | undefined> {
  try {
    const res = (await ctx.connection.call('workspace.list', {})) as {
      workspaces?: { id: string; root?: string }[];
    };
    const ws = res.workspaces?.find((w) => w.id === ctx.address?.workspace) ?? res.workspaces?.[0];
    return ws?.root;
  } catch {
    return undefined;
  }
}

async function runExplorer(ctx: PanelContext): Promise<void> {
  $('explorer-view').hidden = false;

  const modeTreeBtn = $('mode-tree') as HTMLButtonElement;
  const modeSearchBtn = $('mode-search') as HTMLButtonElement;
  const showIgnoredBtn = $('show-ignored') as HTMLButtonElement;
  const refreshBtn = $('refresh-tree') as HTMLButtonElement;
  const treePane = $('tree-pane');
  const searchPane = $('search-pane');
  const filterInput = $('tree-filter') as HTMLInputElement;
  const treeStatus = $('tree-status');
  const findResultsEl = $('find-results');
  const treeHost = $('tree-host');

  const searchForm = $('search-form') as HTMLFormElement;
  const searchQueryEl = $('search-query') as HTMLInputElement;
  const optRegex = $('opt-regex') as HTMLInputElement;
  const optCase = $('opt-case') as HTMLInputElement;
  const optWord = $('opt-word') as HTMLInputElement;
  const optInclude = $('opt-include') as HTMLInputElement;
  const optExclude = $('opt-exclude') as HTMLInputElement;
  const searchStatus = $('search-status');
  const searchResultsEl = $('search-results');
  const contextMenu = $('context-menu');

  const workspaceRoot = await fetchWorkspaceRoot(ctx);
  const model = new TreeModel();
  let menuEntry: TreeEntry | null = null;

  const setTreeStatus = (text: string | null, error = false) => {
    treeStatus.textContent = text ?? '';
    treeStatus.className = error ? 'status-msg status-error' : 'status-msg';
    treeStatus.hidden = !text;
  };

  const setSearchStatus = (text: string | null, error = false) => {
    searchStatus.textContent = text ?? '';
    searchStatus.className = error ? 'status-msg status-error' : 'status-msg';
    searchStatus.hidden = !text;
  };

  const hideMenu = () => {
    contextMenu.hidden = true;
    menuEntry = null;
  };

  const openFilePreview = (path: string, line?: number, pinned = false) => {
    const args: Record<string, unknown> = { path };
    if (typeof line === 'number' && line > 0) args.line = line;
    if (ctx.address?.thread) args.thread = ctx.address.thread;
    void ctx.ui.openView('file', args, pinned ? { reuse: true } : { reuse: true, preview: true });
  };

  const runRowAction = (action: RowAction, entry: TreeEntry) => {
    hideMenu();
    if (action === 'open') {
      if (entry.kind !== 'dir') openFilePreview(entry.path, undefined, false);
    } else if (action === 'open-pinned') {
      if (entry.kind !== 'dir') openFilePreview(entry.path, undefined, true);
    } else if (action === 'copy-path') {
      void copyText(ctx, joinCheckoutPath(workspaceRoot, entry.path), 'path');
    } else if (action === 'copy-rel') {
      void copyText(ctx, entry.path, 'relative path');
    } else if (action === 'insert-composer') {
      void insertAtPath(ctx, entry.path);
    }
  };

  const loadFolder = async (dirPath: string): Promise<void> => {
    try {
      const res = (await ctx.connection.call('kumikit.files/list', {
        path: dirPath,
        showIgnored: model.showIgnored,
        showHidden: model.showIgnored,
      })) as { entries?: TreeEntry[]; truncated?: boolean };
      model.setEntries(dirPath, res.entries ?? []);
      setTreeStatus(res.truncated ? 'Showing first 2,000 entries in this folder.' : null);
    } catch (err) {
      model.loading.delete(dirPath);
      setTreeStatus(errorMessage(err), true);
    }
  };

  const treeView = mountTreeView(treeHost, model, {
    loadFolder,
    onAction: runRowAction,
    onContextMenu(entry, x, y) {
      menuEntry = entry;
      const openBtn = contextMenu.querySelector('[data-action="open"]') as HTMLButtonElement | null;
      if (openBtn) openBtn.hidden = entry.kind === 'dir';
      contextMenu.hidden = false;
      const maxX = Math.max(4, window.innerWidth - contextMenu.offsetWidth - 4);
      const maxY = Math.max(4, window.innerHeight - contextMenu.offsetHeight - 4);
      contextMenu.style.left = `${Math.min(x, maxX)}px`;
      contextMenu.style.top = `${Math.min(y, maxY)}px`;
    },
    focusFilter() {
      filterInput.focus();
      filterInput.select();
    },
  });

  contextMenu.addEventListener('click', (e) => {
    const target = (e.target as HTMLElement | null)?.closest('[data-action]') as HTMLElement | null;
    if (!target || !menuEntry) return;
    runRowAction(target.dataset.action as RowAction, menuEntry);
  });
  window.addEventListener('click', (e) => {
    if (!contextMenu.hidden && !contextMenu.contains(e.target as Node)) hideMenu();
  });
  window.addEventListener('keydown', (e) => {
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === 'Escape' && !contextMenu.hidden) hideMenu();
  });

  const setMode = (mode: 'tree' | 'search') => {
    const isTree = mode === 'tree';
    modeTreeBtn.setAttribute('aria-selected', isTree ? 'true' : 'false');
    modeSearchBtn.setAttribute('aria-selected', isTree ? 'false' : 'true');
    treePane.hidden = !isTree;
    searchPane.hidden = isTree;
    if (!isTree) searchQueryEl.focus();
  };

  modeTreeBtn.addEventListener('click', () => setMode('tree'));
  modeSearchBtn.addEventListener('click', () => setMode('search'));

  const exitFindMode = () => {
    findResultsEl.hidden = true;
    clear(findResultsEl);
    treeHost.hidden = false;
  };

  const runFind = async (query: string) => {
    setTreeStatus('Finding files…');
    try {
      const res = (await ctx.connection.call('kumikit.files/find', { query, limit: 200 })) as {
        paths?: string[];
        truncated?: boolean;
      };
      const paths = res.paths ?? [];
      clear(findResultsEl);
      findResultsEl.hidden = false;
      treeHost.hidden = true;
      if (paths.length === 0) {
        setTreeStatus('No matching files.');
        return;
      }
      setTreeStatus(res.truncated ? `Showing first ${paths.length} files (more truncated).` : `${paths.length} files`);
      for (const path of paths) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'find-item';
        btn.textContent = path;
        btn.addEventListener('click', () => openFilePreview(path, undefined, false));
        btn.addEventListener('dblclick', (e) => {
          e.preventDefault();
          openFilePreview(path, undefined, true);
        });
        findResultsEl.appendChild(btn);
      }
    } catch (err) {
      setTreeStatus(errorMessage(err), true);
    }
  };

  filterInput.addEventListener('input', () => {
    model.filter = filterInput.value;
    exitFindMode();
    setTreeStatus(null);
    treeView.render();
  });

  filterInput.addEventListener('keydown', (e) => {
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === 'Enter') {
      e.preventDefault();
      const q = filterInput.value.trim();
      if (q) void runFind(q);
    } else if (e.key === 'Escape') {
      filterInput.value = '';
      model.filter = '';
      exitFindMode();
      setTreeStatus(null);
      treeView.render();
      treeHost.focus();
    }
  });

  const reloadAllExpanded = async () => {
    const dirs = Array.from(model.expanded).sort();
    await Promise.all(dirs.map((d) => loadFolder(d)));
    treeView.render();
  };

  showIgnoredBtn.addEventListener('click', () => {
    model.showIgnored = !model.showIgnored;
    showIgnoredBtn.setAttribute('aria-pressed', model.showIgnored ? 'true' : 'false');
    showIgnoredBtn.title = model.showIgnored ? 'Hide gitignored files' : 'Show gitignored files';
    model.clearLoaded();
    void reloadAllExpanded();
  });

  refreshBtn.addEventListener('click', () => void reloadAllExpanded());

  // Debounced refresh on `plugin:kumikit.files/changes/<workspace>`.
  let changeTimer: ReturnType<typeof setTimeout> | null = null;
  const pendingPaths = new Set<string>();
  if (ctx.address?.workspace) {
    void ctx.connection.subscribe(`plugin:kumikit.files/changes/${ctx.address.workspace}`, 0, (event) => {
      const paths = extractChangedPaths(event);
      if (paths.length === 0) return;
      for (const p of paths) pendingPaths.add(p);
      if (changeTimer !== null) clearTimeout(changeTimer);
      changeTimer = setTimeout(() => {
        changeTimer = null;
        const batch = Array.from(pendingPaths);
        pendingPaths.clear();
        const folders = model.foldersToRefresh(batch);
        if (folders.length > 0) {
          void Promise.all(folders.map((d) => loadFolder(d))).then(() => treeView.render());
        }
      }, CHANGE_DEBOUNCE_MS);
    });
  }

  // ---- Search mode ----
  const runSearch = async () => {
    const query = searchQueryEl.value;
    if (!query) {
      clear(searchResultsEl);
      setSearchStatus(null);
      return;
    }
    setSearchStatus('Searching…');
    try {
      const res = (await ctx.connection.call('kumikit.files/search', {
        query,
        regex: optRegex.checked,
        caseSensitive: optCase.checked,
        wholeWord: optWord.checked,
        include: parseGlobs(optInclude.value),
        exclude: parseGlobs(optExclude.value),
        showIgnored: model.showIgnored,
        showHidden: model.showIgnored,
        limit: 500,
      })) as { files?: SearchFileGroup[]; truncated?: boolean; timedOut?: boolean };
      const groups = res.files ?? [];
      setSearchStatus(summarizeSearch(groups, Boolean(res.truncated), Boolean(res.timedOut)));
      clear(searchResultsEl);

      const hlOpts = { regex: optRegex.checked, caseSensitive: optCase.checked, wholeWord: optWord.checked };
      for (const group of groups) {
        const section = document.createElement('div');
        section.className = 'search-group';

        const head = document.createElement('div');
        head.className = 'search-group-head';
        const pathSpan = document.createElement('span');
        pathSpan.textContent = group.path;
        const countSpan = document.createElement('span');
        countSpan.textContent = String(group.matches.length);
        head.append(pathSpan, countSpan);
        section.appendChild(head);

        for (const m of group.matches) {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'result-line';
          btn.addEventListener('click', () => openFilePreview(group.path, m.line, false));
          btn.addEventListener('dblclick', (e) => {
            e.preventDefault();
            openFilePreview(group.path, m.line, true);
          });

          const lnum = document.createElement('span');
          lnum.className = 'result-lnum';
          lnum.textContent = String(m.line);

          const textSpan = document.createElement('span');
          textSpan.className = 'result-text';
          for (const seg of splitHighlightSegments(m.text, query, hlOpts)) {
            if (seg.hit) {
              const mark = document.createElement('mark');
              mark.className = 'match-hl';
              mark.textContent = seg.text;
              textSpan.appendChild(mark);
            } else {
              textSpan.appendChild(document.createTextNode(seg.text));
            }
          }

          btn.append(lnum, textSpan);
          section.appendChild(btn);
        }

        searchResultsEl.appendChild(section);
      }
    } catch (err) {
      clear(searchResultsEl);
      setSearchStatus(errorMessage(err), true);
    }
  };

  searchForm.addEventListener('submit', (e) => {
    e.preventDefault();
    void runSearch();
  });

  searchQueryEl.addEventListener('keydown', (e) => {
    if (e.isComposing || e.keyCode === 229) return;
    if (e.key === 'Escape') {
      searchQueryEl.value = '';
      clear(searchResultsEl);
      setSearchStatus(null);
    }
  });

  setTreeStatus('Loading files…');
  await loadFolder('');
  treeView.render();
}

async function runPreview(ctx: PanelContext): Promise<void> {
  $('preview-view').hidden = false;

  const pathEl = $('preview-path');
  const toggleMdBtn = $('preview-toggle-md') as HTMLButtonElement;
  const copyRelBtn = $('preview-copy-rel') as HTMLButtonElement;
  const insertBtn = $('preview-insert') as HTMLButtonElement;
  const noticeEl = $('preview-notice');
  const bodyEl = $('preview-body');

  let filePath = '';
  let targetLine: number | undefined;
  let showMarkdownSource = false;
  let lastText: string | null = null;
  let loadSeq = 0;

  copyRelBtn.addEventListener('click', () => {
    if (filePath) void copyText(ctx, filePath, 'relative path');
  });
  insertBtn.addEventListener('click', () => {
    if (filePath) void insertAtPath(ctx, filePath);
  });

  const setNotice = (msg: string | null) => {
    noticeEl.textContent = msg ?? '';
    noticeEl.hidden = !msg;
  };

  const renderCode = async (text: string, expectedPath: string, expectedLine: number | undefined, seq: number) => {
    const highlighted = await highlightCode(text, expectedPath);
    if (seq !== loadSeq) return;
    clear(bodyEl);
    const lines = (highlighted ?? text).split('\n');
    const isHtml = highlighted !== null;

    const table = document.createElement('table');
    table.className = 'code-table';
    const tbody = document.createElement('tbody');

    let targetRow: HTMLTableRowElement | null = null;
    for (let i = 0; i < lines.length; i++) {
      const lineNo = i + 1;
      const tr = document.createElement('tr');
      tr.className = lineNo === expectedLine ? 'code-row target-line' : 'code-row';
      if (lineNo === expectedLine) targetRow = tr;

      const gutter = document.createElement('td');
      gutter.className = 'code-gutter';
      gutter.textContent = String(lineNo);

      const cell = document.createElement('td');
      cell.className = 'code-cell';
      if (isHtml) {
        cell.innerHTML = lines[i]!;
      } else {
        cell.textContent = lines[i]!;
      }

      tr.append(gutter, cell);
      tbody.appendChild(tr);
    }

    table.appendChild(tbody);
    bodyEl.appendChild(table);

    if (targetRow) {
      const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      targetRow.scrollIntoView({ block: 'center', behavior: reduced ? 'auto' : 'smooth' });
    }
  };

  const renderMarkdown = (text: string) => {
    clear(bodyEl);
    const div = document.createElement('article');
    div.className = 'markdown-preview';
    div.innerHTML = markdownToSafeHtml(text);
    div.addEventListener('click', (e) => {
      const link = (e.target as HTMLElement | null)?.closest('a[data-kk-link]') as HTMLAnchorElement | null;
      if (!link) return;
      e.preventDefault();
      const href = link.getAttribute('href') ?? '';
      if (href.startsWith('https://')) {
        void ctx.ui.openExternal(href);
      } else if (href) {
        void copyText(ctx, href, 'link');
      }
    });
    bodyEl.appendChild(div);
  };

  const renderText = async (text: string, seq: number) => {
    lastText = text;
    if (isMarkdownPath(filePath)) {
      toggleMdBtn.hidden = false;
      toggleMdBtn.textContent = showMarkdownSource ? 'Preview' : 'Source';
      if (showMarkdownSource) {
        await renderCode(text, filePath, targetLine, seq);
      } else {
        renderMarkdown(text);
      }
    } else {
      toggleMdBtn.hidden = true;
      await renderCode(text, filePath, targetLine, seq);
    }
  };

  toggleMdBtn.addEventListener('click', () => {
    showMarkdownSource = !showMarkdownSource;
    if (lastText !== null) void renderText(lastText, loadSeq);
  });

  const loadFile = async () => {
    const seq = ++loadSeq;
    const currentPath = filePath;
    setNotice(null);
    if (!currentPath) {
      pathEl.textContent = 'No file selected';
      toggleMdBtn.hidden = true;
      clear(bodyEl);
      const p = document.createElement('p');
      p.className = 'binary-note';
      p.textContent = 'Open a file from the Files explorer to preview it.';
      bodyEl.appendChild(p);
      return;
    }
    pathEl.textContent = currentPath;
    if (ctx.view) void ctx.view.setTitle(baseName(currentPath));
    setNotice('Loading…');
    try {
      const res = (await ctx.connection.call('kumikit.files/read', { path: currentPath })) as {
        text?: string;
        base64?: string;
        mime?: string;
        size: number;
        truncated: boolean;
        binary: boolean;
      };
      if (seq !== loadSeq) return;
      setNotice(null);

      if (typeof res.text === 'string' && !res.binary) {
        if (res.truncated) {
          setNotice(`Showing first 1.0 MB of ${formatBytes(res.size)}.`);
        }
        await renderText(res.text, seq);
      } else if (typeof res.base64 === 'string' && typeof res.mime === 'string') {
        toggleMdBtn.hidden = true;
        clear(bodyEl);
        const wrap = document.createElement('div');
        wrap.className = 'image-preview';
        const img = document.createElement('img');
        img.src = `data:${res.mime};base64,${res.base64}`;
        img.alt = baseName(currentPath);
        const cap = document.createElement('p');
        cap.className = 'status-msg';
        cap.textContent = `${res.mime}, ${formatBytes(res.size)}`;
        wrap.append(img, cap);
        bodyEl.appendChild(wrap);
      } else {
        toggleMdBtn.hidden = true;
        clear(bodyEl);
        const p = document.createElement('p');
        p.className = 'binary-note';
        p.textContent = `Binary file, ${formatBytes(res.size)}`;
        bodyEl.appendChild(p);
      }
    } catch (err) {
      if (seq !== loadSeq) return;
      setNotice(null);
      clear(bodyEl);
      const p = document.createElement('p');
      p.className = 'binary-note';
      p.textContent = errorMessage(err);
      bodyEl.appendChild(p);
    }
  };

  const applyArgs = (raw: unknown) => {
    const args = (raw ?? {}) as { path?: unknown; line?: unknown };
    filePath = typeof args.path === 'string' ? args.path : '';
    targetLine = typeof args.line === 'number' && args.line > 0 ? Math.floor(args.line) : undefined;
    showMarkdownSource = targetLine !== undefined;
    lastText = null;
    void loadFile();
  };

  if (ctx.view && typeof ctx.view.onArgsChange === 'function') {
    ctx.view.onArgsChange((nextArgs) => applyArgs(nextArgs));
  }

  if (ctx.address?.workspace) {
    void ctx.connection.subscribe(`plugin:kumikit.files/changes/${ctx.address.workspace}`, 0, (event) => {
      const paths = extractChangedPaths(event);
      if (filePath && paths.some((p) => p === filePath)) {
        void loadFile();
      }
    });
  }

  applyArgs(ctx.view?.args);
}

const ctx = await connectPanel();
if (ctx.contribution === 'file' || ctx.slot === 'view') {
  await runPreview(ctx);
} else {
  await runExplorer(ctx);
}
