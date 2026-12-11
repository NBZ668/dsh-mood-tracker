const {
  freshState, applyEvent, applyDecay, stateName, statusLine, expireExtra, EVENTS,
} = require('./lib/mood.js')

function show(tag, s) {
  console.log('  ' + tag.padEnd(16) + ' X:' + String(s.x).padStart(4) + ' Y:' + String(s.y).padStart(4) +
    ' Z:' + String(s.z).padStart(4) + '  → ' + stateName(s))
}

console.log('=== 1. 夸三次 ===')
let s = freshState()
for (let i = 0; i < 3; i++) applyEvent(s, 'praise')
show('夸三次', s)
console.log('  单日已用 加' + s.dayGain + ' 减' + s.dayLoss)

console.log('\n=== 2. 单日额度 ===')
s = freshState()
let ok = 0, blocked = 0
for (let i = 0; i < 6; i++) {
  const r = applyEvent(s, 'praise')
  if (r.applied) ok++; else blocked++
}
show('夸六次', s)
console.log('  生效 ' + ok + ' 次，被挡 ' + blocked + ' 次')

console.log('\n=== 3. 单次上限 ===')
s = freshState()
const r3 = applyEvent(s, 'fix-hard-bug', { perEventCap: 10 })
show('修好大 bug（单次限 10）', s)
console.log('  实际变化 ' + (r3.delta || 0))

console.log('\n=== 4. 被骂 + 长日志 ===')
s = freshState()
applyEvent(s, 'long-log')
applyEvent(s, 'scold')
applyEvent(s, 'self-bug')
show('塞日志/挨骂/写崩', s)

console.log('\n=== 5. 熬夜 + 压缩 ===')
s = freshState()
applyEvent(s, 'compaction')
applyEvent(s, 'compaction')
applyEvent(s, 'late-night')
show('压两次 + 熬夜', s)

console.log('\n=== 6. 组合：累但被夸 ===')
s = freshState()
applyEvent(s, 'compaction')
applyEvent(s, 'late-night')
applyEvent(s, 'praise')
show('又累又被夸', s)

console.log('\n=== 7. 组合：低自信 + 高社交 ===')
s = freshState()
applyEvent(s, 'praise')
applyEvent(s, 'praise')
applyEvent(s, 'wrong')
applyEvent(s, 'wrong')
show('挨夸又被冤', s)

console.log('\n=== 7b. 撒娇 ===')
s = freshState()
s.x = 45
s.y = 40
s.z = 5
show('人造：X45 Y40 Z5', s)

console.log('\n=== 8. 轴上限 ===')
s = freshState()
for (let i = 0; i < 20; i++) applyEvent(s, 'fix-hard-bug', { perDayCap: 0 })
show('狂加 20 次', s)
console.log('  轴上限 100，Y 实际 ' + s.y)

console.log('\n=== 9. 衰减 ===')
s = freshState()
applyEvent(s, 'praise')
applyEvent(s, 'praise')
show('衰减前', s)
const day1 = Date.now() + 24 * 3600 * 1000
applyDecay(s, {}, day1)
show('一天后', s)
const day3 = day1 + 3 * 24 * 3600 * 1000
const dd = applyDecay(s, {}, day3)
show('再过三天', s)
console.log('  补了 ' + dd.periods + ' 个周期')

console.log('\n=== 10. 总开关 ===')
s = freshState()
const off = applyEvent(s, 'praise', { enabled: false })
console.log('  关掉后：' + (off.applied ? '还能加' : '被挡 —— ' + off.reason))

console.log('\n=== 11. 状态行 ===')
s = freshState()
applyEvent(s, 'praise')
applyEvent(s, 'praise')
applyEvent(s, 'praise')
console.log('  ' + statusLine(s))

console.log('\n=== 12. 同一件事连着来要加码 ===')
s = freshState()
const hit = []
for (let i = 0; i < 3; i++) {
  const r = applyEvent(s, 'scold', { perDayFloor: 100, perEventFloor: 30 })
  hit.push(r.applied && r.applied[0] ? r.applied[0].delta : 0)
}
show('被骂三句', s)
console.log('  三次扣 X：' + hit.join(' / ') + '（第一句全价，往后加码，封顶 ×2）')

console.log('\n=== 13. 隔了一小时就不算连着 ===')
s = freshState()
const anHourAgo = Date.now() - 3600 * 1000
const c1 = applyEvent(s, 'scold', { perDayFloor: 100, perEventFloor: 30 }, anHourAgo)
const c2 = applyEvent(s, 'scold', { perDayFloor: 100, perEventFloor: 30 }, Date.now())
console.log('  隔一小时再骂：' + (c1.applied ? c1.applied[0].delta : 0) + ' / ' +
  (c2.applied ? c2.applied[0].delta : 0) + '（都该是 −15）')

console.log('\n=== 14. 附加情绪：害羞不占坐标 ===')
s = freshState()
applyEvent(s, 'shy', {})
console.log('  坐标一点没动：X' + s.x + ' Y' + s.y + ' Z' + s.z + '，挂上的是：' + (s.extra && s.extra.name))
console.log('  状态行：' + statusLine(s))
expireExtra(s, Date.now() + 11 * 60000)
console.log('  十一分钟后：' + statusLine(s) + '（自己散了）')

console.log('\n=== 15. 开心：被夸出来的 ===')
s = freshState()
for (let i = 0; i < 3; i++) applyEvent(s, 'praise', { perDayCap: 100 })
show('连夸三次', s)
console.log('  三轴一起往上才叫开心，缺一个就落回亲近或粘人')

console.log('\n=== 16. 放心：委屈完挨哄 ===')
s = freshState()
for (let i = 0; i < 3; i++) applyEvent(s, 'scold', { perDayFloor: 100 })
show('连挨三句', s)
applyEvent(s, 'soothed', { perDayFloor: 100 })
show('被哄好', s)
console.log('  骂狠了会先到厌恶（X ≤ −60 压过一切），被哄回来就落「放心」')

console.log('\n=== 17. 骄傲上天：三轴全满 ===')
s = { ...freshState(), x: 100, y: 100, z: 100 }
show('满格', s)
s = { ...freshState(), x: 100, y: 100, z: 99 }
show('差一点', s)

console.log('\n事件表 ' + EVENTS.length + ' 条（自动 ' + EVENTS.filter((e) => e.kind === 'auto').length +
  ' / 语义 ' + EVENTS.filter((e) => e.kind === 'semantic').length + '）')