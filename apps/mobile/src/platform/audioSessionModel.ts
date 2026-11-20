/** What live audio currently needs from Android, or nothing. */
export type AudioSessionWant = Readonly<{
  kind: 'room' | 'call';
  /** Notification text; it names the room or the contact. */
  text: string;
  /** The microphone permission is granted, so the service may declare it. */
  microphone: boolean;
}>;

export type NativeAudioSession = Readonly<{
  start(token: string, microphone: boolean, text: string): Promise<void>;
  stop(token: string): void;
}>;

export type AudioSessions = Readonly<{
  /** Ask for the session live audio needs now; `undefined` releases it. */
  sync(want: AudioSessionWant | undefined): void;
  /**
   * Which kind of audio Android has confirmed it will keep alive while the app
   * is hidden. Only a confirmed session counts: until the service is really in
   * the foreground, hiding the app must still end the audio.
   */
  held(): AudioSessionWant['kind'] | undefined;
}>;

type Entry = { token: string; want: AudioSessionWant; held: boolean };

/**
 * Bookkeeping for the single foreground audio session.
 *
 * Each room or call gets its own token, and the native side ignores a stop
 * for a token it no longer holds, so a late cleanup can never end a newer
 * session. A change of text or microphone within the same session reuses the
 * token, which refreshes the notification without dropping the service.
 * Native starts are chained because the service accepts one at a time.
 * Without the native module nothing is ever held and callers keep their
 * leave-on-hide fallback.
 */
export function createAudioSessions(
  native: NativeAudioSession | undefined,
): AudioSessions {
  let current: Entry | undefined;
  let sequence = 0;
  let queue: Promise<void> = Promise.resolve();

  function start(entry: Entry) {
    const { microphone, text } = entry.want;
    queue = queue.then(async () => {
      if (current !== entry || !native) return;
      try {
        await native.start(entry.token, microphone, text);
        if (current === entry) entry.held = true;
      } catch {
        // Refused, or stopped while starting: Android keeps nothing alive.
        entry.held = false;
      }
    });
  }

  return {
    sync(want) {
      if (!native) return;
      if (want && current?.want.kind === want.kind) {
        const { text, microphone } = current.want;
        if (text === want.text && microphone === want.microphone) return;
        current.want = want;
        start(current);
        return;
      }
      if (current) native.stop(current.token);
      current = want && { token: `${want.kind}-${++sequence}`, want, held: false };
      if (current) start(current);
    },
    held: () => (current?.held ? current.want.kind : undefined),
  };
}

type Hidden = 'background' | 'locked' | 'destroyed';

/**
 * Whether audio of `kind` survives the app being hidden for `reason`. A held
 * session covers switching apps and locking the screen; a destroyed activity
 * takes the JavaScript that owns the audio with it, so nothing survives that.
 */
export function keepsAudioWhenHidden(
  sessions: AudioSessions,
  kind: AudioSessionWant['kind'],
  reason: Hidden,
): boolean {
  return reason !== 'destroyed' && sessions.held() === kind;
}
