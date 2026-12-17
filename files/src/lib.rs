//! `kumikit.files`: read-only core plugin (`permissions.files = "read-workspace"`) for
//! browsing, reading, searching and watching the active workspace or thread worktree
//! (ADR 0040, ADR 0050, ADR 0052, issue #64).

pub mod logic;

use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use kumikit_plugin::files::{self, EntryKind, ListOptions, Watcher};
use kumikit_plugin::log::{self, Level};
use kumikit_plugin::search::{self, TextOptions};
use kumikit_plugin::{CallContext, Error, ErrorCode, Plugin, export_plugin};
use serde_json::{Value, json};

use crate::logic::{
    DEFAULT_READ_MAX, DirEntry, HARD_READ_MAX, MAX_FIND_LIMIT, MAX_IMAGE_BYTES, SearchMatch,
    WATCH_IDLE_TTL, WatchRegistry,
};

struct Files;

/// Bus topic carrying `files.changed` batches. Workspace-scoped in the manifest, so the host
/// publishes each batch under the watched workspace.
const CHANGES_TOPIC: &str = "plugin:kumikit.files/changes";

static START: OnceLock<Instant> = OnceLock::new();
static WATCHERS: Mutex<Option<WatchRegistry<Watcher>>> = Mutex::new(None);

fn now_elapsed() -> Duration {
    START.get_or_init(Instant::now).elapsed()
}

fn with_watchers<T>(f: impl FnOnce(&mut WatchRegistry<Watcher>) -> T) -> T {
    let mut guard = WATCHERS.lock().unwrap_or_else(|p| p.into_inner());
    f(guard.get_or_insert_with(|| WatchRegistry::new(WATCH_IDLE_TTL)))
}

fn invalid(msg: impl Into<String>) -> Error {
    Error::new(ErrorCode::InvalidArgument, msg)
}

fn entry_kind(k: EntryKind) -> &'static str {
    match k {
        EntryKind::File => "file",
        EntryKind::Dir => "dir",
        EntryKind::Symlink => "symlink",
        EntryKind::Other => "other",
    }
}

fn checkout_key(ctx: &CallContext) -> Option<&str> {
    ctx.workspace.as_ref().map(|w| w.root.as_str())
}

fn ensure_checkout_watch(ctx: &CallContext) {
    let Some(root) = checkout_key(ctx) else {
        return;
    };
    let now = now_elapsed();
    let opened = with_watchers(|reg| {
        reg.ensure(root, now, || {
            let watcher = files::watch("", true)?;
            watcher.forward(CHANGES_TOPIC)?;
            Ok::<Watcher, Error>(watcher)
        })
    });
    // Listing still works without a watch, so only leave a trace of why it will not refresh.
    if let Err(e) = opened {
        log::log(
            Level::Warn,
            &format!("cannot watch for file changes: {}", e.message),
        );
    }
}

fn touch_checkout_watch(ctx: &CallContext) {
    let now = now_elapsed();
    with_watchers(|reg| {
        if let Some(root) = checkout_key(ctx) {
            reg.touch(root, now);
        } else {
            reg.sweep(now);
        }
    });
}

fn handle_list(params: &str, ctx: &CallContext) -> Result<Value, Error> {
    let p = logic::parse_list_params(params).map_err(invalid)?;
    let raw = files::list(
        &p.path,
        ListOptions {
            respect_gitignore: !p.show_ignored,
            include_hidden: p.show_hidden,
        },
    )?;
    ensure_checkout_watch(ctx);

    let entries: Vec<DirEntry> = raw
        .into_iter()
        .map(|e| DirEntry {
            name: e.name,
            path: e.path,
            kind: entry_kind(e.kind),
            size: e.size,
        })
        .collect();
    let (sorted, truncated) = logic::sort_and_cap_entries(entries);
    let out: Vec<Value> = sorted
        .into_iter()
        .map(|e| {
            json!({
                "name": e.name,
                "path": e.path,
                "kind": e.kind,
                "size": e.size,
            })
        })
        .collect();
    Ok(json!({ "entries": out, "truncated": truncated }))
}

fn handle_read(params: &str, ctx: &CallContext) -> Result<Value, Error> {
    let p = logic::parse_read_params(params).map_err(invalid)?;
    touch_checkout_watch(ctx);

    if logic::image_mime(&p.path).is_some() {
        let meta = files::stat(&p.path)?;
        if meta.size > MAX_IMAGE_BYTES {
            return Ok(logic::ReadOutput::Binary { size: meta.size }.to_json());
        }
        let max = p.max.unwrap_or(HARD_READ_MAX).min(HARD_READ_MAX);
        let res = files::read(&p.path, 0, max)?;
        return Ok(logic::classify_read(&p.path, &res.bytes, res.total_size, res.eof).to_json());
    }

    let max = p.max.unwrap_or(DEFAULT_READ_MAX);
    let res = files::read(&p.path, 0, max)?;
    Ok(logic::classify_read(&p.path, &res.bytes, res.total_size, res.eof).to_json())
}

fn handle_find(params: &str, ctx: &CallContext) -> Result<Value, Error> {
    let p = logic::parse_find_params(params).map_err(invalid)?;
    touch_checkout_watch(ctx);

    let probe = p.limit.saturating_add(1).min(MAX_FIND_LIMIT);
    let mut paths = search::names(&p.query, probe)?;
    let truncated = if paths.len() > p.limit as usize {
        paths.truncate(p.limit as usize);
        true
    } else {
        p.limit == MAX_FIND_LIMIT && paths.len() >= MAX_FIND_LIMIT as usize
    };
    Ok(json!({ "paths": paths, "truncated": truncated }))
}

fn handle_search(params: &str, ctx: &CallContext) -> Result<Value, Error> {
    let p = logic::parse_search_params(params).map_err(invalid)?;
    touch_checkout_watch(ctx);

    let res = search::text(
        "",
        &TextOptions {
            query: p.query,
            regex: p.regex,
            case_sensitive: p.case_sensitive,
            whole_word: p.whole_word,
            include: p.include,
            exclude: p.exclude,
            respect_gitignore: !p.show_ignored,
            include_hidden: p.show_hidden,
            max_matches: p.limit,
        },
    )?;

    let matches: Vec<SearchMatch> = res
        .matches
        .into_iter()
        .map(|m| SearchMatch {
            path: m.path,
            line: m.line,
            column: m.column,
            text: m.text,
        })
        .collect();
    let files = logic::group_search_matches(matches);
    Ok(json!({
        "files": files,
        "truncated": res.truncated,
        "timedOut": res.timed_out,
    }))
}

impl Plugin for Files {
    fn activate() -> Result<(), Error> {
        Ok(())
    }

    fn deactivate() {
        with_watchers(WatchRegistry::clear);
    }

    fn handle(method: String, params: String, ctx: CallContext) -> Result<String, Error> {
        let out = match method.as_str() {
            "list" => handle_list(&params, &ctx)?,
            "read" => handle_read(&params, &ctx)?,
            "find" => handle_find(&params, &ctx)?,
            "search" => handle_search(&params, &ctx)?,
            other => {
                return Err(Error::new(
                    ErrorCode::NotFound,
                    format!("unknown method {other}"),
                ));
            }
        };
        Ok(out.to_string())
    }
}

export_plugin!(Files);
