const { Channel, invoke: nativeInvoke } = window.__TAURI__.core
const uiPreference = localStorage.getItem('closure.uiLanguage')
const englishUI = (uiPreference || window.__closureLocale || 'en') !== 'zh'
if (!uiPreference) localStorage.setItem('closure.uiLanguage', englishUI ? 'en' : 'zh')
document.documentElement.lang = englishUI ? 'en' : 'zh-CN'
const messages = {
  '无法打开 Codex，请确认应用已安装': 'Could not open Codex. Check that it is installed.',
  '找不到 Codex 用户目录': 'Could not find the Codex user directory.',
  'Codex 用户目录必须是绝对路径': 'The Codex user directory must use an absolute path.',
  '读取配置失败：': 'Could not read configuration: ',
  '配置或备份不是普通文件，已停止修改': 'The configuration or backup is not a regular file. No changes were made.',
  '无法解析主题或 Codex 配置，未覆盖文件': 'Could not parse the theme or Codex configuration. No files were overwritten.',
  '主题配置格式不正确': 'Invalid theme format.',
  'desktop 配置格式不受支持': 'Unsupported desktop configuration format.',
  '无法保留主题字段，已停止写入': 'Could not preserve theme fields. No changes were made.',
  '缺少配置目录': 'Missing configuration directory.',
  'Codex 正在修改配置，请稍后再试': 'Codex is updating its configuration. Try again shortly.',
  '无法打开剪贴板：': 'Could not access the clipboard: ',
  '无法写入剪贴板': 'Could not write to the clipboard.',
  '复制失败，请重试。': 'Copy failed. Try again.',
  '主题已复制。': 'Theme copied. ',
  '主题已复制，请按 ⌘, 打开 Codex 设置。': 'Theme copied. Press ⌘, to open Codex settings. ',
  '在外观中选择深色主题 → Import theme，粘贴并确认。': 'In Appearance, select the dark theme, choose Import theme, paste, then confirm.',
  '主题操作暂不可用': 'Theme controls are temporarily unavailable.',
  '无法识别原主题备份，已停止写入': 'Unrecognized theme backup. No changes were made.',
  '原主题备份包含未知字段，已停止写入': 'Unknown fields in the backup. No changes were made.',
  'Codex 外观已另行修改，已保留现状和原主题备份。': 'Appearance changed in Codex. Your settings and backup were preserved.',
  '配置文件已写入可露希尔主题': 'Closure theme already saved.',
  '配置已写入，下次启动 Codex 生效。当前窗口可用「复制并打开设置」导入。': 'Saved. Restart Codex to apply, or use Copy & Open Settings to import now.',
  '没有可恢复的原主题备份': 'No previous theme to restore.',
  '原主题已恢复，但未能移除备份': 'Theme restored, but the backup could not be removed.',
  '已恢复原配置，下次启动 Codex 生效。': 'Original theme restored. Restart Codex to apply.',
  '未知主题操作': 'Unknown theme action.',
  '无效的设置窗口': 'Invalid settings window.',
  '会话监听不可用': 'Chat monitoring is unavailable.',
}
function localized(value) {
  if (!englishUI || typeof value !== 'string') return value
  for (const [key, text] of Object.entries(messages)) value = value.replace(key, text)
  return value
}
async function invoke(command, args) {
  try { return localized(await nativeInvoke(command, args)) }
  catch (error) { throw localized(error) }
}

let cursorHandler
let wantsPointer = false
const voiceEpoch = Math.floor(performance.timeOrigin) * 1024
const settingsWindow = location.pathname.endsWith('/settings.html')
if (englishUI) {
  document.title = settingsWindow ? 'Closure Settings' : 'Closure for Mac'
  if (settingsWindow) {
    document.querySelector('nav').setAttribute('aria-label', 'Settings categories')
    const tabs = {general: 'General', appearance: 'Appearance', sound: 'Audio', preview: 'Animations'}
    for (const tab of document.querySelectorAll('nav button')) tab.textContent = tabs[tab.dataset.section]
  }
}
invoke('set_ui_language', { english: englishUI }).catch(console.error)
window.addEventListener('storage', event => {
  if (event.key === 'closure.uiLanguage' && (event.newValue !== 'zh') !== englishUI) location.reload()
})
// Keep the pet usable on older WKWebView versions without BroadcastChannel.
function controlChannel() {
  const key = 'closure-settings-v1'
  if (typeof BroadcastChannel === 'function') return new BroadcastChannel(key)
  const channel = new EventTarget()
  channel.postMessage = data => {
    localStorage.setItem(key, JSON.stringify(data))
    localStorage.removeItem(key)
  }
  window.addEventListener('storage', event => {
    if (event.key === key && event.newValue) {
      channel.dispatchEvent(new MessageEvent('message', { data: JSON.parse(event.newValue) }))
    }
  })
  return channel
}
const controls = controlChannel()
const linked = localStorage.getItem('codexLinked') === 'true'
let connected = false
let startAtLogin = false
function settings() {
  return { ok: true, startAtLogin, codexLinked: linked, integrations: { codex: { status: connected ? 'connected' : 'waiting' } } }
}

window.closureCompanion = {
  suspended: false,
  controls,
  openSettings: () => invoke('open_settings'),
  closeSettings: () => invoke('close_settings'),
  dragSample: () => invoke('drag_sample'),
  onCursor: (callback) => { cursorHandler = callback },
  setInteractive: (enabled) => { wantsPointer = enabled },
  codexTheme: action => invoke('codex_theme', { action }),
  openCodex: () => invoke('open_codex'),
  quit: () => invoke('quit'),
  getLinkedState: async () => {
    if (!linked) return null
    const state = await invoke('linked_state')
    const following = state.closureCompanion.following
    if (connected !== following) controls.postMessage({ connected: following })
    connected = following
    return state
  },
  getRuntimeSettings: async () => {
    try {
      startAtLogin = await invoke('login_start', { enabled: null })
      return settings()
    } catch (error) {
      return { ...settings(), startupError: (englishUI ? 'Could not read login items: ' : '无法读取登录项：') + String(error) }
    }
  },
  setRuntimeSetting: async (key, enabled) => {
    if (key === 'startAtLogin') {
      try {
        startAtLogin = await invoke('login_start', { enabled })
        if (startAtLogin !== enabled) throw new Error((englishUI ? 'Login item was not updated.' : '登录项状态未更新'))
        return settings()
      } catch (error) { throw new Error(String(error)) }
    }
    if (key !== 'codexLinked') throw new Error((englishUI ? 'Unknown setting' : '未知设置'))
    localStorage.setItem(key, String(enabled))
    setTimeout(() => location.reload(), 0)
    return { ...settings(), codexLinked: enabled }
  },
  nativeVoice: {
    play: (language, id, volume, request) => invoke('play_voice', { language, id, volume, request: voiceEpoch + request }),
    stop: (request) => invoke('stop_voice', { request: voiceEpoch + request }),
    setVolume: (volume, request) => invoke('voice_volume', { volume, request: voiceEpoch + request }),
  },
}

controls.addEventListener('message', ({ data }) => {
  if (settingsWindow && typeof data.connected === 'boolean') connected = data.connected
  if (!settingsWindow && data.action === 'status') controls.postMessage({ connected })
})
window.addEventListener('storage', event => {
  if (event.key === 'codexLinked' && linked !== (event.newValue === 'true')) location.reload()
})

if (settingsWindow) controls.postMessage({ action: 'status' })
else startPet()

function startPet() {
  const cursor = new Channel()
  cursor.onmessage = ({ x, y, sequence, suspended }) => {
    if (window.closureCompanion.suspended !== suspended) {
      window.closureCompanion.suspended = suspended
      window.dispatchEvent(new Event('closure-visibility'))
    }
    if (suspended) return
    const point = { x, y }
    if (!point) return
    try {
      cursorHandler?.(point)
    } finally {
      const lowPower = window.__dshClosurePet?.lowPower ?? false
      invoke('cursor_result', { sequence, interactive: wantsPointer, lowPower }).catch(console.error)
    }
  }
  
  let startupError = ''
  window.addEventListener('error', event => {
    startupError = event.message || event.target?.src || startupError
  }, true)
  const deadline = performance.now() + 45000
  const waitForPet = setInterval(() => {
    const pet = window.__dshClosurePet
    if (pet?.phase === 'failed' || (pet?.phase !== 'running' && performance.now() > deadline)) {
      clearInterval(waitForPet)
      invoke('frontend_failed', { message: pet?.error || startupError || "桌宠启动超时，请检查前端资源" }).catch(console.error)
    } else if (pet?.phase === 'running') {
      clearInterval(waitForPet)
      invoke('frontend_ready').then(() => invoke('start_cursor', { channel: cursor, linked })).catch(error => invoke('frontend_failed', { message: String(error) }))
    }
  }, 50)
}
