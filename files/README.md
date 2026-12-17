# `kumikit.files`

Read-only core plugin (`permissions.files = "read-workspace"`) providing workspace and
worktree browsing, reading, fuzzy path search, full-text search and change notifications.

## Methods (all workspace-scoped, accepting optional `thread`)

- `kumikit.files/list { path?, showIgnored?, showHidden? }` → `{ entries, truncated }`
- `kumikit.files/read { path, max? }` → `{ text? | base64?, mime?, size, truncated, binary }`
- `kumikit.files/find { query?, limit? }` → `{ paths, truncated }`
- `kumikit.files/search { query, regex?, caseSensitive?, wholeWord?, include?, exclude?, showIgnored?, showHidden?, limit? }` → `{ files, truncated, timedOut }`

## Topics

- `plugin:kumikit.files/changes/<workspace>`: forwarded from a lazily opened recursive
  checkout watcher (dropped after 10 minutes without a call for that checkout). Each batch is
  a `bus.message` of kind `files.changed` with `{ events: [{ path, kind }] }`; nothing is
  retained.
