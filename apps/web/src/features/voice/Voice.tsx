import {
  sampleVoiceActivity,
  useActionToastMessage,
  useAuthSession,
  useVoiceRoom,
  useVoiceRoomOwner,
  voiceMicrophoneFeedback,
  voiceParticipantMicrophoneLabel,
  voicePresenceFeedback,
  type ServerChannel,
  type VoiceActivitySample,
  type VoiceChannelPresence,
  type VoiceParticipant,
  type VoiceRoomSession,
  type VoiceRoomView,
} from '@discordia/shared';
import { motion } from 'motion/react';
import { useEffect, useRef, useState } from 'react';

import { Icon } from '../../design/icons';
import { popIn, spring } from '../../design/motion';
import { Avatar, Button, IconButton, Skeleton } from '../../design/primitives';
import { readVoiceLevel, SELF_LEVEL } from '../../platform/webrtc';
import { callVideoError, CallVideoToggles } from './CallVideo';
import { RoomVideoStage, useRoomVideo } from './RoomVideo';
import './voice.css';

/** Ids of the participants currently making sound, sampled ten times a second. */
function useSpeaking(room: VoiceRoomView): ReadonlySet<string> {
  const [speaking, setSpeaking] = useState<ReadonlySet<string>>(new Set());
  const samples = useRef(new Map<string, VoiceActivitySample>());
  const ids = room.participants.map((item) => item.participant_id).join(',');
  const own = room.participantId;
  useEffect(() => {
    if (!ids) return;
    const timer = setInterval(() => {
      const now = performance.now();
      const next = new Set<string>();
      for (const id of ids.split(',')) {
        const level = readVoiceLevel(id === own ? SELF_LEVEL : id);
        const sample = sampleVoiceActivity(level, now, samples.current.get(id));
        samples.current.set(id, sample);
        if (sample.speaking) next.add(id);
      }
      // Keep the same set while nothing changed, to avoid needless renders.
      setSpeaking((previous) =>
        previous.size === next.size && [...next].every((id) => previous.has(id))
          ? previous
          : next,
      );
    }, 100);
    return () => clearInterval(timer);
  }, [ids, own]);
  return speaking;
}

export type Names = ReadonlyMap<
  string,
  { name: string; avatarUrl?: string | null }
>;

/** The signed-in user's own profile, which voice views never look up again. */
export type VoiceSelf = Readonly<{ name: string; avatarUrl?: string | null }>;
type OwnEntry = VoiceSelf & Readonly<{ userId: string }>;

/** Name the user's own presence entries from their profile, not the lookup. */
export function withSelf(
  presence: VoiceChannelPresence,
  own: OwnEntry | undefined,
): VoiceChannelPresence {
  if (!own || !presence.participants.some((p) => p.user_id === own.userId))
    return presence;
  return {
    ...presence,
    participants: presence.participants.map((item) =>
      item.user_id === own.userId
        ? {
            ...item,
            displayName: own.name,
            avatarUrl: own.avatarUrl,
            namePending: false,
          }
        : item,
    ),
  };
}

/**
 * Display names by user id: the presence watch's resolved names, plus the
 * user's own, which is known before presence lists them. A name still being
 * looked up is left out, so its tile shows a placeholder rather than a label
 * that reads like a real name.
 */
function namesFrom(
  presence: VoiceChannelPresence | undefined,
  own: OwnEntry | undefined,
): Names {
  const names = new Map(
    (presence?.participants ?? [])
      .filter((item) => !item.namePending)
      .map((item) => [
        item.user_id,
        { name: item.displayName, avatarUrl: item.avatarUrl },
      ]),
  );
  if (own) names.set(own.userId, { name: own.name, avatarUrl: own.avatarUrl });
  return names;
}

type TileProps = {
  participant: VoiceParticipant;
  names: Names;
  speaking: boolean;
  own: boolean;
};

function Tile({ participant, names, speaking, own }: TileProps) {
  const person = names.get(participant.user_id);
  const name = person?.name ?? 'Participante';
  return (
    <motion.li
      className={`voice-tile ${speaking ? 'is-speaking' : ''}`}
      variants={popIn}
      initial="hidden"
      animate="visible"
      exit="exit"
      layout
    >
      <Avatar name={name} src={person?.avatarUrl} size={56} />
      {person ? (
        <strong>
          {name}
          {own ? ' (vos)' : ''}
        </strong>
      ) : (
        <strong className="voice-tile__name-pending">
          <Skeleton width={88} height={14} />
          <span className="visually-hidden">Cargando nombre…</span>
        </strong>
      )}
      <small>
        {participant.can_speak === false
          ? 'Solo escucha'
          : participant.deafened
            ? 'Audio desactivado'
            : voiceParticipantMicrophoneLabel(participant)}
      </small>
    </motion.li>
  );
}

type ControlsProps = { owner: VoiceRoomSession; room: VoiceRoomView };

/** Mute, deafen and leave; shared by the room panel and the dock strip. */
export function VoiceControls({ owner, room }: ControlsProps) {
  const microphone = room.microphone;
  const muted = microphone?.muted ?? false;
  const deafened = microphone?.deafened ?? false;
  return (
    <>
      <IconButton
        label={muted ? 'Activar micrófono' : 'Silenciar micrófono'}
        danger={muted}
        aria-pressed={muted}
        disabled={!microphone || microphone.canSpeak === false}
        onClick={() => owner.setMuted(!muted)}
      >
        <Icon name={muted ? 'micOff' : 'mic'} />
      </IconButton>
      <IconButton
        label={deafened ? 'Activar audio' : 'Desactivar audio'}
        danger={deafened}
        aria-pressed={deafened}
        disabled={!microphone}
        onClick={() => owner.setDeafened(!deafened)}
      >
        <Icon name={deafened ? 'headphonesOff' : 'headphones'} />
      </IconButton>
      <IconButton label="Salir del canal de voz" onClick={owner.leave}>
        <Icon name="logout" />
      </IconButton>
    </>
  );
}

type PanelProps = {
  serverId: string;
  channel: ServerChannel;
  presence: VoiceChannelPresence | undefined;
  self: VoiceSelf;
};

function Lobby({ serverId, channel, presence }: PanelProps) {
  const owner = useVoiceRoomOwner();
  const people = presence?.participants ?? [];
  return (
    <div className="empty-state">
      <span className="empty-state__orb" aria-hidden="true" />
      <h2>{channel.name}</h2>
      <p>
        {people.length > 0
          ? `En el canal: ${people
              .map((item) => (item.namePending ? '…' : item.displayName))
              .join(', ')}`
          : voicePresenceFeedback(presence) || 'Canal de voz'}
      </p>
      <Button
        disabled={!owner}
        onClick={() => owner?.join(serverId, channel.id)}
      >
        Unirme al canal
      </Button>
    </div>
  );
}

/**
 * Main column for a voice channel. Before joining it shows who is inside;
 * once joined it shows the room's participants with a ring around whoever is
 * speaking, and the microphone state as the server last confirmed it.
 */
export function VoiceRoomPanel(props: PanelProps) {
  const owner = useVoiceRoomOwner();
  const room = useVoiceRoom();
  const speaking = useSpeaking(room);
  const userId = useAuthSession().session?.identity.userId;
  const here = room.channelId === props.channel.id && room.status !== 'idle';
  // Listen-only members cannot speak, so they are not offered video either.
  const video = useRoomVideo(
    owner,
    here && room.status === 'joined' && room.microphone?.canSpeak !== false,
  );
  if (!owner || !here) return <Lobby {...props} />;
  const names = namesFrom(
    props.presence,
    userId ? { userId, ...props.self } : undefined,
  );
  return (
    <div className="voice-room">
      <RoomVideoStage view={video.view} room={room} names={names} />
      <ul className="voice-room__grid" aria-label="Participantes">
        {room.participants.map((participant) => (
          <Tile
            key={participant.participant_id}
            participant={participant}
            names={names}
            speaking={speaking.has(participant.participant_id)}
            own={participant.participant_id === room.participantId}
          />
        ))}
      </ul>
      <p className="voice-room__status" role="status">
        {room.status === 'joining'
          ? 'Entrando al canal…'
          : (callVideoError(video.view) ??
            (room.microphone ? voiceMicrophoneFeedback(room.microphone) : ''))}
      </p>
      <div className="voice-room__controls">
        <CallVideoToggles {...video} />
        <VoiceControls owner={owner} room={room} />
      </div>
    </div>
  );
}

/** Ctrl+Shift+M toggles the microphone from anywhere in the app. */
function useMuteKey(owner: VoiceRoomSession | null, room: VoiceRoomView) {
  const muted = room.microphone?.muted ?? false;
  const active = room.status === 'joined';
  useEffect(() => {
    if (!owner || !active) return;
    const onKey = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || !event.shiftKey) return;
      if (event.key.toLowerCase() !== 'm') return;
      event.preventDefault();
      owner.setMuted(!muted);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [owner, active, muted]);
}

/**
 * Strip above the user dock while the user is in a voice room. It stays put
 * across servers, channels and direct messages, so the microphone can always
 * be muted and the room left without navigating back to it.
 */
export function VoiceDock({ label }: { label: string }) {
  const owner = useVoiceRoomOwner();
  const room = useVoiceRoom();
  useMuteKey(owner, room);
  // Why the last room ended (kicked, channel deleted, connection lost…).
  useActionToastMessage(room.notice ?? undefined);
  if (!owner || room.status === 'idle') return null;
  return (
    <motion.div
      className="voice-dock"
      initial={{ height: 0, opacity: 0 }}
      animate={{ height: 'auto', opacity: 1 }}
      transition={spring('smooth')}
    >
      <div className="voice-dock__label">
        <strong>
          {room.status === 'joining' ? 'Conectando…' : 'Voz conectada'}
        </strong>
        <span>{label}</span>
      </div>
      <VoiceControls owner={owner} room={room} />
    </motion.div>
  );
}
