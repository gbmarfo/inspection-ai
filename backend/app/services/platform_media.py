"""Local access to image/video media for the annotation platform (decode, frame fetch, cache)."""

from __future__ import annotations

import threading
from pathlib import Path
from typing import Any

import cv2
import numpy as np

from ..config import DATA_DIR, PUBLIC_DIR
from ..storage import MinioStorage, storage

MEDIA_CACHE_DIR = DATA_DIR / "media-cache"
FRAME_CACHE_DIR = DATA_DIR / "frame-cache"

_cache_lock = threading.Lock()


class MediaError(Exception):
    pass


def resolve_media_path(file_path: str) -> Path:
    """Map a stored ``images.file_path`` to a readable local file."""
    if file_path.startswith("/assets/"):
        assets_root = (PUBLIC_DIR / "assets").resolve()
        local = (assets_root / file_path[len("/assets/"):]).resolve()
        if assets_root not in local.parents or not local.is_file():
            raise MediaError(f"Media file not found: {file_path}")
        return local

    if file_path.startswith("/uploads/"):
        object_key = MinioStorage.path_to_object_key(file_path)
        cached = MEDIA_CACHE_DIR / Path(file_path).name
        with _cache_lock:
            if not cached.is_file():
                MEDIA_CACHE_DIR.mkdir(parents=True, exist_ok=True)
                try:
                    data, _ = storage.get_object(object_key)
                except Exception as exc:
                    raise MediaError(f"Could not read uploaded media: {exc}") from exc
                tmp = cached.with_suffix(cached.suffix + ".part")
                tmp.write_bytes(data)
                tmp.replace(cached)
        return cached

    candidate = Path(file_path)
    if candidate.is_file():
        return candidate
    raise MediaError(f"Unsupported media path: {file_path}")


def read_image_bgr(file_path: str) -> np.ndarray:
    path = resolve_media_path(file_path)
    image = cv2.imread(str(path))
    if image is None:
        raise MediaError(f"Failed to decode image: {file_path}")
    return image


def open_video(file_path: str) -> cv2.VideoCapture:
    capture = cv2.VideoCapture(str(resolve_media_path(file_path)))
    if not capture.isOpened():
        raise MediaError(f"Failed to open video: {file_path}")
    return capture


def video_info(file_path: str) -> dict[str, Any]:
    capture = open_video(file_path)
    try:
        fps = capture.get(cv2.CAP_PROP_FPS) or 0.0
        frame_count = int(capture.get(cv2.CAP_PROP_FRAME_COUNT) or 0)
        width = int(capture.get(cv2.CAP_PROP_FRAME_WIDTH) or 0)
        height = int(capture.get(cv2.CAP_PROP_FRAME_HEIGHT) or 0)
    finally:
        capture.release()
    if fps <= 0:
        fps = 30.0
    return {
        "fps": round(fps, 4),
        "frameCount": frame_count,
        "width": width,
        "height": height,
        "durationMs": int(round(frame_count / fps * 1000)) if frame_count else 0,
    }


def frame_index_at(time_ms: float, fps: float, frame_count: int = 0) -> int:
    index = max(0, int(round(time_ms / 1000.0 * fps)))
    if frame_count:
        index = min(index, frame_count - 1)
    return index


def read_video_frame(file_path: str, time_ms: float) -> np.ndarray:
    capture = open_video(file_path)
    try:
        fps = capture.get(cv2.CAP_PROP_FPS) or 30.0
        frame_count = int(capture.get(cv2.CAP_PROP_FRAME_COUNT) or 0)
        capture.set(cv2.CAP_PROP_POS_FRAMES, frame_index_at(time_ms, fps, frame_count))
        ok, frame = capture.read()
    finally:
        capture.release()
    if not ok or frame is None:
        raise MediaError(f"Could not read a frame at {int(time_ms)} ms")
    return frame


def encode_jpeg(frame: np.ndarray, quality: int = 90) -> bytes:
    ok, buffer = cv2.imencode(".jpg", frame, [int(cv2.IMWRITE_JPEG_QUALITY), quality])
    if not ok:
        raise MediaError("Failed to encode frame")
    return buffer.tobytes()


def cached_frame_path(image_id: str, file_path: str, time_ms: float) -> Path:
    """Write the frame at ``time_ms`` to the frame cache and return its path."""
    info = video_info(file_path)
    index = frame_index_at(time_ms, info["fps"], info["frameCount"])
    FRAME_CACHE_DIR.mkdir(parents=True, exist_ok=True)
    path = FRAME_CACHE_DIR / f"{image_id}_{index}.jpg"
    if not path.is_file():
        frame = read_video_frame(file_path, index / info["fps"] * 1000)
        path.write_bytes(encode_jpeg(frame))
    return path
