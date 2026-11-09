import {
  type RefreshSessionHandler,
  type VoiceChannelPresence,
  type VoiceParticipant,
} from '@discordia/shared';
import { VoiceCamera } from './VoiceCamera';
import { VoiceParticipantCard } from './VoiceParticipantCard';
import { useParticipantGrid } from './useParticipantGrid';
import type { VoiceRoomSnapshot } from './voiceRoom';
import {
  initialVoiceState,
  sameVoiceChannel,
  useVoiceSession,
  VoiceSessionProvider,
} from './VoiceSession';
import { VoiceCallFooter, VoiceIcon } from './VoiceCallControls';
import '../messages/messages.css';
import './voice.css';

type Props = Readonly<{
  serverId: string;
  channelId: string;
  serverName: string;
  channelName: string;
  channelTopic?: string;
  refreshSession: RefreshSessionHandler;
  back?: () => void;
  entryDisabled?: boolean;
  presence?: VoiceChannelPresence;
  ownAvatarUrl?: string | null;
}>;

const labels = {
  microphone: 'Esperando tu micrófono',
  connecting: 'Conectando la llamada',
  joined: 'En llamada',
  error: 'No pudimos conectar',
};

const descriptions = {
  microphone: 'Permití el acceso al micrófono en el navegador.',
  connecting: 'Comprobando acceso al canal…',
  joined: 'Estás en el canal de voz.',
  error: 'No pudimos conectar la llamada.',
};

type ParticipantProps = {
  state: VoiceRoomSnapshot;
  presence?: VoiceChannelPresence;
  ownAvatarUrl?: string | null;
};

function participantTiles(state: VoiceRoomSnapshot) {
  return state.participants.flatMap((person) => {
    const screen =
      person.participant_id === state.participantId
        ? state.localScreen
        : state.remoteScreens?.get(person.participant_id);
    return screen
      ? [
          { person, screen: undefined },
          { person, screen },
        ]
      : [{ person, screen: undefined }];
  });
}

function VoiceParticipants({
  state,
  presence,
  ownAvatarUrl,
}: ParticipantProps) {
  const tiles = participantTiles(state);
  const grid = useParticipantGrid(tiles.length);
  const names = new Map(
    presence?.participants.map((person) => [person.user_id, person]),
  );
  const remainder = tiles.length % grid.columns;
  return (
    <div className="voice-participants" ref={grid.container}>
      <ul
        aria-label="Participantes en la llamada"
        className="voice-participant-grid"
        style={grid.style}
      >
        {tiles.map((tile, index) => (
          <VoiceMediaTile
            key={`${tile.person.participant_id}:${tile.screen ? 'screen' : 'person'}`}
            tile={tile}
            state={state}
            index={index}
            profile={names.get(tile.person.user_id)}
            ownAvatarUrl={ownAvatarUrl}
            style={
              remainder && index === tiles.length - remainder
                ? { gridColumn: `${grid.columns - remainder + 1} / span 2` }
                : undefined
            }
          />
        ))}
      </ul>
    </div>
  );
}

type VoiceMediaTileProps = {
  tile: { person: VoiceParticipant; screen?: MediaStream };
  state: VoiceRoomSnapshot;
  profile?: VoiceChannelPresence['participants'][number];
  index: number;
  ownAvatarUrl?: string | null;
  style?: { gridColumn: string };
};

/** Screen gets its own tile: sharing never replaces the participant's camera.
 * Views own no tracks; navigation can detach them while the call keeps sharing.
 */
function VoiceMediaTile({
  tile,
  state,
  profile,
  index,
  ownAvatarUrl,
  style,
}: VoiceMediaTileProps) {
  if (!tile.screen)
    return (
      <VoiceParticipantCard
        person={tile.person}
        state={state}
        index={index}
        displayName={profile?.displayName}
        avatarUrl={profile?.avatarUrl}
        ownAvatarUrl={ownAvatarUrl}
        style={style}
      />
    );
  const self = tile.person.participant_id === state.participantId;
  const label = self
    ? 'Tu pantalla'
    : `Pantalla de ${profile?.displayName ?? 'Participante sin nombre'}`;
  return (
    <li className="voice-participant voice-screen" style={style}>
      <VoiceCamera
        stream={tile.screen}
        self={self}
        label={label}
        kind="screen"
      />
      <strong className="voice-participant-name">{label}</strong>
    </li>
  );
}

function VoiceCallStage({
  state,
  channelName,
  presence,
  ownAvatarUrl,
}: ParticipantProps & {
  channelName: string;
}) {
  const joined = state.status === 'joined';
  if (joined || presence?.participants.length) {
    const displayed = joined
      ? state
      : { ...state, participants: presence?.participants ?? [] };
    return (
      <div className="voice-call-roster">
        <VoiceParticipants
          state={displayed}
          presence={presence}
          ownAvatarUrl={ownAvatarUrl}
        />
        {state.status === 'error' && (
          <p className="voice-preview-feedback" role="alert">
            {state.error ?? descriptions.error}
          </p>
        )}
        {(state.status === 'microphone' || state.status === 'connecting') && (
          <p className="voice-preview-feedback" role="status">
            {descriptions[state.status]}
          </p>
        )}
      </div>
    );
  }
  return <VoiceCallWelcome state={state} channelName={channelName} />;
}

function VoiceCallWelcome({
  state,
  channelName,
}: {
  state: VoiceRoomSnapshot;
  channelName: string;
}) {
  const busy = state.status === 'connecting' || state.status === 'microphone';
  return (
    <div className="voice-call-welcome">
      <div
        className="voice-call-portrait"
        data-connecting={busy}
        aria-hidden="true"
      >
        <div className="voice-call-orbit" />
        <div className="voice-call-orbit voice-call-orbit--outer" />
        <span>
          <VoiceIcon kind="phone" />
        </span>
      </div>
      {state.status !== 'left' && state.status !== 'idle' && (
        <p className="voice-call-eyebrow">{labels[state.status]}</p>
      )}
      <h2>{channelName}</h2>
      {state.status !== 'left' && state.status !== 'idle' && (
        <p
          className="voice-call-description"
          role={state.status === 'error' ? 'alert' : 'status'}
        >
          {state.status === 'error'
            ? (state.error ?? descriptions.error)
            : descriptions[state.status]}
        </p>
      )}
    </div>
  );
}

function VoiceCallHeader({
  serverName,
  channelName,
  channelTopic,
  state,
  back,
}: Pick<Props, 'serverName' | 'channelName' | 'channelTopic' | 'back'> & {
  state: VoiceRoomSnapshot;
}) {
  const status =
    state.status === 'joined'
      ? 'connected'
      : state.status === 'left'
        ? 'closed'
        : state.status;
  const statusLabels = {
    idle: 'Sin unirse',
    microphone: 'Esperando micrófono…',
    connecting: 'Conectando…',
    joined: 'Conectado',
    left: 'Desconectado',
    error: 'Sin conexión',
  };
  return (
    <header className="messages-heading voice-call-header">
      {back && (
        <button className="servers-back" onClick={back}>
          ← {serverName}
        </button>
      )}
      <div>
        <h1>
          <VoiceIcon kind="audio" />
          {channelName}
        </h1>
        {channelTopic && <p className="channel-topic">{channelTopic}</p>}
      </div>
      <span
        className={`messages-status messages-status--${status}`}
        role="status"
      >
        {statusLabels[state.status]}
      </span>
    </header>
  );
}

export function VoiceChannel(props: Props) {
  const call = useVoiceSession();
  if (!call)
    return (
      <VoiceSessionProvider refreshSession={props.refreshSession}>
        <VoiceChannel {...props} />
      </VoiceSessionProvider>
    );
  return <VoiceChannelView {...props} call={call} />;
}

function VoiceChannelView({
  call,
  ...props
}: Props & { call: NonNullable<ReturnType<typeof useVoiceSession>> }) {
  const state = sameVoiceChannel(call.target, props)
    ? call.state
    : initialVoiceState;
  return (
    <section
      className="voice-view"
      aria-label={`Llamada en ${props.channelName}`}
    >
      <VoiceCallHeader
        serverName={props.serverName}
        channelName={props.channelName}
        channelTopic={props.channelTopic}
        state={state}
        back={props.back}
      />
      <div className="voice-call-stage">
        <VoiceCallStage
          state={state}
          channelName={props.channelName}
          presence={props.presence}
          ownAvatarUrl={props.ownAvatarUrl}
        />
      </div>
      <VoiceCallFooter
        state={state}
        setMuted={call.setMuted}
        setCamera={call.setCamera}
        setScreen={call.setScreen}
        everyoneSilenced={call.everyoneSilenced}
        toggleEveryoneSilenced={call.toggleEveryoneSilenced}
        join={() => call.join(props)}
        leave={call.leave}
        entryDisabled={props.entryDisabled}
      />
    </section>
  );
}
