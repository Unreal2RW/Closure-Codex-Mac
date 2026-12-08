const { Channel, invoke } = window.__TAURI__.core
let cursorHandler
let wantsPointer = false
const voiceEpoch = Math.floor(performance.timeOrigin) * 1024
const settingsWindow = location.pathname.endsWith('/settings.html')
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
      return { ...settings(), startupError: '无法读取登录项：' + String(error) }
    }
  },
  setRuntimeSetting: async (key, enabled) => {
    if (key === 'startAtLogin') {
      try {
        startAtLogin = await invoke('login_start', { enabled })
        if (startAtLogin !== enabled) throw new Error('登录项状态未更新')
        return settings()
      } catch (error) { throw new Error(String(error)) }
    }
    if (key !== 'codexLinked') throw new Error('未知设置')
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
