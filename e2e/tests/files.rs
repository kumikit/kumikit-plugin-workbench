//! End-to-end test for `kumikit.files` and `kumikit.ui-files` (issue #64):
//! - Packs `kumikit.ui-files` and installs `kumikit.files` (read-workspace only).
//! - Exercises `list`, `read` (text, PNG base64, binary), `find`, and `search` against a
//!   fixture workspace and a linked worktree thread.
//! - Subscribes to `plugin:kumikit.files/changes/<workspace>`, writes a file in the
//!   workspace and one in the worktree, and asserts a `files.changed` message for each.

#![allow(clippy::unwrap_used, clippy::expect_used)]

use std::time::Instant;

use kumikit_workbench_e2e::{
    Bins, Core, DEADLINE, create_worktree_thread, decode_base64, git_cmd, init_git_workspace,
    install_dummy_agent, repo_root,
};
use serde_json::json;

fn install_files(core: &mut Core, bins: &Bins) {
    let src = repo_root().join("files");
    let stage = core.tmp.path().join("stage-files");
    std::fs::create_dir_all(&stage).unwrap();
    for file in ["plugin.toml", "README.md"] {
        std::fs::copy(src.join(file), stage.join(file)).unwrap();
    }
    std::fs::copy(&bins.files_wasm, stage.join("plugin.wasm")).unwrap();
    core.install_dir(bins, "files", &stage);
}

#[test]
fn files_lists_reads_finds_searches_workspace_and_worktree_and_emits_changes() {
    let bins = Bins::locate();
    let mut core = Core::start(&bins);

    // Pack the UI panel package to verify manifest & built dist bundle.
    let ui_kkp = core.tmp.path().join("kumikit.ui-files.kkp");
    bins.pack(&repo_root().join("ui-files/package"), &ui_kkp);
    assert!(ui_kkp.is_file());

    install_dummy_agent(&mut core, &bins);
    install_files(&mut core, &bins);

    let ws_id = init_git_workspace(&mut core);

    // Populate fixture files in the main workspace.
    let ws = core.workspace.clone();
    std::fs::create_dir_all(ws.join("src")).unwrap();
    std::fs::write(ws.join(".gitignore"), "ignored.log\n").unwrap();
    std::fs::write(ws.join("ignored.log"), "secret ignored needle\n").unwrap();
    std::fs::write(
        ws.join("src/main.rs"),
        "fn main() {\n    println!(\"needle_main\");\n}\n",
    )
    .unwrap();
    let png_bytes: [u8; 8] = [0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a];
    std::fs::write(ws.join("logo.png"), png_bytes).unwrap();
    std::fs::write(ws.join("raw.bin"), b"abc\0def").unwrap();
    git_cmd(
        &ws,
        &["add", ".gitignore", "src/main.rs", "logo.png", "raw.bin"],
    );
    git_cmd(&ws, &["commit", "-m", "Add fixture files"]);

    // Create a linked worktree thread with a file unique to the worktree.
    let (wt_thread, wt_path) = create_worktree_thread(&mut core, &ws_id, "files-wt");
    std::fs::write(
        wt_path.join("src/worktree_only.rs"),
        "pub fn only_in_worktree() { /* needle_wt */ }\n",
    )
    .unwrap();

    // Subscribe to the changes topic before triggering the lazy watch via `list`.
    let changes_topic = format!("plugin:kumikit.files/changes/{ws_id}");
    core.call(
        "events.subscribe",
        json!({ "topic": changes_topic, "after": 0 }),
    );

    // 1. `list` on main workspace (dirs first, ignores `ignored.log` by default).
    let listed = core.call(
        "kumikit.files/list",
        json!({ "workspace": ws_id, "path": "" }),
    );
    let names: Vec<&str> = listed["entries"]
        .as_array()
        .unwrap()
        .iter()
        .map(|e| e["name"].as_str().unwrap())
        .collect();
    assert_eq!(names[0], "src", "directories should sort first: {names:?}");
    assert!(names.contains(&"README.md"));
    assert!(!names.contains(&"ignored.log"));

    let listed_ignored = core.call(
        "kumikit.files/list",
        json!({ "workspace": ws_id, "path": "", "showIgnored": true }),
    );
    let names_ignored: Vec<&str> = listed_ignored["entries"]
        .as_array()
        .unwrap()
        .iter()
        .map(|e| e["name"].as_str().unwrap())
        .collect();
    assert!(names_ignored.contains(&"ignored.log"));

    // 2. `list` on worktree thread sees `worktree_only.rs`, while main workspace does not.
    let wt_src = core.call(
        "kumikit.files/list",
        json!({ "workspace": ws_id, "thread": wt_thread, "path": "src" }),
    );
    let wt_src_names: Vec<&str> = wt_src["entries"]
        .as_array()
        .unwrap()
        .iter()
        .map(|e| e["name"].as_str().unwrap())
        .collect();
    assert!(
        wt_src_names.contains(&"worktree_only.rs"),
        "{wt_src_names:?}"
    );

    let main_src = core.call(
        "kumikit.files/list",
        json!({ "workspace": ws_id, "path": "src" }),
    );
    let main_src_names: Vec<&str> = main_src["entries"]
        .as_array()
        .unwrap()
        .iter()
        .map(|e| e["name"].as_str().unwrap())
        .collect();
    assert!(!main_src_names.contains(&"worktree_only.rs"));

    // 3. `read`: UTF-8 text, PNG base64 image, binary file, and worktree file.
    let text_res = core.call(
        "kumikit.files/read",
        json!({ "workspace": ws_id, "path": "src/main.rs" }),
    );
    assert_eq!(text_res["binary"], false);
    assert_eq!(text_res["truncated"], false);
    assert!(text_res["text"].as_str().unwrap().contains("needle_main"));

    let img_res = core.call(
        "kumikit.files/read",
        json!({ "workspace": ws_id, "path": "logo.png" }),
    );
    assert_eq!(img_res["binary"], true);
    assert_eq!(img_res["mime"], "image/png");
    assert_eq!(
        decode_base64(img_res["base64"].as_str().unwrap()),
        png_bytes
    );

    let bin_res = core.call(
        "kumikit.files/read",
        json!({ "workspace": ws_id, "path": "raw.bin" }),
    );
    assert_eq!(bin_res["binary"], true);
    assert!(bin_res.get("text").is_none());
    assert!(bin_res.get("base64").is_none());
    assert_eq!(bin_res["size"], 7);

    let wt_read = core.call(
        "kumikit.files/read",
        json!({ "workspace": ws_id, "thread": wt_thread, "path": "src/worktree_only.rs" }),
    );
    assert!(wt_read["text"].as_str().unwrap().contains("needle_wt"));

    // 4. `find` on workspace and worktree.
    let find_main = core.call(
        "kumikit.files/find",
        json!({ "workspace": ws_id, "query": "main.rs" }),
    );
    assert!(
        find_main["paths"]
            .as_array()
            .unwrap()
            .iter()
            .any(|p| p == "src/main.rs"),
        "{find_main}"
    );

    let find_wt = core.call(
        "kumikit.files/find",
        json!({ "workspace": ws_id, "thread": wt_thread, "query": "worktree_only" }),
    );
    assert!(
        find_wt["paths"]
            .as_array()
            .unwrap()
            .iter()
            .any(|p| p == "src/worktree_only.rs"),
        "{find_wt}"
    );

    // 5. `search` on workspace and worktree.
    let search_main = core.call(
        "kumikit.files/search",
        json!({ "workspace": ws_id, "query": "needle_main" }),
    );
    let main_files = search_main["files"].as_array().unwrap();
    assert_eq!(main_files.len(), 1, "{search_main}");
    assert_eq!(main_files[0]["path"], "src/main.rs");
    assert_eq!(main_files[0]["matches"][0]["line"], 2);

    let search_wt = core.call(
        "kumikit.files/search",
        json!({ "workspace": ws_id, "thread": wt_thread, "query": "needle_wt" }),
    );
    let wt_files = search_wt["files"].as_array().unwrap();
    assert_eq!(wt_files.len(), 1, "{search_wt}");
    assert_eq!(wt_files[0]["path"], "src/worktree_only.rs");

    // 6. Writing a file, in the workspace or in the worktree, produces a forwarded `changes`
    // message. Both checkouts were listed above, so both are watched.
    std::fs::write(ws.join("touched.txt"), "hello watch\n").unwrap();
    expect_change(&mut core, &changes_topic, "touched.txt");
    std::fs::write(wt_path.join("touched_wt.txt"), "hello worktree\n").unwrap();
    expect_change(&mut core, &changes_topic, "touched_wt.txt");
}

/// Waits for a `files.changed` message naming `path`, in the shape `kumikit.ui-files` reads.
fn expect_change(core: &mut Core, topic: &str, path: &str) {
    let deadline = Instant::now() + DEADLINE;
    loop {
        let ev = core.event(topic, deadline);
        assert_eq!(ev["kind"], "bus.message");
        assert_eq!(ev["data"]["publisher"], "kumikit.files");
        assert_eq!(ev["data"]["kind"], "files.changed");
        let events = ev["data"]["data"]["events"].as_array().unwrap();
        if events.iter().any(|item| item["path"] == path) {
            return;
        }
    }
}
