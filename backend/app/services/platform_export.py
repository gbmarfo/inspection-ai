"""Dataset export for annotation platform projects: COCO, YOLO (detect / segment), Pascal VOC."""

from __future__ import annotations

import json
import random
import re
import tempfile
import zipfile
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Callable, Optional
from xml.sax.saxutils import escape

import cv2
import numpy as np

from .platform import ITEM_STATUSES, PlatformError, get_project, list_labels
from .platform_media import (
    MediaError,
    encode_jpeg,
    open_video,
    resolve_media_path,
    video_info,
)
from .platform_tracks import annotations_at

EXPORT_FORMATS = ("coco", "yolo", "yolo-seg", "voc")
MAX_EXPORT_FRAMES = 5000


@dataclass
class ExportObject:
    label: str
    box: tuple[float, float, float, float]  # x, y, w, h in pixels
    polygon: Optional[list[tuple[float, float]]] = None
    track_id: Optional[str] = None
    confidence: Optional[float] = None


@dataclass
class ExportSample:
    name: str
    width: int
    height: int
    objects: list[ExportObject]
    loader: Callable[[], tuple[bytes, str]]
    source: dict[str, Any] = field(default_factory=dict)
    split: str = "train"


class _VideoReader:
    def __init__(self, file_path: str):
        self.capture = open_video(file_path)
        self.position = 0

    def get(self, frame_index: int) -> np.ndarray:
        if frame_index != self.position:
            self.capture.set(cv2.CAP_PROP_POS_FRAMES, frame_index)
        ok, frame = self.capture.read()
        if not ok or frame is None:
            raise MediaError(f"Could not read frame {frame_index}")
        self.position = frame_index + 1
        return frame

    def close(self) -> None:
        self.capture.release()


def _safe_stem(name: str) -> str:
    stem = re.sub(r"[^A-Za-z0-9._-]+", "_", name).strip("._")
    return stem or "item"


def _unique(name: str, used: set[str]) -> str:
    candidate, counter = name, 1
    while candidate in used:
        counter += 1
        candidate = f"{name}_{counter}"
    used.add(candidate)
    return candidate


def _objects_from_shapes(shapes: list[dict[str, Any]], width: int, height: int) -> list[ExportObject]:
    objects = []
    for shape in shapes:
        label = shape.get("label") or shape.get("classification")
        if not label:
            continue
        box = (
            shape["x"] / 100 * width,
            shape["y"] / 100 * height,
            shape["width"] / 100 * width,
            shape["height"] / 100 * height,
        )
        polygon = None
        if shape.get("points") and len(shape["points"]) >= 3:
            polygon = [(p[0] / 100 * width, p[1] / 100 * height) for p in shape["points"]]
        objects.append(
            ExportObject(label, box, polygon, shape.get("trackId"), shape.get("confidence"))
        )
    return objects


def _annotation_dicts(conn, image_id: str) -> list[dict[str, Any]]:
    from ..mappers import map_annotation

    rows = conn.execute("SELECT * FROM annotations WHERE image_id = ? ORDER BY id", (image_id,)).fetchall()
    return [map_annotation(row) for row in rows]


def collect_samples(
    conn,
    project_id: str,
    statuses: Optional[list[str]],
    frame_step: int,
    include_empty: bool,
) -> tuple[list[ExportSample], list[Callable[[], None]]]:
    rows = conn.execute(
        """SELECT i.*, it.status AS ap_status FROM ap_items it JOIN images i ON i.id = it.image_id
           WHERE it.project_id = ? ORDER BY it.added_at, i.name, i.id""",
        (project_id,),
    ).fetchall()
    samples: list[ExportSample] = []
    cleanups: list[Callable[[], None]] = []
    used: set[str] = set()

    for row in rows:
        if statuses and row["ap_status"] not in statuses:
            continue
        annotations = _annotation_dicts(conn, row["id"])
        stem = _safe_stem(row["name"])
        source = {"itemId": row["id"], "itemName": row["name"], "mediaType": row["media_type"]}

        if row["media_type"] == "video":
            if not annotations and not include_empty:
                continue
            info = video_info(row["file_path"])
            reader = _VideoReader(row["file_path"])
            cleanups.append(reader.close)
            fps = info["fps"]
            indices = range(0, max(info["frameCount"], 1), max(1, frame_step))
            if len(indices) > MAX_EXPORT_FRAMES:
                raise PlatformError(
                    f"'{row['name']}' would export {len(indices)} frames (limit {MAX_EXPORT_FRAMES}). "
                    "Increase the frame step."
                )
            tolerance = 500 / fps
            for frame_index in indices:
                timestamp_ms = frame_index / fps * 1000
                shapes = annotations_at(annotations, timestamp_ms, tolerance)
                if not shapes and not include_empty:
                    continue
                name = _unique(f"{stem}_f{frame_index:06d}", used)
                samples.append(
                    ExportSample(
                        name=name,
                        width=info["width"],
                        height=info["height"],
                        objects=_objects_from_shapes(shapes, info["width"], info["height"]),
                        loader=(lambda r=reader, i=frame_index: (encode_jpeg(r.get(i)), ".jpg")),
                        source={**source, "frameIndex": frame_index, "timestampMs": int(round(timestamp_ms))},
                    )
                )
            continue

        if not annotations and not include_empty:
            continue
        path = resolve_media_path(row["file_path"])
        data = path.read_bytes()
        decoded = cv2.imdecode(np.frombuffer(data, np.uint8), cv2.IMREAD_COLOR)
        if decoded is None:
            raise PlatformError(f"Could not decode image '{row['name']}'")
        height, width = decoded.shape[:2]
        extension = path.suffix.lower() if path.suffix.lower() in {".jpg", ".jpeg", ".png", ".bmp", ".webp"} else ".jpg"
        if extension == ".jpg" and path.suffix.lower() not in {".jpg", ".jpeg"}:
            data = encode_jpeg(decoded)
        samples.append(
            ExportSample(
                name=_unique(stem, used),
                width=width,
                height=height,
                objects=_objects_from_shapes([a for a in annotations if a.get("timestampMs") is None], width, height),
                loader=(lambda d=data, e=extension: (d, e)),
                source=source,
            )
        )
    return samples, cleanups


def assign_splits(samples: list[ExportSample], val_percent: int, seed: int = 42) -> None:
    val_percent = max(0, min(50, val_percent))
    if val_percent == 0 or len(samples) < 2:
        return
    order = list(range(len(samples)))
    random.Random(seed).shuffle(order)
    val_count = min(len(samples) - 1, max(1, round(len(samples) * val_percent / 100)))
    for index in order[:val_count]:
        samples[index].split = "val"


def _polygon_area(points: list[tuple[float, float]]) -> float:
    area = 0.0
    for i, (x1, y1) in enumerate(points):
        x2, y2 = points[(i + 1) % len(points)]
        area += x1 * y2 - x2 * y1
    return abs(area) / 2


def _clamp_box(box: tuple[float, float, float, float], width: int, height: int) -> tuple[float, float, float, float]:
    x, y, w, h = box
    x1, y1 = max(0.0, min(x, width)), max(0.0, min(y, height))
    x2, y2 = max(0.0, min(x + w, width)), max(0.0, min(y + h, height))
    return x1, y1, x2 - x1, y2 - y1


def _box_corners(box: tuple[float, float, float, float]) -> list[tuple[float, float]]:
    x, y, w, h = box
    return [(x, y), (x + w, y), (x + w, y + h), (x, y + h)]


def _write_coco(archive: zipfile.ZipFile, samples, categories: list[str], include_images: bool) -> None:
    category_ids = {name.lower(): index + 1 for index, name in enumerate(categories)}
    for split in ("train", "val"):
        split_samples = [s for s in samples if s.split == split]
        if not split_samples:
            continue
        images, annotations = [], []
        for image_id, sample in enumerate(split_samples, start=1):
            data, extension = sample.loader() if include_images else (b"", ".jpg")
            file_name = f"images/{split}/{sample.name}{extension}"
            if include_images:
                archive.writestr(file_name, data)
            images.append({"id": image_id, "file_name": file_name, "width": sample.width,
                           "height": sample.height, **{"source": sample.source}})
            for obj in sample.objects:
                x, y, w, h = _clamp_box(obj.box, sample.width, sample.height)
                if w <= 0 or h <= 0:
                    continue
                entry: dict[str, Any] = {
                    "id": len(annotations) + 1,
                    "image_id": image_id,
                    "category_id": category_ids[obj.label.lower()],
                    "bbox": [round(x, 2), round(y, 2), round(w, 2), round(h, 2)],
                    "area": round(_polygon_area(obj.polygon) if obj.polygon else w * h, 2),
                    "iscrowd": 0,
                    "segmentation": [[round(v, 2) for point in obj.polygon for v in point]] if obj.polygon else [],
                }
                if obj.track_id:
                    entry["track_id"] = obj.track_id
                if obj.confidence is not None:
                    entry["score"] = obj.confidence
                annotations.append(entry)
        document = {
            "info": {"description": f"PowerAI annotation platform export ({split})"},
            "licenses": [],
            "images": images,
            "annotations": annotations,
            "categories": [{"id": category_ids[n.lower()], "name": n, "supercategory": "object"} for n in categories],
        }
        archive.writestr(f"annotations/instances_{split}.json", json.dumps(document, indent=2))


def _write_yolo(archive: zipfile.ZipFile, samples, categories: list[str], include_images: bool, segment: bool) -> None:
    category_ids = {name.lower(): index for index, name in enumerate(categories)}
    for sample in samples:
        lines = []
        for obj in sample.objects:
            x, y, w, h = _clamp_box(obj.box, sample.width, sample.height)
            if w <= 0 or h <= 0:
                continue
            class_id = category_ids[obj.label.lower()]
            if segment:
                polygon = obj.polygon or _box_corners((x, y, w, h))
                coords = " ".join(
                    f"{min(max(px / sample.width, 0), 1):.6f} {min(max(py / sample.height, 0), 1):.6f}"
                    for px, py in polygon
                )
                lines.append(f"{class_id} {coords}")
            else:
                lines.append(
                    f"{class_id} {(x + w / 2) / sample.width:.6f} {(y + h / 2) / sample.height:.6f} "
                    f"{w / sample.width:.6f} {h / sample.height:.6f}"
                )
        data, extension = sample.loader() if include_images else (b"", ".jpg")
        if include_images:
            archive.writestr(f"images/{sample.split}/{sample.name}{extension}", data)
        archive.writestr(f"labels/{sample.split}/{sample.name}.txt", "\n".join(lines) + ("\n" if lines else ""))
    has_val = any(s.split == "val" for s in samples)
    names = "\n".join(f"  {index}: {name}" for index, name in enumerate(categories))
    archive.writestr(
        "data.yaml",
        f"path: .\ntrain: images/train\nval: images/{'val' if has_val else 'train'}\n"
        f"nc: {len(categories)}\nnames:\n{names}\n",
    )


def _write_voc(archive: zipfile.ZipFile, samples, categories: list[str], include_images: bool) -> None:
    for sample in samples:
        data, extension = sample.loader() if include_images else (b"", ".jpg")
        filename = f"{sample.name}{extension}"
        if include_images:
            archive.writestr(f"JPEGImages/{filename}", data)
        objects = []
        for obj in sample.objects:
            x, y, w, h = _clamp_box(obj.box, sample.width, sample.height)
            if w <= 0 or h <= 0:
                continue
            objects.append(
                f"  <object>\n    <name>{escape(obj.label)}</name>\n    <pose>Unspecified</pose>\n"
                f"    <truncated>0</truncated>\n    <difficult>0</difficult>\n    <bndbox>\n"
                f"      <xmin>{round(x)}</xmin>\n      <ymin>{round(y)}</ymin>\n"
                f"      <xmax>{round(x + w)}</xmax>\n      <ymax>{round(y + h)}</ymax>\n    </bndbox>\n  </object>"
            )
        xml = (
            f"<annotation>\n  <folder>JPEGImages</folder>\n  <filename>{escape(filename)}</filename>\n"
            f"  <size>\n    <width>{sample.width}</width>\n    <height>{sample.height}</height>\n"
            f"    <depth>3</depth>\n  </size>\n  <segmented>0</segmented>\n" + "\n".join(objects) + "\n</annotation>\n"
        )
        archive.writestr(f"Annotations/{sample.name}.xml", xml)
    for split in ("train", "val"):
        names = [s.name for s in samples if s.split == split]
        if names:
            archive.writestr(f"ImageSets/Main/{split}.txt", "\n".join(names) + "\n")
    archive.writestr("labels.txt", "\n".join(categories) + "\n")


def export_project(
    conn,
    project_id: str,
    export_format: str,
    statuses: Optional[list[str]] = None,
    val_percent: int = 20,
    frame_step: int = 15,
    include_images: bool = True,
    include_empty: bool = False,
) -> tuple[Path, dict[str, Any]]:
    """Build the export archive on disk. Returns (zip path, manifest). Caller deletes the file."""
    if export_format not in EXPORT_FORMATS:
        raise PlatformError(f"format must be one of {', '.join(EXPORT_FORMATS)}")
    for status in statuses or []:
        if status not in ITEM_STATUSES:
            raise PlatformError(f"Unknown status '{status}'")
    project = get_project(conn, project_id)

    try:
        samples, cleanups = collect_samples(conn, project_id, statuses, frame_step, include_empty)
    except MediaError as exc:
        raise PlatformError(str(exc)) from exc
    try:
        if not samples:
            raise PlatformError("Nothing to export: no annotated items match the selected statuses")

        categories = [label["name"] for label in list_labels(conn, project_id)]
        known = {name.lower() for name in categories}
        for sample in samples:
            for obj in sample.objects:
                if obj.label.lower() not in known:
                    known.add(obj.label.lower())
                    categories.append(obj.label)

        assign_splits(samples, val_percent)
        handle = tempfile.NamedTemporaryFile(prefix="ap-export-", suffix=".zip", delete=False)
        handle.close()
        path = Path(handle.name)
        try:
            with zipfile.ZipFile(path, "w", zipfile.ZIP_DEFLATED) as archive:
                if export_format == "coco":
                    _write_coco(archive, samples, categories, include_images)
                elif export_format in ("yolo", "yolo-seg"):
                    _write_yolo(archive, samples, categories, include_images, export_format == "yolo-seg")
                else:
                    _write_voc(archive, samples, categories, include_images)
                manifest = {
                    "project": project["name"],
                    "format": export_format,
                    "categories": categories,
                    "images": len(samples),
                    "train": sum(1 for s in samples if s.split == "train"),
                    "val": sum(1 for s in samples if s.split == "val"),
                    "objects": sum(len(s.objects) for s in samples),
                    "polygons": sum(1 for s in samples for o in s.objects if o.polygon),
                    "includeImages": include_images,
                }
                archive.writestr("manifest.json", json.dumps(manifest, indent=2))
        except Exception:
            path.unlink(missing_ok=True)
            raise
        return path, manifest
    except MediaError as exc:
        raise PlatformError(str(exc)) from exc
    finally:
        for cleanup in cleanups:
            cleanup()
