//! End-to-end test for `kumikit.terminal` and `kumikit.ui-terminal` (issue #62):
//! - Packs `kumikit.ui-terminal` (verifying the UI manifest & assets) and installs `kumikit.terminal`.
//! - Configures `kumikit.terminal` to run `sh -c` with a promptless loop (no shell startup timing).
//! - Opens a PTY in the main workspace and another in a linked worktree thread.
//! - Writes `echo hi\n` and `pwd\n`, reads output from `pty:<id>`, verifies cwd matches
//!   the workspace vs worktree root, reattaches from a new connection, and closes both
//!   sessions.

#![allow(clippy::unwrap_used, clippy::expect_used)]

use std::time::Instant;

use kumikit_workbench_e2e::{
    Bins, Core, DEADLINE, create_worktree_thread, decode_base64, init_git_workspace,
    install_dummy_agent, repo_root,
};
use serde_json::json;

fn install_terminal(core: &mut Core, bins: &Bins) {
    let src = repo_root().join("terminal");
    let stage = core.tmp.path().join("stage-terminal");
    std::fs::create_dir_all(&stage).unwrap();
    for file in ["plugin.toml", "README.md", "settings.schema.json"] {
        std::fs::copy(src.join(file), stage.join(file)).unwrap();
    }
    std::fs::copy(&bins.terminal_wasm, stage.join("plugin.wasm")).unwrap();
    core.install_dir(bins, "terminal", &stage);
}

fn read_until_contains(core: &mut Core, topic: &str, needle: &str) -> String {
    let deadline = Instant::now() + DEADLINE;
    let mut collected = String::new();
    while !collected.contains(needle) {
        let ev = core.event(topic, deadline);
        if ev["kind"] == "pty.output" {
            let b64 = ev["data"]["data"].as_str().unwrap();
            let bytes = decode_base64(b64);
            collected.push_str(&String::from_utf8_lossy(&bytes));
        } else if ev["kind"] == "pty.exited" {
            panic!("PTY exited before producing {needle:?}; output so far: {collected:?}");
        }
    }
    collected
}

#[test]
fn terminal_opens_workspace_and_worktree_shells_streams_output_and_closes() {
    let bins = Bins::locate();
    let mut core = Core::start(&bins);

    // Pack the UI panel package to verify manifest & built dist bundle.
    let ui_kkp = core.tmp.path().join("kumikit.ui-terminal.kkp");
    bins.pack(&repo_root().join("ui-terminal/package"), &ui_kkp);
    assert!(ui_kkp.is_file());

    install_dummy_agent(&mut core, &bins);
    install_terminal(&mut core, &bins);

    // Configure promptless `sh -c` loop so output is immediate and deterministic.
    core.call(
        "settings.set",
        json!({
            "plugin": "kumikit.terminal",
            "values": {
                "shell": "sh",
                "args": ["-c", "while IFS= read -r cmd; do eval \"$cmd\"; done"]
            }
        }),
    );

    let ws_id = init_git_workspace(&mut core);
    let (wt_thread, wt_path) = create_worktree_thread(&mut core, &ws_id, "term-wt");

    // 1. Open PTY in the main workspace.
    let ws_pty = core.call(
        "kumikit.terminal/open",
        json!({ "workspace": ws_id, "cols": 80, "rows": 24 }),
    );
    let ws_pty_id = ws_pty["id"].as_str().unwrap().to_owned();
    let ws_topic = format!("pty:{ws_pty_id}");
    core.call("events.subscribe", json!({ "topic": ws_topic, "after": 0 }));

    core.call(
        "pty.write",
        json!({ "id": ws_pty_id, "text": "echo hi\npwd\n" }),
    );
    let ws_root_canonical = std::fs::canonicalize(&core.workspace)
        .unwrap()
        .to_string_lossy()
        .into_owned();
    let ws_out = read_until_contains(&mut core, &ws_topic, &ws_root_canonical);
    assert!(ws_out.contains("hi"), "missing hi in {ws_out:?}");

    // 2. Open PTY for the worktree thread and verify its cwd is the worktree root.
    let wt_pty = core.call(
        "kumikit.terminal/open",
        json!({ "workspace": ws_id, "thread": wt_thread, "cols": 100, "rows": 30 }),
    );
    let wt_pty_id = wt_pty["id"].as_str().unwrap().to_owned();
    let wt_topic = format!("pty:{wt_pty_id}");
    core.call("events.subscribe", json!({ "topic": wt_topic, "after": 0 }));

    core.call(
        "pty.write",
        json!({ "id": wt_pty_id, "text": "echo hi-wt\npwd\n" }),
    );
    let wt_root_canonical = std::fs::canonicalize(&wt_path)
        .unwrap()
        .to_string_lossy()
        .into_owned();
    let wt_out = read_until_contains(&mut core, &wt_topic, &wt_root_canonical);
    assert!(wt_out.contains("hi-wt"), "missing hi-wt in {wt_out:?}");
    assert_ne!(ws_root_canonical, wt_root_canonical);

    // 3. Reattach after a reload, as the panel does: a new connection finds the running
    // session in `pty.list`, replays its output and can keep typing into the same shell.
    core.call(
        "pty.write",
        json!({ "id": ws_pty_id, "text": "kept=still-here\necho set-$kept\n" }),
    );
    read_until_contains(&mut core, &ws_topic, "set-still-here");
    core.reconnect();
    let listed = core.call(
        "pty.list",
        json!({ "workspace": ws_id, "plugin": "kumikit.terminal" }),
    );
    let session = listed["sessions"]
        .as_array()
        .unwrap()
        .iter()
        .find(|s| s["id"] == json!(ws_pty_id))
        .unwrap_or_else(|| panic!("{ws_pty_id} not listed: {listed}"))
        .clone();
    assert_eq!(session["running"], true);
    core.call("events.subscribe", json!({ "topic": ws_topic, "after": 0 }));
    read_until_contains(&mut core, &ws_topic, "set-still-here");
    core.call(
        "pty.write",
        json!({ "id": ws_pty_id, "text": "echo after-$kept\n" }),
    );
    read_until_contains(&mut core, &ws_topic, "after-still-here");

    // 4. Close both sessions and verify `pty.list` is empty.
    core.call("pty.close", json!({ "id": ws_pty_id }));
    core.call("pty.close", json!({ "id": wt_pty_id }));
    let remaining = core.call(
        "pty.list",
        json!({ "workspace": ws_id, "plugin": "kumikit.terminal" }),
    )["sessions"]
        .as_array()
        .unwrap()
        .len();
    assert_eq!(remaining, 0);
}
