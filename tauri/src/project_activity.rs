// Optional desktop catalog. Never select titles, messages, cwd or account IDs.
use serde::Deserialize;
use std::{
    collections::HashMap,
    fs,
    path::Path,
    process::Command,
    time::{Duration, Instant, SystemTime},
};

#[derive(Deserialize)]
struct Row {
    id: String,
    recent: i64,
    active: Option<i64>,
    stamp: String,
    now: String,
    age: i64,
}

#[derive(Default)]
pub(super) struct Projects {
    baseline: Option<HashMap<String, (i64, Option<i64>)>>,
    files: Option<(SystemTime, Option<SystemTime>)>,
    last: Option<Instant>,
    pub(super) event: Option<Event>,
    failed: bool,
}

pub(super) struct Event {
    pub(super) stamp: String,
    pub(super) running: bool,
    pub(super) seq: u64,
    id: String,
    seen: Instant,
}

impl Projects {
    pub(super) fn refresh(&mut self, home: &Path, logs: bool) {
        if self.event.as_ref().is_some_and(|e| {
            e.seen.elapsed() > Duration::from_secs(if e.running { 3600 } else { 15 })
        }) {
            self.event = None;
        }
        let dir = home.join("sqlite");
        let db = dir.join("codex.db");
        let Ok(time) = fs::metadata(&db).and_then(|m| m.modified()) else {
            return;
        };
        let wal = fs::metadata(dir.join("codex.db-wal"))
            .and_then(|m| m.modified())
            .ok();
        let files = (time, wal);
        if self.last.is_some_and(|t| {
            t.elapsed()
                < Duration::from_secs(if self.failed {
                    30
                } else if self.files == Some(files) {
                    15
                } else {
                    1
                })
        }) {
            return;
        }
        self.last = Some(Instant::now());
        // Use macOS SQLite in read-only mode, ignoring the user's sqlite3 init file.
        let sql = r#"WITH projects AS (
          SELECT c.thread_id AS id, CAST(c.source_recency_at*1000 AS INTEGER) AS recent,
            (SELECT max(a.observed_at_ms) FROM active_chat_turns a
              WHERE a.thread_id=c.thread_id) AS active
          FROM local_thread_catalog c WHERE c.project_id IS NOT NULL
            AND c.source_kind='chatgpt' AND c.missing_candidate=0
        ) SELECT id,recent,active,
          strftime('%Y-%m-%dT%H:%M:%fZ',coalesce(active,recent)/1000.0,'unixepoch') AS stamp,
          strftime('%Y-%m-%dT%H:%M:%fZ','now') AS now,
          unixepoch()-coalesce(active,recent)/1000 AS age
          FROM projects ORDER BY coalesce(active,recent)"#;
        let rows = Command::new("/usr/bin/sqlite3")
            .args(["-batch", "-readonly", "-init", "/dev/null", "-json"])
            .arg(db)
            .arg(sql)
            .output()
            .ok()
            .filter(|o| o.status.success())
            .and_then(|o| {
                if o.stdout.is_empty() {
                    Some(Vec::new())
                } else {
                    serde_json::from_slice::<Vec<Row>>(&o.stdout).ok()
                }
            });
        let Some(rows) = rows else {
            if logs && !self.failed {
                eprintln!("[Project] 本地目录暂不可用，保留 JSONL 联动");
            }
            self.failed = true;
            return;
        };
        self.failed = false;
        self.files = Some(files);
        let mut next = HashMap::new();
        let mut latest = None;
        let previous_running = self
            .event
            .as_ref()
            .filter(|e| e.running)
            .map(|e| e.id.clone());
        let mut still_running = false;
        for row in rows {
            let prev = self.baseline.as_ref().and_then(|b| b.get(&row.id)).copied();
            let running = row.active.is_some();
            if running && previous_running.as_ref() == Some(&row.id) {
                still_running = true;
            }
            let ended = !running
                && prev.is_some_and(|(_, a)| a.is_some())
                && self
                    .event
                    .as_ref()
                    .is_some_and(|e| e.id == row.id && e.running);
            let changed = if running {
                // The client rewrites observed_at_ms for the entire active list.
                prev.and_then(|(_, a)| a).is_none()
            } else {
                prev.is_none_or(|(recent, _)| row.recent > recent)
            };
            next.insert(row.id.clone(), (row.recent, row.active));
            if !ended
                && !(changed
                    && (self.baseline.is_some() || running)
                    && (-2..=if running { 3600 } else { 15 }).contains(&row.age))
            {
                continue;
            }
            if !running
                && self.event.as_ref().is_some_and(|e| {
                    !e.running && e.id == row.id && e.seen.elapsed() < Duration::from_secs(5)
                })
            {
                continue;
            }
            let stamp = if ended { row.now } else { row.stamp };
            if latest.as_ref().is_some_and(|e: &Event| e.stamp >= stamp) {
                continue;
            }
            if logs {
                eprintln!(
                    "[Project] {}",
                    if running {
                        "开始（活跃记录出现）"
                    } else if ended {
                        "已停止活动"
                    } else {
                        "目录更新（未观察到活跃记录）"
                    }
                );
            }
            latest = Some(Event {
                stamp,
                running,
                id: row.id,
                seen: Instant::now(),
                seq: self.event.as_ref().map_or(1, |e| e.seq + 1),
            });
        }
        self.baseline = Some(next);
        if let Some(event) = latest {
            self.event = Some(event);
        } else if previous_running.is_some() && !still_running {
            self.event = None;
        }
    }
}
