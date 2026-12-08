# Closure for Mac

**简体中文** · [English](README.md)

[Closure-Codex](https://github.com/OndoP3901/Closure-Codex) 的个人 macOS 移植版。可露希尔可以在桌面上跨屏拖动、播放动画和四种语言的配音。开启 Codex 联动后，她会在任务完成、需要回答问题或等待授权时提醒你。没有 Codex 也能单独使用。

## 切换语言

首次启动读取 macOS 首选语言。简体中文和繁体中文都使用简体中文界面，英文和其他语言使用英文界面。选择会保存在本机。

- **界面与字幕**　菜单栏机器人 → 设置 → 通用 → 界面语言。在英文界面中选择 **Settings → General → Interface language → 简体中文**。切换后设置窗口与桌宠自动重新加载。
- **配音**　设置 → 声音与配音 → 配音语言。普通话、日语、英语、韩语独立于界面设置。卫戍协议只有中日音频，选择英韩配音时沿用普通话回退。
- **英文台词**　干员台词按 [PRTS 语音编号](https://prts.wiki/w/可露希尔/语音记录)对应 [Arknights Terra Wiki 英文文本](https://arknights.wiki.gg/wiki/Closure/Dialogue)。卫戍协议的 19 条字幕为本项目译文。

## 开始使用

打开随本地项目提供的 `Closure for Mac.app`。应用常驻顶部菜单栏。若找不到角色，把指针移到目标屏幕，从机器人菜单选择「显示桌宠」。

| 操作 | 入口 |
| --- | --- |
| 移动角色 | 按住角色拖动，可跨屏移动。透明区域允许点击下方窗口。 |
| 调整常用选项 | 右键角色，调整大小、透明度、气泡、音效、配音或低功耗模式。 |
| 打开完整设置 | 菜单栏机器人 → 设置，或右键角色 → 完整设置。可配置联动、主题、镜像、帧率、配音语言和表情预览。修改自动保存。 |
| 登录时启动 | 先将应用放在固定位置，再在完整设置中开启。移动应用前先关闭自启。 |
| 暂时隐藏或退出 | 使用菜单栏的「隐藏桌宠」或「退出」。 |

低功耗模式默认关闭，使用固定帧率。已保存的选择会保留。开启低功耗模式后，互动时默认上限为 60 FPS，工作及特殊动画上限为 30 FPS，待机目标为 15 FPS，持续空闲一分钟后降至 8 FPS。隐藏或锁屏时两种模式都会暂停主动画和会话轮询。

## Codex 联动与隐私

在完整设置的「通用」中开启联动。默认关闭。桌宠在本机读取 `$CODEX_HOME/sessions`（默认 `~/.codex/sessions`）中的 rollout JSONL 日志。日志可能包含对话正文，前端接收状态、计数与用量。关闭联动后停止轮询。

- **任务和工具**　任务开始和结束会触发反馈。工具成功时播放开心动画，不播放成功语音。工具失败有单独反馈。
- **提问和授权**　开启气泡和配音后，结构化请求会显示持续气泡并播放一次提醒。回答后有语音，取消或收到结果后清除等待气泡。普通文本问句不会触发。桌宠不会代答或批准请求。
- **用量与额度**　显示日志里的 Token 用量和带时间戳的额度快照。数据可能延迟，缺少基准时会省略本轮用量。

**会话限制**　桌宠跟随最近写入日志的会话。仅切换聊天窗口不会触发跟随。对于未写入 JSONL 的 Project 聊天，桌宠还会通过系统 sqlite3 只读查询同一 Codex 目录下的 `sqlite/codex.db`。只使用项目聊天标识、时间和活动状态，不读取数据库中的标题或正文。检测到活跃记录时显示工作状态，检测到目录更新或活动结束时，沿用普通会话的完成动画、气泡和语音，遵循当前配音和气泡设置。这些元数据无法判断成功、失败、授权或用量。目录同步可能延迟或误报，数据库不可用时仍保留 JSONL 联动。若日志只记录了额外权限申请，五秒未收到结果时可能出现推测性提醒，耗时命令也可能触发。

## 可露希尔深色主题

- **手动导入**　在完整设置中选择「复制并打开设置」，或复制 [Closure-Dark-Mac.txt](themes/Closure-Dark-Mac.txt) 的内容。在 Codex 外观设置中选择深色主题，点击 Import theme，粘贴并确认。复制会覆盖剪贴板。
- **写入或恢复**　在完整设置中选择「写入主题」或「恢复原主题」，保存工作后完全退出并重新打开 Codex。「已写入」只表示配置已保存。

写入功能会修改 `$CODEX_HOME/config.toml` 中 `desktop` 下的 `appearanceTheme`、`appearanceDarkChromeTheme` 和 `appearanceDarkCodeThemeId`。原值保存在同目录的 `closure-mac-theme-backup.toml`，恢复后删除。若手动改过这些字段，桌宠会停止覆盖并保留备份。请勿用这份局部备份替换整个配置文件。

## 从源码运行

需要 macOS、Xcode Command Line Tools 和稳定版 Rust。首次构建可能需要下载依赖。从仓库根目录运行以下命令。

```sh
cd tauri
cargo run --release
```

排查联动时，先退出已运行的桌宠，在同一目录改用 `cargo logs`。该别名只为本次运行开启详细日志。日常运行默认隐藏联动和工具计数，仍输出错误。排查项目聊天时关注 `[Project]` 日志中的「开始」「已停止活动」「目录更新」或「本地目录暂不可用」。

## 打包独立应用

本机外层目录包含同名源码仓库、`Build.command` 和作为模板的 `Closure for Mac.app`。退出桌宠后双击脚本。脚本在外层临时目录完成编译产物装配、本地签名和透明 Finder 图标设置，成功后直接替换与脚本同级的 `Closure for Mac.app`，不保留旧版或时间戳目录。

仅有源码时，可在 `tauri/` 下使用 Tauri CLI 2 生成基础应用包。此方式不包含外层脚本设置 Finder 自定义图标的步骤。

```sh
cargo install tauri-cli --version '^2' --locked
cargo tauri build --bundles app
```

输出路径为 `target/release/bundle/macos/Closure for Mac.app`。本项目使用 macOS 私有透明窗口 API，面向个人本机使用。

## 源码导航

- [tauri/src](tauri/src/) 包含窗口、跨屏拖动、音频、会话解析与主题配置。
- [tauri/frontend](tauri/frontend/) 包含桌宠界面与设置窗口。[build.rs](tauri/build.rs) 在构建时组装前端资源。
- [shared/companion](shared/companion/) 保存前端桥接代码及上游角色、声音、字体和运行时。
- [tauri/icons](tauri/icons/) 保存黑色应用图标、白色菜单栏模板和 Finder 图标脚本。

代码、素材及依赖的来源见[第三方声明](THIRD-PARTY-NOTICES.md)。
