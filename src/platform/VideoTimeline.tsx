import { useRef } from 'react'
import type { Track } from './tracks'
import { colorOf } from './labels'

type Props = {
  tracks: Track[]
  colors: Map<string, string>
  durationMs: number
  currentTimeMs: number
  selectedTrackId: string | null
  onSeek: (timeMs: number) => void
  onSelectTrack: (trackId: string) => void
}

export function VideoTimeline({
  tracks,
  colors,
  durationMs,
  currentTimeMs,
  selectedTrackId,
  onSeek,
  onSelectTrack,
}: Props) {
  const rulerRef = useRef<HTMLDivElement>(null)
  const scrubbing = useRef(false)
  const percent = (ms: number) => (durationMs > 0 ? Math.min(100, Math.max(0, (ms / durationMs) * 100)) : 0)

  const seekFromPointer = (clientX: number) => {
    const rect = rulerRef.current?.getBoundingClientRect()
    if (!rect || !rect.width || !durationMs) return
    onSeek(Math.round(Math.min(1, Math.max(0, (clientX - rect.left) / rect.width)) * durationMs))
  }

  const ticks = durationMs > 0 ? Array.from({ length: 11 }, (_, index) => (durationMs * index) / 10) : []

  return (
    <div className="ap-timeline" aria-label="Timeline">
      <div className="ap-timeline-row ap-timeline-ruler-row">
        <span className="ap-timeline-name">Time</span>
        <div
          className="ap-timeline-track ap-timeline-ruler"
          ref={rulerRef}
          role="slider"
          aria-label="Seek"
          aria-valuemin={0}
          aria-valuemax={durationMs}
          aria-valuenow={currentTimeMs}
          onPointerDown={(event) => {
            scrubbing.current = true
            event.currentTarget.setPointerCapture(event.pointerId)
            seekFromPointer(event.clientX)
          }}
          onPointerMove={(event) => scrubbing.current && seekFromPointer(event.clientX)}
          onPointerUp={() => {
            scrubbing.current = false
          }}
        >
          {ticks.map((tick) => (
            <span key={tick} className="ap-tick" style={{ left: `${percent(tick)}%` }}>
              {(tick / 1000).toFixed(1)}s
            </span>
          ))}
          <span className="ap-playhead" style={{ left: `${percent(currentTimeMs)}%` }} />
        </div>
      </div>

      {tracks.length === 0 && (
        <p className="ap-timeline-empty">
          No objects yet. Draw a box or polygon on the video, or run auto-detect, to create a track.
        </p>
      )}

      {tracks.map((track) => {
        const color = colorOf(colors, track.label)
        const first = track.keyframes[0].timestampMs ?? 0
        const last = track.keyframes[track.keyframes.length - 1].timestampMs ?? 0
        const segments = track.keyframes.slice(0, -1).filter((frame) => !frame.outside)
        return (
          <div
            key={track.id}
            className={`ap-timeline-row${track.id === selectedTrackId ? ' selected' : ''}`}
            onClick={() => onSelectTrack(track.id)}
          >
            <span className="ap-timeline-name" title={`${track.label} (${track.id})`}>
              <i style={{ backgroundColor: color }} />
              {track.label}
            </span>
            <div
              className="ap-timeline-track"
              onPointerDown={(event) => {
                if ((event.target as HTMLElement).closest('.ap-keyframe')) return
                const rect = event.currentTarget.getBoundingClientRect()
                onSelectTrack(track.id)
                onSeek(Math.round(((event.clientX - rect.left) / rect.width) * durationMs))
              }}
            >
              {segments.map((frame) => {
                const index = track.keyframes.indexOf(frame)
                const next = track.keyframes[index + 1]
                return (
                  <span
                    key={frame.id}
                    className="ap-lifespan"
                    style={{
                      left: `${percent(frame.timestampMs ?? 0)}%`,
                      width: `${percent((next.timestampMs ?? 0)) - percent(frame.timestampMs ?? 0)}%`,
                      backgroundColor: color,
                    }}
                  />
                )
              })}
              {track.keyframes.length === 1 && first === last && (
                <span className="ap-lifespan single" style={{ left: `${percent(first)}%`, backgroundColor: color }} />
              )}
              {track.keyframes.map((frame) => (
                <button
                  key={frame.id}
                  type="button"
                  className={`ap-keyframe${frame.outside ? ' outside' : ''}${frame.aiGenerated ? ' ai' : ''}`}
                  style={{ left: `${percent(frame.timestampMs ?? 0)}%`, borderColor: color, backgroundColor: frame.outside ? '#fff' : color }}
                  title={`${frame.outside ? 'Gone from' : 'Keyframe at'} ${((frame.timestampMs ?? 0) / 1000).toFixed(2)}s`}
                  aria-label={`Keyframe at ${((frame.timestampMs ?? 0) / 1000).toFixed(2)} seconds`}
                  onClick={(event) => {
                    event.stopPropagation()
                    onSelectTrack(track.id)
                    onSeek(frame.timestampMs ?? 0)
                  }}
                />
              ))}
              <span className="ap-playhead" style={{ left: `${percent(currentTimeMs)}%` }} />
            </div>
          </div>
        )
      })}
    </div>
  )
}
