import { lang } from '../locale.js'
// dsh-closure-pet — 宿主状态轮询与事件分发
//
// 每秒拉 /dsh-closure/state；用计数器（而非布尔）识别事件，轮询丢帧也不会漏。
// applyState 负责把状态映射成：动画层、气泡反馈、音效、开屏时序。
// 依赖注入：layers / playOverlay / syncAnimation / showBubble / refreshBubble / playSound /
// scheduleStartup / settings / saveSettings / layout / repositionForAnchor / resolveFlip /
// applyOpacity / isBubbleShown。

import { PREFIX, SIZE_MIN, SIZE_MAX } from '../core/env.js'
import { HAPPY_CHANCE } from '../anim/library.js'
import { normalizeSettings } from '../shared/protocol.js'

const WORKING_VOICE_DELAY = 15_000
const IDLE_VOICE_DELAY = 5 * 60_000

const UNKNOWN_ERROR_NOTICE = lang('奇怪，光看这条报错还不知道是哪儿出了问题。', 'The error doesn’t say what went wrong.')

export function createState(deps) {
  var layers = deps.layers
  var playOverlay = deps.playOverlay
  var syncAnimation = deps.syncAnimation
  var showBubble = deps.showBubble
  var refreshBubble = deps.refreshBubble
  var playSound = deps.playSound
  var scheduleStartup = deps.scheduleStartup
  var settings = deps.settings
  var saveSettings = deps.saveSettings
  var layout = deps.layout
  var repositionForAnchor = deps.repositionForAnchor
  var resolveFlip = deps.resolveFlip
  var applyOpacity = deps.applyOpacity
  var isBubbleShown = deps.isBubbleShown

  // ————————————————————— P4：宿主状态轮询 —————————————————————
  // 每秒拉 /dsh-closure/state；用计数器增量识别事件（轮询丢帧也不会漏）。
  var pollTimer = 0
  var pollTimerMs = 0
  var lastState = null
  const snapshots = new Map()
  const announced = new Set()
  let visibleRequest = null

  function updateReminder(s, prev, key, now) {
    const input = s.userInput
    const age = now - Date.parse(input?.at)
    const limit = input?.scene === 'possibleApproval' ? 30000 : 600000
    const ongoing = input?.scene !== 'possibleApproval' && announced.has(key + ':' + input?.seq)
    const valid = input?.seq && (ongoing || (age >= -2000 && age < limit))
    const id = valid ? key + ':' + input.seq : null
    const previous = visibleRequest
    if (previous && previous !== id) {
      deps.hideReminder()
      visibleRequest = null
    }
    if (!id) {
      if (prev?.userInput?.scene === 'question' &&
          input?.answered > prev.userInput.answered &&
          announced.has(key + ':' + prev.userInput.seq)) {
        return deps.showDialogue('answer') ? 'answer' : false
      }
      return false
    }
    const message = {
      question: lang('博士，Codex 在等你回答。', 'Doctor, Codex is waiting for your answer.'),
      approval: lang('博士，Codex 有操作需要你确认。', 'Doctor, Codex needs your approval.'),
      possibleApproval: lang('Codex 可能在等待授权，请查看请求。', 'Codex may be waiting for approval. Check the request.'),
    }[input.scene]
    if (!message) return false
    if (announced.has(id)) {
      // Restore after viewing usage or switching back, without replaying audio.
      if (settings.bubble && deps.canRestoreReminder()) showBubble(message, 0, '', 'reminder')
      visibleRequest = id
      return true
    }
    if (!deps.showDialogue('question', message, 0, 'reminder')) {
      if (!settings.bubble) return false
      showBubble(message, 0, '', 'reminder')
    }
    visibleRequest = id
    announced.add(id)
    if (announced.size > 128) announced.delete(announced.values().next().value)
    return true
  }
  let pendingDialogue = null
  let polling = false
  var toolPlayTimes = []
  let lastToolFailure = -Infinity
  var TOOL_MIN_GAP = 1200      // 同类事件最小间隔
  var TOOL_WINDOW = 10000      // 限流窗口
  var TOOL_WINDOW_MAX = 3      // 窗口内最多播几次
  var lowBalance = false
  let workSince = null
  let idleSince = null
  let workingSpoken = false
  let idleSpoken = false

  function react(name, message, sound, duration) {
    return playOverlay(name, undefined, function () {
      if (message) showBubble(message, duration)
      if (sound) playSound(sound)
    })
  }

  function celebrateToolSuccess() {
    var now = Date.now()
    toolPlayTimes = toolPlayTimes.filter(function (t) { return now - t < TOOL_WINDOW })
    var last = toolPlayTimes.length ? toolPlayTimes[toolPlayTimes.length - 1] : 0
    if (now - last < TOOL_MIN_GAP) return false
    if (toolPlayTimes.length >= TOOL_WINDOW_MAX) return false
    toolPlayTimes.push(now)
    playOverlay('Happy')
    return true
  }

  function applyState(s) {
    if (!s || typeof s !== 'object') return
    // Hidden windows cannot show dialogue. Keep the last visible baseline.
    if (document.hidden || window.closureCompanion?.suspended) return
    var prev = lastState
    const key = s.closureCompanion?.focusKey
    var first = !prev
    const focusChanged = !first && (s.closureCompanion?.focusKey ?? null) !== (prev.closureCompanion?.focusKey ?? null)
    if (focusChanged) {
      visibleRequest = null
      prev = snapshots.get(key) || null
      // The first sample after switching can already contain the entire turn.
      // Only replay its latest transition, never the chat's historical totals.
      const age = Date.now() - Date.parse(s.turnEventAt)
      if (!prev && s.closureCompanion?.following && age >= -2000 && age <= 15000) {
        const active = Boolean(s.work?.active)
        prev = {
          ...s,
          turnStartSeq: Math.max(0, s.turnStartSeq - (active ? 1 : 0)),
          turnEnd: { ...s.turnEnd, seq: Math.max(0, s.turnEnd.seq - (active ? 0 : 1)) },
        }
      }
      pendingDialogue = null
      deps.hideDialogue?.()
      deps.resetActivity?.()
      toolPlayTimes = []
      workSince = idleSince = null
      workingSpoken = idleSpoken = false
    }

    var mode = s.work && s.work.mode
    layers.work = mode === 'outputting' ? 'Talk' : (mode === 'thinking' ? 'Special_B' : null)
    const now = Date.now()
    const newTurn = (s.turnStartSeq ?? 0) > (prev?.turnStartSeq ?? 0)
    const active = s.work?.active ?? Boolean(layers.work)
    const quotaIsLow = s.closureCompanion?.quota?.some(({ remaining }) => remaining <= 10)
    if (s.closureCompanion) {
      if (active) {
        if (workSince === null || newTurn) {
          workSince = now
          workingSpoken = false
        }
        idleSince = null
      } else {
        workSince = null
        if (idleSince === null || newTurn || s.turnEnd?.seq > (prev?.turnEnd?.seq ?? 0)) {
          idleSince = now
          idleSpoken = false
        }
      }
    }

    if (s.closureCompanion) {
      layers.base = quotaIsLow ? 'Sad_Idle' : 'Idle'
      if (first) {
        scheduleStartup(false, false, true)
      }
    } else if (first) {
      var low = !!(s.balance && s.balance.low)
      lowBalance = low
      layers.base = low ? 'Sad_Idle' : 'Idle'
      // 启动时序延迟播放：等客户端首屏稳定后再演（默认 10s，
      // localStorage 的 dshcl-startup-delay 可覆盖，方便调试）
      scheduleStartup(s.period === 'peak', low)
    } else if (s.balance && s.balance.ok && Boolean(s.balance.low) !== lowBalance) {
      var low = Boolean(s.balance.low)
      lowBalance = low
      layers.base = low ? 'Sad_Idle' : 'Idle'
    }

    const inputSpoken = updateReminder(s, prev, key, now)
    if (inputSpoken) pendingDialogue = null
    if (prev) {
      var prevTurnEnd = (prev.turnEnd && prev.turnEnd.seq) || 0
      var curTurnEnd = (s.turnEnd && s.turnEnd.seq) || 0
      var kind = (s.turnEnd && s.turnEnd.kind) || 'completed'
      // Project recency is a completion hint, not a verified success status.
      const showCompletion = kind === 'completed' || kind === 'projectUpdate'
      var terminalFailure = curTurnEnd > prevTurnEnd && !showCompletion
      var prevErrCount = (prev.errors && prev.errors.count) || 0
      var curErrCount = (s.errors && s.errors.count) || 0
      // A short tool call may start and finish between two samples.
      const toolFeedback = !inputSpoken && active && !focusChanged && !newTurn && curTurnEnd === prevTurnEnd &&
        curErrCount === prevErrCount && s.tools && prev.tools
      const toolFailed = !inputSpoken && !focusChanged && !terminalFailure && curErrCount === prevErrCount &&
        s.tools?.fail > prev.tools?.fail && now - lastToolFailure >= 10000
      if (toolFailed) {
        lastToolFailure = now
        // Show the message immediately even when an animation is queued.
        showBubble(lang('博士，刚才有个工具没跑成功。', 'Doctor, a tool just failed.'), 3000)
        playSound('fail')
        playOverlay('Sad_Begin')
      }
      if (toolFeedback && s.tools.fail === prev.tools.fail && s.tools.ok > prev.tools.ok) {
        const successCount = s.tools.ok - prev.tools.ok
        // 一次轮询合并了多次成功时，保留每次工具成功原有的庆祝概率。
        if (Math.random() < 1 - Math.pow(1 - HAPPY_CHANCE, successCount)) celebrateToolSuccess()
      }
      // 模型/轮次级错误：只报反馈内容（气泡此时不显示余额/花费）
      if (curErrCount > prevErrCount && !terminalFailure) {
        react('Sad_Begin', lang('嗯？怎么在这儿报错了？\n', 'Something went wrong.\n') + (s.errors.message || UNKNOWN_ERROR_NOTICE), 'fail', 4600)
      }
      // 本轮结束（turn/end）：完成 / 中断 / 出错各给一句反馈
      const canSpeak = curErrCount <= prevErrCount
      if (curTurnEnd > prevTurnEnd) {
        if (showCompletion) {
          if (canSpeak && (!inputSpoken || inputSpoken === 'answer')) {
            if (s.closureCompanion) pendingDialogue = { scene: 'completion', until: now + 15000 }
            else if (!layers.overlay) showBubble()
          }
        } else if (kind === 'error') {
          const { reason, errorSeq } = s.turnEnd
          if (!errorSeq || errorSeq > prevErrCount) {
            react('Sad_Begin', lang('博士，这轮卡在这儿了。\n', 'Doctor, this turn failed.\n') + (reason || UNKNOWN_ERROR_NOTICE), 'turnfail', 4600)
          }
        } else {
          react('Sad_Begin', lang('欸，这轮停了。博士，还接着做吗？', 'This turn stopped. Want to keep going, Doctor?'), 'turnfail')
        }
      } else if (s.closureCompanion && newTurn && canSpeak && !inputSpoken) {
        pendingDialogue = { scene: 'start', until: now + 15000 }
      }
      // A full turn can arrive between polls. Prefer the current active turn.
      if (newTurn && active && !inputSpoken) pendingDialogue = { scene: 'start', until: now + 15000 }
      else if (terminalFailure || inputSpoken === true) pendingDialogue = null
      if (toolFailed && pendingDialogue?.scene === 'start') pendingDialogue = null
      if (!inputSpoken && pendingDialogue && (now >= pendingDialogue.until ||
          deps.showDialogue(pendingDialogue.scene))) pendingDialogue = null
      if (!pendingDialogue && s.closureCompanion && canSpeak && !terminalFailure && !inputSpoken) {
        if (workSince !== null && !workingSpoken && now - workSince >= WORKING_VOICE_DELAY) {
          workingSpoken = deps.showDialogue('working')
        } else if (idleSince !== null && !idleSpoken && now - idleSince >= IDLE_VOICE_DELAY) {
          idleSpoken = deps.showDialogue('idle')
        }
      }
      if (s.periodSeq > prev.periodSeq) {
        react(s.period === 'peak' ? 'Sad_Begin' : 'Special_A',
          s.period === 'peak' ? lang('开始按原价收费了哦博士~', 'Back to regular prices, Doctor!') : lang('可露希尔大减价时间到~\n冲啊博士！', 'Closure’s sale is on!\nLet’s go, Doctor!'))
      }
    }
    lastState = s
    snapshots.delete(key)
    snapshots.set(key, s)
    if (snapshots.size > 16) snapshots.delete(snapshots.keys().next().value)
    // 气泡开着的时候顺带刷新数字（余额 / 倒计时）
    if (isBubbleShown()) refreshBubble()
    syncAnimation(false)
  }

  async function pollState() {
    if (polling || document.hidden || window.closureCompanion?.suspended) return
    polling = true
    try {
      const request = window.closureCompanion?.getLinkedState
      const state = request ? await request() :
        await fetch(PREFIX + '/state', { cache: 'no-store' }).then(r => r.ok ? r.json() : null)
      applyState(state)
    } catch (error) {
      console.warn(lang('桌宠联动更新失败', 'Companion sync failed'), error)
    } finally {
      polling = false
    }
  }

  function startPolling() {
    pollState()
    setPollInterval(1000)
  }

  // 隐藏或锁屏时停用轮询，恢复后立即同步。
  function setPollInterval(ms) {
    if (pollTimer && pollTimerMs === ms) return
    if (pollTimer) clearInterval(pollTimer)
    pollTimerMs = ms
    pollTimer = ms > 0 ? setInterval(pollState, ms) : 0
  }

  // 宿主侧持久化设置（$DSH_HOME/.dshcl.json）优先于 localStorage
  function loadHostConfig() {
    fetch(PREFIX + '/config', { cache: 'no-store' })
      .then(function (r) { return r.ok ? r.json() : null })
      .then(function (cfg) {
        var s = cfg && cfg.settings
        if (!s) return
        if (s.mirror === 'auto' || s.mirror === 'always' || s.mirror === 'never') settings.mirror = s.mirror
        if (isFinite(Number(s.size))) settings.size = Math.min(SIZE_MAX, Math.max(SIZE_MIN, Number(s.size)))
        if (typeof s.bubble === 'boolean') settings.bubble = s.bubble
        if (isFinite(Number(s.opacity))) settings.opacity = Math.min(1, Math.max(0.3, Number(s.opacity)))
        if (typeof s.sound === 'boolean') settings.sound = s.sound
        if (isFinite(Number(s.volume))) settings.volume = Math.min(1, Math.max(0, Number(s.volume)))
        const { fps, bubbleFontSize, bubbleScale, voiceQueueMode, voiceQueues } = normalizeSettings(s, settings)
        Object.assign(settings, { fps, bubbleFontSize, bubbleScale, voiceQueueMode, voiceQueues })
        layout()
        repositionForAnchor()
        resolveFlip()
        applyOpacity()
        if (isBubbleShown()) refreshBubble()
        saveSettings(true)
      })
      .catch(function () { /* 宿主不可用就沿用 localStorage */ })
  }

  function dispose() {
    if (pollTimer) { clearInterval(pollTimer); pollTimer = 0 }
    pollTimerMs = 0
  }

  return {
    applyState: applyState,
    pollState: pollState,
    startPolling: startPolling,
    setPollInterval: setPollInterval,
    loadHostConfig: loadHostConfig,
    getState: function () { return lastState },
    dispose: dispose,
  }
}
