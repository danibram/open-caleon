import { InfoButton } from '../components/InfoButton.tsx'
import { useEffect, useEffectEvent, useMemo, useRef } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link } from 'react-router'
import { palette, readings, metricsQuery } from '../charts/chartData.ts'
import { lineChart, unsync } from '../charts/lineChart.ts'
import type { Metric, MetricPoint, Snapshot } from '../api/types.ts'
import { Icon } from '../components/Icon.tsx'
import { RoomIcon } from '../components/RoomIcon.tsx'
import { useNow } from '../hooks/useNow.ts'
import { roomTitle, isHeating } from '../lib/rooms.ts'
import { relay, relays } from './stats.ts'

export function Circuit({
  state,
  demand,
  pump,
  stale,
}: {
  state: Snapshot
  demand?: Metric
  pump?: Metric
  stale: boolean
}) {
  const rooms = state.rooms.filter((r) => r.type !== 'outdoor')
  const status = (m: Metric | undefined, on: string, off: string) =>
    stale || m?.value == null ? 'Sin lectura' : m.value === 1 ? on : off
  return (
    <section className="card circuit" aria-label="Calefacción en directo">
      <div className="circuit-main">
        <div data-on={!stale && demand?.value === 1}>
          <Icon name="flame" />
          <b>Caldera</b>
          <small>{status(demand, 'Demanda activa', 'Sin demanda')}</small>
        </div>
        <span data-on={!stale && demand?.value === 1} className="conduit" />
        <div data-on={!stale && pump?.value === 1}>
          <svg viewBox="0 0 32 32" aria-hidden>
            <circle cx="16" cy="16" r="14" fill="none" stroke="currentColor" strokeWidth="2" />
            <g className="rotor" fill="currentColor">
              {[0, 90, 180, 270].map((a) => (
                <path
                  key={a}
                  transform={`rotate(${a} 16 16)`}
                  d="M16 16C10 15 9 7 15 6Q20 5 19 10Z"
                />
              ))}
            </g>
          </svg>
          <b>Bomba</b>
          <small>{status(pump, 'En marcha', 'Parada')}</small>
          <i className="conduit" />
        </div>
      </div>
      <div className="circuit-branches">
        {rooms.map((r) => (
          <Link key={r.id} to={`/room/${r.id}`} data-on={!stale && isHeating(r)}>
            <i className="conduit" />
            <RoomIcon room={r} />
            <strong>{roomTitle(r)}</strong>
            <small>
              {stale || !r.outputs.length ? 'Sin señal' : isHeating(r) ? 'Calentando' : 'En reposo'}
            </small>
          </Link>
        ))}
      </div>
    </section>
  )
}

type Lane = { name: string; color: string; points: MetricPoint[] }

function ActivityChart({ lanes, end }: { lanes: Lane[]; end: number }) {
  const svg = useRef<SVGSVGElement>(null)
  const legend = useRef<HTMLDivElement>(null)
  const draw = useEffectEvent(() => {
    if (!svg.current || !legend.current) return
    svg.current.style.height = lanes.length * 30 + 28 + 'px'
    lineChart({
      svg: svg.current,
      legend: legend.current,
      series: lanes.map((lane) => ({ ...lane, noLegend: true })),
      hours: 24,
      lanes: true,
      timeRange: [end - 86400, end],
    })
  })
  useEffect(() => {
    draw()
  }, [lanes, end])
  useEffect(() => {
    const el = svg.current
    if (!el) return
    const observer = new ResizeObserver(() => draw())
    observer.observe(el.parentElement!)
    return () => {
      observer.disconnect()
      unsync(el)
    }
  }, [])
  return (
    <>
      <div className="chart-wrap">
        <svg ref={svg} className="chart" id="activityChart" />
      </div>
      <div className="legend" ref={legend} />
    </>
  )
}

export function Timeline({ state }: { state: Snapshot }) {
  const { data: metrics, isError } = useQuery(metricsQuery(24))
  const hist = useQuery(readings(24))
  const end = useNow() / 1000
  const lanes = useMemo<Lane[]>(() => {
    const { pump, demand } = relays(metrics ?? {})
    const colors = palette()
    const plant = 'color-mix(in oklch, var(--muted) 70%, var(--card))'
    return [
      { name: 'Demanda de caldera', color: plant, points: demand },
      { name: 'Bomba', color: plant, points: pump },
      ...state.rooms
        .filter((r) => r.type !== 'outdoor')
        .map((r) => ({
          name: roomTitle(r),
          color: colors[r.id % colors.length],
          points: (hist.data?.[r.id] ?? []).map(([t, , , , , on]): MetricPoint => [
            t,
            on == null ? null : Number(on),
          ]),
        })),
    ]
  }, [metrics, hist.data, state.rooms])
  const events = lanes
    .flatMap(({ name, points }) =>
      relay(points, [end - 86400, end + 1]).events.map((e) => ({ ...e, name })),
    )
    .sort((a, b) => b.ts - a.ts)
  return (
    <section className="card circuit-log">
      <div className="info-pair">
        <h3>Cronología · 24 h</h3>
        <InfoButton title="Cronología">
          Cada barra indica cuándo estuvo en marcha durante las últimas 24 horas. La lista recoge a
          qué hora detectó Caleon cada inicio y cada fin. Si una habitación empieza a calentarse a
          la vez que arranca la bomba, la coincidencia no demuestra qué habitación pidió calor.
        </InfoButton>
      </div>
      <p className="muted small">
        Las barras que coinciden no indican qué habitación provocó el arranque.
      </p>
      {isError || hist.isError ? <p role="alert">No se pudo leer toda la cronología.</p> : null}
      {metrics && hist.data ? <ActivityChart lanes={lanes} end={state.updated ?? 0} /> : null}
      {events.length ? (
        <details>
          <summary>Ver los {events.length} cambios uno a uno</summary>
          <ol>
            {events.map((e) => (
              <li key={e.ts + '-' + e.name}>
                <time>
                  {new Date(e.ts * 1000).toLocaleTimeString('es-ES', {
                    hour: '2-digit',
                    minute: '2-digit',
                  })}
                </time>
                <i data-on={e.on} />
                <b>{e.name}</b>
                <span>{e.on ? 'Inicio' : 'Fin'}</span>
              </li>
            ))}
          </ol>
        </details>
      ) : (
        <p>
          {hist.isPending || !metrics
            ? 'Leyendo actividad…'
            : 'Sin cambios registrados en las últimas 24 horas.'}
        </p>
      )}
    </section>
  )
}
