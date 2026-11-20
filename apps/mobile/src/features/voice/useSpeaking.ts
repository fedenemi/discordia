import { useEffect, useRef, useState } from 'react';

import { readVoiceLevels } from '../../platform/webrtc';
import {
  nextSpeaking,
  sameSpeakers,
  type SpeakingState,
  type VoiceSeat,
} from './voiceModel';

const SAMPLE_MS = 200;
const silent: SpeakingState = new Map();

/** Voice-room channel names by id, so the floating bar can title the room. */
const channelNames = new Map<string, string>();

export function rememberVoiceChannel(channelId: string, name: string): void {
  channelNames.set(channelId, name);
}

export function voiceChannelName(channelId: string | undefined): string | undefined {
  return channelId ? channelNames.get(channelId) : undefined;
}

/**
 * Which seats are speaking right now. Levels are sampled from the peers'
 * statistics a few times per second and passed through the shared activity
 * gate; React state changes only when a ring would turn on or off, so a quiet
 * room does not re-render. Sampling stops when `enabled` is false (the user is
 * only looking at the room, not in it).
 */
export function useSpeaking(
  seats: readonly VoiceSeat[],
  enabled: boolean,
): SpeakingState {
  const [speaking, setSpeaking] = useState<SpeakingState>(silent);
  const current = useRef<SpeakingState>(silent);
  const latestSeats = useRef(seats);
  useEffect(() => {
    latestSeats.current = seats;
  }, [seats]);

  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    const timer = setInterval(() => {
      void readVoiceLevels().then(levels => {
        if (!alive) return;
        const next = nextSpeaking(
          current.current,
          latestSeats.current,
          levels,
          Date.now(),
        );
        const changed = !sameSpeakers(current.current, next);
        current.current = next;
        if (changed) setSpeaking(next);
      });
    }, SAMPLE_MS);
    return () => {
      alive = false;
      clearInterval(timer);
      // The next room starts from silence, not from this room's samples.
      current.current = silent;
    };
  }, [enabled]);

  return enabled ? speaking : silent;
}
