import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ArrowLeft, Check, ChevronLeft, ChevronRight } from 'lucide-react'
import { api, errorMessage } from '../api/client'
import type { AnnotationMode } from '../components/AnnotationToolbar'
import type { AnnotationUpdatePatch } from '../components/ImageViewer'
import type { BoundingBox, InspectionImage } from '../types'
import { platformApi, type SegmentResult } from './api'
import { ImageCanvas, type SelectRequest } from './ImageCanvas'
import { useSegmentSession } from './hooks'
import { Notice, StatusPill } from './shared'
import { groupTracks, newId, shapeAt } from './tracks'
import {
  ITEM_STATUSES,
  STATUS_LABELS,
  type DetectionModel,
  type ItemStatus,
  type PlatformItem,
  type PlatformItemSummary,
  type PlatformProject,
} from './types'
import { VideoCanvas, type SeekRequest } from './VideoCanvas'
import { AiPanel, LabelPanel, ObjectsPanel, type ObjectEntry } from './WorkspacePanels'

type Props = {
  project: PlatformProject
  items: PlatformItemSummary[]
  itemId: string
  onBack: () => void
  onOpenItem: (itemId: string) => void
  onProjectChanged: () => void
}

type Message = { tone: 'info' | 'error' | 'success'; text: string }

function modesFor(taskType: PlatformProject['taskType']): AnnotationMode[] {
  if (taskType === 'detection') return ['select', 'rectangle']
  if (taskType === 'segmentation') return ['select', 'polygon', 'segment']
  return ['select', 'rectangle', 'polygon', 'segment']
}

export function Workspace({ project, items, itemId, onBack, onOpenItem, onProjectChanged }: Props) {
  const [item, setItem] = useState<PlatformItem | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [message, setMessage] = useState<Message | null>(null)
  const [mode, setMode] = useState<AnnotationMode>('select')
  const [activeLabel, setActiveLabel] = useState('')
  const [showLabels, setShowLabels] = useState(true)
  const [revision, setRevision] = useState(0)
  const [selectRequest, setSelectRequest] = useState<SelectRequest | null>(null)
  const [selectedTrackId, setSelectedTrackId] = useState<string | null>(null)
  const [seekRequest, setSeekRequest] = useState<SeekRequest | null>(null)
  const [timeMs, setTimeMs] = useState(0)
  const [models, setModels] = useState<{ available: boolean; models: DetectionModel[] }>({ available: true, models: [] })
  const [aiBusy, setAiBusy] = useState(false)
  const queueRef = useRef<Promise<unknown>>(Promise.resolve())
  const itemIdRef = useRef(itemId)
  itemIdRef.current = itemId

  const isVideo = item?.mediaType === 'video'
  const modes = useMemo(() => modesFor(project.taskType), [project.taskType])
  const position = items.findIndex((candidate) => candidate.id === itemId)

  useEffect(() => {
    platformApi.listModels().then(setModels).catch(() => undefined)
  }, [])

  useEffect(() => {
    let cancelled = false
    setItem(null)
    setLoadError(null)
    setMessage(null)
    setMode('select')
    setSelectedTrackId(null)
    setSelectRequest(null)
    setTimeMs(0)
    setRevision(0)
    platformApi
      .getItem(itemId)
      .then((loaded) => !cancelled && setItem(loaded))
      .catch((err) => !cancelled && setLoadError(errorMessage(err, 'Could not load this item')))
    return () => {
      cancelled = true
    }
  }, [itemId])

  useEffect(() => {
    if (!modes.includes(mode)) setMode('select')
  }, [modes, mode])

  useEffect(() => {
    if (!project.labels.some((label) => label.name === activeLabel)) {
      setActiveLabel(project.labels[0]?.name ?? '')
    }
  }, [project.labels, activeLabel])

  const applyImage = useCallback((image: InspectionImage) => {
    setItem((current) =>
      current && current.id === image.id
        ? {
            ...current,
            ...image,
            workflowStatus: current.workflowStatus === 'todo' ? 'in_progress' : current.workflowStatus,
          }
        : current,
    )
  }, [])

  const enqueue = useCallback(
    (task: () => Promise<InspectionImage>, failure: string, bumpRevision = false) => {
      const run = queueRef.current
        .then(task)
        .then((image) => {
          applyImage(image)
          if (bumpRevision) setRevision((value) => value + 1)
        })
        .catch((err) => setMessage({ tone: 'error', text: errorMessage(err, failure) }))
      queueRef.current = run
      return run
    },
    [applyImage],
  )

  const imageId = item?.id ?? itemId
  const createBox = useCallback(
    (box: BoundingBox) => enqueue(() => platformApi.createAnnotation(imageId, box), 'Could not save annotation'),
    [enqueue, imageId],
  )
  const updateBox = useCallback(
    (annotationId: string, patch: AnnotationUpdatePatch) =>
      enqueue(() => platformApi.updateAnnotation(imageId, annotationId, patch), 'Could not update annotation'),
    [enqueue, imageId],
  )
  const deleteBox = useCallback(
    (annotationId: string) =>
      enqueue(() => platformApi.deleteAnnotation(imageId, annotationId), 'Could not delete annotation'),
    [enqueue, imageId],
  )

  const imageSegment = useSegmentSession(
    (clicks, previousPoints) => api.interactiveSegment(imageId, { clicks, previousPoints }) as Promise<SegmentResult>,
    `${imageId}:${mode}`,
  )

  const acceptImageSegment = async (preview: SegmentResult) => {
    await createBox({
      id: newId('seg'),
      label: activeLabel,
      classification: activeLabel,
      severity: 'Low',
      status: 'info',
      x: preview.x,
      y: preview.y,
      width: preview.width,
      height: preview.height,
      points: preview.points,
      aiGenerated: true,
    })
    setRevision((value) => value + 1)
    imageSegment.clear()
    setMode('select')
  }

  const addLabel = async (name: string) => {
    try {
      const created = await platformApi.addLabel(project.id, name)
      onProjectChanged()
      setActiveLabel(created.name)
    } catch (err) {
      setMessage({ tone: 'error', text: errorMessage(err, 'Could not add label') })
    }
  }

  const runAutoAnnotate = async (options: { modelId: string; confidence: number; sampleFps: number }) => {
    if (!item || aiBusy) return
    setAiBusy(true)
    setMessage({ tone: 'info', text: isVideo ? 'Detecting objects on sampled frames…' : 'Running model…' })
    try {
      const result = await platformApi.autoAnnotate(item.id, { ...options, createLabels: true, replaceAi: true })
      applyImage(result.item)
      setRevision((value) => value + 1)
      setSelectedTrackId(null)
      onProjectChanged()
      const summary = isVideo
        ? `Created ${result.tracks ?? 0} tracks from ${result.sampledFrames ?? 0} sampled frames.`
        : `Added ${result.created ?? 0} objects.`
      const skipped = result.skipped ? ` ${result.skipped} detections skipped (label not in project).` : ''
      setMessage({ tone: 'success', text: summary + skipped })
    } catch (err) {
      setMessage({ tone: 'error', text: errorMessage(err, 'Auto-annotation failed') })
    } finally {
      setAiBusy(false)
    }
  }

  const changeStatus = async (status: ItemStatus) => {
    try {
      const updated = await platformApi.setItemStatus(itemId, status)
      setItem((current) => (current ? { ...current, workflowStatus: updated.workflowStatus } : current))
      onProjectChanged()
    } catch (err) {
      setMessage({ tone: 'error', text: errorMessage(err, 'Could not update status') })
    }
  }

  const goTo = useCallback(
    (offset: number) => {
      if (!items.length || position < 0) return
      onOpenItem(items[(position + offset + items.length) % items.length].id)
    },
    [items, position, onOpenItem],
  )

  const finishAndNext = async () => {
    await changeStatus('done')
    if (items.length > 1) goTo(1)
  }

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null
      if (target && /^(INPUT|SELECT|TEXTAREA)$/.test(target.tagName)) return
      if (event.ctrlKey || event.metaKey || event.altKey) return
      const digit = Number(event.key)
      if (digit >= 1 && digit <= 9 && project.labels[digit - 1]) {
        setActiveLabel(project.labels[digit - 1].name)
        return
      }
      const shortcut: Record<string, AnnotationMode> = { v: 'select', b: 'rectangle', p: 'polygon', s: 'segment' }
      const next = shortcut[event.key.toLowerCase()]
      if (next && modes.includes(next)) setMode(next)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [project.labels, modes])

  const labelCounts = useMemo(() => {
    const counts = new Map<string, number>()
    if (!item) return counts
    const seen = new Set<string>()
    for (const box of item.boxes) {
      const key = box.trackId ?? box.id
      if (seen.has(key)) continue
      seen.add(key)
      const name = (box.classification ?? box.label).toLowerCase()
      counts.set(name, (counts.get(name) ?? 0) + 1)
    }
    return counts
  }, [item])

  const tracks = useMemo(() => (item && isVideo ? groupTracks(item.boxes) : []), [item, isVideo])

  const entries: ObjectEntry[] = useMemo(() => {
    if (!item) return []
    if (isVideo) {
      return tracks.map((track) => {
        const first = (track.keyframes[0].timestampMs ?? 0) / 1000
        const last = (track.keyframes[track.keyframes.length - 1].timestampMs ?? 0) / 1000
        return {
          id: track.id,
          label: track.label,
          kind: track.keyframes.some((frame) => frame.points) ? 'polygon' : 'box',
          ai: track.keyframes.some((frame) => frame.aiGenerated),
          detail: `${track.keyframes.length} kf · ${first.toFixed(1)}–${last.toFixed(1)}s`,
          active: Boolean(shapeAt(track.keyframes, timeMs)),
        }
      })
    }
    return item.boxes.map((box, index) => ({
      id: box.id,
      label: box.classification ?? box.label,
      kind: box.points && box.points.length >= 3 ? 'polygon' : 'box',
      ai: Boolean(box.aiGenerated),
      detail: `#${index + 1}${box.confidence != null ? ` · ${Math.round(box.confidence * 100)}%` : ''}`,
      active: true,
    }))
  }, [item, isVideo, tracks, timeMs])

  const selectEntry = (id: string) => {
    if (isVideo) {
      setSelectedTrackId(id)
      const track = tracks.find((candidate) => candidate.id === id)
      if (track && !shapeAt(track.keyframes, timeMs)) {
        setSeekRequest({ timeMs: track.keyframes[0].timestampMs ?? 0, nonce: Date.now() })
      }
    } else {
      setSelectRequest({ id, nonce: Date.now() })
    }
  }

  const relabelEntry = (id: string, label: string) => {
    if (!item) return
    if (isVideo) {
      void enqueue(() => platformApi.renameTrack(item.id, id, label), 'Could not change label')
    } else {
      void enqueue(
        () => platformApi.updateAnnotation(item.id, id, { classification: label, label }),
        'Could not change label',
        true,
      )
    }
  }

  const deleteEntry = (id: string) => {
    if (!item) return
    if (isVideo) {
      if (selectedTrackId === id) setSelectedTrackId(null)
      void enqueue(() => platformApi.deleteTrack(item.id, id), 'Could not delete object')
    } else {
      void enqueue(() => platformApi.deleteAnnotation(item.id, id), 'Could not delete annotation', true)
    }
  }

  const handleVideoItemChange = useCallback(
    (image: InspectionImage) => {
      applyImage(image)
    },
    [applyImage],
  )

  const status = item?.workflowStatus ?? items[position]?.status ?? 'todo'

  return (
    <div className="ap-workspace">
      <header className="ap-workspace-header">
        <button type="button" className="ap-btn ghost" onClick={onBack}>
          <ArrowLeft size={15} />
          {project.name}
        </button>
        <div className="ap-workspace-title">
          <strong>{item?.name ?? items[position]?.name ?? 'Loading…'}</strong>
          {position >= 0 && (
            <span>
              {position + 1} / {items.length}
            </span>
          )}
          <StatusPill status={status} />
        </div>
        <div className="ap-workspace-actions">
          <label className="ap-toggle">
            <input type="checkbox" checked={showLabels} onChange={() => setShowLabels((value) => !value)} />
            Show labels
          </label>
          <label className="ap-inline-field">
            Status
            <select value={status} onChange={(event) => void changeStatus(event.target.value as ItemStatus)}>
              {ITEM_STATUSES.map((option) => (
                <option key={option} value={option}>
                  {STATUS_LABELS[option]}
                </option>
              ))}
            </select>
          </label>
          <button type="button" className="ap-icon-btn" onClick={() => goTo(-1)} aria-label="Previous item" disabled={items.length < 2}>
            <ChevronLeft size={16} />
          </button>
          <button type="button" className="ap-icon-btn" onClick={() => goTo(1)} aria-label="Next item" disabled={items.length < 2}>
            <ChevronRight size={16} />
          </button>
          <button type="button" className="ap-btn primary" onClick={() => void finishAndNext()} disabled={!item}>
            <Check size={15} />
            Done{items.length > 1 ? ' & next' : ''}
          </button>
        </div>
      </header>

      {message && (
        <div className="ap-workspace-notice">
          <Notice tone={message.tone} onDismiss={() => setMessage(null)}>
            {message.text}
          </Notice>
        </div>
      )}

      <div className="ap-workspace-body">
        <aside className="ap-side left">
          <LabelPanel
            labels={project.labels}
            activeLabel={activeLabel}
            counts={labelCounts}
            onSelect={setActiveLabel}
            onAddLabel={addLabel}
          />
          <AiPanel
            models={models.models}
            modelsAvailable={models.available}
            isVideo={Boolean(isVideo)}
            busy={aiBusy}
            onRun={(options) => void runAutoAnnotate(options)}
          />
        </aside>

        <main className="ap-stage">
          {loadError && <Notice tone="error">{loadError}</Notice>}
          {!item && !loadError && <p className="ap-muted ap-center">Loading media…</p>}
          {item && !isVideo && (
            <ImageCanvas
              imageId={item.id}
              src={item.src}
              boxes={item.boxes}
              labels={project.labels}
              activeLabel={activeLabel}
              modes={modes}
              mode={mode}
              onModeChange={setMode}
              showLabels={showLabels}
              revision={revision}
              selectRequest={selectRequest}
              onCreateBox={createBox}
              onUpdateBox={updateBox}
              onDeleteBox={deleteBox}
              segment={imageSegment}
              onAcceptSegment={acceptImageSegment}
            />
          )}
          {item && isVideo && (
            <VideoCanvas
              item={item}
              labels={project.labels}
              activeLabel={activeLabel}
              modes={modes}
              mode={mode}
              onModeChange={setMode}
              showLabels={showLabels}
              selectedTrackId={selectedTrackId}
              onSelectTrack={setSelectedTrackId}
              seekRequest={seekRequest}
              onTimeChange={setTimeMs}
              onItemChange={handleVideoItemChange}
              onMessage={setMessage}
            />
          )}
        </main>

        <aside className="ap-side right">
          <ObjectsPanel
            title={isVideo ? 'Tracked objects' : 'Objects'}
            entries={entries}
            labels={project.labels}
            selectedId={isVideo ? selectedTrackId : (selectRequest?.id ?? null)}
            onSelect={selectEntry}
            onRelabel={relabelEntry}
            onDelete={deleteEntry}
          />
          <section className="ap-panel ap-help" aria-label="Shortcuts">
            <h3>Shortcuts</h3>
            <ul>
              <li><kbd>1-9</kbd> pick label</li>
              <li><kbd>V</kbd> <kbd>B</kbd> <kbd>P</kbd> <kbd>S</kbd> select, box, polygon, AI segment</li>
              {isVideo ? (
                <>
                  <li><kbd>Space</kbd> play / pause</li>
                  <li><kbd>←</kbd> <kbd>→</kbd> step frame (<kbd>Shift</kbd> = 10)</li>
                  <li><kbd>K</kbd> keyframe at this frame</li>
                  <li><kbd>Del</kbd> delete keyframe</li>
                </>
              ) : (
                <li><kbd>Del</kbd> delete selected shape</li>
              )}
            </ul>
          </section>
        </aside>
      </div>
    </div>
  )
}
