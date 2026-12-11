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

function write(store) {
  fs.mkdirSync(path.dirname(FILE), { recursive: true })
  fs.writeFileSync(FILE, JSON.stringify(store, null, 2), 'utf8')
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