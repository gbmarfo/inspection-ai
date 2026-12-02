# PowerAI Prototype

A full-stack prototype inspired by Buzz Solutions' PowerAI 2.0 inspection platform — image annotation, mock AI inference, model training, and reporting.

## Features

- **Overview** — program-wide stats and recent activity
- **Structures** — towers and poles linked to inspection imagery
- **Images** — folder organization, upload to MinIO, browse, open in AI Processing
- **AI Processing** — Annotorious viewer with select/draw box tools, Buzz-style classification popup, map panel
- **Annotation Platform** — project-based labeling workspace for images and video (detection + segmentation), see below
- **Models** — vision model catalog, dataset stats, server-side training jobs with MLflow logging and model registry
- **Reports** — generate inspection summaries from the current dataset

## Annotation Platform

Open **Annotation Platform** in the sidebar. It reuses the inspection annotation engine (Annotorious canvas,
`annotations` table, YOLO and RITM services) and adds a labeling workflow on top.

- **Projects** — task type (detection, segmentation, or both), a label set with colors and 1-9 hotkeys, progress tracking
- **Items** — upload images or videos, or add media from the Images library; status flow `todo -> in progress -> review -> done`
- **Images** — draw boxes and polygons, AI pre-labeling with YOLO, click-based AI segmentation (RITM) with positive/negative points
- **Video** — draw an object once, add keyframes and the editor interpolates between them; "Mark gone" ends a track,
  "Track forward" follows an object with OpenCV, "Auto-detect" runs YOLO on sampled frames and links detections into tracks,
  AI Segment turns clicks on the current frame into a polygon keyframe. A per-object timeline shows lifespans and keyframes
- **Insights** — completion, objects per label, video keyframes, AI-generated share
- **Export / import** — COCO JSON, YOLO detection, YOLO segmentation, Pascal VOC (zip with train/val split; video exported as every Nth frame);
  COCO import matches images to project items by file name

Annotation geometry is stored as percentages (0-100) of the media size. Video annotations add `timestamp_ms`,
`track_id` and `outside` (the object left the scene) to the same table.

## Architecture

```
React (Vite :5173)  →  proxy /api, /uploads
FastAPI (:3001)     →  SQLite + MinIO object storage
MinIO (:9000)       →  uploaded inspection images
```

## Prerequisites

- Node.js 20+
- Python 3.11+
- Docker (for MinIO). Without MinIO the API falls back to local disk storage (`STORAGE_BACKEND=local|minio|auto`, default `auto`)

## Run locally

```bash
# 1. Start MinIO
docker compose up minio -d

# 2. Install dependencies
npm install
pip install -r backend/requirements.txt

# 3. Configure environment (optional — defaults work with local MinIO)
cp .env.example .env

# 4. Run frontend + API
npm run dev
```

- Frontend: http://localhost:5173
- API: http://localhost:3001/api/health
- MinIO console: http://localhost:9001 (minioadmin / minioadmin)

## Production

```bash
npm run build
npm start
```

FastAPI serves the built frontend from `dist/` when `NODE_ENV=production`.

## Stack

- **Frontend:** React 19, TypeScript, Vite, Annotorious, Leaflet
- **Backend:** Python, FastAPI, SQLite, MinIO (S3-compatible storage)
- **Seed assets:** `public/assets/` (static)
- **Uploads:** stored in MinIO bucket `powerai`, served via `/uploads/...`

## API (selected)

| Method | Path | Description |
|--------|------|-------------|
| GET | `/api/images` | List images with annotations |
| POST | `/api/images/upload` | Upload images to MinIO (runs mock inference) |
| GET | `/uploads/{path}` | Stream uploaded object from MinIO |
| GET/POST | `/api/folders` | List/create image folders |
| POST | `/api/models/training/jobs` | Start a training job (logs to MLflow, registers model on completion) |
| GET | `/api/models/mlflow/registered` | List models in the MLflow Model Registry |
| POST | `/api/reports/generate` | Generate inspection report |
| GET/POST | `/api/platform/projects` | List/create annotation projects (labels, task type) |
| POST | `/api/platform/projects/{id}/items` | Add media (library images or uploads) to a project |
| POST | `/api/platform/items/{id}/autoannotate` | YOLO pre-label an image or auto-detect and track in a video |
| POST | `/api/platform/items/{id}/tracks/{trackId}/propagate` | Follow a video object forward with OpenCV |
| POST | `/api/platform/items/{id}/segment` | Click-based segmentation on a video frame |
| GET | `/api/platform/projects/{id}/export?format=coco\|yolo\|yolo-seg\|voc` | Download a training dataset zip |
| POST | `/api/platform/projects/{id}/import/coco` | Import COCO annotations |

## Tests

```bash
cd backend && pip install -r requirements-dev.txt && python -m pytest
```
