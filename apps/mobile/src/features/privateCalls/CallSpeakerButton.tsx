import { useEffect, useRef, useState } from 'react';
import { Text, View } from 'react-native';
import { ServerButton } from '../servers/ServerControls';

type Routing = {
  setCallSpeaker?: (callId: string, enabled: boolean) => Promise<boolean>;
  resetCallSpeaker?: (callId: string) => Promise<void>;
};

/** Only explicit taps override Android's output. Old APKs report the missing bridge;
 * the selected state changes after native acknowledgement, not optimistically.
 * Key this control by call ID so teardown restores the previous system route.
 */
function useCallSpeaker(callId: string) {
  const [routing, setRouting] = useState<Routing | null>(null);
  const [available, setAvailable] = useState(true);
  const [speaker, setSpeaker] = useState<boolean>();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const alive = useRef(true);
  const busy = useRef(false);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      void routing?.resetCallSpeaker?.(callId).catch(() => {
        console.warn('Could not restore the private-call audio route.');
      });
    };
  }, [callId, routing]);
  async function toggle() {
    if (busy.current || !available) return;
    busy.current = true;
    setPending(true);
    setError('');
    try {
      // Resolve the bridge only after an explicit action, like native media capture.
      const native =
        routing ??
        (await import('expo')).requireOptionalNativeModule<Routing>(
          'DiscordiaVoiceVisibility',
        );
      if (!native?.setCallSpeaker || !native.resetCallSpeaker) {
        if (alive.current) setAvailable(false);
        throw new Error('Native call routing unavailable');
      }
      if (!alive.current) return;
      setRouting(native);
      const selected = await native.setCallSpeaker(callId, speaker !== true);
      if (alive.current) setSpeaker(selected);
    } catch {
      if (alive.current)
        setError('No pudimos cambiar la salida de audio. Volvé a intentarlo.');
    } finally {
      busy.current = false;
      if (alive.current) setPending(false);
    }
  }
  return { speaker, pending, error, available, toggle };
}

export function CallSpeakerButton({ callId }: { callId: string }) {
  const { speaker, pending, error, available, toggle } = useCallSpeaker(callId);
  return (
    <View style={{ gap: 4 }}>
      <ServerButton
        title={
          pending
            ? 'Cambiando salida…'
            : speaker === undefined
              ? 'Activar altavoz'
              : speaker
                ? 'Altavoz activado'
                : 'Altavoz desactivado'
        }
        accessibilityLabel={speaker ? 'Desactivar altavoz' : 'Activar altavoz'}
        selected={speaker === true}
        disabled={pending || !available}
        onPress={() => void toggle()}
      />
      {!available && (
        <Text style={{ color: '#f4f2ff' }}>Requiere actualizar la APK.</Text>
      )}
      {!!error && (
        <Text accessibilityRole="alert" style={{ color: '#f4f2ff' }}>
          {error}
        </Text>
      )}
    </View>
  );
}
