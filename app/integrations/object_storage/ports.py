"""Storage contract for immutable server icon uploads."""

from dataclasses import dataclass
from typing import Protocol


@dataclass(frozen=True, slots=True)
class ValidatedServerIcon:
    """Bounded, fully decoded image bytes with a MIME-checked detected format.

    This value contains no client filename or provider URL. Storage adapters may use
    its fixed extension and media type, but credentials and destination policy stay
    in server-side configuration.
    """

    content: bytes
    mime_type: str
    extension: str


class ServerIconStorageError(RuntimeError):
    """A configured provider rejected or failed to store an icon."""


class ServerIconStorageUnavailableError(RuntimeError):
    """No server icon provider is configured for this runtime."""


class ServerIconStorage(Protocol):
    """Store an immutable validated image without exposing provider credentials.

    Adapters return only a validated public URL. A timeout can leave an object whose
    outcome is unknown, so callers must not assume cancellation rolled the provider
    operation back or retry the same write under a new object identity.
    """

    async def upload(self, icon: ValidatedServerIcon) -> str:
        """Upload ``icon`` without retries or overwriting an existing object.

        The adapter owns provider authentication, bounded I/O, and response URL
        validation; the caller persists only the returned URL with server metadata.
        """
        ...
