//! Pure logic for `kumikit.files` (issue #64): parameter validation, listing sort & caps,
//! text-vs-binary/image classification, base64 encoding, search match grouping, and
//! idle-expiring watcher registry. Kept host-free so native unit tests run without WASM.

use std::collections::HashMap;
use std::time::Duration;

use serde_json::{Value, json};

/// Maximum entries returned by `list`.
pub const MAX_LIST_ENTRIES: usize = 2_000;

/// Default byte cap for `read` (1 MiB).
pub const DEFAULT_READ_MAX: u32 = 1024 * 1024;

/// Maximum image size encoded as base64 (4 MiB, matching host `files.read` cap).
pub const MAX_IMAGE_BYTES: u64 = 4 * 1024 * 1024;

/// Maximum byte cap accepted by `read` (4 MiB).
pub const HARD_READ_MAX: u32 = 4 * 1024 * 1024;

/// Prefix length inspected for NUL bytes during binary detection (8 KiB).
pub const BINARY_SNIFF_LEN: usize = 8 * 1024;

/// Default and host-capped limit for `find`.
pub const DEFAULT_FIND_LIMIT: u32 = 100;
pub const MAX_FIND_LIMIT: u32 = 500;

/// Default and host-capped limit for `search`.
pub const DEFAULT_SEARCH_LIMIT: u32 = 500;
pub const MAX_SEARCH_LIMIT: u32 = 2_000;

/// Idle duration after which a checkout's recursive file watcher is dropped (10 minutes).
pub const WATCH_IDLE_TTL: Duration = Duration::from_secs(600);

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ListParams {
    pub path: String,
    pub show_ignored: bool,
    pub show_hidden: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ReadParams {
    pub path: String,
    pub max: Option<u32>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FindParams {
    pub query: String,
    pub limit: u32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SearchParams {
    pub query: String,
    pub regex: bool,
    pub case_sensitive: bool,
    pub whole_word: bool,
    pub include: Vec<String>,
    pub exclude: Vec<String>,
    pub show_ignored: bool,
    pub show_hidden: bool,
    pub limit: u32,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DirEntry {
    pub name: String,
    pub path: String,
    pub kind: &'static str,
    pub size: u64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SearchMatch {
    pub path: String,
    pub line: u32,
    pub column: u32,
    pub text: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum ReadOutput {
    Text {
        text: String,
        size: u64,
        truncated: bool,
    },
    Image {
        base64: String,
        mime: &'static str,
        size: u64,
    },
    Binary {
        size: u64,
    },
}

impl ReadOutput {
    pub fn to_json(&self) -> Value {
        match self {
            ReadOutput::Text {
                text,
                size,
                truncated,
            } => json!({
                "text": text,
                "size": size,
                "truncated": truncated,
                "binary": false,
            }),
            ReadOutput::Image { base64, mime, size } => json!({
                "base64": base64,
                "mime": mime,
                "size": size,
                "truncated": false,
                "binary": true,
            }),
            ReadOutput::Binary { size } => json!({
                "size": size,
                "truncated": false,
                "binary": true,
            }),
        }
    }
}

fn parse_object(raw: &str) -> Result<serde_json::Map<String, Value>, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(serde_json::Map::new());
    }
    let val: Value =
        serde_json::from_str(trimmed).map_err(|e| format!("invalid params JSON: {e}"))?;
    if val.is_null() {
        return Ok(serde_json::Map::new());
    }
    val.as_object()
        .cloned()
        .ok_or_else(|| "params must be a JSON object".to_owned())
}

fn parse_bool(
    obj: &serde_json::Map<String, Value>,
    key: &str,
    default: bool,
) -> Result<bool, String> {
    match obj.get(key) {
        None | Some(Value::Null) => Ok(default),
        Some(Value::Bool(b)) => Ok(*b),
        Some(_) => Err(format!("{key} must be a boolean")),
    }
}

fn parse_string_list(
    obj: &serde_json::Map<String, Value>,
    key: &str,
) -> Result<Vec<String>, String> {
    match obj.get(key) {
        None | Some(Value::Null) => Ok(Vec::new()),
        Some(Value::Array(items)) => {
            let mut out = Vec::with_capacity(items.len());
            for (i, item) in items.iter().enumerate() {
                let s = item
                    .as_str()
                    .ok_or_else(|| format!("{key}[{i}] must be a string"))?;
                if !s.is_empty() {
                    out.push(s.to_owned());
                }
            }
            Ok(out)
        }
        Some(_) => Err(format!("{key} must be an array of strings")),
    }
}

fn parse_bounded_u32(
    obj: &serde_json::Map<String, Value>,
    key: &str,
    default: u32,
    max: u32,
) -> Result<u32, String> {
    match obj.get(key) {
        None | Some(Value::Null) => Ok(default),
        Some(v) => {
            let n = v
                .as_u64()
                .ok_or_else(|| format!("{key} must be a positive integer"))?;
            if n == 0 {
                return Err(format!("{key} must be at least 1"));
            }
            let capped = u32::try_from(n).unwrap_or(max).min(max);
            Ok(capped)
        }
    }
}

pub fn parse_list_params(raw: &str) -> Result<ListParams, String> {
    let obj = parse_object(raw)?;
    let path = match obj.get("path") {
        None | Some(Value::Null) => String::new(),
        Some(Value::String(s)) => s.clone(),
        Some(_) => return Err("path must be a string".to_owned()),
    };
    let show_ignored = parse_bool(&obj, "showIgnored", false)?;
    let show_hidden = parse_bool(&obj, "showHidden", false)?;
    Ok(ListParams {
        path,
        show_ignored,
        show_hidden,
    })
}

pub fn parse_read_params(raw: &str) -> Result<ReadParams, String> {
    let obj = parse_object(raw)?;
    let path = obj
        .get("path")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "path is required".to_owned())?
        .to_owned();
    let max = match obj.get("max") {
        None | Some(Value::Null) => None,
        Some(v) => {
            let n = v
                .as_u64()
                .ok_or_else(|| format!("max must be an integer between 1 and {HARD_READ_MAX}"))?;
            if n == 0 || n > u64::from(HARD_READ_MAX) {
                return Err(format!("max must be between 1 and {HARD_READ_MAX}"));
            }
            Some(n as u32)
        }
    };
    Ok(ReadParams { path, max })
}

pub fn parse_find_params(raw: &str) -> Result<FindParams, String> {
    let obj = parse_object(raw)?;
    let query = match obj.get("query") {
        None | Some(Value::Null) => String::new(),
        Some(Value::String(s)) => s.clone(),
        Some(_) => return Err("query must be a string".to_owned()),
    };
    let limit = parse_bounded_u32(&obj, "limit", DEFAULT_FIND_LIMIT, MAX_FIND_LIMIT)?;
    Ok(FindParams { query, limit })
}

pub fn parse_search_params(raw: &str) -> Result<SearchParams, String> {
    let obj = parse_object(raw)?;
    let query = obj
        .get("query")
        .and_then(Value::as_str)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "query is required".to_owned())?
        .to_owned();
    Ok(SearchParams {
        query,
        regex: parse_bool(&obj, "regex", false)?,
        case_sensitive: parse_bool(&obj, "caseSensitive", false)?,
        whole_word: parse_bool(&obj, "wholeWord", false)?,
        include: parse_string_list(&obj, "include")?,
        exclude: parse_string_list(&obj, "exclude")?,
        show_ignored: parse_bool(&obj, "showIgnored", false)?,
        show_hidden: parse_bool(&obj, "showHidden", false)?,
        limit: parse_bounded_u32(&obj, "limit", DEFAULT_SEARCH_LIMIT, MAX_SEARCH_LIMIT)?,
    })
}

/// Sorts entries directories-first, then by case-insensitive name (tie-breaking on exact
/// name), and caps the result at `MAX_LIST_ENTRIES`.
pub fn sort_and_cap_entries(mut entries: Vec<DirEntry>) -> (Vec<DirEntry>, bool) {
    entries.sort_by(|a, b| {
        let a_dir = a.kind == "dir";
        let b_dir = b.kind == "dir";
        b_dir
            .cmp(&a_dir)
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
            .then_with(|| a.name.cmp(&b.name))
    });
    let truncated = entries.len() > MAX_LIST_ENTRIES;
    if truncated {
        entries.truncate(MAX_LIST_ENTRIES);
    }
    (entries, truncated)
}

/// Returns the MIME type for binary image formats rendered via `data:` URLs.
pub fn image_mime(path: &str) -> Option<&'static str> {
    let name = path.rsplit('/').next().unwrap_or(path);
    let ext = name.rsplit_once('.')?.1.to_ascii_lowercase();
    match ext.as_str() {
        "png" => Some("image/png"),
        "jpg" | "jpeg" => Some("image/jpeg"),
        "gif" => Some("image/gif"),
        "webp" => Some("image/webp"),
        "ico" => Some("image/x-icon"),
        "bmp" => Some("image/bmp"),
        "avif" => Some("image/avif"),
        _ => None,
    }
}

/// Encodes arbitrary bytes as standard base64 with `=` padding.
pub fn encode_base64(bytes: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let b0 = u32::from(chunk[0]);
        let b1 = u32::from(*chunk.get(1).unwrap_or(&0));
        let b2 = u32::from(*chunk.get(2).unwrap_or(&0));
        let n = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[((n >> 18) & 0x3f) as usize] as char);
        out.push(TABLE[((n >> 12) & 0x3f) as usize] as char);
        if chunk.len() > 1 {
            out.push(TABLE[((n >> 6) & 0x3f) as usize] as char);
        } else {
            out.push('=');
        }
        if chunk.len() > 2 {
            out.push(TABLE[(n & 0x3f) as usize] as char);
        } else {
            out.push('=');
        }
    }
    out
}

/// Checks whether a byte slice contains a NUL byte in its first `BINARY_SNIFF_LEN` bytes.
pub fn has_nul_prefix(bytes: &[u8]) -> bool {
    bytes[..bytes.len().min(BINARY_SNIFF_LEN)].contains(&0)
}

/// Decodes bytes as UTF-8. When `truncated` is true, trims an incomplete trailing UTF-8
/// code point (at most 3 bytes) caused by slicing at a byte cap.
pub fn decode_utf8_text(bytes: &[u8], truncated: bool) -> Option<String> {
    if has_nul_prefix(bytes) {
        return None;
    }
    match std::str::from_utf8(bytes) {
        Ok(s) => Some(s.to_owned()),
        Err(e) if truncated && e.error_len().is_none() => {
            std::str::from_utf8(&bytes[..e.valid_up_to()])
                .ok()
                .map(str::to_owned)
        }
        Err(_) => None,
    }
}

/// Classifies bytes read from `path` into text, base64 image (≤ 4 MiB), or binary-only.
pub fn classify_read(path: &str, bytes: &[u8], total_size: u64, eof: bool) -> ReadOutput {
    if let Some(mime) = image_mime(path) {
        if total_size <= MAX_IMAGE_BYTES && eof {
            return ReadOutput::Image {
                base64: encode_base64(bytes),
                mime,
                size: total_size,
            };
        }
        return ReadOutput::Binary { size: total_size };
    }

    let truncated = !eof;
    if let Some(text) = decode_utf8_text(bytes, truncated) {
        ReadOutput::Text {
            text,
            size: total_size,
            truncated,
        }
    } else {
        ReadOutput::Binary { size: total_size }
    }
}

/// Groups flat `SearchMatch` entries by file path while preserving deterministic order.
pub fn group_search_matches(matches: Vec<SearchMatch>) -> Vec<Value> {
    let mut files: Vec<(String, Vec<Value>)> = Vec::new();
    let mut index: HashMap<String, usize> = HashMap::new();

    for m in matches {
        let entry = json!({
            "line": m.line,
            "column": m.column,
            "text": m.text,
        });
        if let Some(&pos) = index.get(&m.path) {
            files[pos].1.push(entry);
        } else {
            let pos = files.len();
            index.insert(m.path.clone(), pos);
            files.push((m.path, vec![entry]));
        }
    }

    files
        .into_iter()
        .map(|(path, items)| json!({ "path": path, "matches": items }))
        .collect()
}

/// Tracks lazily opened recursive watchers keyed by checkout root and drops any watcher
/// whose checkout has seen no calls for `ttl` (10 minutes in production).
#[derive(Debug)]
pub struct WatchRegistry<W> {
    entries: HashMap<String, (W, Duration)>,
    ttl: Duration,
}

impl<W> WatchRegistry<W> {
    pub fn new(ttl: Duration) -> Self {
        Self {
            entries: HashMap::new(),
            ttl,
        }
    }

    /// Drops watchers idle for at least `ttl` as of `now` and returns how many were dropped.
    pub fn sweep(&mut self, now: Duration) -> usize {
        let before = self.entries.len();
        let ttl = self.ttl;
        self.entries
            .retain(|_, (_, last_used)| now.saturating_sub(*last_used) < ttl);
        before - self.entries.len()
    }

    /// Sweeps expired watchers and refreshes `key`'s timestamp if it is currently watched.
    pub fn touch(&mut self, key: &str, now: Duration) -> usize {
        let dropped = self.sweep(now);
        if let Some((_, last_used)) = self.entries.get_mut(key) {
            *last_used = now;
        }
        dropped
    }

    /// Sweeps expired watchers and ensures `key` has an open watcher, calling `open` lazily
    /// on first use.
    pub fn ensure<E>(
        &mut self,
        key: &str,
        now: Duration,
        open: impl FnOnce() -> Result<W, E>,
    ) -> Result<bool, E> {
        self.sweep(now);
        if let Some((_, last_used)) = self.entries.get_mut(key) {
            *last_used = now;
            return Ok(false);
        }
        let watcher = open()?;
        self.entries.insert(key.to_owned(), (watcher, now));
        Ok(true)
    }

    pub fn clear(&mut self) {
        self.entries.clear();
    }

    pub fn len(&self) -> usize {
        self.entries.len()
    }

    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parameter_validation_covers_all_methods() {
        assert_eq!(
            parse_list_params("{}"),
            Ok(ListParams {
                path: String::new(),
                show_ignored: false,
                show_hidden: false,
            })
        );
        assert!(parse_list_params(r#"{"path": 42}"#).is_err());
        assert!(parse_list_params(r#"{"showIgnored": "yes"}"#).is_err());

        assert_eq!(
            parse_read_params(r#"{"path": "src/lib.rs"}"#),
            Ok(ReadParams {
                path: "src/lib.rs".to_owned(),
                max: None,
            })
        );
        assert!(parse_read_params("{}").is_err());
        assert!(parse_read_params(r#"{"path": ""}"#).is_err());
        assert!(parse_read_params(r#"{"path": "a", "max": 0}"#).is_err());
        assert!(parse_read_params(r#"{"path": "a", "max": 99999999}"#).is_err());

        assert_eq!(
            parse_find_params(r#"{"query": "main", "limit": 9999}"#),
            Ok(FindParams {
                query: "main".to_owned(),
                limit: MAX_FIND_LIMIT,
            })
        );
        assert!(parse_find_params(r#"{"limit": 0}"#).is_err());

        assert_eq!(
            parse_search_params(
                r#"{"query": "hello", "regex": true, "include": ["*.rs"], "limit": 5000}"#
            ),
            Ok(SearchParams {
                query: "hello".to_owned(),
                regex: true,
                case_sensitive: false,
                whole_word: false,
                include: vec!["*.rs".to_owned()],
                exclude: Vec::new(),
                show_ignored: false,
                show_hidden: false,
                limit: MAX_SEARCH_LIMIT,
            })
        );
        assert!(parse_search_params(r#"{"query": ""}"#).is_err());
        assert!(parse_search_params(r#"{"query": "x", "include": [1]}"#).is_err());
    }

    #[test]
    fn sort_and_cap_puts_dirs_first_case_insensitive_and_caps_at_2000() {
        let entries = vec![
            DirEntry {
                name: "zebra.txt".into(),
                path: "zebra.txt".into(),
                kind: "file",
                size: 1,
            },
            DirEntry {
                name: "Alpha.txt".into(),
                path: "Alpha.txt".into(),
                kind: "file",
                size: 1,
            },
            DirEntry {
                name: "src".into(),
                path: "src".into(),
                kind: "dir",
                size: 0,
            },
            DirEntry {
                name: "Docs".into(),
                path: "Docs".into(),
                kind: "dir",
                size: 0,
            },
        ];
        let (sorted, truncated) = sort_and_cap_entries(entries);
        assert!(!truncated);
        let names: Vec<&str> = sorted.iter().map(|e| e.name.as_str()).collect();
        assert_eq!(names, vec!["Docs", "src", "Alpha.txt", "zebra.txt"]);

        let many: Vec<DirEntry> = (0..2_050)
            .map(|i| DirEntry {
                name: format!("file_{i:04}.txt"),
                path: format!("file_{i:04}.txt"),
                kind: "file",
                size: 0,
            })
            .collect();
        let (capped, truncated) = sort_and_cap_entries(many);
        assert!(truncated);
        assert_eq!(capped.len(), MAX_LIST_ENTRIES);
    }

    #[test]
    fn text_vs_binary_and_image_classification() {
        assert_eq!(
            classify_read("README.md", b"hello\nworld", 11, true),
            ReadOutput::Text {
                text: "hello\nworld".into(),
                size: 11,
                truncated: false,
            }
        );

        // NUL byte in first 8 KiB -> binary
        assert_eq!(
            classify_read("data.bin", b"abc\0def", 7, true),
            ReadOutput::Binary { size: 7 }
        );

        // Invalid UTF-8 -> binary
        assert_eq!(
            classify_read("latin1.txt", &[0xff, 0xfe, 0x01], 3, true),
            ReadOutput::Binary { size: 3 }
        );

        // Truncated multi-byte UTF-8 sequence at boundary still decodes as text
        let full = "hi ✓".as_bytes();
        let cut = &full[..full.len() - 1];
        assert_eq!(
            classify_read("notes.txt", cut, full.len() as u64, false),
            ReadOutput::Text {
                text: "hi ".into(),
                size: full.len() as u64,
                truncated: true,
            }
        );

        // Image <= 4 MiB -> base64 with mime
        let png = [0x89, b'P', b'N', b'G'];
        assert_eq!(
            classify_read("assets/logo.PNG", &png, 4, true),
            ReadOutput::Image {
                base64: encode_base64(&png),
                mime: "image/png",
                size: 4,
            }
        );

        // Image > 4 MiB -> binary only
        assert_eq!(
            classify_read("assets/huge.png", &png, MAX_IMAGE_BYTES + 1, false),
            ReadOutput::Binary {
                size: MAX_IMAGE_BYTES + 1,
            }
        );
    }

    #[test]
    fn base64_encoding_matches_standard_vectors() {
        assert_eq!(encode_base64(b""), "");
        assert_eq!(encode_base64(b"f"), "Zg==");
        assert_eq!(encode_base64(b"fo"), "Zm8=");
        assert_eq!(encode_base64(b"foo"), "Zm9v");
        assert_eq!(encode_base64(b"foobar"), "Zm9vYmFy");
    }

    #[test]
    fn search_matches_group_by_file_in_order() {
        let grouped = group_search_matches(vec![
            SearchMatch {
                path: "a.rs".into(),
                line: 2,
                column: 1,
                text: "fn a()".into(),
            },
            SearchMatch {
                path: "b.rs".into(),
                line: 5,
                column: 3,
                text: "fn b()".into(),
            },
            SearchMatch {
                path: "a.rs".into(),
                line: 9,
                column: 1,
                text: "fn a2()".into(),
            },
        ]);
        assert_eq!(grouped.len(), 2);
        assert_eq!(grouped[0]["path"], "a.rs");
        assert_eq!(grouped[0]["matches"].as_array().map(Vec::len), Some(2));
        assert_eq!(grouped[1]["path"], "b.rs");
    }

    #[test]
    fn watch_registry_opens_lazily_refreshes_and_drops_after_ttl() {
        let mut reg: WatchRegistry<&'static str> = WatchRegistry::new(WATCH_IDLE_TTL);
        let mut opened = 0;

        let created = reg.ensure("/ws/a", Duration::from_secs(0), || -> Result<_, ()> {
            opened += 1;
            Ok("w_a")
        });
        assert_eq!(created, Ok(true));
        assert_eq!(opened, 1);

        // Second call within TTL reuses the existing watcher and refreshes last_used.
        let created_again = reg.ensure("/ws/a", Duration::from_secs(300), || -> Result<_, ()> {
            opened += 1;
            Ok("w_a2")
        });
        assert_eq!(created_again, Ok(false));
        assert_eq!(opened, 1);

        // Another checkout opened at t=300; /ws/a touched at t=600 stays alive (300s < 600s).
        assert_eq!(
            reg.ensure("/ws/b", Duration::from_secs(300), || -> Result<_, ()> {
                Ok("w_b")
            }),
            Ok(true)
        );
        assert_eq!(reg.touch("/ws/a", Duration::from_secs(600)), 0);
        assert_eq!(reg.len(), 2);

        // At t=900, /ws/b has been idle for 600s and is dropped; /ws/a was touched at 600s.
        assert_eq!(reg.touch("/ws/a", Duration::from_secs(900)), 1);
        assert_eq!(reg.len(), 1);

        // At t=1500, /ws/a is also expired and dropped.
        assert_eq!(reg.sweep(Duration::from_secs(1500)), 1);
        assert!(reg.is_empty());
    }
}
