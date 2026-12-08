//! Derive reminders from structured request metadata. Never send tool arguments
//! or question/answer contents to the webview.
use serde_json::{json, Value};
use std::time::{Duration, Instant};

#[derive(Default)]
pub struct Attention {
    requests: Vec<Request>,
    next: u64,
    answered: u64,
}

struct Request {
    id: String,
    seq: u64,
    scene: &'static str,
    asynchronous: bool,
    seen: Instant,
    timestamp: String,
}

fn request_id(data: &Value) -> Option<String> {
    ["call_id", "request_id", "requestId", "approval_id", "id"].iter()
        .find_map(|key| match &data[*key] {
            Value::String(s) if !s.is_empty() => Some(s.clone()),
            Value::Number(n) => Some(n.to_string()),
            _ => None,
        })
}

fn classify(data: &Value, kind: &str) -> Option<(&'static str, bool)> {
    match kind {
        "request_user_input" | "user_input_requested" => Some(("question", false)),
        "exec_approval_request" | "apply_patch_approval_request" | "request_permissions"
        | "approval_request" | "request_permissions_request" => Some(("approval", false)),
        "function_call" | "custom_tool_call" => {
            let name = data["name"].as_str()?.rsplit('.').next()?;
            match name {
                "request_user_input" => Some(("question", false)),
                "request_user_input_async" => Some(("question", true)),
                "request_permissions" => Some(("approval", false)),
                "exec_command" | "shell" | "shell_command" | "exec" => {
                    let args = data.get("arguments").or_else(|| data.get("input"))?;
                    let parsed = args.as_str().and_then(|s| serde_json::from_str::<Value>(s).ok());
                    let options = parsed.as_ref().unwrap_or(args);
                    let source = options.as_str()
                        .or_else(|| options["code"].as_str())
                        .or_else(|| options["input"].as_str())
                        .unwrap_or("");
                    // The desktop client also emits permissions via functions.exec.
                    // Match a call expression, not a bare mention in output or prose.
                    if name == "exec" && source.split("tools.request_permissions").skip(1)
                        .any(|tail| tail.trim_start().starts_with('(')) {
                        return Some(("approval", false));
                    }
                    let escalated = options["sandbox_permissions"] == "require_escalated"
                        || options["with_escalated_permissions"] == true;
                    // A JS tool wrapper can carry options directly in its source.
                    // Only inspect a named option, never arbitrary tool output.
                    let wrapped = name == "exec" && {
                        let s = source;
                        s.contains("tools.exec_command(") && s.split("sandbox_permissions").skip(1).any(|tail| {
                            let tail = tail.trim_start_matches(['"', '\'', ' ']);
                            tail.strip_prefix(':').is_some_and(|v| {
                                let v = v.trim_start();
                                v.starts_with("\"require_escalated\"") || v.starts_with("'require_escalated'")
                            })
                        })
                    };
                    (escalated || wrapped).then_some(("possibleApproval", false))
                }
                _ => None,
            }
        }
        _ => None,
    }
}

// The async tool acknowledges delivery before the user submits anything.
// Only match a reply envelope with the original question's call identifier.
fn reply_ids(data: &Value) -> Vec<String> {
    if data["role"] != "user" { return Vec::new(); }
    let mut result = Vec::new();
    for block in data["content"].as_array().into_iter().flatten() {
        let Some(text) = block["text"].as_str() else { continue };
        let Some(body) = text.trim().strip_prefix("<send_user_message_question_reply>")
            .and_then(|s| s.strip_suffix("</send_user_message_question_reply>")) else { continue };
        let Ok(items) = serde_json::from_str::<Vec<Value>>(body.trim()) else { continue };
        for item in items {
            let Some(raw) = item["questionItemId"].as_str() else { continue };
            let Ok(parts) = serde_json::from_str::<Vec<Value>>(raw) else { continue };
            if let Some(id) = parts.get(1).and_then(Value::as_str) {
                result.push(id.to_owned());
            }
        }
    }
    result
}

impl Attention {
    pub fn observe(&mut self, event: &Value, kind: &str) -> bool {
        let data = &event["payload"];
        if kind == "message" && self.requests.iter().any(|r| r.asynchronous) {
            let ids = reply_ids(data);
            let before = self.requests.len();
            self.requests.retain(|r| !r.asynchronous || !ids.contains(&r.id));
            if before != self.requests.len() {
                self.answered += 1;
                return true;
            }
            return false;
        }
        match kind {
            "task_started" | "task_complete" | "turn_aborted" | "task_failed" => {
                self.requests.clear();
                return false;
            }
            "function_call_output" | "custom_tool_call_output" | "exec_command_end"
            | "patch_apply_end" | "user_input_response" | "request_user_input_response"
            | "approval_response" | "request_permissions_response" | "request_resolved"
            | "user_message" => {
                let id = request_id(data);
                let mut answered = false;
                self.requests.retain(|req| {
                    let resolved = match kind {
                        "user_message" => req.scene == "question",
                        "function_call_output" | "custom_tool_call_output" if req.asynchronous => false,
                        "user_input_response" | "request_user_input_response" if id.is_none() => req.scene == "question",
                        "approval_response" | "request_permissions_response" if id.is_none() => req.scene != "question",
                        _ => id.as_ref() == Some(&req.id),
                    };
                    if resolved && req.scene == "question" { answered = true; }
                    !resolved
                });
                if answered { self.answered += 1; }
                return answered;
            }
            _ => {}
        }
        let Some((scene, asynchronous)) = classify(data, kind) else { return false };
        let Some(stamp) = event["timestamp"].as_str() else { return false };
        let id = request_id(data).unwrap_or_else(|| format!("{scene}-{stamp}"));
        if let Some(req) = self.requests.iter_mut().find(|r| r.id == id) {
            if req.scene == "possibleApproval" { req.scene = scene; }
            return false;
        }
        self.next += 1;
        if self.requests.len() >= 16 { self.requests.remove(0); }
        self.requests.push(Request {
            id, seq: self.next, scene, asynchronous, seen: Instant::now(), timestamp: stamp.to_owned(),
        });
        true
    }

    pub fn approval_status(&self) -> (u64, Option<&'static str>) {
        let last = self.requests.iter().rev().find(|r| r.scene != "question");
        (self.next, last.map(|r| r.scene))
    }

    pub fn snapshot(&self) -> Value {
        let pending = self.requests.iter().rev().find(|req| {
            let age = req.seen.elapsed();
            if req.scene == "possibleApproval" {
                age >= Duration::from_secs(5) && age < Duration::from_secs(30)
            } else { true }
        });
        match pending {
            Some(req) => json!({"seq":req.seq, "scene":req.scene, "at":req.timestamp, "answered":self.answered}),
            None => json!({"seq":0, "answered":self.answered}),
        }
    }
}
