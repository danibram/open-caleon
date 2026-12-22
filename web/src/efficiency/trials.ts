import type { Trial } from './outcomes.ts'

export type Review = { device: string; room: number; trial: Trial; mode: string }
const storageKey = (device: string, room: number) => 'caleon.trials.1.' + device + '.' + room
export const sameWeek = (a: string[][], b: string[][]) => JSON.stringify(a) === JSON.stringify(b)

export function loadTrials(device: string, room: number): Trial[] {
  try {
    const data = JSON.parse(localStorage.getItem(storageKey(device, room)) ?? '[]')
    return Array.isArray(data)
      ? data.filter(
          (t) =>
            t &&
            Array.isArray(t.days) &&
            t.draft?.length === 7 &&
            t.original?.length === 7 &&
            Number.isFinite(t.created) &&
            Number.isFinite(t.target),
        )
      : []
  } catch {
    return []
  }
}

export function recordTrial({ device, room, trial }: Review) {
  const created = Math.floor(Date.now() / 1000)
  const past = loadTrials(device, room).filter((t) => t.created > created - 30 * 86400)
  localStorage.setItem(
    storageKey(device, room),
    JSON.stringify([{ ...trial, created }, ...past].slice(0, 30)),
  )
}
