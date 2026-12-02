"""Model-assisted annotation: pre-labeling images, auto-detecting video tracks, box tracking."""

from __future__ import annotations

import json
import logging
import threading
import uuid
from pathlib import Path
from typing import Any, Optional

import cv2
import numpy as np

from ..mappers import get_image_by_id
from .platform import PlatformError, ensure_label, list_labels, touch_item
from .platform_media import (
    MediaError,
    frame_index_at,
    open_video,
    read_image_bgr,
    video_info,
)
from .platform_tracks import bbox_of_points

logger = logging.getLogger(__name__)

WEIGHTS_DIR = Path(__file__).resolve().parents[2] / "weights"
MAX_POLYGON_POINTS = 60
MAX_VIDEO_SAMPLES = 400
MAX_TRACK_FRAMES = 900

BUILTIN_MODELS = [
    {"id": "yolo11n", "name": "YOLO11n (COCO detection)", "weights": "yolo11n.pt", "task": "detect"},
    {"id": "yolo11s", "name": "YOLO11s (COCO detection, more accurate)", "weights": "yolo11s.pt", "task": "detect"},
    {"id": "yolo11n-seg", "name": "YOLO11n-seg (COCO instance segmentation)", "weights": "yolo11n-seg.pt", "task": "segment"},
]

_model_lock = threading.Lock()
_models: dict[str, Any] = {}


class AutoAnnotateError(PlatformError):
    pass


def ultralytics_available() -> bool:
    try:
        import ultralytics  # noqa: F401
    except Exception:
        return False
    return True


def _trained_models(conn) -> list[dict[str, Any]]:
    models = []
    rows = conn.execute(
        "SELECT id, model_name, config_json, started_at FROM training_jobs WHERE status = 'completed' ORDER BY started_at DESC"
    ).fetchall()
    for row in rows:
        try:
            config = json.loads(row["config_json"] or "{}")
        except ValueError:
            continue
        weights = config.get("weightsPath")
        if weights and Path(weights).is_file():
            models.append(
                {
                    "id": f"job:{row['id']}",
                    "name": f"Fine-tuned: {row['model_name']} ({row['started_at'][:10]})",
                    "weights": weights,
                    "task": "detect",
                }
            )
    return models


def available_models(conn) -> dict[str, Any]:
    return {
        "available": ultralytics_available(),
        "models": [*BUILTIN_MODELS, *_trained_models(conn)],
    }


def _find_model(conn, model_id: Optional[str]) -> dict[str, Any]:
    catalog = [*BUILTIN_MODELS, *_trained_models(conn)]
    if not model_id:
        return catalog[0]
    for model in catalog:
        if model["id"] == model_id:
            return model
    raise AutoAnnotateError(f"Unknown model: {model_id}", 404)


def _load_model(spec: dict[str, Any]):
    if not ultralytics_available():
        raise AutoAnnotateError(
            "Auto-annotation needs the 'ultralytics' package. Install it with `pip install ultralytics`.",
            503,
        )
    with _model_lock:
        cached = _models.get(spec["id"])
        if cached is not None:
            return cached
        from ultralytics import YOLO
        from ultralytics.utils.downloads import attempt_download_asset

        weights = spec["weights"]
        if not Path(weights).is_absolute():
            WEIGHTS_DIR.mkdir(parents=True, exist_ok=True)
            weights = str(attempt_download_asset(str(WEIGHTS_DIR / weights)))
        try:
            model = YOLO(weights)
        except Exception as exc:
            raise AutoAnnotateError(f"Could not load model {spec['name']}: {exc}", 503) from exc
        _models[spec["id"]] = model
        return model


def _simplify_polygon(points: np.ndarray) -> list[list[float]]:
    contour = points.astype(np.float32).reshape(-1, 1, 2)
    perimeter = cv2.arcLength(contour, True)
    epsilon = max(0.05, perimeter * 0.003)
    approx = cv2.approxPolyDP(contour, epsilon, True).reshape(-1, 2)
    while len(approx) > MAX_POLYGON_POINTS:
        epsilon *= 1.5
        approx = cv2.approxPolyDP(contour, epsilon, True).reshape(-1, 2)
    return [[round(float(x), 4), round(float(y), 4)] for x, y in approx]


def detect(conn, model_id: Optional[str], image_bgr: np.ndarray, confidence: float) -> list[dict[str, Any]]:
    """Run a YOLO model on one frame. Geometry is returned in percent (0-100) of the frame."""
    spec = _find_model(conn, model_id)
    model = _load_model(spec)
    result = model.predict(image_bgr, conf=confidence, verbose=False)[0]
    names = result.names
    detections: list[dict[str, Any]] = []
    if result.boxes is None or len(result.boxes) == 0:
        return detections
    boxes = result.boxes.xyxyn.cpu().numpy() * 100.0
    classes = result.boxes.cls.cpu().numpy().astype(int)
    scores = result.boxes.conf.cpu().numpy()
    polygons = result.masks.xyn if getattr(result, "masks", None) is not None else None
    for index, (box, cls, score) in enumerate(zip(boxes, classes, scores)):
        detection = {
            "name": str(names[int(cls)]),
            "confidence": round(float(score), 4),
            "x": round(float(box[0]), 4),
            "y": round(float(box[1]), 4),
            "width": round(float(box[2] - box[0]), 4),
            "height": round(float(box[3] - box[1]), 4),
        }
        if polygons is not None and index < len(polygons) and len(polygons[index]) >= 3:
            points = _simplify_polygon(polygons[index] * 100.0)
            if len(points) >= 3:
                x, y, width, height = bbox_of_points(points)
                detection.update(points=points, x=round(x, 4), y=round(y, 4),
                                 width=round(max(width, 0.1), 4), height=round(max(height, 0.1), 4))
        detections.append(detection)
    return detections


def _insert_annotation(conn, image_id: str, label: str, detection: dict[str, Any],
                       track_id: Optional[str] = None, timestamp_ms: Optional[int] = None) -> str:
    annotation_id = f"ai-{uuid.uuid4().hex[:8]}"
    conn.execute(
        """INSERT INTO annotations
           (id, image_id, label, classification, severity, status, x, y, width, height, points,
            ai_generated, fault_highlight, default_selected, timestamp_ms, track_id, confidence)
           VALUES (?, ?, ?, ?, 'Low', 'info', ?, ?, ?, ?, ?, 1, 0, 0, ?, ?, ?)""",
        (
            annotation_id, image_id, label, label,
            detection["x"], detection["y"], detection["width"], detection["height"],
            json.dumps(detection["points"]) if detection.get("points") else None,
            timestamp_ms, track_id, detection.get("confidence"),
        ),
    )
    return annotation_id


def _label_resolver(conn, project_id: str, create_labels: bool):
    labels = {label["name"].lower(): label["name"] for label in list_labels(conn, project_id)}

    def resolve(name: str) -> Optional[str]:
        key = name.lower()
        if key in labels:
            return labels[key]
        if not create_labels:
            return None
        created = ensure_label(conn, project_id, name)
        labels[key] = created["name"]
        return created["name"]

    return resolve


def _item_row(conn, image_id: str):
    row = conn.execute(
        """SELECT i.*, it.project_id AS ap_project_id FROM images i
           JOIN ap_items it ON it.image_id = i.id WHERE i.id = ?""",
        (image_id,),
    ).fetchone()
    if not row:
        raise PlatformError("Item is not part of any annotation project", 404)
    return row


def autoannotate_image(
    conn, image_id: str, model_id: Optional[str], confidence: float,
    create_labels: bool, replace_ai: bool,
) -> dict[str, Any]:
    row = _item_row(conn, image_id)
    if row["media_type"] == "video":
        raise PlatformError("Use video auto-detect for videos")
    try:
        frame = read_image_bgr(row["file_path"])
    except MediaError as exc:
        raise PlatformError(str(exc)) from exc
    detections = detect(conn, model_id, frame, confidence)
    if replace_ai:
        conn.execute("DELETE FROM annotations WHERE image_id = ? AND ai_generated = 1", (image_id,))
    resolve = _label_resolver(conn, row["ap_project_id"], create_labels)
    created, skipped = 0, 0
    for detection in detections:
        label = resolve(detection["name"])
        if label is None:
            skipped += 1
            continue
        _insert_annotation(conn, image_id, label, detection)
        created += 1
    touch_item(conn, image_id)
    return {"created": created, "skipped": skipped, "item": get_image_by_id(conn, image_id)}


def _iou(a: dict[str, float], b: dict[str, float]) -> float:
    ax2, ay2 = a["x"] + a["width"], a["y"] + a["height"]
    bx2, by2 = b["x"] + b["width"], b["y"] + b["height"]
    inter_w = max(0.0, min(ax2, bx2) - max(a["x"], b["x"]))
    inter_h = max(0.0, min(ay2, by2) - max(a["y"], b["y"]))
    inter = inter_w * inter_h
    union = a["width"] * a["height"] + b["width"] * b["height"] - inter
    return inter / union if union > 0 else 0.0


def link_detections(
    samples: list[tuple[int, list[dict[str, Any]]]],
    iou_threshold: float = 0.3,
    max_gap: int = 1,
) -> list[list[tuple[int, dict[str, Any]]]]:
    """Greedy IoU association of per-frame detections into tracks.

    ``samples`` is [(timestamp_ms, detections)] ordered by time. A track survives ``max_gap``
    consecutive samples without a match. Returns one list of (timestamp_ms, detection) per track.
    """
    tracks: list[dict[str, Any]] = []
    for sample_index, (timestamp_ms, detections) in enumerate(samples):
        candidates = []
        for t_index, track in enumerate(tracks):
            if sample_index - track["last_sample"] > max_gap + 1:
                continue
            for d_index, detection in enumerate(detections):
                if detection["name"] != track["name"]:
                    continue
                overlap = _iou(track["last"], detection)
                if overlap >= iou_threshold:
                    candidates.append((overlap, t_index, d_index))
        candidates.sort(reverse=True)
        used_tracks: set[int] = set()
        used_detections: set[int] = set()
        for _, t_index, d_index in candidates:
            if t_index in used_tracks or d_index in used_detections:
                continue
            used_tracks.add(t_index)
            used_detections.add(d_index)
            track = tracks[t_index]
            track["keyframes"].append((timestamp_ms, detections[d_index]))
            track["last"] = detections[d_index]
            track["last_sample"] = sample_index
        for d_index, detection in enumerate(detections):
            if d_index in used_detections:
                continue
            tracks.append(
                {"name": detection["name"], "last": detection, "last_sample": sample_index,
                 "keyframes": [(timestamp_ms, detection)]}
            )
    return [track["keyframes"] for track in tracks]


def autodetect_video(
    conn, image_id: str, model_id: Optional[str], confidence: float,
    sample_fps: float, create_labels: bool, replace_ai: bool, min_track_length: int = 2,
) -> dict[str, Any]:
    row = _item_row(conn, image_id)
    if row["media_type"] != "video":
        raise PlatformError("Auto-detect tracks is only available for videos")
    try:
        info = video_info(row["file_path"])
        capture = open_video(row["file_path"])
    except MediaError as exc:
        raise PlatformError(str(exc)) from exc
    fps = info["fps"]
    step = max(1, int(round(fps / max(sample_fps, 0.05))))
    frame_indices = list(range(0, max(info["frameCount"], 1), step))
    if len(frame_indices) > MAX_VIDEO_SAMPLES:
        raise PlatformError(
            f"Sampling {len(frame_indices)} frames exceeds the limit of {MAX_VIDEO_SAMPLES}. Lower the sample rate."
        )
    samples: list[tuple[int, list[dict[str, Any]]]] = []
    try:
        for frame_index in frame_indices:
            capture.set(cv2.CAP_PROP_POS_FRAMES, frame_index)
            ok, frame = capture.read()
            if not ok:
                break
            samples.append((int(round(frame_index / fps * 1000)), detect(conn, model_id, frame, confidence)))
    finally:
        capture.release()

    if replace_ai:
        conn.execute(
            "DELETE FROM annotations WHERE image_id = ? AND ai_generated = 1 AND timestamp_ms IS NOT NULL",
            (image_id,),
        )
    resolve = _label_resolver(conn, row["ap_project_id"], create_labels)
    tracks_created, skipped = 0, 0
    for keyframes in link_detections(samples):
        label = resolve(keyframes[0][1]["name"])
        if label is None:
            skipped += 1
            continue
        if len(keyframes) < min_track_length:
            skipped += 1
            continue
        track_id = f"trk-{uuid.uuid4().hex[:8]}"
        for timestamp_ms, detection in keyframes:
            _insert_annotation(conn, image_id, label, detection, track_id, timestamp_ms)
        tracks_created += 1
    touch_item(conn, image_id)
    return {
        "tracks": tracks_created,
        "skipped": skipped,
        "sampledFrames": len(samples),
        "item": get_image_by_id(conn, image_id),
    }


def _create_tracker():
    factory = getattr(cv2, "TrackerMIL_create", None)
    if factory is None:
        raise PlatformError("OpenCV tracker not available in this build", 503)
    return factory()


def _percent_rect_to_pixels(shape: dict[str, Any], width: int, height: int) -> tuple[int, int, int, int]:
    x = int(round(shape["x"] / 100 * width))
    y = int(round(shape["y"] / 100 * height))
    w = max(2, int(round(shape["width"] / 100 * width)))
    h = max(2, int(round(shape["height"] / 100 * height)))
    return x, y, w, h


def propagate_track(
    conn, image_id: str, track_id: str, from_ms: int, to_ms: int, step_ms: int,
) -> dict[str, Any]:
    """Follow a track's box from the keyframe at/before ``from_ms`` up to ``to_ms`` with an OpenCV tracker.

    Keyframes are written every ``step_ms`` (existing keyframes in the range are replaced). Polygon
    tracks keep their shape and are scaled/translated with the tracked box.
    """
    row = _item_row(conn, image_id)
    if row["media_type"] != "video":
        raise PlatformError("Tracking is only available for videos")
    if to_ms <= from_ms:
        raise PlatformError("'toMs' must be after 'fromMs'")
    rows = conn.execute(
        "SELECT * FROM annotations WHERE image_id = ? AND (track_id = ? OR (track_id IS NULL AND id = ?)) ORDER BY timestamp_ms",
        (image_id, track_id, track_id),
    ).fetchall()
    sources = [r for r in rows if r["timestamp_ms"] is not None and r["timestamp_ms"] <= from_ms]
    if not sources:
        raise PlatformError("Track has no keyframe at or before the start time", 404)
    source = sources[-1]
    if source["outside"]:
        raise PlatformError("Cannot track from an 'outside' keyframe")

    info = video_info(row["file_path"])
    fps, width, height = info["fps"], info["width"], info["height"]
    start_index = frame_index_at(source["timestamp_ms"], fps, info["frameCount"])
    end_index = frame_index_at(to_ms, fps, info["frameCount"])
    if end_index <= start_index:
        raise PlatformError("Nothing to track: end time is not after the keyframe")
    if end_index - start_index > MAX_TRACK_FRAMES:
        raise PlatformError(f"Tracking is limited to {MAX_TRACK_FRAMES} frames per request")
    step_frames = max(1, int(round(step_ms / 1000 * fps)))

    capture = open_video(row["file_path"])
    produced: list[tuple[int, dict[str, Any]]] = []
    stopped_early = False
    try:
        capture.set(cv2.CAP_PROP_POS_FRAMES, start_index)
        ok, frame = capture.read()
        if not ok:
            raise PlatformError("Could not read the starting frame")
        tracker = _create_tracker()
        x, y, w, h = _percent_rect_to_pixels(
            {"x": source["x"], "y": source["y"], "width": source["width"], "height": source["height"]},
            width, height,
        )
        tracker.init(frame, (x, y, w, h))
        base_points = json.loads(source["points"]) if source["points"] else None
        base_box = {"x": source["x"], "y": source["y"], "width": source["width"], "height": source["height"]}
        for frame_index in range(start_index + 1, end_index + 1):
            ok, frame = capture.read()
            if not ok:
                stopped_early = True
                break
            found, rect = tracker.update(frame)
            if not found:
                stopped_early = True
                break
            if (frame_index - start_index) % step_frames != 0 and frame_index != end_index:
                continue
            rx, ry, rw, rh = rect
            box = {
                "x": float(np.clip(rx / width * 100, 0, 100)),
                "y": float(np.clip(ry / height * 100, 0, 100)),
                "width": float(np.clip(rw / width * 100, 0.1, 100)),
                "height": float(np.clip(rh / height * 100, 0.1, 100)),
            }
            shape = dict(box)
            if base_points:
                sx = box["width"] / max(base_box["width"], 1e-6)
                sy = box["height"] / max(base_box["height"], 1e-6)
                shape["points"] = [
                    [round(box["x"] + (px - base_box["x"]) * sx, 4), round(box["y"] + (py - base_box["y"]) * sy, 4)]
                    for px, py in base_points
                ]
            produced.append((int(round(frame_index / fps * 1000)), shape))
    finally:
        capture.release()

    if produced:
        conn.execute(
            "DELETE FROM annotations WHERE image_id = ? AND track_id = ? AND timestamp_ms > ? AND timestamp_ms <= ?",
            (image_id, track_id, source["timestamp_ms"], produced[-1][0]),
        )
        for timestamp_ms, shape in produced:
            annotation_id = f"trk-kf-{uuid.uuid4().hex[:8]}"
            conn.execute(
                """INSERT INTO annotations
                   (id, image_id, label, classification, severity, status, x, y, width, height, points,
                    ai_generated, fault_highlight, default_selected, timestamp_ms, track_id)
                   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 0, 0, ?, ?)""",
                (
                    annotation_id, image_id, source["label"], source["classification"], source["severity"],
                    source["status"], shape["x"], shape["y"], shape["width"], shape["height"],
                    json.dumps(shape["points"]) if shape.get("points") else None,
                    timestamp_ms, track_id,
                ),
            )
    touch_item(conn, image_id)
    return {
        "keyframes": len(produced),
        "stoppedEarly": stopped_early,
        "lastTimestampMs": produced[-1][0] if produced else source["timestamp_ms"],
        "item": get_image_by_id(conn, image_id),
    }

