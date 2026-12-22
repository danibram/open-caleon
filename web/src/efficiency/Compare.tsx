import { InfoButton } from '../components/InfoButton.tsx'
import { useMemo, useState } from 'react'
import type { MetricPoint, Room } from '../api/types.ts'
import { fmtC } from '../lib/format.ts'
import { roomTitle } from '../lib/rooms.ts'
import { daily, duration, type Readings } from '../lib/thermal.ts'
import { calendar, similar, type Climate } from './stats.ts'

const date = (s: number) =>
  new Date(s * 1000).toLocaleDateString('es-ES', {
    day: 'numeric',
    month: 'short',
  })
export function Compare({
  count,
  points,
  weather,
  now,
  rooms,
  rows,
}: {
  count: number
  points: MetricPoint[]
  weather: Climate
  now: number
  rooms: Room[]
  rows: Readings
}) {
  const days = useMemo(
    () => calendar(points, weather, new Date(now * 1000)).slice(-count),
    [points, weather, now, count],
  )
  const [first, setFirst] = useState(count - 2)
  const [second, setSecond] = useState<number>()
  const a = days[first],
    match = similar(days, first)
  const b = second == null ? match : days[second]
  const gap =
    b && a.stats.seconds != null && b.stats.seconds != null
      ? a.stats.seconds - b.stats.seconds
      : null
  return (
    <section className="card compare">
      <div className="info-fold">
        <details>
          <summary>Comparar días · últimos {count}</summary>
          <div className="compare-grid">
            <div>
              <div className="eff-calendar">
                {['L', 'M', 'X', 'J', 'V', 'S', 'D'].map((d) => (
                  <small key={d}>{d}</small>
                ))}
                {days.map((d, i) => (
                  <button
                    type="button"
                    key={d.start}
                    aria-label={date(d.start) + ' · ' + duration(d.stats.seconds)}
                    aria-pressed={i === first}
                    style={{
                      gridColumnStart:
                        i === 0 ? ((new Date(d.start * 1000).getDay() + 6) % 7) + 1 : undefined,
                      background:
                        d.stats.seconds === null
                          ? undefined
                          : `color-mix(in oklch,var(--accent) ${Math.round(8 + Math.min(1, d.stats.seconds / 43200) * 58)}%,var(--card))`,
                    }}
                    onClick={() => {
                      setFirst(i)
                      if (second === i) setSecond(undefined)
                    }}
                  >
                    {new Date(d.start * 1000).getDate()}
                  </button>
                ))}
              </div>
              <small className="muted">
                Más color indica más actividad. El rayado indica que faltan datos.
              </small>
            </div>
            <div>
              <div className="eff-fields">
                <label>
                  Primer día
                  <select
                    value={first}
                    onChange={(e) => {
                      setFirst(+e.target.value)
                      if (+e.target.value === second) setSecond(undefined)
                    }}
                  >
                    {days.map((d, i) => (
                      <option key={i} value={i}>
                        {date(d.start)}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Segundo día
                  <select
                    value={second ?? 'auto'}
                    onChange={(e) =>
                      setSecond(e.target.value === 'auto' ? undefined : +e.target.value)
                    }
                  >
                    <option value="auto">Clima similar</option>
                    {days.map((d, i) => (
                      <option key={i} value={i} disabled={i === first}>
                        {date(d.start)}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              <div className="eff-advice">
                {[a, b].map(
                  (d) =>
                    d && (
                      <div key={d.start}>
                        <strong>
                          {date(d.start)} · {duration(d.stats.seconds)}
                        </strong>
                        <p>
                          {Math.round(d.coverage * 100)} % observado ·{' '}
                          {d.outside == null
                            ? 'Sin temperatura exterior'
                            : fmtC(d.outside) + ' °C fuera'}
                        </p>
                      </div>
                    ),
                )}
                {!b && (
                  <p>
                    Sin día comparable. Elige otra fecha o compara manualmente. El modo automático
                    busca días completos con hasta 2 °C de diferencia exterior.
                  </p>
                )}
                {gap != null && (
                  <p>
                    {gap === 0
                      ? 'Misma duración'
                      : duration(Math.abs(gap)) + (gap > 0 ? ' más' : ' menos')}{' '}
                    el {date(a.start)}.
                    {gap > 3600 && match === b ? ' Revisa los horarios de ambos días.' : ''}
                  </p>
                )}
              </div>
              {b && (
                <details className="compare-rooms">
                  <summary>Temperatura y actividad por habitación</summary>
                  <table>
                    <thead>
                      <tr>
                        <th>Habitación</th>
                        <th>{date(a.start)}</th>
                        <th>{date(b.start)}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {rooms.map((room) => (
                        <tr key={room.id}>
                          <th>{roomTitle(room)}</th>
                          {[a, b].map((d) => {
                            const v = daily(rows[room.id] ?? [], d.range)
                            return (
                              <td key={d.start}>
                                {duration(v.active)}
                                <br />
                                {v.temperature == null ? '—' : fmtC(v.temperature) + ' °C'}
                              </td>
                            )
                          })}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </details>
              )}
            </div>
          </div>
        </details>
        <InfoButton title="Comparar días">
          Elige la primera fecha en el calendario y selecciona la segunda a mano o deja que Caleon
          busque un día con clima similar. Para la comparación automática usamos días completos con
          al menos un 90 % del tiempo registrado, un 85 % de lecturas exteriores y una diferencia
          máxima de 2 °C en la media exterior.
        </InfoButton>
      </div>
    </section>
  )
}
