import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowLeft,
  Download,
  Film,
  ImagePlus,
  Library,
  Pencil,
  Plus,
  Search,
  Trash2,
  Upload,
} from 'lucide-react'
import { api, errorMessage } from '../api/client'
import type { InspectionImage } from '../types'
import { platformApi } from './api'
import { ProjectForm } from './ProjectsView'
import { useAsyncAction } from './hooks'
import { LabelDot, Modal, Notice, ProgressBar, StatusPill } from './shared'
import {
  EXPORT_FORMATS,
  ITEM_STATUSES,
  STATUS_LABELS,
  TASK_TYPE_LABELS,
  type ExportOptions,
  type ImportResult,
  type ItemStatus,
  type PlatformItemSummary,
  type PlatformLabel,
  type PlatformProject,
  type ProjectStats,
} from './types'

type Tab = 'items' | 'labels' | 'insights' | 'export'

const TABS: { id: Tab; label: string }[] = [
  { id: 'items', label: 'Items' },
  { id: 'labels', label: 'Labels' },
  { id: 'insights', label: 'Insights' },
  { id: 'export', label: 'Export & import' },
]

type Props = {
  project: PlatformProject
  items: PlatformItemSummary[]
  itemsLoading: boolean
  onBack: () => void
  onOpenItem: (itemId: string) => void
  onRefresh: () => Promise<void>
  onDeleted: () => void
}

function Thumbnail({ item }: { item: PlatformItemSummary }) {
  return item.mediaType === 'video' ? (
    <div className="ap-thumb">
      <video src={`${item.src}#t=0.1`} preload="metadata" muted playsInline />
      <span className="ap-thumb-badge">
        <Film size={12} /> Video
      </span>
    </div>
  ) : (
    <div className="ap-thumb">
      <img src={item.src} alt={item.name} loading="lazy" />
    </div>
  )
}

function ItemsTab({ project, items, itemsLoading, onOpenItem, onRefresh }: Pick<Props, 'project' | 'items' | 'itemsLoading' | 'onOpenItem' | 'onRefresh'>) {
  const [statusFilter, setStatusFilter] = useState<ItemStatus | 'all'>('all')
  const [mediaFilter, setMediaFilter] = useState<'all' | 'image' | 'video'>('all')
  const [query, setQuery] = useState('')
  const [notice, setNotice] = useState<{ tone: 'info' | 'error' | 'success'; text: string } | null>(null)
  const [libraryOpen, setLibraryOpen] = useState(false)
  const upload = useAsyncAction()
  const fileInput = useRef<HTMLInputElement>(null)

  const visible = useMemo(
    () =>
      items.filter(
        (item) =>
          (statusFilter === 'all' || item.status === statusFilter) &&
          (mediaFilter === 'all' || item.mediaType === mediaFilter) &&
          item.name.toLowerCase().includes(query.trim().toLowerCase()),
      ),
    [items, statusFilter, mediaFilter, query],
  )

  const handleFiles = async (files: FileList | null) => {
    if (!files || files.length === 0) return
    const result = await upload.run(async () => {
      const uploaded = await api.uploadImages(files, { runInference: false })
      const added = await platformApi.addItems(project.id, uploaded.map((image) => image.id))
      await onRefresh()
      return added
    }, 'Upload failed')
    if (result) setNotice({ tone: 'success', text: `Added ${result.added.length} item${result.added.length === 1 ? '' : 's'} to the project.` })
    if (fileInput.current) fileInput.current.value = ''
  }

  const remove = async (item: PlatformItemSummary) => {
    if (!window.confirm(`Remove "${item.name}" from this project? Its annotations stay with the media file.`)) return
    try {
      await platformApi.removeItem(item.id)
      await onRefresh()
    } catch (err) {
      setNotice({ tone: 'error', text: errorMessage(err, 'Could not remove item') })
    }
  }

  return (
    <div className="ap-tab">
      <div className="ap-toolbar">
        <div className="ap-search">
          <Search size={14} />
          <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search items" aria-label="Search items" />
        </div>
        <div className="ap-chip-row" role="group" aria-label="Filter by status">
          <button type="button" className={`ap-chip${statusFilter === 'all' ? ' active' : ''}`} onClick={() => setStatusFilter('all')}>
            All {items.length}
          </button>
          {ITEM_STATUSES.map((status) => (
            <button key={status} type="button" className={`ap-chip${statusFilter === status ? ' active' : ''}`} onClick={() => setStatusFilter(status)}>
              {STATUS_LABELS[status]} {project.statusCounts[status]}
            </button>
          ))}
        </div>
        <select value={mediaFilter} onChange={(event) => setMediaFilter(event.target.value as typeof mediaFilter)} aria-label="Filter by media type">
          <option value="all">Images and video</option>
          <option value="image">Images</option>
          <option value="video">Videos</option>
        </select>
        <span className="ap-toolbar-spacer" />
        <button type="button" className="ap-btn" onClick={() => setLibraryOpen(true)}>
          <Library size={15} />
          Add from library
        </button>
        <button type="button" className="ap-btn primary" disabled={upload.busy} onClick={() => fileInput.current?.click()}>
          <Upload size={15} />
          {upload.busy ? 'Uploading…' : 'Upload media'}
        </button>
        <input ref={fileInput} type="file" multiple accept="image/*,video/*" hidden onChange={(event) => void handleFiles(event.target.files)} aria-label="Upload images or videos" />
      </div>

      {upload.error && <Notice tone="error" onDismiss={() => upload.setError(null)}>{upload.error}</Notice>}
      {notice && <Notice tone={notice.tone} onDismiss={() => setNotice(null)}>{notice.text}</Notice>}
      {itemsLoading && items.length === 0 && <p className="ap-muted">Loading items…</p>}

      {!itemsLoading && items.length === 0 && (
        <div className="ap-empty">
          <ImagePlus size={32} />
          <h2>This project has no media</h2>
          <p>Upload images or videos, or reuse media already in the inspection library.</p>
        </div>
      )}
      {items.length > 0 && visible.length === 0 && <p className="ap-muted">No items match the current filters.</p>}

      <div className="ap-item-grid">
        {visible.map((item) => (
          <article key={item.id} className="ap-item-card">
            <button type="button" className="ap-item-open" onClick={() => onOpenItem(item.id)} aria-label={`Open ${item.name}`}>
              <Thumbnail item={item} />
            </button>
            <div className="ap-item-info">
              <strong title={item.name}>{item.name}</strong>
              <div className="ap-item-meta">
                <StatusPill status={item.status} />
                <span>
                  {item.objectCount} object{item.objectCount === 1 ? '' : 's'}
                  {item.polygonCount > 0 ? ` · ${item.polygonCount} poly` : ''}
                </span>
              </div>
            </div>
            <button type="button" className="ap-icon-btn danger ap-item-remove" onClick={() => void remove(item)} aria-label={`Remove ${item.name}`}>
              <Trash2 size={14} />
            </button>
          </article>
        ))}
      </div>

      {libraryOpen && (
        <LibraryPicker
          projectId={project.id}
          onClose={() => setLibraryOpen(false)}
          onAdded={async (count, skipped) => {
            setLibraryOpen(false)
            await onRefresh()
            setNotice({
              tone: skipped ? 'info' : 'success',
              text: `Added ${count} item${count === 1 ? '' : 's'}${skipped ? `, skipped ${skipped}` : ''}.`,
            })
          }}
        />
      )}
    </div>
  )
}

function LibraryPicker({
  projectId,
  onClose,
  onAdded,
}: {
  projectId: string
  onClose: () => void
  onAdded: (added: number, skipped: number) => void | Promise<void>
}) {
  const [images, setImages] = useState<InspectionImage[] | null>(null)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const action = useAsyncAction()

  useEffect(() => {
    let cancelled = false
    ;(async () => {
      const [all, projects] = await Promise.all([api.getImages(), platformApi.listProjects()])
      const lists = await Promise.all(projects.map((project) => platformApi.listItems(project.id)))
      const taken = new Set(lists.flat().map((item) => item.id))
      if (!cancelled) setImages(all.filter((image) => !taken.has(image.id)))
    })().catch((err) => {
      if (!cancelled) {
        action.setError(errorMessage(err, 'Could not load the library'))
        setImages([])
      }
    })
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const toggle = (id: string) =>
    setSelected((current) => {
      const next = new Set(current)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })

  const add = async () => {
    const result = await action.run(() => platformApi.addItems(projectId, Array.from(selected)), 'Could not add items')
    if (result) await onAdded(result.added.length, result.skipped.length)
  }

  return (
    <Modal title="Add media from the inspection library" onClose={onClose} wide>
      {action.error && <Notice tone="error">{action.error}</Notice>}
      {images === null && <p className="ap-muted">Loading library…</p>}
      {images && images.length === 0 && <p className="ap-muted">Every item in the library already belongs to a project.</p>}
      <div className="ap-library-grid">
        {images?.map((image) => (
          <label key={image.id} className={`ap-library-item${selected.has(image.id) ? ' selected' : ''}`}>
            <input type="checkbox" checked={selected.has(image.id)} onChange={() => toggle(image.id)} />
            {image.mediaType === 'video' ? <video src={`${image.src}#t=0.1`} preload="metadata" muted /> : <img src={image.src} alt={image.name} loading="lazy" />}
            <span>{image.name}</span>
            <em>{image.boxes.length} annotations</em>
          </label>
        ))}
      </div>
      <div className="ap-form-actions">
        <button type="button" className="ap-btn ghost" onClick={onClose}>
          Cancel
        </button>
        <button type="button" className="ap-btn primary" disabled={selected.size === 0 || action.busy} onClick={() => void add()}>
          Add {selected.size || ''} selected
        </button>
      </div>
    </Modal>
  )
}

function LabelsTab({ project, onRefresh }: Pick<Props, 'project' | 'onRefresh'>) {
  const [stats, setStats] = useState<ProjectStats | null>(null)
  const [draft, setDraft] = useState('')
  const [pendingDelete, setPendingDelete] = useState<PlatformLabel | null>(null)
  const [reassignTo, setReassignTo] = useState('')
  const action = useAsyncAction()

  const loadStats = useCallback(() => {
    platformApi.getStats(project.id).then(setStats).catch(() => undefined)
  }, [project.id])

  useEffect(loadStats, [loadStats, project.labels])

  const usage = (label: PlatformLabel) => stats?.labels.find((entry) => entry.label.toLowerCase() === label.name.toLowerCase())?.objects ?? 0

  const add = async () => {
    const name = draft.trim()
    if (!name) return
    const created = await action.run(() => platformApi.addLabel(project.id, name), 'Could not add label')
    if (created) {
      setDraft('')
      await onRefresh()
    }
  }

  const patch = async (label: PlatformLabel, change: Partial<{ name: string; color: string }>) => {
    await action.run(() => platformApi.updateLabel(label.id, change), 'Could not update label')
    await onRefresh()
  }

  const remove = async (label: PlatformLabel, options?: { reassignTo?: string; force?: boolean }) => {
    const done = await action.run(async () => {
      await platformApi.deleteLabel(label.id, options)
      return true
    }, 'Could not delete label')
    if (done) {
      setPendingDelete(null)
      await onRefresh()
    } else {
      setPendingDelete(label)
      setReassignTo(project.labels.find((candidate) => candidate.id !== label.id)?.id ?? '')
    }
  }

  return (
    <div className="ap-tab">
      {action.error && !pendingDelete && <Notice tone="error" onDismiss={() => action.setError(null)}>{action.error}</Notice>}
      <form
        className="ap-inline-form wide"
        onSubmit={(event) => {
          event.preventDefault()
          void add()
        }}
      >
        <input value={draft} onChange={(event) => setDraft(event.target.value)} placeholder="Add a label, e.g. pedestrian" aria-label="New label name" />
        <button type="submit" className="ap-btn primary" disabled={!draft.trim()}>
          <Plus size={15} />
          Add label
        </button>
      </form>

      <table className="ap-table">
        <thead>
          <tr>
            <th>Color</th>
            <th>Name</th>
            <th>Objects</th>
            <th aria-label="Actions" />
          </tr>
        </thead>
        <tbody>
          {project.labels.map((label) => (
            <tr key={label.id}>
              <td>
                <input type="color" value={label.color} aria-label={`Color for ${label.name}`} onChange={(event) => void patch(label, { color: event.target.value })} />
              </td>
              <td>
                <input
                  className="ap-plain-input"
                  defaultValue={label.name}
                  key={label.name}
                  aria-label={`Name of ${label.name}`}
                  onBlur={(event) => {
                    const next = event.target.value.trim()
                    if (next && next !== label.name) void patch(label, { name: next })
                    else event.target.value = label.name
                  }}
                  onKeyDown={(event) => event.key === 'Enter' && (event.target as HTMLInputElement).blur()}
                />
              </td>
              <td>{usage(label)}</td>
              <td>
                <button type="button" className="ap-icon-btn danger" onClick={() => void remove(label)} aria-label={`Delete ${label.name}`}>
                  <Trash2 size={14} />
                </button>
              </td>
            </tr>
          ))}
          {project.labels.length === 0 && (
            <tr>
              <td colSpan={4} className="ap-muted">
                No labels yet. Labels are created automatically when you pre-label with a model, or add one above.
              </td>
            </tr>
          )}
        </tbody>
      </table>

      {pendingDelete && (
        <Modal title={`Delete "${pendingDelete.name}"`} onClose={() => { setPendingDelete(null); action.setError(null) }}>
          <p>{action.error ?? 'This label is in use.'}</p>
          <label className="ap-field">
            Move its annotations to
            <select value={reassignTo} onChange={(event) => setReassignTo(event.target.value)}>
              {project.labels.filter((label) => label.id !== pendingDelete.id).map((label) => (
                <option key={label.id} value={label.id}>
                  {label.name}
                </option>
              ))}
            </select>
          </label>
          <div className="ap-form-actions">
            <button type="button" className="ap-btn danger" onClick={() => void remove(pendingDelete, { force: true })}>
              Delete label and annotations
            </button>
            <button type="button" className="ap-btn primary" disabled={!reassignTo} onClick={() => void remove(pendingDelete, { reassignTo })}>
              Reassign and delete
            </button>
          </div>
        </Modal>
      )}
    </div>
  )
}

function InsightsTab({ project }: Pick<Props, 'project'>) {
  const [stats, setStats] = useState<ProjectStats | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    platformApi.getStats(project.id).then(setStats).catch((err) => setError(errorMessage(err, 'Could not load insights')))
  }, [project.id, project.itemCount, project.progress])

  if (error) return <Notice tone="error">{error}</Notice>
  if (!stats) return <p className="ap-muted">Loading insights…</p>

  const maxObjects = Math.max(1, ...stats.labels.map((label) => label.objects))
  const cards: [string, string | number][] = [
    ['Items', stats.itemCount],
    ['Labeled items', `${stats.labeledItems} / ${stats.itemCount}`],
    ['Objects', stats.objectCount],
    ['Annotations', stats.annotationCount],
    ['Video keyframes', stats.keyframeCount],
    ['AI-generated', stats.aiGeneratedCount],
  ]

  return (
    <div className="ap-tab">
      <div className="ap-stat-cards">
        {cards.map(([label, value]) => (
          <div key={label} className="ap-stat-card">
            <span>{label}</span>
            <strong>{value}</strong>
          </div>
        ))}
      </div>
      <section className="ap-panel">
        <h3>Workflow</h3>
        <div className="ap-stacked" role="img" aria-label="Items by status">
          {ITEM_STATUSES.map((status) => (
            <span
              key={status}
              className={`ap-stacked-segment ap-status-${status}`}
              style={{ flexGrow: stats.statusCounts[status] }}
              title={`${STATUS_LABELS[status]}: ${stats.statusCounts[status]}`}
            />
          ))}
        </div>
        <div className="ap-legend">
          {ITEM_STATUSES.map((status) => (
            <span key={status} className={`ap-status ap-status-${status}`}>
              {STATUS_LABELS[status]} {stats.statusCounts[status]}
            </span>
          ))}
        </div>
      </section>
      <section className="ap-panel">
        <h3>Objects per label</h3>
        {stats.labels.length === 0 && <p className="ap-muted">No labels defined.</p>}
        {stats.labels.map((label) => (
          <div key={label.label} className="ap-bar-row">
            <span className="ap-bar-name">
              <LabelDot color={label.color} />
              {label.label}
            </span>
            <div className="ap-bar">
              <span style={{ width: `${(label.objects / maxObjects) * 100}%`, backgroundColor: label.color }} />
            </div>
            <span className="ap-bar-value">
              {label.objects} <em>({label.boxes} box · {label.polygons} poly)</em>
            </span>
          </div>
        ))}
      </section>
    </div>
  )
}

function ExportTab({ project, onRefresh }: Pick<Props, 'project' | 'onRefresh'>) {
  const [options, setOptions] = useState<ExportOptions>({
    format: 'coco',
    statuses: [],
    valPercent: 20,
    frameStep: 15,
    includeImages: true,
    includeEmpty: false,
  })
  const [notice, setNotice] = useState<{ tone: 'info' | 'error' | 'success'; text: string } | null>(null)
  const [importResult, setImportResult] = useState<ImportResult | null>(null)
  const [replace, setReplace] = useState(false)
  const exporter = useAsyncAction()
  const importer = useAsyncAction()
  const importInput = useRef<HTMLInputElement>(null)

  const toggleStatus = (status: ItemStatus) =>
    setOptions((current) => ({
      ...current,
      statuses: current.statuses.includes(status) ? current.statuses.filter((entry) => entry !== status) : [...current.statuses, status],
    }))

  const download = async () => {
    const summary = await exporter.run(async () => {
      const response = await fetch(platformApi.exportUrl(project.id, options))
      if (!response.ok) {
        const body = await response.json().catch(() => ({}))
        throw new Error(typeof body.detail === 'string' ? body.detail : body.error || 'Export failed')
      }
      const blob = await response.blob()
      const manifest = JSON.parse(response.headers.get('X-Export-Manifest') ?? '{}') as {
        images?: number
        objects?: number
        train?: number
        val?: number
      }
      const disposition = response.headers.get('Content-Disposition') ?? ''
      const filename = /filename="?([^";]+)"?/.exec(disposition)?.[1] ?? `${project.name}-${options.format}.zip`
      const url = URL.createObjectURL(blob)
      const anchor = document.createElement('a')
      anchor.href = url
      anchor.download = filename
      document.body.appendChild(anchor)
      anchor.click()
      anchor.remove()
      URL.revokeObjectURL(url)
      return manifest
    }, 'Export failed')
    if (summary) {
      setNotice({
        tone: 'success',
        text: `Exported ${summary.images ?? 0} images and ${summary.objects ?? 0} annotations (${summary.train ?? 0} train / ${summary.val ?? 0} val).`,
      })
    }
  }

  const importCoco = async (file: File | undefined) => {
    if (!file) return
    const result = await importer.run(() => platformApi.importCoco(project.id, file, replace), 'Import failed')
    if (result) {
      setImportResult(result)
      await onRefresh()
    }
    if (importInput.current) importInput.current.value = ''
  }

  const hasVideo = project.videoCount > 0

  return (
    <div className="ap-tab ap-export-grid">
      <section className="ap-panel">
        <h3>
          <Download size={14} /> Export dataset
        </h3>
        <div className="ap-format-list" role="radiogroup" aria-label="Export format">
          {EXPORT_FORMATS.map((format) => (
            <label key={format.id} className={`ap-format${options.format === format.id ? ' active' : ''}`}>
              <input type="radio" name="export-format" checked={options.format === format.id} onChange={() => setOptions({ ...options, format: format.id })} />
              <strong>{format.name}</strong>
              <span>{format.description}</span>
            </label>
          ))}
        </div>
        <fieldset className="ap-field">
          <legend>Include items with status (none selected = all)</legend>
          <div className="ap-chip-row">
            {ITEM_STATUSES.map((status) => (
              <button key={status} type="button" className={`ap-chip${options.statuses.includes(status) ? ' active' : ''}`} aria-pressed={options.statuses.includes(status)} onClick={() => toggleStatus(status)}>
                {STATUS_LABELS[status]}
              </button>
            ))}
          </div>
        </fieldset>
        <label className="ap-field">
          Validation split {options.valPercent}%
          <input type="range" min={0} max={50} step={5} value={options.valPercent} onChange={(event) => setOptions({ ...options, valPercent: Number(event.target.value) })} />
        </label>
        {hasVideo && (
          <label className="ap-field">
            Video: export every Nth frame
            <input type="number" min={1} max={3000} value={options.frameStep} onChange={(event) => setOptions({ ...options, frameStep: Math.max(1, Number(event.target.value) || 1) })} />
          </label>
        )}
        <label className="ap-check">
          <input type="checkbox" checked={options.includeImages} onChange={(event) => setOptions({ ...options, includeImages: event.target.checked })} />
          Include image files in the archive
        </label>
        <label className="ap-check">
          <input type="checkbox" checked={options.includeEmpty} onChange={(event) => setOptions({ ...options, includeEmpty: event.target.checked })} />
          Include images without annotations
        </label>
        {exporter.error && <Notice tone="error" onDismiss={() => exporter.setError(null)}>{exporter.error}</Notice>}
        {notice && <Notice tone={notice.tone} onDismiss={() => setNotice(null)}>{notice.text}</Notice>}
        <button type="button" className="ap-btn primary block" disabled={exporter.busy} onClick={() => void download()}>
          <Download size={15} />
          {exporter.busy ? 'Preparing archive…' : 'Download zip'}
        </button>
      </section>

      <section className="ap-panel">
        <h3>
          <Upload size={14} /> Import COCO annotations
        </h3>
        <p className="ap-muted">
          Upload a COCO instances JSON. Annotations are matched to this project&apos;s images by file name, and unknown
          categories become labels.
        </p>
        <label className="ap-check">
          <input type="checkbox" checked={replace} onChange={(event) => setReplace(event.target.checked)} />
          Replace existing annotations on matched images
        </label>
        <button type="button" className="ap-btn block" disabled={importer.busy} onClick={() => importInput.current?.click()}>
          <Pencil size={15} />
          {importer.busy ? 'Importing…' : 'Choose COCO JSON'}
        </button>
        <input ref={importInput} type="file" accept="application/json,.json" hidden onChange={(event) => void importCoco(event.target.files?.[0])} aria-label="COCO annotations file" />
        {importer.error && <Notice tone="error" onDismiss={() => importer.setError(null)}>{importer.error}</Notice>}
        {importResult && (
          <Notice tone="success" onDismiss={() => setImportResult(null)}>
            Imported {importResult.created} annotations onto {importResult.matchedImages} images.
            {importResult.skippedAnnotations > 0 && ` ${importResult.skippedAnnotations} skipped.`}
            {importResult.unmatchedImages.length > 0 && ` No match for: ${importResult.unmatchedImages.slice(0, 5).join(', ')}${importResult.unmatchedImages.length > 5 ? '…' : ''}.`}
          </Notice>
        )}
      </section>
    </div>
  )
}

export function ProjectView(props: Props) {
  const { project, onBack, onRefresh, onDeleted } = props
  const [tab, setTab] = useState<Tab>('items')
  const [editing, setEditing] = useState(false)

  const deleteProject = async () => {
    if (!window.confirm(`Delete project "${project.name}"? Media and annotations are kept in the inspection library.`)) return
    await platformApi.deleteProject(project.id)
    onDeleted()
  }

  return (
    <div className="ap-page">
      <header className="ap-page-header">
        <div>
          <button type="button" className="ap-btn ghost small" onClick={onBack}>
            <ArrowLeft size={14} />
            All projects
          </button>
          <h1>{project.name}</h1>
          <p>{project.description || 'No description'}</p>
          <div className="ap-header-meta">
            <span className="ap-badge">{TASK_TYPE_LABELS[project.taskType]}</span>
            <span>{project.itemCount} items</span>
            <span>{project.labelCount} labels</span>
          </div>
        </div>
        <div className="ap-header-side">
          <div className="ap-header-progress">
            <span>{project.progress}% done</span>
            <ProgressBar value={project.progress} />
          </div>
          <button type="button" className="ap-btn" onClick={() => setEditing(true)}>
            <Pencil size={14} />
            Edit
          </button>
          <button type="button" className="ap-btn danger" onClick={() => void deleteProject()}>
            <Trash2 size={14} />
            Delete
          </button>
        </div>
      </header>

      <nav className="ap-tabs" aria-label="Project sections">
        {TABS.map(({ id, label }) => (
          <button key={id} type="button" className={`ap-tab-btn${tab === id ? ' active' : ''}`} onClick={() => setTab(id)}>
            {label}
          </button>
        ))}
      </nav>

      {tab === 'items' && <ItemsTab {...props} />}
      {tab === 'labels' && <LabelsTab project={project} onRefresh={onRefresh} />}
      {tab === 'insights' && <InsightsTab project={project} />}
      {tab === 'export' && <ExportTab project={project} onRefresh={onRefresh} />}

      {editing && (
        <Modal title="Edit project" onClose={() => setEditing(false)}>
          <ProjectForm
            initial={project}
            showLabels={false}
            submitLabel="Save changes"
            onCancel={() => setEditing(false)}
            onSubmit={async (values) => {
              await platformApi.updateProject(project.id, { name: values.name, description: values.description, taskType: values.taskType })
              setEditing(false)
              await onRefresh()
            }}
          />
        </Modal>
      )}
    </div>
  )
}
