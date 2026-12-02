import { request } from '../api/client'
import type { BoundingBox, InspectionImage } from '../types'
import type {
  AutoAnnotateOptions,
  AutoAnnotateResult,
  DetectionModel,
  ExportOptions,
  ImportResult,
  ItemStatus,
  PlatformItem,
  PlatformItemSummary,
  PlatformLabel,
  PlatformProject,
  ProjectStats,
  PropagateResult,
  TaskType,
} from './types'

const BASE = '/platform'
const LONG_RUNNING_MS = 300_000

const json = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify(body),
})

export type SegmentResult = {
  points: [number, number][]
  x: number
  y: number
  width: number
  height: number
  engine: string
  previewMaskBase64?: string
}

export const platformApi = {
  listProjects: () => request<PlatformProject[]>(`${BASE}/projects`),
  getProject: (id: string) => request<PlatformProject>(`${BASE}/projects/${id}`),
  createProject: (payload: { name: string; description: string; taskType: TaskType; labels: string[] }) =>
    request<PlatformProject>(`${BASE}/projects`, json('POST', payload)),
  updateProject: (id: string, patch: Partial<{ name: string; description: string; taskType: TaskType }>) =>
    request<PlatformProject>(`${BASE}/projects/${id}`, json('PATCH', patch)),
  deleteProject: (id: string) => request<void>(`${BASE}/projects/${id}`, { method: 'DELETE' }),
  getStats: (id: string) => request<ProjectStats>(`${BASE}/projects/${id}/stats`),

  addLabel: (projectId: string, name: string, color?: string) =>
    request<PlatformLabel>(`${BASE}/projects/${projectId}/labels`, json('POST', { name, color })),
  updateLabel: (id: string, patch: Partial<{ name: string; color: string }>) =>
    request<PlatformLabel>(`${BASE}/labels/${id}`, json('PATCH', patch)),
  deleteLabel: (id: string, options?: { reassignTo?: string; force?: boolean }) => {
    const params = new URLSearchParams()
    if (options?.reassignTo) params.set('reassignTo', options.reassignTo)
    if (options?.force) params.set('force', 'true')
    const query = params.toString()
    return request<void>(`${BASE}/labels/${id}${query ? `?${query}` : ''}`, { method: 'DELETE' })
  },

  listItems: (projectId: string) => request<PlatformItemSummary[]>(`${BASE}/projects/${projectId}/items`),
  addItems: (projectId: string, imageIds: string[]) =>
    request<{ added: string[]; skipped: { id: string; reason: string }[] }>(
      `${BASE}/projects/${projectId}/items`,
      json('POST', { imageIds }),
    ),
  getItem: (id: string) => request<PlatformItem>(`${BASE}/items/${id}`),
  setItemStatus: (id: string, status: ItemStatus) =>
    request<PlatformItem>(`${BASE}/items/${id}`, json('PATCH', { status })),
  removeItem: (id: string) => request<void>(`${BASE}/items/${id}`, { method: 'DELETE' }),

  listModels: () => request<{ available: boolean; models: DetectionModel[] }>(`${BASE}/models`),
  autoAnnotate: (id: string, options: AutoAnnotateOptions) =>
    request<AutoAnnotateResult>(`${BASE}/items/${id}/autoannotate`, json('POST', options), LONG_RUNNING_MS),
  segmentFrame: (
    id: string,
    payload: {
      timeMs: number
      clicks: { x: number; y: number; label: 1 | -1 }[]
      previousPoints?: [number, number][]
    },
  ) => request<SegmentResult>(`${BASE}/items/${id}/segment`, json('POST', payload), 60_000),
  frameUrl: (id: string, timeMs: number) => `/api${BASE}/items/${id}/frame?t=${Math.round(timeMs)}`,

  renameTrack: (itemId: string, trackId: string, label: string) =>
    request<InspectionImage>(`${BASE}/items/${itemId}/tracks/${trackId}`, json('PATCH', { label })),
  deleteTrack: (itemId: string, trackId: string) =>
    request<InspectionImage>(`${BASE}/items/${itemId}/tracks/${trackId}`, { method: 'DELETE' }),
  propagateTrack: (
    itemId: string,
    trackId: string,
    payload: { fromMs: number; toMs: number; stepMs: number },
  ) =>
    request<PropagateResult>(
      `${BASE}/items/${itemId}/tracks/${trackId}/propagate`,
      json('POST', payload),
      LONG_RUNNING_MS,
    ),

  createAnnotation: (imageId: string, box: BoundingBox) =>
    request<InspectionImage>(`/images/${imageId}/annotations`, json('POST', box)),
  updateAnnotation: (imageId: string, annotationId: string, patch: Partial<BoundingBox>) =>
    request<InspectionImage>(`/images/${imageId}/annotations/${annotationId}`, json('PUT', patch)),
  deleteAnnotation: (imageId: string, annotationId: string) =>
    request<InspectionImage>(`/images/${imageId}/annotations/${annotationId}`, { method: 'DELETE' }),

  importCoco: (projectId: string, file: File, replaceExisting: boolean) => {
    const body = new FormData()
    body.append('file', file)
    return request<ImportResult>(
      `${BASE}/projects/${projectId}/import/coco?replaceExisting=${replaceExisting}`,
      { method: 'POST', body },
      120_000,
    )
  },
  exportUrl: (projectId: string, options: ExportOptions) => {
    const params = new URLSearchParams({
      format: options.format,
      valPercent: String(options.valPercent),
      frameStep: String(options.frameStep),
      includeImages: String(options.includeImages),
      includeEmpty: String(options.includeEmpty),
    })
    if (options.statuses.length) params.set('status', options.statuses.join(','))
    return `/api${BASE}/projects/${projectId}/export?${params.toString()}`
  },
}
