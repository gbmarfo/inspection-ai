import { useCallback, useEffect, useState } from 'react'
import { errorMessage } from '../api/client'
import { platformApi } from './api'
import { ProjectView } from './ProjectView'
import { ProjectsView } from './ProjectsView'
import { Notice } from './shared'
import type { PlatformItemSummary, PlatformProject } from './types'
import { Workspace } from './Workspace'
import './platform.css'

function ProjectScreen({ projectId, onExit }: { projectId: string; onExit: () => void }) {
  const [project, setProject] = useState<PlatformProject | null>(null)
  const [items, setItems] = useState<PlatformItemSummary[]>([])
  const [itemsLoading, setItemsLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [openItemId, setOpenItemId] = useState<string | null>(null)

  const refresh = useCallback(async () => {
    try {
      const [nextProject, nextItems] = await Promise.all([platformApi.getProject(projectId), platformApi.listItems(projectId)])
      setProject(nextProject)
      setItems(nextItems)
      setError(null)
    } catch (err) {
      setError(errorMessage(err, 'Could not load the project'))
    } finally {
      setItemsLoading(false)
    }
  }, [projectId])

  useEffect(() => {
    setItemsLoading(true)
    void refresh()
  }, [refresh])

  if (error && !project) {
    return (
      <div className="ap-page">
        <Notice tone="error">{error}</Notice>
        <button type="button" className="ap-btn" onClick={onExit}>
          Back to projects
        </button>
      </div>
    )
  }
  if (!project) return <p className="ap-muted ap-center">Loading project…</p>

  if (openItemId) {
    return (
      <Workspace
        project={project}
        items={items}
        itemId={openItemId}
        onBack={() => {
          setOpenItemId(null)
          void refresh()
        }}
        onOpenItem={setOpenItemId}
        onProjectChanged={() => void refresh()}
      />
    )
  }

  return (
    <ProjectView
      project={project}
      items={items}
      itemsLoading={itemsLoading}
      onBack={onExit}
      onOpenItem={setOpenItemId}
      onRefresh={refresh}
      onDeleted={onExit}
    />
  )
}

export function PlatformApp() {
  const [projects, setProjects] = useState<PlatformProject[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [projectId, setProjectId] = useState<string | null>(null)

  const loadProjects = useCallback(async () => {
    try {
      setProjects(await platformApi.listProjects())
      setError(null)
    } catch (err) {
      setError(errorMessage(err, 'Could not load projects'))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    if (projectId === null) void loadProjects()
  }, [projectId, loadProjects])

  return (
    <div className="ap-root">
      {projectId ? (
        <ProjectScreen projectId={projectId} onExit={() => setProjectId(null)} />
      ) : (
        <ProjectsView
          projects={projects}
          loading={loading}
          error={error}
          onOpen={setProjectId}
          onCreated={(project) => setProjectId(project.id)}
        />
      )}
    </div>
  )
}
