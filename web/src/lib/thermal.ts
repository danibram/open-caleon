import { mergeIntervals } from './intervals.ts'
import type { HistoryPoint } from '../api/types.ts'

export type Reading = [...HistoryPoint, boolean | null, string | null]
export type Readings = Record<string, Reading[]>

const maxGap = 300

export function dayWindow(offset: number, now: Date) {
  const end = new Date(now)
  end.setHours(0, 0, 0, 0)
  end.setDate(end.getDate() - offset)
  const start = end.getTime() / 1000
  end.setDate(end.getDate() + 1)
  return [start, Math.min(end.getTime(), now.getTime()) / 1000] as const
}

export function homeHeating(data: Readings) {
  const active: [number, number][] = []
  const measured: [number, number][] = []
  for (const rows of Object.values(data)) {
    for (const [i, [ts, , , , , on, season]] of rows.entries()) {
      const next = rows[i + 1]?.[0]
      if (next === undefined || next - ts > maxGap || on == null || season === 'cooling') continue
      measured.push([ts, next])
      if (on) active.push([ts, next])
    }
  }
  const total = (spans: [number, number][]) =>
    mergeIntervals(spans).reduce((sum, [a, b]) => sum + b - a, 0)
  return { active: total(active), measured: total(measured) }
}

export function daily(rows: Reading[], [start, end]: readonly [number, number]) {
  let active = 0,
    measured = 0,
    sum = 0,
    count = 0
  for (const [i, [ts, t, , , , on, season]] of rows.entries()) {
    if (ts >= end) break
    if (ts >= start && t != null) {
      sum += t
      count++
    }
    const next = rows[i + 1]?.[0]
    if (next === undefined || next - ts > maxGap || on == null || season === 'cooling') continue
    const elapsed = Math.max(0, Math.min(end, next) - Math.max(ts, start))
    measured += elapsed
    if (on) active += elapsed
  }
  return {
    temperature: count ? sum / count : null,
    active: measured ? active : null,
    measured,
  }
}

export function rate(rows: Reading[], heating: boolean) {
  const rates: number[] = []
  let first: Reading | undefined, prev: Reading | undefined
  function finish() {
    if (!first || !prev || first[1] === null || prev[1] === null) return
    const elapsed = prev[0] - first[0]
    const change = (prev[1] - first[1]) * (heating ? 1 : -1)
    if (elapsed >= 900 && change >= 0.3) rates.push((change * 3600) / elapsed)
  }
  for (const row of rows) {
    if (
      row[5] !== heating ||
      row[6] === 'cooling' ||
      row[1] === null ||
      (prev && row[0] - prev[0] > maxGap)
    ) {
      finish()
      first = prev = undefined
    }
    if (row[5] !== heating || row[6] === 'cooling' || row[1] === null) continue
    first ??= row
    prev = row
  }
  finish()
  rates.sort((a, b) => a - b)
  const i = Math.floor(rates.length / 2)
  return rates.length < 2 ? null : (rates[i] + rates[Math.floor((rates.length - 1) / 2)]) / 2
}

export function belowTarget(rows: Reading[], minutes: number, now: number) {
  const last = rows.at(-1)
  if (!last || minutes <= 0 || now - last[0] > maxGap || last[0] > now) return false
  let next = last[0]
  for (let i = rows.length - 1; i >= 0; i--) {
    const [ts, t, , target, mode, on, season] = rows[i]
    if (
      !on ||
      season === 'cooling' ||
      mode === 'off' ||
      t === null ||
      target === null ||
      t >= target ||
      next - ts > maxGap ||
      target !== last[3]
    )
      break
    if (last[0] - ts >= minutes * 60) return true
    next = ts
  }
  return false
}

export function startTime(
  time: string,
  current: number | null,
  target: number,
  speed: number | null,
  now: Date,
) {
  if (
    current === null ||
    !speed ||
    !Number.isFinite(target) ||
    target < 5 ||
    target > 30 ||
    !/^\d\d:\d\d$/.test(time)
  )
    return null
  const [h, m] = time.split(':').map(Number)
  const goal = new Date(now)
  goal.setHours(h, m, 0, 0)
  if (goal <= now) goal.setDate(goal.getDate() + 1)
  const minutes = Math.ceil((Math.max(0, target - current) / speed) * 60)
  return { minutes, when: new Date(goal.getTime() - minutes * 60000) }
}

export function csv(data: Readings) {
  const lines = [
    'fecha_utc,habitacion,temperatura_c,humedad_pct,consigna_c,modo,valvula_abierta,estacion',
  ]
  const cell = (value: unknown) => {
    if (typeof value !== 'string') return value ?? ''
    const plain = value.replace(/^[\s]*[=+@-]/, (m) => "'" + m)
    return '"' + plain.replaceAll('"', '""') + '"'
  }
  for (const [id, rows] of Object.entries(data)) {
    for (const [ts, ...values] of rows) {
      lines.push([new Date(ts * 1000).toISOString(), id, ...values].map(cell).join(','))
    }
  }
  return lines.join('\r\n') + '\r\n'
}

export function duration(seconds: number | null) {
  if (seconds === null) return 'Sin datos'
  const min = Math.round(seconds / 60)
  return min >= 60 ? `${Math.floor(min / 60)} h ${min % 60} min` : `${min} min`
}
