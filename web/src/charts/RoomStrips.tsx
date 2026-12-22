import { useQuery } from '@tanstack/react-query'
import { useEffect, useEffectEvent, useRef, type RefObject } from 'react'
import type { HistoryResponse, StateSnapshot } from '../api/types.ts'
import { fmtC, num } from '../lib/format.ts'
import { roomTitle, stateLine } from '../lib/rooms.ts'
import { drawRoomChart, metricsQuery, palette, roomsQuery } from './chartData.ts'
import { bounds, unsync } from './lineChart.ts'

/** Lowest and highest temperature or target drawn, so every strip uses one scale. */
function commonScale(
  data: HistoryResponse,
  ids: number[],
  [from, to]: [number, number],
): readonly [number, number] | undefined {
  const rows = ids.flatMap((id) => data[id] ?? []).filter(([t]) => t >= from && t <= to)
  const scale = bounds([
    { points: rows.map((r) => [r[0], r[1]]) },
    { points: rows.map((r) => [r[0], r[3]]) },
  ])
  return Number.isFinite(scale[0]) ? scale : undefined
}

/** The temperature of the whole house, one strip per room on the same time axis and scale. */
export function RoomStrips({
  id,
  hours,
  state,
  timeRange,
  sync,
  tip,
  rows,
  axis = false,
}: {
  id: string
  hours: number
  state: StateSnapshot
  timeRange: [number, number]
  sync: string
  /** the tooltip that follows the cursor, and the element inside it that takes one line per room */
  tip: RefObject<HTMLDivElement | null>
  rows: RefObject<HTMLDivElement | null>
  /** hours under the last strip, when no other panel below carries them */
  axis?: boolean
}) {
  const box = useRef<HTMLDivElement>(null)
  const { data } = useQuery(roomsQuery(hours))
  const { data: metrics } = useQuery(metricsQuery(hours))
  const rooms = state.rooms
  const ids = rooms.map((r) => r.id).join()
  const colors = palette()

  const draw = useEffectEvent(() => {
    const target = rows.current
    if (!box.current || !target || !data) return
    const indoor = rooms.filter((r) => r.type !== 'outdoor').map((r) => r.id)
    const scale = commonScale(data, indoor, timeRange)
    target.replaceChildren(...rooms.map(() => document.createElement('div')))
    for (const [i, el] of [...box.current.querySelectorAll('.room-strip')].entries()) {
      const room = rooms[i]
      const svg = el.querySelector('svg')
      const legend = el.querySelector<HTMLElement>('.legend')
      const line = target.children[i]
      if (!room || !svg || !legend || !(line instanceof HTMLDivElement)) continue
      drawRoomChart({
        data: { [room.id]: data[room.id] ?? [] },
        metrics,
        svg,
        legend,
        hours,
        state,
        onlyRoom: String(room.id),
        timeRange,
        panel: {
          sync,
          axis: axis && i === rooms.length - 1,
          domain: room.type === 'outdoor' ? undefined : scale,
          readout: { current: line },
          floating: i === 0 ? tip : undefined,
        },
        heat: true,
        strip: true,
      })
    }
  })

  useEffect(() => {
    draw()
  }, [data, metrics, hours, ids, state.updated, timeRange])

  useEffect(() => {
    const el = box.current
    if (!el) return
    let width = el.clientWidth
    const observer = new ResizeObserver(([entry]) => {
      if (entry && entry.contentRect.width > 0 && Math.abs(entry.contentRect.width - width) > 1) {
        width = entry.contentRect.width
        draw()
      }
    })
    observer.observe(el)
    return () => {
      observer.disconnect()
      el.querySelectorAll('svg').forEach(unsync)
    }
  }, [])

  return (
    <div className="room-strips" id={id} ref={box}>
      {rooms.map((r, i) => (
        <section className="room-strip" key={r.id + '-' + hours} aria-label={roomTitle(r)}>
          <p>
            <i style={{ background: colors[r.id % colors.length] }} />
            <b>{roomTitle(r)}</b>
            <span>
              {fmtC(num(r.temperature))} °C · {stateLine(r).text.toLocaleLowerCase()}
            </span>
          </p>
          <svg className="chart" id={id + '-' + r.id} data-axis={axis && i === rooms.length - 1} />
          <div className="legend" />
        </section>
      ))}
    </div>
  )
}
