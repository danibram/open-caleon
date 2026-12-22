import { InfoButton } from '../components/InfoButton.tsx'
import { useMemo, useState, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import type { Room, Snapshot, WeatherPoint } from '../api/types.ts'
import { api } from '../api/client.ts'
import { metricsQuery, readings } from '../charts/chartData.ts'
import { RoomChart } from '../charts/RoomChart.tsx'
import { useNow } from '../hooks/useNow.ts'
import { fmtC } from '../lib/format.ts'
import { roomTitle } from '../lib/rooms.ts'
import { csv, duration, type Readings } from '../lib/thermal.ts'
import { Compare } from './Compare.tsx'
import { Planning } from './Planning.tsx'
import { headline } from './advice.ts'
import { ComfortView } from './Comfort.tsx'
import { comfortReports, outdoorObservations } from './comfort.ts'
import { RoomTable, type Change } from './RoomTable.tsx'
import { activity, measureRoom, nightText } from './performance.ts'
import { relay, relays, type Climate, type Window } from './stats.ts'

const cache = { staleTime: 300000, refetchInterval: 600000 }
function Cost() {
  const [energy, setEnergy] = useState('')
  const [price, setPrice] = useState('')
  const valid = energy !== '' && price !== '' && Number(energy) >= 0 && Number(price) >= 0
  return (
    <div className="card eff-cost">
      <div className="info-fold">
        <details>
          <summary>Calcular coste con mi contador</summary>
          <p className="small muted">
            Introduce el consumo medido del periodo y el precio por kWh. Las horas de demanda no
            miden energía. Se excluyen costes fijos.
          </p>
          <div className="eff-fields">
            <label>
              Consumo en kWh
              <input
                type="number"
                min="0"
                step="any"
                value={energy}
                onChange={(e) => setEnergy(e.target.value)}
              />
            </label>
            <label>
              Precio en €/kWh
              <input
                type="number"
                min="0"
                step="any"
                value={price}
                onChange={(e) => setPrice(e.target.value)}
              />
            </label>
            {valid && (
              <output>
                {(Number(energy) * Number(price)).toLocaleString('es-ES', {
                  style: 'currency',
                  currency: 'EUR',
                })}
              </output>
            )}
          </div>
        </details>
        <InfoButton title="Coste de la calefacción">
          Multiplica los kWh que marca tu contador para el periodo elegido por el precio de cada
          kWh. Por ejemplo, 100 kWh a 0,20 € cuestan 20 € antes de los costes fijos. Las horas de
          demanda por sí solas no permiten calcular el consumo.
        </InfoButton>
      </div>
    </div>
  )
}

/** suggestions and planning always look at this many hours, whatever period is on screen */
const PLANNING_HOURS = 720

type Props = {
  state: Snapshot
  hours: number
  room?: Room
  onChange: Change
}
function download(rooms: Room[], rows: Readings, hours: number, period: Window) {
  const inside = ([t]: [number, ...unknown[]]) => t >= period[0] && t <= period[1]
  const content = csv(
    Object.fromEntries(rooms.map((r) => [r.id, (rows[r.id] ?? []).filter(inside)])),
  )
  const a = document.createElement('a')
  a.href = URL.createObjectURL(new Blob([content], { type: 'text/csv;charset=utf-8' }))
  a.download = 'caleon-' + (hours >= 24 ? hours / 24 + '-dias' : hours + '-h') + '.csv'
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 1000)
}
export default function Efficiency({ state, room, hours, onChange }: Props) {
  const now = Math.floor(useNow() / 1000)
  const period = useMemo<Window>(() => [now - hours * 3600, now], [hours, now])
  const history = useQuery({ ...readings(PLANNING_HOURS), ...cache })
  const metrics = useQuery({ ...metricsQuery(hours), ...cache })
  const planningMetrics = useQuery({
    ...metricsQuery(PLANNING_HOURS),
    ...cache,
    retry: false,
  })
  const weather = useQuery({
    queryKey: ['weather-history', PLANNING_HOURS],
    queryFn: () => api<WeatherPoint[]>(`/api/weather/history?hours=${PLANNING_HOURS + 1}`),
    ...cache,
    retry: false,
  })
  const rows = history.data
  const climate = useMemo<Climate>(
    () => (weather.data ?? []).map((p) => [p.sample.ts, p.sample.temperature_c]),
    [weather.data],
  )
  const rooms = useMemo(
    () => (room ? [room] : state.rooms.filter((r) => r.type !== 'outdoor')),
    [room, state.rooms],
  )
  const stats = useMemo(
    () => rooms.map((r) => measureRoom(r, rows?.[r.id] ?? [], period)),
    [rooms, rows, period],
  )
  const points = useMemo(
    () => activity(metrics.data ?? {}, room ? (rows?.[room.id] ?? []) : [], room),
    [metrics.data, room, rows],
  )
  const reports = useMemo(
    () =>
      rows && !planningMetrics.isPending
        ? comfortReports(
            state,
            rows,
            planningMetrics.data ?? {},
            state.updated ?? 0,
            outdoorObservations(weather.data ?? []),
          )
        : null,
    [state, rows, planningMetrics.isPending, planningMetrics.data, weather.data],
  )
  const advice = useMemo(
    () =>
      reports &&
      Object.fromEntries(
        rooms.map((r) => [r.id, headline(r, reports[r.id] ?? [], state.mode_temps?.[r.id] ?? {})]),
      ),
    [reports, rooms, state.mode_temps],
  )
  if (history.isPending || metrics.isPending)
    return <p className="empty">Preparando el histórico…</p>
  if (!rows) return <p role="alert">No se pudo cargar el histórico.</p>
  if (!metrics.data) return <p role="alert">No se pudo leer el histórico de la instalación.</p>
  const compare = hours >= 168 && (
    <Compare
      key={room?.id + '-' + hours}
      count={hours / 24}
      points={points}
      weather={climate}
      now={now}
      rooms={rooms}
      rows={rows}
    />
  )
  const summary = relay(points, period)
  const save = () => download(rooms, rows, hours, period)
  if (!room)
    return (
      <div className="eff">
        <Summary
          title="Demanda de caldera"
          help="Cuenta el tiempo que la centralita pidió calor a la caldera. Para conocer el consumo en kWh necesitas el contador."
          hours={hours}
          summary={summary}
          onDownload={save}
          values={[
            [
              'Arranques',
              summary.measured ? summary.starts : '—',
              'Cuenta las veces que la centralita pasó de no pedir calor a pedirlo. El quemador puede encenderse un número distinto de veces.',
            ],
            [
              'Ciclo medio',
              duration(summary.mean),
              'Tiempo medio que duró cada petición de calor. Solo contamos las peticiones cuyo inicio y fin quedaron registrados.',
            ],
            [
              'Bomba',
              duration(relay(relays(metrics.data).pump, period).seconds),
              'Tiempo que estuvo activa la bomba que mueve el agua por la casa. Puede seguir en marcha después de que termine la petición de calor.',
            ],
          ]}
        />
        <RoomTable rows={stats} advice={advice} onSelect={(id) => onChange('calefaccion', id)} />
        {compare}
        <Cost key={hours} />
      </div>
    )
  const { temperature, warm, loss } = stats[0]
  return (
    <div className="eff" key={state.device + '-' + room.id}>
      <Summary
        title={'Calefacción en ' + roomTitle(room)}
        help="Suma los minutos de calefacción activa en esta habitación. Cada minuto cuenta una sola vez."
        hours={hours}
        summary={summary}
        onDownload={save}
        values={[
          [
            'Media',
            temperature == null ? '—' : fmtC(temperature) + ' °C',
            'Temperatura media de la habitación durante el periodo elegido.',
          ],
          [
            'Para +1\u00a0°C',
            duration(warm),
            'Calefacción que necesita cada grado. Cuenta también lo que sube la temperatura en las dos horas siguientes a apagarse, así que no indica cuánto hay que esperar.',
          ],
          [
            'De noche',
            nightText(loss),
            'Lo que cambia la temperatura de 00 a 06 h, al ritmo medido en tramos de al menos una hora sin calefacción activa. Una bajada por sí sola no indica un fallo.',
          ],
        ]}
      >
        <div className="room-report">
          <RoomChart
            hours={hours}
            state={{ ...state, rooms: [room] }}
            svgId={'detail-' + room.id}
            onlyRoom={String(room.id)}
            heat
            style={{ height: 155 }}
          />
          <div className="spread">
            <small className="muted">
              Columna sombreada, estaba calentando. Discontinua, su objetivo.
            </small>
            <button type="button" className="btn" onClick={() => onChange('evolucion', room.id)}>
              Ver evolución
            </button>
          </div>
        </div>
      </Summary>
      {reports ? (
        <ComfortView state={state} reports={reports} room={room} />
      ) : (
        <p className="empty">Buscando qué probar con los últimos 30 días…</p>
      )}
      <Planning state={state} room={room} hours={PLANNING_HOURS} rows={rows} weather={climate} />
      {compare}
    </div>
  )
}

function Summary({
  title,
  help,
  hours,
  summary,
  values,
  onDownload,
  children,
}: {
  title: string
  help: string
  hours: number
  summary: ReturnType<typeof relay>
  values: [string, string | number, string][]
  onDownload: () => void
  children?: ReactNode
}) {
  return (
    <section className="card eff-summary">
      <div className="spread">
        <div className="info-pair">
          <h3>{title}</h3>
          <InfoButton title={title}>
            {help}
            <p>
              El porcentaje compara ese tiempo con las horas que tienen lecturas. Los huecos de más
              de cinco minutos quedan fuera del cálculo.
            </p>
          </InfoButton>
        </div>
        <div className="info-pair">
          <button type="button" className="btn" onClick={onDownload}>
            CSV
            <span> · {hours >= 168 ? hours / 24 + ' días' : hours + ' h'}</span>
          </button>
          <InfoButton title="Exportar CSV">
            Descarga las lecturas del periodo elegido para abrirlas en una hoja de cálculo. Cada
            fila incluye la habitación, la temperatura, la humedad, el objetivo y el estado de
            calefacción. Las horas del archivo están en UTC.
          </InfoButton>
        </div>
      </div>
      <div className="summary-grid">
        <div>
          <div className="eff-hero">{duration(summary.seconds)}</div>
          <small className="muted">
            {summary.measured
              ? `${Math.round((100 * summary.seconds!) / summary.measured)} % del tiempo con lecturas`
              : 'Sin lecturas en este periodo'}
          </small>
        </div>
        <div className="eff-kpis">
          {values.map(([k, v, about]) => (
            <div key={k}>
              <small>
                {k}
                <InfoButton title={k}>{about}</InfoButton>
              </small>
              <strong>{v}</strong>
            </div>
          ))}
        </div>
      </div>
      {children}
      <p className="muted small">
        Hay lecturas de {Math.round(summary.measured / 3600)} h de las {hours} h del periodo.
      </p>
    </section>
  )
}
