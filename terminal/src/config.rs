//! Pure settings parsing and `open` argument building for `kumikit.terminal`.
//! Kept free of host imports so native unit tests run without WASM.

use serde_json::Value;

/// Programs listed in `permissions.pty` in `plugin.toml`.
pub const ALLOWED_SHELLS: &[&str] = &[
    "$SHELL",
    "bash",
    "zsh",
    "fish",
    "sh",
    "pwsh",
    "powershell",
    "cmd.exe",
];

/// Default shell when `settings.shell` is unset.
pub const DEFAULT_SHELL: &str = "$SHELL";

/// Default terminal width in columns.
pub const DEFAULT_COLS: u16 = 80;

/// Default terminal height in rows.
pub const DEFAULT_ROWS: u16 = 24;

/// Minimum and maximum PTY dimension accepted by `kumikit:host@0.4.0/pty`.
pub const MIN_DIM: u16 = 1;
pub const MAX_DIM: u16 = 1000;

/// Validated plugin settings for `kumikit.terminal`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Settings {
    pub shell: String,
    pub args: Vec<String>,
}

impl Default for Settings {
    fn default() -> Self {
        Self {
            shell: DEFAULT_SHELL.to_owned(),
            args: Vec::new(),
        }
    }
}

/// Validated parameters for `kumikit.terminal/open`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct OpenParams {
    pub cols: u16,
    pub rows: u16,
}

impl Default for OpenParams {
    fn default() -> Self {
        Self {
            cols: DEFAULT_COLS,
            rows: DEFAULT_ROWS,
        }
    }
}

/// Host-agnostic representation of the PTY open request built from settings and params.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct OpenSpec {
    pub program: String,
    pub args: Vec<String>,
    pub cols: u16,
    pub rows: u16,
    pub title: String,
}

/// Parses plugin settings JSON returned by `kumikit:host/settings.get`.
pub fn parse_settings(raw: &str) -> Result<Settings, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(Settings::default());
    }
    let val: Value =
        serde_json::from_str(trimmed).map_err(|e| format!("invalid settings JSON: {e}"))?;
    let obj = val
        .as_object()
        .ok_or_else(|| "settings must be a JSON object".to_owned())?;

    let shell = match obj.get("shell") {
        None | Some(Value::Null) => DEFAULT_SHELL.to_owned(),
        Some(Value::String(s)) => {
            if !ALLOWED_SHELLS.contains(&s.as_str()) {
                return Err(format!(
                    "shell `{s}` is not allowed (expected one of: {})",
                    ALLOWED_SHELLS.join(", ")
                ));
            }
            s.clone()
        }
        Some(_) => return Err("settings.shell must be a string".to_owned()),
    };

    let args = match obj.get("args") {
        None | Some(Value::Null) => Vec::new(),
        Some(Value::Array(items)) => {
            let mut out = Vec::with_capacity(items.len());
            for (idx, item) in items.iter().enumerate() {
                let s = item
                    .as_str()
                    .ok_or_else(|| format!("settings.args[{idx}] must be a string"))?;
                out.push(s.to_owned());
            }
            out
        }
        Some(_) => return Err("settings.args must be an array of strings".to_owned()),
    };

    Ok(Settings { shell, args })
}

fn parse_dim(obj: &serde_json::Map<String, Value>, key: &str, default: u16) -> Result<u16, String> {
    match obj.get(key) {
        None | Some(Value::Null) => Ok(default),
        Some(v) => {
            let n = v.as_u64().ok_or_else(|| {
                format!("{key} must be an integer between {MIN_DIM} and {MAX_DIM}")
            })?;
            let dim = u16::try_from(n)
                .map_err(|_| format!("{key} must be an integer between {MIN_DIM} and {MAX_DIM}"))?;
            if !(MIN_DIM..=MAX_DIM).contains(&dim) {
                return Err(format!(
                    "{key} must be between {MIN_DIM} and {MAX_DIM} (got {dim})"
                ));
            }
            Ok(dim)
        }
    }
}

/// Parses `kumikit.terminal/open` RPC parameters JSON.
pub fn parse_open_params(raw: &str) -> Result<OpenParams, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(OpenParams::default());
    }
    let val: Value =
        serde_json::from_str(trimmed).map_err(|e| format!("invalid params JSON: {e}"))?;
    if val.is_null() {
        return Ok(OpenParams::default());
    }
    let obj = val
        .as_object()
        .ok_or_else(|| "params must be a JSON object".to_owned())?;

    let cols = parse_dim(obj, "cols", DEFAULT_COLS)?;
    let rows = parse_dim(obj, "rows", DEFAULT_ROWS)?;
    Ok(OpenParams { cols, rows })
}

/// Extracts the last path component of a Unix or Windows path.
pub fn folder_name(root: &str) -> Option<&str> {
    let trimmed = root.trim_end_matches(['/', '\\']);
    if trimmed.is_empty() {
        return None;
    }
    let name = trimmed.rsplit(['/', '\\']).next().unwrap_or(trimmed);
    if name.is_empty() { None } else { Some(name) }
}

/// Computes a concise fallback tab title from the shell name and acting folder.
pub fn fallback_title(shell: &str, workspace_root: Option<&str>) -> String {
    let label = if shell == "$SHELL" { "shell" } else { shell };
    match workspace_root.and_then(folder_name) {
        Some(folder) => format!("{label} — {folder}"),
        None => label.to_owned(),
    }
}

/// Builds the PTY open specification from validated settings, params and acting root.
pub fn build_open_spec(
    settings: &Settings,
    params: OpenParams,
    workspace_root: Option<&str>,
) -> OpenSpec {
    OpenSpec {
        program: settings.shell.clone(),
        args: settings.args.clone(),
        cols: params.cols,
        rows: params.rows,
        title: fallback_title(&settings.shell, workspace_root),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_settings_defaults_when_empty() {
        assert_eq!(parse_settings(""), Ok(Settings::default()));
        assert_eq!(parse_settings("{}"), Ok(Settings::default()));
        assert_eq!(
            parse_settings(r#"{"shell": null, "args": null}"#),
            Ok(Settings::default())
        );
    }

    #[test]
    fn parse_settings_accepts_every_allowed_shell() {
        for &shell in ALLOWED_SHELLS {
            let raw = format!(r#"{{"shell": "{shell}", "args": ["-l"]}}"#);
            let parsed = parse_settings(&raw);
            assert_eq!(
                parsed,
                Ok(Settings {
                    shell: shell.to_owned(),
                    args: vec!["-l".to_owned()],
                })
            );
        }
    }

    #[test]
    fn parse_settings_rejects_unknown_shell_and_bad_types() {
        assert!(parse_settings(r#"{"shell": "/bin/evil"}"#).is_err());
        assert!(parse_settings(r#"{"shell": "python3"}"#).is_err());
        assert!(parse_settings(r#"{"shell": 123}"#).is_err());
        assert!(parse_settings(r#"{"args": "not-an-array"}"#).is_err());
        assert!(parse_settings(r#"{"args": ["-c", 42]}"#).is_err());
        assert!(parse_settings("[]").is_err());
        assert!(parse_settings("not json").is_err());
    }

    #[test]
    fn parse_open_params_defaults_and_validates_bounds() {
        assert_eq!(parse_open_params(""), Ok(OpenParams::default()));
        assert_eq!(parse_open_params("{}"), Ok(OpenParams::default()));
        assert_eq!(
            parse_open_params(r#"{"cols": 120, "rows": 40, "thread": "th_123"}"#),
            Ok(OpenParams {
                cols: 120,
                rows: 40
            })
        );
        assert_eq!(
            parse_open_params(r#"{"cols": 1, "rows": 1000}"#),
            Ok(OpenParams {
                cols: 1,
                rows: 1000
            })
        );
        assert!(parse_open_params(r#"{"cols": 0}"#).is_err());
        assert!(parse_open_params(r#"{"rows": 1001}"#).is_err());
        assert!(parse_open_params(r#"{"cols": -5}"#).is_err());
        assert!(parse_open_params(r#"{"rows": "24"}"#).is_err());
        assert!(parse_open_params("123").is_err());
    }

    #[test]
    fn build_open_spec_derives_title_for_unix_and_windows_paths() {
        let s = Settings {
            shell: "zsh".to_owned(),
            args: vec!["-i".to_owned()],
        };
        let spec = build_open_spec(
            &s,
            OpenParams {
                cols: 100,
                rows: 30,
            },
            Some("/home/u/repo/"),
        );
        assert_eq!(
            spec,
            OpenSpec {
                program: "zsh".to_owned(),
                args: vec!["-i".to_owned()],
                cols: 100,
                rows: 30,
                title: "zsh — repo".to_owned(),
            }
        );

        let default_spec = build_open_spec(
            &Settings::default(),
            OpenParams::default(),
            Some(r"C:\Users\dev\my-worktree\"),
        );
        assert_eq!(default_spec.title, "shell — my-worktree");
        assert_eq!(default_spec.program, "$SHELL");

        let no_root = build_open_spec(&Settings::default(), OpenParams::default(), None);
        assert_eq!(no_root.title, "shell");
    }
}
