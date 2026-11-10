import { ActivityTextInput as TextInput } from '../../components/ui/ActivityTextInput';
import { useEffect, useRef, useState, type RefObject } from 'react';
import { AccessibilityInfo, findNodeHandle, Text, View, StyleSheet } from 'react-native';
import {
  metricLabels,
  metricCoverageText,
  metricEmptyText,
  useMetricPeriodForm,
  useServerMetrics,
  type MetricName,
  type ServerIndicator,
  type ServerMetricsAdapter,
  type ServerMetricsDelivery,
} from '@discordia/shared';
import { MotionPressable as Pressable } from '../../components/ui/MotionPressable';
import { theme } from '../../components/ui/theme';
import { useVoicePresenceVisibility } from './useVoicePresenceVisibility';
import { MembershipGrowthChart } from './MembershipGrowthChart';

type Model = ReturnType<typeof useServerMetrics>;
type Form = ReturnType<typeof useMetricPeriodForm>;
function Button({
  label,
  onPress,
  disabled = false,
  buttonRef,
}: {
  label: string;
  onPress: () => void;
  disabled?: boolean;
  buttonRef?: RefObject<View | null>;
}) {
  return (
    <Pressable
      ref={buttonRef}
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      style={styles.button}>
      <Text style={styles.text}>{label}</Text>
    </Pressable>
  );
}
export function ServerMetricsPanel({
  id,
  adapter,
  active,
}: {
  id: string;
  adapter?: ServerMetricsAdapter;
  active: boolean;
}) {
  const visible = useVoicePresenceVisibility(active);
  const model = useServerMetrics(id, adapter, active && visible);
  const form = useMetricPeriodForm(model.apply);
  return (
    <View style={styles.content}>
      <Text style={styles.text}>
        Fechas UTC · Hoy muestra actividad hasta el momento.
      </Text>
      <PeriodControls form={form} />
      {!!model.validation && (
        <Text accessibilityRole="alert" style={styles.text}>
          {model.validation}
        </Text>
      )}
      <Text style={styles.text}>
        Período: {model.period.startDate} — {model.period.endDate} UTC
      </Text>
      {model.denied ? (
        <Text accessibilityRole="alert" style={styles.text}>
          Ya no tenés acceso a las métricas de este servidor.
        </Text>
      ) : (
        <>
          <MetricExport model={model} active={active && visible} />
          <MetricContent model={model} />
        </>
      )}
    </View>
  );
}
// Native modules are loaded only after explicit export consent, including in
// feature fixtures that otherwise have no filesystem or outgoing share boundary.
const deliverCsv: ServerMetricsDelivery = async (csv, context) => {
  const { shareServerMetrics } = await import('../../core/mobileServerMetricsExport');
  return shareServerMetrics(csv, context);
};
function MetricExport({ model, active }: { model: Model; active: boolean }) {
  const entry = useRef<View>(null);
  const heading = useRef<Text>(null);
  const wasOpen = useRef(false);
  useEffect(() => {
    const target = model.exportConfirmation
      ? heading.current
      : wasOpen.current
        ? entry.current
        : null;
    if (active && target) {
      const handle = findNodeHandle(target);
      if (handle !== null) AccessibilityInfo.setAccessibilityFocus(handle);
    }
    wasOpen.current = model.exportConfirmation;
  }, [active, model.exportConfirmation]);
  return (
    <View style={styles.content}>
      <Button
        label="Exportar CSV"
        buttonRef={entry}
        onPress={model.requestExport}
        disabled={!active || model.exportStatus !== 'idle' || model.exportConfirmation}
      />
      {model.exportConfirmation && <ExportConfirmation model={model} heading={heading} />}
    </View>
  );
}
function ExportConfirmation({
  model,
  heading,
}: {
  model: Model;
  heading: RefObject<Text | null>;
}) {
  const busy = model.exportStatus !== 'idle';
  return (
    <View style={styles.card}>
      <Text ref={heading} accessibilityRole="header" style={styles.text}>
        Confirmar exportación
      </Text>
      <Text style={styles.text}>
        {model.period.startDate} — {model.period.endDate} UTC
      </Text>
      <Text style={styles.text}>
        Miembros activos, mensajes enviados y nuevos miembros: totales y datos por día. Se
        consultarán datos actualizados. Los períodos sin seguimiento tendrán cantidades
        vacías.
      </Text>
      {busy && (
        <Text accessibilityLiveRegion="polite" style={styles.text}>
          {model.exportStatus === 'preparing'
            ? 'Preparando CSV…'
            : 'Abriendo opciones para compartir…'}
        </Text>
      )}
      {!!model.exportError && (
        <Text accessibilityRole="alert" style={styles.text}>
          {model.exportError}
        </Text>
      )}
      <Button
        label={model.exportError ? 'Reintentar exportación' : 'Confirmar exportación'}
        disabled={busy}
        onPress={() => void model.exportCsv(deliverCsv)}
      />
      <Button
        label="Cancelar exportación"
        disabled={model.exportStatus === 'handoff'}
        onPress={model.cancelExport}
      />
    </View>
  );
}
function DateField({
  label,
  value,
  change,
}: {
  label: string;
  value: string;
  change: (value: string) => void;
}) {
  return (
    <>
      <Text style={styles.text}>{label} (UTC, AAAA-MM-DD)</Text>
      <TextInput
        accessibilityLabel={`${label} UTC`}
        value={value}
        onChangeText={change}
        style={styles.input}
        autoCapitalize="none"
      />
    </>
  );
}
function PeriodControls({ form }: { form: Form }) {
  return (
    <>
      <View style={styles.row}>
        {[
          [1, 'Hoy'],
          [7, 'Últimos 7 días'],
          [30, 'Últimos 30 días'],
        ].map(([days, label]) => (
          <Button
            key={days}
            label={String(label)}
            onPress={() => form.preset(Number(days))}
          />
        ))}
      </View>
      <DateField label="Desde" value={form.draft.startDate} change={form.setStartDate} />
      <DateField label="Hasta" value={form.draft.endDate} change={form.setEndDate} />
      <Button label="Aplicar período" onPress={form.apply} />
    </>
  );
}
function MetricContent({ model }: { model: Model }) {
  return (
    <>
      {(['servers', 'messages'] as const).map(owner => (
        <View key={owner} style={styles.content}>
          {model.loading[owner] && (
            <Text accessibilityLiveRegion="polite" style={styles.text}>
              Cargando métricas…
            </Text>
          )}
          {!!model.errors[owner] && (
            <Text accessibilityRole="alert" style={styles.text}>
              {model.errors[owner]}
            </Text>
          )}
          <Button
            label={`Actualizar ${owner === 'servers' ? 'miembros' : 'actividad y mensajes'}`}
            disabled={model.loading[owner]}
            onPress={() => void model.retry(owner)}
          />
        </View>
      ))}
      {(Object.keys(metricLabels) as MetricName[]).map(name => (
        <MetricCard key={name} name={name} metric={model.values[name]} />
      ))}
    </>
  );
}
function MetricCard({ name, metric }: { name: MetricName; metric?: ServerIndicator }) {
  return (
    <View style={styles.card}>
      <Text accessibilityRole="header" style={styles.text}>
        {metricLabels[name]}
      </Text>
      <Text style={styles.total}>{metric?.count ?? '—'}</Text>
      {metric ? (
        <>
          <Text style={styles.text}>{metricCoverageText(metric)}</Text>
          {name === 'total_members' ? (
            <>
              <Text style={styles.text}>
                Cantidad al cierre de cada día UTC; hoy, hasta el momento. El total
                corresponde al último día seleccionado.
              </Text>
              {metric.count !== null && <MembershipGrowthChart metric={metric} />}
            </>
          ) : metric.count === 0 ? (
            <Text style={styles.text}>{metricEmptyText(metric)}</Text>
          ) : (
            metric.count !== null && <MetricChart metric={metric} />
          )}
          <DailyValues metric={metric} />
        </>
      ) : (
        <Text style={styles.text}>
          {name === 'total_members'
            ? 'El gráfico de miembros todavía no está disponible.'
            : 'Esperando datos…'}
        </Text>
      )}
    </View>
  );
}
function MetricChart({ metric }: { metric: ServerIndicator }) {
  const maximum = Math.max(1, ...metric.daily.map(day => day.count ?? 0));
  return (
    <View style={styles.chart} importantForAccessibility="no-hide-descendants">
      {metric.daily.map(day => (
        <View
          key={day.date}
          style={{
            flex: 1,
            height: day.count === null ? 90 : (90 * day.count) / maximum,
            backgroundColor:
              day.count === null ? theme.colors.border : theme.colors.brand,
          }}
        />
      ))}
    </View>
  );
}
function DailyValues({ metric }: { metric: ServerIndicator }) {
  const [expanded, setExpanded] = useState(false);
  return (
    <>
      <Button
        label={expanded ? 'Ocultar datos por día' : 'Ver datos por día (UTC)'}
        onPress={() => setExpanded(!expanded)}
      />
      {expanded &&
        metric.daily.map(day => (
          <Text key={day.date} style={styles.text}>
            {day.date}: {day.count ?? 'Sin datos'} ·{' '}
            {day.complete ? 'Completa' : 'Parcial o no disponible'}
          </Text>
        ))}
    </>
  );
}
const styles = StyleSheet.create({
  content: { gap: 12 },
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  text: { color: theme.colors.text },
  total: { color: theme.colors.text, fontSize: 32, fontWeight: '700' },
  card: {
    backgroundColor: theme.colors.surface,
    borderColor: theme.colors.border,
    borderWidth: 1,
    borderRadius: 12,
    padding: 12,
    gap: 12,
  },
  input: {
    minHeight: 48,
    color: theme.colors.text,
    backgroundColor: theme.colors.input,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: theme.colors.border,
    paddingHorizontal: 12,
  },
  button: {
    minHeight: 48,
    justifyContent: 'center',
    padding: 12,
    borderColor: theme.colors.border,
    borderWidth: 1,
    borderRadius: 12,
  },
  chart: { height: 90, flexDirection: 'row', alignItems: 'flex-end', gap: 1 },
});
