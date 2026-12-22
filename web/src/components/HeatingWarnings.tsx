import { InfoButton } from './InfoButton.tsx'
import { useState } from 'react'
import { useNow } from '../hooks/useNow.ts'
import type { Snapshot } from '../api/types.ts'
import { roomTitle } from '../lib/rooms.ts'
import { belowTarget, type Readings } from '../lib/thermal.ts'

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

export function HeatingAlertSettings() {
  const [limit, setLimit] = useState(threshold)
  const [saveError, setSaveError] = useState(false)
  return (
    <section className="card thermal-alert">
      <div>
        <div className="info-pair">
          <h3>Aviso en Inicio</h3>
          <InfoButton title="Aviso de temperatura">
            La consigna es la temperatura objetivo. Elige cuánto tiempo puede llevar una habitación
            calentando por debajo del mismo objetivo antes de mostrar el aviso en Inicio. Si está
            apagada, no avisa. Esta preferencia solo afecta a este navegador y no configura
            Telegram.
          </InfoButton>
        </div>
        <p className="muted small">
          Avisa si la habitación sigue calentando sin alcanzar la temperatura objetivo.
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
  )
}
