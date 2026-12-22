import type { ComfortReport, Observation } from './comfort.ts'
import { suggestion } from './trim.ts'

const average = (values: number[]) => values.reduce((a, b) => a + b, 0) / values.length
const late = (d: Observation) => d.timeToMinimum === null || d.timeToMinimum > 0
const associatedHeat = (d: Observation) => d.hotAfterHeat >= 1800

function weatherGroups(days: Observation[]) {
  const withWeather = days.filter((d) => d.outdoor != null).sort((a, b) => a.outdoor! - b.outdoor!)
  if (withWeather.length < 8) return null
  const middle = withWeather[Math.floor(withWeather.length / 2)].outdoor!
  const cold = withWeather.filter((d) => d.outdoor! < middle)
  const mild = withWeather.filter((d) => d.outdoor! >= middle)
  if (Math.min(cold.length, mild.length) < 4) return null
  const summarize = (group: Observation[]) => ({
    count: group.length,
    outdoor: average(group.map((d) => d.outdoor!)),
    late: group.filter(late).length,
    final: average(group.map((d) => d.final)),
  })
  const groups = { cold: summarize(cold), mild: summarize(mild) }
  return groups.mild.outdoor - groups.cold.outdoor >= 2 ? groups : null
}

function analyze(report: ComfortReport, temps: Record<string, number>) {
  const { observations: days, target, before, after, length } = report
  const baseline = suggestion(report)
  const starts = days.filter(late)
  const recoveries = starts
    .flatMap((d) => (d.timeToMinimum === null ? [] : [d.timeToMinimum]))
    .sort((a, b) => a - b)
  const responsive = starts.filter(
    (d) =>
      d.beforeIdle &&
      d.first &&
      d.first.offset <= 300 &&
      d.timeToMinimum !== null &&
      d.timeToMinimum >= 900,
  )
  const earlier =
    baseline === 'cold' &&
    length >= 2 &&
    before !== 'off' &&
    temps[before] < target &&
    responsive.length >= Math.max(3, days.length / 5) &&
    recoveries.length === starts.length
  const warmEnd =
    after === before &&
    days.every((d) => {
      const last = d.slots[length - 1]
      return !last.active && last.temperature >= target && d.final >= target
    })
  const action = earlier
    ? warmEnd
      ? ('shift' as const)
      : ('advance' as const)
    : (baseline === 'finish' && after !== 'off' && !(temps[after] < target)) ||
        (baseline === 'delay' && before !== 'off' && !(temps[before] < target))
      ? ('keep' as const)
      : baseline
  return {
    action,
    late: starts.length,
    recovered: recoveries.length,
    wait: recoveries.length
      ? (recoveries[Math.floor((recoveries.length - 1) / 2)] +
          recoveries[Math.floor(recoveries.length / 2)]) /
        2
      : null,
    hotDays: days.filter(associatedHeat).length,
    ambientDays: days.filter((d) => !d.first && d.above >= 1800).length,
    mean: days.length ? average(days.map((d) => d.mean)) : null,
    final: days.length ? average(days.map((d) => d.final)) : null,
    climate: weatherGroups(days),
  }
}

export function recommend(reports: ComfortReport[], temps: Record<string, number>) {
  const periods = reports.map((r) => analyze(r, temps))
  const candidate = temps.turbo - 0.5
  const heated = reports.flatMap((r) => r.observations.filter((d) => d.first))
  const hot = heated.filter(associatedHeat)
  const hotDates = new Set(hot.map((d) => new Date(d.date * 1000).toDateString()))
  const lower =
    reports.length > 0 &&
    candidate > temps.regular &&
    reports.every((r, i) => {
      const result = periods[i]
      return (
        result.action === 'keep' &&
        r.target === temps.turbo &&
        r.observations.every((d) => d.minimum >= r.target - 0.2) &&
        result.hotDays >= 2
      )
    }) &&
    hotDates.size >= 3 &&
    hot.length * 3 >= heated.length
  return { periods, heated: heated.length, hot: hot.length, lowerTo: lower ? candidate : null }
}

export type ThermalAdvice = ReturnType<typeof analyze>
