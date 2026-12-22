import type { Readings } from '../lib/thermal.ts'
import type { RefObject } from 'react'
import { api } from '../api/client.ts'
import type { HistoryResponse, MetricPoint, MetricsResponse, StateSnapshot } from '../api/types.ts'
import { modeOf, roomTitle } from '../lib/rooms.ts'
import {
  deblip,
  lineChart,
  onIntervals,
  type ChartSeries,
  type LineChartArgs,
} from './lineChart.ts'

/** options passed through to lineChart for a chart stacked with others */
export type PanelOptions = Pick<
  LineChartArgs,
  'sync' | 'label' | 'showTime' | 'axis' | 'laneNames' | 'domain'
> & {
  readout?: RefObject<HTMLDivElement | null>
  floating?: RefObject<HTMLDivElement | null>
}

export const panelArgs = (panel?: PanelOptions): Partial<LineChartArgs> =>
  panel ? { ...panel, readout: panel.readout?.current, floating: panel.floating?.current } : {}

export const PROBES = [
  'oklch(0.6 0.16 345)',
  'oklch(0.58 0.1 120)',
  'oklch(0.55 0.05 260)',
  'oklch(0.6 0.09 60)',
  'oklch(0.6 0.08 200)',
  'oklch(0.55 0.12 290)',
]

export function palette(): string[] {
  return getComputedStyle(document.documentElement)
    .getPropertyValue('--series')
    .split(',')
    .map((s) => s.trim())
}

export function readings(hours: number) {
  return {
    queryKey: ['activity', hours],
    queryFn: () => api<Readings>(`/api/history?hours=${hours}&activity=true`),
    staleTime: 55000,
    refetchInterval: 60000,
  }
}

export function metricsQuery(hours: number) {
  return {
    queryKey: ['metrics', hours],
    queryFn: () => api<MetricsResponse>(`/api/metrics?hours=${hours}`),
    staleTime: 30000,
    refetchInterval: 60000,
  }
}

export function roomsQuery(hours: number) {
  return {
    queryKey: ['chart-history', hours],
    queryFn: () => api<HistoryResponse>(`/api/history?hours=${hours}&points=1200`),
    staleTime: 30000,
    refetchInterval: 60000,
  }
}

export function historySpan(state: StateSnapshot): number {
  return state.history_since ? Date.now() / 1000 - state.history_since : 0
}

/** The longest of `ranges` up to `want` that the stored history can mostly fill. */
export function bestRange({
  ranges,
  want,
  state,
}: {
  ranges: number[]
  want: number
  state: StateSnapshot
}): number {
  const span = historySpan(state)
  return (
    [...ranges].reverse().find((h) => h <= want && (h === ranges[0] || span >= h * 3600 * 0.3)) ||
    ranges[0]
  )
}

export function drawRoomChart({
  data,
  metrics,
  svg,
  legend,
  hours,
  state,
  onlyRoom,
  what = 'temp',
  timeRange,
  panel,
  heat = false,
  strip = false,
}: {
  data: HistoryResponse
  metrics?: MetricsResponse
  svg: SVGSVGElement
  legend: HTMLElement
  hours: number
  state: StateSnapshot
  onlyRoom: string | null
  what?: 'temp' | 'hum'
  timeRange?: [number, number]
  panel?: PanelOptions
  /** attach each room's valve states, so the readout can say which rooms are heating */
  heat?: boolean
  /** one room of a stack: its target goes with it in the readout and shades the plot */
  strip?: boolean
}): void {
  const pal = palette(),
    series: ChartSeries[] = []
  let bands: [number, number][] = []
  Object.entries(data).forEach(([room, rows]) => {
    if (onlyRoom !== null && room !== onlyRoom) return
    const r = state.rooms.find((r) => String(r.id) === room),
      name = r ? roomTitle(r) : 'Habitación ' + room,
      c = pal[Number(room) % pal.length]
    if (what === 'hum') {
      if (rows.some((x) => x[2] !== null))
        series.push({
          name,
          color: c,
          step: true,
          points: deblip(
            rows.map((x): MetricPoint => [x[0], x[2]]),
            0.6,
          ),
          current: r ? Number.parseFloat(String(r.humidity).replace(',', '.')) || null : null,
        })
      return
    }
    const live = (v: string | undefined) => {
      const n = Number.parseFloat(String(v ?? '').replace(',', '.'))
      return Number.isFinite(n) ? n : null
    }
    const off = !r || modeOf(r) === 'off'
    const main: ChartSeries = {
      name,
      color: c,
      step: true,
      points: deblip(rows.map((x): MetricPoint => [x[0], x[1]])),
      // the same reading Inicio shows, so "Ahora" agrees across pages
      current: r ? live(r.temperature) : null,
      note: r && off ? 'apagada' : undefined,
      heat:
        heat && metrics && r
          ? r.outputs.map((o) => metrics[`Salidas · ${o.label}`] ?? [])
          : undefined,
    }
    series.push(main)
    // the stored target, not today's mode: a room switched off now still shows the target it had
    const paired = onlyRoom === null || strip
    if (r && (paired || modeOf(r) !== 'off') && rows.some((x) => x[3] !== null)) {
      const tset: ChartSeries = {
        name: paired ? name + ' · objetivo' : 'Objetivo',
        color: c,
        dashed: true,
        step: true,
        noLegend: paired,
        fill: strip ? `color-mix(in oklch, ${c} 13%, transparent)` : undefined,
        points: rows.map((x): MetricPoint => [x[0], x[3]]),
        current: live(r.tset),
      }
      if (paired) {
        main.twins = [tset]
        tset.twinOf = main
      }
      series.push(tset)
    }
  })
  if (onlyRoom !== null && what === 'temp') {
    const r = state.rooms.find((r) => String(r.id) === onlyRoom)
    const keys = (r?.outputs || []).map((o) => `Salidas · ${o.label}`)
    if (keys.length && metrics) bands = onIntervals(metrics, keys)
  }
  lineChart({
    svg,
    legend,
    series,
    hours,
    yUnit: what === 'hum' ? '%' : '°',
    bands,
    timeRange,
    ...panelArgs(panel),
  })
}
