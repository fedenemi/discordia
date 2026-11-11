"""Define private-call control and bounded negotiation on the existing socket.

Endpoint IDs identify one temporary socket, never a login session. Only control
metadata is durable; SDP/ICE remains transient and must never enter call storage.
"""

from datetime import datetime
from typing import Annotated, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, TypeAdapter, model_validator

from app.modules.realtime.voice_schemas import Signal

LIVE_STATES = ["ringing", "active"]
EndReason = Literal[
    "rejected", "cancelled", "hung_up", "no_answer", "disconnected", "transport_unavailable"
]


class CallModel(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)


class CallStart(CallModel):
    type: Literal["call.start.v1"]
    request_id: UUID
    conversation_id: UUID


class CallAction(CallModel):
    type: Literal["call.accept.v1", "call.reject.v1", "call.end.v1"]
    request_id: UUID
    call_id: UUID


class CallSync(CallModel):
    type: Literal["call.sync.v1"]
    request_id: UUID
    call_id: UUID | None = None


class CallSignal(CallModel):
    type: Literal["call.signal.v1"]
    request_id: UUID
    call_id: UUID
    signal: Signal


CallCommand = TypeAdapter(
    Annotated[CallStart | CallAction | CallSync | CallSignal, Field(discriminator="type")]
)


class CallRecord(CallModel):
    """Keep shared decisions and independent endpoint leases in one atomic document.

    The two participant keys reserve both users through one partial unique index.
    Lease renewals do not change the public revision; only lifecycle transitions do.
    Ended records retain start-attempt identity for a bounded retry window.
    """

    id: UUID
    conversation_id: UUID
    request_id: UUID
    caller_id: UUID
    callee_id: UUID
    participants: tuple[UUID, UUID]
    caller_endpoint: UUID
    callee_endpoint: UUID | None = None
    state: Literal["ringing", "active", "ended"] = "ringing"
    revision: int = Field(default=0, ge=0)
    created_at: datetime
    ring_deadline: datetime
    caller_expires_at: datetime
    callee_expires_at: datetime | None = None
    expires_at: datetime
    ended_at: datetime | None = None
    purge_at: datetime | None = None
    reason: EndReason | None = None

    @model_validator(mode="after")
    def validate_ownership(self):
        """Reject corrupt ownership and impossible lifecycle combinations on reads."""
        if self.caller_id == self.callee_id or self.participants != (
            self.caller_id,
            self.callee_id,
        ):
            raise ValueError("invalid private-call participants")
        if self.state == "active" and (
            self.callee_endpoint is None or self.callee_expires_at is None
        ):
            raise ValueError("active calls need an answering endpoint")
        if (self.state == "ended") != (self.ended_at is not None and self.reason is not None):
            raise ValueError("invalid private-call termination")
        return self

    def owns(self, user: UUID, endpoint: UUID) -> bool:
        """Distinguish the selected socket from other sessions of the same user."""
        return (user == self.caller_id and endpoint == self.caller_endpoint) or (
            user == self.callee_id and endpoint == self.callee_endpoint
        )

    def public(self) -> dict:
        """Expose lifecycle facts without attempt keys, private sessions or leases."""
        return self.model_dump(
            mode="json",
            include={
                "id",
                "conversation_id",
                "caller_id",
                "callee_id",
                "caller_endpoint",
                "callee_endpoint",
                "state",
                "revision",
                "created_at",
                "ring_deadline",
                "ended_at",
                "reason",
            },
        )


class CallChanged(CallModel):
    type: Literal["call.changed.v1"] = "call.changed.v1"
    call_id: UUID


class RoutedCallSignal(CallModel):
    type: Literal["call.signal.v1"] = "call.signal.v1"
    call_id: UUID
    source_endpoint: UUID
    target_endpoint: UUID
    revision: int = Field(ge=0)
    signal: Signal


CallEnvelope = TypeAdapter(Annotated[CallChanged | RoutedCallSignal, Field(discriminator="type")])
