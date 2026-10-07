import { getActiveSession } from '../auth/activeSession';
import {
  createGatewayProfileNamesReader,
  type ProfileNamesReader,
} from '../profile/gatewayProfileNames';
import {
  parseVoiceEvent,
  type VoiceEvent,
  type VoiceParticipant,
} from './voiceProtocol';
import type { VoicePresenceAdapter, VoicePresenceWatch } from './voicePresence';

type WatchedChannel = {
  requestId: string;
  admitted: boolean;
  withdrawn: boolean;
  roster?: readonly VoiceParticipant[];
  lookup?: AbortController;
  names?: ReadonlyMap<string, string>;
  namesError?: boolean;
  namesResolved?: boolean;
};

/**
 * One navigation-owned socket observes up to 50 channels without joining voice.
 * Communications owns each roster and Servers its visibility. Names are read from
 * Users only after authorized presence. A withdrawal cancels its pending read;
 * an obsolete HTTP completion cannot restore a hidden participant. Identical broker
 * snapshots keep resolved names; microphone-only changes reuse the names and
 * pending lookup because user identity has not changed.
 */
class VoicePresenceAttempt {
  private active = true;
  private socket?: WebSocket;
  private timer?: ReturnType<typeof setTimeout>;
  private connected = false;
  private readonly channels = new Map<string, WatchedChannel>();
  private readonly identity = getActiveSession()?.identity;

  constructor(
    private readonly url: string,
    private readonly openSocket: (url: string, token: string) => WebSocket,
    private readonly names: ProfileNamesReader,
    createId: () => string,
    private readonly input: VoicePresenceWatch,
  ) {
    for (const id of input.channelIds)
      this.channels.set(id, {
        requestId: createId(),
        admitted: false,
        withdrawn: false,
      });
  }

  /** Token rotation keeps identity; a replacement login never inherits this watch. */
  private current(): boolean {
    const identity = getActiveSession()?.identity;
    return (
      this.active &&
      !this.input.signal.aborted &&
      Boolean(
        identity &&
        this.identity &&
        identity.userId === this.identity.userId &&
        identity.sessionId === this.identity.sessionId,
      )
    );
  }

  async start(): Promise<void> {
    this.input.signal.addEventListener('abort', this.stop, { once: true });
    this.timer = setTimeout(() => this.fail(), 10_000);
    try {
      const session = getActiveSession();
      if (!session || Date.parse(session.accessTokenExpiresAt) <= Date.now())
        await this.input.refreshSession();
      if (!this.current()) {
        this.stop();
        return;
      }
      const token = getActiveSession()?.accessToken;
      if (!token) {
        this.fail();
        return;
      }
      this.socket = this.openSocket(this.url, token);
      this.socket.addEventListener('message', this.message);
      this.socket.addEventListener('error', this.fail);
      this.socket.addEventListener('close', this.fail);
    } catch {
      this.fail();
    }
  }

  private message = (message: MessageEvent): void => {
    if (!this.current()) return;
    const event = parseVoiceEvent(message.data);
    if (!event) {
      this.fail();
      return;
    }
    if (event.type === 'connected') this.watchChannels();
    else if (event.type === 'error') this.commandError(event);
    else if (
      event.type === 'voice_presence' ||
      event.type === 'voice_unwatched'
    ) {
      if (event.server_id !== this.input.serverId) return;
      const channel = this.channels.get(event.channel_id);
      if (!channel || channel.withdrawn) return;
      if (event.type === 'voice_unwatched')
        this.withdraw(event.channel_id, channel);
      else this.roster(event, channel);
    }
  };

  private watchChannels(): void {
    if (this.connected) return;
    this.connected = true;
    try {
      for (const [channelId, channel] of this.channels) {
        this.socket?.send(
          JSON.stringify({
            type: 'voice_watch',
            request_id: channel.requestId,
            server_id: this.input.serverId,
            channel_id: channelId,
          }),
        );
      }
    } catch {
      this.fail();
    }
  }

  private commandError(event: Extract<VoiceEvent, { type: 'error' }>): void {
    const entry = [...this.channels].find(
      ([, channel]) => channel.requestId === event.request_id,
    );
    if (!entry) {
      this.fail();
      return;
    }
    if (event.code === 'voice_forbidden') this.withdraw(...entry);
    else this.fail();
  }

  private withdraw(channelId: string, channel: WatchedChannel): void {
    channel.lookup?.abort();
    channel.roster = undefined;
    channel.withdrawn = true;
    channel.admitted = false;
    this.input.onChannel(channelId, {
      status: 'unavailable',
      participants: [],
    });
    this.checkReady();
  }

  private checkReady(): void {
    if (
      [...this.channels.values()].every(
        (channel) => channel.admitted || channel.withdrawn,
      )
    )
      clearTimeout(this.timer);
  }

  private roster(
    event: Extract<VoiceEvent, { type: 'voice_presence' }>,
    channel: WatchedChannel,
  ): void {
    if (event.request_id && event.request_id !== channel.requestId) return;
    if (!event.request_id && !channel.admitted) return;
    channel.admitted = true;
    this.checkReady();
    const next = event.participants;
    if (channel.roster && sameRoster(channel.roster, next)) {
      const previous = new Map(
        channel.roster.map((p) => [p.participant_id, p.muted]),
      );
      if (next.every((p) => previous.get(p.participant_id) === p.muted)) return;
      channel.roster = next;
      this.input.onChannel(event.channel_id, {
        status: channel.namesResolved ? 'ready' : 'loading',
        participants: namedRoster(next, channel.names),
        ...(channel.namesResolved ? { namesError: channel.namesError } : {}),
      });
      return;
    }
    channel.lookup?.abort();
    channel.roster = next;
    channel.names = undefined;
    channel.namesError = undefined;
    channel.namesResolved = false;
    channel.lookup = new AbortController();
    this.input.onChannel(event.channel_id, {
      status: next.length ? 'loading' : 'ready',
      participants: namedRoster(next),
    });
    if (next.length)
      void this.resolveNames(event.channel_id, channel, next, channel.lookup);
  }

  private async resolveNames(
    channelId: string,
    channel: WatchedChannel,
    roster: readonly VoiceParticipant[],
    lookup: AbortController,
  ): Promise<void> {
    let names: ReadonlyMap<string, string> | undefined;
    let namesError = false;
    try {
      names = await this.names(
        roster.map((p) => p.user_id),
        lookup.signal,
      );
    } catch {
      namesError = true;
    }
    if (
      !this.current() ||
      lookup.signal.aborted ||
      !channel.roster ||
      !sameRoster(channel.roster, roster)
    )
      return;
    channel.names = names;
    channel.namesError = namesError;
    channel.namesResolved = true;
    this.input.onChannel(channelId, {
      status: 'ready',
      participants: namedRoster(channel.roster, names),
      namesError,
    });
  }

  /** Abort lookup first, then remove listeners before closing our socket. */
  private stop = (): void => {
    this.active = false;
    clearTimeout(this.timer);
    this.input.signal.removeEventListener('abort', this.stop);
    for (const channel of this.channels.values()) channel.lookup?.abort();
    this.socket?.removeEventListener('message', this.message);
    this.socket?.removeEventListener('error', this.fail);
    this.socket?.removeEventListener('close', this.fail);
    this.socket?.close();
  };

  private fail = (): void => {
    if (!this.active || this.input.signal.aborted) return;
    for (const [id, channel] of this.channels) {
      if (!channel.withdrawn)
        this.input.onChannel(id, { status: 'error', participants: [] });
    }
    this.stop();
    this.input.onDisconnected();
  };
}

function sameRoster(
  left: readonly VoiceParticipant[],
  right: readonly VoiceParticipant[],
) {
  const members = new Map(left.map((p) => [p.participant_id, p.user_id]));
  return (
    left.length === right.length &&
    right.every((p) => members.get(p.participant_id) === p.user_id)
  );
}

function namedRoster(
  roster: readonly VoiceParticipant[],
  names?: ReadonlyMap<string, string>,
) {
  return roster.map((p) => ({
    ...p,
    displayName: names?.get(p.user_id) ?? 'Participante sin nombre',
  }));
}

/** Reuse the platform's existing authenticated constructor; no media API is touched. */
export function createGatewayVoicePresenceAdapter(
  apiBaseUrl: string,
  openSocket: (url: string, token: string) => WebSocket,
  createId: () => string = () => globalThis.crypto.randomUUID(),
): VoicePresenceAdapter {
  const url = new URL('/ws', apiBaseUrl);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  const names = createGatewayProfileNamesReader(apiBaseUrl);
  return {
    watch(input) {
      if (input.signal.aborted || !input.channelIds.length) return;
      if (input.channelIds.length > 50)
        throw new Error('Watch at most 50 channels');
      const attempt = new VoicePresenceAttempt(
        url.toString(),
        openSocket,
        names,
        createId,
        input,
      );
      void attempt.start();
    },
  };
}
