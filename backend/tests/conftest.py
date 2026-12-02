import os
import sys
from pathlib import Path

os.environ["STORAGE_BACKEND"] = "local"
os.environ["MLFLOW_ENABLED"] = "false"
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import cv2  # noqa: E402
import numpy as np  # noqa: E402
import pytest  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402


@pytest.fixture()
def client(tmp_path, monkeypatch):
    from app import database, storage as storage_module
    from app.services import platform_media

    monkeypatch.setattr(database, "DB_PATH", tmp_path / "test.db")
    monkeypatch.setattr(storage_module, "LOCAL_OBJECT_DIR", tmp_path / "objects")
    monkeypatch.setattr(platform_media, "MEDIA_CACHE_DIR", tmp_path / "media-cache")
    monkeypatch.setattr(platform_media, "FRAME_CACHE_DIR", tmp_path / "frame-cache")
    storage_module.storage.local = True

    from app.main import app

    with TestClient(app) as test_client:
        yield test_client


def png_bytes(width=200, height=100, color=(40, 120, 220)):
    image = np.zeros((height, width, 3), dtype=np.uint8)
    image[:] = color
    cv2.rectangle(image, (40, 20), (120, 80), (255, 255, 255), -1)
    ok, buffer = cv2.imencode(".png", image)
    assert ok
    return buffer.tobytes()


@pytest.fixture()
def make_video(tmp_path):
    """A short synthetic clip with a white square moving to the right."""

    def build(frames=30, fps=10, size=(160, 120)):
        path = tmp_path / "moving.mp4"
        writer = cv2.VideoWriter(str(path), cv2.VideoWriter_fourcc(*"mp4v"), fps, size)
        for index in range(frames):
            frame = np.full((size[1], size[0], 3), 30, dtype=np.uint8)
            x = 10 + index * 3
            cv2.rectangle(frame, (x, 40), (x + 30, 70), (255, 255, 255), -1)
            writer.write(frame)
        writer.release()
        return path.read_bytes()

    return build
