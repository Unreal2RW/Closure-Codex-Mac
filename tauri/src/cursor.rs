use std::{
    sync::{Arc, Mutex},
    thread,
    time::{Duration, Instant},
};

use serde::Serialize;
use tauri::{ipc::Channel, State, WebviewWindow};

const MOVING: Duration = Duration::from_millis(20);
const STATIONARY: Duration = Duration::from_millis(50);
const SUSPENDED: Duration = Duration::from_millis(500);
const REPLY_LIMIT: Duration = Duration::from_millis(220);

#[derive(Clone, Default)]
pub struct Cursor(Arc<Mutex<CursorState>>);

#[derive(Default)]
struct CursorState {
    next_sequence: u32,
    pending: Option<(u32, Instant)>,
    reply: Option<bool>,
    low_power: bool,
    generation: u32,
}

#[derive(Clone, Serialize)]
pub struct Sample {
    suspended: bool,
    x: f64,
    y: f64,
    sequence: u32,
}

#[tauri::command]
pub fn cursor_result(
    cursor: State<'_, Cursor>, sequence: u32, interactive: bool, low_power: bool,
) {
    let mut state = cursor.0.lock().unwrap();
    if let Some((pending, sent)) = state.pending {
        if sequence == pending {
            state.low_power = low_power;
            state.pending = None;
            state.reply = Some(interactive && sent.elapsed() < REPLY_LIMIT);
        }
    }
}

impl Cursor {
    pub fn start(&self, window: WebviewWindow, channel: Channel<Sample>) {
        let mut state = self.0.lock().unwrap();
        state.generation = state.generation.wrapping_add(1);
        let generation = state.generation;
        state.pending = None;
        state.reply = None;
        drop(state);
        let state = self.0.clone();
        thread::spawn(move || {
            let mut interactive = false;
            let mut suspended = false;
            let mut previous = None;
            let mut last_motion = Instant::now();
            let mut last_sent = Instant::now();
            let mut check_lock = Instant::now();
            let mut locked = false;
            loop {
                if Instant::now() >= check_lock {
                    locked = crate::screens::screen_locked();
                    check_lock = Instant::now() + Duration::from_secs(1);
                }
                let (reply, can_sample, low_power) = {
                    let mut state = state.lock().unwrap();
                    if state.generation != generation {
                        return;
                    }
                    if state
                        .pending
                        .is_some_and(|(_, sent)| sent.elapsed() >= REPLY_LIMIT)
                    {
                        state.pending = None;
                        state.reply = Some(false);
                    }
                    (state.reply.take(), state.pending.is_none(), state.low_power)
                };
                if let Some(reply) = reply {
                    interactive = reply;
                }
                if can_sample {
                    let point = if locked {
                        Some((0.0, 0.0, false))
                    } else {
                        crate::screens::cursor_sample(&window, interactive)
                    };
                    let Some((x, y, visible)) = point else {
                        if window.is_visible().is_err() { break; }
                        thread::sleep(STATIONARY);
                        continue;
                    };
                    if !visible {
                        if !suspended {
                            interactive = false;
                            previous = None;
                            suspended = true;
                            let _ = window.set_ignore_cursor_events(true);
                            if channel.send(Sample { suspended: true, x, y, sequence: 0 }).is_err() {
                                break;
                            }
                        }
                        thread::sleep(SUSPENDED);
                        continue;
                    }
                    suspended = false;
                    let moved = previous != Some((x, y));
                    if moved { last_motion = Instant::now(); }
                    // A stationary pointer still needs periodic hit testing when the
                    // panel closes, the pet resizes or moves under the pointer.
                    if moved || interactive || last_sent.elapsed() >= Duration::from_millis(300) {
                        let mut state = state.lock().unwrap();
                        if state.generation != generation { return; }
                        let sequence = state.next_sequence;
                        state.next_sequence = sequence.wrapping_add(1);
                        last_sent = Instant::now();
                        previous = Some((x, y));
                        state.pending = Some((sequence, last_sent));
                        drop(state);
                        if channel.send(Sample { suspended: false, x, y, sequence }).is_err() {
                            break;
                        }
                    }
                }
                let moving = last_motion.elapsed() < Duration::from_millis(350);
                thread::sleep(if moving || !low_power { MOVING } else { STATIONARY });
            }
            if state.lock().unwrap().generation == generation {
                let _ = window.set_ignore_cursor_events(true);
            }
        });
    }
}
