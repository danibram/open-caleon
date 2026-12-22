import type { Room } from '../api/types.ts'
import { fmtC } from '../lib/format.ts'
import { hhmm } from '../lib/schedule.ts'
import type { ComfortReport } from './comfort.ts'
import { recommend, type ThermalAdvice } from './recommend.ts'

export const NEEDED_DAYS = 5
export const clock = (slot: number) =>
  hhmm(slot % 48) + (slot >= 48 ? ' +' + Math.floor(slot / 48) + ' d' : '')
export const degrees = (t: number) => fmtC(t) + ' °C'

export const isTrial = (action: ThermalAdvice['action']) =>
  ['shift', 'advance', 'finish', 'delay'].includes(action)

export function periodTitle({ start, length }: ComfortReport, action: ThermalAdvice['action']) {
  const earlier = start === 0 ? '23:30 del día anterior' : clock(start - 1)
  return {
    shift: 'Probar de ' + earlier + ' a ' + clock(start + length - 1),
    advance: 'Probar a empezar a las ' + earlier,
    finish: 'Probar a terminar a las ' + clock(start + length - 1),
    delay: 'Probar a empezar a las ' + clock(start + 1),
    cold: 'Mantener el horario y la temperatura',
    insufficient: 'Faltan días completos',
    idle: 'Sin demanda en esta franja',
    keep: 'Mantener el horario',
  }[action]
}

/** why a room has no Confort windows to analyse */
export function unanalysed(room: Room, temps: Record<string, number>) {
  if (room.season !== 'heating' || room.vacation)
    return 'Análisis en pausa fuera de calefacción o durante vacaciones.'
  if (!room.week) return 'Falta el horario de calefacción.'
  if (!room.week.flat().includes('turbo')) return 'No hay franjas de Confort programadas.'
  if (!Number.isFinite(temps.turbo)) return 'Falta la temperatura de Confort.'
  return 'Confort está activo toda la semana.'
}

/** the one line a room gets in the list of the whole house */
export function headline(room: Room, reports: ComfortReport[], temps: Record<string, number>) {
  if (!reports.length) return { trial: false, text: unanalysed(room, temps) }
  const { periods, lowerTo } = recommend(reports, temps)
  if (lowerTo !== null) return { trial: true, text: 'Probar Confort a ' + degrees(lowerTo) }
  const trials = periods.flatMap((p, i) =>
    isTrial(p.action) ? [periodTitle(reports[i], p.action)] : [],
  )
  if (trials.length) {
    const more = trials.length - 1
    return {
      trial: true,
      text: trials[0] + (more ? ` y ${more} ${more === 1 ? 'cambio' : 'cambios'} más` : ''),
    }
  }
  if (periods.every((p) => p.action === 'insufficient')) {
    const days = Math.max(...reports.map((r) => r.observations.length))
    return {
      trial: false,
      text: `Faltan días completos · ${days} de ${NEEDED_DAYS}`,
    }
  }
  if (periods.every((p) => p.action === 'idle'))
    return { trial: false, text: 'Sin demanda en sus franjas de Confort' }
  return { trial: false, text: 'Mantener el horario' }
}
