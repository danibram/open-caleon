import { useState } from 'react'
import type { Room, Snapshot } from '../api/types.ts'
import { InfoButton } from '../components/InfoButton.tsx'
import { DAYS, MODE_LABEL } from '../lib/constants.ts'
import { roomTitle } from '../lib/rooms.ts'
import { clock, degrees, isTrial, NEEDED_DAYS, periodTitle, unanalysed } from './advice.ts'
import type { comfortReports, ComfortReport } from './comfort.ts'
import { recommend, type ThermalAdvice } from './recommend.ts'
import { compareTrim } from './trim.ts'
import './comfort.css'

const minutes = (s: number | null) =>
  s === null ? 'Sin datos' : s > 0 && s < 30 ? '< 1 min' : Math.round(s / 60) + ' min'
const weekdays = (days: number[]) =>
  days.length === 7
    ? 'Todos los días'
    : days.join() === '0,1,2,3,4'
      ? 'Lunes a viernes'
      : days.map((d) => DAYS[d].slice(0, 3)).join(', ')

function Scenario({ report, initial }: { report: ComfortReport; initial: [number, number] }) {
  const { length, start, target, coast, observations } = report
  const [[a, b], set] = useState(initial)
  const removed = a === b
  const result = compareTrim(report, a, b)
  const options = Array.from({ length: length + 1 }, (_, i) => (
    <option key={i} value={i}>
      {clock(start + i)}
    </option>
  ))
  const { atRisk, delayed, unknown, atCut, days } = result
  const comparable = delayed - unknown
  const mid = Math.floor(coast.length / 2)
  const median = (coast[mid] + coast[Math.floor((coast.length - 1) / 2)]) / 2
  const activeDays = days.filter((day) => day.slots.some((s) => s.active))
  const observed = compareTrim(report, 0, 0)
  const above = observations.reduce((n, d) => n + d.above, 0)
  const below = observations.reduce((n, d) => n + d.below, 0)
  const percent = (s: number) => {
    const value = (s / (length * 1800 * days.length)) * 100
    return value > 0 && value < 1 ? 'menos del 1 %' : Math.round(value) + ' %'
  }
  return (
    <div className="trim">
      <p>
        En {days.length} días completos hubo <b>{minutes(observed.active)}</b> de calefacción en
        esta habitación. La mínima fue de {degrees(Math.min(...observations.map((d) => d.minimum)))}
        . Tiempo por debajo de {degrees(target - 0.5)} · {percent(below)}. Tiempo por encima de{' '}
        {degrees(target + 0.5)} · {percent(above)}.
      </p>
      <div className="trim-control">
        {removed ? (
          <b>Sin esta franja de Confort</b>
        ) : (
          <>
            <label>
              Inicio
              <select value={a} onChange={(e) => set([+e.target.value, b])}>
                {options.slice(0, b)}
              </select>
            </label>
            <label>
              Fin
              <select value={b} onChange={(e) => set([a, +e.target.value])}>
                {options.slice(a + 1)}
              </select>
            </label>
            <button type="button" className="btn" onClick={() => set([length, length])}>
              Quitar franja
            </button>
          </>
        )}
        <button type="button" className="btn" onClick={() => set([0, length])}>
          Horario actual
        </button>
      </div>
      <div className="trim-stats" aria-live="polite">
        <div>
          <b>
            {result.affected} de {days.length}
          </b>
          Días afectados
        </div>
        <div>
          <b>{minutes(result.active)}</b>Actividad fuera del nuevo horario
        </div>
        <div>
          <b>{minutes(result.exclusive)}</b>Demanda exclusiva{' '}
          <InfoButton title="demanda exclusiva">
            Dentro del tiempo recortado, cuenta los minutos en que la casa pedía calor y solo esta
            habitación tenía calefacción activa. Si falta el relé de demanda o la actividad de otra
            habitación, el dato queda sin calcular.
          </InfoButton>
        </div>
      </div>
      <p className="trim-note">
        Son minutos acumulados que podrían desplazarse a otra hora. Para medir el ahorro neto hace
        falta un contador.
      </p>
      <div role="status">
        {comparable > 0 && (
          <p>
            Si continuara el enfriamiento de la hora previa, la temperatura bajaría de{' '}
            {degrees(target - 0.5)} en{' '}
            <b>
              {atRisk} de {comparable} días
            </b>{' '}
            con encendido retrasado o eliminado. La proyección termina al empezar la nueva franja o
            al acabar la original. Cuanto más se alarga, menos fiable es.
          </p>
        )}
        {unknown > 0 && (
          <p>
            Faltan lecturas de una hora sin calefacción para estimar el enfriamiento en {unknown} de{' '}
            {delayed} días.
          </p>
        )}
        {atCut != null && (
          <p>
            En los días con actividad recortada al final, la menor temperatura medida a las{' '}
            {clock(start + b)} fue de <b>{degrees(atCut)}</b>. Es una lectura del horario actual.
          </p>
        )}
        {result.affected === 0 && <p>Este horario incluye toda la actividad observada.</p>}
      </div>
      {coast.length > 0 && (
        <p>
          En {coast.length} ciclos de esta habitación, la variación mediana durante los 30 minutos
          tras dejar de calentar fue de {median > 0 ? '+' : ''}
          {degrees(median)}. Contamos ciclos con al menos 45 minutos de calentamiento.
        </p>
      )}
      {activeDays.length > 0 && (
        <>
          <div className="trim-key">
            <span>Dentro del horario</span>
            <span>Fuera del horario</span>
          </div>
          <div className="trim-row">
            <span>Día</span>
            <div className="spread">
              <span>{clock(start)}</span>
              <span>{clock(start + length)}</span>
            </div>
            <span>Fuera</span>
          </div>
          {activeDays.map((d) => (
            <div className="trim-row" key={d.date}>
              <span>
                {new Date(d.date * 1000).toLocaleDateString('es-ES', {
                  day: '2-digit',
                  month: '2-digit',
                })}
              </span>
              <div className="trim-track" aria-hidden="true">
                {d.slots.map((slot, i) => (
                  <span key={i}>
                    <i
                      className={i < a || i >= b ? 'excluded' : ''}
                      style={{ height: slot.active / 18 + '%' }}
                    />
                  </span>
                ))}
              </div>
              <span>{minutes(d.outside)}</span>
            </div>
          ))}
          <p className="muted small">
            Solo días con calefacción. La altura de cada barra indica cuántos minutos estuvo activa
            en esa media hora.
          </p>
        </>
      )}
    </div>
  )
}

function Evidence({
  report,
  advice,
  lower,
}: {
  report: ComfortReport
  advice: ThermalAdvice
  lower: boolean
}) {
  const { target, observations: days, length } = report
  const { climate, action, mean, final, hotDays, ambientDays } = advice
  const total = days.length * length * 1800
  const below = days.reduce((n, d) => n + d.below, 0)
  const above = days.reduce((n, d) => n + d.above, 0)
  const share = (n: number) => Math.round((n * 100) / total) + ' %'
  const early = action === 'shift' || action === 'advance'
  return (
    <details className="thermal-evidence">
      <summary>Ver por qué</summary>
      <div className="thermal-detail">
        <div className="thermal-stats">
          <div>
            Mínima<b>{degrees(Math.min(...days.map((d) => d.minimum)))}</b>
          </div>
          <div>
            Media<b>{degrees(mean!)}</b>
          </div>
          <div>
            Media al final<b>{degrees(final!)}</b>
          </div>
        </div>
        <div className="thermal-band" aria-hidden="true">
          <i style={{ width: (below * 100) / total + '%' }} />
          <i style={{ width: (above * 100) / total + '%' }} />
        </div>
        <div className="thermal-labels">
          <span>{share(below)} por debajo</span>
          <b>{share(total - above - below)} en rango</b>
          <span>{share(above)} por encima</span>
        </div>
        <p>
          El rango de referencia va de {degrees(target - 0.5)} a {degrees(target + 0.5)}. La primera
          lectura quedó por debajo en {advice.late} de {days.length} días.
        </p>
        {early && (
          <p>
            Cuando faltó calor al inicio, comprobamos si la media hora anterior estuvo sin
            calefacción y cuánto tardó en subir la temperatura.{' '}
            {action === 'shift'
              ? 'La última media hora no pidió calor ningún día.'
              : 'Adelantar el inicio puede aumentar el tiempo de calefacción y el calor al final.'}
          </p>
        )}
        {hotDays > 0 && (
          <p>
            En {hotDays} de {days.length} días se superaron los {degrees(target + 0.5)} durante al
            menos 30 min mientras calentaba o en la hora siguiente.
          </p>
        )}
        {ambientDays > 0 && (
          <p>
            En {ambientDays} días hubo también exceso de temperatura durante media hora o más sin
            pedir calor en esta franja. Bajar el objetivo puede tener poco efecto esos días.
          </p>
        )}
        {climate && (
          <>
            <b>Según la temperatura exterior</b>
            <div className="thermal-weather">
              {[climate.cold, climate.mild].map((g, i) => (
                <div key={i}>
                  <strong>{i ? 'Días más suaves' : 'Días más fríos'}</strong>
                  <span>{degrees(g.outdoor)} fuera</span>
                  <span>
                    {g.late} de {g.count} inicios en frío
                  </span>
                  <span>{degrees(g.final)} al final</span>
                </div>
              ))}
            </div>
            <p className="muted small">
              Medias de los dos grupos de días. Para agruparlos usamos las tres últimas
              observaciones horarias exteriores hasta el inicio.
            </p>
          </>
        )}
        {(early || lower || action === 'delay' || action === 'finish') && (
          <p className="trim-note">
            <b>Cómo comprobarlo.</b> Prueba un solo cambio durante 7 días con tiempo similar.{' '}
            {early
              ? 'Comprueba si llega antes a ' +
                degrees(target - 0.5) +
                ' sin pasar más tiempo por encima de ' +
                degrees(target + 0.5) +
                '.'
              : lower
                ? 'Busca menos tiempo por encima de ' +
                  degrees(target + 0.5) +
                  ' en todas las franjas.'
                : 'Compara los minutos de calefacción de todo el día, incluida la siguiente franja.'}{' '}
            Si aumenta el tiempo por debajo de {degrees(target - 0.5)}, vuelve al ajuste anterior.
          </p>
        )}
      </div>
    </details>
  )
}

function Missing({
  days,
  target,
  retargeted,
}: {
  days: number
  target: number
  retargeted: number
}) {
  return (
    <p>
      Hay {days} de los {NEEDED_DAYS} días completos con Confort a {degrees(target)} que hacen falta
      para sugerir una prueba.
      {retargeted > 0 &&
        ` ${retargeted === 1 ? 'Otro día tenía' : `Otros ${retargeted} días tenían`} un objetivo distinto y no ${retargeted === 1 ? 'cuenta' : 'cuentan'}.`}
    </p>
  )
}

function Period({
  report,
  temps,
  advice,
  lower,
}: {
  report: ComfortReport
  temps: Record<string, number>
  advice: ThermalAdvice
  lower: boolean
}) {
  const { start, length, observations: days, target } = report
  const { action: choice, late, wait, final } = advice
  const cold = days.filter((d) => d.below > 0).length
  const initial: [number, number] =
    choice === 'finish' ? [0, length - 1] : choice === 'delay' ? [1, length] : [0, length]
  const trial = compareTrim(report, ...initial)
  const mode = (m: string) =>
    MODE_LABEL[m] + (m !== 'off' && Number.isFinite(temps[m]) ? ' a ' + degrees(temps[m]) : '')
  return (
    <section className="comfort-period">
      <div className="spread">
        <b>
          {clock(start)} a {clock(start + length)}
        </b>
        <span className="muted small">
          {weekdays(report.days)} · {days.length}{' '}
          {days.length === 1 ? 'día analizado' : 'días analizados'}
        </span>
      </div>
      {!lower && <h4 data-trial={isTrial(choice)}>{periodTitle(report, choice)}</h4>}
      {choice === 'insufficient' && (
        <Missing days={days.length} target={target} retargeted={report.retargeted} />
      )}
      {(choice === 'shift' || choice === 'advance') && (
        <p>
          Si necesitas {degrees(target - 0.5)} a las {clock(start)}, prueba a adelantar Confort
          media hora. En{' '}
          <b>
            {late} de {days.length} días
          </b>{' '}
          la habitación estaba más fría a esa hora. La mediana de la espera fue de {minutes(wait)}.{' '}
          {choice === 'shift'
            ? 'Adelantar la franja mantiene su duración.'
            : 'Vigila el exceso de calor. La temperatura final fue de ' +
              degrees(final!) +
              ' de media.'}
        </p>
      )}
      {choice === 'cold' && (
        <p>
          La temperatura bajó de {degrees(target - 0.5)} en {cold} de {days.length} días. Faltan
          indicios para recomendar un adelanto.
        </p>
      )}
      {choice === 'idle' && (
        <p>En los días analizados la habitación no pidió calor a estas horas.</p>
      )}
      {choice === 'keep' && (
        <p>
          {lower
            ? 'La mínima fue de ' +
              degrees(Math.min(...days.map((d) => d.minimum))) +
              '. La media al final fue de ' +
              degrees(final!) +
              '.'
            : 'Los datos de temperatura y demanda no justifican recortar media hora ni bajar el objetivo.'}
        </p>
      )}
      {choice === 'finish' && (
        <p>
          A esa hora había al menos <b>{degrees(trial.atCut!)}</b> en los {trial.affected} días
          afectados. Solo esta habitación pidió calor durante {minutes(trial.exclusive)} en total
          dentro del recorte.
        </p>
      )}
      {choice === 'delay' && (
        <p>
          Si sigue enfriándose al ritmo previo, empezaría con al menos{' '}
          <b>{degrees(trial.remaining!)}</b>. Solo esta habitación pidió calor durante{' '}
          {minutes(trial.exclusive)} en total dentro del recorte.
        </p>
      )}
      {days.length > 0 && (
        <div className="thermal-links">
          <Evidence report={report} advice={advice} lower={lower} />
          <details>
            <summary>Comparar horarios</summary>
            <p className="muted small">
              Prueba recortes dentro del horario actual. Antes de Confort se usa{' '}
              {mode(report.before)}. Después se usa {mode(report.after)}. Esta comparación no cambia
              el termostato.
            </p>
            <Scenario report={report} initial={initial} />
          </details>
        </div>
      )}
    </section>
  )
}

type Props = {
  state: Pick<Snapshot, 'rooms' | 'mode_temps' | 'updated'>
  reports: ReturnType<typeof comfortReports>
  room?: Room
}
export function ComfortView({ state, reports, room }: Props) {
  const rooms = room ? [room] : state.rooms.filter((r) => r.type !== 'outdoor')
  const estimated = rooms.some((r) =>
    reports[r.id]?.some((b) => b.observations.some((d) => d.estimated)),
  )
  const heading = (
    <div className="info-pair">
      <h3>{room ? 'Qué probar' : 'Qué probar en cada habitación'}</h3>
      <InfoButton title="análisis de Confort">
        <p>
          Comparamos los últimos 30 días con el programa actual en la hora local del navegador. Se
          excluyen cambios de modo o de objetivo, huecos de más de cinco minutos y franjas
          incompletas.
        </p>
        <p>
          Usamos un margen de medio grado. Con al menos cinco días completos, probamos recortes de
          30 minutos con demanda exclusiva y al menos dos días afectados. Si algún día ya hizo frío,
          evitamos recortar.
        </p>
        <p>
          Para terminar antes exigimos 45 minutos seguidos de calor antes del corte, haber llegado
          al objetivo y cinco ciclos sin caídas mayores de 0,2 °C a la media hora. Para empezar
          después, proyectamos el enfriamiento previo y dejamos 0,2 °C sobre el límite inferior. Son
          hipótesis para probar.
        </p>
        <p>
          Para adelantar el inicio buscamos al menos tres días con frío al entrar, una media hora
          previa sin actividad y 15 min o más hasta alcanzar el mínimo. Al mover la franja completa,
          adelantamos el final solo si la última media hora nunca pidió calor y la habitación seguía
          a temperatura.
        </p>
        <p>
          La temperatura de Confort se comparte entre franjas. Solo sugerimos bajar medio grado si
          todas dejan al menos 0,3 °C de margen sobre el mínimo y el exceso se repite al calentar o
          en la hora siguiente.
        </p>
        <p>
          Para recuperar actividad antigua pedimos al menos 60 lecturas coincidentes, con
          calefacción activa e inactiva, sin discrepancias. Suponemos que las salidas siguen
          asignadas a las mismas habitaciones y que estaba activo el modo calefacción.
        </p>
      </InfoButton>
    </div>
  )
  return (
    <div className="comfort">
      {!room && heading}
      <div className="comfort-grid">
        {rooms.map((r) => {
          const blocks = reports[r.id] ?? []
          const temps = state.mode_temps?.[r.id] ?? {}
          const { periods, lowerTo, heated, hot } = recommend(blocks, temps)
          const trying = lowerTo !== null || periods.some((p) => isTrial(p.action))
          const blank = blocks.length > 1 && blocks.every((b) => !b.observations.length)
          return (
            <article className="card" key={r.id}>
              <div className="spread">
                {room ? heading : <h3>{roomTitle(r)}</h3>}
                {blocks.length > 0 && (
                  <span className="thermal-target">
                    Confort a {degrees(temps.turbo)} · Últimos 30 días
                  </span>
                )}
              </div>
              {!blocks.length && <p>{unanalysed(r, temps)}</p>}
              {trying && (
                <p>
                  Prueba un cambio cada vez. Los minutos de demanda pueden desplazarse a otra hora.
                </p>
              )}
              {blank && (
                <section className="comfort-period">
                  <b>
                    {blocks
                      .map((b) => clock(b.start) + ' a ' + clock(b.start + b.length))
                      .join(' · ')}
                  </b>
                  <h4>Faltan días completos</h4>
                  <Missing
                    days={0}
                    target={temps.turbo}
                    retargeted={Math.max(...blocks.map((b) => b.retargeted))}
                  />
                </section>
              )}
              {lowerTo !== null && (
                <div className="thermal-change">
                  <h4>Probar Confort a {degrees(lowerTo)}</h4>
                  <p>
                    En {hot} de {heated} franjas con calefacción se superaron los{' '}
                    {degrees(temps.turbo + 0.5)} durante al menos media hora al calentar o en la
                    hora siguiente.
                  </p>
                  <p>
                    El cambio afecta a todas las franjas. Mantén el horario y vuelve a{' '}
                    {degrees(temps.turbo)} si baja de {degrees(temps.turbo - 0.5)}.
                  </p>
                </div>
              )}
              {!blank &&
                blocks.map((b, i) => (
                  <Period
                    key={[b.start, b.length, b.days, b.target, b.before, b.after].join('/')}
                    advice={periods[i]}
                    lower={lowerTo !== null}
                    report={b}
                    temps={temps}
                  />
                ))}
            </article>
          )
        })}
      </div>
      {!rooms.length && <p>No hay habitaciones interiores.</p>}
      {estimated && (
        <p className="muted small">
          Parte de la actividad se ha estimado con las salidas actuales de cada habitación. Las
          temperaturas son mediciones directas.
        </p>
      )}
    </div>
  )
}
