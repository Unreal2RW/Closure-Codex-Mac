import { lang } from '../locale.js'
import { SIZE_MIN, SIZE_MAX, OPACITY_MIN } from '../shared/protocol.js'
import { PET_FONT, loadPetFont } from '../core/font.js'

export function createQuickPanel(deps) {
  const { settings, saveSettings, pet, size } = deps
  const panel = document.createElement('div')
  panel.id = 'dsh-closure-pet-settings'
  panel.setAttribute('role', 'dialog')
  panel.setAttribute('aria-label', lang('桌宠快捷设置', 'Quick Settings'))
  panel.hidden = true
  const style = document.createElement('style')
  style.textContent = `
    #dsh-closure-pet-settings {
      position:fixed;z-index:2147482001;width:min(${lang(234, 300)}px,calc(100vw - 16px));
      max-height:calc(100vh - 16px);overflow:auto;box-sizing:border-box;
      pointer-events:auto;user-select:none;padding:10px 13px;border-radius:13px;
      font:13px/1.5 ${PET_FONT};color:#e7eaf3;background:#20212b;
      box-shadow:0 8px 28px #0005;border:1px solid #ffffff24;color-scheme:dark;
    }
    #dsh-closure-pet-settings label {display:flex;align-items:center;gap:8px;min-height:31px}
    #dsh-closure-pet-settings label span {flex:1}
    #dsh-closure-pet-settings output {width:38px;text-align:right;font-variant-numeric:tabular-nums}
    #dsh-closure-pet-settings input {margin:0;accent-color:#8b96ff;cursor:pointer}
    #dsh-closure-pet-settings input[type=range] {width:91px}
    #dsh-closure-pet-settings button {cursor:pointer;font:inherit;color:inherit;background:none;
      border:0;padding:6px 4px;flex:1;white-space:nowrap;border-radius:6px;text-align:left}
    #dsh-closure-pet-settings button:hover {background:#ffffff14}
    #dsh-closure-pet-settings footer {display:flex;gap:5px;margin-top:6px;padding-top:6px;border-top:1px solid #ffffff20}
    #dsh-closure-pet-settings footer button:last-child {width:auto;color:#b8beff;white-space:nowrap}
  `
  document.head.append(style)
  document.body.append(panel)
  const refresh = []
  function row(label, key, min, max) {
    const line = document.createElement('label')
    const title = document.createElement('span')
    const input = document.createElement('input')
    title.textContent = label
    line.append(title, input)
    if (min !== undefined) {
      const value = document.createElement('output')
      line.append(value)
      Object.assign(input, { type: 'range', min, max, step: 0.05 })
      refresh.push(() => {
        input.value = settings[key]
        value.textContent = Math.round(settings[key] * 100) + '%'
      })
    } else {
      input.type = 'checkbox'
      refresh.push(() => { input.checked = settings[key] })
    }
    input.addEventListener('input', () => {
      settings[key] = input.type === 'range' ? input.valueAsNumber : input.checked
      saveSettings(false)
      if (key === 'size') { deps.layout(); deps.repositionForAnchor() }
      if (key === 'opacity') deps.applyOpacity()
      if (key === 'voice') deps.updateVoice()
      if (key === 'bubble' && !settings.bubble) deps.hideBubble()
      if (key === 'lowPower') deps.wakeInteraction()
      if (key === 'sound' && settings.sound) {
        deps.audioEnsure()
        deps.loadSounds()
        deps.playSound('click')
      }
      sync()
    })
    input.addEventListener('change', position)
    panel.append(line)
  }
  row(lang('大小', 'Size'), 'size', SIZE_MIN, SIZE_MAX)
  row(lang('透明度', 'Opacity'), 'opacity', OPACITY_MIN, 1)
  row(lang('气泡', 'Bubbles'), 'bubble')
  row(lang('音效', 'Sound effects'), 'sound')
  row(lang('角色配音', 'Character voice'), 'voice')
  row(lang('低功耗模式', 'Low Power Mode'), 'lowPower')
  const footer = document.createElement('footer')
  const notice = document.createElement('div')
  function button(label, action) {
    const el = document.createElement('button')
    el.textContent = label
    el.addEventListener('click', action)
    footer.append(el)
  }
  button(lang('完成', 'Done'), close)
  if (!deps.standalone) button(lang('查看用量', 'Usage'), () => {
    if (settings.bubble) deps.showUsage()
    else notice.textContent = lang('请先开启气泡。', 'Enable bubbles first.')
  })
  button(lang('完整设置…', 'All Settings…'), async () => {
    try { await window.closureCompanion.openSettings(); close() }
    catch (error) { notice.textContent = String(error) }
  })
  panel.append(footer, notice)
  function sync() {
    for (const update of refresh) update()
    notice.textContent = ''
  }
  function position() {
    if (panel.hidden || !pet.pos) return
    const { w, h } = size()
    const left = pet.pos.x + (w - panel.offsetWidth) / 2
    const above = pet.pos.y - panel.offsetHeight - 8
    const top = above >= 8 ? above : pet.pos.y + h + 8
    panel.style.left = Math.max(8, Math.min(left, innerWidth - panel.offsetWidth - 8)) + 'px'
    panel.style.top = Math.max(8, Math.min(top, innerHeight - panel.offsetHeight - 8)) + 'px'
  }
  function close() { panel.hidden = true }
  function open() {
    sync()
    panel.hidden = false
    position()
    loadPetFont().then(position)
  }
  window.addEventListener('resize', position)
  return {
    open, close, sync, isOpen: () => !panel.hidden,
    contains: target => !!target && panel.contains(target),
    dispose() { window.removeEventListener('resize', position); panel.remove(); style.remove() },
  }
}
