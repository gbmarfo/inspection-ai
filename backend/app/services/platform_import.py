"""Import COCO annotations into an annotation platform project."""

from __future__ import annotations

import json
import uuid
from pathlib import PurePosixPath
from typing import Any

from .platform import PlatformError, ensure_label, touch_item


def _stem(name: str) -> str:
    return PurePosixPath(name.replace("\\", "/")).stem.lower()


def import_coco(conn, project_id: str, document: dict[str, Any], replace_existing: bool = False) -> dict[str, Any]:
    """Match COCO images to project still-image items by file name and add their annotations.

    Matching uses the file name without extension against the item name. Boxes become rectangle
    annotations and the first segmentation polygon (when present) becomes a polygon annotation.
    """
    if not isinstance(document, dict) or "images" not in document or "annotations" not in document:
        raise PlatformError("Not a COCO document: 'images' and 'annotations' are required")

    category_names = {c["id"]: str(c["name"]) for c in document.get("categories", []) if "id" in c and "name" in c}
    items = conn.execute(
        """SELECT i.id, i.name FROM ap_items it JOIN images i ON i.id = it.image_id
           WHERE it.project_id = ? AND i.media_type = 'image'""",
        (project_id,),
    ).fetchall()
    by_stem = {_stem(row["name"]): row["id"] for row in items}

    image_map: dict[Any, dict[str, Any]] = {}
    unmatched_images: list[str] = []
    for image in document["images"]:
        item_id = by_stem.get(_stem(str(image.get("file_name", ""))))
        width, height = image.get("width"), image.get("height")
        if not item_id or not width or not height:
            unmatched_images.append(str(image.get("file_name")))
            continue
        image_map[image["id"]] = {"itemId": item_id, "width": float(width), "height": float(height)}

    if replace_existing:
        for entry in image_map.values():
            conn.execute("DELETE FROM annotations WHERE image_id = ?", (entry["itemId"],))

    created, skipped = 0, 0
    touched: set[str] = set()
    for annotation in document["annotations"]:
        entry = image_map.get(annotation.get("image_id"))
        name = category_names.get(annotation.get("category_id"))
        bbox = annotation.get("bbox")
        if not entry or not name or not bbox or len(bbox) != 4:
            skipped += 1
            continue
        label = ensure_label(conn, project_id, name)["name"]
        width, height = entry["width"], entry["height"]
        x, y, w, h = (float(v) for v in bbox)
        points = None
        segmentation = annotation.get("segmentation")
        if isinstance(segmentation, list) and segmentation and isinstance(segmentation[0], list) and len(segmentation[0]) >= 6:
            flat = segmentation[0]
            points = [
                [round(flat[i] / width * 100, 4), round(flat[i + 1] / height * 100, 4)]
                for i in range(0, len(flat) - 1, 2)
            ]
            xs, ys = [p[0] for p in points], [p[1] for p in points]
            x, y, w, h = min(xs) / 100 * width, min(ys) / 100 * height, (max(xs) - min(xs)) / 100 * width, (max(ys) - min(ys)) / 100 * height
        conn.execute(
            """INSERT INTO annotations
               (id, image_id, label, classification, severity, status, x, y, width, height, points,
                ai_generated, fault_highlight, default_selected, confidence)
               VALUES (?, ?, ?, ?, 'Low', 'info', ?, ?, ?, ?, ?, 0, 0, 0, ?)""",
            (
                f"imp-{uuid.uuid4().hex[:8]}", entry["itemId"], label, label,
                round(x / width * 100, 4), round(y / height * 100, 4),
                round(max(w / width * 100, 0.01), 4), round(max(h / height * 100, 0.01), 4),
                json.dumps(points) if points else None,
                annotation.get("score"),
            ),
        )
        touched.add(entry["itemId"])
        created += 1
    for item_id in touched:
        touch_item(conn, item_id)
    return {
        "created": created,
        "skippedAnnotations": skipped,
        "matchedImages": len(image_map),
        "unmatchedImages": unmatched_images,
    }
