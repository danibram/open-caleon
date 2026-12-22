import type { Cycle } from './response.ts'
import type { Usage } from './usage.ts'

type Span = { start: number; end: number }
type Choice = Span & {
  expected: number
  count: number
  active: number
  beforeActive: number
  coldDays: number
  beforeHits: number
  before: Span | null
  target: number
}
export type Decision =
  | { kind: 'missing'; count: number }
  | { kind: 'limited'; count: number }
  | { kind: 'conflict'; count: number }
  | (Choice & { kind: 'keep' })
  | (Choice & { kind: 'change'; draft: string[][] })

const index = (n: number) => (n + 336) % 336
const quantile = (a: number[], q: number) =>
  [...a].sort((x, y) => x - y)[Math.ceil(a.length * q) - 1]

function examples(cycles: Cycle[], entry: number) {
  const daily = new Map<string, { cycle: Cycle; offset: number }>()
  for (const cycle of cycles) {
    const time = new Date(cycle.start * 1000)
    const minute = time.getHours() * 60 + time.getMinutes()
    const offset = ((minute - entry * 30 + 2160) % 1440) - 720
    if (offset < -300 || offset > 120 || cycle.speed <= 0) continue
    time.setMinutes(time.getMinutes() - offset)
    const key = time.toDateString()
    const last = daily.get(key)
    if (!last || Math.abs(offset) < Math.abs(last.offset)) daily.set(key, { cycle, offset })
  }
  return [...daily.values()]
}

export function optimize(
  week: string[][],
  temps: Record<string, number>,
  usage: Usage,
  cycles: Cycle[],
): Decision {
  const { enter, days, mode, advance } = usage
  const leave = usage.leave + (usage.leave < enter ? 48 : 0)
  const target = temps[mode]
  const cases = examples(cycles, enter)
  const count = cases.length
  const conflict = { kind: 'conflict' as const, count }
  if (
    !Number.isFinite(target) ||
    mode === 'off' ||
    week.length !== 7 ||
    week.some((row) => row.length !== 48) ||
    !days.length ||
    leave <= enter ||
    leave - enter + advance > 48
  )
    return conflict
  if (count < 5 || cases.every(({ cycle }) => cycle.initial >= target && cycle.loss === null))
    return { kind: 'missing', count }
  const earliest = enter - advance
  const flat = week.flat()
  const at = (d: number, s: number) => flat[index(d * 48 + s)]
  function block(day: number): Span | null | false {
    let start = earliest
    while (start < leave && at(day, start) !== mode) start++
    if (start === leave) return null
    if (start === earliest && at(day, start - 1) === mode) return false
    let end = start + 1
    while (end < leave && at(day, end) === mode) end++
    if (end === leave && at(day, end) === mode) return false
    for (let i = end; i < leave; i++) if (at(day, i) === mode) return false
    return { start, end }
  }
  const before = block(days[0])
  if (before === false || days.some((d) => JSON.stringify(block(d)) !== JSON.stringify(before)))
    return conflict
  for (const d of days)
    for (let i = earliest; i < leave; i++) {
      const m = at(d, i)
      if (m !== mode && m !== 'off' && !(temps[m] < target)) return conflict
    }
  const outdoor = cases.flatMap(({ cycle }) => (cycle.outside === null ? [] : [cycle.outside]))
  const coldLimit =
    outdoor.length >= 10 && Math.max(...outdoor) - Math.min(...outdoor) >= 3
      ? Math.min(quantile(outdoor, 0.25), Math.max(...outdoor) - 3)
      : null
  const coldDays = outdoor.filter((t) => coldLimit !== null && t <= coldLimit).length
  function evaluate(span: Span | null) {
    let hits = 0,
      coldHits = 0,
      active = 0
    const outside: number[] = [],
      required: number[] = []
    for (const { cycle: c, offset } of cases) {
      const start = span?.start ?? leave
      const end = span?.end ?? leave
      const lead = (enter - start) * 30
      const loss = c.loss ?? 0
      const initial = c.initial - (loss * Math.max(0, -lead - offset)) / 60
      const rise = Math.max(0, target - initial)
      const need = rise > 0 ? c.delay + (60 * rise) / c.speed : 0
      required.push(need)
      if (span && need <= Math.min(lead, (end - start) * 30) + 1e-6) {
        hits++
        if (coldLimit !== null && c.outside !== null && c.outside <= coldLimit) coldHits++
      }
      const heatMinutes = (end - start) * 30
      const warm = Math.min(need, heatMinutes)
      const hold = loss / (loss + c.speed)
      active += warm + Math.max(0, heatMinutes - warm) * hold
      const temp = (t: number) => {
        const dt = Math.max(0, Math.min(t, heatMinutes) - c.delay)
        const reached = initial + Math.min(rise, (dt * c.speed) / 60)
        const off = Math.max(0, t - heatMinutes)
        const residual = c.coast > 0 ? c.residual * Math.min(1, off / c.coast) : 0
        return reached + residual - (loss * Math.max(0, off - c.coast)) / 60
      }
      let missed = 0
      for (let t = lead; t < (leave - start) * 30; t += 5)
        if (Math.abs(temp(t) - target) > 0.50001) missed += 5
      outside.push(missed)
    }
    return {
      hits,
      coldHits,
      active: active / count,
      outside,
      spread: quantile(required, 0.9) - quantile(required, 0.1),
    }
  }
  const baseline = evaluate(before)
  const canCoast = cases.every(
    ({ cycle: c }) => c.coast >= 30 && c.loss != null && c.residual <= 0.5,
  )
  let best: Span | undefined, score: ReturnType<typeof evaluate> | undefined
  for (let start = enter; start >= earliest; start--) {
    for (let end = leave; end >= Math.max(enter + 1, leave - (canCoast ? 1 : 0)); end--) {
      const next = evaluate({ start, end })
      if (
        next.hits < Math.ceil(0.9 * count) ||
        next.coldHits < Math.ceil(0.9 * coldDays) ||
        next.outside.some((n, i) => n > baseline.outside[i] && before !== null)
      )
        continue
      if (next.spread > 120) return { kind: 'missing', count }
      if (!score || next.active < score.active - 0.01) {
        best = { start, end }
        score = next
      }
    }
  }
  if (!best || !score) return { kind: 'limited', count }
  const decision = {
    ...best,
    count,
    target,
    expected: score.hits,
    before,
    beforeHits: baseline.hits,
    coldDays,
    active: score.active,
    beforeActive: baseline.active,
  }
  if (before && before.start === best.start && before.end === best.end)
    return { ...decision, kind: 'keep' }
  if (
    before &&
    before.start <= enter &&
    baseline.hits >= 0.9 * count &&
    baseline.coldHits >= 0.9 * coldDays &&
    baseline.outside.every((n, i) => n <= score!.outside[i]) &&
    (baseline.active < score.active - 0.01 ||
      (baseline.active <= score.active + 0.01 &&
        before.end - before.start <= best.end - best.start))
  )
    return {
      ...decision,
      ...before,
      kind: 'keep',
      active: baseline.active,
      expected: baseline.hits,
    }
  const draft = flat.slice()
  for (const d of days) {
    if (before) {
      const fallback = at(d, before.start - 1)
      if (best.start > before.start && fallback !== 'off' && !(temps[fallback] < target))
        return conflict
      for (let s = before.start; s < best.start && s < before.end; s++)
        draft[index(d * 48 + s)] = fallback
      for (let s = best.end; s < before.end; s++) draft[index(d * 48 + s)] = 'off'
    }
    for (let s = best.start; s < best.end; s++) draft[index(d * 48 + s)] = mode
  }
  return {
    ...decision,
    kind: 'change',
    draft: week.map((_, d) => draft.slice(d * 48, d * 48 + 48)),
  }
}
