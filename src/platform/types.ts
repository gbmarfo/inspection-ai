import type { InspectionImage } from '../types'

export type TaskType = 'detection' | 'segmentation' | 'mixed'
export type ItemStatus = 'todo' | 'in_progress' | 'review' | 'done'
export type ExportFormat = 'coco' | 'yolo' | 'yolo-seg' | 'voc'

export const ITEM_STATUSES: ItemStatus[] = ['todo', 'in_progress', 'review', 'done']

export const STATUS_LABELS: Record<ItemStatus, string> = {
  todo: 'To do',
  in_progress: 'In progress',
  review: 'In review',
  done: 'Done',
}

export const TASK_TYPE_LABELS: Record<TaskType, string> = {
  detection: 'Detection',
  segmentation: 'Segmentation',
  mixed: 'Detection + Segmentation',
}

export type PlatformLabel = {
  id: string
  projectId: string
  name: string
  color: string
  sortOrder: number
}

export type PlatformProject = {
  id: string
  name: string
  description: string
  taskType: TaskType
  createdAt: string
  itemCount: number
  videoCount: number
  statusCounts: Record<ItemStatus, number>
  progress: number
  labelCount: number
  labels: PlatformLabel[]
}

export type PlatformItemSummary = {
  id: string
  projectId: string
  name: string
  src: string
  mediaType: 'image' | 'video'
  durationMs?: number | null
  status: ItemStatus
  annotationCount: number
  objectCount: number
  polygonCount: number
  updatedAt: string
}

export type VideoInfo = {
  fps: number
  frameCount: number
  width: number
  height: number
  durationMs: number
}

export type PlatformItem = InspectionImage & {
  projectId: string
  workflowStatus: ItemStatus
  video?: VideoInfo
}

export type LabelStats = {
  label: string
  color: string
  objects: number
  boxes: number
  polygons: number
}

export type ProjectStats = {
  projectId: string
  itemCount: number
  statusCounts: Record<ItemStatus, number>
  progress: number
  objectCount: number
  annotationCount: number
  keyframeCount: number
  aiGeneratedCount: number
  labeledItems: number
  unlabeledItems: number
  labels: LabelStats[]
}

export type DetectionModel = {
  id: string
  name: string
  task: 'detect' | 'segment'
}

export type AutoAnnotateOptions = {
  modelId?: string
  confidence?: number
  createLabels?: boolean
  replaceAi?: boolean
  sampleFps?: number
}

export type AutoAnnotateResult = {
  created?: number
  tracks?: number
  skipped: number
  sampledFrames?: number
  item: PlatformItem
}

export type PropagateResult = {
  keyframes: number
  stoppedEarly: boolean
  lastTimestampMs: number | null
  item: PlatformItem
}

export type ImportResult = {
  created: number
  skippedAnnotations: number
  matchedImages: number
  unmatchedImages: string[]
}

export type ExportOptions = {
  format: ExportFormat
  statuses: ItemStatus[]
  valPercent: number
  frameStep: number
  includeImages: boolean
  includeEmpty: boolean
}

export const EXPORT_FORMATS: { id: ExportFormat; name: string; description: string }[] = [
  { id: 'coco', name: 'COCO JSON', description: 'Boxes and polygons, one instances file per split' },
  { id: 'yolo', name: 'YOLO detection', description: 'Normalized boxes with data.yaml (Ultralytics)' },
  { id: 'yolo-seg', name: 'YOLO segmentation', description: 'Normalized polygons with data.yaml (Ultralytics)' },
  { id: 'voc', name: 'Pascal VOC', description: 'One XML file per image with boxes' },
]
