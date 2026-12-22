import { InfoButton } from '../components/InfoButton.tsx'
import { useMemo, useState } from 'react'
import { Link } from 'react-router'
import { useQuery } from '@tanstack/react-query'
import type { Room } from '../api/types.ts'
import { api } from '../api/client.ts'
import { useNow } from '../hooks/useNow.ts'
import { num, fmtC } from '../lib/format.ts'
import { roomTitle } from '../lib/rooms.ts'
import type { Readings } from '../lib/thermal.ts'
import { readings } from '../charts/chartData.ts'
import { weatherQuery } from '../lib/weather.ts'
import { assess, learn, predict, type Plan } from './prediction.ts'
import type { Climate } from './stats.ts'

const clock = (t: number) =>
  new Date(t * 1000).toLocaleString('es-ES', {
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
  })
function load(key: string): Plan[] {
  try {
    const plans = JSON.parse(localStorage.getItem(key) ?? '[]')
    return Array.isArray(plans)
      ? plans.filter(
          (p) =>
            p && Number.isFinite(p.goal) && Number.isFinite(p.target) && Number.isFinite(p.start),
        )
      : []
  } catch {
    return []
  }
}

export function Planner({
  room,
  hours,
  data,
  weather,
  device,
  stale,
}: {
  room: Room
  hours: number
  data: Readings
  weather: Climate
  device: string
  stale: boolean
}) {
  const key = 'caleon.plans.1.' + device
  const [plans, setPlans] = useState(() => load(key))
  const [error, setError] = useState(false)
  const [desired, setDesired] = useState('21')
  const [time, setTime] = useState('08:00')
  const [useForecast, setUseForecast] = useState(false)
  const now = useNow() / 1000
  const config = useQuery(weatherQuery).data?.settings
  const enabled = useForecast && !!config?.enabled && !!config.selection
  const forecast = useQuery({
    queryKey: ['outlook', config?.selection?.location.coordinates],
    queryFn: () => api<Climate>('/api/weather/forecast'),
    enabled,
    staleTime: 1800000,
    retry: false,
  })
  const cycles = useMemo(
    () =>
      learn(
        (data[room.id] ?? []).filter(([t]) => t >= now - hours * 3600),
        weather,
      ),
    [data, room.id, weather, hours, now],
  )
  const needsHistory =
    hours < 720 &&
    plans.some(
      (p) => p.room === room.id && p.start - 900 < now - hours * 3600 && p.goal >= now - 720 * 3600,
    )
  const older = useQuery({
    ...readings(720),
    enabled: needsHistory,
    staleTime: 300000,
    refetchInterval: 600000,
  })
  const results = useMemo(
    () =>
      plans
        .filter((p) => p.room === room.id)
        .map((p) => {
          const old = p.start - 900 < now - hours * 3600 && needsHistory
          if (old && !older.data)
            return {
              ...p,
              text: older.isError ? 'Sin acceso al histórico' : 'Consultando histórico…',
              error: null,
            }
          return { ...p, ...assess(p, (old ? older.data! : data)[p.room] ?? [], now) }
        }),
    [plans, room.id, data, now, hours, needsHistory, older.data, older.isError],
  )
  const [hour, minute] = time.split(':').map(Number)
  const date = new Date(now * 1000)
  date.setHours(hour, minute, 0, 0)
  if (date.getTime() <= now * 1000) date.setDate(date.getDate() + 1)
  const goal = date.getTime() / 1000
  const current = num(room.temperature),
    target = Number(desired)
  const valid =
    !!time && Number.isFinite(goal) && target >= 5 && target <= 30 && Number.isInteger(2 * target)
  const prediction =
    valid && !stale && room.season === 'heating'
      ? predict(cycles, goal, current, target, enabled ? (forecast.data ?? []) : [])
      : null
  function save(next: Plan[]) {
    try {
      localStorage.setItem(key, JSON.stringify(next))
      setPlans(next)
      setError(false)
    } catch {
      setError(true)
    }
  }
  const errors = results.flatMap((r) => (r.error === null ? [] : [Math.abs(r.error)]))
  return (
    <section className="card eff-plan">
      <div className="info-pair">
        <h3>Cuándo empezar a calentar · {roomTitle(room)}</h3>
        <InfoButton title="Hora de encendido">
          Elige la temperatura que quieres alcanzar y a qué hora. Desde la temperatura actual,
          estimamos cuánto tardaría en calentar según los ciclos del periodo. Necesitamos al menos
          dos tramos de 15 minutos o más con una subida de 0,3 °C. Guardar la estimación no enciende
          la calefacción.
        </InfoButton>
      </div>
      <p className="small muted">
        Usamos los ciclos de los últimos 30 días y la temperatura actual.
      </p>
      <div className="eff-fields">
        <label>
          Objetivo °C
          <input
            type="number"
            step="0.5"
            min="5"
            max="30"
            value={desired}
            onChange={(e) => setDesired(e.target.value)}
          />
        </label>
        <label>
          Hora deseada
          <input type="time" value={time} onChange={(e) => setTime(e.target.value)} />
        </label>
      </div>
      {config?.enabled && config.selection ? (
        <div className="info-pair">
          <label className="eff-opt">
            <input
              type="checkbox"
              checked={useForecast}
              onChange={(e) => setUseForecast(e.target.checked)}
            />{' '}
            Consultar la previsión de Open-Meteo para la ubicación configurada
          </label>
          <InfoButton title="Previsión exterior">
            Al marcar esta opción, Caleon consulta Open-Meteo con las coordenadas configuradas. Da
            preferencia a los ciclos con una diferencia de hasta 3 °C respecto a la temperatura
            exterior prevista. Si hay menos de dos, usa todos los ciclos válidos.
          </InfoButton>
        </div>
      ) : (
        <Link to="/settings" className="link-more">
          Configurar temperatura exterior
        </Link>
      )}
      {enabled && (
        <p className="small muted">
          Previsión de <a href="https://open-meteo.com/">Open-Meteo</a> ·{' '}
          <a href="https://creativecommons.org/licenses/by/4.0/">CC BY 4.0</a>
        </p>
      )}
      <div className="eff-advice" role="status">
        {stale ? (
          'Necesitamos una lectura reciente.'
        ) : room.season !== 'heating' ? (
          'Selecciona una habitación en calefacción.'
        ) : !valid || current === null ? (
          'Comprueba la lectura, el objetivo y la hora.'
        ) : current >= target ? (
          'La habitación ya está a la temperatura indicada.'
        ) : !prediction ? (
          `Faltan ciclos para calcular la hora. Tenemos ${cycles.length} de los 2 necesarios.`
        ) : enabled && forecast.isPending ? (
          'Consultando la previsión…'
        ) : (
          <>
            <strong>
              {prediction.start <= now
                ? 'Ya queda poco tiempo'
                : `Empieza el ${clock(prediction.start)}`}
            </strong>
            <p>
              Desde {fmtC(current)} °C hasta {fmtC(target)} °C en unos {prediction.minutes} min.
              Usamos la mediana de {prediction.count} ciclos
              {prediction.matched
                ? ` con clima similar a los ${fmtC(prediction.outside)} °C previstos.`
                : '.'}
            </p>
            {enabled && !prediction.matched && (
              <p>
                {prediction.outside === null
                  ? 'Sin previsión disponible para esa hora.'
                  : 'Faltan ciclos con un exterior parecido.'}{' '}
                Usamos el histórico general.
              </p>
            )}
            {prediction.start > now && (
              <button
                type="button"
                className="btn"
                disabled={plans.some(
                  (p) => p.room === room.id && p.goal === goal && p.target === target,
                )}
                onClick={() =>
                  save(
                    [
                      {
                        room: room.id,
                        created: now,
                        start: prediction.start,
                        goal,
                        target,
                        outside: prediction.outside,
                      },
                      ...plans,
                    ].slice(0, 30),
                  )
                }
              >
                Guardar para comparar
              </button>
            )}
          </>
        )}
      </div>
      <p className="muted small">
        Estimación desde la temperatura actual. Guardar aquí no programa el equipo.{' '}
      </p>
      {error && <p role="alert">No se pudo guardar en este navegador.</p>}
      {results.length > 0 && (
        <div className="info-fold">
          <details>
            <summary>Mis estimaciones · {results.length}</summary>
            <p>
              {errors.length
                ? `Error absoluto medio de ${fmtC(errors.reduce((a, b) => a + b, 0) / errors.length)} °C en ${errors.length} casos.`
                : 'Aún no hay resultados comparables.'}
            </p>
            {results.map((r, i) => (
              <div key={i} className="eff-result">
                <strong>
                  {roomTitle(room)} · {fmtC(r.target)} °C
                </strong>
                <small>
                  {clock(r.start)} → {clock(r.goal)}
                </small>
                {r.text}
              </div>
            ))}
            <p className="small muted">
              Se guardan hasta 30 propuestas en este navegador. Solo cuentan arranques a ±15 min y
              lecturas a ±5 min del objetivo dentro de los últimos 30 días.
            </p>
            <button
              type="button"
              className="btn"
              onClick={() => {
                if (confirm('¿Borrar las estimaciones de esta habitación?'))
                  save(plans.filter((p) => p.room !== room.id))
              }}
            >
              Borrar estimaciones
            </button>
          </details>
          <InfoButton title="Mis estimaciones">
            Compara la temperatura objetivo con la que se midió a la hora deseada. Un error medio de
            0,4 °C significa que la temperatura se desvió de media cuatro décimas, por encima o por
            debajo. Solo contamos los casos con un arranque cerca de la hora propuesta.
          </InfoButton>
        </div>
      )}
    </section>
  )
}
