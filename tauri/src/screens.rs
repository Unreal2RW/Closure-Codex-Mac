use objc2::MainThreadMarker;
use objc2_app_kit::{NSEvent, NSScreen, NSWindow, NSWindowOcclusionState};
use tauri::WebviewWindow;

// AppKit uses a single point coordinate space even when display scales differ.
pub fn place(window: &WebviewWindow) -> Result<(f64, f64, bool, f64, f64), String> {
    let mtm = MainThreadMarker::new().ok_or("需要在主线程移动桌宠")?;
    let mouse = NSEvent::mouseLocation();
    let screens = NSScreen::screens(mtm);
    for index in 0..screens.count() {
        let screen = screens.objectAtIndex(index);
        let bounds = screen.frame();
        let dx = mouse.x - bounds.origin.x;
        let dy = mouse.y - bounds.origin.y;
        if dx < 0.0 || dy < 0.0 || dx >= bounds.size.width || dy >= bounds.size.height {
            continue;
        }
        let area = screen.visibleFrame();
        let ptr = window.ns_window().map_err(|e| e.to_string())?;
        // Tauri owns this live NSWindow. Borrow only for this main-thread call.
        let native = unsafe { ptr.cast::<NSWindow>().as_ref() }.ok_or("桌宠窗口已关闭")?;
        if native.frame() != area {
            native.setFrame_display(area, true);
        }
        return Ok((
            mouse.x - area.origin.x,
            area.origin.y + area.size.height - mouse.y,
            NSEvent::pressedMouseButtons() & 1 != 0,
            area.size.width,
            area.size.height,
        ));
    }
    Err("指针暂时不在可用屏幕内".into())
}

#[tauri::command]
pub fn drag_sample(window: WebviewWindow) -> Result<(f64, f64, bool, f64, f64), String> {
    place(&window)
}

// Called from the cursor worker. Read the actual borderless window in AppKit
// points, not global pixels from displays with different backing scales.
pub fn cursor_sample(window: &WebviewWindow, interactive: bool) -> Option<(f64, f64, bool)> {
    let (send, receive) = std::sync::mpsc::sync_channel(1);
    let target = window.clone();
    window.run_on_main_thread(move || {
        let Ok(ptr) = target.ns_window() else { return };
        // Tauri owns this NSWindow; the pointer is borrowed on the main thread only.
        let Some(native) = (unsafe { ptr.cast::<NSWindow>().as_ref() }) else { return };
        let visible = native.isVisible()
            && native.occlusionState().contains(NSWindowOcclusionState::Visible);
        let point = native.mouseLocationOutsideOfEventStream();
        let size = native.frame().size;
        let x = point.x;
        let y = size.height - point.y;
        // A screen change can leave the native click-through state out of sync.
        let interactive = interactive && visible;
        if native.ignoresMouseEvents() == interactive {
            native.setIgnoresMouseEvents(!interactive);
        }
        let _ = send.send((x, y, visible));
    }).ok()?;
    receive.recv_timeout(std::time::Duration::from_millis(220)).ok()
}

#[link(name = "CoreGraphics", kind = "framework")]
extern "C" {
    fn CGSessionCopyCurrentDictionary() -> core_foundation_sys::dictionary::CFDictionaryRef;
}

// Query at most once per second. On systems without the lock flag, AppKit
// occlusion and WebKit visibility still suspend the renderer.
pub fn screen_locked() -> bool {
    use core_foundation_sys::{
        base::{CFGetTypeID, CFRelease},
        dictionary::CFDictionaryGetValue,
        number::{CFBooleanGetTypeID, CFBooleanGetValue},
        string::{CFStringCreateWithCString, kCFStringEncodingUTF8},
    };
    // Both Copy/Create references are owned here. The dictionary owns the value.
    unsafe {
        let session = CGSessionCopyCurrentDictionary();
        if session.is_null() { return false; }
        let key = CFStringCreateWithCString(
            std::ptr::null(), c"CGSSessionScreenIsLocked".as_ptr(), kCFStringEncodingUTF8,
        );
        let locked = if key.is_null() {
            false
        } else {
            let value = CFDictionaryGetValue(session, key.cast());
            CFRelease(key.cast());
            !value.is_null() && CFGetTypeID(value) == CFBooleanGetTypeID()
                && CFBooleanGetValue(value.cast())
        };
        CFRelease(session.cast());
        locked
    }
}
