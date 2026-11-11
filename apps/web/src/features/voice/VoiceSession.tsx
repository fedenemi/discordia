import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import {
  useRetiredServerIds,
  type RefreshSessionHandler,
} from '@discordia/shared';
import { loadWebConfig } from '../../core/config';
import { WebVoiceRoom, type VoiceRoomSnapshot } from './voiceRoom';
import { VoicePlayback } from './VoicePlayback';

export type VoiceChannelTarget = Readonly<{
  serverId: string;
  channelId: string;
  serverName: string;
  channelName: string;
}>;

export const initialVoiceState: VoiceRoomSnapshot = {
  status: 'idle',
  locallyMutedParticipants: new Set(),
  participants: [],
  remoteStreams: new Map(),
  connectedPeers: 0,
  microphone: { muted: false, trackAvailable: false, announcement: 'idle' },
};

type WorkspaceCall = Readonly<{
  state: VoiceRoomSnapshot;
  target?: VoiceChannelTarget;
  participantVolumes: ReadonlyMap<string, number>;
}>;

/** Own a single browser attempt above channel/server navigation. Retire the
 * previous attempt before requesting capture for its replacement, so late
 * permission, socket or peer callbacks cannot restore the previous room. Browsing
 * does not acquire or release media; explicit departure, replacement, workspace
 * teardown and controller failures retain the existing cleanup boundary.
 */
class WorkspaceVoiceCall {
  private room?: WebVoiceRoom;
  private muted = false;
  private snapshot: WorkspaceCall = {
    state: initialVoiceState,
    participantVolumes: new Map(),
  };

  constructor(
    private readonly refreshSession: RefreshSessionHandler,
    private readonly publish: (call: WorkspaceCall) => void,
  ) {}

  join(target: VoiceChannelTarget) {
    if (
      this.room &&
      sameVoiceChannel(this.snapshot.target, target) &&
      ['microphone', 'connecting', 'joined'].includes(
        this.snapshot.state.status,
      )
    )
      return;
    const initialDeafened =
      sameVoiceChannel(this.snapshot.target, target) &&
      this.snapshot.state.status === 'error' &&
      this.snapshot.state.microphone.deafened === true;
    this.stop();
    this.snapshot = {
      state: initialVoiceState,
      target,
      participantVolumes: new Map(),
    };
    const room = new WebVoiceRoom({
      serverId: target.serverId,
      channelId: target.channelId,
      initialMuted: this.muted,
      initialDeafened,
      apiBaseUrl: loadWebConfig().apiBaseUrl,
      refreshSession: this.refreshSession,
      onChange: (state) => {
        if (this.room !== room) return;
        this.muted = state.microphone.muted;
        const currentParticipants = new Set(
          state.participants.map((person) => person.participant_id),
        );
        const participantVolumes = new Map(
          [...this.snapshot.participantVolumes].filter(([id]) =>
            currentParticipants.has(id),
          ),
        );
        this.snapshot = { state, target, participantVolumes };
        this.publish(this.snapshot);
      },
    });
    this.room = room;
    void room.join();
  }

  leave() {
    this.stop();
    this.snapshot = {
      ...this.snapshot,
      participantVolumes: new Map(),
      state: {
        ...initialVoiceState,
        status: 'left',
        microphone: { ...initialVoiceState.microphone, muted: this.muted },
      },
    };
    this.publish(this.snapshot);
  }

  setScreen(value: boolean) {
    this.room?.setScreen(value);
  }

  setCamera(value: boolean) {
    this.room?.setCamera(value);
  }

  setMuted(value: boolean) {
    this.room?.setMuted(value);
  }

  setDeafened(value: boolean) {
    this.room?.setDeafened(value);
  }

  setParticipantMuted(id: string, value: boolean) {
    this.room?.setParticipantMuted(id, value);
  }

  /** Volume belongs to this received participation only. Keep it across screen
   * navigation, prune it on roster removal, and reset it on call replacement or
   * departure. Updating playback gain neither signals nor changes microphone mute.
   */
  setParticipantVolume(id: string, value: number) {
    const state = this.snapshot.state;
    if (
      !this.room ||
      state.status !== 'joined' ||
      !Number.isFinite(value) ||
      id === state.participantId ||
      !state.participants.some((person) => person.participant_id === id)
    )
      return;
    const volume = Math.min(1, Math.max(0, value));
    if ((this.snapshot.participantVolumes.get(id) ?? 1) === volume) return;
    const participantVolumes = new Map(this.snapshot.participantVolumes);
    participantVolumes.set(id, volume);
    this.snapshot = { ...this.snapshot, participantVolumes };
    this.publish(this.snapshot);
  }

  /** Revoke callback ownership before synchronous media cleanup can publish. */
  stop() {
    const previous = this.room;
    this.room = undefined;
    previous?.leave();
  }
}

function useWorkspaceVoice(refreshSession: RefreshSessionHandler) {
  const [call, setCall] = useState<WorkspaceCall>({
    state: initialVoiceState,
    participantVolumes: new Map(),
  });
  const controller = useRef<WorkspaceVoiceCall | null>(null);
  if (!controller.current)
    controller.current = new WorkspaceVoiceCall(refreshSession, setCall);
  const owner = controller.current;
  useEffect(() => () => owner.stop(), [owner]);
  return {
    ...call,
    join: (target: VoiceChannelTarget) => owner.join(target),
    leave: () => owner.leave(),
    setMuted: (value: boolean) => owner.setMuted(value),
    everyoneSilenced: call.state.microphone.deafened === true,
    toggleEveryoneSilenced: () =>
      owner.setDeafened(!call.state.microphone.deafened),
    setScreen: (value: boolean) => owner.setScreen(value),
    setCamera: (value: boolean) => owner.setCamera(value),
    setParticipantMuted: (id: string, value: boolean) =>
      owner.setParticipantMuted(id, value),
    setParticipantVolume: (id: string, value: number) =>
      owner.setParticipantVolume(id, value),
  };
}

export function sameVoiceChannel(
  left: VoiceChannelTarget | undefined,
  right: Pick<VoiceChannelTarget, 'serverId' | 'channelId'>,
) {
  return (
    left?.serverId === right.serverId && left.channelId === right.channelId
  );
}

type VoiceSession = ReturnType<typeof useWorkspaceVoice> & {
  openCall: () => void;
};
const VoiceSessionContext = createContext<VoiceSession | null>(null);

export function useVoiceSession() {
  return useContext(VoiceSessionContext);
}

export function VoiceSessionProvider({
  refreshSession,
  openChannel,
  children,
}: {
  refreshSession: RefreshSessionHandler;
  openChannel?: (target: VoiceChannelTarget) => void;
  children: ReactNode;
}) {
  const call = useWorkspaceVoice(refreshSession);
  const retired = useRetiredServerIds();
  return (
    <VoiceSessionContext
      value={{
        ...call,
        join: (target) => {
          if (!retired.has(target.serverId)) call.join(target);
        },
        openCall: () => {
          if (call.target && !retired.has(call.target.serverId))
            openChannel?.(call.target);
        },
      }}
    >
      {children}
      <VoicePlayback
        state={call.state}
        muted={call.everyoneSilenced}
        participantVolumes={call.participantVolumes}
      />
    </VoiceSessionContext>
  );
}
