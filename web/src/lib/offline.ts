import type { Snapshot } from '../api/types.ts'
import { roomTitle } from '../lib/rooms.ts'

const key = 'caleon.lastReading.v1'

type Reading = {
  updated: number
  rooms: { id: number; name: string; temperature: string; humidity: string; tset?: string }[]
}

export function remember(snapshot: Snapshot) {
  if (!snapshot.updated || snapshot.error || !snapshot.rooms.length) return
  const rooms = snapshot.rooms.map((r) => ({
    id: r.id,
    name: roomTitle(r),
    temperature: r.temperature,
    humidity: r.humidity,
    tset: r.tset,
  }))
  try {
    localStorage.setItem(key, JSON.stringify({ updated: snapshot.updated, rooms }))
  } catch {
    return
  }
}

export function lastReading(): Reading | null {
  try {
    const data = JSON.parse(localStorage.getItem(key) ?? 'null')
    return data && Number.isFinite(data.updated) && Array.isArray(data.rooms) ? data : null
  } catch {
    return null
  }
}
