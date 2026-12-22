import type { MetricPoint, MetricsResponse, Room } from '../api/types.ts'
import { daily, heatPerDegree, type Reading } from '../lib/thermal.ts'
import { fmtC } from '../lib/format.ts'
import { nights, relays, type Window } from './stats.ts'

export function activity(metrics: MetricsResponse, rows: Reading[], room?: Room): MetricPoint[] {
  if (!room) return relays(metrics).demand
  return rows.map(([ts, , , , , on, season]) => [
    ts,
    on == null || season === 'cooling' ? null : Number(on),
  ])
}

export function measureRoom(room: Room, rows: Reading[], period: Window) {
  const samples = rows.filter(([t]) => t >= period[0] && t <= period[1])
  return {
    room,
    ...daily(rows, period),
    loss: nights(samples, period),
    warm: heatPerDegree(samples),
  }
}

export type RoomStats = ReturnType<typeof measureRoom>
export type SortKey = 'name' | 'active' | 'temperature' | 'warm' | 'loss'

export function compactTime(seconds: number | null) {
  if (seconds == null) return '—'
  const minutes = Math.round(seconds / 60)
  if (minutes < 60) return minutes + ' min'
  const rest = minutes % 60
  return Math.floor(minutes / 60) + ' h' + (rest ? ' ' + String(rest).padStart(2, '0') : '')
}

export const degreeText = (n: number | null) => (n == null ? '—' : fmtC(n) + '°')
/** °C per hour as the change over the six hours from 00 to 06 h */
export function nightText(loss: number | null) {
  if (loss == null) return '—'
  const change = Math.round(-loss * 60) / 10
  return (change > 0 ? '+' : change < 0 ? '−' : '') + fmtC(Math.abs(change)) + '°'
}
