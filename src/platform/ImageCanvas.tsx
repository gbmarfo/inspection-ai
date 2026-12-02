import { useCallback, useEffect, useMemo, useRef } from 'react'
import {
  Annotorious,
  OpenSeadragonAnnotationPopup,
  OpenSeadragonAnnotator,
  OpenSeadragonViewer,
  UserSelectAction,
  useAnnotator,
  useViewer,
  type AnnotoriousImageAnnotator,
  type DrawingStyle,
  type ImageAnnotation,
  type PopupProps,
} from '@annotorious/react'
import type { AnnotationState } from '@annotorious/react'
import '@annotorious/react/annotorious-react.css'
import '@annotorious/openseadragon/annotorious-openseadragon.css'
import type OpenSeadragon from 'openseadragon'
import { Trash2 } from 'lucide-react'
import {
  AnnotationEditListener,
  AnnotationSync,
  InteractiveSegmentListener,
  LabelOverlay,
  SegmentOverlay,
  SelectionSync,
  ZoomControls,
  contentSize,
  type AnnotationUpdatePatch,
} from '../components/ImageViewer'
import { AnnotationToolbar, type AnnotationMode } from '../components/AnnotationToolbar'
import { annotationToBox, boxesToAnnotations, getBodyValue, labelsVisibleFilter } from '../utils/annotations'
import type { BoundingBox } from '../types'
import { colorOf, labelColors, type SegmentClick } from './labels'
import type { SegmentResult } from './api'
import type { PlatformLabel } from './types'

export type SelectRequest = { id: string; nonce: number }

type Props = {
  imageId: string
  src: string
  boxes: BoundingBox[]
  labels: PlatformLabel[]
  activeLabel: string
  modes: AnnotationMode[]
  mode: AnnotationMode
  onModeChange: (mode: AnnotationMode) => void
  showLabels: boolean
  revision: number
  selectRequest: SelectRequest | null
  onCreateBox: (box: BoundingBox) => void | Promise<void>
  onUpdateBox: (annotationId: string, patch: AnnotationUpdatePatch) => void | Promise<void>
  onDeleteBox: (annotationId: string) => void | Promise<void>
  segment: {
    clicks: SegmentClick[]
    preview: SegmentResult | null
    busy: boolean
    error: string | null
    addClick: (click: SegmentClick) => void
    undo: () => void
    clear: () => void
  }
  onAcceptSegment: (preview: SegmentResult) => void | Promise<void>
}

function tagBodies(annotationId: string, label: string) {
  return [
    { id: `${annotationId}-class`, annotation: annotationId, purpose: 'tagging' as const, value: label },
    { id: `${annotationId}-severity`, annotation: annotationId, purpose: 'describing' as const, value: 'Low' },
    {
      id: `${annotationId}-meta`,
      annotation: annotationId,
      purpose: 'commenting' as const,
      value: JSON.stringify({ aiGenerated: false, faultHighlight: false }),
    },
  ]
}

function PlatformCreateListener({
  activeLabel,
  enabled,
  onCreateBox,
}: {
  activeLabel: string
  enabled: boolean
  onCreateBox: (box: BoundingBox) => void | Promise<void>
}) {
  const anno = useAnnotator<AnnotoriousImageAnnotator>()
  const viewer = useViewer()

  useEffect(() => {
    if (!anno || !viewer || !enabled) return

    const handleCreate = (annotation: ImageAnnotation) => {
      const size = contentSize(viewer)
      if (!size) return
      const enriched = { ...annotation, bodies: tagBodies(annotation.id, activeLabel) }
      anno.updateAnnotation(enriched)
      const box = annotationToBox(enriched, size.width, size.height)
      if (box) {
        void onCreateBox({
          ...box,
          label: activeLabel,
          classification: activeLabel,
          severity: 'Low',
          status: 'info',
          aiGenerated: false,
        })
      }
    }

    anno.on('createAnnotation', handleCreate)
    return () => anno.off('createAnnotation', handleCreate)
  }, [anno, viewer, enabled, activeLabel, onCreateBox])

  return null
}

function ExternalSync({
  boxes,
  revision,
  selectRequest,
}: {
  boxes: BoundingBox[]
  revision: number
  selectRequest: SelectRequest | null
}) {
  const anno = useAnnotator<AnnotoriousImageAnnotator>()
  const viewer = useViewer()
  const boxesRef = useRef(boxes)
  boxesRef.current = boxes
  const firstRevision = useRef(revision)

  useEffect(() => {
    if (!anno || !viewer || revision === firstRevision.current) return
    const size = contentSize(viewer)
    if (!size) return
    anno.cancelSelected()
    anno.setAnnotations(boxesToAnnotations(boxesRef.current, size.width, size.height), true)
  }, [anno, viewer, revision])

  useEffect(() => {
    if (!anno || !selectRequest) return
    if (anno.getAnnotationById(selectRequest.id)) anno.setSelected(selectRequest.id)
  }, [anno, selectRequest])

  return null
}

function DeleteKeyListener({ onDelete }: { onDelete: (annotationId: string) => void | Promise<void> }) {
  const anno = useAnnotator<AnnotoriousImageAnnotator>()

  useEffect(() => {
    if (!anno) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Delete' && event.key !== 'Backspace') return
      const target = event.target as HTMLElement | null
      if (target && /^(INPUT|SELECT|TEXTAREA)$/.test(target.tagName)) return
      const selected = anno.getSelected()[0]
      if (!selected) return
      event.preventDefault()
      anno.removeAnnotation(selected.id)
      void onDelete(selected.id)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [anno, onDelete])

  return null
}

function LabelPopup({
  annotation,
  labels,
  fallbackLabel,
  onChangeLabel,
  onDelete,
}: PopupProps & {
  labels: PlatformLabel[]
  fallbackLabel: string
  onChangeLabel: (annotationId: string, label: string) => void | Promise<void>
  onDelete: (annotationId: string) => void | Promise<void>
}) {
  const anno = useAnnotator<AnnotoriousImageAnnotator>()
  const current = anno?.getAnnotationById?.(annotation.id) ?? annotation
  const value = getBodyValue(current, 'tagging') ?? fallbackLabel
  const colors = labelColors(labels)
  const names = labels.some((label) => label.name === value) ? labels.map((label) => label.name) : [value, ...labels.map((label) => label.name)]

  const change = (next: string) => {
    const body = current.bodies?.find((candidate) => candidate.purpose === 'tagging')
    if (body) anno.updateAnnotation({ ...current, bodies: current.bodies.map((entry) => (entry === body ? { ...body, value: next } : entry)) })
    void onChangeLabel(annotation.id, next)
    anno.cancelSelected()
  }

  return (
    <div className="ap-popup">
      <span className="ap-popup-title" style={{ backgroundColor: colorOf(colors, value) }}>
        {value}
      </span>
      <select value={value} onChange={(event) => change(event.target.value)} aria-label="Annotation label">
        {names.map((name) => (
          <option key={name} value={name}>
            {name}
          </option>
        ))}
      </select>
      <button
        type="button"
        className="ap-icon-btn danger"
        aria-label="Delete annotation"
        onClick={() => {
          anno.removeAnnotation(annotation.id)
          void onDelete(annotation.id)
        }}
      >
        <Trash2 size={15} />
      </button>
    </div>
  )
}

export function ImageCanvas({
  imageId,
  src,
  boxes,
  labels,
  activeLabel,
  modes,
  mode,
  onModeChange,
  showLabels,
  revision,
  selectRequest,
  onCreateBox,
  onUpdateBox,
  onDeleteBox,
  segment,
  onAcceptSegment,
}: Props) {
  const colors = useMemo(() => labelColors(labels), [labels])
  const drawingEnabled = mode === 'rectangle' || mode === 'polygon'

  const style = useCallback(
    (annotation: ImageAnnotation, state?: AnnotationState): DrawingStyle => {
      const color = colorOf(colors, getBodyValue(annotation, 'tagging')) as `#${string}`
      return {
        stroke: color,
        strokeWidth: state?.selected ? 3 : 2,
        strokeOpacity: 1,
        fill: color,
        fillOpacity: state?.selected ? 0.3 : 0.1,
      }
    },
    [colors],
  )
  const colorFor = useCallback(
    (annotation: ImageAnnotation) => colorOf(colors, getBodyValue(annotation, 'tagging')),
    [colors],
  )

  const osdOptions = useMemo(
    () =>
      ({
        tileSources: { type: 'image', url: src },
        showNavigationControl: false,
        showNavigator: false,
        gestureSettingsMouse: { clickToZoom: false, dblClickToZoom: true },
        minZoomImageRatio: 0.8,
        maxZoomPixelRatio: 6,
        visibilityRatio: 1,
        constrainDuringPan: true,
        animationTime: 0.3,
      }) as OpenSeadragon.Options,
    [src],
  )

  const filter = useMemo(() => labelsVisibleFilter(showLabels), [showLabels])

  return (
    <div className="ap-canvas">
      <AnnotationToolbar
        mode={mode}
        modes={modes}
        onModeChange={onModeChange}
        segmentBusy={segment.busy}
        segmentClickCount={segment.clicks.length}
        canAcceptSegment={Boolean(segment.preview?.points?.length)}
        onAcceptSegment={() => segment.preview && void onAcceptSegment(segment.preview)}
        onUndoSegmentClick={segment.undo}
        onClearSegment={segment.clear}
      />
      {mode === 'segment' && (
        <p className="segment-mode-banner">
          Click the object to include it, right-click (or Shift+click) to exclude background, then Accept.
          {segment.preview?.engine ? ` Engine: ${segment.preview.engine}.` : ''}
        </p>
      )}
      {segment.error && <p className="segment-mode-error">{segment.error}</p>}

      <div className={`image-stage${drawingEnabled ? ' drawing-mode' : ''}${mode === 'segment' ? ' segment-mode' : ''}`}>
        <Annotorious key={imageId}>
          <OpenSeadragonAnnotator
            drawingEnabled={drawingEnabled}
            drawingMode={mode === 'polygon' ? 'click' : 'drag'}
            tool={mode === 'polygon' ? 'polygon' : 'rectangle'}
            userSelectAction={mode === 'segment' ? UserSelectAction.NONE : UserSelectAction.EDIT}
            style={style}
            filter={filter}
          >
            <OpenSeadragonViewer className="osd-viewer" options={osdOptions} />
            <OpenSeadragonAnnotationPopup
              arrow={false}
              popup={(props) => (
                <LabelPopup
                  {...props}
                  labels={labels}
                  fallbackLabel={boxes.find((box) => box.id === props.annotation.id)?.classification ?? activeLabel}
                  onChangeLabel={(annotationId, label) =>
                    onUpdateBox(annotationId, { classification: label, label })
                  }
                  onDelete={onDeleteBox}
                />
              )}
            />
            <LabelOverlay boxes={boxes} showLabels={showLabels} colorFor={colorFor} />
            <AnnotationSync boxes={boxes} imageId={imageId} />
            <ExternalSync boxes={boxes} revision={revision} selectRequest={selectRequest} />
            <SelectionSync mode={mode} />
            <PlatformCreateListener activeLabel={activeLabel} enabled={drawingEnabled} onCreateBox={onCreateBox} />
            <AnnotationEditListener
              imageId={imageId}
              onUpdateBox={(_, annotationId, patch) => onUpdateBox(annotationId, patch)}
            />
            <DeleteKeyListener onDelete={onDeleteBox} />
            <InteractiveSegmentListener enabled={mode === 'segment'} onSegmentClick={segment.addClick} />
            {mode === 'segment' && (
              <SegmentOverlay clicks={segment.clicks} preview={segment.preview} />
            )}
            <ZoomControls />
          </OpenSeadragonAnnotator>
        </Annotorious>
      </div>
    </div>
  )
}
