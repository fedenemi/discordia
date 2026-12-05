import { getActiveSession } from '../auth/activeSession';
import {
  createGatewayProfileSummariesReader,
  type ProfileSummariesReader,
  type ProfileSummary,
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
  namesError?: boolean;
};

/**
 * One navigation-owned socket observes up to 50 channels without joining voice.
 * Communications owns each roster and Servers its visibility. Profiles are read from
 * Users only after authorized presence. A withdrawal cancels its pending read;
 * an obsolete HTTP completion cannot restore a hidden participant. Identical broker
 * snapshots keep resolved summaries; microphone-only changes reuse the names and
 * pending lookup because user identity has not changed.
 */
class VoicePresenceAttempt {
  private active = true;
  private socket?: WebSocket;
  private timer?: ReturnType<typeof setTimeout>;
  private connected = false;
  private readonly channels = new Map<string, WatchedChannel>();
  private lookup?: AbortController;
  private queued = false;
  private refreshing = false;
  private readonly profiles = new Map<string, ProfileSummary>();
  private readonly checked = new Set<string>();
  private readonly identity = getActiveSession()?.identity;

  constructor(
    private readonly url: string,
    private readonly openSocket: (url: string, token: string) => WebSocket,
    private readonly names: ProfileSummariesReader,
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
      if (isOtherSessionFrame(message.data)) return;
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
    this.lookup?.abort();
    channel.roster = undefined;
    channel.withdrawn = true;
    channel.admitted = false;
    this.input.onChannel(channelId, {
      status: 'unavailable',
      participants: [],
    });
    this.checkReady();
    this.scheduleProfiles();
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
    const changed = !channel.roster || !sameRoster(channel.roster, next);
    channel.roster = next;
    if (!next.length) channel.namesError = undefined;
    this.publishChannel(event.channel_id, channel);
    if (changed) this.scheduleProfiles();
  }

  private publishChannel(id: string, channel: WatchedChannel): void {
    if (!channel.roster || channel.withdrawn) return;
    this.input.onChannel(id, {
      status:
        channel.roster.every((p) => this.checked.has(p.user_id)) ||
        channel.namesError
          ? 'ready'
          : 'loading',
      participants: namedRoster(channel.roster, this.profiles, this.checked),
      namesError: channel.namesError,
    });
  }

  /** Refresh only HTTP metadata; do not reconnect the authorized observer or media.
   * Results are shared across current rosters, keyed by account, not participation.
   * Clearing checked entries also retries missing profiles; successful omission
   * removes old metadata while transport failure retains the previous snapshot.
   */
  refreshProfiles = (force = false): void => {
    if (this.refreshing && !force) return;
    this.refreshing = true;
    this.checked.clear();
    this.scheduleProfiles();
  };

  private scheduleProfiles(): void {
    this.lookup?.abort();
    if (this.queued || !this.current()) return;
    this.queued = true;
    queueMicrotask(() => {
      this.queued = false;
      if (!this.current()) return;
      const ids = [
        ...new Set(
          [...this.channels.values()].flatMap(
            (c) => c.roster?.map((p) => p.user_id) ?? [],
          ),
        ),
      ];
      for (const id of this.checked)
        if (!ids.includes(id)) this.checked.delete(id);
      for (const id of this.profiles.keys())
        if (!ids.includes(id)) this.profiles.delete(id);
      const missing = ids.filter((id) => !this.checked.has(id));
      if (!missing.length) {
        this.refreshing = false;
        return;
      }
      const lookup = new AbortController();
      this.lookup = lookup;
      void this.resolveProfiles(missing, lookup);
    });
  }

  private async resolveProfiles(
    ids: string[],
    lookup: AbortController,
  ): Promise<void> {
    let profiles: ReadonlyMap<string, ProfileSummary> | undefined;
    try {
      profiles = await this.names(ids, lookup.signal);
    } catch {
      /* Enrichment failure cannot withdraw authorized voice presence. */
    }
    if (!this.current() || lookup.signal.aborted) return;
    this.refreshing = false;
    if (profiles)
      for (const id of ids) {
        this.checked.add(id);
        const profile = profiles.get(id);
        if (profile) this.profiles.set(id, profile);
        else this.profiles.delete(id);
      }
    for (const [id, channel] of this.channels) {
      channel.namesError =
        !profiles &&
        Boolean(channel.roster?.some((person) => ids.includes(person.user_id)));
      this.publishChannel(id, channel);
    }
  }

  /** Abort lookup first, then remove listeners before closing our socket. */
  private stop = (): void => {
    this.active = false;
    clearTimeout(this.timer);
    this.input.signal.removeEventListener('abort', this.stop);
    this.lookup?.abort();
    this.profiles.clear();
    this.checked.clear();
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

/**
 * Attach Users metadata to a roster. A participant whose lookup has not
 * finished is marked `namePending` with a neutral label, so clients can show a
 * placeholder instead of a name that looks final; "sin nombre" is kept for an
 * account the lookup completed without finding.
 */
function namedRoster(
  roster: readonly VoiceParticipant[],
  names: ReadonlyMap<string, ProfileSummary>,
  checked: ReadonlySet<string>,
) {
  return roster.map((p) => {
    const profile = names.get(p.user_id);
    const pending = !profile && !checked.has(p.user_id);
    return {
      ...p,
      displayName:
        profile?.displayName ??
        (pending ? 'Participante' : 'Participante sin nombre'),
      avatarUrl: profile?.avatarUrl ?? null,
      ...(pending ? { namePending: true } : {}),
      ...(profile?.customStatus !== undefined
        ? { customStatus: profile.customStatus }
        : {}),
    };
  });
}

/** DM/private-call consumers share the authenticated socket. Their ready and
 * lifecycle envelopes must not retire an unrelated voice watch. Their payloads
 * are never consumed here; malformed JSON and unknown voice frames still fail. */
function isOtherSessionFrame(raw: unknown): boolean {
  if (typeof raw !== 'string') return false;
  try {
    const value: unknown = JSON.parse(raw);
    if (!value || typeof value !== 'object' || !('type' in value)) return false;
    return (
      typeof value.type === 'string' &&
      (value.type.startsWith('dm.') || value.type.startsWith('call.'))
    );
  } catch {
    return false;
  }
}

/** Reuse the platform's existing authenticated constructor; no media API is touched. */
export function createGatewayVoicePresenceAdapter(
  apiBaseUrl: string,
  openSocket: (url: string, token: string) => WebSocket,
  createId: () => string = () => globalThis.crypto.randomUUID(),
): VoicePresenceAdapter {
  const url = new URL('/ws', apiBaseUrl);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  const names = createGatewayProfileSummariesReader(apiBaseUrl);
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
      return { refreshProfiles: attempt.refreshProfiles };
    },
  };
}
