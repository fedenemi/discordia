import {
  ACTIVITY_PREFERENCE_OPTIONS,
  getActivityPreferenceLabel,
  useActionToasts,
  useActivityPreference,
  type ActivityPreference,
  type ProfileReader,
  type ProfileUpdater,
} from '@discordia/shared';
import { useEffect, useRef, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { MotionPressable as Pressable } from '../../components/ui/MotionPressable';
import { theme } from '../../components/ui/theme';

export type ActivityPreferenceSelectorProps = Readonly<{
  reader: ProfileReader;
  updater: ProfileUpdater;
}>;

export function ActivityPreferenceSelector({
  reader,
  updater,
}: ActivityPreferenceSelectorProps) {
  const { preference, loading, saving, uncertain, error, refresh, save } =
    useActivityPreference(reader, updater);
  const [selectedPreference, setSelectedPreference] = useState<ActivityPreference | null>(
    null,
  );
  const [syncedPreference, setSyncedPreference] = useState(preference);

  if (preference !== syncedPreference) {
    setSyncedPreference(preference);
    setSelectedPreference(preference ?? null);
  }

  const selected = selectedPreference ?? preference ?? 'automatic';
  const toasts = useActionToasts();
  const prevPreferenceRef = useRef(preference);

  useEffect(() => {
    if (
      prevPreferenceRef.current &&
      preference &&
      prevPreferenceRef.current !== preference
    ) {
      toasts?.publish('Estado de actividad guardado correctamente.');
    }
    prevPreferenceRef.current = preference;
  }, [preference, toasts]);

  const handleSave = async () => {
    if (selected === preference || saving || loading || uncertain) return;
    await save(selected);
  };

  const isSaveDisabled =
    loading || saving || uncertain || !preference || selected === preference;

  return (
    <View
      style={styles.container}
      accessible={false}
      accessibilityLabel="Estado de actividad">
      <View style={styles.header}>
        <Text accessibilityRole="header" style={styles.title}>
          Estado de actividad
        </Text>
        <Text style={styles.confirmed} testID="confirmed-preference">
          {loading
            ? 'Cargando estado…'
            : `Confirmado: ${getActivityPreferenceLabel(preference)}`}
        </Text>
      </View>

      <View style={styles.options} accessibilityRole="radiogroup">
        {ACTIVITY_PREFERENCE_OPTIONS.map(option => {
          const isSelected = selected === option.value;
          return (
            <Pressable
              key={option.value}
              accessibilityRole="radio"
              accessibilityLabel={`${option.label}: ${option.description}`}
              accessibilityState={{
                checked: isSelected,
                disabled: loading || saving || uncertain,
              }}
              disabled={loading || saving || uncertain}
              onPress={() => setSelectedPreference(option.value)}
              style={({ pressed }) => [
                styles.optionRow,
                isSelected && styles.optionRowSelected,
                pressed && styles.pressed,
              ]}>
              <View
                style={[styles.radioCircle, isSelected && styles.radioCircleSelected]}>
                {isSelected ? <View style={styles.radioInner} /> : null}
              </View>
              <View style={styles.optionContent}>
                <Text style={styles.optionLabel}>{option.label}</Text>
                <Text style={styles.optionDescription}>{option.description}</Text>
              </View>
            </Pressable>
          );
        })}
      </View>

      <Pressable
        accessibilityRole="button"
        accessibilityLabel={saving ? 'Guardando estado' : 'Guardar estado'}
        accessibilityState={{ disabled: isSaveDisabled }}
        disabled={isSaveDisabled}
        onPress={() => void handleSave()}
        style={({ pressed }) => [
          styles.saveButton,
          isSaveDisabled && styles.disabled,
          pressed && !isSaveDisabled && styles.pressed,
        ]}>
        <Text style={styles.saveButtonText}>
          {saving ? 'Guardando…' : 'Guardar estado'}
        </Text>
      </Pressable>

      {uncertain ? (
        <View style={styles.uncertainBox} accessibilityRole="alert">
          <Text style={styles.uncertainText}>
            No pudimos confirmar el guardado. Consultá el perfil antes de intentar
            nuevamente.
          </Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Consultar perfil"
            disabled={loading || saving}
            onPress={() => void refresh()}
            style={({ pressed }) => [
              styles.retryButton,
              (loading || saving) && styles.disabled,
              pressed && styles.pressed,
            ]}>
            <Text style={styles.retryButtonText}>Consultar perfil</Text>
          </Pressable>
        </View>
      ) : null}

      {error && !uncertain ? (
        <View accessibilityRole="alert">
          <Text style={styles.errorText}>{error}</Text>
          {!preference && (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Reintentar consulta"
              disabled={loading}
              onPress={() => void refresh()}>
              <Text>Reintentar consulta</Text>
            </Pressable>
          )}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    gap: 12,
    padding: 16,
    borderRadius: theme.radius.card,
    borderWidth: 1,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface,
  },
  header: {
    gap: 4,
  },
  title: {
    color: theme.colors.text,
    fontSize: 15,
    fontWeight: '700',
  },
  confirmed: {
    color: theme.colors.muted,
    fontSize: 13,
  },
  options: {
    gap: 8,
  },
  optionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    padding: 12,
    borderRadius: theme.radius.control,
    borderWidth: 1,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.raised,
  },
  optionRowSelected: {
    borderColor: theme.colors.action,
    backgroundColor: 'rgba(103, 114, 229, 0.1)',
  },
  radioCircle: {
    width: 20,
    height: 20,
    borderRadius: 10,
    borderWidth: 2,
    borderColor: theme.colors.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  radioCircleSelected: {
    borderColor: theme.colors.action,
  },
  radioInner: {
    width: 10,
    height: 10,
    borderRadius: 5,
    backgroundColor: theme.colors.action,
  },
  optionContent: {
    flex: 1,
    gap: 2,
  },
  optionLabel: {
    color: theme.colors.text,
    fontSize: 14,
    fontWeight: '600',
  },
  optionDescription: {
    color: theme.colors.muted,
    fontSize: 12,
    lineHeight: 16,
  },
  saveButton: {
    minHeight: 44,
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderRadius: theme.radius.control,
    backgroundColor: theme.colors.action,
    alignItems: 'center',
    justifyContent: 'center',
  },
  saveButtonText: {
    color: '#FFF',
    fontSize: 14,
    fontWeight: '700',
  },
  uncertainBox: {
    gap: 8,
    padding: 12,
    borderRadius: theme.radius.control,
    borderWidth: 1,
    borderColor: 'rgba(250, 168, 26, 0.4)',
    backgroundColor: 'rgba(250, 168, 26, 0.08)',
  },
  uncertainText: {
    color: '#FAA81A',
    fontSize: 13,
    lineHeight: 18,
  },
  retryButton: {
    minHeight: 36,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: theme.radius.control,
    backgroundColor: theme.colors.raised,
    borderWidth: 1,
    borderColor: theme.colors.border,
    alignItems: 'center',
    justifyContent: 'center',
    alignSelf: 'flex-start',
  },
  retryButtonText: {
    color: theme.colors.text,
    fontSize: 13,
    fontWeight: '600',
  },
  errorText: {
    color: '#FFB5BE',
    fontSize: 13,
    lineHeight: 18,
  },
  disabled: {
    opacity: 0.5,
  },
  pressed: {
    opacity: 0.8,
  },
});
