import { lastReading } from '../lib/offline.ts'
import { es } from '../lib/format.ts'

export function Offline({ retry }: { retry: () => void }) {
  const saved = lastReading()
  return (
    <main>
      <div className="page-head">
        <h3>OpenCaleon</h3>
        <button type="button" className="btn" onClick={retry}>
          Reconectar
        </button>
      </div>
      <div className="banner" role="status">
        Sin conexión con el servidor. Solo puedes consultar la última lectura.
      </div>
      {saved ? (
        <>
          <p>Última lectura · {new Date(saved.updated * 1000).toLocaleString('es-ES')}</p>
          <div className="grid">
            {saved.rooms.map((room) => (
              <div className="card section" key={room.id}>
                <div className="spread">
                  <b>{room.name}</b>
                  <strong>{es(room.temperature)}</strong>
                </div>
                <div className="muted small">
                  {room.tset && 'Objetivo ' + es(room.tset) + ' · '}
                  {es(room.humidity)}
                </div>
              </div>
            ))}
          </div>
        </>
      ) : (
        <p>Este navegador todavía no tiene una lectura guardada.</p>
      )}
    </main>
  )
}
