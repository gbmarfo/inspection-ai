"""Annotation platform: projects, label taxonomies and work items.

Media and annotations live in the existing ``images`` / ``annotations`` tables (the same ones the
inspection viewer edits). A platform project only adds a label taxonomy, a task type and a
per-media workflow status on top, so every annotation made here is visible to inspection,
training and reporting, and vice versa.
"""

from __future__ import annotations

import sqlite3
import uuid
from typing import Any, Optional

from ..mappers import get_image_by_id

TASK_TYPES = ("detection", "segmentation", "mixed")
ITEM_STATUSES = ("todo", "in_progress", "review", "done")

LABEL_PALETTE = [
    "#ef4444",
    "#3b82f6",
    "#22c55e",
    "#f59e0b",
    "#a855f7",
    "#14b8a6",
    "#ec4899",
    "#84cc16",
    "#f97316",
    "#06b6d4",
    "#6366f1",
    "#eab308",
]

SAMPLE_IMAGE_PROJECT_ID = "ap-sample-components"
SAMPLE_VIDEO_PROJECT_ID = "ap-sample-video"


class PlatformError(Exception):
    def __init__(self, message: str, status_code: int = 400):
        super().__init__(message)
        self.message = message
        self.status_code = status_code


def new_id(prefix: str) -> str:
    return f"{prefix}-{uuid.uuid4().hex[:8]}"


def map_label(row: sqlite3.Row) -> dict[str, Any]:
    return {
        "id": row["id"],
        "projectId": row["project_id"],
        "name": row["name"],
        "color": row["color"],
        "sortOrder": row["sort_order"],
    }


def list_labels(conn, project_id: str) -> list[dict[str, Any]]:
    rows = conn.execute(
        "SELECT * FROM ap_labels WHERE project_id = ? ORDER BY sort_order, name", (project_id,)
    ).fetchall()
    return [map_label(row) for row in rows]


def _require_project(conn, project_id: str) -> sqlite3.Row:
    row = conn.execute("SELECT * FROM ap_projects WHERE id = ?", (project_id,)).fetchone()
    if not row:
        raise PlatformError("Project not found", 404)
    return row


def _validate_task_type(task_type: str) -> str:
    if task_type not in TASK_TYPES:
        raise PlatformError(f"taskType must be one of {', '.join(TASK_TYPES)}")
    return task_type


def project_counts(conn, project_id: str) -> dict[str, int]:
    rows = conn.execute(
        "SELECT status, COUNT(*) AS n FROM ap_items WHERE project_id = ? GROUP BY status",
        (project_id,),
    ).fetchall()
    by_status = {status: 0 for status in ITEM_STATUSES}
    for row in rows:
        by_status[row["status"]] = row["n"]
    return by_status


def map_project(conn, row: sqlite3.Row, include_labels: bool = True) -> dict[str, Any]:
    by_status = project_counts(conn, row["id"])
    total = sum(by_status.values())
    project = {
        "id": row["id"],
        "name": row["name"],
        "description": row["description"] or "",
        "taskType": row["task_type"],
        "createdAt": row["created_at"],
        "itemCount": total,
        "statusCounts": by_status,
        "progress": round(by_status["done"] / total * 100) if total else 0,
        "videoCount": conn.execute(
            """SELECT COUNT(*) FROM ap_items it JOIN images i ON i.id = it.image_id
               WHERE it.project_id = ? AND i.media_type = 'video'""",
            (row["id"],),
        ).fetchone()[0],
    }
    labels = list_labels(conn, row["id"])
    project["labelCount"] = len(labels)
    if include_labels:
        project["labels"] = labels
    return project


def list_projects(conn) -> list[dict[str, Any]]:
    rows = conn.execute("SELECT * FROM ap_projects ORDER BY created_at DESC, name").fetchall()
    return [map_project(conn, row) for row in rows]


def get_project(conn, project_id: str) -> dict[str, Any]:
    return map_project(conn, _require_project(conn, project_id))


def next_color(conn, project_id: str) -> str:
    used = {row["color"].lower() for row in conn.execute(
        "SELECT color FROM ap_labels WHERE project_id = ?", (project_id,)
    )}
    for color in LABEL_PALETTE:
        if color not in used:
            return color
    count = conn.execute("SELECT COUNT(*) FROM ap_labels WHERE project_id = ?", (project_id,)).fetchone()[0]
    return LABEL_PALETTE[count % len(LABEL_PALETTE)]


def add_label(conn, project_id: str, name: str, color: Optional[str] = None) -> dict[str, Any]:
    _require_project(conn, project_id)
    name = name.strip()
    if not name:
        raise PlatformError("Label name is required")
    existing = conn.execute(
        "SELECT * FROM ap_labels WHERE project_id = ? AND lower(name) = lower(?)", (project_id, name)
    ).fetchone()
    if existing:
        raise PlatformError(f"Label '{existing['name']}' already exists", 409)
    sort_order = conn.execute(
        "SELECT COALESCE(MAX(sort_order), -1) + 1 FROM ap_labels WHERE project_id = ?", (project_id,)
    ).fetchone()[0]
    label_id = new_id("lbl")
    conn.execute(
        "INSERT INTO ap_labels (id, project_id, name, color, sort_order) VALUES (?, ?, ?, ?, ?)",
        (label_id, project_id, name, color or next_color(conn, project_id), sort_order),
    )
    return map_label(conn.execute("SELECT * FROM ap_labels WHERE id = ?", (label_id,)).fetchone())


def ensure_label(conn, project_id: str, name: str) -> dict[str, Any]:
    row = conn.execute(
        "SELECT * FROM ap_labels WHERE project_id = ? AND lower(name) = lower(?)", (project_id, name.strip())
    ).fetchone()
    return map_label(row) if row else add_label(conn, project_id, name)


def create_project(
    conn,
    name: str,
    description: str = "",
    task_type: str = "mixed",
    labels: Optional[list[str]] = None,
) -> dict[str, Any]:
    name = name.strip()
    if not name:
        raise PlatformError("Project name is required")
    _validate_task_type(task_type)
    project_id = new_id("ap")
    conn.execute(
        "INSERT INTO ap_projects (id, name, description, task_type) VALUES (?, ?, ?, ?)",
        (project_id, name, description.strip(), task_type),
    )
    for label in labels or []:
        if label.strip():
            ensure_label(conn, project_id, label)
    return get_project(conn, project_id)


def update_project(conn, project_id: str, patch: dict[str, Any]) -> dict[str, Any]:
    _require_project(conn, project_id)
    if "name" in patch and patch["name"] is not None:
        if not patch["name"].strip():
            raise PlatformError("Project name is required")
        conn.execute("UPDATE ap_projects SET name = ? WHERE id = ?", (patch["name"].strip(), project_id))
    if "description" in patch and patch["description"] is not None:
        conn.execute("UPDATE ap_projects SET description = ? WHERE id = ?", (patch["description"].strip(), project_id))
    if "taskType" in patch and patch["taskType"] is not None:
        conn.execute(
            "UPDATE ap_projects SET task_type = ? WHERE id = ?", (_validate_task_type(patch["taskType"]), project_id)
        )
    return get_project(conn, project_id)


def delete_project(conn, project_id: str) -> None:
    _require_project(conn, project_id)
    conn.execute("DELETE FROM ap_projects WHERE id = ?", (project_id,))


def project_image_ids(conn, project_id: str) -> list[str]:
    return [row["image_id"] for row in conn.execute(
        "SELECT image_id FROM ap_items WHERE project_id = ?", (project_id,)
    )]


def label_usage(conn, project_id: str, label_name: str) -> int:
    return conn.execute(
        """SELECT COUNT(*) FROM annotations a JOIN ap_items it ON it.image_id = a.image_id
           WHERE it.project_id = ? AND lower(a.classification) = lower(?)""",
        (project_id, label_name),
    ).fetchone()[0]


def update_label(conn, label_id: str, patch: dict[str, Any]) -> dict[str, Any]:
    row = conn.execute("SELECT * FROM ap_labels WHERE id = ?", (label_id,)).fetchone()
    if not row:
        raise PlatformError("Label not found", 404)
    project_id = row["project_id"]
    if patch.get("color"):
        conn.execute("UPDATE ap_labels SET color = ? WHERE id = ?", (patch["color"], label_id))
    new_name = (patch.get("name") or "").strip()
    if new_name and new_name != row["name"]:
        clash = conn.execute(
            "SELECT 1 FROM ap_labels WHERE project_id = ? AND lower(name) = lower(?) AND id != ?",
            (project_id, new_name, label_id),
        ).fetchone()
        if clash:
            raise PlatformError(f"Label '{new_name}' already exists", 409)
        conn.execute("UPDATE ap_labels SET name = ? WHERE id = ?", (new_name, label_id))
        conn.execute(
            """UPDATE annotations SET classification = ?, label = ?
               WHERE lower(classification) = lower(?)
                 AND image_id IN (SELECT image_id FROM ap_items WHERE project_id = ?)""",
            (new_name, new_name, row["name"], project_id),
        )
    if patch.get("sortOrder") is not None:
        conn.execute("UPDATE ap_labels SET sort_order = ? WHERE id = ?", (int(patch["sortOrder"]), label_id))
    return map_label(conn.execute("SELECT * FROM ap_labels WHERE id = ?", (label_id,)).fetchone())


def delete_label(conn, label_id: str, reassign_to: Optional[str] = None, force: bool = False) -> None:
    row = conn.execute("SELECT * FROM ap_labels WHERE id = ?", (label_id,)).fetchone()
    if not row:
        raise PlatformError("Label not found", 404)
    project_id = row["project_id"]
    usage = label_usage(conn, project_id, row["name"])
    scope = "image_id IN (SELECT image_id FROM ap_items WHERE project_id = ?)"
    if usage and reassign_to:
        target = conn.execute(
            "SELECT * FROM ap_labels WHERE id = ? AND project_id = ?", (reassign_to, project_id)
        ).fetchone()
        if not target or target["id"] == label_id:
            raise PlatformError("Invalid label to reassign annotations to")
        conn.execute(
            f"""UPDATE annotations SET classification = ?, label = ?
                WHERE lower(classification) = lower(?) AND {scope}""",
            (target["name"], target["name"], row["name"], project_id),
        )
    elif usage and not force:
        raise PlatformError(
            f"Label '{row['name']}' is used by {usage} annotation(s). "
            "Reassign them to another label or delete with force.",
            409,
        )
    elif usage:
        conn.execute(
            f"DELETE FROM annotations WHERE lower(classification) = lower(?) AND {scope}",
            (row["name"], project_id),
        )
    conn.execute("DELETE FROM ap_labels WHERE id = ?", (label_id,))


def _item_summary_select() -> str:
    return """
        SELECT i.*, it.project_id AS ap_project_id, it.status AS ap_status, it.updated_at AS ap_updated_at,
               (SELECT COUNT(*) FROM annotations a WHERE a.image_id = i.id) AS ann_count,
               (SELECT COUNT(DISTINCT COALESCE(a.track_id, a.id)) FROM annotations a WHERE a.image_id = i.id) AS track_count,
               (SELECT COUNT(*) FROM annotations a WHERE a.image_id = i.id AND a.points IS NOT NULL) AS polygon_count
        FROM ap_items it JOIN images i ON i.id = it.image_id
    """


def map_item_summary(row: sqlite3.Row) -> dict[str, Any]:
    return {
        "id": row["id"],
        "projectId": row["ap_project_id"],
        "name": row["name"],
        "src": row["file_path"],
        "mediaType": row["media_type"],
        "durationMs": row["duration_ms"],
        "status": row["ap_status"],
        "annotationCount": row["ann_count"],
        "objectCount": row["track_count"],
        "polygonCount": row["polygon_count"],
        "updatedAt": row["ap_updated_at"],
    }


def list_items(
    conn,
    project_id: str,
    status: Optional[str] = None,
    media_type: Optional[str] = None,
    query: Optional[str] = None,
) -> list[dict[str, Any]]:
    _require_project(conn, project_id)
    sql = _item_summary_select() + " WHERE it.project_id = ?"
    params: list[Any] = [project_id]
    if status:
        sql += " AND it.status = ?"
        params.append(status)
    if media_type:
        sql += " AND i.media_type = ?"
        params.append(media_type)
    if query:
        sql += " AND lower(i.name) LIKE ?"
        params.append(f"%{query.lower()}%")
    sql += " ORDER BY it.added_at, i.name, i.id"
    return [map_item_summary(row) for row in conn.execute(sql, params).fetchall()]


def get_item(conn, image_id: str) -> dict[str, Any]:
    row = conn.execute(_item_summary_select() + " WHERE it.image_id = ?", (image_id,)).fetchone()
    if not row:
        raise PlatformError("Item is not part of any annotation project", 404)
    image = get_image_by_id(conn, image_id)
    assert image is not None
    return {**image, "projectId": row["ap_project_id"], "workflowStatus": row["ap_status"]}


def add_items(conn, project_id: str, image_ids: list[str]) -> dict[str, Any]:
    _require_project(conn, project_id)
    added, skipped = [], []
    for image_id in dict.fromkeys(image_ids):
        if not conn.execute("SELECT 1 FROM images WHERE id = ?", (image_id,)).fetchone():
            skipped.append({"id": image_id, "reason": "not found"})
            continue
        owner = conn.execute("SELECT project_id FROM ap_items WHERE image_id = ?", (image_id,)).fetchone()
        if owner:
            reason = "already in this project" if owner["project_id"] == project_id else "belongs to another project"
            skipped.append({"id": image_id, "reason": reason})
            continue
        has_annotations = conn.execute(
            "SELECT 1 FROM annotations WHERE image_id = ? LIMIT 1", (image_id,)
        ).fetchone()
        conn.execute(
            "INSERT INTO ap_items (image_id, project_id, status) VALUES (?, ?, ?)",
            (image_id, project_id, "in_progress" if has_annotations else "todo"),
        )
        added.append(image_id)
    adopt_annotation_labels(conn, project_id)
    return {"added": added, "skipped": skipped}


def adopt_annotation_labels(conn, project_id: str) -> None:
    """Make sure every class already used by the project's annotations exists as a label."""
    rows = conn.execute(
        """SELECT DISTINCT a.classification AS name FROM annotations a
           JOIN ap_items it ON it.image_id = a.image_id
           WHERE it.project_id = ? AND a.classification IS NOT NULL AND a.classification != ''
           ORDER BY a.classification""",
        (project_id,),
    ).fetchall()
    for row in rows:
        ensure_label(conn, project_id, row["name"])


def set_item_status(conn, image_id: str, status: str) -> dict[str, Any]:
    if status not in ITEM_STATUSES:
        raise PlatformError(f"status must be one of {', '.join(ITEM_STATUSES)}")
    cursor = conn.execute(
        "UPDATE ap_items SET status = ?, updated_at = datetime('now') WHERE image_id = ?", (status, image_id)
    )
    if cursor.rowcount == 0:
        raise PlatformError("Item is not part of any annotation project", 404)
    return get_item(conn, image_id)


def remove_item(conn, image_id: str) -> None:
    cursor = conn.execute("DELETE FROM ap_items WHERE image_id = ?", (image_id,))
    if cursor.rowcount == 0:
        raise PlatformError("Item is not part of any annotation project", 404)


def touch_item(conn, image_id: str) -> None:
    """Called whenever an item's annotations change: bumps updated_at and starts work on todo items."""
    conn.execute(
        """UPDATE ap_items
           SET status = CASE WHEN status = 'todo' THEN 'in_progress' ELSE status END,
               updated_at = datetime('now')
           WHERE image_id = ?""",
        (image_id,),
    )


def project_stats(conn, project_id: str) -> dict[str, Any]:
    project = get_project(conn, project_id)
    labels = project["labels"]
    rows = conn.execute(
        """SELECT a.* FROM annotations a JOIN ap_items it ON it.image_id = a.image_id
           WHERE it.project_id = ?""",
        (project_id,),
    ).fetchall()
    per_label: dict[str, dict[str, int]] = {
        label["name"].lower(): {"objects": 0, "boxes": 0, "polygons": 0} for label in labels
    }
    tracks_seen: set[tuple[str, str]] = set()
    ai_generated = 0
    total_keyframes = 0
    for row in rows:
        total_keyframes += 1 if row["timestamp_ms"] is not None else 0
        ai_generated += 1 if row["ai_generated"] else 0
        object_key = (row["image_id"], row["track_id"] or row["id"])
        if object_key in tracks_seen:
            continue
        tracks_seen.add(object_key)
        bucket = per_label.setdefault(
            (row["classification"] or row["label"]).lower(), {"objects": 0, "boxes": 0, "polygons": 0}
        )
        bucket["objects"] += 1
        bucket["polygons" if row["points"] else "boxes"] += 1
    label_stats = []
    known = set()
    for label in labels:
        known.add(label["name"].lower())
        label_stats.append({"label": label["name"], "color": label["color"], **per_label[label["name"].lower()]})
    for key, bucket in per_label.items():
        if key not in known:
            label_stats.append({"label": key, "color": "#94a3b8", **bucket})
    items = list_items(conn, project_id)
    return {
        "projectId": project_id,
        "itemCount": len(items),
        "statusCounts": project["statusCounts"],
        "progress": project["progress"],
        "objectCount": len(tracks_seen),
        "annotationCount": len(rows),
        "keyframeCount": total_keyframes,
        "aiGeneratedCount": ai_generated,
        "labeledItems": sum(1 for item in items if item["annotationCount"] > 0),
        "unlabeledItems": sum(1 for item in items if item["annotationCount"] == 0),
        "labels": label_stats,
    }


def ensure_sample_platform_projects(conn) -> None:
    """Seed two demo projects built from the inspection sample media (idempotent)."""
    images = conn.execute(
        "SELECT id FROM images WHERE uploaded = 0 AND media_type = 'image' ORDER BY id"
    ).fetchall()
    if images and not conn.execute("SELECT 1 FROM ap_projects WHERE id = ?", (SAMPLE_IMAGE_PROJECT_ID,)).fetchone():
        conn.execute(
            "INSERT INTO ap_projects (id, name, description, task_type) VALUES (?, ?, ?, 'mixed')",
            (
                SAMPLE_IMAGE_PROJECT_ID,
                "Power line components",
                "Detect and segment power line hardware on inspection imagery. Seeded from the inspection sample dataset.",
            ),
        )
        add_items(conn, SAMPLE_IMAGE_PROJECT_ID, [row["id"] for row in images])
        conn.execute("UPDATE ap_items SET status = 'review' WHERE project_id = ? AND status = 'in_progress'", (SAMPLE_IMAGE_PROJECT_ID,))

    video = conn.execute("SELECT id FROM images WHERE media_type = 'video' AND uploaded = 0 ORDER BY id LIMIT 1").fetchone()
    if video and not conn.execute("SELECT 1 FROM ap_projects WHERE id = ?", (SAMPLE_VIDEO_PROJECT_ID,)).fetchone():
        conn.execute(
            "INSERT INTO ap_projects (id, name, description, task_type) VALUES (?, ?, ?, 'detection')",
            (
                SAMPLE_VIDEO_PROJECT_ID,
                "Inspection video tracking",
                "Track inspection targets across a drone walkthrough video using keyframes and interpolation.",
            ),
        )
        result = add_items(conn, SAMPLE_VIDEO_PROJECT_ID, [video["id"]])
        if result["added"]:
            conn.execute(
                "UPDATE ap_items SET status = 'in_progress' WHERE image_id = ?", (video["id"],)
            )
