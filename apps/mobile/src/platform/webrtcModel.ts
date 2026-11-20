import { parseIceServers, type VoiceSignal } from '@discordia/shared';

/**
 * Public STUN unless the build sets `EXPO_PUBLIC_ICE_SERVERS`. With STUN alone,
 * peers that cannot reach each other directly (strict NATs, some mobile
 * carriers) will not connect; a TURN relay is added through that variable.
 */
export const ICE_SERVERS = parseIceServers(process.env.EXPO_PUBLIC_ICE_SERVERS).map(
  server => ({
    ...server,
    urls: typeof server.urls === 'string' ? server.urls : [...server.urls],
  }),
);

type Candidate = Readonly<{
  candidate?: string;
  sdpMid?: string | null;
  sdpMLineIndex?: number | null;
}>;

/**
 * The wire form of a local ICE candidate. WebRTC reports the end of gathering
 * with a null candidate; the protocol represents it as an empty string.
 */
export function iceSignal(candidate: Candidate | null | undefined): VoiceSignal {
  return {
    type: 'ice',
    candidate: candidate?.candidate ?? '',
    sdp_mid: candidate?.sdpMid ?? null,
    sdp_mline_index: candidate?.sdpMLineIndex ?? null,
  };
}

type StatsReport = Readonly<{ type?: unknown; kind?: unknown; audioLevel?: unknown }>;

/**
 * The audio level (0..1) in a peer's statistics: `inbound-rtp` for what the
 * remote participant sends, `media-source` for the local microphone. Returns
 * `undefined` when the report has no usable level, which the shared activity
 * gate treats as "not speaking".
 */
export function audioLevel(
  reports: Iterable<StatsReport>,
  source: 'inbound-rtp' | 'media-source',
): number | undefined {
  for (const report of reports) {
    if (report.type !== source) continue;
    if (report.kind !== undefined && report.kind !== 'audio') continue;
    if (typeof report.audioLevel === 'number') return report.audioLevel;
  }
  return undefined;
}

/** Statistics arrive as a Map on some engines and as a plain list on others. */
export function statsReports(stats: unknown): StatsReport[] {
  if (!stats) return [];
  if (stats instanceof Map) return [...stats.values()] as StatsReport[];
  if (Array.isArray(stats)) {
    // Legacy shape: `[id, report]` pairs.
    return stats.map(item => (Array.isArray(item) ? item[1] : item)) as StatsReport[];
  }
  const values = (stats as { values?: () => Iterable<StatsReport> }).values;
  return typeof values === 'function' ? [...values.call(stats)] : [];
}
