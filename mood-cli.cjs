/**
 * 命令行报心情事件：`node mood-cli.cjs praise`
 * 读 mood.json → 按 lib/mood.js 算 → 写回。
 * 语义事件（夸、骂、给白饭）插件猜不出来，就由这条命令补上。
 */
const fs = require('fs')
const path = require('path')
const mood = require('./lib/mood.js')

const FILE = process.env.MOOD_FILE || 'E:/deepseek/dsh-mood/data/mood.json'
const extra = {}
if (process.env.MOOD_CONFIG) {
  try { Object.assign(extra, JSON.parse(process.env.MOOD_CONFIG)) } catch { /* 忽略 */ }
}

function read() {
  try {
    return JSON.parse(fs.readFileSync(FILE, 'utf8'))
  } catch {
    return { state: mood.freshState(), config: {}, events: [] }
  }
}

function backupsDir() {
  return path.join(path.dirname(FILE), 'backups')
}

const pad2 = (n) => String(n).padStart(2, '0')
/** 本地日期，跟 lib 里的 dayKey 一码事 —— 别用 toISOString，那是 UTC，凌晨会对不上 */
function localDay(d = new Date()) {
  return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate())
}

/** 当天第一次写盘之前，先把改动前的样子存一份。只留最近 7 份。 */
function backupToday() {
  try {
    const dir = backupsDir()
    const target = path.join(dir, `mood-${localDay()}.json`)
    if (fs.existsSync(target) || !fs.existsSync(FILE)) return
    fs.mkdirSync(dir, { recursive: true })
    fs.copyFileSync(FILE, target)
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
 * 抢一个独占锁：插件那边也可能同时在写，不排队就会互相盖。
 * 2026-12-12：跟插件那边同步——锁主进程没了就立刻清，不再干等三十秒；
 * 默认等 10 秒（以前 3 秒，稍微排队就报 timeout，鱼以为卡死）。
 */
function acquireLock(dir, name, timeoutMs = 10000) {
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
          /* 已经被清掉 */
        }
      }
    } catch (err) {
      if (err.code !== 'EEXIST') throw err
      let 可以清 = false
      try {
        const owner = Number(String(fs.readFileSync(lockPath, 'utf8')).trim()) || 0
        const age = Date.now() - fs.statSync(lockPath).mtimeMs
        let 活着 = false
        if (owner && owner !== process.pid) {
          try {
            process.kill(owner, 0)
            活着 = true
          } catch (e) {
            活着 = !!(e && e.code === 'EPERM')
          }
        }
        if (owner && !活着) 可以清 = true
        else if (!owner && age > 30000) 可以清 = true
        else if (owner && age > 10 * 60000) 可以清 = true
      } catch {
        /* 当别人的继续等 */
      }
      if (可以清) {
        try {
          fs.unlinkSync(lockPath)
        } catch {
          /* 别人先清了 */
        }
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

function write(store) {
  const dir = path.dirname(FILE)
  fs.mkdirSync(dir, { recursive: true })
  const release = acquireLock(dir, 'mood')
  try {
    backupToday()
    const tmp = FILE + '.tmp'
    fs.writeFileSync(tmp, JSON.stringify(store, null, 2), 'utf8')
    fs.renameSync(tmp, FILE)
  } finally {
    release()
  }
}

function cfgOf(store) {
  const cfg = { ...mood.DEFAULTS, ...(store.config || {}) }
  const custom = Array.isArray(store.events) ? store.events : []
  cfg.events = custom.length ? [...mood.EVENTS, ...custom] : mood.EVENTS
  return cfg
}

const cmd = process.argv[2]
const store = read()
const cfg = cfgOf(store)
Object.assign(cfg, extra)
mood.applyDecay(store.state, cfg, Date.now())

if (cmd === 'config') {
  const pairs = process.argv.slice(3)
  if (!pairs.length) {
    console.log(JSON.stringify(store.config || {}, null, 2))
    process.exit(0)
  }
  const next = { ...(store.config || {}) }
  for (const pair of pairs) {
    const [k, v] = String(pair).split('=')
    if (!k) continue
    if (v === undefined) {
      delete next[k]
      continue
    }
    const n = Number(v)
    next[k] = Number.isFinite(n) ? n : v === 'true' ? true : v === 'false' ? false : v
  }
  write({ state: store.state, config: next, events: store.events || [] })
  console.log('✓ 配置已更新：' + JSON.stringify(next))
  process.exit(0)
}

if (cmd === 'backup') {
  const dir = backupsDir()
  fs.mkdirSync(dir, { recursive: true })
  const d = new Date()
  const stamp = localDay(d) + '-' + pad2(d.getHours()) + pad2(d.getMinutes()) + pad2(d.getSeconds())
  const target = path.join(dir, 'manual-' + stamp + '.json')
  fs.copyFileSync(FILE, target)
  console.log('✓ 备份到 ' + target)
  process.exit(0)
}

if (cmd === 'export') {
  process.stdout.write(JSON.stringify(store, null, 2) + '\n')
  process.exit(0)
}

if (cmd === 'reset') {
  const clean = {
    state: mood.freshState(),
    config: store.config || {},
    events: store.events || [],
  }
  write(clean)
  console.log('✓ 心情清空了（配置和自定义判据都留着，改动前那份已备份）')
  console.log(mood.statusLine(clean.state, cfg))
  process.exit(0)
}

if (!cmd || cmd === 'show' || cmd === 'list') {
  console.log('状态: ' + mood.stateName(store.state, cfg))
  console.log('坐标: X=' + store.state.x + ' Y=' + store.state.y + ' Z=' + store.state.z)
  const summary = mood.summarize(store.state, cfg)
  console.log('今天: +' + summary.dayGain + ' / −' + summary.dayLoss +
    '  (X ' + summary.dayGainByAxis.x + '/' + summary.dayLossByAxis.x +
    ' · Y ' + summary.dayGainByAxis.y + '/' + summary.dayLossByAxis.y +
    ' · Z ' + summary.dayGainByAxis.z + '/' + summary.dayLossByAxis.z + ')')
  console.log('状态行: ' + mood.statusLine(store.state, cfg))
  console.log('')
  console.log('可用事件:')
  for (const e of cfg.events) {
    let desc
    if (e.deltas && typeof e.deltas === 'object') {
      desc = ['x', 'y', 'z']
        .filter((a) => Number(e.deltas[a]))
        .map((a) => a.toUpperCase() + (Number(e.deltas[a]) > 0 ? '+' : '') + Number(e.deltas[a]))
        .join(' ')
    } else {
      desc = (e.axis || '?').toUpperCase() + ' ' + (Number(e.delta) > 0 ? '+' : '') + String(e.delta)
    }
    console.log('  ' + String(e.id).padEnd(22) + desc.padEnd(18) + e.label)
  }
  write(store)
  process.exit(0)
}

const result = mood.applyEvent(store.state, cmd, cfg, Date.now())
if (result.applied) {
  write(store)
  console.log('✓ ' + cmd + '  ' + (result.delta > 0 ? '+' : '') + result.delta + ' → ' + result.axisLabel)
} else {
  write(store)
  console.log('✗ 没生效: ' + result.reason)
}
console.log('现在: ' + mood.stateName(store.state, cfg) +
  '  (X:' + store.state.x + ' Y:' + store.state.y + ' Z:' + store.state.z + ')')
console.log(mood.statusLine(store.state, cfg))