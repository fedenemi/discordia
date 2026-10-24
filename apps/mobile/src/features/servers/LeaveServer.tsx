import {
  useActionToasts,
  useServerDeparture,
  type MembershipAdapter,
  type ServerSummary,
} from '@discordia/shared';
import { Text, View } from 'react-native';

import { Sheet } from '../../components/ui/Sheet';
import { ServerButton } from './ServerControls';
import { styles } from './styles';

type Form = ReturnType<typeof useServerDeparture>;
type Props = { server: ServerSummary; adapter: MembershipAdapter; departed: () => void };

/** The existing native sheet consumes Back and disables dismissal while pending. */
export function LeaveServer({ server, adapter, departed }: Props) {
  const publish = useActionToasts()?.publish;
  const form = useServerDeparture(server.id, adapter, () => {
    publish?.('Saliste del servidor.');
    departed();
  });
  return (
    <>
      <ServerButton
        title="Salir del servidor"
        destructive
        onPress={() => void form.open()}
      />
      {form.visible && (
        <Sheet title={`¿Salir de ${server.name}?`} close={form.cancel} locked={form.busy}>
          <View accessibilityLiveRegion="polite">
            <Text style={styles.text}>
              Vas a perder el acceso a sus canales. Tu cuenta y tus mensajes se conservan.
            </Text>
            {form.busy && <Text style={styles.text}>Comprobando membresía…</Text>}
            {Boolean(form.error) && (
              <Text accessibilityRole="alert" style={styles.error}>
                {form.error}
              </Text>
            )}
            <DepartureActions form={form} />
          </View>
        </Sheet>
      )}
    </>
  );
}

function DepartureActions({ form }: { form: Form }) {
  return (
    <>
      <ServerButton title="Cancelar" disabled={form.busy} onPress={form.cancel} />
      {!form.membership || form.uncertain || form.membership.isOwner ? (
        <ServerButton
          title="Comprobar membresía"
          disabled={form.busy}
          onPress={() => void form.check()}
        />
      ) : (
        <ServerButton
          title="Confirmar salida"
          destructive
          disabled={form.busy}
          onPress={() => void form.confirm()}
        />
      )}
    </>
  );
}
