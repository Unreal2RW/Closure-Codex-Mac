import { createPanel } from '/dsh-closure/assets/src/ui/panel.js'
import { settings, saveSettings, loadSettings } from '/dsh-closure/assets/src/core/settings.js'
import { SETTINGS_KEY } from '/dsh-closure/assets/src/core/env.js'

const host = window.closureCompanion
function send(action, properties = {}) {
  host.controls.postMessage({ action, ...properties })
}

const panel = createPanel({
  settings, saveSettings,
  standalone: localStorage.getItem('codexLinked') !== 'true',
  getRuntimeSettings: host.getRuntimeSettings,
  setRuntimeSetting: host.setRuntimeSetting,
  openCodex: host.openCodex,
  quit: host.quit,
  closeSettings: host.closeSettings,
  showUsage: () => send('usage'),
  clickSound: () => send('click'),
  resetPosition: () => send('reset'),
  preview: (name, index) => send('preview', { name, index }),
  previewVoice: async id => send('listen', { id }),
  stopVoicePreview: () => send('stopPreview'),
})

window.addEventListener('storage', event => {
  if (event.key !== SETTINGS_KEY) return
  loadSettings()
  panel.sync()
})
window.addEventListener('keydown', event => {
  if (event.key === 'Escape') host.closeSettings()
})
