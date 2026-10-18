type Input = {
  stream: MediaStream;
  source: MediaStreamAudioSourceNode;
  analyser: AnalyserNode;
  samples: Float32Array<ArrayBuffer>;
  lastActive: number;
};

/** Measure already-authorized call streams without another capture request or
 * connecting microphone audio to the speakers. One context belongs to the call,
 * not its screen. RMS thresholds and a short release avoid flickering between
 * words; this is local audio activity, not speech recognition or a room event.
 * Missing/blocked Web Audio leaves the decoration off and never fails the call.
 */
export class VoiceActivity {
  private context?: AudioContext;
  private timer?: ReturnType<typeof setInterval>;
  private inputs = new Map<string, Input>();
  private speaking = new Set<string>();

  constructor(private readonly onChange: () => void) {}

  get participants(): ReadonlySet<string> {
    return new Set(this.speaking);
  }

  /** Start in the explicit join gesture. Later gestures can resume a context
   * suspended by browser policy; teardown removes those listeners and the poll.
   */
  start() {
    if (!globalThis.AudioContext) return;
    try {
      this.context = new AudioContext();
    } catch {
      return; // Optional visual feedback must not interrupt voice admission.
    }
    this.resume();
    window.addEventListener('pointerdown', this.resume);
    window.addEventListener('keydown', this.resume);
    this.timer = setInterval(() => this.sample(), 80);
  }

  private resume = () => {
    if (this.context?.state === 'suspended')
      void this.context.resume().catch(() => {
        // Autoplay policy may require a later gesture; playback owns its retry.
      });
  };

  add(id: string, stream: MediaStream) {
    this.remove(id);
    const context = this.context;
    if (!context || !stream.getAudioTracks().length) return;
    const source = context.createMediaStreamSource(stream);
    const analyser = context.createAnalyser();
    analyser.fftSize = 1024;
    source.connect(analyser);
    this.inputs.set(id, {
      stream,
      source,
      analyser,
      samples: new Float32Array(analyser.fftSize),
      lastActive: -Infinity,
    });
  }

  remove(id: string) {
    const input = this.inputs.get(id);
    input?.source.disconnect();
    input?.analyser.disconnect();
    this.inputs.delete(id);
    this.speaking.delete(id);
  }

  private sample() {
    const next = new Set<string>();
    const now = performance.now();
    for (const [id, input] of this.inputs) {
      const live =
        this.context?.state === 'running' &&
        input.stream
          .getAudioTracks()
          .some(
            (track) =>
              track.readyState === 'live' && track.enabled && !track.muted,
          );
      if (!live) {
        input.lastActive = -Infinity;
        continue;
      }
      input.analyser.getFloatTimeDomainData(input.samples);
      const energy = input.samples.reduce(
        (sum, value) => sum + value * value,
        0,
      );
      const rms = Math.sqrt(energy / input.samples.length);
      if (rms >= (this.speaking.has(id) ? 0.01 : 0.02)) input.lastActive = now;
      if (now - input.lastActive < 250) next.add(id);
    }
    if (
      next.size === this.speaking.size &&
      [...next].every((id) => this.speaking.has(id))
    )
      return;
    this.speaking = next;
    this.onChange();
  }

  /** Detach analysis only. The room remains the sole owner of track stopping. */
  stop() {
    clearInterval(this.timer);
    window.removeEventListener('pointerdown', this.resume);
    window.removeEventListener('keydown', this.resume);
    for (const id of this.inputs.keys()) this.remove(id);
    const context = this.context;
    this.context = undefined;
    if (context)
      void context.close().catch(() => {
        // Closing an optional, already unavailable context needs no call retry.
      });
  }
}
