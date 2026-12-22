import { useMemo } from 'react'
import { useNavigate, Link } from 'react-router'
import type { Room } from '../api/types.ts'
import { fmtC } from '../lib/format.ts'
import { hhmm } from '../lib/schedule.ts'
import { MODE_LABEL } from '../lib/constants.ts'
import type { Reading } from '../lib/thermal.ts'
import type { Usage } from './usage.ts'
import type { Climate } from './stats.ts'
import { responses, responseSummary } from './response.ts'
import { optimize } from './optimizer.ts'
import { assessTrials, timingCheck } from './outcomes.ts'
import { loadTrials, type Review } from './trials.ts'
import { useNow } from '../hooks/useNow.ts'

const clock = (slot: number) =>
  hhmm((slot + 48) % 48) + (slot < 0 ? ' del día anterior' : slot >= 48 ? ' del día siguiente' : '')
type Span = { start: number; end: number }
function Comparison({ before, after }: { before: Span | null; after: Span }) {
  const left = Math.min(before?.start ?? after.start, after.start) - 1
  const width = Math.max(before?.end ?? after.end, after.end) - left + 1
  return (
    <div className="proposal-bars">
      {[before, after].map((span, i) => (
        <div key={i}>
          <div className="spread">
            <span>{i ? 'Propuesta' : 'Horario actual'}</span>
            <b>{span ? clock(span.start) + ' – ' + clock(span.end) : 'Sin esta franja'}</b>
          </div>
          <div className="plan-track">
            {span && (
              <div
                style={{
                  marginLeft: ((span.start - left) * 100) / width + '%',
                  width: ((span.end - span.start) * 100) / width + '%',
                }}
              />
            )}
          </div>
        </div>
      ))}
    </div>
  )
}

export function Proposal({
  room,
  device,
  usage,
  temps,
  rows,
  weather,
  stale,
}: {
  room: Room
  device: string
  usage: Usage
  temps: Record<string, number>
  rows: Reading[]
  weather: Climate
  stale: boolean
}) {
  const navigate = useNavigate()
  const now = useNow()
  const cycles = useMemo(() => responses(rows, weather), [rows, weather])
  const timing = useMemo(() => timingCheck(rows, cycles), [rows, cycles])
  const original = room.week
  if (stale) return <p>Necesitamos una lectura reciente para comparar horarios.</p>
  if (room.season !== 'heating' || room.vacation)
    return <p>Las propuestas están en pausa durante las vacaciones y la refrigeración.</p>
  if (!original)
    return (
      <p>
        Falta el horario de calefacción.{' '}
        <Link className="link-more" to={'/timer/' + room.id}>
          Consultar horario
        </Link>
      </p>
    )
  const result = optimize(original, temps, usage, cycles)
  if (result.kind === 'missing')
    return (
      <div role="status">
        <h3>Faltan días comparables</h3>
        <p>
          {result.count < 5
            ? 'Tenemos ' +
              result.count +
              ' de los 5 días necesarios con ciclos completos cerca de la hora de entrada.'
            : 'Las lecturas varían demasiado o falta información sobre el enfriamiento.'}{' '}
          Conserva el horario actual.
        </p>
      </div>
    )
  if (result.kind === 'limited')
    return (
      <div role="status">
        <h3>El horario tiene poco margen</h3>
        <p>
          Con el límite de las {clock(usage.enter - usage.advance)} no encontramos una opción que
          llegue a tiempo con suficiente frecuencia y mantenga el confort. Conserva el horario o
          revisa cuánto permites adelantar el inicio.
        </p>
      </div>
    )
  if (result.kind === 'conflict')
    return (
      <div role="status">
        <h3>Revisa las franjas existentes</h3>
        <p>
          El horario varía entre días o hay otros tramos que la propuesta podría alterar. Prueba con
          un solo día o{' '}
          <Link className="link-more" to={'/timer/' + room.id}>
            revisa la semana
          </Link>
          .
        </p>
      </div>
    )
  const { start, end, before, expected, count, target } = result
  const delta = (end - start - (before ? before.end - before.start : 0)) * 30
  if (
    result.kind === 'change' &&
    timing &&
    timing.count >= 3 &&
    before &&
    timing.error >= 30 * Math.max(Math.abs(start - before.start), Math.abs(end - before.end))
  )
    return (
      <div role="status">
        <h3>Mantén el horario actual</h3>
        <p>
          El error medio al estimar el primer medio grado fue de {Math.round(timing.error)} minutos.
          Es demasiado para recomendar este ajuste.
        </p>
      </div>
    )
  const info = responseSummary(cycles)
  const title =
    result.kind === 'keep'
      ? 'Mantén el horario actual'
      : !before
        ? 'Empieza a las ' + clock(start)
        : start === before.start
          ? 'Termina a las ' + clock(end)
          : (start > before.start ? 'Retrasa' : 'Adelanta') + ' el inicio a las ' + clock(start)
  function review() {
    if (result.kind !== 'change' || !original) return
    const next: Review = {
      device,
      room: room.id,
      mode: usage.mode,
      trial: {
        created: Math.floor(now / 1000),
        days: usage.days,
        enter: usage.enter,
        leave: usage.leave,
        original,
        draft: result.draft,
        start,
        end,
        target,
        expected,
        count,
      },
    }
    navigate('/timer/' + room.id, { state: { review: next } })
  }
  return (
    <div className="proposal">
      <div role="status">
        <h3>{title}</h3>
        <p>
          Estimamos que alcanzarías {fmtC(target)} °C a las {clock(usage.enter)} en{' '}
          <b>
            {expected} de {count} días
          </b>{' '}
          similares.
        </p>
        {result.kind === 'change' && (
          <>
            {before && result.beforeHits > expected && (
              <p>
                El horario actual llegaría a tiempo en {result.beforeHits} de {count} días. Con el
                cambio mantendrías el mismo tiempo dentro de ±0,5 °C.
              </p>
            )}
            {delta !== 0 && (
              <p>
                {Math.abs(delta)} minutos {delta < 0 ? 'menos' : 'más'} al día en modo{' '}
                {MODE_LABEL[usage.mode]}.
              </p>
            )}
            <Comparison before={before} after={result} />
          </>
        )}
      </div>
      {result.kind === 'change' && (
        <button type="button" className="btn primary" onClick={review}>
          Revisar el cambio
        </button>
      )}
      <details>
        <summary>¿Cómo se ha calculado?</summary>
        <p>
          Comparamos inicios cada media hora con los mismos días de los últimos 30. Buscamos llegar
          al objetivo al menos 9 de cada 10 veces y mantener la temperatura a medio grado del
          objetivo durante el uso.
        </p>
        {before && (
          <p>
            Con el horario actual estimamos {result.beforeHits} llegadas a tiempo de {count}. Si
            varias opciones cumplen, preferimos menos tiempo de calefacción activa.
          </p>
        )}
        {result.coldDays > 0 && (
          <p>
            También exigimos ese porcentaje de aciertos en los {result.coldDays} días más fríos con
            lecturas exteriores.
          </p>
        )}
        {timing && (
          <p>
            En {timing.count} días en los que se ganó medio grado, el error medio al prever cuánto
            tardaría fue de {Math.round(timing.error)} min. El cálculo puntual tuvo un error de{' '}
            {Math.round(timing.simpleError)} min. Para cada prueba usamos solo días anteriores.
          </p>
        )}
        {info.medianMinutes != null && (
          <p>
            En {info.days} días con registros, el tiempo típico para ganar el primer grado fue de{' '}
            {Math.round(info.medianMinutes)} minutos, incluida la espera hasta empezar a calentar.
          </p>
        )}
        <p>
          La duración de un modo es tiempo programado. Para comprobar el ahorro de energía hace
          falta un contador.
        </p>
      </details>
    </div>
  )
}

export function Results({ device, room, rows }: { device: string; room: number; rows: Reading[] }) {
  const now = useNow() / 1000
  const trials = useMemo(() => loadTrials(device, room), [device, room])
  const results = useMemo(() => assessTrials(trials, rows, now), [trials, rows, now])
  if (!trials.length) return null
  const followed = results.filter((r) => r.status === 'followed')
  const hits = followed.filter((r) => r.error! >= 0).length
  return (
    <details className="card plan-extra">
      <summary>Resultados de los últimos 30 días</summary>
      <p>
        {followed.length
          ? 'La habitación llegó al objetivo en ' +
            hits +
            ' de ' +
            followed.length +
            ' días con el horario previsto.'
          : 'Aún no hay días completos que sigan la propuesta.'}
      </p>
      <p>
        La última propuesta estimaba {trials[0].expected} llegadas a tiempo de {trials[0].count}{' '}
        días a {fmtC(trials[0].target)} °C.
      </p>
      <p className="muted small">
        Solo evaluamos los días con suficientes lecturas y sin cambios de modo ni de objetivo. El
        confort indica el tiempo a ±0,5 °C del objetivo durante el uso.
      </p>
      {results.map((r) => (
        <p className="small" key={r.entry}>
          <b>{new Date(r.entry * 1000).toLocaleDateString('es-ES')}</b> ·{' '}
          {r.status === 'missing'
            ? 'Faltan datos'
            : r.status === 'changed'
              ? 'Horario distinto'
              : fmtC(r.trial.target + r.error!) +
                ' °C al entrar · ' +
                Math.round(r.comfort! * 100) +
                ' % de confort · ' +
                (r.delay === null
                  ? 'No alcanzó el objetivo'
                  : Math.round(r.delay) + ' min de retraso')}
        </p>
      ))}
    </details>
  )
}
