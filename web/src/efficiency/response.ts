import type { Reading } from '../lib/thermal.ts'
import type { Climate } from './stats.ts'

export type Cycle = {
  start: number
  initial: number
  outside: number | null
  delay: number
  speed: number
  residual: number
  coast: number
  loss: number | null
}

function outsideAt(climate: Climate, start: number) {
  let nearest = start - 3600
  let outside: number | null = null
  for (const [t, value] of climate) {
    if (t >= nearest && t <= start && Number.isFinite(value)) {
      nearest = t
      outside = value
    }
  }
  return outside
}

function usable(row: Reading) {
  return row[6] === 'heating' && row[5] != null && Number.isFinite(row[1])
}

function follows(prev: Reading, row: Reading) {
  const gap = row[0] - prev[0]
  return gap > 0 && gap <= 300 && usable(row)
}

function measure(rows: Reading[], first: number, climate: Climate): Cycle | null {
  const [start, initial, , target, mode] = rows[first]
  if (initial == null || mode === 'off') return null

  let off = first + 1
  while (off < rows.length && rows[off][5]) {
    const row = rows[off]
    if (!follows(rows[off - 1], row) || row[3] !== target || row[4] !== mode) return null
    off++
  }
  if (off === rows.length || !follows(rows[off - 1], rows[off])) return null
  const stop = rows[off]
  if (stop[1]! - initial < 0.29999) return null

  // Two consecutive readings above the baseline rule out a single sensor spike.
  let rising = first
  while (rising + 2 <= off) {
    if (rows[rising + 1][1]! > initial && rows[rising + 2][1]! > initial + 0.05) break
    rising++
  }
  const elapsed = stop[0] - rows[rising][0]
  if (elapsed < 900 || rising + 2 > off) return null

  let peak = stop
  let last = stop
  for (let i = off + 1; i < rows.length; i++) {
    const row = rows[i]
    const after = row[0] - stop[0]
    if (row[5] || !follows(last, row) || after > 7200) break
    if (after <= 3600 && row[1]! > peak[1]!) peak = row
    last = row
  }
  if (last[0] - stop[0] < 900) return null
  const cooling = last[0] - peak[0]
  const drop = peak[1]! - last[1]!
  return {
    start,
    initial,
    outside: outsideAt(climate, start),
    delay: (rows[rising][0] - start) / 60,
    speed: ((stop[1]! - initial) * 3600) / elapsed,
    residual: peak[1]! - stop[1]!,
    coast: (peak[0] - stop[0]) / 60,
    loss: cooling >= 900 && drop > 0 ? (drop * 3600) / cooling : null,
  }
}

export function responses(rows: Reading[], climate: Climate): Cycle[] {
  const cycles: Cycle[] = []
  for (let i = 1; i < rows.length; i++) {
    const prev = rows[i - 1]
    if (prev[5] !== false || !rows[i][5] || !usable(prev) || !follows(prev, rows[i])) continue
    const cycle = measure(rows, i, climate)
    if (cycle) cycles.push(cycle)
  }
  return cycles
}

export function responseSummary(cycles: Cycle[]) {
  const days = new Set(cycles.map((c) => new Date(c.start * 1000).toDateString())).size
  const times = cycles.map((c) => c.delay + 60 / c.speed).sort((a, b) => a - b)
  const middle = Math.floor(times.length / 2)
  return {
    days,
    minMinutes: times[0] ?? null,
    medianMinutes: times.length
      ? (times[middle] + times[Math.floor((times.length - 1) / 2)]) / 2
      : null,
    maxMinutes: times.at(-1) ?? null,
  }
}
