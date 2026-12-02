import io
import logging
import mimetypes
import os
from pathlib import Path
from typing import Optional

from minio import Minio
from minio.error import S3Error

from .config import (
    DATA_DIR,
    MINIO_ACCESS_KEY,
    MINIO_BUCKET,
    MINIO_ENDPOINT,
    MINIO_SECRET_KEY,
    MINIO_SECURE,
)

logger = logging.getLogger(__name__)


STORAGE_BACKEND = os.getenv("STORAGE_BACKEND", "auto").lower()
LOCAL_OBJECT_DIR = DATA_DIR / "objects"


class MinioStorage:
    """MinIO-backed object storage with a local-disk fallback.

    With STORAGE_BACKEND=auto (default) the backend falls back to local disk when MinIO
    is unreachable at startup, so the app stays fully usable without Docker.
    """

    def __init__(self) -> None:
        self.local = STORAGE_BACKEND == "local"
        self.client = Minio(
            MINIO_ENDPOINT,
            access_key=MINIO_ACCESS_KEY,
            secret_key=MINIO_SECRET_KEY,
            secure=MINIO_SECURE,
        )
        self.bucket = MINIO_BUCKET

    def _local_path(self, object_key: str) -> Path:
        path = (LOCAL_OBJECT_DIR / object_key).resolve()
        if LOCAL_OBJECT_DIR.resolve() not in path.parents:
            raise ValueError("Invalid object key")
        return path

    def ensure_bucket(self) -> None:
        if self.local:
            LOCAL_OBJECT_DIR.mkdir(parents=True, exist_ok=True)
            return
        try:
            if not self.client.bucket_exists(self.bucket):
                self.client.make_bucket(self.bucket)
                logger.info("Created MinIO bucket: %s", self.bucket)
        except Exception as exc:
            if STORAGE_BACKEND == "minio":
                logger.warning("MinIO bucket setup failed: %s", exc)
                raise
            logger.warning("MinIO unavailable (%s); using local disk storage at %s", exc, LOCAL_OBJECT_DIR)
            self.local = True
            LOCAL_OBJECT_DIR.mkdir(parents=True, exist_ok=True)

    def upload(self, object_key: str, data: bytes, content_type: str) -> None:
        if self.local:
            path = self._local_path(object_key)
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(data)
            return
        self.client.put_object(
            self.bucket,
            object_key,
            io.BytesIO(data),
            length=len(data),
            content_type=content_type,
        )

    def get_object(self, object_key: str) -> tuple[bytes, Optional[str]]:
        if self.local:
            path = self._local_path(object_key)
            if not path.is_file():
                raise FileNotFoundError(object_key)
            return path.read_bytes(), mimetypes.guess_type(path.name)[0]
        response = self.client.get_object(self.bucket, object_key)
        try:
            data = response.read()
            content_type = response.headers.get("Content-Type")
            return data, content_type
        finally:
            response.close()
            response.release_conn()

    def delete(self, object_key: str) -> None:
        if self.local:
            self._local_path(object_key).unlink(missing_ok=True)
            return
        try:
            self.client.remove_object(self.bucket, object_key)
        except S3Error as exc:
            logger.warning("Failed to delete MinIO object %s: %s", object_key, exc)

    @staticmethod
    def path_to_object_key(file_path: str) -> str:
        return file_path.lstrip("/")

    @staticmethod
    def object_key_to_path(object_key: str) -> str:
        return f"/{object_key}"


storage = MinioStorage()
