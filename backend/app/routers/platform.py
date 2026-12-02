"""Annotation platform API: projects, labels, work items, auto-annotation, tracking, import/export."""

from __future__ import annotations

import json
from typing import Any, Optional

from fastapi import APIRouter, File, HTTPException, Query, Response, UploadFile
from fastapi.responses import FileResponse
from pydantic import BaseModel, Field
from starlette.background import BackgroundTask

from ..database import get_connection
from ..mappers import get_image_by_id
from ..services import platform as platform_service
from ..services import platform_ai, platform_export, platform_import
from ..services.interactive_segment import InteractiveSegmentError, run_interactive_segmentation
from ..services.platform import PlatformError, touch_item
from ..services.platform_media import MediaError, cached_frame_path, encode_jpeg, read_video_frame, video_info

router = APIRouter(prefix="/api/platform", tags=["annotation-platform"])


class ProjectCreate(BaseModel):
    name: str
    description: str = ""
    taskType: str = "mixed"
    labels: list[str] = Field(default_factory=list)


class ProjectPatch(BaseModel):
    name: Optional[str] = None
    description: Optional[str] = None
    taskType: Optional[str] = None


class LabelCreate(BaseModel):
    name: str
    color: Optional[str] = Field(default=None, pattern=r"^#[0-9a-fA-F]{6}$")


class LabelPatch(BaseModel):
    name: Optional[str] = None
    color: Optional[str] = Field(default=None, pattern=r"^#[0-9a-fA-F]{6}$")
    sortOrder: Optional[int] = None


class AddItems(BaseModel):
    imageIds: list[str]


class ItemPatch(BaseModel):
    status: str


class TrackPatch(BaseModel):
    label: str


class AutoAnnotateRequest(BaseModel):
    modelId: Optional[str] = None
    confidence: float = Field(default=0.35, ge=0.01, le=0.99)
    createLabels: bool = True
    replaceAi: bool = True
    sampleFps: float = Field(default=2.0, ge=0.1, le=30)


class PropagateRequest(BaseModel):
    fromMs: int = Field(ge=0)
    toMs: int = Field(ge=0)
    stepMs: int = Field(default=200, ge=10)


class SegmentClick(BaseModel):
    x: float
    y: float
    label: int


class FrameSegmentRequest(BaseModel):
    timeMs: float = Field(ge=0)
    clicks: list[SegmentClick]
    previousPoints: Optional[list[list[float]]] = None


def _http_error(exc: PlatformError) -> HTTPException:
    return HTTPException(status_code=exc.status_code, detail=exc.message)


def _run(callback):
    """Execute ``callback(conn)`` in a transaction, mapping PlatformError to HTTP errors."""
    conn = get_connection()
    try:
        result = callback(conn)
        conn.commit()
        return result
    except PlatformError as exc:
        conn.rollback()
        raise _http_error(exc) from exc
    except Exception:
        conn.rollback()
        raise
    finally:
        conn.close()


@router.get("/projects")
def list_projects():
    return _run(platform_service.list_projects)


@router.post("/projects", status_code=201)
def create_project(body: ProjectCreate):
    return _run(
        lambda conn: platform_service.create_project(
            conn, body.name, body.description, body.taskType, body.labels
        )
    )


@router.get("/projects/{project_id}")
def get_project(project_id: str):
    return _run(lambda conn: platform_service.get_project(conn, project_id))


@router.patch("/projects/{project_id}")
def patch_project(project_id: str, body: ProjectPatch):
    return _run(
        lambda conn: platform_service.update_project(conn, project_id, body.model_dump(exclude_unset=True))
    )


@router.delete("/projects/{project_id}", status_code=204)
def delete_project(project_id: str):
    _run(lambda conn: platform_service.delete_project(conn, project_id))
    return Response(status_code=204)


@router.get("/projects/{project_id}/stats")
def project_stats(project_id: str):
    return _run(lambda conn: platform_service.project_stats(conn, project_id))


@router.post("/projects/{project_id}/labels", status_code=201)
def create_label(project_id: str, body: LabelCreate):
    return _run(lambda conn: platform_service.add_label(conn, project_id, body.name, body.color))


@router.patch("/labels/{label_id}")
def patch_label(label_id: str, body: LabelPatch):
    return _run(lambda conn: platform_service.update_label(conn, label_id, body.model_dump(exclude_unset=True)))


@router.delete("/labels/{label_id}", status_code=204)
def delete_label(label_id: str, reassignTo: Optional[str] = None, force: bool = False):
    _run(lambda conn: platform_service.delete_label(conn, label_id, reassignTo, force))
    return Response(status_code=204)


@router.get("/projects/{project_id}/items")
def list_items(
    project_id: str,
    status: Optional[str] = None,
    mediaType: Optional[str] = None,
    q: Optional[str] = None,
):
    return _run(lambda conn: platform_service.list_items(conn, project_id, status, mediaType, q))


@router.post("/projects/{project_id}/items", status_code=201)
def add_items(project_id: str, body: AddItems):
    return _run(lambda conn: platform_service.add_items(conn, project_id, body.imageIds))


@router.get("/items/{image_id}")
def get_item(image_id: str):
    def load(conn):
        item = platform_service.get_item(conn, image_id)
        if item.get("mediaType") == "video":
            try:
                item["video"] = video_info(item["src"])
            except MediaError as exc:
                raise PlatformError(str(exc)) from exc
        return item

    return _run(load)


@router.patch("/items/{image_id}")
def patch_item(image_id: str, body: ItemPatch):
    return _run(lambda conn: platform_service.set_item_status(conn, image_id, body.status))


@router.delete("/items/{image_id}", status_code=204)
def remove_item(image_id: str):
    _run(lambda conn: platform_service.remove_item(conn, image_id))
    return Response(status_code=204)


@router.get("/items/{image_id}/frame")
def get_frame(image_id: str, t: float = Query(0, ge=0)):
    def load(conn):
        row = conn.execute(
            "SELECT i.file_path, i.media_type FROM images i JOIN ap_items it ON it.image_id = i.id WHERE i.id = ?",
            (image_id,),
        ).fetchone()
        if not row:
            raise PlatformError("Item not found", 404)
        if row["media_type"] != "video":
            raise PlatformError("Frames are only available for videos")
        try:
            return encode_jpeg(read_video_frame(row["file_path"], t))
        except MediaError as exc:
            raise PlatformError(str(exc)) from exc

    return Response(content=_run(load), media_type="image/jpeg")


@router.post("/items/{image_id}/segment")
def segment_video_frame(image_id: str, body: FrameSegmentRequest):
    """RITM click segmentation on one video frame (still images use /api/images/{id}/interactive-segment)."""

    def load(conn):
        row = conn.execute(
            "SELECT i.file_path, i.media_type FROM images i JOIN ap_items it ON it.image_id = i.id WHERE i.id = ?",
            (image_id,),
        ).fetchone()
        if not row:
            raise PlatformError("Item not found", 404)
        if row["media_type"] != "video":
            raise PlatformError("Use the image interactive-segment endpoint for still images")
        try:
            return str(cached_frame_path(image_id, row["file_path"], body.timeMs))
        except MediaError as exc:
            raise PlatformError(str(exc)) from exc

    frame_path = _run(load)
    try:
        return run_interactive_segmentation(
            file_path=frame_path,
            clicks=[click.model_dump() for click in body.clicks],
            previous_points=body.previousPoints,
        )
    except InteractiveSegmentError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc


@router.get("/models")
def list_models():
    return _run(platform_ai.available_models)


@router.post("/items/{image_id}/autoannotate")
def autoannotate(image_id: str, body: AutoAnnotateRequest):
    def run(conn):
        row = conn.execute("SELECT media_type FROM images WHERE id = ?", (image_id,)).fetchone()
        if not row:
            raise PlatformError("Item not found", 404)
        if row["media_type"] == "video":
            return platform_ai.autodetect_video(
                conn, image_id, body.modelId, body.confidence, body.sampleFps, body.createLabels, body.replaceAi
            )
        return platform_ai.autoannotate_image(
            conn, image_id, body.modelId, body.confidence, body.createLabels, body.replaceAi
        )

    return _run(run)


_TRACK_FILTER = "image_id = ? AND (track_id = ? OR (track_id IS NULL AND id = ?))"


@router.patch("/items/{image_id}/tracks/{track_id}")
def patch_track(image_id: str, track_id: str, body: TrackPatch):
    def run(conn):
        item = platform_service.get_item(conn, image_id)
        label = platform_service.ensure_label(conn, item["projectId"], body.label)["name"]
        cursor = conn.execute(
            f"UPDATE annotations SET classification = ?, label = ? WHERE {_TRACK_FILTER}",
            (label, label, image_id, track_id, track_id),
        )
        if cursor.rowcount == 0:
            raise PlatformError("Track not found", 404)
        touch_item(conn, image_id)
        return get_image_by_id(conn, image_id)

    return _run(run)


@router.delete("/items/{image_id}/tracks/{track_id}")
def delete_track(image_id: str, track_id: str):
    def run(conn):
        cursor = conn.execute(f"DELETE FROM annotations WHERE {_TRACK_FILTER}", (image_id, track_id, track_id))
        if cursor.rowcount == 0:
            raise PlatformError("Track not found", 404)
        touch_item(conn, image_id)
        return get_image_by_id(conn, image_id)

    return _run(run)


@router.post("/items/{image_id}/tracks/{track_id}/propagate")
def propagate_track(image_id: str, track_id: str, body: PropagateRequest):
    return _run(
        lambda conn: platform_ai.propagate_track(conn, image_id, track_id, body.fromMs, body.toMs, body.stepMs)
    )


@router.get("/projects/{project_id}/export")
def export_project(
    project_id: str,
    format: str = "coco",
    status: Optional[str] = Query(None, description="Comma separated workflow statuses to include"),
    valPercent: int = Query(20, ge=0, le=50),
    frameStep: int = Query(15, ge=1, le=3000),
    includeImages: bool = True,
    includeEmpty: bool = False,
):
    statuses = [s for s in (status or "").split(",") if s] or None

    def run(conn):
        return platform_export.export_project(
            conn, project_id, format, statuses, valPercent, frameStep, includeImages, includeEmpty
        )

    path, manifest = _run(run)
    project_slug = "".join(c if c.isalnum() else "-" for c in manifest["project"].lower()).strip("-") or "project"
    return FileResponse(
        path,
        media_type="application/zip",
        filename=f"{project_slug}-{format}.zip",
        headers={"X-Export-Manifest": json.dumps(manifest)},
        background=BackgroundTask(lambda: path.unlink(missing_ok=True)),
    )


@router.post("/projects/{project_id}/import/coco")
async def import_coco(project_id: str, file: UploadFile = File(...), replaceExisting: bool = False):
    raw = await file.read()
    try:
        document: Any = json.loads(raw)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail="File is not valid JSON") from exc
    return _run(lambda conn: platform_import.import_coco(conn, project_id, document, replaceExisting))
