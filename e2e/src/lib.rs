//! Shared test harness for `kumikit-workbench-e2e` against a real `kumikit serve` core
//! (same pattern as `kumikit-plugin-git/e2e`).

#![allow(clippy::unwrap_used, clippy::expect_used)]

use std::io::{BufRead, BufReader, Write};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::sync::mpsc;
use std::time::{Duration, Instant};

use serde_json::{Value, json};
use tempfile::TempDir;

pub const DEADLINE: Duration = Duration::from_secs(60);

pub fn repo_root() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .unwrap()
        .to_path_buf()
}

fn exe(name: &str) -> String {
    if cfg!(windows) {
        format!("{name}.exe")
    } else {
        name.to_owned()
    }
}

pub struct Bins {
    pub kumikit: PathBuf,
    pub fake_agent: PathBuf,
    pub acp_dir: PathBuf,
    pub acp_wasm: PathBuf,
    pub terminal_wasm: PathBuf,
    pub files_wasm: PathBuf,
}

impl Bins {
    pub fn locate() -> Self {
        let k = std::env::var_os("KUMIKIT_DIR")
            .map(|raw| {
                let p = PathBuf::from(raw);
                if p.is_relative() && !p.exists() {
                    repo_root().join(p)
                } else {
                    p
                }
            })
            .unwrap_or_else(|| repo_root().parent().unwrap().join("kumikit"));
        let b = Bins {
            kumikit: k.join("target/debug").join(exe("kumikit")),
            fake_agent: k
                .join("target/kumikit-test/release")
                .join(exe("fake-acp-agent")),
            acp_dir: k.join("plugins/provider-acp"),
            acp_wasm: k.join("target/kumikit-test/wasm32-wasip2/release/kumikit_provider_acp.wasm"),
            terminal_wasm: repo_root().join("target/wasm32-wasip2/release/kumikit_terminal.wasm"),
            files_wasm: repo_root().join("target/wasm32-wasip2/release/kumikit_files.wasm"),
        };
        for f in [
            &b.kumikit,
            &b.fake_agent,
            &b.acp_wasm,
            &b.terminal_wasm,
            &b.files_wasm,
        ] {
            assert!(f.is_file(), "{} is missing", f.display());
        }
        b
    }

    pub fn pack(&self, dir: &Path, out: &Path) {
        let o = Command::new(&self.kumikit)
            .args(["plugin", "pack"])
            .arg(dir)
            .arg("-o")
            .arg(out)
            .output()
            .unwrap();
        assert!(
            o.status.success(),
            "kumikit plugin pack {}: {}",
            dir.display(),
            String::from_utf8_lossy(&o.stderr)
        );
    }
}

pub struct Core {
    pub tmp: TempDir,
    pub workspace: PathBuf,
    kumikit: PathBuf,
    socket: String,
    core: Child,
    bridge: Child,
    stdin: ChildStdin,
    rx: mpsc::Receiver<Value>,
    next_id: u64,
    pub events: Vec<Value>,
}

fn open_bridge(kumikit: &Path, socket: &str) -> (Child, ChildStdin, mpsc::Receiver<Value>) {
    let mut bridge = Command::new(kumikit)
        .args(["bridge", "--socket", socket])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::inherit())
        .spawn()
        .unwrap();
    let stdin = bridge.stdin.take().unwrap();
    let out = bridge.stdout.take().unwrap();
    let (tx, rx) = mpsc::channel();
    std::thread::spawn(move || {
        for line in BufReader::new(out).lines().map_while(Result::ok) {
            if let Ok(v) = serde_json::from_str::<Value>(&line)
                && tx.send(v).is_err()
            {
                break;
            }
        }
    });
    (bridge, stdin, rx)
}

impl Core {
    pub fn start(bins: &Bins) -> Self {
        let tmp = tempfile::Builder::new().prefix("kkw").tempdir().unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(tmp.path(), std::fs::Permissions::from_mode(0o700)).unwrap();
        }
        let socket = if cfg!(windows) {
            format!(
                r"\\.\pipe\kkw-{}",
                tmp.path().file_name().unwrap().to_string_lossy()
            )
        } else {
            tmp.path().join("s.sock").to_string_lossy().into_owned()
        };
        let workspace = tmp.path().join("ws");
        std::fs::create_dir_all(&workspace).unwrap();

        let mut paths = vec![bins.fake_agent.parent().unwrap().to_path_buf()];
        paths.extend(std::env::split_paths(
            &std::env::var_os("PATH").unwrap_or_default(),
        ));
        let mut core = Command::new(&bins.kumikit)
            .args(["serve", "--socket", &socket, "--data-dir"])
            .arg(tmp.path().join("data"))
            .env("PATH", std::env::join_paths(paths).unwrap())
            .stdout(Stdio::piped())
            .stderr(Stdio::inherit())
            .spawn()
            .unwrap();
        let stdout = core.stdout.take().unwrap();
        let (ready_tx, ready_rx) = mpsc::channel();
        std::thread::spawn(move || {
            for line in BufReader::new(stdout).lines().map_while(Result::ok) {
                if line.starts_with("ready") {
                    let _ = ready_tx.send(());
                }
            }
        });
        ready_rx.recv_timeout(DEADLINE).expect("no ready line");

        let (bridge, stdin, rx) = open_bridge(&bins.kumikit, &socket);
        let mut c = Core {
            tmp,
            workspace,
            kumikit: bins.kumikit.clone(),
            socket,
            core,
            bridge,
            stdin,
            rx,
            next_id: 0,
            events: Vec::new(),
        };
        c.hello();
        c
    }

    fn hello(&mut self) {
        self.call(
            "core.hello",
            json!({
                "protocol": "0.27",
                "client": { "name": "kumikit-workbench-e2e", "version": "0" }
            }),
        );
    }

    /// Drops the client connection and opens a new one to the same running core, as a
    /// reloaded window does. Subscriptions and unread events of the old one are gone.
    pub fn reconnect(&mut self) {
        let _ = self.bridge.kill();
        let _ = self.bridge.wait();
        let (bridge, stdin, rx) = open_bridge(&self.kumikit, &self.socket);
        self.bridge = bridge;
        self.stdin = stdin;
        self.rx = rx;
        self.events.clear();
        self.hello();
    }

    fn recv(&mut self, deadline: Instant) -> Value {
        let left = deadline
            .checked_duration_since(Instant::now())
            .expect("deadline passed");
        self.rx.recv_timeout(left).expect("bridge closed")
    }

    fn send(&mut self, method: &str, params: Value) -> u64 {
        self.next_id += 1;
        let id = self.next_id;
        let req = json!({ "jsonrpc": "2.0", "id": id, "method": method, "params": params });
        writeln!(self.stdin, "{req}").unwrap();
        self.stdin.flush().unwrap();
        id
    }

    pub fn try_call(&mut self, method: &str, params: Value) -> Result<Value, Value> {
        let id = self.send(method, params);
        let deadline = Instant::now() + DEADLINE;
        loop {
            let m = self.recv(deadline);
            if m["method"] == "events.event" {
                self.events.push(m["params"].clone());
            } else if m["id"] == json!(id) {
                return match m.get("error") {
                    Some(e) => Err(e.clone()),
                    None => Ok(m["result"].clone()),
                };
            }
        }
    }

    pub fn call(&mut self, method: &str, params: Value) -> Value {
        match self.try_call(method, params) {
            Ok(v) => v,
            Err(e) => panic!("{method}: {e}"),
        }
    }

    pub fn event(&mut self, topic: &str, deadline: Instant) -> Value {
        if let Some(i) = self.events.iter().position(|e| e["topic"] == topic) {
            return self.events.remove(i);
        }
        loop {
            let m = self.recv(deadline);
            if m["method"] == "events.event" {
                if m["params"]["topic"] == topic {
                    return m["params"].clone();
                }
                self.events.push(m["params"].clone());
            }
        }
    }

    pub fn install_dir(&mut self, bins: &Bins, name: &str, dir: &Path) -> Value {
        let kkp = self.tmp.path().join(format!("{name}.kkp"));
        bins.pack(dir, &kkp);
        let p = self.call("plugin.install", json!({ "path": kkp }))["plugin"].clone();
        self.call(
            "plugin.enable",
            json!({ "plugin": p["id"], "grant": p["requested"] }),
        )["plugin"]
            .clone()
    }
}

impl Drop for Core {
    fn drop(&mut self) {
        let _ = self.bridge.kill();
        let _ = self.bridge.wait();
        let _ = self.core.kill();
        let _ = self.core.wait();
    }
}

pub fn git_cmd(dir: &Path, args: &[&str]) {
    let o = Command::new("git")
        .current_dir(dir)
        .args(args)
        .env("GIT_AUTHOR_NAME", "Workbench E2E")
        .env("GIT_AUTHOR_EMAIL", "e2e@kumikit.invalid")
        .env("GIT_COMMITTER_NAME", "Workbench E2E")
        .env("GIT_COMMITTER_EMAIL", "e2e@kumikit.invalid")
        .output()
        .unwrap();
    assert!(
        o.status.success(),
        "git {args:?}: {}",
        String::from_utf8_lossy(&o.stderr)
    );
}

/// Initializes a minimal git repository inside `core.workspace` and opens it as a workspace.
pub fn init_git_workspace(core: &mut Core) -> String {
    let ws_dir = core.workspace.clone();
    git_cmd(&ws_dir, &["init", "-b", "main"]);
    std::fs::write(ws_dir.join("README.md"), "# Workbench Fixture\n").unwrap();
    git_cmd(&ws_dir, &["add", "."]);
    git_cmd(&ws_dir, &["commit", "-m", "Initial commit"]);
    core.call("workspace.open", json!({ "path": ws_dir }))["workspace"]["id"]
        .as_str()
        .unwrap()
        .to_owned()
}

/// Installs `provider-acp` and a lightweight test agent so `thread.create` can create a
/// worktree thread cleanly.
pub fn install_dummy_agent(core: &mut Core, bins: &Bins) {
    let acp_stage = core.tmp.path().join("stage-acp");
    std::fs::create_dir_all(&acp_stage).unwrap();
    std::fs::copy(
        bins.acp_dir.join("plugin.toml"),
        acp_stage.join("plugin.toml"),
    )
    .unwrap();
    std::fs::copy(
        bins.acp_dir.join("acp.schema.json"),
        acp_stage.join("acp.schema.json"),
    )
    .unwrap();
    std::fs::copy(&bins.acp_wasm, acp_stage.join("plugin.wasm")).unwrap();
    core.install_dir(bins, "provider-acp", &acp_stage);

    let agent_stage = core.tmp.path().join("stage-agent");
    std::fs::create_dir_all(&agent_stage).unwrap();
    std::fs::write(
        agent_stage.join("plugin.toml"),
        "id = \"test.wb-agent\"\nname = \"Workbench agent\"\nversion = \"0.1.0\"\nkind = [\"provider\"]\napi = \"^0.2\"\n\
         [permissions]\nspawn = [\"fake-acp-agent\"]\n\
         [contributes]\nproviders = [{ id = \"agent\", name = \"Agent\", acp = { command = \"fake-acp-agent\", args = [] } }]\n",
    )
    .unwrap();
    core.install_dir(bins, "wb-agent", &agent_stage);
}

/// Creates a linked worktree and a thread pinned to it, returning `(thread_id, worktree_path)`.
pub fn create_worktree_thread(
    core: &mut Core,
    workspace_id: &str,
    branch: &str,
) -> (String, PathBuf) {
    let wt = core.call(
        "workspace.git.worktreeCreate",
        json!({ "workspace": workspace_id, "branch": branch }),
    );
    let wt_path = PathBuf::from(wt["path"].as_str().unwrap());
    let thread_id = core.call(
        "thread.create",
        json!({
            "workspace": workspace_id,
            "provider": "test.wb-agent/agent",
            "worktreePath": wt["path"],
        }),
    )["thread"]["id"]
        .as_str()
        .unwrap()
        .to_owned();
    (thread_id, wt_path)
}

/// Decodes standard base64 into raw bytes (for asserting `pty.output` and image reads).
pub fn decode_base64(input: &str) -> Vec<u8> {
    let mut table = [-1i16; 128];
    for (i, b) in b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"
        .iter()
        .enumerate()
    {
        table[*b as usize] = i as i16;
    }
    let clean: Vec<u8> = input
        .bytes()
        .filter(|b| !matches!(b, b' ' | b'\t' | b'\r' | b'\n'))
        .collect();
    assert_eq!(clean.len() % 4, 0, "invalid base64 length");
    let mut out = Vec::with_capacity(clean.len() / 4 * 3);
    for chunk in clean.as_chunks::<4>().0 {
        let v0 = table[chunk[0] as usize];
        let v1 = table[chunk[1] as usize];
        let p2 = chunk[2] == b'=';
        let p3 = chunk[3] == b'=';
        let v2 = if p2 { 0 } else { table[chunk[2] as usize] };
        let v3 = if p3 { 0 } else { table[chunk[3] as usize] };
        let n = ((v0 as u32) << 18) | ((v1 as u32) << 12) | ((v2 as u32) << 6) | (v3 as u32);
        out.push(((n >> 16) & 0xff) as u8);
        if !p2 {
            out.push(((n >> 8) & 0xff) as u8);
        }
        if !p3 {
            out.push((n & 0xff) as u8);
        }
    }
    out
}
