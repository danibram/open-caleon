import type { MetricPoint, MetricsResponse } from '../api/types.ts'
import { daily, dayWindow, type Reading } from '../lib/thermal.ts'

export type Window = readonly [number, number]
export type Climate = [number, number][]

export function relays(metrics: MetricsResponse) {
  const entries = Object.entries(metrics).filter(([key]) => key.startsWith('Salidas'))
  return {
    demand: entries.find(([key]) => /Demanda de energía/i.test(key))?.[1] ?? [],
    pump: entries.find(([key]) => /Bomba circuito/i.test(key))?.[1] ?? [],
  }
}

export function relay(points: MetricPoint[], [lo, hi]: Window) {
  let seconds = 0,
    measured = 0,
    starts = 0,
    start: number | null = null
  const complete: number[] = []
  const events: { ts: number; on: boolean }[] = []
  for (let i = 1; i < points.length; i++) {
    const [a, v] = points[i - 1],
      [b, next] = points[i]
    if (a >= hi) break
    if (v == null || b - a > 300 || b <= a) {
      start = null
      continue
    }
    const dt = Math.max(0, Math.min(hi, b) - Math.max(lo, a))
    measured += dt
    if (v > 0) seconds += dt
    if (b < lo || b >= hi || next == null || v === next) continue
    events.push({ ts: b, on: next > 0 })
    if (next > 0) {
      starts++
      start = b
    } else if (start !== null) {
      complete.push(b - start)
      start = null
    }
  }
  return {
    seconds: measured ? seconds : null,
    measured,
    starts,
    events,
    mean: complete.length ? complete.reduce((a, b) => a + b, 0) / complete.length : null,
  }
}

export function nights(rows: Reading[], [lo, hi]: Window) {
  let first: Reading | undefined,
    prev: Reading | undefined,
    seconds = 0,
    drop = 0
  function finish() {
    if (first && prev && prev[0] - first[0] >= 3600) {
      seconds += prev[0] - first[0]
      drop += first[1]! - prev[1]!
    }
    first = prev = undefined
  }
  for (const r of rows) {
    if (r[0] < lo) continue
    if (r[0] >= hi) break
    if (
      r[1] == null ||
      r[5] !== false ||
      r[6] !== 'heating' ||
      new Date(r[0] * 1000).getHours() >= 6
    ) {
      finish()
      continue
    }
    if (prev && r[0] - prev[0] > 300) finish()
    first ??= r
    prev = r
  }
  finish()
  return seconds ? (drop * 3600) / seconds : null
}

export function roomsByTime(
  rooms: { id: number }[],
  data: Record<string, Reading[]>,
  window: Window,
) {
  return rooms
    .map(({ id }) => {
      const rows = data[id] ?? []
      return { id, ...daily(rows, window), loss: nights(rows, window) }
    })
    .sort((a, b) => (b.active ?? -1) - (a.active ?? -1))
}

export function calendar(demand: MetricPoint[], climate: Climate, now: Date) {
  return Array.from({ length: 30 }, (_, i) => {
    const range = dayWindow(29 - i, now)
    const [start, end] = range
    const stats = relay(demand, range)
    const hours = climate.filter(([t]) => t >= start && t < end)
    const outside = hours.length ? hours.reduce((s, [, v]) => s + v, 0) / hours.length : null
    const coverage = stats.measured / Math.max(1, end - start)
    return {
      start,
      end,
      range,
      outside,
      coverage,
      stats,
      comparable: i < 29 && coverage >= 0.9 && hours.length >= (0.85 * (end - start)) / 3600,
    }
  })
}

export function similar(days: ReturnType<typeof calendar>, i: number) {
  const selected = days[i]
  if (!selected.comparable || selected.outside === null) return null
  const distance = (t: number) => Math.abs(t - selected.outside!)
  return (
    days
      .filter(
        (d) => d !== selected && d.comparable && d.outside !== null && distance(d.outside) <= 2,
      )
      .sort((a, b) => distance(a.outside!) - distance(b.outside!))[0] ?? null
  )
}
