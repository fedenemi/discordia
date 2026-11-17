import { useEffect, useState } from 'react';
import { AppState, Pressable, StyleSheet, Text, View } from 'react-native';
import { usePlatformStatus, type PlatformStatusReader } from '@discordia/shared';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Sheet } from '../../components/ui/Sheet';
import { theme } from '../../components/ui/theme';

const labels = {
  operational: 'Operativa',
  degraded: 'Degradada',
  maintenance: 'En mantenimiento',
};

export function MobilePlatformStatus({ reader }: { reader: PlatformStatusReader }) {
  const [visible, setVisible] = useState(AppState.currentState === 'active');
  useEffect(() => {
    const subscription = AppState.addEventListener('change', state =>
      setVisible(state === 'active'),
    );
    return () => subscription.remove();
  }, []);
  const model = usePlatformStatus(reader, visible);
  return model.authenticated ? <StatusView key={model.sessionKey} model={model} /> : null;
}

function Action({ title, press }: { title: string; press: () => void }) {
  return (
    <Pressable accessibilityRole="button" onPress={press} style={s.button}>
      <Text style={s.action}>{title}</Text>
    </Pressable>
  );
}

function StatusView({ model }: { model: ReturnType<typeof usePlatformStatus> }) {
  const [open, setOpen] = useState(false);
  const insets = useSafeAreaInsets();
  const { snapshot } = model;
  const label = model.failed
    ? 'Estado no disponible'
    : model.stale && snapshot
      ? 'Actualizando estado…'
      : snapshot
        ? labels[snapshot.status]
        : 'Consultando estado…';
  return (
    <View style={[s.banner, { paddingTop: insets.top }]}>
      <Text style={s.text} accessibilityLiveRegion="polite">
        {label}
        {snapshot?.active_count ? ` · ${snapshot.active_count} incidentes` : ''}
      </Text>
      <Action title="Ver estado" press={() => setOpen(true)} />
      {open && (
        <Sheet title="Estado de la plataforma" close={() => setOpen(false)}>
          <StatusDetails model={model} label={label} />
        </Sheet>
      )}
    </View>
  );
}

const s = StyleSheet.create({
  banner: {
    backgroundColor: theme.colors.surface,
    paddingHorizontal: 12,
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    justifyContent: 'space-between',
    borderBottomWidth: 1,
    borderColor: theme.colors.border,
  },
  text: { color: theme.colors.text, fontSize: 14, flexShrink: 1 },
  heading: { color: theme.colors.text, fontSize: 18, fontWeight: '700' },
  action: { color: theme.colors.brand, fontWeight: '700' },
  button: { minHeight: 48, justifyContent: 'center', padding: 12 },
  incident: {
    gap: 10,
    borderTopWidth: 1,
    borderColor: theme.colors.border,
    paddingVertical: 16,
  },
});

function StatusDetails({
  model,
  label,
}: {
  model: ReturnType<typeof usePlatformStatus>;
  label: string;
}) {
  const { snapshot } = model;
  return (
    <>
      <Text style={s.heading}>{label}</Text>
      {model.stale && snapshot && (
        <Text style={s.text}>Último estado conocido. No pudimos confirmar cambios.</Text>
      )}
      <Text style={s.text}>
        Los avisos los publica el equipo. Sin incidentes declarados no significa que todos
        los servicios estén disponibles.
      </Text>
      {snapshot && <Text style={s.text}>{snapshot.active_count} incidentes activos</Text>}
      <IncidentDetails snapshot={snapshot} />
      {snapshot && !snapshot.incidents.length && (
        <Text style={s.text}>No hay incidentes en esta página.</Text>
      )}
      {model.failed && <Action title="Reintentar" press={model.refresh} />}
      {model.cursor && <Action title="Primera página" press={model.first} />}
      {snapshot?.next_cursor && <Action title="Siguiente página" press={model.next} />}
    </>
  );
}

function IncidentDetails({
  snapshot,
}: {
  snapshot: ReturnType<typeof usePlatformStatus>['snapshot'];
}) {
  return (
    <>
      {snapshot?.incidents.map(incident => (
        <View key={incident.id} style={s.incident}>
          <Text accessibilityRole="header" style={s.heading}>
            {incident.title}
          </Text>
          <Text style={s.text}>
            {labels[incident.kind]} ·{' '}
            {incident.services
              .map(id => snapshot.services.find(service => service.id === id)?.name)
              .join(', ')}
          </Text>
          <Text style={s.text}>{incident.description}</Text>
          <Text style={s.text}>{new Date(incident.created_at).toLocaleString()}</Text>
        </View>
      ))}
    </>
  );
}
