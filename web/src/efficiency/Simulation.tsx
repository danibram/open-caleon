import { DAYS, MODE_LABEL } from '../lib/constants.ts'
import { hhmm, segments } from '../lib/schedule.ts'
import { duration } from '../lib/thermal.ts'
import { fmtC } from '../lib/format.ts'

export function Simulation({
  preview = false,
  original,
  draft,
  temps,
}: {
  preview?: boolean
  original: string[][]
  draft: string[][]
  temps: Record<string, number>
}) {
  const before = original.flat(),
    after = draft.flat()
  const changes = after.filter((m, i) => m !== before[i]).length
  const time = (m: string, slots: string[]) => duration(slots.filter((x) => x === m).length * 1800)
  return (
    <details className="card simulation" open={preview || undefined}>
      <summary>Cambios en la semana · {duration(changes * 1800)} con cambios</summary>
      <p className="muted small">
        Compara las consignas programadas. El tiempo en un modo no equivale a horas de consumo.{' '}
        {preview ? '' : 'Solo Guardar envía cambios.'}
      </p>
      <table>
        <thead>
          <tr>
            <th>Modo</th>
            <th>Vigente</th>
            <th>Borrador</th>
          </tr>
        </thead>
        <tbody>
          {Array.from(new Set([...before, ...after])).map((mode) => (
            <tr key={mode}>
              <th>
                {MODE_LABEL[mode] ?? mode}
                {temps[mode] != null ? ' · ' + fmtC(temps[mode]) + ' °C' : ''}
              </th>
              <td>{time(mode, before)}</td>
              <td>{time(mode, after)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {draft.map((day, d) => {
        const previous = original[d]
        if (day.every((m, i) => m === previous[i])) return null
        return (
          <div key={d} className="sim-day">
            <strong>{DAYS[d]}</strong>
            {[previous, day].map((slots, j) => (
              <div key={j} className="sim-line">
                <small>{j ? 'Borrador' : 'Vigente'}</small>
                <div className="band-bar">
                  {segments(slots).map((g) => (
                    <i
                      key={g.start}
                      className={'slot-' + g.mode}
                      style={{ flex: g.end - g.start }}
                    />
                  ))}
                </div>
              </div>
            ))}
            {segments(day.map((m, i) => (m === previous[i] ? '' : previous[i] + '|' + m)))
              .filter((g) => g.mode)
              .map((g) => {
                const [old, next] = g.mode.split('|')
                return (
                  <small key={g.start}>
                    {hhmm(g.start)}–{hhmm(g.end)} · {MODE_LABEL[old] ?? old} →{' '}
                    {MODE_LABEL[next] ?? next}
                  </small>
                )
              })}
          </div>
        )
      })}
    </details>
  )
}
