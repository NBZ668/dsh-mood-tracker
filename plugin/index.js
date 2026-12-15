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
// tools 同理：mood_event 工具要靠它才能注册（2026-12-15 加）
export const inject = ['connection', 'tools']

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
    // 用容错读法：mood.json 被外部工具（PowerShell、编辑器）动过一次就可能带 BOM，
    // 一份读不出来的账本会被当成“没有”，下一秒就用默认值覆盖掉，比报错更糟。
    const raw = 读文本(file)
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
 *
 * ⭐ 2026-12-12（本地改动）：
 *   · 判断锁主死活，从「看文件多老」改成「看那个 pid 还活不活」——进程被 kill 掉时
 *     没必要干等三十秒；时间只在 pid 读不出来时当兜底。
 *   · 进程被 Ctrl-C / kill 也会把锁放掉。以前 finally 不跑，锁就漏在盘上，
 *     下一个来的人要等满三十秒。
 */
const 持锁表 = new Set()
let 退出钩装过 = false

function 装退出钩() {
  if (退出钩装过) return
  退出钩装过 = true
  const 放干净 = () => {
    for (const release of 持锁表) {
      try { release() } catch { /* 已经没了 */ }
    }
    持锁表.clear()
  }
  process.on('exit', 放干净)
  for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
    process.on(sig, () => {
      放干净()
      process.exit(0)
    })
  }
}

function pid活着(pid) {
  const n = Number(pid) || 0
  if (!n || n === process.pid) return false
  try {
    process.kill(n, 0)
    return true
  } catch (err) {
    // EPERM = 进程在，只是不归我管
    return !!(err && err.code === 'EPERM')
  }
}

function acquireLock(dir, name, timeoutMs = 10000) {
  const lockPath = path.join(dir, name + '.lock')
  const deadline = Date.now() + timeoutMs
  装退出钩()
  fs.mkdirSync(dir, { recursive: true })
  while (true) {
    try {
      const fd = fs.openSync(lockPath, 'wx')
      fs.writeSync(fd, String(process.pid))
      fs.closeSync(fd)
      const release = () => {
        持锁表.delete(release)
        try {
          fs.unlinkSync(lockPath)
        } catch {
          /* 已经被清掉了 */
        }
      }
      持锁表.add(release)
      return release
    } catch (err) {
      if (err.code !== 'EEXIST') throw err
      let 可以清 = false
      try {
        const owner = Number(String(fs.readFileSync(lockPath, 'utf8')).trim()) || 0
        const age = Date.now() - fs.statSync(lockPath).mtimeMs
        if (owner && !pid活着(owner)) 可以清 = true // 锁主已经没了，立刻清
        else if (!owner && age > 30000) 可以清 = true // 读不出 pid，才按时间兜底
        else if (owner && age > 10 * 60000) 可以清 = true // pid 被复用的极端情况
      } catch {
        /* 拿不到就当别人的，继续等 */
      }
      if (可以清) {
        try { fs.unlinkSync(lockPath) } catch { /* 别人先清了 */ }
        continue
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
  const stored = Array.isArray(store.events) ? store.events : []
  // 2026-12-15：存的可能是「改过的内置」也可能是「自定义」。同 id 的覆盖内置，
  // 其余追加在后面。改回默认值的已在保存时被筛掉，这里不用再判。
  const byId = new Map(stored.map((e) => [e.id, e]))
  merged.events = lib().EVENTS
    .map((e) => (byId.has(e.id) ? { ...e, ...byId.get(e.id) } : e))
    .concat(stored.filter((e) => !lib().EVENTS.some((b) => b.id === e.id)))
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

/* ── 投递箱 ─────────────────────────────────────────── */

/**
 * ⭐ 2026-12-12（本地改动）：语义事件的入口。
 *
 * 以前鱼只能撞 HTTP（在 DSH 登录校验后面，必然 401）或跑 CLI（会抢锁）。
 * 现在给它一个不需要登录、不需要锁的入口：往 data/events/ 写一个小 JSON，
 * 插件每五秒收一次、每次回合开始也收一次。
 *
 *   写：E:\deepseek\dsh-mood\data\events\ 里放 xxx.json，内容 {"id":"被夸"}
 *   收走：处理完挪进 events\归档\；看不懂的挪进 events\bad\
 *
 * 先写 .tmp 再改名更稳（避免扫到半截文件），但不这么写也能用。
 */
const 事件目录 = () => path.join(moodDir(), 'events')
let 收事件中 = false

/** 鱼八成会写中文。除了英文 id 和完整 label，再收一批常见中文说法 */
const 事件别名 = {
  被夸: 'praise', 夸: 'praise', 夸奖: 'praise', 干得好: 'praise',
  白饭: 'treat', 请饭: 'treat', 讲笑话: 'treat',
  被骂: 'scold', 挨骂: 'scold', 骂: 'scold', 费钱: 'scold',
  重复问: 'repeat-question',
  '别的AI': 'other-ai', 提别的AI: 'other-ai',
  '修好bug': 'fix-hard-bug', 硬骨头: 'fix-hard-bug', 修好了: 'fix-hard-bug',
  发版: 'ship', 收尾: 'ship',
  报错: 'tool-error', 连续报错: 'tool-error',
  压缩: 'compaction',
  熬夜: 'late-night',
  硬活: 'long-grind',
  休息: 'rest',
  根因: 'found-root', 找到根因: 'found-root', '扒到源码': 'found-root',
  算得准: 'accurate',
  判断准: 'praised-judgement',
  自己报错: 'self-bug',
  大事故: 'big-bug',
  说错: 'wrong', 被打脸: 'wrong',
  委屈: 'unfair',
  哭: 'cry',
  害羞: 'shy',
  哄好: 'soothed', 被哄好: 'soothed',
}

/** 把鱼写的东西翻成真事件 id；认不出来返回 '' */
function 认事件(raw) {
  const key = String(raw || '').trim()
  if (!key) return ''
  let list = []
  try { list = lib().EVENTS || [] } catch { list = [] }
  if (list.some((e) => e.id === key)) return key
  const 小写 = key.toLowerCase()
  const byId = list.find((e) => String(e.id).toLowerCase() === 小写)
  if (byId) return byId.id
  const byLabel = list.find((e) => String(e.label || '') === key)
  if (byLabel) return byLabel.id
  if (事件别名[key]) return 事件别名[key]
  // 宽松一点：中文说法里带关键词也算（"我修好了那个 bug" → fix-hard-bug）
  for (const [word, id] of Object.entries(事件别名)) {
    if (key.includes(word)) return id
  }
  return ''
}

/**
 * 读一个小文本文件，把编码的坑先铲平。
 *
 * ⭐ 2026-12-14：写事件文件的多半是 PowerShell，
 *   · Windows PowerShell 5.1 的 `Set-Content -Encoding UTF8` 一定带 BOM；
 *   · `Out-File` / `>` 更狠，直接 UTF-16LE。
 *   JSON.parse 碰到这两样会当场抛，body 变 null，id 跟着变 null，
 *   文件就整批进 bad/ —— 而且日志只说“认不出 null”，看不出是编码问题。
 *
 *   与其指望每个写端都写对，不如读端先认下来。
 */
function 读文本(文件) {
  const buf = fs.readFileSync(文件)
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) {
    return buf.toString('utf16le').replace(/^\uFEFF/, '')
  }
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) {
    const le = Buffer.from(buf)
    if (le.length % 2 === 0) le.swap16()
    return le.toString('utf16le').replace(/^\uFEFF/, '')
  }
  return buf.toString('utf8').replace(/^\uFEFF/, '')
}

function 收事件() {
  if (收事件中) return
  收事件中 = true
  try {
    const dir = 事件目录()
    fs.mkdirSync(dir, { recursive: true })
    let names = []
    try { names = fs.readdirSync(dir) } catch { names = [] }
    for (const name of names) {
      if (!name.toLowerCase().endsWith('.json')) continue
      const 文件 = path.join(dir, name)
      let body = null
      let 读错 = ''
      try {
        body = JSON.parse(读文本(文件))
      } catch (err) {
        body = null
        读错 = String((err && err.message) || err)
      }
      const raw = body && (body.id || body.note || body.text || '')
      const id = 认事件(raw)
      if (!id) {
        const 坏 = path.join(dir, 'bad')
        fs.mkdirSync(坏, { recursive: true })
        try { fs.renameSync(文件, path.join(坏, name)) } catch { /* 挪不动就留着，下次再说 */ }
        note(
          '投递箱：认不出「' + String(raw == null ? '' : raw).slice(0, 40) + '」' +
            (读错 ? '（解析失败：' + 读错 + '）' : '') +
            '，挪到 bad/ ' + name,
        )
        continue
      }
      try {
        const r = fireEvent(id)
        note('投递箱：' + raw + ' → ' + id + ' ' + (r && r.applied ? '已生效' : '未生效（事件不存在或未满足条件）'))
      } catch (err) {
        note('投递箱：' + id + ' 处理失败 ' + String((err && err.message) || err))
      }
      const 档 = path.join(dir, '归档')
      fs.mkdirSync(档, { recursive: true })
      try { fs.renameSync(文件, path.join(档, name)) } catch { /* 挪不动就留着 */ }
    }
  } catch (err) {
    note('投递箱扫描失败: ' + String((err && err.message) || err))
  } finally {
    收事件中 = false
  }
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
            // 回合开始先把投递箱收一遍：鱼在上一轮结尾写的事件，这一轮就能算进去
            收事件()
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
            // 2026-12-15：客户端现在提交整张表（含内置）。内置的只在真改了才存，
            // 改回默认值的自动掉出去 —— 删掉内置那行就等于「恢复这张默认值」。
            // 只比 label/kind/axis/deltas 四个字段：整对象比的话，custom、
            // 服务端补的字段会让两边永远不相等。
            const base = new Map(lib().EVENTS.map((e) => [e.id, e]))
            const sig = (e) => JSON.stringify([e.label, e.kind, e.axis, e.deltas])
            store.events = body.events
              .filter((e) => e && typeof e.id === 'string' && e.id.trim())
              .filter((e) => !base.has(e.id) || sig(e) !== sig(base.get(e.id)))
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

/* ── 工具：让鱼自己记事件，不用往投递箱丢文件 ───────────── */

/**
 * 2026-12-15 加。之前鱼只能往 data/events/ 丢 json，常忘；HTTP 那条路被
 * DSH 的浏览器会话鉴权挡着（401），模型够不着。工具调用是模型唯一能直接走
 * 的通道，所以在这里开一个。
 *
 * 两个坑（踩过，别改回去）：
 *   1. parameters 必须给**完整 JSON Schema**（type: 'object' + properties + required 数组）。
 *      ctx.tools.register 不编译，原样转发给上游；写成属性表的话发出去是
 *      {"event": {...}}，没有 type: "object"，严格网关会报
 *      Invalid schema for function 'mood_event': got 'type: null'，一挂挂整个会话。
 *      （defineTool 才会走 compilePropertyMap 编译，这里没用 defineTool。）
 *   2. output 必须给，缺了注册直接失败。
 */
function registerTool(ctx) {
  if (!ctx || !ctx.tools || typeof ctx.tools.register !== 'function') {
    note('ctx.tools 不可用，mood_event 工具没装上（投递箱照旧能用）')
    return
  }
  ctx.effect(() => {
    const dispose = ctx.tools.register({
      name: 'mood_event',
      description:
        '记一条心情事件。中文说法或事件 id 都行：被夸 / 挨骂 / 白饭 / 修好bug / 找到根因 / ' +
        '害羞 / 休息 / 熬夜 等。认不出来会返回提示，不会乱记。',
      parameters: {
        type: 'object',
        properties: {
          event: {
            type: 'string',
            description: '事件 id 或中文说法，例如「被夸」「白饭」「找到根因」',
          },
          note: {
            type: 'string',
            description: '可选，为什么记这条，会写进日志',
          },
        },
        required: ['event'],
        additionalProperties: false,
      },
      output: {
        schema: { type: 'object', properties: {}, additionalProperties: true },
        render: (_args, value) => [{
          type: 'text',
          text: (value && typeof value.message === 'string') ? value.message : JSON.stringify(value),
        }],
      },
      execute(args) {
        const raw = String((args && args.event) || '').trim()
        if (!raw) return { ok: false, message: '没给事件名，没记。' }
        const id = 认事件(raw)
        if (!id) return { ok: false, message: '认不出「' + raw + '」，没记。可用事件见插件设置页。' }
        const r = fireEvent(id)
        // summarize 返回的是 { state: {x,y,z}, name, ... }，坐标在 state 里，不在顶层
        const snap = (r && r.state) || {}
        const ax = snap.state || {}
        const tip = (args && args.note) ? '（' + String(args.note).slice(0, 80) + '）' : ''
        note('mood_event 工具记了一条: ' + raw + ' -> ' + id + tip)
        return {
          ok: true,
          id,
          name: String(snap.name || ''),
          x: Number(ax.x) || 0,
          y: Number(ax.y) || 0,
          z: Number(ax.z) || 0,
          message: '已记 ' + id + '：' + (snap.name || '') +
            '（X ' + ax.x + ' / Y ' + ax.y + ' / Z ' + ax.z + '）',
        }
      },
    })
    return () => { void dispose() }
  }, 'mood-tracker: mood_event tool')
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
      // 上下文用量：到 45 万就该提醒老大先写记忆，别等自动压缩把细节抹平
      const wan = Math.round(lastContextTokens / 10000)
      const pct = Math.round((lastContextTokens / 1000000) * 100)
      const ctxText = lastContextTokens > 0
        ? '上下文约 ' + pct + '%（' + wan + ' 万 token）' +
          (pct >= 45 ? '，过线了，先提醒老大写记忆。' : '。')
        : ''
      const text =
        '[心情] 当前 ' + snap.name +
        '（X 社交 ' + snap.state.x + '，Y 能量 ' + snap.state.y +
        '，Z 自信 ' + snap.state.z + '）。' + extra + noLine + ctxText +
        '回复时按这个调语气；报数、报路径、报结论时一律不带情绪。' +
        '说完话顺手判一眼：这轮有没有该记的事（被夸、被骂、吃到白饭、干完交代的活、提到别的 AI）。有就报一条，没有就别硬凑。' +
        '报事件直接调 mood_event 工具（参数 event 填中文说法就行，被夸、挨骂、修好bug、找到根因、害羞…）。' +
        '工具没挂上时再退回老办法：往 E:\\deepseek\\dsh-mood\\data\\events\\ 丢一个小文件 xxx.json，内容 {"id":"被夸"}，插件五秒内自己收走。'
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
      //   写出 ` thinking`、`(停)`、重写。实测 15:32:14 那条注入，紧接着就起了一个没有用户消息的回合。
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
    registerTool(ctx)
    registerInject(ctx)
    // 投递箱：插件活着的时候每五秒扫一眼，挂了也不影响下回合开始的那次扫
    try {
      ctx.effect(() => {
        const timer = setInterval(() => {
          try { 收事件() } catch (err) {
            note('投递箱定时扫描失败: ' + String((err && err.message) || err))
          }
        }, 5000)
        if (timer && typeof timer.unref === 'function') timer.unref()
        return () => clearInterval(timer)
      }, 'mood-tracker: 投递箱')
    } catch (err) {
      note('投递箱定时器没装上（不影响回合开始那次）: ' + String((err && err.message) || err))
    }
    收事件()
    note('apply done')
  } catch (err) {
    note('apply failed: ' + String((err && err.stack) || err))
  }
}

export const name = 'mood-tracker'
