import {
  privateCallLabel,
  sampleVoiceActivity,
  voiceMicrophoneFeedback,
  type PrivateCallView,
  type VoiceActivitySample,
  type VoiceParticipant,
  type VoiceRoomView,
} from '@discordia/shared';

import type { AudioSessionWant } from '../../platform/audioSessionModel';

/** Presentation data for a participant; names come from the presence watch. */
export type VoiceProfile = Readonly<{ displayName: string; avatarUrl?: string | null }>;

export type VoiceSeat = Readonly<{
  participantId: string;
  userId: string;
  name: string;
  avatarUrl?: string | null;
  self: boolean;
  muted: boolean;
  deafened: boolean;
  /** False for a member whose role only allows listening. */
  canSpeak: boolean;
}>;

/**
 * Seats of a voice room in display order: the user first, then the others by
 * name. The same account can sit twice (two devices), so seats are keyed by
 * participant id, never by user id.
 */
export function voiceSeats(
  participants: readonly VoiceParticipant[],
  ownParticipantId: string | undefined,
  profiles: ReadonlyMap<string, VoiceProfile>,
): VoiceSeat[] {
  const seats = participants.map(participant => {
    const profile = profiles.get(participant.user_id);
    return {
      participantId: participant.participant_id,
      userId: participant.user_id,
      name: profile?.displayName ?? 'Participante',
      avatarUrl: profile?.avatarUrl,
      self: participant.participant_id === ownParticipantId,
      muted: participant.muted === true,
      deafened: participant.deafened === true,
      canSpeak: participant.can_speak !== false,
    };
  });
  return seats.sort(
    (a, b) =>
      Number(b.self) - Number(a.self) ||
      a.name.localeCompare(b.name, 'es-AR') ||
      a.participantId.localeCompare(b.participantId),
  );
}

export type SpeakingState = ReadonlyMap<string, VoiceActivitySample>;

/**
 * Advance the speaking gate for every seat with one reading of audio levels.
 * A muted seat never speaks, whatever its level says, and a seat that left is
 * dropped so its sample cannot leak into a participant that joins later.
 */
export function nextSpeaking(
  previous: SpeakingState,
  seats: readonly VoiceSeat[],
  levels: ReadonlyMap<string, number>,
  now: number,
): Map<string, VoiceActivitySample> {
  const next = new Map<string, VoiceActivitySample>();
  for (const seat of seats) {
    const level = seat.muted
      ? undefined
      : levels.get(seat.self ? 'self' : seat.participantId);
    next.set(
      seat.participantId,
      sampleVoiceActivity(level, now, previous.get(seat.participantId)),
    );
  }
  return next;
}

/** Whether two speaking states would draw differently. */
export function sameSpeakers(a: SpeakingState, b: SpeakingState): boolean {
  if (a.size !== b.size) return false;
  for (const [id, sample] of a) {
    if (b.get(id)?.speaking !== sample.speaking) return false;
  }
  return true;
}

/** Whether this device is in live audio, about to be, or not at all. */
export type LiveAudio = 'none' | 'pending' | 'live';

/** A private call outranks a voice room, as in the floating bar. */
export function liveAudio(
  room: VoiceRoomView,
  call: PrivateCallView | undefined,
): LiveAudio {
  const state = call?.selected ? call.call?.state : undefined;
  if (state === 'active') return 'live';
  if (state === 'ringing') return 'pending';
  if (room.status === 'joined') return 'live';
  return room.status === 'joining' ? 'pending' : 'none';
}

/**
 * The touch cue a change of live audio deserves: one when audio really starts
 * and one when it stops. Connecting and ringing are silent, so a failed join
 * never buzzes twice.
 */
export function liveAudioCue(
  before: LiveAudio,
  after: LiveAudio,
): 'joined' | 'left' | undefined {
  if (after === 'live' && before !== 'live') return 'joined';
  if (before === 'live' && after !== 'live') return 'left';
  return undefined;
}

/**
 * The foreground audio session live audio needs, or nothing. It is asked for
 * as soon as a join or an outgoing call starts, because Android only lets the
 * service start while the app is on screen; an own call outranks a room, as in
 * the floating bar. The text is what the ongoing notification shows.
 */
export function audioSessionWant(
  room: VoiceRoomView,
  channelName: string | undefined,
  call: PrivateCallView | undefined,
  contact: string,
  microphone: boolean,
): AudioSessionWant | undefined {
  const state = call?.selected ? call.call?.state : undefined;
  if (state === 'active' || state === 'ringing') {
    const text = contact ? `En llamada con ${contact}` : 'En una llamada';
    return { kind: 'call', text, microphone };
  }
  if (room.status !== 'joined' && room.status !== 'joining') return undefined;
  const text = channelName ? `En el canal de voz ${channelName}` : 'En un canal de voz';
  return { kind: 'room', text, microphone };
}

export type CallBarModel =
  | Readonly<{ kind: 'room'; title: string; detail: string; muted: boolean }>
  | Readonly<{
      kind: 'call';
      title: string;
      detail: string;
      muted: boolean;
      /** The call is over and only waits to be dismissed. */
      ended: boolean;
      /** This device takes part (it started or accepted the call). */
      own: boolean;
    }>;

/**
 * What the floating bar shows. A private call wins over a voice room: joining
 * one retires the other's audio, so at most one of them is really live, and a
 * ringing or ended call is the one that needs the user's attention.
 */
export function callBarModel(
  room: VoiceRoomView,
  channelName: string | undefined,
  call: PrivateCallView | undefined,
  contact: string,
): CallBarModel | undefined {
  if (call?.call && !call.incoming) {
    return {
      kind: 'call',
      title: contact,
      detail: call.error ?? privateCallLabel(call) ?? '',
      muted: call.muted,
      ended: call.call.state === 'ended',
      own: call.selected,
    };
  }
  if (room.status === 'idle') return undefined;
  return {
    kind: 'room',
    title: channelName ?? 'Canal de voz',
    detail:
      room.status === 'joining' || !room.microphone
        ? 'Conectando…'
        : voiceMicrophoneFeedback(room.microphone),
    muted: room.microphone?.muted ?? false,
  };
}
