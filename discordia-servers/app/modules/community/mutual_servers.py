"""Own the public-profile membership intersection without account discovery.

The authenticated viewer may read only communities also containing the explicit
target. Current membership and community availability belong to Servers; Users
separately decides public-profile account availability. The application bounds
one page and depends on a repository contract, never another owner database.
"""

from dataclasses import dataclass
from typing import Protocol
from uuid import UUID


class MutualServersRequestError(RuntimeError):
    """The bounded page or current-pair anchor is unavailable."""


class MutualServersUnavailableError(RuntimeError):
    """The owner could not establish a current intersection; this is not empty."""


@dataclass(frozen=True)
class MutualServer:
    id: UUID
    name: str
    icon_url: str | None


@dataclass(frozen=True)
class MutualServerPage:
    servers: tuple[MutualServer, ...]
    next_cursor: UUID | None


class MutualServersRepository(Protocol):
    async def page(
        self, viewer: UUID, target: UUID, limit: int, cursor: UUID | None
    ) -> MutualServerPage:
        """Resolve one current pair-qualified membership page, never all rosters."""
        ...


class ListMutualServers:
    """Expose only communities shared by the authenticated viewer and explicit target.

    Current membership and live-community predicates belong to this owner read;
    neither channel roles nor another service's private account fields are needed.
    A cursor supplies a position, never membership or resource authority.
    """

    def __init__(self, repository: MutualServersRepository) -> None:
        self.repository = repository

    async def get(
        self, viewer: UUID, target: UUID, limit: int, cursor: UUID | None
    ) -> MutualServerPage:
        """Bound one owner read before persistence, without inferring target state.

        The cursor is only an eligible membership position. Repository dependency
        failure propagates distinctly from an authoritative empty intersection.
        """
        if not 1 <= limit <= 50:
            raise MutualServersRequestError()
        return await self.repository.page(viewer, target, limit, cursor)
