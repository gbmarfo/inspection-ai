import type { PlatformLabel } from './types'

export const FALLBACK_COLOR = '#94a3b8'

export type SegmentClick = { x: number; y: number; label: 1 | -1 }

export function labelColors(labels: PlatformLabel[]): Map<string, string> {
  return new Map(labels.map((label) => [label.name.toLowerCase(), label.color]))
}

export function colorOf(colors: Map<string, string>, name: string | undefined): string {
  return (name && colors.get(name.toLowerCase())) || FALLBACK_COLOR
}
