import { createRoot } from 'react-dom/client'
import { useState, type ComponentProps } from 'react'
import '@fontsource-variable/geist'
import '@fontsource-variable/geist-mono'
import './index.css'
import { ComfortView } from './efficiency/Comfort.tsx'
import { roomTitle } from './lib/rooms.ts'

export function Snapshot({
  state,
  reports,
  label,
}: ComponentProps<typeof ComfortView> & { label?: string }) {
  const [id, select] = useState('')
  const room = state.rooms.find((r) => String(r.id) === id)
  return (
    <>
      <header>
        <div className="bar">
          <h1>
            <img src="/favicon.svg" width="26" alt="" />
            OpenCaleon
          </h1>
          <b className="small">Solo lectura</b>
        </div>
      </header>
      <main>
        <div className="spread" style={{ flexWrap: 'wrap', gap: 12, marginBottom: 20 }}>
          <span>
            {label && label + ' · '}Copia local ·{' '}
            {new Date(state.updated! * 1000).toLocaleString('es-ES', {
              dateStyle: 'medium',
              timeStyle: 'short',
            })}
          </span>
          <select
            aria-label="Habitación"
            className="btn"
            value={id}
            onChange={(e) => select(e.target.value)}
          >
            <option value="">Toda la casa</option>
            {state.rooms.map((r) => (
              <option key={r.id} value={r.id}>
                {roomTitle(r)}
              </option>
            ))}
          </select>
        </div>
        <ComfortView state={state} reports={reports} room={room} />
      </main>
    </>
  )
}
const root = createRoot(document.getElementById('root')!)
fetch('/report.json')
  .then((r) => r.json())
  .then((data) => root.render(<Snapshot {...data} />))
  .catch(() => root.render(<p role="alert">No se pudo abrir la copia local.</p>))
