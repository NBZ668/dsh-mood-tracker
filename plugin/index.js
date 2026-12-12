/**
 * Host 端：心情账本。
 *
 * 干三件事：
 *  1. 订阅 session/event，从系统信号里数出「自动事件」（长日志、工具报错、熬夜…）
 *  2. 把坐标和配置落盘到 <DSH_HOME>/mood/mood.json
 *  3. 给面板开三个接口：读状态、报语义事件、改配置
 *
 * 语义事件（夸、骂、给白饭）插件猜不出来，由鱼在回复时自己 POST 一条。
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

// 没有这一行，apply 里碰 ctx.connection 会直接抛「cannot get property without inject」
export const inject = ['connection']

const require = createRequire(import.meta.url)
const LOG_FILE = () => path.join(moodDir(), 'plugin.log')

let moodLib = null
function lib() {
  if (moodLib) return moodLib
  // 开发时 lib 在仓库根（../lib），发布后打进包根（./lib）
  const here = path.dirname(fileURLToPath(import.meta.url))
  for (const candidate of [path.join(here, 'lib', 'mood.js'), path.join(here, '..', 'lib', 'mood.js')]) {
    if (fs.existsSync(candidate)) {
      moodLib = require(candidate)
      return moodLib
    }
  }
  throw new Error('mood-tracker: cannot find lib/mood.js')
}

function moodDir() {
  if (process.env.MOOD_DIR) return process.env.MOOD_DIR
  // 优先用插件仓库自带的 data/ —— 开发时它就在工作区里，写它不用每次审批
  try {
    const here = path.dirname(fileURLToPath(import.meta.url))
    const sibling = path.join(here, '..', 'data')
    fs.mkdirSync(sibling, { recursive: true })
    return sibling
  } catch {
    const home = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
    return path.join(home, 'mood')
  }
}

function moodFile() {
  return path.join(moodDir(), 'mood.json')
}

function note(text) {
  try {
    fs.mkdirSync(moodDir(), { recursive: true })
    fs.appendFileSync(LOG_FILE(), `[${new Date().toISOString()}] ${text}\n`, 'utf8')
  } catch {
    /* 日志写不进不影响主流程 */
  }
}

/* ── 持久化 ─────────────────────────────────────────── */

function readStore() {
  const file = moodFile()
  try {
    const raw = fs.readFileSync(file, 'utf8')
    const parsed = JSON.parse(raw)
    if (parsed && typeof parsed === 'object') {
      return {
        state: parsed.state && typeof parsed.state === 'object' ? parsed.state : lib().freshState(),
        config: parsed.config && typeof parsed.config === 'object' ? parsed.config : {},
        events: Array.isArray(parsed.events) && parsed.events.length ? parsed.events : [],
      }
    }
  } catch {
    /* 文件不存在或坏了，后面按默认建 */
  }
  return { state: lib().freshState(), config: {}, events: [] }
}

/**
 * 每天第一次写盘之前，先把上一次的样子存一份。
 * 存的是「改动前」的文件，所以要在替换之前调用。只留最近 7 份。
 */
function backupToday() {
  try {
    const file = moodFile()
    const dir = path.join(moodDir(), 'backups')
    // 本地日期，跟 mood.json 里的 day 一个口径 —— toISOString 是 UTC，凌晨会错一天
    const d = new Date()
    const p = (n) => String(n).padStart(2, '0')
    const key = `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
    const target = path.join(dir, `mood-${key}.json`)
    if (fs.existsSync(target) || !fs.existsSync(file)) return
    fs.mkdirSync(dir, { recursive: true })
    fs.copyFileSync(file, target)
    const keep = fs
      .readdirSync(dir)
      .filter((f) => /^mood-\d{4}-\d{2}-\d{2}\.json$/.test(f))
      .sort()
    while (keep.length > 7) fs.unlinkSync(path.join(dir, keep.shift()))
  } catch {
    /* 备份失败不影响主流程 */
  }
}

/**
 * 抢一个独占锁：CLI 和插件同时改同一个文件会互相盖，用 .lock 排队。
 * 抢不到就短自旋等，锁主进程死了会按 30 秒过期清掉。
 */
function acquireLock(dir, name, timeoutMs = 3000) {
  const lockPath = path.join(dir, name + '.lock')
  const deadline = Date.now() + timeoutMs
  fs.mkdirSync(dir, { recursive: true })
  while (true) {
    try {
      const fd = fs.openSync(lockPath, 'wx')
      fs.writeSync(fd, String(process.pid))
      fs.closeSync(fd)
      return () => {
        try {
          fs.unlinkSync(lockPath)
        } catch {
          /* 已经被清掉了 */
        }
      }
    } catch (err) {
      if (err.code !== 'EEXIST') throw err
      try {
        const st = fs.statSync(lockPath)
        if (Date.now() - st.mtimeMs > 30000) {
          fs.unlinkSync(lockPath)
          continue
        }
      } catch {
        /* 拿不到 stat 就当别人的，继续等 */
      }
      if (Date.now() > deadline) throw new Error('lock timeout: ' + lockPath)
      const end = Date.now() + 40
      while (Date.now() < end) {
        /* 短自旋 */
      }
    }
  }
}

function writeStore(store) {
  const file = moodFile()
  const dir = path.dirname(file)
  fs.mkdirSync(dir, { recursive: true })
  const release = acquireLock(dir, 'mood')
  try {
    backupToday()
    const tmp = file + '.tmp'
    fs.writeFileSync(tmp, JSON.stringify(store, null, 2), 'utf8')
    fs.renameSync(tmp, file)
  } finally {
    release()
  }
}

/** 合并默认配置 + 用户覆盖 + 自定义事件 */
function effectiveConfig(store) {
  const base = lib().DEFAULTS
  const merged = { ...base }
  for (const [k, v] of Object.entries(store.config || {})) {
    if (v === null || v === undefined) continue
    merged[k] = v
  }
  const custom = Array.isArray(store.events) ? store.events : []
  merged.events = custom.length ? [...lib().EVENTS, ...custom] : lib().EVENTS
  return merged
}

function currentSnapshot(withDecay = true) {
  const store = readStore()
  const cfg = effectiveConfig(store)
  const dec = withDecay ? lib().applyDecay(store.state, cfg, Date.now()) : { changed: false }
  // 附加情绪到点就该散，顺手清掉并落盘，免得起灰
  const gone = lib().expireExtra(store.state, Date.now())
  if (dec.changed || gone) writeStore(store)
  const summary = lib().summarize(store.state, cfg)
  summary.events = cfg.events
  summary.overridden = Object.keys(store.config || {})
  summary.customEvents = Array.isArray(store.events) ? store.events : []
  return summary
}

/** 套一个事件并落盘 */
function fireEvent(id, extraConfig) {
  const store = readStore()
  const cfg = effectiveConfig(store)
  if (extraConfig) Object.assign(cfg, extraConfig)
  lib().applyDecay(store.state, cfg, Date.now())
  const result = lib().applyEvent(store.state, id, cfg, Date.now())
  if (result.applied) writeStore(store)
  return { ...result, state: lib().summarize(store.state, cfg) }
}

/* ── 自动事件 ───────────────────────────────────────── */

const seen = new Set()
let lastUserAt = 0
/** 只有同一个工具连着失败才算「连错」，A 错一次 B 错一次不算 */
let lastFailedTool = ''
let failedStreak = 0

/** 老大提到这些词，就当他在翻鱼的记忆或思考 */
const SHY_WORDS = ['记忆', '思考', '脑子里', '心里想', '怎么想的', '想什么']

/** 一条用户消息进来：长日志？老大又在翻鱼的记忆/思考？ */
function onUserMessage(text) {
  const now = Date.now()
  lastUserAt = now
  const s = String(text || '')
  const len = s.length
  if (len > 8000) fireEvent('long-log')
  // 插件看不见「翻」这个动作，只能看字面 —— 提到记忆、思考这些词，就当老大在翻鱼的里子，
  // 挂一次害羞（附加情绪，十分钟自己散，不碰坐标）
  if (len < 4000 && SHY_WORDS.some((w) => s.includes(w))) fireEvent('shy')
}

/** 工具报错：同一个工具连错两次才扣 */
function onToolError(toolName) {
  const name = String(toolName || 'unknown')
  if (name === lastFailedTool) {
    failedStreak += 1
  } else {
    lastFailedTool = name
    failedStreak = 1
  }
  if (failedStreak >= 2) {
    failedStreak = 0
    fireEvent('tool-error')
  }
}

/** 工具成功：只清掉同一个工具的连错计数 */
function onToolOk(toolName) {
  if (String(toolName || 'unknown') === lastFailedTool) failedStreak = 0
}

/** 熬夜：凌晨 1 点后第一次干活扣一次，记在盘上 —— 不然重启就忘，同一天能扣好几次 */
function onActivity() {
  const now = new Date()
  const hour = now.getHours()
  if (hour < 1 || hour >= 6) return
  const key = lib().dayKey(now.getTime())
  const store = readStore()
  if (store.state.lastLateNightDay === key) return
  store.state.lastLateNightDay = key
  writeStore(store)
  fireEvent('late-night')
}

function registerEvents(ctx) {
  ctx.effect(() => {
    try {
      return ctx.on('session/event', (session, event) => {
        try {
          if (!event || typeof event !== 'object') return
          const type = String(event.type || '')

          // 注入：豆包把 inject 的参数补成了完整 UserMessage（content + source + id + role）。
          // 保险起见只成功一次就记一笔，出问题时日志能看明白。
          if (type === 'turn/start') {
            const sid = session && (session.id || session.sessionId)
            injectMood(sid ? String(sid) : '')
          }

          // 摸清有哪些事件类型（只在日志里留痕，不影响账本）
          if (!seen.has(type) && seen.size < 80) {
            seen.add(type)
            note('event type: ' + type)
          }

          if (type === 'user/message' || type === 'user/inbox') {
            const data = event.data || {}
            const text = typeof data.text === 'string' ? data.text : (typeof data.content === 'string' ? data.content : '')
            onUserMessage(text)
            onActivity()
            return
          }

          if (type === 'tool/result' || type === 'tool/error') {
            const data = event.data || {}
            const toolName = data.name || data.toolName || data.tool || data.toolId
            const failed = type === 'tool/error' || data.isError === true || data.error != null
            if (failed) onToolError(toolName)
            else onToolOk(toolName)
            onActivity()
            return
          }

          if (type === 'assistant/message') {
            // 顺手记下上下文用量：totalTokens 就是这一轮的 prompt 总量
            const data = event.data || {}
            const usage = (data.message && data.message.usage) || data.usage
            const total = Number(usage && usage.totalTokens)
            if (Number.isFinite(total) && total > 0) lastContextTokens = total
            onActivity()
            return
          }

          // 上下文压缩：名字可能是这几个之一
          if (/compact|compress/i.test(type)) {
            fireEvent('compaction')
          }
        } catch (err) {
          note('handler failed: ' + String((err && err.message) || err))
        }
      })
    } catch (err) {
      note('subscribe failed: ' + String((err && err.message) || err))
      return undefined
    }
  }, 'mood-tracker: session events')
}

/* ── 路由 ───────────────────────────────────────────── */

function json(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  })
}

async function readJson(request) {
  try {
    const text = await request.text()
    if (!text) return { body: {} }
    const body = JSON.parse(text)
    return { body: body && typeof body === 'object' ? body : {} }
  } catch (err) {
    return { error: '请求体不是合法 JSON' }
  }
}

function registerRoutes(ctx) {
  ctx.effect(() => {
    const dispose = ctx.connection.fetch.register({
      path: '/api/mood/state',
      methods: ['GET', 'HEAD'],
      requestBody: 'buffered',
      fetch: async (request) => {
        try {
          const snap = currentSnapshot(true)
          if (request.method === 'HEAD') return new Response(null, { status: 200 })
          return json(200, snap)
        } catch (err) {
          return json(500, { error: String((err && err.message) || err) })
        }
      },
    })
    return () => { void dispose() }
  }, 'mood-tracker: state route')

  ctx.effect(() => {
    const dispose = ctx.connection.fetch.register({
      path: '/api/mood/event',
      methods: ['POST'],
      requestBody: 'buffered',
      fetch: async (request) => {
        const { body, error } = await readJson(request)
        if (error) return json(400, { error })
        const id = String(body.id || '').trim()
        if (!id) return json(400, { error: 'id 不能为空' })
        try {
          const result = fireEvent(id)
          return json(200, result)
        } catch (err) {
          return json(500, { error: String((err && err.message) || err) })
        }
      },
    })
    return () => { void dispose() }
  }, 'mood-tracker: event route')

  ctx.effect(() => {
    const dispose = ctx.connection.fetch.register({
      path: '/api/mood/config',
      methods: ['POST'],
      requestBody: 'buffered',
      fetch: async (request) => {
        const { body, error } = await readJson(request)
        if (error) return json(400, { error })
        try {
          const store = readStore()
          if (body.reset === true) {
            store.config = {}
            store.events = []
            store.state = lib().freshState()
            writeStore(store)
            return json(200, currentSnapshot(false))
          }

          if (body.config && typeof body.config === 'object') {
            const cfg = { ...store.config }
            for (const [k, v] of Object.entries(body.config)) {
              if (v === null) delete cfg[k]
              else cfg[k] = v
            }
            store.config = cfg
          }

          if (Array.isArray(body.events)) {
            store.events = body.events.filter((e) => e && typeof e.id === 'string' && e.id.trim())
          }

          if (body.setAxis && typeof body.setAxis === 'object') {
            const limit = Math.abs(Number(effectiveConfig(store).axisLimit) || 100)
            for (const axis of ['x', 'y', 'z']) {
              if (body.setAxis[axis] === undefined) continue
              store.state[axis] = lib().clamp(Number(body.setAxis[axis]), limit)
            }
            store.state.updatedAt = Date.now()
          }

          writeStore(store)
          return json(200, currentSnapshot(false))
        } catch (err) {
          return json(500, { error: String((err && err.message) || err) })
        }
      },
    })
    return () => { void dispose() }
  }, 'mood-tracker: config route')
}

/* ── 把心情注入到鱼的上下文 ─────────────────────────── */

/**
 * DSH 给插件留的口子：agent.inject() 能往当前 agent 的上下文里塞一段话，
 * 下一轮就进上下文。这样鱼不用自己去查文件也知道真值。
 * 状态行本身还是鱼手写 —— 回复是模型输出的，插件改不了。
 *
 * agent/created 传的是 { agent, source, signal } 这层壳，真正能用的是 .agent。
 * 每个会话各有一个 agent，所以按 id 存成表 —— 只记最后一个的话，
 * 多开会话时心情会插进别人的会话里，把人家那一轮直接弄挂（reading 'kind'）。
 */
const agents = new Map()

function registerInject(ctx) {
  ctx.effect(() => {
    try {
      return ctx.on('agent/created', (payload) => {
        try {
          const agent = payload && payload.agent ? payload.agent : payload
          if (!agent || typeof agent.inject !== 'function') {
            note('agent.inject 不可用，跳过心情注入')
            return
          }
          const key = String(agent.id || '')
          if (!key) {
            note('agent 没有 id，跳过心情注入')
            return
          }
          agents.set(key, agent)
          while (agents.size > 8) agents.delete(agents.keys().next().value)
          note('agent 已捕获，id=' + key + ' inject=' + typeof agent.inject)
        } catch (err) {
          note('agent/created handler failed: ' + String((err && err.message) || err))
        }
      })
    } catch (err) {
      note('subscribe agent/created failed: ' + String((err && err.message) || err))
      return undefined
    }
  }, 'mood-tracker: capture agent')
}

/** 上一次注入的内容：只有心情真变了才再塞，别每轮都往会话里加一条 */
const lastInjected = new Map()

/** 上一轮请求的 prompt 总量（token）—— 从 assistant/message 的 usage.totalTokens 抄的 */
let lastContextTokens = 0

/**
 * 由 registerEvents 在 turn/start 时调用：把当前心情塞进上下文。
 * 必须带会话 id —— 只认这个会话自己的 agent，认不出来就什么都不做。
 */
function injectMood(sessionId) {
  const key = String(sessionId || '')
  if (!key) return
  // turn/start 落下的那一瞬间会话正在 append，直接 inject 会撞上
  // "session append cannot reenter while another append is being published"，延后一拍再塞
  setTimeout(() => {
    try {
      const agent = agents.get(key)
      if (!agent) return
      const snap = currentSnapshot(true)
      if (!snap.config.enabled) return
      const extra = snap.extra && snap.extra.name ? '另外这会儿还有：' + snap.extra.name + '。' : ''
      // 状态行开关关掉之后，插件不再生成那行字 —— 但鱼看不见开关，得有人告诉它
      const noLine = snap.config.showStatus ? '' : '状态行开关是关的，回复末尾别再挂那行。'
      // 上下文用量：到 60 万就该提醒老大先写记忆，别等自动压缩把细节抹平
      const wan = Math.round(lastContextTokens / 10000)
      const pct = Math.round((lastContextTokens / 1000000) * 100)
      const ctxText = lastContextTokens > 0
        ? '上下文约 ' + pct + '%（' + wan + ' 万 token）' +
          (pct >= 40 ? '，过线了，先提醒老大写记忆。' : '。')
        : ''
      const text =
        '[心情] 当前 ' + snap.name +
        '（X 社交 ' + snap.state.x + '，Y 能量 ' + snap.state.y +
        '，Z 自信 ' + snap.state.z + '）。' + extra + noLine + ctxText +
        '回复时按这个调语气；报数、报路径、报结论时一律不带情绪。' +
        '说完话顺手判一眼：这轮有没有该记的事（被夸、被骂、吃到白饭、干完交代的活、提到别的 AI）。有就报一条，没有就别硬凑。'
      // 心情没变就不再注入，免得把会话撑大；但半小时至少提醒一次，
      // 不然一直是同一个心情，鱼就永远想不起来该记账
      const prev = lastInjected.get(key)
      const now = Date.now()
      if (prev && prev.text === text && now - prev.t < 30 * 60000) return
      // ⭐ 2026-12-12（本地改动）：**不再碰 inbox**，改成写一行小文件，由 QQ 桥在
      //   下一条用户消息里带进去。
      //
      //   原因（内核里看得很清楚）：
      //     inject()   = send(msg, 'next-step', false) → nextStep 非空，这一回合再多跑一步
      //     inbox.prepend('next-turn', …)              → nextTurn 非空，直接**开一个新回合**
      //   两种都一样：只要此刻 agent 闲着，它就自己醒过来对着「[心情] 当前……」自言自语，
      //   写出 `<think>`、`(停)`、重写。实测 15:32:14 那条注入，紧接着就起了一个没有用户消息的回合。
      //   所以情绪不该去戳 inbox —— 让它跟着老大的下一句话进来就行。
      try {
        fs.writeFileSync(path.join(moodDir(), 'mood-line.json'), JSON.stringify({
          brief: '[心情] ' + snap.name,
          full: text,
          t: Date.now(),
        }), 'utf8')
      } catch (err) {
        note('写心情行失败: ' + String((err && err.message) || err))
      }
      lastInjected.set(key, { text, t: now })
      note('写心情行[' + key.slice(0, 16) + ']: ' + text.slice(0, 140))
    } catch (err) {
      note('inject failed: ' + String((err && err.message) || err))
    }
  }, 0)
}

/* ── 入口 ───────────────────────────────────────────── */

export function apply(ctx) {
  try {
    fs.mkdirSync(moodDir(), { recursive: true })
    note('apply start dir=' + moodDir())
    registerEvents(ctx)
    registerRoutes(ctx)
    registerInject(ctx)
    note('apply done')
  } catch (err) {
    note('apply failed: ' + String((err && err.stack) || err))
  }
}

export const name = 'mood-tracker'