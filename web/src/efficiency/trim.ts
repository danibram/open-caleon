import type { ComfortReport } from './comfort.ts'

export function compareTrim(report: ComfortReport, start: number, end: number) {
  if (
    !Number.isInteger(start) ||
    !Number.isInteger(end) ||
    start < 0 ||
    start > end ||
    end > report.length
  )
    throw new RangeError('Franja fuera de horario')
  const removed = start === end
  const left = removed ? report.length : start
  const right = removed ? report.length : end
  let affected = 0,
    active = 0,
    exclusive: number | null = 0,
    delayed = 0,
    unknown = 0,
    atRisk = 0
  let atCut: number | null = null,
    remaining: number | null = null
  const days = report.observations.map((day) => {
    let outside = 0
    for (const [i, slot] of day.slots.entries()) {
      if (i >= left && i < right) continue
      outside += slot.active
      if (slot.exclusive == null) exclusive = null
      else if (exclusive !== null) exclusive += slot.exclusive
    }
    if (outside > 0) affected++
    active += outside
    if (day.first && day.first.offset < left * 1800) {
      delayed++
      const { temperature, loss, offset } = day.first
      if (loss == null) unknown++
      else {
        const projected = temperature - (loss * (left * 1800 - offset)) / 3600
        if (projected < report.target - 0.5) atRisk++
        remaining = Math.min(remaining ?? Infinity, projected)
      }
    }
    if (day.slots.slice(right).some((slot) => slot.active)) {
      atCut = Math.min(atCut ?? Infinity, day.slots[right].temperature)
    }
    return { date: day.date, slots: day.slots, outside }
  })
  return {
    start: left,
    end: right,
    days,
    affected,
    active,
    exclusive: exclusive as number | null,
    delayed,
    atRisk,
    unknown,
    atCut: atCut as number | null,
    remaining: remaining as number | null,
  }
}

export function suggestion(report: ComfortReport) {
  const { length, observations: days, target, coast } = report
  if (days.length < 5) return 'insufficient'
  if (days.some((d) => d.below > 0)) return 'cold'
  if (!days.some((d) => d.first)) return 'idle'
  if (length < 2) return 'keep'
  const finish = compareTrim(report, 0, length - 1)
  const canCoast = coast.length >= 5 && coast[0] >= -0.2 - 1e-6
  const warm = days.every((d) => {
    if (!d.slots[length - 1].active) return true
    return d.slots[length - 1].preceding >= 2700
  })
  if (
    finish.exclusive &&
    finish.affected >= 2 &&
    finish.atCut != null &&
    finish.atCut >= target &&
    canCoast &&
    warm
  )
    return 'finish'
  const later = compareTrim(report, 1, length)
  if (
    later.exclusive &&
    later.delayed >= 2 &&
    !later.unknown &&
    later.remaining != null &&
    later.remaining >= target - 0.3
  )
    return 'delay'
  return 'keep'
}
