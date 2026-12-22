import { useState, type ReactNode } from 'react'
import { Link } from 'react-router'
import type { Room } from '../api/types.ts'
import { DAYS, MODES } from '../lib/constants.ts'
import { fmtC } from '../lib/format.ts'
import { hhmm } from '../lib/schedule.ts'
import { readUsage, usageKey, type Usage } from './usage.ts'

type Props = {
  device: string
  room: Room
  temps: Record<string, number>
  children: (usage: Usage) => ReactNode
}

const presets = [
  { label: 'Lunes a viernes', days: [0, 1, 2, 3, 4] },
  { label: 'Fin de semana', days: [5, 6] },
  { label: 'Todos los días', days: [0, 1, 2, 3, 4, 5, 6] },
]
const slots = Array.from({ length: 48 }, (_, index) => index)
export function UsageForm({ device, room, temps, children }: Props) {
  const storage = usageKey(device, room.id)
  const modes = MODES.filter(([m]) => m !== 'off' && Number.isFinite(temps[m]))
  if (!modes.length)
    return (
      <p>
        Para elegir una temperatura,{' '}
        <Link className="link-more" to={'/room/' + room.id}>
          lee los modos de la habitación
        </Link>
        .
      </p>
    )
  return (
    <UsageFields key={storage} storage={storage} modes={modes} temps={temps}>
      {children}
    </UsageFields>
  )
}

function UsageFields({
  storage,
  modes,
  temps,
  children,
}: Pick<Props, 'temps' | 'children'> & {
  storage: string
  modes: (typeof MODES)[number][]
}) {
  const initial: Usage = {
    days: presets[0].days,
    enter: 18,
    leave: 34,
    mode: modes[0][0],
    advance: 0,
  }
  const [saved, setSaved] = useState(() => readUsage(storage))
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(saved ?? initial)
  const [custom, setCustom] = useState(
    () => !presets.some((p) => p.days.join() === draft.days.join()),
  )
  const [error, setError] = useState('')
  const { days, enter, leave, mode, advance } = draft
  const available = modes.some(([m]) => m === mode)
  const valid = days.length > 0 && enter !== leave && available
  const active = saved === draft && valid && !editing
  const earliest = enter - advance
  const times = slots.map((i) => (
    <option key={i} value={i}>
      {hhmm(i)}
    </option>
  ))

  function save(next: Usage | null) {
    try {
      if (next) localStorage.setItem(storage, JSON.stringify(next))
      else localStorage.removeItem(storage)
      setError('')
    } catch {
      setError(
        next
          ? 'La propuesta solo estará disponible hasta que cierres esta página.'
          : 'El navegador no ha podido borrar las preferencias.',
      )
    }
    setEditing(false)
    setSaved(next)
    if (!next) {
      setDraft(initial)
      setCustom(false)
    }
  }

  if (active) {
    const summary =
      presets.find((p) => p.days.join() === days.join())?.label ??
      days.map((d) => DAYS[d].slice(0, 3)).join(', ')
    return (
      <>
        <div className="usage-summary">
          <div>
            <b>
              {summary} · {hhmm(enter)} – {hhmm(leave)}
              {leave < enter ? ' del día siguiente' : ''}
            </b>
            <div className="muted small">
              {fmtC(temps[mode])} °C · Inicio permitido desde las {hhmm((earliest + 48) % 48)}
              {earliest < 0 ? ' del día anterior' : ''}
            </div>
          </div>
          <button type="button" className="btn" onClick={() => setEditing(true)}>
            Editar uso
          </button>
        </div>
        {error && <p role="alert">{error}</p>}
        <div className="usage-result">{children(draft)}</div>
      </>
    )
  }
  return (
    <>
      <form
        className="usage-form"
        onSubmit={(e) => {
          e.preventDefault()
          if (valid) save(draft)
        }}
      >
        <div className="eff-fields">
          <label>
            Días de uso
            <select
              value={custom ? 'custom' : days.join()}
              onChange={(e) => {
                const value = e.target.value
                setCustom(value === 'custom')
                if (value !== 'custom') setDraft({ ...draft, days: value.split(',').map(Number) })
              }}
            >
              {presets.map((p) => (
                <option key={p.label} value={p.days.join()}>
                  {p.label}
                </option>
              ))}
              <option value="custom">Elegir días</option>
            </select>
          </label>
          <label>
            Entrada
            <select value={enter} onChange={(e) => setDraft({ ...draft, enter: +e.target.value })}>
              {times}
            </select>
          </label>
          <label>
            Salida
            <select value={leave} onChange={(e) => setDraft({ ...draft, leave: +e.target.value })}>
              {times}
            </select>
          </label>
          <label>
            Temperatura
            <select
              value={available ? mode : ''}
              onChange={(e) => setDraft({ ...draft, mode: e.target.value })}
            >
              {!available && (
                <option value="" disabled>
                  Elige una temperatura
                </option>
              )}
              {modes.map(([m, label]) => (
                <option key={m} value={m}>
                  {fmtC(temps[m])} °C · {label}
                </option>
              ))}
            </select>
          </label>
          <label>
            Adelantar el inicio
            <select
              value={advance}
              onChange={(e) => setDraft({ ...draft, advance: +e.target.value })}
            >
              <option value={0}>No adelantar</option>
              {slots.slice(1, 9).map((i) => (
                <option key={i} value={i}>
                  Hasta {i === 1 ? '30 min' : (i / 2).toLocaleString('es-ES') + ' h'}
                </option>
              ))}
            </select>
          </label>
        </div>
        {custom && (
          <div className="usage-days" role="group" aria-label="Elige días de uso">
            {DAYS.map((day, i) => {
              const on = days.includes(i)
              return (
                <button
                  type="button"
                  className={on ? 'btn primary' : 'btn'}
                  aria-label={day}
                  aria-pressed={on}
                  key={day}
                  onClick={() =>
                    setDraft({
                      ...draft,
                      days: on ? days.filter((d) => d !== i) : [...days, i].sort(),
                    })
                  }
                >
                  {day.slice(0, 2)}
                </button>
              )
            })}
          </div>
        )}
        <p className="muted small">
          {!days.length ? (
            'Elige al menos un día.'
          ) : enter === leave ? (
            'Elige horas de entrada y salida distintas.'
          ) : (
            <>
              La propuesta puede empezar a partir de las {hhmm((earliest + 48) % 48)}
              {earliest < 0 ? ' del día anterior' : ''}.
              {leave < enter ? ' La salida es al día siguiente.' : ''}
            </>
          )}
        </p>
        <div className="usage-actions">
          <button className="btn primary" type="submit" disabled={!valid}>
            Ver propuesta
          </button>
          {saved && modes.some(([m]) => m === saved.mode) && (
            <button
              className="btn"
              type="button"
              onClick={() => {
                setDraft(saved)
                setCustom(!presets.some((p) => p.days.join() === saved.days.join()))
                setEditing(false)
              }}
            >
              Cancelar
            </button>
          )}
          {saved && (
            <button className="btn" type="button" onClick={() => save(null)}>
              Borrar preferencias
            </button>
          )}
        </div>
        {error && <p role="alert">{error}</p>}
      </form>
    </>
  )
}
