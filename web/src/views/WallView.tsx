import { Link } from 'react-router'
import { useState, useEffect } from 'react'
import { useApp } from '../context/AppContext.tsx'
import { useNow } from '../hooks/useNow.ts'
import { RoomControls } from '../components/RoomControls.tsx'
import { Icon } from '../components/Icon.tsx'
import { isHeating, roomTitle } from '../lib/rooms.ts'
import { es } from '../lib/format.ts'

export default function WallView() {
  const { S, staleData, toast, roomBusy } = useApp()
  const date = new Date(useNow())
  const [full, setFull] = useState(!!document.fullscreenElement)
  useEffect(() => {
    const change = () => setFull(!!document.fullscreenElement)
    document.addEventListener('fullscreenchange', change)
    return () => {
      document.removeEventListener('fullscreenchange', change)
      if (document.fullscreenElement) void document.exitFullscreen().catch(() => {})
    }
  }, [])
  if (!S) return null
  return (
    <div className="wall">
      <div className="spread wall-head">
        <strong>{date.toLocaleTimeString('es-ES', { hour: '2-digit', minute: '2-digit' })}</strong>
        <span>
          {date.toLocaleDateString('es-ES', { weekday: 'long', day: 'numeric', month: 'long' })}
        </span>
        {document.fullscreenEnabled && (
          <button
            type="button"
            className="btn"
            onClick={() =>
              void (
                document.fullscreenElement
                  ? document.exitFullscreen()
                  : document.documentElement.requestFullscreen()
              ).catch(() => toast('Pantalla completa no disponible'))
            }
          >
            {full ? 'Reducir' : 'Pantalla completa'}
          </button>
        )}
        <Link to="/" className="btn">
          Salir
        </Link>
      </div>
      <p role="status">
        {staleData
          ? 'Lectura antigua · Controles bloqueados'
          : S.read_only
            ? 'Solo lectura'
            : 'Actualizado'}{' '}
        · {S.updated ? new Date(S.updated * 1000).toLocaleTimeString('es-ES') : 'Sin datos'}
      </p>
      <div className="wall-grid">
        {S.rooms
          .filter((r) => r.type !== 'outdoor')
          .map((r) => (
            <section className="card" key={r.id}>
              <div className="spread">
                <h3>{roomTitle(r)}</h3>
                <span>{es(r.humidity)}</span>
              </div>
              <div className="wall-temp">
                {es(r.temperature)}
                {!staleData && isHeating(r) && (
                  <Icon name={r.season === 'cooling' ? 'drop' : 'flame'} />
                )}
              </div>
              <fieldset
                disabled={staleData || S.read_only || roomBusy.has(r.id)}
                aria-label={roomTitle(r)}
              >
                <RoomControls room={r} S={S} />
              </fieldset>
            </section>
          ))}
      </div>
    </div>
  )
}
