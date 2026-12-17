import { readings } from './chartData.ts'
import { useNow } from '../hooks/useNow.ts'
import { useQuery } from '@tanstack/react-query'
import { useMemo, useState } from 'react'
import { api } from '../api/client.ts'
import type { Room, Snapshot, WeatherPoint } from '../api/types.ts'
import { fmtC, num } from '../lib/format.ts'
import { roomTitle } from '../lib/rooms.ts'
import {
  duration,
  belowTarget,
  csv,
  daily,
  dayWindow,
  rate,
  startTime,
  type Reading,
  type Readings,
} from '../lib/thermal.ts'

const key = 'caleon.belowTargetMinutes'
const durations = [0, 30, 60, 120, 180]
function threshold() {
  try {
    const t = Number(localStorage.getItem(key))
    return durations.includes(t) ? t : 0
  } catch {
    return 0
  }
}

export function HeatingWarnings({ state, data }: { state: Snapshot; data: Readings | null }) {
  const [limit] = useState(threshold)
  const now = useNow()
  if (!data || !limit || state.error) return null
  const rooms = state.rooms.filter(
    (r) =>
      r.season !== 'cooling' &&
      !r.vacation &&
      r.mode !== 'off' &&
      belowTarget(data[r.id] ?? [], limit, Math.max(now / 1000, state.updated ?? 0)),
  )
  if (!rooms.length) return null
  return (
    <div role="status" className="banner">
      {rooms.map(roomTitle).join(', ')} · La calefacción lleva al menos {limit} min sin alcanzar la
      consigna.
    </div>
  )
}

function download(data: Readings) {
  const a = document.createElement('a')
  a.href = URL.createObjectURL(new Blob([csv(data)], { type: 'text/csv;charset=utf-8' }))
  a.download = 'caleon-7-dias.csv'
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 1000)
}

function ThermalRoom({ room, rows, now }: { room: Room; rows: Reading[]; now: Date }) {
  const [target, setTarget] = useState('21')
  const [time, setTime] = useState('08:00')
  const [warm, cool] = useMemo(() => [rate(rows, true), rate(rows, false)], [rows])
  const estimate = startTime(time, num(room.temperature), Number(target), warm, now)
  return (
    <section className="card thermal-room">
      <h3>{roomTitle(room)}</h3>
      <div className="thermal-pair">
        <div>
          <span>Ganar 1 °C</span>
          <strong>{duration(warm ? 3600 / warm : null)}</strong>
        </div>
        <div>
          <span>Perder 1 °C</span>
          <strong>{duration(cool ? 3600 / cool : null)}</strong>
        </div>
      </div>
      <div className="thermal-inputs">
        <label>
          Objetivo en °C
          <input
            type="number"
            step="0.5"
            min="5"
            max="30"
            value={target}
            onChange={(e) => setTarget(e.target.value)}
          />
        </label>
        <label>
          Hora deseada
          <input type="time" value={time} onChange={(e) => setTime(e.target.value)} />
        </label>
      </div>
      <p className="thermal-estimate">
        {room.season === 'cooling'
          ? 'La habitación está en refrigeración.'
          : !warm
            ? 'Faltan ciclos para estimar la hora de encendido.'
            : !estimate
              ? 'Revisa la temperatura y la hora.'
              : !estimate.minutes
                ? 'La habitación ya está a la temperatura indicada.'
                : estimate.when <= now
                  ? `Harían falta unos ${estimate.minutes} min. Ya queda menos tiempo.`
                  : `Encendido estimado el ${estimate.when.toLocaleString('es-ES', { weekday: 'long', hour: '2-digit', minute: '2-digit' })} · ${estimate.minutes} min antes`}
      </p>
    </section>
  )
}

export function Analysis({ state }: { state: Snapshot }) {
  const { data, error } = useQuery(readings(168))
  const weather = useQuery({
    queryKey: ['weather-history', 168],
    queryFn: () => api<WeatherPoint[]>('/api/weather/history?hours=169'),
    staleTime: 60000,
    refetchInterval: 60000,
  })
  const [a, setA] = useState(0),
    [b, setB] = useState(1)
  const [limit, setLimit] = useState(threshold)
  const [saveError, setSaveError] = useState(false)
  const now = new Date(useNow())
  const rooms = state.rooms.filter((r) => r.type !== 'outdoor')
  const windows = [dayWindow(a, now), dayWindow(b, now)]
  const dates = Array.from({ length: 7 }, (_, i) =>
    new Date(dayWindow(i, now)[0] * 1000).toLocaleDateString('es-ES', {
      weekday: 'short',
      day: 'numeric',
      month: 'short',
    }),
  )
  const select = (value: number, set: (n: number) => void, label: string) => (
    <select aria-label={label} value={value} onChange={(e) => set(Number(e.target.value))}>
      {dates.map((day, i) => (
        <option key={i} value={i}>
          {i === 0 ? 'Hoy' : day}
        </option>
      ))}
    </select>
  )
  if (error && !data) return <p className="banner">No se pudo leer el histórico. {error.message}</p>
  if (!data) return <p className="empty">Leyendo los últimos siete días…</p>
  return (
    <div className="thermal">
      <section className="card">
        <div className="spread">
          <h3>Comparar días</h3>
          <button
            className="btn"
            type="button"
            disabled={!Object.keys(data).length}
            onClick={() => download(data)}
          >
            CSV · 7 días
          </button>
        </div>
        <div className="thermal-table">
          <span>Habitación</span>
          {select(a, setA, 'Primer día')}
          {select(b, setB, 'Segundo día')}
          {rooms.map((room) => (
            <div className="thermal-row" key={room.id}>
              <b>{roomTitle(room)}</b>
              {windows.map((w, i) => {
                const d = daily(data[room.id] ?? [], w)
                return (
                  <div key={i}>
                    <strong>{duration(d.active)}</strong>
                    <small>
                      {d.temperature === null ? 'Sin temperatura' : fmtC(d.temperature) + ' °C'}
                    </small>
                    <small>
                      {d.measured ? 'de ' + duration(d.measured) : 'Sin registro de válvula'}
                    </small>
                  </div>
                )
              })}
            </div>
          ))}
          <b>Exterior</b>
          {windows.map(([start, end], i) => {
            const points =
              weather.data?.filter((p) => p.sample.ts >= start && p.sample.ts < end) ?? []
            return (
              <div key={i}>
                {points.length
                  ? fmtC(
                      points.reduce((sum, p) => sum + p.sample.temperature_c, 0) / points.length,
                    ) + ' °C'
                  : 'Sin datos'}
              </div>
            )
          })}
        </div>
        <p className="muted small">
          Tiempo con alguna válvula abierta en calefacción y temperatura media del día. Hoy incluye
          solo las horas transcurridas. Excluimos huecos de más de cinco minutos.
        </p>
      </section>
      <section className="card thermal-alert">
        <div>
          <h3>Aviso en Inicio</h3>
          <p className="muted small">
            Si la calefacción sigue activa por debajo de la misma consigna. Este ajuste se guarda en
            este navegador.
          </p>
        </div>
        <select
          aria-label="Tiempo sin alcanzar la consigna"
          value={limit}
          onChange={(e) => {
            try {
              localStorage.setItem(key, e.target.value)
              setLimit(Number(e.target.value))
              setSaveError(false)
            } catch {
              setSaveError(true)
            }
          }}
        >
          {durations.map((n) => (
            <option key={n} value={n}>
              {n ? n + ' min' : 'Desactivado'}
            </option>
          ))}
        </select>
        {saveError ? <span>No se pudo guardar el aviso.</span> : null}
      </section>
      <div>
        <h3>Inercia térmica y encendido</h3>
        <p className="muted small">
          Usamos la mediana de al menos dos tramos de 15 minutos o más con un cambio de 0,3 °C en
          los últimos siete días. La estimación parte de la temperatura actual. El cálculo no
          programa el termostato.
        </p>
      </div>
      <div className="thermal-grid">
        {rooms.map((r) => (
          <ThermalRoom room={r} key={r.id} rows={data[r.id] ?? []} now={now} />
        ))}
      </div>
    </div>
  )
}
