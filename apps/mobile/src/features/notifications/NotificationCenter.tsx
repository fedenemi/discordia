import type { ReactNode } from 'react';
import { Pressable, ScrollView, Text, View } from 'react-native';
import {
  isNotificationHistoryEmpty,
  NOTIFICATION_HISTORY_DAYS,
  type NotificationHistoryItem,
  type NotificationHistoryModel,
} from '@discordia/shared';

function Button({
  title,
  press,
  disabled = false,
}: {
  title: string;
  press: () => void;
  disabled?: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={title}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={press}
      style={{
        minHeight: 48,
        padding: 12,
        justifyContent: 'center',
        opacity: disabled ? 0.5 : 1,
      }}>
      <Text style={{ color: '#c4b5fd', fontWeight: '700' }}>{title}</Text>
    </Pressable>
  );
}
function Feedback({ model }: { model: NotificationHistoryModel }) {
  if (model.loading)
    return (
      <Text
        accessibilityRole="text"
        accessibilityLiveRegion="polite"
        style={{ color: '#fff' }}>
        Cargando notificaciones…
      </Text>
    );
  if (model.error)
    return (
      <View>
        <Text accessibilityRole="alert" style={{ color: '#fff' }}>
          No pudimos cargar tus notificaciones.
        </Text>
        <Button title="Reintentar" press={model.refresh} />
      </View>
    );
  if (isNotificationHistoryEmpty(model))
    return <Text style={{ color: '#fff' }}>No tenés notificaciones recientes.</Text>;
  return !model.items.length && model.hasMore ? (
    <Text style={{ color: '#fff' }}>Podés seguir revisando el historial.</Text>
  ) : null;
}
function Entry({
  item,
  onOpen,
}: {
  item: NotificationHistoryItem;
  onOpen: (item: NotificationHistoryItem) => void;
}) {
  const mention = item.kind === 'mention';
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={mention ? 'Abrir mención' : 'Abrir mensaje directo'}
      accessibilityHint={`Del ${new Date(item.createdAt).toLocaleString('es-AR')}. Abre la conversación.`}
      onPress={() => onOpen(item)}
      style={{
        minHeight: 72,
        padding: 14,
        gap: 6,
        borderWidth: 1,
        borderColor: '#454052',
        borderRadius: 10,
      }}>
      <Text style={{ color: '#fff', fontWeight: '700' }}>
        {mention ? 'Mención' : 'Mensaje directo'}
      </Text>
      <Text style={{ color: '#c4b5fd' }}>Ver conversación</Text>
      <Text style={{ color: '#cbc7d4' }}>
        {new Date(item.createdAt).toLocaleString('es-AR', {
          dateStyle: 'short',
          timeStyle: 'short',
        })}
      </Text>
    </Pressable>
  );
}

/** Native controls bind the Shared model; no private history is written to device storage. */
export function NotificationCenter({
  model,
  onOpen,
  topInset = 0,
  settings,
  browsingOlder = false,
}: {
  model: NotificationHistoryModel;
  onOpen: (item: NotificationHistoryItem) => void;
  topInset?: number;
  /** Account notification settings rendered above the history. */
  settings?: ReactNode;
  /** Older pages are open, so new entries are not being shown as they arrive. */
  browsingOlder?: boolean;
}) {
  return (
    <ScrollView
      style={{ flex: 1 }}
      contentContainerStyle={{ padding: 16, paddingTop: topInset + 16, gap: 14 }}>
      <Text
        accessibilityRole="header"
        style={{ color: '#fff', fontSize: 24, fontWeight: '700' }}>
        Notificaciones
      </Text>
      <Text style={{ color: '#cbc7d4' }}>Últimos {NOTIFICATION_HISTORY_DAYS} días</Text>
      {browsingOlder && (
        <Button
          title="Ver las más recientes"
          press={model.refresh}
          disabled={model.loading}
        />
      )}
      {settings}
      <Feedback model={model} />
      {model.items.map(item => (
        <Entry key={`${item.kind}:${item.id}`} item={item} onOpen={onOpen} />
      ))}
      {model.hasMore && (
        <Button
          title="Ver más antiguas"
          press={model.loadMore}
          disabled={model.loading}
        />
      )}
    </ScrollView>
  );
}
