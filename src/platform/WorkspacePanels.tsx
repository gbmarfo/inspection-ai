import { useEffect, useState } from 'react'
import { Plus, Sparkles, Trash2, Wand2 } from 'lucide-react'
import { colorOf } from './labels'
import { LabelDot } from './shared'
import type { DetectionModel, PlatformLabel } from './types'

export function LabelPanel({
  labels,
  activeLabel,
  counts,
  onSelect,
  onAddLabel,
}: {
  labels: PlatformLabel[]
  activeLabel: string
  counts: Map<string, number>
  onSelect: (name: string) => void
  onAddLabel: (name: string) => Promise<void>
}) {
  const [draft, setDraft] = useState('')
  const [adding, setAdding] = useState(false)

  const submit = async () => {
    const name = draft.trim()
    if (!name || adding) return
    setAdding(true)
    try {
      await onAddLabel(name)
      setDraft('')
    } finally {
      setAdding(false)
    }
  }

  return (
    <section className="ap-panel" aria-label="Labels">
      <h3>Labels</h3>
      {labels.length === 0 && <p className="ap-muted">Add a label to start annotating.</p>}
      <ul className="ap-label-list">
        {labels.map((label, index) => (
          <li key={label.id}>
            <button
              type="button"
              className={`ap-label-btn${label.name === activeLabel ? ' active' : ''}`}
              onClick={() => onSelect(label.name)}
              aria-pressed={label.name === activeLabel}
              style={label.name === activeLabel ? { borderColor: label.color } : undefined}
            >
              <LabelDot color={label.color} />
              <span className="ap-label-name">{label.name}</span>
              <span className="ap-label-count">{counts.get(label.name.toLowerCase()) ?? 0}</span>
              {index < 9 && <kbd>{index + 1}</kbd>}
            </button>
          </li>
        ))}
      </ul>
      <form
        className="ap-inline-form"
        onSubmit={(event) => {
          event.preventDefault()
          void submit()
        }}
      >
        <input
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          placeholder="New label"
          aria-label="New label name"
        />
        <button type="submit" className="ap-icon-btn" disabled={!draft.trim() || adding} aria-label="Add label">
          <Plus size={15} />
        </button>
      </form>
    </section>
  )
}

export type ObjectEntry = {
  id: string
  label: string
  kind: 'box' | 'polygon'
  ai: boolean
  detail: string
  active: boolean
}

export function ObjectsPanel({
  title,
  entries,
  labels,
  selectedId,
  onSelect,
  onRelabel,
  onDelete,
}: {
  title: string
  entries: ObjectEntry[]
  labels: PlatformLabel[]
  selectedId: string | null
  onSelect: (id: string) => void
  onRelabel: (id: string, label: string) => void
  onDelete: (id: string) => void
}) {
  const colors = new Map(labels.map((label) => [label.name.toLowerCase(), label.color]))
  return (
    <section className="ap-panel ap-objects" aria-label={title}>
      <h3>
        {title} <span className="ap-count">{entries.length}</span>
      </h3>
      {entries.length === 0 && <p className="ap-muted">Nothing annotated yet.</p>}
      <ul className="ap-object-list">
        {entries.map((entry) => {
          const known = labels.some((label) => label.name === entry.label)
          return (
            <li
              key={entry.id}
              className={`ap-object${entry.id === selectedId ? ' selected' : ''}${entry.active ? '' : ' dim'}`}
            >
              <button type="button" className="ap-object-main" onClick={() => onSelect(entry.id)}>
                <LabelDot color={colorOf(colors, entry.label)} />
                <span className="ap-object-kind">{entry.kind === 'polygon' ? 'Polygon' : 'Box'}</span>
                {entry.ai && <span className="ap-ai-tag">AI</span>}
                <span className="ap-object-detail">{entry.detail}</span>
              </button>
              <select
                value={entry.label}
                onChange={(event) => onRelabel(entry.id, event.target.value)}
                aria-label="Object label"
              >
                {!known && <option value={entry.label}>{entry.label}</option>}
                {labels.map((label) => (
                  <option key={label.id} value={label.name}>
                    {label.name}
                  </option>
                ))}
              </select>
              <button type="button" className="ap-icon-btn danger" onClick={() => onDelete(entry.id)} aria-label="Delete object">
                <Trash2 size={14} />
              </button>
            </li>
          )
        })}
      </ul>
    </section>
  )
}

export function AiPanel({
  models,
  modelsAvailable,
  isVideo,
  busy,
  onRun,
}: {
  models: DetectionModel[]
  modelsAvailable: boolean
  isVideo: boolean
  busy: boolean
  onRun: (options: { modelId: string; confidence: number; sampleFps: number }) => void
}) {
  const [modelId, setModelId] = useState('')
  const [confidence, setConfidence] = useState(0.35)
  const [sampleFps, setSampleFps] = useState(2)

  useEffect(() => {
    if (!modelId && models.length) setModelId(models[0].id)
  }, [models, modelId])

  return (
    <section className="ap-panel" aria-label="AI assist">
      <h3>
        <Sparkles size={14} /> AI assist
      </h3>
      {!modelsAvailable ? (
        <p className="ap-muted">Install the backend `ultralytics` package to enable model pre-labeling.</p>
      ) : (
        <>
          <label className="ap-field">
            Model
            <select value={modelId} onChange={(event) => setModelId(event.target.value)}>
              {models.map((model) => (
                <option key={model.id} value={model.id}>
                  {model.name}
                </option>
              ))}
            </select>
          </label>
          <label className="ap-field">
            Confidence {Math.round(confidence * 100)}%
            <input
              type="range"
              min={0.05}
              max={0.95}
              step={0.05}
              value={confidence}
              onChange={(event) => setConfidence(Number(event.target.value))}
            />
          </label>
          {isVideo && (
            <label className="ap-field">
              Sample rate {sampleFps} fps
              <input
                type="range"
                min={0.5}
                max={10}
                step={0.5}
                value={sampleFps}
                onChange={(event) => setSampleFps(Number(event.target.value))}
              />
            </label>
          )}
          <button
            type="button"
            className="ap-btn primary block"
            disabled={busy || !modelId}
            onClick={() => onRun({ modelId, confidence, sampleFps })}
          >
            <Wand2 size={15} />
            {busy ? 'Detecting…' : isVideo ? 'Auto-detect and track objects' : 'Pre-label with model'}
          </button>
          <p className="ap-muted">
            {isVideo
              ? 'Detections on sampled frames are linked into tracks. Existing AI tracks are replaced; your manual work is kept.'
              : 'Replaces earlier AI boxes on this image. Manual annotations are kept.'}
          </p>
        </>
      )}
    </section>
  )
}
