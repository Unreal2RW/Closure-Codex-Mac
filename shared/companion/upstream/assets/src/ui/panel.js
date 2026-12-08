import { lang } from '../locale.js'
// Full settings window. The pet webview owns rendering and audio.
import { SIZE_MIN, SIZE_MAX, FPS_MIN, FPS_MAX, BUBBLE_FONT_MIN, BUBBLE_FONT_MAX, BUBBLE_SCALE_MIN, BUBBLE_SCALE_MAX, VOICE_LANGUAGES } from '../shared/protocol.js'
import { createVoiceQueues } from './voice-queues.js'

export function createPanel(deps) {
  var settings = deps.settings
  var saveSettings = deps.saveSettings
  const panel = document.createElement('main')
  panel.id = 'dsh-closure-pet-settings'
  document.body.appendChild(panel)
  const sections = new Map()
  for (const tab of document.querySelectorAll('nav button')) {
    const section = document.createElement('section')
    section.setAttribute('aria-label', tab.textContent)
    sections.set(tab.dataset.section, section)
    panel.appendChild(section)
    tab.addEventListener('click', () => {
      for (const [name, page] of sections) page.hidden = name !== tab.dataset.section
      for (const button of document.querySelectorAll('nav button')) {
        button.setAttribute('aria-pressed', String(button === tab))
      }
      if (tab.dataset.section !== 'sound') deps.stopVoicePreview()
      window.scrollTo(0, 0)
    })
  }
  document.querySelector('nav button').click()
  function buildPanel() {
    let page = sections.get('general')
    function row(label) {
      var el = document.createElement('div')
      el.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:10px;margin:4px 0'
      el.className = 'setting-row'
      var name = document.createElement('span')
      name.textContent = label
      name.style.cssText = 'color:#aab2c8'
      el.appendChild(name)
      page.appendChild(el)
      return el
    }

    const uiLabel = lang('界面语言', 'Interface language')
    const picker = document.createElement('select')
    picker.setAttribute('aria-label', uiLabel)
    picker.add(new Option('English', 'en'))
    picker.add(new Option('简体中文', 'zh'))
    picker.value = lang('zh', 'en')
    picker.onchange = () => {
      deps.stopVoicePreview()
      localStorage.setItem('closure.uiLanguage', picker.value)
      location.reload()
    }
    row(uiLabel).appendChild(picker)

    function actionButton(label, handler) {
      const button = document.createElement('button')
      button.type = 'button'
      button.textContent = label
      button.style.cssText = 'padding:5px 8px;border-radius:7px;border:1px solid rgba(255,255,255,.18);' +
        'background:rgba(255,255,255,.06);color:#dfe4f0;font:inherit;cursor:pointer'
      button.addEventListener('click', handler)
      return button
    }

    const agents = [['codex', 'Codex']]
    const runtimeControls = {}
    let refreshTheme = null
    const agentRows = new Map()
    let busy = false
    const runtimeStatus = document.createElement('div')
    runtimeStatus.setAttribute('role', 'status')
    runtimeStatus.style.cssText = 'color:#ffb8c9;max-width:260px;white-space:pre-wrap;overflow-wrap:anywhere;user-select:text'
    function disableRuntime(disabled) {
      busy = disabled
      for (const input of Object.values(runtimeControls)) input.disabled = disabled
      for (const { button } of agentRows.values()) if (button) button.disabled = disabled
    }
    function syncRuntime(value, announce = true) {
      for (const [key, input] of Object.entries(runtimeControls)) input.checked = value[key] === true
      for (const [agent, { name, status }] of agentRows) {
        const connected = value.integrations?.[agent]?.status === 'connected'
        status.textContent = name + lang('：', ': ') + (!value.codexLinked ? lang('联动已关闭', 'Off') : connected ? lang('已读取会话', 'Connected') : lang('等待会话', 'Waiting for a chat'))
      }
      if (announce) runtimeStatus.textContent = value.startupError || ''
    }
    async function refreshRuntime(passive = false) {
      if (!deps.getRuntimeSettings || busy) return
      if (!passive) {
        disableRuntime(true)
        refreshTheme?.()
      }
      try {
        const value = await deps.getRuntimeSettings()
        if (!value) throw new Error('No settings')
        if (!passive || !busy) syncRuntime(value, !passive)
      } catch {
        if (!passive) runtimeStatus.textContent = lang('设置未读取，请重新打开菜单。', 'Could not load settings. Reopen the menu.')
      } finally {
        if (!passive) disableRuntime(false)
      }
    }
    if (deps.setRuntimeSetting) {
      const toggles = agents.map(([agent, name]) => [agent + 'Linked', name + lang(' 联动（读取本地会话）', ' integration (read local chats)')])
      toggles.push(['startAtLogin', lang('登录时启动', 'Launch at login')])
      for (const [key, label] of toggles) {
        const settingRow = row(label)
        const checkbox = document.createElement('input')
        checkbox.type = 'checkbox'
        checkbox.checked = key === 'codexLinked' && !deps.standalone
        checkbox.setAttribute('aria-label', label)
        runtimeControls[key] = checkbox
        checkbox.addEventListener('change', async () => {
          const previous = !checkbox.checked
          disableRuntime(true)
          runtimeStatus.textContent = ''
          try {
            const result = await deps.setRuntimeSetting(key, checkbox.checked)
            if (!result?.ok) throw new Error(result?.error || lang('设置未保存，请重试。', 'Could not save settings. Try again.'))
            syncRuntime(result)
          } catch (error) {
            checkbox.checked = previous
            runtimeStatus.textContent = error.message
          } finally {
            disableRuntime(false)
          }
        })
        settingRow.appendChild(checkbox)
      }
      for (const [agent, name] of agents) {
        const statusRow = row(name + lang('：等待会话', ': Waiting for a chat'))
        const status = statusRow.firstElementChild
        status.dataset.agentStatus = agent
        status.style.color = '#ffb8c9'
        const button = actionButton(lang('打开 Codex', 'Open Codex'), async () => {
          try { await deps.openCodex() }
          catch (error) { runtimeStatus.textContent = String(error) }
        })
        statusRow.appendChild(button)
        agentRows.set(agent, { name, status, button })
      }
      if (!deps.standalone) {
        const usage = row(lang('用量与额度', 'Usage and limits'))
        usage.appendChild(actionButton(lang('查看', 'View'), () => {
          if (!settings.bubble) runtimeStatus.textContent = lang('请先开启气泡。', 'Enable bubbles first.')
          else deps.showUsage()
        }))
      }
      const theme = window.closureCompanion?.codexTheme
      if (theme) {
        const themeRow = row(lang('可露希尔主题', 'Closure theme'))
        const label = themeRow.firstElementChild
        const live = actionButton(lang('复制并打开设置', 'Copy & Open Settings'), () => changeTheme('import'))
        themeRow.appendChild(live)
        const configRow = row(lang('下次启动', 'On next launch'))
        const apply = actionButton(lang('写入主题', 'Apply Theme'), () => changeTheme('apply'))
        const restore = actionButton(lang('恢复原主题', 'Restore Theme'), () => changeTheme('restore'))
        const controls = document.createElement('span')
        controls.style.cssText = 'display:flex;gap:5px'
        controls.append(apply, restore)
        configRow.appendChild(controls)
        const notice = document.createElement('div')
        notice.setAttribute('role', 'status')
        notice.style.cssText = 'max-width:290px;white-space:normal;overflow-wrap:anywhere;color:#bcc7e9'
        page.appendChild(notice)
        let changing = false
        async function changeTheme(action) {
          if (changing) return
          changing = true
          live.disabled = apply.disabled = restore.disabled = true
          notice.textContent = ''
          try {
            if (action !== 'status') notice.textContent = await theme(action)
            else notice.textContent = lang('即时切换：复制后在外观中选择深色主题 → Import theme，粘贴并确认。', 'In Appearance, select the dark theme, choose Import theme, paste, then confirm.')
            const state = await theme('status')
            const active = state === 'active' || state === 'existing'
            label.textContent = active ? lang('可露希尔 · 已写入', 'Closure theme saved') : lang('可露希尔主题', 'Closure theme')
            live.disabled = false
            apply.disabled = active
            restore.disabled = state !== 'active' && state !== 'saved'
            if (action === 'status' && state === 'existing') {
              notice.textContent = lang('当前配置与主题一致，桌宠没有原主题备份。', 'This theme is already in use. No previous theme was saved.')
            }
          } catch (error) {
            live.disabled = false
            notice.textContent = String(error)
          } finally {
            changing = false
          }
        }
        refreshTheme = () => changeTheme('status')
      }
      page.appendChild(runtimeStatus)
    }

    page = sections.get('appearance')
    // 镜像
    var mirrorRow = row(lang('镜像', 'Mirror'))
    var segBox = document.createElement('span')
    segBox.style.cssText = 'display:inline-flex;border:1px solid rgba(255,255,255,.18);border-radius:7px;overflow:hidden'
    var mirrorButtons = {}
    ;[['auto', lang('自动', 'Auto')], ['always', lang('始终', 'Always')], ['never', lang('不镜像', 'Never')]].forEach(function (pair) {
      var btn = document.createElement('button')
      btn.textContent = pair[1]
      btn.dataset.value = pair[0]
      btn.style.cssText = 'padding:3px 9px;border:0;background:transparent;color:#cfd6e6;font:inherit;cursor:pointer'
      btn.addEventListener('click', function () {
        settings.mirror = pair[0]
        saveSettings()
        syncMirrorButtons()
      })
      mirrorButtons[pair[0]] = btn
      segBox.appendChild(btn)
    })
    mirrorRow.appendChild(segBox)
    function syncMirrorButtons() {
      Object.keys(mirrorButtons).forEach(function (k) {
        var on = settings.mirror === k
        mirrorButtons[k].style.background = on ? 'rgba(125,134,255,.85)' : 'transparent'
        mirrorButtons[k].style.color = on ? '#fff' : '#cfd6e6'
      })
    }

    // 大小
    var sizeRow = row(lang('大小', 'Size'))
    var sizeWrap = document.createElement('span')
    sizeWrap.style.cssText = 'display:inline-flex;align-items:center;gap:8px'
    var slider = document.createElement('input')
    slider.type = 'range'
    slider.setAttribute('aria-label', lang('大小', 'Size'))
    slider.min = String(SIZE_MIN)
    slider.max = String(SIZE_MAX)
    slider.step = '0.05'
    slider.value = String(settings.size)
    slider.style.cssText = 'width:96px;accent-color:#7d86ff;cursor:pointer'
    var sizeText = document.createElement('span')
    sizeText.style.cssText = 'width:34px;text-align:right;color:#cfd6e6'
    sizeText.textContent = Math.round(settings.size * 100) + '%'
    slider.addEventListener('input', function () {
      settings.size = Math.min(SIZE_MAX, Math.max(SIZE_MIN, Number(slider.value) || 1))
      sizeText.textContent = Math.round(settings.size * 100) + '%'
      saveSettings(false)
    })
    sizeWrap.appendChild(slider)
    sizeWrap.appendChild(sizeText)
    sizeRow.appendChild(sizeWrap)

    const powerRow = row(lang('低功耗模式', 'Low Power Mode'))
    const powerButton = actionButton('', () => {
      settings.lowPower = !settings.lowPower
      syncFps()
      saveSettings(true)
    })
    powerButton.setAttribute('role', 'switch')
    powerButton.setAttribute('aria-label', lang('低功耗模式', 'Low Power Mode'))
    powerRow.appendChild(powerButton)
    const fpsRow = row(lang('帧率', 'Frame rate'))
    const fpsWrap = document.createElement('span')
    fpsWrap.style.cssText = 'display:inline-flex;align-items:center;gap:8px'
    const fpsSlider = document.createElement('input')
    fpsSlider.type = 'range'
    fpsSlider.min = String(FPS_MIN)
    fpsSlider.max = String(FPS_MAX)
    fpsSlider.step = '1'
    fpsSlider.style.cssText = 'width:96px;accent-color:#7d86ff;cursor:pointer'
    const fpsText = document.createElement('span')
    fpsText.style.cssText = 'width:42px;text-align:right;color:#cfd6e6'
    function syncFps() {
      const enabled = settings.lowPower
      powerButton.textContent = enabled ? lang('开', 'On') : lang('关', 'Off')
      powerButton.setAttribute('aria-checked', String(enabled))
      powerButton.style.background = enabled ? 'rgba(125,134,255,.85)' : 'rgba(255,255,255,.06)'
      const label = enabled ? lang('互动帧率上限', 'Interaction limit') : lang('固定帧率', 'Fixed frame rate')
      fpsRow.firstElementChild.textContent = label
      fpsSlider.setAttribute('aria-label', label)
      fpsSlider.value = String(settings.fps)
      fpsText.textContent = settings.fps + ' FPS'
      fpsSlider.setAttribute('aria-valuetext', fpsText.textContent)
    }
    fpsSlider.addEventListener('input', function () {
      settings.fps = fpsSlider.valueAsNumber
      syncFps()
      saveSettings(false)
    })
    fpsWrap.append(fpsSlider, fpsText)
    fpsRow.appendChild(fpsWrap)

    // 气泡开关
    var bubbleRow = row(lang('气泡', 'Bubbles'))
    var bubbleBtn = document.createElement('button')
    bubbleBtn.style.cssText = 'padding:3px 10px;border-radius:7px;border:1px solid rgba(255,255,255,.18);' +
      'background:rgba(255,255,255,.06);color:#dfe4f0;font:inherit;cursor:pointer'
    function syncBubbleBtn() {
      bubbleBtn.textContent = settings.bubble ? lang('开', 'On') : lang('关', 'Off')
      bubbleBtn.style.background = settings.bubble ? 'rgba(125,134,255,.85)' : 'rgba(255,255,255,.06)'
      bubbleBtn.style.color = settings.bubble ? '#fff' : '#dfe4f0'
    }
    bubbleBtn.addEventListener('click', function () {
      settings.bubble = !settings.bubble
      syncBubbleBtn()
      saveSettings(true)
    })
    syncBubbleBtn()
    bubbleRow.appendChild(bubbleBtn)

    const bubbleControls = []
    function bubbleSlider(label, key, min, max, step, format) {
      const settingRow = row(label)
      const wrap = document.createElement('span')
      wrap.style.cssText = 'display:inline-flex;align-items:center;gap:8px'
      const input = document.createElement('input')
      input.type = 'range'
      input.min = String(min)
      input.max = String(max)
      input.step = String(step)
      input.setAttribute('aria-label', label)
      input.style.cssText = 'width:96px;accent-color:#7d86ff;cursor:pointer'
      const value = document.createElement('span')
      value.style.cssText = 'width:42px;text-align:right;color:#cfd6e6'
      function sync() {
        input.value = String(settings[key])
        value.textContent = format(settings[key])
        input.setAttribute('aria-valuetext', value.textContent)
      }
      input.addEventListener('input', function () {
        settings[key] = input.valueAsNumber
        sync()
        saveSettings(false)
      })
      wrap.append(input, value)
      settingRow.appendChild(wrap)
      bubbleControls.push(sync)
      sync()
      return settingRow
    }
    bubbleSlider(lang('对话字号', 'Text size'), 'bubbleFontSize', BUBBLE_FONT_MIN, BUBBLE_FONT_MAX, 1, value => value + ' px')
    bubbleSlider(lang('气泡大小', 'Bubble size'), 'bubbleScale', BUBBLE_SCALE_MIN, BUBBLE_SCALE_MAX, 0.05, value => Math.round(value * 100) + '%')
      .title = lang('调整气泡宽度与留白，文字由对话字号独立控制。', 'Adjust bubble width and padding. Text size is set separately.')
    function syncBubbleControls() { bubbleControls.forEach(sync => sync()) }

    // 透明度
    var opaRow = row(lang('透明度', 'Opacity'))
    var opaWrap = document.createElement('span')
    opaWrap.style.cssText = 'display:inline-flex;align-items:center;gap:8px'
    var opaSlider = document.createElement('input')
    opaSlider.type = 'range'
    opaSlider.setAttribute('aria-label', lang('透明度', 'Opacity'))
    opaSlider.min = '0.3'
    opaSlider.max = '1'
    opaSlider.step = '0.05'
    opaSlider.value = String(settings.opacity)
    opaSlider.style.cssText = 'width:96px;accent-color:#7d86ff;cursor:pointer'
    var opaText = document.createElement('span')
    opaText.style.cssText = 'width:38px;text-align:right;color:#cfd6e6'
    opaText.textContent = Math.round(settings.opacity * 100) + '%'
    opaSlider.addEventListener('input', function () {
      settings.opacity = Math.min(1, Math.max(0.3, Number(opaSlider.value) || 1))
      opaText.textContent = Math.round(settings.opacity * 100) + '%'
      saveSettings(false)
    })
    opaWrap.appendChild(opaSlider)
    opaWrap.appendChild(opaText)
    opaRow.appendChild(opaWrap)

    page = sections.get('sound')
    // 音效：开关 + 音量
    var soundRow = row(lang('音效', 'Sound effects'))
    var soundWrap = document.createElement('span')
    soundWrap.style.cssText = 'display:inline-flex;align-items:center;gap:8px'
    var soundBtn = document.createElement('button')
    soundBtn.style.cssText = 'padding:3px 9px;border-radius:7px;border:1px solid rgba(255,255,255,.18);' +
      'background:rgba(255,255,255,.06);color:#dfe4f0;font:inherit;cursor:pointer'
    function syncSoundBtn() {
      soundBtn.textContent = settings.sound ? lang('开', 'On') : lang('关', 'Off')
      soundBtn.style.background = settings.sound ? 'rgba(125,134,255,.85)' : 'rgba(255,255,255,.06)'
      soundBtn.style.color = settings.sound ? '#fff' : '#dfe4f0'
    }
    soundBtn.addEventListener('click', function () {
      settings.sound = !settings.sound
      syncSoundBtn()
      saveSettings(true)
      if (settings.sound) { deps.clickSound() }
    })
    syncSoundBtn()
    function volumeControl(label, key) {
      const control = document.createElement('span')
      control.style.cssText = 'display:inline-flex;align-items:center;gap:8px'
      const slider = document.createElement('input')
      slider.type = 'range'
      slider.min = '0'
      slider.max = '1'
      slider.step = '0.05'
      slider.value = String(settings[key])
      slider.setAttribute('aria-label', label)
      slider.style.cssText = 'width:74px;accent-color:#7d86ff;cursor:pointer'
      const percent = document.createElement('span')
      percent.style.cssText = 'width:34px;text-align:right;color:#cfd6e6'
      percent.textContent = Math.round(Number(slider.value) * 100) + '%'
      slider.addEventListener('input', () => {
        settings[key] = Number(slider.value)
        percent.textContent = Math.round(settings[key] * 100) + '%'
        saveSettings(false)
      })
      control.append(slider, percent)
      return control
    }
    const effectsVolume = volumeControl(lang('音效音量', 'Effects volume'), 'volume')
    effectsVolume.addEventListener('change', function () { if (settings.sound) { deps.clickSound() } })
    soundWrap.appendChild(soundBtn)
    soundWrap.appendChild(effectsVolume)
    soundRow.appendChild(soundWrap)

    const voiceRow = row(lang('角色配音', 'Character voice'))
    const voiceQueues = createVoiceQueues(deps)
    const voiceSwitch = document.createElement('input')
    voiceSwitch.type = 'checkbox'
    voiceSwitch.checked = settings.voice
    voiceSwitch.setAttribute('aria-label', lang('角色配音', 'Character voice'))
    voiceSwitch.addEventListener('change', () => {
      settings.voice = voiceSwitch.checked
      saveSettings(true)
      if (voiceQueues.menu.open) voiceQueues.refresh()
    })
    voiceRow.appendChild(voiceSwitch)
    row(lang('配音音量', 'Voice volume')).appendChild(volumeControl(lang('配音音量', 'Voice volume'), 'voiceVolume'))

    const languageRow = row(lang('配音语言', 'Voice language'))
    const languageGroup = document.createElement('div')
    languageGroup.style.cssText = 'display:grid;grid-template-columns:repeat(2,1fr);gap:4px'
    const languageButtons = []
    for (const [language, label] of Object.entries(VOICE_LANGUAGES)) {
      const button = document.createElement('button')
      button.type = 'button'
      button.textContent = label
      button.dataset.voiceLanguage = language
      button.style.cssText = 'padding:3px 6px;border:1px solid #545969;border-radius:6px;color:inherit;font:inherit;cursor:pointer'
      button.addEventListener('click', () => {
        settings.voiceLanguage = language
        saveSettings(true)
          syncVoiceLanguage()
      })
      languageButtons.push(button)
      languageGroup.appendChild(button)
    }
    function syncVoiceLanguage() {
      for (const button of languageButtons) {
        const selected = button.dataset.voiceLanguage === settings.voiceLanguage
        button.setAttribute('aria-pressed', String(selected))
        button.style.background = selected ? '#525ca9' : '#303442'
      }
    }
    languageRow.appendChild(languageGroup)
    syncVoiceLanguage()
    page.appendChild(voiceQueues.menu)
    page = sections.get('preview')

    const previews = document.createElement('details')
    previews.style.cssText = 'margin-top:8px;border-top:1px solid #444958;padding-top:5px'
    const previewHeading = document.createElement('summary')
    previewHeading.textContent = lang('预览表情', 'Preview animations')
    previewHeading.style.cursor = 'pointer'
    previews.appendChild(previewHeading)
    const previewButtons = document.createElement('div')
    previewButtons.style.cssText = 'display:grid;grid-template-columns:repeat(2,1fr);gap:4px;margin:5px 0'
    for (const [label, name, index] of [
      [lang('哭脸', 'Sad'), 'Sad_Begin'], [lang('委屈待机', 'Sad idle'), 'Sad_Idle'], [lang('庆祝', 'Celebrate'), 'Happy'], [lang('开场', 'Intro'), 'Special_A'],
      [lang('思考', 'Thinking'), 'Special_B'], [lang('说话', 'Talking'), 'Talk'], [lang('互动一', 'Interaction 1'), 'Interact', 0], [lang('互动二', 'Interaction 2'), 'Interact', 1],
    ]) {
      const button = document.createElement('button')
      button.textContent = label
      button.style.cssText = 'padding:3px 6px;border:1px solid #545969;border-radius:6px;background:#303442;color:inherit;font:inherit;cursor:pointer'
      button.addEventListener('click', function () { deps.preview(name, index) })
      previewButtons.appendChild(button)
    }
    previews.appendChild(previewButtons)
    previews.open = true
    page.appendChild(previews)
    page = sections.get('general')

    if (deps.getRuntimeSettings || !deps.standalone) {
      const quotaRow = row(lang('账户余额', 'Balance'))
      const hint = document.createElement('span')
      hint.textContent = lang('中键点击桌宠查看', 'Middle-click Closure to view')
      quotaRow.appendChild(hint)
    }

    const actions = document.createElement('footer')
    actions.append(
      actionButton(lang('重置位置', 'Reset Position'), deps.resetPosition),
      actionButton(lang('退出桌宠', 'Quit Closure'), deps.quit),
      actionButton(lang('完成', 'Done'), deps.closeSettings),
    )
    panel.appendChild(actions)

    function sync() {
      slider.value = String(settings.size)
      sizeText.textContent = Math.round(settings.size * 100) + '%'
      opaSlider.value = String(settings.opacity)
      opaText.textContent = Math.round(settings.opacity * 100) + '%'
      voiceSwitch.checked = settings.voice
      syncMirrorButtons()
      syncFps()
      syncBubbleBtn()
      syncBubbleControls()
      syncSoundBtn()
      syncVoiceLanguage()
      if (voiceQueues.menu.open) voiceQueues.refresh()
    }
    sync()
    refreshRuntime()
    const poll = setInterval(() => {
      if (!document.hidden) refreshRuntime(true)
    }, 2000)
    window.addEventListener('pagehide', () => {
      clearInterval(poll)
      deps.stopVoicePreview()
    }, { once: true })
    return { sync }
  }

  return buildPanel()
}
