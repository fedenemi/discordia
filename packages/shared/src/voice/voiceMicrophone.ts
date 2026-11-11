import type { VoiceEvent, VoiceParticipant } from './voiceProtocol';

export type VoiceMicrophoneSnapshot = Readonly<{
  muted: boolean;
  deafened?: boolean;
  canSpeak?: boolean;
  trackAvailable: boolean;
  announcement: 'idle' | 'confirmed' | 'pending' | 'error';
  error?: string;
}>;

type AudioTrack = { enabled: boolean; readyState: string };
type Options = Readonly<{
  initialMuted: boolean;
  initialDeafened?: boolean;
  channelId: string;
  getTracks: () => readonly AudioTrack[];
  send: (command: Record<string, unknown>) => boolean;
  newRequestId: () => string;
  onChange: () => void;
}>;

/**
 * Keep local capture/playback separate from the server's acceptance of its announcement.
 * The platform owns tracks and transport; this class shares the actual business
 * rule across Web and Android. One request may be pending, with a ten-second
 * deadline. Local mute stays available during pending unmute; its announcement
 * follows that request. Deafening shares the same pending command and newest
 * desired pair; it never waits to silence local audio. A failed announcement
 * never reverses the local choice.
 * Rosters may revoke speech capability; only a matching ACK settles our command.
 */
export class VoiceMicrophone {
  private state: VoiceMicrophoneSnapshot;
  private participant?: VoiceParticipant;
  private requestId?: string;
  private announcedMuted?: boolean;
  private announcedDeafened?: boolean;
  private issued = new Set<string>();
  private timer?: ReturnType<typeof setTimeout>;

  constructor(private readonly options: Options) {
    this.state = {
      muted: options.initialMuted || options.initialDeafened === true,
      deafened: options.initialDeafened ?? false,
      trackAvailable: false,
      announcement: 'idle',
    };
  }

  get snapshot(): VoiceMicrophoneSnapshot {
    return this.state;
  }

  /** Apply the retained choice before any peer can receive the captured track. */
  prepare(): boolean {
    return this.applyTracks(this.state.muted);
  }

  admitted(participant: VoiceParticipant): void {
    this.participant = participant;
    this.setCanSpeak(participant.can_speak !== false);
    this.state = {
      ...this.state,
      announcement:
        participant.muted === this.state.muted &&
        (participant.deafened ?? false) === this.state.deafened
          ? 'confirmed'
          : 'error',
      error:
        participant.muted === this.state.muted &&
        (participant.deafened ?? false) === this.state.deafened
          ? undefined
          : 'La sala no confirmó el estado del micrófono. Reintentá el aviso.',
    };
  }

  /** Apply provider capability without letting restoration enable capture. */
  setCanSpeak(canSpeak: boolean): void {
    const wasDenied = this.state.canSpeak === false;
    if (!canSpeak) {
      for (const track of this.options.getTracks()) track.enabled = false;
    }
    this.state = {
      ...this.state,
      canSpeak,
      muted: !canSpeak || wasDenied ? true : this.state.muted,
      announcement:
        (!canSpeak || wasDenied) &&
        !this.requestId &&
        this.state.announcement !== 'error'
          ? 'confirmed'
          : this.state.announcement,
      error: this.state.error,
    };
    this.options.onChange();
  }

  /**
   * Disable/enable live outgoing tracks first, then publish an absolute state.
   * Repeating the same state after an uncertain ACK is safe. Never stop tracks
   * for mute: stopping ends capture and would require another permission/capture
   * cycle. Incoming tracks and peer negotiation are untouched.
   */
  setMuted(muted: boolean): void {
    if (
      !this.participant ||
      (this.requestId && !muted) ||
      (!muted && this.state.canSpeak === false)
    )
      return;
    if (!this.applyTracks(muted)) return;
    this.state = {
      ...this.state,
      muted,
      deafened: muted ? this.state.deafened : false,
      announcement: 'pending',
    };
    if (this.requestId) {
      this.options.onChange();
      return;
    }
    this.announce();
  }

  /** Silence playback even for a listener without capture. Both flags are one
   * declaration; restoring playback leaves the microphone muted. Platforms apply
   * this snapshot to their playback elements immediately, before any ACK arrives.
   */
  setDeafened(deafened: boolean): void {
    if (!this.participant) return;
    if (deafened) this.applyTracks(true);
    this.state = {
      ...this.state,
      muted: deafened || this.state.muted,
      deafened,
      announcement: 'pending',
    };
    if (!this.requestId) this.announce();
    else this.options.onChange();
  }

  /** Serialize announcements, but never make a pending unmute delay local silence. */
  private announce(): void {
    if (!this.participant) return;
    this.announcedMuted = this.state.muted;
    this.announcedDeafened = this.state.deafened ?? false;
    this.requestId = this.options.newRequestId();
    this.issued.add(this.requestId);
    if (this.issued.size > 32)
      this.issued.delete(this.issued.values().next().value!);
    this.timer = setTimeout(() => this.settle(false), 10_000);
    try {
      if (
        !this.options.send({
          type: 'voice_set_microphone',
          request_id: this.requestId,
          participant_id: this.participant.participant_id,
          muted: this.announcedMuted,
          ...(this.participant.deafened !== undefined || this.announcedDeafened
            ? { deafened: this.announcedDeafened }
            : {}),
        })
      )
        this.settle(false);
    } catch {
      this.settle(false);
    }
    this.options.onChange();
  }

  /** Ignore foreign, old and contradictory confirmations, including late retries. */
  accept(event: Extract<VoiceEvent, { type: 'voice_microphone_set' }>): void {
    if (
      !this.requestId ||
      event.request_id !== this.requestId ||
      event.channel_id !== this.options.channelId ||
      event.participant.participant_id !== this.participant?.participant_id ||
      event.participant.user_id !== this.participant.user_id ||
      event.participant.muted !== this.announcedMuted ||
      (event.participant.deafened ?? false) !== this.announcedDeafened
    )
      return;
    this.settle(true);
  }

  /** Expected command errors are recoverable; admission loss stays with the room. */
  handleError(requestId: string | null): boolean {
    if (!requestId || !this.issued.has(requestId)) return false;
    if (requestId === this.requestId) this.settle(false);
    return true;
  }

  private applyTracks(muted: boolean): boolean {
    const tracks = this.options.getTracks();
    if (
      !muted &&
      (!tracks.length || tracks.some((track) => track.readyState !== 'live'))
    ) {
      this.state = {
        ...this.state,
        trackAvailable: false,
        announcement: 'error',
        error: 'El micrófono no está disponible. Salí de voz y volvé a entrar.',
      };
      this.options.onChange();
      return false;
    }
    for (const track of tracks) track.enabled = !muted;
    this.state = {
      ...this.state,
      trackAvailable: tracks.some((track) => track.readyState === 'live'),
    };
    return true;
  }

  /**
   * An ACK settles the value sent, not a newer local choice. After ACK, rejection
   * or timeout, publish a queued mute before calling anything confirmed. The old
   * unmute can never enable tracks again; only a new explicit action can do that.
   */
  private settle(confirmed: boolean): void {
    const announced = this.announcedMuted;
    const deafened = this.announcedDeafened;
    clearTimeout(this.timer);
    this.requestId = undefined;
    this.announcedMuted = undefined;
    this.announcedDeafened = undefined;
    if (
      this.participant &&
      (announced !== this.state.muted || deafened !== this.state.deafened)
    ) {
      this.announce();
      return;
    }
    this.state = {
      ...this.state,
      announcement: confirmed ? 'confirmed' : 'error',
      error: confirmed
        ? undefined
        : 'No pudimos confirmar el aviso a los demás. Reintentá el aviso.',
    };
    this.options.onChange();
  }

  /** Departure cancels the deadline and makes all old commands inert. */
  close(): void {
    clearTimeout(this.timer);
    this.requestId = undefined;
    this.participant = undefined;
    this.announcedMuted = undefined;
    this.announcedDeafened = undefined;
    this.issued.clear();
    this.state = {
      muted: this.state.muted,
      deafened: this.state.deafened,
      trackAvailable: false,
      announcement: 'idle',
    };
  }
}

export function voiceMicrophoneFeedback(
  state: VoiceMicrophoneSnapshot,
): string {
  if (state.canSpeak === false)
    return 'Solo escucha: tu rol no permite hablar.';
  if (!state.trackAvailable) return state.error ?? 'Micrófono no disponible.';
  const local = state.muted ? 'Micrófono silenciado.' : 'Micrófono activo.';
  if (state.announcement === 'pending') return `${local} Avisando a los demás…`;
  if (state.announcement === 'error') return `${local} ${state.error}`;
  return local;
}

/** Missing state from an older service must not be presented as confirmed audio. */
export function voiceParticipantMicrophoneLabel(
  participant: VoiceParticipant,
): string {
  if (participant.muted === undefined)
    return 'Estado de micrófono no disponible';
  return participant.muted ? 'Micrófono silenciado' : 'Micrófono activo';
}
