import type { MetricPoint, MetricsResponse, Room, Snapshot, WeatherPoint } from '../api/types.ts'
import type { Reading, Readings } from '../lib/thermal.ts'
import { relays, type Climate } from './stats.ts'

export function outdoorObservations(points: WeatherPoint[]): Climate {
  return points
    .filter((p) => p.source?.kind === 'observation' && Number.isFinite(p.sample.temperature_c))
    .sort((a, b) => a.sample.ts - b.sample.ts)
    .map((p) => [p.sample.ts, p.sample.temperature_c])
}

function outdoorMean(climate: Climate, start: number) {
  const recent = climate.filter(([t]) => t > start - 10800 && t <= start)
  if (
    recent.length !== 3 ||
    recent[1][0] - recent[0][0] !== 3600 ||
    recent[2][0] - recent[1][0] !== 3600
  )
    return null
  return recent.reduce((sum, [, temp]) => sum + temp, 0) / 3
}

export type Block = {
  start: number
  length: number
  days: number[]
  before: string
  after: string
}
export function comfortBlocks(week?: string[][]) {
  if (week?.length !== 7 || week.some((day) => day.length !== 48)) return []
  const slots = week.flat()
  const groups = new Map<string, Block>()
  for (let i = 0; i < 336; i++) {
    const before = slots[(i + 335) % 336]
    if (slots[i] !== 'turbo' || before === 'turbo') continue
    let length = 1
    while (slots[(i + length) % 336] === 'turbo') length++
    const start = i % 48,
      after = slots[(i + length) % 336]
    const key = [start, length, before, after].join('/')
    const block = groups.get(key) ?? { start, length, days: [], before, after }
    block.days.push(Math.floor(i / 48))
    groups.set(key, block)
  }
  return [...groups.values()].sort((a, b) => a.start - b.start)
}

function cursor(points: MetricPoint[]) {
  let i = 0
  return (t: number) => {
    while (points[i + 1]?.[0] <= t) i++
    const a = points[i],
      b = points[i + 1]
    if (!a || a[0] > t || (a[1] !== 0 && a[1] !== 1)) return null
    if (a[0] === t || (b && b[0] - a[0] <= 240 && a[1] === b[1])) return !!a[1]
    return null
  }
}

function activity(
  room: Room,
  rows: Reading[],
  metrics: MetricsResponse,
  temps: Record<string, number>,
) {
  const outputs = room.outputs.map((o) => cursor(metrics['Salidas · ' + o.label] ?? []))
  let overlap = 0,
    heating = 0,
    mismatch = false
  const inferred = rows.map(([t, , , , , on, season]) => {
    const flags = outputs.map((read) => read(t))
    if (!flags.length || flags.includes(null)) return null
    const active = flags.some(Boolean)
    if (on != null && season === 'heating') {
      overlap++
      if (on) heating++
      if (on !== active) mismatch = true
    }
    return active
  })
  const verified =
    overlap >= 60 && heating > 0 && heating < overlap && !mismatch && room.season === 'heating'
  const estimated = new Set<number>()
  const readings = rows.map((r, i): Reading => {
    const [t, v, h, goal, mode, on, season] = r
    if (
      !verified ||
      season != null ||
      on != null ||
      !mode ||
      goal == null ||
      temps[mode] !== goal ||
      inferred[i] == null
    )
      return r
    estimated.add(t)
    return [t, v, h, goal, mode, inferred[i], 'heating']
  })
  return { readings, estimated }
}

type Household = {
  known: number
  active: number
  estimated: boolean
  demand: boolean | null
}
export type HalfHour = {
  temperature: number
  preceding: number
  active: number
  exclusive: number | null
}
export type Observation = {
  date: number
  outdoor: number | null
  mean: number
  final: number
  timeToMinimum: number | null
  beforeIdle: boolean
  hotAfterHeat: number
  slots: HalfHour[]
  initial: number
  minimum: number
  below: number
  above: number
  estimated: boolean
  first: null | { offset: number; temperature: number; loss: number | null }
}
export type ComfortReport = Block & {
  target: number
  observations: Observation[]
  /** days with Confort in this period at another target, left out of the observations */
  retargeted: number
  coast: number[]
}

function precedingLoss(rows: Reading[], i: number) {
  const [t, v] = rows[i]
  let j = i
  while (rows[j][0] > t - 3600) {
    const prev = rows[j - 1]
    if (
      !prev ||
      prev[5] !== false ||
      prev[6] !== 'heating' ||
      prev[1] == null ||
      rows[j][0] - prev[0] > 300
    )
      return null
    j--
  }
  return (Math.max(0, rows[j][1]! - v!) * 3600) / (t - rows[j][0])
}

function priorIdle(rows: Reading[], i: number, from: number, mode: string) {
  if (rows[i][0] === from) i--
  for (; i >= 0; i--) {
    const [t, , , , m, on, season] = rows[i]
    if (rows[i + 1][0] - t > 300 || on !== false || season !== 'heating' || m !== mode) return false
    if (t <= from - 1800) return true
  }
  return false
}

function observe(
  rows: Reading[],
  from: number,
  to: number,
  target: number,
  estimated: Set<number>,
  home: Map<number, Household>,
  rooms: number,
  before: string,
  climate: Climate,
): Observation | null {
  const slots = Array.from({ length: (to - from) / 1800 }, (): HalfHour => ({
    temperature: NaN,
    preceding: 0,
    active: 0,
    exclusive: 0,
  }))
  let lo = 0,
    hi = rows.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (rows[mid][0] <= from) lo = mid + 1
    else hi = mid
  }
  if (!lo || rows.at(-1)![0] < to) return null
  const result: Observation = {
    date: from,
    outdoor: outdoorMean(climate, from),
    mean: 0,
    final: NaN,
    timeToMinimum: null,
    beforeIdle: priorIdle(rows, lo - 1, from, before),
    hotAfterHeat: 0,
    slots,
    initial: NaN,
    minimum: Infinity,
    below: 0,
    above: 0,
    estimated: false,
    first: null,
  }
  let consecutive = 0
  let lastHeat = -Infinity
  for (let i = lo - 1; rows[i][0] < to; i++) {
    const [t, v, , goal, mode, on, season] = rows[i],
      next = rows[i + 1][0]
    if (next - t > 300 || next <= t || v == null || on == null || season !== 'heating') return null
    if (t >= from) {
      if (mode !== 'turbo' || goal !== target) return null
      if (Number.isNaN(result.initial)) result.initial = v
      if (result.timeToMinimum === null && v >= target - 0.5)
        result.timeToMinimum = result.initial >= target - 0.5 ? 0 : t - from
    }
    const end = Math.min(to, next)
    const span = end - Math.max(from, t)
    result.mean += v * span
    result.minimum = Math.min(result.minimum, v)
    result.final = v
    if (on && t >= from) lastHeat = end
    if (v > target + 0.5)
      result.hotAfterHeat += Math.max(0, Math.min(end, lastHeat + 3600) - Math.max(t, from))
    if (v < target - 0.5) result.below += span
    if (v > target + 0.5) result.above += span
    if (estimated.has(t)) result.estimated = true
    if (on && !result.first)
      result.first = {
        offset: Math.max(0, t - from),
        temperature: v,
        loss: precedingLoss(rows, i),
      }
    for (let a = Math.max(t, from); a < end;) {
      const index = Math.floor((a - from) / 1800),
        slot = slots[index]
      const b = Math.min(end, from + 1800 * (index + 1))
      if (Number.isNaN(slot.temperature)) {
        slot.temperature = v
        slot.preceding = consecutive
      }
      consecutive = on ? consecutive + b - a : 0
      if (on) {
        slot.active += b - a
        const house = home.get(t)!
        if (house.estimated) result.estimated = true
        if (house.known !== rooms || house.demand == null) slot.exclusive = null
        else if (slot.exclusive != null && house.active === 1 && house.demand)
          slot.exclusive += b - a
      }
      a = b
    }
  }
  result.mean /= to - from
  return Number.isFinite(result.initial) ? result : null
}

function residualHeat(rows: Reading[]) {
  const gains: number[] = []
  let started = 0
  for (let i = 1; i < rows.length; i++) {
    const [t, v, , , , on, season] = rows[i],
      prev = rows[i - 1]
    if (season !== 'heating' || v == null || t - prev[0] > 300 || on == null) {
      started = 0
      continue
    }
    if (on) {
      started ||= t
      continue
    }
    if (started && t - started >= 2700) {
      let j = i
      while (rows[j][0] < t + 1800) {
        const r = rows[j + 1]
        if (!r || r[0] - rows[j][0] > 300 || r[5] !== false || r[6] !== 'heating' || r[1] == null)
          break
        j++
      }
      if (rows[j][0] >= t + 1800) gains.push(rows[j][1]! - v)
    }
    started = 0
  }
  return gains.sort((a, b) => a - b)
}

export function comfortReports(
  state: Pick<Snapshot, 'rooms' | 'mode_temps'>,
  data: Readings,
  metrics: MetricsResponse,
  now: number,
  climate: Climate = [],
) {
  const rooms = state.rooms.filter((r) => r.type !== 'outdoor')
  const home = new Map<number, Household>()
  const sources = rooms.map((room) => {
    const temps = state.mode_temps?.[room.id] ?? {}
    const source = activity(room, data[room.id] ?? [], metrics, temps)
    const demand = cursor(relays(metrics).demand)
    for (const [t, , , , , on, season] of source.readings) {
      const point = home.get(t) ?? {
        known: 0,
        active: 0,
        estimated: false,
        demand: demand(t),
      }
      if (on != null && season === 'heating') point.known++
      if (on) point.active++
      if (source.estimated.has(t)) point.estimated = true
      home.set(t, point)
    }
    return { room, target: temps.turbo, ...source }
  })
  const reports: Record<number, ComfortReport[]> = {}
  for (const { room, target, readings, estimated } of sources) {
    reports[room.id] = []
    if (!Number.isFinite(target) || room.season !== 'heating' || room.vacation) continue
    const coast = residualHeat(readings)
    for (const block of comfortBlocks(room.week)) {
      const observations: Observation[] = []
      let retargeted = 0
      for (let back = 30; back >= 0; back--) {
        const date = new Date(now * 1000)
        date.setDate(date.getDate() - back)
        date.setHours(0, 0, 0, 0)
        if (!block.days.includes((date.getDay() + 6) % 7)) continue
        const from = new Date(date).setMinutes(block.start * 30) / 1000
        const to = new Date(date).setMinutes((block.start + block.length) * 30) / 1000
        if (
          to > now ||
          from < now - 720 * 3600 ||
          to - from !== block.length * 1800 ||
          new Date(from * 1000).getHours() !== Math.floor(block.start / 2)
        )
          continue
        const day = observe(
          readings,
          from,
          to,
          target,
          estimated,
          home,
          rooms.length,
          block.before,
          climate,
        )
        if (day) observations.push(day)
        else if (
          readings.some(
            ([t, , , goal, mode]) =>
              t >= from && t < to && mode === 'turbo' && goal != null && goal !== target,
          )
        )
          retargeted++
      }
      reports[room.id].push({ ...block, target, observations, retargeted, coast })
    }
  }
  return reports
}
