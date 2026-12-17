//! `kumikit.terminal`: core plugin opening kernel-owned interactive PTY sessions
//! (`kumikit:host/pty@0.6.0`; ADR 0041, ADR 0052, issue #62).
//!
//! Built solely with the public `kumikit-plugin` SDK (`kumikit:plugin/plugin@0.6.0`).
//! Checkout context (#106) resolves an optional `thread` param to the thread's worktree
//! before invoking `handle`, so `ctx.workspace.root` and `pty::open`'s default `cwd` both
//! point at the acting checkout.

pub mod config;

use kumikit_plugin::{CallContext, Error, ErrorCode, Plugin, export_plugin, pty, settings};
use serde_json::json;

struct Terminal;

fn invalid(msg: impl Into<String>) -> Error {
    Error::new(ErrorCode::InvalidArgument, msg)
}

impl Plugin for Terminal {
    fn activate() -> Result<(), Error> {
        Ok(())
    }

    fn deactivate() {}

    fn handle(method: String, params: String, ctx: CallContext) -> Result<String, Error> {
        match method.as_str() {
            "open" => {
                let raw_settings = settings::get()?;
                let cfg = config::parse_settings(&raw_settings).map_err(invalid)?;
                let open_params = config::parse_open_params(&params).map_err(invalid)?;
                let root = ctx.workspace.as_ref().map(|w| w.root.as_str());
                let spec = config::build_open_spec(&cfg, open_params, root);
                let info = pty::open(&pty::OpenRequest {
                    program: spec.program,
                    args: spec.args,
                    cwd: None,
                    cols: spec.cols,
                    rows: spec.rows,
                    title: Some(spec.title),
                    env: Vec::new(),
                })?;
                Ok(json!({
                    "id": info.id,
                    "workspace": info.workspace,
                    "program": info.program,
                    "title": info.title,
                    "cols": info.cols,
                    "rows": info.rows,
                })
                .to_string())
            }
            other => Err(Error::new(
                ErrorCode::NotFound,
                format!("unknown method {other}"),
            )),
        }
    }
}

export_plugin!(Terminal);
