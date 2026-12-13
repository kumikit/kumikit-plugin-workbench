# kumikit-plugin-workbench

First-party workbench plugins for [Kumikit](https://github.com/kumikit/kumikit):

- **`kumikit.terminal`** (`terminal/`): WASM core plugin (`kumikit:plugin/plugin@0.2.0`) that
  opens kernel-owned PTY sessions (`kumikit:host@0.4.0/pty`) in the active workspace or thread
  worktree.
- **`kumikit.ui-terminal`** (`ui-terminal/`): Level 2 sandboxed panel (`view` "Terminal",
  `statusbar.button`, `settings.page`) running `@xterm/xterm` with live `--kk-*` theme mapping,
  scrollback replay on reattach, key capture and per-client settings.
- **`kumikit.files`** (`files/`): Read-only WASM core plugin (`permissions.files =
  "read-workspace"`) offering workspace/worktree listing, file reading, fuzzy path finding,
  full-text search (`kumikit:host@0.5.0/search`), and a lazily opened, idle-dropped watcher
  forwarded to the `changes` topic.
- **`kumikit.ui-files`** (`ui-files/`): Level 2 sandboxed panel (`inspector.tab` "Files" and
  `view` "file" preview) with Tree and Search modes, keyboard navigation, composer `@path`
  insertion, syntax-highlighted code, sanitized Markdown and image previews.
- **`kumikit.ui-browser`** (`ui-browser/`): Level 3 inline UI plugin (`webview`, `ports`,
  `automate` grants) contributing the `browser` view (address bar, back/forward/reload, open
  externally, start page from `proxy.listeners` with on-demand Refresh, localhost routing via
  `ctx.ui.openPort`, element picking into the composer via `ctx.composer.insert`) and 8 client
  agent tools (`navigate`, `read`, `click`, `type`, `back`, `forward`, `reload`, `screenshot`),
  with a browser-client fallback when webviews are unavailable.

## Build and test

Core plugins (Rust, `wasm32-wasip2`):

```sh
cargo fmt --check
cargo clippy --workspace --all-targets -- -D warnings
cargo clippy --target wasm32-wasip2 -p kumikit-terminal -p kumikit-files -- -D warnings
cargo test -p kumikit-terminal -p kumikit-files
cargo build --target wasm32-wasip2 --release -p kumikit-terminal -p kumikit-files
KUMIKIT_DIR=../kumikit cargo test -p kumikit-workbench-e2e
```

`KUMIKIT_DIR` points to the extracted `kumikit-test-kit` of the pinned Kumikit release (set by
`setup-kumikit` in CI), or a built local `../kumikit` checkout.

UI plugins (TypeScript, Vite, Vitest):

```sh
for dir in ui-terminal ui-files ui-browser; do
  (
    cd "$dir"
    npm ci
    npm run check
    npm test
    KUMIKIT_UI_SDK=../../kumikit/web/sdk npm run build
  )
done
```

Package all plugins:

```sh
sh scripts/pack.sh dist
```
