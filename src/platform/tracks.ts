import type { BoundingBox } from '../types'

// Mirrors backend/app/services/platform_tracks.py so the editor and the exporters agree on
// what is visible at a given time.
export const LEGACY_TOLERANCE_MS = 500
export const DEFAULT_TOLERANCE_MS = 20

export type TrackShape = {
  x: number
  y: number
  width: number
  height: number
  points?: [number, number][]
  interpolated: boolean
}

export type Track = {
  id: string
  label: string
  keyframes: BoundingBox[]
}

export type VisibleTrack = Track & { shape: TrackShape }

export function trackKey(box: BoundingBox): string {
  return box.trackId ?? box.id
}

export function groupTracks(boxes: BoundingBox[]): Track[] {
  const groups = new Map<string, BoundingBox[]>()
  for (const box of boxes) {
    if (box.timestampMs == null) continue
    const key = trackKey(box)
    const bucket = groups.get(key)
    if (bucket) bucket.push(box)
    else groups.set(key, [box])
  }
  return Array.from(groups, ([id, keyframes]) => {
    keyframes.sort((a, b) => (a.timestampMs ?? 0) - (b.timestampMs ?? 0))
    const reference = keyframes[0]
    return { id, label: reference.classification ?? reference.label, keyframes }
  })
}

function shapeOf(box: BoundingBox, interpolated: boolean): TrackShape {
  return {
    x: box.x,
    y: box.y,
    width: box.width,
    height: box.height,
    points: box.points?.map(([px, py]) => [px, py] as [number, number]),
    interpolated,
  }
}

const lerp = (a: number, b: number, ratio: number) => a + (b - a) * ratio

function interpolate(a: BoundingBox, b: BoundingBox, ratio: number): TrackShape {
  if (a.points && b.points && a.points.length === b.points.length) {
    const points = a.points.map(
      ([ax, ay], index) =>
        [lerp(ax, b.points![index][0], ratio), lerp(ay, b.points![index][1], ratio)] as [number, number],
    )
    const xs = points.map((point) => point[0])
    const ys = points.map((point) => point[1])
    const x = Math.min(...xs)
    const y = Math.min(...ys)
    return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y, points, interpolated: true }
  }
  if (a.points || b.points) return shapeOf(a, true)
  return {
    x: lerp(a.x, b.x, ratio),
    y: lerp(a.y, b.y, ratio),
    width: lerp(a.width, b.width, ratio),
    height: lerp(a.height, b.height, ratio),
    interpolated: true,
  }
}

export function shapeAt(
  keyframes: BoundingBox[],
  timeMs: number,
  toleranceMs: number = DEFAULT_TOLERANCE_MS,
): TrackShape | null {
  if (keyframes.length === 0) return null
  const first = keyframes[0]
  const last = keyframes[keyframes.length - 1]
  const firstTime = first.timestampMs ?? 0
  const lastTime = last.timestampMs ?? 0
  let tolerance = toleranceMs
  if (keyframes.length === 1 && !first.trackId) tolerance = LEGACY_TOLERANCE_MS

  if (timeMs < firstTime - tolerance) return null
  if (timeMs <= firstTime) return first.outside ? null : shapeOf(first, false)
  if (timeMs >= lastTime) {
    if (timeMs - lastTime > tolerance || last.outside) return null
    return shapeOf(last, false)
  }

  let previous = first
  let next = last
  for (let index = 0; index < keyframes.length - 1; index += 1) {
    previous = keyframes[index]
    next = keyframes[index + 1]
    if ((previous.timestampMs ?? 0) <= timeMs && timeMs < (next.timestampMs ?? 0)) break
  }
  if (previous.outside) return null
  const previousTime = previous.timestampMs ?? 0
  if (previousTime === timeMs) return shapeOf(previous, false)
  if (next.outside) return shapeOf(previous, true)
  const span = (next.timestampMs ?? 0) - previousTime
  return interpolate(previous, next, span ? (timeMs - previousTime) / span : 0)
}

export function visibleTracks(boxes: BoundingBox[], timeMs: number): VisibleTrack[] {
  const visible: VisibleTrack[] = []
  for (const track of groupTracks(boxes)) {
    const shape = shapeAt(track.keyframes, timeMs)
    if (shape) visible.push({ ...track, shape })
  }
  return visible
}

export function keyframeAt(
  track: Track,
  timeMs: number,
  toleranceMs: number = DEFAULT_TOLERANCE_MS,
): BoundingBox | undefined {
  return track.keyframes.find((keyframe) => Math.abs((keyframe.timestampMs ?? 0) - timeMs) <= toleranceMs)
}

export function newId(prefix: string): string {
  return `${prefix}-${crypto.randomUUID().slice(0, 8)}`
}

export function formatClock(ms: number): string {
  const safe = Math.max(0, ms)
  const minutes = Math.floor(safe / 60000)
  const seconds = Math.floor((safe % 60000) / 1000)
  const hundredths = Math.floor((safe % 1000) / 10)
  return `${minutes}:${String(seconds).padStart(2, '0')}.${String(hundredths).padStart(2, '0')}`
}
