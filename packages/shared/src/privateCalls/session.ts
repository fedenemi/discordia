import { getActiveSession, subscribeToSession } from '../auth/activeSession';
import type { DirectSocketFactory } from '../directMessages/socket';
import { isDirectId } from '../directMessages/protocol';
import { PrivateCallAudio, type CallAudioFactory } from './audio';
import { PrivateCallSocket } from './socket';
import {
  PrivateCallError,
  type CallEvent,
  type CallCommand,
  type PrivateCall,
} from './protocol';
import type { VoiceSignal } from '../voice/voiceProtocol';
import { claimConversationAudio } from '../voice/audioOwnership';

export type PrivateCallView = Readonly<{
  connection: 'connecting' | 'ready' | 'disconnected';
  call: PrivateCall | null;
  incoming: boolean;
  selected: boolean;
  pending: boolean;
  media: 'idle' | 'microphone' | 'connecting' | 'connected';
  muted: boolean;
  error: string | null;
}>;
export type PrivateCallOptions = {
  base: string;
  open: DirectSocketFactory;
  audio: CallAudioFactory;
  refresh: () => Promise<void>;
  createId: () => string;
};
const errors: Record<string, string> = {
  busy: 'Alguno de los participantes ya tiene una llamada privada.',
  not_found: 'La llamada o el contacto privado no está disponible.',
  conflict: 'La llamada cambió en otro dispositivo. Actualizamos su estado.',
  unavailable:
    'No pudimos confirmar la llamada. Consultamos su estado sin repetirla.',
  delivery_unavailable: 'Se interrumpió la señalización. El audio se cerró.',
};

/** One immutable login owns call reception across all screens. Revisions order
 * durable state, while explicit local consent gates capture. A selected endpoint
 * belongs to one socket, not to an account or refresh token. Socket loss stops
 * audio immediately; reconnect performs reads only and never transfers a call.
 */
export class PrivateCallSession {
  private identity = getActiveSession()?.identity;
  private socket?: PrivateCallSocket;
  private audio?: PrivateCallAudio;
  private endpoint?: string;
  private consent = false;
  private releaseAudio?: () => void;
  private mounted = false;
  private suspended = false;
  private generation = 0;
  private unsubscribe?: () => void;
  private retry?: ReturnType<typeof setTimeout>;
  private retryDelay = 1000;
  private revisions = new Map<string, PrivateCall>();
  private listeners = new Set<() => void>();
  private snapshot: PrivateCallView = {
    connection: 'disconnected',
    call: null,
    incoming: false,
    selected: false,
    pending: false,
    media: 'idle',
    muted: false,
    error: null,
  };
  constructor(private options: PrivateCallOptions) {}
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  getSnapshot = () => this.snapshot;
  private update(patch: Partial<PrivateCallView>) {
    this.snapshot = { ...this.snapshot, ...patch };
    this.listeners.forEach((listener) => listener());
  }
  private current() {
    const identity = getActiveSession()?.identity;
    return (
      this.mounted &&
      identity?.userId === this.identity?.userId &&
      identity?.sessionId === this.identity?.sessionId
    );
  }
  mount() {
    this.mounted = true;
    this.unsubscribe = subscribeToSession(() => {
      if (!this.current()) this.dispose();
    });
  }
  resume = () => {
    this.suspended = false;
    void this.connect();
  };
  private async connect() {
    if (
      !this.current() ||
      this.suspended ||
      this.socket ||
      this.snapshot.connection === 'connecting'
    )
      return;
    const generation = ++this.generation;
    clearTimeout(this.retry);
    this.update({ connection: 'connecting' });
    try {
      const session = getActiveSession();
      if (
        session &&
        Date.parse(session.accessTokenExpiresAt) <= Date.now() + 10_000
      )
        await this.options.refresh();
      if (!this.current() || generation !== this.generation || this.suspended)
        return;
      this.socket = new PrivateCallSocket(
        this.options.base,
        this.options.open,
        {
          ready: (endpoint) => {
            this.endpoint = endpoint;
            this.retryDelay = 1000;
            this.update({ connection: 'ready' });
            this.sync();
          },
          event: (event) => this.receive(event),
          closed: () => this.disconnected(),
        },
      );
    } catch {
      if (generation === this.generation && this.current()) this.disconnected();
    }
  }
  /** Losing the socket only concerns the person when it took a call with it:
   * audio stopped and will not resume by itself, so that is said and stays on
   * screen. With no call on this socket the reconnect below is silent; the
   * session banner already reports the outage.
   */
  private disconnected() {
    const { selected, pending, media } = this.snapshot;
    const interrupted = selected || pending || media !== 'idle';
    this.retireSocket();
    this.update({
      connection: 'disconnected',
      pending: false,
      selected: false,
      incoming: false,
      ...(interrupted && {
        error:
          'Se cerró la conexión de llamadas. El audio se detuvo; no se reanuda automáticamente.',
      }),
    });
    if (!this.suspended && this.current()) {
      this.retry = setTimeout(() => {
        void this.connect();
      }, this.retryDelay);
      this.retryDelay = Math.min(30_000, this.retryDelay * 2);
    }
  }
  /** Stop media before any network cleanup. Backend disconnect/leases settle
   * remote state even if a hang-up cannot be delivered during logout or failure.
   */
  private retireSocket() {
    this.generation++;
    clearTimeout(this.retry);
    this.stopAudio();
    this.consent = false;
    this.endpoint = undefined;
    const socket = this.socket;
    this.socket = undefined;
    socket?.close();
  }
  suspend = () => {
    this.suspended = true;
    this.retireSocket();
    this.update({
      connection: 'disconnected',
      incoming: false,
      selected: false,
      pending: false,
    });
  };
  dispose = () => {
    this.mounted = false;
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    this.suspend();
    this.revisions.clear();
    this.update({ call: null, error: null });
  };
  private receive(event: CallEvent) {
    if (!this.current()) return;
    if (event.type === 'call.state.v1' || event.type === 'call.ack.v1') {
      if (event.call) this.observe(event.call);
      return;
    }
    if (event.type === 'call.signal.v1') {
      const call = this.snapshot.call;
      const peer =
        call?.caller_endpoint === this.endpoint
          ? call?.callee_endpoint
          : call?.caller_endpoint;
      if (
        call?.id === event.call_id &&
        call.state === 'active' &&
        call.revision === event.revision &&
        event.target_endpoint === this.endpoint &&
        event.source_endpoint === peer &&
        this.snapshot.selected
      )
        this.audio?.receive(event.signal);
    }
    if (event.type === 'call.error.v1' && event.code === 'delivery_unavailable')
      this.disconnected();
  }
  /** State can arrive before its command ACK. Highest revision wins, and an
   * unrelated ended call cannot displace the current live call's controls.
   */
  private observe(call: PrivateCall) {
    const known = this.revisions.get(call.id);
    if (known && known.revision > call.revision) return;
    if (known?.revision === call.revision) {
      if (this.snapshot.call?.id === known.id) this.display(known);
      return;
    }
    if (
      known &&
      (known.state === 'ended' ||
        (known.state === 'active' && call.state === 'ringing') ||
        [
          'conversation_id',
          'caller_id',
          'callee_id',
          'caller_endpoint',
          'created_at',
          'ring_deadline',
        ].some(
          (key) =>
            known[key as keyof PrivateCall] !== call[key as keyof PrivateCall],
        ) ||
        (known.callee_endpoint &&
          known.callee_endpoint !== call.callee_endpoint))
    )
      throw new PrivateCallError('invalid_response');
    this.revisions.set(call.id, call);
    if (this.revisions.size > 128)
      this.revisions.delete(this.revisions.keys().next().value!);
    this.display(call);
  }
  /** Recompute controls for this socket, even when reconnect reads the same
   * revision. An incoming ring can be answered on the new endpoint; active
   * ownership cannot transfer, and retired consent never resumes capture. A
   * repeated ring must keep an explicit acceptance's pending audio claim: the
   * callee is not selected until acceptance commits, but can still cancel it.
   */
  private display(call: PrivateCall) {
    const previous = this.snapshot.call;
    if (
      previous &&
      previous.id !== call.id &&
      previous.state !== 'ended' &&
      call.state === 'ended'
    )
      return;
    if (previous?.id !== call.id && this.audio) this.stopAudio();
    const selected =
      call.state !== 'ended' &&
      (call.caller_endpoint === this.endpoint ||
        call.callee_endpoint === this.endpoint);
    const incoming =
      call.state === 'ringing' && call.callee_id === this.identity?.userId;
    this.update({ call, selected, incoming });
    if (call.state === 'ended' || !selected) {
      if (!incoming || !this.consent || !this.snapshot.pending)
        this.stopAudio();
      if (call.state === 'ended' || call.state === 'active')
        this.consent = false;
    } else if (call.state === 'active' && this.consent && !this.audio)
      this.openAudio(call);
  }
  private openAudio(call: PrivateCall) {
    const audio = new PrivateCallAudio(
      this.options.audio,
      (signal) => this.signal(call.id, signal),
      (media) => {
        if (this.audio === audio) this.update({ media });
      },
      () => {
        if (this.audio !== audio) return;
        this.end();
        this.update({
          error:
            'No pudimos conectar el micrófono o el audio. Revisá los permisos e iniciá una nueva llamada.',
        });
      },
    );
    this.audio = audio;
    audio.start(call.caller_id === this.identity?.userId);
  }
  private stopAudio() {
    const audio = this.audio;
    this.audio = undefined;
    audio?.close();
    this.releaseAudio?.();
    this.releaseAudio = undefined;
    this.update({ media: 'idle', muted: false });
  }
  private command(command: CallCommand) {
    if (!this.current() || !this.socket)
      return Promise.reject(new PrivateCallError('connection'));
    return this.socket.command(command);
  }
  private signal(id: string, signal: VoiceSignal) {
    void this.command({
      type: 'call.signal.v1',
      request_id: this.options.createId(),
      call_id: id,
      signal,
    }).catch(() => {
      // A late refusal for old ICE must not retire reception after local hang-up.
      if (this.current() && this.audio && this.snapshot.call?.id === id)
        this.disconnected();
    });
  }
  /** Reconnect recovers observations only. Starting, accepting and old SDP/ICE
   * are never replayed, because their original socket ownership is gone.
   */
  sync = async () => {
    const call = this.snapshot.call;
    const command: CallCommand = {
      type: 'call.sync.v1',
      request_id: this.options.createId(),
    };
    if (call) command.call_id = call.id;
    try {
      await this.command(command);
    } catch (error) {
      if (!this.current() || !this.socket) return;
      if (
        error instanceof PrivateCallError &&
        error.code === 'not_found' &&
        call
      ) {
        this.stopAudio();
        this.update({ call: null, selected: false, incoming: false });
        try {
          await this.command({
            type: 'call.sync.v1',
            request_id: this.options.createId(),
          });
        } catch {
          if (this.current() && this.socket) this.disconnected();
        }
      } else this.disconnected();
    }
  };
  /** Keep actions disabled through read-only reconciliation after a refusal or
   * uncertain outcome. A new request ID is never an automatic mutation retry.
   */
  private async mutate(command: CallCommand) {
    const generation = this.generation;
    this.update({ pending: true, error: null });
    try {
      await this.command(command);
    } catch (error) {
      if (generation !== this.generation || !this.current()) return;
      const code =
        error instanceof PrivateCallError ? error.code : 'unavailable';
      this.update({
        error:
          errors[code] ??
          'No pudimos confirmar la acción. Consultamos la llamada sin repetirla.',
      });
      await this.sync();
    } finally {
      if (generation === this.generation && this.current()) {
        if (!this.snapshot.selected) {
          this.consent = false;
          this.releaseAudio?.();
          this.releaseAudio = undefined;
        }
        this.update({ pending: false });
      }
    }
  }
  start = (conversationId: string) => {
    if (!isDirectId(conversationId) || !this.canStart()) return;
    this.update({ call: null });
    this.consent = true;
    this.releaseAudio = claimConversationAudio(this.end);
    void this.mutate({
      type: 'call.start.v1',
      request_id: this.options.createId(),
      conversation_id: conversationId,
    });
  };
  canStart = () =>
    this.snapshot.connection === 'ready' &&
    !this.snapshot.pending &&
    (!this.snapshot.call || this.snapshot.call.state === 'ended');
  accept = () => {
    const call = this.snapshot.call;
    if (!call || !this.snapshot.incoming || this.snapshot.pending) return;
    this.consent = true;
    this.releaseAudio = claimConversationAudio(this.end);
    void this.mutate({
      type: 'call.accept.v1',
      request_id: this.options.createId(),
      call_id: call.id,
    });
  };
  reject = () => {
    const call = this.snapshot.call;
    if (!call || !this.snapshot.incoming || this.snapshot.pending) return;
    void this.mutate({
      type: 'call.reject.v1',
      request_id: this.options.createId(),
      call_id: call.id,
    });
  };
  end = () => {
    const call = this.snapshot.call;
    this.stopAudio();
    this.consent = false;
    if (!call || !this.snapshot.selected) {
      this.disconnected();
      return;
    }
    const generation = this.generation;
    void this.command({
      type: 'call.end.v1',
      request_id: this.options.createId(),
      call_id: call.id,
    }).catch(() => {
      if (generation === this.generation && this.current()) this.disconnected();
    });
  };
  mute = () => {
    const muted = !this.snapshot.muted;
    this.audio?.mute(muted);
    this.update({ muted });
  };
  /** Video controls of the current call's peer. They appear with the media
   * status change that follows capture and vanish when audio stops, so a
   * subscriber of this session re-reads them at the right moments.
   */
  video = () => this.audio?.video;
  dismiss = () => {
    if (!this.snapshot.call || this.snapshot.call.state === 'ended')
      this.update({ call: null, error: null, pending: false });
  };
}
