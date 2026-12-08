// Only edit the three native desktop appearance preferences. No CDP or app patching.
use std::{fs, io::Write, path::{Path, PathBuf}, sync::Mutex};
use std::process::{Command, Stdio};
use tempfile::NamedTempFile;
use toml_edit::{DocumentMut, Item, Table};

const KEYS: [&str; 3] = [
    "appearanceTheme", "appearanceDarkCodeThemeId", "appearanceDarkChromeTheme",
];
const DARK: &str = include_str!("closure-dark.toml");
static LOCK: Mutex<()> = Mutex::new(());
type Result<T> = std::result::Result<T, String>;

fn config_dir() -> Result<PathBuf> {
    let home = std::env::var_os("CODEX_HOME").filter(|s| !s.is_empty()).map(PathBuf::from)
        .or_else(|| std::env::var_os("HOME").map(|s| PathBuf::from(s).join(".codex")))
        .ok_or("找不到 Codex 用户目录")?;
    if !home.is_absolute() { return Err("Codex 用户目录必须是绝对路径".into()); }
    Ok(home)
}

fn read(path: &Path) -> Result<String> {
    let meta = path.symlink_metadata().map_err(|e| format!("读取配置失败：{e}"))?;
    if !meta.is_file() { return Err("配置或备份不是普通文件，已停止修改".into()); }
    fs::read_to_string(path).map_err(|e| e.to_string())
}

fn parse(text: &str) -> Result<DocumentMut> {
    text.parse().map_err(|_| "无法解析主题或 Codex 配置，未覆盖文件".into())
}

fn values(doc: &DocumentMut) -> Result<toml::Table> {
    doc.to_string().parse().map_err(|_| "主题配置格式不正确".into())
}

fn selection(doc: &DocumentMut) -> Result<DocumentMut> {
    let mut selected = DocumentMut::new();
    if let Some(item) = doc.get("desktop") {
        let table = item.as_table_like().ok_or("desktop 配置格式不受支持")?;
        for key in KEYS {
            if let Some(value) = table.get(key) {
                selected.insert(key, value.clone());
            }
        }
    }
    Ok(selected)
}

fn merge(doc: &mut DocumentMut, source: &DocumentMut, remove_empty: bool) -> Result<()> {
    if !doc.contains_key("desktop") {
        doc.insert("desktop", Item::Table(Table::new()));
    }
    let desktop = doc.get_mut("desktop").and_then(Item::as_table_like_mut)
        .ok_or("desktop 配置格式不受支持")?;
    for key in KEYS {
        if let Some(value) = source.get(key) {
            desktop.insert(key, value.clone());
        } else {
            desktop.remove(key);
        }
    }
    if remove_empty && desktop.is_empty() { doc.remove("desktop"); }
    if values(&selection(doc)?)? != values(source)? {
        return Err("无法保留主题字段，已停止写入".into());
    }
    Ok(())
}

fn save(path: &Path, text: &str, original: Option<&str>) -> Result<()> {
    let mut tmp = NamedTempFile::new_in(path.parent().ok_or("缺少配置目录")?)
        .map_err(|e| e.to_string())?;
    tmp.write_all(text.as_bytes()).and_then(|_| tmp.as_file().sync_all())
        .map_err(|e| e.to_string())?;
    if let Some(old) = original {
        if read(path)? != old { return Err("Codex 正在修改配置，请稍后再试".into()); }
        tmp.persist(path).map_err(|e| e.error.to_string())?;
    } else {
        tmp.persist_noclobber(path).map_err(|e| e.error.to_string())?;
    }
    Ok(())
}

fn prepare_import(dark: &DocumentMut) -> Result<String> {
    let palette = values(dark)?;
    let payload = serde_json::json!({
        "variant": "dark",
        "codeThemeId": palette.get("appearanceDarkCodeThemeId"),
        "theme": palette.get("appearanceDarkChromeTheme"),
    });
    let mut copy = Command::new("/usr/bin/pbcopy")
        .env("LC_CTYPE", "UTF-8")
        .stdin(Stdio::piped())
        .spawn().map_err(|e| format!("无法打开剪贴板：{e}"))?;
    let written = copy.stdin.take().ok_or("无法写入剪贴板")?
        .write_all(format!("codex-theme-v1:{payload}").as_bytes());
    let status = copy.wait().map_err(|e| e.to_string())?;
    if written.is_err() || !status.success() {
        return Err("复制失败，请重试。".into());
    }
    let opened = Command::new("/usr/bin/open")
        .args(["-b", "com.openai.codex", "codex://settings"])
        .status().is_ok_and(|s| s.success());
    let prompt = if opened { "主题已复制。" } else { "主题已复制，请按 ⌘, 打开 Codex 设置。" };
    Ok(format!("{prompt}在外观中选择深色主题 → Import theme，粘贴并确认。"))
}

#[tauri::command]
pub fn codex_theme(action: String) -> Result<String> {
    let _guard = LOCK.lock().map_err(|_| "主题操作暂不可用")?;
    let home = config_dir()?;
    let config = home.join("config.toml");
    let backup = home.join("closure-mac-theme-backup.toml");
    let raw = read(&config)?;
    let mut doc = parse(&raw)?;
    let current = selection(&doc)?;
    let dark = parse(DARK)?;
    let applied = values(&current)? == values(&dark)?;
    let mut original = current.clone();
    let mut had_desktop = doc.contains_key("desktop");
    let saved = backup.try_exists().map_err(|e| e.to_string())?;
    if saved {
        let mut snapshot = parse(&read(&backup)?)?;
        had_desktop = snapshot.remove("closureHadDesktop").and_then(|v| v.as_bool())
            .ok_or("无法识别原主题备份，已停止写入")?;
        if snapshot.iter().any(|(k, _)| !KEYS.contains(&k)) {
            return Err("原主题备份包含未知字段，已停止写入".into());
        }
        original = snapshot;
    }
    let unchanged = values(&current)? == values(&original)?;
    // Native import can leave the system/light appearance mode selected.
    let mut imported = values(&dark)?;
    let previous = values(&original)?;
    if let Some(mode) = previous.get("appearanceTheme") {
        imported.insert("appearanceTheme".into(), mode.clone());
    } else {
        imported.remove("appearanceTheme");
    }
    let matches_import = values(&current)? == imported;
    if saved && !applied && !unchanged && !matches_import {
        return Err("Codex 外观已另行修改，已保留现状和原主题备份。".into());
    }
    match action.as_str() {
        "status" => return Ok(if applied && saved { "active" } else if saved { "saved" }
            else if applied { "existing" } else { "ready" }.to_owned()),
        "import" => {
            if !saved && !applied {
                let mut snapshot = original;
                snapshot.insert("closureHadDesktop", toml_edit::value(had_desktop));
                save(&backup, &snapshot.to_string(), None)?;
            }
            prepare_import(&dark)
        }
        "apply" => {
            if applied { return Ok("配置文件已写入可露希尔主题".into()); }
            merge(&mut doc, &dark, false)?;
            if !saved {
                let mut snapshot = original;
                snapshot.insert("closureHadDesktop", toml_edit::value(had_desktop));
                save(&backup, &snapshot.to_string(), None)?;
            }
            save(&config, &doc.to_string(), Some(&raw))?;
            Ok("配置已写入，下次启动 Codex 生效。当前窗口可用「复制并打开设置」导入。".into())
        }
        "restore" => {
            if !saved { return Err("没有可恢复的原主题备份".into()); }
            if !unchanged {
                merge(&mut doc, &original, !had_desktop)?;
                save(&config, &doc.to_string(), Some(&raw))?;
            }
            fs::remove_file(backup).map_err(|_| "原主题已恢复，但未能移除备份")?;
            Ok("已恢复原配置，下次启动 Codex 生效。".into())
        }
        _ => Err("未知主题操作".into()),
    }
}
