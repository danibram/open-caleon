import { InfoButton } from '../components/InfoButton.tsx'
import { Circuit, Timeline } from '../efficiency/Circuit.tsx'
import { deviceLabel } from '../lib/metrics.ts'
import { Link } from 'react-router'
import { Banner } from '../components/Banner.tsx'
import { Icon } from '../components/Icon.tsx'
import { useApp, type StatusMetric } from '../context/AppContext.tsx'
import { es } from '../lib/format.ts'
import { isHeating, roomTitle, sensorRoom } from '../lib/rooms.ts'

export function StatusView() {
  const { S, staleData } = useApp()

  if (!S) return null

  const st = S.status || []
  const find = (group: string, label: string) =>
    st.find((m) => m.group.startsWith(group) && m.label === label)
  const onoff = (m: StatusMetric | undefined) => m && m.value === 1
  const rooms = S.rooms.filter((r) => r.type !== 'outdoor')
  const flowSet = find('Bomba circuito', 'Ida nominal')
  const flow = find('Bomba circuito', 'Ida')
  const demand = st.find((m) => m.group === 'Salidas' && /Demanda/.test(m.label))
  const pumpOut = st.find((m) => m.group === 'Salidas' && /Bomba circuito/.test(m.label))
  const probes = st.filter((m) => m.group === 'Entradas' && /^\d+\.\d+$/.test(m.label))
  const outdoor = st.find((m) => m.label === 'Exterior')
  const heatingRooms = rooms.filter(isHeating)
  const anyHeat = heatingRooms.length > 0

  return (
    <>
      <Banner />
      <div className="page-head">
        <div className="info-pair">
          <h3>Instalación</h3>
          <InfoButton title="Instalación">
            El esquema muestra la última lectura de la centralita. La caldera indica si hay una
            petición de calor, la bomba muestra si está en marcha y debajo puedes ver qué
            habitaciones se están calentando.
          </InfoButton>
        </div>
      </div>
      <p className="lead">
        {staleData ? (
          'Sin lectura reciente de la instalación.'
        ) : (
          <>
            {anyHeat
              ? `Calefacción activa en ${new Intl.ListFormat('es').format(heatingRooms.map(roomTitle))}.`
              : rooms.length && rooms.every((r) => r.outputs.length)
                ? 'Ninguna habitación está calentando.'
                : 'Faltan lecturas de las habitaciones.'}{' '}
            {demand?.value == null
              ? 'Sin señal de demanda de caldera.'
              : onoff(demand)
                ? 'La centralita está pidiendo calor a la caldera.'
                : 'No se está pidiendo calor a la caldera.'}
          </>
        )}
      </p>
      <Circuit state={S} demand={demand} pump={pumpOut} stale={staleData} />
      <Timeline state={S} />
      <details className="card section adv">
        <summary>Detalles técnicos</summary>
        <div style={{ marginTop: 10 }}>
          {flowSet ? (
            <div className="kv">
              <span>Temperatura objetivo del agua</span>
              <b>{es(flowSet.text)}</b>
            </div>
          ) : null}
          {probes.map((m) => {
            const sr = sensorRoom(m.label, S)
            return (
              <div className="kv" key={m.label}>
                <span>
                  {sr ? 'Sensor de ' + roomTitle(sr) : 'Sonda ' + deviceLabel(m.label, S)}{' '}
                  <span className="muted">({sr ? deviceLabel(m.label, S) : m.label})</span>
                </span>
                <b>{es(m.text)}</b>
              </div>
            )
          })}
          {flow?.value != null && (
            <div className="kv">
              <span>Temperatura del agua</span>
              <b>{es(flow.text)}</b>
            </div>
          )}
          {outdoor?.value != null && (
            <div className="kv">
              <span>Exterior</span>
              <b>{es(outdoor.text)}</b>
            </div>
          )}
        </div>
      </details>
      <details className="card section adv">
        <summary>Lecturas del equipo</summary>
        <div className="lines small">
          {(S.status_lines || [])
            .flat()
            .filter((l) => !/\bZonas?\b/i.test(l))
            .map((l, i) => (
              <p key={i}>
                {es(
                  l.replace(
                    /^(?:\d+\.[A-Z] )?Bomba circuito(?: \d+\.\d+)?/,
                    'Bomba de calefacción',
                  ),
                ) || '\u00a0'}
              </p>
            ))}
        </div>
        <Link className="link-more" to="/menu/status">
          Abrir en el menú Experto <Icon name="chevron" className="mini" />
        </Link>
      </details>
    </>
  )
}
