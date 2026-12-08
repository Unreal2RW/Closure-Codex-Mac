#[path = "project_activity.rs"]
mod project_activity;

use notify::{RecommendedWatcher, RecursiveMode, Watcher};
use serde_json::{json, Value};
use std::{
    collections::HashSet,
    fs::{self, File},
    io::{Read, Seek, SeekFrom},
    path::PathBuf,
    sync::{Arc, LazyLock, Mutex},
    time::{Duration, Instant, SystemTime},
};

static LOGS: LazyLock<bool> =
    LazyLock::new(|| std::env::args_os().skip(1).any(|arg| arg == "logs"));

#[derive(Default)]
pub struct Monitor(Mutex<Tracker>);

impl Monitor {
    pub fn disconnect(&self) {
        if let Ok(mut tracker) = self.0.lock() {
            *tracker = Tracker::default();
        }
    }
}

#[derive(Default)]
struct Changes {
    paths: HashSet<PathBuf>,
    rescan: bool,
}

fn watch(root: &PathBuf, queue: Arc<Mutex<Changes>>) -> notify::Result<RecommendedWatcher> {
    let mut watcher = notify::recommended_watcher(move |result: notify::Result<notify::Event>| {
        let Ok(mut changes) = queue.lock() else { return };
        let Ok(event) = result else {
            changes.rescan = true;
            return;
        };
        if event.need_rescan() { changes.rescan = true; }
        for path in event.paths {
            if changes.paths.len() >= 256 {
                changes.rescan = true;
                break;
            }
            if path.extension().is_some_and(|ext| ext == "jsonl")
                && path.file_name().is_some_and(|name| name.to_string_lossy().starts_with("rollout-"))
            {
                changes.paths.insert(path);
            }
        }
    })?;
    watcher.watch(root, RecursiveMode::Recursive)?;
    Ok(watcher)
}

#[derive(Default)]
struct Tracker {
    projects: project_activity::Projects,
    watcher: Option<RecommendedWatcher>,
    queue: Arc<Mutex<Changes>>,
    last_discovery: Option<Instant>,
    sessions: Vec<Session>,
    focus: u64,
    last_full_scan: Option<Instant>,
    revision: u64,
}

impl Tracker {
    fn poll(&mut self) -> Option<&Session> {
        let root = sessions_root()?;
        let retry = self.last_full_scan.is_none_or(|at| at.elapsed() >= Duration::from_secs(10));
        if self.watcher.is_none() && retry {
            self.watcher = watch(&root, self.queue.clone()).ok();
            if *LOGS && self.watcher.is_none() {
                eprintln!("[联动] 文件通知不可用，使用定时扫描");
            }
        }
        let changes = std::mem::take(&mut *self.queue.lock().ok()?);
        let interval = if self.watcher.is_some() { 120 } else { 10 };
        let full = changes.rescan || self.last_full_scan.is_none_or(|at| {
            at.elapsed() >= Duration::from_secs(interval)
        });
        let discover = full || (self.watcher.is_none() &&
            self.last_discovery.is_none_or(|at| at.elapsed() >= Duration::from_secs(2)));
        if discover { self.last_discovery = Some(Instant::now()); }
        if full { self.last_full_scan = Some(Instant::now()); }
        let paths = candidates(&self.sessions, root, discover, full, changes.paths);
        let mut best = None;
        for (modified, path) in paths {
            let Ok(meta) = path.symlink_metadata() else { continue };
            if !meta.is_file() { continue; }
            let len = meta.len();
            let index = self.sessions.iter().position(|s| s.path == path);
            let mut session = index.map(|i| self.sessions.remove(i)).unwrap_or_default();
            if session.revision == 0 || len < session.offset {
                self.revision += 1;
                session = Session {
                    path, revision: self.revision, offset: len.saturating_sub(524288),
                    ..Session::default()
                };
            }
            let initial = session.last_kind.is_none() && session.tool_ok == 0 && session.tool_fail == 0;
            let counts = (session.tool_ok, session.tool_fail);
            let before = (session.starts, session.ends, session.tokens);
            let readable = session.offset == len ||
                File::open(&session.path).and_then(|file| session.update(file, len)).is_ok();
            if readable {
                if *LOGS && !initial && counts != (session.tool_ok, session.tool_fail) {
                    eprintln!("[工具] #{} 成功 +{} 失败 +{}", session.revision,
                        session.tool_ok - counts.0, session.tool_fail - counts.1);
                }
                // A token refresh or a background file write must not steal focus.
                let rank = (session.activity.clone(), modified, session.revision);
                if best.as_ref().is_none_or(|old| &rank > old) { best = Some(rank); }
                if *LOGS && before != (session.starts, session.ends, session.tokens) {
                    eprintln!("[联动] #{} 开始={} 结束={} 最近事件={}", session.revision,
                        session.starts, session.ends, session.last_kind.unwrap_or("仅用量"));
                }
            }
            self.sessions.push(session);
        }
        let (_, _, focus) = best?;
        if self.focus != focus {
            self.focus = focus;
            if *LOGS { eprintln!("[联动] 跟随 #{}", focus); }
        }
        self.sessions.sort_by_key(|s| (s.revision != focus, std::cmp::Reverse(s.activity.clone())));
        self.sessions.truncate(16);
        self.sessions.first()
    }
}

#[derive(Default)]
struct Session {
    attention: crate::attention::Attention,
    path: PathBuf,
    offset: u64,
    revision: u64,
    tool_ok: u64,
    tool_fail: u64,
    completed_tools: std::collections::VecDeque<String>,
    starts: u64,
    ends: u64,
    turn_event_at: Option<String>,
    activity: Option<String>,
    last_kind: Option<&'static str>,
    inferred_start: bool,
    end_kind: Option<&'static str>,
    active: Option<Instant>,
    tokens: Option<u64>,
    baseline: Option<u64>,
    quota: Vec<Value>,
    recorded_at: Option<String>,
    outputting: bool,
}

fn sessions_root() -> Option<PathBuf> {
    let home = std::env::var_os("CODEX_HOME").map(PathBuf::from)
        .or_else(|| std::env::var_os("HOME").map(|v| PathBuf::from(v).join(".codex")))?;
    Some(home.join("sessions"))
}

fn candidates(
    known: &[Session], root: PathBuf, discover: bool, full: bool,
    changed: HashSet<PathBuf>,
) -> Vec<(SystemTime, PathBuf)> {
    let mut folders = if discover { vec![root] } else { Vec::new() };
    for width in [4, 2, 2] {
        folders = folders.iter().flat_map(|dir| fs::read_dir(dir).into_iter().flatten())
            .flatten().filter(|entry| {
                let name = entry.file_name();
                let name = name.to_string_lossy();
                name.len() == width && name.bytes().all(|b| b.is_ascii_digit())
                    && entry.file_type().is_ok_and(|t| t.is_dir())
            }).map(|entry| entry.path()).collect();
        folders.sort_unstable_by(|a,b| b.cmp(a));
        if !full { folders.truncate(3); }
    }
    let mut files: Vec<_> = folders.iter().flat_map(|dir| fs::read_dir(dir).into_iter().flatten())
        .flatten().filter(|e| e.file_name().to_string_lossy().starts_with("rollout-"))
        .map(|e| e.path())
        .chain(changed)
        .chain(known.iter().filter(|s| discover || s.active.is_some()).map(|s| s.path.clone()))
        .chain(known.first().map(|s| s.path.clone()))
        .filter(|p| p.extension().is_some_and(|e| e == "jsonl"))
        .filter_map(|p| {
            let meta = p.symlink_metadata().ok()?;
            if !meta.is_file() { return None; }
            Some((meta.modified().ok()?, p))
        }).collect();
    files.sort_unstable_by(|a,b| b.cmp(a));
    files.dedup();
    files.truncate(8);
    if let Some(current) = known.first() {
        if !files.iter().any(|(_, path)| path == &current.path) {
            if let Ok(meta) = current.path.symlink_metadata() {
                if meta.is_file() {
                    if let Ok(time) = meta.modified() { files.push((time, current.path.clone())); }
                }
            }
        }
    }
    files
}

// Only use explicit outcomes. Ordinary textual output may contain examples of errors.
fn tool_outcome(kind: &str, payload: &Value) -> Option<bool> {
    match kind {
        "exec_command_end" => payload["exit_code"].as_i64().map(|code| code == 0),
        "patch_apply_end" => payload["success"].as_bool(),
        "mcp_tool_call_end" => {
            let result = &payload["result"];
            if result.get("Err").is_some() { return Some(false); }
            let ok = result.get("Ok")?;
            Some(!ok.get("isError").or_else(|| ok.get("is_error"))
                .and_then(Value::as_bool).unwrap_or(false))
        }
        "function_call_output" | "custom_tool_call_output" => {
            output_status(&payload["output"], 0)
        }
        _ => None,
    }
}

// Decode only result envelopes and typed text blocks. Never scan command stdout.
fn output_status(value: &Value, depth: u8) -> Option<bool> {
    if depth > 4 { return None; }
    if let Some(parts) = value.as_array() {
        let mut result = None;
        for part in parts {
            match output_status(part, depth + 1) {
                Some(false) => return Some(false),
                Some(true) => result = Some(true),
                None => {}
            }
        }
        return result;
    }
    if value.is_object() {
        if let Some(code) = value["exit_code"].as_i64()
            .or_else(|| value["metadata"]["exit_code"].as_i64()) {
            return Some(code == 0);
        }
        if matches!(value["type"].as_str(), Some("text" | "input_text" | "output_text")) {
            return output_status(&value["text"], depth + 1);
        }
        return value.get("content").and_then(|v| output_status(v, depth + 1));
    }
    let text = value.as_str()?.trim_start();
    if text.starts_with('{') || text.starts_with('[') {
        let decoded = serde_json::from_str::<Value>(text).ok()?;
        return output_status(&decoded, depth + 1);
    }
    let mut lines = text.split("\nOutput:").next()?.lines();
    let first = lines.next()?;
    let status = if first.starts_with("Chunk ID: ") {
        lines.take(3).find(|line| line.starts_with("Process exited with code "))?
    } else { first };
    status.strip_prefix("Process exited with code ")
        .or_else(|| status.strip_prefix("Exit code: "))?
        .trim().parse::<i32>().ok().map(|code| code == 0)
}

impl Session {
    fn update(&mut self, mut file: File, len: u64) -> std::io::Result<()> {
        if len == self.offset { return Ok(()); }
        file.seek(SeekFrom::Start(self.offset))?;
        let mut bytes = Vec::new();
        file.take(1048576).read_to_end(&mut bytes)?;
        for line in bytes.split_inclusive(|b| *b == b'\n') {
            if !line.ends_with(b"\n") {
                if line.len() == 1048576 { self.offset += line.len() as u64; }
                break;
            }
            self.offset += line.len() as u64;
            if !line.windows(9).any(|s| s == b"event_msg" || s == b"tion_call" || s == b"tool_call" || s == b"question_") { continue; }
            let Ok(event) = serde_json::from_slice::<Value>(line) else { continue };
            let payload = &event["payload"];
            let kind = payload["type"].as_str().unwrap_or("");
            if matches!(event["type"].as_str(), Some("event_msg" | "response_item")) {
                let before_request = self.attention.approval_status();
                let changed = self.attention.observe(&event, kind);
                if *LOGS {
                    let after = self.attention.approval_status();
                    if before_request != after && (before_request.1.is_some() || after.1.is_some()) {
                        let status = match after.1 {
                            Some("approval") => "已识别权限请求",
                            Some(_) => "检测到额外权限申请，等待结果",
                            None => "请求已结束或取消",
                        };
                        eprintln!("[授权] #{} {} ({})", self.revision, status, kind);
                    }
                }
                if changed {
                    if let Some(stamp) = event["timestamp"].as_str() {
                        self.activity = Some(stamp.to_owned());
                    }
                }
                if let Some(success) = tool_outcome(kind, payload) {
                    if let Some(id) = payload["call_id"].as_str().filter(|id| !id.is_empty()) {
                        if self.completed_tools.iter().any(|seen| seen == id) { continue; }
                        if self.completed_tools.len() >= 256 { self.completed_tools.pop_front(); }
                        self.completed_tools.push_back(id.to_owned());
                    }
                    if success { self.tool_ok += 1; } else { self.tool_fail += 1; }
                    continue;
                }
            }
            if event["type"] != "event_msg" { continue; }
            if matches!(kind, "user_message" | "task_started" | "task_complete" | "turn_aborted" | "task_failed") {
                if let Some(stamp) = event["timestamp"].as_str() {
                    self.activity = Some(stamp.to_owned());
                }
            }
            if matches!(kind, "task_started" | "task_complete" | "turn_aborted" | "task_failed") {
                self.turn_event_at = event["timestamp"].as_str().map(str::to_owned);
            }
            match kind {
                "user_message" if self.active.is_none() => {
                    self.turn_event_at = self.activity.clone();
                    self.last_kind = Some("user_message");
                    self.inferred_start = true;
                    self.outputting = false;
                    self.starts += 1;
                    self.active = Some(Instant::now());
                    self.baseline = self.tokens;
                }
                "task_started" => {
                    self.last_kind = Some("task_started");
                    if self.inferred_start {
                        self.inferred_start = false;
                        continue;
                    }
                    self.outputting = false;
                    self.starts += 1;
                    self.active = Some(Instant::now());
                    self.baseline = self.tokens;
                }
                kind @ ("task_complete" | "turn_aborted" | "task_failed") => {
                    self.inferred_start = false;
                    self.last_kind = Some(match kind {
                        "task_complete" => "task_complete",
                        "task_failed" => "task_failed",
                        _ => "turn_aborted",
                    });
                    self.active = None;
                    self.ends += 1;
                    self.end_kind = Some(match kind {
                        "task_complete" => "completed",
                        "task_failed" => "error",
                        _ => "aborted",
                    });
                }
                "agent_message" if self.active.is_some() => self.outputting = true,
                "agent_reasoning" => self.outputting = false,
                "token_count" => {
                    let limits = &payload["rate_limits"];
                    if let Some(stamp) = event["timestamp"].as_str() {
                        let mut quota = Vec::new();
                        for key in ["primary", "secondary"] {
                            let window = &limits[key];
                            if let (Some(used), Some(minutes)) = (
                                window["used_percent"].as_f64(), window["window_minutes"].as_u64()
                            ) {
                                if minutes > 0 && (0.0..=100.0).contains(&used) {
                                    quota.push(json!({"minutes":minutes, "remaining":100.0-used}));
                                }
                            }
                        }
                        if !quota.is_empty() {
                            self.quota = quota;
                            self.recorded_at = Some(stamp.to_owned());
                        }
                    }
                    if let Some(total) = payload["info"]["total_token_usage"]["total_tokens"].as_u64() {
                        self.tokens = Some(total);
                    }
                }
                _ => {}
            }
        }
        Ok(())
    }
}

#[tauri::command]
pub async fn linked_state(monitor: tauri::State<'_, Monitor>) -> Result<Value, String> {
    let mut tracker = monitor.0.lock().map_err(|_| "会话监听不可用")?;
    let empty = Session::default();
    if let Some(root) = sessions_root() {
        if let Some(home) = root.parent() { tracker.projects.refresh(home, *LOGS); }
    }
    let selected = tracker.poll().map(|s| s.revision);
    let selected = tracker.sessions.first().filter(|s| Some(s.revision) == selected);
    if let Some(e) = tracker.projects.event.as_ref().filter(|e|
        selected.and_then(|s| s.activity.as_ref()).is_none_or(|at| at < &e.stamp)
    ) {
        return Ok(json!({
            "closureCompanion":{"following":true,"focusKey":format!("project:{}",e.stamp),
                "tokenUsage":null,"quota":[],"recordedAt":null},
            "work":{"active":e.running,"mode":if e.running {"thinking"} else {"idle"}},
            "turnEventAt":e.stamp,"turnStartSeq":if e.running {e.seq} else {0},
            "turnEnd":{"seq":if e.running {0} else {e.seq},"kind":"projectUpdate"},
            "userInput":{"seq":0,"answered":0},"tools":{"ok":0,"fail":0},"errors":{"count":0}
        }));
    }
    let following = selected.is_some();
    let s = selected.unwrap_or(&empty);
    let active = following && s.active.is_some_and(|at| at.elapsed() < Duration::from_secs(3600));
    let usage = s.tokens.filter(|_| following).map(|total| json!({
        "total":total, "turn":s.baseline.and_then(|base| total.checked_sub(base))
    }));
    let mode = if !active { "idle" } else if s.outputting { "outputting" } else { "thinking" };
    let quota = if following { s.quota.as_slice() } else { &[] };
    Ok(json!({
        "closureCompanion":{"following":following,"focusKey":s.revision,"tokenUsage":usage,"quota":quota,"recordedAt":s.recorded_at},
        "work":{"active":active,"mode":mode},
        "turnEventAt":s.turn_event_at,"turnStartSeq":s.starts,"turnEnd":{"seq":s.ends,"kind":s.end_kind},
        "userInput":s.attention.snapshot(),
        "tools":{"ok":s.tool_ok,"fail":s.tool_fail},"errors":{"count":0}
    }))
}
