"""Video tracks: keyframe grouping and interpolation.

A track is the set of annotation rows sharing a ``trackId``. Each row is a keyframe at
``timestampMs``. Between two keyframes the shape is interpolated linearly; a keyframe flagged
``outside`` hides the track from that moment until the next keyframe. Annotations without a
``trackId`` (legacy single-frame video boxes) behave as one-keyframe tracks that stay visible
for LEGACY_TOLERANCE_MS around their timestamp.

The same rules are implemented in ``src/platform/tracks.ts`` for the editor.
"""

from __future__ import annotations

from collections import defaultdict
from typing import Any, Optional

LEGACY_TOLERANCE_MS = 500
DEFAULT_TOLERANCE_MS = 20


def track_key(annotation: dict[str, Any]) -> str:
    return annotation.get("trackId") or annotation["id"]


def group_tracks(annotations: list[dict[str, Any]]) -> dict[str, list[dict[str, Any]]]:
    tracks: dict[str, list[dict[str, Any]]] = defaultdict(list)
    for annotation in annotations:
        if annotation.get("timestampMs") is None:
            continue
        tracks[track_key(annotation)].append(annotation)
    for keyframes in tracks.values():
        keyframes.sort(key=lambda kf: kf["timestampMs"])
    return dict(tracks)


def bbox_of_points(points: list[list[float]]) -> tuple[float, float, float, float]:
    xs = [p[0] for p in points]
    ys = [p[1] for p in points]
    return min(xs), min(ys), max(xs) - min(xs), max(ys) - min(ys)


def _shape(keyframe: dict[str, Any], interpolated: bool) -> dict[str, Any]:
    shape = {
        "x": keyframe["x"],
        "y": keyframe["y"],
        "width": keyframe["width"],
        "height": keyframe["height"],
        "interpolated": interpolated,
    }
    if keyframe.get("points"):
        shape["points"] = [list(p) for p in keyframe["points"]]
    return shape


def _lerp(a: float, b: float, ratio: float) -> float:
    return a + (b - a) * ratio


def _interpolate(a: dict[str, Any], b: dict[str, Any], ratio: float) -> dict[str, Any]:
    points_a, points_b = a.get("points"), b.get("points")
    if points_a and points_b and len(points_a) == len(points_b):
        points = [
            [_lerp(pa[0], pb[0], ratio), _lerp(pa[1], pb[1], ratio)]
            for pa, pb in zip(points_a, points_b)
        ]
        x, y, width, height = bbox_of_points(points)
        return {"x": x, "y": y, "width": width, "height": height, "points": points, "interpolated": True}
    if points_a or points_b:
        return _shape(a, True)
    return {
        "x": _lerp(a["x"], b["x"], ratio),
        "y": _lerp(a["y"], b["y"], ratio),
        "width": _lerp(a["width"], b["width"], ratio),
        "height": _lerp(a["height"], b["height"], ratio),
        "interpolated": True,
    }


def shape_at(
    keyframes: list[dict[str, Any]],
    time_ms: float,
    tolerance_ms: float = DEFAULT_TOLERANCE_MS,
) -> Optional[dict[str, Any]]:
    """Shape of a track at ``time_ms`` or None when the track is not visible there."""
    if not keyframes:
        return None
    first, last = keyframes[0], keyframes[-1]
    if len(keyframes) == 1 and not first.get("trackId"):
        tolerance_ms = LEGACY_TOLERANCE_MS

    if time_ms < first["timestampMs"] - tolerance_ms:
        return None
    if time_ms <= first["timestampMs"]:
        return None if first.get("outside") else _shape(first, False)
    if time_ms >= last["timestampMs"]:
        if time_ms - last["timestampMs"] > tolerance_ms or last.get("outside"):
            return None
        return _shape(last, False)

    previous, nxt = first, last
    for previous, nxt in zip(keyframes, keyframes[1:]):
        if previous["timestampMs"] <= time_ms < nxt["timestampMs"]:
            break
    if previous.get("outside"):
        return None
    if previous["timestampMs"] == time_ms:
        return _shape(previous, False)
    if nxt.get("outside"):
        return _shape(previous, True)
    span = nxt["timestampMs"] - previous["timestampMs"]
    ratio = (time_ms - previous["timestampMs"]) / span if span else 0.0
    return _interpolate(previous, nxt, ratio)


def annotations_at(
    annotations: list[dict[str, Any]],
    time_ms: float,
    tolerance_ms: float = DEFAULT_TOLERANCE_MS,
) -> list[dict[str, Any]]:
    """Per-track visible annotations at ``time_ms`` (one dict per visible track)."""
    visible: list[dict[str, Any]] = []
    for key, keyframes in group_tracks(annotations).items():
        shape = shape_at(keyframes, time_ms, tolerance_ms)
        if shape is None:
            continue
        reference = keyframes[0]
        visible.append(
            {
                "trackId": key,
                "label": reference.get("classification") or reference.get("label"),
                **shape,
            }
        )
    return visible
