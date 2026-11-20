import { getActiveSession } from '../auth/activeSession';
import { claimConversationAudio } from './audioOwnership';
import {
  VoiceMicrophone,
  type VoiceMicrophoneSnapshot,
} from './voiceMicrophone';
import {
  parseVoiceEvent,
  type VoiceEvent,
  type VoiceParticipant,
  type VoiceSignal,
} from './voiceProtocol';
import { VoiceRoomPeers, type VoiceRoomMedia } from './voiceRoomPeers';

export type { VoicePeerDevice, VoiceRoomMedia } from './voiceRoomPeers';

/**
 * Capture the microphone for one room. Reject when capture is impossible or
 * refused: the room is then joined without tracks, as a listener.
 */
export type VoiceRoomMediaFactory = (
  signal: AbortSignal,
) => Promise<VoiceRoomMedia>;

export type VoiceRoomOptions = Readonly<{
  base: string;
  open: (url: string, token: string) => WebSocket;
  media: VoiceRoomMediaFactory;
  createId: () => string;
}>;

export type VoiceRoomView = Readonly<{
  status: 'idle' | 'joining' | 'joined';
  serverId?: string;
  channelId?: string;
  /** Our own participant id while joined. */
  participantId?: string;
  participants: readonly VoiceParticipant[];
  microphone?: VoiceMicrophoneSnapshot;
  /** Why the last room ended, as display-ready text; cleared by the next join. */
  notice: string | null;
}>;

const LEFT_NOTICES: Record<string, string> = {
  switched: 'Entraste a otro canal de voz.',
  disconnected: 'Se perdió la conexión con el canal de voz.',
  access_revoked: 'Ya no tenés permiso para estar en este canal de voz.',
  channel_deleted: 'El canal de voz fue eliminado.',
  server_suspended: 'El servidor está suspendido.',
  server_deleted: 'El servidor fue eliminado.',
  unavailable: 'El canal de voz no está disponible por el momento.',
  shutdown: 'El servicio de voz se está reiniciando. Volvé a entrar.',
  voice_forbidden: 'No tenés permiso para entrar a este canal de voz.',
  voice_unavailable: 'El canal de voz no está disponible por el momento.',
  invalid_voice_command: 'No pudimos entrar al canal de voz.',
};

/** Display text for a `voice_left` reason or a join error code. */
export function voiceRoomNotice(reason: string): string | null {
  if (reason === 'left') return null;
  return LEFT_NOTICES[reason] ?? 'Saliste del canal de voz.';
}

const idle: VoiceRoomView = { status: 'idle', participants: [], notice: null };

type Room = {
  serverId: string;
  channelId: string;
  socket: WebSocket;
  joinRequest: string;
  controller: AbortController;
  release: () => void;
  media?: VoiceRoomMedia;
  microphone?: VoiceMicrophone;
  peers?: VoiceRoomPeers;
  participantId?: string;
};

/**
 * One login's voice room. A device joins at most one room: joining another
 * leaves the current one first, and joining claims the device's conversation
 * audio so a private call and a voice room never capture at the same time.
 *
 * The session owns the `/ws` connection for the room, admission, the roster and
 * the peer mesh; the platform only supplies capture and peer connections. Every
 * callback is fenced by the room it was created for, so a late socket event,
 * capture result or negotiation step from a room that has ended cannot touch the
 * next one. Nothing is retried automatically after the room ends: the server
 * requires a fresh join, and the user decides when.
 */
export class VoiceRoomSession {
  private listeners = new Set<() => void>();
  private snapshot: VoiceRoomView = idle;
  private room?: Room;
  private muted = false;
  private deafened = false;

  constructor(private readonly options: VoiceRoomOptions) {}

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  getSnapshot = () => this.snapshot;

  /**
   * Video controls of the joined room, typed by the platform that made them.
   * Read on each view change: they appear with admission and go with the room.
   */
  video = () => this.room?.media?.video;

  private publish(patch: Partial<VoiceRoomView>): void {
    this.snapshot = { ...this.snapshot, ...patch };
    this.listeners.forEach((listener) => listener());
  }

  /** Enter a voice channel, leaving the current one if there is any. */
  join = (serverId: string, channelId: string): void => {
    const session = getActiveSession();
    if (!session) return;
    if (this.room?.channelId === channelId) return;
    this.end('left');
    const url = new URL('/ws', this.options.base);
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    const room: Room = {
      serverId,
      channelId,
      socket: this.options.open(url.toString(), session.accessToken),
      joinRequest: this.options.createId(),
      controller: new AbortController(),
      release: claimConversationAudio(() => this.leave()),
    };
    this.room = room;
    this.publish({
      status: 'joining',
      serverId,
      channelId,
      participantId: undefined,
      participants: [],
      microphone: undefined,
      notice: null,
    });
    room.socket.onmessage = (message) => this.receive(room, message.data);
    room.socket.onclose = () => this.ended(room, 'disconnected');
    room.socket.onerror = () => this.ended(room, 'disconnected');
  };

  /** Leave on the user's request; the server is told when the socket allows. */
  leave = (): void => this.end('left');

  setMuted = (muted: boolean): void => {
    this.muted = muted;
    this.room?.microphone?.setMuted(muted);
  };

  setDeafened = (deafened: boolean): void => {
    this.deafened = deafened;
    // Silence local playback at once; the announcement follows on its own.
    this.room?.media?.setDeafened(deafened);
    this.room?.microphone?.setDeafened(deafened);
  };

  dispose = (): void => {
    this.end('left');
    this.listeners.clear();
  };

  private send(room: Room, command: Record<string, unknown>): boolean {
    if (this.room !== room || room.socket.readyState !== 1) return false;
    room.socket.send(JSON.stringify(command));
    return true;
  }

  private receive(room: Room, raw: unknown): void {
    if (this.room !== room) return;
    const event = parseVoiceEvent(raw);
    if (!event) return;
    if (event.type === 'connected') void this.admit(room);
    else if (event.type === 'voice_joined') this.joined(room, event);
    else if (event.type === 'voice_participants') this.roster(room, event);
    else if (event.type === 'voice_signal') this.signal(room, event);
    else if (event.type === 'voice_microphone_set')
      room.microphone?.accept(event);
    else if (event.type === 'voice_left') {
      if (event.participant_id === room.participantId)
        this.ended(room, event.reason);
    } else if (event.type === 'error') this.failed(room, event);
  }

  /** Capture first, so the join already announces the real microphone state. */
  private async admit(room: Room): Promise<void> {
    try {
      room.media = await this.options.media(room.controller.signal);
    } catch {
      // No microphone: join as a listener rather than not at all.
    }
    if (this.room !== room) {
      room.media?.close();
      return;
    }
    const media = room.media;
    room.microphone = new VoiceMicrophone({
      initialMuted: this.muted || !media,
      initialDeafened: this.deafened,
      channelId: room.channelId,
      getTracks: () => media?.tracks() ?? [],
      send: (command) => this.send(room, command),
      newRequestId: this.options.createId,
      onChange: () => this.publishMicrophone(room),
    });
    room.microphone.prepare();
    media?.setDeafened(this.deafened);
    this.send(room, {
      type: 'voice_join',
      request_id: room.joinRequest,
      server_id: room.serverId,
      channel_id: room.channelId,
      muted: room.microphone.snapshot.muted,
      // Omitted when false (its default) so a service that predates
      // deafening still accepts the join.
      ...(this.deafened ? { deafened: true } : {}),
      supports_listen_only: true,
    });
  }

  private publishMicrophone(room: Room): void {
    if (this.room === room)
      this.publish({ microphone: room.microphone?.snapshot });
  }

  private joined(
    room: Room,
    event: Extract<VoiceEvent, { type: 'voice_joined' }>,
  ): void {
    if (event.request_id !== room.joinRequest || !room.microphone) return;
    const own = event.participant;
    room.participantId = own.participant_id;
    room.peers = new VoiceRoomPeers(own.participant_id, room.media, {
      send: (target, signal) => this.sendSignal(room, target, signal),
    });
    room.microphone.admitted(own);
    if (own.can_speak !== undefined) room.microphone.setCanSpeak(own.can_speak);
    this.publish({
      status: 'joined',
      participantId: own.participant_id,
      participants: [own],
      microphone: room.microphone.snapshot,
    });
  }

  private sendSignal(room: Room, target: string, signal: VoiceSignal): void {
    this.send(room, {
      type: 'voice_signal',
      request_id: this.options.createId(),
      participant_id: room.participantId,
      target_id: target,
      signal,
    });
  }

  private roster(
    room: Room,
    event: Extract<VoiceEvent, { type: 'voice_participants' }>,
  ): void {
    if (event.channel_id !== room.channelId || !room.peers) return;
    const own = event.participants.find(
      (item) => item.participant_id === room.participantId,
    );
    // A roster without us belongs to an older participation of this socket.
    if (!own) return;
    if (own.can_speak !== undefined)
      room.microphone?.setCanSpeak(own.can_speak);
    room.peers.reconcile(event.participants.map((item) => item.participant_id));
    this.publish({ participants: event.participants });
  }

  private signal(
    room: Room,
    event: Extract<VoiceEvent, { type: 'voice_signal' }>,
  ): void {
    if (
      event.channel_id !== room.channelId ||
      event.target_id !== room.participantId
    )
      return;
    room.peers?.receive(event.participant_id, event.request_id, event.signal);
  }

  private failed(
    room: Room,
    event: Extract<VoiceEvent, { type: 'error' }>,
  ): void {
    if (room.microphone?.handleError(event.request_id)) return;
    // Only a refused join ends the room; a lost signal is not fatal. A command
    // the server could not parse comes back without its request id, so before
    // admission any such error can only be about the join.
    const joining = !room.participantId;
    if (
      event.request_id === room.joinRequest ||
      (joining && event.request_id === null)
    )
      this.ended(room, event.code);
  }

  private end(reason: string): void {
    const room = this.room;
    if (!room) return;
    if (room.participantId)
      this.send(room, {
        type: 'voice_leave',
        request_id: this.options.createId(),
        participant_id: room.participantId,
      });
    this.ended(room, reason);
  }

  /** Release everything the room owns, exactly once. */
  private ended(room: Room, reason: string): void {
    if (this.room !== room) return;
    this.room = undefined;
    room.controller.abort();
    room.socket.onmessage = null;
    room.socket.onclose = null;
    room.socket.onerror = null;
    room.peers?.close();
    room.microphone?.close();
    room.media?.close();
    room.release();
    try {
      room.socket.close();
    } catch {
      // The socket may already be closed.
    }
    this.publish({ ...idle, notice: voiceRoomNotice(reason) });
  }
}
