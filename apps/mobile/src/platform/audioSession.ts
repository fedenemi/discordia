import { useEffect, useState } from 'react';
import { PermissionsAndroid } from 'react-native';

import {
  createAudioSessions,
  keepsAudioWhenHidden,
  type AudioSessionWant,
} from './audioSessionModel';
import { nativeAudioSession, type HiddenReason } from './voiceVisibility';

/**
 * The app's one foreground audio session. Module-level because the provider
 * lifecycle callbacks (which are not components) and the call layer must agree
 * on whether Android is keeping the current audio alive.
 */
const sessions = createAudioSessions(nativeAudioSession);

/** Ask Android to keep `want` alive in the background; `undefined` releases it. */
export const syncAudioSession = sessions.sync;

/** Whether audio of `kind` continues although the app was hidden for `reason`. */
export function audioSurvivesHidden(
  kind: AudioSessionWant['kind'],
  reason: HiddenReason,
): boolean {
  return keepsAudioWhenHidden(sessions, kind, reason);
}

/**
 * Whether the microphone permission is granted, re-read whenever `revision`
 * changes. The service may only declare the microphone once it is: a join
 * starts before the permission dialog is answered, so the caller passes
 * something that changes when the join or the call settles.
 */
export function useMicrophoneGranted(revision: string): boolean {
  const [granted, setGranted] = useState(false);
  useEffect(() => {
    let current = true;
    PermissionsAndroid.check(PermissionsAndroid.PERMISSIONS.RECORD_AUDIO).then(
      value => {
        if (current) setGranted(value);
      },
      () => undefined,
    );
    return () => {
      current = false;
    };
  }, [revision]);
  return granted;
}
