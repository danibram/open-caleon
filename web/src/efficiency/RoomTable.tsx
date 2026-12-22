import { InfoButton } from '../components/InfoButton.tsx'
import { Fragment, useState } from 'react'
import { duration } from '../lib/thermal.ts'
import { roomTitle } from '../lib/rooms.ts'
import type { headline } from './advice.ts'
import { compactTime, degreeText, nightText, type RoomStats, type SortKey } from './performance.ts'

export type Change = (view: string, id?: number) => void
const columns: [SortKey, string][] = [
  ['name', 'Habitación'],
  ['active', 'Activa'],
  ['temperature', 'Media'],
  ['warm', 'Para +1\u00a0°C'],
  ['loss', 'De noche'],
]

export function RoomTable({
  rows,
  advice,
  onSelect,
}: {
  rows: RoomStats[]
  /** null while the last 30 days load */
  advice: Record<number, ReturnType<typeof headline>> | null
  onSelect: (id: number) => void
}) {
  const [sort, setSort] = useState<SortKey>('active')
  const [ascending, setAscending] = useState(false)
  const [filter, setFilter] = useState('')
  const name = (stats: RoomStats) => roomTitle(stats.room)
  const sorted = rows
    .filter((r) => name(r).toLocaleLowerCase().includes(filter.trim().toLocaleLowerCase()))
    .sort((a, b) => {
      const dir = ascending ? 1 : -1
      if (sort === 'name') return dir * name(a).localeCompare(name(b), 'es', { numeric: true })
      const x = a[sort],
        y = b[sort]
      if (x === null || y === null) return Number(x === null) - Number(y === null)
      return dir * (x - y)
    })
  const trials = rows.filter((r) => advice?.[r.room.id]?.trial).length
  return (
    <section className="card room-table">
      <div className="spread">
        <div className="info-pair">
          <h3>Habitaciones · {rows.length}</h3>
          <InfoButton title="Actividad por habitación">
            <p>
              <b>Activa</b> suma el tiempo de calefacción en la habitación. <b>Media</b> es la
              temperatura media del periodo.
            </p>
            <p>
              <b>Para +1 °C</b> es el tiempo de calefacción que necesita cada grado. Cuenta también
              lo que sube la temperatura en las dos horas siguientes a apagarse, así que no indica
              cuánto hay que esperar. <b>De noche</b> es lo que cambia la temperatura de 00 a 06 h
              al ritmo medido en tramos de al menos una hora sin calefacción activa.
            </p>
            <p>
              Debajo de cada nombre está lo que puedes probar según los últimos 30 días, sea cual
              sea el periodo elegido. Pulsa la habitación para ver los motivos.
            </p>
            <p>Un guion indica que faltan datos. Pulsa una columna para ordenar la tabla.</p>
          </InfoButton>
        </div>
        {rows.length > 6 && (
          <input
            type="search"
            aria-label="Buscar habitación"
            placeholder="Buscar habitación"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
          />
        )}
      </div>
      <p className="room-lead">
        {!advice
          ? 'Buscando qué probar con los últimos 30 días…'
          : trials
            ? `${trials === 1 ? 'Una habitación tiene' : trials + ' habitaciones tienen'} un cambio que probar. Pulsa una habitación para ver por qué.`
            : 'Ningún cambio que probar por ahora. Pulsa una habitación para ver el detalle.'}
      </p>
      <table>
        <thead>
          <tr>
            {columns.map(([key, label]) => (
              <th
                key={key}
                aria-sort={sort === key ? (ascending ? 'ascending' : 'descending') : 'none'}
              >
                <button
                  type="button"
                  onClick={() => {
                    setSort(key)
                    setAscending(key === sort ? !ascending : key === 'name')
                  }}
                >
                  {label}
                  {sort === key ? (ascending ? ' ↑' : ' ↓') : ''}
                </button>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {sorted.map((r) => {
            const id = r.room.id
            const tip = advice?.[id]
            return (
              <Fragment key={id}>
                <tr className="room-line">
                  <th scope="row">
                    <button type="button" onClick={() => onSelect(id)}>
                      {name(r)}
                      <span aria-hidden="true"> ›</span>
                    </button>
                  </th>
                  <td title={duration(r.active)}>{compactTime(r.active)}</td>
                  <td>{degreeText(r.temperature)}</td>
                  <td title={duration(r.warm)}>{compactTime(r.warm)}</td>
                  <td>{nightText(r.loss)}</td>
                </tr>
                <tr className="room-tip">
                  <td colSpan={5} data-trial={!!tip?.trial}>
                    {tip?.text ?? '…'}
                  </td>
                </tr>
              </Fragment>
            )
          })}
        </tbody>
      </table>
      <p className="muted small">
        Para +1 °C es la calefacción que necesita cada grado. De noche es el cambio de 00 a 06 h sin
        calefacción.
      </p>
      {!sorted.length && <p>No hay habitaciones que coincidan.</p>}
    </section>
  )
}
