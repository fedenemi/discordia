import { sampleVoiceActivity, type VoiceActivitySample } from '@discordia/shared';

type AudioTrack = {
  id: string;
  kind: string;
  enabled: boolean;
  muted?: boolean;
  readyState: string;
};
type Source = {
  readonly track: AudioTrack | null;
  getStats(): Promise<Map<string, unknown>>;
};
type AudioStats = {
  id: string;
  timestamp: number;
  audioLevel?: number;
  totalAudioEnergy?: number;
  totalSamplesDuration?: number;
};
type Input = {
  source: Source;
  track: AudioTrack;
  local: boolean;
  sampledAt: number;
  previous?: AudioStats;
  activity: VoiceActivitySample;
};

/** Select only this endpoint's audio. Sender reports describe the local media
 * source; receiver reports describe received RTP. Packets/bytes are not volume:
 * even silence sends traffic. Cumulative energy is differenced so earlier loud
 * audio cannot keep lighting the ring. A new report starts a new baseline.
 */
function readLevel(report: Map<string, unknown>, input: Input): number | undefined {
  const stats = [...report.values()].find(value => {
    if (!value || typeof value !== 'object') return false;
    const row = value as Record<string, unknown>;
    return (
      row.type === (input.local ? 'media-source' : 'inbound-rtp') &&
      row.kind === 'audio' &&
      row.trackIdentifier === input.track.id
    );
  }) as AudioStats | undefined;
  const previous = input.previous;
  input.previous = stats;
  if (!stats || !Number.isFinite(stats.timestamp)) return;
  if (previous?.id === stats.id) {
    if (stats.timestamp <= previous.timestamp) return;
    const energy = stats.totalAudioEnergy! - previous.totalAudioEnergy!;
    const duration = stats.totalSamplesDuration! - previous.totalSamplesDuration!;
    if (Number.isFinite(energy) && Number.isFinite(duration)) {
      if (energy < 0 || duration < 0) return;
      return duration > 0 ? Math.sqrt(energy / duration) : 0;
    }
  }
  return stats.audioLevel;
}

function live(input: Input): boolean {
  const track = input.source.track;
  return (
    track === input.track &&
    track.kind === 'audio' &&
    track.readyState === 'live' &&
    track.enabled &&
    !track.muted
  );
}

/** One foreground call owns this meter. Poll existing RTP endpoints every
 * 200 ms instead of moving PCM audio across the native bridge. Each endpoint
 * has at most one native read in flight. Missing/failed/stale statistics switch
 * off the decoration without failing audio; no report or audio is persisted.
 * Participant and track identity fence late results after mute or replacement.
 */
export class MobileVoiceActivity {
  private inputs = new Map<string, Input>();
  private timer?: ReturnType<typeof setInterval>;
  private active = false;
  private pending = new WeakSet<Source>();

  constructor(private readonly onChange: () => void) {}

  get participants(): ReadonlySet<string> {
    return new Set(
      [...this.inputs]
        .filter(([, input]) => live(input) && input.activity.speaking)
        .map(([id]) => id),
    );
  }

  start(): void {
    if (this.active) return;
    this.active = true;
    this.timer = setInterval(() => this.tick(), 200);
  }

  /** Replacing a source also retires its pending read and energy baseline. */
  setSource(id: string, source: Source | undefined, local = false): void {
    if (!this.active) return;
    const old = this.inputs.get(id);
    if (old?.source === source && old?.track === source?.track) return;
    this.remove(id);
    if (!source?.track) return;
    this.inputs.set(id, {
      source,
      track: source.track,
      local,
      sampledAt: -Infinity,
      activity: { speaking: false, lastActive: -Infinity },
    });
  }

  remove(id: string): void {
    this.inputs.delete(id);
  }

  private tick(): void {
    for (const [id, input] of this.inputs) {
      // A stalled bridge must not freeze a previously active decoration.
      if (!live(input) || performance.now() - input.sampledAt >= 600)
        this.update(input, undefined);
      if (!this.pending.has(input.source) && live(input)) void this.sample(id, input);
    }
  }

  private async sample(id: string, input: Input): Promise<void> {
    this.pending.add(input.source);
    let level: number | undefined;
    try {
      level = readLevel(await input.source.getStats(), input);
    } catch {
      input.previous = undefined;
      // Optional analysis failure never tears down a usable call.
    } finally {
      this.pending.delete(input.source);
    }
    if (!this.active || this.inputs.get(id) !== input) return;
    input.sampledAt = performance.now();
    this.update(input, live(input) ? level : undefined);
  }

  private update(input: Input, level: number | undefined): void {
    const previous = input.activity;
    input.activity = sampleVoiceActivity(level, performance.now(), previous);
    if (previous.speaking !== input.activity.speaking) this.onChange();
  }

  /** Analysis owns its timer only; the room stops/releases tracks and peers. */
  stop(): void {
    this.active = false;
    clearInterval(this.timer);
    this.inputs.clear();
  }
}
