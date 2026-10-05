"""Immutable object storage integrations owned by the Servers service."""

from app.core.config import Settings
from app.integrations.object_storage.cloudinary_storage import (
    CloudinaryServerIconStorage,
)
from app.integrations.object_storage.local_cdn_storage import (
    LocalCdnServerIconStorage,
)
from app.integrations.object_storage.ports import (
    ServerIconStorage,
    ServerIconStorageError,
    ServerIconStorageUnavailableError,
    ValidatedServerIcon,
)


def build_server_icon_storage(settings: Settings) -> ServerIconStorage | None:
    """Prefer Cloudinary, then use the isolated local CDN when configured."""
    if settings.cloudinary is not None:
        return CloudinaryServerIconStorage(settings.cloudinary)
    if (
        settings.cdn_upload_url is not None
        and settings.cdn_public_url is not None
        and settings.cdn_upload_credential is not None
    ):
        return LocalCdnServerIconStorage(
            str(settings.cdn_upload_url),
            str(settings.cdn_public_url),
            settings.cdn_upload_credential.get_secret_value(),
        )
    return None


__all__ = [
    "CloudinaryServerIconStorage",
    "LocalCdnServerIconStorage",
    "ServerIconStorage",
    "ServerIconStorageError",
    "ServerIconStorageUnavailableError",
    "ValidatedServerIcon",
    "build_server_icon_storage",
]
