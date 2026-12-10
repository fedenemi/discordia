"""Validate client voice commands and the transient inter-process protocol.

Participants are ephemeral socket identities, never login-session identifiers. Both
WebSocket frames and broker payloads are checked here before they can affect a room.
SDP and ICE are bounded negotiation data; they are neither stored nor logged.
"""

from typing import Annotated, Literal, Self
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field, TypeAdapter, model_validator


class VoiceModel(BaseModel):
    model_config = ConfigDict(extra="forbid")


class VoiceAudioState(VoiceModel):
    """Keep capture and playback declarations consistent at both wire boundaries.

    Old mute-only clients omit deafened and declare false. Reject contradictory
    pairs instead of normalizing them: consumers must never advertise silence
    while the same declaration says the microphone is active.
    """

    muted: bool = Field(default=False, strict=True)
    deafened: bool = Field(default=False, strict=True)

    @model_validator(mode="after")
    def consistent_audio(self) -> Self:
        """Validate complete declarations from clients and other instances alike."""
        if self.deafened and not self.muted:
            raise ValueError("Deafened participation must also be muted")
        return self


class VoiceJoin(VoiceAudioState):
    type: Literal["voice_join"]
    request_id: UUID
    server_id: UUID
    channel_id: UUID
    supports_listen_only: bool = Field(default=False, strict=True)


class VoiceSetMicrophone(VoiceAudioState):
    type: Literal["voice_set_microphone"]
    request_id: UUID
    participant_id: UUID
    muted: bool = Field(strict=True)


class VoiceLeave(VoiceModel):
    type: Literal["voice_leave"]
    request_id: UUID
    participant_id: UUID


class VoiceWatch(VoiceModel):
    type: Literal["voice_watch"]
    request_id: UUID
    server_id: UUID
    channel_id: UUID


class VoiceUnwatch(VoiceModel):
    type: Literal["voice_unwatch"]
    request_id: UUID
    server_id: UUID
    channel_id: UUID


class DescriptionSignal(VoiceModel):
    type: Literal["offer", "answer"]
    sdp: str = Field(min_length=1, max_length=16384)


class IceSignal(VoiceModel):
    type: Literal["ice"]
    candidate: str = Field(max_length=4096)
    sdp_mid: str | None = Field(default=None, max_length=256)
    sdp_mline_index: int | None = Field(default=None, ge=0, le=255)


Signal = Annotated[DescriptionSignal | IceSignal, Field(discriminator="type")]


class VoiceSignal(VoiceModel):
    type: Literal["voice_signal"]
    request_id: UUID
    participant_id: UUID
    target_id: UUID
    signal: Signal


VoiceCommand = TypeAdapter(
    Annotated[
        VoiceJoin | VoiceLeave | VoiceSignal | VoiceWatch | VoiceUnwatch | VoiceSetMicrophone,
        Field(discriminator="type"),
    ]
)


class Participant(VoiceAudioState):
    participant_id: UUID
    user_id: UUID
    can_speak: bool = Field(default=True, strict=True)


class Presence(VoiceModel):
    type: Literal["voice_presence.v1"] = "voice_presence.v1"
    instance_id: UUID
    server_id: UUID
    channel_id: UUID
    sequence: int = Field(gt=0)
    participants: list[Participant]
    request_snapshot: bool = False


class RoutedSignal(VoiceModel):
    type: Literal["voice_signal.v1"] = "voice_signal.v1"
    instance_id: UUID
    server_id: UUID
    channel_id: UUID
    sender: Participant
    command: VoiceSignal


VoiceEnvelope = TypeAdapter(Annotated[Presence | RoutedSignal, Field(discriminator="type")])
