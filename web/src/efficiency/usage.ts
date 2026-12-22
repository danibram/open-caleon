import { MODES } from '../lib/constants.ts'

export type Usage = {
  days: number[]
  enter: number
  leave: number
  mode: string
  advance: number
}

export const usageKey = (device: string, room: number) => 'caleon.usage.1.' + device + '.' + room
const allowed = (n: number, max: number) => Number.isInteger(n) && n >= 0 && n <= max

export function readUsage(key: string): Usage | null {
  try {
    const value: Usage | null = JSON.parse(localStorage.getItem(key) ?? 'null')
    if (
      value &&
      Array.isArray(value.days) &&
      value.days.length &&
      value.days.every((d, i) => allowed(d, 6) && (!i || d > value.days[i - 1])) &&
      allowed(value.enter, 47) &&
      allowed(value.leave, 47) &&
      value.enter !== value.leave &&
      allowed(value.advance, 8) &&
      MODES.some(([m]) => m !== 'off' && m === value.mode)
    )
      return value
  } catch {
    return null
  }
  return null
}
