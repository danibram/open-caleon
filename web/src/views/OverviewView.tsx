import { InfoButton } from '../components/InfoButton.tsx'
import { duration, homeHeating, type Readings } from '../lib/thermal.ts'
import { HeatingWarnings } from '../components/HeatingWarnings.tsx'
import { useMemo, useRef } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link } from 'react-router'
import { RoomStrips } from '../charts/RoomStrips.tsx'
import { readings, historySpan } from '../charts/chartData.ts'
import { Banner } from '../components/Banner.tsx'
import { Icon } from '../components/Icon.tsx'
import { RoomCard } from '../components/RoomCard.tsx'
import { RoomControls } from '../components/RoomControls.tsx'
import { useApp, type Snapshot } from '../context/AppContext.tsx'
import { SYSTEM } from '../lib/constants.ts'
import { fmtC, num } from '../lib/format.ts'
import { insights } from '../lib/insights.ts'
import { excess, isHeating, modeOf, roomById, roomTitle } from '../lib/rooms.ts'

function HomeSummary({ hist }: { hist: Readings | null }) {
  const { S } = useApp()
  if (!S) return null

  const rooms = S.rooms.filter((r) => r.type !== 'outdoor')
  const temps = rooms.map((r) => num(r.temperature)).filter((v): v is number => v !== null)
  const avg = temps.length ? temps.reduce((a, b) => a + b, 0) / temps.length : null
  const heating = rooms.filter(isHeating)
  const off = rooms.filter((r) => modeOf(r) === 'off')
  const outdoor = (S.status || []).find((m) => m.label === 'Exterior')
  const stats = hist && homeHeating(hist)
  const ins = insights(hist, S)
  const fmtClock = (ts: number) =>
    new Date(ts * 1000).toLocaleTimeString('es-ES', {
      hour: '2-digit',
      minute: '2-digit',
    })

  let line: string
  if (heating.length) {
    line = `Calentando ${heating.map((r) => roomTitle(r)).join(' y ')}`
  } else if (off.length === rooms.length) {
    line = ins.offSince
      ? `Toda la casa en modo apagado desde las ${fmtClock(ins.offSince)}`
      : 'Toda la casa en modo apagado'
  } else {
    const waiting = rooms.filter((r) => {
      const t = num(r.temperature)
      const sp = num(r.tset)
      return modeOf(r) !== 'off' && t !== null && sp !== null && t < sp
    })
    const over = rooms.filter((r) => excess(r) !== null)
    line = waiting.length
      ? `Nada calienta ahora · ${waiting.map((r) => roomTitle(r)).join(' y ')} por debajo de su objetivo`
      : over.length > 2
        ? `Nada calienta ahora · ${over.length} habitaciones por encima de su objetivo`
        : over.length
          ? `Nada calienta ahora · ${over.map((r) => roomTitle(r)).join(' y ')} por encima de su objetivo`
          : 'Todas las habitaciones a temperatura'
  }

  const trend =
    ins.trend === undefined
      ? ''
      : Math.abs(ins.trend) < 0.05
        ? ' · estable'
        : ` · ${ins.trend > 0 ? 'sube' : 'baja'}\u00a0${fmtC(Math.abs(ins.trend))}\u00a0°C/h`

  return (
    <section className="hero">
      <div className="hero-main">
        <div className="hero-kicker">
          {heating.length ? <Icon name="flame" className="hero-ic heat" /> : null}
          {line}
        </div>
        <div className="hero-temp">
          {fmtC(avg)}
          <small>°</small>
        </div>
        <div className="hero-sub">
          media de la casa
          {temps.length > 1
            ? ` · de ${fmtC(Math.min(...temps))} a ${fmtC(Math.max(...temps))} °C`
            : ''}
          {trend}
        </div>
      </div>
      {outdoor?.value != null || stats?.measured ? (
        <div className="hero-facts">
          {stats?.measured ? (
            <div>
              <span>{duration(stats.active)}</span>
              de calefacción · {duration(stats.measured)} con datos en 6 h{' '}
              <InfoButton title="Tiempo de calefacción">
                Suma los minutos de las últimas seis horas en los que alguna habitación estaba calentando. Si varias calientan al mismo tiempo, esos minutos
                cuentan una sola vez.
              </InfoButton>
            </div>
          ) : null}
          {outdoor && outdoor.value != null ? (
            <div>
              <span>{fmtC(outdoor.value)}°</span>
              fuera
            </div>
          ) : null}
        </div>
      ) : null}
    </section>
  )
}

function TodayChart({ state, hours }: { state: Snapshot; hours: number }) {
  const tip = useRef<HTMLDivElement>(null)
  const rows = useRef<HTMLDivElement>(null)
  const end = state.updated ?? 0
  const timeRange = useMemo<[number, number]>(() => [end - hours * 3600, end], [end, hours])
  return (
    <>
      <div className="chart-tip" ref={tip} hidden>
        <div ref={rows} />
      </div>
      <RoomStrips
        id="ovChart"
        hours={hours}
        state={state}
        timeRange={timeRange}
        sync="home"
        tip={tip}
        rows={rows}
        axis
      />
    </>
  )
}

function AllRoomsCard({ mobileOnly = false }: { mobileOnly?: boolean }) {
  const { S } = useApp()
  const sys = S ? roomById(S, SYSTEM) : undefined
  if (!sys || !S) return null

  const cls = mobileOnly ? 'card section all-rooms mobile-only' : 'card all-rooms'

  const title = (
    <div className="row">
      <span className="ic-circle">
        <Icon name="home" />
      </span>
      <div>
        <div className="room-title">Toda la casa</div>
        <div className="muted small">
          Pone todas las habitaciones en ese modo hasta su siguiente cambio de horario
        </div>
      </div>
    </div>
  )

  return (
    <div className={cls} data-room={SYSTEM}>
      {mobileOnly ? <div className="spread">{title}</div> : title}
      <div style={{ marginTop: 12 }}>
        <RoomControls room={sys} S={S} compact="modes" />
      </div>
    </div>
  )
}

export function OverviewView() {
  const { S } = useApp()
  // the last good history stays on screen while a refetch fails
  const { data: hist = null } = useQuery({
    ...readings(6),
    retry: false,
  })

  if (!S) return null
  if (!S.updated && !S.rooms.length) {
    return (
      <>
        <Banner />
        <div className="empty">
          <span className="spin" /> Esperando la primera lectura del termostato…
        </div>
      </>
    )
  }

  const chartHours = Math.min(24, Math.max(3, (historySpan(S) / 3600) * 1.15))

  return (
    <>
      <Banner />
      <HeatingWarnings state={S} data={hist} />
      <div className="home-top">
        <HomeSummary hist={hist} />
        <AllRoomsCard />
      </div>
      <div className="spread section-head">
        <h2>Habitaciones</h2>
        <div className="info-pair">
          <Link to="/wall" className="link-more">
            Vista de pared <Icon name="layout" className="mini" />
          </Link>
          <InfoButton title="Vista de pared">
            Abre una vista para tablet con la hora, las temperaturas y los controles de cada
            habitación. Si el equipo permite cambios, los botones actúan sobre el termostato. Pulsa
            Salir para volver a Inicio.
          </InfoButton>
        </div>
      </div>
      <div className="grid stagger">
        {S.rooms.map((r, i) => (
          <RoomCard key={r.id} room={r} S={S} index={i} />
        ))}
      </div>
      <AllRoomsCard mobileOnly />
      <div className="card section chart-card stacked">
        <div className="chart-head">
          <div className="info-pair">
            <b>Temperatura de hoy</b>
            <InfoButton title="Temperatura de hoy">
              Cada habitación tiene su franja y todas usan la misma escala. El fondo de color llega
              hasta el objetivo de ese momento y las columnas sombreadas indican cuándo calentaba.
            </InfoButton>
          </div>
          <Link className="link-more" to="/charts">
            Todas las gráficas <Icon name="chevron" className="mini" />
          </Link>
        </div>
        <TodayChart hours={chartHours} state={S} />
      </div>
    </>
  )
}
