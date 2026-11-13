import { useMemo } from 'react';
import { Pressable, Switch, Text, View } from 'react-native';
import { usePushSettings } from '@discordia/shared';

import { mobilePushAdapter, mobilePushConfigured } from '../../core/mobilePushDevice';

/**
 * Account-wide "Notificaciones push" switch bound to Notifications' `push_enabled`. The OS
 * permission is requested after login, not here. Builds without Firebase configuration or a
 * backend without the push routes (`404`) render nothing.
 */
export function MobilePushSettings() {
  const adapter = useMemo(
    () => (mobilePushConfigured() ? mobilePushAdapter() : undefined),
    [],
  );
  const settings = usePushSettings(adapter);
  if (settings.status === 'hidden') return null;
  return (
    <View
      style={{
        gap: 8,
        padding: 14,
        borderWidth: 1,
        borderColor: '#454052',
        borderRadius: 10,
      }}>
      {settings.status === 'loading' && (
        <Text accessibilityLiveRegion="polite" style={{ color: '#fff' }}>
          Cargando notificaciones push…
        </Text>
      )}
      {settings.status === 'error' && (
        <View>
          <Text accessibilityRole="alert" style={{ color: '#fff' }}>
            {settings.error}
          </Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Reintentar"
            onPress={settings.retry}
            style={{ minHeight: 48, justifyContent: 'center' }}>
            <Text style={{ color: '#c4b5fd', fontWeight: '700' }}>Reintentar</Text>
          </Pressable>
        </View>
      )}
      {settings.status === 'ready' && (
        <>
          <View
            style={{ flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 48 }}>
            <Text style={{ color: '#fff', fontWeight: '700', flex: 1 }}>
              Notificaciones push
            </Text>
            <Switch
              accessibilityLabel="Notificaciones push"
              value={settings.enabled}
              disabled={settings.pending}
              onValueChange={settings.setEnabled}
            />
          </View>
          <Text style={{ color: '#cbc7d4' }}>
            Avisa menciones y mensajes directos en todos tus dispositivos. Los indicadores
            dentro de Discordia no cambian.
          </Text>
          {settings.pending && (
            <Text accessibilityLiveRegion="polite" style={{ color: '#cbc7d4' }}>
              Guardando…
            </Text>
          )}
          {!!settings.error && (
            <Text accessibilityRole="alert" style={{ color: '#fff' }}>
              {settings.error}
            </Text>
          )}
        </>
      )}
    </View>
  );
}
