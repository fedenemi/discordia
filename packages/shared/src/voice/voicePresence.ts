import type { RefreshSessionHandler } from '../auth/gatewayLogin';
import type { VoiceParticipant } from './voiceProtocol';

export const VOICE_WATCH_PAGE_SIZE = 50;
export type NamedVoiceParticipant = VoiceParticipant &
  Readonly<{
    displayName: string;
    avatarUrl?: string | null;
    customStatus?: string;
    /** The Users lookup has not answered yet; `displayName` is a placeholder. */
    namePending?: boolean;
  }>;
export type VoiceChannelPresence = Readonly<{
  status: 'loading' | 'ready' | 'unavailable' | 'error';
  participants: readonly NamedVoiceParticipant[];
  namesError?: boolean;
}>;
export type VoicePresenceWatch = Readonly<{
  serverId: string;
  channelIds: readonly string[];
  refreshSession: RefreshSessionHandler;
  signal: AbortSignal;
  onChannel: (channelId: string, state: VoiceChannelPresence) => void;
  onDisconnected: () => void;
}>;
export type VoicePresenceAdapter = Readonly<{
  watch(
    input: VoicePresenceWatch,
  ): void | Readonly<{ refreshProfiles(force?: boolean): void }>;
}>;

/** Keep presentation feedback identical in Web and Android. Empty is eventual presence. */
export function voicePresenceFeedback(state?: VoiceChannelPresence): string {
  if (!state || state.status === 'loading') return 'Consultando participantes…';
  if (state.status === 'unavailable')
    return 'Participantes no disponibles para este canal.';
  if (state.status === 'error')
    return 'Se perdió la conexión de participantes. Reconectando…';
  if (state.namesError) return 'No pudimos consultar los nombres.';
  return state.participants.length ? '' : 'Sin participantes por ahora.';
}
