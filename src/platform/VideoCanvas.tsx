import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ChevronLeft,
  ChevronRight,
  Diamond,
  EyeOff,
  Footprints,
  Pause,
  Play,
  SkipBack,
  SkipForward,
  Trash2,
} from 'lucide-react'
import { errorMessage } from '../api/client'
import { AnnotationToolbar, type AnnotationMode } from '../components/AnnotationToolbar'
import { getVideoLayout, type VideoLayout } from '../utils/videoAnnotations'
import type { BoundingBox, InspectionImage } from '../types'
import { platformApi } from './api'
import { useSegmentSession } from './hooks'
import { colorOf, labelColors } from './labels'
import {
  formatClock,
  groupTracks,
  keyframeAt,
  newId,
  shapeAt,
  visibleTracks,
  type Track,
  type TrackShape,
} from './tracks'
import type { PlatformItem, PlatformLabel } from './types'
import { VideoTimeline } from './VideoTimeline'

type Point = { x: number; y: number }
type Handle = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w'
const HANDLES: Handle[] = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w']
const MIN_SIZE = 0.5

type Drag =
  | { kind: 'move'; trackId: string; start: Point; origin: TrackShape }
  | { kind: 'resize'; trackId: string; handle: Handle; start: Point; origin: TrackShape }
  | { kind: 'vertex'; trackId: string; index: number; start: Point; origin: TrackShape }
  | { kind: 'draw'; start: Point }

export type SeekRequest = { timeMs: number; nonce: number }

type Props = {
  item: PlatformItem
  labels: PlatformLabel[]
  activeLabel: string
  modes: AnnotationMode[]
  mode: AnnotationMode
  onModeChange: (mode: AnnotationMode) => void
  showLabels: boolean
  selectedTrackId: string | null
  onSelectTrack: (trackId: string | null) => void
  seekRequest: SeekRequest | null
  onTimeChange: (timeMs: number) => void
  onItemChange: (image: InspectionImage) => void
  onMessage: (message: { tone: 'info' | 'error' | 'success'; text: string }) => void
}

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))

function boundsOf(points: [number, number][]) {
  const xs = points.map((point) => point[0])
  const ys = points.map((point) => point[1])
  const x = Math.min(...xs)
  const y = Math.min(...ys)
  return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y }
}

function moveShape(origin: TrackShape, dx: number, dy: number): TrackShape {
  const safeDx = clamp(dx, -origin.x, 100 - (origin.x + origin.width))
  const safeDy = clamp(dy, -origin.y, 100 - (origin.y + origin.height))
  return {
    ...origin,
    x: origin.x + safeDx,
    y: origin.y + safeDy,
    points: origin.points?.map(([px, py]) => [px + safeDx, py + safeDy] as [number, number]),
    interpolated: false,
  }
}

function resizeShape(origin: TrackShape, handle: Handle, dx: number, dy: number): TrackShape {
  let left = origin.x
  let top = origin.y
  let right = origin.x + origin.width
  let bottom = origin.y + origin.height
  if (handle.includes('w')) left = clamp(left + dx, 0, right - MIN_SIZE)
  if (handle.includes('e')) right = clamp(right + dx, left + MIN_SIZE, 100)
  if (handle.includes('n')) top = clamp(top + dy, 0, bottom - MIN_SIZE)
  if (handle.includes('s')) bottom = clamp(bottom + dy, top + MIN_SIZE, 100)
  return { x: left, y: top, width: right - left, height: bottom - top, interpolated: false }
}

function handlePoint(handle: Handle, shape: TrackShape): Point {
  const midX = shape.x + shape.width / 2
  const midY = shape.y + shape.height / 2
  const right = shape.x + shape.width
  const bottom = shape.y + shape.height
  return {
    x: handle.includes('w') ? shape.x : handle.includes('e') ? right : midX,
    y: handle.includes('n') ? shape.y : handle.includes('s') ? bottom : midY,
  }
}

function nearestKeyframeShape(track: Track, timeMs: number): TrackShape | null {
  const usable = track.keyframes.filter((keyframe) => !keyframe.outside)
  if (usable.length === 0) return null
  const before = usable.filter((keyframe) => (keyframe.timestampMs ?? 0) <= timeMs)
  const source = before.length > 0 ? before[before.length - 1] : usable[0]
  return {
    x: source.x,
    y: source.y,
    width: source.width,
    height: source.height,
    points: source.points?.map(([px, py]) => [px, py] as [number, number]),
    interpolated: false,
  }
}

export function VideoCanvas({
  item,
  labels,
  activeLabel,
  modes,
  mode,
  onModeChange,
  showLabels,
  selectedTrackId,
  onSelectTrack,
  seekRequest,
  onTimeChange,
  onItemChange,
  onMessage,
}: Props) {
  const info = item.video
  const fps = info?.fps || 30
  const durationMs = info?.durationMs || item.durationMs || 0
  const frameMs = 1000 / fps
  const frameTolerance = Math.min(20, frameMs / 2)

  const videoRef = useRef<HTMLVideoElement>(null)
  const stageRef = useRef<HTMLDivElement>(null)
  const layerRef = useRef<HTMLDivElement>(null)
  const dragRef = useRef<Drag | null>(null)
  const queueRef = useRef<Promise<unknown>>(Promise.resolve())
  const itemRef = useRef(item)
  itemRef.current = item

  const [currentTimeMs, setCurrentTimeMs] = useState(0)
  const [playing, setPlaying] = useState(false)
  const [layout, setLayout] = useState<VideoLayout | null>(null)
  const [dragShape, setDragShape] = useState<{ trackId: string; shape: TrackShape } | null>(null)
  const [draftRect, setDraftRect] = useState<{ x: number; y: number; width: number; height: number } | null>(null)
  const [polygonDraft, setPolygonDraft] = useState<Point[]>([])
  const [cursor, setCursor] = useState<Point | null>(null)
  const [trackSeconds, setTrackSeconds] = useState(3)
  const [working, setWorking] = useState<string | null>(null)

  const colors = useMemo(() => labelColors(labels), [labels])
  const tracks = useMemo(() => groupTracks(item.boxes), [item.boxes])
  const snap = useCallback(
    (ms: number) => Math.round((Math.round((ms / 1000) * fps) / fps) * 1000),
    [fps],
  )
  const snappedMs = snap(currentTimeMs)
  const snappedRef = useRef(snappedMs)
  snappedRef.current = snappedMs

  const segment = useSegmentSession(
    (clicks, previousPoints) =>
      platformApi.segmentFrame(item.id, { timeMs: snappedRef.current, clicks, previousPoints }),
    `${item.id}:${snappedMs}:${mode}`,
  )

  useEffect(() => {
    setCurrentTimeMs(0)
    setPlaying(false)
    setPolygonDraft([])
    setDraftRect(null)
    setDragShape(null)
    dragRef.current = null
    if (videoRef.current) videoRef.current.currentTime = 0
  }, [item.id])

  useEffect(() => onTimeChange(currentTimeMs), [currentTimeMs, onTimeChange])

  const seek = useCallback(
    (timeMs: number) => {
      const max = durationMs > 0 ? durationMs : Number.MAX_SAFE_INTEGER
      const next = clamp(Math.round(timeMs), 0, max)
      const video = videoRef.current
      if (video) video.currentTime = next / 1000
      setCurrentTimeMs(next)
    },
    [durationMs],
  )

  useEffect(() => {
    if (seekRequest) seek(seekRequest.timeMs)
  }, [seekRequest, seek])

  const measure = useCallback(() => {
    const stage = stageRef.current
    const width = info?.width || videoRef.current?.videoWidth || 0
    const height = info?.height || videoRef.current?.videoHeight || 0
    if (!stage || !width || !height) return
    setLayout(getVideoLayout(stage.clientWidth, stage.clientHeight, width, height))
  }, [info?.width, info?.height])

  useEffect(() => {
    measure()
    const stage = stageRef.current
    if (!stage || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(stage)
    return () => observer.disconnect()
  }, [measure])

  useEffect(() => {
    if (!playing) return
    let frame = 0
    const tick = () => {
      const video = videoRef.current
      if (video) setCurrentTimeMs(Math.round(video.currentTime * 1000))
      frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame)
  }, [playing])

  const pause = useCallback(() => {
    videoRef.current?.pause()
    setPlaying(false)
  }, [])

  const togglePlay = useCallback(() => {
    const video = videoRef.current
    if (!video) return
    if (video.paused) {
      void video.play()
      setPlaying(true)
    } else {
      pause()
    }
  }, [pause])

  const stepFrames = useCallback(
    (frames: number) => {
      pause()
      const index = Math.round((currentTimeMs / 1000) * fps) + frames
      seek(Math.round((index / fps) * 1000))
    },
    [currentTimeMs, fps, pause, seek],
  )

  const enqueue = useCallback(
    (task: () => Promise<InspectionImage | void>, failure: string) => {
      const run = queueRef.current
        .then(task)
        .then((image) => {
          if (image) onItemChange(image)
        })
        .catch((err) => onMessage({ tone: 'error', text: errorMessage(err, failure) }))
      queueRef.current = run
      return run
    },
    [onItemChange, onMessage],
  )

  const writeKeyframe = useCallback(
    (track: Track, shape: Omit<TrackShape, 'interpolated'>, outside = false) => {
      const timeMs = snappedRef.current
      return enqueue(() => {
        const latest = groupTracks(itemRef.current.boxes).find((candidate) => candidate.id === track.id)
        const existing = latest ? keyframeAt(latest, timeMs, frameTolerance) : undefined
        if (existing) {
          return platformApi.updateAnnotation(itemRef.current.id, existing.id, {
            x: shape.x,
            y: shape.y,
            width: shape.width,
            height: shape.height,
            ...(shape.points ? { points: shape.points } : {}),
            outside,
          })
        }
        const box: BoundingBox = {
          id: newId('kf'),
          trackId: track.id,
          label: track.label,
          classification: track.label,
          severity: 'Low',
          status: 'info',
          x: shape.x,
          y: shape.y,
          width: shape.width,
          height: shape.height,
          points: shape.points,
          timestampMs: timeMs,
          outside,
          aiGenerated: false,
        }
        return platformApi.createAnnotation(itemRef.current.id, box)
      }, 'Could not save keyframe')
    },
    [enqueue, frameTolerance],
  )

  const createTrack = useCallback(
    (shape: Omit<TrackShape, 'interpolated'>, aiGenerated = false) => {
      const trackId = newId('trk')
      const timeMs = snappedRef.current
      const box: BoundingBox = {
        id: newId('kf'),
        trackId,
        label: activeLabel,
        classification: activeLabel,
        severity: 'Low',
        status: 'info',
        x: shape.x,
        y: shape.y,
        width: shape.width,
        height: shape.height,
        points: shape.points,
        timestampMs: timeMs,
        aiGenerated,
      }
      onSelectTrack(trackId)
      return enqueue(() => platformApi.createAnnotation(itemRef.current.id, box), 'Could not create object')
    },
    [activeLabel, enqueue, onSelectTrack],
  )

  const finishPolygon = useCallback(
    (points: Point[]) => {
      setPolygonDraft([])
      setCursor(null)
      const unique = points.filter(
        (point, index) => index === 0 || Math.hypot(point.x - points[index - 1].x, point.y - points[index - 1].y) > 0.3,
      )
      if (unique.length < 3) return
      const vertices = unique.map((point) => [point.x, point.y] as [number, number])
      void createTrack({ ...boundsOf(vertices), points: vertices })
    },
    [createTrack],
  )

  const visible = useMemo(() => visibleTracks(item.boxes, currentTimeMs), [item.boxes, currentTimeMs])
  const selectedTrack = tracks.find((track) => track.id === selectedTrackId) ?? null
  const selectedShape = selectedTrack
    ? dragShape?.trackId === selectedTrack.id
      ? dragShape.shape
      : shapeAt(selectedTrack.keyframes, currentTimeMs)
    : null
  const baseShape = selectedShape ?? (selectedTrack ? nearestKeyframeShape(selectedTrack, currentTimeMs) : null)
  const selectedKeyframe = selectedTrack ? keyframeAt(selectedTrack, snappedMs, frameTolerance) : undefined

  const toPercent = (clientX: number, clientY: number): Point | null => {
    const rect = layerRef.current?.getBoundingClientRect()
    if (!rect || !rect.width || !rect.height) return null
    return {
      x: clamp(((clientX - rect.left) / rect.width) * 100, 0, 100),
      y: clamp(((clientY - rect.top) / rect.height) * 100, 0, 100),
    }
  }

  const beginDrag = (event: React.PointerEvent, drag: Drag) => {
    event.stopPropagation()
    pause()
    layerRef.current?.setPointerCapture(event.pointerId)
    dragRef.current = drag
  }

  const startMove = (event: React.PointerEvent, track: Track, shape: TrackShape) => {
    if (mode !== 'select' || event.button !== 0) return
    onSelectTrack(track.id)
    const start = toPercent(event.clientX, event.clientY)
    if (start) beginDrag(event, { kind: 'move', trackId: track.id, start, origin: shape })
  }

  const handlePointerDown = (event: React.PointerEvent) => {
    const point = toPercent(event.clientX, event.clientY)
    if (!point) return
    if (mode === 'rectangle' && event.button === 0) {
      beginDrag(event, { kind: 'draw', start: point })
      setDraftRect({ ...point, width: 0, height: 0 })
    } else if (mode === 'polygon' && event.button === 0) {
      pause()
      const first = polygonDraft[0]
      const rect = layerRef.current?.getBoundingClientRect()
      if (first && polygonDraft.length >= 3 && rect) {
        const pixels = Math.hypot(((point.x - first.x) / 100) * rect.width, ((point.y - first.y) / 100) * rect.height)
        if (pixels < 10) {
          finishPolygon(polygonDraft)
          return
        }
      }
      setPolygonDraft((current) => [...current, point])
    } else if (mode === 'segment') {
      pause()
      segment.addClick({ ...point, label: event.button === 2 || event.shiftKey ? -1 : 1 })
    } else if (mode === 'select') {
      onSelectTrack(null)
    }
  }

  const handlePointerMove = (event: React.PointerEvent) => {
    const point = toPercent(event.clientX, event.clientY)
    if (!point) return
    if (mode === 'polygon' && polygonDraft.length > 0) setCursor(point)
    const drag = dragRef.current
    if (!drag) return
    const dx = point.x - drag.start.x
    const dy = point.y - drag.start.y
    if (drag.kind === 'draw') {
      setDraftRect({
        x: Math.min(drag.start.x, point.x),
        y: Math.min(drag.start.y, point.y),
        width: Math.abs(dx),
        height: Math.abs(dy),
      })
    } else if (drag.kind === 'move') {
      setDragShape({ trackId: drag.trackId, shape: moveShape(drag.origin, dx, dy) })
    } else if (drag.kind === 'resize') {
      setDragShape({ trackId: drag.trackId, shape: resizeShape(drag.origin, drag.handle, dx, dy) })
    } else if (drag.kind === 'vertex' && drag.origin.points) {
      const points = drag.origin.points.map((vertex, index) =>
        index === drag.index ? ([point.x, point.y] as [number, number]) : vertex,
      )
      setDragShape({ trackId: drag.trackId, shape: { ...boundsOf(points), points, interpolated: false } })
    }
  }

  const handlePointerUp = (event: React.PointerEvent) => {
    const drag = dragRef.current
    dragRef.current = null
    try {
      layerRef.current?.releasePointerCapture(event.pointerId)
    } catch {
      /* pointer capture already released */
    }
    if (!drag) return
    if (drag.kind === 'draw') {
      const rect = draftRect
      setDraftRect(null)
      if (rect && rect.width > 0.8 && rect.height > 0.8) void createTrack(rect)
      return
    }
    const moved = dragShape
    if (!moved) return
    const track = tracks.find((candidate) => candidate.id === moved.trackId)
    if (!track) {
      setDragShape(null)
      return
    }
    void writeKeyframe(track, moved.shape).finally(() => setDragShape(null))
  }

  const setKeyframeHere = () => {
    if (!selectedTrack || !baseShape) return
    pause()
    void writeKeyframe(selectedTrack, baseShape)
  }

  const markGone = () => {
    if (!selectedTrack) return
    pause()
    const shape = baseShape ?? selectedTrack.keyframes[selectedTrack.keyframes.length - 1]
    void writeKeyframe(selectedTrack, shape, true)
  }

  const deleteKeyframe = () => {
    if (!selectedTrack || !selectedKeyframe) return
    const keyframeId = selectedKeyframe.id
    void enqueue(() => platformApi.deleteAnnotation(itemRef.current.id, keyframeId), 'Could not delete keyframe')
  }

  const deleteTrack = () => {
    if (!selectedTrack) return
    const trackId = selectedTrack.id
    onSelectTrack(null)
    void enqueue(() => platformApi.deleteTrack(itemRef.current.id, trackId), 'Could not delete object')
  }

  const trackForward = async () => {
    if (!selectedTrack || working) return
    pause()
    setWorking('Tracking object…')
    try {
      const result = await platformApi.propagateTrack(item.id, selectedTrack.id, {
        fromMs: snappedMs,
        toMs: snappedMs + Math.round(trackSeconds * 1000),
        stepMs: Math.max(100, Math.round(frameMs * 2)),
      })
      onItemChange(result.item)
      onMessage({
        tone: result.stoppedEarly ? 'info' : 'success',
        text: `Tracked ${result.keyframes} keyframes${result.stoppedEarly ? ' (the tracker lost the object, review the last keyframe)' : ''}.`,
      })
      if (result.lastTimestampMs != null) seek(result.lastTimestampMs)
    } catch (err) {
      onMessage({ tone: 'error', text: errorMessage(err, 'Tracking failed') })
    } finally {
      setWorking(null)
    }
  }

  const acceptSegment = async () => {
    const preview = segment.preview
    if (!preview?.points?.length) return
    await createTrack(
      { x: preview.x, y: preview.y, width: preview.width, height: preview.height, points: preview.points },
      true,
    )
    segment.clear()
    onModeChange('select')
  }

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null
      if (target && /^(INPUT|SELECT|TEXTAREA)$/.test(target.tagName)) return
      if (event.key === ' ') {
        event.preventDefault()
        togglePlay()
      } else if (event.key === 'ArrowLeft') {
        event.preventDefault()
        stepFrames(event.shiftKey ? -10 : -1)
      } else if (event.key === 'ArrowRight') {
        event.preventDefault()
        stepFrames(event.shiftKey ? 10 : 1)
      } else if (event.key === 'Enter' && polygonDraft.length >= 3) {
        finishPolygon(polygonDraft)
      } else if (event.key === 'Escape') {
        setPolygonDraft([])
        setDraftRect(null)
        segment.clear()
      } else if (event.key === 'Delete' || event.key === 'Backspace') {
        if (selectedKeyframe) {
          event.preventDefault()
          deleteKeyframe()
        }
      } else if (event.key.toLowerCase() === 'k' && selectedTrack && baseShape) {
        setKeyframeHere()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  const frameNumber = Math.round((currentTimeMs / 1000) * fps)
  const totalFrames = info?.frameCount ?? Math.round((durationMs / 1000) * fps)
  const showHandles = mode === 'select' && selectedTrack && selectedShape && !playing

  return (
    <div className="ap-canvas ap-video">
      <AnnotationToolbar
        mode={mode}
        modes={modes}
        onModeChange={(next) => {
          pause()
          setPolygonDraft([])
          onModeChange(next)
        }}
        segmentBusy={segment.busy}
        segmentClickCount={segment.clicks.length}
        canAcceptSegment={Boolean(segment.preview?.points?.length)}
        onAcceptSegment={() => void acceptSegment()}
        onUndoSegmentClick={segment.undo}
        onClearSegment={segment.clear}
      />
      {mode === 'segment' && (
        <p className="segment-mode-banner">
          Segmenting the current frame. Click to include, right-click or Shift+click to exclude, then Accept to start
          a tracked polygon.
        </p>
      )}
      {mode === 'polygon' && (
        <p className="segment-mode-banner">
          Click to add vertices. Double-click, press Enter, or click the first vertex to close the polygon.
        </p>
      )}
      {segment.error && <p className="segment-mode-error">{segment.error}</p>}

      <div className={`ap-video-stage${mode !== 'select' ? ' drawing' : ''}`} ref={stageRef}>
        <video
          ref={videoRef}
          className="ap-video-element"
          src={item.src}
          preload="auto"
          muted
          playsInline
          onLoadedMetadata={measure}
          onEnded={pause}
        />
        {layout && (
          <div
            ref={layerRef}
            className="ap-video-layer"
            style={{ left: layout.offsetX, top: layout.offsetY, width: layout.renderedWidth, height: layout.renderedHeight }}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onDoubleClick={() => mode === 'polygon' && polygonDraft.length >= 3 && finishPolygon(polygonDraft)}
            onContextMenu={(event) => event.preventDefault()}
          >
            {segment.preview?.previewMaskBase64 && mode === 'segment' && (
              <img
                className="ap-segment-mask"
                alt=""
                src={`data:image/png;base64,${segment.preview.previewMaskBase64}`}
              />
            )}
            <svg className="ap-video-svg" viewBox="0 0 100 100" preserveAspectRatio="none">
              {visible.map((track) => {
                const shape = dragShape?.trackId === track.id ? dragShape.shape : track.shape
                const color = colorOf(colors, track.label)
                const selected = track.id === selectedTrackId
                const common = {
                  className: `ap-shape${selected ? ' selected' : ''}${shape.interpolated ? ' interpolated' : ''}`,
                  stroke: color,
                  fill: color,
                  onPointerDown: (event: React.PointerEvent) => startMove(event, track, shape),
                }
                return shape.points ? (
                  <polygon key={track.id} {...common} points={shape.points.map(([px, py]) => `${px},${py}`).join(' ')} />
                ) : (
                  <rect key={track.id} {...common} x={shape.x} y={shape.y} width={shape.width} height={shape.height} />
                )
              })}
              {segment.preview && mode === 'segment' && (
                <polygon className="ap-shape preview" points={segment.preview.points.map(([px, py]) => `${px},${py}`).join(' ')} />
              )}
              {draftRect && (
                <rect className="ap-shape draft" x={draftRect.x} y={draftRect.y} width={draftRect.width} height={draftRect.height} />
              )}
              {polygonDraft.length > 0 && (
                <polyline
                  className="ap-shape draft"
                  fill="none"
                  points={[...polygonDraft, ...(cursor ? [cursor] : [])].map((point) => `${point.x},${point.y}`).join(' ')}
                />
              )}
            </svg>

            {showLabels &&
              visible.map((track) => {
                const shape = dragShape?.trackId === track.id ? dragShape.shape : track.shape
                return (
                  <span
                    key={track.id}
                    className="ap-shape-label"
                    style={{ left: `${shape.x}%`, top: `${shape.y}%`, backgroundColor: colorOf(colors, track.label) }}
                  >
                    {track.label}
                    {shape.interpolated ? '' : ' ◆'}
                  </span>
                )
              })}

            {polygonDraft.map((point, index) => (
              <span key={index} className="ap-vertex draft" style={{ left: `${point.x}%`, top: `${point.y}%` }} />
            ))}

            {segment.clicks.map((click, index) => (
              <span
                key={index}
                className={`segment-click-dot ${click.label > 0 ? 'positive' : 'negative'}`}
                style={{ left: `${click.x}%`, top: `${click.y}%` }}
              />
            ))}

            {showHandles && selectedShape && !selectedShape.points &&
              HANDLES.map((handle) => {
                const position = handlePoint(handle, selectedShape)
                return (
                  <span
                    key={handle}
                    className={`ap-handle ap-handle-${handle}`}
                    style={{ left: `${position.x}%`, top: `${position.y}%` }}
                    onPointerDown={(event) =>
                      beginDrag(event, { kind: 'resize', trackId: selectedTrack.id, handle, start: toPercent(event.clientX, event.clientY) ?? position, origin: selectedShape })
                    }
                  />
                )
              })}
            {showHandles && selectedShape?.points?.map(([px, py], index) => (
              <span
                key={index}
                className="ap-handle ap-vertex-handle"
                style={{ left: `${px}%`, top: `${py}%` }}
                onPointerDown={(event) =>
                  beginDrag(event, { kind: 'vertex', trackId: selectedTrack.id, index, start: toPercent(event.clientX, event.clientY) ?? { x: px, y: py }, origin: selectedShape })
                }
              />
            ))}
          </div>
        )}
        {working && <div className="ap-video-busy">{working}</div>}
      </div>

      <div className="ap-video-controls">
        <button type="button" className="ap-icon-btn" onClick={() => seek(0)} aria-label="Go to start">
          <SkipBack size={15} />
        </button>
        <button type="button" className="ap-icon-btn" onClick={() => stepFrames(-1)} aria-label="Previous frame" title="Previous frame (←)">
          <ChevronLeft size={16} />
        </button>
        <button type="button" className="ap-icon-btn primary" onClick={togglePlay} aria-label={playing ? 'Pause' : 'Play'} title="Play / pause (Space)">
          {playing ? <Pause size={16} /> : <Play size={16} />}
        </button>
        <button type="button" className="ap-icon-btn" onClick={() => stepFrames(1)} aria-label="Next frame" title="Next frame (→)">
          <ChevronRight size={16} />
        </button>
        <button type="button" className="ap-icon-btn" onClick={() => seek(durationMs)} aria-label="Go to end">
          <SkipForward size={15} />
        </button>
        <span className="ap-clock" aria-live="off">
          {formatClock(currentTimeMs)} / {formatClock(durationMs)}
          <em>
            frame {frameNumber} / {totalFrames}
          </em>
        </span>

        <span className="ap-controls-sep" />

        <button type="button" className="ap-chip-btn" disabled={!selectedTrack || !baseShape} onClick={setKeyframeHere} title="Store the current shape as a keyframe (K)">
          <Diamond size={13} />
          {selectedKeyframe ? 'Update keyframe' : 'Add keyframe'}
        </button>
        <button type="button" className="ap-chip-btn" disabled={!selectedTrack} onClick={markGone} title="Hide the object from this frame until its next keyframe">
          <EyeOff size={13} />
          Mark gone
        </button>
        <button type="button" className="ap-chip-btn" disabled={!selectedKeyframe} onClick={deleteKeyframe} title="Delete keyframe at this frame (Delete)">
          <Trash2 size={13} />
          Delete keyframe
        </button>
        <span className="ap-controls-sep" />
        <label className="ap-inline-field" title="How far to follow the object with the visual tracker">
          Track
          <input
            type="number"
            min={0.5}
            max={30}
            step={0.5}
            value={trackSeconds}
            onChange={(event) => setTrackSeconds(Math.max(0.5, Number(event.target.value) || 0.5))}
            aria-label="Tracking duration in seconds"
          />
          s
        </label>
        <button
          type="button"
          className="ap-chip-btn accent"
          disabled={!selectedTrack || !selectedShape || Boolean(working)}
          onClick={() => void trackForward()}
          title="Follow the selected object forward with OpenCV tracking"
        >
          <Footprints size={13} />
          Track forward
        </button>
        <button type="button" className="ap-chip-btn danger" disabled={!selectedTrack} onClick={deleteTrack}>
          <Trash2 size={13} />
          Delete object
        </button>
      </div>

      <VideoTimeline
        tracks={tracks}
        colors={colors}
        durationMs={durationMs}
        currentTimeMs={currentTimeMs}
        selectedTrackId={selectedTrackId}
        onSeek={(timeMs) => {
          pause()
          seek(timeMs)
        }}
        onSelectTrack={onSelectTrack}
      />
    </div>
  )
}
