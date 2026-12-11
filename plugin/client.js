/**
 * Client 半：大肥鱼情绪设置面板。
 *
 * 三块：
 *  - 现在：三个轴的横条 + 当前状态名（只读，每 5 秒拉一次）
 *  - 判据：事件表，每条一个输入框 + 步进按钮
 *  - 全局：上限、步进、衰减、开关、恢复默认
 */

window.__ModuleLoader__.load({
  id: '@nbzr66/dsh-mood-tracker',
  factory(require) {
    const React = require('react')
    const { useCallback, useEffect, useRef, useState } = React
    const h = React.createElement

    const NS = 'moodTracker'
    const PANEL_ID = 'mood-tracker'
    const STATE_PATH = '/api/mood/state'
    const CONFIG_PATH = '/api/mood/config'
    const POLL_MS = 5000

    const AXIS_META = {
      x: { label: 'X 社交', neg: '嫌弃', pos: '亲近' },
      y: { label: 'Y 能量', neg: '疲惫', pos: '兴奋' },
      z: { label: 'Z 自信', neg: '委屈', pos: '得意' },
    }

    /** 判定顺序就是这张表的顺序，越靠前越优先 */
    const RULES = [
      { name: '放心', cond: '15 分钟内被哄好过（看的是刚发生的事，不是坐标）' },
      { name: '开心', cond: 'X、Y、Z 三个轴一起往上（被夸出来的）' },
      { name: '厌恶', cond: 'X ≤ −60（最强排斥，优先于其它一切）' },
      { name: '依赖', cond: 'X 高 + Z 低' },
      { name: '撒娇', cond: 'X 高 + Y 高 · Z 没到飘' },
      { name: '粘人', cond: 'X 高 + Y 高' },
      { name: '困但黏人', cond: 'X 高 + Y 低' },
      { name: '飘飘然', cond: 'Z 高' },
      { name: '傲娇', cond: 'X 低 + Z 高' },
      { name: '生气', cond: 'X 低 + Z 稍微偏正' },
      { name: '带刺', cond: 'X 低 + Y 居中' },
      { name: '委屈', cond: 'X 低 + Z 低' },
      { name: '烦躁', cond: 'X 低 + Y 低' },
      { name: '蔫', cond: 'Y 低 + Z 低' },
      { name: '嫌弃', cond: 'X 低（还没低到 −60）' },
      { name: '疲惫 / 来劲 / 亲近 / 心虚', cond: '只有一个轴超过阈值' },
      { name: '平静', cond: '三个轴都没到阈值' },
      { name: '害羞', cond: '坐标之外的附加情绪，拎出来单独挂，10 分钟自己散' },
    ]

    const zh = {
      panel: '大肥鱼情绪',
      now: '现在',
      refresh: '立刻刷新一次',
      refreshed: '已刷新',
      nowHint: '只读 · 每轮自动更新',
      statusLabel: '当前状态',
      rules: '判定规则（点开看）',
      events: '判据 · 发生这些事，坐标怎么变',
      globals: '全局',
      axisLimit: '坐标轴上限',
      perEventCap: '单次加分上限',
      perEventFloor: '单次减分下限',
      perDayCap: '单日加分上限',
      perDayFloor: '单日减分下限',
      step: '步进值（点一下 ± 加多少）',
      decayPeriod: '衰减周期（小时）',
      decayRatio: '衰减比例（每次回归）',
      windowMinutes: '阈值（多少分才算这一轴在说话）',
      showStatus: '回复末尾显示状态行',
      enabled: '整个情绪系统开关',
      save: '保存',
      reset: '恢复默认',
      saved: '存好了',
      failed: '没存上',
      auto: '自动',
      semantic: '语境',
      custom: '自定义',
      customGroup: '自定义判据',
      addEvent: '+ 新增一条判据',
      eventName: '事件名',
      eventAxis: '轴',
      eventDelta: '分值',
      deleteEvent: '删',
      history: '最近变化',
    }

    const en = {
      panel: 'Mood tracker',
      now: 'Now',
      refresh: 'Refresh now',
      refreshed: 'Refreshed',
      nowHint: 'read-only · updated every turn',
      statusLabel: 'State',
      rules: 'How the state is picked',
      events: 'Rules · what moves which axis',
      globals: 'Global',
      axisLimit: 'Axis limit',
      perEventCap: 'Per-event gain cap',
      perEventFloor: 'Per-event loss floor',
      perDayCap: 'Per-day gain cap',
      perDayFloor: 'Per-day loss floor',
      step: 'Step (per ± click)',
      decayPeriod: 'Decay period (hours)',
      decayRatio: 'Decay ratio',
      windowMinutes: 'Threshold (what counts as speaking)',
      showStatus: 'Append status line to replies',
      enabled: 'Mood system master switch',
      save: 'Save',
      reset: 'Reset to defaults',
      saved: 'Saved',
      failed: 'Save failed',
      auto: 'auto',
      semantic: 'semantic',
      custom: 'custom',
      customGroup: 'Custom rules',
      addEvent: '+ Add a rule',
      eventName: 'Event',
      eventAxis: 'Axis',
      eventDelta: 'Delta',
      deleteEvent: 'del',
      history: 'Recent changes',
    }

    const S = {
      card: { background: 'var(--dsw-alias-bg-elevated, #252526)', border: '1px solid var(--dsw-alias-border-l1, #3a3a3c)', borderRadius: '10px', padding: '16px', marginBottom: '14px' },
      cardTitle: { fontSize: '15px', fontWeight: 600, marginBottom: '12px' },
      hint: { fontSize: '12px', color: 'var(--dsw-alias-label-tertiary, #8a8a90)' },
      row: { display: 'flex', alignItems: 'center', gap: '8px', padding: '7px 10px', borderRadius: '7px', background: 'var(--dsw-alias-bg-sunken, #2b2b2d)', marginBottom: '6px' },
      label: { flex: 1, fontSize: '13px', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
      input: { width: '64px', padding: '4px 6px', fontSize: '13px', borderRadius: '6px', border: '1px solid var(--dsw-alias-border-l1, #3a3a3c)', background: 'var(--dsw-alias-bg-base, #1e1e1e)', color: 'inherit', textAlign: 'center' },
      btn: { padding: '3px 9px', fontSize: '13px', borderRadius: '6px', border: '1px solid var(--dsw-alias-border-l1, #3a3a3c)', background: 'transparent', color: 'inherit', cursor: 'pointer' },
    }

    const AXIS_ORDER = ['x', 'y', 'z']

    function Bar({ axis, value, limit }) {
      const meta = AXIS_META[axis]
      const pct = Math.max(-100, Math.min(100, (Number(value) || 0) / Math.max(1, limit) * 100))
      const color = pct < 0 ? 'var(--dsw-alias-state-error-primary, #e05a5a)' : 'var(--dsw-alias-state-success-primary, #4caf7d)'
      return h('div', { style: { display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '10px' } },
        h('span', { style: { ...S.label, flex: '0 0 70px' } }, meta.label),
        h('span', { style: { fontSize: '11px', color: 'var(--dsw-alias-label-tertiary, #8a8a90)', flex: '0 0 32px' } }, meta.neg),
        h('div', { style: { flex: 1, height: '14px', borderRadius: '7px', background: 'var(--dsw-alias-bg-sunken, #2b2b2d)', position: 'relative', overflow: 'hidden' } },
          h('div', {
            style: {
              position: 'absolute',
              top: 0,
              bottom: 0,
              left: pct < 0 ? `calc(50% + ${pct / 2}%)` : '50%',
              width: `${Math.abs(pct) / 2}%`,
              background: color,
              borderRadius: '7px',
            },
          }),
          h('div', { style: { position: 'absolute', left: '50%', top: 0, bottom: 0, width: '1px', background: 'var(--dsw-alias-label-tertiary, #8a8a90)' } }),
        ),
        h('span', { style: { fontSize: '11px', color: 'var(--dsw-alias-label-tertiary, #8a8a90)', flex: '0 0 32px' } }, meta.pos),
        h('span', { style: { ...S.label, flex: '0 0 46px', textAlign: 'right', fontSize: '13px', fontWeight: 600, color } },
          (value > 0 ? '+' : '') + Number(value || 0)),
      )
    }

    function NumberRow({ label, value, onChange, min, max, step }) {
      const nudge = (dir) => {
        const next = (Number(value) || 0) + dir * (Number(step) || 1)
        const lo = min === undefined ? -Infinity : min
        const hi = max === undefined ? Infinity : max
        onChange(Math.max(lo, Math.min(hi, next)))
      }
      return h('div', { style: { ...S.row, background: 'transparent', padding: '5px 0' } },
        h('span', { style: S.label }, label),
        h('button', { type: 'button', style: S.btn, onClick: () => nudge(-1) }, '−'),
        h('input', {
          type: 'number',
          style: S.input,
          value: value === undefined || value === null ? '' : value,
          onChange: (e) => {
            const raw = e.target.value
            if (raw === '') { onChange(''); return }
            const n = Number(raw)
            if (Number.isFinite(n)) onChange(n)
          },
        }),
        h('button', { type: 'button', style: S.btn, onClick: () => nudge(1) }, '+'),
      )
    }

    function SwitchRow({ label, value, onChange }) {
      return h('div', { style: { ...S.row, background: 'transparent', padding: '5px 0' } },
        h('span', { style: S.label }, label),
        h('button', {
          type: 'button',
          onClick: () => onChange(!value),
          style: {
            width: '44px',
            height: '24px',
            borderRadius: '12px',
            border: 'none',
            cursor: 'pointer',
            position: 'relative',
            background: value ? 'var(--dsw-alias-state-success-primary, #4caf7d)' : 'var(--dsw-alias-bg-sunken, #3a3a3c)',
          },
        }, h('span', {
          style: {
            position: 'absolute',
            top: '3px',
            left: value ? '23px' : '3px',
            width: '18px',
            height: '18px',
            borderRadius: '50%',
            background: '#f2f2f2',
            transition: 'left .15s',
          },
        })),
      )
    }

    function MoodPanel({ t }) {
      const [snap, setSnap] = useState(null)
      const [draft, setDraft] = useState({ config: {}, events: [] })
      const [dirty, setDirty] = useState(false)
      const [toast, setToast] = useState('')
      const [busy, setBusy] = useState(false)
      // 用 ref 记「草稿被改过」：轮询请求可能正飞在半路，
      // 等它落地时 setState 里的 dirty 还是旧值，会把刚改的东西盖掉
      const dirtyRef = useRef(false)
      const markDirty = useCallback(() => {
        dirtyRef.current = true
        setDirty(true)
      }, [])

      const load = useCallback(async () => {
        try {
          const res = await fetch(STATE_PATH, { cache: 'no-store', credentials: 'include' })
          if (!res.ok) return
          const data = await res.json()
          setSnap(data)
          if (!dirtyRef.current) {
            setDraft({
              config: { ...(data.config || {}) },
              events: (data.events || []).map((e) => ({ ...e })),
            })
          }
        } catch (e) {
          /* 拉不到就保持上一次的样子 */
        }
      }, [])

      useEffect(() => {
        let alive = true
        const tick = async () => { if (alive) await load() }
        void tick()
        const timer = window.setInterval(tick, POLL_MS)
        return () => { alive = false; window.clearInterval(timer) }
      }, [load])

      const save = async () => {
        try {
          const res = await fetch(CONFIG_PATH, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              config: draft.config,
              events: draft.events.filter((e) => e.custom),
            }),
          })
          if (!res.ok) throw new Error('HTTP ' + res.status)
          const data = await res.json()
          setSnap(data)
          dirtyRef.current = false
          setDirty(false)
          setToast(t('saved'))
          window.setTimeout(() => setToast(''), 1600)
        } catch (e) {
          setToast(t('failed'))
          window.setTimeout(() => setToast(''), 2000)
        }
      }

      const resetAll = async () => {
        try {
          const res = await fetch(CONFIG_PATH, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ reset: true }),
          })
          if (!res.ok) return
          const data = await res.json()
          setSnap(data)
          setDraft({ config: { ...(data.config || {}) }, events: (data.events || []).map((e) => ({ ...e })) })
          dirtyRef.current = false
          setDirty(false)
        } catch (e) {
          /* 忽略 */
        }
      }

      const setCfg = (key, value) => {
        markDirty()
        setDraft((d) => ({ ...d, config: { ...d.config, [key]: value } }))
      }

      /** 一条事件同时动几个轴时，把每个轴的分值都摆出来 —— 只看一个数看不出它动了三处 */
      const deltaText = (ev) => {
        const d = ev && ev.deltas && typeof ev.deltas === 'object' ? ev.deltas : null
        if (!d) return ''
        const parts = ['x', 'y', 'z']
          .map((k) => ({ k: k.toUpperCase(), v: Number(d[k]) || 0 }))
          .filter((it) => it.v !== 0)
          .map((it) => it.k + (it.v > 0 ? '+' : '') + it.v)
        return parts.length > 1 ? parts.join(' · ') : ''
      }

      const setEventDelta = (id, value) => {
        markDirty()
        setDraft((d) => ({
          ...d,
          events: d.events.map((e) => {
            if (e.id !== id) return e
            // 多轴事件：面板上那个输入框改的是主轴，其余轴原样保留，别把它打回单轴
            if (e.deltas && typeof e.deltas === 'object') {
              const axis = e.axis || 'x'
              return { ...e, delta: value, deltas: { ...e.deltas, [axis]: value } }
            }
            return { ...e, delta: value }
          }),
        }))
      }

      /** 多轴事件：改某一个轴的分值 */
      const setEventAxisDelta = (id, axis, value) => {
        markDirty()
        setDraft((d) => ({
          ...d,
          events: d.events.map((e) => {
            if (e.id !== id) return e
            const base = e.deltas && typeof e.deltas === 'object'
              ? { x: Number(e.deltas.x) || 0, y: Number(e.deltas.y) || 0, z: Number(e.deltas.z) || 0 }
              : { x: 0, y: 0, z: 0 }
            return { ...e, deltas: { ...base, [axis]: value } }
          }),
        }))
      }

      const setEventField = (id, patch) => {
        markDirty()
        setDraft((d) => ({
          ...d,
          events: d.events.map((e) => (e.id === id ? { ...e, ...patch } : e)),
        }))
      }

      const addEvent = () => {
        markDirty()
        setDraft((d) => {
          const n = d.events.filter((e) => e.custom).length + 1
          return {
            ...d,
            events: [
              ...d.events,
              { id: 'custom-' + Date.now(), label: '新判据 ' + n, kind: 'semantic', custom: true, deltas: { x: 10, y: 0, z: 0 } },
            ],
          }
        })
      }

      const removeEvent = (id) => {
        markDirty()
        setDraft((d) => ({ ...d, events: d.events.filter((e) => e.id !== id) }))
      }

      const cfg = draft.config || {}
      const limit = Number(cfg.axisLimit) || 100
      const state = (snap && snap.state) || { x: 0, y: 0, z: 0 }

      const allEvents = draft.events || []
      const groups = AXIS_ORDER.map((axis) => ({
        axis,
        items: allEvents.filter((e) => e.axis === axis && !e.custom),
      }))
      const customEvents = allEvents.filter((e) => e.custom)

      return h('div', { style: { padding: '18px 20px', maxWidth: '760px', overflowY: 'auto', height: '100%' } },

        // 现在
        h('div', { style: S.card },
          h('div', { style: { display: 'flex', alignItems: 'baseline', marginBottom: '14px' } },
            h('span', { style: S.cardTitle }, t('now')),
            h('button', {
              type: 'button',
              title: t('refresh'),
              disabled: busy,
              style: { ...S.btn, marginLeft: '10px', fontSize: '13px', padding: '2px 8px', opacity: busy ? 0.5 : 1 },
              onClick: async () => {
                if (busy) return
                setBusy(true)
                try { await load() } finally {
                  setBusy(false)
                  setToast(t('refreshed'))
                  window.setTimeout(() => setToast(''), 1200)
                }
              },
            }, busy ? '…' : '↻'),
            h('span', { style: { ...S.hint, marginLeft: 'auto' } }, toast || t('nowHint')),
          ),
          ...AXIS_ORDER.map((axis) => h(Bar, { key: axis, axis, value: state[axis], limit })),
          h('div', { style: { display: 'flex', alignItems: 'center', gap: '12px', marginTop: '4px' } },
            h('span', { style: S.hint }, t('statusLabel')),
            h('span', { style: { fontSize: '19px', fontWeight: 700, color: 'var(--dsw-alias-state-warning-primary, #d99a3d)' } },
              (snap && snap.name) || '—'),
            snap && snap.extra && snap.extra.name
              ? h('span', { style: { fontSize: '13px', color: '#9a7bd1' } }, '· ' + snap.extra.name)
              : null,
            snap && snap.dayGain !== undefined
              ? h('span', { style: { ...S.hint, marginLeft: 'auto', textAlign: 'right' } },
                h('span', { style: { display: 'block' } }, `今天 +${snap.dayGain} / −${snap.dayLoss}`),
                snap.dayGainByAxis && snap.dayLossByAxis
                  ? h('span', { style: { display: 'block', fontSize: '10px', opacity: 0.7, marginTop: '2px' } },
                    ['x', 'y', 'z'].map((k) => k.toUpperCase() + ' +' + (Number(snap.dayGainByAxis[k]) || 0) +
                      '/−' + (Number(snap.dayLossByAxis[k]) || 0)).join(' · '))
                  : null)
              : null,
          ),
          h('details', { style: { marginTop: '10px', fontSize: '11px', color: 'var(--dsw-alias-label-tertiary, #8a8a90)' } },
            h('summary', { style: { cursor: 'pointer' } }, t('rules')),
            h('div', { style: { marginTop: '6px', lineHeight: 1.7 } },
              ...RULES.map((r) => h('div', { key: r.name },
                h('span', { style: { color: 'var(--dsw-alias-label-primary, #c8c8cc)' } }, r.name),
                ' —— ' + r.cond)),
            ),
          ),
        ),

        // 判据
        h('div', { style: S.card },
          h('div', { style: { ...S.cardTitle, marginBottom: '6px' } }, t('events')),
          ...groups.map((group) => h('div', { key: group.axis, style: { marginTop: '12px' } },
            h('div', { style: { fontSize: '12px', color: 'var(--dsw-alias-link, #6aa9e0)', fontWeight: 600, marginBottom: '6px' } },
              AXIS_META[group.axis].label + ' · ' + AXIS_META[group.axis].neg + ' ↔ ' + AXIS_META[group.axis].pos),
            ...group.items.map((ev) => h('div', { key: ev.id, style: S.row },
                h('span', { style: S.label, title: ev.label },
                  h('span', {}, ev.label),
                  deltaText(ev)
                    ? h('span', { style: { display: 'block', fontSize: '10px', fontWeight: 400, color: 'var(--dsw-alias-label-tertiary, #8a8a90)', marginTop: '1px' } },
                      deltaText(ev))
                    : null),
                h('span', { style: { fontSize: '10px', color: 'var(--dsw-alias-label-tertiary, #8a8a90)' } },
                  ev.kind === 'auto' ? t('auto') : t('semantic')),
                h('button', {
                  type: 'button', style: S.btn,
                  onClick: () => setEventDelta(ev.id, (Number(ev.delta) || 0) - (Number(cfg.step) || 5)),
                }, '−'),
                h('input', {
                  type: 'number',
                  style: S.input,
                  value: ev.delta,
                  onChange: (e) => {
                    const n = Number(e.target.value)
                    if (Number.isFinite(n)) setEventDelta(ev.id, n)
                  },
                }),
                h('button', {
                  type: 'button', style: S.btn,
                  onClick: () => setEventDelta(ev.id, (Number(ev.delta) || 0) + (Number(cfg.step) || 5)),
                }, '+'),
              )),
          )),
          customEvents.length
            ? h('div', { style: { marginTop: '14px' } },
                h('div', { style: { fontSize: '12px', color: 'var(--dsw-alias-link, #6aa9e0)', fontWeight: 600, marginBottom: '6px' } },
                  t('customGroup')),
                ...customEvents.map((ev) => {
                  const d = ev.deltas && typeof ev.deltas === 'object'
                    ? { x: Number(ev.deltas.x) || 0, y: Number(ev.deltas.y) || 0, z: Number(ev.deltas.z) || 0 }
                    : { x: 0, y: 0, z: 0 }
                  return h('div', { key: ev.id, style: S.row },
                    h('input', {
                      type: 'text',
                      style: { ...S.input, flex: 1, width: 'auto', textAlign: 'left' },
                      value: ev.label,
                      placeholder: t('eventName'),
                      onChange: (e) => setEventField(ev.id, { label: e.target.value }),
                    }),
                    ...['x', 'y', 'z'].map((axis) => h('span', { key: axis, style: { display: 'flex', alignItems: 'center', gap: '2px' } },
                      h('span', { style: { fontSize: '10px', color: 'var(--dsw-alias-label-tertiary, #8a8a90)' } }, axis.toUpperCase()),
                      h('input', {
                        type: 'number',
                        style: { ...S.input, width: '50px' },
                        value: d[axis],
                        onChange: (e) => {
                          const n = Number(e.target.value)
                          if (Number.isFinite(n)) setEventAxisDelta(ev.id, axis, n)
                        },
                      }),
                    )),
                    h('button', {
                      type: 'button',
                      style: { ...S.btn, fontSize: '11px' },
                      onClick: () => removeEvent(ev.id),
                    }, t('deleteEvent')),
                  )
                }),
              )
            : null,
          h('button', { type: 'button', style: { ...S.btn, marginTop: '10px' }, onClick: addEvent }, t('addEvent')),
        ),

        // 全局
        h('div', { style: S.card },
          h('div', { style: S.cardTitle }, t('globals')),
          h(NumberRow, { label: t('axisLimit'), value: cfg.axisLimit, step: 10, min: 10, onChange: (v) => setCfg('axisLimit', v) }),
          h(NumberRow, { label: t('perEventCap'), value: cfg.perEventCap, step: 5, min: 0, onChange: (v) => setCfg('perEventCap', v) }),
          h(NumberRow, { label: t('perEventFloor'), value: cfg.perEventFloor, step: 5, min: 0, onChange: (v) => setCfg('perEventFloor', v) }),
          h(NumberRow, { label: t('perDayCap'), value: cfg.perDayCap, step: 10, min: 0, onChange: (v) => setCfg('perDayCap', v) }),
          h(NumberRow, { label: t('perDayFloor'), value: cfg.perDayFloor, step: 10, min: 0, onChange: (v) => setCfg('perDayFloor', v) }),
          h(NumberRow, { label: t('step'), value: cfg.step, step: 1, min: 1, onChange: (v) => setCfg('step', v) }),
          h(NumberRow, { label: t('windowMinutes'), value: cfg.windowMinutes, step: 5, min: 1, onChange: (v) => setCfg('windowMinutes', v) }),
          h(NumberRow, { label: t('decayPeriod'), value: cfg.decayPeriodHours, step: 1, min: 1, onChange: (v) => setCfg('decayPeriodHours', v) }),
          h(NumberRow, {
            label: t('decayRatio'),
            value: Math.round((Number(cfg.decayRatio) || 0) * 100),
            step: 5,
            min: 0,
            max: 95,
            onChange: (v) => setCfg('decayRatio', Math.max(0, Math.min(0.95, Number(v) / 100))),
          }),
          h(SwitchRow, { label: t('showStatus'), value: cfg.showStatus !== false, onChange: (v) => setCfg('showStatus', v) }),
          h(SwitchRow, { label: t('enabled'), value: cfg.enabled !== false, onChange: (v) => setCfg('enabled', v) }),
          h('div', { style: { display: 'flex', gap: '10px', marginTop: '14px', alignItems: 'center' } },
            h('button', { type: 'button', style: S.btn, onClick: resetAll }, t('reset')),
            h('button', {
              type: 'button',
              onClick: save,
              style: {
                ...S.btn,
                marginLeft: 'auto',
                padding: '7px 22px',
                background: '#3b6ea5',
                borderColor: 'transparent',
                color: '#ffffff',
                fontWeight: 600,
              },
            }, t('save')),
            toast ? h('span', { style: S.hint }, toast) : null,
          ),
        ),
      )
    }

    function MoodIcon() {
      return h('svg', { width: 22, height: 22, viewBox: '0 0 24 24', fill: 'none' },
        h('circle', { cx: 12, cy: 12, r: 9, stroke: 'currentColor', strokeWidth: 1.6 }),
        h('circle', { cx: 9, cy: 10, r: 1.2, fill: 'currentColor' }),
        h('circle', { cx: 15, cy: 10, r: 1.2, fill: 'currentColor' }),
        h('path', { d: 'M8.5 15.5c1 1 2.2 1.5 3.5 1.5s2.5-.5 3.5-1.5', stroke: 'currentColor', strokeWidth: 1.6, strokeLinecap: 'round' }),
      )
    }

    return {
      inject: ['slots', 'locale'],
      apply(ctx) {
        ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'mood-tracker: dictionaries')
        const t = ctx.locale.bind(NS)

        const Page = () => h(MoodPanel, { t })
        ctx.slots.inject('main', () => ctx.slots.register({
          name: 'main',
          key: PANEL_ID,
          locale: NS,
        }, Page))

        ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
          name: 'sidebar.panellist',
          id: PANEL_ID,
          order: 21,
          locale: NS,
          label: () => t('panel'),
        }, MoodIcon))
      },
    }
  },
})