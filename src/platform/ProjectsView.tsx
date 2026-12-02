import { useState } from 'react'
import { Boxes, Film, FolderPlus, Layers, Plus } from 'lucide-react'
import { errorMessage } from '../api/client'
import { platformApi } from './api'
import { LabelDot, Modal, Notice, ProgressBar } from './shared'
import { TASK_TYPE_LABELS, type PlatformProject, type TaskType } from './types'

export function ProjectForm({
  initial,
  submitLabel,
  onSubmit,
  onCancel,
  showLabels = true,
}: {
  initial?: Partial<PlatformProject>
  submitLabel: string
  onSubmit: (values: { name: string; description: string; taskType: TaskType; labels: string[] }) => Promise<void>
  onCancel: () => void
  showLabels?: boolean
}) {
  const [name, setName] = useState(initial?.name ?? '')
  const [description, setDescription] = useState(initial?.description ?? '')
  const [taskType, setTaskType] = useState<TaskType>(initial?.taskType ?? 'mixed')
  const [labels, setLabels] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  return (
    <form
      className="ap-form"
      onSubmit={async (event) => {
        event.preventDefault()
        setBusy(true)
        setError(null)
        try {
          await onSubmit({
            name: name.trim(),
            description: description.trim(),
            taskType,
            labels: labels.split(',').map((label) => label.trim()).filter(Boolean),
          })
        } catch (err) {
          setError(errorMessage(err, 'Could not save project'))
          setBusy(false)
        }
      }}
    >
      {error && <Notice tone="error">{error}</Notice>}
      <label className="ap-field">
        Name
        <input value={name} onChange={(event) => setName(event.target.value)} required autoFocus placeholder="e.g. Street vehicles" />
      </label>
      <label className="ap-field">
        Description
        <textarea value={description} onChange={(event) => setDescription(event.target.value)} rows={2} placeholder="What should annotators look for?" />
      </label>
      <fieldset className="ap-field">
        <legend>Task type</legend>
        <div className="ap-radio-row">
          {(Object.keys(TASK_TYPE_LABELS) as TaskType[]).map((type) => (
            <label key={type} className={`ap-radio${taskType === type ? ' active' : ''}`}>
              <input type="radio" name="task-type" checked={taskType === type} onChange={() => setTaskType(type)} />
              {TASK_TYPE_LABELS[type]}
            </label>
          ))}
        </div>
      </fieldset>
      {showLabels && (
        <label className="ap-field">
          Labels (comma separated)
          <input value={labels} onChange={(event) => setLabels(event.target.value)} placeholder="car, person, traffic light" />
        </label>
      )}
      <div className="ap-form-actions">
        <button type="button" className="ap-btn ghost" onClick={onCancel}>
          Cancel
        </button>
        <button type="submit" className="ap-btn primary" disabled={busy || !name.trim()}>
          {submitLabel}
        </button>
      </div>
    </form>
  )
}

export function ProjectsView({
  projects,
  loading,
  error,
  onOpen,
  onCreated,
}: {
  projects: PlatformProject[]
  loading: boolean
  error: string | null
  onOpen: (projectId: string) => void
  onCreated: (project: PlatformProject) => void
}) {
  const [creating, setCreating] = useState(false)

  return (
    <div className="ap-page">
      <header className="ap-page-header">
        <div>
          <h1>Annotation Platform</h1>
          <p>Label images and video for object detection and segmentation, then export training-ready datasets.</p>
        </div>
        <button type="button" className="ap-btn primary" onClick={() => setCreating(true)}>
          <FolderPlus size={16} />
          New project
        </button>
      </header>

      {error && <Notice tone="error">{error}</Notice>}
      {loading && <p className="ap-muted">Loading projects…</p>}
      {!loading && projects.length === 0 && !error && (
        <div className="ap-empty">
          <Layers size={32} />
          <h2>No projects yet</h2>
          <p>Create a project, define its labels, and add images or videos to start annotating.</p>
          <button type="button" className="ap-btn primary" onClick={() => setCreating(true)}>
            <Plus size={16} />
            Create your first project
          </button>
        </div>
      )}

      <div className="ap-project-grid">
        {projects.map((project) => (
          <button key={project.id} type="button" className="ap-project-card" onClick={() => onOpen(project.id)}>
            <div className="ap-project-card-head">
              <h2>{project.name}</h2>
              <span className="ap-badge">{TASK_TYPE_LABELS[project.taskType]}</span>
            </div>
            <p className="ap-project-desc">{project.description || 'No description'}</p>
            <div className="ap-label-strip">
              {project.labels.slice(0, 6).map((label) => (
                <span key={label.id} className="ap-label-tag">
                  <LabelDot color={label.color} />
                  {label.name}
                </span>
              ))}
              {project.labels.length > 6 && <span className="ap-label-tag more">+{project.labels.length - 6}</span>}
              {project.labels.length === 0 && <span className="ap-muted">No labels yet</span>}
            </div>
            <ProgressBar value={project.progress} />
            <div className="ap-project-meta">
              <span>
                <Boxes size={13} /> {project.itemCount} items
              </span>
              {project.videoCount > 0 && (
                <span>
                  <Film size={13} /> {project.videoCount} video
                </span>
              )}
              <span>{project.progress}% done</span>
            </div>
          </button>
        ))}
      </div>

      {creating && (
        <Modal title="New annotation project" onClose={() => setCreating(false)}>
          <ProjectForm
            submitLabel="Create project"
            onCancel={() => setCreating(false)}
            onSubmit={async (values) => {
              const project = await platformApi.createProject(values)
              setCreating(false)
              onCreated(project)
            }}
          />
        </Modal>
      )}
    </div>
  )
}
