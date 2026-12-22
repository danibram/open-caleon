import { responses, type Cycle } from './response.ts'
import { learn, predict } from './prediction.ts'
import type { Reading } from '../lib/thermal.ts'

export type Trial = {
  created: number
  days: number[]
  enter: number
  leave: number
  target: number
  original: string[][]
  draft: string[][]
  start: number
  end: number
  expected: number
  count: number
}

export type Outcome = {
  trial: Trial
  entry: number
  status: 'followed' | 'changed' | 'missing'
  coverage: number
  error: number | null
  delay: number | null
  comfort: number | null
}

const maxGap = 300

function localTime(date: Date, slot: number) {
  const local = new Date(date)
  local.setHours(0, slot * 30, 0, 0)
  if (local.getHours() * 60 + local.getMinutes() !== (((slot % 48) + 48) % 48) * 30) return NaN
  return local.getTime() / 1000
}

function firstAt(rows: Reading[], time: number) {
  let lo = 0,
    hi = rows.length
  while (lo < hi) {
    const mid = Math.floor((lo + hi) / 2)
    if (rows[mid][0] < time) lo = mid + 1
    else hi = mid
  }
  return lo
}

export function walkForward<T>(
  entries: number[],
  rows: Reading[],
  predict: (past: Reading[], entry: number) => T,
): T[] {
  return entries.map((entry) => {
    const midnight = localTime(new Date(entry * 1000), 0)
    return predict(rows.slice(0, firstAt(rows, midnight)), entry)
  })
}

function weekday(d: Date) {
  return (d.getDay() + 6) % 7
}

function modeAt(week: string[][], time: number) {
  const d = new Date(time * 1000)
  return week[weekday(d)]?.[d.getHours() * 2 + Math.floor(d.getMinutes() / 30)]
}

function measure(
  trial: Trial,
  rows: Reading[],
  from: number,
  start: number,
  entry: number,
  end: number,
  leave: number,
): Outcome {
  const until = Math.max(leave, end)
  let changed = false,
    missing = false
  let measured = 0,
    comfortable = 0
  let error: number | null = null,
    delay: number | null = null
  let previous = from
  for (let i = firstAt(rows, from); i < rows.length; i++) {
    const [ts, temp, , target, mode, , season] = rows[i]
    if (ts >= until) break
    if (ts - previous > maxGap) missing = true
    previous = ts
    if (!mode || !season) missing = true
    else if (season !== 'heating' || mode.split(' ')[0] !== modeAt(trial.draft, ts)) changed = true
    if (ts >= start && ts < end) {
      if (target == null) missing = true
      else if (target !== trial.target) changed = true
    }
    const next = Math.min(rows[i + 1]?.[0] ?? until, until)
    if (next <= entry || ts >= leave || next - ts > maxGap) continue
    if (temp == null) {
      missing = true
      continue
    }
    const elapsed = Math.min(next, leave) - Math.max(ts, entry)
    measured += elapsed
    if (Math.abs(temp - trial.target) <= 0.5) comfortable += elapsed
    if (ts >= entry) {
      error ??= temp - trial.target
      if (temp >= trial.target) delay ??= (ts - entry) / 60
    }
  }
  if (until - previous > maxGap || error === null || !measured) missing = true
  const coverage = measured / (leave - entry)
  if (changed || missing)
    return {
      trial,
      entry,
      status: changed ? 'changed' : 'missing',
      coverage,
      error: null,
      delay: null,
      comfort: null,
    }
  return {
    trial,
    entry,
    status: 'followed',
    coverage,
    error,
    delay,
    comfort: comfortable / measured,
  }
}

export function assessTrials(trials: Trial[], rows: Reading[], now: number): Outcome[] {
  if (!trials.length) return []
  const ordered = [...trials].sort((a, b) => b.created - a.created)
  const results: Outcome[] = []
  const date = new Date(now * 1000)
  for (let i = 0; i < 30; i++, date.setDate(date.getDate() - 1)) {
    const day = weekday(date)
    const trial = ordered.find((t) => t.days.includes(day) && t.created <= localTime(date, t.enter))
    if (!trial) continue
    const entry = localTime(date, trial.enter)
    const leave = localTime(date, trial.leave + (trial.leave <= trial.enter ? 48 : 0))
    const start = localTime(date, trial.start)
    const end = localTime(date, trial.end)
    if (
      ![start, end, entry, leave].every(Number.isFinite) ||
      leave <= entry ||
      Math.max(leave, end) > now
    )
      continue
    let from = Math.min(start, entry)
    while (
      from - start > -86400 &&
      modeAt(trial.original, from - 1800) !== modeAt(trial.draft, from - 1800)
    )
      from -= 1800
    if (trial.created <= from) results.push(measure(trial, rows, from, start, entry, end, leave))
  }
  return results
}

export function timingCheck(rows: Reading[], cycles: Cycle[]) {
  const days = new Map<string, number>()
  for (const { start } of cycles) {
    const day = new Date(start * 1000).toDateString()
    if (!days.has(day)) days.set(day, start)
  }
  if (days.size < 6) return null
  const points = walkForward([...days.values()].slice(-10), rows, (past, start) => {
    const learned = responses(past, [])
    if (new Set(learned.map((c) => new Date(c.start * 1000).toDateString())).size < 5) return null
    const times = learned.map((c) => c.delay + 30 / c.speed).sort((a, b) => a - b)
    const median =
      (times[Math.floor((times.length - 1) / 2)] + times[Math.floor(times.length / 2)]) / 2
    const i = firstAt(rows, start)
    const initial = rows[i]?.[1]
    if (initial == null) return null
    const simple = predict(learn(past, []), start, initial, initial + 0.5, [])
    if (!simple) return null
    for (let j = i; j < rows.length; j++) {
      const row = rows[j]
      if (row[1] == null || row[0] - start > 4 * 3600) break
      if (row[1] - initial >= 0.49999) {
        const measured = (row[0] - start) / 60
        return {
          error: Math.abs(measured - median),
          simpleError: Math.abs(measured - simple.minutes),
        }
      }
      if (!row[5]) break
    }
    return null
  }).filter((p) => p != null)
  if (!points.length) return null
  return {
    count: points.length,
    error: points.reduce((sum, p) => sum + p.error, 0) / points.length,
    simpleError: points.reduce((sum, p) => sum + p.simpleError, 0) / points.length,
  }
}
