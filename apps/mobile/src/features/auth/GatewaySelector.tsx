import { useRef, useState } from 'react';
import { StyleSheet } from 'react-native';

import { Icon } from '../../design/icons';
import { PressableScale } from '../../design/primitives';
import { Sheet, SheetAction } from '../../design/Sheet';
import { Text } from '../../design/text';
import { useTheme } from '../../design/theme';
import {
  selectGateway,
  selectedGateway,
  type GatewayEnvironment,
} from '../../platform/gatewayEnvironment';

const targets = [
  { id: 'render', label: 'Nube', icon: 'cloud', detail: 'Render' },
  { id: 'local', label: 'Local', icon: 'computer', detail: 'USB' },
] as const;

function GatewayOptions({
  open,
  pending,
  failed,
  onClose,
  onSelect,
}: {
  open: boolean;
  pending: boolean;
  failed: boolean;
  onClose: () => void;
  onSelect: (environment: GatewayEnvironment) => void;
}) {
  const { colors } = useTheme();
  return (
    <Sheet open={open} title="Servidor" onClose={onClose}>
      {targets.map(target => (
        <SheetAction
          key={target.id}
          label={target.label}
          icon={target.icon}
          detail={target.detail}
          selected={target.id === selectedGateway}
          disabled={pending}
          onPress={() => onSelect(target.id)}
        />
      ))}
      {pending ? (
        <Text accessibilityLiveRegion="polite" style={{ color: colors.textMuted }}>
          Cambiando servidor…
        </Text>
      ) : null}
      {failed ? (
        <Text accessibilityRole="alert" style={{ color: colors.danger }}>
          No pudimos cambiar de servidor. Reintentá o cerrá y volvé a abrir la app.
        </Text>
      ) : null}
    </Sheet>
  );
}

/** Selection is explicit and fixed for this JS runtime, even if the target is offline. */
export function GatewaySelector() {
  const { colors, spacing } = useTheme();
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const switching = useRef(false);
  const current = selectedGateway === 'render' ? targets[0] : targets[1];

  async function change(environment: GatewayEnvironment) {
    if (switching.current) return;
    if (environment === selectedGateway) {
      setOpen(false);
      return;
    }
    switching.current = true;
    setPending(true);
    setFailed(false);
    try {
      await selectGateway(environment);
    } catch {
      switching.current = false;
      setFailed(true);
      setPending(false);
    }
  }

  return (
    <>
      <PressableScale
        accessibilityRole="button"
        accessibilityLabel={`Servidor actual: ${current.label}. Cambiar servidor`}
        onPress={() => {
          setFailed(false);
          setOpen(true);
        }}
        style={[styles.trigger, { top: spacing.xs, right: spacing.sm }]}>
        <Icon name={current.icon} size={16} color={colors.textMuted} />
      </PressableScale>
      <GatewayOptions
        open={open}
        pending={pending}
        failed={failed}
        onClose={() => !pending && setOpen(false)}
        onSelect={environment => void change(environment)}
      />
    </>
  );
}

const styles = StyleSheet.create({
  trigger: {
    position: 'absolute',
    zIndex: 1,
    width: 48,
    height: 48,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
