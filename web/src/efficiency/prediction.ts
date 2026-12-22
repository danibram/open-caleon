import type { Reading } from '../lib/thermal.ts'
import type { Climate } from './stats.ts'

export type Plan = {
  room: number
  created: number
  start: number
  goal: number
  target: number
  outside: number | null
}
type Cycle = { speed: number; outside: number | null }

function near(series: Climate, ts: number, maxGap: number) {
  let nearest: number | null = null,
    gap = maxGap
  for (const [t, temp] of series)
    if (Math.abs(t - ts) <= gap) {
      gap = Math.abs(t - ts)
      nearest = temp
    }
  return nearest
}

export function learn(rows: Reading[], weather: Climate) {
  const cycles: Cycle[] = []
  let first: Reading | undefined, prev: Reading | undefined
  function finish() {
    if (first && prev) {
      const elapsed = prev[0] - first[0],
        change = prev[1]! - first[1]!
      if (elapsed >= 900 && change >= 0.29999) {
        cycles.push({
          speed: (change * 3600) / elapsed,
          outside: near(weather, (first[0] + prev[0]) / 2, 3600),
        })
      }
    }
    first = prev = undefined
  }
  for (const row of rows) {
    if (prev && row[0] - prev[0] > 300) finish()
    if (!row[5] || row[6] !== 'heating' || row[1] == null) {
      finish()
      continue
    }
    first ??= row
    prev = row
  }
  finish()
  return cycles
}

export function predict(
  cycles: Cycle[],
  goal: number,
  current: number | null,
  target: number,
  forecast: Climate,
) {
  if (
    current == null ||
    !Number.isFinite(target) ||
    target < 5 ||
    target > 30 ||
    target <= current ||
    cycles.length < 2
  )
    return null
  const outside = near(forecast, goal, 3600)
  const alike =
    outside == null
      ? []
      : cycles.filter((c) => c.outside !== null && Math.abs(c.outside - outside) <= 3)
  const rates = (alike.length >= 2 ? alike : cycles).map((c) => c.speed).sort((a, b) => a - b)
  const speed =
    (rates[Math.floor(rates.length / 2)] + rates[Math.floor((rates.length - 1) / 2)]) / 2
  const minutes = Math.ceil((60 * (target - current)) / speed)
  return {
    start: goal - minutes * 60,
    minutes,
    outside,
    matched: alike.length >= 2,
    count: rates.length,
  }
}

export function assess(plan: Plan, rows: Reading[], now: number) {
  if (now < plan.goal) return { text: 'Pendiente', error: null }
  let closest: Reading | undefined,
    started = false,
    prev: Reading | undefined
  for (const row of rows) {
    const gap = prev ? row[0] - prev[0] : Infinity
    if (
      prev &&
      gap <= 300 &&
      prev[5] === false &&
      row[5] &&
      row[6] === 'heating' &&
      Math.abs(row[0] - plan.start) <= 900
    )
      started = true
    if (
      row[1] != null &&
      Math.abs(row[0] - plan.goal) <= 300 &&
      (!closest || Math.abs(row[0] - plan.goal) < Math.abs(closest[0] - plan.goal))
    )
      closest = row
    prev = row
  }
  if (!closest) return { text: 'Sin lectura a la hora deseada', error: null }
  if (!started) return { text: 'Sin arranque confirmado a la hora propuesta', error: null }
  const error = closest[1]! - plan.target
  return {
    text: `${closest[1]!.toFixed(1)} °C · desvío ${error >= 0 ? '+' : ''}${error.toFixed(1)} °C`,
    error,
  }
}
