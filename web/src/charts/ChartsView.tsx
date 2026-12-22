import { InfoButton } from '../components/InfoButton.tsx'
import { lazy, Suspense } from 'react'
import { useSearchParams } from 'react-router'
import { useEffect, useEffectEvent, useMemo, useRef } from 'react'
import { useQuery } from '@tanstack/react-query'
import { weatherQuery } from '../lib/weather.ts'
import { WeatherChart, WeatherFoot } from './WeatherChart.tsx'
import type { MetricPoint, StateSnapshot, Room } from '../api/types.ts'
import { useApp } from '../context/AppContext.tsx'
import { isPresent } from '../lib/guards.ts'
import { metricName } from '../lib/metrics.ts'
import { roomTitle } from '../lib/rooms.ts'
import {
  metricsQuery,
  bestRange,
  historySpan,
  panelArgs,
  PROBES,
  type PanelOptions,
} from './chartData.ts'
import { lineChart, unsync } from './lineChart.ts'
import { RangeSeg } from './RangeSeg.tsx'
import { RoomChart } from './RoomChart.tsx'
import { RoomStrips } from './RoomStrips.tsx'

/** every chart on this page shares one time axis and one hover cursor */
const SYNC = 'charts'
const SYNC_ONLY: PanelOptions = { sync: SYNC }

const Efficiency = lazy(() => import('../efficiency/Efficiency.tsx'))

const ranges = [6, 24, 168, 720]
const views = [
  ['evolucion', 'Evolución'],
  ['calefaccion', 'Calefacción'],
] as const
/** links saved before both screens became one */
const oldViews = ['rendimiento', 'planificar']

export function ChartsView() {
  const { S } = useApp()
  const [params, setParams] = useSearchParams()
  if (!S) return null
  const rooms = S.rooms.filter((r) => r.type !== 'outdoor')
  const asked = params.get('view') ?? ''
  const view = oldViews.includes(asked)
    ? 'calefaccion'
    : (views.find(([id]) => id === asked)?.[0] ?? 'evolucion')
  const requested = Number(params.get('hours'))
  const hours = bestRange({
    ranges,
    want: ranges.includes(requested) ? requested : 168,
    state: S,
  })
  const room = rooms.find((r) => String(r.id) === params.get('room'))
  function change(next: string, id?: number, span = hours) {
    const query = new URLSearchParams({ view: next, hours: String(span) })
    if (id != null) query.set('room', String(id))
    if (next !== view || id !== room?.id) window.scrollTo(0, 0)
    setParams(query)
  }
  const scope = room?.id ?? ''
  /** the arrows go round the same list as the selector, the whole house included */
  function step(by: number) {
    const stops = [undefined, ...rooms.map((r) => r.id)]
    change(view, stops[(stops.indexOf(room?.id) + by + stops.length) % stops.length])
  }
  return (
    <>
      <div className="page-head eff-head">
        <div className="info-pair">
          <h3>Gráficas</h3>
          <InfoButton title="Gráficas y filtros">
            <p>
              <b>Evolución</b> muestra cómo cambian las lecturas. <b>Calefacción</b> resume cuánto
              se ha calentado la casa y qué puedes probar en cada habitación.
            </p>
            <p>
              Elige toda la casa o una habitación, y el periodo. Las sugerencias usan siempre los
              últimos 30 días. Para comparar dos días, elige 7 o 30 días.
            </p>
          </InfoButton>
        </div>
        <div className="seg">
          {views.map(([key, name]) => (
            <button
              type="button"
              key={key}
              className={view === key ? 'active' : ''}
              aria-pressed={view === key}
              onClick={() => change(key, room?.id)}
            >
              {name}
            </button>
          ))}
        </div>
      </div>
      <div className="chart-filters">
        <div className="room-picker">
          <button
            type="button"
            className="btn"
            aria-label="Habitación anterior"
            onClick={() => step(-1)}
          >
            ‹
          </button>
          <select
            aria-label="Habitación"
            value={scope}
            onChange={(e) => change(view, e.target.value ? Number(e.target.value) : undefined)}
          >
            <option value="">Toda la casa</option>
            {rooms.map((r) => (
              <option key={r.id} value={r.id}>
                {roomTitle(r)}
              </option>
            ))}
          </select>
          <button
            type="button"
            className="btn"
            aria-label="Habitación siguiente"
            onClick={() => step(1)}
          >
            ›
          </button>
        </div>
        <RangeSeg
          id="cRange"
          ranges={ranges}
          current={hours}
          state={S}
          onChange={(h) => change(view, room?.id, h)}
        />
      </div>
      {historySpan(S) < 168 * 3600 * 0.3 ? (
        <p className="muted small range-note">
          Hay {Math.max(1, Math.round(historySpan(S) / 3600))} h de historial. 7 y 30 días se
          activan con más.
        </p>
      ) : null}
      {view === 'evolucion' ? (
        <Charts key={scope} state={room ? { ...S, rooms: [room] } : S} room={room} hours={hours} />
      ) : (
        <Suspense fallback={<p className="empty">Preparando el histórico…</p>}>
          <Efficiency state={S} hours={hours} room={room} onChange={change} />
        </Suspense>
      )}
    </>
  )
}

function Charts({ state, hours, room }: { state: StateSnapshot; hours: number; room?: Room }) {
  const { data: metrics } = useQuery(metricsQuery(hours))
  const { data: weather } = useQuery(weatherQuery)
  const timeRange = useMemo<[number, number]>(() => {
    const end = state.updated ?? 0
    return [end - hours * 3600, end]
  }, [hours, state.updated])

  const c3SvgRef = useRef<SVGSVGElement>(null)
  const c3LegendRef = useRef<HTMLDivElement>(null)
  const c4SvgRef = useRef<SVGSVGElement>(null)
  const c4LegendRef = useRef<HTMLDivElement>(null)
  const c3CardRef = useRef<HTMLDivElement>(null)
  const c4CardRef = useRef<HTMLDivElement>(null)
  const roomsReadout = useRef<HTMLDivElement>(null)
  const roomRows = useRef<HTMLDivElement>(null)
  const heatReadout = useRef<HTMLDivElement>(null)
  const outReadout = useRef<HTMLDivElement>(null)
  const roomsLegend = useRef<HTMLDivElement>(null)
  const weatherOn = weather?.settings.enabled ?? false
  // the stacked figure: one readout block on top, the time axis only under the last panel
  const tip = useRef<HTMLDivElement>(null)
  const roomsPanel = useMemo<PanelOptions>(
    () => ({ sync: SYNC, readout: roomsReadout, axis: false, floating: tip }),
    [],
  )
  const heatPanel = useMemo<PanelOptions>(
    () => ({
      sync: SYNC,
      readout: heatReadout,
      showTime: false,
      laneNames: false,
    }),
    [],
  )
  const outPanel = useMemo<PanelOptions>(
    () => ({ sync: SYNC, readout: outReadout, showTime: false, axis: false }),
    [],
  )

  const humRooms = state.rooms.filter((r) => r.humidity && r.humidity !== '--')
  const humSuffix = humRooms.length === 1 ? ' · ' + roomTitle(humRooms[0]) : ''

  const drawMetrics = useEffectEvent(() => {
    const m = metrics
    if (!m) return

    const c4Svg = c4SvgRef.current
    const c4Legend = c4LegendRef.current
    const c3Svg = c3SvgRef.current
    const c3Legend = c3LegendRef.current
    if (!c4Svg || !c4Legend || !c3Svg || !c3Legend) return

    // metrics without a human name are hidden
    const named = Object.keys(m).flatMap((key) => {
      const name = metricName(key, state)
      return name ? [{ key, name, points: m[key] || [] }] : []
    })
    const analog = named.filter(
      ({ key, name, points }) =>
        !key.startsWith('Salidas') &&
        !/· Modo$/.test(key) &&
        !/^(Sensor|Humedad) de /.test(name) &&
        points.some((p) => p[1] !== null),
    )
    const outputs = named.filter(({ key }) => key.startsWith('Salidas'))
    const pump = outputs.find(({ name }) => /Bomba/.test(name))
    const demand = outputs.find(({ name }) => /caldera/i.test(name))
    const plant = [
      ...(pump ? [{ ...pump, label: 'Bomba' }] : []),
      ...(demand ? [{ ...demand, label: 'Caldera' }] : []),
    ]

    lineChart({
      svg: c4Svg,
      legend: c4Legend,
      series: plant.map(({ points, label }) => ({
        name: label,
        readoutName: label,
        color: 'color-mix(in oklch, var(--muted) 70%, var(--card))',
        points,
        noLegend: true,
      })),
      hours,
      lanes: true,
      timeRange,
      ...panelArgs(heatPanel),
    })

    const varies = (points: MetricPoint[]) => {
      const v = points.map((p) => p[1]).filter(isPresent)
      return (
        v.length > 1 &&
        v.reduce((a, b) => Math.max(a, b)) - v.reduce((a, b) => Math.min(a, b)) > 0.05
      )
    }
    const shownAnalog = analog.filter(({ points }) => varies(points))
    const c3Card = c3CardRef.current
    if (c3Card) c3Card.hidden = !shownAnalog.length

    lineChart({
      svg: c3Svg,
      legend: c3Legend,
      series: shownAnalog.map(({ name, points }, i) => ({
        name,
        color: PROBES[i % PROBES.length],
        points,
        hidden: false,
      })),
      hours,
      yUnit: '°',
      timeRange,
      sync: SYNC,
    })
  })

  useEffect(() => {
    drawMetrics()
  }, [timeRange, heatPanel, metrics])

  useEffect(() => {
    const c3 = c3SvgRef.current
    const c4 = c4SvgRef.current
    return () => {
      if (c3) unsync(c3)
      if (c4) unsync(c4)
    }
  }, [])

  useEffect(() => {
    const card = c4CardRef.current
    if (!card) return
    let width = card.clientWidth
    const observer = new ResizeObserver(([entry]) => {
      if (entry && entry.contentRect.width > 0 && Math.abs(entry.contentRect.width - width) > 1) {
        width = entry.contentRect.width
        drawMetrics()
      }
    })
    observer.observe(card)
    return () => observer.disconnect()
  }, [])

  return (
    <>
      <section
        className="card chart-card stacked"
        ref={c4CardRef}
        aria-label="Temperatura, calefacción y exterior"
      >
        <div className="chart-head">
          <div className="info-pair">
            <b>{room ? roomTitle(room) : 'Temperatura, calefacción y exterior'}</b>
            <InfoButton title="Temperatura y calefacción">
              {room
                ? 'La línea continua muestra la temperatura medida y la discontinua, el objetivo.'
                : 'Cada habitación tiene su franja y todas usan la misma escala. La línea continua es la temperatura medida. El fondo de color llega hasta el objetivo, así que la línea por encima del fondo indica que la habitación lo supera.'}{' '}
              Las columnas sombreadas indican cuándo calentaba. Toca la gráfica para consultar una
              hora concreta.
            </InfoButton>
          </div>
          <div className="legend" ref={roomsLegend} id="l1" />
        </div>
        <div className="chart-tip" ref={tip} hidden>
          {room ? <div ref={roomsReadout} /> : <div ref={roomRows} />}
          {weatherOn ? <div ref={outReadout} /> : null}
          <div ref={heatReadout} />
        </div>
        {room && <p className="chart-panel-label">Interior · °C</p>}
        {room ? (
          <RoomChart
            hours={hours}
            state={state}
            onlyRoom={String(room.id)}
            svgId="c1"
            what="temp"
            style={{ height: 180 }}
            timeRange={timeRange}
            panel={roomsPanel}
            legend={roomsLegend}
            heat
          />
        ) : (
          <RoomStrips
            id="c1"
            hours={hours}
            state={state}
            timeRange={timeRange}
            sync={SYNC}
            tip={tip}
            rows={roomRows}
          />
        )}
        {weather && weatherOn ? (
          <WeatherChart view={weather} hours={hours} timeRange={timeRange} panel={outPanel} />
        ) : null}
        <div className="chart-panel">
          {room && <p className="chart-panel-label">Caldera y bomba · Toda la casa</p>}
          <div className="chart-wrap">
            <svg ref={c4SvgRef} className="chart" id="c4" style={{ height: 56 }} />
          </div>
          <div className="legend" ref={c4LegendRef} id="l4" />
        </div>
        {weather && weatherOn ? <WeatherFoot view={weather} hours={hours} /> : null}
        <p className="chart-foot muted small">
          Columna sombreada: la habitación está calentando. Discontinua: su objetivo. Precisión de
          los sensores ±1 °C.
        </p>
      </section>

      <div className="card chart-card">
        <div className="chart-head">
          <div className="info-pair">
            <b>Humedad{humSuffix}</b>
            <InfoButton title="Humedad">
              El porcentaje indica la humedad relativa que registra cada sensor. Solo aparecen las
              habitaciones con lecturas en el periodo elegido.
            </InfoButton>
          </div>
        </div>
        <RoomChart
          hours={hours}
          state={state}
          onlyRoom={room ? String(room.id) : null}
          svgId="c2"
          what="hum"
          style={{ height: 180 }}
          timeRange={timeRange}
          panel={SYNC_ONLY}
        />
      </div>

      <div
        className="card chart-card"
        ref={c3CardRef}
        style={room ? { display: 'none' } : undefined}
      >
        <div className="chart-head">
          <div className="info-pair">
            <b>Otros valores del equipo</b>
            <InfoButton title="Otros valores del equipo">
              Aquí puedes comparar las sondas de la instalación que han registrado cambios durante
              este periodo. Toca una serie en la leyenda para ocultarla o volver a verla.
            </InfoButton>
          </div>
        </div>
        <div className="chart-wrap">
          <svg ref={c3SvgRef} className="chart" id="c3" />
        </div>
        <div className="legend" ref={c3LegendRef} id="l3" />
      </div>
    </>
  )
}
