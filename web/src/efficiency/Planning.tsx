import { useState } from 'react'
import { UsageForm } from './Usage.tsx'
import { readUsage, usageKey } from './usage.ts'
import { Proposal, Results } from './Proposal.tsx'
import { InfoButton } from '../components/InfoButton.tsx'
import type { Room, Snapshot } from '../api/types.ts'
import { useApp } from '../context/AppContext.tsx'
import { Planner } from './Planner.tsx'
import type { Readings } from '../lib/thermal.ts'
import type { Climate } from './stats.ts'

export function Planning({
  state,
  room,
  hours,
  rows,
  weather,
}: {
  state: Snapshot
  room: Room
  hours: number
  rows: Readings
  weather: Climate
}) {
  const { staleData } = useApp()
  const temps = state.mode_temps?.[room.id] ?? {}
  const readings = rows[room.id] ?? []
  const [open] = useState(() => readUsage(usageKey(state.device, room.id)) !== null)
  return (
    <>
      <div className="card plan-main">
        <div className="info-fold">
          <details open={open}>
            <summary>Proponer un horario según cuándo la uso</summary>
            <UsageForm device={state.device} room={room} temps={temps}>
              {(usage) => (
                <Proposal
                  room={room}
                  device={state.device}
                  usage={usage}
                  temps={temps}
                  rows={readings}
                  weather={weather}
                  stale={staleData}
                />
              )}
            </UsageForm>
          </details>
          <InfoButton title="Planificar el uso">
            Elige las horas de uso y la temperatura. Puedes permitir que empiece a calentar antes de
            entrar. Usamos los últimos 30 días. Las preferencias se guardan en este navegador. Solo
            Guardar en el editor cambia el termostato.
          </InfoButton>
        </div>
      </div>
      <Results device={state.device} room={room.id} rows={readings} />
      <details className="card plan-extra">
        <summary>Calcular un encendido puntual</summary>
        <Planner
          device={state.device}
          room={room}
          hours={hours}
          data={rows}
          weather={weather}
          stale={staleData}
        />
      </details>
    </>
  )
}
