# `kumikit.terminal`

Core plugin that opens kernel-owned PTY sessions (`kumikit:host@0.4.0/pty`) in the
active workspace or thread worktree.

## Methods

- `kumikit.terminal/open { cols?, rows?, thread? }` (workspace-scoped): opens a PTY
  session using the configured `shell` (default `"$SHELL"`) and `args` (default `[]`) in
  the acting checkout root, and returns `session-info`.

## Settings

- `shell`: `"$SHELL"` or one of `bash`, `zsh`, `fish`, `sh`, `pwsh`, `powershell`,
  `cmd.exe`.
- `args`: list of string arguments passed to the shell.
