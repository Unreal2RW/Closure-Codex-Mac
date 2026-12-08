mod theme;
mod attention;
mod audio;
mod cursor;
mod screens;
mod codex;

use std::sync::atomic::{AtomicBool, Ordering};
use cursor::{Cursor, Sample};
use tauri::{ipc::Channel, AppHandle, Manager, State, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

#[derive(Default)]
struct Ready(AtomicBool);

fn reveal_pet(app: &AppHandle) {
    let Some(window) = app.get_webview_window("pet") else {
        return;
    };
    let target = window.clone();
    let _ = window.run_on_main_thread(move || {
        let _ = screens::place(&target);
    });
    if app.state::<Ready>().0.load(Ordering::Acquire) {
        let _ = window.show();
    }
}

#[tauri::command]
fn login_start(app: AppHandle, enabled: Option<bool>) -> Result<bool, String> {
    use tauri_plugin_autostart::ManagerExt;
    let login = app.autolaunch();
    if let Some(enable) = enabled {
        let result = if enable { login.enable() } else { login.disable() };
        result.map_err(|e| e.to_string())?;
    }
    login.is_enabled().map_err(|e| e.to_string())
}

#[tauri::command]
fn open_codex() -> Result<(), String> {
    let status = std::process::Command::new("/usr/bin/open")
        .args(["-a", "Codex"]).status().map_err(|e| e.to_string())?;
    if status.success() { Ok(()) } else { Err("无法打开 Codex，请确认应用已安装".into()) }
}

#[tauri::command]
async fn open_settings(app: AppHandle) -> Result<(), String> {
    let settings = match app.get_webview_window("settings") {
        Some(window) => window,
        None => WebviewWindowBuilder::new(
            &app, "settings", WebviewUrl::App("settings.html".into()),
        )
        .initialization_script(initial_locale_script())
        .title("Closure Settings")
        .inner_size(560.0, 670.0)
        .min_inner_size(460.0, 420.0)
        .center()
        .on_new_window(|_, _| tauri::webview::NewWindowResponse::Deny)
        .on_navigation(|url| url.scheme() == "tauri" && url.host_str() == Some("localhost"))
        .build().map_err(|error| error.to_string())?,
    };
    settings.unminimize().map_err(|error| error.to_string())?;
    settings.show().map_err(|error| error.to_string())?;
    settings.set_focus().map_err(|error| error.to_string())
}

#[tauri::command]
fn close_settings(window: WebviewWindow) -> Result<(), String> {
    if window.label() != "settings" { return Err("无效的设置窗口".into()); }
    window.close().map_err(|error| error.to_string())
}

fn tray_action(app: &AppHandle, id: &str) {
    match id {
        "settings" => {
            let handle = app.clone();
            tauri::async_runtime::spawn(async move {
                if let Err(error) = open_settings(handle).await {
                    eprintln!("设置窗口打开失败：{error}");
                }
            });
        }
        "show-pet" => reveal_pet(app),
        "open-codex" => {
            if let Err(error) = open_codex() { eprintln!("{error}"); }
        }
        "hide-pet" => {
            if let Some(window) = app.get_webview_window("pet") { let _ = window.hide(); }
        }
        "quit-pet" => app.exit(0),
        _ => {}
    }
}

// WKWebView may expose the bundle language rather than the user's first preference.
fn initial_locale_script() -> &'static str {
    use core_foundation_sys::{
        array::{CFArrayGetCount, CFArrayGetValueAtIndex},
        base::CFRelease, locale::CFLocaleCopyPreferredLanguages,
        string::{CFStringGetCString, kCFStringEncodingUTF8},
    };
    // SAFETY: the copied array owns the language strings until CFRelease below.
    let chinese = unsafe {
        let languages = CFLocaleCopyPreferredLanguages();
        if languages.is_null() {
            false
        } else {
            let mut buf = [0i8; 128];
            let zh = CFArrayGetCount(languages) > 0 && {
                let first = CFArrayGetValueAtIndex(languages, 0);
                !first.is_null() && CFStringGetCString(first.cast(), buf.as_mut_ptr(),
                    buf.len() as _, kCFStringEncodingUTF8) != 0 && {
                    let tag = std::ffi::CStr::from_ptr(buf.as_ptr()).to_string_lossy();
                    matches!(tag.split(['-', '_']).next(), Some("zh" | "yue" | "cmn"))
                }
            };
            CFRelease(languages.cast());
            zh
        }
    };
    if chinese { "window.__closureLocale = 'zh';" } else { "window.__closureLocale = 'en';" }
}

struct TrayLabels([tauri::menu::MenuItem<tauri::Wry>; 5]);

#[tauri::command]
async fn set_ui_language(app: AppHandle, english: bool) -> Result<(), String> {
    let labels = if english {
        ["Show Closure", "Hide Closure", "Open Codex", "Settings…", "Quit Closure"]
    } else {
        ["显示桌宠", "隐藏桌宠", "打开 Codex", "设置…", "退出"]
    };
    let items = app.state::<TrayLabels>();
    for (item, label) in items.0.iter().zip(labels) {
        item.set_text(label).map_err(|e| e.to_string())?;
    }
    if let Some(tray) = app.tray_by_id("pet") {
        tray.set_tooltip(Some(if english { "Closure for Mac" } else { "可露希尔 · 桌宠" }))
            .map_err(|e| e.to_string())?;
    }
    for (id, title) in [("pet", "Closure"), ("settings", "Closure Settings")] {
        if let Some(window) = app.get_webview_window(id) {
            let zh = if id == "pet" { "可露希尔" } else { "可露希尔 · 设置" };
            window.set_title(if english { title } else { zh }).map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

fn create_tray(app: &AppHandle) -> tauri::Result<()> {
    use tauri::{
        menu::{Menu, MenuItem},
        tray::TrayIconBuilder,
    };
    let show = MenuItem::with_id(app, "show-pet", "显示桌宠", true, None::<&str>)?;
    let hide = MenuItem::with_id(app, "hide-pet", "隐藏桌宠", true, None::<&str>)?;
    let codex = MenuItem::with_id(app, "open-codex", "打开 Codex", true, None::<&str>)?;
    let settings = MenuItem::with_id(app, "settings", "设置…", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit-pet", "退出", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&show, &hide, &codex, &settings, &quit])?;
    let tray = TrayIconBuilder::with_id("pet")
        .icon_templated(tauri::image::Image::from_bytes(include_bytes!("../icons/closure-tray.png"))?)
        .tooltip("可露希尔 · 桌宠")
        .menu(&menu)
        .on_menu_event(|app, event| tray_action(app, event.id.as_ref()));
    tray.build(app)?;
    app.manage(TrayLabels([show, hide, codex, settings, quit]));
    Ok(())
}

#[tauri::command]
fn frontend_ready(
    window: WebviewWindow,
    ready: State<'_, Ready>,
) -> Result<(), String> {
    window
        .set_ignore_cursor_events(true)
        .map_err(|error| error.to_string())?;
    ready.0.store(true, Ordering::Release);
    window.show().map_err(|error| error.to_string())?;
    Ok(())
}

#[tauri::command]
fn start_cursor(
    window: WebviewWindow, cursor: State<'_, Cursor>, channel: Channel<Sample>,
    monitor: State<'_, codex::Monitor>, linked: bool,
) {
    if !linked { monitor.disconnect(); }
    cursor.start(window, channel);
}


#[tauri::command]
fn frontend_failed(app: AppHandle, message: String) {
    eprintln!("桌宠启动失败：{message}");
    app.exit(1);
}

#[tauri::command]
fn quit(app: AppHandle) {
    app.exit(0);
}

fn create_window(app: &AppHandle) -> tauri::Result<()> {
    let window = WebviewWindowBuilder::new(app, "pet", WebviewUrl::App("index.html".into()))
        .initialization_script(initial_locale_script())
        .title("Closure")
        .visible(true)
        .focused(false)
        .focusable(false)
        .decorations(false)
        .shadow(false)
        .resizable(false)
        .always_on_top(true)
        .visible_on_all_workspaces(true)
        .transparent(true)
        .on_new_window(|_, _| tauri::webview::NewWindowResponse::Deny)
        .on_navigation(|url| url.scheme() == "tauri" && url.host_str() == Some("localhost"))
        .build()?;
    window.set_ignore_cursor_events(true)?;
    if let Err(error) = screens::place(&window) {
        eprintln!("显示器定位失败：{error}");
    }
    Ok(())
}

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _, _| reveal_pet(app)))
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            None,
        ))
        .manage(Cursor::default())
        .manage(Ready::default())
        .manage(codex::Monitor::default())
        .setup(|app| {
            app.set_activation_policy(tauri::ActivationPolicy::Accessory);
            app.manage(audio::Audio::start(app.handle().clone()));
            create_tray(app.handle())?;
            create_window(app.handle())?;
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            set_ui_language, open_settings, close_settings, theme::codex_theme, screens::drag_sample, login_start, open_codex, frontend_ready, frontend_failed, start_cursor, cursor::cursor_result,
            codex::linked_state, audio::play_voice, audio::stop_voice, audio::voice_volume, quit,
        ])
        .run(tauri::generate_context!())
        .expect("启动可露希尔失败");
}
