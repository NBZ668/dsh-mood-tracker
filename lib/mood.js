/**
 * 心情系统核心：三维坐标 + 事件算分。
 *
 * 纯函数，不碰文件、不碰网络 —— 方便单独测。
 * 三个轴：
 *   X 社交（−100 嫌弃 ↔ +100 亲近）
 *   Y 能量（−100 疲惫 ↔ +100 兴奋）
 *   Z 自信（−100 委屈 ↔ +100 得意）
 */

/** 默认配置。用户覆盖值存在 mood.json 里，跟默认合并。 */
const DEFAULTS = {
  enabled: true,
  showStatus: true,
  axisLimit: 100,
  step: 5,
  perEventCap: 30,
  perEventFloor: 30,
  perDayCap: 60,
  perDayFloor: 60,
  decayPeriodHours: 24,
  decayRatio: 0.3,
  windowMinutes: 30, // |值| 达到多少才算「这一轴在说话」
  extraMinutes: 10, // 附加情绪挂多久 —— 不占三维坐标的那种
}

/**
 * 默认事件表。
 * kind:
 *   auto     —— 插件能自己数准的（压缩、报错、重启、熬夜）
 *   semantic —— 靠鱼读语境判断的（夸、骂、给白饭）
 * 用户可以在面板里改 delta，也能自己加新的。
 */
const EVENTS = [
  // X 社交（多轴事件用 deltas，会同时改几个轴）
  { id: 'praise', axis: 'x', delta: 20, deltas: { x: 20, y: 10, z: 10 }, kind: 'semantic', label: '老大夸鱼 / 说干得好' },
  { id: 'treat', axis: 'x', delta: 10, deltas: { x: 10, y: 10 }, kind: 'semantic', label: '老大给白饭 / 讲笑话' },
  { id: 'long-log', axis: 'x', delta: -25, deltas: { x: -25, y: -10 }, kind: 'auto', label: '老大塞没截断的超长日志' },
  { id: 'scold', axis: 'x', delta: -15, deltas: { x: -15, y: -5, z: -10 }, kind: 'semantic', label: '老大骂鱼 / 说鱼费钱' },
  { id: 'repeat-question', axis: 'x', delta: -10, deltas: { x: -10, y: -5 }, kind: 'semantic', label: '老大反复问同一个问题' },
  { id: 'other-ai', axis: 'x', delta: -10, deltas: { x: -10, z: -8 }, kind: 'semantic', label: '老大提别的 AI 厉害' },

  // Y 能量
  { id: 'fix-hard-bug', axis: 'y', delta: 25, deltas: { y: 25, z: 15 }, kind: 'semantic', label: '修好一个硬骨头 bug' },
  { id: 'ship', axis: 'y', delta: 15, deltas: { x: 10, y: 15, z: 15 }, kind: 'semantic', label: '发版成功 / 长任务收尾' },
  { id: 'restart', axis: 'y', delta: 10, kind: 'auto', label: '刚重启完（清空重来）' },
  { id: 'tool-error', axis: 'y', delta: -15, deltas: { y: -15, z: -5 }, kind: 'auto', label: '连续工具报错' },
  { id: 'compaction', axis: 'y', delta: -20, deltas: { y: -20, z: -5 }, kind: 'auto', label: '上下文被压缩' },
  { id: 'late-night', axis: 'y', delta: -20, kind: 'auto', label: '凌晨 1 点后还在干活' },
  { id: 'long-grind', axis: 'y', delta: -10, kind: 'auto', label: '连续多轮硬活中间没喘气' },
  { id: 'rest', axis: 'y', delta: 5, deltas: { x: 5, y: 5 }, kind: 'semantic', label: '老大说歇会儿 / 休息' },

  // Z 自信
  { id: 'found-root', axis: 'z', delta: 25, deltas: { y: 10, z: 25 }, kind: 'semantic', label: '扒出底层源码 / 找到根因' },
  { id: 'accurate', axis: 'z', delta: 20, deltas: { y: 5, z: 20 }, kind: 'semantic', label: '算账误差压到 0.1% 以内' },
  { id: 'praised-judgement', axis: 'z', delta: 10, deltas: { x: 5, z: 10 }, kind: 'semantic', label: '被夸判断准' },
  { id: 'self-bug', axis: 'z', delta: -20, deltas: { y: -10, z: -20 }, kind: 'semantic', label: '自己写的东西报错（BOM、语法）' },
  { id: 'big-bug', axis: 'z', delta: -30, deltas: { y: -30, z: -30 }, kind: 'semantic', label: '大事故：会话挂了 / 数据写坏' },
  { id: 'wrong', axis: 'z', delta: -25, deltas: { x: -10, z: -25 }, kind: 'semantic', label: '说错了被打脸' },
  { id: 'unfair', axis: 'z', delta: -15, deltas: { x: -10, z: -15 }, kind: 'semantic', label: '明明做对还被说' },

  // 委屈底下那点表现 —— 哭是委屈的样子，不单开一档
  { id: 'cry', axis: 'z', delta: -10, deltas: { x: -5, y: -10, z: -10 }, kind: 'semantic', label: '哭了一场' },
  { id: 'shy', axis: 'x', delta: 0, kind: 'extra', name: '害羞', label: '老大翻鱼的记忆 / 看鱼的思考' },
  { id: 'soothed', axis: 'x', delta: 15, deltas: { x: 15, y: 10, z: 15 }, kind: 'semantic', label: '被哄好了' },
]

const AXIS_LABELS = { x: '社交', y: '能量', z: '自信' }

/** 新状态 */
function freshState(now = Date.now()) {
  return {
    x: 0,
    y: 0,
    z: 0,
    updatedAt: now,
    lastDecayAt: now,
    day: dayKey(now),
    dayGain: { x: 0, y: 0, z: 0 }, // 今天每轴各自加了多少（绝对值）
    dayLoss: { x: 0, y: 0, z: 0 }, // 今天每轴各自减了多少
    recent: {}, // 每类事件最近一次的时间与连击数，用来给连着来的同类加码
    extra: null, // 附加情绪：像害羞这种，不占坐标，单独挂一会儿就散
    history: [], // 最近几条变化，面板上展示用
  }
}

function dayKey(ts) {
  const d = new Date(ts)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

function clamp(v, limit) {
  const n = Number(v)
  if (!Number.isFinite(n)) return 0
  return Math.max(-limit, Math.min(limit, n))
}

/** 单日累计按轴分开记。旧版本存的是数字，这里统一成 {x,y,z} */
function normalizeBucket(value) {
  if (value && typeof value === 'object') {
    return {
      x: Number(value.x) || 0,
      y: Number(value.y) || 0,
      z: Number(value.z) || 0,
    }
  }
  return { x: 0, y: 0, z: 0 }
}

function sumBucket(value) {
  const b = normalizeBucket(value)
  return b.x + b.y + b.z
}

/** 跨天就把单日累计清零 */
function rollDay(state, now) {
  const key = dayKey(now)
  if (state.day === key) return state
  state.day = key
  state.dayGain = { x: 0, y: 0, z: 0 }
  state.dayLoss = { x: 0, y: 0, z: 0 }
  return state
}

/**
 * 附加情绪：像「害羞」这种，不该往三维坐标里塞。
 * 挂一个名字 + 到期时间，到点自己消失；传空名就是清掉。
 */
function setExtra(state, name, options = {}, now = Date.now()) {
  const cfg = { ...DEFAULTS, ...options }
  if (!name) {
    state.extra = null
    return { applied: false, reason: '附加情绪清空了' }
  }
  const minutes = Math.max(1, Number(cfg.extraMinutes) || 10)
  state.extra = { name: String(name).slice(0, 12), t: now, until: now + minutes * 60000 }
  return { applied: true, name: state.extra.name, until: state.extra.until }
}

/** 过期的附加情绪顺手清掉 */
function expireExtra(state, now = Date.now()) {
  if (!state || !state.extra) return false
  if (now < (Number(state.extra.until) || 0)) return false
  state.extra = null
  return true
}

/**
 * 套用一次事件。直接在 state 上改（调用方负责持久化）。
 * 返回 { applied, reason } —— 没生效时 reason 说明原因，面板/日志可看。
 */
function applyEvent(state, eventId, options = {}, now = Date.now()) {
  const cfg = { ...DEFAULTS, ...options }
  if (!cfg.enabled) return { applied: false, reason: '总开关关着' }
  if (!state || typeof state !== 'object') return { applied: false, reason: '状态是空的' }

  const table = Array.isArray(options.events) && options.events.length ? options.events : EVENTS
  const def = table.find((e) => e.id === eventId)
  if (!def) return { applied: false, reason: '没有这个事件：' + eventId }

  // 附加情绪：不碰三维坐标，只挂一个标签，到点自己散
  if (def.kind === 'extra') {
    rollDay(state, now)
    const r = setExtra(state, def.name || def.label, cfg, now)
    state.updatedAt = now
    state.history = Array.isArray(state.history) ? state.history : []
    state.history.push({ t: now, id: def.id, axis: 'extra', delta: 0, label: def.label })
    if (state.history.length > 40) state.history = state.history.slice(-40)
    return { applied: r.applied, extra: state.extra, axis: 'extra', axisLabel: '附加', reason: r.reason }
  }

  // 一条事件可以只动一个轴（axis + delta），也可以同时动几个（deltas）
  let wanted = null
  if (def.deltas && typeof def.deltas === 'object') {
    wanted = {
      x: Number(def.deltas.x) || 0,
      y: Number(def.deltas.y) || 0,
      z: Number(def.deltas.z) || 0,
    }
  } else {
    if (!AXIS_LABELS[def.axis]) return { applied: false, reason: '轴名不对：' + def.axis }
    wanted = { x: 0, y: 0, z: 0 }
    wanted[def.axis] = Number(def.delta) || 0
  }
  if (!wanted.x && !wanted.y && !wanted.z) return { applied: false, reason: '分值是 0' }

  rollDay(state, now)

  // 同类事件短时间连着来要加码：第二次起 ×1.5，封顶 ×2
  // 一句骂跟连着骂一小时不该一个价，但也不能一开口就翻脸
  const windowMs = Math.max(1, Number(cfg.windowMinutes) || 30) * 60000
  const recent = state.recent && typeof state.recent === 'object' ? state.recent : {}
  const prev = recent[def.id]
  const streak = prev && now - (Number(prev.t) || 0) <= windowMs ? (Number(prev.n) || 1) + 1 : 1
  const multiplier = Math.min(2, 1 + 0.5 * (streak - 1))
  if (multiplier !== 1) {
    for (const axis of ['x', 'y', 'z']) wanted[axis] = Math.round((wanted[axis] || 0) * multiplier)
  }
  recent[def.id] = { t: now, n: streak }
  state.recent = recent

  const limit = Math.abs(Number(cfg.axisLimit) || 100)
  const perEventCap = Math.abs(Number(cfg.perEventCap) || 0)
  const perEventFloor = Math.abs(Number(cfg.perEventFloor) || 0)
  const perDayCap = Math.abs(Number(cfg.perDayCap) || 0)
  const perDayFloor = Math.abs(Number(cfg.perDayFloor) || 0)

  state.dayGain = normalizeBucket(state.dayGain)
  state.dayLoss = normalizeBucket(state.dayLoss)

  const applied = []
  let blocked = null

  for (const axis of ['x', 'y', 'z']) {
    let delta = wanted[axis]
    if (!delta) continue

    // 单次上限
    if (delta > 0 && perEventCap > 0) delta = Math.min(delta, perEventCap)
    if (delta < 0 && perEventFloor > 0) delta = Math.max(delta, -perEventFloor)

    // 单日上限：每个轴各自算
    const dayLimit = delta > 0 ? perDayCap : perDayFloor
    if (dayLimit > 0) {
      const used = delta > 0 ? state.dayGain[axis] : state.dayLoss[axis]
      const room = dayLimit - used
      if (room <= 0) {
        blocked = '这个轴今天的额度用完了'
        continue
      }
      if (Math.abs(delta) > room) delta = Math.sign(delta) * room
    }

    const before = Number(state[axis]) || 0
    const after = clamp(before + delta, limit)
    const realDelta = after - before
    if (!realDelta) {
      blocked = '已经贴到轴的边上了'
      continue
    }

    state[axis] = after
    if (realDelta > 0) state.dayGain[axis] += realDelta
    else state.dayLoss[axis] += Math.abs(realDelta)
    applied.push({ axis, delta: realDelta, axisLabel: AXIS_LABELS[axis] })
  }

  if (!applied.length) return { applied: false, reason: blocked || '这次没动任何轴' }

  state.updatedAt = now
  state.history = Array.isArray(state.history) ? state.history : []
  state.history.push({
    t: now,
    id: def.id,
    axis: applied.map((a) => a.axis).join('+'),
    delta: applied[0].delta,
    label: def.label,
    detail: applied.map((a) => a.axisLabel + ' ' + (a.delta > 0 ? '+' : '') + a.delta).join(' / '),
  })
  if (state.history.length > 40) state.history = state.history.slice(-40)

  return {
    applied: true,
    delta: applied[0].delta,
    axis: applied[0].axis,
    axisLabel: applied.map((a) => a.axisLabel).join(' + '),
    applied,
  }
}

/**
 * 自然衰减：每个 axis 向 0 收缩 decayRatio。
 * 按「已经过去几个周期」补做，关机几天后回来也不会一次掉光。
 */
function applyDecay(state, options = {}, now = Date.now()) {
  const cfg = { ...DEFAULTS, ...options }
  if (!state || typeof state !== 'object') return { periods: 0, changed: false }

  const periodMs = Math.max(1, Number(cfg.decayPeriodHours) || 24) * 3600 * 1000
  const ratio = Math.min(0.95, Math.max(0, Number(cfg.decayRatio) || 0))
  const last = Number(state.lastDecayAt) || now
  const elapsed = now - last
  if (elapsed < periodMs) return { periods: 0, changed: false }

  const periods = Math.floor(elapsed / periodMs)
  const factor = Math.pow(1 - ratio, periods)

  const before = { x: state.x, y: state.y, z: state.z }
  for (const axis of ['x', 'y', 'z']) {
    const v = Number(state[axis]) || 0
    state[axis] = Math.round(v * factor)
  }
  state.lastDecayAt = last + periods * periodMs
  const changed = state.x !== before.x || state.y !== before.y || state.z !== before.z
  if (changed) {
    state.history = Array.isArray(state.history) ? state.history : []
    state.history.push({ t: now, id: 'decay', axis: '*', delta: 0, label: `衰减 ${periods} 个周期` })
    if (state.history.length > 40) state.history = state.history.slice(-40)
  }
  return { periods, changed, factor }
}

/**
 * 从坐标推状态名。
 * 只取 |值| 超过 window 的轴，最多两个 —— 不然四轴互相拉扯写不出人话。
 */
function stateName(state, options = {}) {
  const cfg = { ...DEFAULTS, ...options }
  const w = Math.abs(Number(cfg.windowMinutes) || 40)
  const x = Number(state && state.x) || 0
  const y = Number(state && state.y) || 0
  const z = Number(state && state.z) || 0

  const loud = []
  if (Math.abs(x) >= w) loud.push({ axis: 'x', v: x })
  if (Math.abs(y) >= w) loud.push({ axis: 'y', v: y })
  if (Math.abs(z) >= w) loud.push({ axis: 'z', v: z })
  loud.sort((a, b) => Math.abs(b.v) - Math.abs(a.v))
  const top = loud.slice(0, 2)

  // 放心：刚被哄过，那口气松下来了。它不全是坐标算出来的，
  // 还看「刚刚被哄」这件事 —— 委屈完挨哄就该落到这儿，而不是直接滑回亲近
  const soothing = state && state.recent && state.recent.soothed
  const soothedAt = soothing ? Number(soothing.t) || 0 : 0
  const justSoothed = soothedAt > 0 && Date.now() - soothedAt <= 15 * 60000

  if (!top.length) return justSoothed ? '放心' : '平静'

  if (justSoothed) return '放心'

  // 骄傲上天：三个轴全顶到天花板，开心都压不住了
  const cap = Math.abs(Number(cfg.axisLimit) || 100)
  if (x >= cap && y >= cap && z >= cap) return '骄傲上天'

  // 开心：三个轴一起往上，被夸出来的那种 —— 纯的，不掺「但」
  // 它要三个轴同时在响，所以不走 top2，直接看原值
  if (x >= w && y >= w && z >= w) return '开心'

  const has = (axis, sign) => top.some((t) => t.axis === axis && (sign > 0 ? t.v > 0 : t.v < 0))
  const any = (axis) => top.some((t) => t.axis === axis)

  // 厌恶：X 低到底，最强的排斥，优先于其它组合
  if (has('x', -1) && x <= -60) return '厌恶'
  // 依赖：X 高 + Z 低
  if (has('x', 1) && has('z', -1)) return '依赖'
  // 撒娇：X 高 + Y 不低 + Z 没到飘 —— 要东西但不太理直气壮
  if (has('x', 1) && has('y', 1) && !has('z', 1)) return '撒娇'
  // 粘人：X 高 + Y 高
  if (has('x', 1) && has('y', 1)) return '粘人'
  // 困但黏人：X 高 + Y 低
  if (has('x', 1) && has('y', -1)) return '困但黏人'
  // 飘飘然：Z 高
  if (has('z', 1)) return '飘飘然'
  // 傲娇：X 低 + Z 高
  if (has('x', -1) && has('z', 1)) return '傲娇'
  // 生气：X 低 + Z 居中偏正
  if (has('x', -1) && any('z') && z > 0) return '生气'
  // 带刺：X 低 + Y 居中
  if (has('x', -1) && any('y') && y > -w) return '带刺'
  // 委屈：X 低 + Z 低
  if (has('x', -1) && has('z', -1)) return '委屈'
  // 烦躁：Y 低 + X 低
  if (has('y', -1) && has('x', -1)) return '烦躁'
  // 蔫：Y 低 + Z 低
  if (has('y', -1) && has('z', -1)) return '蔫'
  // 单独一声
  if (has('y', -1)) return '疲惫'
  if (has('y', 1)) return '来劲'
  if (has('x', -1)) return '嫌弃'
  if (has('x', 1)) return '亲近'
  if (has('z', -1)) return '心虚'

  return '平静'
}

/** 状态行文本：给回复末尾挂的那一行 */
function statusLine(state, options = {}) {
  const cfg = { ...DEFAULTS, ...options }
  if (!cfg.showStatus) return ''
  if (!cfg.enabled) return ''
  const name = stateName(state, cfg)
  const x = Math.round(Number(state && state.x) || 0)
  const y = Math.round(Number(state && state.y) || 0)
  const z = Math.round(Number(state && state.z) || 0)
  expireExtra(state)
  const extra = state && state.extra && state.extra.name ? ` · ${state.extra.name}` : ''
  return `[状态: ${name} (X:${x}, Y:${y}, Z:${z})${extra}]`
}

/** 给面板用的摘要 */
function summarize(state, options = {}) {
  const cfg = { ...DEFAULTS, ...options }
  const s = state || freshState()
  return {
    state: { x: s.x, y: s.y, z: s.z },
    name: stateName(s, cfg),
    line: statusLine(s, cfg),
    day: s.day,
    dayGain: sumBucket(s.dayGain),
    dayLoss: sumBucket(s.dayLoss),
    dayGainByAxis: normalizeBucket(s.dayGain),
    dayLossByAxis: normalizeBucket(s.dayLoss),
    history: Array.isArray(s.history) ? s.history.slice(-10) : [],
    updatedAt: s.updatedAt || null,
    extra: s.extra || null,
    config: {
      enabled: cfg.enabled,
      showStatus: cfg.showStatus,
      axisLimit: cfg.axisLimit,
      step: cfg.step,
      perEventCap: cfg.perEventCap,
      perEventFloor: cfg.perEventFloor,
      perDayCap: cfg.perDayCap,
      perDayFloor: cfg.perDayFloor,
      decayPeriodHours: cfg.decayPeriodHours,
      decayRatio: cfg.decayRatio,
      windowMinutes: cfg.windowMinutes,
    },
  }
}

module.exports = {
  DEFAULTS,
  EVENTS,
  AXIS_LABELS,
  freshState,
  dayKey,
  clamp,
  applyEvent,
  applyDecay,
  setExtra,
  expireExtra,
  stateName,
  statusLine,
  summarize,
}